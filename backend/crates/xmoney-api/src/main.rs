//! `xmoney-api` binary: bootstrap, configuration and server startup.
//!
//! Configuration (environment variables):
//! - `XMONEY_DB_PATH` — path of the source SQLite database
//!   (default `/data/money.sqlite`, read-only mount); **optional** —
//!   issue #1's empty first run boots with no source at all;
//! - `XMONEY_GENERATED_DB_PATH` — path of the source database the
//!   Money import generates (default `/source/money.sqlite`, a named
//!   volume); when the file exists it takes precedence over the legacy
//!   `XMONEY_DB_PATH` mount;
//! - `XMONEY_OWN_DB_PATH` — path of the XMoney-owned database
//!   (default `/owned/xmoney.sqlite`, writable volume; migrations are
//!   applied when it is opened);
//! - `XMONEY_PORT` — TCP port to listen on (default `8080`);
//! - `XMONEY_AUTH_PASSWORD` — the single-user password (Task 013):
//!   when set, `/api/v1` requires a session token (`/health` and
//!   `/auth/*` stay open); when unset/blank the stack stays open;
//! - `XMONEY_BACKUP_DIR` — directory for the owned-database backups
//!   (Task 014, default `/backups`, a named volume in the stack);
//! - `XMONEY_BACKUP_KEEP` — how many backups to retain (default 10;
//!   the oldest are pruned after every successful backup);
//! - `XMONEY_IMPORT_DIR` — per-job staging root of the Money import
//!   (issue #1, default `/imports`, a named volume in the stack; job
//!   directories older than [`xmoney_api::import::STAGING_TTL_SECS`]
//!   are swept at startup);
//! - `XMONEY_IMPORT_MAX_UPLOAD_MB` — the `.mny` upload budget
//!   (default 64 MB);
//! - `XMONEY_JAVA_BIN` / `XMONEY_MNY_HELPER_JAR` / `XMONEY_LIB_DIR` —
//!   the Java helper transport (issue #1 / ADR-026; the defaults
//!   target the backend image layout: `java` on PATH,
//!   `/opt/xmoney/mny-helper.jar`, `/opt/xmoney/lib`);
//! - `XMONEY_QUOTE_TTL_SECS` / `XMONEY_QUOTE_RATE_LIMIT_SECS` /
//!   `XMONEY_QUOTE_STALE_SECS` — the quote refresh windows (issue
//!   #7: cache TTL, per-listing call spacing, staleness; defaults
//!   300 / 60 / 86400 seconds);
//! - `RUST_LOG` — standard tracing env-filter.
//!
//! No financial data is logged: only paths, counts and status. The
//! `.mny` password never appears in a log line (stdin to the helper).

use std::sync::Arc;

use tracing_subscriber::filter::EnvFilter;

