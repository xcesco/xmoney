//! The reporting calculations contract (EPIC #27 / issues #19–#20 —
//! ADR-037, ADR-039).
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
