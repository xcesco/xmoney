//! The shared contract layer (issue #36, ADR-033): the Java vocabulary
//! of `tools/mny-helper/MnyHelper.java` rendered natively.
//!
//! `MnyHelper.java` (Jackcess 5) is the **source of truth** of the
//! `.mny` reading contract; the golden export
//! (`tests/fixtures/money_test_export/`) is the committed proof of it.
//! This module owns every string the contract produces — the JSON
//! value rendering ([`Contract::json_value`]), the `schema.json`
//! column shape ([`column_json`]), the file-name sanitising
//! ([`sanitize`]) and the date/time formatting — so the Jet adapter
//! (2b), the MSISAM reader (2d) and the Java reference all speak the
//! same vocabulary, and the parity tests compare one contract, not
//! two renderers.
//!
//! # Deviations from the Java (documented, parity-pinned)
//!
//! - **`getSQLType()` on a null sqlType** (GUID, BIG_BINARY, …):
//!   Java *aborts the export* (the `DataType.getSQLType()` throw
//!   escapes `MnyHelper.main`); the Rust contract renders `"null"`
//!   (strictly more graceful — the fixtures carry no such column, so
//!   the golden is unaffected).
//! - **`String.valueOf(byte[])`** in the unhandled-type branch: Java
//!   prints `"[B@<identity-hash>"` (non-deterministic); the contract
//!   prints the lowercase hex instead (deterministic, and the fixture
//!   has no BIG_BINARY column to disagree with).
//! - **Out-of-range timestamps**: jetdb clamps to the epoch; the
//!   contract decodes the raw `f64` with the civil algorithm and
//!   applies Jackcess's own rule (`year >= 10000 → null`), never the
//!   clamp.
//! - **The exception-warning text**: Java embeds the exception
//!   (`"BYTE su x: java.lang.ClassCastException"`); the contract embeds
//!   `"valore inatteso"` (the dedup key mirrors `T:ExcSimple`).
//! - **`String.hashCode` over astral characters**: Java hashes UTF-16
//!   code units, the Rust port hashes scalar values — the two differ
//!   only for non-BMP table names (none in the fixtures).

use std::collections::HashSet;

// ---------------------------------------------------------------------------
// The Jackcess `DataType` byte vocabulary (the TDEF column-type byte).
// ---------------------------------------------------------------------------

/// Jackcess `DataType.BOOLEAN` (0x01).
pub const TY_BOOLEAN: u8 = 0x01;
/// Jackcess `DataType.BYTE` (0x02).
pub const TY_BYTE: u8 = 0x02;
/// Jackcess `DataType.INT` (0x03).
pub const TY_INT: u8 = 0x03;
/// Jackcess `DataType.LONG` (0x04).
pub const TY_LONG: u8 = 0x04;
/// Jackcess `DataType.MONEY` (0x05).
pub const TY_MONEY: u8 = 0x05;
/// Jackcess `DataType.FLOAT` (0x06).
pub const TY_FLOAT: u8 = 0x06;
/// Jackcess `DataType.DOUBLE` (0x07).
pub const TY_DOUBLE: u8 = 0x07;
/// Jackcess `DataType.SHORT_DATE_TIME` (0x08).
pub const TY_SHORT_DATE_TIME: u8 = 0x08;
/// Jackcess `DataType.BINARY` (0x09).
pub const TY_BINARY: u8 = 0x09;
/// Jackcess `DataType.TEXT` (0x0A).
pub const TY_TEXT: u8 = 0x0A;
/// Jackcess `DataType.OLE` (0x0B).
pub const TY_OLE: u8 = 0x0B;
/// Jackcess `DataType.MEMO` (0x0C).
pub const TY_MEMO: u8 = 0x0C;
/// Jackcess `DataType.GUID` (0x0F).
pub const TY_GUID: u8 = 0x0F;
/// Jackcess `DataType.NUMERIC` (0x10).
pub const TY_NUMERIC: u8 = 0x10;
/// Jackcess `DataType.BIG_BINARY` (0x11).
pub const TY_BIG_BINARY: u8 = 0x11;
/// Jackcess `DataType.COMPLEX_TYPE` (0x12).
pub const TY_COMPLEX_TYPE: u8 = 0x12;
/// Jackcess `DataType.BIG_INT` (0x13).
pub const TY_BIG_INT: u8 = 0x13;
/// Jackcess `DataType.EXT_DATE_TIME` (0x14).
pub const TY_EXT_DATE_TIME: u8 = 0x14;
/// Jackcess `DataType.UNSUPPORTED_FIXEDLEN` (0xFE).
pub const TY_UNSUPPORTED_FIXEDLEN: u8 = 0xFE;
/// Jackcess `DataType.UNSUPPORTED_VARLEN` (0xFF).
pub const TY_UNSUPPORTED_VARLEN: u8 = 0xFF;

/// The Jackcess `DataType` enum name (`Column.getType().name()`, the
/// `schema.json` `"type"` field). Unknown bytes render as
/// `UNKNOWN(0xNN)` — the adapter only ever passes Jet's own bytes.
pub fn type_name(ty: u8) -> &'static str {
    match ty {
        TY_BOOLEAN => "BOOLEAN",
        TY_BYTE => "BYTE",
        TY_INT => "INT",
        TY_LONG => "LONG",
        TY_MONEY => "MONEY",
        TY_FLOAT => "FLOAT",
        TY_DOUBLE => "DOUBLE",
        TY_SHORT_DATE_TIME => "SHORT_DATE_TIME",
        TY_BINARY => "BINARY",
        TY_TEXT => "TEXT",
        TY_OLE => "OLE",
        TY_MEMO => "MEMO",
        TY_GUID => "GUID",
        TY_NUMERIC => "NUMERIC",
        TY_BIG_BINARY => "BIG_BINARY",
        TY_COMPLEX_TYPE => "COMPLEX_TYPE",
        TY_BIG_INT => "BIG_INT",
        TY_EXT_DATE_TIME => "EXT_DATE_TIME",
        TY_UNSUPPORTED_FIXEDLEN => "UNSUPPORTED_FIXEDLEN",
        TY_UNSUPPORTED_VARLEN => "UNSUPPORTED_VARLEN",
        _ => "UNKNOWN",
    }
}

