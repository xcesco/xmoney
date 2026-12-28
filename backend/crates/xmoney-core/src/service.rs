//! Application service: the single entry point used by the API adapter.
//!
//! Responsibilities:
//! - validate client-supplied identifiers against the *actual* schema
//!   (never trust the client);
//! - resolve table names case-insensitively to their canonical form;
//! - attach functional descriptions to tables/views;
//! - build and normalise [`RecordQuery`] (pagination bounds, ordering).
//!
//! All blocking work happens inside the repository implementations; this
//! layer is pure orchestration.

use std::sync::Arc;

use crate::descriptions::table_description;
use crate::error::{Error, Result};
use crate::identifiers::is_valid_identifier;
use crate::models::{
    DatabaseInfo, HealthResponse, RecordPage, Relationship, SchemaDump, TableSchema, TableSummary,
};
use crate::repository::{DatabaseIntrospection, RecordAccess, RecordQuery};

/// Orchestrates introspection and record access over two repositories.
///
/// Generic over the repository traits so the API can be tested with fakes
/// and the persistence layer can be swapped (dependency inversion).
pub struct DatabaseService<I, R>
where
    I: DatabaseIntrospection,
    R: RecordAccess,
{
    introspection: Arc<I>,
    records: Arc<R>,
}

impl<I, R> DatabaseService<I, R>
where
    I: DatabaseIntrospection,
    R: RecordAccess,
{
    /// Creates the service from two repositories.
    pub fn new(introspection: I, records: R) -> Self {
        Self {
            introspection: Arc::new(introspection),
            records: Arc::new(records),
        }
    }

    /// Creates the service from shared repositories (used by the API, where
    /// both traits are implemented by the same SQLite adapter).
    pub fn new_shared(introspection: Arc<I>, records: Arc<R>) -> Self {
        Self {
            introspection,
            records,
        }
    }

    /// Resolves a client-supplied table name to the canonical name in the
    /// schema (exact match first, then case-insensitive).
    fn resolve_table(&self, name: &str) -> Result<String> {
        if !is_valid_identifier(name) {
            return Err(Error::InvalidParameter(format!(
                "'{name}' is not a valid table name \
                 (allowed: letters, digits, '_', '-', spaces)"
            )));
        }
        let tables = self.introspection.tables()?;
        if let Some(t) = tables.iter().find(|t| t.name == name) {
            return Ok(t.name.clone());
        }
        if let Some(t) = tables
            .iter()
            .find(|t| t.name.eq_ignore_ascii_case(name.trim()))
        {
            return Ok(t.name.clone());
        }
        Err(Error::TableNotFound(name.to_string()))
    }

    /// Health of the database connection and integrity check.
    pub fn health(&self) -> Result<HealthResponse> {
        self.introspection.health()
    }

    /// General database information.
    pub fn database_info(&self) -> Result<DatabaseInfo> {
        self.introspection.database_info()
    }

    /// Full schema dump with functional descriptions attached.
    pub fn schema(&self) -> Result<SchemaDump> {
        let mut dump = self.introspection.schema()?;
        for t in &mut dump.tables {
            t.description = table_description(&t.name).map(str::to_string);
        }
        for v in &mut dump.views {
            v.description = table_description(&v.name).map(str::to_string);
        }
        Ok(dump)
    }

    /// List of tables/views with descriptions attached.
    pub fn tables(&self) -> Result<Vec<TableSummary>> {
        let mut list = self.introspection.tables()?;
        for t in &mut list {
            t.description = table_description(&t.name).map(str::to_string);
        }
        Ok(list)
    }

    /// Detailed schema of one table/view, with description attached.
    pub fn table_schema(&self, table: &str) -> Result<TableSchema> {
        let canonical = self.resolve_table(table)?;
        let mut schema = self.introspection.table_schema(&canonical)?;
        schema.description = table_description(&schema.name).map(str::to_string);
        Ok(schema)
    }

    /// One page of records of a table/view.
    ///
    /// `order_by` is validated (case-insensitively) against the table
    /// columns and normalised to the canonical column name.
    pub fn records(
        &self,
        table: &str,
        order_by: Option<String>,
        descending: bool,
        limit: Option<u32>,
        offset: Option<u64>,
    ) -> Result<RecordPage> {
        let canonical = self.resolve_table(table)?;
        let mut query = RecordQuery::new(order_by, descending, limit, offset)?;
        if let Some(col) = query.order_by.clone() {
            let schema = self.introspection.table_schema(&canonical)?;
            match schema
                .columns
                .iter()
                .find(|c| c.name.eq_ignore_ascii_case(&col))
            {
                Some(actual) => query.order_by = Some(actual.name.clone()),
                None => {
                    return Err(Error::InvalidParameter(format!(
                        "'{col}' is not a column of table '{canonical}'"
                    )));
                }
            }
        }
        self.records.records(&canonical, &query)
    }

    /// Relationships between tables (declared + inferred).
    pub fn relationships(&self) -> Result<Vec<Relationship>> {
        self.introspection.relationships()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{
        ColumnInfo, DatabaseInfo, HealthCheck, HealthResponse, Relationship, SchemaDump,
        TableSchema, TableSummary,
    };
    use crate::repository::RecordQuery;

    /// Minimal in-memory fake implementing both repository traits.
    #[derive(Clone)]
    struct FakeDb {
        tables: Vec<TableSummary>,
        columns: Vec<(String, Vec<String>)>, // (table, columns)
    }

    impl FakeDb {
        fn new() -> Self {
            Self {
                tables: vec![
                    TableSummary {
                        name: "ACCT".into(),
                        kind: "table".into(),
                        row_count: Some(3),
                        column_count: 2,
                        description: None,
                    },
                    TableSummary {
                        name: "Report Custom Pool".into(),
                        kind: "table".into(),
                        row_count: Some(0),
                        column_count: 1,
                        description: None,
                    },
                ],
                columns: vec![
                    ("ACCT".into(), vec!["hacct".into(), "szFull".into()]),
                    ("Report Custom Pool".into(), vec!["hitem".into()]),
                ],
            }
        }
    }

    impl DatabaseIntrospection for FakeDb {
        fn database_info(&self) -> Result<DatabaseInfo> {
            Ok(DatabaseInfo {
                path: "/fake".into(),
                sqlite_version: "3.45.1".into(),
                page_size: Some(4096),
                size_bytes: 1,
                read_only: true,
                integrity: "ok".into(),
                table_count: 2,
                view_count: 0,
                index_count: 0,
                trigger_count: 0,
                total_records: 3,
            })
        }
        fn schema(&self) -> Result<SchemaDump> {
            Ok(SchemaDump {
                sqlite_version: "3.45.1".into(),
                tables: vec![],
                views: vec![],
            })
        }
        fn tables(&self) -> Result<Vec<TableSummary>> {
            Ok(self.tables.clone())
        }
        fn table_schema(&self, table: &str) -> Result<TableSchema> {
            let cols = self
                .columns
                .iter()
                .find(|(t, _)| t == table)
                .map(|(_, c)| c.clone())
                .unwrap_or_default();
            Ok(TableSchema {
                name: table.into(),
                kind: "table".into(),
                row_count: Some(0),
                columns: cols
                    .into_iter()
                    .map(|n| ColumnInfo {
                        name: n,
                        data_type: Some("TEXT".into()),
                        not_null: false,
                        default_value: None,
                        is_primary_key: false,
                        primary_key_position: None,
                    })
                    .collect(),
                primary_key: vec![],
                foreign_keys: vec![],
                indexes: vec![],
                create_sql: None,
                description: None,
            })
        }
        fn relationships(&self) -> Result<Vec<Relationship>> {
            Ok(vec![])
        }
        fn health(&self) -> Result<HealthResponse> {
            Ok(HealthResponse::new(vec![HealthCheck {
                name: "fake".into(),
                ok: true,
                detail: None,
            }]))
        }
    }

    impl RecordAccess for FakeDb {
        fn records(&self, table: &str, query: &RecordQuery) -> Result<RecordPage> {
            Ok(RecordPage {
                table: table.into(),
                columns: vec![],
                records: vec![],
                total: 0,
                limit: query.limit,
                offset: query.offset,
                order_by: query.order_by.clone(),
                order_descending: query.descending,
            })
        }
    }

    fn service() -> DatabaseService<FakeDb, FakeDb> {
        let db = FakeDb::new();
        DatabaseService::new(db.clone(), db)
    }

    #[test]
    fn resolve_is_case_insensitive_and_exact_first() {
        let svc = service();
        assert_eq!(svc.resolve_table("ACCT").unwrap(), "ACCT");
        assert_eq!(svc.resolve_table("acct").unwrap(), "ACCT");
        assert_eq!(svc.resolve_table("report custom pool").unwrap(), "Report Custom Pool");
    }

    #[test]
    fn unknown_table_is_not_found() {
        let svc = service();
        assert!(matches!(
            svc.resolve_table("NOPE"),
            Err(Error::TableNotFound(_))
        ));
    }

    #[test]
    fn injection_like_names_are_rejected() {
        let svc = service();
        assert!(matches!(
            svc.resolve_table("ACCT\"; DROP TABLE ACCT; --"),
            Err(Error::InvalidParameter(_))
        ));
    }

    #[test]
    fn records_validates_order_by_against_schema() {
        let svc = service();
        let ok = svc.records("acct", Some("szFull".into()), false, None, None);
        assert!(ok.is_ok());
        let bad = svc.records("acct", Some("nope".into()), false, None, None);
        assert!(matches!(bad, Err(Error::InvalidParameter(_))));
        // order_by normalised to canonical case
        let page = svc.records("acct", Some("SZFULL".into()), true, Some(10), None).unwrap();
        assert_eq!(page.order_by.as_deref(), Some("szFull"));
        assert!(page.order_descending);
        assert_eq!(page.limit, 10);
    }

    #[test]
    fn descriptions_are_attached() {
        let svc = service();
        let tables = svc.tables().unwrap();
        let acct = tables.iter().find(|t| t.name == "ACCT").unwrap();
        assert!(acct.description.is_some());
    }
}