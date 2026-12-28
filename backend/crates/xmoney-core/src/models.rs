//! Domain models and API-facing DTOs.
//!
//! These types are pure data: no Axum, no SQLite, no HTTP. They derive
//! `Serialize`/`Deserialize` (transport) and `utoipa::ToSchema` (OpenAPI),
//! both of which are serialization concerns — see
//! `docs/architecture/decisions.md` (ADR-4).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

/// Outcome of a single health sub-check.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct HealthCheck {
    /// Sub-check name (e.g. `database_connection`, `integrity_check`).
    pub name: String,
    /// `true` when the sub-check passed.
    pub ok: bool,
    /// Optional human-readable detail (no financial data).
    pub detail: Option<String>,
}

/// Response of `GET /api/v1/health`.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct HealthResponse {
    /// `ok` when every sub-check passed, `degraded` otherwise.
    pub status: String,
    /// Individual sub-checks.
    pub checks: Vec<HealthCheck>,
}

impl HealthResponse {
    /// Builds a health response from sub-checks, deriving the overall status.
    pub fn new(checks: Vec<HealthCheck>) -> Self {
        let status = if checks.iter().all(|c| c.ok) {
            "ok"
        } else {
            "degraded"
        }
        .to_string();
        Self { status, checks }
    }
}

/// Response of `GET /api/v1/database/info`.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct DatabaseInfo {
    /// Path of the database file as configured (container path).
    pub path: String,
    /// SQLite library version (e.g. `3.45.1`).
    pub sqlite_version: String,
    /// Database page size in bytes, when readable.
    pub page_size: Option<u32>,
    /// Size of the database file in bytes.
    pub size_bytes: u64,
    /// Whether the connection is opened read-only.
    pub read_only: bool,
    /// Result of `PRAGMA integrity_check` (`ok` when healthy).
    pub integrity: String,
    /// Number of user tables.
    pub table_count: u32,
    /// Number of user views.
    pub view_count: u32,
    /// Number of user indexes.
    pub index_count: u32,
    /// Number of user triggers.
    pub trigger_count: u32,
    /// Total number of rows across all user tables.
    pub total_records: u64,
}

/// One entry of `GET /api/v1/database/tables`.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct TableSummary {
    /// Table or view name (as stored in the database).
    pub name: String,
    /// `table` or `view`.
    pub kind: String,
    /// Row count for tables; `None` for views (not computed).
    pub row_count: Option<u64>,
    /// Number of columns.
    pub column_count: u32,
    /// Functional description when known (Microsoft Money catalogue).
    pub description: Option<String>,
}

/// One column of a table/view.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ColumnInfo {
    /// Column name (as stored in the database).
    pub name: String,
    /// Declared SQLite type (from `PRAGMA table_info`), if any.
    pub data_type: Option<String>,
    /// `NOT NULL` constraint.
    pub not_null: bool,
    /// Declared default value expression, if any.
    pub default_value: Option<String>,
    /// Whether the column is part of the primary key.
    pub is_primary_key: bool,
    /// 1-based position within the primary key, when part of it.
    pub primary_key_position: Option<u32>,
}

/// One foreign-key relationship reported by `PRAGMA foreign_key_list`.
///
/// Note: the Microsoft Money database declares **no enforced foreign keys**;
/// most entries here come from the handle-naming heuristic instead (see
/// [`Relationship`]).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ForeignKeyInfo {
    /// Source column names.
    pub from_columns: Vec<String>,
    /// Referenced table.
    pub to_table: String,
    /// Referenced column names.
    pub to_columns: Vec<String>,
    /// `ON UPDATE` action, if declared.
    pub on_update: Option<String>,
    /// `ON DELETE` action, if declared.
    pub on_delete: Option<String>,
}

/// One index of a table.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct IndexInfo {
    /// Index name (`None` for anonymous/prefix indexes).
    pub name: Option<String>,
    /// Indexed columns, in index order.
    pub columns: Vec<String>,
    /// Uniqueness.
    pub unique: bool,
    /// Origin: `c` (CREATE INDEX), `u` (UNIQUE constraint), `pk` (primary key).
    pub origin: String,
    /// Partial index (with WHERE clause).
    pub partial: bool,
}

/// Full schema of one table or view.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct TableSchema {
    /// Table or view name.
    pub name: String,
    /// `table` or `view`.
    pub kind: String,
    /// Row count for tables; `None` for views.
    pub row_count: Option<u64>,
    /// Columns with types, nullability and primary-key info.
    pub columns: Vec<ColumnInfo>,
    /// Primary-key columns (ordered), when declared.
    pub primary_key: Vec<String>,
    /// Declared foreign keys (usually empty in the Money database).
    pub foreign_keys: Vec<ForeignKeyInfo>,
    /// Indexes.
    pub indexes: Vec<IndexInfo>,
    /// `CREATE TABLE`/`CREATE VIEW` SQL as stored in `sqlite_master`.
    pub create_sql: Option<String>,
    /// Functional description when known.
    pub description: Option<String>,
}

/// One view of the schema dump.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ViewSchema {
    /// View name.
    pub name: String,
    /// View `CREATE VIEW` SQL, when available.
    pub create_sql: Option<String>,
    /// Functional description when known.
    pub description: Option<String>,
}

/// Response of `GET /api/v1/database/schema`.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct SchemaDump {
    /// SQLite library version.
    pub sqlite_version: String,
    /// All user tables with full schema details.
    pub tables: Vec<TableSchema>,
    /// All user views.
    pub views: Vec<ViewSchema>,
}

/// How a relationship was established.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq, Eq)]
pub enum RelationshipKind {
    /// Backed by a declared foreign key, a primary key or an index.
    #[serde(rename = "verified")]
    Verified,
    /// Inferred from the Microsoft Money `h<Table>` handle convention.
    #[serde(rename = "hypothesized")]
    Hypothesized,
}

/// One relationship between two tables.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct Relationship {
    /// Source table.
    pub from_table: String,
    /// Source column (usually a Money `h…` handle).
    pub from_column: String,
    /// Target table.
    pub to_table: String,
    /// Target column (usually the target primary key).
    pub to_column: String,
    /// Whether the relationship is verified or only hypothesized.
    pub kind: RelationshipKind,
    /// Optional note (e.g. cardinality hint, self-reference).
    pub note: Option<String>,
}

/// Response of `GET /api/v1/database/tables/{table}/records`.
///
/// Each record is a JSON object mapping column name → value. SQLite values
/// are mapped as follows: NULL → `null`, INTEGER → number, REAL → number
/// (non-finite values become strings), TEXT → string, BLOB →
/// `{"$blob_hex": "<lowercase hex>"}`.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct RecordPage {
    /// Canonical table name (as resolved against the schema).
    pub table: String,
    /// Column names, in schema order.
    pub columns: Vec<String>,
    /// Records for the requested page.
    pub records: Vec<Value>,
    /// Total number of rows in the table (ignores pagination).
    pub total: u64,
    /// Page size actually applied.
    pub limit: u32,
    /// Offset actually applied.
    pub offset: u64,
    /// Sort column, when one was applied.
    pub order_by: Option<String>,
    /// Sort direction actually applied.
    pub order_descending: bool,
}