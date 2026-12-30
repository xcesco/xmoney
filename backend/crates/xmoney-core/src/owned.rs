//! The XMoney-owned database contract (Task 003).
//!
//! The Microsoft Money export stays **immutable**: a second SQLite file,
//! owned by XMoney, is the writable target of the future ETL (Task 004).
//! Its schema mirrors [`crate::domain`] but adds what the source lacks:
//! declared foreign keys, `UNIQUE` source ids (provenance), minor-unit
//! amounts, and versioned migrations recorded in `schema_migrations`.
//!
//! This module holds the *contract* — the snapshot models and the port.
//! The SQL lives in `xmoney-persistence` (`owned.rs` + `migrations/`).
//!
//! Design reference: `docs/database/xmoney-schema.md` and ADR-013.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::domain::Amount;
use crate::market_data::HistoryPoint;
use crate::portfolio::{HoldingLot, HoldingsReport, PortfolioHistory};
use crate::reports::{
    ReportAccountBalances, ReportAccountBalancesQuery, ReportAccountHistory,
    ReportAccountHistoryQuery, ReportActivity, ReportActivityQuery, ReportBalances,
    ReportBalancesQuery, ReportNetWorth, ReportNetWorthHistory, ReportNetWorthHistoryQuery,
    ReportNetWorthQuery,
};
use crate::repository::{normalise_date, PageQuery};
use crate::{Error, Result};

/// One applied schema migration.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedMigrationInfo {
    /// Monotonically increasing migration version.
    pub version: i64,
    /// Stable migration name (e.g. `0001_init`).
    pub name: String,
    /// UTC timestamp (`YYYY-MM-DDTHH:MM:SS.sssZ`) recorded when applied.
    pub applied_at: String,
}

/// Row count of one table in the owned database.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedTableInfo {
    /// Table name (never a `sqlite_*` internal table).
    pub name: String,
    /// Number of rows currently stored.
    pub rows: i64,
}

/// Snapshot of the XMoney-owned database: schema version, migration
/// history and per-table row counts. Contains **no financial data** —
/// counts and metadata only.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedInfo {
    /// Highest applied migration version (`0` while the database is empty).
    pub schema_version: i64,
    /// Every applied migration, oldest first.
    pub migrations: Vec<OwnedMigrationInfo>,
    /// Every user table with its row count.
    pub tables: Vec<OwnedTableInfo>,
}

/// One recorded `.mny` import (issue #1): the import lineage. Each
/// import claims a numeric namespace (`lineage_index`, offset `0`
/// reserved for the legacy source) and the ETL stores every row it
/// upserts from that file with `source_id = source_handle + index *
/// LINEAGE_STEP`, so overlapping handles between files (or a re-import
/// of the same file) never collide or silently replace rows.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ImportLineage {
    /// Owned-table autoincrement id.
    pub id: i64,
    /// Namespace index: the offset multiplier applied to source handles.
    pub lineage_index: i64,
    /// Free-form user label (e.g. the file's original name).
    pub tag: String,
    /// SHA-256 of the imported `.mny` bytes — a replay of the same
    /// file is detected by this fingerprint.
    pub fingerprint: String,
    /// The uploaded file name, when known.
    pub filename: Option<String>,
    /// Where the generated per-job source SQLite lives (never exposed).
    pub source_path: String,
    /// Per-table upserted row counts as a JSON object.
    pub counts_json: String,
    /// UTC timestamp (`YYYY-MM-DD HH:MM:SS`) of the recording.
    pub imported_at: String,
}

/// The kind of an account (Task 006). XMoney's own classification: the
/// source `ACCT.at` enum is degenerate (63×0, 1×2, 3×5) and uninterpreted
/// in the dictionary, so the ETL seeds the kind from it best-effort and
/// the user may change it afterwards (the field lives in the owned
/// database, not in the immutable source).
#[derive(Serialize, Deserialize, ToSchema, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AccountKind {
    /// Bank / deposit account (seeds from Money `at = 0`).
    Bank,
    /// Cash account (seeds from Money `at = 2`).
    Cash,
    /// Credit card / loan.
    Credit,
    /// Investment / securities account (seeds from Money `at = 5`).
    Investment,
    /// Anything else the user chooses.
    Other,
}

impl AccountKind {
    /// Maps the source `ACCT.at` enum onto the XMoney kind. Evidence from
    /// the real export: the three `at = 5` accounts are securities
    /// accounts ("…TITOLI"), the single `at = 2` is cash ("…cassa…"),
    /// everything else is a bank/deposit account; unknown values stay
    /// honest as `Other`.
    pub fn from_money_at(at: i64) -> Self {
        match at {
            0 => Self::Bank,
            2 => Self::Cash,
            5 => Self::Investment,
            _ => Self::Other,
        }
    }

    /// The stable wire/storage spelling (`bank`, `cash`, …).
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Bank => "bank",
            Self::Cash => "cash",
            Self::Credit => "credit",
            Self::Investment => "investment",
            Self::Other => "other",
        }
    }
}

/// The managed fields of an account: create (`POST`) and full replace
/// (`PATCH`) share one body, so the UI form always submits all four.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct AccountInput {
    /// Display name (non-empty after trimming).
    pub name: String,
    /// Currency, resolved to the owned `currencies.id` on write;
    /// `None` = no currency. Resolution order (issue #1): the value is
    /// first matched against the **source handle** (`CRNC.hcrnc`, the
    /// identity the domain models and the ETL use) and then against
    /// the owned `currencies.id` — the only way to reference a
    /// currency created inside XMoney (`source_id IS NULL`). A handle
    /// wins a tie with an owned id. Unknown values are rejected
    /// (`invalid_parameter`).
    pub currency_id: Option<i64>,
    /// Account kind.
    pub account_kind: AccountKind,
    /// Financial institution name (seeded from `FI.szFull`, editable).
    pub institution: Option<String>,
    /// The account's icon id (Task 016 follow-up): a bank-registry id
    /// (the picker's vocabulary) or an entity-catalogue id; `None` =
    /// the UI falls back to the kind's pictogram. The backend stores
    /// the string verbatim — the catalogues live in the frontend.
    /// `serde(default)`: clients that predate the feature keep
    /// working.
    #[serde(default)]
    pub icon_id: Option<String>,
    /// Hex colour of the pictogram (`#RRGGBB`); `None` = the UI uses
    /// the catalogue's suggested colour.
    #[serde(default)]
    pub icon_color: Option<String>,
}

/// An account as stored in the owned database, with its computed balance
/// (Task 006): the writable counterpart of [`crate::domain::Account`].
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedAccount {
    /// Owned-database handle.
    pub id: i64,
    /// `ACCT.hacct` provenance; `None` = created inside XMoney.
    pub source_id: Option<i64>,
    /// Display name.
    pub name: String,
    /// Currency **source handle** (`CRNC.hcrnc`), when set — the same
    /// identity [`AccountInput::currency_id`] takes, so a read → edit
    /// round trip needs no translation. `None` for an account on an
    /// XMoney-created currency (see [`Self::currency_owned_id`]).
    pub currency_id: Option<i64>,
    /// ISO code of the currency, denormalised for the UI (never invented:
    /// `None` when the account has no currency).
    pub currency_iso: Option<String>,
    /// Owned `currencies.id` of the account's currency, when set
    /// (issue #1): the writable vocabulary — it reaches XMoney-created
    /// currencies (`source_id IS NULL`), which have no source handle,
    /// and it is the identity the currency pickers over
    /// `GET /owned/currencies` hand to [`AccountInput::currency_id`].
    pub currency_owned_id: Option<i64>,
    /// Account kind.
    pub account_kind: AccountKind,
    /// Financial institution name, when set.
    pub institution: Option<String>,
    /// Customer reference (`ACCT.mNum`, issue #21); `None` = the
    /// source never carried one (the real DB: 4/67 rows) — distinct
    /// from an empty string, never invented.
    pub customer_ref: Option<String>,
    /// Account limit (`ACCT.amtLimit`, issue #21); `None` = missing
    /// (the real DB: every row) — the UI renders «—», never zero.
    pub credit_limit: Option<Amount>,
    /// Opening balance (`ACCT.amtOpen`, issue #21); `None` = missing.
    /// Money caches it separately from the ledger replay
    /// (`v_SALDI_CONTO`): the balance stays the pure transaction sum
    /// and the opening entry is reported, never added.
    pub opening_balance: Option<Amount>,
    /// The account's icon id (bank-registry or entity-catalogue);
    /// `None` = fall back to the kind's pictogram.
    pub icon_id: Option<String>,
    /// Hex colour of the pictogram (`#RRGGBB`); `None` = the
    /// catalogue's suggested colour.
    pub icon_color: Option<String>,
    /// Whether the account is closed (non-destructive: the row stays).
    pub closed: bool,
    /// ISO date of the close (`YYYY-MM-DD`), when closed.
    pub closed_on: Option<String>,
    /// Balance = SUM of the account's owned transactions; computed on
    /// read, never stored (same invariant as the domain `Account`).
    pub balance: Amount,
    /// Number of transactions the balance sums over.
    pub transactions: i64,
}

/// The clearing status of a transaction (Task 007). XMoney's own
/// classification: the source has no status column, so every migrated
/// transaction starts `Uncleared` and the user advances it in the
/// register. The owned `transactions.status` CHECK confines the column
/// to these three spellings.
#[derive(Serialize, Deserialize, ToSchema, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TransactionStatus {
    /// Not yet confirmed against the account statement (the ETL default).
    Uncleared,
    /// Confirmed against the statement by the user.
    Cleared,
    /// Confirmed *and* reconciled. (The reconciliation *session* itself
    /// is a later feature — the status is its stepping stone.)
    Reconciled,
}

impl TransactionStatus {
    /// The stable wire/storage spelling (`uncleared`, …).
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Uncleared => "uncleared",
            Self::Cleared => "cleared",
            Self::Reconciled => "reconciled",
        }
    }

    /// Parses a wire spelling case-insensitively; `None` when unknown.
    pub fn from_wire(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "uncleared" => Some(Self::Uncleared),
            "cleared" => Some(Self::Cleared),
            "reconciled" => Some(Self::Reconciled),
            _ => None,
        }
    }
}

/// A transaction's counterpart leg when it belongs to a transfer pair
/// (`transfers`, populated from the pair-clean `TRN_XFER`): the other
/// transaction of the pair and its account name. A transaction that is
/// a leg of several pairs reports one counterpart (the from-leg wins).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedTransferLink {
    /// Handle of the counterpart transaction.
    pub transaction_id: i64,
    /// Name of the counterpart's account.
    pub account_name: String,
}

/// A transaction as stored in the owned database (Task 007): the writable
/// register row, with names resolved and the clearing status. The
/// writable counterpart of [`crate::domain::Transaction`].
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedTransaction {
    /// Owned-database handle.
    pub id: i64,
    /// `TRN.htrn` provenance; `None` = created inside XMoney
    /// (recording a recurrence occurrence, Task 010).
    pub source_id: Option<i64>,
    /// Account handle (owned `accounts.id`).
    pub account_id: i64,
    /// Account name (denormalised for the UI).
    pub account_name: String,
    /// ISO code of the account currency, for formatting (never invented:
    /// `None` when the account has no currency).
    pub currency_iso: Option<String>,
    /// Category handle (owned `categories.id`), when set.
    pub category_id: Option<i64>,
    /// Category name, when set.
    pub category_name: Option<String>,
    /// Payee handle (owned `payees.id`), when set.
    pub payee_id: Option<i64>,
    /// Payee name, when set.
    pub payee_name: Option<String>,
    /// ISO date `YYYY-MM-DD`; `None` for the sentinel-date row.
    pub date: Option<String>,
    /// Amount in the account currency (currency units on the wire).
    pub amount: Amount,
    /// VAT portion, when present.
    pub vat: Option<Amount>,
    /// Free-text memo.
    pub memo: Option<String>,
    /// Clearing status (XMoney's own; the ETL seeds `uncleared`).
    pub status: TransactionStatus,
    /// The counterpart leg, when the transaction is part of a transfer.
    pub transfer: Option<OwnedTransferLink>,
    /// Classification-1 item handle (owned `classification_items.id`,
    /// issue #30), when set. The ETL seeds it from `TRN.hcls1` but
    /// never re-syncs it (seed-once — the ADR-018 `status` family).
    pub classification_1_id: Option<i64>,
    /// Classification-2 item handle, when set (the same policy —
    /// seeded from `TRN.hcls2`).
    pub classification_2_id: Option<i64>,
}

