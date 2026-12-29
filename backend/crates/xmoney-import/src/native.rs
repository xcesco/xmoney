//! The native `.mny` reader (issue #36, ADR-033): jetdb + the shared
//! contract.
//!
//! `MnyHelper.java`'s reader, ported: [jetdb](https://crates.io/crates/jetdb)
//! (MIT OR Apache-2.0) decodes the Jet3/Jet4/ACE pages, [`contract`]
//! renders the values, and the open ladder, [`MnyDatabase::inspect`]
//! and [`MnyDatabase::export`] reproduce the Java helper's
//! user-visible behaviour **exactly** — same error codes and messages,
//! same `schema.json` + JSONL bytes (pinned byte-for-byte against
//! `tests/fixtures/money_test_export/`), same facts structs
//! ([`crate::helper::InspectFacts`] / [`crate::helper::ExportFacts`])
//! so the service swap in `xmoney-application` is invisible to the
//! API and the desktop.
//!
//! The MSISAM family (`papa.mny`) has no jetdb engine either: the
//! custom [`msisam`] module (Jackcess' `MSISAMCryptCodecHandler` +
//! `getOldDecryptionKey` port) decodes its codec pages in place and
//! patches page 0 into jetdb's vocabulary — [`MsisamDb`] runs the
//! very same jetdb stack and the very same contract (issue #36's
//! commit 2d; the papa parity gate pins 60 tables / 19,954 rows, a
//! byte-identical `schema.json` and the same JSONL rows as the Java
//! reference — see the traversal-order deviation below).
//!
//! Documented deviations from the Java reference (each unreachable
//! through the committed fixtures, or pinned by a test):
//!
//! - Error **codes** and the ladder arms match; the exception message
//!   *texts* of the `RuntimeException`/`IOException` arms differ
//!   (jetdb's `FileError` renderings).
//! - `inspect` bundles a table's dates with its rows: a date failure
//!   marks the table unreadable (`rows = -1` + the `illeggibile`
//!   warning) where Java's `countRows` would have succeeded.
//! - jetdb's `read_table_rows` skips unparseable rows
//!   ([`NativeTable::skipped_rows`]); Jackcess has no such concept
//!   (the fixtures skip none — pinned).
//! - **Traversal order of relocated rows**: when Jet moves a row to
//!   another page, Jackcess' scan emits it at its **original slot**
//!   (the scan skips only deleted rows; `TableImpl.positionAtRowData`
//!   follows the overflow pointer at read time), while jetdb emits it
//!   at the **destination** (the stale original slot is passed over).
//!   Same rows, same values, different order — the papa parity gate
//!   compares JSONL as line multisets and keeps `schema.json`
//!   byte-identical; the fixtures (no relocated rows — pinned) stay
//!   byte-identical.
//! - A Jet4 file with a non-blank, unmapped `AccessVersion` fails
//!   with `helper_failed: Could not determine FileFormat` (Java
//!   throws `IllegalStateException` with a context-wrapped message).
//! - Calculated columns keep their TDEF type byte instead of
//!   Jackcess's result-type property lookup (neither fixture carries
//!   one; the golden pins `"calculated": false` everywhere).
//! - Jackcess's `TableImpl.isSystem()` reads the TDEF table-type
//!   character ('N'/'S'); the exported set is exactly the
//!   non-system-flagged tables, so [`NativeTable::system`] is the
//!   catalog-flags system mask — always false after the filter.
//! - [`MsisamDb::format`] answers `MSISAM` unconditionally (Jackcess'
//!   `FileFormat.MSISAM`): the patched image is a Jet4 signature and
//!   would otherwise run the AccessVersion ladder.
//! - The MSISAM modern-mode digest uppercases with Rust's
//!   `to_uppercase` (≈ `Locale.ROOT`): no committed file carries a
//!   modern-mode password (papa is legacy, the fixtures are Jet4).

use std::cell::RefCell;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use jetdb::{
    catalog_flags, column_flags, find_table, index_type, read_catalog, read_object_properties,
    read_table_def, read_table_rows, CatalogEntry, ColumnDef, FileError, JetVersion, ObjectType,
    PageReader, TableDef, Value as JValue,
};
use xmoney_core::{Error, Result};

use crate::contract::{self, MnyValue, Contract};
use crate::format::{self, DatabaseFamily, MnyHeader};
use crate::helper::{ExportFacts, ExportTableFacts, InspectFacts, InspectTableFacts};
use crate::msisam;

/// `MnyHelper.family()`: the uppercase family vocabulary — a pure
/// function of the Jackcess format name (`Database.FileFormat.name()`).
pub fn family_of(format: &str) -> &'static str {
    match format {
        "MSISAM" => "MSISAM",
        "V1997" => "JET3",
        "GENERIC_JET4" | "V2000" | "V2003" => "JET4",
        // V2007, V2010, V2016, V2019 — and anything newer.
        _ => "ACE",
    }
}

/// Jackcess' `SYSTEM_OBJECT_FLAG | ALT_SYSTEM_OBJECT_FLAG` — the
/// `isSystemObject(flags)` mask behind `getTableNames`. jetdb's
/// `catalog_flags::SYSTEM` covers only the first bit; its `HIDDEN`
/// constant (0x02) is actually Jackcess' `ALT_SYSTEM_OBJECT_FLAG`, a
/// different bit from the hidden flag.
const SYSTEM_MASK: u32 = catalog_flags::SYSTEM | 0x0000_0002;
/// Jackcess' `HIDDEN_OBJECT_FLAG` (0x08) — `TableImpl.isHidden()`.
const HIDDEN_MASK: u32 = 0x0000_0008;

/// One column of a [`NativeTable`], in the `schema.json` vocabulary.
///
/// The shape rules mirror Jackcess' `ColumnImpl(InitArgs)` factory:
/// `var_len` is the TDEF FIXED flag inverted (**not** the DataType
/// table — the two disagree for NUMERIC), `auto_number` is the
/// `flags & (AUTO_LONG | AUTO_UUID)` mask, `ty` degrades to
/// `UNSUPPORTED_VARLEN`/`UNSUPPORTED_FIXEDLEN` for a type byte the
/// contract does not know.
#[derive(Debug, Clone, PartialEq)]
pub struct NativeColumn {
    /// Column name (TDEF order).
    pub name: String,
    /// The contract's type byte (see [`crate::contract::type_name`]).
    pub ty: u8,
    /// The TDEF length field as Jackcess' `ColumnImpl` reads it — a
    /// **signed** short (`buffer.getShort`; Access stores −1/0xFFFF
    /// for the MEMO columns of real files such as papa.mny).
    /// jetdb's `ColumnDef.col_size` is a u16, so the adapter
    /// sign-extends it.
    pub col_size: i16,
    /// `!ColumnDef::is_fixed` — Jackcess' `_variableLength`.
    pub var_len: bool,
    /// Jackcess' `isAutoNumber()` (the 0x44 mask).
    pub auto_number: bool,
    /// Jackcess' `isCalculated()`.
    pub calculated: bool,
}

