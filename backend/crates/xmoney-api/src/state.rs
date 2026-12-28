//! Shared application state.

use std::sync::Arc;

use xmoney_core::{DatabaseService, DomainService};
use xmoney_persistence::{OwnedDatabase, SqliteDatabase};

use crate::auth::AuthConfig;
use crate::backup::BackupConfig;

/// Clonable state shared by every handler.
#[derive(Clone)]
pub struct AppState {
    /// The core service (repository contracts implemented by SQLite).
    pub service: Arc<DatabaseService<SqliteDatabase, SqliteDatabase>>,
    /// The domain service (typed Money entities over the same adapter).
    pub domain: DomainService<SqliteDatabase>,
    /// The XMoney-owned database (Task 003): writable, migrated at open,
    /// foreign keys enforced per connection.
    pub owned: OwnedDatabase,
    /// The password gate (Task 013): `Some` enables session auth over
    /// `/api/v1`, `None` leaves the stack open.
    pub auth: Option<AuthConfig>,
    /// Backup & restore of the owned database (Task 014): where the
    /// timestamped snapshots live and how many are kept.
    pub backup: BackupConfig,
}
