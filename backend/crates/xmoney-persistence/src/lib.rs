//! # xmoney-persistence
//!
//! SQLite data layer implemented with `rusqlite` (bundled SQLite).
//!
//! Design notes:
//! - The source database (exported from Microsoft Money) is **immutable**:
//!   every connection is opened with `SQLITE_OPEN_READ_ONLY`. No writes, no
//!   migrations, no maintenance pragmas that write.
//! - `SqliteDatabase` stores only the path; each operation opens a short-lived
//!   read-only connection. This keeps the adapter `Sync` without a mutex and
//!   makes every call safe to run inside `spawn_blocking` (the API does so).
//! - WAL handling: the source DB uses `journal_mode=delete` and ships no
//!   `-wal`/`-shm` files, but [`WalState`] reports them if they appear.
//! - The **XMoney-owned** database (Task 003) is the opposite: a second,
//!   writable SQLite file ([`OwnedDatabase`]) with declared foreign keys
//!   and versioned migrations — the target of the ETL (Task 004). It keeps
//!   the same path-holder design (short-lived connections, `spawn_blocking`
//!   safe) but opens read-write with `PRAGMA foreign_keys = ON`.

pub mod domain;
pub mod etl;
pub mod introspection;
pub mod owned;
pub mod records;
pub mod reports;

pub use etl::run as run_etl;
pub use etl::run_with_offset as run_etl_with_offset;
pub use owned::OwnedDatabase;

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};
use xmoney_core::models::{
    DatabaseInfo, HealthResponse, RecordPage, Relationship, SchemaDump, TableSchema, TableSummary,
};
use xmoney_core::repository::{
    DatabaseIntrospection, DomainAccess, PageQuery, RecordAccess, RecordQuery, TransactionQuery,
};
use xmoney_core::{Error, Result};

/// A read-only SQLite database located at a known path.
#[derive(Clone, Debug)]
pub struct SqliteDatabase {
    path: PathBuf,
}

/// Presence of SQLite write-ahead-log sidecar files.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WalState {
    /// `-wal` file exists next to the database.
    pub wal: bool,
    /// `-shm` file exists next to the database.
    pub shm: bool,
}

impl SqliteDatabase {
    /// Opens (validates) the database at `path`.
    ///
    /// Fails with [`Error::DatabaseNotFound`] when the file does not exist,
    /// and with [`Error::Database`] when it is not a readable SQLite file.
    pub fn new(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref().to_path_buf();
        if !path.exists() {
            return Err(Error::DatabaseNotFound(path.display().to_string()));
        }
        let conn = Self::connect(&path)?;
        // Cheap validity probe: every SQLite database has sqlite_master.
        let _: i64 = conn
            .query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get(0))
            .map_err(map_err)?;
        Ok(Self { path })
    }

    /// Path of the database file.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Reports whether `-wal`/`-shm` sidecar files are present.
    pub fn wal_state(&self) -> WalState {
        let wal = self.with_suffix("-wal").exists();
        let shm = self.with_suffix("-shm").exists();
        WalState { wal, shm }
    }

    fn with_suffix(&self, suffix: &str) -> PathBuf {
        let mut p = self.path.as_os_str().to_owned();
        p.push(suffix);
        PathBuf::from(p)
    }

    /// Opens a short-lived read-only connection.
    ///
    /// `SQLITE_OPEN_READ_ONLY` alone does not flip the `query_only` pragma,
    /// so it is set explicitly to make the read-only intent observable via
    /// `PRAGMA query_only` (used by `database_info` and the health check).
    ///
    /// Public for the API's import service (issue #1), which previews a
    /// freshly built per-job source database before the user confirms.
    pub fn connect(path: &Path) -> Result<Connection> {
        let conn =
            Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(map_err)?;
        conn.pragma_update(None, "query_only", 1).map_err(map_err)?;
        Ok(conn)
    }
}

impl DatabaseIntrospection for SqliteDatabase {
    fn database_info(&self) -> Result<DatabaseInfo> {
        let conn = Self::connect(&self.path)?;
        introspection::database_info(&conn, &self.path)
    }

    fn schema(&self) -> Result<SchemaDump> {
        let conn = Self::connect(&self.path)?;
        introspection::schema(&conn)
    }

    fn tables(&self) -> Result<Vec<TableSummary>> {
        let conn = Self::connect(&self.path)?;
        introspection::tables(&conn)
    }

    fn table_schema(&self, table: &str) -> Result<TableSchema> {
        let conn = Self::connect(&self.path)?;
        introspection::table_schema(&conn, table)
    }

    fn relationships(&self) -> Result<Vec<Relationship>> {
        let conn = Self::connect(&self.path)?;
        introspection::relationships(&conn)
    }

    fn health(&self) -> Result<HealthResponse> {
        let conn = Self::connect(&self.path)?;
        introspection::health(&conn, &self.path)
    }
}

impl RecordAccess for SqliteDatabase {
    fn records(&self, table: &str, query: &RecordQuery) -> Result<RecordPage> {
        let conn = Self::connect(&self.path)?;
        records::records(&conn, table, query)
    }
}

impl DomainAccess for SqliteDatabase {
    fn accounts(&self) -> Result<Vec<xmoney_core::domain::Account>> {
        let conn = Self::connect(&self.path)?;
        domain::accounts(&conn)
    }

    fn transactions(&self, query: &TransactionQuery) -> Result<xmoney_core::domain::TransactionPage> {
        let conn = Self::connect(&self.path)?;
        domain::transactions(&conn, query)
    }

    fn transfers(&self, query: &PageQuery) -> Result<xmoney_core::domain::TransferPage> {
        let conn = Self::connect(&self.path)?;
        domain::transfers(&conn, query)
    }

    fn categories(&self) -> Result<Vec<xmoney_core::domain::Category>> {
        let conn = Self::connect(&self.path)?;
        domain::categories(&conn)
    }

    fn payees(&self) -> Result<Vec<xmoney_core::domain::Payee>> {
        let conn = Self::connect(&self.path)?;
        domain::payees(&conn)
    }

    fn currencies(&self) -> Result<Vec<xmoney_core::domain::Currency>> {
        let conn = Self::connect(&self.path)?;
        domain::currencies(&conn)
    }

    fn securities(&self) -> Result<Vec<xmoney_core::domain::Security>> {
        let conn = Self::connect(&self.path)?;
        domain::securities(&conn)
    }

    fn budgets(&self) -> Result<Vec<xmoney_core::domain::Budget>> {
        let conn = Self::connect(&self.path)?;
        domain::budgets(&conn)
    }
}

/// Maps a rusqlite error onto a core error (no financial data in messages
/// beyond what SQLite itself reports).
pub(crate) fn map_err(e: rusqlite::Error) -> Error {
    Error::Database(e.to_string())
}