/// One table: its definition facts and all its rows.
#[derive(Debug, Clone)]
pub struct NativeTable {
    /// Table name (catalog order-independent: exactly what was asked).
    pub name: String,
    /// Jackcess' `Table.isSystem()` over the catalog flags (see the
    /// module docs — always false for the exported set).
    pub system: bool,
    /// Jackcess' `Table.isHidden()` (the 0x08 flag).
    pub hidden: bool,
    /// `Table.getCreatedDate()` rendered like Java's `iso()` — the
    /// `schema.json` `created` field, or `None` when absent.
    pub created: Option<String>,
    /// `Table.getUpdatedDate()`, same rendering.
    pub updated: Option<String>,
    /// The TDEF metadata row count (Jackcess' `getRowCount()`), the
    /// `schema.json` `rowCount` field. The engine always reports it
    /// when [`MnyDatabase::table`] succeeds — Java's `-1` catch arm
    /// has no native equivalent (a failing table fails `table()`).
    pub reported_rows: i64,
    /// The primary key index's column names, in index order
    /// (Jackcess' `getPrimaryKeyIndex()`).
    pub primary_key: Vec<String>,
    /// The columns, in TDEF order.
    pub columns: Vec<NativeColumn>,
    /// Every data row, values in column order.
    pub rows: Vec<Vec<MnyValue>>,
    /// Rows jetdb could not parse (Jackcess has no such concept;
    /// pinned at 0 for the fixtures).
    pub skipped_rows: usize,
}

/// A native `.mny` reader — one vocabulary, engine families behind
/// the same trait (ADR-033): [`JetDb`] for Jet3/Jet4/ACE,
/// [`MsisamDb`] for MSISAM. The provided
/// [`inspect`](MnyDatabase::inspect) / [`export`](MnyDatabase::export)
/// reproduce the Java helper's output byte-for-byte over the
/// engine-neutral primitives.
pub trait MnyDatabase {
    /// The `.mny` file size in bytes (`mny.length()`).
    fn bytes(&self) -> u64;
    /// The file's simple name (`mny.getName()`) — the export's
    /// `source` field and `schema.json`'s first line.
    fn source_name(&self) -> String;
    /// Jackcess' `Database.getFileFormat().name()` (V2000, V1997,
    /// GENERIC_JET4, …).
    fn format(&self) -> Result<String>;
    /// The product the header names (`MnyHelper.product(f)`), when
    /// readable.
    fn product(&self) -> Option<String>;
    /// Whether the file stores a password (`passwordNeeded`).
    fn password_needed(&self) -> bool;
    /// The user tables — Jackcess' `getTableNames()`: normal
    /// (never system, hidden included) plus linked, re-sorted into
    /// byte order (`Collections.sort`, golden-verified).
    fn table_names(&self) -> Result<Vec<String>>;
    /// One table: its definition facts and all its rows.
    fn table(&self, name: &str) -> Result<NativeTable>;