/// One page of owned transactions (newest first, NULL dates last).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedTransactionPage {
    /// Transactions for this page.
    pub transactions: Vec<OwnedTransaction>,
    /// Total rows matching the filter (ignores pagination).
    pub total: u64,
    /// Page size applied.
    pub limit: u32,
    /// Offset applied.
    pub offset: u64,
}

/// Normalised, validated filters for the owned-transactions register
/// (Task 007). Every id filter is an **owned-database** handle; dates are
/// ISO `YYYY-MM-DD` text (an empty filter is absent; a reversed range is
/// rejected); `memo` is a case-insensitive substring match. A row with
/// `date IS NULL` matches only when no date filter is given (the range
/// comparison is textual).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnedTransactionQuery {
    /// Restrict to one account (owned `accounts.id`).
    pub account: Option<i64>,
    /// Restrict to one category (owned `categories.id`).
    pub category: Option<i64>,
    /// Expand the category filter to the category's full subtree
    /// (issue #29): the register then also carries the descendants'
    /// rows. Set through [`OwnedTransactionQuery::with_category_subtree`]
    /// (a setter, not a twelfth constructor argument — the eleven-
    /// argument `new` stays stable for every existing call site); a
    /// no-op without `category`.
    pub category_subtree: bool,
    /// Restrict to one payee (owned `payees.id`).
    pub payee: Option<i64>,
    /// Restrict to one classification-1 item (owned
    /// `classification_items.id`, issue #30).
    pub classification_1: Option<i64>,
    /// Restrict to one classification-2 item.
    pub classification_2: Option<i64>,
    /// Restrict to one clearing status.
    pub status: Option<TransactionStatus>,
    /// Case-insensitive substring of the memo.
    pub memo: Option<String>,
    /// Inclusive start date.
    pub from: Option<String>,
    /// Inclusive end date.
    pub to: Option<String>,
    /// Page size (between 1 and `MAX_LIMIT`).
    pub limit: u32,
    /// Rows to skip.
    pub offset: u64,
}

impl OwnedTransactionQuery {
    /// Builds a query from raw client parameters, validating every filter.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        account: Option<i64>,
        category: Option<i64>,
        payee: Option<i64>,
        classification_1: Option<i64>,
        classification_2: Option<i64>,
        status: Option<String>,
        memo: Option<String>,
        from: Option<String>,
        to: Option<String>,
        limit: Option<u32>,
        offset: Option<u64>,
    ) -> Result<Self> {
        let page = PageQuery::new(limit, offset)?;
        let status = match status {
            None => None,
            Some(raw) => Some(TransactionStatus::from_wire(&raw).ok_or_else(|| {
                Error::InvalidParameter(format!(
                    "status must be one of uncleared/cleared/reconciled (got '{raw}')"
                ))
            })?),
        };
        let memo = memo.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let from = normalise_date(from, "from")?;
        let to = normalise_date(to, "to")?;
        if let (Some(f), Some(t)) = (from.as_deref(), to.as_deref()) {
            if f > t {
                return Err(Error::InvalidParameter(format!(
                    "'from' ({f}) must be <= 'to' ({t})"
                )));
            }
        }
        Ok(Self {
            account,
            category,
            category_subtree: false,
            payee,
            classification_1,
            classification_2,
            status,
            memo,
            from,
            to,
            limit: page.limit,
            offset: page.offset,
        })
    }

    /// Expands the category filter to the full subtree (issue #29).
    /// The setter keeps the validated eleven-argument constructor
    /// stable; the flag is a no-op without `category`.
    #[must_use]
    pub fn with_category_subtree(mut self, on: bool) -> Self {
        self.category_subtree = on;
        self
    }
}

/// A category as stored in the owned database (Task 007 read model,
/// extended by Task 008): the register's filter dropdowns and the
/// categories page address **owned** handles, never the source ones.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedCategory {
    /// Owned-database handle.
    pub id: i64,
    /// `CAT.hcat` provenance; `None` = created inside XMoney.
    pub source_id: Option<i64>,
    /// Display name (`CAT.szFull`).
    pub name: String,
    /// Parent category handle, when set.
    pub parent_id: Option<i64>,
    /// Hierarchy level, when known.
    pub level: Option<i64>,
    /// Whether the category is tax-related.
    pub tax: bool,
    /// The category's group handle (issue #28; owned
    /// `category_groups.id`); `None` = unassigned — never inferred
    /// from a name, a parent, a SIC code or the tax flag.
    pub group_id: Option<i64>,
    /// How many transactions reference the category (the delete policy:
    /// a referenced category is `in use`, 409).
    pub transaction_count: i64,
}

/// The input of a category create/update (Task 008, extended by
/// issue #28): the name is trimmed and must be non-empty; `parent_id`
/// is an **owned** handle (unknown handles are rejected, a move into
/// the subtree is a cycle); `group_id` is an **owned** group handle
/// (unknown handles are rejected, `None` = unassigned).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct CategoryInput {
    /// Display name (non-empty after trimming).
    pub name: String,
    /// Parent category handle (owned `categories.id`); `None` = top level.
    pub parent_id: Option<i64>,
    /// Whether the category is tax-related.
    pub tax: bool,
    /// Group handle (owned `category_groups.id`); `None` = unassigned.
    #[serde(default)]
    pub group_id: Option<i64>,
}

/// A category group as stored in the owned database (issue #28):
/// Money's `CT` table as an owned, user-manageable vocabulary. The
/// ETL re-syncs group **names** from the source but never touches
/// the **assignments** (seed-once — the ADR-018 `status` family).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedGroup {
    /// Owned-database handle.
    pub id: i64,
    /// `CT.hct` provenance; `None` = created inside XMoney.
    pub source_id: Option<i64>,
    /// Display name (`CT.szFull`).
    pub name: String,
    /// How many categories carry this group — **direct members
    /// only**, no subtree roll-up (the delete confirmation names it).
    pub category_count: i64,
    /// How many transactions sit on a direct member (no roll-up: a
    /// parent's transactions are never double-counted through its
    /// children — the issue's acceptance case).
    pub transaction_count: i64,
}

/// The input of a group create/update (issue #28): the name is
/// trimmed and must be non-empty; a duplicate (trim + case-insensitive)
/// is rejected, naming the existing group's canonical form.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct GroupInput {
    /// Display name (non-empty after trimming).
    pub name: String,
}

/// A classification dimension as stored in the owned database
/// (issue #30, ADR-035): Money's `CT` rows with `hct <> 0` as an owned,
/// user-manageable vocabulary (the real source exposes zero of them, so
/// the write path is what makes the feature usable on the live stack).
/// The ETL re-syncs **names** wholesale but never touches the
/// per-transaction **assignments** (seed-once).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedClassification {
    /// Owned-database handle.
    pub id: i64,
    /// `CT.hct` provenance (of the dimension rows); `None` = created
    /// inside XMoney.
    pub source_id: Option<i64>,
    /// The positional slot the assignment columns reference: `CT.ctid`
    /// when it is 1|2, else the 1-based rank of the dimension among the
    /// `hct <> 0` rows; `None` for user-created dimensions. Dimensions
    /// are ordered `(slot IS NULL), slot, name` — slot 1 feeds the
    /// `classification_1` column, slot 2 the `classification_2` one.
    pub slot: Option<i64>,
    /// Display name (`CT.szFull`).
    pub name: String,
    /// How many items belong to the dimension (**direct items**, no
    /// subtree roll-up — the GROUPS_SELECT precedent; the delete
    /// confirmation names it).
    pub item_count: i64,
}

/// The input of a classification create/update (issue #30): the name is
/// trimmed and must be non-empty; a duplicate (trim + case-insensitive)
/// is rejected, naming the existing dimension's canonical form (the
/// issue #37/#28 pattern).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ClassificationInput {
    /// Display name (non-empty after trimming).
    pub name: String,
}

/// One classification item as stored in the owned database (issue
/// #30): a `CAT` row with `hct <> 0` in the source, or user-created.
/// Items keep their own tree (`parent_id`/`level`) — the source's
/// `nLevel` measures the full category tree, so the owned level is
/// **recomputed** (roots 0), never imported.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedClassificationItem {
    /// Owned-database handle.
    pub id: i64,
    /// `CAT.hcat` provenance; `None` = created inside XMoney.
    pub source_id: Option<i64>,
    /// The dimension this item belongs to (owned
    /// `classification_items.classification_id`).
    pub classification_id: i64,
    /// Display name (`CAT.szFull`).
    pub name: String,
    /// Parent item handle, when set.
    pub parent_id: Option<i64>,
    /// Hierarchy level within the dimension (roots 0) — recomputed on
    /// every write.
    pub level: i64,
    /// How many transactions are assigned through **either**
    /// classification column (the delete policy: an item delete
    /// unassigns them, never conflicts).
    pub assignment_count: i64,
}

/// The input of an item create/update (issue #30): the name is trimmed
/// and must be non-empty; `classification_id` is an **owned** handle
/// (unknown handles are rejected — 400, the `require_ref` precedent);
/// `parent_id` is an **owned** item handle that must sit in the same
/// dimension (or be `None` = top level). A duplicate name **within the
/// same dimension** is rejected (409).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ClassificationItemInput {
    /// Display name (non-empty after trimming).
    pub name: String,
    /// Dimension handle (owned `classifications.id`).
    pub classification_id: i64,
    /// Parent item handle (owned `classification_items.id`);
    /// `None` = top level.
    #[serde(default)]
    pub parent_id: Option<i64>,
}

/// A payee as stored in the owned database (Task 007 read model,
/// extended by Task 008).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedPayee {
    /// Owned-database handle.
    pub id: i64,
    /// `PAY.hpay` provenance; `None` = created inside XMoney.
    pub source_id: Option<i64>,
    /// Display name (`PAY.szFull`).
    pub name: String,
    /// Whether the payee is hidden from the pick lists (`PAY.fHidden`).
    pub hidden: bool,
    /// How many transactions reference the payee (the delete policy:
    /// a referenced payee is `in use`, 409).
    pub transaction_count: i64,
}

/// The input of a payee create/update (Task 008): the name is trimmed
/// and must be non-empty.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct PayeeInput {
    /// Display name (non-empty after trimming).
    pub name: String,
    /// Whether the payee is hidden from the pick lists.
    pub hidden: bool,
}

/// A SIC code mapped to a category (Task 008): the source's `SIC`
/// table (127 rows, every `hcat` resolvable). Read-only in the UI —
/// the ETL re-syncs it from the source on every run.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct SicMapping {
    /// The SIC code (`SIC.sic`).
    pub sic: i64,
    /// The mapped category's owned handle.
    pub category_id: i64,
    /// The mapped category's name (denormalised for the UI).
    pub category_name: String,
}

/// One year of the owned ledger's annual report (Task 009) — the same
/// aggregation `v_RENDCONTO_ANNUALE` computes on the source: NULL
/// dates, transfer legs and `Trasf.%` categories excluded.
///
/// Sign convention (Money's view semantics): `income` ≥ 0, `expenses`
/// ≤ 0 (the sum of the negative amounts), `net = income + expenses`.
/// The figures are **unconverted sums across accounts and currencies**
/// — exactly what the source view does; no FX policy is invented.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct AnnualReport {
    /// The year (`strftime('%Y', t.date)`).
    pub year: i32,
    /// Number of transactions counted (the view's `n_operazioni`).
    pub operations: i64,
    /// Sum of the positive amounts (the view's `entrate`).
    pub income: f64,
    /// Sum of the negative amounts (the view's `uscite`; ≤ 0).
    pub expenses: f64,
    /// `income + expenses` (the view's `netto`).
    pub net: f64,
}

/// A split of a transaction (Task 007): XMoney's own feature — the
/// source `TRN_SPLIT` is empty (0 rows), so splits are created inside
/// XMoney and never migrated.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct TransactionSplit {
    /// Owned-database handle.
    pub id: i64,
    /// The transaction being split.
    pub transaction_id: i64,
    /// Category handle (owned `categories.id`), when set.
    pub category_id: Option<i64>,
    /// Category name, when set.
    pub category_name: Option<String>,
    /// Split amount (currency units on the wire).
    pub amount: Amount,
    /// Free-text memo, when set.
    pub memo: Option<String>,
}

