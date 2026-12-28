//! Read-only SQL mapping from the Money tables onto the domain entities.
//!
//! One short-lived read-only connection per call (see [`crate::SqliteDatabase`]).
//! Values are bound as parameters, never interpolated; the queries are fixed
//! SQL strings (no client-supplied SQL — see ADR-11).
//!
//! Mapping quirks encoded here (the invariants documented in
//! `xmoney-core::domain`):
//!
//! - balances are `SUM(TRN.amt)` per account (correlated subquery), never
//!   `XACCT.amtBalance`;
//! - amounts are exported currency-unit reals (Jackcess already divided the
//!   Jet `MONEY` long by 10000) and are re-scaled exactly once, in
//!   [`Amount::from_currency_units`];
//! - name columns (`szFull`/`szName`/`szSymbol`) drop control characters and
//!   map empty/control-only text or blobs to `None` (the real `BGT.szFull`
//!   is `'\x01\x02\x03'`); memos keep their text verbatim;
//! - transfers come from `TRN_XFER` (one row per pair, verified in the real
//!   file: 726 rows / 726 distinct pairs) joined to both `TRN` legs.

use rusqlite::types::Value as SqlValue;
use rusqlite::{params_from_iter, Connection, Row};
use xmoney_core::domain::{
    Account, Amount, Budget, BudgetId, BudgetItem, BudgetItemId, Category, CategoryId, Currency,
    CurrencyId, Payee, PayeeId, Security, SecurityId, TransferLeg, TransferPage, TransferPair,
    Transaction, TransactionPage,
};
use xmoney_core::repository::{PageQuery, TransactionQuery};
use xmoney_core::Result;

use crate::map_err;

/// Maps a rusqlite result onto the core error.
fn r<T>(res: rusqlite::Result<T>) -> Result<T> {
    res.map_err(map_err)
}

/// Strips control characters from a Money name; `None` when nothing
/// meaningful remains (e.g. the real `BGT.szFull` = `'\x01\x02\x03'`).
pub(crate) fn clean_name(s: &str) -> Option<String> {
    let cleaned: String = s.chars().filter(|c| !c.is_control()).collect();
    if cleaned.trim().is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Optional *name* column: NULL/BLOB → `None`, control-only text → `None`.
pub(crate) fn name_opt(row: &Row, idx: usize) -> rusqlite::Result<Option<String>> {
    let v: SqlValue = row.get(idx)?;
    Ok(match v {
        SqlValue::Null => None,
        SqlValue::Text(s) => clean_name(&s),
        // Jet names that survived the export as blobs are uninterpretable:
        SqlValue::Blob(_) => None,
        SqlValue::Integer(i) => Some(i.to_string()),
        SqlValue::Real(f) => Some(f.to_string()),
    })
}

/// Optional *verbatim text* column (memos, dates): keeps control characters.
pub(crate) fn text_opt(row: &Row, idx: usize) -> rusqlite::Result<Option<String>> {
    let v: SqlValue = row.get(idx)?;
    Ok(match v {
        SqlValue::Null => None,
        SqlValue::Text(s) => Some(s),
        SqlValue::Blob(b) => Some(String::from_utf8_lossy(&b).into_owned()),
        SqlValue::Integer(i) => Some(i.to_string()),
        SqlValue::Real(f) => Some(f.to_string()),
    })
}

/// Required name column: cleaned, empty string when the source is absent.
pub(crate) fn name(row: &Row, idx: usize) -> rusqlite::Result<String> {
    Ok(name_opt(row, idx)?.unwrap_or_default())
}

/// Optional REAL amount → [`Amount`] (exact re-scale, single rounding step).
pub(crate) fn amt_opt(row: &Row, idx: usize) -> rusqlite::Result<Option<Amount>> {
    Ok(row
        .get::<_, Option<f64>>(idx)?
        .map(Amount::from_currency_units))
}

/// Required amount column; Money always writes it, zero only if corrupt.
pub(crate) fn amt(row: &Row, idx: usize) -> rusqlite::Result<Amount> {
    Ok(amt_opt(row, idx)?.unwrap_or_else(Amount::zero))
}

/// Optional INTEGER handle.
pub(crate) fn opt_i64(row: &Row, idx: usize) -> rusqlite::Result<Option<i64>> {
    row.get(idx)
}

/// Accounts with balances computed from `TRN` (never `XACCT.amtBalance`).
pub(crate) fn accounts(conn: &Connection) -> Result<Vec<Account>> {
    const SQL: &str = "SELECT a.hacct, a.szFull, a.hcrnc, a.fClosed, \
           COALESCE((SELECT SUM(t.amt) FROM TRN t WHERE t.hacct = a.hacct), 0) \
           FROM ACCT a ORDER BY a.hacct";
    let mut stmt = conn.prepare(SQL).map_err(map_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Account {
                id: xmoney_core::domain::AccountId(row.get(0)?),
                name: name(row, 1)?,
                currency: opt_i64(row, 2)?.map(CurrencyId),
                closed: opt_i64(row, 3)?.map(|v| v != 0).unwrap_or(false),
                balance: amt(row, 4)?,
            })
        })
        .map_err(map_err)?;
    collect(rows)
}

