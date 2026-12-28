//! Shared application state.

use std::sync::Arc;

use xmoney_core::{DatabaseService, DomainService, Error, Result};
use xmoney_persistence::{OwnedDatabase, SqliteDatabase};

use crate::auth::AuthConfig;
use crate::backup::BackupConfig;

/// Clonable state shared by every handler.
///
/// Issue #1's empty first run makes the **source optional**: a fresh
/// installation has no `money.sqlite` until a `.mny` file is imported,
/// so `service`/`domain` are `Option` and the source-bound handlers go
/// through [`AppState::require_service`] / [`AppState::require_domain`]
/// (a missing source is `Error::SourceMissing`, HTTP 409).
#[derive(Clone)]
pub struct AppState {
    /// The core service (repository contracts implemented by SQLite);
    /// `None` while no Money source is available.
    pub service: Option<Arc<DatabaseService<SqliteDatabase, SqliteDatabase>>>,
    /// The domain service (typed Money entities over the same adapter);
    /// `None` while no Money source is available.
    pub domain: Option<DomainService<SqliteDatabase>>,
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

impl AppState {
    /// The source-bound core service, or [`Error::SourceMissing`].
    pub fn require_service(&self) -> Result<Arc<DatabaseService<SqliteDatabase, SqliteDatabase>>> {
        self.service
            .clone()
            .ok_or_else(|| Error::SourceMissing("import a Microsoft Money file first".into()))
    }

    /// The source-bound domain service, or [`Error::SourceMissing`].
    pub fn require_domain(&self) -> Result<DomainService<SqliteDatabase>> {
        self.domain
            .clone()
            .ok_or_else(|| Error::SourceMissing("import a Microsoft Money file first".into()))
    }
}