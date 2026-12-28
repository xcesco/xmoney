//! Paged record access.
//!
//! Only table/column *names* reach this module (validated upstream by
//! `xmoney-core::DatabaseService`); they are re-quoted here defensively.
//! Values are bound as parameters, never interpolated.

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, Connection, Row};
use serde_json::{Map, Value as JsonValue};
use xmoney_core::models::RecordPage;
use xmoney_core::Result;
use xmoney_core::identifiers::quote_identifier;
use xmoney_core::repository::RecordQuery;

use crate::introspection::column_infos;
use crate::map_err;

/// Maps one SQLite value onto JSON.
///
/// NULL → `null`; INTEGER → number; REAL → number (non-finite values become
/// strings, since JSON has no NaN/Infinity); TEXT → string; BLOB →
/// `{"$blob_hex": "<lowercase hex>"}`.
fn json_value(row: &Row, idx: usize) -> rusqlite::Result<JsonValue> {
    let v: SqlValue = row.get(idx)?;
    Ok(match v {
        SqlValue::Null => JsonValue::Null,
        SqlValue::Integer(i) => JsonValue::from(i),
        SqlValue::Real(f) => {
            if f.is_finite() {
                JsonValue::from(f)
            } else {
                JsonValue::String(f.to_string())
            }
        }
        SqlValue::Text(t) => JsonValue::String(t),
        SqlValue::Blob(b) => {
            let mut hex = String::with_capacity(b.len() * 2);
            for byte in &b {
                hex.push_str(&format!("{byte:02x}"));
            }
            let mut map = Map::new();
            map.insert("$blob_hex".into(), JsonValue::String(hex));
            JsonValue::Object(map)
        }
    })
}

/// Fetches one page of records from `table` (canonical name).
pub(crate) fn records(conn: &Connection, table: &str, query: &RecordQuery) -> Result<RecordPage> {
    let cols = column_infos(conn, table)?;
    if cols.is_empty() {
        return Err(xmoney_core::Error::TableNotFound(table.to_string()));
    }
    let col_names: Vec<String> = cols.iter().map(|c| c.name.clone()).collect();

    let total: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM {}", quote_identifier(table)),
            [],
            |r| r.get(0),
        )
        .map_err(map_err)?;

    let mut sql = format!(
        "SELECT {} FROM {}",
        col_names
            .iter()
            .map(|c| quote_identifier(c))
            .collect::<Vec<_>>()
            .join(", "),
        quote_identifier(table)
    );
    if let Some(ob) = &query.order_by {
        // `col IS NULL` first: NULLs sort last in both directions.
        let dir = if query.descending { "DESC" } else { "ASC" };
        sql.push_str(&format!(
            " ORDER BY {} IS NULL, {} {}",
            quote_identifier(ob),
            quote_identifier(ob),
            dir
        ));
    }
    sql.push_str(" LIMIT ? OFFSET ?");

    let mut stmt = conn.prepare(&sql).map_err(map_err)?;
    let mut rows = Vec::new();
    let page = stmt
        .query_map(params![query.limit as i64, query.offset as i64], |r| {
            let mut map = Map::with_capacity(col_names.len());
            for (i, name) in col_names.iter().enumerate() {
                map.insert(name.clone(), json_value(r, i)?);
            }
            Ok(JsonValue::Object(map))
        })
        .map_err(map_err)?;
    // LIMIT/OFFSET bound the page; materialise it.
    for row in page {
        rows.push(row.map_err(map_err)?);
    }

    Ok(RecordPage {
        table: table.to_string(),
        columns: col_names,
        records: rows,
        total: total.max(0) as u64,
        limit: query.limit,
        offset: query.offset,
        order_by: query.order_by.clone(),
        order_descending: query.descending,
    })
}