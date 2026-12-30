//! One-way ETL from the immutable source into the owned database (Task 004).
//!
//! This is the only module that sees **both** adapters, which is why the
//! orchestration lives here rather than in core (core holds the report
//! shapes only) or in the API (which merely triggers it).
//!
//! Design:
//! - **One-way**: source → owned, never back. The source stays
//!   immutable; the owned database is the writable half.
//! - **Idempotent**: every family upserts on `source_id`
//!   (`ON CONFLICT(source_id) DO UPDATE`), so re-runs converge and a
//!   wiped volume (`docker compose down -v`) is refilled by running the
//!   ETL again.
//! - **One transaction**: all ten families migrate inside a single
//!   owned-database transaction, in foreign-key order
//!   (currencies → categories → payees → sic_codes → accounts →
//!   securities → transactions → transfers → budgets → budget_items),
//!   followed by the Task 010 recurrence backfill (issue #35: one rule
//!   per paired `TRN.htrnSrc` row where the column exists, family
//!   grouping otherwise — see [`upsert_recurrences`]). A failure
//!   rolls the whole run back.
//! - **Quirk mapping is shared, not duplicated**: names/amounts/dates go
//!   through the same [`crate::domain`] helpers the read-only domain
//!   queries use (control-char names → `NULL`, single rounding step via
//!   [`Amount::from_currency_units`], memos verbatim).
//! - **Reconciliation**: after the commit, every table's row count is
//!   compared with the source, per-account balances with Money's own
//!   `v_SALDI_CONTO`, and per-year income/expense/net with
//!   `v_RENDCONTO_ANNUALE` (recomputed from the owned tables with the
//!   same exclusion rules: NULL dates, transfer legs, `Trasf.%`
//!   categories). The report carries counts and aggregates only.
//! - **Import lineages** (issue #1): [`run_with_offset`] writes every
//!   source handle as `handle + offset * LINEAGE_STEP`, so several
//!   `.mny` imports (whose handles overlap freely) coexist in the
//!   owned database instead of replacing one another. Offset `0` is
//!   the legacy/first source and keeps the historical behaviour
//!   exactly; the reconcile filters are uniformly range-based, so a
//!   run at any offset reconciles **its own** namespace.

use std::collections::{BTreeMap, HashSet};

use rusqlite::{params, Connection, Transaction};
use xmoney_core::domain::Amount;
use xmoney_core::etl::{EtlCheck, EtlReport, EtlTableMigration, LINEAGE_STEP};
use xmoney_core::owned::{AccountKind, RecurrenceFrequency};
use xmoney_core::Result;

use crate::domain::{amt, amt_opt, name, name_opt, opt_i64, text_opt};
use crate::map_err;
use crate::owned::{
    drop_pending_for, recompute_item_levels, ANNUAL_AGGREGATES_HEAD, ANNUAL_AGGREGATES_TAIL,
    OwnedDatabase,
};
use crate::SqliteDatabase;

/// Tolerance for source-vs-owned aggregate comparisons, in currency
/// units: Money's views round to 2 decimals while the owned side stores
/// exact 1/10000 minor units, so half a cent absorbs the rounding plus
/// any float noise.
const TOLERANCE: f64 = 0.005;

/// `(owned table, source table)` pairs in foreign-key order — the
/// migration order and the row-count reconciliation order. The
/// recurrence family is deliberately **not** here: its owned row count
/// is the *group* count of the source, not a row-per-row mirror, so
/// [`reconcile`] checks it separately (`rows/recurrences`).
const MIGRATION_ORDER: &[(&str, &str)] = &[
    ("currencies", "CRNC"),
    ("categories", "CAT"),
    ("payees", "PAY"),
    ("sic_codes", "SIC"),
    ("accounts", "ACCT"),
    ("securities", "SEC"),
    ("transactions", "TRN"),
    ("transfers", "TRN_XFER"),
    ("positions", "SOQ"),
    ("price_observations", "SP"),
    ("investment_details", "TRN_INV"),
    ("fx_rates", "CRNC_EXCHG"),
    ("budgets", "BGT"),
    ("budget_items", "BGT_ITM"),
];

/// Runs the ETL: migrates the source into the owned database and
/// reconciles the result. Idempotent — see the module docs. Offset `0`
/// (the legacy/first source) preserves the historical behaviour.
pub fn run(source: &SqliteDatabase, owned: &OwnedDatabase) -> Result<EtlReport> {
    run_with_offset(source, owned, 0)
}

/// Runs the ETL for one import-lineage namespace (issue #1): `offset`
/// is the lineage **index** — every source handle is written as
/// `handle + index * LINEAGE_STEP`, so a second `.mny` import whose
/// handles overlap the first's (or the legacy source's) lands in its
/// own range instead of silently replacing rows. The reconcile
/// range-filters the same namespace.
pub fn run_with_offset(
    source: &SqliteDatabase,
    owned: &OwnedDatabase,
    offset: i64,
) -> Result<EtlReport> {
    let src = SqliteDatabase::connect(source.path())?;
    let mut own = owned.connect()?;
    let ran_at = now_utc(&own)?;
    // The namespace shift: index k writes source_id = handle + k * STEP
    // (the same range reconcile filters: [k * STEP, (k + 1) * STEP)).
    let shift = offset * LINEAGE_STEP;
    let migrated = migrate(&src, &mut own, shift)?;
    let checks = reconcile(&src, &own, offset)?;
    let ok = checks.iter().all(|c| c.ok);
    Ok(EtlReport {
        ran_at,
        migrated,
        checks,
        ok,
    })
}

fn now_utc(conn: &Connection) -> Result<String> {
    conn.query_row(
        "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
        [],
        |r| r.get(0),
    )
    .map_err(map_err)
}

/// Maps a rusqlite result onto the core error.
fn r<T>(res: rusqlite::Result<T>) -> Result<T> {
    res.map_err(map_err)
}

/// Migrates every family inside one transaction, in FK order. Returns
/// the number of source rows upserted per table.
fn migrate(src: &Connection, own: &mut Connection, offset: i64) -> Result<Vec<EtlTableMigration>> {
    let tx = own.transaction().map_err(map_err)?;
    let mut out = Vec::with_capacity(MIGRATION_ORDER.len());
    let mut push = |table: &str, rows: Result<i64>| {
        out.push(EtlTableMigration {
            table: table.to_string(),
            rows: rows?,
        });
        Ok(())
    };
    push("currencies", upsert_currencies(src, &tx, offset))?;
    push("category_groups", upsert_category_groups(src, &tx, offset))?;
    push("classifications", upsert_classifications(src, &tx, offset))?;
    push("classification_items", upsert_classification_items(src, &tx, offset))?;
    push("categories", upsert_categories(src, &tx, offset))?;
    push("payees", upsert_payees(src, &tx, offset))?;
    push("sic_codes", upsert_sic_codes(src, &tx, offset))?;
    push("accounts", upsert_accounts(src, &tx, offset))?;
    push("securities", upsert_securities(src, &tx, offset))?;
    push("transactions", upsert_transactions(src, &tx, offset))?;
    push("transfers", upsert_transfers(src, &tx, offset))?;
    push("positions", upsert_positions(src, &tx, offset))?;
    push("price_observations", upsert_price_observations(src, &tx, offset))?;
    push("investment_details", upsert_investment_details(src, &tx, offset))?;
    push("fx_rates", upsert_fx_rates(src, &tx, offset))?;
    push("budgets", upsert_budgets(src, &tx, offset))?;
    push("budget_items", upsert_budget_items(src, &tx, offset))?;
    push("recurrences", upsert_recurrences(src, &tx, offset))?;
    tx.commit().map_err(map_err)?;
    Ok(out)
}

