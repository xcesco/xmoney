//! The reporting queries (EPIC #27 / issue #19 — ADR-037).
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

use std::collections::BTreeMap;

use rusqlite::{params, params_from_iter, types::Value as SqlValue, Connection};
use xmoney_core::owned::AccountKind;
use xmoney_core::reports::{
    ReportAccountBalance, ReportActivity, ReportActivityQuery, ReportActivityRow, ReportBalances,
    ReportBalancesQuery, ReportCurrencySubtotal, ReportGroupBy,
};
use xmoney_core::Result;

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
                 (200, 200, 'Indice Test', '$T:IDX', 1);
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
    }
}