//! The reporting queries (EPIC #27 / issues #19–#20 — ADR-037,
//! ADR-039).
//!
//! A **second** `impl OwnedAccess for OwnedDatabase` block (the trait
//! is implemented across modules, never duplicated):
//!
//! * [`report_activity`](OwnedAccess::report_activity) — the **flow**
//!   report: ONE fetch of the filtered ledger, folded in Rust. The
//!   fold is Rust-side because the transfer classification needs the
//!   pair table *and* the `Trasf.%` name rule together, the undated
//!   sentinel rows must be counted but never grouped, and the per-flow
//!   FX needs each row's own date — fold-time decisions, not SQL
//!   predicates. Without a base currency the figures are the
//!   unconverted sums with the annual report's exclusions, so a
//!   month-grouped report reconciles with `annual_reports()`.
//! * [`report_balances`](OwnedAccess::report_balances) — the
//!   **position** report: the per-account ledger replay up to `as_of`
//!   (undated sentinel rows always included — `v_SALDI_CONTO` and the
//!   accounts page sum every row, and keeping them here keeps the two
//!   views reconcilable), converted with the newest rate effective on
//!   `as_of` (a valuation uses one dated rate; a *flow* uses each
//!   flow's own date).
//! * [`report_net_worth`](OwnedAccess::report_net_worth) /
//!   [`report_net_worth_history`](OwnedAccess::report_net_worth_history)
//!   — the **net-worth** pair (issue #20): the same replay merged
//!   **once** with the T02 holdings valuation at the same date (the
//!   cash leg is [`BALANCES_SELECT`], the securities leg is
//!   `OwnedAccess::holdings` — no second valuation engine). The
//!   history folds one month-end snapshot per month, the month ends
//!   capped at `to` (a partial month is the capped last bar).
//!
//! The securities side of the position axis reuses the portfolio
//! core (`PortfolioHistoryQuery`) — no second valuation engine.
//!
//! FX timeline: `(from, to)` → `[(effective_date, rate)]` ascending;
//! a flow resolves the newest date ≤ **its own date** (binary search),
//! a valuation the newest ≤ `as_of` — the last-valid-rate rule of the
//! holdings assembly (Task 012), per-date instead of per-as-of. Same
//! pair semantics: a rate row `(X, Y, r)` converts a Y-currency value
//! to X by **dividing** by `r`; the reversed pair converts by
//! **multiplying**. Future rates are never used (the fixture pins it).

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, params_from_iter, types::Value as SqlValue, Connection};
use xmoney_core::owned::{AccountKind, OwnedAccess, PortfolioQuery};
use xmoney_core::reports::{
    AccountBalanceGroup, AccountHistoryPoint, AccountHistorySeries, ReportAccountBalance,
    ReportAccountBalanceGroupRow, ReportAccountBalances, ReportAccountBalancesQuery,
    ReportAccountHistory, ReportAccountHistoryQuery, ReportActivity, ReportActivityQuery,
    ReportActivityRow, ReportBalances, ReportBalancesQuery, ReportCurrencySubtotal, ReportGroupBy,
    ReportNetWorth, ReportNetWorthHistory, ReportNetWorthHistoryPoint,
    ReportNetWorthHistoryQuery, ReportNetWorthQuery, ReportNetWorthRow,
};
use xmoney_core::{Error, Result};

use crate::map_err;
use crate::owned::OwnedDatabase;

/// The flow report's single fetch: the filtered ledger with every
/// label and currency the fold needs, transfer legs flagged by the
/// pair table. The fold re-orders nothing — the caller's `ORDER BY`
/// already produces the row order (months chronologically, the other
/// dimensions by name with the `NULL` bucket last).
const ACTIVITY_SELECT: &str = "SELECT t.id, t.date, t.amount_minor, t.security_id, \
       t.category_id, c.name, c.group_id, g.name, \
       t.payee_id, p.name, \
       t.account_id, a.name, a.currency_id, ac.iso_code, \
       EXISTS (SELECT 1 FROM transfers f WHERE f.from_transaction_id = t.id), \
       EXISTS (SELECT 1 FROM transfers l WHERE l.to_transaction_id = t.id) \
  FROM transactions t \
  LEFT JOIN categories c ON c.id = t.category_id \
  LEFT JOIN category_groups g ON g.id = c.group_id \
  LEFT JOIN payees p ON p.id = t.payee_id \
  LEFT JOIN accounts a ON a.id = t.account_id \
  LEFT JOIN currencies ac ON ac.id = a.currency_id \
 WHERE 1 = 1";

/// The position report's single fetch: the per-account replay up to
/// the as-of date. The undated sentinel rows ride along
/// (`date IS NULL OR date <= ?`) — they have no date to place them
/// at, and every other balance view sums them.
const BALANCES_SELECT: &str = "SELECT a.id, a.name, a.account_kind, a.closed, \
       a.currency_id, c.iso_code, COALESCE(s.balance_minor, 0) \
  FROM accounts a \
  LEFT JOIN currencies c ON c.id = a.currency_id \
  LEFT JOIN (SELECT account_id, SUM(amount_minor) AS balance_minor \
               FROM transactions \
              WHERE date IS NULL OR date <= ?1 \
              GROUP BY account_id) s ON s.account_id = a.id \
 ORDER BY a.name COLLATE NOCASE, a.id";

/// One fetched ledger row (the fold's input).
struct FlowRow {
    date: Option<String>,
    amount_minor: i64,
    security_id: Option<i64>,
    category_id: Option<i64>,
    category_name: Option<String>,
    group_id: Option<i64>,
    group_name: Option<String>,
    payee_id: Option<i64>,
    payee_name: Option<String>,
    account_id: Option<i64>,
    account_name: Option<String>,
    currency_id: Option<i64>,
    currency_iso: Option<String>,
    leg_from: bool,
    leg_to: bool,
}

fn flow_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<FlowRow> {
    Ok(FlowRow {
        date: row.get(1)?,
        amount_minor: row.get(2)?,
        security_id: row.get(3)?,
        category_id: row.get(4)?,
        category_name: row.get(5)?,
        group_id: row.get(6)?,
        group_name: row.get(7)?,
        payee_id: row.get(8)?,
        payee_name: row.get(9)?,
        account_id: row.get(10)?,
        account_name: row.get(11)?,
        currency_id: row.get(12)?,
        currency_iso: row.get(13)?,
        leg_from: row.get(14)?,
        leg_to: row.get(15)?,
    })
}

/// The filter fragment (the register's builder, extended with the
/// category-group filter and the investments exclusion). The date
/// window is **not** here: it lives in the fold, so the undated
/// sentinel rows stay in scope (they have no date to window — the
/// counter reports them whatever the window).
fn activity_filters(q: &ReportActivityQuery) -> (String, Vec<SqlValue>) {
    let mut cond = String::new();
    let mut vals: Vec<SqlValue> = Vec::new();
    if let Some(v) = q.account {
        cond.push_str(" AND t.account_id = ?");
        vals.push(SqlValue::Integer(v));
    }
    if let Some(v) = q.category {
        cond.push_str(" AND t.category_id = ?");
        vals.push(SqlValue::Integer(v));
    }
    if let Some(v) = q.payee {
        cond.push_str(" AND t.payee_id = ?");
        vals.push(SqlValue::Integer(v));
    }
    if let Some(v) = q.group {
        cond.push_str(" AND c.group_id = ?");
        vals.push(SqlValue::Integer(v));
    }
    if let Some(v) = q.classification_1 {
        cond.push_str(" AND t.classification_1_id = ?");
        vals.push(SqlValue::Integer(v));
    }
    if let Some(v) = q.classification_2 {
        cond.push_str(" AND t.classification_2_id = ?");
        vals.push(SqlValue::Integer(v));
    }
    if !q.include_investments {
        // The operations-only view: security-linked transactions out.
        cond.push_str(" AND t.security_id IS NULL");
    }
    (cond, vals)
}

/// The row order per dimension: months chronologically; the other
/// dimensions by name (the `NULL` bucket last, the register's
/// sentinel-last rule); `id` breaks ties deterministically.
fn activity_order(q: &ReportActivityQuery) -> &'static str {
    match q.group_by {
        ReportGroupBy::Month => " ORDER BY (t.date IS NULL), t.date, t.id",
        ReportGroupBy::Category => " ORDER BY (c.name IS NULL), c.name COLLATE NOCASE, t.id",
        ReportGroupBy::Payee => " ORDER BY (p.name IS NULL), p.name COLLATE NOCASE, t.id",
        ReportGroupBy::Account => " ORDER BY (a.name IS NULL), a.name COLLATE NOCASE, t.id",
        ReportGroupBy::Group => " ORDER BY (g.name IS NULL), g.name COLLATE NOCASE, t.id",
    }
}

/// The fold's grouping key: the month, or the active dimension's
/// handle (`NULL` = the unlabelled bucket).
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
enum GroupKey {
    Period(String),
    Category(Option<i64>),
    Payee(Option<i64>),
    Account(Option<i64>),
    Group(Option<i64>),
}

/// The signed sums of one group (minor units — exact integer
/// arithmetic; the currency-unit conversion happens once at the end).
#[derive(Clone, Copy, Default)]
struct Sums {
    income: i64,
    expenses: i64,
    net: i64,
}

impl Sums {
    fn add(&mut self, minor: i64) {
        if minor > 0 {
            self.income += minor;
        } else if minor < 0 {
            self.expenses += minor;
        }
        self.net += minor;
    }
}

/// One folded group: the labels of the active dimension plus the raw
/// and (when a base currency is set) converted sums.
struct RowAgg {
    period: Option<String>,
    category_id: Option<i64>,
    category_name: Option<String>,
    payee_id: Option<i64>,
    payee_name: Option<String>,
    account_id: Option<i64>,
    account_name: Option<String>,
    group_id: Option<i64>,
    group_name: Option<String>,
    raw: Sums,
    base: Sums,
    operations: i64,
}

