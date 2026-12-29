//! Integration tests for the SQLite persistence layer, run against the
//! synthetic fixture `tests/fixtures/money_test.sqlite` (no personal data).

use std::path::PathBuf;

use rusqlite::{Connection, OpenFlags};
use xmoney_core::repository::{
    DatabaseIntrospection, DomainAccess, PageQuery, RecordAccess, RecordQuery, TransactionQuery,
};
use xmoney_core::Error;
use xmoney_persistence::SqliteDatabase;

/// Locates `tests/fixtures/money_test.sqlite` by walking up from this
/// crate's manifest directory, so the tests work regardless of how the
/// repository is mounted into the container.
fn fixture_path() -> PathBuf {
    let mut dir = Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")));
    while let Some(d) = dir {
        let candidate = d.join("tests/fixtures/money_test.sqlite");
        if candidate.exists() {
            return candidate;
        }
        dir = d.parent().map(|p| p.to_path_buf());
    }
    panic!("money_test.sqlite fixture not found above {}", env!("CARGO_MANIFEST_DIR"))
}

fn db() -> SqliteDatabase {
    SqliteDatabase::new(fixture_path()).expect("fixture database must open")
}

#[test]
fn opens_and_validates_sqlite_file() {
    let db = db();
    assert!(fixture_path().exists());
    assert_eq!(db.path(), fixture_path());
}

#[test]
fn missing_file_is_database_not_found() {
    let err = SqliteDatabase::new("/nonexistent/money.sqlite").unwrap_err();
    assert!(matches!(err, Error::DatabaseNotFound(_)), "got {err:?}");
}

#[test]
fn not_a_sqlite_file_is_database_error() {
    let dir = std::env::temp_dir().join("money_not_sqlite.sqlite");
    std::fs::write(&dir, b"this is not a sqlite file").unwrap();
    let err = SqliteDatabase::new(&dir).unwrap_err();
    assert!(matches!(err, Error::Database(_)), "got {err:?}");
    let _ = std::fs::remove_file(&dir);
}

#[test]
fn connection_is_read_only() {
    // Direct rusqlite probe: writes must fail on a read-only connection.
    let conn = Connection::open_with_flags(fixture_path(), OpenFlags::SQLITE_OPEN_READ_ONLY)
        .expect("open ro");
    let write = conn.execute_batch("CREATE TABLE should_fail (a INTEGER)");
    assert!(write.is_err(), "write should fail on read-only connection");
    let insert = conn.execute("INSERT INTO PAY (hpay, szFull) VALUES (999, 'x')", []);
    assert!(insert.is_err(), "insert should fail on read-only connection");
    // And the fixture is untouched:
    let n: i64 = conn
        .query_row("SELECT COUNT(*) FROM PAY", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 2);

    // The service-level health check agrees.
    let health = db().health().unwrap();
    assert_eq!(health.status, "ok");
    assert!(health.checks.iter().all(|c| c.ok));
}

#[test]
fn database_info_reports_counts_and_integrity() {
    let info = db().database_info().unwrap();
    assert_eq!(info.integrity, "ok");
    assert!(info.read_only);
    assert!(info.table_count >= 9);
    assert!(info.view_count >= 1);
    assert!(info.total_records > 0);
    assert!(info.size_bytes > 0);
    assert!(info.sqlite_version.len() >= 5);
}

#[test]
fn tables_lists_everything_with_counts() {
    let tables = db().tables().unwrap();
    let trn = tables.iter().find(|t| t.name == "TRN").unwrap();
    assert_eq!(trn.kind, "table");
    assert_eq!(trn.row_count, Some(7));
    let view = tables.iter().find(|t| t.name == "v_TRN").unwrap();
    assert_eq!(view.kind, "view");
    assert_eq!(view.row_count, None);
    // Awkward identifiers survive:
    assert!(tables.iter().any(|t| t.name == "Odd\"Name"));
    assert!(tables.iter().any(|t| t.name == "Report Custom Pool"));
}

