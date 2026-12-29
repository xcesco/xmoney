//! JSONL export → source-format SQLite (issue #1).
//!
//! The Rust replacement of `tools/load_sqlite.py`: the helper's
//! `schema.json` + one JSONL file per table become a SQLite database
//! shaped exactly like the source the ETL and the domain queries read
//! — **same type map, same 11 indexes, same 6 views**. Python
//! disappears from every shipped edition; `tools/` stays the
//! developer-only original.
//!
//! The golden contract: `tests/fixtures/money_test_export/` (committed)
//! builds 19 tables / 56 rows with **no issues**, and the pinned rows
//! (the ITL transaction, the NULL-date row, the control-character
//! budget name, the SQL-injection column, the BLOB, the category
//! groups) come out verbatim.
//! The real `tools/build/` export (gitignored, 60 tables / 19,954 rows)
//! builds clean too — gated on the files being present.

use std::collections::BTreeSet;
use std::fs::File;
use std::io::BufRead;
use std::io::BufReader;
use std::path::Path;

use rusqlite::types::Value as SqlValue;
use rusqlite::{params_from_iter, Connection, OpenFlags};
use serde::Deserialize;
use serde_json::Value;
use xmoney_core::{Error, Result};

/// Jackcess type → SQLite type — the same map as `load_sqlite.py`
/// (unknown types fall back to TEXT).
fn sqlite_type(t: &str) -> &'static str {
    match t {
        "BOOLEAN" | "BYTE" | "INT" | "LONG" | "BIG_INT" => "INTEGER",
        "MONEY" | "DOUBLE" | "FLOAT" | "NUMERIC" => "REAL",
        "SHORT_DATE_TIME" | "EXT_DATE_TIME" | "TEXT" | "MEMO" | "GUID" => "TEXT",
        "BINARY" | "OLE" => "BLOB",
        _ => "TEXT",
    }
}

/// The 11 handle indexes (the same list as `load_sqlite.py`).
const INDEXES: &[(&str, &str, &str)] = &[
    ("idx_TRN_hacct", "TRN", "hacct"),
    ("idx_TRN_hcat", "TRN", "hcat"),
    ("idx_TRN_hpay", "TRN", "hpay"),
    ("idx_TRN_dt", "TRN", "dt"),
    ("idx_TRN_XFER_from", "TRN_XFER", "htrnFrom"),
    ("idx_TRN_XFER_to", "TRN_XFER", "htrnLink"),
    ("idx_CAT_parent", "CAT", "hcatParent"),
    ("idx_PAY_parent", "PAY", "hpayParent"),
    ("idx_SIC_hcat", "SIC", "hcat"),
    ("idx_SP_hsec", "SP", "hsec"),
    ("idx_SOQ_hsec", "SOQ", "hsec"),
];