impl RowAgg {
    fn new(key: &GroupKey, row: &FlowRow) -> Self {
        let mut agg = Self {
            period: None,
            category_id: None,
            category_name: None,
            payee_id: None,
            payee_name: None,
            account_id: None,
            account_name: None,
            group_id: None,
            group_name: None,
            raw: Sums::default(),
            base: Sums::default(),
            operations: 0,
        };
        match key {
            GroupKey::Period(p) => agg.period = Some(p.clone()),
            GroupKey::Category(_) => {
                agg.category_id = row.category_id;
                agg.category_name = row.category_name.clone();
            }
            GroupKey::Payee(_) => {
                agg.payee_id = row.payee_id;
                agg.payee_name = row.payee_name.clone();
            }
            GroupKey::Account(_) => {
                agg.account_id = row.account_id;
                agg.account_name = row.account_name.clone();
            }
            GroupKey::Group(_) => {
                agg.group_id = row.group_id;
                agg.group_name = row.group_name.clone();
            }
        }
        agg
    }
}

/// The transfer classification (ADR-037): a pair leg **or** a
/// `Trasf.%` category name — the same disjunction
/// `v_RENDCONTO_ANNUALE` applies, so Σ months reconciles with the
/// annual report under matching filters.
fn is_transfer(row: &FlowRow) -> bool {
    row.leg_from
        || row.leg_to
        || row
            .category_name
            .as_deref()
            .is_some_and(|n| n.to_ascii_lowercase().starts_with("trasf."))
}

/// `(from, to)` → `[(effective_date, rate)]` ascending. The UNIQUE
/// triple of `fx_rates` keeps the dates distinct per pair.
type FxTimeline = BTreeMap<(i64, i64), Vec<(String, f64)>>;

fn fx_timeline(conn: &Connection) -> Result<FxTimeline> {
    let mut timeline: FxTimeline = BTreeMap::new();
    let mut stmt = conn
        .prepare(
            "SELECT f.from_currency_id, f.to_currency_id, f.effective_date, f.rate \
               FROM fx_rates f ORDER BY f.effective_date",
        )
        .map_err(map_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, f64>(3)?,
            ))
        })
        .map_err(map_err)?;
    for row in rows {
        let (from, to, date, rate) = row.map_err(map_err)?;
        timeline.entry((from, to)).or_default().push((date, rate));
    }
    Ok(timeline)
}

/// The newest rate of the pair effective on `on` (the
/// last-valid-rate rule; a future rate is never used).
fn rate_on(timeline: &FxTimeline, from: i64, to: i64, on: &str) -> Option<f64> {
    let series = timeline.get(&(from, to))?;
    series
        .iter()
        .rev()
        .find(|(d, _)| d.as_str() <= on)
        .map(|(_, r)| *r)
}

/// Converts one flow's minor units into the base currency with the
/// rate effective on **the flow's own date**: direct (divide) or
/// reversed (multiply), both guarded by `rate > 0`. `None` = no rate
/// resolved (the flow leaves the base totals and the report goes
/// incomplete). Same currency needs no rate.
fn convert_flow(
    minor: i64,
    currency: Option<i64>,
    base: Option<i64>,
    on: &str,
    timeline: &FxTimeline,
) -> Option<i64> {
    let (cur, base) = (currency?, base?);
    if cur == base {
        return Some(minor);
    }
    let m = minor as f64;
    if let Some(rate) = rate_on(timeline, base, cur, on).filter(|r| *r > 0.0) {
        return Some((m / rate).round() as i64);
    }
    if let Some(rate) = rate_on(timeline, cur, base, on).filter(|r| *r > 0.0) {
        return Some((m * rate).round() as i64);
    }
    None
}

/// Minor units → currency units (the ×10000 scale of `Amount`).
fn units(minor: i64) -> f64 {
    minor as f64 / 10000.0
}

/// The flow report (the [`OwnedAccess::report_activity`] body — a
/// second impl block would conflict with `owned.rs`'s, E0119 being
/// trait+type level, so the trait delegates here).
pub(crate) fn activity(db: &OwnedDatabase, q: &ReportActivityQuery) -> Result<ReportActivity> {
    let conn = db.connect()?;
        let (cond, vals) = activity_filters(q);
        let mut sql = String::from(ACTIVITY_SELECT);
        sql.push_str(&cond);
        sql.push_str(activity_order(q));

        let mut stmt = conn.prepare(&sql).map_err(map_err)?;
        let rows = stmt
            .query_map(params_from_iter(vals.iter().cloned()), flow_row)
            .map_err(map_err)?;

        // The timeline is built once per report — a flow never
        // re-queries it (the fold is the only consumer).
        let timeline = match q.base_currency {
            Some(_) => Some(fx_timeline(&conn)?),
            None => None,
        };

        // First-seen order: the fetch's ORDER BY already produces the
        // row order, so the fold appends and never re-sorts.
        let mut rows_out: Vec<RowAgg> = Vec::new();
        let mut index: BTreeMap<GroupKey, usize> = BTreeMap::new();
        // Per-currency unconverted subtotals: handle → (iso, sums, ops).
        let mut subtotals: BTreeMap<Option<i64>, (Option<String>, Sums, i64)> = BTreeMap::new();
        let mut totals = Sums::default();
        let mut base_totals = Sums::default();
        let mut operations: i64 = 0;
        let mut undated: i64 = 0;
        let mut transfers: i64 = 0;
        let mut unresolvable: i64 = 0;

        for row in rows {
            let row = row.map_err(map_err)?;
            // Undated rows are counted but never grouped and never
            // windowed: they have no date to place them in a period
            // (or against a range) — the counter reports them
            // whatever the window (ADR-037).
            let Some(date) = row.date.clone() else {
                undated += 1;
                continue;
            };
            // The window is the textual ISO comparison of the
            // register (inclusive bounds).
            if let Some(f) = &q.from {
                if date.as_str() < f {
                    continue;
                }
            }
            if let Some(t) = &q.to {
                if date.as_str() > t {
                    continue;
                }
            }
            let transfer = is_transfer(&row);
            if transfer {
                transfers += 1;
            }
            if transfer && !q.include_transfers {
                continue;
            }
            if row.security_id.is_some() && !q.include_investments {
                continue;
            }

            let key = match q.group_by {
                ReportGroupBy::Month => {
                    GroupKey::Period(date.get(..7).unwrap_or(&date).to_string())
                }
                ReportGroupBy::Category => GroupKey::Category(row.category_id),
                ReportGroupBy::Payee => GroupKey::Payee(row.payee_id),
                ReportGroupBy::Account => GroupKey::Account(row.account_id),
                ReportGroupBy::Group => GroupKey::Group(row.group_id),
            };
            let idx = match index.get(&key) {
                Some(&i) => i,
                None => {
                    rows_out.push(RowAgg::new(&key, &row));
                    let i = rows_out.len() - 1;
                    index.insert(key, i);
                    i
                }
            };
            let agg = &mut rows_out[idx];

            // The raw sums are always exact integer arithmetic.
            agg.raw.add(row.amount_minor);
            agg.operations += 1;
            totals.add(row.amount_minor);
            operations += 1;

            // The base totals convert per flow; an unresolvable flow
            // leaves them (and flags the report incomplete) but still
            // counts in the operations.
            if let (Some(tl), Some(base)) = (&timeline, q.base_currency) {
                match convert_flow(row.amount_minor, row.currency_id, Some(base), &date, tl) {
                    Some(converted) => {
                        agg.base.add(converted);
                        base_totals.add(converted);
                    }
                    None => unresolvable += 1,
                }
            } else {
                agg.base.add(row.amount_minor);
                base_totals.add(row.amount_minor);
            }

            // The currency subtotals are always the unconverted view.
            let entry = subtotals
                .entry(row.currency_id)
                .or_insert_with(|| (row.currency_iso.clone(), Sums::default(), 0));
            entry.1.add(row.amount_minor);
            entry.2 += 1;
            if entry.0.is_none() {
                entry.0 = row.currency_iso.clone();
            }
        }

        let complete = q.base_currency.is_none() || unresolvable == 0;
        let sum = if q.base_currency.is_some() {
            base_totals
        } else {
            totals
        };

        Ok(ReportActivity {
            group_by: q.group_by,
            from: q.from.clone(),
            to: q.to.clone(),
            base_currency_id: q.base_currency,
            rows: rows_out
                .into_iter()
                .map(|agg| {
                    let s = if q.base_currency.is_some() { agg.base } else { agg.raw };
                    ReportActivityRow {
                        period: agg.period,
                        category_id: agg.category_id,
                        category_name: agg.category_name,
                        payee_id: agg.payee_id,
                        payee_name: agg.payee_name,
                        account_id: agg.account_id,
                        account_name: agg.account_name,
                        group_id: agg.group_id,
                        group_name: agg.group_name,
                        income: units(s.income),
                        expenses: units(s.expenses),
                        net: units(s.net),
                        operations: agg.operations,
                    }
                })
                .collect(),
            income: units(sum.income),
            expenses: units(sum.expenses),
            net: units(sum.net),
            operations,
            undated_operations: undated,
            transfer_operations: transfers,
            complete,
            currency_subtotals: subtotals
                .into_iter()
                .map(|(currency_id, (iso, s, ops))| ReportCurrencySubtotal {
                    currency_id,
                    currency_iso: iso,
                    income: units(s.income),
                    expenses: units(s.expenses),
                    net: units(s.net),
                    operations: ops,
                })
                .collect(),
        })
    }

