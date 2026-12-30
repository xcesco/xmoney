//! The reporting calculations contract (EPIC #27 / issues #19–#21 —
//! ADR-037, ADR-039, ADR-040).
//!
//! Two axes stay separate, as the issue requires:
//!
//! * **flow reports** — period activity over the ledger
//!   ([`ReportActivityQuery`] → [`ReportActivity`]): income/expenses/net
//!   grouped by month, category, payee, account or category group,
//!   optionally converted to a base currency with the dated rate of
//!   *each flow*;
//! * **position reports** — as-of values
//!   ([`ReportBalancesQuery`] → [`ReportBalances`]): the per-account
//!   balance replayed up to a date, converted at the rate of *that
//!   date* (a valuation, not a flow).
//!
//! Issue #20 adds the **net-worth** position reports (ADR-039): the
//! as-of snapshot ([`ReportNetWorthQuery`] → [`ReportNetWorth`]) and
//! the month-end history ([`ReportNetWorthHistoryQuery`] →
//! [`ReportNetWorthHistory`]). Both merge the two valuation worlds
//! *once each*: the cash side is the #19 ledger replay per account
//! (negative balances are liabilities), the securities side is the
//! T02 holdings valuation at the same date (converted into the
//! account's currency). No backfill: every past date replays its own
//! transactions and quotes.
//!
//! Issue #21 adds the **account** reports (ADR-040) on the same
//! cores: the grouped balances
//! ([`ReportAccountBalancesQuery`] → [`ReportAccountBalances`])
//! partition the snapshot's rows into the bank/cash → investment →
//! credit → other groups with subtotals, and the per-account
//! history ([`ReportAccountHistoryQuery`] → [`ReportAccountHistory`])
//! folds one month-end snapshot per month over the selection — no
//! third engine, and the account detail fields (`customer_ref`,
//! `credit_limit`, `opening_balance`) ride the owned accounts read
//! model, not a report.
//!
//! The securities side of the position axis reuses the portfolio
//! history/valuation core (`crate::owned::PortfolioHistoryQuery` and
//! friends) — no second valuation engine.
//!
//! The classification rules (transfers, opening balances, splits,
//! refunds, investment principal, fees, voided and undated entries)
//! live in ADR-037 and in the schema doc; the SQL lives in
//! `xmoney-persistence` (`reports.rs`).
//!
//! Money's sign convention applies everywhere: `income` ≥ 0,
//! `expenses` ≤ 0 (the sum of the negative amounts), `net` the raw
//! sum.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::owned::AccountKind;
use crate::repository::normalise_date;
use crate::{Error, Result};

/// How a flow report groups its rows.
#[derive(Serialize, Deserialize, ToSchema, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ReportGroupBy {
    /// One row per month (`YYYY-MM`, from the transaction date).
    Month,
    /// One row per category (the `NULL`-category bucket included).
    Category,
    /// One row per payee (the `NULL`-payee bucket included).
    Payee,
    /// One row per account.
    Account,
    /// One row per category group (`categories.group_id`, the
    /// `NULL`-group bucket included).
    Group,
}

impl ReportGroupBy {
    /// The stable wire spelling (`month`, `category`, …).
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Month => "month",
            Self::Category => "category",
            Self::Payee => "payee",
            Self::Account => "account",
            Self::Group => "group",
        }
    }

    /// Parses a wire spelling case-insensitively; `None` when unknown.
    pub fn from_wire(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "month" => Some(Self::Month),
            "category" => Some(Self::Category),
            "payee" => Some(Self::Payee),
            "account" => Some(Self::Account),
            "group" => Some(Self::Group),
            _ => None,
        }
    }
}