/// The 6 ready-made views (verbatim from `load_sqlite.py`): the ETL's
/// reconciliation reads `v_SALDI_CONTO` and `v_RENDCONTO_ANNUALE`, the
/// domain queries read the rest.
const VIEWS: &[(&str, &str)] = &[
    (
        "v_TRN",
        "CREATE VIEW v_TRN AS \
         SELECT t.htrn, \
                t.dt               AS data, \
                substr(t.dt, 1, 4) AS anno, \
                t.amt              AS importo, \
                t.amtVat           AS iva, \
                t.szId             AS n_assegno, \
                t.mMemo            AS memo, \
                a.szFull           AS conto, \
                a.szAls            AS conto_alias, \
                crac.szIsoCode     AS valuta_conto, \
                cat.szFull         AS categoria, \
                cat.szAls          AS categoria_alias, \
                p.szFull           AS contatore, \
                t.amtUser          AS importo_valuta_originaria, \
                cru.szIsoCode      AS valuta_originaria, \
                t.fCCPmt           AS pago_carta, \
                t.fDebtPlan        AS rata_debito, \
                t.fRefund          AS rimborso, \
                t.fReimburse       AS anticipata \
         FROM TRN t \
         LEFT JOIN ACCT   a    ON a.hacct  = t.hacct \
         LEFT JOIN CRNC   crac ON crac.hcrnc = a.hcrnc \
         LEFT JOIN CAT    cat  ON cat.hcat = t.hcat \
         LEFT JOIN PAY    p    ON p.hpay   = t.hpay \
         LEFT JOIN CRNC   cru  ON cru.hcrnc = t.lHcrncUser",
    ),
    (
        "v_TRN_XFER",
        "CREATE VIEW v_TRN_XFER AS \
         SELECT x.htrnFrom, x.htrnLink, \
                tf.dt     AS data, \
                tf.amt    AS importo, \
                tf.mMemo  AS memo, \
                af.szFull AS conto_da, \
                a2.szFull AS conto_a \
         FROM TRN_XFER x \
         JOIN TRN tf       ON tf.htrn = x.htrnFrom \
         LEFT JOIN TRN tl  ON tl.htrn = x.htrnLink \
         LEFT JOIN ACCT af ON af.hacct = tf.hacct \
         LEFT JOIN ACCT a2 ON a2.hacct = tl.hacct",
    ),
    (
        "v_SALDI_CONTO",
        "CREATE VIEW v_SALDI_CONTO AS \
         SELECT a.hacct, \
                a.szFull        AS conto, \
                a.szAls         AS alias, \
                a.fClosed       AS chiuso, \
                cr.szIsoCode    AS valuta, \
                a.dtOpen        AS apertura, \
                a.amtOpen       AS saldo_apertura, \
                a.dtEndRec      AS data_chiusura, \
                a.amtEndRec     AS saldo_chiusura, \
                COUNT(t.htrn)   AS n_trn, \
                COALESCE(SUM(t.amt), 0) AS saldo_calcolato, \
                MAX(t.dt)       AS ultima_operazione \
         FROM ACCT a \
         LEFT JOIN CRNC cr ON cr.hcrnc = a.hcrnc \
         LEFT JOIN TRN t   ON t.hacct  = a.hacct \
         GROUP BY a.hacct",
    ),
    (
        "v_RENDCONTO_ANNUALE",
        "CREATE VIEW v_RENDCONTO_ANNUALE AS \
         SELECT substr(t.dt, 1, 4) AS anno, \
                COUNT(*)           AS n_operazioni, \
                ROUND(SUM(CASE WHEN t.amt < 0 THEN t.amt ELSE 0 END), 2) AS uscite, \
                ROUND(SUM(CASE WHEN t.amt > 0 THEN t.amt ELSE 0 END), 2) AS entrate, \
                ROUND(SUM(t.amt), 2) AS netto \
         FROM TRN t \
         LEFT JOIN CAT c ON c.hcat = t.hcat \
         WHERE t.dt IS NOT NULL \
           AND t.htrn NOT IN (SELECT htrnFrom FROM TRN_XFER) \
           AND t.htrn NOT IN (SELECT htrnLink FROM TRN_XFER) \
           AND (c.szFull IS NULL OR c.szFull NOT LIKE 'Trasf.%') \
         GROUP BY substr(t.dt, 1, 4)",
    ),
    (
        "v_TITOLI",
        "CREATE VIEW v_TITOLI AS \
         SELECT s.hsec, s.szFull AS titolo, s.szSymbol AS simbolo, s.sct AS tipo, \
                cr.szIsoCode AS valuta, cn.szFull AS nazione \
         FROM SEC s \
         LEFT JOIN CRNC cr ON cr.hcrnc  = s.hcrnc \
         LEFT JOIN CNTRY cn ON cn.hcntry = s.hcntry",
    ),
    (
        "v_PREZZI_TITOLI",
        "CREATE VIEW v_PREZZI_TITOLI AS \
         SELECT s.szFull AS titolo, s.szSymbol AS simbolo, \
                sp.dt AS data, sp.dPrice AS prezzo, sp.vol AS volume, sp.src AS sorgente \
         FROM SP sp \
         LEFT JOIN SEC s ON s.hsec = sp.hsec",
    ),
];