/// The input of a new split: category (owned handle, validated), amount
/// and an optional memo.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct SplitInput {
    /// Category handle (owned `categories.id`); unknown handles are
    /// rejected (`invalid_parameter`).
    pub category_id: Option<i64>,
    /// Split amount (currency units).
    pub amount: Amount,
    /// Free-text memo.
    pub memo: Option<String>,
}

/// The repetition frequency of a recurrence rule (Task 010). Money's
/// own `TRN.frq` enum is collapsed to the three values the source
/// actually carries (3/4/5); the storage spelling is the wire spelling.
#[derive(Serialize, Deserialize, ToSchema, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RecurrenceFrequency {
    /// `TRN.frq = 3` — every month.
    Monthly,
    /// `TRN.frq = 4` — every three months.
    Quarterly,
    /// `TRN.frq = 5` — every twelve months.
    Yearly,
    /// Issue #34 — a standalone item: the grid is the single due date
    /// at `start_date` (no repeats, `end_date` ignored). The ETL never
    /// writes it (the source families are frq 3/4/5); it is only ever
    /// created inside XMoney.
    Once,
}

impl RecurrenceFrequency {
    /// The stable wire/storage spelling (`monthly`, …).
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Monthly => "monthly",
            Self::Quarterly => "quarterly",
            Self::Yearly => "yearly",
            Self::Once => "once",
        }
    }

    /// Parses a wire spelling case-insensitively; `None` when unknown.
    pub fn from_wire(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "monthly" => Some(Self::Monthly),
            "quarterly" => Some(Self::Quarterly),
            "yearly" => Some(Self::Yearly),
            "once" => Some(Self::Once),
            _ => None,
        }
    }

    /// How many calendar months one period spans (the occurrence grid
    /// step: 1 / 3 / 12). `Once` never steps — the grid is the single
    /// `start_date` (the materialiser branches on it before this is
    /// ever consulted); the 0 keeps the match exhaustive.
    pub fn months(&self) -> i64 {
        match self {
            Self::Monthly => 1,
            Self::Quarterly => 3,
            Self::Yearly => 12,
            Self::Once => 0,
        }
    }
}

/// The state of one materialised occurrence (Task 010): the schedule's
/// unit of work. `Pending` occurrences are the grid itself; `Recorded`
/// carries the transaction it created; `Skipped` is a due date the user
/// dismissed without recording.
#[derive(Serialize, Deserialize, ToSchema, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum OccurrenceStatus {
    /// Due, not yet acted on (the ETL/materialiser default).
    Pending,
    /// Recorded: a transaction exists (`transaction_id`).
    Recorded,
    /// Skipped by the user (no transaction; the due date stays visible
    /// as a missed payment until the rule changes).
    Skipped,
}

impl OccurrenceStatus {
    /// The stable wire/storage spelling (`pending`, …).
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Recorded => "recorded",
            Self::Skipped => "skipped",
        }
    }

    /// Parses a wire spelling case-insensitively; `None` when unknown.
    pub fn from_wire(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "pending" => Some(Self::Pending),
            "recorded" => Some(Self::Recorded),
            "skipped" => Some(Self::Skipped),
            _ => None,
        }
    }
}

/// A recurrence rule as stored in the owned database (Task 010): the
/// writable counterpart of the source TRN family (or of a rule created
/// inside XMoney). Names are resolved for the UI; amounts are in the
/// account currency.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedRecurrence {
    /// Owned-database handle.
    pub id: i64,
    /// Family anchor `htrn` provenance; `None` = created inside XMoney
    /// (the ETL never touches those rows).
    pub source_id: Option<i64>,
    /// Account handle (owned `accounts.id`).
    pub account_id: i64,
    /// Account name (denormalised for the UI).
    pub account_name: String,
    /// ISO code of the account currency, for formatting (`None` when
    /// the account has no currency — never invented).
    pub currency_iso: Option<String>,
    /// Category handle (owned `categories.id`), when set.
    pub category_id: Option<i64>,
    /// Category name, when set.
    pub category_name: Option<String>,
    /// Payee handle (owned `payees.id`), when set.
    pub payee_id: Option<i64>,
    /// Payee name, when set.
    pub payee_name: Option<String>,
    /// Amount in the account currency (currency units on the wire).
    pub amount: Amount,
    /// VAT portion, when present.
    pub vat: Option<Amount>,
    /// Free-text memo.
    pub memo: Option<String>,
    /// Repetition frequency.
    pub frequency: RecurrenceFrequency,
    /// ISO date the grid is anchored at (inclusive).
    pub start_date: String,
    /// ISO date the rule stops at (inclusive); `None` = open-ended.
    pub end_date: Option<String>,
    /// Whether the rule is paused (its occurrences leave the schedule).
    pub paused: bool,
}

/// The input of a recurrence create/update (Task 010). Every id is an
/// **owned** handle (unknown handles are rejected); dates are ISO
/// `YYYY-MM-DD` with `end_date >= start_date` when both are present.
/// `paused` is deliberately absent: pause/resume is its own endpoint
/// (and the ETL never touches it — ADR-021).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct RecurrenceInput {
    /// Account handle (owned `accounts.id`).
    pub account_id: i64,
    /// Category handle, when set.
    pub category_id: Option<i64>,
    /// Payee handle, when set.
    pub payee_id: Option<i64>,
    /// Amount in the account currency.
    pub amount: Amount,
    /// VAT portion, when present.
    pub vat: Option<Amount>,
    /// Free-text memo.
    pub memo: Option<String>,
    /// Repetition frequency.
    pub frequency: RecurrenceFrequency,
    /// Grid anchor date (inclusive).
    pub start_date: String,
    /// Last due date (inclusive); `None` = open-ended.
    pub end_date: Option<String>,
}

impl RecurrenceInput {
    /// Validates the dates: both ISO-shaped, `end_date >= start_date`.
    /// Shared by the API (400 mapping) and the ETL backfill.
    pub fn validate(&self) -> Result<()> {
        let start = normalise_date(Some(self.start_date.clone()), "start_date")?
            .ok_or_else(|| Error::InvalidParameter("start_date is empty".into()))?;
        let end = normalise_date(self.end_date.clone(), "end_date")?;
        if let Some(end) = &end {
            if end < &start {
                return Err(Error::InvalidParameter(format!(
                    "'end_date' ({end}) must be >= 'start_date' ({start})"
                )));
            }
        }
        Ok(())
    }
}

/// One materialised occurrence (Task 010): a due date with its state
/// and its fields resolved for the UI. The account/category/payee/
/// amount/memo are the **review overrides** when set (issue #34),
/// otherwise the rule's — the read model COALESCEs them, so editing a
/// rule still propagates to every untouched pending occurrence.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedOccurrence {
    /// Owned-database handle.
    pub id: i64,
    /// The rule this occurrence belongs to.
    pub recurrence_id: i64,
    /// ISO due date.
    pub due_date: String,
    /// Pending / recorded / skipped.
    pub status: OccurrenceStatus,
    /// The transaction created by `record`, when recorded.
    pub transaction_id: Option<i64>,
    /// Account handle (owned `accounts.id`) — the override when set,
    /// the rule's otherwise.
    pub account_id: i64,
    /// Account name (denormalised for the UI).
    pub account_name: String,
    /// ISO code of the account currency, for formatting.
    pub currency_iso: Option<String>,
    /// Category handle (owned `categories.id`), resolved the same way.
    pub category_id: Option<i64>,
    /// Category name of the rule, when set.
    pub category_name: Option<String>,
    /// Payee handle (owned `payees.id`), resolved the same way.
    pub payee_id: Option<i64>,
    /// Payee name of the rule, when set.
    pub payee_name: Option<String>,
    /// Amount in the account currency (currency units on the wire) —
    /// the override when set, the rule's otherwise.
    pub amount: Amount,
    /// Free-text memo of the rule, when set (the override when set).
    pub memo: Option<String>,
    /// The rule's frequency (denormalised for the UI).
    pub frequency: RecurrenceFrequency,
    /// Whether the rule is paused (paused rules leave the schedule).
    pub paused: bool,
    /// Whether the row still carries the rule's **unconfirmed**
    /// estimate (issue #34): `true` until the review dialog confirms
    /// it (`confirmed`) or `record` runs — the recording itself is
    /// the final confirmation, so the posted transaction carries the
    /// reviewed amount.
    pub estimated: bool,
}

/// The input of an occurrence update (Task 010 + issue #34): move a
/// pending occurrence (`due_date`), dismiss/restore one (`status`,
/// pending ⇄ skipped), or **review** it — override the
/// account/category/payee/amount/memo and confirm the actual figures
/// (`confirmed`, which clears `estimated`). Every field is optional;
/// at least one must be present. `Recorded` is terminal — a recorded
/// occurrence accepts nothing.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq, Default)]
pub struct OccurrenceInput {
    /// New due date (ISO `YYYY-MM-DD`); pending occurrences only.
    pub due_date: Option<String>,
    /// New status; only `pending` ⇄ `skipped` transitions apply.
    pub status: Option<OccurrenceStatus>,
    /// Account override (owned handle); `None` = inherit the rule.
    #[serde(default)]
    pub account_id: Option<i64>,
    /// Category override (owned handle); `None` = inherit the rule.
    #[serde(default)]
    pub category_id: Option<i64>,
    /// Payee override (owned handle); `None` = inherit the rule.
    #[serde(default)]
    pub payee_id: Option<i64>,
    /// Amount override (currency units on the wire).
    #[serde(default)]
    pub amount: Option<Amount>,
    /// Memo override (trimmed; empty/whitespace = no override — the
    /// rule's memo is inherited, the codebase-wide `optional_trim`
    /// convention).
    #[serde(default)]
    pub memo: Option<String>,
    /// `true` = the review confirmed the actual amount and posting
    /// date (clears `estimated`); `false` = back to estimate.
    #[serde(default)]
    pub confirmed: Option<bool>,
}

impl OccurrenceInput {
    /// Validates: at least one field, ISO-shaped date when present.
    pub fn validate(&self) -> Result<()> {
        if self.due_date.is_none()
            && self.status.is_none()
            && self.account_id.is_none()
            && self.category_id.is_none()
            && self.payee_id.is_none()
            && self.amount.is_none()
            && self.memo.is_none()
            && self.confirmed.is_none()
        {
            return Err(Error::InvalidParameter(
                "occurrence update needs 'due_date' or 'status'".into(),
            ));
        }
        normalise_date(self.due_date.clone(), "due_date")?;
        Ok(())
    }
}

/// Normalised, validated filters for the occurrences list (Task 010).
/// Every filter is optional; dates are ISO and a reversed range is
/// rejected (same idiom as [`OwnedTransactionQuery`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OccurrenceQuery {
    /// Restrict to one account (owned `accounts.id`).
    pub account: Option<i64>,
    /// Inclusive start date.
    pub from: Option<String>,
    /// Inclusive end date.
    pub to: Option<String>,
}

impl OccurrenceQuery {
    /// Builds a query from raw client parameters, validating dates.
    pub fn new(
        account: Option<i64>,
        from: Option<String>,
        to: Option<String>,
    ) -> Result<Self> {
        let from = normalise_date(from, "from")?;
        let to = normalise_date(to, "to")?;
        if let (Some(f), Some(t)) = (from.as_deref(), to.as_deref()) {
            if f > t {
                return Err(Error::InvalidParameter(format!(
                    "'from' ({f}) must be <= 'to' ({t})"
                )));
            }
        }
        Ok(Self { account, from, to })
    }
}

/// One line of a cash-flow projection (Task 010 / BIL-002): a pending
/// occurrence inside the window, or the synthetic aggregate of every
/// other transaction inside it (already-materialised flows and plain
/// register movements — never double-counted against the occurrences).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ProjectionItem {
    /// ISO due date; `None` on the synthetic aggregate row.
    pub due_date: Option<String>,
    /// The rule the occurrence belongs to; `None` on the aggregate.
    pub recurrence_id: Option<i64>,
    /// Amount in the account currency (currency units on the wire).
    pub amount: Amount,
}