/// Normalised, validated filters for a flow report (issue #19).
///
/// Every id filter is an **owned-database** handle; dates are ISO
/// `YYYY-MM-DD` text (an empty filter is absent; a reversed range is
/// rejected). `from`/`to` are **inclusive**. Undated transactions are
/// never grouped (they have no date to place them) — they are counted
/// in [`ReportActivity::undated_operations`] instead.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReportActivityQuery {
    /// Inclusive start date.
    pub from: Option<String>,
    /// Inclusive end date.
    pub to: Option<String>,
    /// The grouping dimension (default: month).
    pub group_by: ReportGroupBy,
    /// Restrict to one account.
    pub account: Option<i64>,
    /// Restrict to one category.
    pub category: Option<i64>,
    /// Restrict to one payee.
    pub payee: Option<i64>,
    /// Restrict to one category group.
    pub group: Option<i64>,
    /// Restrict to one classification-1 item (issue #30).
    pub classification_1: Option<i64>,
    /// Restrict to one classification-2 item.
    pub classification_2: Option<i64>,
    /// Include the transfer legs (both sides) in the figures. The
    /// default (`false`) excludes them — the annual report's
    /// exclusions, so Σ months reconciles with `annual_reports()`.
    pub include_transfers: bool,
    /// Include the security-linked transactions (the investment
    /// principal flows). The default (`true`) keeps them — the annual
    /// parity again; `false` is the operations-only view.
    pub include_investments: bool,
    /// The base currency (owned `currencies.id`): every flow is
    /// converted with the newest rate effective on **its own date**.
    /// `None` = unconverted sums (the annual report's view).
    pub base_currency: Option<i64>,
}

impl ReportActivityQuery {
    /// Builds a query from raw client parameters, validating every
    /// filter (the `OwnedTransactionQuery::new` precedent).
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        from: Option<String>,
        to: Option<String>,
        group_by: Option<String>,
        account: Option<i64>,
        category: Option<i64>,
        payee: Option<i64>,
        group: Option<i64>,
        classification_1: Option<i64>,
        classification_2: Option<i64>,
        include_transfers: Option<bool>,
        include_investments: Option<bool>,
        base_currency: Option<i64>,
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
        let group_by = match group_by {
            None => ReportGroupBy::Month,
            Some(raw) => ReportGroupBy::from_wire(&raw).ok_or_else(|| {
                Error::InvalidParameter(format!(
                    "group_by must be one of month/category/payee/account/group (got '{raw}')"
                ))
            })?,
        };
        Ok(Self {
            from,
            to,
            group_by,
            account,
            category,
            payee,
            group,
            classification_1,
            classification_2,
            include_transfers: include_transfers.unwrap_or(false),
            include_investments: include_investments.unwrap_or(true),
            base_currency,
        })
    }
}

/// One aggregated row of a flow report. Only the **active** grouping
/// dimension is populated (the others stay `None`); the label travels
/// with its id so the client never re-downloads the vocabulary.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ReportActivityRow {
    /// The month (`YYYY-MM`) — set only when grouping by month.
    pub period: Option<String>,
    /// Category handle — set only when grouping by category.
    pub category_id: Option<i64>,
    /// Category name (`NULL` = the uncategorised bucket).
    pub category_name: Option<String>,
    /// Payee handle — set only when grouping by payee.
    pub payee_id: Option<i64>,
    /// Payee name (`NULL` = the unassigned bucket).
    pub payee_name: Option<String>,
    /// Account handle — set only when grouping by account.
    pub account_id: Option<i64>,
    /// Account name.
    pub account_name: Option<String>,
    /// Category-group handle — set only when grouping by group.
    pub group_id: Option<i64>,
    /// Group name (`NULL` = the unassigned bucket).
    pub group_name: Option<String>,
    /// Sum of the positive amounts (currency units; ≥ 0).
    pub income: f64,
    /// Sum of the negative amounts (currency units; ≤ 0).
    pub expenses: f64,
    /// `income + expenses` (the raw sum).
    pub net: f64,
    /// Number of transactions counted.
    pub operations: i64,
}

/// One currency's unconverted subtotal (the issue's «separate currency
/// subtotals when needed»): the flows of every account in that
/// currency, **never** converted — the view that stays complete even
/// when the base totals are not.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ReportCurrencySubtotal {
    /// Owned `currencies.id` (`None` = an account without currency).
    pub currency_id: Option<i64>,
    /// ISO code (`CRNC.szIsoCode`), when known.
    pub currency_iso: Option<String>,
    /// Sum of the positive amounts, in that currency.
    pub income: f64,
    /// Sum of the negative amounts, in that currency (≤ 0).
    pub expenses: f64,
    /// The raw sum.
    pub net: f64,
    /// Number of transactions counted.
    pub operations: i64,
}

