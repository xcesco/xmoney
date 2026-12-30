//! Integration tests for the issue #19 reports (wave-3 keystone), run
//! against the synthetic fixture `tests/fixtures/money_reports.sqlite`
//! (no personal data — every figure is derived in
//! `scripts/make_reports_db.py`).
//!
//! Each test gets its own fresh owned database in the temp directory;
//! the fixture is the shared, immutable source. The acceptance's
//! reconciliation is the spine: Σ months == Σ annual years under
//! matching filters, the fixture's own `v_RENDCONTO_ANNUALE` == the
//! annual endpoint == the monthly fold, and the position report's
//! balances replay the ledger (the legacy `amtOpen` opening balance is
//! never imported).

use std::path::PathBuf;

use xmoney_core::reports::{ReportActivityQuery, ReportBalancesQuery};
use xmoney_core::EtlReport;
use xmoney_core::OwnedAccess;
use xmoney_persistence::{OwnedDatabase, SqliteDatabase};

/// Locates `tests/fixtures/money_reports.sqlite` by walking up from
/// this crate's manifest directory (same convention as `etl.rs`).
fn fixture_path() -> PathBuf {
    walk_up_fixture("tests/fixtures/money_reports.sqlite")
}

fn walk_up_fixture(relative: &str) -> PathBuf {
    let mut dir = Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")));
    while let Some(d) = dir {
        let candidate = d.join(relative);
        if candidate.exists() {
            return candidate;
        }
        dir = d.parent().map(|p| p.to_path_buf());
    }
    panic!("{relative} fixture not found above {}", env!("CARGO_MANIFEST_DIR"))
}

/// A fresh owned database path (file removed first, so parallel tests
/// never inherit a previous run's state).
fn fresh_owned(tag: &str) -> OwnedDatabase {
    let dir = std::env::temp_dir().join("xmone-reports-tests");
    std::fs::create_dir_all(&dir).expect("temp dir");
    let path = dir.join(format!("{tag}-{}.sqlite", std::process::id()));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
    }
    OwnedDatabase::open(&path).expect("owned database must open")
}

fn source() -> SqliteDatabase {
    SqliteDatabase::new(fixture_path()).expect("fixture database must open")
}

/// Expected rows per table in the fixture (the ETL's migration order
/// plus the guarded CT/recurrence families).
const EXPECTED_ROWS: &[(&str, i64)] = &[
    ("currencies", 4),
    ("category_groups", 2),
    ("classifications", 2),
    ("classification_items", 3),
    ("categories", 4),
    ("payees", 2),
    ("sic_codes", 1),
    ("accounts", 4),
    ("securities", 1),
    ("transactions", 13),
    ("transfers", 1),
    ("positions", 1),
    ("price_observations", 1),
    ("investment_details", 1),
    ("fx_rates", 4),
    ("budgets", 1),
    ("budget_items", 1),
    ("recurrences", 0),
];

fn migrated_map(report: &EtlReport) -> Vec<(&str, i64)> {
    report
        .migrated
        .iter()
        .map(|m| (m.table.as_str(), m.rows))
        .collect()
}

/// The owned `currencies.id` / `categories.id` of a source handle —
/// the ETL assigns autoincrement ids, so a handle is never an id.
fn owned_id(owned: &OwnedDatabase, table: &str, handle: i64) -> i64 {
    let conn = owned.connect().expect("owned connection");
    conn.query_row(
        &format!("SELECT id FROM {table} WHERE source_id = ?1"),
        [handle],
        |r| r.get(0),
    )
    .unwrap_or_else(|e| panic!("{table} handle {handle} missing: {e}"))
}

/// ETL the fixture into a fresh owned database and assert the reconcile
/// verdict (the tests below only need the migrated shape).
fn migrated(tag: &str) -> OwnedDatabase {
    let owned = fresh_owned(tag);
    let report = xmoney_persistence::run_etl(&source(), &owned).expect("etl must succeed");
    assert!(
        report.ok,
        "failing checks: {:?}",
        report.checks.iter().filter(|c| !c.ok).collect::<Vec<_>>()
    );
    owned
}

