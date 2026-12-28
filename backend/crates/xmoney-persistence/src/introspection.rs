//! Schema introspection over a read-only SQLite connection.
//!
//! Everything is derived from `sqlite_master` and the `PRAGMA` family
//! (`table_info`, `foreign_key_list`, `index_list`, `index_info`,
//! `integrity_check`, `page_size`, `query_only`) — no client SQL.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::Connection;
use xmoney_core::identifiers::{handle_candidates, quote_identifier};
use xmoney_core::models::{
    ColumnInfo, DatabaseInfo, ForeignKeyInfo, HealthCheck, HealthResponse, IndexInfo,
    Relationship, RelationshipKind, SchemaDump, TableSchema, TableSummary, ViewSchema,
};
use xmoney_core::{descriptions::table_description, Error, Result};

use crate::map_err;

/// One row of `sqlite_master` (user objects only).
pub(crate) struct MasterObject {
    pub kind: String, // "table" | "view" | "index" | "trigger"
    pub name: String,
    pub sql: Option<String>,
}

/// Lists every user object (skips `sqlite_*` internals and system objects).
pub(crate) fn list_objects(conn: &Connection) -> Result<Vec<MasterObject>> {
    let mut stmt = conn
        .prepare(
            "SELECT type, name, sql FROM sqlite_master \
             WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL \
             ORDER BY type, name",
        )
        .map_err(map_err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok(MasterObject {
                kind: r.get(0)?,
                name: r.get(1)?,
                sql: r.get(2)?,
            })
        })
        .map_err(map_err)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(map_err)?);
    }
    Ok(out)
}

/// Column info of a table/view via `PRAGMA table_info`.
pub(crate) fn column_infos(conn: &Connection, table: &str) -> Result<Vec<ColumnInfo>> {
    let sql = format!("PRAGMA table_info({})", quote_identifier(table));
    let mut stmt = conn.prepare(&sql).map_err(map_err)?;
    let rows = stmt
        .query_map([], |r| {
            let pk: i64 = r.get(5)?;
            Ok(ColumnInfo {
                name: r.get(1)?,
                data_type: r.get(2)?,
                not_null: r.get(3)?,
                default_value: r.get(4)?,
                is_primary_key: pk > 0,
                primary_key_position: (pk > 0).then(|| pk as u32),
            })
        })
        .map_err(map_err)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(map_err)?);
    }
    Ok(out)
}

/// Declared foreign keys via `PRAGMA foreign_key_list`.
pub(crate) fn foreign_keys(conn: &Connection, table: &str) -> Result<Vec<ForeignKeyInfo>> {
    let sql = format!("PRAGMA foreign_key_list({})", quote_identifier(table));
    let mut stmt = conn.prepare(&sql).map_err(map_err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok(ForeignKeyInfo {
                from_columns: vec![r.get(3)?],
                to_table: r.get(2)?,
                to_columns: vec![r.get(4)?],
                on_update: r.get(5)?,
                on_delete: r.get(6)?,
            })
        })
        .map_err(map_err)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(map_err)?);
    }
    Ok(out)
}

/// Indexes via `PRAGMA index_list` + `PRAGMA index_info`.
pub(crate) fn indexes(conn: &Connection, table: &str) -> Result<Vec<IndexInfo>> {
    let list_sql = format!("PRAGMA index_list({})", quote_identifier(table));
    let mut stmt = conn.prepare(&list_sql).map_err(map_err)?;
    let listed: Vec<(Option<String>, bool, String, bool)> = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, Option<String>>(1)?,
                r.get::<_, bool>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, bool>(4)?,
            ))
        })
        .map_err(map_err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(map_err)?;

    let mut out = Vec::new();
    for (name, unique, origin, partial) in listed {
        let mut columns = Vec::new();
        if let Some(idx_name) = &name {
            let info_sql = format!("PRAGMA index_info({})", quote_identifier(idx_name));
            let mut istmt = conn.prepare(&info_sql).map_err(map_err)?;
            let irows = istmt
                .query_map([], |r| r.get::<_, String>(2))
                .map_err(map_err)?;
            for row in irows {
                columns.push(row.map_err(map_err)?);
            }
        }
        out.push(IndexInfo {
            name,
            columns,
            unique,
            origin,
            partial,
        });
    }
    Ok(out)
}