    /// `MnyHelper.family()` — see [`family_of`].
    fn format_family(&self) -> Result<&'static str> {
        Ok(family_of(&self.format()?))
    }

    /// The `inspect` facts — the helper's loop, verbatim: iterate
    /// every table; an unreadable one gets `rows = -1` and the
    /// `tabella … illeggibile` warning; `row_count` sums the
    /// non-negative counts.
    fn inspect(&self) -> Result<InspectFacts> {
        let names = self.table_names()?;
        let mut tables = Vec::with_capacity(names.len());
        let mut warnings = Vec::new();
        let mut total = 0i64;
        for name in &names {
            match self.table(name) {
                Ok(t) => {
                    let rows = t.rows.len() as i64;
                    total += rows.max(0);
                    tables.push(InspectTableFacts {
                        name: name.clone(),
                        rows,
                        system: t.system,
                        hidden: t.hidden,
                    });
                }
                Err(e) => {
                    warnings.push(format!("tabella {name} illeggibile: {e}"));
                    tables.push(InspectTableFacts {
                        name: name.clone(),
                        rows: -1,
                        system: false,
                        hidden: false,
                    });
                }
            }
        }
        // One format() call for both fields (the Java run reads the
        // AccessVersion property once as well).
        let fmt = self.format()?;
        Ok(InspectFacts {
            ok: true,
            bytes: self.bytes(),
            format: fmt.clone(),
            format_family: family_of(&fmt).to_string(),
            product: self.product(),
            password_needed: self.password_needed(),
            tables,
            table_count: names.len() as i64,
            row_count: total,
            warnings,
        })
    }

    /// The export — `schema.json` + one JSONL per table, the
    /// `DumpMoney` contract, byte-identical to the helper's golden
    /// output (pinned by the parity test). The JSONL goes first per
    /// table (the schema reports how many rows actually came out),
    /// the stderr progress line and the warning order follow the
    /// Java run exactly: the contract's per-value warnings (shared
    /// dedup across the whole run, like Java's statics — drained in
    /// occurrence order), then the `rowCount != exported` warning.
    fn export(&self, out_dir: &Path) -> Result<ExportFacts> {
        fs::create_dir_all(out_dir)
            .map_err(|e| Error::Database(format!("{}: {e}", out_dir.display())))?;
        let names = self.table_names()?;
        let mut used_files: HashSet<String> = HashSet::new();
        // One Contract for the whole run: Java's `warnedTypes` /
        // `warnings` are statics, deduped across every table.
        let mut contract = Contract::new();
        let mut warnings: Vec<String> = Vec::new();
        let mut emitted = 0usize;
        let mut schema = String::with_capacity(16 * 1024);
        schema.push_str("{\n");
        schema.push_str(&format!(
            "  \"source\": {},\n",
            contract::jstr(&self.source_name())
        ));
        schema.push_str(&format!("  \"bytes\": {},\n", self.bytes()));
        schema.push_str("  \"tables\": [\n");
        let mut facts: Vec<ExportTableFacts> = Vec::with_capacity(names.len());
        let mut total_rows = 0i64;
        let mut first_t = true;
        for tname in &names {
            let tbl = self.table(tname)?;
            let fname = contract::sanitize(tname, &mut used_files);
            // ---- dati: prima il JSONL, così lo schema riporta quante
            // righe sono uscite (l'ordine Java, verbatim) ----
            let mut jsonl = String::new();
            let mut n = 0i64;
            for row in &tbl.rows {
                jsonl.push('{');
                for (i, col) in tbl.columns.iter().enumerate() {
                    if i > 0 {
                        jsonl.push(',');
                    }
                    jsonl.push_str(&contract::jstr(&col.name));
                    jsonl.push(':');
                    let val = row.get(i).unwrap_or(&MnyValue::Null);
                    jsonl.push_str(&contract.json_value(&col.name, tname, col.ty, val));
                }
                jsonl.push_str("}\n");
                n += 1;
            }
            let jsonl_path = out_dir.join(format!("{fname}.jsonl"));
            fs::write(&jsonl_path, jsonl.as_bytes())
                .map_err(|e| Error::Database(format!("{}: {e}", jsonl_path.display())))?;
            total_rows += n;
            // The contract's warnings, drained in occurrence order.
            let fresh = contract.warnings().len();
            warnings.extend_from_slice(&contract.warnings()[emitted..fresh]);
            emitted = fresh;
            eprintln!("  {:<42} {:>6} righe -> {}.jsonl", tname, n, fname);
            let reported = tbl.reported_rows;
            if reported >= 0 && reported != n {
                warnings.push(format!(
                    "tabella {tname}: rowCount {reported} != esportate {n}"
                ));
            }
            // ---- la tabella nello schema ----
            if !first_t {
                schema.push_str("    ,\n");
            }
            first_t = false;
            schema.push_str("    {\n");
            schema.push_str(&format!(
                "      \"name\": {},\n",
                contract::jstr(tname)
            ));
            schema.push_str(&format!(
                "      \"file\": {},\n",
                contract::jstr(&fname)
            ));
            schema.push_str(&format!("      \"system\": {},\n", tbl.system));
            schema.push_str(&format!("      \"hidden\": {},\n", tbl.hidden));
            schema.push_str(&format!("      \"rowCount\": {reported},\n"));
            schema.push_str(&format!("      \"exported\": {n},\n"));
            schema.push_str(&format!(
                "      \"created\": {},\n",
                contract::jstr_or_null(tbl.created.as_deref())
            ));
            schema.push_str(&format!(
                "      \"updated\": {},\n",
                contract::jstr_or_null(tbl.updated.as_deref())
            ));
            schema.push_str("      \"primaryKey\": [");
            for (i, pk) in tbl.primary_key.iter().enumerate() {
                if i > 0 {
                    schema.push_str(", ");
                }
                schema.push_str(&contract::jstr(pk));
            }
            schema.push_str("],\n");
            schema.push_str("      \"columns\": [\n");
            for (i, col) in tbl.columns.iter().enumerate() {
                schema.push_str("        ");
                schema.push_str(&contract::column_json(
                    &col.name,
                    col.ty,
                    col.col_size,
                    col.var_len,
                    col.auto_number,
                    col.calculated,
                ));
                if i < tbl.columns.len() - 1 {
                    schema.push_str(",\n");
                } else {
                    schema.push_str("\n");
                }
            }
            schema.push_str("      ]\n");
            schema.push_str("    }\n");
            facts.push(ExportTableFacts {
                name: tname.clone(),
                file: fname,
                rows: n,
                row_count: reported,
            });
        }
        schema.push_str("  ]\n");
        schema.push_str("}\n");
        let schema_path = out_dir.join("schema.json");
        fs::write(&schema_path, schema.as_bytes())
            .map_err(|e| Error::Database(format!("{}: {e}", schema_path.display())))?;
        Ok(ExportFacts {
            ok: true,
            source: self.source_name(),
            bytes: self.bytes(),
            tables: facts,
            rows: total_rows,
            warnings,
        })
    }
}

/// The stored-vs-provided ladder — `MnyHelper.openVerified`'s second
/// half, shared by both engines: Jackcess does not verify Jet/MSISAM-
/// legacy passwords at open, the stored value is compared
/// **case-insensitively** (papa stores `GDIF`, the user's lowercase
/// `gdif` works) and an empty provided password against a stored
/// non-empty one stays strict ("password richiesta").
fn check_stored_password(stored: Option<&str>, provided: Option<&str>) -> Result<()> {
    match stored {
        Some(stored) => match provided {
            None | Some("") => Err(Error::WrongPassword("password richiesta".to_string())),
            Some(p) if !stored.eq_ignore_ascii_case(p) => {
                Err(Error::WrongPassword("password errata".to_string()))
            }
            _ => Ok(()),
        },
        None => Ok(()),
    }
}

/// The jetdb engine: Jet3/Jet4/ACE databases read through jetdb's
/// [`PageReader`], rendered through the shared contract.
pub struct JetDb {
    reader: RefCell<PageReader>,
    header: MnyHeader,
    path: PathBuf,
    bytes: u64,
    stored_password: Option<String>,
    /// MSysObjects read once at open (Jackcess caches the catalog in
    /// its `_tableFinder` too).
    catalog: Vec<CatalogEntry>,
}

impl JetDb {
    /// Opens a `.mny` — the `MnyHelper.openVerified` ladder, native:
    /// the crate's header probe first (a garbage upload never costs a
    /// jetdb open), then the jetdb open with the Java codec ladder,
    /// then the stored-password comparison. Jackcess does not verify
    /// Jet/MSISAM-legacy passwords at open — the stored value is
    /// compared **case-insensitively** (papa.mny stores `GDIF`, the
    /// user's lowercase `gdif` works); an empty provided password
    /// against a stored non-empty one stays strict ("password
    /// richiesta").
    pub fn open(path: &Path, password: Option<&str>) -> Result<Self> {
        let header = format::probe(path)?;
        let bytes = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        let mut reader = PageReader::open_with_password(path, password)
            .map_err(|e| map_open_error(&header, e, path))?;
        let stored_password = format::stored_password(path);
        check_stored_password(stored_password.as_deref(), password)?;
        let catalog = read_catalog(&mut reader).map_err(map_read_error)?;
        Ok(Self::from_reader(reader, header, path, bytes, stored_password, catalog))
    }

    /// Builds a [`JetDb`] over an already-open [`PageReader`] — the
    /// MSISAM engine's image + patch lands here: the codec decode and
    /// the page-0 patch happened before the open, and everything
    /// downstream (catalog, TDEFs, rows, properties, the format
    /// ladder) is jetdb's stack unchanged.
    fn from_reader(
        reader: PageReader,
        header: MnyHeader,
        path: &Path,
        bytes: u64,
        stored_password: Option<String>,
        catalog: Vec<CatalogEntry>,
    ) -> Self {
        Self {
            reader: RefCell::new(reader),
            header,
            path: path.to_path_buf(),
            bytes,
            stored_password,
            catalog,
        }
    }