fn upsert_currencies(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    const SELECT: &str = "SELECT hcrnc, szName, szIsoCode, szSymbol FROM CRNC ORDER BY hcrnc";
    const UPSERT: &str = "INSERT INTO currencies (source_id, name, iso_code, symbol) \
         VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT(source_id) DO UPDATE SET \
           name = excluded.name, iso_code = excluded.iso_code, symbol = excluded.symbol";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            name(row, 1)?,
            name_opt(row, 2)?,
            name_opt(row, 3)?,
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (source_id, name, iso, symbol) = r(row)?;
        r(tx.execute(UPSERT, params![source_id + offset, name, iso, symbol]))?;
        n += 1;
    }
    Ok(n)
}

/// Category groups (issue #28): the source's `CT` table. The real
/// export carries **one degenerate row** (`hct = 0`); the fixture
/// mirrors the Italian variant (Spese/Redditi) and a source without
/// `CT` simply produces no groups (the sqlite_master guard). A group's
/// **name re-syncs** on every run; the categories' `group_id`
/// assignment is **seed-once** (see [`upsert_categories`]).
fn upsert_category_groups(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    let has_ct: i64 = r(src.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'CT'",
        [],
        |row| row.get(0),
    ))?;
    if has_ct == 0 {
        return Ok(0);
    }
    const SELECT: &str = "SELECT hct, szFull FROM CT ORDER BY hct";
    const UPSERT: &str = "INSERT INTO category_groups (source_id, name) \
         VALUES (?1, ?2) \
         ON CONFLICT(source_id) DO UPDATE SET name = excluded.name";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((row.get::<_, i64>(0)?, name_opt(row, 1)?.unwrap_or_default()))
    }))?;
    let mut n = 0;
    for row in rows {
        let (source_id, group_name) = r(row)?;
        r(tx.execute(UPSERT, params![source_id + offset, group_name]))?;
        n += 1;
    }
    Ok(n)
}

/// Classifications (issue #30): the source's `CT` table restricted to
/// the DIMENSION rows (`hct <> 0` — the real export's single
/// `hct = 0` «Categoria» row IS the category tree and is not a
/// dimension; a source without `CT` simply produces no dimensions).
/// `slot` records the positional meaning: `CT.ctid` when it is 1|2
/// (the slot the `TRN.hcls1`/`hcls2` assignment columns reference),
/// else the 1-based rank of the dimension among the `hct <> 0` rows
/// (ordered by hct). Names AND slots re-sync on every run (the family
/// policy); the transactions' assignment columns are seed-once (see
/// [`upsert_transactions`]).
fn upsert_classifications(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    let has_ct: i64 = r(src.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'CT'",
        [],
        |row| row.get(0),
    ))?;
    if has_ct == 0 {
        return Ok(0);
    }
    // `ctid` is a newer-schema column: probe it (absent → the rank
    // fallback below).
    let has_ctid = table_has_column(src, "CT", "ctid")?;
    let select = if has_ctid {
        "SELECT hct, szFull, ctid FROM CT WHERE hct <> 0 ORDER BY hct"
    } else {
        "SELECT hct, szFull, NULL FROM CT WHERE hct <> 0 ORDER BY hct"
    };
    const UPSERT: &str = "INSERT INTO classifications (source_id, slot, name) \
         VALUES (?1, ?2, ?3) \
         ON CONFLICT(source_id) DO UPDATE SET slot = excluded.slot, name = excluded.name";
    let mut stmt = r(src.prepare(select))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            name_opt(row, 1)?.unwrap_or_default(),
            opt_i64(row, 2)?,
        ))
    }))?;
    let mut n = 0;
    let mut rank = 0i64;
    for row in rows {
        let (source_id, dim_name, ctid) = r(row)?;
        rank += 1;
        let slot = match ctid {
            Some(1) | Some(2) => ctid,
            _ => Some(rank),
        };
        r(tx.execute(UPSERT, params![source_id + offset, slot, dim_name]))?;
        n += 1;
    }
    Ok(n)
}

/// Classification items (issue #30): the `CAT` rows whose `hct`
/// names a dimension — the SAME table as categories, told apart by
/// `CAT.hct <> 0`. Two passes like [`upsert_categories`] (handle
/// order is not guaranteed): pass 1 stores the name and resolves
/// `classification_id` through the `source_id` subquery, pass 2
/// resolves `parent_id`. A CAT row whose hct names NO dimension
/// (dangling) is filtered out by the SELECT — the reconcile's source
/// side mirrors the same filter. Names re-sync wholesale; the
/// `level` is RECOMPUTED here (the source `nLevel` measures the full
/// category tree, not this subset tree — ADR-035).
fn upsert_classification_items(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    let has_ct: i64 = r(src.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'CT'",
        [],
        |row| row.get(0),
    ))?;
    if has_ct == 0 {
        return Ok(0);
    }
    const SELECT: &str = "SELECT hcat, szFull, hcatParent, hct FROM CAT \
         WHERE hct IS NOT NULL AND hct <> 0 \
           AND hct IN (SELECT hct FROM CT WHERE hct <> 0) \
         ORDER BY hcat";
    const UPSERT: &str = "INSERT INTO classification_items \
           (source_id, classification_id, name, parent_id) \
         VALUES (?1, \
           (SELECT id FROM classifications WHERE source_id = ?2), ?3, NULL) \
         ON CONFLICT(source_id) DO UPDATE SET \
           classification_id = excluded.classification_id, name = excluded.name";
    const SET_PARENT: &str = "UPDATE classification_items \
         SET parent_id = (SELECT id FROM classification_items WHERE source_id = ?2) \
         WHERE source_id = ?1";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            name(row, 1)?,
            opt_i64(row, 2)?,
            row.get::<_, i64>(3)?,
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (source_id, item_name, parent, dimension) = r(row)?;
        // Both the row, its dimension and its parent live in the same
        // namespace.
        r(tx.execute(
            UPSERT,
            params![source_id + offset, dimension + offset, item_name],
        ))?;
        r(tx.execute(
            SET_PARENT,
            params![source_id + offset, parent.map(|p| p + offset)],
        ))?;
        n += 1;
    }
    // The owned levels are recomputed (roots 0) — the source nLevel
    // is never imported (ADR-035).
    recompute_item_levels(tx)?;
    Ok(n)
}