// ---------------------------------------------------------------------------
// The value vocabulary (the unified `MnyValue`, jetdb-free).
// ---------------------------------------------------------------------------

/// One decoded cell value, the unified mirror of jetdb's `Value`
/// (the adapter converts; this module never depends on jetdb).
///
/// The variants carry the values the way the readers produce them:
/// `Money`/`Numeric` are already decimal strings at their column
/// scale (jetdb's `money_to_string` always renders 4 decimals — the
/// BigDecimal scale-4 `toPlainString` parity), `Timestamp` is the raw
/// Jet day-fraction `f64`, `Guid`/`DateTimeExtended` are jetdb's
/// pre-formatted strings.
#[derive(Debug, Clone, PartialEq)]
pub enum MnyValue {
    /// SQL NULL.
    Null,
    /// `BOOLEAN`.
    Bool(bool),
    /// `BYTE`.
    Byte(u8),
    /// `INT`.
    Int(i16),
    /// `LONG`.
    Long(i32),
    /// `BIG_INT`.
    BigInt(i64),
    /// `FLOAT`.
    Float(f32),
    /// `DOUBLE`.
    Double(f64),
    /// `TEXT`/`MEMO`.
    Text(String),
    /// `BINARY`/`OLE` (and whatever the unhandled types decode to).
    Binary(Vec<u8>),
    /// `MONEY` — decimal string at scale 4.
    Money(String),
    /// `NUMERIC` — decimal string at the column scale.
    Numeric(String),
    /// `SHORT_DATE_TIME` — days since 1899-12-30 (the raw `f64`).
    Timestamp(f64),
    /// `GUID` — jetdb's `"{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}"`.
    Guid(String),
    /// `EXT_DATE_TIME` — jetdb's pre-formatted string (date-only,
    /// seconds or nanoseconds form).
    DateTimeExtended(String),
}

impl MnyValue {
    /// Whether the value is SQL NULL (the Java `v == null` check that
    /// precedes the whole `jsonValue` switch).
    pub fn is_null(&self) -> bool {
        matches!(self, MnyValue::Null)
    }
}

// ---------------------------------------------------------------------------
// The `DataTypeMeta` table (Jackcess `DataType`'s accessors).
// ---------------------------------------------------------------------------

/// The per-type facts the `schema.json` column shape needs beyond the
/// TDEF: `sqlType`/`varLen` come from Jackcess's `DataType` enum
/// (`Column.getSQLType()`/`isVariableLength()`), `precision`/`scale`
/// from `(byte) getType().getDefaultPrecision()/getDefaultScale()`.
///
/// The **length** is NOT here: `ColumnImpl.getLength()` is the TDEF
/// `col_size` field read as a **signed** short (the golden pins
/// OLE/MEMO at 0 and BINARY at 255 — the creation-path sizes would
/// disagree), so the adapter sign-extends the jetdb `ColumnDef.col_size`
/// (u16) into [`column_json`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DataTypeMeta {
    /// `java.sql.Types` constant, or `None` when Jackcess has none
    /// (GUID, BIG_BINARY, COMPLEX_TYPE, EXT_DATE_TIME, the
    /// unsupported pair — `getSQLType()` throws there in Java).
    pub sql_type: Option<i32>,
    /// `DataType.isVariableLength()` — note NUMERIC's Jackcess quirk
    /// ("for some reason numeric is var len even though it has a
    /// fixed size").
    pub var_len: bool,
    /// `(byte) DataType.getDefaultPrecision()`.
    pub precision: i16,
    /// `(byte) DataType.getDefaultScale()`.
    pub scale: i16,
}

/// The `DataTypeMeta` of a Jackcess type byte (the golden's nine
/// fixture shapes pin the table; the quirk rows are
/// `pins_the_datatype_quirks` below).
pub fn data_type_meta(ty: u8) -> DataTypeMeta {
    let (sql_type, var_len, precision, scale) = match ty {
        TY_BOOLEAN => (Some(16), false, 0, 0),
        TY_BYTE => (Some(-6), false, 0, 0),
        TY_INT => (Some(5), false, 0, 0),
        TY_LONG => (Some(4), false, 0, 0),
        // The golden pins MONEY at precision 19 / scale 4.
        TY_MONEY => (Some(3), false, 19, 4),
        TY_FLOAT => (Some(6), false, 0, 0),
        TY_DOUBLE => (Some(8), false, 0, 0),
        TY_SHORT_DATE_TIME => (Some(93), false, 0, 0),
        TY_BINARY => (Some(-2), true, 0, 0),
        TY_TEXT => (Some(12), true, 0, 0),
        TY_OLE => (Some(-4), true, 0, 0),
        TY_MEMO => (Some(-1), true, 0, 0),
        TY_GUID => (None, false, 0, 0),
        // Jackcess: NUMERIC is var-len "for some reason", default
        // precision 18 / scale 0.
        TY_NUMERIC => (Some(2), true, 18, 0),
        TY_BIG_BINARY => (None, false, 0, 0),
        TY_COMPLEX_TYPE => (None, false, 0, 0),
        TY_BIG_INT => (Some(-5), false, 0, 0),
        TY_EXT_DATE_TIME => (None, false, 0, 0),
        TY_UNSUPPORTED_FIXEDLEN => (None, false, 0, 0),
        TY_UNSUPPORTED_VARLEN => (None, true, 0, 0),
        _ => (None, false, 0, 0),
    };
    DataTypeMeta {
        sql_type,
        var_len,
        precision,
        scale,
    }
}

// ---------------------------------------------------------------------------
// The string renderers (Java-faithful ports).
// ---------------------------------------------------------------------------

