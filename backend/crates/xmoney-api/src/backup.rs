//! Backup & restore of the XMoney-owned database (Task 014 — ADR-025).
//!
//! The owned database (`XMONEY_OWN_DB_PATH`, a named volume in the
//! compose stack) is the only writable state: the Money source export
//! stays immutable. This module snapshots it into timestamped files
//! (`xmoney-YYYYMMDD-HHMMSS.sqlite`) inside the backup directory
//! (`XMONEY_BACKUP_DIR`, default `/backups` — a second named volume),
//! keeps the newest `XMONEY_BACKUP_KEEP` of them (default 10, pruned on
//! every backup) and restores any of them in place.
//!
//! The copy itself is rusqlite's online backup API, exposed by
//! [`OwnedDatabase::backup_to`] / [`OwnedDatabase::restore_from`]; this
//! module only owns naming, retention and validation. Names are the only
//! path segment the API accepts (no traversal): anything outside the
//! `xmoney-<8 digits>-<6 digits>.sqlite` pattern is a 400.

use std::path::PathBuf;

use serde::Serialize;
use utoipa::ToSchema;
use xmoney_core::{Error, Result};
use xmoney_persistence::OwnedDatabase;

/// Retention used when `XMONEY_BACKUP_KEEP` is unset or not a positive
/// integer: the newest `DEFAULT_KEEP` backups survive.
pub const DEFAULT_KEEP: usize = 10;

/// Where backups live and how many are kept.
#[derive(Clone, Debug)]
pub struct BackupConfig {
    /// Directory holding the backup files (created on demand).
    pub dir: PathBuf,
    /// Number of backups to keep; older ones are pruned after each
    /// successful backup.
    pub keep: usize,
}

impl BackupConfig {
    /// Builds the config from the environment: `XMONEY_BACKUP_DIR`
    /// (default `/backups`) and `XMONEY_BACKUP_KEEP` (default
    /// [`DEFAULT_KEEP`]; blank, unparsable or zero values fall back to
    /// the default).
    pub fn from_env() -> Self {
        let dir = std::env::var("XMONEY_BACKUP_DIR")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/backups"));
        let keep = std::env::var("XMONEY_BACKUP_KEEP")
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .filter(|k| *k > 0)
            .unwrap_or(DEFAULT_KEEP);
        Self { dir, keep }
    }
}

/// One backup file as exposed by the API.
#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct BackupInfo {
    /// File name — also the API's restore identifier
    /// (`xmoney-YYYYMMDD-HHMMSS.sqlite`).
    pub name: String,
    /// Size of the backup file in bytes.
    pub size_bytes: u64,
    /// Timestamp decoded from the file name, RFC 3339 in UTC
    /// (`2026-12-26T17:05:00Z`).
    pub created_at: String,
}

/// `true` when `name` is exactly `xmoney-` + 8 digits + `-` + 6 digits
/// + `.sqlite` — the canonical backup name, and the only shape the
/// restore endpoint accepts (no path separators, no traversal).
fn is_backup_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("xmoney-") else {
        return false;
    };
    // `strip_suffix`, not `split_once`: split_once yields the part
    // *after* the delimiter (empty here), never the delimiter itself.
    let Some(stamp) = rest.strip_suffix(".sqlite") else {
        return false;
    };
    let Some((date, time)) = stamp.split_once('-') else {
        return false;
    };
    date.len() == 8 && time.len() == 6 && date.bytes().all(|b| b.is_ascii_digit())
        && time.bytes().all(|b| b.is_ascii_digit())
}

/// Decodes `xmoney-YYYYMMDD-HHMMSS.sqlite` into `YYYY-MM-DDTHHMMSSZ`.
fn created_at_of(name: &str) -> String {
    let stamp = name
        .strip_prefix("xmoney-")
        .and_then(|r| r.strip_suffix(".sqlite"))
        .unwrap_or("");
    let (date, time) = stamp.split_once('-').unwrap_or(("", ""));
    format!(
        "{}-{}-{}T{}:{}:{}Z",
        &date[0..4],
        &date[4..6],
        &date[6..8],
        &time[0..2],
        &time[2..4],
        &time[4..6]
    )
}

/// Builds a [`BackupInfo`] for an existing backup file.
fn info_of(path: &std::path::Path, name: &str) -> Result<BackupInfo> {
    let size_bytes = std::fs::metadata(path)
        .map_err(|e| Error::Database(format!("cannot stat {}: {e}", path.display())))?
        .len();
    Ok(BackupInfo {
        name: name.to_string(),
        size_bytes,
        created_at: created_at_of(name),
    })
}