/// True when `table` carries `column` (the PRAGMA probe family the
/// source builders use): the ETL's optional-column reads (CT.ctid,
/// TRN.hcls1/hcls2) go through it.
fn table_has_column(src: &Connection, table: &str, column: &str) -> Result<bool> {
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = r(src.prepare(&sql))?;
    let rows = r(stmt.query_map([], |row| row.get::<_, String>(1)))?;
    for c in rows {
        if r(c)? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Categories are upserted in two passes because the parent FK may point
/// at a row that has not been inserted yet (handle order is not
/// guaranteed): pass 1 stores name/level/tax with `parent_id = NULL`,
/// pass 2 resolves `parent_id` through the `source_id` subquery (NULL
/// when the parent handle is absent). The `group_id` is resolved from
/// this run's groups (`CAT.hct + offset`) and is **seed-once**: the
/// ON CONFLICT list never touches it, so a user's re-assignment (or
/// clearing) survives every re-run — the ADR-018 status family. A
/// NULL `hct` resolves `group_id` to NULL through the subquery (the
/// «never infer a group» rule — no name/parent/SIC fallback).
fn upsert_categories(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    const SELECT: &str =
        "SELECT hcat, szFull, hcatParent, nLevel, fTax, hct FROM CAT ORDER BY hcat";
    const UPSERT: &str = "INSERT INTO categories (source_id, name, parent_id, level, tax, group_id) \
         VALUES (?1, ?2, NULL, ?3, ?4, (SELECT id FROM category_groups WHERE source_id = ?5)) \
         ON CONFLICT(source_id) DO UPDATE SET \
           name = excluded.name, level = excluded.level, tax = excluded.tax";
    const SET_PARENT: &str = "UPDATE categories \
         SET parent_id = (SELECT id FROM categories WHERE source_id = ?2) \
         WHERE source_id = ?1";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            name(row, 1)?,
            opt_i64(row, 2)?,
            opt_i64(row, 3)?,
            opt_i64(row, 4)?.map(|v| v != 0).unwrap_or(false),
            opt_i64(row, 5)?,
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (source_id, name, parent, level, tax, group) = r(row)?;
        r(tx.execute(
            UPSERT,
            params![source_id + offset, name, level, tax as i64, group.map(|g| g + offset)],
        ))?;
        // Both the row and its parent live in the same namespace.
        r(tx.execute(
            SET_PARENT,
            params![source_id + offset, parent.map(|p| p + offset)],
        ))?;
        n += 1;
    }
    Ok(n)
}

/// Payees carry the Task 008 `hidden` flag (`PAY.fHidden`). Conflict
/// policy (ADR-019): the name re-syncs on every run, while `hidden` is
/// **monotonic** (`MAX(hidden, excluded.hidden)`) — the same policy as
/// the accounts' `closed` (ADR-016): a later source hide still lands,
/// and an existing hidden flag is never silently un-set by a re-run.
/// Payees created inside XMoney (`source_id` NULL) never conflict.
fn upsert_payees(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    const SELECT: &str = "SELECT hpay, szFull, fHidden FROM PAY ORDER BY hpay";
    const UPSERT: &str = "INSERT INTO payees (source_id, name, hidden) VALUES (?1, ?2, ?3) \
         ON CONFLICT(source_id) DO UPDATE SET \
           name = excluded.name, hidden = MAX(hidden, excluded.hidden)";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            name(row, 1)?,
            opt_i64(row, 2)?.map(|v| v != 0).unwrap_or(false),
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (source_id, name, hidden) = r(row)?;
        r(tx.execute(UPSERT, params![source_id + offset, name, hidden as i64]))?;
        n += 1;
    }
    Ok(n)
}

/// SIC → category mappings (Task 008): the source's `SIC` table maps
/// every code to a `CAT` handle. The category handle resolves through
/// the owned `source_id` subquery; a row whose `hcat` is absent from
/// `CAT` (none in the fixture — all 127 resolve) is skipped, since
/// `sic_codes.category_id` is `NOT NULL`. The mapping is source-owned:
/// a re-run re-syncs it unconditionally.
fn upsert_sic_codes(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    const SELECT: &str = "SELECT sic, hcat FROM SIC ORDER BY sic";
    const UPSERT: &str = "INSERT INTO sic_codes (sic, category_id) VALUES (?1, ?2) \
         ON CONFLICT(sic) DO UPDATE SET category_id = excluded.category_id";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))))?;
    let mut n = 0;
    for row in rows {
        let (sic, hcat) = r(row)?;
        // Resolve the handle first: a dangling `hcat` skips the row
        // instead of tripping the `NOT NULL` constraint.
        let category_id: Option<i64> = tx
            .query_row(
                "SELECT id FROM categories WHERE source_id = ?1",
                params![hcat + offset],
                |r| r.get(0),
            )
            .ok();
        if let Some(category_id) = category_id {
            r(tx.execute(UPSERT, params![sic, category_id]))?;
            n += 1;
        }
    }
    Ok(n)
}

/// Accounts additionally carry the Task 006 classification: `account_kind`
/// seeded from the degenerate `ACCT.at` enum (best-effort, evidence-based)
/// and `institution` from `FI.szFull` via `ACCT.hfi` (a `LEFT JOIN` keeps
/// accounts whose `hfi` is NULL or dangling).
///
/// Issue #21 adds the three detail fields — `customer_ref` (ACCT.mNum,
/// verbatim MEMO text), `credit_limit` (ACCT.amtLimit) and
/// `opening_balance` (ACCT.amtOpen) — all nullable, all re-synced
/// wholesale like the names (the real DB fills mNum on 4/67 rows,
/// amtLimit on none, amtOpen on all as zero: NULL stays NULL, zero
/// stays zero — the UI keeps «missing» distinct from 0).
///
/// Conflict policy (ADR-016): source-derived fields re-sync on every run
/// (name, currency, kind, institution, the three detail fields)
/// **except** `closed`, which is monotonic — `MAX(closed, excluded.closed)`
/// — so a user's reopen is not undone while the source still says
/// closed, and a later source close still lands. Accounts created inside
/// XMoney (`source_id` NULL) never conflict and are never touched (the
/// icon columns of 0004 ride the same explicit-column shield from the
/// other side: the upsert never lists them).
fn upsert_accounts(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    const SELECT: &str = "SELECT a.hacct, a.szFull, a.hcrnc, a.at, a.fClosed, f.szFull, \
         a.mNum, a.amtLimit, a.amtOpen \
         FROM ACCT a LEFT JOIN FI f ON f.hfi = a.hfi ORDER BY a.hacct";
    const UPSERT: &str = "INSERT INTO accounts \
           (source_id, name, currency_id, account_kind, institution, closed, \
            customer_ref, credit_limit_minor, opening_balance_minor) \
         VALUES (?1, ?2, (SELECT id FROM currencies WHERE source_id = ?3), ?4, ?5, ?6, \
                 ?7, ?8, ?9) \
         ON CONFLICT(source_id) DO UPDATE SET \
           name = excluded.name, currency_id = excluded.currency_id, \
           account_kind = excluded.account_kind, institution = excluded.institution, \
           customer_ref = excluded.customer_ref, \
           credit_limit_minor = excluded.credit_limit_minor, \
           opening_balance_minor = excluded.opening_balance_minor, \
           closed = MAX(closed, excluded.closed)";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            name(row, 1)?,
            opt_i64(row, 2)?,
            // NULL `at` would mean "unclassified" → Bank (the dominant
            // real-export value); the fixture and the real DB have none.
            AccountKind::from_money_at(opt_i64(row, 3)?.unwrap_or(0)),
            opt_i64(row, 4)?.map(|v| v != 0).unwrap_or(false),
            name_opt(row, 5)?,
            // MEMO semantics: verbatim (control characters kept).
            text_opt(row, 6)?,
            amt_opt(row, 7)?,
            amt_opt(row, 8)?,
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (source_id, name, currency, kind, closed, institution, customer_ref, limit, opening) =
            r(row)?;
        r(tx.execute(
            UPSERT,
            params![
                source_id + offset,
                name,
                currency.map(|c| c + offset),
                kind.as_str(),
                institution,
                closed as i64,
                customer_ref,
                limit.map(|v| v.minor_units()),
                opening.map(|v| v.minor_units()),
            ],
        ))?;
        n += 1;
    }
    Ok(n)
}

