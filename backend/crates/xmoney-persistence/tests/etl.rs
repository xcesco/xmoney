//! Integration tests for the Task 004 ETL, run against the synthetic
//! fixture `tests/fixtures/money_test.sqlite` (no personal data).
//!
//! Each test gets its own fresh owned database in the temp directory;
//! the fixture is the shared, immutable source.

use std::collections::BTreeMap;
use std::path::PathBuf;

use xmoney_core::EtlReport;
use xmoney_core::OwnedAccess;
use xmoney_persistence::{OwnedDatabase, SqliteDatabase};

/// Locates `tests/fixtures/money_test.sqlite` by walking up from this
/// crate's manifest directory (same convention as `persistence.rs`).
fn fixture_path() -> PathBuf {
    walk_up_fixture("tests/fixtures/money_test.sqlite")
}

/// Locates a repo-level fixture path by walking up from the manifest
/// directory.
fn walk_up_fixture(relative: &str) -> PathBuf {
    let mut dir = Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")));
    while let Some(d) = dir {
        let candidate = d.join(relative);
        if candidate.exists() {
            return candidate;
        }
        dir = d.parent().map(|p| p.to_path_buf());
    }
    panic!(
        "{relative} fixture not found above {}",
        env!("CARGO_MANIFEST_DIR")
    )
}

/// Issue #1: builds the fixture source database from the committed
/// golden export (`tests/fixtures/money_test_export/`) through the
/// import crate's source builder — the same path an uploaded `.mny`
/// follows once the Java helper has exported it.
fn built_source(tag: &str) -> SqliteDatabase {
    let dir = std::env::temp_dir().join("xmone-etl-tests");
    std::fs::create_dir_all(&dir).expect("temp dir");
    let db = dir.join(format!("built-{tag}-{}.sqlite", std::process::id()));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", db.display()));
    }
    let export = walk_up_fixture("tests/fixtures/money_test_export");
    let report = xmoney_import::source_builder::build(&export, &db).expect("build source");
    assert!(report.issues.is_empty(), "build issues: {:?}", report.issues);
    SqliteDatabase::new(&db).expect("built source must open")
}