#[test]
fn migrates_and_reconciles() {
    let owned = fresh_owned("reports-migrate");
    let report = xmoney_persistence::run_etl(&source(), &owned).expect("etl must succeed");

    assert!(
        report.ok,
        "failing checks: {:?}",
        report.checks.iter().filter(|c| !c.ok).collect::<Vec<_>>()
    );
    assert_eq!(migrated_map(&report), EXPECTED_ROWS);

    // The full check set: 14 row counts + 1 category-group count +
    // 2 classification counts + 1 recurrence count + 4 balances +
    // 12 annual (3 years × 4 figures).
    assert_eq!(report.checks.len(), 34);
    let find = |name: &str| {
        report
            .checks
            .iter()
            .find(|c| c.name == name)
            .unwrap_or_else(|| panic!("check {name} missing"))
    };

    // Row counts are exact integers.
    let c = find("rows/transactions");
    assert!(c.ok && c.source == 13.0 && c.owned == 13.0);
    let c = find("rows/category_groups");
    assert!(c.ok && c.source == 2.0 && c.owned == 2.0);
    let c = find("rows/classification_items");
    assert!(c.ok && c.source == 3.0 && c.owned == 3.0);

    // Per-account balances vs Money's `v_SALDI_CONTO`: the fixture's
    // own view sums the ledger only — the legacy `amtOpen` (−90000.0
    // on the closed ITL account) is in NEITHER side, and the position
    // report below pins the same replay.
    let c = find("balance/1");
    assert!(c.ok && c.source == 4294.60 && c.owned == 4294.60);
    let c = find("balance/3");
    assert!(c.ok && c.source == -97000.0 && c.owned == -97000.0);

    // Per-year aggregates vs `v_RENDCONTO_ANNUALE` (three years).
    let c = find("annual/2025/netto");
    assert!(c.ok && c.source == 3799.50 && c.owned == 3799.50);
    let c = find("annual/2001/uscite");
    assert!(c.ok && c.source == -97000.0 && c.owned == -97000.0);
    let c = find("annual/2026/n_operazioni");
    assert!(c.ok && c.source == 5.0 && c.owned == 5.0);
}