fn upsert_securities(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    // Task 012 extends the mirror with Money's watchlist flag and the
    // bond fields (`fWatch`, `dtMaturity`, `dIntRate`) — all three are
    // wholesale re-synced like the names (ADR-023), the icon columns
    // (0004 pattern) being the exception, not the rule.
    const SELECT: &str =
        "SELECT hsec, szFull, szSymbol, hcrnc, hcntry, fWatch, dtMaturity, dIntRate \
         FROM SEC ORDER BY hsec";
    const UPSERT: &str = "INSERT INTO securities \
           (source_id, name, symbol, currency_id, country, watchlist, maturity_date, coupon_rate) \
         VALUES (?1, ?2, ?3, (SELECT id FROM currencies WHERE source_id = ?4), ?5, ?6, ?7, ?8) \
         ON CONFLICT(source_id) DO UPDATE SET \
           name = excluded.name, symbol = excluded.symbol, \
           currency_id = excluded.currency_id, country = excluded.country, \
           watchlist = excluded.watchlist, maturity_date = excluded.maturity_date, \
           coupon_rate = excluded.coupon_rate";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            name(row, 1)?,
            name_opt(row, 2)?,
            opt_i64(row, 3)?,
            opt_i64(row, 4)?,
            row.get::<_, Option<i64>>(5)?.unwrap_or(0) == 1,
            text_opt(row, 6)?.filter(|s| !s.trim().is_empty()),
            row.get::<_, Option<f64>>(7)?,
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (source_id, name, symbol, currency, country, watchlist, maturity, coupon) = r(row)?;
        r(tx.execute(
            UPSERT,
            params![
                source_id + offset,
                name,
                symbol,
                currency.map(|c| c + offset),
                country,
                i64::from(watchlist),
                maturity,
                coupon,
            ],
        ))?;
        n += 1;
    }
    Ok(n)
}

fn upsert_positions(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    const SELECT: &str = "SELECT hsoq, hsec, hacct, dQty FROM SOQ ORDER BY hsoq";
    // Wholesale re-sync (Task 012): a user-created position (NULL
    // `source_id`) is never touched; a migrated one follows the
    // source for every handle. A NULL/dangling `hacct` yields a NULL
    // account (the real `SOQ` rows 2/4 carry none); a dangling `hsec`
    // fails the NOT NULL FK loudly (none exists in the source).
    const UPSERT: &str = "INSERT INTO positions (source_id, security_id, account_id, quantity) \
         VALUES (?1, \
           (SELECT id FROM securities WHERE source_id = ?2), \
           (SELECT id FROM accounts WHERE source_id = ?3), \
           ?4) \
         ON CONFLICT(source_id) DO UPDATE SET \
           security_id = excluded.security_id, account_id = excluded.account_id, \
           quantity = excluded.quantity";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            opt_i64(row, 2)?,
            row.get::<_, Option<f64>>(3)?.unwrap_or(0.0),
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (source_id, security, account, quantity) = r(row)?;
        r(tx.execute(
            UPSERT,
            params![
                source_id + offset,
                security + offset,
                account.map(|a| a + offset),
                quantity
            ],
        ))?;
        n += 1;
    }
    Ok(n)
}

fn upsert_price_observations(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    const SELECT: &str = "SELECT hsp, hsec, dt, src, dPrice FROM SP ORDER BY hsp";
    // Wholesale re-sync (Task 012). `price_minor` re-scales through
    // `Amount` (single rounding step); `source` is Money's provider
    // id, carried verbatim.
    const UPSERT: &str = "INSERT INTO price_observations \
           (source_id, security_id, date, price_minor, source) \
         VALUES (?1, \
           (SELECT id FROM securities WHERE source_id = ?2), \
           ?3, ?4, ?5) \
         ON CONFLICT(source_id) DO UPDATE SET \
           security_id = excluded.security_id, date = excluded.date, \
           price_minor = excluded.price_minor, source = excluded.source";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            text_opt(row, 2)?,
            opt_i64(row, 3)?,
            amt(row, 4)?,
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (source_id, security, date, source, price) = r(row)?;
        r(tx.execute(
            UPSERT,
            params![source_id + offset, security + offset, date, price.minor_units(), source],
        ))?;
        n += 1;
    }
    Ok(n)
}

fn upsert_investment_details(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    // The JOIN skips a `TRN_INV` row whose `htrn` dangles in `TRN`
    // (the transaction is the FK target, so a dangling one could not
    // be inserted anyway); the real export has none.
    const SELECT: &str = "SELECT i.htrn, i.dPrice, i.qty, i.amtCmn, i.lott \
         FROM TRN_INV i JOIN TRN t ON t.htrn = i.htrn \
        ORDER BY i.htrn";
    const UPSERT: &str = "INSERT INTO investment_details \
           (transaction_id, price_minor, quantity, commission_minor, lot) \
         VALUES ((SELECT id FROM transactions WHERE source_id = ?1), \
           ?2, ?3, ?4, ?5) \
         ON CONFLICT(transaction_id) DO UPDATE SET \
           price_minor = excluded.price_minor, quantity = excluded.quantity, \
           commission_minor = excluded.commission_minor, lot = excluded.lot";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            amt(row, 1)?,
            row.get::<_, Option<f64>>(2)?.unwrap_or(0.0),
            amt_opt(row, 3)?,
            opt_i64(row, 4)?,
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (transaction, price, quantity, commission, lot) = r(row)?;
        r(tx.execute(
            UPSERT,
            params![
                transaction + offset,
                price.minor_units(),
                quantity,
                commission.map(|c| c.minor_units()),
                lot,
            ],
        ))?;
        n += 1;
    }
    Ok(n)
}

fn upsert_fx_rates(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    const SELECT: &str = "SELECT hcrncFrom, hcrncTo, rate, dt, fReversed \
         FROM CRNC_EXCHG ORDER BY hcrncFrom, hcrncTo, dt";
    // No `source_id`: the (from, to, effective_date) triple is the key
    // (the unique index is the conflict target). `fReversed` is
    // carried verbatim — the valuation uses it only if ever needed.
    const UPSERT: &str = "INSERT INTO fx_rates \
           (from_currency_id, to_currency_id, rate, effective_date, reversed) \
         VALUES ((SELECT id FROM currencies WHERE source_id = ?1), \
           (SELECT id FROM currencies WHERE source_id = ?2), \
           ?3, ?4, ?5) \
         ON CONFLICT(from_currency_id, to_currency_id, effective_date) DO UPDATE SET \
           rate = excluded.rate, reversed = excluded.reversed";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, f64>(2)?,
            text_opt(row, 3)?,
            row.get::<_, Option<i64>>(4)?.unwrap_or(0) == 1,
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (from, to, rate, date, reversed) = r(row)?;
        r(tx.execute(
            UPSERT,
            params![from + offset, to + offset, rate, date, i64::from(reversed)],
        ))?;
        n += 1;
    }
    Ok(n)
}