/// A flow report (issue #19): the grouped rows, the totals, the
/// exclusion counters and the completeness flag.
///
/// **Totals view**: with `base_currency` set the figures are the
/// converted ones — a flow whose currency has no rate on its date is
/// omitted from them and [`complete`](Self::complete) is `false` (the
/// currency subtotals still carry it). Without `base_currency` the
/// figures are the unconverted sums across currencies — exactly the
/// annual report's view, so a month-grouped report reconciles with
/// [`crate::owned::AnnualReport`] under matching filters.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ReportActivity {
    /// The grouping the rows use (echoed).
    pub group_by: ReportGroupBy,
    /// The inclusive range the figures cover (echoed; `None` = open).
    pub from: Option<String>,
    /// The inclusive end date (echoed).
    pub to: Option<String>,
    /// The base currency the totals are converted to (echoed).
    pub base_currency_id: Option<i64>,
    /// The grouped rows, ordered: months chronologically, the other
    /// dimensions by name (the `NULL` bucket last).
    pub rows: Vec<ReportActivityRow>,
    /// Totals over every row (the totals view described above).
    pub income: f64,
    /// Totals over every row (≤ 0 when there are expenses).
    pub expenses: f64,
    /// The raw sum.
    pub net: f64,
    /// Transactions counted in the totals.
    pub operations: i64,
    /// Undated transactions inside the scope (never grouped — they
    /// have no date to place them in).
    pub undated_operations: i64,
    /// Transactions classified as transfers (pair legs **or** a
    /// `Trasf.%` category name) inside the scope — the count the
    /// `include_transfers` flag toggles.
    pub transfer_operations: i64,
    /// `false` when a flow needed a base-currency conversion and no
    /// rate resolved on its date: the base totals omit it (it stays
    /// in the counters and the currency subtotals). Trivially `true`
    /// without a base currency.
    pub complete: bool,
    /// One unconverted subtotal per currency present in the scope,
    /// ordered by currency handle.
    pub currency_subtotals: Vec<ReportCurrencySubtotal>,
}

/// Normalised, validated parameters for a position report (issue #19):
/// the per-account balances replayed up to `as_of`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReportBalancesQuery {
    /// The as-of date (ISO `YYYY-MM-DD`), **required**.
    pub as_of: String,
    /// The base currency (owned `currencies.id`): every balance is
    /// converted with the newest rate effective on `as_of` (a
    /// valuation uses one dated rate — the as-of rate; a *flow*
    /// report uses each flow's own date). `None` = unconverted.
    pub base_currency: Option<i64>,
}

impl ReportBalancesQuery {
    /// Builds a query from raw client parameters, validating the date
    /// (the `PortfolioHistoryQuery::new` precedent: `as_of` is
    /// required, an empty string is absent → rejected).
    pub fn new(as_of: Option<String>, base_currency: Option<i64>) -> Result<Self> {
        let as_of = normalise_date(as_of, "as_of")?
            .ok_or_else(|| Error::InvalidParameter("'as_of' is required".into()))?;
        Ok(Self { as_of, base_currency })
    }
}

/// One account's balance as of a date (issue #19).
///
/// The balance is the **full ledger replay** filtered to
/// `date IS NULL OR date <= as_of`: the undated sentinel rows are
/// always included (they have no date to place them at, and the
/// accounts page / `v_SALDI_CONTO` sum every row — keeping them here
/// keeps the two views reconcilable). `ACCT.amtOpen` is **not** part
/// of it: the ETL never imports the opening balance (ADR-037), so the
/// replay is the only balance XMoney knows.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ReportAccountBalance {
    /// Owned `accounts.id`.
    pub account_id: i64,
    /// Account name.
    pub account_name: String,
    /// The account kind (the position reports group by it).
    pub account_kind: AccountKind,
    /// Owned `currencies.id` (`None` = an account without currency).
    pub currency_id: Option<i64>,
    /// ISO code, when known.
    pub currency_iso: Option<String>,
    /// Whether the account is closed (the row and its ledger stay).
    pub closed: bool,
    /// The balance in the account's own currency (never converted).
    pub balance: f64,
    /// The balance converted to the base currency at the newest rate
    /// effective on `as_of`; `None` when no rate resolves (or the
    /// account has no currency) — [`ReportBalances::complete`] is
    /// then `false`.
    pub balance_base: Option<f64>,
}

