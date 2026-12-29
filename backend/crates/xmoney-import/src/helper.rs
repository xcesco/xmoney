//! The Java-helper transport (issue #1): spawning `MnyHelper`.
//!
//! **Dev-only since ADR-033** (issue #36): the runtime reads `.mny`
//! files natively ([`crate::native`]); this transport survives as the
//! executable parity reference — the JRE-gated gate in `native.rs`
//! compares the two readers on the fixtures and on `papa.mny`, and
//! `scripts/build-helper.sh make` regenerates the fixtures with it.
//!
//! `tools/mny-helper/MnyHelper.java` (compiled by
//! `scripts/build-helper.sh` into `tools/mny-helper/build/mny-helper.jar`,
//! gitignored) is Jackcess 5's reader: it verifies the password,
//! walks the tables and writes the `DumpMoney`-identical `schema.json`
//! + JSONL export. This module owns the **transport**: the command
//! line, the stdin password (the first line, never argv/env/logs/disk),
//! the JSON contracts and the error taxonomy.
//!
//! Contracts (the helper's stdout):
//!
//! - success `inspect`: `{"ok":true,"bytes","format","formatFamily",
//!   "product","passwordNeeded","tables":[{"name","rows","system",
//!   "hidden"}],"tableCount","rowCount","warnings"}`
//! - success `export`: `{"ok":true,"source","bytes","tables":[{"name",
//!   "file","rows","rowCount"}],"rows","warnings"}`
//! - failure: `{"ok":false,"code","bytes"?,"message"}` with
//!   `code ∈ {wrong_password, corrupt_file, unsupported_format, …}`
//!   and exit status 3 (usage errors exit 2).
//!
//! Every mode probes the header first ([`crate::format::probe`]): a
//! garbage or truncated upload never costs a JVM start.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Deserialize;
use serde_json::Value;
use xmoney_core::{Error, Result};

use crate::format;

/// Where the helper lives: the Java binary, the helper jar and the
/// library directory holding the Jackcess/BC jars.
///
/// **Dev-only since ADR-033**: the defaults target the retired backend
/// image layout; the parity gate and the dev boxes construct the paths
/// explicitly (`with_paths`), and `from_env` keeps the historical
/// environment vocabulary (`XMONEY_JAVA_BIN` and friends).
#[derive(Debug, Clone)]
pub struct HelperConfig {
    /// The `java` binary (default `$XMONEY_JAVA_BIN` or `java`).
    pub java_bin: String,
    /// `mny-helper.jar` (default `$XMONEY_MNY_HELPER_JAR` or
    /// `/opt/xmoney/mny-helper.jar`).
    pub helper_jar: PathBuf,
    /// Directory of `jackcess-5.0.4.jar`,
    /// `jackcess-encrypt-5.0.2.jar` and `bcprov-jdk18on-1.78.jar`
    /// (default `$XMONEY_LIB_DIR` or `/opt/xmoney/lib`).
    pub lib_dir: PathBuf,
}

impl HelperConfig {
    /// Builds the config from the environment, with the image defaults.
    pub fn from_env() -> Self {
        Self {
            java_bin: std::env::var("XMONEY_JAVA_BIN")
                .unwrap_or_else(|_| "java".to_string()),
            helper_jar: std::env::var("XMONEY_MNY_HELPER_JAR")
                .map(PathBuf::from)
                .unwrap_or_else(|_| PathBuf::from("/opt/xmoney/mny-helper.jar")),
            lib_dir: std::env::var("XMONEY_LIB_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|_| PathBuf::from("/opt/xmoney/lib")),
        }
    }

    /// Builds an explicit config (the tests point it at the repo's
    /// `tools/` tree).
    pub fn with_paths(
        java_bin: impl Into<String>,
        helper_jar: impl Into<PathBuf>,
        lib_dir: impl Into<PathBuf>,
    ) -> Self {
        Self {
            java_bin: java_bin.into(),
            helper_jar: helper_jar.into(),
            lib_dir: lib_dir.into(),
        }
    }

    /// The runtime classpath: helper jar + the three library jars,
    /// joined with the platform path separator (`:`/`;`).
    pub fn classpath(&self) -> String {
        let sep = if cfg!(windows) { ";" } else { ":" };
        [
            self.helper_jar.clone(),
            self.lib_dir.join("jackcess-5.0.4.jar"),
            self.lib_dir.join("jackcess-encrypt-5.0.2.jar"),
            self.lib_dir.join("bcprov-jdk18on-1.78.jar"),
        ]
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>()
        .join(sep)
    }
}

/// One table's facts from `inspect`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectTableFacts {
    /// Table name.
    pub name: String,
    /// Row count (iterated, not the possibly-stale metadata).
    pub rows: i64,
    /// Whether the table is a system table (`MSys*`).
    pub system: bool,
    /// Whether the table is hidden.
    pub hidden: bool,
}