fn upsert_transactions(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    // The classification assignment columns are positional (Money's
    // Classificazione 1/2) and their source names differ across
    // schemas: probe TRN for `hcls1`/`hcls2` (current) vs
    // `lHcls1`/`lHcls2` (older); neither → the source is honest-empty
    // on that axis and the column reads NULL.
    let cls1 = if table_has_column(src, "TRN", "hcls1")? {
        "hcls1"
    } else if table_has_column(src, "TRN", "lHcls1")? {
        "lHcls1"
    } else {
        ""
    };
    let cls2 = if table_has_column(src, "TRN", "hcls2")? {
        "hcls2"
    } else if table_has_column(src, "TRN", "lHcls2")? {
        "lHcls2"
    } else {
        ""
    };
    let select = format!(
        "SELECT htrn, hacct, dt, hcat, hpay, amt, amtVat, mMemo, hsec, \
         lHcrncUser, amtUser, {}, {} FROM TRN ORDER BY htrn",
        if cls1.is_empty() { "NULL" } else { cls1 },
        if cls2.is_empty() { "NULL" } else { cls2 },
    );
    // `account_id` is NOT NULL: a dangling/NULL `hacct` fails the FK
    // loudly instead of inventing an account (none exists in the source).
    // The two classification columns go through the INSERT but NOT the
    // ON CONFLICT list (seed-once — the ADR-018 `status` family): a
    // user's assignment (or clearing) survives every re-run. `-1` and
    // NULL both mean "none"; a non-item hcls resolves NULL through the
    // subquery (the dangling-skip policy).
    const UPSERT: &str = "INSERT INTO transactions \
           (source_id, account_id, category_id, payee_id, date, amount_minor, vat_minor, \
            memo, security_id, original_currency_id, original_amount_minor, \
            classification_1_id, classification_2_id) \
         VALUES (?1, \
           (SELECT id FROM accounts WHERE source_id = ?2), \
           (SELECT id FROM categories WHERE source_id = ?3), \
           (SELECT id FROM payees WHERE source_id = ?4), \
           ?5, ?6, ?7, ?8, \
           (SELECT id FROM securities WHERE source_id = ?9), \
           (SELECT id FROM currencies WHERE source_id = ?10), \
           ?11, \
           (SELECT id FROM classification_items WHERE source_id = ?12), \
           (SELECT id FROM classification_items WHERE source_id = ?13)) \
         ON CONFLICT(source_id) DO UPDATE SET \
           account_id = excluded.account_id, category_id = excluded.category_id, \
           payee_id = excluded.payee_id, date = excluded.date, \
           amount_minor = excluded.amount_minor, vat_minor = excluded.vat_minor, \
           memo = excluded.memo, security_id = excluded.security_id, \
           original_currency_id = excluded.original_currency_id, \
           original_amount_minor = excluded.original_amount_minor";
    let mut stmt = r(src.prepare(&select))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            opt_i64(row, 1)?,
            text_opt(row, 2)?,
            opt_i64(row, 3)?,
            opt_i64(row, 4)?,
            amt(row, 5)?,
            amt_opt(row, 6)?,
            text_opt(row, 7)?,
            opt_i64(row, 8)?,
            opt_i64(row, 9)?,
            amt_opt(row, 10)?,
            opt_i64(row, 11)?,
            opt_i64(row, 12)?,
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (
            source_id,
            account,
            date,
            category,
            payee,
            amount,
            vat,
            memo,
            security,
            oc,
            oa,
            cls1_handle,
            cls2_handle,
        ) = r(row)?;
        // The `-1` sentinel never takes the namespace offset (it would
        // collide with a real handle at high offsets).
        let cls1_resolved = cls1_handle.filter(|v| *v >= 0).map(|v| v + offset);
        let cls2_resolved = cls2_handle.filter(|v| *v >= 0).map(|v| v + offset);
        r(tx.execute(
            UPSERT,
            params![
                source_id + offset,
                account.map(|a| a + offset),
                category.map(|c| c + offset),
                payee.map(|p| p + offset),
                date,
                amount.minor_units(),
                vat.map(|v| v.minor_units()),
                memo,
                security.map(|s| s + offset),
                oc.map(|c| c + offset),
                oa.map(|v| v.minor_units()),
                cls1_resolved,
                cls2_resolved,
            ],
        ))?;
        n += 1;
    }
    Ok(n)
}

fn upsert_transfers(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    const SELECT: &str = "SELECT htrnFrom, htrnLink FROM TRN_XFER ORDER BY htrnFrom";
    const UPSERT: &str = "INSERT INTO transfers (source_id, from_transaction_id, to_transaction_id) \
         VALUES (?1, \
           (SELECT id FROM transactions WHERE source_id = ?2), \
           (SELECT id FROM transactions WHERE source_id = ?3)) \
         ON CONFLICT(source_id) DO UPDATE SET \
           from_transaction_id = excluded.from_transaction_id, \
           to_transaction_id = excluded.to_transaction_id";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
    }))?;
    let mut n = 0;
    for row in rows {
        let (from_handle, to_handle) = r(row)?;
        // `source_id` = htrnFrom (the PK of the pair table, per 0001);
        // the pair legs resolve inside the same namespace.
        r(tx.execute(
            UPSERT,
            params![from_handle + offset, from_handle + offset, to_handle + offset],
        ))?;
        n += 1;
    }
    Ok(n)
}

/// Seed-once policy (Task 011, ADR-022): the source `BGT` row's own
/// fields are XMoney-**native** after the first run — the real export
/// holds only junk (names of control characters, NULL dates), and the
/// user is expected to rename/period the budget inside XMoney. So the
/// conflict clause does **nothing**: re-runs never clobber a user's
/// name or period. The items ([`upsert_budget_items`]) are the real
/// plan data and re-sync wholesale.
fn upsert_budgets(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    const SELECT: &str = "SELECT hbgt, szFull, dtStart, dtEnd FROM BGT ORDER BY hbgt";
    const UPSERT: &str = "INSERT INTO budgets (source_id, name, start_date, end_date) \
         VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT(source_id) DO NOTHING";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            // Control-char-only names (the real BGT.szFull) → NULL, the
            // same mapping `Budget.name` gets on the read path.
            name_opt(row, 1)?,
            text_opt(row, 2)?,
            text_opt(row, 3)?,
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (source_id, budget_name, start, end) = r(row)?;
        r(tx.execute(UPSERT, params![source_id + offset, budget_name, start, end]))?;
        n += 1;
    }
    Ok(n)
}

fn upsert_budget_items(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    const SELECT: &str = "SELECT hbgtitm, hbgt, hcat, amtMonthly, amtOccasional \
         FROM BGT_ITM ORDER BY hbgtitm";
    const UPSERT: &str = "INSERT INTO budget_items \
           (source_id, budget_id, category_id, monthly_minor, occasional_minor) \
         VALUES (?1, \
           (SELECT id FROM budgets WHERE source_id = ?2), \
           (SELECT id FROM categories WHERE source_id = ?3), \
           ?4, ?5) \
         ON CONFLICT(source_id) DO UPDATE SET \
           budget_id = excluded.budget_id, category_id = excluded.category_id, \
           monthly_minor = excluded.monthly_minor, \
           occasional_minor = excluded.occasional_minor";
    let mut stmt = r(src.prepare(SELECT))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            opt_i64(row, 1)?,
            opt_i64(row, 2)?,
            amt(row, 3)?,
            amt(row, 4)?,
        ))
    }))?;
    let mut n = 0;
    for row in rows {
        let (source_id, budget, category, monthly, occasional) = r(row)?;
        r(tx.execute(
            UPSERT,
            params![
                source_id + offset,
                budget.map(|b| b + offset),
                category.map(|c| c + offset),
                monthly.minor_units(),
                occasional.minor_units(),
            ],
        ))?;
        n += 1;
    }
    Ok(n)
}