    /// The "AccessVersion" database property — Jackcess reads it from
    /// the MSysObjects row named `MSysDb` (`OBJECT_NAME_DB_PROPS`);
    /// a blank value is absent (`StringUtil.isBlank`).
    fn access_version(&self) -> Result<Option<String>> {
        let props =
            read_object_properties(&mut self.reader.borrow_mut(), "MSysDb").map_err(map_read_error)?;
        for map in &props.maps {
            for prop in &map.properties {
                if prop.name == "AccessVersion" {
                    if let JValue::Text(s) = &prop.value {
                        let t = s.trim();
                        return Ok(if t.is_empty() { None } else { Some(t.to_string()) });
                    }
                    return Ok(None);
                }
            }
        }
        Ok(None)
    }

    /// The MSysObjects `DateCreate`/`DateUpdate` of one table —
    /// Jackcess' `Table.getCreatedDate()/getUpdatedDate()` via
    /// `DatabaseImpl.getDateForObject`; jetdb's catalog drops the two
    /// columns, so MSysObjects is re-read (page 2 — the same constant
    /// jetdb's own prop module uses).
    fn catalog_dates(&self, name: &str) -> Result<(Option<String>, Option<String>)> {
        let mut reader = self.reader.borrow_mut();
        let tdef = read_table_def(&mut reader, "MSysObjects", 2).map_err(map_read_error)?;
        let rows = read_table_rows(&mut reader, &tdef).map_err(map_read_error)?;
        let index_of = |want: &str| tdef.columns.iter().position(|c| c.name == want);
        let (Some(name_i), Some(create_i), Some(update_i)) =
            (index_of("Name"), index_of("DateCreate"), index_of("DateUpdate"))
        else {
            return Ok((None, None));
        };
        let row = rows.rows.iter().find(|r| {
            r.get(name_i)
                .is_some_and(|v| matches!(v, JValue::Text(s) if s == name))
        });
        // Jet dates: f64 days since 1899-12-30 — the contract renders
        // them exactly like Jackcess' `ColumnImpl.toLocalDateTime` +
        // the `iso()` formatter (the golden pins
        // "2026-12-28 13:49:50").
        let date = |idx: usize| {
            row.and_then(|r| r.get(idx)).and_then(|v| match v {
                JValue::Timestamp(ts) => {
                    let (y, m, d, h, mi, s) = contract::timestamp_parts(*ts);
                    Some(contract::fmt_datetime(y, m, d, h, mi, s))
                }
                _ => None,
            })
        };
        Ok((date(create_i), date(update_i)))
    }

    /// The [`NativeColumn`] shape of a TDEF column — the Jackcess
    /// factory's rules (see [`NativeColumn`]'s docs).
    fn column_shape(col: &ColumnDef) -> NativeColumn {
        let raw = col.col_type.to_byte();
        let ty = if contract::type_name(raw) != "UNKNOWN" {
            raw
        } else if !col.is_fixed {
            contract::TY_UNSUPPORTED_VARLEN
        } else {
            contract::TY_UNSUPPORTED_FIXEDLEN
        };
        NativeColumn {
            name: col.name.clone(),
            ty,
            // Jackcess reads the TDEF length as a signed short
            // (`ColumnImpl`: `buffer.getShort`) — sign-extend jetdb's
            // u16 so Access' −1/0xFFFF MEMO marker renders −1.
            col_size: col.col_size as i16,
            var_len: !col.is_fixed,
            auto_number: col.flags & (column_flags::AUTO_LONG | column_flags::AUTO_UUID) != 0,
            calculated: col.is_calculated,
        }
    }

    /// The primary key index's column names, in index order
    /// (Jackcess' `getPrimaryKeyIndex()` — jetdb tags it
    /// `index_type::PRIMARY`).
    fn primary_key(tdef: &TableDef) -> Vec<String> {
        tdef.indexes
            .iter()
            .find(|i| i.index_type == index_type::PRIMARY)
            .map(|idx| {
                idx.columns
                    .iter()
                    .filter_map(|ic| {
                        tdef.columns
                            .iter()
                            .find(|c| c.col_num == ic.col_num)
                            .map(|c| c.name.clone())
                    })
                    .collect()
            })
            .unwrap_or_default()
    }
}

impl MnyDatabase for JetDb {
    fn bytes(&self) -> u64 {
        self.bytes
    }

    fn source_name(&self) -> String {
        self.path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    }

    fn format(&self) -> Result<String> {
        // Jackcess' `DatabaseImpl.getFileFormat()`: the version byte
        // picks the format; Jet4 consults the AccessVersion property
        // ("08.50" → V2000, "09.50" → V2003, blank/absent →
        // GENERIC_JET4, anything else unmapped → the helper's
        // IllegalStateException).
        let version = self.reader.borrow().header().version;
        let name = match version {
            JetVersion::Jet3 => "V1997",
            JetVersion::Jet4 => match self.access_version()? {
                Some(av) if av == "08.50" => "V2000",
                Some(av) if av == "09.50" => "V2003",
                Some(_) => {
                    return Err(Error::HelperFailed(
                        "helper_failed: Could not determine FileFormat".to_string(),
                    ))
                }
                None => "GENERIC_JET4",
            },
            JetVersion::Ace12 => "V2007",
            JetVersion::Ace14 => "V2010",
            // Access 2013: Jackcess has no FileFormat for it (and the
            // probe rejects the version byte for "Standard Jet DB"
            // before jetdb ever sees it) — the same IllegalStateException.
            JetVersion::Ace15 => {
                return Err(Error::HelperFailed(
                    "helper_failed: Could not determine FileFormat".to_string(),
                ))
            }
            JetVersion::Ace16 => "V2016",
            JetVersion::Ace17 => "V2019",
            // JetVersion is #[non_exhaustive]: a future engine version
            // has no Jackcess FileFormat either.
            _ => {
                return Err(Error::HelperFailed(
                    "helper_failed: Could not determine FileFormat".to_string(),
                ))
            }
        };
        Ok(name.to_string())
    }

    fn product(&self) -> Option<String> {
        Some(self.header.engine.clone())
    }

    fn password_needed(&self) -> bool {
        self.stored_password.is_some()
    }

    fn table_names(&self) -> Result<Vec<String>> {
        // Jackcess' getTableNames(true, false, true): Type==Table
        // rows whose flags carry no system bit (hidden included),
        // plus the linked types unconditionally. jetdb's own
        // `table_names()` would drop hidden tables — the golden and
        // Jackcess keep them, so the filter is ours.
        let mut names: Vec<String> = self
            .catalog
            .iter()
            .filter(|e| {
                (e.object_type == ObjectType::Table && e.flags & SYSTEM_MASK == 0)
                    || matches!(
                        e.object_type,
                        ObjectType::LinkedTable | ObjectType::LinkedOdbcTable
                    )
            })
            .map(|e| e.name.clone())
            .collect();
        names.sort(); // Collections.sort — byte order, golden-verified
        Ok(names)
    }

