//! Integration tests for the REST API, served against the synthetic
//! fixture `tests/fixtures/money_test.sqlite`.

use std::path::PathBuf;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use tower::ServiceExt;
use xmoney_api::import::ImportConfig;
use xmoney_api::quotes::{QuoteConfig, QuoteRefreshService};
use xmoney_api::{build_router, AppState, BackupConfig, ImportJobs};
use xmoney_api::state::SourceSlot;
use xmoney_core::market_data::MarketDataProvider;
use xmoney_core::owned::OwnedAccess;
use xmoney_core::reports::{
    ReportAccountBalancesQuery, ReportAccountHistoryQuery, ReportActivityQuery,
    ReportBalancesQuery, ReportNetWorthHistoryQuery, ReportNetWorthQuery,
};
use xmoney_marketdata::fake::FakeProvider;
use xmoney_persistence::{OwnedDatabase, SqliteDatabase};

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

/// One owned database per test process (opened + migrated once; concurrent
/// `test_app()` calls clone it instead of racing on the same file).
fn test_owned() -> OwnedDatabase {
    static OWNED: std::sync::OnceLock<OwnedDatabase> = std::sync::OnceLock::new();
    OWNED
        .get_or_init(|| {
            let path = std::env::temp_dir().join(format!(
                "xmoney-api-owned-{}.sqlite",
                std::process::id()
            ));
            OwnedDatabase::open(&path).expect("owned database must open")
        })
        .clone()
}

fn test_app() -> axum::Router {
    test_app_with(test_owned())
}

/// Same app with a caller-chosen owned database — the ETL test needs a
/// fresh one (the shared `test_owned()` is asserted empty elsewhere).
fn test_app_with(owned: OwnedDatabase) -> axum::Router {
    // Backup directory derived from the owned database's own name:
    // every caller-chosen database gets its own (parallel-safe).
    let stem = owned
        .path()
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "owned".to_string());
    let dir = std::env::temp_dir().join(format!("{stem}-backups"));
    test_app_with_backup(owned, dir, xmoney_api::backup::DEFAULT_KEEP)
}

/// Same app with a caller-chosen owned database **and** backup config —
/// the Task 014 tests need a controlled directory and retention count.
fn test_app_with_backup(owned: OwnedDatabase, dir: PathBuf, keep: usize) -> axum::Router {
    let stem = owned
        .path()
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "owned".to_string());
    let db = SqliteDatabase::new(fixture_path()).expect("fixture database must open");
    build_router(AppState {
        source: SourceSlot::from_optional(Some(db)),
        // Issue #7: the unconfigured refresh service (offline mode) —
        // the clone precedes the `owned` move (field order = eval
        // order); the dedicated quote tests wire a fake provider.
        quotes: xmoney_api::quotes::QuoteRefreshService::unconfigured(owned.clone()),
        owned,
        auth: None,
        backup: BackupConfig { dir, keep },
        import: test_import_config(&stem),
        jobs: ImportJobs::new(),
    })
}

/// Locates a repo-relative path by the same ancestor walk
/// `fixture_path()` uses (the `.mny` fixtures under `tests/fixtures/`).
/// When nothing matches, the manifest-relative guess is returned.
fn repo_path(relative: &str) -> PathBuf {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let mut dir = Some(manifest.clone());
    while let Some(d) = dir {
        let candidate = d.join(relative);
        if candidate.exists() {
            return candidate;
        }
        dir = d.parent().map(|p| p.to_path_buf());
    }
    manifest.join(relative)
}

/// An import config with per-tag staging/generated paths (parallel-safe,
/// like every other temp path here).
fn test_import_config(tag: &str) -> ImportConfig {
    let stem = format!("xmoney-import-{tag}-{}", std::process::id());
    ImportConfig {
        staging_dir: std::env::temp_dir().join(format!("{stem}-imports")),
        max_upload_bytes: 64 * 1024 * 1024,
        generated_db_path: std::env::temp_dir().join(format!("{stem}-source.sqlite")),
    }
}

/// POSTs the multipart form the frontend sends (`file` part + optional
/// `password` part) to an import endpoint.
async fn post_upload(
    app: axum::Router,
    uri: &str,
    filename: &str,
    bytes: Vec<u8>,
    password: Option<&str>,
) -> (StatusCode, serde_json::Value) {
    let boundary = "----xmoneyImportBoundary42";
    let mut body: Vec<u8> = Vec::new();
    body.extend_from_slice(
        format!(
            "--{boundary}\r\n\
             Content-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\n\
             Content-Type: application/octet-stream\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(&bytes);
    body.extend_from_slice(b"\r\n");
    if let Some(pw) = password {
        body.extend_from_slice(
            format!(
                "--{boundary}\r\n\
                 Content-Disposition: form-data; name=\"password\"\r\n\r\n{pw}\r\n"
            )
            .as_bytes(),
        );
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(uri)
                .header(
                    "content-type",
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(body))
                .expect("request builder"),
        )
        .await
        .expect("oneshot");
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 4 * 1024 * 1024)
        .await
        .expect("body");
    let value = serde_json::from_slice(&bytes).unwrap_or_else(|_| {
        serde_json::Value::String(String::from_utf8_lossy(&bytes).into_owned())
    });
    (status, value)
}

async fn get(app: axum::Router, uri: &str) -> (StatusCode, serde_json::Value) {
    let response = app
        .oneshot(
            Request::builder()
                .uri(uri)
                .body(Body::empty())
                .expect("request builder"),
        )
        .await
        .expect("oneshot");
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 4 * 1024 * 1024)
        .await
        .expect("body");
    let value = serde_json::from_slice(&bytes).unwrap_or_else(|_| {
        serde_json::Value::String(String::from_utf8_lossy(&bytes).into_owned())
    });
    (status, value)
}

async fn post(app: axum::Router, uri: &str) -> (StatusCode, serde_json::Value) {
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(uri)
                .body(Body::empty())
                .expect("request builder"),
        )
        .await
        .expect("oneshot");
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 4 * 1024 * 1024)
        .await
        .expect("body");
    let value = serde_json::from_slice(&bytes).unwrap_or_else(|_| {
        serde_json::Value::String(String::from_utf8_lossy(&bytes).into_owned())
    });
    (status, value)
}

/// Sends a JSON body with an arbitrary method (Task 006 write path).
async fn send_json(
    app: axum::Router,
    method: &str,
    uri: &str,
    body: serde_json::Value,
) -> (StatusCode, serde_json::Value) {
    let response = app
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .expect("request builder"),
        )
        .await
        .expect("oneshot");
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 4 * 1024 * 1024)
        .await
        .expect("body");
    let value = serde_json::from_slice(&bytes).unwrap_or_else(|_| {
        serde_json::Value::String(String::from_utf8_lossy(&bytes).into_owned())
    });
    (status, value)
}

#[tokio::test]
async fn health_is_ok() {
    let (status, body) = get(test_app(), "/api/v1/health").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
    assert!(body["checks"].is_array());
    assert!(!body["checks"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn database_info() {
    let (status, body) = get(test_app(), "/api/v1/database/info").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["integrity"], "ok");
    assert_eq!(body["read_only"], true);
    assert!(body["table_count"].as_u64().unwrap() >= 9);
    assert!(body["total_records"].as_u64().unwrap() > 0);
    assert!(body["sqlite_version"].as_str().unwrap().len() >= 5);
}

#[tokio::test]
async fn database_tables_with_descriptions() {
    let (status, body) = get(test_app(), "/api/v1/database/tables").await;
    assert_eq!(status, StatusCode::OK);
    let arr = body.as_array().unwrap();
    let trn = arr.iter().find(|t| t["name"] == "TRN").unwrap();
    assert_eq!(trn["kind"], "table");
    assert_eq!(trn["row_count"], 7);
    assert!(trn["description"].is_string());
    assert!(arr.iter().any(|t| t["name"] == "v_TRN" && t["kind"] == "view"));
}

#[tokio::test]
async fn table_schema_endpoint() {
    let (status, body) = get(test_app(), "/api/v1/database/tables/TRN/schema").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["primary_key"][0], "htrn");
    assert!(body["columns"].as_array().unwrap().len() >= 9);
    assert!(body["indexes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["name"] == "idx_TRN_hacct"));

    // Case-insensitive resolution:
    let (status, _) = get(test_app(), "/api/v1/database/tables/trn/schema").await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn unknown_table_is_404_with_structured_error() {
    let (status, body) = get(test_app(), "/api/v1/database/tables/NOPE/schema").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["code"], "table_not_found");
    assert!(body["error"]["message"].is_string());
}

#[tokio::test]
async fn records_default_pagination() {
    let (status, body) = get(test_app(), "/api/v1/database/tables/TRN/records").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["total"], 7);
    assert_eq!(body["limit"], 50); // default
    assert_eq!(body["records"].as_array().unwrap().len(), 7);
    assert!(body["columns"]
        .as_array()
        .unwrap()
        .contains(&serde_json::json!("htrn")));
}

#[tokio::test]
async fn records_pagination_limits_and_offsets() {
    let (status, body) =
        get(test_app(), "/api/v1/database/tables/TRN/records?limit=2&offset=2").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["limit"], 2);
    assert_eq!(body["offset"], 2);
    assert_eq!(body["records"].as_array().unwrap().len(), 2);
    assert_eq!(body["total"], 7);

    // Out-of-range limit:
    let (status, body) = get(test_app(), "/api/v1/database/tables/TRN/records?limit=501").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");
    let (status, _) = get(test_app(), "/api/v1/database/tables/TRN/records?limit=0").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn records_sorting() {
    let (status, body) =
        get(test_app(), "/api/v1/database/tables/TRN/records?order_by=amt&order=desc").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["order_by"], "amt");
    assert_eq!(body["order_descending"], true);
    let first_amt = body["records"][0]["amt"].as_f64().unwrap();
    assert!((first_amt - 1500.0).abs() < 1e-9, "first amt = {first_amt}");

    // Unknown sort column:
    let (status, body) =
        get(test_app(), "/api/v1/database/tables/TRN/records?order_by=nope").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");

    // desc without order_by:
    let (status, _) = get(test_app(), "/api/v1/database/tables/TRN/records?order=desc").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Bad direction:
    let (status, _) =
        get(test_app(), "/api/v1/database/tables/TRN/records?order_by=amt&order=sideways")
            .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Case-insensitive column resolution normalises to the schema name:
    let (status, body) =
        get(test_app(), "/api/v1/database/tables/TRN/records?order_by=AMT").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["order_by"], "amt");
}

#[tokio::test]
async fn sql_injection_attempts_are_neutralised() {
    // Table name with quotes/semicolons -> invalid identifier -> 400.
    let (status, body) = get(
        test_app(),
        "/api/v1/database/tables/ACCT%22%3B%20DROP%20TABLE%20ACCT%3B%20--/schema",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");

    // order_by injection -> validated against schema -> 400.
    let (status, _) = get(
        test_app(),
        "/api/v1/database/tables/TRN/records?order_by=amt)%3B%20DROP%20TABLE%20TRN%3B--",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // The table with a double quote in its name is reachable and intact:
    let (status, body) = get(test_app(), "/api/v1/database/tables/Odd%22Name/records").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["table"], "Odd\"Name");
    assert_eq!(body["records"][0]["mData"]["$blob_hex"], "deadbeef");

    // Table name with spaces:
    let (status, body) = get(
        test_app(),
        "/api/v1/database/tables/Report%20Custom%20Pool/records",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["total"], 1);
}

#[tokio::test]
async fn nulls_are_represented_correctly() {
    let (status, body) = get(
        test_app(),
        "/api/v1/database/tables/TRN/records?order_by=dt&order=asc",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let records = body["records"].as_array().unwrap();
    // The row with NULL dt sorts last (NULLS LAST in both directions):
    assert!(records.last().unwrap()["dt"].is_null());
    // A row with a NULL hsec keeps an explicit JSON null:
    assert!(records.iter().any(|r| r["hsec"].is_null()));
}

#[tokio::test]
async fn relationships_endpoint() {
    let (status, body) = get(test_app(), "/api/v1/database/relationships").await;
    assert_eq!(status, StatusCode::OK);
    let arr = body.as_array().unwrap();
    assert!(arr.iter().any(|r| {
        r["from_table"] == "TRN"
            && r["from_column"] == "hacct"
            && r["to_table"] == "ACCT"
            && r["kind"] == "verified"
    }));
    assert!(arr.iter().any(|r| r["kind"] == "hypothesized"));
}

#[tokio::test]
async fn openapi_and_swagger_ui() {
    let (status, body) = get(test_app(), "/api/v1/openapi.json").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["info"]["title"], "XMoney API");
    assert!(body["paths"]
        .as_object()
        .unwrap()
        .contains_key("/api/v1/database/tables/{table}/records"));
    // Domain endpoints (Task 002) are part of the document:
    let paths = body["paths"].as_object().unwrap();
    for path in [
        "/api/v1/domain/accounts",
        "/api/v1/domain/transactions",
        "/api/v1/domain/transfers",
        "/api/v1/domain/categories",
        "/api/v1/domain/payees",
        "/api/v1/domain/currencies",
        "/api/v1/domain/securities",
        "/api/v1/domain/budgets",
    ] {
        assert!(paths.contains_key(path), "missing {path}");
    }
    // Owned database (Task 003), ETL (Task 004) and the account write
    // path (Task 006) are part of the document:
    assert!(paths.contains_key("/api/v1/owned/info"));
    assert!(paths.contains_key("/api/v1/owned/etl"));
    for path in [
        "/api/v1/owned/accounts",
        "/api/v1/owned/accounts/{id}",
        "/api/v1/owned/accounts/{id}/close",
        "/api/v1/owned/accounts/{id}/reopen",
        // Category groups (issue #28):
        "/api/v1/owned/groups",
        "/api/v1/owned/groups/{id}",
        // Reports (Task 009):
        "/api/v1/owned/reports/annual",
        // Reports (issue #19): flow report + position report.
        "/api/v1/owned/reports/activity",
        "/api/v1/owned/reports/balances",
    ] {
        assert!(paths.contains_key(path), "missing {path}");
    }
    let schemas = body["components"]["schemas"].as_object().unwrap();
    for schema in [
        "Account",
        "OwnedInfo",
        "EtlReport",
        "EtlCheck",
        "EtlTableMigration",
        "AccountKind",
        "AccountInput",
        "OwnedAccount",
        "AnnualReport",
        "GroupInput",
        "OwnedGroup",
        "ReportActivity",
        "ReportActivityRow",
        "ReportCurrencySubtotal",
        "ReportBalances",
        "ReportAccountBalance",
    ] {
        assert!(schemas.contains_key(schema), "missing schema {schema}");
    }
    let tags = body["tags"].as_array().unwrap();
    assert!(tags.iter().any(|t| t["name"] == "domain"));
    assert!(tags.iter().any(|t| t["name"] == "owned"));

    let (status, _) = get(test_app(), "/swagger-ui/").await;
    assert_eq!(status, StatusCode::OK);
}

// ---------------------------------------------------------------------------
// Domain endpoints (Task 002)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn domain_accounts_endpoint() {
    let (status, body) = get(test_app(), "/api/v1/domain/accounts").await;
    assert_eq!(status, StatusCode::OK);
    let arr = body.as_array().unwrap();
    assert_eq!(arr.len(), 4);
    let a1 = arr.iter().find(|a| a["id"] == 1).unwrap();
    assert_eq!(a1["name"], "Test corrente");
    assert_eq!(a1["closed"], false);
    assert_eq!(a1["currency"], 43);
    // Amounts serialise as currency-unit numbers (Jackcess scale already
    // applied at export; the domain re-scales exactly once).
    assert_eq!(a1["balance"], 1439.75);
    let a3 = arr.iter().find(|a| a["id"] == 3).unwrap();
    assert_eq!(a3["balance"], -97000.0);
    assert_eq!(a3["closed"], true);
}

#[tokio::test]
async fn domain_transactions_endpoint() {
    // Unfiltered page with default pagination.
    let (status, body) = get(test_app(), "/api/v1/domain/transactions").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["total"], 7);
    assert_eq!(body["limit"], 50);
    assert_eq!(body["offset"], 0);
    assert_eq!(body["transactions"].as_array().unwrap().len(), 7);

    // Filters.
    let (_, body) = get(test_app(), "/api/v1/domain/transactions?account=1").await;
    assert_eq!(body["total"], 4);
    let (_, body) =
        get(test_app(), "/api/v1/domain/transactions?from=2026-03-01&to=2026-12-31").await;
    assert_eq!(body["total"], 3);
    let (_, body) = get(test_app(), "/api/v1/domain/transactions?category=12").await;
    assert_eq!(body["total"], 2); // 1001, 1005

    // Invalid parameters -> structured 400.
    let (status, body) = get(test_app(), "/api/v1/domain/transactions?from=2026-13-40").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");
    let (status, _) = get(test_app(), "/api/v1/domain/transactions?limit=501").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Resolved names + foreign-currency original amount.
    let (_, body) = get(test_app(), "/api/v1/domain/transactions?payee=100").await;
    let arr = body["transactions"].as_array().unwrap();
    let t1003 = arr.iter().find(|t| t["id"] == 1003).unwrap();
    assert_eq!(t1003["account_name"], "Test lire");
    assert_eq!(t1003["category_name"], "Supermercato");
    assert_eq!(t1003["payee_name"], "Supermercati Test");
    assert_eq!(t1003["amount"], -97000.0);
    assert_eq!(t1003["original_currency"], 43);
    assert_eq!(t1003["original_amount"], -97.0);
}