/// One scheduled source TRN row as the recurrence backfill sees it
/// (issue #35): the pairing pass and the family heuristic share this
/// shape, and every rule's anchor is one of these rows.
struct ScheduledRow {
    htrn: i64,
    hacct: Option<i64>,
    hcat: Option<i64>,
    hpay: Option<i64>,
    frq: i64,
    dt: String,
    amount: Amount,
    vat: Option<Amount>,
    memo: Option<String>,
}

/// The recurrence backfill (Task 010, ADR-021; issue #35): scheduled
/// rows (`frq IN (3,4,5)` with a real date) become rules under an
/// **authoritative identity first** policy.
///
/// When the source carries `TRN.htrnSrc` — the self-referential link
/// Money writes between a scheduled row and its copy (verified
/// bidirectional 1:1 on the real export: every paired row's partner
/// is an `frq = -1` copy) — each **paired** row (link non-NULL and
/// resolving to a TRN row) becomes a rule of its own: `source_id` is
/// the row's own `htrn`, and its own date/amount/VAT/memo seed it.
/// Two independent obligations that share (account, category, payee,
/// frequency) — even the same due date with varying amounts — keep
/// **distinct identities** instead of collapsing into one anchor.
///
/// Rows with a NULL or dangling link (and sources without the column,
/// like the fixture) fall back to the family heuristic: group by
/// (account, category, payee, frequency); Money's own rule fields
/// (`fDefPmt`, `fDefBillAmt`, `fDefBillDate`, `cpmtsRemaining`) are
/// all off in the export, so the family's **last** transaction (max
/// `(dt, htrn)`) is the best-effort anchor. The partition runs
/// **before** grouping, so the two passes are disjoint and no
/// `source_id` can collide. `source_id` is stable across re-runs on
/// both paths. The frq heuristic (3 → monthly, 4 → quarterly,
/// 5 → yearly) is the export's own enum.
///
/// Conflict policy: source-derived fields re-sync on every run;
/// `paused`, `end_date` and `materialized_until` are XMoney-native
/// and never touched; a row whose account is dangling (or NULL)
/// skips — the rule's `account_id` is NOT NULL (same resolve-first
/// idiom as [`upsert_sic_codes`]). A changed anchor date/frequency
/// drops the rule's **pending** occurrences (recorded/skipped
/// survive) and resets the grid cursor; the read endpoints
/// re-materialise.
fn upsert_recurrences(src: &Connection, tx: &Transaction, offset: i64) -> Result<i64> {
    const SELECT: &str = "SELECT htrn, hacct, hcat, hpay, frq, dt, amt, amtVat, mMemo \
         FROM TRN WHERE frq IN (3, 4, 5) AND dt IS NOT NULL ORDER BY dt, htrn";
    const SELECT_WITH_LINK: &str = "SELECT htrn, hacct, hcat, hpay, frq, dt, amt, amtVat, \
         mMemo, htrnSrc \
         FROM TRN WHERE frq IN (3, 4, 5) AND dt IS NOT NULL ORDER BY dt, htrn";

    let has_link = table_has_column(src, "TRN", "htrnSrc")?;
    // The partner set: every TRN handle a link may resolve to. A
    // dangling link falls back to the family heuristic (an unresolvable
    // handle is a recorded fact the ETL must not invent around).
    let partners: HashSet<i64> = if has_link {
        let mut stmt = r(src.prepare("SELECT htrn FROM TRN"))?;
        let rows = r(stmt.query_map([], |row| row.get::<_, i64>(0)))?;
        let mut set = HashSet::new();
        for h in rows {
            set.insert(r(h)?);
        }
        set
    } else {
        HashSet::new()
    };

    // Group in Rust: the ORDER BY (dt, htrn) makes the **last** row of
    // each family its anchor, and the map keeps one entry per family.
    let mut groups: BTreeMap<
        (Option<i64>, Option<i64>, Option<i64>, i64),
        ScheduledRow,
    > = BTreeMap::new();
    let mut n = 0;
    if has_link {
        let mut stmt = r(src.prepare(SELECT_WITH_LINK))?;
        let rows = r(stmt.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                opt_i64(row, 1)?,
                opt_i64(row, 2)?,
                opt_i64(row, 3)?,
                row.get::<_, i64>(4)?,
                text_opt(row, 5)?,
                amt(row, 6)?,
                amt_opt(row, 7)?,
                text_opt(row, 8)?,
                opt_i64(row, 9)?,
            ))
        }))?;
        for row in rows {
            let (htrn, hacct, hcat, hpay, frq, dt, amount, vat, memo, link) = r(row)?;
            // Defensive: the WHERE already excludes NULL dates, but the
            // anchor needs a real date (the grid is anchored at it).
            let Some(dt) = dt else { continue };
            let row = ScheduledRow {
                htrn,
                hacct,
                hcat,
                hpay,
                frq,
                dt,
                amount,
                vat,
                memo,
            };
            if let Some(link) = link {
                if partners.contains(&link) {
                    // Authoritative identity: the row is its own rule.
                    if upsert_recurrence_rule(tx, offset, &row)? {
                        n += 1;
                    }
                    continue;
                }
            }
            // Unpaired (NULL or dangling link): the family heuristic.
            groups.insert((hacct, hcat, hpay, frq), row);
        }
    } else {
        let mut stmt = r(src.prepare(SELECT))?;
        let rows = r(stmt.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                opt_i64(row, 1)?,
                opt_i64(row, 2)?,
                opt_i64(row, 3)?,
                row.get::<_, i64>(4)?,
                text_opt(row, 5)?,
                amt(row, 6)?,
                amt_opt(row, 7)?,
                text_opt(row, 8)?,
            ))
        }))?;
        for row in rows {
            let (htrn, hacct, hcat, hpay, frq, dt, amount, vat, memo) = r(row)?;
            let Some(dt) = dt else { continue };
            groups.insert(
                (hacct, hcat, hpay, frq),
                ScheduledRow {
                    htrn,
                    hacct,
                    hcat,
                    hpay,
                    frq,
                    dt,
                    amount,
                    vat,
                    memo,
                },
            );
        }
    }
    for (_, row) in groups {
        if upsert_recurrence_rule(tx, offset, &row)? {
            n += 1;
        }
    }
    Ok(n)
}