/// Filter fragment shared by the transaction page and count queries.
fn transaction_filters(q: &TransactionQuery) -> (String, Vec<SqlValue>) {
    let mut cond = String::new();
    let mut vals: Vec<SqlValue> = Vec::new();
    if let Some(a) = q.account {
        cond.push_str(" AND t.hacct = ?");
        vals.push(SqlValue::Integer(a.0));
    }
    if let Some(c) = q.category {
        cond.push_str(" AND t.hcat = ?");
        vals.push(SqlValue::Integer(c.0));
    }
    if let Some(p) = q.payee {
        cond.push_str(" AND t.hpay = ?");
        vals.push(SqlValue::Integer(p.0));
    }
    if let Some(f) = &q.from {
        cond.push_str(" AND t.dt >= ?");
        vals.push(SqlValue::Text(f.clone()));
    }
    if let Some(t) = &q.to {
        cond.push_str(" AND t.dt <= ?");
        vals.push(SqlValue::Text(t.clone()));
    }
    (cond, vals)
}

/// One page of transactions, newest first (the single sentinel-date row
/// sorts last, like every NULL).
pub(crate) fn transactions(conn: &Connection, q: &TransactionQuery) -> Result<TransactionPage> {
    let (cond, vals) = transaction_filters(q);

    let count_sql = format!("SELECT COUNT(*) FROM TRN t WHERE 1 = 1{cond}");
    let total: i64 = r(conn.query_row(
        &count_sql,
        params_from_iter(vals.iter().cloned()),
        |row| row.get(0),
    ))?;

    let mut sql = String::from(
        "SELECT t.htrn, t.hacct, a.szFull, t.dt, t.hcat, c.szFull, t.hpay, p.szFull, \
         t.amt, t.amtVat, t.mMemo, t.hsec, t.lHcrncUser, t.amtUser \
         FROM TRN t \
         LEFT JOIN ACCT a ON a.hacct = t.hacct \
         LEFT JOIN CAT c ON c.hcat = t.hcat \
         LEFT JOIN PAY p ON p.hpay = t.hpay \
         WHERE 1 = 1",
    );
    sql.push_str(&cond);
    sql.push_str(" ORDER BY t.dt DESC, t.htrn DESC LIMIT ? OFFSET ?");

    let mut page_vals = vals;
    page_vals.push(SqlValue::Integer(q.limit as i64));
    page_vals.push(SqlValue::Integer(q.offset as i64));

    let mut stmt = conn.prepare(&sql).map_err(map_err)?;
    let rows = stmt
        .query_map(params_from_iter(page_vals.into_iter()), |row| {
            Ok(Transaction {
                id: xmoney_core::domain::TransactionId(row.get(0)?),
                account: xmoney_core::domain::AccountId(row.get(1)?),
                account_name: name(row, 2)?,
                date: text_opt(row, 3)?,
                category: opt_i64(row, 4)?.map(CategoryId),
                category_name: name_opt(row, 5)?,
                payee: opt_i64(row, 6)?.map(PayeeId),
                payee_name: name_opt(row, 7)?,
                amount: amt(row, 8)?,
                vat: amt_opt(row, 9)?,
                memo: text_opt(row, 10)?,
                security: opt_i64(row, 11)?.map(SecurityId),
                original_currency: opt_i64(row, 12)?.map(CurrencyId),
                original_amount: amt_opt(row, 13)?,
            })
        })
        .map_err(map_err)?;
    let transactions = collect(rows)?;

    Ok(TransactionPage {
        transactions,
        total: total.max(0) as u64,
        limit: q.limit,
        offset: q.offset,
    })
}