/// A cash-flow projection for one account and period (Task 010 /
/// BIL-002): the balance at `from` (every transaction dated before it,
/// NULL dates excluded), the scheduled flows inside `[from, to]` and
/// the closing balance. `closing = opening + Σ items` by construction.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct CashFlowProjection {
    /// Account handle (owned `accounts.id`).
    pub account_id: i64,
    /// Account name (denormalised for the UI).
    pub account_name: String,
    /// ISO code of the account currency, for formatting.
    pub currency_iso: Option<String>,
    /// Inclusive window start.
    pub from: String,
    /// Inclusive window end.
    pub to: String,
    /// Balance at `from` (transactions dated strictly before it).
    pub opening: Amount,
    /// The scheduled flows, oldest first, then the aggregate row.
    pub items: Vec<ProjectionItem>,
    /// `opening + Σ items`.
    pub closing: Amount,
}

/// Normalised, validated filters for the projection (Task 010): the
/// account and both window bounds are **required** (the UI always
/// sends them; a missing one is a 400).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectionQuery {
    /// The account to project (owned `accounts.id`).
    pub account: i64,
    /// Inclusive window start.
    pub from: String,
    /// Inclusive window end.
    pub to: String,
}

impl ProjectionQuery {
    /// Builds a query from raw client parameters, validating every
    /// field (all required; `from <= to`).
    pub fn new(account: Option<i64>, from: Option<String>, to: Option<String>) -> Result<Self> {
        let account = account
            .ok_or_else(|| Error::InvalidParameter("'account' is required".into()))?;
        let from = normalise_date(from, "from")?
            .ok_or_else(|| Error::InvalidParameter("'from' is required".into()))?;
        let to = normalise_date(to, "to")?
            .ok_or_else(|| Error::InvalidParameter("'to' is required".into()))?;
        if from > to {
            return Err(Error::InvalidParameter(format!(
                "'from' ({from}) must be <= 'to' ({to})"
            )));
        }
        Ok(Self { account, from, to })
    }
}

/// One budget line (Task 011): a planned amount per category. The
/// amounts are **plan** figures in the budget's currency (never
/// negative — the 0007 CHECK pins it); the actuals live in the ledger
/// and reach the UI through [`BudgetVariance`].
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedBudgetItem {
    /// Owned-database handle.
    pub id: i64,
    /// `BGT_ITM.hbgtitm` provenance; `None` = created inside XMoney
    /// (the ETL never touches those rows).
    pub source_id: Option<i64>,
    /// Owning budget (owned `budgets.id`).
    pub budget_id: i64,
    /// Category handle (owned `categories.id`), when set.
    pub category_id: Option<i64>,
    /// Category name, when set.
    pub category_name: Option<String>,
    /// Planned amount per month (currency units on the wire).
    pub monthly: Amount,
    /// Planned one-off amount for the whole period (currency units).
    pub occasional: Amount,
}

/// The input of a budget-item create/update (Task 011). Every id is
/// an **owned** handle (unknown handles are rejected); amounts are
/// non-negative.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct BudgetItemInput {
    /// Owning budget (owned `budgets.id`).
    pub budget_id: i64,
    /// Category handle, when set.
    pub category_id: Option<i64>,
    /// Planned amount per month.
    pub monthly: Amount,
    /// Planned one-off amount.
    pub occasional: Amount,
}

impl BudgetItemInput {
    /// Validates: non-negative amounts. Shared by the API (400
    /// mapping) — the 0007 CHECK is the storage-level pin.
    pub fn validate(&self) -> Result<()> {
        if self.monthly.minor_units() < 0 {
            return Err(Error::InvalidParameter(
                "'monthly' must be >= 0".into(),
            ));
        }
        if self.occasional.minor_units() < 0 {
            return Err(Error::InvalidParameter(
                "'occasional' must be >= 0".into(),
            ));
        }
        Ok(())
    }
}

/// A budget with its items (Task 011 / BUD-001). `name` is `None`
/// when the source name is uninterpretable (the real `BGT.szFull`
/// holds control characters only); the period may be undefined — the
/// variance then reports the plan without the actual comparison.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedBudget {
    /// Owned-database handle.
    pub id: i64,
    /// `BGT.hbgt` provenance; `None` = created inside XMoney (the ETL
    /// seeds the source budget once, then leaves the row alone).
    pub source_id: Option<i64>,
    /// Budget name, when interpretable (or user-given).
    pub name: Option<String>,
    /// ISO period start (inclusive), when set.
    pub start_date: Option<String>,
    /// ISO period end (inclusive), when set.
    pub end_date: Option<String>,
    /// The budget lines, ordered by id.
    pub items: Vec<OwnedBudgetItem>,
}

/// The input of a budget create/update (Task 011): an optional name
/// and an optional period. When both dates are present,
/// `end_date >= start_date` (a reversed period is a 400).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct BudgetInput {
    /// Budget name, when given.
    pub name: Option<String>,
    /// ISO period start (inclusive).
    pub start_date: Option<String>,
    /// ISO period end (inclusive).
    pub end_date: Option<String>,
}

impl BudgetInput {
    /// Validates: ISO-shaped dates, `end_date >= start_date` when
    /// both are present. Shared by the API (400 mapping).
    pub fn validate(&self) -> Result<()> {
        let start = normalise_date(self.start_date.clone(), "start_date")?;
        let end = normalise_date(self.end_date.clone(), "end_date")?;
        if let (Some(start), Some(end)) = (&start, &end) {
            if end < start {
                return Err(Error::InvalidParameter(format!(
                    "'end_date' ({end}) must be >= 'start_date' ({start})"
                )));
            }
        }
        Ok(())
    }
}

/// One budget line inside a variance report (Task 011 / BUD-001):
/// the plan for the period, the actual spending of its category and
/// the variance. Money's sign convention: actuals are the raw ledger
/// sums (expenses stay negative), so `variance = actual + planned` —
/// **positive means within budget**, negative overspent.
///
/// Every field is `None` when the budget has no period (the plan
/// stands alone) or the line has no category (nothing to compare —
/// an uncategorised spend is not attributable to the line).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct BudgetVarianceItem {
    /// Budget-item handle (owned `budget_items.id`).
    pub item_id: i64,
    /// Category handle, when set.
    pub category_id: Option<i64>,
    /// Category name, when set.
    pub category_name: Option<String>,
    /// Number of calendar months the period spans (months **touched**:
    /// a period 2026-01-15 → 2026-03-10 spans 3); `None` without a
    /// period.
    pub months: Option<i64>,
    /// `monthly × months + occasional`, currency units; `None`
    /// without a period.
    pub planned: Option<Amount>,
    /// The category's ledger sum inside the period (transfer legs and
    /// NULL dates excluded, Money's convention — expenses negative);
    /// `None` without a period or a category.
    pub actual: Option<Amount>,
    /// `actual + planned`; `None` whenever either side is.
    pub variance: Option<Amount>,
}

/// The plan-vs-actual report of one budget (Task 011 / BUD-001):
/// every line with its figures plus the budget totals. The totals
/// sum the lines whose figures exist (a period-less or uncategorised
/// line contributes its plan only when the period exists).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct BudgetVariance {
    /// Budget handle (owned `budgets.id`).
    pub budget_id: i64,
    /// ISO period start (inclusive), when set.
    pub start_date: Option<String>,
    /// ISO period end (inclusive), when set.
    pub end_date: Option<String>,
    /// Calendar months the period spans; `None` without a period.
    pub months: Option<i64>,
    /// One entry per budget line, ordered by id.
    pub items: Vec<BudgetVarianceItem>,
    /// Sum of the lines' planned amounts (currency units); `None`
    /// without a period.
    pub planned_total: Option<Amount>,
    /// Sum of the lines' actual amounts; `None` without a period.
    pub actual_total: Option<Amount>,
    /// `actual_total + planned_total`; `None` without a period.
    pub variance_total: Option<Amount>,
}

// ---------------------------------------------------------------------------
// Investments & portfolios (Task 012)
// ---------------------------------------------------------------------------

/// The staleness window (days) of a valuation quote (Task 012 /
/// VAL-001): the latest price observation on or before `as_of` is
/// **stale** when it is older than `as_of − 30 days`. The value is
/// still computed from it (last-valid-quote fallback) but the date is
/// always shown next to it — a stale quote is flagged, never hidden.
pub const STALE_QUOTE_DAYS: i64 = 30;

/// The freshness of the quote behind a position's valuation (Task
/// 012 / VAL-001, T06/T10): which price observation (if any) the
/// latest-valid-quote rule picked for `as_of`.
#[derive(Serialize, Deserialize, ToSchema, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum QuoteStatus {
    /// An observation within [`STALE_QUOTE_DAYS`] of `as_of`.
    Fresh,
    /// The latest observation on or before `as_of` is older than the
    /// staleness window — the value stands, the date is shown.
    Stale,
    /// No observation on or before `as_of` at all: the position is
    /// **incomplete** (value `None`), never silently zero (T10).
    Missing,
}

impl QuoteStatus {
    /// The stable wire/storage spelling (`fresh`, …).
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Fresh => "fresh",
            Self::Stale => "stale",
            Self::Missing => "missing",
        }
    }

    /// Parses a wire spelling case-insensitively; `None` when unknown.
    pub fn from_wire(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "fresh" => Some(Self::Fresh),
            "stale" => Some(Self::Stale),
            "missing" => Some(Self::Missing),
            _ => None,
        }
    }
}

/// A security of the owned registry (Task 012 / SEC-001): the
/// extended instrument record — Money's watchlist flag, bond maturity
/// and coupon rate on top of the domain `Security` fields. The
/// currency is the ISO code (read-only model: there is no input to
/// round-trip a handle through).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedSecurity {
    /// Owned-database handle.
    pub id: i64,
    /// `SEC.hsec` provenance; the ETL re-syncs every field wholesale.
    pub source_id: Option<i64>,
    /// Display name (`SEC.szFull`).
    pub name: String,
    /// Ticker/symbol (`SEC.szSymbol`), when set.
    pub symbol: Option<String>,
    /// ISO code of the quotation currency, when set (never invented).
    pub currency_iso: Option<String>,
    /// Country handle (`SEC.hcntry`), when set.
    pub country: Option<i64>,
    /// Money's watchlist flag (`SEC.fWatch`) — a watched index is
    /// **not** a holding (INV-001).
    pub watchlist: bool,
    /// Bond maturity (`SEC.dtMaturity`), when set.
    pub maturity_date: Option<String>,
    /// Coupon rate in percent (`SEC.dIntRate`), when set.
    pub coupon_rate: Option<f64>,
}

/// One position (Task 012 / PFM-001): a quantity of a security, held
/// in an account or standalone (`account_id` NULL — the real `SOQ`
/// rows 2/4 shape). Quantities are fractional reals (Money's
/// `fFract`), never minor units.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedPosition {
    /// Owned-database handle.
    pub id: i64,
    /// `SOQ.hsoq` provenance; `None` = created inside XMoney (the ETL
    /// re-syncs source rows wholesale and never touches those).
    pub source_id: Option<i64>,
    /// Security handle (owned `securities.id`).
    pub security_id: i64,
    /// Security name (denormalised for the UI).
    pub security_name: String,
    /// Security symbol, when set.
    pub security_symbol: Option<String>,
    /// ISO code of the security's quotation currency, when set.
    pub currency_iso: Option<String>,
    /// Account handle (owned `accounts.id`), when the position is
    /// tied to one.
    pub account_id: Option<i64>,
    /// Account name, when tied.
    pub account_name: Option<String>,
    /// ISO code of the account's currency, when tied (the portfolio
    /// converts into it).
    pub account_currency_iso: Option<String>,
    /// Units held (fractional).
    pub quantity: f64,
}

/// The input of a position create/update (Task 012). Every id is an
/// **owned** handle (unknown handles are rejected); the quantity is
/// finite and non-negative. `account_id` NULL detaches the position
/// from any account (a legitimate source shape).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct PositionInput {
    /// Security handle (owned `securities.id`).
    pub security_id: i64,
    /// Account handle, when the position is held in one.
    pub account_id: Option<i64>,
    /// Units held (fractional, >= 0).
    pub quantity: f64,
}