// ---------------------------------------------------------------------------
// The export contract (the helper's schema.json — `DumpMoney`-identical).
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportSchema {
    // Provenance fields: parsed (the contract demands they exist) but
    // never read by the builder.
    #[serde(default)]
    #[allow(dead_code)]
    source: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    bytes: Option<u64>,
    tables: Vec<ExportTable>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportTable {
    name: String,
    file: String,
    // Provenance/metadata fields: parsed but never read (the builder
    // trusts `exported` and the column list only).
    #[serde(default)]
    #[allow(dead_code)]
    system: bool,
    #[serde(default)]
    #[allow(dead_code)]
    hidden: bool,
    #[serde(default)]
    #[allow(dead_code)]
    row_count: i64,
    /// The rows the export iterated — the authoritative count the
    /// builder checks the loaded rows against.
    #[serde(default)]
    exported: i64,
    #[serde(default)]
    primary_key: Vec<String>,
    columns: Vec<ExportColumn>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportColumn {
    name: String,
    r#type: String,
}

/// What one build produced: table/row totals and the diagnostic
/// issues (skipped indexes/views, PK demotions, count mismatches). An
/// empty `issues` is the contract the golden-export test pins.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuildReport {
    /// Tables created.
    pub tables: usize,
    /// Rows loaded in total.
    pub rows: i64,
    /// Diagnostic issues (empty = clean build).
    pub issues: Vec<String>,
}

/// Builds the source database from an export directory.
///
/// `db_path` is replaced (the `-wal`/`-shm` siblings too): the builder
/// is idempotent by construction, like the Python original.
pub fn build(export_dir: &Path, db_path: &Path) -> Result<BuildReport> {
    let schema_path = export_dir.join("schema.json");
    let schema_text = std::fs::read_to_string(&schema_path)
        .map_err(|e| Error::DatabaseNotFound(format!("{}: {e}", schema_path.display())))?;
    let schema: ExportSchema =
        serde_json::from_str(&schema_text).map_err(|e| Error::CorruptFile(format!("schema.json: {e}")))?;

    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", db_path.display()));
    }
    if let Some(parent) = db_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| Error::Database(format!("cannot create {}: {e}", parent.display())))?;
        }
    }
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
    )
    .map_err(|e| Error::Database(format!("cannot create {}: {e}", db_path.display())))?;

    let mut issues = Vec::new();
    let mut tables = 0;
    let mut rows = 0;
    for t in &schema.tables {
        match build_table(&conn, export_dir, t, &mut issues) {
            Ok(n) => {
                tables += 1;
                rows += n;
            }
            Err(e) => issues.push(format!("{}: {e}", t.name)),
        }
    }

    // Indexes and views: a missing table (or a view whose tables are
    // absent) is an issue, never a fatal — the golden contract pins
    // the empty case.
    let existing = table_names(&conn)?;
    for (name, tbl, col) in INDEXES {
        if !existing.contains(*tbl) {
            issues.push(format!("{name}: table {tbl} absent — index skipped"));
            continue;
        }
        if let Err(e) = conn.execute(
            &format!("CREATE INDEX {} ON {} ({})", q(name), q(tbl), q(col)),
            [],
        ) {
            issues.push(format!("{name}: {e}"));
        }
    }
    for (name, sql) in VIEWS {
        if let Err(e) = conn.execute(sql, []) {
            issues.push(format!("{name}: {e}"));
        }
    }
    conn.execute_batch("ANALYZE")
        .map_err(|e| Error::Database(format!("ANALYZE: {e}")))?;

    Ok(BuildReport { tables, rows, issues })
}