/// The position report (the [`OwnedAccess::report_balances`] body —
/// same E0119 delegation as [`activity`]).
pub(crate) fn balances(db: &OwnedDatabase, q: &ReportBalancesQuery) -> Result<ReportBalances> {
    let conn = db.connect()?;
        let mut stmt = conn.prepare(BALANCES_SELECT).map_err(map_err)?;
        let rows = stmt
            .query_map(params![q.as_of], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, bool>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, i64>(6)?,
                ))
            })
            .map_err(map_err)?;

        let timeline = match q.base_currency {
            Some(_) => Some(fx_timeline(&conn)?),
            None => None,
        };

        let mut complete = true;
        let mut out = Vec::new();
        for row in rows {
            let (
                account_id,
                account_name,
                kind,
                closed,
                currency_id,
                currency_iso,
                balance_minor,
            ) = row.map_err(map_err)?;
            // The CHECK confines the column to the five spellings; the
            // fallthrough keeps a corrupted row honest (the
            // `account_from_row` precedent).
            let account_kind = match kind.as_str() {
                "cash" => AccountKind::Cash,
                "credit" => AccountKind::Credit,
                "investment" => AccountKind::Investment,
                "other" => AccountKind::Other,
                _ => AccountKind::Bank,
            };
            // A valuation converts with ONE dated rate: the newest
            // effective on `as_of`. Without a base currency (or with
            // an account without currency, or no rate) the converted
            // column stays `None` and the report goes incomplete —
            // except a missing base currency, which is trivially
            // complete (nothing was asked to convert).
            let balance_base = match (&timeline, q.base_currency, currency_id) {
                (Some(tl), Some(base), Some(cur)) => {
                    match convert_flow(balance_minor, Some(cur), Some(base), &q.as_of, tl) {
                        Some(converted) => Some(units(converted)),
                        None => {
                            complete = false;
                            None
                        }
                    }
                }
                (_, Some(_), None) => {
                    complete = false;
                    None
                }
                _ => None,
            };
            out.push(ReportAccountBalance {
                account_id,
                account_name,
                account_kind,
                currency_id,
                currency_iso,
                closed,
                balance: units(balance_minor),
                balance_base,
            });
        }

        Ok(ReportBalances {
            as_of: q.as_of.clone(),
            base_currency_id: q.base_currency,
            complete,
            rows: out,
        })
}

// -- The net-worth reports (issue #20 — ADR-039) -------------------------------

/// The maximum number of monthly bars (20 years) — the portfolio
/// grid's `MAX_POINTS` precedent. A longer request clamps its start
/// forward (the echo says the resolved month, never the request).
const MAX_NW_POINTS: i64 = 240;

/// The length of a proleptic Gregorian month (leap-year aware) — the
/// `days_in_month` of `xmoney-core` is private; the month-end grid
/// keeps this pure copy (the no-crate calendar arithmetic rule).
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

/// The ISO month-end of `(year, month)`.
fn month_end(year: i64, month: i64) -> String {
    format!("{year:04}-{month:02}-{:02}", days_in_month(year, month))
}

/// The absolute month index (`year * 12 + month - 1`) of an ISO date
/// — the grid's walk key. Both dates are validated upstream.
fn month_index(date: &str) -> i64 {
    let year: i64 = date[..4].parse().unwrap_or(0);
    let month: i64 = date[5..7].parse().unwrap_or(0);
    year * 12 + month - 1
}

/// The assets/liabilities split of one account's two legs (the Money
/// sign convention: a negative cash balance — a credit card's — is a
/// liability; a negative securities leg would be too, though the
/// holdings replay excludes closed positions).
fn split_legs(cash_minor: i64, securities_minor: i64) -> (i64, i64) {
    let assets = cash_minor.max(0) + securities_minor.max(0);
    let liabilities = (-cash_minor).max(0) + (-securities_minor).max(0);
    (assets, liabilities)
}

/// The securities leg aggregated per account (the fold's input): the
/// Σ of the holdings' market values at `as_of` in the account's
/// currency (`converted_value`, falling back to the raw `value` when
/// no rate resolves — the flag says so), plus the two missing flags.
#[derive(Default)]
struct SecAgg {
    value_minor: i64,
    price_missing: bool,
    fx_missing: bool,
}

/// One cash row of [`BALANCES_SELECT`] (the fold's input).
type CashRow = (i64, String, String, bool, Option<i64>, Option<String>, i64);