/// `SELECT COUNT(*)` of a table or view.
pub(crate) fn row_count(conn: &Connection, table: &str) -> Result<u64> {
    let sql = format!("SELECT COUNT(*) FROM {}", quote_identifier(table));
    let n: i64 = conn.query_row(&sql, [], |r| r.get(0)).map_err(map_err)?;
    Ok(n.max(0) as u64)
}

/// Locates an object in `sqlite_master` (returns its kind and SQL).
fn locate(conn: &Connection, name: &str) -> Result<(String, Option<String>)> {
    conn.query_row(
        "SELECT type, sql FROM sqlite_master WHERE name = ? AND sql IS NOT NULL",
        [name],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .map_err(map_err)
    .map_err(|e: Error| match e {
        Error::Database(_) => Error::TableNotFound(name.to_string()),
        other => other,
    })
}

/// SQLite library version string.
fn sqlite_version() -> String {
    unsafe { std::ffi::CStr::from_ptr(rusqlite::ffi::sqlite3_libversion()) }
        .to_string_lossy()
        .into_owned()
}

/// `GET /database/info` payload.
pub(crate) fn database_info(conn: &Connection, path: &Path) -> Result<DatabaseInfo> {
    let sqlite_version = sqlite_version();
    let size_bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let page_size: Option<u32> = conn
        .query_row("PRAGMA page_size", [], |r| r.get::<_, i64>(0))
        .ok()
        .map(|v| v as u32);
    let read_only: bool = conn
        .query_row("PRAGMA query_only", [], |r| r.get::<_, i64>(0))
        .map(|v| v == 1)
        .unwrap_or(true);
    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .unwrap_or_else(|_| "unavailable".to_string());

    let mut table_count = 0u32;
    let mut view_count = 0u32;
    let mut index_count = 0u32;
    let mut trigger_count = 0u32;
    let mut total_records = 0u64;
    for obj in list_objects(conn)? {
        match obj.kind.as_str() {
            "table" => {
                table_count += 1;
                total_records += row_count(conn, &obj.name)?;
            }
            "view" => view_count += 1,
            "index" => index_count += 1,
            "trigger" => trigger_count += 1,
            _ => {}
        }
    }

    Ok(DatabaseInfo {
        path: path.display().to_string(),
        sqlite_version,
        page_size,
        size_bytes,
        read_only,
        integrity,
        table_count,
        view_count,
        index_count,
        trigger_count,
        total_records,
    })
}

/// Full schema dump.
pub(crate) fn schema(conn: &Connection) -> Result<SchemaDump> {
    let sqlite_version = sqlite_version();
    let mut tables = Vec::new();
    let mut views = Vec::new();
    for obj in list_objects(conn)? {
        match obj.kind.as_str() {
            "table" => tables.push(TableSchema {
                name: obj.name.clone(),
                kind: "table".into(),
                row_count: Some(row_count(conn, &obj.name)?),
                columns: column_infos(conn, &obj.name)?,
                primary_key: column_infos(conn, &obj.name)?
                    .into_iter()
                    .filter(|c| c.is_primary_key)
                    .map(|c| c.name)
                    .collect(),
                foreign_keys: foreign_keys(conn, &obj.name)?,
                indexes: indexes(conn, &obj.name)?,
                create_sql: obj.sql.clone(),
                description: table_description(&obj.name).map(str::to_string),
            }),
            "view" => views.push(ViewSchema {
                name: obj.name.clone(),
                create_sql: obj.sql.clone(),
                description: table_description(&obj.name).map(str::to_string),
            }),
            _ => {}
        }
    }
    tables.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    views.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(SchemaDump {
        sqlite_version,
        tables,
        views,
    })
}

/// Lightweight table/view list.
pub(crate) fn tables(conn: &Connection) -> Result<Vec<TableSummary>> {
    let mut out = Vec::new();
    for obj in list_objects(conn)? {
        let (kind, cols) = match obj.kind.as_str() {
            "table" => ("table", Some(column_infos(conn, &obj.name)?)),
            "view" => ("view", None),
            _ => continue,
        };
        out.push(TableSummary {
            name: obj.name.clone(),
            kind: kind.into(),
            row_count: cols.as_ref().map(|_| row_count(conn, &obj.name).ok()).flatten(),
            column_count: cols.map(|c| c.len() as u32).unwrap_or(0),
            description: table_description(&obj.name).map(str::to_string),
        });
    }
    Ok(out)
}

/// Detailed schema of a single table or view.
pub(crate) fn table_schema(conn: &Connection, table: &str) -> Result<TableSchema> {
    let (kind, sql) = locate(conn, table)?;
    let columns = column_infos(conn, table)?;
    let primary_key = columns
        .iter()
        .filter(|c| c.is_primary_key)
        .map(|c| c.name.clone())
        .collect();
    let is_view = kind == "view";
    Ok(TableSchema {
        name: table.into(),
        kind: kind.clone(),
        row_count: if is_view { None } else { Some(row_count(conn, table)?) },
        columns,
        primary_key,
        foreign_keys: if is_view { vec![] } else { foreign_keys(conn, table)? },
        indexes: if is_view { vec![] } else { indexes(conn, table)? },
        create_sql: sql,
        description: table_description(table).map(str::to_string),
    })
}

/// Per-table metadata cache used by the relationship inference.
struct TableMeta {
    columns: Vec<ColumnInfo>,
    indexed: HashSet<String>,
    pk: Vec<String>,
}

fn collect_meta(conn: &Connection, names: &[String]) -> Result<HashMap<String, TableMeta>> {
    let mut meta = HashMap::new();
    for name in names {
        let columns = column_infos(conn, name)?;
        let mut indexed = HashSet::new();
        for idx in indexes(conn, name)? {
            for c in idx.columns {
                indexed.insert(c);
            }
        }
        let pk = columns
            .iter()
            .filter(|c| c.is_primary_key)
            .map(|c| c.name.clone())
            .collect();
        meta.insert(
            name.clone(),
            TableMeta {
                columns,
                indexed,
                pk,
            },
        );
    }
    Ok(meta)
}

/// Money handle columns whose target column name differs from the source
/// column name (the generic `h<Table>` rule cannot see them).
/// `(from_table, from_column, to_table, to_column, note)`.
const SPECIAL_HANDLES: &[(&str, &str, &str, &str, &str)] = &[
    ("TRN_XFER", "htrnFrom", "TRN", "htrn", "source leg of an account transfer"),
    ("TRN_XFER", "htrnLink", "TRN", "htrn", "target leg of an account transfer"),
    ("XACCT", "htrnIdLast", "TRN", "htrn", "last transaction recorded for the account"),
    ("TRN", "lHcrncUser", "CRNC", "hcrnc", "original currency of a foreign-currency transaction"),
    ("ACCT", "hcatInterest", "CAT", "hcat", "interest category of the account"),
    ("ACCT", "hcatPrincipal", "CAT", "hcat", "principal category of the account"),
    ("ACCT", "hcatService", "CAT", "hcat", "service-fee category of the account"),
    ("ACCT", "hcatOpenAdj", "CAT", "hcat", "opening budget adjustment category"),
    ("ACCT", "hcatEndAdj", "CAT", "hcat", "closing budget adjustment category"),
    ("ACCT", "hcatEmpMatch", "CAT", "hcat", "employee match category"),
    ("ACCT", "hcatEmpMatchPost", "CAT", "hcat", "employee match category (post-tax)"),
    ("CRNC_EXCHG", "hcrncFrom", "CRNC", "hcrnc", "source currency of an exchange rate"),
    ("CRNC_EXCHG", "hcrncTo", "CRNC", "hcrnc", "target currency of an exchange rate"),
    ("CNTRY", "hcrncDef", "CRNC", "hcrnc", "default currency of the country"),
];

/// Relationships: declared foreign keys first, then the Money handle
/// convention (`h<Table>` columns pointing at another table's handle/PK).
///
/// A relationship is `verified` when the target column is the target's
/// primary key or when an index covers the source (or target) column;
/// otherwise it is `hypothesized`.
pub(crate) fn relationships(conn: &Connection) -> Result<Vec<Relationship>> {
    let objects = list_objects(conn)?;
    let table_names: Vec<String> = objects
        .iter()
        .filter(|o| o.kind == "table")
        .map(|o| o.name.clone())
        .collect();
    let meta = collect_meta(conn, &table_names)?;

    let mut out: Vec<Relationship> = Vec::new();

    // 1. Declared foreign keys (none in the Money export, but honour them).
    for name in &table_names {
        for fk in foreign_keys(conn, name)? {
            out.push(Relationship {
                from_table: name.clone(),
                from_column: fk.from_columns.join(", "),
                to_table: fk.to_table.clone(),
                to_column: fk.to_columns.join(", "),
                kind: RelationshipKind::Verified,
                note: Some("declared foreign key".into()),
            });
        }
    }

    // 2. Handle-convention inference.
    for name in &table_names {
        let Some(source_meta) = meta.get(name) else { continue };
        for col in &source_meta.columns {
            let cname = col.name.as_str();
            let mut matched = false;
            for candidate in handle_candidates(cname) {
                let Some(target_name) = table_names
                    .iter()
                    .find(|t| t.eq_ignore_ascii_case(&candidate))
                else {
                    continue;
                };
                let Some(target_meta) = meta.get(target_name) else {
                    continue;
                };
                // The target must expose a column with the same handle name
                // (Money convention: both sides share the handle column name).
                let has_col = target_meta
                    .columns
                    .iter()
                    .any(|c| c.name.eq_ignore_ascii_case(cname));
                if !has_col {
                    continue;
                }
                let is_target_pk = target_meta.pk.iter().any(|c| c.eq_ignore_ascii_case(cname));
                // Skip trivial self-PK matches (e.g. ACCT.hacct -> ACCT.hacct):
                // a handle column that *is* the table's own primary key is not
                // a relationship. Genuine self-references (hierarchy columns
                // like CAT.hcatParent, which are not PKs) are kept.
                if target_name.eq_ignore_ascii_case(name) && is_target_pk {
                    matched = true;
                    break;
                }
                let verified =
                    is_target_pk || source_meta.indexed.contains(cname) || target_meta.indexed.contains(cname);
                let note = if target_name.eq_ignore_ascii_case(name) {
                    Some("self-reference (hierarchy)".to_string())
                } else {
                    None
                };
                out.push(Relationship {
                    from_table: name.clone(),
                    from_column: cname.to_string(),
                    to_table: target_name.clone(),
                    to_column: cname.to_string(),
                    kind: if verified {
                        RelationshipKind::Verified
                    } else {
                        RelationshipKind::Hypothesized
                    },
                    note,
                });
                matched = true;
                break;
            }
            // 3. Special-cased handles (target column differs).
            if !matched {
                for (ft, fc, tt, tc, note) in SPECIAL_HANDLES {
                    if name.eq_ignore_ascii_case(ft) && cname.eq_ignore_ascii_case(fc) {
                        let verified = source_meta.indexed.contains(cname)
                            || meta
                                .get(*tt)
                                .map(|m| m.pk.iter().any(|c| c.eq_ignore_ascii_case(tc)))
                                .unwrap_or(false);
                        out.push(Relationship {
                            from_table: name.clone(),
                            from_column: cname.to_string(),
                            to_table: (*tt).to_string(),
                            to_column: (*tc).to_string(),
                            kind: if verified {
                                RelationshipKind::Verified
                            } else {
                                RelationshipKind::Hypothesized
                            },
                            note: Some((*note).to_string()),
                        });
                    }
                }
            }
        }
    }

    // Deterministic order.
    out.sort_by(|a, b| {
        (a.from_table.to_lowercase(), a.from_column.to_lowercase())
            .cmp(&(b.from_table.to_lowercase(), b.from_column.to_lowercase()))
    });
    out.dedup();
    Ok(out)
}

/// Health sub-checks: file, read-only connection, integrity.
pub(crate) fn health(conn: &Connection, path: &Path) -> Result<HealthResponse> {
    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let checks = vec![
        HealthCheck {
            name: "database_file".into(),
            ok: size > 0,
            detail: Some(format!("{} bytes", size)),
        },
        HealthCheck {
            name: "read_only_connection".into(),
            ok: conn
                .query_row("PRAGMA query_only", [], |r| r.get::<_, i64>(0))
                .map(|v| v == 1)
                .unwrap_or(false),
            detail: Some("opened with SQLITE_OPEN_READ_ONLY".into()),
        },
        HealthCheck {
            name: "integrity_check".into(),
            ok: {
                let v: String = conn
                    .query_row("PRAGMA integrity_check", [], |r| r.get(0))
                    .unwrap_or_else(|_| "error".into());
                v == "ok"
            },
            detail: None,
        },
    ];
    Ok(HealthResponse::new(checks))
}