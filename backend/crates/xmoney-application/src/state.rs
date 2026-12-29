//! Shared application state.

use std::sync::Arc;
use std::sync::{PoisonError, RwLock};

use xmoney_core::{DatabaseService, DomainService, Error, Result};
use xmoney_persistence::{OwnedDatabase, SqliteDatabase};

use crate::auth::AuthConfig;
use crate::backup::BackupConfig;
use crate::import::{ImportConfig, ImportJobs};
use crate::quotes::QuoteRefreshService;

/// The Money source pair (the core + domain services over one SQLite
/// adapter), swappable at runtime — issue #1's empty first run: a fresh
/// installation has no source until a `.mny` import publishes one, and
/// the confirm step replaces it.
///
/// [`SqliteDatabase`] stores only a path (every operation opens a
/// short-lived connection), so publishing is an `Arc` write — never a
/// re-open storm — and readers that cloned the service before the swap
/// keep serving the *old* path until they clone again. That is exactly
/// the semantics we want: an in-flight request finishes against the
/// source it started with.
#[derive(Clone)]
pub struct SourceSlot {
    inner: Arc<RwLock<Option<Arc<SourcePair>>>>,
}

#[derive(Clone)]
struct SourcePair {
    db: Arc<SqliteDatabase>,
    service: Arc<DatabaseService<SqliteDatabase, SqliteDatabase>>,
}

impl SourceSlot {
    /// An empty slot (the empty first run: no source yet).
    pub fn empty() -> Self {
        Self {
            inner: Arc::new(RwLock::new(None)),
        }
    }

    /// A slot pre-filled from the boot-time resolution (main.rs):
    /// `Some` publishes the pair, `None` stays empty.
    pub fn from_optional(db: Option<SqliteDatabase>) -> Self {
        let slot = Self::empty();
        if let Some(db) = db {
            slot.publish(db);
        }
        slot
    }

    fn pair(db: SqliteDatabase) -> Arc<SourcePair> {
        let shared = Arc::new(db.clone());
        Arc::new(SourcePair {
            db: shared.clone(),
            service: Arc::new(DatabaseService::new_shared(shared.clone(), shared)),
        })
    }

    /// Publishes a database as the application's Money source,
    /// replacing whatever was there (the import's confirm step).
    pub fn publish(&self, db: SqliteDatabase) {
        let mut guard = self.inner.write().unwrap_or_else(PoisonError::into_inner);
        *guard = Some(Self::pair(db));
    }

    fn read(&self) -> Option<Arc<SourcePair>> {
        self.inner
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// The source database, when present.
    pub fn database(&self) -> Option<SqliteDatabase> {
        self.read().map(|pair| (*pair.db).clone())
    }

    /// The core service over the source, when present.
    pub fn service(&self) -> Option<Arc<DatabaseService<SqliteDatabase, SqliteDatabase>>> {
        self.read().map(|pair| pair.service.clone())
    }

    /// The domain service over the source, when present.
    pub fn domain(&self) -> Option<DomainService<SqliteDatabase>> {
        self.read()
            .map(|pair| DomainService::new((*pair.db).clone()))
    }
}

/// Clonable state shared by every handler.
///
/// Issue #1's empty first run makes the **source optional**: a fresh
/// installation has no `money.sqlite` until a `.mny` file is imported,
/// so the source lives in a [`SourceSlot`] and the source-bound handlers
/// go through [`AppState::require_service`] / [`AppState::require_domain`]
/// (a missing source is `Error::SourceMissing`, HTTP 409). The import
/// service ([`crate::import`]) publishes the generated source into the
/// same slot when a job is confirmed.
#[derive(Clone)]
pub struct AppState {
    /// The Money source (core + domain services), empty until an import
    /// publishes one.
    pub source: SourceSlot,
    /// The XMoney-owned database (Task 003): writable, migrated at open,
    /// foreign keys enforced per connection.
    pub owned: OwnedDatabase,
    /// The password gate (Task 013): `Some` enables session auth over
    /// `/api/v1`, `None` leaves the stack open.
    pub auth: Option<AuthConfig>,
    /// Backup & restore of the owned database (Task 014): where the
    /// timestamped snapshots live and how many are kept.
    pub backup: BackupConfig,
    /// The Money import service (issue #1): staging directory, helper
    /// transport, upload budget and the publish target.
    pub import: ImportConfig,
    /// The import job store (issue #1): id → record, ephemeral.
    pub jobs: ImportJobs,
    /// The quote refresh service (issue #7): provider listings, the
    /// TTL/rate-limited refresh over the [`crate::quotes::QuoteRefreshService`]
    /// port and the FX reading. `unconfigured` (no providers) keeps
    /// the status endpoint usable offline.
    pub quotes: QuoteRefreshService,
}

impl AppState {
    /// The source-bound core service, or [`Error::SourceMissing`].
    pub fn require_service(&self) -> Result<Arc<DatabaseService<SqliteDatabase, SqliteDatabase>>> {
        self.source.service().ok_or_else(|| {
            Error::SourceMissing("import a Microsoft Money file first".into())
        })
    }

    /// The source-bound domain service, or [`Error::SourceMissing`].
    pub fn require_domain(&self) -> Result<DomainService<SqliteDatabase>> {
        self.source.domain().ok_or_else(|| {
            Error::SourceMissing("import a Microsoft Money file first".into())
        })
    }
}