#[test]
fn table_schema_reports_columns_pk_and_indexes() {
    let schema = db().table_schema("TRN").unwrap();
    assert_eq!(schema.primary_key, vec!["htrn".to_string()]);
    let htrn = schema.columns.iter().find(|c| c.name == "htrn").unwrap();
    assert!(htrn.is_primary_key);
    assert_eq!(htrn.primary_key_position, Some(1));
    let names: Vec<&str> = schema.indexes.iter().map(|i| i.name.as_deref().unwrap()).collect();
    assert!(names.contains(&"idx_TRN_hacct"));
    assert!(names.contains(&"idx_TRN_dt"));

    // Unknown table:
    assert!(matches!(
        db().table_schema("NOPE"),
        Err(Error::TableNotFound(_))
    ));
    // Views are introspectable too:
    let v = db().table_schema("v_TRN").unwrap();
    assert_eq!(v.kind, "view");
    assert!(v.columns.iter().any(|c| c.name == "conto"));
}

#[test]
fn relationships_are_inferred_and_classified() {
    let rels = db().relationships().unwrap();
    let find = |ft: &str, fc: &str| {
        rels.iter()
            .find(|r| r.from_table == ft && r.from_column == fc)
            .cloned()
    };

    let hacct = find("TRN", "hacct").expect("TRN.hacct relationship");
    assert_eq!(hacct.to_table, "ACCT");
    assert_eq!(hacct.kind, xmoney_core::models::RelationshipKind::Verified);

    let hpay = find("TRN", "hpay").expect("TRN.hpay relationship");
    assert_eq!(hpay.to_table, "PAY");

    let from = find("TRN_XFER", "htrnFrom").expect("TRN_XFER.htrnFrom relationship");
    assert_eq!(from.to_table, "TRN");
    assert_eq!(from.to_column, "htrn");

    // Hierarchy self-reference (not a PK self-match):
    let parent = find("CAT", "hcatParent").expect("CAT.hcatParent relationship");
    assert_eq!(parent.to_table, "CAT");
    assert!(parent.note.is_some());

    // Trivial PK self-matches are skipped:
    assert!(find("ACCT", "hacct").is_none());
    assert!(find("TRN", "htrn").is_none());
}

#[test]
fn records_pagination_and_totals() {
    let db = db();
    let q = RecordQuery::new(None, false, Some(3), Some(0)).unwrap();
    let page = db.records("TRN", &q).unwrap();
    assert_eq!(page.total, 7);
    assert_eq!(page.records.len(), 3);
    assert_eq!(page.limit, 3);
    assert_eq!(page.offset, 0);

    let q2 = RecordQuery::new(None, false, Some(3), Some(5)).unwrap();
    let page2 = db.records("TRN", &q2).unwrap();
    assert_eq!(page2.records.len(), 2); // 7 - 5
    // Columns are present and ordered:
    assert_eq!(page.columns.first().unwrap(), "htrn");
}

#[test]
fn records_ordering_puts_nulls_last() {
    let db = db();
    // htrn 1006 has dt = NULL.
    let q = RecordQuery::new(Some("dt".into()), false, None, None).unwrap();
    let page = db.records("TRN", &q).unwrap();
    let dates: Vec<Option<String>> = page
        .records
        .iter()
        .map(|r| r.get("dt").and_then(|v| v.as_str()).map(str::to_string))
        .collect();
    assert_eq!(dates.last().unwrap().as_deref(), None);
    assert!(dates[..dates.len() - 1].iter().all(|d| d.is_some()));

    let qd = RecordQuery::new(Some("dt".into()), true, Some(2), None).unwrap();
    let page_d = db.records("TRN", &qd).unwrap();
    assert_eq!(page_d.records.len(), 2);
    assert!(page_d.order_descending);
    // Descending: the two largest non-null dates come first.
    let first = page_d.records[0].get("dt").and_then(|v| v.as_str()).unwrap();
    assert!(first >= "2026-04-20");
}

#[test]
fn records_map_sqlite_types_to_json() {
    let db = db();
    let q = RecordQuery::new(Some("htrn".into()), false, Some(1), None).unwrap();
    let page = db.records("TRN", &q).unwrap();
    let rec = &page.records[0];
    // NULL stays null:
    assert!(rec.get("hsec").unwrap().is_null());
    // Numbers:
    assert!(rec.get("amt").unwrap().is_number());
    // Strings:
    assert!(rec.get("dt").unwrap().is_string() || rec.get("dt").unwrap().is_null());

    // Blob -> {"$blob_hex": "..."}:
    let q2 = RecordQuery::new(None, false, Some(10), None).unwrap();
    let odd = db.records("Odd\"Name", &q2).unwrap();
    let blob = odd.records[0].get("mData").unwrap();
    assert_eq!(blob.get("$blob_hex").and_then(|v| v.as_str()), Some("deadbeef"));
    // Injection bait stays a plain string:
    assert_eq!(
        odd.records[0].get("val").and_then(|v| v.as_str()),
        Some("\"; DROP TABLE ACCT; --")
    );
}