/// A position report (issue #19): the per-account balances at a date,
/// ordered by account name.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ReportBalances {
    /// The as-of date (echoed).
    pub as_of: String,
    /// The base currency the balances are converted to (echoed).
    pub base_currency_id: Option<i64>,
    /// `false` when a balance needed a conversion and no rate
    /// resolved on `as_of` (or the account has no currency). Trivially
    /// `true` without a base currency.
    pub complete: bool,
    /// One row per account (closed accounts included — their ledger
    /// keeps accruing until the close date).
    pub rows: Vec<ReportAccountBalance>,
}
// -- The net-worth reports (EPIC #27 / issue #20 — ADR-039) -------------------

/// Normalised, validated parameters of the net-worth snapshot
/// (issue #20): the as-of date is required, the base currency is
/// optional (`None` = unconverted totals — the annual report's
/// convention).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReportNetWorthQuery {
    /// The as-of date (ISO `YYYY-MM-DD`), **required**.
    pub as_of: String,
    /// The base currency (owned `currencies.id`): every converted
    /// figure uses the newest rate effective on `as_of` (the #19
    /// valuation rule — one dated rate per valuation).
    pub base_currency: Option<i64>,
}

impl ReportNetWorthQuery {
    /// Builds a query from raw client parameters, validating the date
    /// (the [`ReportBalancesQuery::new`] precedent).
    pub fn new(as_of: Option<String>, base_currency: Option<i64>) -> Result<Self> {
        let as_of = normalise_date(as_of, "as_of")?
            .ok_or_else(|| Error::InvalidParameter("'as_of' is required".into()))?;
        Ok(Self { as_of, base_currency })
    }
}

/// One account's net worth at a date (issue #20).
///
/// The account contributes **once** to each side: the cash leg is the
/// #19 ledger replay (negative cash is a liability — a credit card's
/// balance), the securities leg is the T02 holdings valuation at the
/// same date (converted into the account's currency where the rate
/// resolves). A position without an account lands in the
/// `account_id = None` bucket (never dropped — "include historical
/// positions, cash and debt once").
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ReportNetWorthRow {
    /// Owned `accounts.id`; `None` = the account-less positions
    /// bucket (the UI labels it).
    pub account_id: Option<i64>,
    /// Account name; `None` on the bucket.
    pub account_name: Option<String>,
    /// The account kind; `None` on the bucket.
    pub account_kind: Option<AccountKind>,
    /// Owned `currencies.id` of the account (`None` = none / the
    /// bucket, whose figures keep the securities' own currencies —
    /// the unconverted-mix policy).
    pub currency_id: Option<i64>,
    /// ISO code, when known.
    pub currency_iso: Option<String>,
    /// Whether the account is closed (the row and its ledger stay —
    /// the #19 rule).
    pub closed: bool,
    /// The ledger replay balance in the account's own currency
    /// (signed: negative = debt).
    pub cash: f64,
    /// Σ the holdings' market values at `as_of`, in the account's
    /// currency (converted where the rate resolves, raw otherwise —
    /// [`ReportNetWorthRow::fx_missing`] says when a raw figure was
    /// used). `0.0` without positions.
    pub securities: f64,
    /// True when a position had no valid quote at `as_of` (its value
    /// stays out of `securities` — never silently zero, T10).
    pub price_missing: bool,
    /// True when a position's value existed but no FX rate dated on
    /// or before `as_of` resolved (the raw figure stands in).
    pub fx_missing: bool,
    /// Σ of the positive legs (cash and securities), own currency.
    pub assets: f64,
    /// Σ of the absolute value of the negative legs, own currency.
    pub liabilities: f64,
    /// `assets − liabilities`, own currency.
    pub value: f64,
    /// The row converted to the base currency at the newest rate
    /// effective on `as_of`; `None` when no rate resolves (or the row
    /// has no currency) — [`ReportNetWorth::complete`] is then
    /// `false`.
    pub value_base: Option<f64>,
}