    fn table(&self, name: &str) -> Result<NativeTable> {
        let entry = find_table(&self.catalog, name).map_err(map_read_error)?;
        let (tdef, rows, skipped) = {
            let mut reader = self.reader.borrow_mut();
            let tdef =
                read_table_def(&mut reader, name, entry.table_page).map_err(map_read_error)?;
            let res = read_table_rows(&mut reader, &tdef).map_err(map_read_error)?;
            (tdef, res.rows, res.skipped_rows)
        };
        let columns: Vec<NativeColumn> = tdef.columns.iter().map(Self::column_shape).collect();
        let rows: Vec<Vec<MnyValue>> = rows
            .into_iter()
            .map(|row| row.iter().map(conv).collect())
            .collect();
        let (created, updated) = self.catalog_dates(name)?;
        Ok(NativeTable {
            name: name.to_string(),
            system: entry.flags & SYSTEM_MASK != 0,
            hidden: entry.flags & HIDDEN_MASK != 0,
            created,
            updated,
            reported_rows: tdef.num_rows as i64,
            primary_key: Self::primary_key(&tdef),
            columns,
            rows,
            skipped_rows: skipped,
        })
    }
}

/// The custom MSISAM engine (issue #36, stage 2d): the whole file is
/// read into memory, the codec pages are decoded in place by
/// [`msisam`], page 0 is patched into jetdb's vocabulary and the
/// image goes to jetdb's `PageReader` — [`JetDb`] (and with it the
/// shared contract) renders it unchanged.
pub struct MsisamDb {
    inner: JetDb,
}

impl MsisamDb {
    /// Opens an MSISAM `.mny` — the `openVerified` ladder with the
    /// custom codec first (modern mode verifies the password against
    /// the check bytes, Jackcess' `InvalidCredentialsException`),
    /// then the image + patch, then the shared stored-password
    /// ladder ([`check_stored_password`]).
    pub fn open(path: &Path, password: Option<&str>) -> Result<Self> {
        let header = format::probe(path)?;
        let bytes = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        let mut image =
            fs::read(path).map_err(|e| Error::CorruptFile(format!("lettura fallita: {e}")))?;
        let Some(masked) = format::masked_header(&image) else {
            // No codec region at all: the product name decides
            // unsupported vs corrupt — the same
            // UnsupportedCodecException branch jetdb's arm takes.
            return Err(Error::UnsupportedFormat(format!(
                "formato non supportato: {}",
                header.engine
            )));
        };
        let flags = image.get(msisam::ENCRYPTION_FLAGS).copied().unwrap_or(0);
        if flags & msisam::NEW_ENCRYPTION != 0 {
            // Modern handler: the MD5/SHA1 password digest (the 0x20
            // flag picks SHA1) is verified at open.
            let digest = msisam::password_digest(password, flags & msisam::USE_SHA1 != 0);
            if !msisam::modern_password_ok(&image, &masked, &digest) {
                return Err(Error::WrongPassword(
                    "password errata (rifiutata dal formato)".to_string(),
                ));
            }
            let base: [u8; 4] = masked[msisam::SALT..msisam::SALT + 4]
                .try_into()
                .expect("4-byte base salt");
            msisam::decode_pages(&mut image, |page| {
                // applyPageNumber(_baseHash, 16, page): the digest,
                // then the base salt XORed with the little-endian
                // page number — the 20-byte page key.
                let mut key = Vec::with_capacity(20);
                key.extend_from_slice(&digest);
                let page_le = page.to_le_bytes();
                for i in 0..4 {
                    key.push(base[i] ^ page_le[i]);
                }
                key
            });
        } else {
            // Legacy handler (papa.mny): the Jet-style key derives
            // from the creation date, never the password — Jackcess
            // does not verify it here (the ladder below does).
            let base_key = msisam::legacy_key(&masked, &image);
            msisam::decode_pages(&mut image, |page| (base_key ^ page).to_le_bytes().to_vec());
        }
        msisam::patch_for_jetdb(&mut image);
        let mut reader = PageReader::open_reader(std::io::Cursor::new(image))
            .map_err(|e| map_open_error(&header, e, path))?;
        let stored_password = format::stored_password(path);
        check_stored_password(stored_password.as_deref(), password)?;
        let catalog = read_catalog(&mut reader).map_err(map_read_error)?;
        Ok(Self {
            inner: JetDb::from_reader(reader, header, path, bytes, stored_password, catalog),
        })
    }
}

impl MnyDatabase for MsisamDb {
    fn bytes(&self) -> u64 {
        self.inner.bytes()
    }

    fn source_name(&self) -> String {
        self.inner.source_name()
    }

    fn format(&self) -> Result<String> {
        // Jackcess' DatabaseImpl.getFileFormat(): MSISAMFormat's
        // format name is literally "MSISAM" — the AccessVersion
        // ladder is Jet4's, and the patched image (a Jet4 signature)
        // would answer GENERIC_JET4 without this override.
        Ok("MSISAM".to_string())
    }

    fn product(&self) -> Option<String> {
        self.inner.product()
    }

    fn password_needed(&self) -> bool {
        self.inner.password_needed()
    }

    fn table_names(&self) -> Result<Vec<String>> {
        self.inner.table_names()
    }

    fn table(&self, name: &str) -> Result<NativeTable> {
        self.inner.table(name)
    }
}

/// jetdb's [`JValue`] → the contract's [`MnyValue`]: an exact 1:1
/// mirror (ADR-033's shared vocabulary — the variant sets are equal).
fn conv(v: &JValue) -> MnyValue {
    match v {
        JValue::Null => MnyValue::Null,
        JValue::Bool(b) => MnyValue::Bool(*b),
        JValue::Byte(b) => MnyValue::Byte(*b),
        JValue::Int(i) => MnyValue::Int(*i),
        JValue::Long(l) => MnyValue::Long(*l),
        JValue::BigInt(n) => MnyValue::BigInt(*n),
        JValue::Float(f) => MnyValue::Float(*f),
        JValue::Double(d) => MnyValue::Double(*d),
        JValue::Text(s) => MnyValue::Text(s.clone()),
        JValue::Binary(b) => MnyValue::Binary(b.clone()),
        JValue::Money(s) => MnyValue::Money(s.clone()),
        JValue::Numeric(s) => MnyValue::Numeric(s.clone()),
        JValue::Timestamp(ts) => MnyValue::Timestamp(*ts),
        JValue::Guid(s) => MnyValue::Guid(s.clone()),
        JValue::DateTimeExtended(s) => MnyValue::DateTimeExtended(s.clone()),
        // jetdb's Value is #[non_exhaustive]: a future engine variant
        // has no contract counterpart — render it as null (the
        // contract's honest empty).
        _ => MnyValue::Null,
    }
}