/// Writes one rule (a paired row or a family anchor — issue #35):
/// resolves the account first, upserts on `source_id`, and — when the
/// grid anchor or the frequency changed since the previous run —
/// drops the rule's **pending** occurrences and resets the grid
/// cursor (the ADR-021 invalidation idiom). Returns `false` when the
/// row skips (NULL/dangling `hacct`: the rule's `account_id` is NOT
/// NULL, or an `frq` outside 3/4/5 — unreachable from the WHEREs).
/// The handles stay raw (namespace-independent); the offset is applied
/// at every owned-side bind below.
fn upsert_recurrence_rule(tx: &Transaction, offset: i64, row: &ScheduledRow) -> Result<bool> {
    // `paused`/`end_date`/`materialized_until` are absent from the
    // conflict clause: XMoney-native fields the ETL never touches
    // (the insert seeds them; the update preserves them).
    const UPSERT: &str = "INSERT INTO recurrences \
           (source_id, account_id, category_id, payee_id, amount_minor, vat_minor, \
            memo, frequency, start_date, end_date, paused, materialized_until) \
         VALUES (?1, ?2, \
           (SELECT id FROM categories WHERE source_id = ?3), \
           (SELECT id FROM payees WHERE source_id = ?4), \
           ?5, ?6, ?7, ?8, ?9, NULL, 0, NULL) \
         ON CONFLICT(source_id) DO UPDATE SET \
           account_id = excluded.account_id, category_id = excluded.category_id, \
           payee_id = excluded.payee_id, amount_minor = excluded.amount_minor, \
           vat_minor = excluded.vat_minor, memo = excluded.memo, \
           frequency = excluded.frequency, start_date = excluded.start_date";
    let ScheduledRow {
        htrn,
        hacct,
        hcat,
        hpay,
        frq,
        dt,
        amount,
        vat,
        memo,
    } = row;
    let frequency = match frq {
        3 => RecurrenceFrequency::Monthly,
        4 => RecurrenceFrequency::Quarterly,
        5 => RecurrenceFrequency::Yearly,
        _ => return Ok(false), // the WHERE admits only 3/4/5; unreachable
    };
    let Some(hacct) = hacct else { return Ok(false) };
    let account_id: Option<i64> = tx
        .query_row(
            "SELECT id FROM accounts WHERE source_id = ?1",
            params![hacct + offset],
            |r| r.get(0),
        )
        .ok();
    let Some(account_id) = account_id else {
        return Ok(false);
    };
    // The previous rule, when one already exists: a changed grid
    // anchor invalidates the pending occurrences.
    let previous: Option<(i64, String, String)> = tx
        .query_row(
            "SELECT id, start_date, frequency FROM recurrences WHERE source_id = ?1",
            params![htrn + offset],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok();
    r(tx.execute(
        UPSERT,
        params![
            htrn + offset,
            account_id,
            hcat.map(|c| c + offset),
            hpay.map(|p| p + offset),
            amount.minor_units(),
            vat.map(|v| v.minor_units()),
            memo,
            frequency.as_str(),
            dt,
        ],
    ))?;
    if let Some((id, old_start, old_frequency)) = previous {
        if old_start != dt.as_str() || old_frequency != frequency.as_str() {
            // The anchor moved: every pending row is stale (issue
            // #34's two-tier policy — `true` here, the ETL's own
            // condition is the anchor change itself).
            drop_pending_for(tx, id, true)?;
            r(tx.execute(
                "UPDATE recurrences SET materialized_until = NULL WHERE id = ?",
                params![id],
            ))?;
        }
    }
    Ok(true)
}

/// Reconciles the owned database against the source: per-table row
/// counts, per-account balances vs `v_SALDI_CONTO` and per-year
/// income/expense/net vs `v_RENDCONTO_ANNUALE`.
///
/// Issue #1: every owned-side query is **range-filtered to the run's
/// lineage namespace** (`source_id` in `[offset * STEP, (offset+1) *
/// STEP)`). A NULL `source_id` fails both bounds, so the range filter
/// subsumes the old `IS NOT NULL` at offset 0 and keeps a re-run of
/// one file from reconciling another file's rows. The source-side
/// queries are namespace-free — the source *is* the namespace.
fn reconcile(src: &Connection, own: &Connection, offset: i64) -> Result<Vec<EtlCheck>> {
    let mut checks = Vec::new();
    let lo = offset * LINEAGE_STEP;
    let hi = lo + LINEAGE_STEP;

    // 1. Row counts per table (source vs owned), **range-filtered to
    // this run's namespace** (issue #1): a NULL `source_id` fails both
    // bounds, so XMoney-created rows (Tasks 006/008/010/011/012 — a
    // recorded occurrence inserts a transaction; a user
    // position/quote/currency has none) are skipped exactly as before.
    // Tables without a handle column derive the namespace through
    // their FKs. `sic_codes` is keyed by the SIC code alone (the last
    // import wins a shared code — documented policy), so its namespace
    // comes through its category FK: the upserts run with the same
    // offset immediately before the reconcile, hence every shared code
    // points at this run's categories at check time. (Unfiltered it
    // would count the whole union — the live stack's real import
    // failed the fixture import's check exactly there.)
    for (table, source_table) in MIGRATION_ORDER {
        let filter = match *table {
            "investment_details" => format!(
                " WHERE transaction_id IN (SELECT id FROM transactions \
                  WHERE source_id >= {lo} AND source_id < {hi})"
            ),
            "fx_rates" => format!(
                " WHERE from_currency_id IN (SELECT id FROM currencies \
                  WHERE source_id >= {lo} AND source_id < {hi})"
            ),
            "sic_codes" => format!(
                " WHERE category_id IN (SELECT id FROM categories \
                  WHERE source_id >= {lo} AND source_id < {hi})"
            ),
            _ => format!(" WHERE source_id >= {lo} AND source_id < {hi}"),
        };
        let s: i64 = r(src.query_row(
            &format!("SELECT COUNT(*) FROM {source_table}"),
            [],
            |row| row.get(0),
        ))?;
        let o: i64 = r(own.query_row(
            &format!("SELECT COUNT(*) FROM {table}{filter}"),
            [],
            |row| row.get(0),
        ))?;
        checks.push(check(format!("rows/{table}"), s as f64, o as f64));
    }

    // 1a. Category groups (issue #28): a dedicated guarded check —
    // `CT` is **not** in MIGRATION_ORDER because `SELECT COUNT(*) FROM
    // CT` would error on a source that has no CT table; without CT the
    // source side is 0 (the upsert guard above inserted nothing).
    let has_ct: i64 = r(src.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'CT'",
        [],
        |row| row.get(0),
    ))?;
    let s: i64 = if has_ct > 0 {
        r(src.query_row("SELECT COUNT(*) FROM CT", [], |row| row.get(0)))?
    } else {
        0
    };
    let o: i64 = r(own.query_row(
        "SELECT COUNT(*) FROM category_groups WHERE source_id >= ?1 AND source_id < ?2",
        params![lo, hi],
        |row| row.get(0),
    ))?;
    checks.push(check("rows/category_groups".to_string(), s as f64, o as f64));

    // 1a2. Classifications & items (issue #30): dedicated guarded
    // checks — like `category_groups`, the source side reads `CT`/
    // `CAT` directly, so a source without `CT` answers 0 on both axes
    // (the upsert guards inserted nothing). The item source count
    // mirrors the upsert's dangling-skip filter exactly (an `hct` that
    // names NO dimension row never becomes an item).
    let cls_src: i64 = if has_ct > 0 {
        r(src.query_row("SELECT COUNT(*) FROM CT WHERE hct <> 0", [], |row| {
            row.get(0)
        }))?
    } else {
        0
    };
    let cls_own: i64 = r(own.query_row(
        "SELECT COUNT(*) FROM classifications WHERE source_id >= ?1 AND source_id < ?2",
        params![lo, hi],
        |row| row.get(0),
    ))?;
    checks.push(check("rows/classifications".to_string(), cls_src as f64, cls_own as f64));

    let item_src: i64 = if has_ct > 0 {
        r(src.query_row(
            "SELECT COUNT(*) FROM CAT \
             WHERE hct IS NOT NULL AND hct <> 0 \
               AND hct IN (SELECT hct FROM CT WHERE hct <> 0)",
            [],
            |row| row.get(0),
        ))?
    } else {
        0
    };
    let item_own: i64 = r(own.query_row(
        "SELECT COUNT(*) FROM classification_items \
         WHERE source_id >= ?1 AND source_id < ?2",
        params![lo, hi],
        |row| row.get(0),
    ))?;
    checks.push(check(
        "rows/classification_items".to_string(),
        item_src as f64,
        item_own as f64,
    ));

    // 1b. Recurrences (Task 010, issue #35): the owned count mirrors
    // the backfill's own partition — with `TRN.htrnSrc` present every
    // paired row is a rule of its own (same skip policy) and unpaired
    // rows still collapse into (account, category, payee, frequency)
    // families; without the column the count is the plain family
    // count. Hence its own check: neither side is a row-per-row mirror
    // of `TRN`.
    let has_link = table_has_column(src, "TRN", "htrnSrc")?;
    let s: i64 = if has_link {
        let paired: i64 = r(src.query_row(
            "SELECT COUNT(*) FROM TRN \
              WHERE frq IN (3, 4, 5) AND dt IS NOT NULL \
                AND htrnSrc IS NOT NULL \
                AND htrnSrc IN (SELECT htrn FROM TRN) \
                AND hacct IS NOT NULL \
                AND hacct IN (SELECT hacct FROM ACCT)",
            [],
            |row| row.get(0),
        ))?;
        let families: i64 = r(src.query_row(
            "SELECT COUNT(*) FROM ( \
               SELECT hacct FROM TRN \
                WHERE frq IN (3, 4, 5) AND dt IS NOT NULL \
                  AND (htrnSrc IS NULL OR htrnSrc NOT IN (SELECT htrn FROM TRN)) \
                GROUP BY hacct, hcat, hpay, frq \
             ) g \
             WHERE g.hacct IS NOT NULL \
               AND g.hacct IN (SELECT hacct FROM ACCT)",
            [],
            |row| row.get(0),
        ))?;
        paired + families
    } else {
        r(src.query_row(
            "SELECT COUNT(*) FROM ( \
               SELECT hacct FROM TRN \
                WHERE frq IN (3, 4, 5) AND dt IS NOT NULL \
                GROUP BY hacct, hcat, hpay, frq \
             ) g \
             WHERE g.hacct IS NOT NULL \
               AND g.hacct IN (SELECT hacct FROM ACCT)",
            [],
            |row| row.get(0),
        ))?
    };
    let o: i64 = r(own.query_row(
        "SELECT COUNT(*) FROM recurrences WHERE source_id >= ?1 AND source_id < ?2",
        params![lo, hi],
        |row| row.get(0),
    ))?;
    checks.push(check("rows/recurrences".to_string(), s as f64, o as f64));

    // 2. Per-account balances: Money's view vs the owned ledger.
    let src_bal = balance_map(
        src,
        "SELECT hacct, saldo_calcolato FROM v_SALDI_CONTO",
    )?;
    let own_bal = balance_map(
        own,
        // XMoney-created accounts (source_id NULL, Task 006) have no
        // counterpart in `v_SALDI_CONTO` — skipped here, exactly as the
        // row-count check above skips them.
        // The `t.source_id IS NOT NULL` join condition drops the
        // user-created transactions (recorded occurrences, Task 010)
        // — the source ledger has no counterpart for them. The key is
        // `a.source_id - lo`: the raw handle the source view reports
        // (issue #1 namespace rebasing).
        &format!(
            "SELECT a.source_id - {lo}, COALESCE(SUM(t.amount_minor), 0) / 10000.0 \
             FROM accounts a LEFT JOIN transactions t ON t.account_id = a.id \
               AND t.source_id IS NOT NULL \
             WHERE a.source_id >= {lo} AND a.source_id < {hi} \
             GROUP BY a.source_id"
        ),
    )?;
    for (account, sv) in src_bal {
        let ov = *own_bal.get(&account).unwrap_or(&f64::NAN);
        checks.push(check(format!("balance/{account}"), sv, ov));
    }

    // 3. Per-year aggregates: Money's view vs the owned recomputation
    //    (same exclusion rules: NULL dates, transfer legs, `Trasf.%`),
    //    range-filtered to this run's namespace between the shared
    //    head/tail pieces (issue #1).
    let src_ann = annual_map(
        src,
        "SELECT anno, n_operazioni, uscite, entrate, netto FROM v_RENDCONTO_ANNUALE",
    )?;
    let own_ann = annual_map(
        own,
        &format!(
            "{ANNUAL_AGGREGATES_HEAD} AND t.source_id >= {lo} AND t.source_id < {hi}{ANNUAL_AGGREGATES_TAIL}"
        ),
    )?;
    for (year, (n, uscite, entrate, netto)) in src_ann {
        let (on, ou, oe, ot) = *own_ann.get(&year).unwrap_or(&(f64::NAN, f64::NAN, f64::NAN, f64::NAN));
        checks.push(check(format!("annual/{year}/n_operazioni"), n, on));
        checks.push(check(format!("annual/{year}/uscite"), uscite, ou));
        checks.push(check(format!("annual/{year}/entrate"), entrate, oe));
        checks.push(check(format!("annual/{year}/netto"), netto, ot));
    }

    Ok(checks)
}