#[test]
fn monthly_fold_reconciles_with_the_annual_report() {
    let owned = migrated("reports-fold");

    // 1. The annual endpoint's service, exact figures (year DESC).
    let annual = owned.annual_reports().expect("annual reports");
    assert_eq!(annual.len(), 3);
    let year = |y: i32| annual.iter().find(|a| a.year == y).expect("year");
    let a2026 = year(2026);
    assert_eq!(a2026.operations, 5);
    assert_eq!(a2026.income, 2000.0);
    assert_eq!(a2026.expenses, -1164.90);
    assert_eq!(a2026.net, 835.10);
    let a2025 = year(2025);
    assert_eq!(a2025.operations, 4);
    assert_eq!(a2025.income, 4000.0);
    assert_eq!(a2025.expenses, -200.50);
    assert_eq!(a2025.net, 3799.50);
    let a2001 = year(2001);
    assert_eq!(a2001.operations, 1);
    assert_eq!(a2001.income, 0.0);
    assert_eq!(a2001.expenses, -97000.0);
    assert_eq!(a2001.net, -97000.0);

    // 2. The monthly fold with the defaults (month grouping, transfers
    //    out, investments in, no base currency). The order is the SQL
    //    ORDER BY: `(t.date IS NULL), t.date, t.id` → the oldest month
    //    first, the undated sentinel never a row.
    let q = ReportActivityQuery::new(
        None, None, None, None, None, None, None, None, None, None, None, None,
    )
    .expect("query");
    let r = owned.report_activity(&q).expect("activity");
    assert_eq!(r.rows.len(), 6);
    let month = |p: &str| {
        r.rows
            .iter()
            .find(|row| row.period.as_deref() == Some(p))
            .unwrap_or_else(|| panic!("month {p} missing"))
    };
    let m = month("2025-11");
    assert_eq!((m.income, m.expenses, m.net, m.operations), (2000.0, -80.0, 1920.0, 2));
    let m = month("2025-12");
    assert_eq!((m.income, m.expenses, m.net, m.operations), (2000.0, -120.50, 1879.50, 2));
    let m = month("2026-01");
    assert_eq!((m.income, m.expenses, m.net, m.operations), (2000.0, -110.0, 1890.0, 3));
    let m = month("2026-02");
    assert_eq!((m.income, m.expenses, m.net, m.operations), (0.0, -50.0, -50.0, 1));
    let m = month("2026-03");
    assert_eq!((m.income, m.expenses, m.net, m.operations), (0.0, -1004.90, -1004.90, 1));
    let m = month("2001-06");
    assert_eq!((m.income, m.expenses, m.net, m.operations), (0.0, -97000.0, -97000.0, 1));

    // The exclusion counters (the annual exclusions, verbatim).
    assert_eq!(r.operations, 10);
    assert_eq!(r.undated_operations, 1);
    assert_eq!(r.transfer_operations, 2);
    assert!(r.complete, "no base currency → trivially complete");

    // 3. Σ months == Σ annual years under matching filters (the
    //    acceptance's reconciliation; tolerance for float sums).
    let sum = |f: fn(&xmoney_core::reports::ReportActivityRow) -> f64| -> f64 {
        r.rows.iter().map(f).sum()
    };
    let annual_sum = |f: fn(&xmoney_core::owned::AnnualReport) -> f64| -> f64 {
        annual.iter().map(f).sum()
    };
    let (mi, me, mn) = (
        sum(|row| row.income),
        sum(|row| row.expenses),
        sum(|row| row.net),
    );
    let (ai, ae, an) = (
        annual_sum(|a| a.income),
        annual_sum(|a| a.expenses),
        annual_sum(|a| a.net),
    );
    assert!((mi - ai).abs() <= 1e-6, "{mi} vs {ai}");
    assert!((me - ae).abs() <= 1e-6, "{me} vs {ae}");
    assert!((mn - an).abs() <= 1e-6, "{mn} vs {an}");
    let ops: i64 = r.rows.iter().map(|row| row.operations).sum();
    assert_eq!(ops, annual.iter().map(|a| a.operations).sum::<i64>());

    // 4. The date boundaries are inclusive (from == the first January
    //    row's day, to == the last January row's day) and the undated
    //    counter ignores the window entirely.
    let q = ReportActivityQuery::new(
        Some("2026-01-01".into()),
        Some("2026-01-31".into()),
        None, None, None, None, None, None, None, None, None, None,
    )
    .expect("query");
    let r = owned.report_activity(&q).expect("boundary");
    assert_eq!(r.operations, 3); // TRN 2004/2005/2008
    assert_eq!(r.income, 2000.0);
    assert_eq!(r.expenses, -110.0);
    assert_eq!(r.undated_operations, 1);
    assert_eq!(r.rows.len(), 1);

    // 5. A label filter on real ETL data: the Stipendio category
    //    carries exactly the three salary rows (one category row).
    let stipendio = owned_id(&owned, "categories", 12);
    let q = ReportActivityQuery::new(
        None, None, Some("category".into()), None, Some(stipendio), None, None, None, None,
        None, None, None,
    )
    .expect("query");
    let r = owned.report_activity(&q).expect("category filter");
    assert_eq!(r.rows.len(), 1);
    assert_eq!(r.rows[0].category_name.as_deref(), Some("Stipendio"));
    assert_eq!(r.operations, 3);
    assert_eq!(r.income, 6000.0);
}