/// The `inspect` facts: format, password need, per-table counts.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectFacts {
    /// Always true on success (checked before parsing).
    pub ok: bool,
    /// Size of the `.mny` file in bytes.
    pub bytes: u64,
    /// The format string Jackcess reports (e.g. `V2000`).
    pub format: String,
    /// The format family (`Jet4`, `MSISAM`, …).
    pub format_family: String,
    /// The Money product, when the file carries it.
    pub product: Option<String>,
    /// Whether the file stores a password.
    pub password_needed: bool,
    /// Per-table facts.
    pub tables: Vec<InspectTableFacts>,
    /// Number of tables.
    pub table_count: i64,
    /// Total row count.
    pub row_count: i64,
    /// Warnings (stale row-count metadata etc.).
    pub warnings: Vec<String>,
}

/// One exported table from `export`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportTableFacts {
    /// Table name.
    pub name: String,
    /// The JSONL file name (without extension) inside the export dir.
    pub file: String,
    /// Rows iterated (the authoritative count).
    pub rows: i64,
    /// The table metadata row count (possibly stale — the helper
    /// records both and warns on a mismatch).
    pub row_count: i64,
}

/// The `export` facts: what was written where.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFacts {
    /// Always true on success (checked before parsing).
    pub ok: bool,
    /// The `.mny` file's simple name (Java's `mny.getName()`) — the
    /// export's `source` field and `schema.json`'s first line. (An
    /// old doc comment here said "the export directory"; the Java
    /// helper emits the file name, and [`crate::native`] matches it.)
    pub source: String,
    /// Size of the `.mny` file in bytes.
    pub bytes: u64,
    /// Per-table export facts.
    pub tables: Vec<ExportTableFacts>,
    /// Total rows exported.
    pub rows: i64,
    /// Warnings (stale row-count metadata etc.).
    pub warnings: Vec<String>,
}

/// The helper transport.
#[derive(Debug, Clone)]
pub struct MnyHelper {
    cfg: HelperConfig,
}

impl MnyHelper {
    /// Builds the transport over a config.
    pub fn new(cfg: HelperConfig) -> Self {
        Self { cfg }
    }

    /// The config in use (the service logs/validates with it).
    pub fn config(&self) -> &HelperConfig {
        &self.cfg
    }

    /// Reads the file's facts (format, password need, counts).
    ///
    /// Probes the header first; `password` is `None` until the user
    /// supplies one (the helper answers `wrong_password` when the
    /// stored password is non-empty and the provided one is not).
    pub fn inspect(&self, mny: &Path, password: Option<&str>) -> Result<InspectFacts> {
        format::probe(mny)?;
        let value = self.run(&["inspect", &path_arg(mny)], password)?;
        serde_json::from_value(value)
            .map_err(|e| Error::HelperFailed(format!("inspect: stdout inatteso: {e}")))
    }

    /// Exports the file into `out_dir` (`schema.json` + JSONL, the
    /// `DumpMoney` contract) and returns the per-table facts.
    pub fn export(&self, mny: &Path, out_dir: &Path, password: Option<&str>) -> Result<ExportFacts> {
        format::probe(mny)?;
        let value = self.run(
            &["export", &path_arg(mny), &path_arg(out_dir)],
            password,
        )?;
        serde_json::from_value(value)
            .map_err(|e| Error::HelperFailed(format!("export: stdout inatteso: {e}")))
    }