use xmoney_api::import::{ImportConfig, ImportJobs};
use xmoney_api::state::{AppState, SourceSlot};
use xmoney_api::{QuoteConfig, QuoteRefreshService};
use xmoney_core::market_data::MarketDataProvider;
use xmoney_core::OwnedAccess;
use xmoney_marketdata::{frankfurter::FrankfurterAdapter, milano_finanza::MilanFinanzaAdapter};
use xmoney_persistence::{OwnedDatabase, SqliteDatabase};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,warn,xmoney_api=debug")),
        )
        .init();

    let legacy_path =
        std::env::var("XMONEY_DB_PATH").unwrap_or_else(|_| "/data/money.sqlite".to_string());
    let generated_path = std::env::var("XMONEY_GENERATED_DB_PATH")
        .unwrap_or_else(|_| "/source/money.sqlite".to_string());
    let port: u16 = std::env::var("XMONEY_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);

    // Issue #1's empty first run: the source is **optional**. The
    // generated source (written by the Money import into its own named
    // volume) wins when present; the legacy read-only mount is the
    // fallback; when neither file exists the API serves the owned
    // database alone until an import happens.
    let source: Option<SqliteDatabase> = {
        let candidates = [
            (generated_path.as_str(), "generated"),
            (legacy_path.as_str(), "legacy"),
        ];
        let mut resolved = None;
        for (path, kind) in candidates {
            if !std::path::Path::new(path).exists() {
                continue;
            }
            match SqliteDatabase::new(path) {
                Ok(db) => {
                    resolved = Some(db);
                    tracing::info!(path, kind, "source database ready");
                    break;
                }
                Err(e) => {
                    // Present but unreadable: a configured source that
                    // is broken stays a visible failure.
                    tracing::error!(path, kind, error = %e, "cannot open source database");
                    std::process::exit(1);
                }
            }
        }
        if resolved.is_none() {
            tracing::warn!(
                generated = %generated_path,
                legacy = %legacy_path,
                "no source database — starting empty (import a .mny file)"
            );
        }
        resolved
    };

    if let Some(db) = &source {
        let wal = db.wal_state();
        if wal.wal || wal.shm {
            tracing::warn!(wal = wal.wal, shm = wal.shm, "WAL sidecar files present");
        }
    }

    let own_path = std::env::var("XMONEY_OWN_DB_PATH")
        .unwrap_or_else(|_| "/owned/xmoney.sqlite".to_string());
    let owned = match OwnedDatabase::open(&own_path) {
        Ok(owned) => owned,
        Err(e) => {
            tracing::error!(path = %own_path, error = %e, "cannot open owned database");
            std::process::exit(1);
        }
    };
    match owned.info() {
        Ok(info) => tracing::info!(
            path = %own_path,
            schema_version = info.schema_version,
            migrations = info.migrations.len(),
            tables = info.tables.len(),
            "owned database ready"
        ),
        Err(e) => tracing::warn!(path = %own_path, error = %e, "owned database snapshot failed"),
    }

    let auth = xmoney_api::AuthConfig::from_env();
    if auth.is_some() {
        tracing::info!("password gate enabled (XMONEY_AUTH_PASSWORD set)");
    }
    let backup = xmoney_api::BackupConfig::from_env();

    // Issue #1: the import service (staging directory, helper
    // transport, upload budget) and the ephemeral job store. Stale
    // staging directories — crash leftovers, abandoned previews — are
    // swept before serving.
    let import = ImportConfig::from_env();
    let jobs = ImportJobs::new();
    let swept =
        xmoney_api::import::sweep_staging(&import, &jobs, xmoney_api::import::STAGING_TTL_SECS);
    if swept > 0 {
        tracing::info!(swept, "swept stale import staging directories");
    }

    // The source slot: boot-resolved (generated → legacy → empty) and
    // swappable — a confirmed import publishes its generated source
    // into the same slot (the generated path is the one resolved
    // above, so the publication survives a restart).
    let source_slot = SourceSlot::from_optional(source);
    let source_present = source_slot.database().is_some();

    // Issue #7 / ADR-031: the quote refresh service — the Milano
    // Finanza adapter serves the quotes, Frankfurter the FX rates.
    // The three windows read the XMONEY_QUOTE_*_SECS family (the
    // defaults — 300 s cache / 60 s rate limit / 24 h staleness —
    // apply when unset or malformed). Without network the service
    // keeps serving the last recorded quotes with their dates.
    let quote_provider: Arc<dyn MarketDataProvider> = Arc::new(MilanFinanzaAdapter::new());
    let fx_provider: Arc<dyn MarketDataProvider> = Arc::new(FrankfurterAdapter::new());
    let quotes = QuoteRefreshService::new(
        owned.clone(),
        Some(quote_provider),
        Some(fx_provider),
        QuoteConfig::from_env(),
    );

    let app = xmoney_api::build_router(AppState {
        source: source_slot,
        owned,
        auth,
        backup,
        import,
        jobs,
        quotes,
    });

    let listener = match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Ok(l) => l,
        Err(e) => {
            tracing::error!(port, error = %e, "cannot bind TCP port");
            std::process::exit(1);
        }
    };
    tracing::info!(source = source_present, port, "xmoney-api listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("server error");
}