#[tokio::test]
async fn domain_transfers_endpoint() {
    let (status, body) = get(test_app(), "/api/v1/domain/transfers?limit=1").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["total"], 2);
    assert_eq!(body["limit"], 1);
    let pairs = body["transfers"].as_array().unwrap();
    assert_eq!(pairs.len(), 1);
    // Newest pair first (2026-05-05 > 2026-02-01).
    assert_eq!(pairs[0]["from"]["transaction"], 1005);
    assert_eq!(pairs[0]["from"]["account_name"], "Test risparmi");
    assert_eq!(pairs[0]["from"]["amount"], 25.5);
    assert_eq!(pairs[0]["to"]["transaction"], 1006);
    assert_eq!(pairs[0]["to"]["account_name"], "Test corrente");
    assert!(pairs[0]["to"]["date"].is_null());

    let (status, _) = get(test_app(), "/api/v1/domain/transfers?limit=0").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn domain_master_data_endpoints() {
    let cases: &[(&str, usize)] = &[
        ("/api/v1/domain/categories", 6),
        ("/api/v1/domain/payees", 2),
        ("/api/v1/domain/currencies", 3),
        ("/api/v1/domain/securities", 5),
        ("/api/v1/domain/budgets", 2),
    ];
    for (uri, expected) in cases {
        let (status, body) = get(test_app(), uri).await;
        assert_eq!(status, StatusCode::OK, "{uri}");
        assert_eq!(body.as_array().unwrap().len(), *expected, "{uri}");
    }

    // Category hierarchy + tax flag.
    let (_, body) = get(test_app(), "/api/v1/domain/categories").await;
    let c11 = body
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == 11)
        .unwrap();
    assert_eq!(c11["parent"], 10);
    assert_eq!(c11["level"], 1);

    // Currency symbols.
    let (_, body) = get(test_app(), "/api/v1/domain/currencies").await;
    let eur = body
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == 43)
        .unwrap();
    assert_eq!(eur["iso_code"], "EUR");
    assert_eq!(eur["symbol"], "€");

    // Budgets: named budget with items; control-character name -> null.
    let (_, body) = get(test_app(), "/api/v1/domain/budgets").await;
    let arr = body.as_array().unwrap();
    assert_eq!(arr[0]["name"], "Budget test 2026");
    assert_eq!(arr[0]["start"], "2026-01-01");
    assert_eq!(arr[0]["items"].as_array().unwrap().len(), 2);
    assert_eq!(arr[0]["items"][0]["monthly"], 300.0);
    assert!(arr[1]["name"].is_null());
    assert_eq!(arr[1]["items"].as_array().unwrap().len(), 1);
}
// ---------------------------------------------------------------------------
// Owned database (Task 003)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn owned_info_endpoint() {
    let (status, body) = get(test_app(), "/api/v1/owned/info").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["schema_version"], 16);
    let migrations = body["migrations"].as_array().unwrap();
    assert_eq!(migrations.len(), 16);
    assert_eq!(migrations[0]["name"], "0001_init");
    assert_eq!(migrations[1]["name"], "0002_accounts_write");
    assert_eq!(migrations[2]["name"], "0003_transaction_status");
    assert_eq!(migrations[3]["name"], "0004_account_icons");
    assert_eq!(migrations[4]["name"], "0005_categories_payees");
    assert_eq!(migrations[5]["name"], "0006_recurrences");
    assert_eq!(migrations[6]["name"], "0007_budgets_write");
    assert_eq!(migrations[7]["name"], "0008_investments");
    assert_eq!(migrations[8]["name"], "0009_currencies_write");
    assert_eq!(migrations[9]["name"], "0010_import_lineage");
    assert_eq!(migrations[10]["name"], "0011_market_data");
    assert_eq!(migrations[11]["name"], "0012_securities_write");
    assert_eq!(migrations[12]["name"], "0013_category_groups");
    assert_eq!(migrations[13]["name"], "0014_classifications");
    assert_eq!(migrations[14]["name"], "0015_account_details");
    assert_eq!(migrations[15]["name"], "0016_one_off_overrides");
    assert!(body["migrations"][0]["applied_at"].as_str().is_some());
    let tables = body["tables"].as_array().expect("tables array");
    let transactions = tables
        .iter()
        .find(|t| t["name"] == "transactions")
        .expect("transactions table");
    assert_eq!(transactions["rows"], 0);
    // The owned snapshot carries no financial data — only counts.
    assert!(body.get("balance").is_none());
}

// ---------------------------------------------------------------------------
// ETL (Task 004)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn owned_etl_endpoint() {
    // Dedicated owned database: `owned_info_endpoint` asserts the shared
    // one is empty, and tests run in parallel threads.
    let path = std::env::temp_dir().join(format!("xmoney-api-etl-{}.sqlite", std::process::id()));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
    }
    let owned = OwnedDatabase::open(&path).expect("owned database must open");

    let (status, body) = post(test_app_with(owned.clone()), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);
    assert!(body["ran_at"].as_str().is_some());
    let migrated = body["migrated"].as_array().unwrap();
    let transactions = migrated
        .iter()
        .find(|m| m["table"] == "transactions")
        .unwrap();
    assert_eq!(transactions["rows"], 7);
    // Reconciliation checks are part of the report.
    let checks = body["checks"].as_array().unwrap();
    assert!(checks.len() >= 10);
    assert!(checks.iter().all(|c| c["ok"] == true));
    // The recurrence family check (Task 010): the fixture's rows 1001
    // (frq 3) and 1004 (frq 5) are two distinct families.
    let rec = checks
        .iter()
        .find(|c| c["name"] == "rows/recurrences")
        .expect("rows/recurrences check");
    assert_eq!(rec["ok"], true);
    assert_eq!(rec["source"], 2.0);
    assert_eq!(rec["owned"], 2.0);

    // Idempotent: a second run reports identical counts.
    let (_, body2) = post(test_app_with(owned.clone()), "/api/v1/owned/etl").await;
    assert_eq!(body2["ok"], true);
    assert_eq!(body2["migrated"], body["migrated"]);

    // The owned snapshot now sees the migrated rows.
    let (_, info) = get(test_app_with(owned), "/api/v1/owned/info").await;
    let tables = info["tables"].as_array().unwrap();
    let transactions = tables
        .iter()
        .find(|t| t["name"] == "transactions")
        .unwrap();
    assert_eq!(transactions["rows"], 7);
}

// ---------------------------------------------------------------------------
// Account management (Task 006)
// ---------------------------------------------------------------------------

/// A fresh owned database for the write-path tests (parallel-safe: the
/// tag keeps concurrent tests off the same file, like the ETL test).
fn fresh_app(tag: &str) -> axum::Router {
    let path = std::env::temp_dir().join(format!(
        "xmoney-api-{}-{}.sqlite",
        tag,
        std::process::id()
    ));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
    }
    test_app_with(OwnedDatabase::open(&path).expect("owned database must open"))
}

#[tokio::test]
async fn owned_accounts_endpoint() {
    let app = fresh_app("accounts");

    // Empty owned database → empty list, not an error.
    let (status, body) = get(app.clone(), "/api/v1/owned/accounts").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 0);

    // Seed via the ETL: kinds/institutions from the fixture, computed
    // balances from the ledger.
    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);
    let (_, body) = get(app.clone(), "/api/v1/owned/accounts").await;
    assert_eq!(status, StatusCode::OK);
    let accounts = body.as_array().unwrap();
    assert_eq!(accounts.len(), 4);
    let find = |sid: i64| {
        accounts
            .iter()
            .find(|a| a["source_id"] == serde_json::json!(sid))
            .unwrap_or_else(|| panic!("account {sid} missing"))
    };
    assert_eq!(find(1)["account_kind"], "bank");
    assert_eq!(find(1)["institution"], "Banca di Test");
    assert_eq!(find(1)["currency_iso"], "EUR");
    assert_eq!(find(1)["balance"], 1439.75);
    assert_eq!(find(1)["transactions"], 4);
    assert_eq!(find(1)["closed"], false);
    assert_eq!(find(2)["account_kind"], "cash");
    assert_eq!(find(2)["institution"], serde_json::Value::Null);
    assert_eq!(find(3)["account_kind"], "investment");
    assert_eq!(find(3)["closed"], true, "seeded close from fClosed");
    assert_eq!(find(4)["account_kind"], "other", "degenerate at → honest other");
    // Ordered by name (case-insensitive): Test altro < Test corrente < …
    assert_eq!(accounts[0]["name"], "Test altro");

    // The issue #21 detail columns survive the ETL — present values
    // round-trip, absent ones stay null (missing ≠ zero).
    assert_eq!(find(1)["customer_ref"], "CLI-0042");
    assert_eq!(find(1)["credit_limit"], serde_json::Value::Null);
    assert_eq!(find(2)["credit_limit"], 5000.0);
    assert_eq!(find(2)["opening_balance"], serde_json::Value::Null);
    assert_eq!(find(3)["opening_balance"], -90000.0);
    assert_eq!(find(4)["customer_ref"], serde_json::Value::Null);
    assert_eq!(find(4)["credit_limit"], serde_json::Value::Null);
    assert_eq!(find(4)["opening_balance"], serde_json::Value::Null);
}

#[tokio::test]
async fn owned_account_write_path() {
    let app = fresh_app("write");
    post(app.clone(), "/api/v1/owned/etl").await;

    let input = serde_json::json!({
        "name": "  Nuovo conto  ",
        "currency_id": 43,
        "account_kind": "credit",
        "institution": "Banca di Test",
        "icon_id": "account:credit-card",
        "icon_color": "#0033A0"
    });

    // Create → 201, trimmed name, NULL source_id, zero balance.
    let (status, body) = send_json(app.clone(), "POST", "/api/v1/owned/accounts", input.clone()).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["name"], "Nuovo conto", "name must be trimmed");
    assert_eq!(body["source_id"], serde_json::Value::Null);
    assert_eq!(body["account_kind"], "credit");
    assert_eq!(body["balance"], 0.0);
    assert_eq!(body["transactions"], 0);
    // The icon fields round-trip verbatim (Task 016 follow-up).
    assert_eq!(body["icon_id"], "account:credit-card");
    assert_eq!(body["icon_color"], "#0033A0");
    let id = body["id"].as_i64().unwrap();

    // Validation → 400 invalid_parameter.
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/accounts",
        serde_json::json!({"name": "   ", "currency_id": null, "account_kind": "other", "institution": null}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/accounts",
        serde_json::json!({"name": "X", "currency_id": 777, "account_kind": "other", "institution": null}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");

    // PATCH replaces the managed fields wholesale.
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/accounts/{id}"),
        serde_json::json!({
            "name": "Rinominato",
            "currency_id": null,
            "account_kind": "cash",
            "institution": null,
            "icon_id": null,
            "icon_color": null
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "Rinominato");
    assert_eq!(body["currency_id"], serde_json::Value::Null);
    assert_eq!(body["account_kind"], "cash");
    assert_eq!(body["institution"], serde_json::Value::Null);
    assert_eq!(body["icon_id"], serde_json::Value::Null, "icons cleared");
    assert_eq!(body["icon_color"], serde_json::Value::Null);

    // Close stamps once; re-close keeps the stamp; reopen clears it.
    let (status, body) = post(app.clone(), &format!("/api/v1/owned/accounts/{id}/close")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["closed"], true);
    let closed_on = body["closed_on"].as_str().unwrap().to_string();
    assert_eq!(closed_on.len(), 10, "YYYY-MM-DD");
    let (_, body2) = post(app.clone(), &format!("/api/v1/owned/accounts/{id}/close")).await;
    assert_eq!(body2["closed_on"], closed_on, "stamp is idempotent");
    let (_, body3) = post(app.clone(), &format!("/api/v1/owned/accounts/{id}/reopen")).await;
    assert_eq!(body3["closed"], false);
    assert_eq!(body3["closed_on"], serde_json::Value::Null);

    // Unknown ids → 404 not_found (PATCH, close, reopen).
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        "/api/v1/owned/accounts/404",
        serde_json::json!({"name": "X", "currency_id": null, "account_kind": "other", "institution": null}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["code"], "not_found");
    let (status, _) = post(app.clone(), "/api/v1/owned/accounts/404/close").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = post(app.clone(), "/api/v1/owned/accounts/404/reopen").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

// ---------------------------------------------------------------------------
// Transaction register (Task 007)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn owned_transactions_endpoint() {
    let app = fresh_app("register");
    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);

    // Default page: the 7 fixture rows, newest first, the NULL-date row
    // last; every row starts `uncleared` (the ETL seeds the default).
    let (status, body) = get(app.clone(), "/api/v1/owned/transactions").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["total"], 7);
    assert_eq!(body["limit"], 50);
    let rows = body["transactions"].as_array().unwrap();
    assert_eq!(rows.len(), 7);
    assert_eq!(rows[0]["source_id"], 1005, "newest first");
    assert_eq!(rows[0]["status"], "uncleared");
    let last = rows.last().unwrap();
    assert_eq!(last["source_id"], 1006);
    assert_eq!(last["date"], serde_json::Value::Null, "NULL date sorts last");

    // The read model resolves names and the currency for formatting.
    let row = |sid: i64| {
        rows.iter()
            .find(|t| t["source_id"] == serde_json::json!(sid))
            .unwrap_or_else(|| panic!("source_id {sid} missing"))
            .clone()
    };
    assert_eq!(row(1000)["account_name"], "Test corrente");
    assert_eq!(row(1000)["category_name"], "Alimentari");
    assert_eq!(row(1000)["payee_name"], "Supermercati Test");
    assert_eq!(row(1000)["currency_iso"], "EUR");
    assert_eq!(row(1000)["amount"], -50.25);

    // Transfer counterparts resolved from the pair table (1001→1002,
    // 1005→1006): the counterpart's account name is denormalised.
    assert_eq!(row(1001)["transfer"]["account_name"], "Test risparmi");
    assert_eq!(row(1005)["transfer"]["account_name"], "Test corrente");
    assert_eq!(row(1000)["transfer"], serde_json::Value::Null);
}

#[tokio::test]
async fn owned_transactions_filters_and_status() {
    let app = fresh_app("register-filters");
    post(app.clone(), "/api/v1/owned/etl").await;

    // The owned account handle for 'Test corrente' (source_id 1).
    let (_, accounts) = get(app.clone(), "/api/v1/owned/accounts").await;
    let corrente = accounts
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["source_id"] == serde_json::json!(1))
        .unwrap();
    let account_id = corrente["id"].as_i64().unwrap();

    // Account filter → the 4 rows on that account.
    let (status, body) =
        get(app.clone(), &format!("/api/v1/owned/transactions?account={account_id}")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["total"], 4);

    // Memo substring, case-insensitive ('spesa test' + 'spesa in lire').
    let (_, body) = get(app.clone(), "/api/v1/owned/transactions?q=SPESA").await;
    assert_eq!(body["total"], 2);

    // Date range: the NULL-date row drops out of a range filter.
    let (_, body) = get(
        app.clone(),
        "/api/v1/owned/transactions?from=2026-02-01&to=2026-05-31",
    )
    .await;
    assert_eq!(body["total"], 4);

    // Invalid filters → 400 invalid_parameter.
    let (status, body) = get(app.clone(), "/api/v1/owned/transactions?status=pending").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");
    let (status, _) = get(app.clone(), "/api/v1/owned/transactions?from=2026-13-01").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Status write path: PATCH, then the status filter sees it.
    let (_, page) = get(app.clone(), "/api/v1/owned/transactions?limit=1").await;
    let tx_id = page["transactions"][0]["id"].as_i64().unwrap();
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/transactions/{tx_id}/status"),
        serde_json::json!({"status": "cleared"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "cleared");
    let (_, body) = get(app.clone(), "/api/v1/owned/transactions?status=cleared").await;
    assert_eq!(body["total"], 1);

    // Unknown transaction → 404 not_found.
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        "/api/v1/owned/transactions/404/status",
        serde_json::json!({"status": "cleared"}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["code"], "not_found");
}

