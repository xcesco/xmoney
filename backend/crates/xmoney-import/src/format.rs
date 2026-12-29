//! Pure-Rust probe of the `.mny` (Access/Jet) file header (issue #1).
//!
//! The Jet/MSISAM header layout (decoded from Jackcess 5's
//! `JetFormat`/`DatabaseImpl` and verified byte-for-byte against the
//! committed fixtures and `papa.mny`):
//!
//! ```text
//!  0..4    magic          00 01 00 00
//!  4..19   engine name    15 bytes, NUL-padded ("Standard Jet DB",
//!                         "MSISAM Database", "Standard ACE DB")
//!  20      version byte   0=Jet3(CODE_VERSION_3) 1=Jet4 2=Access 2007
//!                         3=Access 2010 5=Access 2016 6=Access 2019
//!  21      header length  (always 21 for the readable prefix)
//!  24..152 masked header  128 bytes XORed with BASE_HEADER_MASK
//!          └ 66..106  password (UTF-16LE, also XOR-masked)
//!          └ 114..122 creation date (f64; its integer part is the
//!                    4-byte XOR key of the password field)
//! ```
//!
//! Demasking (the order Jackcess applies): XOR the 128-byte mask over
//! bytes 24..152, read the creation date as a **little-endian** f64
//! (Jackcess' page-channel buffer is in native order), cast it to an
//! integer and use its 4 little-endian bytes as a repeating XOR key
//! over the demasked password field. All-zero after the key XOR means
//! "not encrypted".
//!
//! The probe runs **before** the Java helper is spawned: it rejects
//! non-Access engines and truncated headers with a cheap Rust error,
//! so a garbage upload never costs a JVM start.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use serde::Serialize;
use xmoney_core::{Error, Result};

/// Jet header magic (`00 01 00 00`).
const MAGIC: [u8; 4] = [0x00, 0x01, 0x00, 0x00];
/// Engine name: 15 bytes at offset 4, NUL-padded.
const ENGINE_OFFSET: usize = 4;
const ENGINE_LEN: usize = 15;
/// Format version byte.
const VERSION_OFFSET: usize = 20;
/// The readable header prefix length.
const HEADER_LENGTH: usize = 21;
/// The masked-header region: 128 bytes starting at offset 24.
const MASKED_HEADER_OFFSET: usize = 24;
const MASKED_HEADER_LEN: usize = 128;
/// Password field inside the masked region (absolute offsets).
const PASSWORD_OFFSET: usize = 66;
const PASSWORD_LEN: usize = 40; // 20 UTF-16LE code units
/// Creation date (f64) inside the masked region (absolute offset).
const HEADER_DATE_OFFSET: usize = 114;
/// How much of the file the probe reads (the whole masked region fits
/// in 256 bytes; files are never smaller than a page anyway).
const PROBE_READ: usize = 256;

/// Jackcess' `BASE_HEADER_MASK` — the 128-byte XOR mask applied to the
/// header region 24..152 on read (extracted from the `JetFormat`
/// static initialiser; verified by demasking all four reference files).
const BASE_HEADER_MASK: [u8; 128] = [
    0xb5, 0x6f, 0x03, 0x62, 0x61, 0x08, 0xc2, 0x55, 0xeb, 0xa9, 0x67, 0x72, 0x43, 0x3f, 0x00,
    0x9c, 0x7a, 0x9f, 0x90, 0xff, 0x80, 0x9a, 0x31, 0xc5, 0x79, 0xba, 0xed, 0x30, 0xbc, 0xdf,
    0xcc, 0x9d, 0x63, 0xd9, 0xe4, 0xc3, 0x7b, 0x42, 0xfb, 0x8a, 0xbc, 0x4e, 0x86, 0xfb, 0xec,
    0x37, 0x5d, 0x44, 0x9c, 0xfa, 0xc6, 0x5e, 0x28, 0xe6, 0x13, 0xb6, 0x8a, 0x60, 0x54, 0x94,
    0x7b, 0x36, 0xf5, 0x72, 0xdf, 0xb1, 0x77, 0xf4, 0x13, 0x43, 0xcf, 0xaf, 0xb1, 0x33, 0x34,
    0x61, 0x79, 0x5b, 0x92, 0xb5, 0x7c, 0x2a, 0x05, 0xf1, 0x7c, 0x99, 0x01, 0x1b, 0x98, 0xfd,
    0x12, 0x4f, 0x4a, 0x94, 0x6c, 0x3e, 0x60, 0x26, 0x5f, 0x95, 0xf8, 0xd0, 0x89, 0x24, 0x85,
    0x67, 0xc6, 0x1f, 0x27, 0x44, 0xd2, 0xee, 0xcf, 0x65, 0xed, 0xff, 0x07, 0xc7, 0x46, 0xa1,
    0x78, 0x16, 0x0c, 0xed, 0xe9, 0x2d, 0x62, 0xd4,
];