fn build_table(conn: &Connection, export_dir: &Path, t: &ExportTable, issues: &mut Vec<String>) -> Result<i64> {
    let colnames: Vec<&str> = t.columns.iter().map(|c| c.name.as_str()).collect();
    let coltypes: Vec<&str> = t.columns.iter().map(|c| sqlite_type(&c.r#type)).collect();
    // Declared PK columns that exist in the table (a dangling PK name
    // is ignored, like the Python original).
    let pk: Vec<usize> = t
        .primary_key
        .iter()
        .filter_map(|p| colnames.iter().position(|c| c == p))
        .collect();

    // Read every row first: the PK-uniqueness decision needs all of
    // them (the datasets are small — the real file peaks at 19,954).
    let path = export_dir.join(format!("{}.jsonl", t.file));
    let file = File::open(&path)
        .map_err(|e| Error::DatabaseNotFound(format!("{}: {e}", path.display())))?;
    let reader = BufReader::new(file);
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut pk_ok = true;
    let mut rows: Vec<Vec<SqlValue>> = Vec::new();
    for line in reader.lines() {
        let line = line.map_err(|e| Error::Database(format!("read {}: {e}", path.display())))?;
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let rec: Value = serde_json::from_str(line)
            .map_err(|e| Error::CorruptFile(format!("{}: {e}", path.display())))?;
        let mut row = Vec::with_capacity(colnames.len());
        for (i, name) in colnames.iter().enumerate() {
            let v = rec.get(*name).unwrap_or(&Value::Null);
            row.push(conv(v, coltypes[i]));
        }
        if !pk.is_empty() && !seen.insert(pk_key(&row, &pk)) {
            pk_ok = false;
        }
        rows.push(row);
    }
    if !pk.is_empty() && !pk_ok {
        issues.push(format!("{}: PK not unique — PK clause dropped", t.name));
    }

    let create = create_sql(t, &colnames, &coltypes, if pk_ok && !pk.is_empty() { Some(&pk) } else { None });
    conn.execute(&create, [])
        .map_err(|e| Error::Database(format!("CREATE TABLE {}: {e}", t.name)))?;

    let insert = insert_sql(&t.name, &colnames);
    let mut stmt = conn
        .prepare(&insert)
        .map_err(|e| Error::Database(format!("INSERT INTO {}: {e}", t.name)))?;
    for row in &rows {
        stmt.execute(params_from_iter(row.iter()))
            .map_err(|e| Error::Database(format!("INSERT INTO {}: {e}", t.name)))?;
    }

    let n: i64 = conn
        .query_row(&format!("SELECT COUNT(*) FROM {}", q(&t.name)), [], |r| r.get(0))
        .map_err(|e| Error::Database(format!("COUNT {}: {e}", t.name)))?;
    if n != t.exported {
        issues.push(format!("{}: {n} != {} rows exported", t.name, t.exported));
    }
    Ok(n)
}

/// JSONL value → SQLite value (the `conv` of `load_sqlite.py`):
/// `{"$hex": …}` decodes to a BLOB for BLOB columns and stays the hex
/// string otherwise; bools become 0/1; integers in `i64` range stay
/// integers (bigger ones stringify, like the Python original); floats
/// stay floats; anything else stringifies.
fn conv(v: &Value, coltype: &str) -> SqlValue {
    match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(i64::from(*b)),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                SqlValue::Integer(i)
            } else if let Some(u) = n.as_u64() {
                if u <= i64::MAX as u64 {
                    SqlValue::Integer(u as i64)
                } else {
                    SqlValue::Text(u.to_string())
                }
            } else if let Some(f) = n.as_f64() {
                SqlValue::Real(f)
            } else {
                SqlValue::Text(n.to_string())
            }
        }
        Value::String(s) => SqlValue::Text(s.clone()),
        Value::Object(map) => {
            if let Some(hex) = map.get("$hex").and_then(Value::as_str) {
                if coltype == "BLOB" {
                    match unhex(hex) {
                        Some(b) => SqlValue::Blob(b),
                        None => SqlValue::Text(hex.to_string()),
                    }
                } else {
                    SqlValue::Text(hex.to_string())
                }
            } else {
                SqlValue::Text(v.to_string())
            }
        }
        Value::Array(_) => SqlValue::Text(v.to_string()),
    }
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    let bytes = s.as_bytes();
    (0..s.len() / 2)
        .map(|i| {
            u8::from_str_radix(
                std::str::from_utf8(&bytes[2 * i..2 * i + 2]).ok()?,
                16,
            )
            .ok()
        })
        .collect()
}

/// A deterministic key for the PK-uniqueness check (typed, so `1` and
/// `"1"` never collide).
fn pk_key(row: &[SqlValue], pk: &[usize]) -> String {
    pk.iter()
        .map(|i| match &row[*i] {
            SqlValue::Null => "n\u{0}".to_string(),
            SqlValue::Integer(v) => format!("i{v}"),
            SqlValue::Real(v) => format!("r{v}"),
            SqlValue::Text(v) => format!("s{v}"),
            SqlValue::Blob(v) => format!("b{}", hex::encode(v)),
        })
        .collect::<Vec<_>>()
        .join("\u{1}")
}