#[test]
fn base_conversion_flags_incomplete_and_subtotals() {
    let owned = migrated("reports-fx");
    let eur = owned_id(&owned, "currencies", 43);

    let q = ReportActivityQuery::new(
        None, None, None, None, None, None, None, None, None, None, None, Some(eur),
    )
    .expect("query");
    let r = owned.report_activity(&q).expect("activity");

    // The TEST currency has no rate: its row (−10.00) still counts in
    // the operations and the unconverted subtotal, leaves the converted
    // totals and flags the report incomplete.
    assert!(!r.complete);
    assert_eq!(r.income, 6000.0);
    assert_eq!(r.expenses, -1377.40); // −80 −120.50 −1004.90 −50 −25 −97 + 0
    assert_eq!(r.net, 4622.60);
    assert_eq!(r.operations, 10);

    // The dated rates: the January flows use the 2.00 rate (dated
    // 2026-01-01) — never the superseded 1.25 (2025-06-01) nor the
    // future guard 0.50 (2026-06-01); the ITL flow uses the fixed
    // pre-euro rate (−97000 → −97.00).
    let jan = r
        .rows
        .iter()
        .find(|row| row.period.as_deref() == Some("2026-01"))
        .expect("2026-01");
    assert_eq!(jan.expenses, -50.0); // −100 USD ÷ 2.0 (the TEST row contributes 0)
    let feb = r
        .rows
        .iter()
        .find(|row| row.period.as_deref() == Some("2026-02"))
        .expect("2026-02");
    assert_eq!(feb.expenses, -25.0); // −50 USD ÷ 2.0
    let jun01 = r
        .rows
        .iter()
        .find(|row| row.period.as_deref() == Some("2001-06"))
        .expect("2001-06");
    assert_eq!(jun01.expenses, -97.0); // −97000 ITL ÷ 1000.0

    // The currency subtotals stay the UNCONVERTED view (looked up by
    // ISO code — the owned ids are autoincrement, never the handles).
    let sub = |iso: &str| {
        r.currency_subtotals
            .iter()
            .find(|s| s.currency_iso.as_deref() == Some(iso))
            .unwrap_or_else(|| panic!("subtotal {iso} missing"))
    };
    assert_eq!(r.currency_subtotals.len(), 4);
    let eur_sub = sub("EUR");
    assert_eq!((eur_sub.income, eur_sub.expenses, eur_sub.net, eur_sub.operations), (6000.0, -1205.40, 4794.60, 6));
    let usd_sub = sub("USD");
    assert_eq!((usd_sub.income, usd_sub.expenses, usd_sub.net, usd_sub.operations), (0.0, -150.0, -150.0, 2));
    let itl_sub = sub("ITL");
    assert_eq!((itl_sub.income, itl_sub.expenses, itl_sub.net, itl_sub.operations), (0.0, -97000.0, -97000.0, 1));
    let test_sub = sub("TEST");
    assert_eq!((test_sub.income, test_sub.expenses, test_sub.net, test_sub.operations), (0.0, -10.0, -10.0, 1));
}