/// The Access/Money format family a `.mny` belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DatabaseFamily {
    /// Microsoft Money 98/2000-era MSISAM engine (`papa.mny`).
    Msisam,
    /// Jet 3 (Money 2002–2003, `CODE_VERSION_3`).
    Jet3,
    /// Jet 4 (Money 2004+, `CODE_VERSION_4`) — the fixtures.
    Jet4,
    /// Access 2007 engine.
    Access2007,
    /// Access 2010 engine.
    Access2010,
    /// Access 2016 engine.
    Access2016,
    /// Access 2019 engine.
    Access2019,
    /// ACE engine (unknown Money vintage — probed, not rejected).
    Ace,
}

impl DatabaseFamily {
    /// The stable snake_case name — the API's `format.family`
    /// vocabulary (the serde representation, without the JSON quotes).
    pub fn as_str(&self) -> &'static str {
        match self {
            DatabaseFamily::Msisam => "msisam",
            DatabaseFamily::Jet3 => "jet3",
            DatabaseFamily::Jet4 => "jet4",
            DatabaseFamily::Access2007 => "access2007",
            DatabaseFamily::Access2010 => "access2010",
            DatabaseFamily::Access2016 => "access2016",
            DatabaseFamily::Access2019 => "access2019",
            DatabaseFamily::Ace => "ace",
        }
    }
}

/// What the header probe learned about a `.mny` file.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MnyHeader {
    /// The engine name from the header (e.g. `Standard Jet DB`).
    pub engine: String,
    /// The raw format version byte.
    pub version: u8,
    /// The classified family.
    pub family: DatabaseFamily,
    /// The page size the engine expects (Jet 3: 2048, everything
    /// else: 4096 — the probe never reads pages, the helper does).
    pub page_size: u32,
    /// Whether the password field is set (the file is password
    /// protected — the helper still verifies the password itself).
    pub encrypted: bool,
}

/// Probes the `.mny` header.
///
/// Rejects — before any Java process — files that are missing, shorter
/// than the readable header, or whose engine is not a known Access/Money
/// engine. The password is only *detected* here; verifying it is the
/// helper's job (Jackcess does not verify Jet/MSISAM-legacy passwords
/// at open, so the stored value is compared case-insensitively there).
pub fn probe(path: &Path) -> Result<MnyHeader> {
    let mut file =
        File::open(path).map_err(|e| Error::DatabaseNotFound(format!("{}: {e}", path.display())))?;
    let mut buf = Vec::new();
    file.by_ref()
        .take(PROBE_READ as u64)
        .read_to_end(&mut buf)
        .map_err(|e| Error::Database(format!("read {}: {e}", path.display())))?;
    if buf.len() < HEADER_LENGTH {
        return Err(Error::CorruptFile(format!(
            "truncated header: {} byte (at least {HEADER_LENGTH} expected)",
            buf.len()
        )));
    }
    let magic_ok = buf[0..4] == MAGIC;
    let engine = String::from_utf8_lossy(&buf[ENGINE_OFFSET..ENGINE_OFFSET + ENGINE_LEN])
        .trim_end_matches('\0')
        .to_string();
    let version = buf[VERSION_OFFSET];
    if !magic_ok {
        return Err(Error::CorruptFile(format!(
            "{}: missing magic header ({:02x?})",
            path.display(),
            &buf[0..4]
        )));
    }
    let family = classify(&engine, version).ok_or_else(|| {
        Error::UnsupportedFormat(format!(
            "{}: unknown engine {engine:?} (version {version})",
            path.display()
        ))
    })?;
    let encrypted = buf.len() >= PASSWORD_OFFSET + PASSWORD_LEN && demasked_password(&buf).is_some();
    Ok(MnyHeader {
        engine,
        version,
        family,
        page_size: if family == DatabaseFamily::Jet3 {
            2048
        } else {
            4096
        },
        encrypted,
    })
}