fn check(name: String, source: f64, owned: f64) -> EtlCheck {
    EtlCheck {
        name,
        source,
        owned,
        ok: (source - owned).abs() <= TOLERANCE + 1e-9,
    }
}

/// Loads a `(i64 key, f64 value)` map from a two-column query.
fn balance_map(conn: &Connection, sql: &str) -> Result<BTreeMap<i64, f64>> {
    let mut stmt = r(conn.prepare(sql))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, f64>(1)?))
    }))?;
    let mut map = BTreeMap::new();
    for row in rows {
        let (k, v) = r(row)?;
        map.insert(k, v);
    }
    Ok(map)
}

/// Loads a `(year, n, uscite, entrate, netto)` map from an annual
/// aggregation query (the source view or the range-filtered
/// head/tail-built reconcile variant).
fn annual_map(conn: &Connection, sql: &str) -> Result<BTreeMap<String, (f64, f64, f64, f64)>> {
    let mut stmt = r(conn.prepare(sql))?;
    let rows = r(stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            (
                row.get::<_, f64>(1)?,
                row.get::<_, f64>(2)?,
                row.get::<_, f64>(3)?,
                row.get::<_, f64>(4)?,
            ),
        ))
    }))?;
    let mut map = BTreeMap::new();
    for row in rows {
        let (k, v) = r(row)?;
        map.insert(k, v);
    }
    Ok(map)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_order_is_fk_ordered() {
        // The transaction FKs require parents before children.
        let tables: Vec<&str> = MIGRATION_ORDER.iter().map(|(t, _)| *t).collect();
        assert_eq!(
            tables,
            vec![
                "currencies",
                "categories",
                "payees",
                "sic_codes",
                "accounts",
                "securities",
                "transactions",
                "transfers",
                "positions",
                "price_observations",
                "investment_details",
                "fx_rates",
                "budgets",
                "budget_items",
            ]
        );
    }

    #[test]
    fn check_within_tolerance() {
        assert!(check("x".into(), 1.00, 1.004).ok);
        assert!(check("x".into(), 1.00, 1.006).ok == false);
        // Missing key (NaN) never passes:
        assert!(!check("x".into(), 1.0, f64::NAN).ok);
    }
}