impl PositionInput {
    /// Validates: finite, non-negative quantity. Shared by the API
    /// (400 mapping) — the 0008 CHECK is the storage-level pin.
    pub fn validate(&self) -> Result<()> {
        if !self.quantity.is_finite() || self.quantity < 0.0 {
            return Err(Error::InvalidParameter(
                "'quantity' must be a finite number >= 0".into(),
            ));
        }
        Ok(())
    }
}

/// The input of a security create (issue #38): the manual registry
/// vocabulary. `name` is trimmed and must be non-empty; duplicate
/// names are rejected by the persistence layer (the #37 currencies
/// precedent — `Error::Conflict` → 409). `currency_id` is an
/// **owned** `currencies.id` or a source handle (the handle wins a
/// tie, the account resolution). The `symbol` is **not** a uniqueness
/// key (the issue's acceptance: the ticker alone is never globally
/// unique — two instruments may share one).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct SecurityInput {
    /// Display name (non-empty after trimming).
    pub name: String,
    /// Ticker/symbol; stored verbatim, `None` allowed.
    #[serde(default)]
    pub symbol: Option<String>,
    /// Quotation currency: owned `currencies.id` or source handle,
    /// resolved on write; `None` = none (never invented).
    #[serde(default)]
    pub currency_id: Option<i64>,
    /// Money's watchlist flag (`SEC.fWatch`), default false.
    #[serde(default)]
    pub watchlist: bool,
    /// Bond maturity, ISO `YYYY-MM-DD`; `None`/blank = none.
    #[serde(default)]
    pub maturity_date: Option<String>,
    /// Coupon rate in percent; `None` = none.
    #[serde(default)]
    pub coupon_rate: Option<f64>,
}

impl SecurityInput {
    /// Validates: non-empty trimmed name, ISO maturity date, finite
    /// coupon rate. Shared by the API (400 mapping) — the 0008/0012
    /// CHECKs are the storage-level pins.
    pub fn validate(&self) -> Result<()> {
        if self.name.trim().is_empty() {
            return Err(Error::InvalidParameter("security name is empty".into()));
        }
        normalise_date(self.maturity_date.clone(), "maturity_date")?;
        if let Some(rate) = self.coupon_rate {
            if !rate.is_finite() {
                return Err(Error::InvalidParameter(
                    "'coupon_rate' must be a finite number".into(),
                ));
            }
        }
        Ok(())
    }
}

/// The valuation quote of a security at `as_of` (Task 012 / PRC-001):
/// the last-valid-quote pick — the newest observation dated on or
/// before `as_of`, never a future price. `source` is the provider id
/// (`SP.src`), `None` on a manual entry.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct SecurityQuote {
    /// The price, in the security's quotation currency (currency
    /// units on the wire).
    pub price: Amount,
    /// ISO date of the observation.
    pub date: String,
    /// Provider id (`SP.src`); `None` = manual entry.
    pub source: Option<i64>,
}

/// One position inside a portfolio valuation (Task 012 / VAL-001,
/// PER-001): the quantity, the quote rule's pick with its freshness,
/// the market value (quantity × quote price, in the security's
/// currency — `None` on a missing quote, T10), the proportionally
/// allocated acquisition cost and the unrealised gain
/// (`value − cost`, `None` whenever either side is).
///
/// `converted_value` is the value in the **account** currency,
/// converted with the newest `fx_rates` entry dated on or before
/// `as_of` (direct or reversed); `fx_missing` flags a conversion that
/// was needed but had no rate — the figure then stands unconverted
/// and visible (the honest gap the coverage matrix asked for).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct PortfolioItem {
    /// Position handle (owned `positions.id`).
    pub position_id: i64,
    /// Security handle (owned `securities.id`).
    pub security_id: i64,
    /// Security name (denormalised for the UI).
    pub security_name: String,
    /// Security symbol, when set.
    pub symbol: Option<String>,
    /// Units held (fractional).
    pub quantity: f64,
    /// Fresh / stale / missing.
    pub quote_status: QuoteStatus,
    /// The quote the rule picked; `None` when missing.
    pub quote: Option<SecurityQuote>,
    /// `quantity × quote price` in the security's currency; `None`
    /// on a missing quote (never zero — T10).
    pub value: Option<Amount>,
    /// Allocated acquisition cost (the security's cost basis split
    /// across its positions by quantity); `None` without investment
    /// details or with a zero total quantity.
    pub cost: Option<Amount>,
    /// `value − cost`; `None` whenever either side is.
    pub gain: Option<Amount>,
    /// The value in the account currency (converted); `None` without
    /// a value, without an account currency, or without a rate.
    pub converted_value: Option<Amount>,
    /// A quote existed and both currencies were known, but no rate
    /// dated on or before `as_of` was found.
    pub fx_missing: bool,
}

/// One account group of a portfolio valuation (Task 012 / PFM-001):
/// the positions held in one account (or, `account_id` NULL, the
/// standalone positions), with the subtotal of the convertible
/// items. The subtotal sums what could be converted; the valuation's
/// `complete` flag says whether anything was left out.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct PortfolioGroup {
    /// Account handle, when the group is an account's; `None` = the
    /// account-less positions.
    pub account_id: Option<i64>,
    /// Account name, when set.
    pub account_name: Option<String>,
    /// ISO code of the account currency, when set — the group's
    /// reporting currency.
    pub currency_iso: Option<String>,
    /// The group's positions, ordered by security name.
    pub items: Vec<PortfolioItem>,
    /// Sum of the items' converted values; `None` when no item could
    /// be converted (an account-less group, or an all-missing one).
    pub subtotal: Option<Amount>,
}

/// The portfolio valuation at one date (Task 012 / VAL-001): every
/// position grouped by account, with the last-valid-quote rule, the
/// FX conversion and the totals. `total` sums the groups' subtotals
/// (best-effort across account currencies, the Task 009 policy);
/// `complete` is true only when **every** item carries a converted
/// value — a missing quote or a missing rate makes the figure
/// incomplete, never silently wrong (T10).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct PortfolioValuation {
    /// ISO date the valuation is struck at (the query's `as_of`).
    pub as_of: String,
    /// One group per account (account-less positions last), accounts
    /// ordered by name.
    pub groups: Vec<PortfolioGroup>,
    /// Sum of the convertible subtotals; `None` when there are no
    /// positions or none is convertible.
    pub total: Option<Amount>,
    /// Whether every item was valued **and** converted.
    pub complete: bool,
}

/// Normalised, validated filters for the portfolio valuation
/// (Task 012): `as_of` is **required** (the UI always sends it —
/// today by default; a missing or malformed one is a 400, the
/// projection idiom).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PortfolioQuery {
    /// ISO date the valuation is struck at (inclusive).
    pub as_of: String,
}

impl PortfolioQuery {
    /// Builds a query from the raw client parameter, validating it.
    pub fn new(as_of: Option<String>) -> Result<Self> {
        let as_of = normalise_date(as_of, "as_of")?
            .ok_or_else(|| Error::InvalidParameter("'as_of' is required".into()))?;
        Ok(Self { as_of })
    }
}

/// Normalised, validated filters for the portfolio **history**
/// (issue #9 / T06): the inclusive ISO range plus the optional
/// account scope. `to` is required and `from <= to` is enforced when
/// `from` is set (the projection idiom); a missing `from` is the
/// "maximum" period — the series then starts at the earliest date
/// the ledger covers (resolved by the persistence layer, never
/// invented here). The UI's period selector computes the range
/// client-side and omits `from` for the maximum window.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PortfolioHistoryQuery {
    /// Inclusive start date (ISO); `None` = the earliest covered date.
    pub from: Option<String>,
    /// Inclusive end date (ISO).
    pub to: String,
    /// Restrict the series to one account, when set.
    pub account: Option<i64>,
}

impl PortfolioHistoryQuery {
    /// Builds a query from the raw client parameters, validating
    /// dates and the range direction.
    pub fn new(
        from: Option<String>,
        to: Option<String>,
        account: Option<i64>,
    ) -> Result<Self> {
        let from = normalise_date(from, "from")?;
        let to = normalise_date(to, "to")?
            .ok_or_else(|| Error::InvalidParameter("'to' is required".into()))?;
        if let Some(from) = &from {
            if from > &to {
                return Err(Error::InvalidParameter(format!(
                    "'from' ({from}) must be <= 'to' ({to})"
                )));
            }
        }
        Ok(Self {
            from,
            to,
            account,
        })
    }
}

/// One price observation (Task 012 / PRC-001): a quote of a security
/// on a date, with its provider (`SP.src`) — or `None` on a manual
/// entry. Observations are append-only history: the ETL re-syncs the
/// source rows wholesale, manual ones are untouched.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedPriceObservation {
    /// Owned-database handle.
    pub id: i64,
    /// `SP.hsp` provenance; `None` = manual entry.
    pub source_id: Option<i64>,
    /// Security handle (owned `securities.id`).
    pub security_id: i64,
    /// Security name (denormalised for the UI).
    pub security_name: String,
    /// Security symbol, when set.
    pub symbol: Option<String>,
    /// ISO observation date.
    pub date: String,
    /// The price, in the security's quotation currency.
    pub price: Amount,
    /// Provider id (`SP.src`); `None` = manual entry.
    pub source: Option<i64>,
    /// Market timestamp of a provider quote (RFC 3339); `None` on
    /// ETL/manual rows (issue #7).
    pub observed_at: Option<String>,
    /// Retrieval timestamp of a provider quote (RFC 3339); `None` on
    /// ETL/manual rows (issue #7).
    pub retrieved_at: Option<String>,
    /// Previous close carried by the provider quote (issue #7);
    /// `None` on ETL/manual rows.
    pub previous_close: Option<Amount>,
    /// The provider name when the row came from a refresh upsert
    /// (issue #7); `None` on ETL/manual rows — it is also the
    /// routing key of the refresh index.
    pub provider_key: Option<String>,
}

/// The input of a manual price entry (Task 012 / PRC-001): the
/// security (owned handle), the ISO date and the price (non-negative).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct PriceObservationInput {
    /// Security handle (owned `securities.id`).
    pub security_id: i64,
    /// ISO observation date.
    pub date: String,
    /// The price, in the security's quotation currency.
    pub price: Amount,
}

impl PriceObservationInput {
    /// Validates: ISO-shaped date, non-negative price. Shared by the
    /// API (400 mapping) — the 0008 CHECKs are the storage-level pins.
    pub fn validate(&self) -> Result<()> {
        normalise_date(Some(self.date.clone()), "date")?
            .ok_or_else(|| Error::InvalidParameter("'date' is required".into()))?;
        if self.price.minor_units() < 0 {
            return Err(Error::InvalidParameter("'price' must be >= 0".into()));
        }
        Ok(())
    }
}

/// Normalised, validated filters for the price-observations list
/// (Task 012 / REP-005): same idiom as [`OccurrenceQuery`] — every
/// filter optional, a reversed range rejected. Observations come
/// back chronologically (the history reading order).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PriceObservationQuery {
    /// Restrict to one security (owned `securities.id`).
    pub security: Option<i64>,
    /// Inclusive start date.
    pub from: Option<String>,
    /// Inclusive end date.
    pub to: Option<String>,
}

impl PriceObservationQuery {
    /// Builds a query from raw client parameters, validating dates.
    pub fn new(
        security: Option<i64>,
        from: Option<String>,
        to: Option<String>,
    ) -> Result<Self> {
        let from = normalise_date(from, "from")?;
        let to = normalise_date(to, "to")?;
        if let (Some(f), Some(t)) = (from.as_deref(), to.as_deref()) {
            if f > t {
                return Err(Error::InvalidParameter(format!(
                    "'from' ({f}) must be <= 'to' ({t})"
                )));
            }
        }
        Ok(Self { security, from, to })
    }
}

// ---------------------------------------------------------------------------
// Market data (EPIC #3 / issue #7): provider listings, quote refresh
// and FX. The port (`crate::market_data`) is provider-neutral; these
// are the owned-database contract around it — listings CRUD, the
// refresh upsert and the freshness reading the service computes.
// ---------------------------------------------------------------------------