#[test]
fn include_flags_toggle_the_exclusions() {
    let owned = migrated("reports-flags");

    // include_transfers = true: the pair legs fold in (unconverted —
    // the raw figures are exact integers in minor units).
    let q = ReportActivityQuery::new(
        None, None, None, None, None, None, None, None, None, Some(true), None, None,
    )
    .expect("query");
    let r = owned.report_activity(&q).expect("transfers in");
    assert_eq!(r.operations, 12);
    let feb = r
        .rows
        .iter()
        .find(|row| row.period.as_deref() == Some("2026-02"))
        .expect("2026-02");
    assert_eq!((feb.income, feb.expenses, feb.net, feb.operations), (500.0, -550.0, -50.0, 3));

    // …and with a base currency the same fold converts per flow:
    // +500 USD → +250.00 EUR at the 2.00 rate.
    let eur = owned_id(&owned, "currencies", 43);
    let q = ReportActivityQuery::new(
        None, None, None, None, None, None, None, None, None, Some(true), None, Some(eur),
    )
    .expect("query");
    let r = owned.report_activity(&q).expect("transfers in, base");
    let feb = r
        .rows
        .iter()
        .find(|row| row.period.as_deref() == Some("2026-02"))
        .expect("2026-02");
    assert_eq!((feb.income, feb.expenses, feb.net, feb.operations), (250.0, -525.0, -275.0, 3));

    // include_investments = false: the security transaction (100 units
    // at 10.00 + 4.90 commission) leaves the fold — March disappears.
    let q = ReportActivityQuery::new(
        None, None, None, None, None, None, None, None, None, None, Some(false), None,
    )
    .expect("query");
    let r = owned.report_activity(&q).expect("investments out");
    assert_eq!(r.operations, 9);
    assert!(r.rows.iter().all(|row| row.period.as_deref() != Some("2026-03")));
    assert_eq!(r.expenses, -97360.50); // −98365.40 + 1004.90
    assert_eq!(r.net, -91360.50);
}

#[test]
fn position_report_replays_balances() {
    let owned = migrated("reports-balances");
    let eur = owned_id(&owned, "currencies", 43);

    // as_of 2026-03-15 with the EUR base: every dated row up to the
    // date plus the undated sentinel; the USD account converts at the
    // as-of rate (2.0 — the future 0.50 never applies); the TEST
    // account has no rate → None + incomplete. The closed ITL account
    // stays a row (a position report shows what exists, closed or not).
    let q = ReportBalancesQuery::new(Some("2026-03-15".into()), Some(eur)).expect("query");
    let r = owned.report_balances(&q).expect("balances");
    assert_eq!(r.rows.len(), 4);
    let account = |name: &str| {
        r.rows
            .iter()
            .find(|row| row.account_name == name)
            .unwrap_or_else(|| panic!("account {name} missing"))
    };
    let eur_row = account("Conto EUR");
    assert_eq!(eur_row.balance, 4294.60);
    assert_eq!(eur_row.balance_base, Some(4294.60));
    let usd_row = account("Conto USD");
    assert_eq!(usd_row.balance, 350.0); // −100 −50 +500 (the transfer leg IS in the ledger)
    assert_eq!(usd_row.balance_base, Some(175.0)); // ÷ 2.0 at the as-of rate
    let itl_row = account("Conto ITL chiuso");
    assert!(itl_row.closed);
    assert_eq!(itl_row.balance, -97000.0);
    assert_eq!(itl_row.balance_base, Some(-97.0)); // ÷ 1000.0 (the fixed pre-euro rate)
    let test_row = account("Conto TEST");
    assert_eq!(test_row.balance, -10.0);
    assert_eq!(test_row.balance_base, None);
    assert!(!r.complete);

    // as_of 2026-01-31 without a base: the February rows are out, the
    // undated sentinel is in, and the converted column is None
    // everywhere (trivially complete). THE LEGACY DIFFERENCE: the
    // closed account's `amtOpen` (−90000.0) was never imported — the
    // balance is the ledger replay (−97000.0), not −187000.0.
    let q = ReportBalancesQuery::new(Some("2026-01-31".into()), None).expect("query");
    let r = owned.report_balances(&q).expect("balances");
    assert!(r.complete);
    let account = |name: &str| {
        r.rows
            .iter()
            .find(|row| row.account_name == name)
            .unwrap_or_else(|| panic!("account {name} missing"))
    };
    assert_eq!(account("Conto EUR").balance, 5799.50); // 2000+2000+2000 −80 −120.50 +0 (undated)
    assert_eq!(account("Conto EUR").balance_base, None);
    assert_eq!(account("Conto USD").balance, -100.0); // only TRN 2005 is ≤ 2026-01-31
    assert_eq!(account("Conto ITL chiuso").balance, -97000.0);
    assert_eq!(account("Conto TEST").balance, -10.0);
}