#[test]
fn records_on_views_work() {
    let db = db();
    let q = RecordQuery::new(Some("anno".into()), false, Some(3), None).unwrap();
    let page = db.records("v_TRN", &q).unwrap();
    assert_eq!(page.total, 7);
    assert!(page.records.iter().all(|r| r.get("htrn").is_some()));
}

#[test]
fn wal_state_reports_sidecar_files() {
    let wal = db().wal_state();
    assert!(!wal.wal);
    assert!(!wal.shm);
}

// ---------------------------------------------------------------------------
// Domain layer (Task 002)
// ---------------------------------------------------------------------------

#[test]
fn domain_accounts_have_computed_balances() {
    let db = db();
    let accounts = db.accounts().unwrap();
    assert_eq!(accounts.len(), 4);

    let a1 = accounts.iter().find(|a| a.id.0 == 1).unwrap();
    assert_eq!(a1.name, "Test corrente");
    assert!(!a1.closed);
    assert_eq!(a1.currency.map(|c| c.0), Some(43));
    // Balance = SUM(TRN.amt) over the account: -50.25 + 1500.00 - 10.00 + 0.00
    // = 1439.75 (exact minor units, never XACCT.amtBalance).
    assert_eq!(a1.balance.minor_units(), 14_397_500);

    let a3 = accounts.iter().find(|a| a.id.0 == 3).unwrap();
    assert!(a3.closed);
    assert_eq!(a3.currency.map(|c| c.0), Some(24));
    assert_eq!(a3.balance.minor_units(), -970_000_000);

    // Account 4 (added for the Task 006 `at`/`hfi` seeding) has no
    // transactions: the computed balance stays exactly zero.
    let a4 = accounts.iter().find(|a| a.id.0 == 4).unwrap();
    assert_eq!(a4.balance.minor_units(), 0);
}

#[test]
fn domain_transactions_filters_names_and_pagination() {
    let db = db();

    // Unfiltered: 7 rows, newest first, the NULL-date row sorts last.
    let q = TransactionQuery::new(None, None, None, None, None, None, None).unwrap();
    let page = db.transactions(&q).unwrap();
    assert_eq!(page.total, 7);
    assert_eq!(page.transactions.len(), 7);
    assert!(page.transactions.last().unwrap().date.is_none());
    assert!(page.transactions[0].date.as_deref().unwrap() >= "2026-05-05");

    // Account filter: rows 1000, 1001, 1004, 1006.
    let q = TransactionQuery::new(Some(1), None, None, None, None, None, None).unwrap();
    let page = db.transactions(&q).unwrap();
    assert_eq!(page.total, 4);
    assert!(page.transactions.iter().all(|t| t.account.0 == 1));

    // Date range filter: rows 1002 (2026-03-15), 1004, 1005; NULL date excluded.
    let q = TransactionQuery::new(
        None, None, None,
        Some("2026-03-01".into()), Some("2026-12-31".into()),
        None, None,
    )
    .unwrap();
    let page = db.transactions(&q).unwrap();
    assert_eq!(page.total, 3);

    // Payee filter + resolved names + foreign-currency original amount.
    let q = TransactionQuery::new(None, None, Some(100), None, None, None, None).unwrap();
    let page = db.transactions(&q).unwrap();
    assert_eq!(page.total, 2);
    let t1003 = page.transactions.iter().find(|t| t.id.0 == 1003).unwrap();
    assert_eq!(t1003.account_name, "Test lire");
    assert_eq!(t1003.category_name.as_deref(), Some("Supermercato"));
    assert_eq!(t1003.payee_name.as_deref(), Some("Supermercati Test"));
    assert_eq!(t1003.amount.minor_units(), -970_000_000);
    // Account in ITL, amount typed in EUR: lHcrncUser/amtUser preserved.
    assert_eq!(t1003.original_currency.map(|c| c.0), Some(43));
    assert_eq!(t1003.original_amount.unwrap().minor_units(), -970_000);

    let t1000 = page
        .transactions
        .iter()
        .find(|t| t.id.0 == 1000)
        .expect("row 1000 shares payee 100");
    assert_eq!(t1000.memo.as_deref(), Some("spesa test"));
    assert_eq!(t1000.vat.unwrap().minor_units(), 110_500);

    // Pagination metadata echoes the query.
    let q = TransactionQuery::new(None, None, None, None, None, Some(2), Some(1)).unwrap();
    let page = db.transactions(&q).unwrap();
    assert_eq!(page.limit, 2);
    assert_eq!(page.offset, 1);
    assert_eq!(page.transactions.len(), 2);
    assert_eq!(page.total, 7);
}