/// One provider listing of a security (issue #7): the
/// (security, provider, provider_key) mapping the refresh service
/// resolves before calling the port. `manual = true` marks a
/// user-created mapping (every API write sets it; the column
/// distinguishes future auto-derived ones).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedListing {
    /// Owned-database handle.
    pub id: i64,
    /// Security handle (owned `securities.id`).
    pub security_id: i64,
    /// Security name (denormalised for the UI).
    pub security_name: String,
    /// Security symbol, when set.
    pub symbol: Option<String>,
    /// Provider id (`milano-finanza`, …) — matches the port's
    /// [`ListingRef::provider`](crate::market_data::ListingRef).
    pub provider: String,
    /// Provider instrument key (e.g. the MF `codiceStrumento`).
    pub provider_key: String,
    /// Secondary provider key (e.g. the MF `stockCodeRT`).
    pub provider_key2: Option<String>,
    /// Market identifier centre (Borsa Italiana `MI`, …).
    pub mic: Option<String>,
    /// ISO 4217 quotation currency, when the provider carries none.
    pub currency_iso: Option<String>,
    /// User-created mapping (see [`OwnedListing`]).
    pub manual: bool,
    /// UTC timestamp of the last create/update (RFC 3339).
    pub updated_at: String,
}

/// The input of a listing create/update (issue #7). Validation: the
/// provider and the key are non-empty; the security must exist (the
/// persistence guard answers `Error::NotFound`).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ListingInput {
    /// Security handle (owned `securities.id`).
    pub security_id: i64,
    /// Provider id.
    pub provider: String,
    /// Provider instrument key.
    pub provider_key: String,
    /// Secondary provider key.
    #[serde(default)]
    pub provider_key2: Option<String>,
    /// Market identifier centre.
    #[serde(default)]
    pub mic: Option<String>,
    /// ISO 4217 quotation currency.
    #[serde(default)]
    pub currency_iso: Option<String>,
    /// Marks a user-created mapping; the API writes always set it
    /// `true` (default `false` for direct callers).
    #[serde(default)]
    pub manual: bool,
}

impl ListingInput {
    /// Validates: non-empty provider and provider key.
    pub fn validate(&self) -> Result<()> {
        if self.provider.trim().is_empty() {
            return Err(Error::InvalidParameter("'provider' is required".into()));
        }
        if self.provider_key.trim().is_empty() {
            return Err(Error::InvalidParameter("'provider_key' is required".into()));
        }
        Ok(())
    }
}

/// The input of [`OwnedAccess::record_quote`] (issue #7): one
/// provider quote ready to be upserted into `price_observations`.
/// `date` is the ISO date of `observed_at` (the market timestamp);
/// `provider` is written to `provider_key` — the routing key of the
/// refresh index, keeping ETL rows (`source_id NOT NULL`,
/// `provider_key NULL`) untouched.
#[derive(Clone, Debug, PartialEq)]
pub struct RecordedQuote {
    /// Security handle (owned `securities.id`).
    pub security_id: i64,
    /// The provider name stored in `price_observations.provider_key`.
    pub provider: String,
    /// ISO observation date (the market date of the quote).
    pub date: String,
    /// The quoted price.
    pub price: Amount,
    /// Previous close, when the provider carries one.
    pub previous_close: Option<Amount>,
    /// Market timestamp (RFC 3339), when known.
    pub observed_at: Option<String>,
    /// Retrieval timestamp (RFC 3339), when known.
    pub retrieved_at: Option<String>,
}

/// Per-security quote freshness (issue #7): the latest valid
/// observation and its listing identity. `stale` is
/// **service-computed** (against the configured window) — the
/// persistence leaves it `false`.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedQuoteStatus {
    /// Security handle (owned `securities.id`).
    pub security_id: i64,
    /// Security name.
    pub security_name: String,
    /// Security symbol, when set.
    pub symbol: Option<String>,
    /// The listing provider, when a listing exists.
    pub provider: Option<String>,
    /// The listing provider key, when a listing exists.
    pub provider_key: Option<String>,
    /// Date of the latest valid observation.
    pub last_date: Option<String>,
    /// Latest valid price.
    pub last_price: Option<Amount>,
    /// Previous close of the latest quote, when carried.
    pub previous_close: Option<Amount>,
    /// Market timestamp of the latest quote, when known.
    pub observed_at: Option<String>,
    /// Retrieval timestamp of the latest quote, when known.
    pub retrieved_at: Option<String>,
    /// True once `retrieved_at` is older than the configured stale
    /// window (or there is no quote at all).
    pub stale: bool,
}

/// Which provider the service is configured with (issue #7): the
/// acceptance criteria demand an offline-usable mode —
/// `configured: false` with the last quotes and their dates is the
/// documented behaviour, never an error.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ProviderSummary {
    /// False when no provider is wired (fresh/offline installs).
    pub configured: bool,
    /// The provider id when configured.
    pub name: Option<String>,
    /// TTL of the in-process quote cache, seconds.
    pub ttl_secs: u64,
    /// Minimum spacing between provider calls, seconds.
    pub rate_limit_secs: u64,
    /// A quote older than this is flagged stale, seconds.
    pub stale_after_secs: u64,
}

/// The outcome of one listing in a refresh run (issue #7):
/// - `refreshed` — fetched from the provider and recorded;
/// - `cached` — served from the TTL cache (no provider call);
/// - `deduped` — another in-flight run is serving this listing;
/// - `rate_limited` — the call window is not elapsed; the last valid
///   quote is carried;
/// - `stale` — the provider failed and the last valid quote is
///   carried (with `error`);
/// - `failed` — nothing to carry (no prior observation);
/// - `unconfigured` — no provider is wired.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct QuoteRefreshOutcome {
    /// Security handle.
    pub security_id: i64,
    /// Security name.
    pub security_name: String,
    /// The listing provider.
    pub provider: String,
    /// The listing provider key.
    pub provider_key: String,
    /// The outcome kind (see [`QuoteRefreshOutcome`]).
    pub kind: String,
    /// The carried quote price, when one exists (refreshed / cached
    /// / rate_limited / stale / deduped outcomes).
    pub price: Option<Amount>,
    /// Its market timestamp, when known.
    pub observed_at: Option<String>,
    /// Its retrieval timestamp, when known.
    pub retrieved_at: Option<String>,
    /// The `MarketDataError` code when the provider failed
    /// (stale / failed / rate_limited outcomes).
    pub error: Option<String>,
}

/// The refresh report (issue #7): every listing considered, in
/// listing order, with its outcome. The service also keeps the last
/// report and exposes it through
/// [`QuoteStatusReport::last_refresh`].
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct RefreshReport {
    /// UTC timestamp of the run (RFC 3339).
    pub at: String,
    /// One outcome per listing.
    pub outcomes: Vec<QuoteRefreshOutcome>,
}

/// The freshness report (issue #7): one [`OwnedQuoteStatus`] per security
/// with a listing or an observation, the provider summary and the
/// last refresh report. This is what the dashboard reads offline —
/// every quote carries its date and validity.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct QuoteStatusReport {
    /// The provider configuration.
    pub provider: ProviderSummary,
    /// One row per security with a listing or an observation,
    /// ordered by security name.
    pub quotes: Vec<OwnedQuoteStatus>,
    /// The last refresh report, when one ran in this process.
    pub last_refresh: Option<RefreshReport>,
}

/// The input of a provider history backfill (issue #7): the
/// security plus the optional inclusive ISO range.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct QuoteHistoryInput {
    /// Security handle (owned `securities.id`).
    pub security_id: i64,
    /// Inclusive start date.
    #[serde(default)]
    pub from: Option<String>,
    /// Inclusive end date.
    #[serde(default)]
    pub to: Option<String>,
}

impl QuoteHistoryInput {
    /// Validates: ISO-shaped dates, `from <= to` when both given
    /// (the same idiom as [`PriceObservationQuery::new`]).
    pub fn validate(&self) -> Result<()> {
        let from = normalise_date(self.from.clone(), "from")?;
        let to = normalise_date(self.to.clone(), "to")?;
        if let (Some(f), Some(t)) = (from.as_deref(), to.as_deref()) {
            if f > t {
                return Err(Error::InvalidParameter(format!(
                    "'from' ({f}) must be <= 'to' ({t})"
                )));
            }
        }
        Ok(())
    }
}

/// The backfill report (issue #7): how many closes were recorded and
/// the covered date range.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct QuoteHistoryReport {
    /// Security handle.
    pub security_id: i64,
    /// Number of recorded observations (one close per date).
    pub recorded: usize,
    /// Earliest date recorded by this run.
    pub first: Option<String>,
    /// Latest date recorded by this run.
    pub last: Option<String>,
}

/// One FX rate (issue #7): the port's `fx` result wrapped with the
/// provider that produced it. `rate: None` = the provider answered
/// `Ok(None)` (the pair is unknown to it) — not an error.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct FxQuote {
    /// Source currency (ISO 4217).
    pub from: String,
    /// Target currency (ISO 4217).
    pub to: String,
    /// The requested date, when dated.
    pub on: Option<String>,
    /// The rate (1 unit `from` = `rate` units `to`); `None` = the
    /// provider does not know the pair.
    pub rate: Option<f64>,
    /// The provider id when wired.
    pub provider: Option<String>,
}

/// One investment transaction (Task 012 / INV-001): a ledger
/// transaction that moved a security, with its `TRN_INV` details —
/// the position's expansion into transactions PFM-001 asks for. The
/// amount/currency are the transaction's own (the account ledger);
/// price/quantity/commission/lot are the investment details.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedInvestmentTransaction {
    /// The ledger transaction (owned `transactions.id`).
    pub transaction_id: i64,
    /// `TRN.htrn` provenance; `None` = created inside XMoney.
    pub source_id: Option<i64>,
    /// ISO transaction date, when set.
    pub date: Option<String>,
    /// Free-text memo, when set.
    pub memo: Option<String>,
    /// The transaction's ledger amount (currency units).
    pub amount: Amount,
    /// ISO code of the account currency, when set.
    pub currency_iso: Option<String>,
    /// The per-unit price (`TRN_INV.dPrice`).
    pub price: Amount,
    /// The quantity moved (`TRN_INV.qty`, fractional).
    pub quantity: f64,
    /// The commission (`TRN_INV.amtCmn`), when set.
    pub commission: Option<Amount>,
    /// The lot id (`TRN_INV.lott`), when set.
    pub lot: Option<i64>,
    /// The event kind: `"buy"`, `"sell"` or `"transfer"` — the
    /// replay's derivation (issue #9): the transfer pair wins over
    /// the amount sign, the sign wins over the buy default, and both
    /// legs of a pair are transfers. The history chart's markers key
    /// on it (a transfer moves lots between accounts; it is neither
    /// a purchase nor a sale).
    pub kind: String,
}

/// Adds `months` calendar months to an ISO date, clamping the day of
/// month to the target month's last day (Money's invalid-day rule,
/// BIL-001: `2026-01-31 + 1 month → 2026-02-28`). Pure proleptic
/// Gregorian civil arithmetic — no calendar crate. The occurrence grid
/// is anchored at `start_date`, so clamping never shifts the anchor:
/// a 31st-of-the-month rule keeps landing on the 31st in long months.
pub fn add_months(date: &str, months: i64) -> Result<String> {
    let bytes = date.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes[..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..10].iter().all(u8::is_ascii_digit)
    {
        return Err(Error::InvalidParameter(format!(
            "date must be ISO YYYY-MM-DD (got '{date}')"
        )));
    }
    let year: i64 = date[..4].parse().expect("4 digits");
    let month: i64 = date[5..7].parse().expect("2 digits");
    let day: i64 = date[8..10].parse().expect("2 digits");
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return Err(Error::InvalidParameter(format!(
            "date out of range (got '{date}')"
        )));
    }
    let total = year * 12 + (month - 1) + months;
    let new_year = total.div_euclid(12);
    let new_month = total.rem_euclid(12) + 1;
    if !(0..=9999).contains(&new_year) {
        return Err(Error::InvalidParameter(format!(
            "date overflows the supported range (got '{date}' + {months} months)"
        )));
    }
    let new_day = day.min(days_in_month(new_year, new_month));
    Ok(format!("{new_year:04}-{new_month:02}-{new_day:02}"))
}

/// The length of a proleptic Gregorian month (leap-year aware).
fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ => {
            if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 {
                29
            } else {
                28
            }
        }
    }
}