/// The `openVerified` fail ladder, native: jetdb's errors onto the
/// Java codes and messages. The `Io`/`NotFound` arm is unreachable
/// through the service (the probe already opened the file) but kept
/// faithful anyway.
fn map_open_error(header: &MnyHeader, e: FileError, path: &Path) -> Error {
    match e {
        FileError::Io(io) if io.kind() == std::io::ErrorKind::NotFound => {
            Error::HelperFailed(format!("helper_failed: file non trovato: {}", path.display()))
        }
        FileError::Io(io) => Error::CorruptFile(format!("lettura fallita: {io}")),
        FileError::Format(_)
        | FileError::UnsupportedEncryption { .. }
        // jetdb rejects a small file before parsing the codec, but
        // Java's ladder still reaches UnsupportedCodecException and
        // lets the product name decide: same branch.
        | FileError::FileTooSmall { .. } => {
            // Jackcess' UnsupportedCodecException arm: the product
            // name decides unsupported vs corrupt.
            let prod = &header.engine;
            if prod.starts_with("MSISAM")
                || prod.starts_with("Standard Jet")
                || prod.starts_with("Standard ACE")
            {
                Error::UnsupportedFormat(format!("formato non supportato: {prod}"))
            } else {
                Error::CorruptFile(format!("file illeggibile: {e}"))
            }
        }
        FileError::PasswordRequired | FileError::InvalidPassword => {
            // The accdb codec verifies at open; Java's
            // InvalidCredentialsException message, verbatim.
            Error::WrongPassword("password errata (rifiutata dal formato)".to_string())
        }
        // FileTooSmall & co: the IOException catch-all.
        other => Error::CorruptFile(format!("lettura fallita: {other}")),
    }
}

/// Read-side errors (catalog, table def, rows, dates): the Java
/// reference surfaces them as `IOException`/`RuntimeException` texts;
/// the codes and the structure match, the wording is jetdb's.
fn map_read_error(e: FileError) -> Error {
    Error::Database(e.to_string())
}

/// Opens a `.mny` with the engine family its header names (ADR-033):
/// jetdb for Jet3/Jet4/ACE; the custom MSISAM engine ([`MsisamDb`])
/// for MSISAM — same vocabulary, same ladder, same contract.
pub fn open_mny(path: &Path, password: Option<&str>) -> Result<Box<dyn MnyDatabase>> {
    let header = format::probe(path)?;
    if header.family == DatabaseFamily::Msisam {
        return Ok(Box::new(MsisamDb::open(path, password)?));
    }
    Ok(Box::new(JetDb::open(path, password)?))
}

