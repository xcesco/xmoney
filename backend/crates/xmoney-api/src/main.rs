//! `xmoney-api` binary: bootstrap, configuration and server startup.
//!
//! Configuration (environment variables):
//! - `XMONEY_DB_PATH` — path of the source SQLite database
//!   (default `/data/money.sqlite`, read-only mount);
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
//! - `RUST_LOG` — standard tracing env-filter.
//!
//! No financial data is logged: only paths, counts and status.

use std::sync::Arc;

use tracing_subscriber::filter::EnvFilter;

use xmoney_api::state::AppState;
use xmoney_core::{DatabaseService, DomainService, OwnedAccess};
use xmoney_persistence::{OwnedDatabase, SqliteDatabase};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,warn,xmoney_api=debug")),
        )
        .init();

    let db_path =
        std::env::var("XMONEY_DB_PATH").unwrap_or_else(|_| "/data/money.sqlite".to_string());
    let port: u16 = std::env::var("XMONEY_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);

    let db = match SqliteDatabase::new(&db_path) {
        Ok(db) => db,
        Err(e) => {
            tracing::error!(path = %db_path, error = %e, "cannot open database");
            std::process::exit(1);
        }
    };
    let wal = db.wal_state();
    if wal.wal || wal.shm {
        tracing::warn!(path = %db_path, wal = wal.wal, shm = wal.shm, "WAL sidecar files present");
    }

    let shared = Arc::new(db.clone());
    let service = Arc::new(DatabaseService::new_shared(shared.clone(), shared));
    let domain = DomainService::new(db);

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
    let app = xmoney_api::build_router(AppState {
        service,
        domain,
        owned,
        auth,
        backup,
    });

    let listener = match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Ok(l) => l,
        Err(e) => {
            tracing::error!(port, error = %e, "cannot bind TCP port");
            std::process::exit(1);
        }
    };
    tracing::info!(path = %db_path, port, "xmoney-api listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("server error");
}