/// One page of transfer pairs, newest first.
pub(crate) fn transfers(conn: &Connection, q: &PageQuery) -> Result<TransferPage> {
    let total: i64 = r(
        conn.query_row("SELECT COUNT(*) FROM TRN_XFER", [], |row| row.get(0)),
    )?;

    const SQL: &str = "SELECT x.htrnFrom, x.htrnLink, \
           f.hacct, af.szFull, f.dt, f.amt, \
           l.hacct, al.szFull, l.dt, l.amt \
           FROM TRN_XFER x \
           JOIN TRN f ON f.htrn = x.htrnFrom \
           JOIN TRN l ON l.htrn = x.htrnLink \
           LEFT JOIN ACCT af ON af.hacct = f.hacct \
           LEFT JOIN ACCT al ON al.hacct = l.hacct \
           ORDER BY COALESCE(f.dt, l.dt) DESC, x.htrnFrom DESC \
           LIMIT ? OFFSET ?";

    let mut stmt = conn.prepare(SQL).map_err(map_err)?;
    let rows = stmt
        .query_map(
            params_from_iter(vec![
                SqlValue::Integer(q.limit as i64),
                SqlValue::Integer(q.offset as i64),
            ]),
            |row| {
                Ok(TransferPair {
                    from: TransferLeg {
                        transaction: xmoney_core::domain::TransactionId(row.get(0)?),
                        account: xmoney_core::domain::AccountId(row.get(2)?),
                        account_name: name(row, 3)?,
                        date: text_opt(row, 4)?,
                        amount: amt(row, 5)?,
                    },
                    to: TransferLeg {
                        transaction: xmoney_core::domain::TransactionId(row.get(1)?),
                        account: xmoney_core::domain::AccountId(row.get(6)?),
                        account_name: name(row, 7)?,
                        date: text_opt(row, 8)?,
                        amount: amt(row, 9)?,
                    },
                })
            },
        )
        .map_err(map_err)?;
    let transfers = collect(rows)?;

    Ok(TransferPage {
        transfers,
        total: total.max(0) as u64,
        limit: q.limit,
        offset: q.offset,
    })
}

/// Categories (hierarchical; `nLevel`/`fTax` when present).
pub(crate) fn categories(conn: &Connection) -> Result<Vec<Category>> {
    const SQL: &str = "SELECT hcat, szFull, hcatParent, nLevel, fTax FROM CAT ORDER BY hcat";
    let mut stmt = conn.prepare(SQL).map_err(map_err)?;
    let rows = stmt.query_map([], |row| {
        Ok(Category {
            id: CategoryId(row.get(0)?),
            name: name(row, 1)?,
            parent: opt_i64(row, 2)?.map(CategoryId),
            level: opt_i64(row, 3)?,
            tax: opt_i64(row, 4)?.map(|v| v != 0).unwrap_or(false),
        })
    })
    .map_err(map_err)?;
    collect(rows)
}

