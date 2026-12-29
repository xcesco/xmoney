//! `xmoney-import` — the transport-neutral Microsoft Money import
//! (issue #1).
//!
//! Five pieces, none of which knows about HTTP or the UI:
//!
//! - [`contract`] — the shared rendering contract (issue #36,
//!   ADR-033): the Java vocabulary of `tools/mny-helper/MnyHelper.java`
//!   (JSON value rendering, `schema.json` column shapes, file-name
//!   sanitising, date/time formatting) so the native readers and the
//!   Java reference speak one language.
//! - [`native`] — the native reader (issue #36, ADR-033): jetdb
//!   (Jet3/Jet4/ACE) + the custom [`native::MsisamDb`] engine
//!   (MSISAM, over the private [`msisam`] module) behind one
//!   [`native::MnyDatabase`] vocabulary, reproducing the helper's
//!   open ladder, inspect and export (the golden byte-parity test
//!   pins it) — the replacement for the Java process invocation.
//! - [`format`] — a pure-Rust probe of the `.mny` **header**: engine
//!   name, format version, page size and the demasked password
//!   presence. It classifies MSISAM/Jet4/Jet3/ACE and rejects
//!   non-Access or truncated files **before** any Java process is
//!   spawned.
//! - [`helper`] — the transport around `tools/mny-helper/MnyHelper.java`
//!   (Jackcess 5): spawn, stdin password, JSON parsing and the
//!   error-taxonomy mapping (`wrong_password` / `corrupt_file` /
//!   `unsupported_format` / helper failure).
//! - [`source_builder`] — the Rust replacement of
//!   `tools/load_sqlite.py`: the helper's `schema.json` + JSONL export
//!   becomes a source-format SQLite database (same type map, same 11
//!   indexes, same 6 views), which is what the ETL and the domain
//!   queries read.
//!
//! The import *service* (job lifecycle, staging, cancellation) lives
//! in `xmoney-api` and composes these modules; the lineage table and
//! the namespaced ETL live in `xmoney-persistence`
//! ([`xmoney_core::etl::LINEAGE_STEP`]).

use std::path::Path;

use sha2::{Digest, Sha256};
use xmoney_core::{Error, Result};

pub mod contract;
pub mod format;
pub mod helper;
pub mod native;
pub mod source_builder;

// The custom MSISAM engine (issue #36, stage 2d) — private: its
// user-facing vocabulary is `native::MsisamDb`.
mod msisam;

/// The SHA-256 hex digest of a file's bytes — the import fingerprint.
///
/// The same digest means the same bytes: the lineage table keys the
/// replay guard on it (importing the identical file twice is detected,
/// never silently duplicated).
pub fn sha256_file(path: &Path) -> Result<String> {
    let bytes = std::fs::read(path)
        .map_err(|e| Error::DatabaseNotFound(format!("{}: {e}", path.display())))?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    Ok(hex::encode(hasher.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_file_matches_a_known_digest() {
        // "money" — a fixed digest independent of the fixtures.
        let dir = std::env::temp_dir();
        let path = dir.join(format!("xmoney-import-sha-{}.txt", std::process::id()));
        std::fs::write(&path, b"money").expect("write");
        assert_eq!(
            sha256_file(&path).expect("digest"),
            "8d2ac8b58ead9744d77286de9b0bcb7a894f238c3149fc9f3b1e3caff36330fe"
                // sha256("money")
        );
        let missing = dir.join(format!("xmoney-import-sha-missing-{}.txt", std::process::id()));
        assert!(matches!(
            sha256_file(&missing),
            Err(Error::DatabaseNotFound(_))
        ));
        let _ = std::fs::remove_file(&path);
    }
}