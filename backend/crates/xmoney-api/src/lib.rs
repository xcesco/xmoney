//! # xmoney-api
//!
//! Axum REST adapter: exposes [`xmoney_core::DatabaseService`] over HTTP,
//! with structured errors, OpenAPI documentation and Swagger UI.
//!
//! All SQLite work runs inside `tokio::task::spawn_blocking` so the async
//! runtime is never blocked by database I/O.
//!
//! Issue #2: the transport-neutral orchestration (state, auth tokens,
//! backups, the import service) lives in `xmoney-application`; this
//! crate keeps the HTTP concerns — extractors, the error envelope and
//! the status mapping, the auth middleware, OpenAPI and the router —
//! and re-exports the shared types under their historical `crate::`
//! paths so the handlers and the tests are untouched.

pub mod auth;
pub mod backup;
pub mod errors;
pub mod handlers;
pub mod import;
pub mod openapi;
pub mod quotes;
pub mod router;
pub mod state;

pub use auth::AuthConfig;
pub use backup::BackupConfig;
pub use import::{ImportConfig, ImportJobs};
pub use quotes::{QuoteConfig, QuoteRefreshService};
pub use router::build_router;
pub use state::{AppState, SourceSlot};