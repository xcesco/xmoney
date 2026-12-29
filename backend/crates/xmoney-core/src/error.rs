//! Core error type shared by every layer.

use std::fmt;

/// Errors produced by the core services and the infrastructure adapters.
///
/// Each variant maps to a well-known HTTP status in the API adapter and
/// carries a machine-readable `code` used by clients.
///
/// `PartialEq` exists so the readers of issue #36 can compare a native
/// error against the Java reference's error (the parity gate in
/// `xmoney-import`): every variant carries plain strings.
#[derive(Debug, PartialEq)]
pub enum Error {
    /// The configured SQLite database file does not exist (or is not readable).
    DatabaseNotFound(String),
    /// The requested table/view is not present in the database schema.
    TableNotFound(String),
    /// A client-supplied parameter (table name, column, limit, ...) is invalid.
    InvalidParameter(String),
    /// `PRAGMA integrity_check` did not return `ok`.
    IntegrityCheck(String),
    /// A requested entity (e.g. an owned account id) does not exist.
    NotFound(String),
    /// The entity exists but cannot be acted on yet — e.g. a category
    /// or payee still referenced by transactions (Task 008's delete
    /// policy; maps to HTTP 409).
    Conflict(String),
    /// Any other infrastructure failure (rusqlite, I/O, ...).
    Database(String),
    /// No Microsoft Money source is available (issue #1's empty first
    /// run): a source-bound view or operation was requested while the
    /// source database is absent. Maps to HTTP 409 — the state is
    /// resolvable by importing a `.mny` file.
    SourceMissing(String),
    /// The `.mny` password is wrong — or the file stores one and none
    /// was supplied (issue #1). Maps to HTTP 422: the client can retry
    /// with a fix.
    WrongPassword(String),
    /// The `.mny` file is truncated or otherwise unreadable (issue
    /// #1). Maps to HTTP 422.
    CorruptFile(String),
    /// The `.mny` file is not a supported Access/Money format (issue
    /// #1). Maps to HTTP 422.
    UnsupportedFormat(String),
    /// The Money reader failed on the file (issue #36: an unreadable
    /// upload, a vanished staging file). The `helper_failed` code
    /// predates the native port and stays. Maps to HTTP 500: an
    /// infrastructure failure, not a client error.
    HelperFailed(String),
    /// An import job exceeded its time budget (issue #1). Maps to
    /// HTTP 504: the job's staging stays on disk and may be retried.
    ImportTimeout(String),
}

impl Error {
    /// Stable machine-readable error code (used in API error responses).
    pub fn code(&self) -> &'static str {
        match self {
            Error::DatabaseNotFound(_) => "database_not_found",
            Error::TableNotFound(_) => "table_not_found",
            Error::InvalidParameter(_) => "invalid_parameter",
            Error::IntegrityCheck(_) => "integrity_check_failed",
            Error::NotFound(_) => "not_found",
            Error::Conflict(_) => "in_use",
            Error::Database(_) => "database_error",
            Error::SourceMissing(_) => "source_missing",
            Error::WrongPassword(_) => "wrong_password",
            Error::CorruptFile(_) => "corrupt_file",
            Error::UnsupportedFormat(_) => "unsupported_format",
            Error::HelperFailed(_) => "helper_failed",
            Error::ImportTimeout(_) => "import_timeout",
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::DatabaseNotFound(p) => write!(f, "database not found: {p}"),
            Error::TableNotFound(t) => write!(f, "table or view not found: {t}"),
            Error::InvalidParameter(m) => write!(f, "invalid parameter: {m}"),
            Error::IntegrityCheck(m) => write!(f, "integrity check failed: {m}"),
            Error::NotFound(m) => write!(f, "not found: {m}"),
            Error::Conflict(m) => write!(f, "in use: {m}"),
            Error::Database(m) => write!(f, "database error: {m}"),
            Error::SourceMissing(m) => write!(f, "no Money source available: {m}"),
            Error::WrongPassword(m) => write!(f, "wrong password: {m}"),
            Error::CorruptFile(m) => write!(f, "corrupt file: {m}"),
            Error::UnsupportedFormat(m) => write!(f, "unsupported format: {m}"),
            Error::HelperFailed(m) => write!(f, "money helper failed: {m}"),
            Error::ImportTimeout(m) => write!(f, "import timed out: {m}"),
        }
    }
}

impl std::error::Error for Error {}

/// Convenience result alias for core operations.
pub type Result<T> = std::result::Result<T, Error>;