/// The net-worth snapshot (issue #20): the per-account rows at a date
/// plus the report totals. With a base currency the totals sum the
/// converted values; without one they are the unconverted sums (the
/// annual report's convention — every figure keeps its own currency
/// and the sum is best-effort).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ReportNetWorth {
    /// The as-of date (echoed).
    pub as_of: String,
    /// The base currency the figures are converted to (echoed).
    pub base_currency_id: Option<i64>,
    /// `false` when a row needed a conversion and no rate resolved
    /// on `as_of`. Trivially `true` without a base currency.
    pub complete: bool,
    /// One row per account (closed accounts included) plus, when any
    /// position is account-less, one `account_id = None` bucket.
    /// Ordered by account name, the bucket last.
    pub rows: Vec<ReportNetWorthRow>,
    /// Σ the rows' assets (base currency when selected, otherwise
    /// unconverted).
    pub assets: f64,
    /// Σ the rows' liabilities (same convention).
    pub liabilities: f64,
    /// `assets − liabilities` (same convention) — the headline
    /// figure.
    pub net_worth: f64,
}

/// Normalised, validated parameters of the net-worth history
/// (issue #20): the inclusive ISO range — `to` is required, `from`
/// optional (`None` = the earliest covered date, resolved by the
/// persistence layer). The grid is **one point per month**: each
/// point is that month's month-end balance **capped at `to`** (a
/// partial month is the capped last bar, never interpolated).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReportNetWorthHistoryQuery {
    /// Inclusive start date (ISO); `None` = the earliest covered date.
    pub from: Option<String>,
    /// Inclusive end date (ISO); the month-end grid is capped at it.
    pub to: String,
    /// The base currency (owned `currencies.id`), as the snapshot.
    pub base_currency: Option<i64>,
}

impl ReportNetWorthHistoryQuery {
    /// Builds a query from raw client parameters, validating dates
    /// and the range direction (the [`crate::owned::PortfolioHistoryQuery`]
    /// precedent).
    pub fn new(
        from: Option<String>,
        to: Option<String>,
        base_currency: Option<i64>,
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
        Ok(Self { from, to, base_currency })
    }
}

/// One month of the net-worth history (issue #20): the month-end
/// snapshot totals, capped at the query's `to`.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ReportNetWorthHistoryPoint {
    /// The month the bar belongs to (`YYYY-MM`) — the bar's identity.
    pub period: String,
    /// The snapshot date the totals were struck at: the month-end,
    /// or `to` when the month-end lies past it (the partial month).
    pub as_of: String,
    /// Σ assets (base currency when selected, otherwise unconverted).
    pub assets: f64,
    /// Σ liabilities (same convention).
    pub liabilities: f64,
    /// `assets − liabilities` (same convention) — the bar's height.
    pub net_worth: f64,
    /// The snapshot's completeness flag at that date (a missing price
    /// or rate marks the bar).
    pub complete: bool,
}

/// The net-worth history (issue #20): one point per month over
/// `[from, to]`, chronologically ordered — the chart's payload. The
/// grid is built by the persistence layer from the month ends; every
/// point replays its own date (no backfill from current balances).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ReportNetWorthHistory {
    /// Inclusive start of the series (ISO) — the requested `from`,
    /// or the earliest month the ledger covers when the request
    /// omitted it (echoed, resolved).
    pub from: String,
    /// Inclusive end of the requested range (ISO), echoed.
    pub to: String,
    /// The base currency the figures are converted to (echoed).
    pub base_currency_id: Option<i64>,
    /// `false` when **any** point is incomplete (the partial-coverage
    /// label; every point carries its own flag too).
    pub complete: bool,
    /// One point per month, oldest first.
    pub points: Vec<ReportNetWorthHistoryPoint>,
}

// -- The account reports (EPIC #27 / issue #21 — ADR-040) ---------------------