/// Payees/counters.
pub(crate) fn payees(conn: &Connection) -> Result<Vec<Payee>> {
    const SQL: &str = "SELECT hpay, szFull FROM PAY ORDER BY hpay";
    let mut stmt = conn.prepare(SQL).map_err(map_err)?;
    let rows = stmt.query_map([], |row| {
        Ok(Payee {
            id: PayeeId(row.get(0)?),
            name: name(row, 1)?,
        })
    })
    .map_err(map_err)?;
    collect(rows)
}

/// Currencies.
pub(crate) fn currencies(conn: &Connection) -> Result<Vec<Currency>> {
    const SQL: &str =
        "SELECT hcrnc, szName, szIsoCode, szSymbol FROM CRNC ORDER BY hcrnc";
    let mut stmt = conn.prepare(SQL).map_err(map_err)?;
    let rows = stmt.query_map([], |row| {
        Ok(Currency {
            id: CurrencyId(row.get(0)?),
            name: name(row, 1)?,
            iso_code: name_opt(row, 2)?,
            symbol: name_opt(row, 3)?,
        })
    })
    .map_err(map_err)?;
    collect(rows)
}

/// Securities.
pub(crate) fn securities(conn: &Connection) -> Result<Vec<Security>> {
    const SQL: &str =
        "SELECT hsec, szFull, szSymbol, hcrnc, hcntry FROM SEC ORDER BY hsec";
    let mut stmt = conn.prepare(SQL).map_err(map_err)?;
    let rows = stmt.query_map([], |row| {
        Ok(Security {
            id: SecurityId(row.get(0)?),
            name: name(row, 1)?,
            symbol: name_opt(row, 2)?,
            currency: opt_i64(row, 3)?.map(CurrencyId),
            country: opt_i64(row, 4)?,
        })
    })
    .map_err(map_err)?;
    collect(rows)
}

/// Budgets with their items (one LEFT JOIN; grouped sequentially — the
/// `ORDER BY` guarantees contiguity).
pub(crate) fn budgets(conn: &Connection) -> Result<Vec<Budget>> {
    const SQL: &str = "SELECT b.hbgt, b.szFull, b.dtStart, b.dtEnd, \
           i.hbgtitm, i.hcat, c.szFull, i.amtMonthly, i.amtOccasional \
           FROM BGT b \
           LEFT JOIN BGT_ITM i ON i.hbgt = b.hbgt \
           LEFT JOIN CAT c ON c.hcat = i.hcat \
           ORDER BY b.hbgt, i.hbgtitm";
    let mut stmt = conn.prepare(SQL).map_err(map_err)?;
    let mut rows = stmt.query([]).map_err(map_err)?;

    let mut out: Vec<Budget> = Vec::new();
    while let Some(row) = rows.next().map_err(map_err)? {
        let hbgt: i64 = row.get(0).map_err(map_err)?;
        if out.last().map_or(true, |b| b.id.0 != hbgt) {
            out.push(Budget {
                id: BudgetId(hbgt),
                name: r(name_opt(&row, 1))?,
                start: r(text_opt(&row, 2))?,
                end: r(text_opt(&row, 3))?,
                items: Vec::new(),
            });
        }
        if let Some(item_id) = r(opt_i64(&row, 4))? {
            out.last_mut().expect("budget just pushed").items.push(BudgetItem {
                id: BudgetItemId(item_id),
                budget: BudgetId(hbgt),
                category: r(opt_i64(&row, 5))?.map(CategoryId),
                category_name: r(name_opt(&row, 6))?,
                monthly: r(amt(&row, 7))?,
                occasional: r(amt(&row, 8))?,
            });
        }
    }
    Ok(out)
}

/// Materialises a `query_map` result, mapping row errors.
pub(crate) fn collect<T, F>(rows: rusqlite::MappedRows<'_, F>) -> Result<Vec<T>>
where
    F: FnMut(&Row) -> rusqlite::Result<T>,
{
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(map_err)?);
    }
    Ok(out)
}