/// A fresh owned database path (file removed first, so parallel tests
/// never inherit a previous run's state).
fn fresh_owned(tag: &str) -> OwnedDatabase {
    let dir = std::env::temp_dir().join("xmone-etl-tests");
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

/// Expected rows per table in the fixture (foreign-key migration order).
const EXPECTED_ROWS: &[(&str, i64)] = &[
    ("currencies", 3),
    // Issue #28: the fixture's CT table (Spese/Redditi) and the six
    // categories that carry `hct` handles.
    ("category_groups", 2),
    // Issue #30: the fixture's classification dimensions (the CT rows
    // with `hct <> 0`) and the five CAT rows they own (Viaggi has
    // `hct` NULL, so it is NOT an item).
    ("classifications", 2),
    ("classification_items", 5),
    ("categories", 6),
    ("payees", 2),
    ("sic_codes", 3),
    ("accounts", 4),
    ("securities", 5),
    ("transactions", 7),
    ("transfers", 2),
    ("positions", 4),
    ("price_observations", 5),
    ("investment_details", 1),
    ("fx_rates", 1),
    ("budgets", 2),
    ("budget_items", 3),
    // The recurrence backfill (Task 010): rows 1001 (frq 3) and 1004
    // (frq 5) are two distinct families — one rule each.
    ("recurrences", 2),
];

fn migrated_map(report: &EtlReport) -> Vec<(&str, i64)> {
    report
        .migrated
        .iter()
        .map(|m| (m.table.as_str(), m.rows))
        .collect()
}

#[test]
fn migrates_every_table_and_reconciles() {
    let owned = fresh_owned("migrate");
    let report = xmoney_persistence::run_etl(&source(), &owned).expect("etl must succeed");

    assert!(
        report.ok,
        "failing checks: {:?}",
        report.checks.iter().filter(|c| !c.ok).collect::<Vec<_>>()
    );
    assert_eq!(migrated_map(&report), EXPECTED_ROWS);

    // Timestamp shape: `YYYY-MM-DDTHH:MM:SS.sssZ`.
    assert!(report.ran_at.contains('T') && report.ran_at.ends_with('Z'));

    // The full check set exists: 14 row counts + 1 category-group
    // count (issue #28) + 2 classification counts (issue #30) +
    // 1 recurrence family count + 4 balances + 8 annual.
    assert_eq!(report.checks.len(), 30);
    let find = |name: &str| report.checks.iter().find(|c| c.name == name).unwrap();

    // The category-group check compares exact integers.
    let c = find("rows/category_groups");
    assert!(c.ok && c.source == 2.0 && c.owned == 2.0);

    // The classification checks compare exact integers too.
    let c = find("rows/classifications");
    assert!(c.ok && c.source == 2.0 && c.owned == 2.0);
    let c = find("rows/classification_items");
    assert!(c.ok && c.source == 5.0 && c.owned == 5.0);

    // Row-count checks compare exact integers.
    let c = find("rows/transactions");
    assert!(c.ok && c.source == 7.0 && c.owned == 7.0);

    // Per-account balances vs Money's `v_SALDI_CONTO`.
    let c = find("balance/1");
    assert!(c.ok && c.source == 1439.75 && c.owned == 1439.75);
    let c = find("balance/3");
    assert!(c.ok && c.source == -97000.0 && c.owned == -97000.0);

    // Per-year aggregates vs `v_RENDCONTO_ANNUALE` (2001 and 2026 only).
    let c = find("annual/2001/netto");
    assert!(c.ok && c.source == -97000.0 && c.owned == -97000.0);
    let c = find("annual/2026/uscite");
    assert!(c.ok && c.source == -60.25 && c.owned == -60.25);
    let c = find("annual/2026/n_operazioni");
    assert!(c.ok && c.source == 2.0 && c.owned == 2.0);
}

#[test]
fn preserves_source_quirks() {
    let owned = fresh_owned("quirks");
    xmoney_persistence::run_etl(&source(), &owned).expect("etl must succeed");
    let conn = owned.connect().expect("owned connection");

    // NULL transaction date (TRN 1006) survives the shape check.
    let date: Option<String> = conn
        .query_row(
            "SELECT date FROM transactions WHERE source_id = 1006",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(date, None);

    // Control-char-only budget name (BGT 2) → NULL; BGT 1 keeps dates.
    let name2: Option<String> = conn
        .query_row("SELECT name FROM budgets WHERE source_id = 2", [], |r| r.get(0))
        .unwrap();
    assert_eq!(name2, None);
    let (name1, start, end): (String, String, String) = conn
        .query_row(
            "SELECT name, start_date, end_date FROM budgets WHERE source_id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(name1, "Budget test 2026");
    assert_eq!(start, "2026-01-01");
    assert_eq!(end, "2026-12-31");

    // Foreign-currency original amount: TRN 1003 is −97000.0 ITL entered
    // as −97.0 EUR (lHcrncUser 43). Minor units at the x10000 scale.
    let (amount_minor, vat_minor, original_minor, original_currency): (
        i64,
        Option<i64>,
        Option<i64>,
        i64,
    ) = conn
        .query_row(
            "SELECT t.amount_minor, t.vat_minor, t.original_amount_minor, c.source_id \
             FROM transactions t JOIN currencies c ON c.id = t.original_currency_id \
             WHERE t.source_id = 1003",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(amount_minor, -970_000_000);
    assert_eq!(vat_minor, None);
    assert_eq!(original_minor, Some(-970_000));
    assert_eq!(original_currency, 43);
    // VAT on TRN 1000 (11.05) re-scales exactly once.
    let vat: i64 = conn
        .query_row(
            "SELECT vat_minor FROM transactions WHERE source_id = 1000",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(vat, 110_500);

    // Category hierarchy: 11 (Supermercato) is a child of 10 (Alimentari).
    let parent: i64 = conn
        .query_row(
            "SELECT p.source_id FROM categories c \
             JOIN categories p ON p.id = c.parent_id WHERE c.source_id = 11",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(parent, 10);
    // Tax flag (CAT 12 = Stipendio).
    let tax: i64 = conn
        .query_row(
            "SELECT tax FROM categories WHERE source_id = 12",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(tax, 1);

    // The issue #21 detail columns migrate from the fixture's ACCT
    // (customer reference verbatim, limit/opening balance at the
    // x10000 minor scale) and the columns without a source value
    // stay NULL — missing, never zero.
    let details: Vec<(i64, Option<String>, Option<i64>, Option<i64>)> = {
        let mut stmt = conn
            .prepare(
                "SELECT source_id, customer_ref, credit_limit_minor, opening_balance_minor \
                 FROM accounts ORDER BY source_id",
            )
            .unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    assert_eq!(
        details,
        vec![
            (1, Some("CLI-0042".to_string()), None, None),
            (2, None, Some(50_000_000), None),
            (3, None, None, Some(-900_000_000)),
            (4, None, None, None),
        ]
    );

    // Closed account (ACCT 3) stays closed; open accounts stay open.
    let closed: Vec<(i64, i64)> = {
        let mut stmt = conn
            .prepare("SELECT source_id, closed FROM accounts ORDER BY source_id")
            .unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    assert_eq!(closed, vec![(1, 0), (2, 0), (3, 1), (4, 0)]);

    // Transfer legs resolve to the right transaction source ids.
    let legs: Vec<(i64, i64)> = {
        let mut stmt = conn
            .prepare(
                "SELECT f.source_id, t.source_id FROM transfers x \
                 JOIN transactions f ON f.id = x.from_transaction_id \
                 JOIN transactions t ON t.id = x.to_transaction_id ORDER BY x.source_id",
            )
            .unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    assert_eq!(legs, vec![(1001, 1002), (1005, 1006)]);

    // Balances are never stored — computed from the ledger, matching Money.
    let balances: Vec<(i64, f64)> = {
        let mut stmt = conn
            .prepare(
                "SELECT a.source_id, COALESCE(SUM(t.amount_minor), 0) / 10000.0 \
                 FROM accounts a LEFT JOIN transactions t ON t.account_id = a.id \
                 GROUP BY a.source_id ORDER BY a.source_id",
            )
            .unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    assert_eq!(
        balances,
        vec![(1, 1439.75), (2, 125.5), (3, -97000.0), (4, 0.0)]
    );

    // Budget items: monthly 300.0 → 3_000_000 minor; occasional 50.0.
    let items: Vec<(i64, i64, i64)> = {
        let mut stmt = conn
            .prepare(
                "SELECT source_id, monthly_minor, occasional_minor \
                 FROM budget_items ORDER BY source_id",
            )
            .unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    assert_eq!(
        items,
        vec![(10, 3_000_000, 0), (11, 0, 500_000), (12, 1_000_000, 0)]
    );
}

/// Task 012: the investment families migrate with their Money quirks
/// — the watchlist flag, the bond fields, the account-less positions
/// and the EUR→ITL rate — and re-scale through `Amount`.
#[test]
fn migrates_investments() {
    let owned = fresh_owned("invest");
    xmoney_persistence::run_etl(&source(), &owned).expect("etl must succeed");

    // Securities: the watchlist flag and the bond fields land verbatim.
    let secs = owned.securities().expect("securities");
    assert_eq!(secs.len(), 5);
    let watch = secs.iter().find(|s| s.source_id == Some(202)).unwrap();
    assert!(watch.watchlist);
    let bond = secs.iter().find(|s| s.source_id == Some(201)).unwrap();
    assert!(!bond.watchlist);
    assert_eq!(bond.maturity_date.as_deref(), Some("2030-12-31"));
    assert_eq!(bond.coupon_rate, Some(3.5));
    let idx = secs.iter().find(|s| s.source_id == Some(200)).unwrap();
    assert!(!idx.watchlist);
    assert_eq!(idx.maturity_date, None);
    assert_eq!(idx.coupon_rate, Some(0.0), "dIntRate 0.0 carried verbatim");

    // Positions: quantities and the NULL account (SOQ row 4) survive.
    let positions = owned.positions().expect("positions");
    assert_eq!(positions.len(), 4);
    let pos1 = positions.iter().find(|p| p.source_id == Some(1)).unwrap();
    assert_eq!(pos1.security_id, idx.id);
    assert_eq!(pos1.account_id, Some(1));
    assert_eq!(pos1.quantity, 10.0);
    let pos4 = positions.iter().find(|p| p.source_id == Some(4)).unwrap();
    assert_eq!(pos4.account_id, None);
    assert_eq!(pos4.quantity, 3.0);

    // Price observations: 24.0 EUR re-scales to 240_000 minor units.
    let obs = owned
        .price_observations(
            &xmoney_core::PriceObservationQuery::new(None, None, None).unwrap(),
        )
        .expect("observations");
    assert_eq!(obs.len(), 5);
    let o101 = obs.iter().find(|o| o.source_id == Some(101)).unwrap();
    assert_eq!(o101.date, "2026-06-15");
    assert_eq!(o101.price.minor_units(), 240_000);

    // Investment details: TRN_INV 1004 (price 1.0 × 10, lot 1).
    let inv = owned.investment_transactions(None).expect("investment txs");
    assert_eq!(inv.len(), 1);
    assert_eq!(inv[0].source_id, Some(1004));
    assert_eq!(inv[0].price.minor_units(), 10_000);
    assert_eq!(inv[0].quantity, 10.0);
    assert_eq!(
        inv[0].commission.map(|c| c.minor_units()),
        Some(0),
        "amtCmn 0.0 carried verbatim"
    );
    assert_eq!(inv[0].lot, Some(1));

    // FX: EUR→ITL 1936.27 dated 2001-01-10, not reversed.
    let conn = owned.connect().unwrap();
    let (rate, date, reversed): (f64, String, i64) = conn
        .query_row(
            "SELECT f.rate, f.effective_date, f.reversed FROM fx_rates f \
             JOIN currencies fc ON fc.id = f.from_currency_id \
             JOIN currencies tc ON tc.id = f.to_currency_id \
             WHERE fc.source_id = 43 AND tc.source_id = 24",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(rate, 1936.27);
    assert_eq!(date, "2001-01-10");
    assert_eq!(reversed, 0);
}

#[test]
fn rerun_is_idempotent() {
    let owned = fresh_owned("idem");
    let source = source();
    let first = xmoney_persistence::run_etl(&source, &owned).expect("first run");
    let second = xmoney_persistence::run_etl(&source, &owned).expect("second run");

    assert!(first.ok && second.ok);
    assert_eq!(migrated_map(&first), migrated_map(&second));
    assert_eq!(migrated_map(&second), EXPECTED_ROWS);

    // Upsert on `source_id`: row counts do not grow.
    let conn = owned.connect().unwrap();
    for (table, expected) in EXPECTED_ROWS {
        let n: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, *expected, "{table} row count after re-run");
    }
}

/// Issue #28: group **names** re-sync from `CT` on every run, while the
/// categories' `group_id` assignments are **seed-once** — a user
/// re-assignment (or a first assignment) survives the re-run, and
/// XMoney-created groups are untouched.
#[test]
fn rerun_policy_for_category_groups() {
    use xmoney_core::owned::{CategoryInput, GroupInput};

    let owned = fresh_owned("grouppolicy");
    let source = source();
    xmoney_persistence::run_etl(&source, &owned).expect("first run");

    let group_id = |name: &str| -> i64 {
        owned
            .owned_groups()
            .unwrap()
            .into_iter()
            .find(|g| g.name == name)
            .unwrap_or_else(|| panic!("group {name} missing"))
            .id
    };
    let cat_id = |source_id: i64| -> i64 {
        owned
            .owned_categories()
            .unwrap()
            .into_iter()
            .find(|c| c.source_id == Some(source_id))
            .unwrap()
            .id
    };
    let group_of = |id: i64| -> Option<i64> {
        owned
            .owned_categories()
            .unwrap()
            .into_iter()
            .find(|c| c.id == id)
            .and_then(|c| c.group_id)
    };

    // Initial state from the fixture: Alimentari (hct 1) → Spese;
    // Viaggi (hct NULL) has no group — the «never infer» rule.
    let cat10 = cat_id(10);
    let cat15 = cat_id(15);
    assert_eq!(group_of(cat10), Some(group_id("Spese")));
    assert_eq!(group_of(cat15), None);

    // The user re-assigns cat10 to Redditi, assigns cat15 to Spese and
    // renames Spese; a hand-created group joins the picture.
    owned
        .update_category(
            cat10,
            &CategoryInput {
                name: "Alimentari".into(),
                parent_id: None,
                tax: false,
                group_id: Some(group_id("Redditi")),
            },
        )
        .expect("reassign");
    owned
        .update_category(
            cat15,
            &CategoryInput {
                name: "Viaggi".into(),
                parent_id: Some(cat_id(13)),
                tax: false,
                group_id: Some(group_id("Spese")),
            },
        )
        .expect("assign");
    owned
        .update_group(group_id("Spese"), &GroupInput { name: "Utenze".into() })
        .expect("rename");
    let handmade = owned
        .create_group(&GroupInput { name: "Fatture".into() })
        .expect("create group");

    xmoney_persistence::run_etl(&source, &owned).expect("second run");

    // Assignments are seed-once: both user decisions survive.
    assert_eq!(group_of(cat10), Some(group_id("Redditi")));
    assert_eq!(group_of(cat15), Some(group_id("Spese")));
    // The rename re-synced from the source: Spese is back, Utenze gone.
    let groups = owned.owned_groups().unwrap();
    let names: Vec<&str> = groups.iter().map(|g| g.name.as_str()).collect();
    assert!(names.contains(&"Spese"), "names: {names:?}");
    assert!(!names.contains(&"Utenze"), "names: {names:?}");
    // The XMoney-created group is untouched (source_id never conflicts).
    let still = groups
        .iter()
        .find(|g| g.id == handmade.id)
        .expect("hand-made group survives");
    assert_eq!(still.source_id, None);
    assert_eq!(still.name, "Fatture");
}

/// Issue #28: the source `CT` table is **optional** — a source without
/// it produces no groups (the sqlite_master guard), every category
/// keeps `group_id = NULL`, and the reconcile's dedicated check stays
/// green at 0/0.
#[test]
fn etl_without_a_ct_table() {
    let dir = std::env::temp_dir().join("xmone-etl-tests");
    std::fs::create_dir_all(&dir).expect("temp dir");
    // A distinct name: `fresh_owned("noct")` removes its own path
    // first, so the two files must not collide.
    let db = dir.join(format!("noctsrc-{}.sqlite", std::process::id()));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", db.display()));
    }
    std::fs::copy(fixture_path(), &db).expect("copy fixture");
    {
        let conn = rusqlite::Connection::open(&db).expect("open copy");
        conn.execute("DROP TABLE CT", []).expect("drop CT");
    }
    let source = SqliteDatabase::new(&db).expect("source must open");

    let owned = fresh_owned("noct");
    let report = xmoney_persistence::run_etl(&source, &owned).expect("etl must succeed");
    assert!(
        report.ok,
        "failing checks: {:?}",
        report.checks.iter().filter(|c| !c.ok).collect::<Vec<_>>()
    );

    assert!(owned.owned_groups().expect("groups").is_empty());
    let cats = owned.owned_categories().expect("categories");
    assert_eq!(cats.len(), 6);
    assert!(cats.iter().all(|c| c.group_id.is_none()));
    let c = report
        .checks
        .iter()
        .find(|c| c.name == "rows/category_groups")
        .expect("group check present");
    assert!(c.ok && c.source == 0.0 && c.owned == 0.0);

    // Issue #30: the classification axes are empty for the same
    // reason — and TRN's `hcls` handles (the table survives) resolve
    // NULL through the empty items table.
    assert!(owned.owned_classifications().expect("dimensions").is_empty());
    assert!(owned.owned_classification_items().expect("items").is_empty());
    let page = owned
        .owned_transactions(
            &xmoney_core::owned::OwnedTransactionQuery::new(
                None, None, None, None, None, None, None, None, None, None, None,
            )
            .expect("query"),
        )
        .expect("transactions");
    assert_eq!(page.transactions.len(), 7);
    assert!(
        page.transactions
            .iter()
            .all(|t| t.classification_1_id.is_none() && t.classification_2_id.is_none()),
        "no item exists, so no assignment can resolve"
    );
    for name in ["rows/classifications", "rows/classification_items"] {
        let c = report
            .checks
            .iter()
            .find(|c| c.name == name)
            .expect("classification check present");
        assert!(c.ok && c.source == 0.0 && c.owned == 0.0, "{name}");
    }

    let _ = std::fs::remove_file(&db);
}

/// Issue #30: dimensions come from the `CT` rows with `hct <> 0` (the
/// slot is pinned by `ctid`), items from the `CAT` rows they own, and
/// the assignments from `TRN.hcls1`/`hcls2` — every "none" shape, a
/// dangling handle and the cross-slot looseness included.
#[test]
fn migrates_classifications() {
    let owned = fresh_owned("classes");
    xmoney_persistence::run_etl(&source(), &owned).expect("etl must succeed");

    // Dimensions: ordered by slot (ctid), provenance kept, per-
    // dimension item counts.
    let dims = owned.owned_classifications().expect("dimensions");
    assert_eq!(dims.len(), 2);
    assert_eq!(dims[0].name, "Spese");
    assert_eq!(dims[0].slot, Some(1));
    assert_eq!(dims[0].source_id, Some(1));
    assert_eq!(dims[0].item_count, 4, "Alimentari/Supermercato/Tempo libero/Ristoranti");
    assert_eq!(dims[1].name, "Redditi");
    assert_eq!(dims[1].slot, Some(2));
    assert_eq!(dims[1].source_id, Some(2));
    assert_eq!(dims[1].item_count, 1, "Stipendio only");

    // Items: the five CAT rows with `hct <> 0`; Viaggi (hct NULL) is
    // NOT one. Levels are RECOMPUTED (the source nLevel measures the
    // full category tree): children of item parents sit at level 1.
    let items = owned.owned_classification_items().expect("items");
    assert_eq!(items.len(), 5);
    let item_of = |sid: i64| -> xmoney_core::owned::OwnedClassificationItem {
        items
            .iter()
            .find(|i| i.source_id == Some(sid))
            .cloned()
            .unwrap_or_else(|| panic!("item {sid} missing"))
    };
    let (alimento, supermercato) = (item_of(10), item_of(11));
    assert_eq!(alimento.level, 0);
    assert_eq!(supermercato.level, 1);
    assert_eq!(supermercato.parent_id, Some(alimento.id));
    assert_eq!(item_of(12).level, 0);
    let (tempo, ristoranti) = (item_of(13), item_of(14));
    assert_eq!(tempo.level, 0);
    assert_eq!(ristoranti.level, 1);
    assert_eq!(ristoranti.parent_id, Some(tempo.id));
    assert!(
        items.iter().all(|i| i.source_id != Some(15)),
        "Viaggi (hct NULL) is not an item"
    );

    // Assignments: every fixture shape, read through the owned
    // columns (source handles compared via joins).
    let conn = owned.connect().unwrap();
    let assigned: Vec<(i64, Option<i64>, Option<i64>)> = {
        let mut stmt = conn
            .prepare(
                "SELECT t.source_id, c1.source_id, c2.source_id FROM transactions t \
                 LEFT JOIN classification_items c1 ON c1.id = t.classification_1_id \
                 LEFT JOIN classification_items c2 ON c2.id = t.classification_2_id \
                 ORDER BY t.source_id",
            )
            .unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    assert_eq!(
        assigned,
        vec![
            // 1000: valid dim-1 handle.
            (1000, Some(10), None),
            // 1001: valid dim-2 handle.
            (1001, None, Some(12)),
            // 1002: the `-1` sentinel — none.
            (1002, None, None),
            // 1003: valid dim-1 handle (a child item).
            (1003, Some(11), None),
            // 1004: NULL + `-1` — none.
            (1004, None, None),
            // 1005: cross-slot — hcls2 names a dim-1 item; the ETL
            // never enforces the slot coupling (ADR-035).
            (1005, None, Some(14)),
            // 1006: dangling handle (15 = Viaggi, not an item) — NULL.
            (1006, None, None),
        ]
    );

    // The register filters by the new columns.
    let page = owned
        .owned_transactions(
            &xmoney_core::owned::OwnedTransactionQuery::new(
                None, None, None, Some(alimento.id), None, None, None, None, None, None, None,
            )
            .expect("query"),
        )
        .expect("filtered register");
    assert_eq!(page.total, 1);
    assert_eq!(page.transactions[0].source_id, Some(1000));
}

/// Issue #30: a source whose CT lacks the newer `ctid` column falls
/// back to the 1-based rank among the dimension rows (ordered by
/// `hct`) — the slots stay 1/2 and the assignments keep resolving.
#[test]
fn etl_classifications_without_ctid() {
    let dir = std::env::temp_dir().join("xmone-etl-tests");
    std::fs::create_dir_all(&dir).expect("temp dir");
    let db = dir.join(format!("noctidsrc-{}.sqlite", std::process::id()));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", db.display()));
    }
    std::fs::copy(fixture_path(), &db).expect("copy fixture");
    {
        let conn = rusqlite::Connection::open(&db).expect("open copy");
        conn.execute_batch(
            "CREATE TABLE CT_old (hct INTEGER PRIMARY KEY, szFull TEXT); \
             INSERT INTO CT_old SELECT hct, szFull FROM CT; \
             DROP TABLE CT; \
             ALTER TABLE CT_old RENAME TO CT;",
        )
        .expect("rebuild CT without ctid");
    }
    let source = SqliteDatabase::new(&db).expect("source must open");

    let owned = fresh_owned("noctid");
    let report = xmoney_persistence::run_etl(&source, &owned).expect("etl must succeed");
    assert!(
        report.ok,
        "failing checks: {:?}",
        report.checks.iter().filter(|c| !c.ok).collect::<Vec<_>>()
    );

    let dims = owned.owned_classifications().expect("dimensions");
    assert_eq!(dims.len(), 2);
    assert_eq!(dims[0].name, "Spese");
    assert_eq!(dims[0].slot, Some(1), "rank fallback: hct 1 is first");
    assert_eq!(dims[1].name, "Redditi");
    assert_eq!(dims[1].slot, Some(2));
    assert_eq!(owned.owned_classification_items().expect("items").len(), 5);

    let conn = owned.connect().unwrap();
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM transactions \
             WHERE classification_1_id IS NOT NULL OR classification_2_id IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 4, "1000/1001/1003/1005 keep their assignments");

    let _ = std::fs::remove_file(&db);
}

/// Issue #30: dimension and item **names re-sync** from the source on
/// every run, while the transactions' assignments are **seed-once**
/// (the ADR-018 family) and XMoney-created dimensions/items survive
/// untouched.
#[test]
fn rerun_policy_for_classifications() {
    use xmoney_core::owned::{ClassificationInput, ClassificationItemInput, TransactionInput};

    let owned = fresh_owned("classpolicy");
    let source = source();
    xmoney_persistence::run_etl(&source, &owned).expect("first run");

    // The user renames a dimension and an item, reassigns txn 1002
    // (the source says "none") and hand-creates a dimension + item.
    let dims = owned.owned_classifications().expect("dimensions");
    let spese = dims.iter().find(|d| d.name == "Spese").expect("Spese");
    owned
        .update_classification(spese.id, &ClassificationInput { name: "Utenze".into() })
        .expect("rename dimension");
    let items = owned.owned_classification_items().expect("items");
    let alimento = items.iter().find(|i| i.source_id == Some(10)).expect("item 10");
    owned
        .update_classification_item(
            alimento.id,
            &ClassificationItemInput {
                name: "Dispensa".into(),
                classification_id: alimento.classification_id,
                parent_id: None,
            },
        )
        .expect("rename item");
    let handmade = owned
        .create_classification(&ClassificationInput { name: "Fatture".into() })
        .expect("create dimension");
    owned
        .create_classification_item(&ClassificationItemInput {
            name: "Luce".into(),
            classification_id: handmade.id,
            parent_id: None,
        })
        .expect("create item");
    let txn1002 = {
        let page = owned
            .owned_transactions(
                &xmoney_core::owned::OwnedTransactionQuery::new(
                    None, None, None, None, None, None, None, None, None, None, None,
                )
                .expect("query"),
            )
            .expect("register");
        page.transactions
            .into_iter()
            .find(|t| t.source_id == Some(1002))
            .expect("txn 1002")
    };
    owned
        .update_transaction(
            txn1002.id,
            &TransactionInput {
                account_id: txn1002.account_id,
                category_id: txn1002.category_id,
                payee_id: txn1002.payee_id,
                date: txn1002.date.clone(),
                amount: txn1002.amount,
                memo: txn1002.memo.clone(),
                classification_1_id: Some(alimento.id),
                classification_2_id: txn1002.classification_2_id,
            },
        )
        .expect("reassign");

    let second = xmoney_persistence::run_etl(&source, &owned).expect("second run");
    assert!(second.ok, "reconcile verdict after re-run");

    // Names re-synced from the source: Spese is back, Utenze gone;
    // the item rename is overwritten too.
    let names = owned.owned_classifications().expect("dimensions");
    let dim_names: Vec<&str> = names.iter().map(|d| d.name.as_str()).collect();
    assert!(dim_names.contains(&"Spese"), "{dim_names:?}");
    assert!(!dim_names.contains(&"Utenze"), "{dim_names:?}");
    let items = owned.owned_classification_items().expect("items");
    let item_names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
    assert!(item_names.contains(&"Alimentari"), "{item_names:?}");
    assert!(!item_names.contains(&"Dispensa"), "{item_names:?}");

    // The assignment is seed-once: the user's decision survives.
    let again = owned
        .owned_transactions(
            &xmoney_core::owned::OwnedTransactionQuery::new(
                None, None, None, None, None, None, None, None, None, None, None,
            )
            .expect("query"),
        )
        .expect("register");
    let txn = again
        .transactions
        .into_iter()
        .find(|t| t.source_id == Some(1002))
        .expect("txn 1002 still there");
    assert_eq!(txn.classification_1_id, Some(alimento.id), "seed-once");

    // The hand-made dimension and item are untouched (their source_id
    // never conflicts).
    let still = names.iter().find(|d| d.id == handmade.id).expect("hand-made dimension");
    assert_eq!(still.source_id, None);
    assert_eq!(still.name, "Fatture");
    let still_item = items
        .iter()
        .find(|i| i.name == "Luce")
        .expect("hand-made item");
    assert_eq!(still_item.source_id, None);
    assert_eq!(still_item.classification_id, handmade.id);
}

/// Task 006: the ETL seeds `account_kind` from the degenerate `ACCT.at`
/// enum and `institution` from `FI.szFull` (via `ACCT.hfi`).
#[test]
fn seeds_account_kind_and_institution() {
    use xmoney_core::owned::AccountKind;

    let owned = fresh_owned("kind");
    xmoney_persistence::run_etl(&source(), &owned).expect("etl must succeed");
    let accounts = owned.accounts().expect("accounts");
    let by = |sid: i64| {
        accounts
            .iter()
            .find(|a| a.source_id == Some(sid))
            .unwrap_or_else(|| panic!("account {sid} missing"))
    };

    assert_eq!(by(1).account_kind, AccountKind::Bank);
    assert_eq!(by(1).institution.as_deref(), Some("Banca di Test"));
    assert_eq!(by(2).account_kind, AccountKind::Cash);
    assert_eq!(by(2).institution, None, "hfi NULL → no institution");
    assert_eq!(by(3).account_kind, AccountKind::Investment);
    assert_eq!(by(3).institution.as_deref(), Some("Cassa Test"));
    assert_eq!(by(4).account_kind, AccountKind::Other, "at = 63 fallback");
    assert_eq!(by(4).institution, None, "dangling hfi → no institution");
    assert!(by(3).closed, "seeded close from fClosed");
}

/// Task 006 conflict policy (ADR-016): source-derived fields re-sync on
/// re-run; `closed` is monotonic; XMoney-created rows are never touched.
#[test]
fn rerun_policy_for_user_edits() {
    use xmoney_core::owned::{AccountInput, AccountKind};

    let owned = fresh_owned("policy");
    let source = source();
    xmoney_persistence::run_etl(&source, &owned).expect("first run");

    let id_of = |sid: i64| {
        owned
            .accounts()
            .unwrap()
            .into_iter()
            .find(|a| a.source_id == Some(sid))
            .map(|a| a.id)
            .unwrap()
    };

    // User edits a migrated account, reopens the closed one, creates one.
    owned
        .update_account(
            id_of(1),
            &AccountInput {
                name: "Mio conto".into(),
                currency_id: None,
                account_kind: AccountKind::Credit,
                institution: None,
                icon_id: None,
                icon_color: None,
            },
        )
        .expect("update");
    owned.set_account_closed(id_of(3), false).expect("reopen");
    let created = owned
        .create_account(&AccountInput {
            name: "Conto creato a mano".into(),
            currency_id: None,
            account_kind: AccountKind::Cash,
            institution: Some("Fai-da-te".into()),
            icon_id: Some("entity:payee".into()),
            icon_color: None,
        })
        .expect("create");

    xmoney_persistence::run_etl(&source, &owned).expect("second run");
    let accounts = owned.accounts().expect("accounts");

    // Source-derived fields re-synced (the documented overwrite rule).
    let acct1 = accounts.iter().find(|a| a.source_id == Some(1)).unwrap();
    assert_eq!(acct1.name, "Test corrente");
    assert_eq!(acct1.account_kind, AccountKind::Bank);
    assert_eq!(acct1.institution.as_deref(), Some("Banca di Test"));

    // Monotonic close: the user's reopen is undone while the source
    // still says closed (MAX(closed, excluded.closed)).
    let acct3 = accounts.iter().find(|a| a.source_id == Some(3)).unwrap();
    assert!(acct3.closed);

    // The issue #21 detail columns re-sync wholesale (family policy —
    // the same overwrite rule as name/institution), while the
    // XMoney-created row keeps its NULLs (no source values).
    assert_eq!(acct1.customer_ref.as_deref(), Some("CLI-0042"));
    assert_eq!(
        acct3.opening_balance.map(|v| v.to_currency_units()),
        Some(-90000.0)
    );

    // The XMoney-created row is untouched and still there.
    let still = accounts.iter().find(|a| a.id == created.id).unwrap();
    assert_eq!(still.source_id, None);
    assert_eq!(still.name, "Conto creato a mano");
    assert_eq!(still.account_kind, AccountKind::Cash);
    assert_eq!(still.institution.as_deref(), Some("Fai-da-te"));
    assert_eq!(still.customer_ref, None);
    assert_eq!(still.credit_limit, None);
    assert_eq!(still.opening_balance, None);
    assert_eq!(accounts.len(), 5);
}

/// Issue #38: user-created securities (`source_id IS NULL`) survive ETL
/// re-runs untouched while the source securities still re-sync; the
/// reconcile's `rows/securities` range filter skips NULL rows.
#[test]
fn rerun_policy_for_user_securities() {
    use xmoney_core::owned::SecurityInput;

    let owned = fresh_owned("policy-sec");
    let source = source();
    xmoney_persistence::run_etl(&source, &owned).expect("first run");

    let created = owned
        .create_security(&SecurityInput {
            name: "  Titolo fatto a mano  ".into(),
            symbol: Some("TFM".into()),
            // 43 = the EUR source handle; `create_security` resolves
            // owned id OR handle (handle wins ties).
            currency_id: Some(43),
            watchlist: true,
            maturity_date: Some("2031-06-30".into()),
            coupon_rate: Some(2.5),
        })
        .expect("create");
    assert_eq!(created.name, "Titolo fatto a mano", "name trimmed");
    assert_eq!(created.source_id, None);

    let second = xmoney_persistence::run_etl(&source, &owned).expect("second run");
    assert!(second.ok, "reconcile verdict after re-run");

    let secs = owned.securities().expect("securities");
    // Source securities re-synced (5 fixture rows), the user row appended.
    let n_user = secs.iter().filter(|s| s.source_id.is_none()).count();
    assert_eq!(n_user, 1, "exactly one user-created security");
    let still = secs.iter().find(|s| s.id == created.id).unwrap();
    assert_eq!(still.name, "Titolo fatto a mano");
    assert_eq!(still.symbol.as_deref(), Some("TFM"));
    assert!(still.watchlist);
    assert_eq!(still.maturity_date.as_deref(), Some("2031-06-30"));
    assert_eq!(still.coupon_rate, Some(2.5));
    assert_eq!(secs.len(), 6);
}
/// Task 008 (ADR-019): the ETL seeds `payees.hidden` from `PAY.fHidden`
/// — monotonic like `closed` (a re-run never un-hides) — and migrates
/// the SIC → category mapping (every fixture `hcat` resolves).
#[test]
fn migrates_payee_hidden_and_sic_mappings() {
    use xmoney_core::owned::PayeeInput;

    let owned = fresh_owned("hidden");
    let source = source();
    xmoney_persistence::run_etl(&source, &owned).expect("first run");

    let payees = owned.owned_payees().expect("payees");
    let by = |sid: i64| {
        payees
            .iter()
            .find(|p| p.source_id == Some(sid))
            .cloned()
            .unwrap_or_else(|| panic!("payee {sid} missing"))
    };
    assert!(!by(100).hidden, "fHidden = 0 stays visible");
    assert!(by(101).hidden, "fHidden = 1 is seeded");

    // Monotonic policy: a user un-hide is re-hidden by a re-run.
    let target = by(101);
    owned
        .update_payee(
            target.id,
            &PayeeInput {
                name: target.name.clone(),
                hidden: false,
            },
        )
        .expect("un-hide");
    xmoney_persistence::run_etl(&source, &owned).expect("second run");
    let again = owned
        .owned_payees()
        .expect("payees")
        .into_iter()
        .find(|p| p.source_id == Some(101))
        .expect("payee 101 still there");
    assert!(again.hidden, "MAX(hidden, excluded.hidden) re-hides");

    // SIC mappings: ordered by code, categories resolved by name.
    let mappings = owned.sic_mappings().expect("sic");
    let pairs: Vec<(i64, String)> = mappings
        .iter()
        .map(|m| (m.sic, m.category_name.clone()))
        .collect();
    assert_eq!(
        pairs,
        vec![
            (5411, "Alimentari".to_string()),
            (5812, "Supermercato".to_string()),
            (6012, "Stipendio".to_string()),
        ]
    );
}

/// Issue #1 (ADR-027): two imports whose handles overlap live in
/// separate lineage namespaces — the second run's rows never replace
/// the first's, each run reconciles **its own** namespace (balances
/// rebase by `-lo`, the row counts range-filter), and a re-run of
/// offset 0 still converges. The source is the built golden export:
/// the same 19 tables / 56 rows an uploaded `.mny` produces.
#[test]
fn lineages_coexist_and_reconcile_their_own_namespace() {
    let owned = fresh_owned("lineage");
    let source = built_source("lineage");

    // 1. First import at offset 0 (the legacy namespace).
    let first =
        xmoney_persistence::run_etl_with_offset(&source, &owned, 0).expect("etl at offset 0");
    assert!(
        first.ok,
        "failing checks: {:?}",
        first.checks.iter().filter(|c| !c.ok).collect::<Vec<_>>()
    );
    assert_eq!(migrated_map(&first), EXPECTED_ROWS);

    // 2. Record the lineage (index 1) and run the same file again in
    //    its namespace — an identical-overlap "second file".
    let counts: BTreeMap<String, i64> = first
        .migrated
        .iter()
        .map(|m| (m.table.clone(), m.rows))
        .collect();
    let lineage = owned
        .record_lineage(
            "money_test.mny",
            "golden-fingerprint",
            Some("money_test.mny"),
            "/jobs/1/source.sqlite",
            &counts,
        )
        .expect("record lineage");
    assert_eq!(lineage.lineage_index, 1);

    let second = xmoney_persistence::run_etl_with_offset(&source, &owned, lineage.lineage_index)
        .expect("etl at lineage 1");
    assert!(
        second.ok,
        "failing checks: {:?}",
        second.checks.iter().filter(|c| !c.ok).collect::<Vec<_>>()
    );
    assert_eq!(migrated_map(&second), EXPECTED_ROWS);

    // 3. Both namespaces coexist: 14 transactions, none replacing the
    //    other, and namespace 1's ids are the handles + STEP.
    let conn = owned.connect().unwrap();
    let n: i64 = conn
        .query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 14, "both namespaces keep their rows");
    let mut stmt = conn
        .prepare(
            "SELECT source_id FROM transactions WHERE source_id >= ?1 ORDER BY source_id",
        )
        .unwrap();
    let rows = stmt
        .query_map([xmoney_core::etl::LINEAGE_STEP], |r| r.get::<_, i64>(0))
        .unwrap();
    let ns1: Vec<i64> = rows.map(|r| r.unwrap()).collect();
    assert_eq!(
        ns1,
        (1000..=1006)
            .map(|h| h + xmoney_core::etl::LINEAGE_STEP)
            .collect::<Vec<_>>()
    );

    // 4. Transfer pairs resolve inside their own namespace.
    let legs: Vec<(i64, i64, i64)> = {
        let mut stmt = conn
            .prepare(
                "SELECT x.source_id, f.source_id, t.source_id FROM transfers x \
                 JOIN transactions f ON f.id = x.from_transaction_id \
                 JOIN transactions t ON t.id = x.to_transaction_id \
                 ORDER BY x.source_id",
            )
            .unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    let step = xmoney_core::etl::LINEAGE_STEP;
    assert_eq!(legs.len(), 4);
    for (x, from, to) in &legs {
        let lo = if *x < step { 0 } else { step };
        let hi = lo + step;
        assert!(
            lo <= *from && *from < hi && lo <= *to && *to < hi,
            "leg {from}->{to} outside the namespace of {x}"
        );
    }
    assert!(legs.contains(&(1001, 1001, 1002)));
    assert!(legs.contains(&(1005, 1005, 1006)));
    assert!(legs.contains(&(1001 + step, 1001 + step, 1002 + step)));
    assert!(legs.contains(&(1005 + step, 1005 + step, 1006 + step)));

    // 5. Re-running offset 0 still converges (idempotence per
    //    namespace) and the other namespace is untouched.
    let third =
        xmoney_persistence::run_etl_with_offset(&source, &owned, 0).expect("re-run offset 0");
    assert!(third.ok);
    assert_eq!(migrated_map(&third), EXPECTED_ROWS);
    let n: i64 = conn
        .query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 14, "the re-run replaced, never duplicated");
}

/// Issue #35: `TRN.htrnSrc` is the authoritative schedule identity —
/// a **paired** scheduled row is a rule of its own (two independent
/// obligations sharing account/category/payee/frequency keep distinct
/// identities even on the same due date with varying amounts), while
/// NULL/dangling links fall back to the family heuristic. The re-run
/// preserves recorded, skipped and manually adjusted occurrences
/// without duplicating transactions.
#[test]
fn paired_identities_and_the_family_fallback() {
    let dir = std::env::temp_dir().join("xmone-etl-tests");
    std::fs::create_dir_all(&dir).expect("temp dir");
    let db = dir.join(format!("pairsrc-{}.sqlite", std::process::id()));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", db.display()));
    }
    std::fs::copy(fixture_path(), &db).expect("copy fixture");
    {
        let conn = rusqlite::Connection::open(&db).expect("open copy");
        // The link column the real export carries (the fixture's does
        // not): NULL everywhere until the mutation below.
        conn.execute("ALTER TABLE TRN ADD COLUMN htrnSrc INTEGER", [])
            .expect("add htrnSrc");
        // 1001 (stipendio test, 1500.00, 2026-02-01, frq 3) pairs
        // with copy 1009; 1007 — a SECOND scheduled row in the same
        // family, SAME due date, different amount — pairs with 1008.
        // 1004 (frq 5) stays unpaired → the family fallback.
        conn.execute("UPDATE TRN SET htrnSrc = 1009 WHERE htrn = 1001", [])
            .expect("pair 1001");
        conn.execute(
            "INSERT INTO TRN (htrn, hacct, hcat, hpay, dt, amt, mMemo, frq, htrnSrc) \
             VALUES (1007, 1, 12, 101, '2026-02-01', 200.00, 'second deposit', 3, 1008)",
            [],
        )
        .expect("insert paired 1007");
        conn.execute(
            "INSERT INTO TRN (htrn, hacct, hcat, hpay, dt, amt, mMemo, frq, htrnSrc) \
             VALUES (1008, 1, 12, 101, '2026-02-01', 200.00, 'second deposit', -1, 1007)",
            [],
        )
        .expect("insert copy 1008");
        conn.execute(
            "INSERT INTO TRN (htrn, hacct, hcat, hpay, dt, amt, mMemo, frq, htrnSrc) \
             VALUES (1009, 1, 12, 101, '2026-02-01', 1500.00, 'stipendio test', -1, 1001)",
            [],
        )
        .expect("insert copy 1009");
    }
    let source = SqliteDatabase::new(&db).expect("source must open");
    let owned = fresh_owned("pair");
    let report = xmoney_persistence::run_etl(&source, &owned).expect("etl must succeed");
    assert!(
        report.ok,
        "failing checks: {:?}",
        report.checks.iter().filter(|c| !c.ok).collect::<Vec<_>>()
    );

    let recs = owned.recurrences().expect("recurrences");
    assert_eq!(recs.len(), 3, "paired rows + one fallback family");
    let mut by_src: BTreeMap<i64, &xmoney_core::owned::OwnedRecurrence> = BTreeMap::new();
    for r in &recs {
        by_src.insert(r.source_id.expect("ETL rules carry provenance"), r);
    }
    // Distinct identities: 1001 and 1007 are rules of their own — the
    // same-day varying-amount scenario keeps both amounts and memos.
    let stip = by_src.get(&1001).expect("1001 is its own rule");
    let second = by_src.get(&1007).expect("1007 is its own rule");
    assert_eq!(stip.frequency, xmoney_core::owned::RecurrenceFrequency::Monthly);
    assert_eq!(second.frequency, xmoney_core::owned::RecurrenceFrequency::Monthly);
    assert_ne!(stip.amount, second.amount, "distinct identities keep amounts");
    assert_eq!(stip.memo.as_deref(), Some("stipendio test"));
    assert_eq!(second.memo.as_deref(), Some("second deposit"));
    assert_eq!(stip.start_date, "2026-02-01");
    assert_eq!(second.start_date, "2026-02-01");
    // The unpaired row keeps the family fallback (1004, yearly).
    let fallback = by_src.get(&1004).expect("1004 anchors its family");
    assert_eq!(
        fallback.frequency,
        xmoney_core::owned::RecurrenceFrequency::Yearly
    );
    assert_eq!(fallback.start_date, "2026-04-20");

    // Materialise the grid, then make the three user decisions:
    // record 1001's first occurrence, skip 1007's, move 1004's.
    let query = || {
        xmoney_core::owned::OccurrenceQuery::new(None, None, None).expect("query")
    };
    let occ = owned.occurrences(&query()).expect("occurrences");
    let o1 = occ
        .iter()
        .find(|o| o.recurrence_id == stip.id)
        .expect("1001 materialises occurrences");
    let o2 = occ
        .iter()
        .find(|o| o.recurrence_id == second.id)
        .expect("1007 materialises occurrences");
    let o3 = occ
        .iter()
        .find(|o| o.recurrence_id == fallback.id)
        .expect("1004 materialises occurrences");
    let txn = owned.record_occurrence(o1.id).expect("record");
    owned
        .update_occurrence(
            o2.id,
            &xmoney_core::owned::OccurrenceInput {
                due_date: None,
                status: Some(xmoney_core::owned::OccurrenceStatus::Skipped),
                ..Default::default()
            },
        )
        .expect("skip");
    // A manual adjustment: the same month, day 15 — no clash with the
    // grid's own dates (day 20 for a yearly rule anchored on the 20th).
    let moved = format!("{}-15", &o3.due_date[..7]);
    owned
        .update_occurrence(
            o3.id,
            &xmoney_core::owned::OccurrenceInput {
                due_date: Some(moved.clone()),
                status: None,
                ..Default::default()
            },
        )
        .expect("move");

    // Re-import: rules converge, the three decisions survive, the
    // moved date is not resurrected, no duplicate transaction.
    let report2 = xmoney_persistence::run_etl(&source, &owned).expect("second run");
    assert!(
        report2.ok,
        "failing checks: {:?}",
        report2.checks.iter().filter(|c| !c.ok).collect::<Vec<_>>()
    );
    let recs2 = owned.recurrences().expect("recurrences");
    assert_eq!(recs2.len(), 3, "the re-run converged, never duplicated");
    let occ2 = owned.occurrences(&query()).expect("occurrences");
    let r1 = occ2.iter().find(|o| o.id == o1.id).expect("recorded survives");
    assert_eq!(
        r1.status,
        xmoney_core::owned::OccurrenceStatus::Recorded
    );
    assert_eq!(r1.transaction_id, Some(txn.id), "the same transaction");
    let recorded: Vec<_> = occ2
        .iter()
        .filter(|o| o.status == xmoney_core::owned::OccurrenceStatus::Recorded)
        .collect();
    assert_eq!(recorded.len(), 1, "no duplicate transaction");
    let r2 = occ2.iter().find(|o| o.id == o2.id).expect("skipped survives");
    assert_eq!(
        r2.status,
        xmoney_core::owned::OccurrenceStatus::Skipped
    );
    let r3 = occ2.iter().find(|o| o.id == o3.id).expect("moved survives");
    assert_eq!(r3.due_date, moved);
    assert!(
        !occ2
            .iter()
            .any(|o| o.recurrence_id == fallback.id && o.due_date == o3.due_date),
        "the original date was not resurrected"
    );

    let _ = std::fs::remove_file(&db);
}

/// Issue #35: the column alone changes nothing — a source that
/// carries `htrnSrc` but no pairing falls back to the family
/// heuristic exactly as a source without the column (the fixture's
/// own behaviour), and the reconcile mirrors it.
#[test]
fn pairing_column_without_pairs_falls_back() {
    let dir = std::env::temp_dir().join("xmone-etl-tests");
    std::fs::create_dir_all(&dir).expect("temp dir");
    let db = dir.join(format!("nullsrc-{}.sqlite", std::process::id()));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", db.display()));
    }
    std::fs::copy(fixture_path(), &db).expect("copy fixture");
    {
        let conn = rusqlite::Connection::open(&db).expect("open copy");
        conn.execute("ALTER TABLE TRN ADD COLUMN htrnSrc INTEGER", [])
            .expect("add htrnSrc");
    }
    let source = SqliteDatabase::new(&db).expect("source must open");
    let owned = fresh_owned("nullpair");
    let report = xmoney_persistence::run_etl(&source, &owned).expect("etl must succeed");
    assert!(
        report.ok,
        "failing checks: {:?}",
        report.checks.iter().filter(|c| !c.ok).collect::<Vec<_>>()
    );

    let recs = owned.recurrences().expect("recurrences");
    let mut ids: Vec<i64> = recs.iter().filter_map(|r| r.source_id).collect();
    ids.sort();
    assert_eq!(ids, vec![1001, 1004], "the two family anchors");
    let c = report
        .checks
        .iter()
        .find(|c| c.name == "rows/recurrences")
        .expect("recurrence check present");
    assert!(c.ok && c.source == 2.0 && c.owned == 2.0);

    let _ = std::fs::remove_file(&db);
}