/// `MnyHelper.jstr`: the JSON string literal — `"`/`\` escaped,
/// `\n\r\t` escaped, every other control char as `\u00xx`
/// (**lowercase** hex, `String.format("\\u%04x", …)`), everything else
/// verbatim (UTF-8 passes through).
pub fn jstr(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// `MnyHelper.jstrOrNull`: `null` or [`jstr`].
pub fn jstr_or_null(s: Option<&str>) -> String {
    match s {
        None => "null".to_string(),
        Some(s) => jstr(s),
    }
}

/// `MnyHelper.num`: a `double` as Java's `String.valueOf` would print
/// it — integral values below 9.2e18 as plain longs, the
/// `[1e-3, 1e7)` range as plain decimals, everything else in Java's
/// scientific form (`1.0E-4`, `1.00000005E7`, `1.0E19`), with
/// `NaN`/`Infinity`/`-Infinity` verbatim.
///
/// Rust's `f64` `Display`/`LowerExp` are shortest-round-trip like
/// JDK 17+'s `FloatingDecimal`, so the digit extraction matches; only
/// the surrounding form is re-formatted here. (The one Java quirk
/// that inverts: `Double.toString(Double.MIN_VALUE)` prints
/// `"4.9E-324"` where the true shortest is `"5e-324"` — the test
/// pins the Rust behaviour.)
pub fn num(d: f64) -> String {
    if d.is_nan() {
        return "NaN".to_string();
    }
    if d.is_infinite() {
        return if d > 0.0 {
            "Infinity".to_string()
        } else {
            "-Infinity".to_string()
        };
    }
    // `d == rint(d)` holds exactly for integral finite d (rint is an
    // integer; equality forces d to be one) — `d.round()` agrees.
    if d == d.round() && d.abs() < 9.2e18 {
        return (d as i64).to_string();
    }
    let ad = d.abs();
    if ad >= 1e-3 && ad < 1e7 {
        // Plain decimal range: Rust's Display never uses an exponent
        // and is shortest-round-trip, same digits as Java.
        return d.to_string();
    }
    // Java's computerized scientific notation: mantissa always keeps a
    // decimal point (".0" when integral), exponent unpadded, "E".
    let s = format!("{:e}", d);
    let (mant, exp) = s
        .split_once('e')
        .expect("`{:e}` always renders an exponent");
    let mantissa = if mant.contains('.') {
        mant.to_string()
    } else {
        format!("{mant}.0")
    };
    format!("{mantissa}E{exp}")
}

/// `MnyHelper.hex`: the lowercase hex of the bytes
/// (`Character.forDigit(…, 16)`).
pub fn hex(bytes: &[u8]) -> String {
    hex::encode(bytes)
}

/// Java's `String.hashCode` (31-based, over UTF-16 code units — the
/// scalar-value port differs only for non-BMP names, see the module
/// docs).
pub fn java_hash_code(s: &str) -> i32 {
    let mut h: i32 = 0;
    for c in s.chars() {
        h = h.wrapping_mul(31).wrapping_add(c as i32);
    }
    h
}

/// `MnyHelper.sanitize`: the JSONL file name of a table —
/// `[^A-Za-z0-9_]` → `_`, empty → `T_<|hashCode|>`, collisions →
/// `base_2`, `base_3`, … (`used` accumulates across the export, the
/// helper's `usedFiles`).
pub fn sanitize(name: &str, used: &mut HashSet<String>) -> String {
    let replaced: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let base = if replaced.is_empty() {
        format!("T_{}", java_hash_code(name).wrapping_abs())
    } else {
        replaced
    };
    let mut s = base.clone();
    let mut k = 2u32;
    while !used.insert(s.clone()) {
        s = format!("{base}_{k}");
        k += 1;
    }
    s
}

// ---------------------------------------------------------------------------
// Dates and times (Jackcess's rules, civil algorithm, no clamping).
// ---------------------------------------------------------------------------

/// The Jet epoch's Julian Day Number: 1899-12-30.
pub const ACCESS_EPOCH_JDN: i64 = 2_415_019;
/// 1970-01-01's JDN (the civil algorithm's anchor).
const UNIX_EPOCH_JDN: i64 = 2_440_588;

/// Howard Hinnant's `civil_from_days`, anchored on the JDN.
fn civil_from_jdn(jdn: i64) -> (i64, u32, u32) {
    let z = jdn - UNIX_EPOCH_JDN + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    if m <= 2 {
        (y + 1, m, d)
    } else {
        (y, m, d)
    }
}

/// Decodes a Jet `SHORT_DATE_TIME` day-fraction into
/// `(year, month, day, hour, minute, second)` — Jackcess' exact
/// rule (`ColumnImpl.durationFromLocalDateDouble` + the
/// `HH:mm:ss` formatter): the day part truncates toward zero, the
/// day fraction is an always-positive part of a day, its sub-second
/// part is **truncated** — the rounding loop's bump to the next
/// second survives only when the rounded nanoseconds reach exactly
/// 1 000 000 000 (a 0.5 ns-wide band; unreachable for real file
/// dates, pinned below) — **never clamped** (Jackcess renders the
/// real year; [`fmt_date`] applies the `year >= 10000 → null`
/// rule). Non-finite input falls back to the epoch, like jetdb.
pub fn timestamp_parts(ts: f64) -> (i32, u32, u32, u32, u32, u32) {
    if !ts.is_finite() {
        return (1899, 12, 30, 0, 0, 0);
    }
    let date_part = ts.trunc() as i64;
    let frac_secs = (ts.abs() % 1.0) * 86_400.0;
    let nanos = ((frac_secs % 1.0) * 1e9).round() as i64;
    let total = date_part * 86_400
        + frac_secs.floor() as i64
        + i64::from(nanos >= 1_000_000_000);
    let days = total.div_euclid(86_400);
    let secs = total.rem_euclid(86_400);
    let (y, m, d) = civil_from_jdn(ACCESS_EPOCH_JDN + days);
    (
        y as i32,
        m,
        d,
        (secs / 3600) as u32,
        ((secs % 3600) / 60) as u32,
        (secs % 60) as u32,
    )
}

/// `MnyHelper.fmtDate`'s formatting half: `yyyy-MM-dd`, or `None`
/// when Jackcess's rule nulls it (year ≥ 10000).
pub fn fmt_date(y: i32, m: u32, d: u32) -> Option<String> {
    if y >= 10000 {
        return None;
    }
    Some(format!("{y:04}-{m:02}-{d:02}"))
}

/// `MnyHelper.fmtDateTime`'s formatting: `yyyy-MM-dd HH:mm:ss`
/// (the `iso()` form the `schema.json` created/updated fields use).
pub fn fmt_datetime(y: i32, m: u32, d: u32, h: u32, mi: u32, s: u32) -> String {
    format!("{y:04}-{m:02}-{d:02} {h:02}:{mi:02}:{s:02}")
}

/// Normalises jetdb's `EXT_DATE_TIME` string to Jackcess's
/// `fmtDateTime` output: jetdb renders date-only (`"2020-06-17"`),
/// seconds (`"2020-06-17 10:30:00"`) or nanoseconds
/// (`"…​.1234567"`) forms; Java always prints `yyyy-MM-dd HH:mm:ss`
/// (the `HH:mm:ss` pattern drops the nanos, a date-only value gains
/// `00:00:00`).
pub fn ext_datetime_to_string(s: &str) -> String {
    match s.find(' ') {
        None => format!("{s} 00:00:00"),
        Some(i) => {
            let time = &s[i + 1..];
            match time.find('.') {
                Some(j) => format!("{} {}", &s[..i], &time[..j]),
                None => s.to_string(),
            }
        }
    }
}

/// `MnyHelper.guidText`'s String path: strips the surrounding `{}`
/// (jetdb's `format_guid` already uppercases — the Java byte[] path's
/// `toUpperCase` is a no-op on it).
pub fn guid_to_string(s: &str) -> String {
    if s.starts_with('{') && s.ends_with('}') && s.len() >= 2 {
        s[1..s.len() - 1].to_string()
    } else {
        s.to_string()
    }
}

// ---------------------------------------------------------------------------
// The `jsonValue` dispatcher.
// ---------------------------------------------------------------------------

/// `MnyHelper.jsonValue`'s `String.valueOf(v)` fallback: the
/// deterministic rendering of a value in the graceful branches (Java
/// prints `"[B@<hash>"` for `byte[]` — see the module docs).
fn stringify(val: &MnyValue) -> String {
    match val {
        MnyValue::Null => "null".to_string(),
        MnyValue::Bool(b) => b.to_string(),
        MnyValue::Byte(b) => b.to_string(),
        MnyValue::Int(i) => i.to_string(),
        MnyValue::Long(l) => l.to_string(),
        MnyValue::BigInt(n) => n.to_string(),
        MnyValue::Float(f) => f.to_string(),
        MnyValue::Double(d) => num(*d),
        MnyValue::Text(s) => s.clone(),
        MnyValue::Binary(b) => hex(b),
        MnyValue::Money(s) | MnyValue::Numeric(s) => s.clone(),
        MnyValue::Timestamp(ts) => {
            let (y, m, d, h, mi, s) = timestamp_parts(*ts);
            fmt_datetime(y, m, d, h, mi, s)
        }
        MnyValue::Guid(s) => s.clone(),
        MnyValue::DateTimeExtended(s) => s.clone(),
    }
}

/// The warning accumulator: the helper's `warnings` array, deduped by
/// key exactly like Java's `warnedTypes` (a `HashSet` guard in front
/// of the ordered message list — first occurrence wins, including its
/// column name).
#[derive(Debug, Clone, Default)]
pub struct Contract {
    warned: HashSet<String>,
    messages: Vec<String>,
}

impl Contract {
    /// A fresh contract (empty warnings).
    pub fn new() -> Self {
        Self::default()
    }

    /// The warnings accumulated so far, in order (the facts'
    /// `warnings` array).
    pub fn warnings(&self) -> &[String] {
        &self.messages
    }

    /// One cell's JSON token: `MnyHelper.jsonValue(c, v)` — the null
    /// check first, then the switch on the column's Jackcess type.
    ///
    /// `ty` is the TDEF column-type byte (the adapter maps jetdb's
    /// `ColumnType` through `to_byte()`); `col`/`table` feed the
    /// warning texts. The graceful branches (TEXT/MEMO, BINARY/OLE,
    /// the date/GUID forms) render `String.valueOf`-style fallbacks
    /// without warning, like Java; the cast branches (the integer
    /// family, BIG_INT, MONEY/NUMERIC, FLOAT/DOUBLE) warn
    /// `"T su col: valore inatteso"` on a mismatch.
    pub fn json_value(&mut self, col: &str, table: &str, ty: u8, val: &MnyValue) -> String {
        if val.is_null() {
            return "null".to_string();
        }
        match ty {
            TY_BOOLEAN => match val {
                MnyValue::Bool(b) => {
                    if *b {
                        "1".to_string()
                    } else {
                        "0".to_string()
                    }
                }
                other => self.unexpected(ty, col, other),
            },
            TY_BYTE | TY_INT | TY_LONG => match val {
                MnyValue::Byte(b) => (*b as i64).to_string(),
                MnyValue::Int(i) => (*i as i64).to_string(),
                MnyValue::Long(l) => (*l as i64).to_string(),
                other => self.unexpected(ty, col, other),
            },
            TY_BIG_INT => match val {
                MnyValue::BigInt(n) => n.to_string(),
                other => self.unexpected(ty, col, other),
            },
            TY_MONEY | TY_NUMERIC => match val {
                MnyValue::Money(s) | MnyValue::Numeric(s) => s.clone(),
                other => self.unexpected(ty, col, other),
            },
            TY_FLOAT => match val {
                MnyValue::Float(f) => num(*f as f64),
                other => self.unexpected(ty, col, other),
            },
            TY_DOUBLE => match val {
                MnyValue::Double(d) => num(*d),
                other => self.unexpected(ty, col, other),
            },
            TY_SHORT_DATE_TIME => match val {
                MnyValue::Timestamp(ts) => {
                    let (y, m, d, _, _, _) = timestamp_parts(*ts);
                    match fmt_date(y, m, d) {
                        None => "null".to_string(),
                        Some(s) => jstr(&s),
                    }
                }
                // Java's fmtDate falls back to String.valueOf (no
                // warning) — same here.
                other => jstr(&stringify(other)),
            },
            TY_EXT_DATE_TIME => match val {
                MnyValue::DateTimeExtended(s) => jstr(&ext_datetime_to_string(s)),
                other => jstr(&stringify(other)),
            },
            TY_GUID => match val {
                MnyValue::Guid(s) => jstr(&guid_to_string(s)),
                other => jstr(&stringify(other)),
            },
            TY_TEXT | TY_MEMO => match val {
                MnyValue::Text(s) => jstr(s),
                other => jstr(&stringify(other)),
            },
            TY_BINARY | TY_OLE => match val {
                MnyValue::Binary(b) => format!("{{\"$hex\":\"{}\"}}", hex(b)),
                other => jstr(&stringify(other)),
            },
            // The Java default branch: BIG_BINARY, COMPLEX_TYPE and
            // the unsupported pair — warn once per type name, render
            // String.valueOf.
            _ => self.unhandled(ty, col, table, val),
        }
    }

    /// The Java exception path (`catch (Exception e)` around the
    /// switch): warn once per `T:ExcSimple` key, render the value.
    fn unexpected(&mut self, ty: u8, col: &str, val: &MnyValue) -> String {
        let name = type_name(ty);
        let key = format!("{name}:Unexpected");
        if self.warned.insert(key) {
            self.messages
                .push(format!("{name} su {col}: valore inatteso"));
        }
        jstr(&stringify(val))
    }

    /// The Java default branch (`tipo non gestito`): warn once per
    /// type name, render String.valueOf.
    fn unhandled(&mut self, ty: u8, col: &str, table: &str, val: &MnyValue) -> String {
        let name = type_name(ty);
        if self.warned.insert(name.to_string()) {
            self.messages.push(format!(
                "tipo non gestito: {name} (colonna {col} di {table}) -> toString()"
            ));
        }
        jstr(&stringify(val))
    }
}

// ---------------------------------------------------------------------------
// The `schema.json` column shape.
// ---------------------------------------------------------------------------

/// One `schema.json` column entry, verbatim (the writer adds the
/// 8-space indent and the comma): the golden's
/// `{"name": "hacct", "type": "LONG", "sqlType": 4, "varLen": false,
/// "length": 4, "precision": 0, "scale": 0, "autoNumber": false,
/// "calculated": false, "appendOnly": false, "hyperlink": false}`.
///
/// `col_size` is the TDEF length field as Jackcess' `ColumnImpl`
/// reads it — a **signed** short (`buffer.getShort`): the golden
/// pins OLE/MEMO at 0 and BINARY at 255, and Access stores −1
/// (0xFFFF, the "unlimited" marker) for the MEMO columns of real
/// files such as papa.mny, so the adapter sign-extends jetdb's
/// `ColumnDef.col_size` (u16) into it; `var_len` is
/// the TDEF FIXED flag inverted (`ColumnImpl(InitArgs)`:
/// `(flags & FIXED_LEN_FLAG_MASK) == 0`, i.e. jetdb's
/// `!ColumnDef.is_fixed`) — **not** the DataType table's `var_len`,
/// the two disagree for NUMERIC (the golden has no NUMERIC column,
/// so only the TDEF source is byte-verifiable); `auto_number` is
/// jetdb's `flags & (AUTO_LONG | AUTO_UUID)` (Jackcess's
/// `AUTO_NUMBER_FLAG_MASK | AUTO_NUMBER_GUID_FLAG_MASK` = 0x44);
/// `calculated` is jetdb's `is_calculated` (the `CALCULATED_EXT_FLAG`
/// rule). `appendOnly`/`hyperlink` are always false (Jackcess's
/// `ColumnImpl` hardcodes them). `sqlType`/`precision`/`scale` do
/// come from the DataType table (Jackcess's `getSQLType`/
/// `getPrecision`/`getScale` are `DataType` defaults).
pub fn column_json(
    name: &str,
    ty: u8,
    col_size: i16,
    var_len: bool,
    auto_number: bool,
    calculated: bool,
) -> String {
    let meta = data_type_meta(ty);
    let sql = match meta.sql_type {
        Some(n) => n.to_string(),
        None => "null".to_string(),
    };
    format!(
        "{{\"name\": {}, \"type\": {}, \"sqlType\": {}, \"varLen\": {}, \"length\": {}, \"precision\": {}, \"scale\": {}, \"autoNumber\": {}, \"calculated\": {}, \"appendOnly\": false, \"hyperlink\": false}}",
        jstr(name),
        jstr(type_name(ty)),
        sql,
        var_len,
        col_size,
        meta.precision,
        meta.scale,
        auto_number,
        calculated
    )
}

// ---------------------------------------------------------------------------
// Tests — the golden vocabulary, pinned.
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    // -- jstr ---------------------------------------------------------------

    #[test]
    fn jstr_escapes_like_the_helper() {
        assert_eq!(jstr("spesa test"), "\"spesa test\"");
        assert_eq!(jstr(""), "\"\"");
        assert_eq!(jstr("a\"b\\c"), "\"a\\\"b\\\\c\"");
        assert_eq!(jstr("a\nb\r\tc"), "\"a\\nb\\r\\tc\"");
        // Control chars: lowercase \u00xx (String.format("\\u%04x")).
        assert_eq!(jstr("\u{1}\u{1f}"), "\"\\u0001\\u001f\"");
        assert_eq!(jstr("\u{b}\u{c}"), "\"\\u000b\\u000c\"");
        // Everything else verbatim, UTF-8 included.
        assert_eq!(jstr("éuro € 日本語"), "\"éuro € 日本語\"");
        assert_eq!(jstr_or_null(None), "null");
        assert_eq!(jstr_or_null(Some("x")), "\"x\"");
    }

    // -- num ----------------------------------------------------------------

    #[test]
    fn num_renders_java_doubles() {
        assert_eq!(num(0.0), "0");
        assert_eq!(num(-0.0), "0");
        assert_eq!(num(1.5), "1.5");
        assert_eq!(num(-50.25), "-50.25");
        assert_eq!(num(2.217), "2.217");
        // The integral branch (|d| < 9.2e18): plain long.
        assert_eq!(num(1e7), "10000000");
        assert_eq!(num(1e18), "1000000000000000000");
        // The plain range [1e-3, 1e7).
        assert_eq!(num(0.001), "0.001");
        assert_eq!(num(0.1), "0.1");
        assert_eq!(num(0.30000000000000004), "0.30000000000000004");
        assert_eq!(num(9999999.5), "9999999.5");
        // Scientific form outside it (Java's Double.toString shapes).
        assert_eq!(num(1e-4), "1.0E-4");
        assert_eq!(num(-0.00015), "-1.5E-4");
        assert_eq!(num(10000000.5), "1.00000005E7");
        assert_eq!(num(1e19), "1.0E19");
        // The famous MIN_VALUE quirk, inverted: Java's
        // Double.toString prints "4.9E-324"; Rust's true shortest
        // round-trip is one digit shorter ("5e-324" → "5.0E-324"
        // here). Unreachable for financial doubles — pinned as the
        // documented deviation.
        assert_eq!(num(4.9e-324), "5.0E-324");
        // Specials.
        assert_eq!(num(f64::NAN), "NaN");
        assert_eq!(num(f64::INFINITY), "Infinity");
        assert_eq!(num(f64::NEG_INFINITY), "-Infinity");
        // The FLOAT path widens f32 → f64 exactly (Java's
        // ((Number)v).doubleValue()).
        assert_eq!(num(0.1f32 as f64), "0.10000000149011612");
    }

    #[test]
    fn num_integer_branch_matches_rint_semantics() {
        // d == rint(d) holds exactly for integral d: half-integers go
        // to the decimal paths.
        assert_eq!(num(2.5), "2.5");
        assert_eq!(num(-2.5), "-2.5");
        assert_eq!(num(3.0), "3");
    }

    // -- hex / sanitize -----------------------------------------------------

    #[test]
    fn hex_is_lowercase() {
        assert_eq!(hex(&[0xAB, 0xCD, 0x05]), "abcd05");
        assert_eq!(hex(&[]), "");
    }

    #[test]
    fn java_hash_code_matches_the_jvm() {
        assert_eq!(java_hash_code(""), 0);
        // "AB" = 65*31 + 66.
        assert_eq!(java_hash_code("AB"), 2081);
        // Wrapping (the i32 overflow is Java's too).
        let _ = java_hash_code("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    }

    #[test]
    fn sanitize_matches_the_helper_and_the_golden() {
        let mut used = HashSet::new();
        // The golden's own case: "Odd Name" → "Odd_Name".
        assert_eq!(sanitize("Odd Name", &mut used), "Odd_Name");
        assert_eq!(sanitize("Report_Custom_Pool", &mut used), "Report_Custom_Pool");
        assert!(used.contains("Odd_Name"));
        // Non-alphanumerics collapse to single underscores (no run
        // collapsing): "a  b-c.d" → "a__b_c_d".
        assert_eq!(sanitize("a  b-c.d", &mut used), "a__b_c_d");
        // Collisions suffix from _2 (k starts at 2, post-increment).
        assert_eq!(sanitize("Odd Name", &mut used), "Odd_Name_2");
        assert_eq!(sanitize("Odd Name", &mut used), "Odd_Name_3");
        // Empty name → "T_" + |hashCode| ("" hashes to 0).
        assert_eq!(sanitize("", &mut used), "T_0");
        // A fresh set does not collide.
        let mut fresh = HashSet::new();
        assert_eq!(sanitize("T_0", &mut fresh), "T_0");
    }

    // -- dates --------------------------------------------------------------

    #[test]
    fn timestamp_parts_decode_the_jet_epoch() {
        // The epoch itself.
        assert_eq!(timestamp_parts(0.0), (1899, 12, 30, 0, 0, 0));
        // 25569 days later: 1970-01-01.
        assert_eq!(timestamp_parts(25569.0), (1970, 1, 1, 0, 0, 0));
        // Half a day: noon.
        assert_eq!(timestamp_parts(25569.5), (1970, 1, 1, 12, 0, 0));
        // The golden TRN row's date (2026-01-05).
        assert_eq!(timestamp_parts(46027.0), (2026, 1, 5, 0, 0, 0));
        // Sub-second truncation (Jackcess' rule — the 56 table dates
        // of papa.mny pin it: Java truncates, rounding lands +1 s).
        assert_eq!(timestamp_parts(0.99999999), (1899, 12, 30, 23, 59, 59));
        // A 0.6 s fraction stays in the same second (the rounding
        // rule would advance it).
        assert_eq!(timestamp_parts(1.0 + 0.6 / 86_400.0), (1899, 12, 31, 0, 0, 0));
        // The 0.5 ns-wide nanos-rounding bump: the largest double
        // below one day rounds its nanos to exactly 1e9, and the
        // rounding loop's offset becomes the next whole day.
        assert_eq!(
            timestamp_parts(f64::from_bits(0x3FEF_FFFF_FFFF_FFFF)),
            (1899, 12, 31, 0, 0, 0)
        );
        // Negative days (pre-epoch): the day part truncates toward
        // zero and the fraction is an always-positive part of a day.
        assert_eq!(timestamp_parts(-1.0), (1899, 12, 29, 0, 0, 0));
        assert_eq!(timestamp_parts(-1.3), (1899, 12, 29, 7, 12, 0));
        // The non-finite fallback.
        assert_eq!(timestamp_parts(f64::NAN), (1899, 12, 30, 0, 0, 0));
    }

    #[test]
    fn fmt_date_applies_the_jackcess_year_rule() {
        assert_eq!(fmt_date(2026, 1, 5).as_deref(), Some("2026-01-05"));
        assert_eq!(fmt_date(9999, 12, 31).as_deref(), Some("9999-12-31"));
        // Year < 1000 zero-pads (Java's yyyy pattern).
        assert_eq!(fmt_date(99, 3, 5).as_deref(), Some("0099-03-05"));
        // The rule: year >= 10000 → null.
        assert_eq!(fmt_date(10000, 1, 1), None);
        assert_eq!(fmt_date(12345, 6, 7), None);
    }

    #[test]
    fn fmt_datetime_is_the_iso_form() {
        assert_eq!(fmt_datetime(2026, 12, 28, 13, 49, 50), "2026-12-28 13:49:50");
        assert_eq!(fmt_datetime(100, 1, 1, 0, 0, 0), "0100-01-01 00:00:00");
    }

    #[test]
    fn ext_datetime_normalises_to_java_form() {
        // Date-only gains 00:00:00; the seconds form passes through;
        // the nanos form is truncated (the HH:mm:ss pattern drops it).
        assert_eq!(ext_datetime_to_string("2020-06-17"), "2020-06-17 00:00:00");
        assert_eq!(
            ext_datetime_to_string("2020-06-17 10:30:00"),
            "2020-06-17 10:30:00"
        );
        assert_eq!(
            ext_datetime_to_string("2020-06-17 10:30:00.1234567"),
            "2020-06-17 10:30:00"
        );
    }

    #[test]
    fn guid_strips_the_braces() {
        assert_eq!(
            guid_to_string("{12345678-1234-5678-9012-3456789ABCDE}"),
            "12345678-1234-5678-9012-3456789ABCDE"
        );
        // Unbraced passes through (already the Java String path).
        assert_eq!(guid_to_string("abcd"), "abcd");
    }

    // -- DataTypeMeta / column_json ------------------------------------------

    #[test]
    fn pins_the_nine_golden_column_shapes() {
        // The golden schema.json's nine distinct shapes, verbatim
        // (the writer adds indent + comma; this is the object).
        let golden = [
            (TY_LONG, 4i16, false, r#"{"name": "hacct", "type": "LONG", "sqlType": 4, "varLen": false, "length": 4, "precision": 0, "scale": 0, "autoNumber": false, "calculated": false, "appendOnly": false, "hyperlink": false}"#),
            (TY_TEXT, 510i16, true, r#"{"name": "szAls", "type": "TEXT", "sqlType": 12, "varLen": true, "length": 510, "precision": 0, "scale": 0, "autoNumber": false, "calculated": false, "appendOnly": false, "hyperlink": false}"#),
            (TY_MONEY, 8i16, false, r#"{"name": "amtLimit", "type": "MONEY", "sqlType": 3, "varLen": false, "length": 8, "precision": 19, "scale": 4, "autoNumber": false, "calculated": false, "appendOnly": false, "hyperlink": false}"#),
            (TY_BOOLEAN, 1i16, false, r#"{"name": "fFavorite", "type": "BOOLEAN", "sqlType": 16, "varLen": false, "length": 1, "precision": 0, "scale": 0, "autoNumber": false, "calculated": false, "appendOnly": false, "hyperlink": false}"#),
            (TY_MEMO, 0i16, true, r#"{"name": "mComment", "type": "MEMO", "sqlType": -1, "varLen": true, "length": 0, "precision": 0, "scale": 0, "autoNumber": false, "calculated": false, "appendOnly": false, "hyperlink": false}"#),
            (TY_DOUBLE, 8i16, false, r#"{"name": "dIntRate", "type": "DOUBLE", "sqlType": 8, "varLen": false, "length": 8, "precision": 0, "scale": 0, "autoNumber": false, "calculated": false, "appendOnly": false, "hyperlink": false}"#),
            (TY_SHORT_DATE_TIME, 8i16, false, r#"{"name": "dtOpen", "type": "SHORT_DATE_TIME", "sqlType": 93, "varLen": false, "length": 8, "precision": 0, "scale": 0, "autoNumber": false, "calculated": false, "appendOnly": false, "hyperlink": false}"#),
            (TY_BINARY, 255i16, true, r#"{"name": "icon", "type": "BINARY", "sqlType": -2, "varLen": true, "length": 255, "precision": 0, "scale": 0, "autoNumber": false, "calculated": false, "appendOnly": false, "hyperlink": false}"#),
            (TY_OLE, 0i16, true, r#"{"name": "doc", "type": "OLE", "sqlType": -4, "varLen": true, "length": 0, "precision": 0, "scale": 0, "autoNumber": false, "calculated": false, "appendOnly": false, "hyperlink": false}"#),
        ];
        for (ty, size, var_len, expected) in golden {
            // Rebuild with the golden's own column name:
            let name = expected
                .split("\"name\": ")
                .nth(1)
                .and_then(|rest| rest.split(',').next())
                .and_then(|q| q.strip_prefix('"'))
                .and_then(|q| q.split('"').next())
                .expect("name");
            assert_eq!(column_json(name, ty, size, var_len, false, false), expected);
        }
    }

    #[test]
    fn pins_the_datatype_quirks() {
        // NUMERIC: var-len "for some reason", default precision 18 /
        // scale 0 (Jackcess's getDefaultPrecision/getDefaultScale).
        let n = data_type_meta(TY_NUMERIC);
        assert_eq!(n.sql_type, Some(2));
        assert!(n.var_len);
        assert_eq!((n.precision, n.scale), (18, 0));
        // GUID: no sqlType (Java's getSQLType throws; the contract
        // renders "null" — the documented deviation).
        assert_eq!(data_type_meta(TY_GUID).sql_type, None);
        assert!(!data_type_meta(TY_GUID).var_len);
        // BIG_BINARY / EXT_DATE_TIME: no sqlType, fixed size.
        assert_eq!(data_type_meta(TY_BIG_BINARY).sql_type, None);
        assert_eq!(data_type_meta(TY_EXT_DATE_TIME).sql_type, None);
        // An unknown byte degrades gracefully.
        assert_eq!(type_name(0x99), "UNKNOWN");
        let u = data_type_meta(0x99);
        assert_eq!(u.sql_type, None);
        // The sqlType-null column shape renders "null".
        assert!(
            column_json("g", TY_GUID, 16, false, false, false).contains("\"sqlType\": null")
        );
    }

    // -- json_value ----------------------------------------------------------

    #[test]
    fn json_value_renders_the_golden_tokens() {
        let mut c = Contract::new();
        // The golden TRN row's tokens (TRN.jsonl):
        // {"htrn":1000,…,"hacctLink":null,…,"dt":"2026-01-05",…,
        //  "amt":-50.2500,…,"fDefPmt":0,"mMemo":"spesa test",…,
        //  "amtVat":11.0500,…,"lHcrncUser":43,"amtUser":-50.2500,…}
        assert_eq!(c.json_value("htrn", "TRN", TY_LONG, &MnyValue::Long(1000)), "1000");
        assert_eq!(
            c.json_value("hacctLink", "TRN", TY_LONG, &MnyValue::Null),
            "null"
        );
        assert_eq!(
            c.json_value("dt", "TRN", TY_SHORT_DATE_TIME, &MnyValue::Timestamp(46027.0)),
            "\"2026-01-05\""
        );
        assert_eq!(
            c.json_value("amt", "TRN", TY_MONEY, &MnyValue::Money("-50.2500".into())),
            "-50.2500"
        );
        assert_eq!(c.json_value("fDefPmt", "TRN", TY_BOOLEAN, &MnyValue::Bool(false)), "0");
        assert_eq!(
            c.json_value("mMemo", "TRN", TY_TEXT, &MnyValue::Text("spesa test".into())),
            "\"spesa test\""
        );
        assert_eq!(
            c.json_value("amtVat", "TRN", TY_MONEY, &MnyValue::Money("11.0500".into())),
            "11.0500"
        );
        assert_eq!(c.json_value("lHcrncUser", "TRN", TY_LONG, &MnyValue::Long(43)), "43");
        assert_eq!(
            c.json_value("amtUser", "TRN", TY_MONEY, &MnyValue::Money("-50.2500".into())),
            "-50.2500"
        );
        // The golden SOQ row's tokens:
        // {"hsoq":1,…,"dQty":10,…,"dtSerial":"2026-04-20","fUpdated":1}
        assert_eq!(c.json_value("dQty", "SOQ", TY_LONG, &MnyValue::Long(10)), "10");
        assert_eq!(c.json_value("fUpdated", "SOQ", TY_BOOLEAN, &MnyValue::Bool(true)), "1");
        assert_eq!(
            c.json_value("dtSerial", "SOQ", TY_TEXT, &MnyValue::Text("2026-04-20".into())),
            "\"2026-04-20\""
        );
        assert!(c.warnings().is_empty(), "{:?}", c.warnings());
    }

    #[test]
    fn json_value_covers_every_arm() {
        let mut c = Contract::new();
        assert_eq!(c.json_value("b", "T", TY_BYTE, &MnyValue::Byte(200)), "200");
        assert_eq!(c.json_value("i", "T", TY_INT, &MnyValue::Int(-5)), "-5");
        assert_eq!(
            c.json_value("n", "T", TY_BIG_INT, &MnyValue::BigInt(i64::MIN)),
            "-9223372036854775808"
        );
        assert_eq!(
            c.json_value("num", "T", TY_NUMERIC, &MnyValue::Numeric("12.345".into())),
            "12.345"
        );
        assert_eq!(c.json_value("f", "T", TY_FLOAT, &MnyValue::Float(1.5)), "1.5");
        assert_eq!(c.json_value("d", "T", TY_DOUBLE, &MnyValue::Double(0.1)), "0.1");
        assert_eq!(
            c.json_value(
                "ed",
                "T",
                TY_EXT_DATE_TIME,
                &MnyValue::DateTimeExtended("2020-06-17 10:30:00.1234567".into())
            ),
            "\"2020-06-17 10:30:00\""
        );
        assert_eq!(
            c.json_value(
                "g",
                "T",
                TY_GUID,
                &MnyValue::Guid("{AAAAAAAA-1111-2222-3333-BBBBBBBBBBBB}".into())
            ),
            "\"AAAAAAAA-1111-2222-3333-BBBBBBBBBBBB\""
        );
        assert_eq!(
            c.json_value("bin", "T", TY_BINARY, &MnyValue::Binary(vec![0xAB, 0xCD])),
            "{\"$hex\":\"abcd\"}"
        );
        assert_eq!(
            c.json_value("ole", "T", TY_OLE, &MnyValue::Binary(vec![0x00])),
            "{\"$hex\":\"00\"}"
        );
        // A date whose year >= 10000 nulls (the Jackcess rule):
        // 2_958_465 is jetdb's LAST_DAY = days-from-epoch of
        // 9999-12-31; +3652 days lands past year 10000.
        let far = 2_958_465f64 + 3652.0;
        assert_eq!(
            c.json_value("dt", "T", TY_SHORT_DATE_TIME, &MnyValue::Timestamp(far)),
            "null"
        );
        assert!(c.warnings().is_empty(), "{:?}", c.warnings());
    }

    #[test]
    fn json_value_warnings_dedup_like_java() {
        let mut c = Contract::new();
        // The unhandled-type branch (BIG_BINARY → jetdb Unknown):
        // warn once per type name, message names the FIRST column.
        assert_eq!(
            c.json_value("x1", "T1", TY_BIG_BINARY, &MnyValue::Binary(vec![0xFF])),
            "\"ff\""
        );
        assert_eq!(
            c.json_value("x2", "T2", TY_BIG_BINARY, &MnyValue::Binary(vec![0x01])),
            "\"01\""
        );
        assert_eq!(
            c.warnings(),
            ["tipo non gestito: BIG_BINARY (colonna x1 di T1) -> toString()"]
        );
        // The cast-mismatch branch: once per "T:Unexpected" key.
        assert_eq!(
            c.json_value("y1", "T", TY_BYTE, &MnyValue::Text("5".into())),
            "\"5\""
        );
        assert_eq!(
            c.json_value("y2", "T", TY_BYTE, &MnyValue::Text("6".into())),
            "\"6\""
        );
        assert_eq!(c.warnings().len(), 2);
        assert_eq!(c.warnings()[1], "BYTE su y1: valore inatteso");
    }

    #[test]
    fn json_value_graceful_fallbacks_do_not_warn() {
        let mut c = Contract::new();
        // Java's ternary/else branches render String.valueOf without
        // warning: TEXT with a non-Text value, BINARY with a non-byte[]
        // value, dates/GUID with foreign values.
        assert_eq!(
            c.json_value("m", "T", TY_MEMO, &MnyValue::Long(7)),
            "\"7\""
        );
        assert_eq!(
            c.json_value("b", "T", TY_BINARY, &MnyValue::Text("zz".into())),
            "\"zz\""
        );
        assert_eq!(
            c.json_value("dt", "T", TY_SHORT_DATE_TIME, &MnyValue::Long(3)),
            "\"3\""
        );
        assert!(c.warnings().is_empty(), "{:?}", c.warnings());
    }
}