/// Classifies the engine name + version byte; `None` for anything the
/// probe does not know (the caller rejects it as unsupported).
fn classify(engine: &str, version: u8) -> Option<DatabaseFamily> {
    match engine {
        "MSISAM Database" => Some(DatabaseFamily::Msisam),
        "Standard Jet DB" => match version {
            0 => Some(DatabaseFamily::Jet3),
            1 => Some(DatabaseFamily::Jet4),
            2 => Some(DatabaseFamily::Access2007),
            3 => Some(DatabaseFamily::Access2010),
            5 => Some(DatabaseFamily::Access2016),
            6 => Some(DatabaseFamily::Access2019),
            _ => None, // a Jet engine with an unnamed version byte
        },
        "Standard ACE DB" => Some(DatabaseFamily::Ace),
        _ => None,
    }
}

/// The masked header region (absolute bytes 24..152) with the fixed
/// `BASE_HEADER_MASK` XOR applied — the bytes Jackcess'
/// `PageChannel.applyHeaderMask` produces (and jetdb's `decrypt_header`
/// reproduces with its fixed-key RC4) before the password, the
/// creation date and the MSISAM key derivations read them. `None` for
/// a buffer shorter than the region.
///
/// Shared by the password decode below and the custom MSISAM engine
/// ([`crate::msisam`]) — one demask, one source of truth.
pub(crate) fn masked_header(buf: &[u8]) -> Option<[u8; MASKED_HEADER_LEN]> {
    if buf.len() < MASKED_HEADER_OFFSET + MASKED_HEADER_LEN {
        return None;
    }
    let mut region = [0u8; MASKED_HEADER_LEN];
    region.copy_from_slice(&buf[MASKED_HEADER_OFFSET..MASKED_HEADER_OFFSET + MASKED_HEADER_LEN]);
    for (i, m) in region.iter_mut().zip(BASE_HEADER_MASK.iter()) {
        *i ^= *m;
    }
    Some(region)
}

/// The password XOR mask of a demasked header — Jackcess'
/// `DatabaseImpl.getPasswordMask()`: the little-endian bytes of
/// `(int) dateVal`, where `dateVal` is the creation-date f64 at
/// absolute offset 114 (region index 90).
///
/// Java's `(int)double` cast **wraps** (modulo 2^32, two's complement);
/// a bare Rust `as i32` would saturate instead, so the cast goes
/// through `i128` (exact for every finite f64) and wraps there. NaN
/// gives 0, ±inf the Java extremes — verified against the protected
/// fixture (`money-test`) and `papa.mny` (`GDIF`).
pub(crate) fn pwd_mask(masked: &[u8; MASKED_HEADER_LEN]) -> [u8; 4] {
    let date_idx = HEADER_DATE_OFFSET - MASKED_HEADER_OFFSET; // 90
    let date_bits =
        u64::from_le_bytes(masked[date_idx..date_idx + 8].try_into().expect("8-byte slice"));
    java_int_bits(f64::from_bits(date_bits)).to_le_bytes()
}

/// Java's `(int) double` cast, bit-exact: truncate toward zero, NaN →
/// 0, ±inf → 0x7fffffff/0x80000000, finite → wrap modulo 2^32.
fn java_int_bits(d: f64) -> u32 {
    if d.is_nan() {
        return 0;
    }
    let t = d.trunc();
    if t.is_infinite() {
        return if t > 0.0 { i32::MAX as u32 } else { i32::MIN as u32 };
    }
    // |t| < 2^53: the i128 cast is exact, `as u32` wraps mod 2^32.
    (t as i128) as u32
}