#[tokio::test]
async fn owned_transactions_category_subtree() {
    let app = fresh_app("register-subtree");
    post(app.clone(), "/api/v1/owned/etl").await;

    // The fixture's hierarchy: Alimentari (source_id 10) → Supermercato
    // (11). TRN 1000/1004 reference 10, TRN 1003 references 11.
    let (_, cats) = get(app.clone(), "/api/v1/owned/categories").await;
    let owned_id = |name: &str| {
        cats.as_array()
            .unwrap()
            .iter()
            .find(|c| c["name"] == serde_json::json!(name))
            .unwrap_or_else(|| panic!("category {name} missing"))["id"]
            .as_i64()
            .unwrap()
    };
    let alimentari = owned_id("Alimentari");
    let supermercato = owned_id("Supermercato");

    // The displayed count is direct-only (the categories page matches
    // it by construction): `?category=` alone returns 2.
    let (_, body) = get(
        app.clone(),
        &format!("/api/v1/owned/transactions?category={alimentari}"),
    )
    .await;
    assert_eq!(body["total"], 2);

    // Opt-in subtree expansion → the child's row joins (3 total).
    let (_, body) = get(
        app.clone(),
        &format!("/api/v1/owned/transactions?category={alimentari}&subtree=true"),
    )
    .await;
    assert_eq!(body["total"], 3);
    let source_ids: Vec<i64> = body["transactions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["source_id"].as_i64().unwrap())
        .collect();
    for sid in [1000_i64, 1003, 1004] {
        assert!(source_ids.contains(&sid), "source_id {sid} missing");
    }

    // A child without descendants expands to itself only.
    let (_, body) = get(
        app.clone(),
        &format!("/api/v1/owned/transactions?category={supermercato}&subtree=true"),
    )
    .await;
    assert_eq!(body["total"], 1);

    // `subtree=true` without `category` is a no-op.
    let (_, body) = get(app.clone(), "/api/v1/owned/transactions?subtree=true").await;
    assert_eq!(body["total"], 7);
}

#[tokio::test]
async fn owned_splits_and_dropdowns() {
    let app = fresh_app("splits");
    post(app.clone(), "/api/v1/owned/etl").await;

    // Filter dropdowns: owned handles, ordered by name.
    let (status, categories) = get(app.clone(), "/api/v1/owned/categories").await;
    assert_eq!(status, StatusCode::OK);
    let names: Vec<&str> = categories
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["name"].as_str().unwrap())
        .collect();
    // Issue #28: the fixture's CAT carries six rows across two groups.
    assert_eq!(
        names,
        vec![
            "Alimentari",
            "Ristoranti",
            "Stipendio",
            "Supermercato",
            "Tempo libero",
            "Viaggi"
        ]
    );
    let (status, payees) = get(app.clone(), "/api/v1/owned/payees").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(payees.as_array().unwrap().len(), 2);

    // A split on the newest fixture transaction.
    let category_id = categories.as_array().unwrap()[0]["id"].as_i64().unwrap();
    let (_, page) = get(app.clone(), "/api/v1/owned/transactions?limit=1").await;
    let tx_id = page["transactions"][0]["id"].as_i64().unwrap();

    let (status, body) = send_json(
        app.clone(),
        "POST",
        &format!("/api/v1/owned/transactions/{tx_id}/splits"),
        serde_json::json!({"category_id": category_id, "amount": -25.125, "memo": "parte"}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["category_name"], "Alimentari");
    assert_eq!(body["amount"], -25.125);
    let split_id = body["id"].as_i64().unwrap();

    let (status, body) = get(
        app.clone(),
        &format!("/api/v1/owned/transactions/{tx_id}/splits"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 1);

    // Unknown category → 400; unknown transaction → 404.
    let (status, _) = send_json(
        app.clone(),
        "POST",
        &format!("/api/v1/owned/transactions/{tx_id}/splits"),
        serde_json::json!({"category_id": 999, "amount": 1.0, "memo": null}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/transactions/404/splits",
        serde_json::json!({"category_id": null, "amount": 1.0, "memo": null}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Removal: 204, then the list is empty and a second delete 404s.
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/splits/{split_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, body) = get(
        app.clone(),
        &format!("/api/v1/owned/transactions/{tx_id}/splits"),
    )
    .await;
    assert_eq!(body.as_array().unwrap().len(), 0);
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/splits/{split_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

// ---------------------------------------------------------------------------
// Categories & payees (Task 008)
// ---------------------------------------------------------------------------

/// Task 008 over HTTP: the read models carry provenance/hidden/counts,
/// the SIC endpoint serves the mapping, and the write path enforces
/// 201/200/204 + 400 (cycle, empty name) + 404 (unknown) + 409 (in use).
#[tokio::test]
async fn owned_category_payee_endpoints() {
    let app = fresh_app("catpay");
    post(app.clone(), "/api/v1/owned/etl").await;

    // Read models: provenance and the referencing counts.
    let (status, body) = get(app.clone(), "/api/v1/owned/categories").await;
    assert_eq!(status, StatusCode::OK);
    let cats = body.as_array().unwrap().clone();
    assert_eq!(cats.len(), 6, "issue #28: the fixture's six categories");
    let alimentari = cats.iter().find(|c| c["name"] == "Alimentari").unwrap();
    assert_eq!(alimentari["source_id"], 10);
    assert_eq!(alimentari["transaction_count"], 2, "TRN 1000 + 1004 reference hcat 10");

    let (status, body) = get(app.clone(), "/api/v1/owned/payees").await;
    assert_eq!(status, StatusCode::OK);
    let payees = body.as_array().unwrap().clone();
    let datore = payees.iter().find(|p| p["name"] == "Datore Test").unwrap();
    assert_eq!(datore["hidden"], true, "PAY.fHidden seeded");
    assert_eq!(datore["transaction_count"], 2, "TRN 1001 + 1005");

    // SIC mappings: ordered by code, categories resolved by name.
    let (status, body) = get(app.clone(), "/api/v1/owned/sic-mappings").await;
    assert_eq!(status, StatusCode::OK);
    let mappings = body.as_array().unwrap();
    assert_eq!(mappings.len(), 3);
    assert_eq!(mappings[0]["sic"], 5411);
    assert_eq!(mappings[0]["category_name"], "Alimentari");

    // Category create → 201, trimmed name, NULL provenance.
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/categories",
        serde_json::json!({"name": "  Trasporti  ", "parent_id": null, "tax": false}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["name"], "Trasporti");
    assert_eq!(body["source_id"], serde_json::Value::Null);
    let cat_id = body["id"].as_i64().unwrap();

    // Child create → the level is derived from the parent.
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/categories",
        serde_json::json!({"name": "Bus", "parent_id": cat_id, "tax": false}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["level"], 1);
    let child_id = body["id"].as_i64().unwrap();

    // Cycle (move into own subtree) → 400.
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/categories/{cat_id}"),
        serde_json::json!({"name": "Trasporti", "parent_id": child_id, "tax": false}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");

    // Unknown parent → 404; empty name → 400.
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/categories",
        serde_json::json!({"name": "X", "parent_id": 999, "tax": false}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/categories",
        serde_json::json!({"name": "   ", "parent_id": null, "tax": false}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");

    // Delete: referenced (transaction + child) → 409; unused → 204;
    // unknown → 404.
    let (status, body) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/categories/{}", alimentari["id"]),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "in_use");
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/categories/{cat_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "the child remains");
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/categories/{child_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/categories/{cat_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        "/api/v1/owned/categories/999",
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Payee write path: create → rename+hide → delete policy.
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/payees",
        serde_json::json!({"name": " Fornitore ", "hidden": false}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["name"], "Fornitore");
    let payee_id = body["id"].as_i64().unwrap();
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/payees/{payee_id}"),
        serde_json::json!({"name": "Fornitore Test", "hidden": true}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "Fornitore Test");
    assert_eq!(body["hidden"], true);
    let (status, body) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/payees/{}", datore["id"]),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "in_use");
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/payees/{payee_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

/// Issue #28 over HTTP: the group read model (counts), the write path
/// (201/200/204 + 400 + 404 + 409) and the category assignment —
/// including the partial-body path (`group_id` omitted = unassigned,
/// the `#[serde(default)]` contract).
#[tokio::test]
async fn owned_group_endpoints() {
    let app = fresh_app("groups");
    post(app.clone(), "/api/v1/owned/etl").await;

    // Read model: ordered by name, with the assigned-category and
    // direct-member transaction counts (Spese: Alimentari+Supermercato+
    // Tempo libero+Ristoranti = 4 categories; TRN 1000/1003/1004 = 3 —
    // no subtree roll-up).
    let (status, body) = get(app.clone(), "/api/v1/owned/groups").await;
    assert_eq!(status, StatusCode::OK);
    let groups = body.as_array().unwrap().clone();
    assert_eq!(groups.len(), 2);
    let names: Vec<&str> = groups.iter().map(|g| g["name"].as_str().unwrap()).collect();
    assert_eq!(names, vec!["Redditi", "Spese"]);
    let spese = groups.iter().find(|g| g["name"] == "Spese").unwrap();
    assert_eq!(spese["source_id"], 1);
    assert_eq!(spese["category_count"], 4);
    assert_eq!(spese["transaction_count"], 3, "no subtree roll-up");
    let redditi = groups.iter().find(|g| g["name"] == "Redditi").unwrap();
    assert_eq!(redditi["category_count"], 1);
    assert_eq!(redditi["transaction_count"], 2);

    // The ETL resolved the assignments: Alimentari → Spese, Viaggi
    // (hct NULL) → none.
    let (status, body) = get(app.clone(), "/api/v1/owned/categories").await;
    assert_eq!(status, StatusCode::OK);
    let cats = body.as_array().unwrap().clone();
    let group_of = |name: &str| {
        cats.iter()
            .find(|c| c["name"] == name)
            .unwrap()["group_id"]
            .as_i64()
    };
    assert_eq!(group_of("Alimentari"), Some(spese["id"].as_i64().unwrap()));
    assert_eq!(group_of("Viaggi"), None, "hct NULL → never inferred");

    // Create → 201 (trimmed name, no provenance, zero counts);
    // duplicate → 409 in_use; rename → 200; clashing rename → 409.
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/groups",
        serde_json::json!({"name": "  Utenze  "}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["name"], "Utenze");
    assert_eq!(body["source_id"], serde_json::Value::Null);
    assert_eq!(body["category_count"], 0);
    let group_id = body["id"].as_i64().unwrap();
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/groups",
        serde_json::json!({"name": "UTENZE"}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "in_use");
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/groups/{group_id}"),
        serde_json::json!({"name": "Bollette"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "Bollette");
    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/groups/{group_id}"),
        serde_json::json!({"name": "spese"}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/groups",
        serde_json::json!({"name": "   "}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");

    // Assign a category → the counts follow; an unknown group → 400;
    // a partial body without `group_id` unassigns (serde default).
    let alimentari_id = cats
        .iter()
        .find(|c| c["name"] == "Alimentari")
        .unwrap()["id"]
        .as_i64()
        .unwrap();
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/categories/{alimentari_id}"),
        serde_json::json!({
            "name": "Alimentari", "parent_id": null, "tax": false,
            "group_id": group_id
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["group_id"], group_id);
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/categories",
        serde_json::json!({"name": "Orfane", "parent_id": null, "tax": false, "group_id": 999}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "unknown group → 400");
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/categories/{alimentari_id}"),
        serde_json::json!({"name": "Alimentari", "parent_id": null, "tax": false}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["group_id"], serde_json::Value::Null, "serde default");

    // Delete → 204; the assigned category survives unassigned;
    // unknown group → 404.
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/categories",
        serde_json::json!({"name": "Trasporti", "parent_id": null, "tax": false, "group_id": group_id}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/groups/{group_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, body) = get(app.clone(), "/api/v1/owned/categories").await;
    assert_eq!(status, StatusCode::OK);
    let cats = body.as_array().unwrap().clone();
    let trasporti = cats.iter().find(|c| c["name"] == "Trasporti").unwrap();
    assert_eq!(trasporti["group_id"], serde_json::Value::Null, "unassigned");
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/groups/{group_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // Alimentari kept its own assignment through all of this.
    let (_, body) = get(app.clone(), "/api/v1/owned/categories").await;
    let cats = body.as_array().unwrap().clone();
    let alimentari = cats.iter().find(|c| c["name"] == "Alimentari").unwrap();
    assert_eq!(alimentari["group_id"], serde_json::Value::Null);
    assert_eq!(alimentari["name"], "Alimentari");
}

/// Issue #30 over HTTP: the classification read models (slot-ordered
/// dimensions, name-ordered items with recomputed levels and
/// assignment counts), the ETL assignment matrix on the ledger and
/// the register filter, plus the full write path (201/200/204 + 400
/// unknown dimension / cross-dimension parent / cycle + 404 + 409 +
/// the delete promotions).
#[tokio::test]
async fn owned_classification_endpoints() {
    let app = fresh_app("classifications");
    post(app.clone(), "/api/v1/owned/etl").await;

    // Read model: two dimensions ordered (slot IS NULL), slot, name —
    // Spese (slot 1) precedes Redditi (slot 2), with the DIRECT item
    // counts (Spese 4: Alimentari+Supermercato+Tempo libero+Ristoranti;
    // Redditi 1). Viaggi (hct NULL) is not an item.
    let (status, body) = get(app.clone(), "/api/v1/owned/classifications").await;
    assert_eq!(status, StatusCode::OK);
    let dims = body.as_array().unwrap().clone();
    assert_eq!(dims.len(), 2);
    let names: Vec<&str> = dims.iter().map(|d| d["name"].as_str().unwrap()).collect();
    assert_eq!(names, vec!["Spese", "Redditi"]);
    let spese = &dims[0];
    assert_eq!(spese["source_id"], 1);
    assert_eq!(spese["slot"], 1);
    assert_eq!(spese["item_count"], 4);
    let redditi = &dims[1];
    assert_eq!(redditi["source_id"], 2);
    assert_eq!(redditi["slot"], 2);
    assert_eq!(redditi["item_count"], 1);

    // Items ordered by name: Alimentari, Ristoranti, Stipendio,
    // Supermercato, Tempo libero — with the recomputed levels and the
    // per-item assignment counts through EITHER column.
    let (status, body) = get(app.clone(), "/api/v1/owned/classification-items").await;
    assert_eq!(status, StatusCode::OK);
    let items = body.as_array().unwrap().clone();
    assert_eq!(items.len(), 5, "Viaggi (hct NULL) is not an item");
    let item = |name: &str| {
        items
            .iter()
            .find(|i| i["name"] == name)
            .unwrap_or_else(|| panic!("item {name} must exist"))
            .clone()
    };
    let alimentari = item("Alimentari");
    assert_eq!(alimentari["classification_id"], spese["id"]);
    assert_eq!(alimentari["parent_id"], serde_json::Value::Null);
    assert_eq!(alimentari["level"], 0);
    assert_eq!(alimentari["assignment_count"], 1, "TRN 1000");
    let supermercato = item("Supermercato");
    assert_eq!(supermercato["parent_id"], alimentari["id"]);
    assert_eq!(supermercato["level"], 1);
    assert_eq!(supermercato["assignment_count"], 1, "TRN 1003");
    let stipendio = item("Stipendio");
    assert_eq!(stipendio["classification_id"], redditi["id"]);
    assert_eq!(stipendio["level"], 0);
    let tempo = item("Tempo libero");
    assert_eq!(tempo["assignment_count"], 0);

    // The ledger carries the ETL assignment matrix and the register
    // filters on it.
    let (_, body) = get(app.clone(), "/api/v1/owned/transactions").await;
    let txns = body["transactions"].as_array().unwrap().clone();
    let by_source = |source: i64| {
        txns.iter()
            .find(|t| t["source_id"] == serde_json::json!(source))
            .unwrap_or_else(|| panic!("TRN {source} must exist"))
            .clone()
    };
    assert_eq!(by_source(1000)["classification_1_id"], alimentari["id"]);
    assert_eq!(
        by_source(1000)["classification_2_id"],
        serde_json::Value::Null
    );
    assert_eq!(by_source(1001)["classification_2_id"], stipendio["id"]);
    assert_eq!(
        by_source(1002)["classification_1_id"],
        serde_json::Value::Null,
        "hcls1 = -1 sentinel"
    );
    assert_eq!(by_source(1003)["classification_1_id"], supermercato["id"]);
    assert_eq!(
        by_source(1006)["classification_1_id"],
        serde_json::Value::Null,
        "dangling handle (Viaggi is not an item) → never resolved"
    );
    let (status, body) = get(
        app.clone(),
        &format!(
            "/api/v1/owned/transactions?classification_1={}",
            alimentari["id"].as_i64().unwrap()
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["total"], 1);
    assert_eq!(body["transactions"][0]["source_id"], 1000);

    // Dimension write path: 201 (trimmed, no provenance, no slot, zero
    // items); duplicate → 409 in_use; rename → 200; blank → 400.
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/classifications",
        serde_json::json!({"name": "  Fatture  "}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["name"], "Fatture");
    assert_eq!(body["source_id"], serde_json::Value::Null);
    assert_eq!(body["slot"], serde_json::Value::Null);
    assert_eq!(body["item_count"], 0);
    let fatture_id = body["id"].as_i64().unwrap();
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/classifications",
        serde_json::json!({"name": "FATTURE"}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "in_use");
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/classifications/{fatture_id}"),
        serde_json::json!({"name": "Utenze"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "Utenze");
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/classifications",
        serde_json::json!({"name": "   "}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");

    // Item write path: unknown dimension → 400; cross-dimension parent
    // → 400; unknown parent → 404; same-dimension duplicate → 409;
    // a valid child lands at level 1.
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/classification-items",
        serde_json::json!({"name": "Luce", "classification_id": 999}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "unknown dimension → 400");
    assert_eq!(body["error"]["code"], "invalid_parameter");
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/classification-items",
        serde_json::json!({"name": "Cancello", "classification_id": fatture_id, "parent_id": alimentari["id"]}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "cross-dimension parent");
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/classification-items",
        serde_json::json!({"name": "Orfano", "classification_id": fatture_id, "parent_id": 998}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "unknown parent → 404");
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/classification-items",
        serde_json::json!({"name": "Affitto", "classification_id": fatture_id}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let affitto_id = body["id"].as_i64().unwrap();
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/classification-items",
        serde_json::json!({"name": "AFFITTO", "classification_id": fatture_id}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "in_use");
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/classification-items",
        serde_json::json!({"name": "Bollette", "classification_id": spese["id"], "parent_id": alimentari["id"]}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["level"], 1);
    let bollette_id = body["id"].as_i64().unwrap();
    // Cycle guard: move Bollette under its own child… it has none, so
    // move it under itself first (parent == id).
    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/classification-items/{bollette_id}"),
        serde_json::json!({"name": "Bollette", "classification_id": spese["id"], "parent_id": bollette_id}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "cycle guard");

    // Dimension delete: 409 while items exist, 204 once emptied.
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/classifications/{fatture_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "items still reference it");
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/classification-items/{bollette_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/classification-items/{affitto_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/classifications/{fatture_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/classifications/{fatture_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Item delete policy: the assigned transactions unassign (through
    // EITHER column) and the children promote to roots — never a
    // conflict. Alimentari owns TRN 1000 and the child Supermercato.
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/classification-items/{}", alimentari["id"].as_i64().unwrap()),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, body) = get(app.clone(), "/api/v1/owned/classification-items").await;
    let items = body.as_array().unwrap().clone();
    let supermercato = items.iter().find(|i| i["name"] == "Supermercato").unwrap();
    assert_eq!(supermercato["parent_id"], serde_json::Value::Null, "promoted");
    assert_eq!(supermercato["level"], 0);
    let (_, body) = get(app.clone(), "/api/v1/owned/transactions").await;
    let txns = body["transactions"].as_array().unwrap().clone();
    let trn1000 = txns
        .iter()
        .find(|t| t["source_id"] == serde_json::json!(1000))
        .unwrap();
    assert_eq!(trn1000["classification_1_id"], serde_json::Value::Null);
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        "/api/v1/owned/classification-items/998",
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

// ---------------------------------------------------------------------------
// Reports (Task 009)
// ---------------------------------------------------------------------------

/// Task 009 over HTTP: the annual endpoint mirrors `v_RENDCONTO_ANNUALE`
/// on the fixture — transfer legs (1001/1002, 1005/1006), the NULL-date
/// row (1006) excluded; Money's view sign convention (expenses ≤ 0).
#[tokio::test]
async fn owned_annual_reports_endpoint() {
    let app = fresh_app("annual");

    // Empty owned database → empty list, not an error.
    let (status, body) = get(app.clone(), "/api/v1/owned/reports/annual").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 0);

    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);
    let (status, body) = get(app.clone(), "/api/v1/owned/reports/annual").await;
    assert_eq!(status, StatusCode::OK);
    let reports = body.as_array().unwrap().clone();
    assert_eq!(reports.len(), 2, "newest year first: 2026 then 2001");

    let y2026 = &reports[0];
    assert_eq!(y2026["year"], 2026);
    assert_eq!(y2026["operations"], 2, "TRN 1000 (-50.25) + 1004 (-10.00)");
    assert_eq!(y2026["income"], 0.0);
    assert_eq!(y2026["expenses"], -60.25);
    assert_eq!(y2026["net"], -60.25);

    let y2001 = &reports[1];
    assert_eq!(y2001["year"], 2001);
    assert_eq!(y2001["operations"], 1, "TRN 1003 (spesa in lire)");
    assert_eq!(y2001["income"], 0.0);
    assert_eq!(y2001["expenses"], -97000.0);
    assert_eq!(y2001["net"], -97000.0);
}

/// A fresh owned database ETL-migrated from the fixture, returned
/// together with the router serving it — the issue #19 endpoint tests
/// compare the HTTP body against the **same** owned database read
/// directly through the service (REST == IPC parity).
fn reports_app(tag: &str) -> (axum::Router, OwnedDatabase) {
    let path = std::env::temp_dir().join(format!("xmoney-api-{tag}-{}.sqlite", std::process::id()));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
    }
    let owned = OwnedDatabase::open(&path).expect("owned database must open");
    let app = test_app_with(owned.clone());
    (app, owned)
}

/// The owned `currencies.id` of a source handle (the ETL assigns
/// autoincrement ids, so a handle is never an id).
fn owned_currency_id(owned: &OwnedDatabase, handle: i64) -> i64 {
    let conn = owned.connect().expect("owned connection");
    conn.query_row(
        "SELECT id FROM currencies WHERE source_id = ?1",
        [handle],
        |r| r.get(0),
    )
    .unwrap_or_else(|e| panic!("currency handle {handle} missing: {e}"))
}

/// Issue #19 over HTTP: the flow report's REST body is byte-identical
/// to the direct service call, the grouping axis is validated, and the
/// date window rejects a reversed range.
#[tokio::test]
async fn owned_report_activity_endpoint() {
    let (app, owned) = reports_app("report-activity");

    // Empty owned database → an empty report, not an error.
    let (status, body) = get(app.clone(), "/api/v1/owned/reports/activity").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["rows"].as_array().unwrap().len(), 0);
    assert_eq!(body["operations"], 0);
    assert_eq!(body["complete"], true, "no base currency → trivially complete");

    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);

    // REST == direct service (the same owned database, month grouping).
    let (status, http) = get(app.clone(), "/api/v1/owned/reports/activity").await;
    assert_eq!(status, StatusCode::OK);
    let q = ReportActivityQuery::new(None, None, None, None, None, None, None, None, None, None, None, None)
        .expect("query");
    let direct = serde_json::to_value(owned.report_activity(&q).expect("activity")).expect("json");
    assert_eq!(http, direct, "the REST body mirrors the service exactly");
    assert!(http["rows"].as_array().unwrap().len() > 0);

    // The category axis groups by label (one row per category).
    let (status, body) = get(app.clone(), "/api/v1/owned/reports/activity?group_by=category").await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["rows"].as_array().unwrap().len() > 0);
    assert!(body["rows"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["category_name"].is_string()));

    // A bad axis and a reversed range are 400s (the validation lives
    // in the query constructor, surfaced through the error envelope).
    let (status, _) = get(app.clone(), "/api/v1/owned/reports/activity?group_by=banana").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) =
        get(app.clone(), "/api/v1/owned/reports/activity?from=2026-02-01&to=2026-01-01").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

/// Issue #19 over HTTP: the position report's REST body mirrors the
/// service, the as-of date replays the ledger, and the base currency
/// converts each balance with the newest dated rate (an unrateable
/// currency stays `None` and flags the report incomplete).
#[tokio::test]
async fn owned_report_balances_endpoint() {
    let (app, owned) = reports_app("report-balances");

    // as_of is required: a missing one is a 400 (the portfolio
    // precedent — a position report is always a valuation at a date).
    let (status, _) = get(app.clone(), "/api/v1/owned/reports/balances").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Empty owned database at a date → an empty report, not an error.
    let (status, body) = get(app.clone(), "/api/v1/owned/reports/balances?as_of=2026-06-01").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["rows"].as_array().unwrap().len(), 0);

    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);

    // REST == direct service (no base currency).
    let (status, http) = get(app.clone(), "/api/v1/owned/reports/balances?as_of=2026-06-01").await;
    assert_eq!(status, StatusCode::OK);
    let q = ReportBalancesQuery::new(Some("2026-06-01".into()), None).expect("query");
    let direct = serde_json::to_value(owned.report_balances(&q).expect("balances")).expect("json");
    assert_eq!(http, direct);
    assert_eq!(http["complete"], true);

    // Base currency EUR: the ITL account converts (÷ the fixed
    // pre-euro rate), the TEST account has no rate → None + incomplete.
    let eur = owned_currency_id(&owned, 43);
    let uri = format!("/api/v1/owned/reports/balances?as_of=2026-06-01&base_currency={eur}");
    let (status, http) = get(app.clone(), &uri).await;
    assert_eq!(status, StatusCode::OK);
    let q = ReportBalancesQuery::new(Some("2026-06-01".into()), Some(eur)).expect("query");
    let direct = serde_json::to_value(owned.report_balances(&q).expect("balances")).expect("json");
    assert_eq!(http, direct);
    assert_eq!(http["complete"], false, "the TEST currency has no rate");

    let account = |name: &str| {
        http["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["account_name"] == name)
            .unwrap_or_else(|| panic!("account {name} missing"))
            .clone()
    };
    let lire = account("Test lire");
    assert_eq!(lire["closed"], true);
    assert!(lire["balance_base"].is_number(), "ITL converts at the dated rate");
    let altro = account("Test altro");
    assert!(
        altro["balance_base"].is_null(),
        "the TEST currency has no rate → None"
    );
}

/// Issue #20 over HTTP: the net-worth snapshot's REST body mirrors the
/// direct service call (without and with a base currency), the as-of
/// date is required and an empty owned database is an empty report,
/// not an error.
#[tokio::test]
async fn owned_report_net_worth_endpoint() {
    let (app, owned) = reports_app("net-worth");

    // as_of is required (the position-report precedent).
    let (status, _) = get(app.clone(), "/api/v1/owned/reports/net-worth").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Empty owned database → zero rows, zero totals.
    let (status, body) = get(app.clone(), "/api/v1/owned/reports/net-worth?as_of=2026-06-01").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["rows"].as_array().unwrap().len(), 0);
    assert_eq!(body["net_worth"], 0.0); // an f64 figure, not an integer
    assert_eq!(body["complete"], true);

    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);

    // REST == direct service (no base currency).
    let (status, http) = get(app.clone(), "/api/v1/owned/reports/net-worth?as_of=2026-06-01").await;
    assert_eq!(status, StatusCode::OK);
    let q = ReportNetWorthQuery::new(Some("2026-06-01".into()), None).expect("query");
    let direct = serde_json::to_value(owned.report_net_worth(&q).expect("net worth")).expect("json");
    assert_eq!(http, direct, "the REST body mirrors the service exactly");
    assert!(http["rows"].as_array().unwrap().len() > 0);
    assert_eq!(http["complete"], true);

    // Base currency EUR: the fixture's TEST currency has no rate →
    // the legs stay out and the report flags incomplete (the
    // balances precedent).
    let eur = owned_currency_id(&owned, 43);
    let uri = format!("/api/v1/owned/reports/net-worth?as_of=2026-06-01&base_currency={eur}");
    let (status, http) = get(app.clone(), &uri).await;
    assert_eq!(status, StatusCode::OK);
    let q = ReportNetWorthQuery::new(Some("2026-06-01".into()), Some(eur)).expect("query");
    let direct = serde_json::to_value(owned.report_net_worth(&q).expect("net worth")).expect("json");
    assert_eq!(http, direct);
    assert_eq!(http["base_currency_id"], eur);
    assert_eq!(http["complete"], false, "the TEST currency has no rate");
}

/// Issue #20 over HTTP: the history grid's REST body mirrors the
/// direct service call, the partial month is struck AT `to` and the
/// range validation surfaces as 400s.
#[tokio::test]
async fn owned_report_net_worth_history_endpoint() {
    let (app, owned) = reports_app("net-worth-history");

    // `to` is required; a reversed range is a 400 (the query
    // constructor's validation, surfaced through the error envelope).
    let (status, _) = get(app.clone(), "/api/v1/owned/reports/net-worth/history").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) =
        get(app.clone(), "/api/v1/owned/reports/net-worth/history?from=2026-03-01&to=2026-01-01")
            .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Empty owned database → the coverage start falls back to the
    // month of `to`: one honest bar, capped AT `to` (its month end
    // lies past the cap).
    let (status, body) =
        get(app.clone(), "/api/v1/owned/reports/net-worth/history?to=2026-02-15").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["from"], "2026-02-01");
    assert_eq!(body["points"].as_array().unwrap().len(), 1);
    assert_eq!(body["points"][0]["period"], "2026-02");
    assert_eq!(body["points"][0]["as_of"], "2026-02-15");

    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);

    // REST == direct service over a three-month window: the month
    // ends are struck at their ISO end, the last one AT `to`.
    let (status, http) =
        get(app.clone(), "/api/v1/owned/reports/net-worth/history?from=2026-01-01&to=2026-03-31")
            .await;
    assert_eq!(status, StatusCode::OK);
    let q = ReportNetWorthHistoryQuery::new(
        Some("2026-01-01".into()),
        Some("2026-03-31".into()),
        None,
    )
    .expect("query");
    let direct =
        serde_json::to_value(owned.report_net_worth_history(&q).expect("history")).expect("json");
    assert_eq!(http, direct);
    let points = http["points"].as_array().unwrap();
    assert_eq!(points.len(), 3);
    assert_eq!(points[0]["as_of"], "2026-01-31");
    assert_eq!(points[2]["as_of"], "2026-03-31"); // the month end IS `to`
}

/// Issue #21 over HTTP: the account-balances report mirrors the
/// direct service call, the fixture's kinds partition into the
/// ordered groups (the empty credit group is dropped) and the
/// base-currency run flags the fixture's rate-less TEST currency.
#[tokio::test]
async fn owned_report_account_balances_endpoint() {
    let (app, owned) = reports_app("acct-balances");

    // as_of is required (the net-worth precedent).
    let (status, _) = get(app.clone(), "/api/v1/owned/reports/account-balances").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Empty owned database → no groups, zero totals (never an error).
    let (status, body) =
        get(app.clone(), "/api/v1/owned/reports/account-balances?as_of=2026-06-01").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["groups"].as_array().unwrap().len(), 0);
    assert_eq!(body["net_worth"], 0.0);
    assert_eq!(body["complete"], true);

    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);

    // REST == direct service (no base currency).
    let (status, http) =
        get(app.clone(), "/api/v1/owned/reports/account-balances?as_of=2026-06-01").await;
    assert_eq!(status, StatusCode::OK);
    let q = ReportAccountBalancesQuery::new(Some("2026-06-01".into()), None).expect("query");
    let direct =
        serde_json::to_value(owned.report_account_balances(&q).expect("balances")).expect("json");
    assert_eq!(http, direct, "the REST body mirrors the service exactly");

    // The fixture's four kinds (bank/cash/investment/other) produce
    // three groups — the empty credit group is dropped — in the fixed
    // order, each carrying its rows and subtotals.
    let groups = http["groups"].as_array().unwrap();
    let keys: Vec<&str> = groups.iter().map(|g| g["group"].as_str().unwrap()).collect();
    assert_eq!(keys, vec!["bank_cash", "investment", "other"]);
    for group in groups {
        assert!(!group["rows"].as_array().unwrap().is_empty());
        assert!(group["value_base"].is_null(), "no base asked");
    }
    // The group subtotals never contradict the report totals: Σ the
    // groups' rows is the snapshot's unconverted partition.
    let row_total: f64 = groups
        .iter()
        .flat_map(|g| g["rows"].as_array().unwrap())
        .map(|row| row["value"].as_f64().unwrap())
        .sum();
    assert!((row_total - http["net_worth"].as_f64().unwrap()).abs() < 1e-9);

    // Base currency EUR: the fixture's TEST currency has no rate →
    // the report flags incomplete (the net-worth precedent).
    let eur = owned_currency_id(&owned, 43);
    let uri = format!("/api/v1/owned/reports/account-balances?as_of=2026-06-01&base_currency={eur}");
    let (status, http) = get(app.clone(), &uri).await;
    assert_eq!(status, StatusCode::OK);
    let q = ReportAccountBalancesQuery::new(Some("2026-06-01".into()), Some(eur)).expect("query");
    let direct =
        serde_json::to_value(owned.report_account_balances(&q).expect("balances")).expect("json");
    assert_eq!(http, direct);
    assert_eq!(http["base_currency_id"], eur);
    assert_eq!(http["complete"], false, "the TEST currency has no rate");
}

/// Issue #21 over HTTP: the account-history report mirrors the direct
/// service call, the repeatable `accounts` selection keeps the request
/// order, an unknown id is a 400 and the empty database is one honest
/// bar with no series.
#[tokio::test]
async fn owned_report_account_history_endpoint() {
    let (app, owned) = reports_app("acct-history");

    // `to` is required; a reversed range is a 400 (the query
    // constructor's validation, surfaced through the error envelope).
    let (status, _) = get(app.clone(), "/api/v1/owned/reports/account-history").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) =
        get(app.clone(), "/api/v1/owned/reports/account-history?from=2026-03-01&to=2026-01-01")
            .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Empty owned database → the coverage start falls back to the
    // month of `to`: one honest bar, capped AT `to`, no series.
    let (status, body) =
        get(app.clone(), "/api/v1/owned/reports/account-history?to=2026-02-15").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["from"], "2026-02-01");
    assert_eq!(body["series"].as_array().unwrap().len(), 0);

    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);

    // An unknown account id is a 400 invalid_parameter.
    let (status, body) =
        get(app.clone(), "/api/v1/owned/reports/account-history?accounts=99&to=2026-02-15").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");

    // The owned ids in source order (the ETL assigns autoincrement
    // ids, like the currencies).
    let ids: Vec<i64> = {
        let conn = owned.connect().expect("owned connection");
        let mut stmt = conn.prepare("SELECT id FROM accounts ORDER BY source_id").expect("stmt");
        stmt.query_map([], |r| r.get(0))
            .expect("rows")
            .map(|r| r.expect("id"))
            .collect()
    };
    assert_eq!(ids.len(), 4);

    // REST == direct service (empty selection = every account).
    let (status, http) =
        get(app.clone(), "/api/v1/owned/reports/account-history?from=2026-01-01&to=2026-03-31")
            .await;
    assert_eq!(status, StatusCode::OK);
    let q = ReportAccountHistoryQuery::new(
        vec![],
        Some("2026-01-01".into()),
        Some("2026-03-31".into()),
        None,
    )
    .expect("query");
    let direct =
        serde_json::to_value(owned.report_account_history(&q).expect("history")).expect("json");
    assert_eq!(http, direct);
    let series = http["series"].as_array().unwrap();
    assert_eq!(series.len(), 4, "one series per account, none for the bucket");
    let points = series[0]["points"].as_array().unwrap();
    assert_eq!(points.len(), 3);
    assert_eq!(points[0]["as_of"], "2026-01-31");
    assert_eq!(points[2]["as_of"], "2026-03-31"); // the month end IS `to`

    // The comma-separated selection keeps the REQUEST order (ids[1]
    // before ids[0]).
    let uri = format!(
        "/api/v1/owned/reports/account-history?accounts={},{}&from=2026-01-01&to=2026-03-31",
        ids[1], ids[0]
    );
    let (status, http) = get(app.clone(), &uri).await;
    assert_eq!(status, StatusCode::OK, "uri: {uri}");
    let selected = http["series"].as_array().unwrap();
    assert_eq!(selected.len(), 2);
    assert_eq!(selected[0]["account_id"], ids[1]);
    assert_eq!(selected[1]["account_id"], ids[0]);
}

// ---------------------------------------------------------------------------
// Recurrences & schedule (Task 010)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn owned_recurrence_flow() {
    let app = fresh_app("recurrence");

    // Empty owned database → empty list, not an error.
    let (status, body) = get(app.clone(), "/api/v1/owned/recurrences").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 0);

    // The ETL backfilled the fixture's two families (rows 1001 frq 3
    // and 1004 frq 5): one rule each, anchored at the family's last
    // transaction (ADR-021's best-effort mapping).
    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);
    let (_, body) = get(app.clone(), "/api/v1/owned/recurrences").await;
    let recurrences = body.as_array().unwrap().clone();
    assert_eq!(recurrences.len(), 2);
    let find = |frequency: &str| {
        recurrences
            .iter()
            .find(|r| r["frequency"] == frequency)
            .unwrap_or_else(|| panic!("recurrence {frequency} missing"))
            .clone()
    };
    let salary = find("monthly");
    assert_eq!(salary["source_id"], 1001);
    assert_eq!(salary["start_date"], "2026-02-01");
    assert_eq!(salary["amount"], 1500.0);
    assert_eq!(salary["payee_name"], "Datore Test");
    assert_eq!(salary["category_name"], "Stipendio");
    assert_eq!(salary["paused"], false);
    let investment = find("yearly");
    assert_eq!(investment["source_id"], 1004);
    assert_eq!(investment["start_date"], "2026-04-20");
    assert_eq!(investment["amount"], -10.0);
    assert_eq!(investment["category_name"], "Alimentari");

    // Occurrences: the grid materialises lazily — pending rows exist,
    // ordered oldest first, every field resolved from the rule.
    let (status, body) = get(app.clone(), "/api/v1/owned/occurrences").await;
    assert_eq!(status, StatusCode::OK);
    let occurrences = body.as_array().unwrap().clone();
    assert!(!occurrences.is_empty());
    assert!(occurrences
        .iter()
        .all(|o| o["status"] == "pending" && o["transaction_id"].is_null()));
    let dates: Vec<String> = occurrences
        .iter()
        .map(|o| o["due_date"].as_str().unwrap().to_string())
        .collect();
    let mut sorted = dates.clone();
    sorted.sort();
    assert_eq!(dates, sorted, "oldest first");
    let first = &occurrences[0];
    assert!(first["account_name"].is_string());
    assert!(first["amount"].is_number());

    // Record once (BIL-001): the transaction is user-created
    // (`source_id` NULL) and starts `uncleared`.
    let first_id = first["id"].as_i64().unwrap();
    let (status, body) = post(app.clone(), &format!("/api/v1/owned/occurrences/{first_id}/record")).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["source_id"], serde_json::Value::Null);
    assert_eq!(body["status"], "uncleared");
    assert_eq!(body["date"], first["due_date"]);
    assert_eq!(body["memo"], first["memo"]);
    // The occurrence is now recorded.
    let (status, body) = get(app.clone(), "/api/v1/owned/occurrences").await;
    assert_eq!(status, StatusCode::OK);
    let recorded = body
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["id"] == first_id)
        .unwrap()
        .clone();
    assert_eq!(recorded["status"], "recorded");
    assert!(recorded["transaction_id"].as_i64().is_some());
    // Issue #34: recording again is IDEMPOTENT — the same transaction
    // comes back (201), never a second one (the status re-check and
    // the insert commit atomically).
    let txn_id = recorded["transaction_id"].as_i64().unwrap();
    let (status, retry) =
        post(app.clone(), &format!("/api/v1/owned/occurrences/{first_id}/record")).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(retry["id"], txn_id, "a double click re-posts the same transaction");
    // …and the recording cleared the estimate marker.
    assert_eq!(recorded["estimated"], false);

    // Skip (BIL-001's missed payments): a pending occurrence flips to
    // skipped and stays visible; a recorded one is terminal (409).
    let other = occurrences
        .iter()
        .find(|o| o["id"] != first_id && o["status"] == "pending")
        .unwrap()
        .clone();
    let other_id = other["id"].as_i64().unwrap();
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/occurrences/{other_id}"),
        serde_json::json!({ "status": "skipped" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "skipped");
    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/occurrences/{other_id}"),
        serde_json::json!({ "due_date": "2027-01-01" }),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "the grid already owns 2027-01-01");
    // …but an un-skip is allowed (pending ⇄ skipped).
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/occurrences/{other_id}"),
        serde_json::json!({ "status": "pending" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "pending");

    // Move a pending occurrence; a clash with the grid is a conflict.
    let movable = occurrences
        .iter()
        .find(|o| o["id"] != first_id && o["id"] != other_id)
        .unwrap()
        .clone();
    let movable_id = movable["id"].as_i64().unwrap();
    let moved_to = movable["due_date"].as_str().unwrap().to_string();
    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/occurrences/{movable_id}"),
        serde_json::json!({ "due_date": moved_to }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "same date is not a clash");
    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/occurrences/{movable_id}"),
        serde_json::json!({ "due_date": first["due_date"] }),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "the recorded date is taken");

    // Pause hides the rule's occurrences; resume re-materialises them.
    let rid = salary["id"].as_i64().unwrap();
    let (status, body) = post(app.clone(), &format!("/api/v1/owned/recurrences/{rid}/pause")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["paused"], true);
    let (_, body) = get(app.clone(), "/api/v1/owned/occurrences").await;
    assert!(body
        .as_array()
        .unwrap()
        .iter()
        .all(|o| o["recurrence_id"] != rid));
    let (status, body) = post(app.clone(), &format!("/api/v1/owned/recurrences/{rid}/resume")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["paused"], false);
    let (_, body) = get(app.clone(), "/api/v1/owned/occurrences").await;
    assert!(body
        .as_array()
        .unwrap()
        .iter()
        .any(|o| o["recurrence_id"] == rid));

    // User-created rule: validation, then the grid appears.
    let (_, accounts) = get(app.clone(), "/api/v1/owned/accounts").await;
    let account_id = accounts
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["source_id"] == 1)
        .unwrap()["id"]
        .as_i64()
        .unwrap();
    let input = serde_json::json!({
        "account_id": account_id,
        "category_id": null,
        "payee_id": null,
        "amount": 42.5,
        "vat": null,
        "memo": "abbonamento test",
        "frequency": "monthly",
        "start_date": "2026-06-01",
        "end_date": null
    });
    let (status, body) = send_json(app.clone(), "POST", "/api/v1/owned/recurrences", input.clone()).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["source_id"], serde_json::Value::Null);
    assert_eq!(body["memo"], "abbonamento test");
    let rid2 = body["id"].as_i64().unwrap();
    let bad = serde_json::json!({
        "account_id": account_id,
        "category_id": null,
        "payee_id": null,
        "amount": 1.0,
        "vat": null,
        "memo": null,
        "frequency": "monthly",
        "start_date": "2026-06-01",
        "end_date": "2026-05-01"
    });
    let (status, body) = send_json(app.clone(), "POST", "/api/v1/owned/recurrences", bad).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");
    let (_, body) = get(app.clone(), "/api/v1/owned/occurrences").await;
    assert!(body
        .as_array()
        .unwrap()
        .iter()
        .any(|o| o["recurrence_id"] == rid2));
    // Delete cascades the occurrences.
    let (status, _) = send_json(app.clone(), "DELETE", &format!("/api/v1/owned/recurrences/{rid2}"), serde_json::json!(null)).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, body) = get(app.clone(), "/api/v1/owned/recurrences").await;
    assert_eq!(body.as_array().unwrap().len(), 2);
    let (status, _) = get(app.clone(), &format!("/api/v1/owned/occurrences?account={account_id}")).await;
    assert_eq!(status, StatusCode::OK, "account filter");

    // Projection (BIL-002): opening + scheduled flows + closing, and
    // the required-parameters validation.
    let (status, body) = get(
        app.clone(),
        &format!("/api/v1/owned/projection?account={account_id}&from=2026-01-01&to=2026-12-31"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account_id"], account_id);
    assert_eq!(body["from"], "2026-01-01");
    assert_eq!(body["to"], "2026-12-31");
    assert!(body["opening"].is_number());
    assert!(body["closing"].is_number());
    assert!(body["items"].as_array().unwrap().iter().all(|i| i["amount"].is_number()));
    let (status, body) = get(app.clone(), "/api/v1/owned/projection?from=2026-01-01").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");
    let (status, _) = get(app.clone(), "/api/v1/owned/occurrences?from=2026-02-01&to=2026-01-01").await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "reversed range");
}

// ---------------------------------------------------------------------------
// One-off items & occurrence review (issue #34)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn owned_one_off_and_review_flow() {
    let app = fresh_app("oneoff");
    let (_, _) = post(app.clone(), "/api/v1/owned/etl").await;

    // The fixture's handles: account 1 (EUR) / 3 (ITL), payee 101,
    // category 10 — resolved to owned ids through the read models.
    let (_, accounts) = get(app.clone(), "/api/v1/owned/accounts").await;
    let account_of = |source_id: i64| {
        accounts
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["source_id"] == source_id)
            .unwrap()["id"]
            .as_i64()
            .unwrap()
    };
    let account_eur = account_of(1);
    let account_itl = account_of(3);
    let (_, payees) = get(app.clone(), "/api/v1/owned/payees").await;
    let payee_id = payees
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["source_id"] == 101)
        .unwrap()["id"]
        .as_i64()
        .unwrap();
    let (_, categories) = get(app.clone(), "/api/v1/owned/categories").await;
    let category_id = categories
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["source_id"] == 10)
        .unwrap()["id"]
        .as_i64()
        .unwrap();
    let rule = |account: i64, amount: f64, memo: &str, start: &str| {
        serde_json::json!({
            "account_id": account,
            "category_id": null,
            "payee_id": null,
            "amount": amount,
            "vat": null,
            "memo": memo,
            "frequency": "once",
            "start_date": start,
            "end_date": null
        })
    };
    let occurrences_of = |rid: i64| {
        let app = app.clone();
        async move {
            let (_, body) = get(app, "/api/v1/owned/occurrences").await;
            body.as_array()
                .unwrap()
                .iter()
                .filter(|o| o["recurrence_id"] == rid)
                .cloned()
                .collect::<Vec<_>>()
        }
    };

    // A one-off rule: the grid IS the single due date — no repeats,
    // and a past date stays visible (the once branch ignores the
    // −60 d lookback; only the horizon gates it).
    let (status, body) =
        send_json(app.clone(), "POST", "/api/v1/owned/recurrences", rule(account_eur, 42.5, "una tantum", "2026-06-01")).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["frequency"], "once");
    assert_eq!(body["source_id"], serde_json::Value::Null);
    let rid = body["id"].as_i64().unwrap();
    let mine = occurrences_of(rid).await;
    assert_eq!(mine.len(), 1, "a once rule owns exactly one occurrence");
    let occ = &mine[0];
    assert_eq!(occ["due_date"], "2026-06-01");
    assert_eq!(occ["status"], "pending");
    assert_eq!(occ["estimated"], true, "fresh occurrences carry the estimate");
    assert_eq!(occ["account_id"], account_eur);
    let occ_id = occ["id"].as_i64().unwrap();

    // Review: override every field and confirm. The currency follows
    // the overridden account (ITL here).
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/occurrences/{occ_id}"),
        serde_json::json!({
            "account_id": account_itl,
            "category_id": category_id,
            "payee_id": payee_id,
            "amount": 99.99,
            "memo": "revisionata",
            "confirmed": true
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["estimated"], false);
    assert_eq!(body["account_id"], account_itl);
    assert_eq!(body["currency_iso"], "ITL", "the currency follows the override");
    assert_eq!(body["amount"], 99.99);
    assert_eq!(body["memo"], "revisionata");
    assert_eq!(body["category_name"], "Alimentari");
    assert_eq!(body["payee_name"], "Datore Test");

    // Unknown override handles are rejected BEFORE any write (400,
    // the rule's guard spelling); an empty body is a 400 too.
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/occurrences/{occ_id}"),
        serde_json::json!({ "category_id": 999 }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");
    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/occurrences/{occ_id}"),
        serde_json::json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // The projection reflects the override while the occurrence is
    // still pending (the COALESCE'd amount, under the overridden
    // account — a recorded occurrence leaves the projection for the
    // ledger, so this runs BEFORE `record`).
    let (status, body) = get(
        app.clone(),
        &format!("/api/v1/owned/projection?account={account_itl}&from=2026-01-01&to=2026-12-31"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let items = body["items"].as_array().unwrap();
    assert!(
        items.iter().any(|i| i["amount"] == 99.99 && i["due_date"] == "2026-06-01"),
        "the reviewed occurrence projects under the overridden account"
    );

    // Record: the transaction carries the REVIEWED figures, and a
    // retry re-posts the same transaction (idempotent).
    let (status, body) = post(app.clone(), &format!("/api/v1/owned/occurrences/{occ_id}/record")).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["account_id"], account_itl);
    assert_eq!(body["amount"], 99.99);
    assert_eq!(body["date"], "2026-06-01");
    assert_eq!(body["memo"], "revisionata");
    let txn_id = body["id"].as_i64().unwrap();
    let (status, retry) = post(app.clone(), &format!("/api/v1/owned/occurrences/{occ_id}/record")).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(retry["id"], txn_id, "a double click re-posts the same transaction");

    // A PENDING review survives a rule edit without an anchor change
    // (the two-tier drop policy); an untouched pending row re-syncs.
    let (status, body) = send_json(app.clone(), "POST", "/api/v1/owned/recurrences", rule(account_eur, 10.0, "bollettino", "2026-08-01")).await;
    assert_eq!(status, StatusCode::CREATED);
    let rid2 = body["id"].as_i64().unwrap();
    let occ2_id = occurrences_of(rid2).await[0]["id"].as_i64().unwrap();
    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/occurrences/{occ2_id}"),
        serde_json::json!({ "amount": 12.34, "confirmed": true }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    // Edit the rule WITHOUT moving the anchor (memo only).
    let (_, before) = get(app.clone(), "/api/v1/owned/recurrences").await;
    let rule2 = before
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == rid2)
        .unwrap()
        .clone();
    let mut edited = rule2.clone();
    edited["memo"] = serde_json::json!("bollettino editato");
    let (status, _) = send_json(app.clone(), "PATCH", &format!("/api/v1/owned/recurrences/{rid2}"), edited).await;
    assert_eq!(status, StatusCode::OK);
    let mine2 = occurrences_of(rid2).await;
    assert_eq!(mine2.len(), 1);
    assert_eq!(mine2[0]["id"], occ2_id, "the reviewed row survives the edit");
    assert_eq!(mine2[0]["estimated"], false);
    assert_eq!(mine2[0]["amount"], 12.34);

    // An anchor change drops EVERY pending row (reviewed ones
    // included) and re-materialises the grid on the new date.
    let (status, body) = send_json(app.clone(), "POST", "/api/v1/owned/recurrences", rule(account_eur, 5.0, "rittiro", "2026-09-01")).await;
    assert_eq!(status, StatusCode::CREATED);
    let rid3 = body["id"].as_i64().unwrap();
    let occ3_id = occurrences_of(rid3).await[0]["id"].as_i64().unwrap();
    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/occurrences/{occ3_id}"),
        serde_json::json!({ "amount": 7.5, "confirmed": true }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, before) = get(app.clone(), "/api/v1/owned/recurrences").await;
    let rule3 = before
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == rid3)
        .unwrap()
        .clone();
    let mut reanchored = rule3.clone();
    reanchored["start_date"] = serde_json::json!("2026-10-01");
    let (status, _) = send_json(app.clone(), "PATCH", &format!("/api/v1/owned/recurrences/{rid3}"), reanchored).await;
    assert_eq!(status, StatusCode::OK);
    let mine3 = occurrences_of(rid3).await;
    assert_eq!(mine3.len(), 1, "the once rule re-anchors onto its own rule");
    assert_eq!(mine3[0]["id"], occ3_id);
    assert_eq!(mine3[0]["due_date"], "2026-10-01");
    assert_eq!(mine3[0]["estimated"], true, "the re-anchored row is fresh");

    // A bare due-date move (no overrides, still estimated) is still
    // dropped by a rule edit — the review dialog is the UI path for
    // dates, and it confirms.
    let (status, body) = send_json(app.clone(), "POST", "/api/v1/owned/recurrences", rule(account_eur, 3.0, "fideiussione", "2026-11-01")).await;
    assert_eq!(status, StatusCode::CREATED);
    let rid4 = body["id"].as_i64().unwrap();
    let occ4_id = occurrences_of(rid4).await[0]["id"].as_i64().unwrap();
    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/occurrences/{occ4_id}"),
        serde_json::json!({ "due_date": "2026-11-15" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, before) = get(app.clone(), "/api/v1/owned/recurrences").await;
    let rule4 = before
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == rid4)
        .unwrap()
        .clone();
    let mut edited4 = rule4.clone();
    edited4["memo"] = serde_json::json!("fideiussione v2");
    let (status, _) = send_json(app.clone(), "PATCH", &format!("/api/v1/owned/recurrences/{rid4}"), edited4).await;
    assert_eq!(status, StatusCode::OK);
    let mine4 = occurrences_of(rid4).await;
    assert_eq!(mine4.len(), 1);
    assert_eq!(mine4[0]["due_date"], "2026-11-01", "the untouched move re-synced");
}

// ---------------------------------------------------------------------------
// Budgets (Task 011)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn owned_budget_flow() {
    let app = fresh_app("budgets");

    // Empty owned database → empty list, not an error.
    let (status, body) = get(app.clone(), "/api/v1/owned/budgets").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 0);

    // The ETL seeds the fixture's two budgets (BGT 1 named + dated,
    // BGT 2 control-character-only → NULL name) and their three lines.
    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);
    let (_, body) = get(app.clone(), "/api/v1/owned/budgets").await;
    let budgets = body.as_array().unwrap().clone();
    assert_eq!(budgets.len(), 2);
    let b1 = &budgets[0];
    assert_eq!(b1["source_id"], 1);
    assert_eq!(b1["name"], "Budget test 2026");
    assert_eq!(b1["start_date"], "2026-01-01");
    assert_eq!(b1["end_date"], "2026-12-31");
    let items = b1["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["source_id"], 10);
    assert_eq!(items[0]["category_name"], "Alimentari");
    assert_eq!(items[0]["monthly"], 300.0);
    assert_eq!(items[1]["category_id"], serde_json::Value::Null);
    assert_eq!(items[1]["occasional"], 50.0);
    assert!(budgets[1]["name"].is_null(), "control-char name → NULL");

    // Variance (BUD-001): months touched = 12; the Alimentari line
    // plans 300 × 12 = 3600 and the ledger spent −60.25 inside the
    // period (TRN 1000 + TRN 1004 — the transfer legs and NULL dates
    // never reach it) → variance 3539.75 (positive = within budget).
    let b1_id = b1["id"].as_i64().unwrap();
    let (status, body) = get(app.clone(), &format!("/api/v1/owned/budgets/{b1_id}/variance")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["budget_id"], b1_id);
    assert_eq!(body["months"], 12);
    let vit = body["items"].as_array().unwrap();
    assert_eq!(vit.len(), 2);
    assert_eq!(vit[0]["category_name"], "Alimentari");
    assert_eq!(vit[0]["planned"], 3600.0);
    assert_eq!(vit[0]["actual"], -60.25);
    assert_eq!(vit[0]["variance"], 3539.75);
    // The uncategorised line: plan only, no comparison.
    assert_eq!(vit[1]["planned"], 50.0);
    assert!(vit[1]["actual"].is_null());
    assert!(vit[1]["variance"].is_null());
    assert_eq!(body["planned_total"], 3650.0);
    assert_eq!(body["actual_total"], -60.25);
    assert_eq!(body["variance_total"], 3589.75);

    // The dateless budget reports the plan alone (nothing to compare).
    let b2_id = budgets[1]["id"].as_i64().unwrap();
    let (_, body) = get(app.clone(), &format!("/api/v1/owned/budgets/{b2_id}/variance")).await;
    assert!(body["months"].is_null());
    assert!(body["items"]
        .as_array()
        .unwrap()
        .iter()
        .all(|i| i["planned"].is_null() && i["actual"].is_null()));

    // The write path: create (trimmed name, NULL source_id), reject a
    // reversed period and a negative amount, update, delete.
    let input = serde_json::json!({
        "name": "  Bilancio prova  ",
        "start_date": "2026-01-01",
        "end_date": "2026-12-31"
    });
    let (status, body) = send_json(app.clone(), "POST", "/api/v1/owned/budgets", input).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["name"], "Bilancio prova", "name must be trimmed");
    assert_eq!(body["source_id"], serde_json::Value::Null);
    let new_id = body["id"].as_i64().unwrap();

    let reversed = serde_json::json!({
        "name": null, "start_date": "2026-12-01", "end_date": "2026-01-01"
    });
    let (status, body) =
        send_json(app.clone(), "POST", "/api/v1/owned/budgets", reversed).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");

    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/budgets/{new_id}"),
        serde_json::json!({"name": "Bilancio prova 2", "start_date": null, "end_date": null}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "Bilancio prova 2");
    assert!(body["start_date"].is_null());

    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/budgets/{new_id}"),
        serde_json::json!({"name": null, "start_date": "2026-02-01", "end_date": "2026-01-01"}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "reversed period on update");

    let (status, _) = get(app.clone(), &format!("/api/v1/owned/budgets/9999/variance")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // The line write path: budget_id/category_id are owned handles,
    // negative amounts are rejected, an unknown category is too.
    let line = serde_json::json!({
        "budget_id": new_id, "category_id": null, "monthly": 120.5, "occasional": 0.0
    });
    let (status, body) =
        send_json(app.clone(), "POST", "/api/v1/owned/budget-items", line).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["source_id"], serde_json::Value::Null);
    assert_eq!(body["budget_id"], new_id);
    assert_eq!(body["monthly"], 120.5);
    let line_id = body["id"].as_i64().unwrap();

    let negative = serde_json::json!({
        "budget_id": new_id, "category_id": null, "monthly": -1.0, "occasional": 0.0
    });
    let (status, body) =
        send_json(app.clone(), "POST", "/api/v1/owned/budget-items", negative).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");

    let unknown_budget = serde_json::json!({
        "budget_id": 9999, "category_id": null, "monthly": 1.0, "occasional": 0.0
    });
    let (status, _) =
        send_json(app.clone(), "POST", "/api/v1/owned/budget-items", unknown_budget).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "unknown budget handle");

    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/budget-items/{line_id}"),
        serde_json::json!({
            "budget_id": new_id, "category_id": null, "monthly": 130.0, "occasional": 10.0
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["monthly"], 130.0);
    assert_eq!(body["occasional"], 10.0);

    // Deleting the line leaves the budget; deleting the budget
    // cascades whatever lines remain.
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/budget-items/{line_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, body) = get(app.clone(), "/api/v1/owned/budgets").await;
    let nb = body
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == new_id)
        .unwrap()
        .clone();
    assert_eq!(nb["items"].as_array().unwrap().len(), 0);
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/budgets/{new_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = get(app.clone(), &format!("/api/v1/owned/budgets/{new_id}/variance")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Re-run policy (ADR-022): the seed-once budget keeps the user's
    // name/period; the source items re-sync wholesale; the reconcile
    // counts only the migrated rows — `report.ok` stays true.
    let (status, body) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true, "reconcile after a user budget exists");
    let (_, body) = get(app.clone(), "/api/v1/owned/budgets").await;
    let seeded = body
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["source_id"] == 1)
        .unwrap()
        .clone();
    assert_eq!(seeded["name"], "Budget test 2026", "seed-once: never clobbered");
}