/// The balance groups of the account-balances report (issue #21):
/// bank and cash share one group (the «disponibilità» axis of the
/// menu), investments, credit (liabilities) and the honest `other`
/// fallback last — the account-less positions bucket joins `other`
/// (its kind is `None`).
// Ord/Hash: the fold groups through a BTreeMap keyed by the group
// (BALANCE_GROUP_ORDER fixes the published order, not the derive's).
#[derive(
    Serialize, Deserialize, ToSchema, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash,
)]
#[serde(rename_all = "snake_case")]
pub enum AccountBalanceGroup {
    /// [`AccountKind::Bank`] and [`AccountKind::Cash`] together.
    BankCash,
    /// [`AccountKind::Investment`].
    Investment,
    /// [`AccountKind::Credit`] — the liabilities group.
    Credit,
    /// [`AccountKind::Other`] plus the account-less bucket.
    Other,
}

impl AccountBalanceGroup {
    /// Maps an account kind (or the bucket's `None`) to its group —
    /// the single classification rule, pinned by the fold's tests.
    pub fn of(kind: Option<AccountKind>) -> Self {
        match kind {
            Some(AccountKind::Bank) | Some(AccountKind::Cash) => Self::BankCash,
            Some(AccountKind::Investment) => Self::Investment,
            Some(AccountKind::Credit) => Self::Credit,
            _ => Self::Other,
        }
    }
}

/// Normalised, validated parameters of the account-balances report
/// (issue #21): the same shape as the net-worth snapshot — the as-of
/// date is required, the base currency optional.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReportAccountBalancesQuery {
    /// The as-of date (ISO `YYYY-MM-DD`), **required**.
    pub as_of: String,
    /// The base currency (owned `currencies.id`), as the snapshot.
    pub base_currency: Option<i64>,
}

impl ReportAccountBalancesQuery {
    /// Builds a query from raw client parameters, validating the date
    /// (the [`ReportNetWorthQuery::new`] precedent).
    pub fn new(as_of: Option<String>, base_currency: Option<i64>) -> Result<Self> {
        let as_of = normalise_date(as_of, "as_of")?
            .ok_or_else(|| Error::InvalidParameter("'as_of' is required".into()))?;
        Ok(Self { as_of, base_currency })
    }
}

/// One group of the account-balances report (issue #21): its rows
/// (the [`ReportNetWorthRow`]s verbatim — the same cash+securities
/// figures the net-worth snapshot publishes, so the two reports
/// reconcile per row) plus the group subtotal. Empty groups are
/// dropped by the fold (the menu's "no empty sections" rule).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ReportAccountBalanceGroupRow {
    /// The group key (the UI labels it).
    pub group: AccountBalanceGroup,
    /// The group's rows, in the snapshot's order (account name, the
    /// account-less bucket last).
    pub rows: Vec<ReportNetWorthRow>,
    /// Σ the rows' assets (the rows' own-currency figures — a
    /// mixed-currency group is the best-effort unconverted sum, the
    /// annual report's convention).
    pub assets: f64,
    /// Σ the rows' liabilities (same convention).
    pub liabilities: f64,
    /// Σ the rows' `value` (same convention).
    pub value: f64,
    /// Σ the rows' converted values; `None` without a base currency.
    /// A row that cannot convert stays out (the row is flagged and
    /// the report goes incomplete — never mixed silently).
    pub value_base: Option<f64>,
}

/// The account-balances report (issue #21): the net-worth snapshot
/// rows partitioned into the ordered groups with their subtotals and
/// the report totals passed through from the snapshot.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ReportAccountBalances {
    /// The as-of date (echoed).
    pub as_of: String,
    /// The base currency the figures are converted to (echoed).
    pub base_currency_id: Option<i64>,
    /// `false` when a row needed a conversion and no rate resolved
    /// on `as_of` (the snapshot's flag, verbatim).
    pub complete: bool,
    /// The non-empty groups, in the fixed order bank/cash →
    /// investment → credit → other.
    pub groups: Vec<ReportAccountBalanceGroupRow>,
    /// Σ assets (base currency when selected, otherwise unconverted)
    /// — the snapshot's total, verbatim.
    pub assets: f64,
    /// Σ liabilities (same convention).
    pub liabilities: f64,
    /// `assets − liabilities` (same convention) — the headline
    /// figure, the snapshot's net worth.
    pub net_worth: f64,
}

