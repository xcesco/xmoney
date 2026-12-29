//! # xmoney-application
//!
//! The transport-neutral application layer (issue #2): everything the
//! REST adapter (`xmoney-api`) and the Tauri desktop host
//! (`desktop/src-tauri`) share — the application state (the swappable
//! [`SourceSlot`], the owned database, the backup and import configs),
//! the stateless session-token logic, the structured error payloads
//! and the whole Money import service of issue #1.
//!
//! No Axum, no WebKit, no HTTP types: the adapters wrap these crates
//! (Axum extractors/`IntoResponse` on one side, typed `invoke`
//! commands on the other). Blocking work stays blocking here — each
//! adapter decides how to keep its UI thread free (`spawn_blocking`
//! for HTTP, Tauri's blocking pool for the desktop).

pub mod auth;
pub mod backup;
pub mod errors;
pub mod import;
pub mod quotes;
pub mod state;

pub use auth::{now_epoch, AuthConfig, SESSION_TTL_SECONDS};
pub use backup::BackupConfig;
pub use errors::ApiError;
pub use import::{ImportConfig, ImportJobs};
pub use quotes::{QuoteConfig, QuoteRefreshService};
pub use state::{AppState, SourceSlot};