// ---------------------------------------------------------------------------
// Investments & portfolios (Task 012)
// ---------------------------------------------------------------------------

/// The whole Task 012 surface over the fixture: the securities
/// registry (watchlist + bond fields), the positions (with the
/// account-less row), the as-of valuation (fresh/stale/missing quotes,
/// cost allocation, the ITL→EUR conversion), the manual price entries
/// and the investment-transaction expansion — plus the position
/// write path's 400/404 guards.
#[tokio::test]
async fn owned_investment_flow() {
    let app = fresh_app("invest");
    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);

    // -- Securities: the registry carries the watchlist + bond fields.
    let (status, body) = get(app.clone(), "/api/v1/owned/securities").await;
    assert_eq!(status, StatusCode::OK);
    let securities = body.as_array().unwrap();
    assert_eq!(securities.len(), 5);
    let sec = |sid: i64| {
        securities
            .iter()
            .find(|s| s["source_id"] == serde_json::json!(sid))
            .unwrap_or_else(|| panic!("security {sid} missing"))
            .clone()
    };
    assert_eq!(sec(200)["watchlist"], false);
    assert_eq!(sec(202)["watchlist"], true);
    assert_eq!(sec(201)["maturity_date"], "2030-12-31");
    assert_eq!(sec(201)["coupon_rate"], 3.5);
    assert_eq!(sec(200)["currency_iso"], "EUR");
    assert_eq!(sec(203)["currency_iso"], "ITL");
    let id_of = |sid: i64| sec(sid)["id"].as_i64().unwrap();

    // -- Positions: names/ISOs resolved; the account-less row stays NULL.
    let (status, body) = get(app.clone(), "/api/v1/owned/positions").await;
    assert_eq!(status, StatusCode::OK);
    let positions = body.as_array().unwrap();
    assert_eq!(positions.len(), 4);
    let pos = |sid: i64| {
        positions
            .iter()
            .find(|p| p["source_id"] == serde_json::json!(sid))
            .unwrap_or_else(|| panic!("position {sid} missing"))
            .clone()
    };
    assert_eq!(pos(1)["quantity"], 10.0);
    assert_eq!(pos(1)["account_name"], "Test corrente");
    assert_eq!(pos(1)["currency_iso"], "EUR");
    assert_eq!(pos(4)["account_id"], serde_json::Value::Null);
    assert_eq!(pos(4)["account_name"], serde_json::Value::Null);

    // -- Portfolio as of 2026-06-30 (T05/T06/T10/T11): the fixture's
    //    every valuation shape in one payload.
    let (status, body) = get(app.clone(), "/api/v1/owned/portfolio?as_of=2026-06-30").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["as_of"], "2026-06-30");
    let groups = body["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 2, "account 1 first, the NULL group last");
    let eur = &groups[0];
    assert_eq!(eur["account_id"], 1);
    assert_eq!(eur["account_name"], "Test corrente");
    assert_eq!(eur["currency_iso"], "EUR");
    let items = eur["items"].as_array().unwrap();
    assert_eq!(items.len(), 3);
    // T05: a fresh quote values the position; the cost basis (the
    // TRN_INV buy) allocates in full; the gain is value − cost.
    let index = &items[0];
    assert_eq!(index["security_name"], "Test Index");
    assert_eq!(index["quote_status"], "fresh");
    assert_eq!(index["quote"]["price"], 24.0);
    assert_eq!(index["quote"]["date"], "2026-06-15");
    assert_eq!(index["value"], 240.0);
    assert_eq!(index["cost"], 10.0);
    assert_eq!(index["gain"], 230.0);
    assert_eq!(index["converted_value"], 240.0);
    assert_eq!(index["fx_missing"], false);
    // T06: a 2020 quote is stale — the value stands, the cost (no
    // investment detail for the bond) does not exist.
    let bond = &items[1];
    assert_eq!(bond["security_name"], "Test Obbligazione");
    assert_eq!(bond["quote_status"], "stale");
    assert_eq!(bond["quote"]["date"], "2020-01-02");
    assert_eq!(bond["value"], 500.0);
    assert_eq!(bond["cost"], serde_json::Value::Null);
    assert_eq!(bond["gain"], serde_json::Value::Null);
    // T11: the ITL security in the EUR account converts at the last
    // rate ≤ as_of (2000 / 1936.27, rounded to minor units).
    let itl = &items[2];
    assert_eq!(itl["security_name"], "Test Titolo ITL");
    assert_eq!(itl["quote_status"], "fresh");
    assert_eq!(itl["value"], 2000.0);
    assert_eq!(itl["converted_value"], 1.0329);
    assert_eq!(eur["subtotal"], 741.0329);
    // T10: the account-less, quote-less position is never silently
    // zero — its value is null and the valuation is incomplete.
    let orphan = &groups[1];
    assert_eq!(orphan["account_id"], serde_json::Value::Null);
    assert_eq!(orphan["items"].as_array().unwrap().len(), 1);
    let nope = &orphan["items"][0];
    assert_eq!(nope["security_name"], "Test Senza Prezzo");
    assert_eq!(nope["quote_status"], "missing");
    assert_eq!(nope["value"], serde_json::Value::Null);
    assert_eq!(nope["quote"], serde_json::Value::Null);
    assert_eq!(orphan["subtotal"], serde_json::Value::Null);
    assert_eq!(body["total"], 741.0329);
    assert_eq!(body["complete"], false);

    // -- T05's edge: a future price never appears. As of 2026-01-01
    //    only the 2020 bond quote survives (stale).
    let (status, body) = get(app.clone(), "/api/v1/owned/portfolio?as_of=2026-01-01").await;
    assert_eq!(status, StatusCode::OK);
    let items = body["groups"][0]["items"].as_array().unwrap().clone();
    assert_eq!(items[0]["quote_status"], "missing");
    assert_eq!(items[0]["value"], serde_json::Value::Null);
    assert_eq!(items[1]["quote_status"], "stale");
    assert_eq!(items[1]["value"], 500.0);
    assert_eq!(items[2]["quote_status"], "missing");
    assert_eq!(body["groups"][0]["subtotal"], 500.0);
    assert_eq!(body["total"], 500.0);

    // -- The valuation date is required and ISO-shaped.
    let (status, _) = get(app.clone(), "/api/v1/owned/portfolio").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = get(app.clone(), "/api/v1/owned/portfolio?as_of=31/12/2026").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // -- Price observations: source history, filters, manual entry
    //    (PRC-001) and its removal.
    let (status, body) = get(app.clone(), "/api/v1/owned/price-observations").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 5);
    let (status, body) = get(
        app.clone(),
        &format!(
            "/api/v1/owned/price-observations?security={}&from=2026-06-01",
            id_of(200)
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let obs = body.as_array().unwrap();
    assert_eq!(obs.len(), 1);
    assert_eq!(obs[0]["date"], "2026-06-15");
    assert_eq!(obs[0]["source_id"], 101, "the source provider id is carried");
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/price-observations",
        serde_json::json!({"security_id": id_of(200), "date": "2026-07-01", "price": 25.5}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["source_id"], serde_json::Value::Null, "manual entry");
    assert_eq!(body["price"], 25.5);
    let obs_id = body["id"].as_i64().unwrap();
    let (status, body) = get(
        app.clone(),
        &format!("/api/v1/owned/price-observations?security={}", id_of(200)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 3);
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/price-observations",
        serde_json::json!({"security_id": id_of(200), "date": "2026-07-02", "price": -1.0}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/price-observations",
        serde_json::json!({"security_id": 999, "date": "2026-07-02", "price": 1.0}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/price-observations/{obs_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/price-observations/{obs_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // -- Investment transactions (INV-001): the ledger fields and the
    //    TRN_INV details of TRN 1004.
    let (status, body) = get(app.clone(), "/api/v1/owned/investment-transactions").await;
    assert_eq!(status, StatusCode::OK);
    let inv = body.as_array().unwrap();
    assert_eq!(inv.len(), 1);
    assert_eq!(inv[0]["source_id"], 1004);
    assert_eq!(inv[0]["date"], "2026-04-20");
    assert_eq!(inv[0]["amount"], -10.0);
    assert_eq!(inv[0]["currency_iso"], "EUR");
    assert_eq!(inv[0]["price"], 1.0);
    assert_eq!(inv[0]["quantity"], 10.0);
    assert_eq!(inv[0]["commission"], 0.0);
    assert_eq!(inv[0]["lot"], 1);
    let (status, body) = get(
        app.clone(),
        &format!("/api/v1/owned/investment-transactions?security={}", id_of(201)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 0);

    // -- Position write path: create (account-less allowed), guards,
    //    PATCH, DELETE.
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/positions",
        serde_json::json!({"security_id": id_of(200), "account_id": null, "quantity": 2.5}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["source_id"], serde_json::Value::Null);
    assert_eq!(body["quantity"], 2.5);
    assert_eq!(body["account_name"], serde_json::Value::Null);
    let pos_id = body["id"].as_i64().unwrap();
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/positions",
        serde_json::json!({"security_id": id_of(200), "account_id": 1, "quantity": -1.0}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/positions",
        serde_json::json!({"security_id": 999, "account_id": null, "quantity": 1.0}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/positions/{pos_id}"),
        serde_json::json!({"security_id": id_of(201), "account_id": 1, "quantity": 3.0}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["security_name"], "Test Obbligazione");
    assert_eq!(body["quantity"], 3.0);
    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/positions/{}", pos_id + 500),
        serde_json::json!({"security_id": id_of(201), "account_id": 1, "quantity": 1.0}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "unknown position on PATCH");
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/positions/{pos_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/positions/{pos_id}"),
        serde_json::json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // -- Re-run policy: user-created positions/observations keep their
    //    rows (NULL source_id), the reconcile counts only migrated
    //    ones — `report.ok` stays true.
    let (status, body) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true, "reconcile after a user position exists");
    let (_, body) = get(app.clone(), "/api/v1/owned/positions").await;
    assert_eq!(body.as_array().unwrap().len(), 4, "the ETL never clobbers");
}

/// Issue #38: `POST /owned/securities` — the manual vocabulary's
/// creation path (201 + read-back, the 400 guards, the #37 duplicate
/// conflict whose message names the existing canonical form) and the
/// created security's use for a position.
#[tokio::test]
async fn owned_security_create() {
    let app = fresh_app("seccreate");
    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);

    // The happy path: trimmed name/symbol, currency through the
    // source handle, bond fields — 201 with the full read model.
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/securities",
        serde_json::json!({
            "name": "  Titolo Manuale  ",
            "symbol": " TM ",
            "currency_id": 43,
            "watchlist": true,
            "maturity_date": "2031-06-30",
            "coupon_rate": 2.5
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["source_id"], serde_json::Value::Null);
    assert_eq!(body["name"], "Titolo Manuale");
    assert_eq!(body["symbol"], "TM");
    assert_eq!(body["currency_iso"], "EUR");
    assert_eq!(body["watchlist"], true);
    assert_eq!(body["maturity_date"], "2031-06-30");
    assert_eq!(body["coupon_rate"], 2.5);
    let id = body["id"].as_i64().unwrap();

    // The read model lists it; a position can reference it.
    let (_, body) = get(app.clone(), "/api/v1/owned/securities").await;
    let secs = body.as_array().unwrap();
    assert_eq!(secs.len(), 6);
    assert!(secs.iter().any(|s| s["id"] == serde_json::json!(id)));
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/positions",
        serde_json::json!({"security_id": id, "account_id": 1, "quantity": 3.0}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["security_name"], "Titolo Manuale");

    // The 400 guards: empty name, unknown currency, bad maturity.
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/securities",
        serde_json::json!({"name": "   "}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");
    // 404, not 999: the fixture's TEST currency *is* handle 999.
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/securities",
        serde_json::json!({"name": "X", "currency_id": 404}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/securities",
        serde_json::json!({"name": "X", "maturity_date": "31-06-2031"}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // The #37 duplicate guard: 409 `in_use`, the message names the
    // existing canonical form — never the submitted casing.
    let (status, body) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/securities",
        serde_json::json!({"name": " titolo manuale "}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "in_use");
    let message = body["error"]["message"].as_str().unwrap();
    assert!(message.contains("Titolo Manuale"), "{message}");
}

// ---------------------------------------------------------------------------
// Portfolio holdings (EPIC #3 / issue #6 — ADR-030)
// ---------------------------------------------------------------------------

/// The holdings surface over the fixture: the FIFO lot replay values
/// TRN 1004's lot (the fixture's only security transaction) through
/// the fresh quote, the three remaining positions fall back to the
/// positions table with their flags (stale quote, missing quote, the
/// ITL conversion), the consolidation and the cost-weighted totals
/// carry the same figures, the lot history resolves names and the
/// 404 guard holds — and an `as_of` **before** the buy demotes the
/// security to the flagged fallback (the future event never replays).
#[tokio::test]
async fn owned_holdings_flow() {
    let app = fresh_app("holdings");
    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = get(app.clone(), "/api/v1/owned/securities").await;
    assert_eq!(status, StatusCode::OK);
    let securities = body.as_array().unwrap();
    let id_of = |sid: i64| {
        securities
            .iter()
            .find(|s| s["source_id"] == serde_json::json!(sid))
            .unwrap_or_else(|| panic!("security {sid} missing"))["id"]
            .as_i64()
            .unwrap()
    };

    // -- The holdings report as of 2026-06-30.
    let (status, body) = get(app.clone(), "/api/v1/owned/holdings?as_of=2026-06-30").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["as_of"], "2026-06-30");
    let positions = body["positions"].as_array().unwrap().clone();
    assert_eq!(positions.len(), 4, "sorted by security name");
    let pos = |name: &str| {
        positions
            .iter()
            .find(|p| p["security_name"] == serde_json::json!(name))
            .unwrap_or_else(|| panic!("position {name} missing"))
            .clone()
    };

    // Test Index: the ONLY ledger position — the replay's lot valued
    // by the fresh quote; realised/income are the known zeros.
    let index = pos("Test Index");
    assert_eq!(index["from_ledger"], true);
    assert_eq!(index["quantity"], 10.0);
    assert_eq!(index["cost"], 10.0);
    assert_eq!(index["account_name"], "Test corrente");
    assert_eq!(index["currency_iso"], "EUR");
    assert_eq!(index["quote_status"], "fresh");
    assert_eq!(index["quote"]["price"], 24.0);
    assert_eq!(index["quote"]["date"], "2026-06-15");
    assert_eq!(index["value"], 240.0);
    assert_eq!(index["unrealised"], 230.0);
    assert_eq!(index["unrealised_pct"], 2300.0);
    assert_eq!(index["daily_change_pct"], 20.0, "(24 − 20) / 20");
    assert_eq!(index["realised"], 0.0);
    assert_eq!(index["income"], 0.0);
    assert_eq!(index["converted_value"], 240.0);
    assert_eq!(index["fx_missing"], false);
    assert_eq!(index["complete"], true);

    // Test Obbligazione: the fallback (no ledger event) — the stale
    // 2020 quote values it, the bond fields flag it nonlinear, the
    // cost basis does not exist.
    let bond = pos("Test Obbligazione");
    assert_eq!(bond["from_ledger"], false);
    assert_eq!(bond["quantity"], 5.0);
    assert_eq!(bond["cost"], serde_json::Value::Null);
    assert_eq!(bond["quote_status"], "stale");
    assert_eq!(bond["quote"]["date"], "2020-01-02");
    assert_eq!(bond["value"], 500.0);
    assert_eq!(bond["unrealised"], serde_json::Value::Null);
    assert_eq!(bond["nonlinear"], true);
    assert_eq!(bond["realised"], serde_json::Value::Null);
    assert_eq!(bond["income"], 0.0);
    assert_eq!(bond["complete"], false);

    // Test Senza Prezzo: the account-less fallback — no quote, no
    // value, no income (nothing to tie it to), never silently zero.
    let nope = pos("Test Senza Prezzo");
    assert_eq!(nope["from_ledger"], false);
    assert_eq!(nope["quantity"], 3.0);
    assert_eq!(nope["account_id"], serde_json::Value::Null);
    assert_eq!(nope["account_name"], serde_json::Value::Null);
    assert_eq!(nope["quote_status"], "missing");
    assert_eq!(nope["quote"], serde_json::Value::Null);
    assert_eq!(nope["value"], serde_json::Value::Null);
    assert_eq!(nope["income"], serde_json::Value::Null);
    assert_eq!(nope["complete"], false);

    // Test Titolo ITL: the fallback with the last-valid EUR→ITL rate
    // (2000 / 1936.27 → 1.0329 in minor units).
    let itl = pos("Test Titolo ITL");
    assert_eq!(itl["from_ledger"], false);
    assert_eq!(itl["quantity"], 2.0);
    assert_eq!(itl["currency_iso"], "ITL");
    assert_eq!(itl["quote_status"], "fresh");
    assert_eq!(itl["value"], 2000.0);
    assert_eq!(itl["converted_value"], 1.0329);
    assert_eq!(itl["nonlinear"], false);
    assert_eq!(itl["complete"], false);

    // -- The consolidation mirrors the positions per security.
    let consolidated = body["consolidated"].as_array().unwrap().clone();
    assert_eq!(consolidated.len(), 4);
    let c_index = &consolidated[0];
    assert_eq!(c_index["security_name"], "Test Index");
    assert_eq!(c_index["quantity"], 10.0);
    assert_eq!(c_index["value"], 240.0);
    assert_eq!(c_index["unrealised"], 230.0);
    assert_eq!(c_index["accounts"], 1);
    assert_eq!(c_index["from_ledger"], true);
    assert_eq!(c_index["complete"], true);

    // -- The totals: cost-weighted, never a mean of percentages;
    //    only one position is comparable (value + cost + conversion).
    let totals = &body["totals"];
    assert_eq!(totals["positions"], 4);
    assert_eq!(totals["comparable"], 1);
    assert_eq!(totals["market_value"], 240.0);
    assert_eq!(totals["invested_cost"], 10.0);
    assert_eq!(totals["unrealised"], 230.0);
    assert_eq!(totals["unrealised_pct"], 2300.0);
    assert_eq!(totals["realised"], 0.0);
    assert_eq!(totals["income"], 0.0);
    assert_eq!(totals["complete"], false);

    // -- The valuation date is required and ISO-shaped (the portfolio
    //    contract carries over verbatim).
    let (status, _) = get(app.clone(), "/api/v1/owned/holdings").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = get(app.clone(), "/api/v1/owned/holdings?as_of=31/12/2026").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // -- As of 2026-01-01 the buy (2026-04-20) is a future event: the
    //    lot never replays, Test Index demotes to the flagged fallback
    //    and nothing is comparable.
    let (status, body) = get(app.clone(), "/api/v1/owned/holdings?as_of=2026-01-01").await;
    assert_eq!(status, StatusCode::OK);
    let positions = body["positions"].as_array().unwrap().clone();
    let index = positions
        .iter()
        .find(|p| p["security_name"] == serde_json::json!("Test Index"))
        .unwrap()
        .clone();
    assert_eq!(index["from_ledger"], false);
    assert_eq!(index["quote_status"], "missing", "the 2026-01-02 quote is future");
    assert_eq!(index["value"], serde_json::Value::Null);
    assert_eq!(index["complete"], false);
    let totals = &body["totals"];
    assert_eq!(totals["positions"], 4);
    assert_eq!(totals["comparable"], 0);
    assert_eq!(totals["market_value"], serde_json::Value::Null);
    assert_eq!(totals["complete"], false);

    // -- The lot history: the buy's lot, named account, open status
    //    and the originating transaction's owned id.
    let (status, body) = get(
        app.clone(),
        &format!("/api/v1/owned/holdings/{}/lots?as_of=2026-06-30", id_of(200)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let lots = body.as_array().unwrap();
    assert_eq!(lots.len(), 1);
    let (_, txns) = get(app.clone(), "/api/v1/owned/transactions").await;
    let buy_id = txns["transactions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["source_id"] == serde_json::json!(1004))
        .unwrap()["id"]
        .as_i64()
        .unwrap();
    assert_eq!(lots[0]["account_name"], "Test corrente");
    assert_eq!(lots[0]["opened_on"], "2026-04-20");
    assert_eq!(lots[0]["quantity"], 10.0);
    assert_eq!(lots[0]["original_quantity"], 10.0);
    assert_eq!(lots[0]["cost"], 10.0);
    assert_eq!(lots[0]["status"], "open");
    assert_eq!(lots[0]["source_transaction"], buy_id);

    // -- Closed positions stay in the history: as of 2027 the lot is
    //    still there (nothing sells it), status still open. The bond
    //    has no ledger events at all; an unknown security is 404.
    let (status, body) = get(
        app.clone(),
        &format!("/api/v1/owned/holdings/{}/lots?as_of=2027-06-30", id_of(201)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 0);
    let (status, _) = get(
        app.clone(),
        "/api/v1/owned/holdings/999999/lots?as_of=2026-06-30",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

// ---------------------------------------------------------------------------
// Portfolio history (EPIC #3 / issue #9)
// ---------------------------------------------------------------------------

/// The history endpoint over the fixture: the grid anchors the
/// requested endpoints and includes the buy's transaction date
/// (2026-04-20) and the observation date (2026-06-15) — every plotted
/// date is a date something happened; every point carries the
/// contract's keys with the comparable/complete coherence; the
/// account filter echoes; the range validation holds.
#[tokio::test]
async fn owned_portfolio_history_endpoint() {
    let app = fresh_app("history");
    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = get(
        app.clone(),
        "/api/v1/owned/portfolio/history?from=2026-01-01&to=2026-06-30",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["from"], "2026-01-01");
    assert_eq!(body["to"], "2026-06-30");
    assert!(body["account_id"].is_null());
    let points = body["points"].as_array().unwrap().clone();
    assert!(!points.is_empty());
    // The endpoints anchor the requested range, chronologically.
    assert_eq!(points.first().unwrap()["date"], "2026-01-01");
    assert_eq!(points.last().unwrap()["date"], "2026-06-30");
    // The transaction date and the observation date join the grid.
    assert!(
        points.iter().any(|p| p["date"] == serde_json::json!("2026-04-20")),
        "the transaction date joins the grid"
    );
    assert!(
        points.iter().any(|p| p["date"] == serde_json::json!("2026-06-15")),
        "the observation date joins the grid"
    );
    // Every point carries the contract's keys with a coherent verdict.
    for p in &points {
        assert!(p["date"].is_string());
        assert!(p["market_value"].is_number() || p["market_value"].is_null());
        assert!(
            p["invested_cost"].is_number() || p["invested_cost"].is_null()
        );
        let pos = p["positions"].as_i64().expect("positions is an integer");
        let cmp = p["comparable"].as_i64().expect("comparable is an integer");
        assert!(cmp <= pos, "comparable <= positions");
        assert_eq!(
            p["complete"].as_bool().expect("complete is a boolean"),
            cmp == pos,
            "complete == (comparable == positions)"
        );
    }
    // At the endpoint the fixture's ledger position is valued by the
    // fresh 2026-06-15 quote — the series carries a comparable
    // figure there (the three fallback positions stay non-comparable:
    // no cost basis / no quote, so `complete` is false, exactly like
    // the holdings totals).
    let last = points.last().unwrap();
    assert!(last["comparable"].as_i64().unwrap() >= 1);
    assert!(last["market_value"].is_number());
    assert!(!last["complete"].as_bool().unwrap());

    // -- The account filter echoes and scopes.
    let (_, accounts) = get(app.clone(), "/api/v1/owned/accounts").await;
    let acc_id = accounts[0]["id"].as_i64().expect("account id");
    let (status, body) = get(
        app.clone(),
        &format!(
            "/api/v1/owned/portfolio/history?from=2026-01-01&to=2026-06-30&account={acc_id}"
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account_id"], acc_id);
    let scoped = body["points"].as_array().unwrap();
    let scoped_last = scoped.last().unwrap();
    assert!(scoped_last["positions"].as_i64().unwrap() <= last["positions"].as_i64().unwrap());

    // -- The range validation: `to` required, from <= to, ISO.
    let (status, _) = get(app.clone(), "/api/v1/owned/portfolio/history").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = get(app.clone(), "/api/v1/owned/portfolio/history?from=2026-01-01").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = get(
        app.clone(),
        "/api/v1/owned/portfolio/history?from=2026-06-30&to=2026-01-01",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = get(
        app.clone(),
        "/api/v1/owned/portfolio/history?from=31/12/2025&to=2026-06-30",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // -- The maximum period (issue #9): a missing `from` anchors the
    //    series at the earliest date the ledger covers — at or below
    //    the buy's transaction date (2026-04-20), never above the
    //    requested `to`, and the first point carries it.
    let (status, body) = get(app.clone(), "/api/v1/owned/portfolio/history?to=2026-06-30").await;
    assert_eq!(status, StatusCode::OK);
    let from = body["from"].as_str().expect("from is a string");
    assert!(from <= "2026-04-20", "coverage anchors at/below the first buy");
    assert!(from <= "2026-06-30");
    let points = body["points"].as_array().unwrap().clone();
    assert!(!points.is_empty());
    assert_eq!(points.first().unwrap()["date"], serde_json::json!(from));
    assert_eq!(points.last().unwrap()["date"], serde_json::json!("2026-06-30"));
}

// ---------------------------------------------------------------------------
// Authentication (Task 013)
// ---------------------------------------------------------------------------

/// An app with the password gate enabled (and a fresh owned DB per tag).
fn auth_app(tag: &str, password: &str) -> axum::Router {
    let path = std::env::temp_dir().join(format!(
        "xmoney-api-auth-{}-{}.sqlite",
        tag,
        std::process::id()
    ));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
    }
    let owned = OwnedDatabase::open(&path).expect("owned database must open");
    let db = SqliteDatabase::new(fixture_path()).expect("fixture database must open");
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "owned".to_string());
    build_router(AppState {
        source: SourceSlot::from_optional(Some(db)),
        // Issue #7: the unconfigured refresh service (offline mode) —
        // the clone precedes the `owned` move (field order = eval
        // order); the dedicated quote tests wire a fake provider.
        quotes: xmoney_api::quotes::QuoteRefreshService::unconfigured(owned.clone()),
        owned,
        auth: Some(xmoney_api::AuthConfig {
            password: password.to_string(),
        }),
        backup: BackupConfig {
            dir: std::env::temp_dir().join(format!("{stem}-backups")),
            keep: xmoney_api::backup::DEFAULT_KEEP,
        },
        import: test_import_config(&format!("auth-{stem}")),
        jobs: ImportJobs::new(),
    })
}

/// GET with an `Authorization` header.
async fn get_bearer(app: axum::Router, uri: &str, bearer: &str) -> StatusCode {
    let response = app
        .oneshot(
            Request::builder()
                .uri(uri)
                .header("authorization", format!("Bearer {bearer}"))
                .body(Body::empty())
                .expect("request builder"),
        )
        .await
        .expect("oneshot");
    response.status()
}

/// POST a JSON body.
async fn post_json(app: axum::Router, uri: &str, body: serde_json::Value) -> (StatusCode, serde_json::Value) {
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(uri)
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .expect("request builder"),
        )
        .await
        .expect("oneshot");
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .expect("body");
    let value = serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null);
    (status, value)
}

#[tokio::test]
async fn auth_disabled_without_password() {
    // The default test app has no password: the gate is off, the
    // status probe says so and login answers 409.
    let app = test_app();
    let (status, body) = get(app.clone(), "/api/v1/auth/status").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["enabled"], false);

    let (status, body) =
        post_json(app.clone(), "/api/v1/auth/login", serde_json::json!({ "password": "x" })).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "auth_disabled");

    // Data endpoints stay open without any header.
    let (status, _) = get(app, "/api/v1/owned/info").await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn auth_login_issues_tokens_and_guards_the_api() {
    let app = auth_app("login", "s3cret");

    // Status reports the gate on.
    let (status, body) = get(app.clone(), "/api/v1/auth/status").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["enabled"], true);

    // Wrong password → 401 with the stable code.
    let (status, body) =
        post_json(app.clone(), "/api/v1/auth/login", serde_json::json!({ "password": "nope" }))
            .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["error"]["code"], "unauthenticated");

    // Right password → token + expiry.
    let (status, body) =
        post_json(app.clone(), "/api/v1/auth/login", serde_json::json!({ "password": "s3cret" }))
            .await;
    assert_eq!(status, StatusCode::OK);
    let token = body["token"].as_str().expect("token").to_string();
    assert!(body["expires_at"].as_i64().expect("expiry") > 0);
    assert!(token.contains('.'));

    // Guarded route: 401 without header, 401 with a forged token,
    // 200 with the issued one.
    let (status, _) = get(app.clone(), "/api/v1/owned/info").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let forged = format!("{}.deadbeef", token.split_once('.').unwrap().1);
    assert_eq!(
        get_bearer(app.clone(), "/api/v1/owned/info", &forged).await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        get_bearer(app.clone(), "/api/v1/owned/info", &token).await,
        StatusCode::OK
    );

    // /health and /auth/* stay open even with the gate on.
    let (status, _) = get(app.clone(), "/api/v1/health").await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = get(app, "/api/v1/auth/status").await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn auth_gate_covers_domain_and_write_endpoints() {
    let app = auth_app("guard", "s3cret");
    // A representative slice of every tag: domain, owned reads and a
    // write endpoint (POST without body filters still validates auth).
    for uri in [
        "/api/v1/domain/accounts",
        "/api/v1/owned/transactions?limit=2",
        "/api/v1/owned/securities",
    ] {
        let (status, _) = get(app.clone(), uri).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{uri} must be guarded");
    }
}

// ---------------------------------------------------------------------------
// Backup & restore (Task 014 — ADR-025)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn owned_backups_round_trip() {
    let pid = std::process::id();
    let dir = std::env::temp_dir().join(format!("xmoney-backups-rt-{pid}"));
    let _ = std::fs::remove_dir_all(&dir);
    let owned_path =
        std::env::temp_dir().join(format!("xmoney-api-backups-rt-{pid}.sqlite"));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", owned_path.display()));
    }
    let owned = OwnedDatabase::open(&owned_path).expect("owned database must open");
    let app = test_app_with_backup(owned.clone(), dir.clone(), 10);

    // Seed the owned database through the ETL (the fixture yields 4
    // accounts).
    let (status, _) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::OK);

    // No backup yet → empty list, not an error.
    let (status, body) = get(app.clone(), "/api/v1/owned/backups").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 0);

    // Create → a timestamped file with a positive size and an RFC 3339
    // timestamp decoded from its name.
    let (status, body) = post(app.clone(), "/api/v1/owned/backups").await;
    assert_eq!(status, StatusCode::OK);
    let name = body["name"].as_str().expect("backup name").to_string();
    assert!(
        name.starts_with("xmoney-") && name.ends_with(".sqlite"),
        "unexpected backup name {name:?}"
    );
    assert!(body["size_bytes"].as_u64().unwrap() > 0);
    assert!(body["created_at"].as_str().unwrap().ends_with('Z'));

    // The list shows exactly that backup.
    let (status, body) = get(app.clone(), "/api/v1/owned/backups").await;
    assert_eq!(status, StatusCode::OK);
    let listed = body.as_array().unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["name"], serde_json::json!(name));

    // Mutate: a user-created account (the backup predates it).
    let (status, _) = send_json(
        app.clone(),
        "POST",
        "/api/v1/owned/accounts",
        serde_json::json!({
            "name": "Da ripristinare",
            "currency_id": null,
            "account_kind": "other",
            "institution": null
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let (_, body) = get(app.clone(), "/api/v1/owned/accounts").await;
    assert_eq!(body.as_array().unwrap().len(), 5);

    // Restore → the mutation is gone, the ETL-seeded rows survive.
    let uri = format!("/api/v1/owned/backups/{name}/restore");
    let (status, body) = post_json(app.clone(), &uri, serde_json::json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], serde_json::json!(name));
    let (_, body) = get(app.clone(), "/api/v1/owned/accounts").await;
    assert_eq!(body.as_array().unwrap().len(), 4);

    // Name validation: outside the pattern → 400; valid but unknown →
    // 404.
    let (status, _) =
        post_json(app.clone(), "/api/v1/owned/backups/nope.sqlite/restore", serde_json::json!({}))
            .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = post_json(
        app.clone(),
        "/api/v1/owned/backups/xmoney-20200101-000000.sqlite/restore",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let _ = std::fs::remove_dir_all(&dir);
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", owned_path.display()));
    }
}

#[tokio::test]
async fn owned_backups_prune_oldest() {
    let pid = std::process::id();
    let dir = std::env::temp_dir().join(format!("xmoney-backups-prune-{pid}"));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // Three pre-existing files: the prune test must not depend on the
    // clock (two backups inside the same second share one name), so the
    // names are written directly.
    for stamp in ["20260101-000001", "20260102-000001", "20260103-000001"] {
        std::fs::write(dir.join(format!("xmoney-{stamp}.sqlite")), b"x").unwrap();
    }
    let owned_path =
        std::env::temp_dir().join(format!("xmoney-api-backups-prune-{pid}.sqlite"));
    let owned = OwnedDatabase::open(&owned_path).expect("owned database must open");
    // keep = 2 → after the new backup only it and 20260103 survive.
    let app = test_app_with_backup(owned.clone(), dir.clone(), 2);
    let (status, _) = post(app.clone(), "/api/v1/owned/backups").await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = get(app.clone(), "/api/v1/owned/backups").await;
    assert_eq!(status, StatusCode::OK);
    let listed = body.as_array().unwrap();
    assert_eq!(listed.len(), 2);
    let names: Vec<String> = listed
        .iter()
        .map(|b| b["name"].as_str().unwrap().to_string())
        .collect();
    assert!(names.contains(&"xmoney-20260103-000001.sqlite".to_string()));
    assert!(!names.contains(&"xmoney-20260101-000001.sqlite".to_string()));
    // Newest first: the fresh backup (today, 2026-12) outranks the
    // pre-existing 20260103 one.
    assert!(names[0].as_str() > "xmoney-20260103-000001.sqlite");
    assert!(!dir.join("xmoney-20260101-000001.sqlite").exists());

    let _ = std::fs::remove_dir_all(&dir);
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", owned_path.display()));
    }
}

// ---------------------------------------------------------------------------
// Empty first run (issue #1): the source is optional — health stays ok,
// source-bound views fail with `source_missing` (409), the currency
// setup and the manual transaction entry work with no source at all.
// ---------------------------------------------------------------------------

/// An app with **no source**: a fresh owned database and no
/// `DatabaseService`/`DomainService` (the empty-first-run bootstrap).
fn sourceless_app(tag: &str) -> axum::Router {
    let path = std::env::temp_dir().join(format!(
        "xmoney-api-empty-{}-{}.sqlite",
        tag,
        std::process::id()
    ));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
    }
    let owned = OwnedDatabase::open(&path).expect("owned database must open");
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "owned".to_string());
    build_router(AppState {
        source: SourceSlot::empty(),
        // Issue #7: the unconfigured refresh service (offline mode) —
        // the clone precedes the `owned` move (field order = eval
        // order); the dedicated quote tests wire a fake provider.
        quotes: xmoney_api::quotes::QuoteRefreshService::unconfigured(owned.clone()),
        owned,
        auth: None,
        backup: BackupConfig {
            dir: std::env::temp_dir().join(format!("{stem}-backups")),
            keep: xmoney_api::backup::DEFAULT_KEEP,
        },
        import: test_import_config(&stem),
        jobs: ImportJobs::new(),
    })
}

#[tokio::test]
async fn empty_first_run_health_and_source_gates() {
    let app = sourceless_app("gates");

    // Health stays ok: the absence is reported explicitly, not failed.
    let (status, body) = get(app.clone(), "/api/v1/health").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
    let checks = body["checks"].as_array().expect("checks");
    let source = checks
        .iter()
        .find(|c| c["name"] == "source")
        .expect("source check");
    assert_eq!(source["ok"], true);
    assert!(source["detail"].as_str().unwrap().contains("absent"));

    // Source-bound views answer 409 with the stable code.
    for uri in [
        "/api/v1/database/info",
        "/api/v1/database/tables",
        "/api/v1/domain/accounts",
        "/api/v1/domain/currencies",
    ] {
        let (status, body) = get(app.clone(), uri).await;
        assert_eq!(status, StatusCode::CONFLICT, "{uri}");
        assert_eq!(body["error"]["code"], "source_missing", "{uri}");
    }

    // The ETL has no source to read from.
    let (status, body) = post(app.clone(), "/api/v1/owned/etl").await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "source_missing");

    // Owned-only endpoints keep working on the empty database.
    let (status, _) = get(app.clone(), "/api/v1/owned/info").await;
    assert_eq!(status, StatusCode::OK);
    let (status, body) = get(app, "/api/v1/owned/accounts").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn currency_setup_and_manual_entry_without_source() {
    let app = sourceless_app("entry");

    // Currency setup works with no source: trimmed name, NULL provenance.
    let (status, body) = post_json(
        app.clone(),
        "/api/v1/owned/currencies",
        serde_json::json!({ "name": "  Euro  ", "iso_code": "EUR", "symbol": "€" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["source_id"], serde_json::Value::Null);
    assert_eq!(body["name"], "Euro");
    let currency_id = body["id"].as_i64().unwrap();

    // Blank name → 400 invalid_parameter.
    let (status, body) = post_json(
        app.clone(),
        "/api/v1/owned/currencies",
        serde_json::json!({ "name": "   " }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");

    // Issue #37: a duplicate name (case-insensitive) → 409 in_use,
    // the message names the existing currency.
    let (status, body) = post_json(
        app.clone(),
        "/api/v1/owned/currencies",
        serde_json::json!({ "name": "EURO" }),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "in_use");
    assert!(
        body["error"]["message"].as_str().unwrap().contains("Euro"),
        "the conflict message names the existing currency: {:?}",
        body["error"]["message"]
    );

    // An account may reference the XMoney-created currency by its
    // owned id (the only way to reach a `source_id IS NULL` row).
    let (status, body) = post_json(
        app.clone(),
        "/api/v1/owned/accounts",
        serde_json::json!({
            "name": "Conto vuoto",
            "currency_id": currency_id,
            "account_kind": "bank"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let account_id = body["id"].as_i64().unwrap();

    // The currency list reports the usage count.
    let (_, body) = get(app.clone(), "/api/v1/owned/currencies").await;
    let currencies = body.as_array().unwrap();
    assert_eq!(currencies.len(), 1);
    assert_eq!(currencies[0]["account_count"], 1);

    // Manual transaction entry: NULL provenance, seeded status, the
    // amount round-trips in currency units.
    let (status, body) = post_json(
        app.clone(),
        "/api/v1/owned/transactions",
        serde_json::json!({
            "account_id": account_id,
            "date": "2026-01-15",
            "amount": -12.5,
            "memo": "spesa test"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["source_id"], serde_json::Value::Null);
    assert_eq!(body["status"], "uncleared");
    assert_eq!(body["amount"], -12.5);
    let tx_id = body["id"].as_i64().unwrap();

    // The register sees it.
    let (_, body) = get(app.clone(), "/api/v1/owned/transactions").await;
    assert_eq!(body["total"], 1);

    // Status first, then a full-replace edit: the status survives.
    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/transactions/{tx_id}/status"),
        serde_json::json!({ "status": "cleared" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/transactions/{tx_id}"),
        serde_json::json!({
            "account_id": account_id,
            "date": "2026-02-20",
            "amount": 30.25,
            "memo": null
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["date"], "2026-02-20");
    assert_eq!(body["amount"], 30.25);
    assert_eq!(body["memo"], serde_json::Value::Null);
    assert_eq!(body["status"], "cleared", "the edit never touches status");

    // Invalid inputs: unknown account, bad date, unknown transaction.
    let (status, body) = post_json(
        app.clone(),
        "/api/v1/owned/transactions",
        serde_json::json!({ "account_id": 999, "amount": 1.0 }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");
    let (status, body) = post_json(
        app.clone(),
        "/api/v1/owned/transactions",
        serde_json::json!({ "account_id": account_id, "date": "2026-13-01", "amount": 1.0 }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_parameter");
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        "/api/v1/owned/transactions/404",
        serde_json::json!({ "account_id": account_id, "amount": 1.0 }),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["code"], "not_found");

    // The computed balance follows the ledger (30.25 after the edit).
    let (_, body) = get(app, "/api/v1/owned/accounts").await;
    assert_eq!(body[0]["balance"], 30.25);
    assert_eq!(body[0]["transactions"], 1);
}

// ---------------------------------------------------------------------------
// Import service (issue #1): upload → preview → confirm/cancel, the
// lineage history and the upload budget. The service reads the `.mny`
// natively (ADR-033): no jar, no `java` — every test here runs in a
// plain container.
// ---------------------------------------------------------------------------

/// A fresh owned database per tag (the parallel-safe pattern of
/// `fresh_app`, split out so the import tests can pair it with a
/// caller-chosen `ImportConfig`).
fn fresh_owned(tag: &str) -> OwnedDatabase {
    let path =
        std::env::temp_dir().join(format!("xmoney-api-{tag}-{}.sqlite", std::process::id()));
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
    }
    OwnedDatabase::open(&path).expect("owned database must open")
}

/// An app with the fixture source, a fresh owned database and the
/// caller's import config.
fn import_app(owned: OwnedDatabase, import: ImportConfig) -> axum::Router {
    let stem = owned
        .path()
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "owned".to_string());
    let db = SqliteDatabase::new(fixture_path()).expect("fixture database must open");
    build_router(AppState {
        source: SourceSlot::from_optional(Some(db)),
        // Issue #7: the unconfigured refresh service (offline mode) —
        // the clone precedes the `owned` move (field order = eval
        // order); the dedicated quote tests wire a fake provider.
        quotes: xmoney_api::quotes::QuoteRefreshService::unconfigured(owned.clone()),
        owned,
        auth: None,
        backup: BackupConfig {
            dir: std::env::temp_dir().join(format!("{stem}-backups")),
            keep: xmoney_api::backup::DEFAULT_KEEP,
        },
        import,
        jobs: ImportJobs::new(),
    })
}

#[tokio::test]
async fn import_rejects_garbage_and_unknown_jobs() {
    // The header probe rejects garbage before the native reader even
    // opens the file — 422 corrupt_file.
    let app = sourceless_app("import-garbage");
    let (status, body) = post_upload(
        app.clone(),
        "/api/v1/owned/import",
        "broken.mny",
        b"this is not a jet database at all".to_vec(),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["error"]["code"], "corrupt_file");

    // A multipart form without the file part → 400 invalid_parameter.
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/owned/import")
                .header("content-type", "multipart/form-data; boundary=b")
                .body(Body::from(
                    "--b\r\nContent-Disposition: form-data; name=\"password\"\r\n\r\nx\r\n--b--\r\n",
                ))
                .expect("request builder"),
        )
        .await
        .expect("oneshot");
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);

    // Unknown job ids → 404 on all three job routes.
    let (status, _) = get(app.clone(), "/api/v1/owned/import/nope").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, body) = post(app.clone(), "/api/v1/owned/import/nope/confirm").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["code"], "not_found");
    let (status, _) = post(app.clone(), "/api/v1/owned/import/nope/cancel").await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // The lineage history of a fresh database is empty.
    let (status, body) = get(app, "/api/v1/owned/imports").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn import_upload_budget_is_enforced() {
    let mut cfg = test_import_config("oversize");
    cfg.max_upload_bytes = 512;
    let app = import_app(fresh_owned("oversize"), cfg);
    let (status, body) = post_upload(
        app,
        "/api/v1/owned/import",
        "big.mny",
        vec![0u8; 1024],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(body["error"]["code"], "upload_too_large");
}

#[tokio::test]
async fn import_preview_confirm_and_lineage() {
    let cfg = test_import_config("import-flow");
    let app = import_app(fresh_owned("import-flow"), cfg.clone());

    let mny = repo_path("tests/fixtures/money_test.mny");
    let bytes = std::fs::read(&mny).expect("fixture .mny must be readable");

    // Preview: the format verdict, the counts and the balances — all
    // before the owned database is touched.
    let (status, body) = post_upload(
        app.clone(),
        "/api/v1/owned/import",
        "money_test.mny",
        bytes.clone(),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let job_id = body["job_id"].as_str().expect("job_id").to_string();
    assert!(job_id.starts_with("job-"), "opaque id shape: {job_id}");
    assert_eq!(body["format"]["family"], "jet4");
    assert_eq!(body["format"]["password_protected"], false);
    assert_eq!(body["table_count"], 19);
    assert_eq!(body["row_count"], 56);
    let balances = body["balances"].as_array().expect("balances");
    assert_eq!(balances.len(), 1, "the fixture is single-currency");
    assert_eq!(balances[0]["currency"], "EUR");
    assert_eq!(balances[0]["transactions"], 7);
    let total = balances[0]["total"].as_f64().expect("total");
    assert!(
        (total - -95_434.75).abs() < 1e-6,
        "Money's sign convention survives: {total}"
    );
    assert!(body["conflict"].is_null(), "first import of these bytes");
    let fingerprint = body["fingerprint"].as_str().unwrap().to_string();
    assert_eq!(fingerprint.len(), 64, "SHA-256 hex");

    // The job view mirrors the preview while it exists.
    let (status, body) = get(app.clone(), &format!("/api/v1/owned/import/{job_id}")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "previewed");
    assert_eq!(body["preview"]["job_id"], job_id);

    // Confirm: the ETL runs in tolerance, the lineage is recorded in
    // namespace 1 and the generated source is published into the slot.
    let (status, body) = post(app.clone(), &format!("/api/v1/owned/import/{job_id}/confirm")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["promoted"], true);
    assert_eq!(body["lineage_index"], 1);
    assert_eq!(body["etl"]["ok"], true, "the reconcile passed");
    assert_eq!(
        body["promoted_to"],
        serde_json::json!(cfg.generated_db_path.display().to_string())
    );

    // The published source is now the application's source: the
    // fixture-backed endpoints answer from the generated database, and
    // the health probe reports a source.
    let (status, body) = get(app.clone(), "/api/v1/owned/accounts").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 4);
    let (status, body) = get(app.clone(), "/api/v1/health").await;
    assert_eq!(status, StatusCode::OK);
    let checks = body["checks"].as_array().expect("checks");
    let file_check = checks
        .iter()
        .find(|c| c["name"] == "database_file")
        .expect("database_file check");
    assert_eq!(file_check["ok"], true, "the published source is readable");

    // The lineage lists exactly this import.
    let (status, body) = get(app.clone(), "/api/v1/owned/imports").await;
    assert_eq!(status, StatusCode::OK);
    let lineages = body.as_array().unwrap();
    assert_eq!(lineages.len(), 1);
    assert_eq!(lineages[0]["lineage_index"], 1);
    assert_eq!(lineages[0]["tag"], "money_test.mny");
    assert_eq!(lineages[0]["fingerprint"], fingerprint);
    assert_eq!(lineages[0]["filename"], "money_test.mny");

    // A replay of the identical bytes reports the conflict (the second
    // preview is fine — the verdict is in the payload).
    let (status, body) = post_upload(
        app.clone(),
        "/api/v1/owned/import",
        "money_test.mny",
        bytes,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["conflict"]["lineage_index"], 1);
    assert_eq!(body["conflict"]["tag"], "money_test.mny");

    // The imported job cannot be confirmed twice.
    let (status, body) = post(app.clone(), &format!("/api/v1/owned/import/{job_id}/confirm")).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(body["error"]["message"]
        .as_str()
        .unwrap()
        .contains("imported"));
}

#[tokio::test]
async fn import_protected_file_passwords() {
    let cfg = test_import_config("protected");
    let app = import_app(fresh_owned("protected"), cfg.clone());
    let pw = repo_path("tests/fixtures/money_test_pw.mny");
    let bytes = std::fs::read(&pw).expect("fixture .mny must be readable");

    // The right password previews a protected file; the header probe
    // already flagged it as password-protected.
    let (status, body) = post_upload(
        app.clone(),
        "/api/v1/owned/import",
        "money_test_pw.mny",
        bytes.clone(),
        Some("money-test"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["format"]["password_protected"], true);
    assert_eq!(body["row_count"], 56);

    // A wrong password → 422 wrong_password, and the failed preview
    // leaves no staging behind.
    let (status, body) = post_upload(
        app.clone(),
        "/api/v1/owned/import",
        "money_test_pw.mny",
        bytes,
        Some("nope"),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["error"]["code"], "wrong_password");
    // The failed preview removed its own job directory: only the
    // successful preview's staging remains.
    let entries = std::fs::read_dir(&cfg.staging_dir)
        .expect("staging exists")
        .count();
    assert_eq!(entries, 1, "a wrong password removes the job directory");
}

#[tokio::test]
async fn import_cancel_removes_staging() {
    let cfg = test_import_config("cancel");
    let app = import_app(fresh_owned("cancel"), cfg.clone());
    let mny = repo_path("tests/fixtures/money_test.mny");
    let (status, body) = post_upload(
        app.clone(),
        "/api/v1/owned/import",
        "money_test.mny",
        std::fs::read(&mny).expect("fixture .mny must be readable"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let job_id = body["job_id"].as_str().expect("job_id").to_string();

    let (status, body) = post(app.clone(), &format!("/api/v1/owned/import/{job_id}/cancel")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "cancelled");
    assert!(!cfg.job_dir(&job_id).exists(), "staging removed");

    // A cancelled job cannot be confirmed.
    let (status, body) = post(app.clone(), &format!("/api/v1/owned/import/{job_id}/confirm")).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(body["error"]["message"]
        .as_str()
        .unwrap()
        .contains("cancelled"));
}

// ---------------------------------------------------------------------------
// Market data (EPIC #3 / issue #7, ADR-031): the listings CRUD, the
// refresh service over the **fake** provider (no network) and the FX
// reading — the whole surface through HTTP, plus the offline mode.
// ---------------------------------------------------------------------------

/// Seeds the owned database with one currency and two securities (the
/// ETL owns that family in production; the tests seed it raw).
fn seed_securities(owned: &OwnedDatabase) {
    let conn = owned.connect().expect("connect");
    conn.execute_batch(
        "INSERT INTO currencies (id, source_id, name, iso_code)
         VALUES (1, 43, 'Euro', 'EUR');
         INSERT INTO securities (id, source_id, name, currency_id)
         VALUES (1, 10, 'Alpha', 1), (2, 11, 'Beta', 1);",
    )
    .expect("seed");
}

/// A fresh owned database with the seeded securities (the tests and
/// the refresh service share **one** database — the service clones
/// the path, every operation opens its own connection).
fn seeded_owned(tag: &str) -> OwnedDatabase {
    let owned = fresh_owned(tag);
    seed_securities(&owned);
    owned
}

/// Builds the router over a caller-owned database and refresh service
/// (the backup directory derives from the database's own name).
fn market_router(owned: OwnedDatabase, quotes: QuoteRefreshService) -> axum::Router {
    let stem = owned
        .path()
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "owned".to_string());
    build_router(AppState {
        source: SourceSlot::empty(),
        owned,
        auth: None,
        backup: BackupConfig {
            dir: std::env::temp_dir().join(format!("{stem}-backups")),
            keep: xmoney_api::backup::DEFAULT_KEEP,
        },
        import: test_import_config(&stem),
        jobs: ImportJobs::new(),
        quotes,
    })
}

/// The fake provider wired into a service (quotes + history + FX).
fn fake_provider() -> FakeProvider {
    FakeProvider::new()
        .with_quote("A2A", FakeProvider::canonical_quote("EUR"))
        .with_history("A2A", FakeProvider::canonical_history())
        .with_fx("EUR", "USD", 1.0677)
}

#[tokio::test]
async fn market_data_listings_refresh_status_and_fx() {
    let fake = fake_provider();
    let provider: Arc<dyn MarketDataProvider> = Arc::new(fake.clone());
    let owned = seeded_owned("marketdata");
    let quotes = QuoteRefreshService::new(
        owned.clone(),
        Some(provider.clone()),
        Some(provider),
        QuoteConfig::defaults(),
    );
    let app = market_router(owned, quotes);

    // Listings start empty.
    let (status, body) = get(app.clone(), "/api/v1/owned/listings").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 0);

    // Create a listing for the seeded security.
    let input = serde_json::json!({
        "security_id": 1, "provider": "fake", "provider_key": "A2A",
        "currency_iso": "EUR", "manual": true,
    });
    let (status, body) = post_json(app.clone(), "/api/v1/owned/listings", input.clone()).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["provider"], "fake");
    assert_eq!(body["security_name"], "Alpha");
    let listing_id = body["id"].as_i64().expect("listing id");

    // Re-creating the same identity is idempotent (the unique index
    // routes it — the same id comes back).
    let (status, body) = post_json(app.clone(), "/api/v1/owned/listings", input).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["id"].as_i64(), Some(listing_id));

    // Validation: unknown security and blank provider are both 400
    // (the persistence guard answers `invalid_parameter`).
    let (status, _) = post_json(
        app.clone(),
        "/api/v1/owned/listings",
        serde_json::json!({"security_id": 99, "provider": "fake", "provider_key": "X"}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = post_json(
        app.clone(),
        "/api/v1/owned/listings",
        serde_json::json!({"security_id": 1, "provider": "  ", "provider_key": "X"}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Status before any refresh: configured, the quote stale (never
    // fetched), no price.
    let (status, body) = get(app.clone(), "/api/v1/owned/quotes/status").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["provider"]["configured"], true);
    assert_eq!(body["provider"]["name"], "fake");
    assert_eq!(body["provider"]["ttl_secs"], 300);
    let quotes_arr = body["quotes"].as_array().unwrap();
    assert_eq!(quotes_arr.len(), 1);
    assert_eq!(quotes_arr[0]["security_name"], "Alpha");
    assert_eq!(quotes_arr[0]["provider_key"], "A2A");
    assert_eq!(quotes_arr[0]["stale"], true);
    assert!(quotes_arr[0]["last_price"].is_null());

    // Refresh: the fake provider answers and the quote is recorded
    // through the refresh route.
    let (status, body) = post(app.clone(), "/api/v1/owned/quotes/refresh").await;
    assert_eq!(status, StatusCode::OK);
    let outcomes = body["outcomes"].as_array().unwrap();
    assert_eq!(outcomes.len(), 1);
    assert_eq!(outcomes[0]["kind"], "refreshed");
    assert_eq!(outcomes[0]["price"], 100.0);
    assert_eq!(outcomes[0]["observed_at"], "2026-06-30T12:00:00Z");
    assert_eq!(fake.quote_calls(), 1);

    // The status now carries the latest quote; still stale against
    // the 24 h window (the fake's fixed June timestamps).
    let (status, body) = get(app.clone(), "/api/v1/owned/quotes/status").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["quotes"][0]["last_date"], "2026-06-30");
    assert_eq!(body["quotes"][0]["last_price"], 100.0);
    assert_eq!(body["quotes"][0]["stale"], true);
    assert_eq!(body["last_refresh"]["outcomes"][0]["kind"], "refreshed");

    // Within the TTL cache window: no provider call, `cached`.
    let (status, body) = post(app.clone(), "/api/v1/owned/quotes/refresh").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["outcomes"][0]["kind"], "cached");
    assert_eq!(fake.quote_calls(), 1);

    // The single-security refresh filter targets one listing.
    let (status, body) = post(app.clone(), "/api/v1/owned/quotes/refresh?security=2").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["outcomes"].as_array().unwrap().len(), 0);

    // History backfill through the same route (the canonical history
    // is 5 points; the 06-30 one upserts over the refresh row).
    let (status, body) = post_json(
        app.clone(),
        "/api/v1/owned/quotes/history",
        serde_json::json!({"security_id": 1}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["recorded"], 5);
    assert_eq!(body["first"], "2026-06-26");
    assert_eq!(body["last"], "2026-07-01");

    // FX through the same provider; an unknown pair is null, not an
    // error; a blank code is 400.
    let (status, body) = get(app.clone(), "/api/v1/owned/quotes/fx?from=EUR&to=USD").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["rate"], 1.0677);
    assert_eq!(body["provider"], "fake");
    let (status, body) = get(app.clone(), "/api/v1/owned/quotes/fx?from=EUR&to=CHF").await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["rate"].is_null());
    let (status, _) = get(app.clone(), "/api/v1/owned/quotes/fx?from=&to=USD").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // PATCH: moving onto an identity another listing **of the same
    // security** holds is 409 (the unique index is
    // (security_id, provider, provider_key)); a free identity moves
    // cleanly.
    let (status, _) = post_json(
        app.clone(),
        "/api/v1/owned/listings",
        serde_json::json!({"security_id": 1, "provider": "fake", "provider_key": "BTZ"}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, _) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/listings/{listing_id}"),
        serde_json::json!({"security_id": 1, "provider": "fake", "provider_key": "BTZ"}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, body) = send_json(
        app.clone(),
        "PATCH",
        &format!("/api/v1/owned/listings/{listing_id}"),
        serde_json::json!({"security_id": 1, "provider": "fake", "provider_key": "A2AX", "mic": "MI"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["provider_key"], "A2AX");
    assert_eq!(body["mic"], "MI");

    // DELETE: 204, then the list shrinks (the observations stay).
    let (status, _) = send_json(
        app.clone(),
        "DELETE",
        &format!("/api/v1/owned/listings/{listing_id}"),
        serde_json::json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, body) = get(app.clone(), "/api/v1/owned/listings").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 1);

    // The recorded observations carry the provider routing (the
    // refresh row + the backfill's five closes, 06-30 upserted).
    let (status, body) = get(app.clone(), "/api/v1/owned/price-observations").await;
    assert_eq!(status, StatusCode::OK);
    let observations = body.as_array().unwrap();
    assert_eq!(observations.len(), 5);
    assert!(observations
        .iter()
        .all(|o| o["provider_key"] == "fake" && o["source_id"].is_null()));
}

#[tokio::test]
async fn quote_reads_are_offline_without_a_provider() {
    let owned = seeded_owned("quotes-offline");
    let app = market_router(owned.clone(), QuoteRefreshService::unconfigured(owned));
    let (status, _) = post_json(
        app.clone(),
        "/api/v1/owned/listings",
        serde_json::json!({"security_id": 1, "provider": "fake", "provider_key": "A2A"}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    // The status endpoint keeps working: not configured, stale.
    let (status, body) = get(app.clone(), "/api/v1/owned/quotes/status").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["provider"]["configured"], false);
    assert!(body["provider"]["name"].is_null());
    assert_eq!(body["quotes"][0]["stale"], true);

    // The refresh answers `unconfigured` per listing — never an error.
    let (status, body) = post(app.clone(), "/api/v1/owned/quotes/refresh").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["outcomes"][0]["kind"], "unconfigured");
    assert!(body["outcomes"][0]["price"].is_null());

    // The history backfill needs a provider: 409 source_missing.
    let (status, body) = post_json(
        app.clone(),
        "/api/v1/owned/quotes/history",
        serde_json::json!({"security_id": 1}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "source_missing");

    // FX degrades the same way: null rate, null provider.
    let (status, body) = get(app.clone(), "/api/v1/owned/quotes/fx?from=EUR&to=USD").await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["rate"].is_null());
    assert!(body["provider"].is_null());
}