/// A currency as stored in the owned database (issue #1, empty first
/// run): `source_id` is nullable — `NULL` marks a row created inside
/// XMoney (the ETL's `CRNC` family re-syncs only sourced rows).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct OwnedCurrency {
    /// Owned-database handle.
    pub id: i64,
    /// `CRNC.hcrnc` provenance; `None` = created inside XMoney.
    pub source_id: Option<i64>,
    /// Display name (`CRNC.szName`).
    pub name: String,
    /// ISO code (`CRNC.szIsoCode`), when known.
    pub iso_code: Option<String>,
    /// Currency symbol (`CRNC.szSymbol`), when known.
    pub symbol: Option<String>,
    /// How many accounts use the currency (delete policy input, same
    /// family as the categories'/payees' referencing counts).
    pub account_count: i64,
}

/// The input of a currency create (issue #1): the name is trimmed and
/// must be non-empty. No update/delete endpoints yet — a currency is
/// a ledger-wide identity, and the empty-first-run scope only needs
/// the *setup* half.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct CurrencyInput {
    /// Display name (non-empty after trimming).
    pub name: String,
    /// ISO code (e.g. `EUR`); stored verbatim, `None` allowed.
    #[serde(default)]
    pub iso_code: Option<String>,
    /// Symbol (e.g. `€`); stored verbatim, `None` allowed.
    #[serde(default)]
    pub symbol: Option<String>,
}

/// The input of a transaction create/update (issue #1, manual entry):
/// the register's write path. `account_id` is an **owned** handle; the
/// amount is in the account's currency units with Money's sign
/// convention (expenses negative); the date is an ISO `YYYY-MM-DD`
/// (validated like every other date input). `source_id` stays `NULL`
/// and the status is seeded `uncleared` — the ETL never touches
/// user-created rows (ADR-016/018 policy).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct TransactionInput {
    /// Account handle (owned `accounts.id`).
    pub account_id: i64,
    /// Category handle (owned `categories.id`), when set.
    #[serde(default)]
    pub category_id: Option<i64>,
    /// Payee handle (owned `payees.id`), when set.
    #[serde(default)]
    pub payee_id: Option<i64>,
    /// ISO date `YYYY-MM-DD`; `None` = undated (sorts last, like the
    /// source's sentinel row).
    #[serde(default)]
    pub date: Option<String>,
    /// Amount in the account currency (currency units; sign is the
    /// user's — Money's convention keeps expenses negative).
    pub amount: Amount,
    /// Free-text memo, when set.
    #[serde(default)]
    pub memo: Option<String>,
    /// Classification-1 item handle (owned
    /// `classification_items.id`, issue #30), when set.
    #[serde(default)]
    pub classification_1_id: Option<i64>,
    /// Classification-2 item handle, when set.
    #[serde(default)]
    pub classification_2_id: Option<i64>,
}

/// The owned-database port: implemented by the persistence adapter,
/// consumed by the API. Migration *application* is a lifecycle operation
/// on the concrete adapter (performed when it is opened); the port only
/// reports state and — since Task 006 — manages the account write path,
/// and since Task 007 the transaction register (filters, status, splits)
/// and since Task 010 the recurrence family, since Task 011 the
/// budgets, since Task 012 the investments & portfolios, since
/// issue #1 the currencies and the manual transaction entry, and
/// since issue #30 the classification vocabulary.
pub trait OwnedAccess: Send + Sync {
    /// Returns the current snapshot (version, migrations, row counts).
    fn info(&self) -> Result<OwnedInfo>;

    /// Every account with its computed balance, ordered by name.
    fn accounts(&self) -> Result<Vec<OwnedAccount>>;

    /// Every currency with its provenance and referencing-account count
    /// (issue #1): sourced rows first-class, XMoney-created rows
    /// (`source_id IS NULL`) included.
    fn owned_currencies(&self) -> Result<Vec<OwnedCurrency>>;

    /// Creates a currency inside XMoney (`source_id` stays `NULL`).
    fn create_currency(&self, input: &CurrencyInput) -> Result<OwnedCurrency>;

    /// Creates an account inside XMoney (`source_id` stays `NULL`).
    fn create_account(&self, input: &AccountInput) -> Result<OwnedAccount>;

    /// Replaces the managed fields of an account (full replace).
    fn update_account(&self, id: i64, input: &AccountInput) -> Result<OwnedAccount>;

    /// Closes (stamps `closed_on`) or reopens an account; the row and its
    /// transactions are never removed.
    fn set_account_closed(&self, id: i64, closed: bool) -> Result<OwnedAccount>;

    /// One page of the owned register (Task 007): newest first, NULL
    /// dates last, transfer counterparts resolved.
    fn owned_transactions(&self, query: &OwnedTransactionQuery) -> Result<OwnedTransactionPage>;

    /// Every category with its owned handle (the register's filter
    /// dropdowns and the categories page).
    fn owned_categories(&self) -> Result<Vec<OwnedCategory>>;

    /// Every payee with its owned handle (the register's filter
    /// dropdowns and the categories page).
    fn owned_payees(&self) -> Result<Vec<OwnedPayee>>;

    /// Creates a category inside XMoney (`source_id` stays `NULL`;
    /// the ETL never touches it).
    fn create_category(&self, input: &CategoryInput) -> Result<OwnedCategory>;

    /// Replaces the managed fields of a category (full replace,
    /// including a parent move with a cycle guard).
    fn update_category(&self, id: i64, input: &CategoryInput) -> Result<OwnedCategory>;

    /// Removes a category; a category still in use (transactions,
    /// splits, budget items, children, SIC mappings) is a conflict.
    fn delete_category(&self, id: i64) -> Result<()>;

    /// Every category group with its counts (issue #28): sourced
    /// groups first-class, XMoney-created groups (`source_id IS
    /// NULL`) included.
    fn owned_groups(&self) -> Result<Vec<OwnedGroup>>;

    /// Creates a group inside XMoney (`source_id` stays `NULL`).
    fn create_group(&self, input: &GroupInput) -> Result<OwnedGroup>;

    /// Replaces a group's name (full replace).
    fn update_group(&self, id: i64, input: &GroupInput) -> Result<OwnedGroup>;

    /// Removes a group: its categories are **unassigned**
    /// (`group_id` NULL), never deleted.
    fn delete_group(&self, id: i64) -> Result<()>;

    /// Every classification dimension with its item count
    /// (issue #30): sourced dimensions first-class, XMoney-created
    /// dimensions (`source_id IS NULL`) included, ordered by slot
    /// then name.
    fn owned_classifications(&self) -> Result<Vec<OwnedClassification>>;

    /// Creates a classification dimension inside XMoney
    /// (`source_id` stays `NULL`; slot stays `NULL`).
    fn create_classification(&self, input: &ClassificationInput) -> Result<OwnedClassification>;

    /// Replaces a dimension's name (full replace).
    fn update_classification(&self, id: i64, input: &ClassificationInput) -> Result<OwnedClassification>;

    /// Removes a dimension; a dimension that still has items is a
    /// conflict (the items' `NOT NULL` FK — contrast groups'
    /// unassign-then-delete).
    fn delete_classification(&self, id: i64) -> Result<()>;

    /// Every classification item with its counts (issue #30),
    /// ordered by name within the vocabulary (the UI groups them by
    /// dimension and rebuilds the tree client-side).
    fn owned_classification_items(&self) -> Result<Vec<OwnedClassificationItem>>;

    /// Creates an item inside XMoney (`source_id` stays `NULL`;
    /// the level is recomputed).
    fn create_classification_item(&self, input: &ClassificationItemInput) -> Result<OwnedClassificationItem>;

    /// Replaces an item's managed fields (full replace: name,
    /// dimension and parent — a cross-dimension move is allowed when
    /// the parent sits in the target dimension or is `None`; the
    /// subtree is cycle-guarded, the levels recomputed).
    fn update_classification_item(&self, id: i64, input: &ClassificationItemInput) -> Result<OwnedClassificationItem>;

    /// Removes an item: transactions assigned through it (both
    /// columns) are **unassigned** and its children are promoted to
    /// roots — never a conflict (the group precedent).
    fn delete_classification_item(&self, id: i64) -> Result<()>;

    /// Creates a payee inside XMoney (`source_id` stays `NULL`).
    fn create_payee(&self, input: &PayeeInput) -> Result<OwnedPayee>;

    /// Replaces the managed fields of a payee (full replace).
    fn update_payee(&self, id: i64, input: &PayeeInput) -> Result<OwnedPayee>;

    /// Removes a payee; a payee referenced by transactions is a conflict.
    fn delete_payee(&self, id: i64) -> Result<()>;

    /// Every SIC → category mapping, ordered by code (read-only).
    fn sic_mappings(&self) -> Result<Vec<SicMapping>>;

    /// The per-year income/expense/net aggregates of the owned ledger
    /// (Task 009), newest year first — the same exclusions
    /// `v_RENDCONTO_ANNUALE` applies.
    fn annual_reports(&self) -> Result<Vec<AnnualReport>>;

    /// A flow report over the ledger (issue #19): rows grouped by
    /// month/category/payee/account/group within the filters, optional
    /// base-currency conversion with the dated rate of each flow,
    /// exclusion counters and a completeness flag.
    fn report_activity(&self, query: &ReportActivityQuery) -> Result<ReportActivity>;

    /// A position report (issue #19): the per-account balances
    /// replayed up to the as-of date, converted with the newest rate
    /// effective on that date.
    fn report_balances(&self, query: &ReportBalancesQuery) -> Result<ReportBalances>;

    /// The net-worth snapshot (issue #20): per-account cash (the #19
    /// ledger replay — negative cash is a liability) merged once with
    /// the T02 holdings valuation at the same date, assets/liabilities
    /// split, optional base-currency conversion at the as-of rate.
    fn report_net_worth(&self, query: &ReportNetWorthQuery) -> Result<ReportNetWorth>;

    /// The net-worth history (issue #20): one month-end snapshot per
    /// month over `[from, to]`, the month ends capped at `to` (a
    /// partial month is the capped last bar — never interpolated).
    fn report_net_worth_history(
        &self,
        query: &ReportNetWorthHistoryQuery,
    ) -> Result<ReportNetWorthHistory>;

    /// The account-balances report (issue #21): the net-worth
    /// snapshot's rows partitioned into the bank/cash → investment →
    /// credit → other groups, each with its subtotal, plus the
    /// snapshot's totals (an investment account's cash and securities
    /// legs stay separate inside the row — no duplication).
    fn report_account_balances(
        &self,
        query: &ReportAccountBalancesQuery,
    ) -> Result<ReportAccountBalances>;

    /// The account history (issue #21): one month-end snapshot per
    /// month over `[from, to]` (the net-worth history's grid), one
    /// series per selected account — each point is the account's
    /// cash+securities value at that date.
    fn report_account_history(&self, query: &ReportAccountHistoryQuery)
        -> Result<ReportAccountHistory>;

    /// Sets the clearing status of a transaction (Task 007).
    fn set_transaction_status(&self, id: i64, status: TransactionStatus) -> Result<OwnedTransaction>;

    /// Creates a transaction inside XMoney (issue #1, manual entry):
    /// `source_id` stays `NULL`, the status is seeded `uncleared`.
    fn create_transaction(&self, input: &TransactionInput) -> Result<OwnedTransaction>;

    /// Replaces the managed fields of a transaction (full replace; the
    /// status is *not* a managed field here — it has its own endpoint).
    fn update_transaction(&self, id: i64, input: &TransactionInput) -> Result<OwnedTransaction>;

    /// The splits of a transaction, oldest first.
    fn transaction_splits(&self, transaction_id: i64) -> Result<Vec<TransactionSplit>>;

    /// Adds a split to a transaction.
    fn add_split(&self, transaction_id: i64, input: &SplitInput) -> Result<TransactionSplit>;

    /// Removes a split (the transaction itself is never removed).
    fn remove_split(&self, split_id: i64) -> Result<()>;

    /// Every recurrence rule, ordered by account name then start date
    /// (Task 010).
    fn recurrences(&self) -> Result<Vec<OwnedRecurrence>>;

    /// Creates a recurrence rule inside XMoney (`source_id` stays
    /// `NULL`) and materialises its occurrence grid.
    fn create_recurrence(&self, input: &RecurrenceInput) -> Result<OwnedRecurrence>;