    /// Spawns `java -cp <classpath> MnyHelper <args>` with the password
    /// on stdin and parses the stdout JSON.
    fn run(&self, args: &[&str], password: Option<&str>) -> Result<Value> {
        let mut child = Command::new(&self.cfg.java_bin)
            .arg("-cp")
            .arg(self.cfg.classpath())
            .arg("MnyHelper")
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| {
                Error::HelperFailed(format!(
                    "impossibile avviare {} ({}): {e}",
                    self.cfg.java_bin,
                    self.cfg.helper_jar.display()
                ))
            })?;
        // The password is the FIRST stdin line — never argv, never the
        // environment, never logged. Closing stdin signals end-of-input
        // (the helper reads a null line as the empty password).
        if let Some(p) = password {
            let mut stdin = child.stdin.take().expect("piped stdin");
            stdin
                .write_all(p.as_bytes())
                .and_then(|()| stdin.write_all(b"\n"))
                .map_err(|e| Error::HelperFailed(format!("stdin password: {e}")))?;
            drop(stdin);
        } else {
            drop(child.stdin.take());
        }
        let out = child
            .wait_with_output()
            .map_err(|e| Error::HelperFailed(format!("java: {e}")))?;
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let value: Value = serde_json::from_str(&stdout).map_err(|e| {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let snippet: String = stderr.chars().take(200).collect();
            Error::HelperFailed(format!("stdout non JSON ({e}): {snippet}"))
        })?;
        if value.get("ok").and_then(Value::as_bool) == Some(true) {
            return Ok(value);
        }
        Err(map_failure(&value))
    }
}

/// Maps the helper's failure JSON onto the core error taxonomy.
fn map_failure(value: &Value) -> Error {
    let code = value
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or("helper_failed");
    let message = value
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("(nessun messaggio)");
    match code {
        "wrong_password" => Error::WrongPassword(message.to_string()),
        "corrupt_file" => Error::CorruptFile(message.to_string()),
        "unsupported_format" => Error::UnsupportedFormat(message.to_string()),
        _ => Error::HelperFailed(format!("{code}: {message}")),
    }
}