// ---------------------------------------------------------------------------
// Tests — the golden byte-parity is the acceptance.
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
    }

    fn fixture(name: &str) -> PathBuf {
        repo_root().join("tests/fixtures").join(name)
    }

    fn golden_dir() -> PathBuf {
        repo_root().join("tests/fixtures/money_test_export")
    }

    /// A unique-per-test temp dir (the Task 006 race family).
    fn temp_out(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "xmoney-import-native-{}-{}",
            std::process::id(),
            tag
        ));
        fs::create_dir_all(&p).expect("temp dir");
        p
    }

    fn dir_names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(dir)
            .expect("read_dir")
            .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    /// The Java reference, gated like `helper.rs`'s: `Some` when the
    /// helper jar is built and a Java runtime answers (a JRE inside
    /// the container), `None` on the plain `rust:1-bookworm` run —
    /// the parity test then returns early (never claim an unrun test
    /// passed).
    fn java_helper() -> Option<crate::helper::MnyHelper> {
        let root = repo_root();
        let jar = root.join("tools/mny-helper/build/mny-helper.jar");
        let lib = root.join("tools/lib");
        if !jar.exists() || !lib.join("jackcess-5.0.4.jar").exists() {
            return None;
        }
        let java = std::env::var("XMONEY_JAVA_BIN").unwrap_or_else(|_| "java".to_string());
        let ok = std::process::Command::new(&java)
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        ok.then(|| {
            crate::helper::MnyHelper::new(crate::helper::HelperConfig::with_paths(
                java, jar, lib,
            ))
        })
    }

    #[test]
    fn family_of_matches_the_helper() {
        assert_eq!(family_of("MSISAM"), "MSISAM");
        assert_eq!(family_of("V1997"), "JET3");
        assert_eq!(family_of("GENERIC_JET4"), "JET4");
        assert_eq!(family_of("V2000"), "JET4");
        assert_eq!(family_of("V2003"), "JET4");
        for ace in ["V2007", "V2010", "V2016", "V2019", "V9999"] {
            assert_eq!(family_of(ace), "ACE");
        }
    }

    #[test]
    fn the_native_reader_inspects_the_plain_fixture() {
        let db = JetDb::open(&fixture("money_test.mny"), None).expect("open");
        assert_eq!(db.bytes(), 475_136);
        assert_eq!(db.source_name(), "money_test.mny");
        assert!(!db.password_needed());
        let facts = db.inspect().expect("inspect");
        assert!(facts.ok);
        assert_eq!(facts.bytes, 475_136);
        assert_eq!(facts.format, "V2000");
        assert_eq!(facts.format_family, "JET4");
        assert_eq!(facts.product.as_deref(), Some("Standard Jet DB"));
        assert!(!facts.password_needed);
        assert_eq!(facts.table_count, 18);
        assert_eq!(facts.row_count, 51);
        assert!(facts.warnings.is_empty(), "{:?}", facts.warnings);
        // Byte order (Collections.sort), first/last pinned by the
        // golden export directory.
        assert_eq!(
            facts.tables.first().map(|t| t.name.as_str()),
            Some("ACCT")
        );
        assert_eq!(
            facts.tables.last().map(|t| t.name.as_str()),
            Some("TRN_XFER")
        );
        assert!(facts.tables.iter().all(|t| t.rows >= 0));
        assert!(facts.tables.iter().map(|t| t.rows).sum::<i64>() == 51);
        // The fixture carries no system/hidden user tables.
        assert!(facts.tables.iter().all(|t| !t.system && !t.hidden));
    }

    #[test]
    fn the_password_ladder_matches_the_helper() {
        let pw = fixture("money_test_pw.mny");
        match JetDb::open(&pw, None) {
            Err(Error::WrongPassword(m)) => assert_eq!(m, "password richiesta"),
            Ok(_) => panic!("expected password richiesta, got Ok"),
            Err(e) => panic!("expected password richiesta, got {e:?}"),
        }
        match JetDb::open(&pw, Some("nope")) {
            Err(Error::WrongPassword(m)) => assert_eq!(m, "password errata"),
            Ok(_) => panic!("expected password errata, got Ok"),
            Err(e) => panic!("expected password errata, got {e:?}"),
        }
        // Jackcess compares case-insensitively (papa stores "GDIF").
        let db = JetDb::open(&pw, Some("MONEY-TEST")).expect("case-insensitive open");
        assert!(db.password_needed());
        let facts = db.inspect().expect("inspect");
        assert_eq!(facts.table_count, 18);
        assert_eq!(facts.row_count, 51);
        assert!(facts.warnings.is_empty(), "{:?}", facts.warnings);
    }

    #[test]
    fn the_export_is_byte_identical_to_the_golden() {
        let out = temp_out("golden");
        let db = JetDb::open(&fixture("money_test.mny"), None).expect("open");
        let facts = db.export(&out).expect("export");
        assert!(facts.ok);
        assert_eq!(facts.source, "money_test.mny");
        assert_eq!(facts.bytes, 475_136);
        assert_eq!(facts.tables.len(), 18);
        assert_eq!(facts.rows, 51);
        assert!(facts.warnings.is_empty(), "{:?}", facts.warnings);
        // Per-table metadata parity: reported == exported (the
        // golden's rowCount == exported on all 18) and no skipped
        // rows anywhere.
        for t in &facts.tables {
            let tbl = db.table(&t.name).expect("table");
            assert_eq!(tbl.reported_rows, t.rows, "{}", t.name);
            assert_eq!(tbl.skipped_rows, 0, "{}", t.name);
        }
        // All 19 golden files, byte-for-byte.
        let golden = golden_dir();
        let names = dir_names(&golden);
        assert_eq!(names.len(), 19, "the golden directory must hold 19 files");
        for name in &names {
            let want =
                fs::read(golden.join(name)).unwrap_or_else(|e| panic!("golden {name}: {e}"));
            let got =
                fs::read(out.join(name)).unwrap_or_else(|e| panic!("export {name}: {e}"));
            assert_eq!(want, got, "{name} differs from the golden export");
        }
        // Nothing extra was written.
        assert_eq!(dir_names(&out), names);
    }

    #[test]
    fn the_protected_fixture_exports_the_same_data() {
        let out = temp_out("pw");
        let db =
            JetDb::open(&fixture("money_test_pw.mny"), Some("money-test")).expect("open");
        let facts = db.export(&out).expect("export");
        assert_eq!(facts.source, "money_test_pw.mny");
        assert_eq!(facts.bytes, 475_136);
        assert_eq!(facts.tables.len(), 18);
        assert_eq!(facts.rows, 51);
        assert!(facts.warnings.is_empty(), "{:?}", facts.warnings);
        // The data contract: the 18 JSONL files are byte-identical
        // to the golden (same dataset, protected header).
        let golden = golden_dir();
        for name in dir_names(&golden) {
            if !name.ends_with(".jsonl") {
                continue;
            }
            let want = fs::read(golden.join(&name)).expect("golden");
            let got = fs::read(out.join(&name)).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!(want, got, "{name} differs");
        }
        // schema.json: same shape, the source line naming this file.
        let schema = fs::read_to_string(out.join("schema.json")).expect("schema");
        assert!(
            schema.contains("\"source\": \"money_test_pw.mny\""),
            "{schema}"
        );
        assert!(schema.contains("\"bytes\": 475136"), "{schema}");
    }

    #[test]
    fn the_native_and_java_readers_agree_on_the_fixtures() {
        // Issue #36's parity gate (stage 2c): run BOTH readers over
        // the committed fixtures and compare every fact — the
        // facts structs are the Java helper's own (`InspectFacts` /
        // `ExportFacts`, both `PartialEq`), so equality is the whole
        // contract: format, family, product, password need, per-table
        // rows/system/hidden, warnings, export sources and counts.
        let Some(helper) = java_helper() else {
            eprintln!("skipping: helper jar or JRE absent");
            return;
        };
        let fixtures = repo_root().join("tests/fixtures");
        let plain = fixtures.join("money_test.mny");
        let native = JetDb::open(&plain, None).expect("open plain");
        assert_eq!(native.inspect().expect("native inspect"), helper.inspect(&plain, None).expect("java inspect"), "plain inspect");
        let n_exp = native.export(&temp_out("parity-native")).expect("native export");
        let j_exp = helper.export(&plain, &temp_out("parity-java"), None).expect("java export");
        assert_eq!(n_exp, j_exp, "plain export facts");

        let pw = fixtures.join("money_test_pw.mny");
        // The ladder agrees too: the same code, the same message.
        assert_eq!(
            JetDb::open(&pw, None).err(),
            helper.inspect(&pw, None).err()
        );
        assert_eq!(
            JetDb::open(&pw, Some("GDIF")).err(),
            helper.inspect(&pw, Some("GDIF")).err()
        );
        let native_pw = JetDb::open(&pw, Some("money-test")).expect("open pw");
        assert_eq!(
            native_pw.inspect().expect("native inspect pw"),
            helper.inspect(&pw, Some("money-test")).expect("java inspect pw"),
            "pw inspect"
        );
        let n_pw = native_pw.export(&temp_out("parity-native-pw")).expect("native export pw");
        let j_pw = helper
            .export(&pw, &temp_out("parity-java-pw"), Some("money-test"))
            .expect("java export pw");
        assert_eq!(n_pw, j_pw, "pw export facts");
    }

    #[test]
    fn open_mny_routes_msisam_and_rejects_garbage() {
        // A synthetic MSISAM header: the family dispatch routes to
        // the custom engine, which lands on the codec arm's
        // UnsupportedFormat — the 31-byte file carries no masked
        // header region, and the product name decides unsupported
        // (the same UnsupportedCodecException branch).
        let dir = std::env::temp_dir();
        let path = dir.join(format!("xmoney-import-native-{}-msisam.mny", std::process::id()));
        let mut buf = Vec::new();
        buf.extend_from_slice(&[0x00, 0x01, 0x00, 0x00]);
        buf.extend_from_slice(b"MSISAM Database\0\0\0"); // engine field: 15 bytes + NULs
        buf.push(0x00); // version byte
        buf.extend_from_slice(&[0u8; 8]); // pad past the 21-byte header
        fs::write(&path, &buf).expect("write");
        match open_mny(&path, None) {
            Err(Error::UnsupportedFormat(m)) => {
                assert_eq!(m, "formato non supportato: MSISAM Database")
            }
            Ok(_) => panic!("expected UnsupportedFormat, got Ok"),
            Err(e) => panic!("expected UnsupportedFormat, got {e:?}"),
        }
        // JetDb::open reaches the same message through the codec arm
        // (jetdb rejects the MSISAM signature).
        match JetDb::open(&path, None) {
            Err(Error::UnsupportedFormat(m)) => {
                assert_eq!(m, "formato non supportato: MSISAM Database")
            }
            Ok(_) => panic!("expected UnsupportedFormat, got Ok"),
            Err(e) => panic!("expected UnsupportedFormat, got {e:?}"),
        }
        fs::remove_file(&path).ok();
        // Garbage and missing files fail at the probe, before jetdb.
        let garbage = dir.join(format!("xmoney-import-native-{}-garbage.mny", std::process::id()));
        fs::write(&garbage, vec![0xff; 64]).expect("write");
        assert!(matches!(open_mny(&garbage, None), Err(Error::CorruptFile(_))));
        fs::remove_file(&garbage).ok();
        assert!(matches!(
            open_mny(&fixture("nope.mny"), None),
            Err(Error::DatabaseNotFound(_))
        ));
    }

    /// The real reference file (gitignored — the Jetson's
    /// `papa.mny`, MSISAM): every pin behind it is skipped when
    /// absent, like the other local-only checks.
    fn papa() -> PathBuf {
        repo_root().join("papa.mny")
    }

    #[test]
    fn the_msisam_engine_reads_papa() {
        let path = papa();
        if !path.exists() {
            eprintln!("skipping: papa.mny absent");
            return;
        }
        // The stored password is "GDIF"; the ladder is Jackcess'
        // (case-insensitive compare, empty-vs-stored strict) — the
        // same three facts the Java run pins.
        let db = MsisamDb::open(&path, Some("gdif")).expect("open with the user's password");
        assert!(db.password_needed());
        match MsisamDb::open(&path, None) {
            Err(Error::WrongPassword(m)) => assert_eq!(m, "password richiesta"),
            Ok(_) => panic!("expected password richiesta, got Ok"),
            Err(e) => panic!("expected password richiesta, got {e:?}"),
        }
        match MsisamDb::open(&path, Some("nope")) {
            Err(Error::WrongPassword(m)) => assert_eq!(m, "password errata"),
            Ok(_) => panic!("expected password errata, got Ok"),
            Err(e) => panic!("expected password errata, got {e:?}"),
        }
        let facts = db.inspect().expect("inspect");
        assert_eq!(facts.bytes, 14_880_768);
        assert_eq!(facts.format, "MSISAM");
        assert_eq!(facts.format_family, "MSISAM");
        assert_eq!(facts.product.as_deref(), Some("MSISAM Database"));
        assert!(facts.password_needed);
        assert_eq!(facts.table_count, 60);
        assert_eq!(facts.row_count, 19_954);
        assert!(facts.warnings.is_empty(), "{:?}", facts.warnings);
        // Table.getRowCount() can be stale on real files — the two
        // mismatches are exactly the Java run's warnings.
        let trn = db.table("TRN").expect("TRN");
        assert_eq!(trn.reported_rows, 12_983);
        assert_eq!(trn.rows.len(), 12_988);
        let xpay = db.table("XPAY").expect("XPAY");
        assert_eq!(xpay.reported_rows, 201);
        assert_eq!(xpay.rows.len(), 203);
        // The export facts, pinned from the Java run (the warning
        // order follows the table sort: TRN before XPAY).
        let exp = db.export(&temp_out("papa-facts")).expect("export");
        assert_eq!(exp.source, "papa.mny");
        assert_eq!(exp.bytes, 14_880_768);
        assert_eq!(exp.tables.len(), 60);
        assert_eq!(exp.rows, 19_954);
        assert_eq!(
            exp.warnings,
            [
                "tabella TRN: rowCount 12983 != esportate 12988",
                "tabella XPAY: rowCount 201 != esportate 203",
            ]
        );
    }

    #[test]
    fn the_msisam_engine_matches_java_on_papa() {
        // Issue #36's parity gate (stage 2d): the Java reference and
        // the custom engine must agree on every fact — `schema.json`
        // byte-identical (the created/updated dates and the column
        // shapes are the whole contract) and the JSONL row **sets**
        // equal. JSONL is compared as sorted line multisets: Jet
        // relocates rows between pages and Jackcess emits a relocated
        // row at its original slot while jetdb emits it at the
        // destination (the module doc's traversal-order deviation —
        // pinned by ACCT: hacct 97).
        let Some(helper) = java_helper() else {
            eprintln!("skipping: helper jar or JRE absent");
            return;
        };
        let path = papa();
        if !path.exists() {
            eprintln!("skipping: papa.mny absent");
            return;
        }
        let native = MsisamDb::open(&path, Some("gdif")).expect("open");
        assert_eq!(
            native.inspect().expect("native inspect"),
            helper.inspect(&path, Some("gdif")).expect("java inspect"),
            "papa inspect"
        );
        let native_out = temp_out("papa-native");
        let java_out = temp_out("papa-java");
        let n_exp = native.export(&native_out).expect("native export");
        let j_exp = helper
            .export(&path, &java_out, Some("gdif"))
            .expect("java export");
        assert_eq!(n_exp, j_exp, "papa export facts");
        let names = dir_names(&java_out);
        assert_eq!(names.len(), 61, "the Java export must hold 61 files");
        assert_eq!(dir_names(&native_out), names);
        for name in &names {
            let want = fs::read(java_out.join(name)).unwrap_or_else(|e| panic!("java {name}: {e}"));
            let got = fs::read(native_out.join(name)).unwrap_or_else(|e| panic!("native {name}: {e}"));
            if name.ends_with(".jsonl") {
                // The traversal-order deviation: compare the row
                // sets, not their order (each line is one row).
                let mut want_lines = want.split(|b| *b == b'\n').collect::<Vec<_>>();
                let mut got_lines = got.split(|b| *b == b'\n').collect::<Vec<_>>();
                want_lines.sort();
                got_lines.sort();
                assert_eq!(
                    want_lines, got_lines,
                    "{name} rows differ from the Java export"
                );
            } else {
                assert_eq!(want, got, "{name} differs from the Java export");
            }
        }
        // The ladder's error equality (the messages are the Java's).
        assert_eq!(
            MsisamDb::open(&path, None).err(),
            helper.inspect(&path, None).err()
        );
        assert_eq!(
            MsisamDb::open(&path, Some("nope")).err(),
            helper.inspect(&path, Some("nope")).err()
        );
    }
}