/// The demasked password field of a ≥152-byte header, or `None` when
/// the field is all zeros (not encrypted).
///
/// The XOR key is the integer part of the creation-date f64 at offset
/// 114, taken from the **demasked** buffer in little-endian order —
/// the same derivation Jackcess' `DatabaseImpl.getPasswordMask()`
/// performs (`putInt((int) dateVal)`), verified against the protected
/// fixture (`money-test`) and `papa.mny` (`GDIF`).
fn demasked_password(buf: &[u8]) -> Option<String> {
    let region = masked_header(buf)?;
    let key = pwd_mask(&region);
    // Password: 40 bytes at absolute offset 66 → region index 42.
    let pwd_start = PASSWORD_OFFSET - MASKED_HEADER_OFFSET;
    let mut pwd = [0u8; PASSWORD_LEN];
    pwd.copy_from_slice(&region[pwd_start..pwd_start + PASSWORD_LEN]);
    for (i, b) in pwd.iter_mut().enumerate() {
        *b ^= key[i % 4];
    }
    let units: Vec<u16> = pwd
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    let s = String::from_utf16_lossy(&units);
    let trimmed = s.trim_matches(['\0', ' ']);
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// The stored (demasked) password of a `.mny` file, or `None` when the
/// password field is all zeros (not encrypted) or the header is
/// truncated. The native reader ([`crate::native`]) compares it
/// case-insensitively against the provided password, exactly like
/// Jackcess' `Database.getPassword()` check behind
/// `MnyHelper.openVerified` (papa.mny stores `GDIF`; the user's
/// lowercase `gdif` works).
pub(crate) fn stored_password(path: &Path) -> Option<String> {
    let buf = std::fs::read(path).ok()?;
    demasked_password(&buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::path::PathBuf;

    fn fixture(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../tests/fixtures")
            .join(name)
    }

    #[test]
    fn probes_the_plain_fixture_as_jet4() {
        let h = probe(&fixture("money_test.mny")).expect("probe");
        assert_eq!(h.engine, "Standard Jet DB");
        assert_eq!(h.version, 1);
        assert_eq!(h.family, DatabaseFamily::Jet4);
        assert_eq!(h.page_size, 4096);
        assert!(!h.encrypted, "the plain fixture carries no password");
    }

    #[test]
    fn probes_the_protected_fixture_and_decodes_its_password() {
        let h = probe(&fixture("money_test_pw.mny")).expect("probe");
        assert_eq!(h.family, DatabaseFamily::Jet4);
        assert!(h.encrypted);
        // The demasked field itself (private fn, same module):
        let buf = std::fs::read(fixture("money_test_pw.mny")).expect("read");
        assert_eq!(demasked_password(&buf).as_deref(), Some("money-test"));
    }

    #[test]
    fn stored_password_exposes_the_demasked_value() {
        assert_eq!(
            stored_password(&fixture("money_test_pw.mny")).as_deref(),
            Some("money-test")
        );
        assert_eq!(stored_password(&fixture("money_test.mny")), None);
        // An unreadable path is "no stored password", never an error
        // (the caller's probe already failed on a missing file).
        assert_eq!(stored_password(&fixture("does-not-exist.mny")), None);
    }

    #[test]
    fn rejects_a_truncated_header() {
        let path = std::env::temp_dir().join(format!("xmoney-import-trunc-{}.mny", std::process::id()));
        std::fs::write(&path, &MAGIC[..]).expect("write");
        assert!(matches!(probe(&path), Err(Error::CorruptFile(_))));
        std::fs::write(&path, vec![0xab; 10]).expect("rewrite");
        assert!(matches!(probe(&path), Err(Error::CorruptFile(_))));
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn rejects_garbage_and_missing_files() {
        let path = std::env::temp_dir().join(format!("xmoney-import-garbage-{}.mny", std::process::id()));
        std::fs::write(&path, vec![0xff; 64]).expect("write");
        assert!(matches!(probe(&path), Err(Error::CorruptFile(_))));
        std::fs::remove_file(&path).ok();
        assert!(matches!(
            probe(&fixture("does-not-exist.mny")),
            Err(Error::DatabaseNotFound(_))
        ));
    }

    #[test]
    fn classifies_every_known_engine() {
        use DatabaseFamily::*;
        assert_eq!(classify("MSISAM Database", 0), Some(Msisam));
        assert_eq!(classify("Standard Jet DB", 0), Some(Jet3));
        assert_eq!(classify("Standard Jet DB", 1), Some(Jet4));
        assert_eq!(classify("Standard Jet DB", 2), Some(Access2007));
        assert_eq!(classify("Standard Jet DB", 3), Some(Access2010));
        assert_eq!(classify("Standard Jet DB", 5), Some(Access2016));
        assert_eq!(classify("Standard Jet DB", 6), Some(Access2019));
        assert_eq!(classify("Standard ACE DB", 0), Some(Ace));
        assert_eq!(classify("Worksheet", 0), None);
        assert_eq!(classify("Standard Jet DB", 9), None);
    }

    #[test]
    fn the_pwd_mask_wraps_like_the_java_int_cast() {
        let mut masked = [0u8; MASKED_HEADER_LEN];
        // Creation date 5.0 at region index 90 → the LE mask [5,0,0,0].
        masked[90..98].copy_from_slice(&5.0f64.to_bits().to_le_bytes());
        assert_eq!(pwd_mask(&masked), [5, 0, 0, 0]);
        // 2^33 + 5: Java's `(int)` wraps mod 2^32 → 5 (a saturating
        // `as i32` would give i32::MAX — the msisam key derivation
        // needs the wrap).
        masked[90..98].copy_from_slice(&8_589_934_597.0f64.to_bits().to_le_bytes());
        assert_eq!(pwd_mask(&masked), [5, 0, 0, 0]);
        // Negative: -5.0 → 0xFFFFFFFB (Java's (int) cast bits).
        masked[90..98].copy_from_slice(&(-5.0f64).to_bits().to_le_bytes());
        assert_eq!(pwd_mask(&masked), (-5i32).to_le_bytes());
        // NaN → 0; ±inf → the Java extremes.
        masked[90..98].copy_from_slice(&f64::NAN.to_bits().to_le_bytes());
        assert_eq!(pwd_mask(&masked), [0, 0, 0, 0]);
        masked[90..98].copy_from_slice(&f64::INFINITY.to_bits().to_le_bytes());
        assert_eq!(pwd_mask(&masked), (i32::MAX as u32).to_le_bytes());
        masked[90..98].copy_from_slice(&f64::NEG_INFINITY.to_bits().to_le_bytes());
        assert_eq!(pwd_mask(&masked), (i32::MIN as u32).to_le_bytes());
    }

    #[test]
    fn masked_header_matches_the_fixture_bytes() {
        // The plain fixture's region demasks to the same bytes the
        // password decode reads (the demasked password field is all
        // zeros — the existing test pins that; here the shape).
        let buf = std::fs::read(fixture("money_test.mny")).expect("read");
        let masked = masked_header(&buf).expect("152-byte header");
        assert_eq!(masked.len(), MASKED_HEADER_LEN);
        // Re-masking restores the raw file bytes (XOR is an involution).
        for (i, m) in masked.iter().enumerate() {
            assert_eq!(m ^ BASE_HEADER_MASK[i], buf[MASKED_HEADER_OFFSET + i]);
        }
        // A truncated header yields None (the msisam engine's guard).
        assert!(masked_header(&buf[..151]).is_none());
    }

    #[test]
    fn an_unencrypted_file_has_an_empty_password_field() {
        // On the plain fixture the demasked password field XORs to
        // all zeros (the raw field holds the repeating date key);
        // a synthetic zero buffer would NOT do — the date-derived key
        // is nonzero, so the real file is the honest probe.
        let buf = std::fs::read(fixture("money_test.mny")).expect("read");
        assert_eq!(demasked_password(&buf), None);
        // …and a 151-byte buffer (masked region truncated) yields None:
        assert_eq!(demasked_password(&buf[..151]), None);
    }
}