    /// Replaces the managed fields of a rule (full replace; `paused`
    /// is untouched). The rule's **pending** occurrences are dropped
    /// and the grid re-materialised — recorded/skipped ones survive.
    fn update_recurrence(&self, id: i64, input: &RecurrenceInput) -> Result<OwnedRecurrence>;

    /// Pauses (hides the rule's occurrences from the schedule) or
    /// resumes it; the row and its recorded transactions never move.
    fn set_recurrence_paused(&self, id: i64, paused: bool) -> Result<OwnedRecurrence>;

    /// Removes a rule; its occurrences go with it (`ON DELETE CASCADE`).
    fn delete_recurrence(&self, id: i64) -> Result<()>;

    /// The occurrences (materialising the grid first), oldest first,
    /// paused rules excluded.
    fn occurrences(&self, query: &OccurrenceQuery) -> Result<Vec<OwnedOccurrence>>;

    /// Moves a pending occurrence or flips it between pending and
    /// skipped (Task 010).
    fn update_occurrence(&self, id: i64, input: &OccurrenceInput) -> Result<OwnedOccurrence>;

    /// Records a pending occurrence: creates the transaction (the
    /// first user-created one — `source_id` stays `NULL`, status
    /// defaults to `uncleared`) and marks the occurrence recorded.
    /// A recorded occurrence is a conflict.
    fn record_occurrence(&self, id: i64) -> Result<OwnedTransaction>;

    /// The cash-flow projection for one account and period
    /// (Task 010 / BIL-002): balance at `from` + scheduled flows.
    fn cash_flow_projection(&self, query: &ProjectionQuery) -> Result<CashFlowProjection>;

    /// Every budget with its items, ordered by id (Task 011).
    fn budgets(&self) -> Result<Vec<OwnedBudget>>;

    /// Creates a budget inside XMoney (`source_id` stays `NULL`).
    fn create_budget(&self, input: &BudgetInput) -> Result<OwnedBudget>;

    /// Replaces the name/period of a budget (full replace; the items
    /// are untouched).
    fn update_budget(&self, id: i64, input: &BudgetInput) -> Result<OwnedBudget>;

    /// Removes a budget; its items go with it (`ON DELETE CASCADE`).
    fn delete_budget(&self, id: i64) -> Result<()>;

    /// The plan-vs-actual report of a budget (Task 011 / BUD-001).
    fn budget_variance(&self, id: i64) -> Result<BudgetVariance>;

    /// Adds a budget line (the budget must exist).
    fn create_budget_item(&self, input: &BudgetItemInput) -> Result<OwnedBudgetItem>;

    /// Replaces the managed fields of a budget line (full replace).
    fn update_budget_item(&self, id: i64, input: &BudgetItemInput) -> Result<OwnedBudgetItem>;

    /// Removes a budget line.
    fn delete_budget_item(&self, id: i64) -> Result<()>;

    /// Every security of the owned registry (Task 012), ordered by
    /// name — the instrument table of the investments page.
    fn securities(&self) -> Result<Vec<OwnedSecurity>>;

    /// Creates a security inside XMoney (issue #38): `source_id`
    /// stays `NULL` and the ETL's wholesale re-sync never touches
    /// it (the accounts/currencies precedent). Creating the security
    /// alone creates no holdings and no cash movements.
    fn create_security(&self, input: &SecurityInput) -> Result<OwnedSecurity>;

    /// Every position (Task 012), with its security and account
    /// names resolved; ordered by security name.
    fn positions(&self) -> Result<Vec<OwnedPosition>>;

    /// Creates a position (Task 012): the security (and, when given,
    /// the account) must exist; the quantity validates.
    fn create_position(&self, input: &PositionInput) -> Result<OwnedPosition>;

    /// Replaces the managed fields of a position (full replace:
    /// security, account, quantity).
    fn update_position(&self, id: i64, input: &PositionInput) -> Result<OwnedPosition>;

    /// Removes a position. A source row removed this way is re-seeded
    /// by the next ETL run (the documented delete policy — the same
    /// one categories/payees follow).
    fn delete_position(&self, id: i64) -> Result<()>;

    /// The portfolio valuation at `query.as_of` (Task 012 /
    /// VAL-001): positions grouped by account, last-valid-quote
    /// valuation, FX conversion, totals and the completeness flag.
    fn portfolio(&self, query: &PortfolioQuery) -> Result<PortfolioValuation>;

    /// The price observations matching `query` (Task 012 / REP-005),
    /// chronologically, with the security names resolved.
    fn price_observations(&self, query: &PriceObservationQuery) -> Result<Vec<OwnedPriceObservation>>;

    /// Records a manual price entry (Task 012 / PRC-001): the
    /// security must exist; date and price validate.
    fn create_price_observation(&self, input: &PriceObservationInput) -> Result<OwnedPriceObservation>;

    /// Removes a price observation (any row — a source row is
    /// re-seeded by the next ETL run, the documented delete policy).
    fn delete_price_observation(&self, id: i64) -> Result<()>;

    /// The investment transactions of one security (or of all, when
    /// `security` is `None`) with their `TRN_INV` details (Task
    /// 012 / INV-001), newest first.
    fn investment_transactions(&self, security: Option<i64>) -> Result<Vec<OwnedInvestmentTransaction>>;

    /// The holdings report at `query.as_of` (EPIC #3 / issue #6,
    /// ADR-030): the FIFO lot engine replayed from the ledger, the
    /// per-`(security, account)` positions, the consolidated
    /// per-security view and the cost-weighted totals. Positions whose
    /// ledger cannot be replayed keep the positions-table fallback,
    /// flagged (`complete: false`).
    fn holdings(&self, query: &PortfolioQuery) -> Result<HoldingsReport>;

    /// The portfolio **history** series (issue #9 / T06): the
    /// cost-weighted totals replayed at every grid date of
    /// `[from, to]`, optionally scoped to one account. The grid is
    /// transaction dates ∪ observation dates ∪ the endpoints (capped
    /// by even thinning of the observation dates) — every plotted
    /// date is a date something happened or a price was observed, and
    /// the chart never interpolates across unknown coverage. An empty
    /// portfolio at a date is the honest zero; an unvaluable figure
    /// stays `None` (the partial-coverage label).
    fn portfolio_history(&self, query: &PortfolioHistoryQuery) -> Result<PortfolioHistory>;

    /// The lot history of one security at `query.as_of` (issue #6):
    /// every lot the replay touched — open, partially consumed **and
    /// closed** (closed positions are retained in history) — in
    /// creation order, with the account names resolved. The security
    /// must exist (`Error::NotFound` otherwise).
    fn lot_history(&self, security_id: i64, query: &PortfolioQuery) -> Result<Vec<HoldingLot>>;

    /// The provider listings (issue #7), with the security names
    /// resolved, ordered by security name then provider.
    fn listings(&self) -> Result<Vec<OwnedListing>>;

    /// Creates a listing (issue #7): the security must exist; the
    /// provider and key validate. Re-creating the same
    /// (security, provider, provider_key) **updates** the mapping
    /// (the unique index routes it) — idempotent.
    fn create_listing(&self, input: &ListingInput) -> Result<OwnedListing>;

    /// Replaces the managed fields of a listing (full replace:
    /// security, provider, keys, mic, currency).
    fn update_listing(&self, id: i64, input: &ListingInput) -> Result<OwnedListing>;

    /// Removes a listing (the recorded observations stay — they are
    /// history, refreshed rows included).
    fn delete_listing(&self, id: i64) -> Result<()>;

    /// Upserts one provider quote into `price_observations` (issue
    /// #7): routed through the refresh index
    /// `(security_id, date, provider_key) WHERE provider_key IS NOT
    /// NULL`, so ETL rows (`source_id NOT NULL`) and manual entries
    /// (`provider_key NULL`) are untouched. Returns the stored row.
    fn record_quote(&self, quote: &RecordedQuote) -> Result<OwnedPriceObservation>;

    /// Backfills a provider history (issue #7): records the CLOSE of
    /// every point as one price observation per date (the same
    /// refresh routing), returning the recorded count. The security
    /// must exist.
    fn record_history(
        &self,
        security_id: i64,
        provider: &str,
        points: &[HistoryPoint],
    ) -> Result<usize>;

    /// The per-security quote freshness (issue #7): the latest valid
    /// observation per security that has a listing **or** an
    /// observation, with the listing identity (first by id) when one
    /// exists. `stale` is left `false` — the service computes it
    /// against the configured window.
    fn quote_status(&self, security: Option<i64>) -> Result<Vec<OwnedQuoteStatus>>;
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn add_months_steps_the_grid() {
        assert_eq!(add_months("2026-01-15", 1).unwrap(), "2026-02-15");
        assert_eq!(add_months("2026-01-15", 3).unwrap(), "2026-04-15");
        assert_eq!(add_months("2026-01-15", 12).unwrap(), "2027-01-15");
        assert_eq!(add_months("2026-12-31", 1).unwrap(), "2027-01-31");
        assert_eq!(add_months("2026-01-15", 0).unwrap(), "2026-01-15");
    }

    #[test]
    fn add_months_clamps_invalid_days() {
        // BIL-001's invalid-day rule: the anchor day is preserved in
        // long months, clamped in short ones.
        assert_eq!(add_months("2026-01-31", 1).unwrap(), "2026-02-28");
        assert_eq!(add_months("2024-01-31", 1).unwrap(), "2024-02-29"); // leap
        assert_eq!(add_months("2026-01-31", 2).unwrap(), "2026-03-31"); // no drift
        assert_eq!(add_months("2026-05-31", 1).unwrap(), "2026-06-30");
        assert_eq!(add_months("2026-01-30", 1).unwrap(), "2026-02-28");
    }

    #[test]
    fn add_months_rejects_bad_dates() {
        assert!(add_months("2026-13-01", 1).is_err());
        assert!(add_months("2026-00-10", 1).is_err());
        assert!(add_months("2026-1-5", 1).is_err());
        assert!(add_months("2026-01-32", 1).is_err());
        assert!(add_months("not-a-date", 1).is_err());
        assert!(add_months("9999-12-31", 24).is_err()); // overflow guard
    }

    #[test]
    fn recurrence_input_rejects_reversed_dates() {
        let mut input = RecurrenceInput {
            account_id: 1,
            category_id: None,
            payee_id: None,
            amount: Amount::zero(),
            vat: None,
            memo: None,
            frequency: RecurrenceFrequency::Monthly,
            start_date: "2026-02-01".into(),
            end_date: Some("2026-01-01".into()),
        };
        assert!(input.validate().is_err());
        input.end_date = Some("2026-02-01".into());
        assert!(input.validate().is_ok());
        input.start_date = "2026-2-1".into();
        assert!(input.validate().is_err());
    }

    #[test]
    fn occurrence_input_needs_a_field() {
        let empty = || OccurrenceInput {
            due_date: None,
            status: None,
            account_id: None,
            category_id: None,
            payee_id: None,
            amount: None,
            memo: None,
            confirmed: None,
        };
        assert!(empty().validate().is_err());
        assert!(
            OccurrenceInput {
                due_date: Some("2026-02-01".into()),
                ..empty()
            }
            .validate()
            .is_ok()
        );
        assert!(
            OccurrenceInput {
                due_date: Some("2026-02-1".into()),
                ..empty()
            }
            .validate()
            .is_err()
        );
        // The review fields (issue #34) each count as «a field».
        assert!(
            OccurrenceInput {
                amount: Some(Amount::from_currency_units(1.0)),
                ..empty()
            }
            .validate()
            .is_ok()
        );
        assert!(
            OccurrenceInput {
                confirmed: Some(true),
                ..empty()
            }
            .validate()
            .is_ok()
        );
    }

    #[test]
    fn projection_query_requires_everything() {
        assert!(ProjectionQuery::new(Some(1), Some("2026-01-01".into()), None).is_err());
        assert!(ProjectionQuery::new(None, Some("2026-01-01".into()), Some("2026-02-01".into())).is_err());
        assert!(ProjectionQuery::new(Some(1), Some("2026-02-01".into()), Some("2026-01-01".into())).is_err());
        let q = ProjectionQuery::new(Some(1), Some("2026-01-01".into()), Some("2026-12-31".into())).unwrap();
        assert_eq!(q.account, 1);
    }
}