/// The cash leg: the #19 replay, verbatim (same SQL constant — the
/// undated sentinel rule and the ordering come along for free).
fn cash_legs(conn: &Connection, as_of: &str) -> Result<Vec<CashRow>> {
    let mut stmt = conn.prepare(BALANCES_SELECT).map_err(map_err)?;
    let rows = stmt
        .query_map(params![as_of], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, bool>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(map_err)?;
    rows.collect::<std::result::Result<Vec<_>, _>>().map_err(map_err)
}

/// The securities leg: the T02 holdings valuation at `as_of`, folded
/// per account. A position without a valid quote contributes **zero**
/// and raises `price_missing` (never silently zero — T10); the raw
/// `value` stands in when the FX rate does not resolve (the
/// `fx_missing` flag travels).
fn securities_legs(db: &OwnedDatabase, as_of: &str) -> Result<BTreeMap<Option<i64>, SecAgg>> {
    let holdings = db.holdings(&PortfolioQuery {
        as_of: as_of.to_string(),
    })?;
    let mut by_account: BTreeMap<Option<i64>, SecAgg> = BTreeMap::new();
    for position in &holdings.positions {
        let agg = by_account.entry(position.account_id).or_default();
        match &position.value {
            None => agg.price_missing = true,
            Some(_) => {
                let figure = position
                    .converted_value
                    .as_ref()
                    .or(position.value.as_ref())
                    .expect("value matched Some above");
                agg.value_minor += figure.minor_units();
                agg.fx_missing |= position.fx_missing;
            }
        }
    }
    Ok(by_account)
}

/// Builds one row's figures from its two legs (the snapshot fold's
/// per-row core, shared by the account rows and the bucket).
fn row_figures(
    cash_minor: i64,
    agg: Option<&SecAgg>,
    currency_id: Option<i64>,
    base_currency: Option<i64>,
    timeline: Option<&FxTimeline>,
    as_of: &str,
    complete: &mut bool,
) -> (f64, f64, f64, Option<f64>, i64, i64) {
    let securities_minor = agg.map(|a| a.value_minor).unwrap_or(0);
    let (assets_minor, liabilities_minor) = split_legs(cash_minor, securities_minor);
    let value_minor = cash_minor + securities_minor;
    let value_base = match (timeline, base_currency, currency_id) {
        (Some(tl), Some(base), Some(cur)) => {
            match convert_flow(value_minor, Some(cur), Some(base), as_of, tl) {
                Some(converted) => Some(units(converted)),
                None => {
                    *complete = false;
                    None
                }
            }
        }
        (_, Some(_), None) => {
            *complete = false;
            None
        }
        _ => None,
    };
    (
        units(assets_minor),
        units(liabilities_minor),
        units(value_minor),
        value_base,
        assets_minor,
        liabilities_minor,
    )
}

/// The net-worth snapshot (the [`OwnedAccess::report_net_worth`]
/// body — same E0119 delegation as [`activity`]/[`balances`]).
pub(crate) fn net_worth(db: &OwnedDatabase, q: &ReportNetWorthQuery) -> Result<ReportNetWorth> {
    net_worth_at(db, &q.as_of, q.base_currency)
}

/// The net-worth snapshot at one date (issue #20): the cash leg
/// ([`BALANCES_SELECT`], verbatim) merged once with the securities leg
/// ([`OwnedAccess::holdings`] at the same date). The totals sum the
/// converted legs when a base currency is set, the unconverted legs
/// otherwise (the annual report's convention).
pub(crate) fn net_worth_at(
    db: &OwnedDatabase,
    as_of: &str,
    base_currency: Option<i64>,
) -> Result<ReportNetWorth> {
    let conn = db.connect()?;
    let cash = cash_legs(&conn, as_of)?;
    let securities = securities_legs(db, as_of)?;
    let timeline = match base_currency {
        Some(_) => Some(fx_timeline(&conn)?),
        None => None,
    };

    let mut complete = true;
    let mut rows = Vec::with_capacity(cash.len() + 1);
    let mut assets_total = 0.0f64;
    let mut liabilities_total = 0.0f64;

    for (account_id, name, kind, closed, currency_id, currency_iso, cash_minor) in cash {
        // The CHECK confines the column to the five spellings; the
        // fallthrough keeps a corrupted row honest (the `balances()`
        // precedent).
        let account_kind = match kind.as_str() {
            "cash" => AccountKind::Cash,
            "credit" => AccountKind::Credit,
            "investment" => AccountKind::Investment,
            "other" => AccountKind::Other,
            _ => AccountKind::Bank,
        };
        let agg = securities.get(&Some(account_id));
        let (assets, liabilities, value, value_base, assets_minor, liabilities_minor) =
            row_figures(
                cash_minor, agg, currency_id, base_currency, timeline.as_ref(), as_of, &mut complete,
            );
        accumulate_totals(
            base_currency,
            timeline.as_ref(),
            currency_id,
            as_of,
            assets_minor,
            liabilities_minor,
            assets,
            liabilities,
            &mut assets_total,
            &mut liabilities_total,
        );
        rows.push(ReportNetWorthRow {
            account_id: Some(account_id),
            account_name: Some(name),
            account_kind: Some(account_kind),
            currency_id,
            currency_iso,
            closed,
            cash: units(cash_minor),
            securities: units(agg.map(|a| a.value_minor).unwrap_or(0)),
            price_missing: agg.is_some_and(|a| a.price_missing),
            fx_missing: agg.is_some_and(|a| a.fx_missing),
            assets,
            liabilities,
            value,
            value_base,
        });
    }

    // The account-less positions bucket (never dropped — "include
    // historical positions, cash and debt once"), ordered last.
    if let Some(agg) = securities.get(&None) {
        let (assets, liabilities, value, value_base, assets_minor, liabilities_minor) =
            row_figures(0, Some(agg), None, base_currency, timeline.as_ref(), as_of, &mut complete);
        accumulate_totals(
            base_currency,
            timeline.as_ref(),
            None,
            as_of,
            assets_minor,
            liabilities_minor,
            assets,
            liabilities,
            &mut assets_total,
            &mut liabilities_total,
        );
        rows.push(ReportNetWorthRow {
            account_id: None,
            account_name: None,
            account_kind: None,
            currency_id: None,
            currency_iso: None,
            closed: false,
            cash: 0.0,
            securities: units(agg.value_minor),
            price_missing: agg.price_missing,
            fx_missing: agg.fx_missing,
            assets,
            liabilities,
            value,
            value_base,
        });
    }

    Ok(ReportNetWorth {
        as_of: as_of.to_string(),
        base_currency_id: base_currency,
        complete,
        rows,
        assets: assets_total,
        liabilities: liabilities_total,
        net_worth: assets_total - liabilities_total,
    })
}

/// Adds one row's legs to the report totals. Without a base currency
/// the raw legs sum (the unconverted-mix policy — every figure keeps
/// its own currency). With one, the legs convert at the same dated
/// rate as the row's `value_base`; a row that cannot convert (no
/// currency, or no rate — `complete` already false) keeps its legs
/// out of the base totals rather than mixing currencies silently.
#[allow(clippy::too_many_arguments)]
fn accumulate_totals(
    base_currency: Option<i64>,
    timeline: Option<&FxTimeline>,
    currency_id: Option<i64>,
    as_of: &str,
    assets_minor: i64,
    liabilities_minor: i64,
    assets: f64,
    liabilities: f64,
    assets_total: &mut f64,
    liabilities_total: &mut f64,
) {
    match (base_currency, timeline, currency_id) {
        (None, _, _) => {
            *assets_total += assets;
            *liabilities_total += liabilities;
        }
        (Some(base), Some(tl), Some(cur)) => {
            if let (Some(a), Some(l)) = (
                convert_flow(assets_minor, Some(cur), Some(base), as_of, tl),
                convert_flow(liabilities_minor, Some(cur), Some(base), as_of, tl),
            ) {
                *assets_total += units(a);
                *liabilities_total += units(l);
            }
        }
        // Base set, row unconvertible: the legs stay out (flagged).
        (Some(_), _, _) => {}
    }
}

/// Resolves the month-end grid over `[from, to]`, shared by the two
/// history folds (issue #20's net-worth history and issue #21's
/// account history — one walk, never two drifting copies): the
/// coverage start when `from` is omitted (the earliest dated
/// transaction, else the month of `to` — an empty ledger is one
/// honest bar), the [`MAX_NW_POINTS`] clamp (the start moves forward;
/// the echo says the resolved month, never the request). Returns
/// `(start_idx, end_idx, from_echo)`.
fn month_grid(conn: &Connection, from: Option<&str>, to: &str) -> Result<(i64, i64, String)> {
    let start = match from {
        Some(from) => from.to_string(),
        None => {
            let earliest: Option<String> = conn
                .query_row(
                    "SELECT MIN(date) FROM transactions WHERE date IS NOT NULL",
                    [],
                    |row| row.get::<_, Option<String>>(0),
                )
                .map_err(map_err)?;
            match earliest {
                Some(date) => date,
                None => format!("{}-01", &to[..7]),
            }
        }
    };

    let end_idx = month_index(to);
    let start_idx = month_index(&start).max(end_idx.saturating_sub(MAX_NW_POINTS - 1));
    let from_echo = match from {
        Some(from) => from.to_string(),
        None => {
            let year = start_idx.div_euclid(12);
            let month = start_idx.rem_euclid(12) + 1;
            format!("{year:04}-{month:02}-01")
        }
    };
    Ok((start_idx, end_idx, from_echo))
}

/// The month-end date of a grid index, capped at `to` (the partial
/// month is struck AT `to` — ISO dates compare lexicographically).
fn grid_as_of(idx: i64, to: &str) -> String {
    let year = idx.div_euclid(12);
    let month = idx.rem_euclid(12) + 1;
    let month_end_date = month_end(year, month);
    if month_end_date.as_str() < to {
        month_end_date
    } else {
        to.to_string()
    }
}

/// The net-worth history (issue #20): one month-end snapshot per
/// month over `[from, to]`, the month ends capped at `to` (the
/// partial month is the capped last bar). Every point replays its own
/// date — no backfill from current balances.
pub(crate) fn net_worth_history(
    db: &OwnedDatabase,
    q: &ReportNetWorthHistoryQuery,
) -> Result<ReportNetWorthHistory> {
    let conn = db.connect()?;
    let (start_idx, end_idx, from_echo) = month_grid(&conn, q.from.as_deref(), &q.to)?;

    let mut points = Vec::new();
    let mut complete = true;
    for idx in start_idx..=end_idx {
        let as_of = grid_as_of(idx, &q.to);
        let snapshot = net_worth_at(db, &as_of, q.base_currency)?;
        if !snapshot.complete {
            complete = false;
        }
        points.push(ReportNetWorthHistoryPoint {
            period: format!(
                "{:04}-{:02}",
                idx.div_euclid(12),
                idx.rem_euclid(12) + 1
            ),
            as_of,
            assets: snapshot.assets,
            liabilities: snapshot.liabilities,
            net_worth: snapshot.net_worth,
            complete: snapshot.complete,
        });
    }

    Ok(ReportNetWorthHistory {
        from: from_echo,
        to: q.to.clone(),
        base_currency_id: q.base_currency,
        complete,
        points,
    })
}

// -- The account reports (issue #21 — ADR-040) --------------------------------

/// The fixed group order of the account-balances report: bank/cash →
/// investment → credit → other (the account-less bucket joins
/// `other`, last).
const BALANCE_GROUP_ORDER: [AccountBalanceGroup; 4] = [
    AccountBalanceGroup::BankCash,
    AccountBalanceGroup::Investment,
    AccountBalanceGroup::Credit,
    AccountBalanceGroup::Other,
];

/// The account-balances report (issue #21): ONE
/// [`net_worth_at`] snapshot, partitioned into the ordered groups —
/// no second valuation engine, and the rows are the snapshot's rows
/// verbatim (an investment account's cash and securities legs stay
/// separate inside the row, never duplicated across groups). The
/// group subtotals sum the rows' own-currency figures (a
/// mixed-currency group is the best-effort unconverted sum — the
/// annual report's convention) plus the converted `value_base` sum,
/// which skips the rows that cannot convert (they are flagged and
/// the report goes incomplete). Empty groups are dropped. The report
/// totals are the snapshot's, verbatim.
pub(crate) fn account_balances(
    db: &OwnedDatabase,
    q: &ReportAccountBalancesQuery,
) -> Result<ReportAccountBalances> {
    let snapshot = net_worth_at(db, &q.as_of, q.base_currency)?;

    let mut grouped: BTreeMap<AccountBalanceGroup, Vec<ReportNetWorthRow>> = BTreeMap::new();
    for row in snapshot.rows {
        grouped
            .entry(AccountBalanceGroup::of(row.account_kind))
            .or_default()
            .push(row);
    }

    let mut groups = Vec::new();
    for key in BALANCE_GROUP_ORDER {
        let Some(rows) = grouped.remove(&key) else {
            continue; // empty group dropped (the menu's rule)
        };
        let mut assets = 0.0f64;
        let mut liabilities = 0.0f64;
        let mut value = 0.0f64;
        let mut value_base = 0.0f64;
        for row in &rows {
            assets += row.assets;
            liabilities += row.liabilities;
            value += row.value;
            if let Some(converted) = row.value_base {
                value_base += converted;
            }
        }
        groups.push(ReportAccountBalanceGroupRow {
            group: key,
            rows,
            assets,
            liabilities,
            value,
            value_base: q.base_currency.map(|_| value_base),
        });
    }

    Ok(ReportAccountBalances {
        as_of: q.as_of.clone(),
        base_currency_id: q.base_currency,
        complete: snapshot.complete,
        groups,
        assets: snapshot.assets,
        liabilities: snapshot.liabilities,
        net_worth: snapshot.net_worth,
    })
}

/// The account history (issue #21): the shared [`month_grid`] walk,
/// one [`net_worth_at`] snapshot per month-end, one series per
/// selected account — each point is the account's cash+securities
/// value at that date (a bank account's series IS its ledger
/// balance; an investment account's includes its positions, valued
/// at the month-end). The selection keeps the request order
/// (de-duplicated by the query); an empty selection yields every
/// account in the snapshot's name order. An unknown account id is a
/// 400 (the `require_ref` precedent). A position with no valid quote
/// contributes zero to its month's value — the snapshot's
/// `price_missing` flag is a snapshot-level honesty marker, the
/// history points carry the figures only (ADR-040).
pub(crate) fn account_history(
    db: &OwnedDatabase,
    q: &ReportAccountHistoryQuery,
) -> Result<ReportAccountHistory> {
    let conn = db.connect()?;
    for id in &q.accounts {
        let known: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM accounts WHERE id = ?",
                params![id],
                |row| row.get(0),
            )
            .map_err(map_err)?;
        if known == 0 {
            return Err(Error::InvalidParameter(format!("unknown account {id}")));
        }
    }
    let (start_idx, end_idx, from_echo) = month_grid(&conn, q.from.as_deref(), &q.to)?;
    let selected: BTreeSet<i64> = q.accounts.iter().copied().collect();

    let mut series: Vec<AccountHistorySeries> = Vec::new();
    let mut index_of: BTreeMap<i64, usize> = BTreeMap::new();
    let mut complete = true;
    for idx in start_idx..=end_idx {
        let as_of = grid_as_of(idx, &q.to);
        let snapshot = net_worth_at(db, &as_of, q.base_currency)?;
        if !snapshot.complete {
            complete = false;
        }
        let period = format!("{:04}-{:02}", idx.div_euclid(12), idx.rem_euclid(12) + 1);
        for row in &snapshot.rows {
            // The account-less bucket has no series (it is not an
            // account); the selection filters the rest.
            let Some(account_id) = row.account_id else {
                continue;
            };
            if !selected.is_empty() && !selected.contains(&account_id) {
                continue;
            }
            let point = AccountHistoryPoint {
                period: period.clone(),
                as_of: as_of.clone(),
                balance: row.value,
                balance_base: row.value_base,
            };
            match index_of.get(&account_id) {
                Some(&i) => series[i].points.push(point),
                None => {
                    series.push(AccountHistorySeries {
                        account_id,
                        // Every cash-leg row carries its account's
                        // identity (NOT NULL name, the kind from the
                        // CHECKed column, the closed flag).
                        account_name: row
                            .account_name
                            .clone()
                            .expect("account rows carry the name"),
                        account_kind: row
                            .account_kind
                            .expect("account rows carry the kind"),
                        currency_id: row.currency_id,
                        currency_iso: row.currency_iso.clone(),
                        closed: row.closed,
                        points: vec![point],
                    });
                    index_of.insert(account_id, series.len() - 1);
                }
            }
        }
    }

    // The request order (the user's comparison order); an empty
    // selection keeps the snapshot's name order already.
    if !selected.is_empty() {
        series.sort_by_key(|s| {
            q.accounts
                .iter()
                .position(|id| *id == s.account_id)
                .unwrap_or(usize::MAX)
        });
    }

    Ok(ReportAccountHistory {
        from: from_echo,
        to: q.to.clone(),
        base_currency_id: q.base_currency,
        complete,
        series,
    })
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    use super::*;
    use xmoney_core::owned::OwnedAccess;

    /// Unique-per-test temp database path (the `owned.rs` pattern —
    /// no tempfile dependency).
    fn temp_path(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "xmoney-reports-{}-{}-{}",
            tag,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.subsec_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).expect("temp dir");
        dir.join("xmoney.sqlite")
    }

    fn cleanup(path: &Path) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::remove_dir_all(parent);
        }
    }

    /// The seeded shape (one account per currency, a transfer pair,
    /// an undated sentinel, a security transaction, a split and a
    /// future-rate guard):
    ///
    /// | id | account   | currency | date       | amount    | notes            |
    /// |----|-----------|----------|------------|-----------|------------------|
    /// | 1  | Conto EUR | EUR      | 2026-01-10 | +2000.00  | Stipendio        |
    /// | 2  | Conto EUR | EUR      | 2026-01-20 | −80.00    | Alimentari       |
    /// | 3  | Conto USD | USD      | 2026-02-10 | −100.00   | uncategorised    |
    /// | 4  | Conto EUR | EUR      | 2026-03-01 | −500.00   | transfer leg     |
    /// | 5  | Conto USD | USD      | 2026-03-02 | +500.00   | transfer leg     |
    /// | 6  | Conto EUR | EUR      | (undated)  | −25.00    | sentinel         |
    /// | 7  | Conto EUR | EUR      | 2026-03-10 | −1004.90  | security txn     |
    /// | 8  | Conto TEST| TEST     | 2026-02-20 | −10.00    | no rate → flag   |
    ///
    /// Rates: EUR→USD 2.0 from 2026-01-01 (the flow dates use it),
    /// 4.0 from 2026-06-01 (the future guard — never used); EUR→ITL
    /// 1000.0 from 2001-01-10.
    ///
    /// The issue #20 side (net worth): security 201 carries **no**
    /// observation (the `price_missing` probe); the positions table
    /// feeds the holdings **fallback** (transaction 7 has no
    /// investment_details, so the replay touches no key):
    ///
    /// | position | security | account  | qty | notes                  |
    /// |----------|----------|----------|-----|------------------------|
    /// | 1        | 200      | 1 (EUR)  | 3   | valued (quotes below)  |
    /// | 2        | 200      | (none)   | 2   | the account-less bucket|
    /// | 3        | 201      | 1 (EUR)  | 5   | price_missing          |
    ///
    /// Quotes of 200: 100.00 from 2026-01-01, 200.00 from 2026-03-01
    /// (the historical-price-change probe).
    fn seeded(tag: &str) -> OwnedDatabase {
        let path = temp_path(tag);
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code, symbol) VALUES
                 (1, 43, 'Euro', 'EUR', '€'),
                 (2, 51, 'Dollar', 'USD', '$'),
                 (3, 24, 'Lira', 'ITL', 'L.'),
                 (4, 999, 'Test', 'TEST', 'T');
             INSERT INTO category_groups (id, source_id, name) VALUES
                 (1, 1, 'Spese'), (2, 2, 'Redditi');
             INSERT INTO categories (id, source_id, name, parent_id, level, tax, group_id) VALUES
                 (10, 10, 'Alimentari', NULL, 0, 0, 1),
                 (11, 11, 'Supermercato', 10, 1, 0, 1),
                 (12, 12, 'Stipendio', NULL, 0, 1, 2),
                 (13, 13, 'Trasf. Interni', NULL, 0, 0, NULL);
             INSERT INTO payees (id, source_id, name, hidden) VALUES
                 (100, 100, 'Supermercati', 0), (101, 101, 'Datore', 0);
             INSERT INTO accounts (id, source_id, name, currency_id, account_kind, closed) VALUES
                 (1, 10, 'Conto EUR', 1, 'bank', 0),
                 (2, 20, 'Conto USD', 2, 'bank', 0),
                 (3, 30, 'Conto ITL chiuso', 3, 'bank', 1),
                 (4, 40, 'Conto TEST', 4, 'other', 0);
             INSERT INTO securities (id, source_id, name, symbol, currency_id) VALUES
                 (200, 200, 'Indice Test', '$T:IDX', 1),
                 (201, 201, 'Senza Quota', NULL, 1);
             INSERT INTO positions (id, source_id, security_id, account_id, quantity) VALUES
                 (1, 300, 200, 1, 3.0),
                 (2, 301, 200, NULL, 2.0),
                 (3, 302, 201, 1, 5.0);
             INSERT INTO price_observations (id, source_id, security_id, date, price_minor, source) VALUES
                 (1, 400, 200, '2026-01-01', 1000000, NULL),
                 (2, 401, 200, '2026-03-01', 2000000, NULL);
             INSERT INTO transactions (id, source_id, account_id, category_id, payee_id, date, amount_minor, security_id) VALUES
                 (1, 1000, 1, 12, 101, '2026-01-10', 20000000, NULL),
                 (2, 1001, 1, 10, 100, '2026-01-20', -800000, NULL),
                 (3, 1002, 2, NULL, NULL, '2026-02-10', -1000000, NULL),
                 (4, 1003, 1, 13, NULL, '2026-03-01', -5000000, NULL),
                 (5, 1004, 2, 13, NULL, '2026-03-02', 5000000, NULL),
                 (6, 1005, 1, NULL, NULL, NULL, -250000, NULL),
                 (7, 1006, 1, NULL, NULL, '2026-03-10', -10049000, 200),
                 (8, 1007, 4, NULL, NULL, '2026-02-20', -100000, NULL);
             INSERT INTO transfers (id, source_id, from_transaction_id, to_transaction_id)
                 VALUES (1, 500, 4, 5);
             INSERT INTO transaction_splits (id, transaction_id, category_id, amount_minor)
                 VALUES (1, 1, 11, -800000);
             INSERT INTO fx_rates (from_currency_id, to_currency_id, rate, effective_date) VALUES
                 (1, 2, 2.0, '2026-01-01'),
                 (1, 2, 4.0, '2026-06-01'),
                 (1, 3, 1000.0, '2001-01-10');",
        )
        .map_err(map_err)
        .expect("seed");
        owned
    }

    fn activity(owned: &OwnedDatabase, q: ReportActivityQuery) -> ReportActivity {
        owned.report_activity(&q).expect("report_activity")
    }

    fn month_query(group_by: Option<&str>) -> ReportActivityQuery {
        ReportActivityQuery::new(
            None, None, group_by.map(str::to_string), None, None, None, None, None, None,
            None, None, None,
        )
        .expect("query")
    }

    #[test]
    fn month_grouping_exclusions_and_subtotals() {
        let owned = seeded("months");
        let path = owned.path().to_path_buf();
        let r = activity(&owned, month_query(None));

        // Three month rows; the transfer legs and the undated
        // sentinel stay out of the fold (the annual exclusions).
        assert_eq!(r.rows.len(), 3);
        let m1 = &r.rows[0];
        assert_eq!(m1.period.as_deref(), Some("2026-01"));
        assert_eq!(m1.income, 2000.0);
        assert_eq!(m1.expenses, -80.0);
        assert_eq!(m1.net, 1920.0);
        assert_eq!(m1.operations, 2);
        let m2 = &r.rows[1];
        assert_eq!(m2.period.as_deref(), Some("2026-02"));
        assert_eq!(m2.income, 0.0);
        assert_eq!(m2.expenses, -110.0); // −100 USD + −10 TEST
        assert_eq!(m2.operations, 2);
        let m3 = &r.rows[2];
        assert_eq!(m3.period.as_deref(), Some("2026-03"));
        assert_eq!(m3.expenses, -1004.90);
        assert_eq!(m3.operations, 1);

        // Totals + the exclusion counters.
        assert_eq!(r.income, 2000.0);
        assert_eq!(r.expenses, -1194.90);
        assert_eq!(r.net, 805.10);
        assert_eq!(r.operations, 5);
        assert_eq!(r.undated_operations, 1);
        assert_eq!(r.transfer_operations, 2);
        assert!(r.complete);

        // The unconverted per-currency subtotals (EUR: rows 1/2/7 —
        // the undated row 6 is skipped before the subtotals too).
        assert_eq!(r.currency_subtotals.len(), 3);
        let eur = &r.currency_subtotals[0];
        assert_eq!(eur.currency_iso.as_deref(), Some("EUR"));
        assert_eq!(eur.income, 2000.0);
        assert_eq!(eur.expenses, -1084.90);
        assert_eq!(eur.operations, 3);
        let usd = &r.currency_subtotals[1];
        assert_eq!(usd.currency_iso.as_deref(), Some("USD"));
        assert_eq!(usd.expenses, -100.0);
        assert_eq!(usd.operations, 1);
        let test = &r.currency_subtotals[2];
        assert_eq!(test.currency_iso.as_deref(), Some("TEST"));
        assert_eq!(test.expenses, -10.0);
        assert_eq!(test.operations, 1);

        cleanup(&path);
    }

    #[test]
    fn base_conversion_uses_the_flow_date_rate() {
        let owned = seeded("fx");
        let path = owned.path().to_path_buf();
        let q = ReportActivityQuery::new(
            None, None, None, None, None, None, None, None, None, None, None, Some(1),
        )
        .expect("query");
        let r = activity(&owned, q);

        // Row 3 (−100 USD, 2026-02-10) converts at the 2.0 rate dated
        // 2026-01-01 — never the future 4.0 (2026-06-01). Row 8
        // (TEST) has no rate: it leaves the totals, flags the report
        // incomplete, and stays in the operations and the subtotals.
        assert!(!r.complete);
        assert_eq!(r.income, 2000.0);
        assert_eq!(r.expenses, -1134.90); // −80 −50 −1004.90
        assert_eq!(r.net, 865.10);
        assert_eq!(r.operations, 5); // the unresolvable row still counts
        let feb = r.rows.iter().find(|row| row.period.as_deref() == Some("2026-02")).expect("feb");
        assert_eq!(feb.expenses, -50.0); // −50 converted + 0 for TEST
        assert_eq!(feb.operations, 2);
        // The subtotals stay the unconverted view.
        let test = r
            .currency_subtotals
            .iter()
            .find(|s| s.currency_iso.as_deref() == Some("TEST"))
            .expect("TEST subtotal");
        assert_eq!(test.expenses, -10.0);
        assert_eq!(test.operations, 1);

        cleanup(&path);
    }

    #[test]
    fn group_dimensions_label_and_order() {
        let owned = seeded("dims");
        let path = owned.path().to_path_buf();

        // Category: name ascending, the NULL bucket last; the split
        // on row 1 never double-counts (Stipendio keeps 1 operation,
        // Supermercato gets no row).
        let r = activity(&owned, month_query(Some("category")));
        let names: Vec<Option<&str>> = r
            .rows
            .iter()
            .map(|row| row.category_name.as_deref())
            .collect();
        assert_eq!(names, vec![Some("Alimentari"), Some("Stipendio"), None]);
        let stipendio = &r.rows[1];
        assert_eq!(stipendio.category_id, Some(12));
        assert_eq!(stipendio.income, 2000.0);
        assert_eq!(stipendio.operations, 1);
        assert!(r.rows.iter().all(|row| row.category_name != Some("Supermercato".to_string())));

        // Payee: the NULL bucket carries rows 3 and 7.
        let r = activity(&owned, month_query(Some("payee")));
        let payees: Vec<Option<&str>> = r
            .rows
            .iter()
            .map(|row| row.payee_name.as_deref())
            .collect();
        assert_eq!(payees, vec![Some("Datore"), Some("Supermercati"), None]);
        // The NULL bucket carries rows 3, 7 and 8.
        assert_eq!(r.rows[2].operations, 3);

        // Account: name ascending; the closed ITL account has no
        // transactions and no row.
        let r = activity(&owned, month_query(Some("account")));
        let accounts: Vec<Option<&str>> = r
            .rows
            .iter()
            .map(|row| row.account_name.as_deref())
            .collect();
        assert_eq!(accounts, vec![Some("Conto EUR"), Some("Conto TEST"), Some("Conto USD")]);

        // Group: «Redditi» (Stipendio) then «Spese» (Alimentari),
        // the NULL bucket last (rows 3/7 have no category → no group).
        let r = activity(&owned, month_query(Some("group")));
        let groups: Vec<Option<&str>> = r
            .rows
            .iter()
            .map(|row| row.group_name.as_deref())
            .collect();
        assert_eq!(groups, vec![Some("Redditi"), Some("Spese"), None]);
        assert_eq!(r.rows[0].group_id, Some(2));
        assert_eq!(r.rows[1].group_id, Some(1));

        cleanup(&path);
    }

    #[test]
    fn include_flags_toggle_the_exclusions() {
        let owned = seeded("flags");
        let path = owned.path().to_path_buf();

        // include_transfers = true: the pair legs fold in — and the
        // USD leg converts at the flow date's rate (+500 USD → +250
        // EUR at 2.0), so the month's figures are mixed-currency
        // converted sums.
        let q = ReportActivityQuery::new(
            None, None, None, None, None, None, None, None, None, Some(true), None, Some(1),
        )
        .expect("query");
        let r = activity(&owned, q);
        let mar = r.rows.iter().find(|row| row.period.as_deref() == Some("2026-03")).expect("mar");
        assert_eq!(mar.income, 250.0);
        assert_eq!(mar.expenses, -1504.90); // −500 −1004.90
        assert_eq!(mar.net, -1254.90);
        assert_eq!(mar.operations, 3);
        assert_eq!(r.operations, 7);

        // include_investments = false: the security transaction (row
        // 7) leaves the fold — March keeps only the transfer legs.
        let q = ReportActivityQuery::new(
            None, None, None, None, None, None, None, None, None, None, Some(false), None,
        )
        .expect("query");
        let r = activity(&owned, q);
        assert_eq!(r.operations, 4); // rows 1/2/3/8 — row 7 leaves
        assert!(r.rows.iter().all(|row| row.period.as_deref() != Some("2026-03")));
        assert_eq!(r.expenses, -190.0); // −80 −100 −10
        assert_eq!(r.net, 1810.0);

        cleanup(&path);
    }

    #[test]
    fn date_window_is_inclusive() {
        let owned = seeded("window");
        let path = owned.path().to_path_buf();

        // from = to = 2026-01-10 pins the two January rows (both
        // boundary dates inclusive: row 1 IS the from date).
        let q = ReportActivityQuery::new(
            Some("2026-01-10".into()),
            Some("2026-01-20".into()),
            None, None, None, None, None, None, None, None, None, None,
        )
        .expect("query");
        let r = activity(&owned, q);
        assert_eq!(r.operations, 2);
        assert_eq!(r.income, 2000.0);
        assert_eq!(r.expenses, -80.0);
        // The undated counter ignores the window entirely (the row
        // has no date to place it in) — but it is still counted.
        assert_eq!(r.undated_operations, 1);

        cleanup(&path);
    }

    #[test]
    fn balances_replay_to_the_as_of_date() {
        let owned = seeded("balances");
        let path = owned.path().to_path_buf();

        // as_of 2026-03-15, base EUR: every dated row up to the date
        // plus the undated sentinel; the USD account converts at the
        // as-of rate (2.0 — the future 4.0 never applies); the TEST
        // account has no rate → None + incomplete.
        let q = ReportBalancesQuery::new(Some("2026-03-15".into()), Some(1)).expect("query");
        let r = owned.report_balances(&q).expect("balances");
        assert_eq!(r.rows.len(), 4);
        let eur = &r.rows[0];
        assert_eq!(eur.account_name, "Conto EUR");
        // 2000 − 80 − 500 − 25 (undated) − 1004.90 = 390.10
        assert_eq!(eur.balance, 390.10);
        assert_eq!(eur.balance_base, Some(390.10));
        let usd = r.rows.iter().find(|row| row.account_name == "Conto USD").expect("USD");
        // −100 + 500 = 400 USD → 200.00 EUR at the as-of rate.
        assert_eq!(usd.balance, 400.0);
        assert_eq!(usd.balance_base, Some(200.0));
        let itl = r.rows.iter().find(|row| row.account_name == "Conto ITL chiuso").expect("ITL");
        assert!(itl.closed);
        assert_eq!(itl.balance, 0.0);
        assert_eq!(itl.balance_base, Some(0.0));
        let test = r.rows.iter().find(|row| row.account_name == "Conto TEST").expect("TEST");
        assert_eq!(test.balance, -10.0);
        assert_eq!(test.balance_base, None);
        assert!(!r.complete);

        // as_of 2026-01-31 without a base: the February rows are
        // out, the undated sentinel is in (1895.00), and the
        // converted column is None everywhere (nothing was asked to
        // convert — trivially complete).
        let q = ReportBalancesQuery::new(Some("2026-01-31".into()), None).expect("query");
        let r = owned.report_balances(&q).expect("balances");
        let eur = &r.rows[0];
        assert_eq!(eur.balance, 1895.0); // 2000 − 80 − 25
        assert_eq!(eur.balance_base, None);
        assert!(r.complete);

        cleanup(&path);
    }

    #[test]
    fn query_validation_rejects_bad_parameters() {
        // The defaults: month grouping, transfers out, investments in.
        let q = month_query(None);
        assert_eq!(q.group_by, ReportGroupBy::Month);
        assert!(!q.include_transfers);
        assert!(q.include_investments);
        assert_eq!(q.from, None);
        assert_eq!(q.to, None);

        // An empty date filter is absent (the normalise rule).
        let q = ReportActivityQuery::new(
            Some("  ".into()), Some("".into()), None, None, None, None, None, None, None,
            None, None, None,
        )
        .expect("query");
        assert_eq!(q.from, None);
        assert_eq!(q.to, None);

        // A reversed range and an unknown dimension are rejected.
        let err = ReportActivityQuery::new(
            Some("2026-02-01".into()), Some("2026-01-01".into()), None, None, None, None,
            None, None, None, None, None, None,
        )
        .expect_err("reversed");
        assert!(matches!(err, xmoney_core::Error::InvalidParameter(_)), "{err:?}");
        let err = ReportActivityQuery::new(
            None, None, Some("quarter".into()), None, None, None, None, None, None, None,
            None, None,
        )
        .expect_err("quarter");
        assert!(matches!(err, xmoney_core::Error::InvalidParameter(_)), "{err:?}");

        // The as-of date is required.
        let err = ReportBalancesQuery::new(None, None).expect_err("none");
        assert!(matches!(err, xmoney_core::Error::InvalidParameter(_)), "{err:?}");
        let err = ReportBalancesQuery::new(Some("15/03/2026".into()), None).expect_err("shape");
        assert!(matches!(err, xmoney_core::Error::InvalidParameter(_)), "{err:?}");

        // The net-worth queries validate the same way (plus the
        // history's range direction).
        let err = ReportNetWorthQuery::new(None, None).expect_err("none");
        assert!(matches!(err, xmoney_core::Error::InvalidParameter(_)), "{err:?}");
        let err = ReportNetWorthHistoryQuery::new(
            Some("2026-03-01".into()), Some("2026-01-01".into()), None,
        )
        .expect_err("reversed");
        assert!(matches!(err, xmoney_core::Error::InvalidParameter(_)), "{err:?}");
        let err = ReportNetWorthHistoryQuery::new(None, None, None).expect_err("no to");
        assert!(matches!(err, xmoney_core::Error::InvalidParameter(_)), "{err:?}");
    }

    fn snapshot(owned: &OwnedDatabase, as_of: &str, base: Option<i64>) -> ReportNetWorth {
        owned
            .report_net_worth(&ReportNetWorthQuery::new(Some(as_of.into()), base).expect("query"))
            .expect("report_net_worth")
    }

    fn history(
        owned: &OwnedDatabase,
        from: Option<&str>,
        to: &str,
    ) -> ReportNetWorthHistory {
        owned
            .report_net_worth_history(
                &ReportNetWorthHistoryQuery::new(
                    from.map(str::to_string),
                    Some(to.into()),
                    None,
                )
                .expect("query"),
            )
            .expect("report_net_worth_history")
    }

    /// The snapshot's pure calendar/split helpers (the month-end grid
    /// and the sign split — no DB needed).
    #[test]
    fn net_worth_calendar_and_split_helpers() {
        assert_eq!(month_end(2024, 2), "2024-02-29"); // leap
        assert_eq!(month_end(2000, 2), "2000-02-29"); // the 400 rule
        assert_eq!(month_end(2026, 2), "2026-02-28");
        assert_eq!(month_end(2026, 12), "2026-12-31");
        assert_eq!(month_index("2026-01-15"), 2026 * 12);
        // A negative cash leg is a liability; a positive one is not.
        assert_eq!(split_legs(-500, 300), (300, 500));
        assert_eq!(split_legs(0, 0), (0, 0));
    }

    /// The snapshot without a base currency: the unconverted-mix
    /// totals, the assets/liabilities split, the closed account's row,
    /// the undated sentinel inside the replay, the `price_missing`
    /// flag and the account-less bucket last.
    #[test]
    fn net_worth_snapshot_rows_flags_and_bucket() {
        let owned = seeded("nw-snapshot");
        let path = owned.path().to_path_buf();
        let r = snapshot(&owned, "2026-01-31", None);

        assert_eq!(r.as_of, "2026-01-31");
        assert_eq!(r.base_currency_id, None);
        assert!(r.complete);

        // Four account rows (name order) + the bucket last.
        assert_eq!(r.rows.len(), 5);
        let names: Vec<Option<&str>> =
            r.rows.iter().map(|row| row.account_name.as_deref()).collect();
        assert_eq!(
            names,
            vec![
                Some("Conto EUR"),
                Some("Conto ITL chiuso"),
                Some("Conto TEST"),
                Some("Conto USD"),
                None,
            ]
        );

        let eur = r.rows.first().expect("eur");
        // Cash 2000 − 80 − 25 (the undated sentinel counts; the March
        // rows are future); securities 3 × 100.00 = 300.00 — and
        // security 201's position raises price_missing (never a silent
        // zero).
        assert_eq!(eur.cash, 1895.0);
        assert_eq!(eur.securities, 300.0);
        assert_eq!(eur.assets, 2195.0);
        assert_eq!(eur.liabilities, 0.0);
        assert_eq!(eur.value, 2195.0);
        assert_eq!(eur.value_base, None);
        assert!(eur.price_missing);
        assert!(!eur.fx_missing);
        assert!(!eur.closed);
        assert_eq!(eur.account_kind, Some(AccountKind::Bank));
        assert_eq!(eur.currency_id, Some(1));
        assert_eq!(eur.currency_iso.as_deref(), Some("EUR"));

        let itl = r.rows.iter().find(|row| row.account_id == Some(3)).expect("itl");
        assert!(itl.closed); // the closed account keeps its row
        assert_eq!(itl.cash, 0.0);

        let usd = r.rows.iter().find(|row| row.account_id == Some(2)).expect("usd");
        assert_eq!(usd.cash, 0.0); // the February row is future

        // The account-less bucket: 2 × 100.00, never dropped.
        let bucket = r.rows.last().expect("bucket");
        assert_eq!(bucket.account_id, None);
        assert_eq!(bucket.account_name, None);
        assert_eq!(bucket.account_kind, None);
        assert_eq!(bucket.currency_id, None);
        assert!(!bucket.closed);
        assert_eq!(bucket.cash, 0.0);
        assert_eq!(bucket.securities, 200.0);
        assert!(!bucket.price_missing);

        // Unconverted-mix totals: EUR + USD legs sum raw.
        assert_eq!(r.assets, 2395.0);
        assert_eq!(r.liabilities, 0.0);
        assert_eq!(r.net_worth, 2395.0);

        cleanup(&path);
    }

    /// The snapshot with a base currency: the per-row `value_base`
    /// converts at the as-of rate (the future 4.0 never applies), the
    /// transfer legs land in **both** accounts exactly once, the
    /// negative TEST cash becomes a liability and leaves the base
    /// totals (unconvertible), and the bucket (no currency) too.
    #[test]
    fn net_worth_snapshot_base_conversion() {
        let owned = seeded("nw-base");
        let path = owned.path().to_path_buf();
        let r = snapshot(&owned, "2026-03-31", Some(1));

        assert_eq!(r.base_currency_id, Some(1));
        assert!(!r.complete); // TEST + the bucket cannot convert

        let eur = r.rows.first().expect("eur");
        // Cash includes the −500 transfer leg once (2000 − 80 − 500 −
        // 25 − 1004.90); securities revalue at the 2026-03-01 quote
        // (3 × 200.00 = 600.00) — the historical-price change lands.
        assert_eq!(eur.cash, 390.1);
        assert_eq!(eur.securities, 600.0);
        assert_eq!(eur.value, 990.1);
        assert_eq!(eur.value_base, Some(990.1)); // EUR = base: identity
        assert!(eur.price_missing);

        let usd = r.rows.iter().find(|row| row.account_id == Some(2)).expect("usd");
        // The +500 transfer leg once (−100 + 500 = 400 USD) converts
        // at 2.0 → 200.00 (the future 4.0 is never used).
        assert_eq!(usd.cash, 400.0);
        assert_eq!(usd.value_base, Some(200.0));

        let test = r.rows.iter().find(|row| row.account_id == Some(4)).expect("test");
        // Negative cash is a liability; no rate → no base figure and
        // its legs leave the totals.
        assert_eq!(test.cash, -10.0);
        assert_eq!(test.liabilities, 10.0);
        assert_eq!(test.value_base, None);

        let bucket = r.rows.last().expect("bucket");
        assert_eq!(bucket.securities, 400.0); // 2 × 200.00
        assert_eq!(bucket.value_base, None); // no currency → unconvertible

        // Base totals: 990.10 (EUR) + 0.00 (ITL) + 200.00 (USD); the
        // TEST and bucket legs stay out.
        assert_eq!(r.assets, 1190.1);
        assert_eq!(r.liabilities, 0.0);
        assert_eq!(r.net_worth, 1190.1);

        cleanup(&path);
    }

    /// The history's month-end grid: coverage start from the earliest
    /// dated transaction, the month ends struck at their ISO end, and
    /// a partial month capped AT `to` (the last bar).
    #[test]
    fn net_worth_history_grid_and_partial_month() {
        let owned = seeded("nw-history");
        let path = owned.path().to_path_buf();
        let r = history(&owned, None, "2026-02-15");

        // The coverage start is the earliest dated transaction's month
        // (2026-01-10 → 2026-01); the echo says the resolved month.
        assert_eq!(r.from, "2026-01-01");
        assert_eq!(r.to, "2026-02-15");
        assert!(r.complete);
        assert_eq!(r.points.len(), 2);

        let jan = &r.points[0];
        assert_eq!(jan.period, "2026-01");
        assert_eq!(jan.as_of, "2026-01-31"); // the month end
        assert_eq!(jan.net_worth, 2395.0);

        let feb = &r.points[1];
        assert_eq!(feb.period, "2026-02");
        assert_eq!(feb.as_of, "2026-02-15"); // capped at `to`
        // By 2026-02-15 the USD spend (−100, 2026-02-10) is a
        // liability; the securities still carry the January quote.
        assert_eq!(feb.assets, 2395.0);
        assert_eq!(feb.liabilities, 100.0);
        assert_eq!(feb.net_worth, 2295.0);

        cleanup(&path);
    }

    /// The history replays **every** point at its own date: the
    /// March quote revalues the positions (100.00 → 200.00), the
    /// transfer legs move value between accounts, the undated
    /// sentinel rides every snapshot.
    #[test]
    fn net_worth_history_tracks_price_changes() {
        let owned = seeded("nw-price");
        let path = owned.path().to_path_buf();
        let r = history(&owned, Some("2026-01-01"), "2026-03-31");

        assert_eq!(r.from, "2026-01-01"); // the echo is the request
        assert_eq!(r.points.len(), 3);
        let periods: Vec<&str> = r.points.iter().map(|p| p.period.as_str()).collect();
        assert_eq!(periods, vec!["2026-01", "2026-02", "2026-03"]);
        // The last point's month end equals `to` — struck AT `to`.
        assert_eq!(r.points[2].as_of, "2026-03-31");

        // January: the 100.00 quote (300 + 200 bucket).
        assert_eq!(r.points[0].net_worth, 2395.0);
        // February: the USD spend joins the liabilities (−100 −10
        // TEST), the quote is still the January one.
        assert_eq!(r.points[1].liabilities, 110.0);
        assert_eq!(r.points[1].net_worth, 2285.0);
        // March: the 200.00 quote revalues (600 + 400 bucket), the
        // security purchase and the transfer legs move the cash.
        assert_eq!(r.points[2].assets, 1790.1);
        assert_eq!(r.points[2].liabilities, 10.0);
        assert_eq!(r.points[2].net_worth, 1780.1);

        cleanup(&path);
    }

    /// The 240-bar clamp: a longer request pulls its start forward
    /// (the echo still says the request), the first bar is the
    /// clamped month.
    #[test]
    fn net_worth_history_clamps_at_240_points() {
        let owned = seeded("nw-clamp");
        let path = owned.path().to_path_buf();
        let r = history(&owned, Some("2000-01-01"), "2026-12-31");

        assert_eq!(r.from, "2000-01-01"); // the request echo
        assert_eq!(r.points.len(), MAX_NW_POINTS as usize);
        assert_eq!(r.points[0].period, "2007-01"); // end − 239 months
        assert_eq!(r.points[0].as_of, "2007-01-31");
        assert_eq!(r.points.last().expect("last").period, "2026-12");

        cleanup(&path);
    }

    fn balances(owned: &OwnedDatabase, as_of: &str, base: Option<i64>) -> ReportAccountBalances {
        owned
            .report_account_balances(&ReportAccountBalancesQuery::new(Some(as_of.into()), base).expect("query"))
            .expect("report_account_balances")
    }

    fn account_history(
        owned: &OwnedDatabase,
        accounts: Vec<i64>,
        from: Option<&str>,
        to: &str,
        base: Option<i64>,
    ) -> ReportAccountHistory {
        owned
            .report_account_history(
                &ReportAccountHistoryQuery::new(
                    accounts,
                    from.map(str::to_string),
                    Some(to.into()),
                    base,
                )
                .expect("query"),
            )
            .expect("report_account_history")
    }

    /// The account-balances report partitions the snapshot into the
    /// ordered groups: bank/cash first, the account-less bucket joins
    /// `other` (kind `None`), empty groups (investment, credit) are
    /// dropped, the subtotals sum the rows' own-currency figures and
    /// `value_base` is `None` without a base currency.
    #[test]
    fn account_balances_groups_and_subtotals() {
        let owned = seeded("acct-balances");
        let path = owned.path().to_path_buf();
        let r = balances(&owned, "2026-01-31", None);

        assert_eq!(r.as_of, "2026-01-31");
        assert_eq!(r.base_currency_id, None);
        assert!(r.complete); // no conversion asked

        // Two groups: the empty investment/credit groups are gone.
        assert_eq!(r.groups.len(), 2);
        let bank = &r.groups[0];
        assert_eq!(bank.group, AccountBalanceGroup::BankCash);
        // Conto EUR (id 1), Conto ITL chiuso (id 3, closed — the row
        // stays), Conto USD (id 2): the snapshot's name order.
        let ids: Vec<Option<i64>> = bank.rows.iter().map(|row| row.account_id).collect();
        assert_eq!(ids, vec![Some(1), Some(3), Some(2)]);
        assert!(bank.rows.iter().any(|row| row.closed)); // the ITL one
        // EUR 2195.00 (cash 1895 + securities 300) + 0 + 0.
        assert_eq!(bank.assets, 2195.0);
        assert_eq!(bank.liabilities, 0.0);
        assert_eq!(bank.value, 2195.0);
        assert_eq!(bank.value_base, None); // no base asked

        let other = &r.groups[1];
        assert_eq!(other.group, AccountBalanceGroup::Other);
        // Conto TEST + the account-less bucket (2 × 100.00 = 200.00
        // securities): the bucket's `None` kind joins `other`. The
        // TEST row is zero here — its −10 transaction is dated
        // 2026-02-20, future for this as-of (the replay's honesty).
        assert_eq!(other.rows.len(), 2);
        assert!(other.rows.last().expect("bucket").account_id.is_none());
        assert_eq!(other.assets, 200.0);
        assert_eq!(other.liabilities, 0.0);
        assert_eq!(other.value, 200.0);

        // The report totals are the snapshot's, verbatim.
        assert_eq!(r.assets, 2395.0);
        assert_eq!(r.liabilities, 0.0);
        assert_eq!(r.net_worth, 2395.0);

        cleanup(&path);
    }

    /// The base-currency run: the group `value_base` sums the
    /// convertible rows only (TEST and the bucket leave it), the
    /// report goes incomplete, and `value_base` is `Some` only when a
    /// base currency was requested.
    #[test]
    fn account_balances_base_currency_subtotals() {
        let owned = seeded("acct-balances-base");
        let path = owned.path().to_path_buf();
        let r = balances(&owned, "2026-03-31", Some(1));

        assert!(!r.complete); // TEST + the bucket cannot convert
        let bank = &r.groups[0];
        assert_eq!(bank.group, AccountBalanceGroup::BankCash);
        // 990.10 (EUR) + 0.00 (ITL) + 200.00 (USD at 2.0).
        assert_eq!(bank.value_base, Some(1190.1));
        let other = &r.groups[1];
        assert_eq!(other.group, AccountBalanceGroup::Other);
        // Both rows unconvertible → the sum skips them (0.0), never
        // mixed silently; the rows stay flagged.
        assert_eq!(other.value_base, Some(0.0));

        // Without a base currency both groups publish no base figure.
        let r = balances(&owned, "2026-03-31", None);
        assert!(r.groups.iter().all(|g| g.value_base.is_none()));

        cleanup(&path);
    }

    /// The account history: the shared month grid (coverage start,
    /// the partial month capped at `to`), one point per account per
    /// month (the cash+securities value), the bucket without a
    /// series, and the selection in the request order.
    #[test]
    fn account_history_series_grid_and_selection() {
        let owned = seeded("acct-history");
        let path = owned.path().to_path_buf();

        // The empty selection = every account, the snapshot's name
        // order; two months, the last capped at `to`.
        let r = account_history(&owned, vec![], None, "2026-02-15", None);
        assert_eq!(r.from, "2026-01-01"); // the resolved coverage start
        assert_eq!(r.to, "2026-02-15");
        assert!(r.complete);
        let names: Vec<&str> = r.series.iter().map(|s| s.account_name.as_str()).collect();
        assert_eq!(names, vec!["Conto EUR", "Conto ITL chiuso", "Conto TEST", "Conto USD"]);
        // The account-less bucket has NO series.
        assert_eq!(r.series[0].points.len(), 2);
        let jan = &r.series[0].points[0];
        assert_eq!(jan.period, "2026-01");
        assert_eq!(jan.as_of, "2026-01-31"); // the month end
        assert_eq!(jan.balance, 2195.0); // cash 1895 + securities 300
        assert_eq!(jan.balance_base, None); // no base asked
        let feb = &r.series[0].points[1];
        assert_eq!(feb.as_of, "2026-02-15"); // capped at `to`
        assert_eq!(feb.balance, 2195.0); // no dated EUR row between
        let usd = r.series.iter().find(|s| s.account_id == 2).expect("USD series");
        assert_eq!(usd.points[0].balance, 0.0); // the February row is future
        assert_eq!(usd.points[1].balance, -100.0); // negative = debt
        let test = r.series.iter().find(|s| s.account_id == 4).expect("TEST series");
        // The February point is capped at 2026-02-15 and the TEST
        // row is dated 2026-02-20: the point stays zero (honesty —
        // the transaction joins from the March point on).
        assert_eq!(test.points[1].balance, 0.0);
        let itl = r.series.iter().find(|s| s.account_id == 3).expect("ITL series");
        assert!(itl.closed);
        assert_eq!(itl.points[0].balance, 0.0);

        // The selection keeps the REQUEST order (4 before 2 before 1)
        // and the duplicate collapses; the March quote revalues the
        // EUR series (the historical-price probe) and the base
        // figures appear — the unconvertible TEST row keeps None.
        let r = account_history(&owned, vec![4, 2, 1, 1], Some("2026-01-01"), "2026-03-31", Some(1));
        let order: Vec<i64> = r.series.iter().map(|s| s.account_id).collect();
        assert_eq!(order, vec![4, 2, 1]);
        assert_eq!(r.series[0].points[2].balance, -10.0);
        assert_eq!(r.series[0].points[2].balance_base, None); // TEST unconvertible
        assert_eq!(r.series[1].currency_iso.as_deref(), Some("USD"));
        assert_eq!(r.series[1].points[2].balance, 400.0); // −100 + 500 transfer
        assert_eq!(r.series[1].points[2].balance_base, Some(200.0));
        assert_eq!(r.series[2].points[2].balance, 990.1); // cash 390.1 + securities 600
        assert_eq!(r.series[2].points[2].balance_base, Some(990.1));
        assert_eq!(r.series[2].account_kind, AccountKind::Bank);

        cleanup(&path);
    }

    /// The query layer: an unknown account id is a 400 from the fold,
    /// the dates validate like the net-worth history's.
    #[test]
    fn account_history_validation() {
        let owned = seeded("acct-history-validation");
        let path = owned.path().to_path_buf();

        // The fold answers Error::InvalidParameter → HTTP 400.
        let q = ReportAccountHistoryQuery::new(vec![99], None, Some("2026-03-31".into()), None)
            .expect("query builds");
        let err = owned.report_account_history(&q).expect_err("unknown account");
        assert!(
            matches!(err, xmoney_core::Error::InvalidParameter(_)),
            "{err:?}"
        );

        // Duplicates collapse keeping the first occurrence.
        let q = ReportAccountHistoryQuery::new(vec![2, 1, 2], None, Some("2026-03-31".into()), None)
            .expect("query");
        assert_eq!(q.accounts, vec![2, 1]);

        // The date rules (the net-worth history precedent).
        let err = ReportAccountHistoryQuery::new(vec![], None, None, None).expect_err("no to");
        assert!(matches!(err, xmoney_core::Error::InvalidParameter(_)), "{err:?}");
        let err = ReportAccountHistoryQuery::new(
            vec![],
            Some("2026-03-01".into()),
            Some("2026-01-01".into()),
            None,
        )
        .expect_err("reversed");
        assert!(matches!(err, xmoney_core::Error::InvalidParameter(_)), "{err:?}");
        // The balances query requires its as-of.
        let err = ReportAccountBalancesQuery::new(None, None).expect_err("none");
        assert!(matches!(err, xmoney_core::Error::InvalidParameter(_)), "{err:?}");

        cleanup(&path);
    }
}