fn path_arg(path: &Path) -> String {
    path.display().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
    }

    /// The gated transport: `Some` when the helper jar is built and a
    /// Java runtime answers. On a plain `rust:1-bookworm` run neither
    /// exists and every gated test returns early (the work order:
    /// never claim an unrun test passed — the gate is the claim).
    fn helper() -> Option<MnyHelper> {
        let jar = repo_root().join("tools/mny-helper/build/mny-helper.jar");
        if !jar.exists() {
            return None;
        }
        let lib = repo_root().join("tools/lib");
        if !lib.join("jackcess-5.0.4.jar").exists() {
            return None;
        }
        let java = std::env::var("XMONEY_JAVA_BIN").unwrap_or_else(|_| "java".to_string());
        let ok = Command::new(&java)
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !ok {
            return None;
        }
        Some(MnyHelper::new(HelperConfig::with_paths(
            java, jar, lib,
        )))
    }

    #[test]
    fn parses_the_canned_inspect_contract() {
        let json = serde_json::json!({
            "ok": true, "bytes": 475136, "format": "V2000",
            "formatFamily": "JET4", "product": null,
            "passwordNeeded": false,
            "tables": [{"name": "ACCT", "rows": 4, "system": false, "hidden": false}],
            "tableCount": 1, "rowCount": 4, "warnings": []
        });
        let facts: InspectFacts = serde_json::from_value(json).expect("parse");
        assert!(facts.ok);
        assert_eq!(facts.bytes, 475136);
        assert_eq!(facts.format, "V2000");
        assert_eq!(facts.format_family, "JET4");
        assert_eq!(facts.product, None);
        assert!(!facts.password_needed);
        assert_eq!(facts.tables.len(), 1);
        assert_eq!(facts.tables[0].name, "ACCT");
        assert_eq!(facts.table_count, 1);
        assert_eq!(facts.row_count, 4);
    }

    #[test]
    fn parses_the_canned_export_contract() {
        let json = serde_json::json!({
            "ok": true, "source": "/tmp/x/export", "bytes": 475136,
            "tables": [{"name": "ACCT", "file": "ACCT", "rows": 4, "rowCount": 4}],
            "rows": 4, "warnings": ["ACCT: rowCount stantio"]
        });
        let facts: ExportFacts = serde_json::from_value(json).expect("parse");
        assert_eq!(facts.source, "/tmp/x/export");
        assert_eq!(facts.tables[0].file, "ACCT");
        assert_eq!(facts.rows, 4);
        assert_eq!(facts.warnings.len(), 1);
    }

    #[test]
    fn maps_every_failure_code() {
        let wrong = serde_json::json!({"ok": false, "code": "wrong_password", "message": "password errata"});
        assert!(matches!(map_failure(&wrong), Error::WrongPassword(_)));
        let corrupt = serde_json::json!({"ok": false, "code": "corrupt_file", "message": "troncato"});
        assert!(matches!(map_failure(&corrupt), Error::CorruptFile(_)));
        let unsupported = serde_json::json!({"ok": false, "code": "unsupported_format", "message": "xls"});
        assert!(matches!(map_failure(&unsupported), Error::UnsupportedFormat(_)));
        let other = serde_json::json!({"ok": false, "code": "io_error", "message": "boom"});
        match map_failure(&other) {
            Error::HelperFailed(m) => assert!(m.contains("io_error") && m.contains("boom"), "{m}"),
            e => panic!("{e:?}"),
        }
        // A message-less failure still maps:
        let bare = serde_json::json!({"ok": false});
        assert!(matches!(map_failure(&bare), Error::HelperFailed(_)));
    }

    #[test]
    fn classpath_joins_the_four_jars() {
        let cfg = HelperConfig::with_paths("java", "/opt/xmoney/mny-helper.jar", "/opt/xmoney/lib");
        let cp = cfg.classpath();
        assert!(cp.contains("mny-helper.jar"), "{cp}");
        assert!(cp.contains("jackcess-5.0.4.jar"), "{cp}");
        assert!(cp.contains("jackcess-encrypt-5.0.2.jar"), "{cp}");
        assert!(cp.contains("bcprov-jdk18on-1.78.jar"), "{cp}");
        assert_eq!(cp.split(if cfg!(windows) { ";" } else { ":" }).count(), 4);
    }

    #[test]
    fn gated_inspects_the_committed_fixtures() {
        let Some(helper) = helper() else { return };
        let fixtures = repo_root().join("tests/fixtures");
        let plain = fixtures.join("money_test.mny");
        let facts = helper.inspect(&plain, None).expect("inspect plain");
        assert_eq!(facts.table_count, 18, "the fixture carries 18 tables");
        assert_eq!(facts.row_count, 51);
        assert!(!facts.password_needed);
        // The helper's vocabulary is uppercase (MnyHelper.family()).
        assert_eq!(facts.format_family, "JET4");

        let pw = fixtures.join("money_test_pw.mny");
        // Wrong password (the helper compares case-insensitively):
        assert!(matches!(
            helper.inspect(&pw, Some("nope")),
            Err(Error::WrongPassword(_))
        ));
        // The right one:
        let facts = helper.inspect(&pw, Some("money-test")).expect("inspect pw");
        assert!(facts.password_needed);
        assert_eq!(facts.table_count, 18);
    }

    #[test]
    fn gated_exports_the_protected_fixture() {
        let Some(helper) = helper() else { return };
        let out = std::env::temp_dir().join(format!("xmoney-import-export-{}", std::process::id()));
        std::fs::create_dir_all(&out).expect("mkdir");
        let facts = helper
            .export(
                &repo_root().join("tests/fixtures/money_test_pw.mny"),
                &out,
                Some("money-test"),
            )
            .expect("export");
        assert_eq!(facts.tables.len(), 18);
        assert_eq!(facts.rows, 51);
        // The golden contract: schema.json + one JSONL per table.
        assert!(out.join("schema.json").exists());
        assert!(out.join("TRN.jsonl").exists());
        let _ = std::fs::remove_dir_all(&out);
    }

    #[test]
    fn rejects_garbage_before_spawning_java() {
        // The probe runs first: even with no jar/java at all, a garbage
        // file fails with the Rust error, never a JVM start.
        let garbage = std::env::temp_dir().join(format!("xmoney-import-g-{}.mny", std::process::id()));
        std::fs::write(&garbage, vec![0xff; 64]).expect("write");
        let helper = MnyHelper::new(HelperConfig::with_paths(
            "definitely-not-java",
            "/nonexistent.jar",
            "/nonexistent",
        ));
        assert!(matches!(
            helper.inspect(&garbage, None),
            Err(Error::CorruptFile(_))
        ));
        std::fs::remove_file(&garbage).ok();
    }
}