fn q(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

fn create_sql(
    t: &ExportTable,
    colnames: &[&str],
    coltypes: &[&str],
    pk: Option<&[usize]>,
) -> String {
    let defs: Vec<String> = colnames
        .iter()
        .zip(coltypes)
        .map(|(n, ty)| format!("{} {}", q(n), ty))
        .collect();
    let mut sql = format!("CREATE TABLE {} (\n  ", q(&t.name));
    sql.push_str(&defs.join(",\n  "));
    if let Some(pk) = pk {
        let cols: Vec<String> = pk.iter().map(|i| q(colnames[*i])).collect();
        sql.push_str(&format!(",\n  PRIMARY KEY ({})", cols.join(", ")));
    }
    sql.push_str("\n)");
    sql
}

fn insert_sql(table: &str, colnames: &[&str]) -> String {
    let cols: Vec<String> = colnames.iter().map(|n| q(n)).collect();
    let placeholders = vec!["?"; colnames.len()].join(", ");
    format!("INSERT INTO {} ({}) VALUES ({})", q(table), cols.join(", "), placeholders)
}

fn table_names(conn: &Connection) -> Result<BTreeSet<String>> {
    let mut stmt = conn
        .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        )
        .map_err(|e| Error::Database(format!("sqlite_master: {e}")))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| Error::Database(format!("sqlite_master: {e}")))?;
    let mut out = BTreeSet::new();
    for name in rows {
        out.insert(name.map_err(|e| Error::Database(format!("sqlite_master: {e}")))?);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
    }

    fn temp_db(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!("xmoney-import-{tag}-{}.sqlite", std::process::id()))
    }

    fn count(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {}", q(table)), [], |r| r.get(0))
            .unwrap_or_else(|e| panic!("COUNT {table}: {e}"))
    }

    /// The ungated contract: the committed golden export builds clean
    /// and every pinned value comes out verbatim.
    #[test]
    fn builds_the_committed_golden_export() {
        let root = repo_root().join("tests/fixtures/money_test_export");
        let db = temp_db("golden");
        let report = build(&root, &db).expect("build");
        assert_eq!(report.tables, 19);
        assert_eq!(report.rows, 56);
        assert_eq!(report.issues, Vec::<String>::new(), "{:?}", report.issues);

        let conn = Connection::open(&db).expect("open");
        assert_eq!(count(&conn, "TRN"), 7);
        assert_eq!(count(&conn, "ACCT"), 4);

        // Issue #28: the category-group table and the CAT.hct column
        // flow through the converter verbatim (NULL stays NULL — the
        // "never infer" case).
        assert_eq!(count(&conn, "CT"), 2);
        assert_eq!(count(&conn, "CAT"), 6);
        let groups: Vec<(i64, String)> = {
            let mut stmt = conn
                .prepare("SELECT hct, szFull FROM CT ORDER BY hct")
                .expect("prepare");
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .expect("query")
                .map(|r| r.expect("row"))
                .collect()
        };
        assert_eq!(groups, vec![(1, "Spese".to_string()), (2, "Redditi".to_string())]);
        let hcts: Vec<Option<i64>> = {
            let mut stmt = conn
                .prepare("SELECT hct FROM CAT ORDER BY hcat")
                .expect("prepare");
            stmt.query_map([], |r| r.get::<_, Option<i64>>(0))
                .expect("query")
                .map(|r| r.expect("row"))
                .collect()
        };
        assert_eq!(hcts, vec![Some(1), Some(1), Some(2), Some(1), Some(1), None]);

        // The ITL transaction: verbatim amounts, memo and date.
        let (amt, memo, amt_user, dt): (f64, String, f64, String) = conn
            .query_row(
                "SELECT amt, mMemo, amtUser, dt FROM TRN WHERE htrn = 1003",
                [],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                    ))
                },
            )
            .expect("TRN 1003");
        assert_eq!(amt, -97000.0);
        assert_eq!(memo, "spesa in lire");
        assert_eq!(amt_user, -97.0);
        assert_eq!(dt, "2001-06-01");

        // The NULL-date row: zero amount, NULL date.
        let (amt, dt): (f64, Option<String>) = conn
            .query_row("SELECT amt, dt FROM TRN WHERE htrn = 1006", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .expect("TRN 1006");
        assert_eq!(amt, 0.0);
        assert_eq!(dt, None);

        // The control-character budget name: stored verbatim (the
        // domain maps it to NULL later, the source keeps it).
        let sz: String = conn
            .query_row("SELECT szFull FROM BGT WHERE hbgt = 2", [], |r| r.get(0))
            .expect("BGT 2");
        assert_eq!(sz, "\u{1}\u{2}\u{3}");

        // The injection column and the BLOB: quoted identifiers and
        // `{"$hex": …}` decoding.
        let (val, data): (String, Vec<u8>) = conn
            .query_row(
                "SELECT val, mData FROM \"Odd Name\" WHERE hid = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .expect("Odd Name 1");
        assert_eq!(val, "\"; DROP TABLE ACCT; --");
        assert_eq!(data, vec![0xde, 0xad, 0xbe, 0xef]);

        // The transfer pairs.
        let pairs: Vec<(i64, i64)> = {
            let mut stmt = conn
                .prepare("SELECT htrnFrom, htrnLink FROM TRN_XFER ORDER BY htrnFrom")
                .expect("prepare");
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .expect("query")
                .map(|r| r.expect("row"))
                .collect()
        };
        assert_eq!(pairs, vec![(1001, 1002), (1005, 1006)]);

        // The views: the ETL's reconciliation reads them.
        assert_eq!(count(&conn, "v_TRN"), 7);
        assert_eq!(count(&conn, "v_SALDI_CONTO"), 4);
        assert!(count(&conn, "v_RENDCONTO_ANNUALE") >= 1);

        // The 11 handle indexes.
        let idx: Vec<String> = {
            let mut stmt = conn
                .prepare(
                    "SELECT name FROM sqlite_master WHERE type = 'index' \
                     AND name LIKE 'idx_%' ORDER BY name",
                )
                .expect("prepare");
            stmt.query_map([], |r| r.get(0))
                .expect("query")
                .map(|r| r.expect("row"))
                .collect()
        };
        assert_eq!(idx.len(), 11, "{idx:?}");

        drop(conn);
        let _ = std::fs::remove_file(&db);
    }

    /// The gated contract: the real `tools/build/` export (gitignored —
    /// DumpMoney/MnyHelper output) builds clean too. Skipped when the
    /// files are absent (a fresh clone without a build run).
    #[test]
    fn builds_the_real_papa_export_when_present() {
        let root = repo_root().join("tools/build");
        if !root.join("schema.json").exists() {
            return; // gated
        }
        let db = temp_db("papa");
        let report = build(&root, &db).expect("build");
        assert_eq!(report.tables, 60);
        assert_eq!(report.rows, 19954);
        assert_eq!(report.issues, Vec::<String>::new(), "{:?}", report.issues);
        let conn = Connection::open(&db).expect("open");
        assert!(count(&conn, "v_RENDCONTO_ANNUALE") >= 1);
        assert!(count(&conn, "v_SALDI_CONTO") >= 1);
        drop(conn);
        let _ = std::fs::remove_file(&db);
    }

    #[test]
    fn conv_maps_every_json_shape() {
        assert_eq!(conv(&Value::Null, "TEXT"), SqlValue::Null);
        assert_eq!(conv(&serde_json::json!(true), "BOOLEAN"), SqlValue::Integer(1));
        assert_eq!(conv(&serde_json::json!(false), "BOOLEAN"), SqlValue::Integer(0));
        assert_eq!(conv(&serde_json::json!(42), "LONG"), SqlValue::Integer(42));
        assert_eq!(conv(&serde_json::json!(1.5), "DOUBLE"), SqlValue::Real(1.5));
        assert_eq!(
            conv(&serde_json::json!("x"), "TEXT"),
            SqlValue::Text("x".into())
        );
        // {"$hex"} on a BLOB column decodes; elsewhere it stays hex.
        // (conv receives the SQL type, i.e. post-`sqlite_type`.)
        let hexobj = serde_json::json!({"$hex": "deadbeef"});
        assert_eq!(
            conv(&hexobj, "BLOB"),
            SqlValue::Blob(vec![0xde, 0xad, 0xbe, 0xef])
        );
        assert_eq!(
            conv(&hexobj, "TEXT"),
            SqlValue::Text("deadbeef".into())
        );
        // A non-$hex object stringifies (never seen in the export).
        assert_eq!(
            conv(&serde_json::json!({"a": 1}), "TEXT"),
            SqlValue::Text("{\"a\":1}".into())
        );
    }

    #[test]
    fn pk_keys_are_typed() {
        let row = vec![
            SqlValue::Integer(1),
            SqlValue::Text("1".into()),
            SqlValue::Null,
            SqlValue::Blob(vec![0xff]),
        ];
        let pk = vec![0, 1, 2, 3];
        assert_eq!(pk_key(&row, &pk), "i1\u{1}s1\u{1}n\u{0}\u{1}bff");
        // 1 (int) and "1" (text) never collide:
        assert_ne!(pk_key(&[SqlValue::Integer(1)], &[0]), pk_key(&[SqlValue::Text("1".into())], &[0]));
    }
}