/// Every valid backup name in `config.dir`, newest first. A missing
/// directory yields an empty list (first run before any backup), not an
/// error.
pub fn list_backups(config: &BackupConfig) -> Result<Vec<BackupInfo>> {
    let entries = match std::fs::read_dir(&config.dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => {
            return Err(Error::Database(format!(
                "cannot read {}: {e}",
                config.dir.display()
            )));
        }
    };
    let mut infos: Vec<BackupInfo> = Vec::new();
    for entry in entries {
        let entry =
            entry.map_err(|e| Error::Database(format!("cannot scan backups: {e}")))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_backup_name(&name) {
            continue;
        }
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        infos.push(info_of(&path, &name)?);
    }
    // Names are fixed-width timestamps: lexicographic order IS
    // chronological order.
    infos.sort_by(|a, b| b.name.cmp(&a.name));
    Ok(infos)
}

/// Deletes the oldest backups beyond `config.keep` (newest survive).
/// Runs after every successful backup, so the directory can never grow
/// unbounded.
fn prune(config: &BackupConfig) -> Result<()> {
    let infos = list_backups(config)?;
    for stale in infos.iter().skip(config.keep) {
        std::fs::remove_file(config.dir.join(&stale.name)).map_err(|e| {
            Error::Database(format!(
                "cannot prune {}: {e}",
                stale.name
            ))
        })?;
    }
    Ok(())
}

/// Runs a backup: creates `config.dir` when missing, copies the owned
/// database into `xmoney-<UTC stamp>.sqlite` and prunes the excess. The
/// timestamp comes from SQLite's own clock (`strftime('now')`, UTC), so
/// it can never disagree with the database's notion of time.
pub fn create_backup(owned: &OwnedDatabase, config: &BackupConfig) -> Result<BackupInfo> {
    std::fs::create_dir_all(&config.dir).map_err(|e| {
        Error::Database(format!(
            "cannot create {}: {e}",
            config.dir.display()
        ))
    })?;
    let conn = owned.connect()?;
    let stamp: String = conn
        .query_row("SELECT strftime('%Y%m%d-%H%M%S', 'now')", [], |r| r.get(0))
        .map_err(|e| Error::Database(format!("backup stamp failed: {e}")))?;
    drop(conn);
    let name = format!("xmoney-{stamp}.sqlite");
    let dest = config.dir.join(&name);
    owned.backup_to(&dest)?;
    prune(config)?;
    info_of(&dest, &name)
}

/// Restores the owned database from the named backup, replacing its
/// contents in place. Invalid name → 400 (`invalid_parameter`); unknown
/// name → 404 (`not_found`). Returns the restored backup's info.
pub fn restore_backup(
    owned: &OwnedDatabase,
    config: &BackupConfig,
    name: &str,
) -> Result<BackupInfo> {
    if !is_backup_name(name) {
        return Err(Error::InvalidParameter(format!(
            "backup name must look like xmoney-YYYYMMDD-HHMMSS.sqlite, got {name:?}"
        )));
    }
    let src = config.dir.join(name);
    if !src.is_file() {
        return Err(Error::NotFound(format!("no backup {name}")));
    }
    owned.restore_from(&src)?;
    info_of(&src, name)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_pattern_is_strict() {
        assert!(is_backup_name("xmoney-20260101-000001.sqlite"));
        assert!(!is_backup_name("nope.sqlite"));
        assert!(!is_backup_name("xmoney-20260101-00001.sqlite"));
        assert!(!is_backup_name("xmoney-20260101-000001.SQLITE"));
        assert!(!is_backup_name("../xmoney-20260101-000001.sqlite"));
    }

    #[test]
    fn list_finds_written_files() {
        let dir = std::env::temp_dir().join("xmoney-api-backup-unit");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("xmoney-20260101-000001.sqlite"), b"x").unwrap();
        std::fs::write(dir.join("stray.txt"), b"x").unwrap();
        let config = BackupConfig {
            dir,
            keep: DEFAULT_KEEP,
        };
        let infos = list_backups(&config).unwrap();
        assert_eq!(infos.len(), 1);
        assert_eq!(infos[0].name, "xmoney-20260101-000001.sqlite");
        assert_eq!(infos[0].created_at, "2026-01-01T00:00:01Z");
        let _ = std::fs::remove_dir_all(&config.dir);
    }

    #[test]
    fn missing_dir_is_empty_not_error() {
        let config = BackupConfig {
            dir: std::env::temp_dir().join("xmoney-api-backup-missing"),
            keep: DEFAULT_KEEP,
        };
        let _ = std::fs::remove_dir_all(&config.dir);
        assert!(list_backups(&config).unwrap().is_empty());
    }
}