#[test]
fn domain_transfers_are_deduplicated_pairs() {
    let db = db();
    let q = PageQuery::new(None, None).unwrap();
    let page = db.transfers(&q).unwrap();
    assert_eq!(page.total, 2);
    assert_eq!(page.transfers.len(), 2);

    // Newest first: pair (1005, 1006) is dated 2026-05-05 > 2026-02-01.
    let first = &page.transfers[0];
    assert_eq!(first.from.transaction.0, 1005);
    assert_eq!(first.to.transaction.0, 1006);
    assert_eq!(first.from.account.0, 2);
    assert_eq!(first.from.account_name, "Test risparmi");
    assert_eq!(first.from.amount.minor_units(), 255_000);
    assert_eq!(first.to.account.0, 1);
    assert_eq!(first.to.account_name, "Test corrente");
    assert_eq!(first.to.amount.minor_units(), 0);
    // The sentinel-date leg keeps an explicit null date.
    assert!(first.to.date.is_none());

    // Each transaction appears in exactly one leg (TRN_XFER stores each
    // pair once; no de-duplication needed).
    let mut ids: Vec<i64> = page
        .transfers
        .iter()
        .flat_map(|p| [p.from.transaction.0, p.to.transaction.0])
        .collect();
    assert_eq!(ids.len(), 4);
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 4);
}

#[test]
fn domain_master_data_and_budgets() {
    let db = db();

    let cats = db.categories().unwrap();
    // Issue #28: the fixture's CAT carries six rows (two groups).
    assert_eq!(cats.len(), 6);
    let c11 = cats.iter().find(|c| c.id.0 == 11).unwrap();
    assert_eq!(c11.name, "Supermercato");
    assert_eq!(c11.parent.map(|p| p.0), Some(10));
    assert_eq!(c11.level, Some(1));
    assert!(!c11.tax);
    assert!(cats.iter().find(|c| c.id.0 == 12).unwrap().tax);

    let payees = db.payees().unwrap();
    assert_eq!(payees.len(), 2);
    assert_eq!(payees[0].id.0, 100);
    assert_eq!(payees[0].name, "Supermercati Test");

    let crncs = db.currencies().unwrap();
    assert_eq!(crncs.len(), 3);
    let eur = crncs.iter().find(|c| c.id.0 == 43).unwrap();
    assert_eq!(eur.name, "Euro");
    assert_eq!(eur.iso_code.as_deref(), Some("EUR"));
    assert_eq!(eur.symbol.as_deref(), Some("€"));

    let secs = db.securities().unwrap();
    assert_eq!(secs.len(), 5);
    assert_eq!(secs[0].name, "Test Index");
    assert_eq!(secs[0].symbol.as_deref(), Some("$TEST:IDX"));
    assert_eq!(secs[0].currency.map(|c| c.0), Some(43));
    assert!(secs.iter().any(|s| s.id.0 == 202));

    let budgets = db.budgets().unwrap();
    assert_eq!(budgets.len(), 2);
    let b1 = &budgets[0];
    assert_eq!(b1.id.0, 1);
    assert_eq!(b1.name.as_deref(), Some("Budget test 2026"));
    assert_eq!(b1.start.as_deref(), Some("2026-01-01"));
    assert_eq!(b1.end.as_deref(), Some("2026-12-31"));
    assert_eq!(b1.items.len(), 2);
    assert_eq!(b1.items[0].id.0, 10);
    assert_eq!(b1.items[0].category.map(|c| c.0), Some(10));
    assert_eq!(b1.items[0].category_name.as_deref(), Some("Alimentari"));
    assert_eq!(b1.items[0].monthly.minor_units(), 3_000_000);
    assert_eq!(b1.items[1].category, None);
    assert_eq!(b1.items[1].occasional.minor_units(), 500_000);

    let b2 = &budgets[1];
    // Control-character-only name (the real BGT.szFull quirk) maps to None.
    assert_eq!(b2.name, None);
    assert_eq!(b2.items.len(), 1);
    assert_eq!(b2.items[0].monthly.minor_units(), 1_000_000);
}