/// Normalised, validated parameters of the account-history report
/// (issue #21): the same month-end grid as the net-worth history —
/// `to` is required, `from` optional (`None` = the earliest covered
/// date) — plus the account selection (empty = every account, the
/// request order preserved and de-duplicated).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReportAccountHistoryQuery {
    /// The selected accounts (owned `accounts.id`); empty = all.
    pub accounts: Vec<i64>,
    /// Inclusive start date (ISO); `None` = the earliest covered date.
    pub from: Option<String>,
    /// Inclusive end date (ISO); the month-end grid is capped at it.
    pub to: String,
    /// The base currency (owned `currencies.id`), as the snapshot.
    pub base_currency: Option<i64>,
}

impl ReportAccountHistoryQuery {
    /// Builds a query from raw client parameters, validating dates
    /// and the range direction (the [`ReportNetWorthHistoryQuery::new`]
    /// precedent). Duplicate account ids collapse keeping the first.
    pub fn new(
        accounts: Vec<i64>,
        from: Option<String>,
        to: Option<String>,
        base_currency: Option<i64>,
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
        let mut seen = std::collections::BTreeSet::new();
        let accounts = accounts
            .into_iter()
            .filter(|id| seen.insert(*id))
            .collect();
        Ok(Self { accounts, from, to, base_currency })
    }
}

/// One month-end point of one account's history (issue #21): the
/// account's net-worth **value** at that date — the cash leg replayed
/// plus the T02 holdings valuation, the snapshot's per-account figure
/// (a bank account has no securities leg, so its value IS the ledger
/// balance; an investment account's series includes its positions).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct AccountHistoryPoint {
    /// The month the point belongs to (`YYYY-MM`).
    pub period: String,
    /// The date the balance was struck at: the month-end, or `to`
    /// when the month-end lies past it (the partial month).
    pub as_of: String,
    /// The account's value in its own currency (signed: negative =
    /// debt — Money's sign convention).
    pub balance: f64,
    /// The converted value; `None` without a base currency or when
    /// no rate resolves (the point is then incomplete).
    pub balance_base: Option<f64>,
}

/// One account's series (issue #21): the account's identity plus one
/// point per month over `[from, to]` — every series shares the same
/// grid (the months come from one walk, never per account).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct AccountHistorySeries {
    /// Owned `accounts.id`.
    pub account_id: i64,
    /// The account name (from the snapshot's row — never invented).
    pub account_name: String,
    /// The account kind.
    pub account_kind: AccountKind,
    /// Owned `currencies.id` of the account's currency, when set.
    pub currency_id: Option<i64>,
    /// ISO code, when known.
    pub currency_iso: Option<String>,
    /// Whether the account is closed (the series keeps accruing
    /// until its close date — the #19/#20 rule).
    pub closed: bool,
    /// One point per month, oldest first.
    pub points: Vec<AccountHistoryPoint>,
}

/// The account history (issue #21): one series per selected account
/// over the shared month-end grid — the chart's payload. The series
/// keep the request order (the user's comparison order); an account
/// with no rows at `as_of`… cannot happen (every account appears in
/// the cash leg), an unknown selection is a 400 at the query layer.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ReportAccountHistory {
    /// Inclusive start of the series (ISO) — the requested `from`,
    /// or the earliest month the ledger covers when the request
    /// omitted it (echoed, resolved — the net-worth history's rule).
    pub from: String,
    /// Inclusive end of the requested range (ISO), echoed.
    pub to: String,
    /// The base currency the figures are converted to (echoed).
    pub base_currency_id: Option<i64>,
    /// `false` when **any** point of **any** series is incomplete
    /// (the partial-coverage label).
    pub complete: bool,
    /// One series per selected account (request order; every account
    /// when the selection was empty), each with the same grid.
    pub series: Vec<AccountHistorySeries>,
}
