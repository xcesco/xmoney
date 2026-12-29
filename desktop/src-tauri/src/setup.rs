//! Desktop data layout and [`AppState`] bootstrap (issue #2, item 4).
//!
//! Every writable path lives in the **per-user app-local directory**
//! (Tauri's `app_data_dir` — `%APPDATA%\it.xmoney` on Windows,
//! `~/.local/share/it.xmoney` on Linux): the owned database, the
//! generated Money source, the import staging root and the backups.
//! The installer folder is **never written to**, and the app-data
//! directory survives uninstall (NSIS removes the program folder, not
//! `%APPDATA%`) — data is preserved across upgrades.
//!
//! The Java helper transport resolves the same way the backend image
//! does, with one desktop twist: when the resource directory carries
//! the bundled `mny-helper.jar` + libraries + JRE (the Windows CI
//! stages them), those win; otherwise `java` from `PATH` is used and
//! the import answers `helper_failed` until a JRE appears.
//!
//! The layout functions are pure so the tests can pin them without a
//! Tauri runtime.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use xmoney_application::backup::BackupConfig;
use xmoney_application::import::{ImportConfig, ImportJobs};
use xmoney_application::quotes::{QuoteConfig, QuoteRefreshService};
use xmoney_application::state::{AppState, SourceSlot};
use xmoney_core::market_data::MarketDataProvider;
use xmoney_import::helper::HelperConfig;
use xmoney_marketdata::{frankfurter::FrankfurterAdapter, milano_finanza::MilanFinanzaAdapter};
use xmoney_persistence::{OwnedDatabase, SqliteDatabase};

/// The default backup retention (matches the backend image's
/// `XMONEY_BACKUP_KEEP` default — ADR-025).
const BACKUP_KEEP: usize = 10;

/// The default upload budget bytes (matches `ImportConfig::from_env`'s
/// `DEFAULT_UPLOAD_MB = 64`).
const DEFAULT_UPLOAD_BYTES: usize = 64 * 1024 * 1024;

/// The four writable locations under the app-data directory.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DataPaths {
    /// The app-data directory itself.
    pub app_data: PathBuf,
    /// `<app_data>/xmoney.sqlite` — the owned database (migrated at open).
    pub owned_db: PathBuf,
    /// `<app_data>/source/money.sqlite` — the generated Money source
    /// (present only after a confirmed import; the empty first run has
    /// none).
    pub source_db: PathBuf,
    /// `<app_data>/imports` — per-job private staging root.
    pub staging_dir: PathBuf,
    /// `<app_data>/backups` — timestamped owned-database backups.
    pub backup_dir: PathBuf,
}

impl DataPaths {
    /// Resolves the layout under `app_data` (pure — no I/O).
    pub fn resolve(app_data: &Path) -> Self {
        Self {
            app_data: app_data.to_path_buf(),
            owned_db: app_data.join("xmoney.sqlite"),
            source_db: app_data.join("source").join("money.sqlite"),
            staging_dir: app_data.join("imports"),
            backup_dir: app_data.join("backups"),
        }
    }
}

/// Where the Java helper transport lives at runtime.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HelperLocations {
    /// The `java` binary (an absolute path when the JRE is bundled).
    pub java_bin: String,
    /// `mny-helper.jar`.
    pub helper_jar: PathBuf,
    /// The directory of the Jackcess + BC libraries.
    pub lib_dir: PathBuf,
}

impl HelperLocations {
    /// Resolves the helper transport from the Tauri resource directory:
    /// the bundled jar/libraries/JRE when present, the backend image's
    /// defaults (PATH `java`) otherwise. `resource_dir` is `None` when
    /// the host cannot resolve it (dev runs).
    pub fn resolve(resource_dir: Option<&Path>) -> Self {
        match resource_dir {
            Some(res) if res.join("mny-helper.jar").is_file() => {
                let bundled_java = res.join(if cfg!(windows) {
                    Path::new("jre/bin/java.exe")
                } else {
                    Path::new("jre/bin/java")
                });
                Self {
                    java_bin: if bundled_java.is_file() {
                        bundled_java.to_string_lossy().into_owned()
                    } else {
                        "java".to_string()
                    },
                    helper_jar: res.join("mny-helper.jar"),
                    lib_dir: res.to_path_buf(),
                }
            }
            _ => Self {
                java_bin: "java".to_string(),
                helper_jar: PathBuf::from("/opt/xmoney/mny-helper.jar"),
                lib_dir: PathBuf::from("/opt/xmoney/lib"),
            },
        }
    }
}

/// Builds the application state for a desktop session: creates the
/// data directories, opens (and migrates) the owned database, resolves
/// the optional Money source exactly like `xmoney-api`'s `main.rs`
/// (the generated source wins; absent = the empty first run) and
/// sweeps stale staging directories.
///
/// `resource_dir` is `None` outside a bundled host.
pub fn bootstrap(app_data: &Path, resource_dir: Option<&Path>) -> anyhow::Result<AppState> {
    let paths = DataPaths::resolve(app_data);
    std::fs::create_dir_all(&paths.app_data)
        .map_err(|e| anyhow::anyhow!("cannot create {}: {e}", paths.app_data.display()))?;

    // The empty first run: no source until a confirmed import
    // publishes one. A *present but unreadable* source stays a visible
    // failure (the same policy as the backend's main.rs).
    let source = if paths.source_db.is_file() {
        Some(
            SqliteDatabase::new(&paths.source_db)
                .map_err(|e| anyhow::anyhow!("cannot open source: {e}"))?,
        )
    } else {
        None
    };

    let owned = OwnedDatabase::open(&paths.owned_db)
        .map_err(|e| anyhow::anyhow!("cannot open owned database: {e}"))?;

    let helper = HelperLocations::resolve(resource_dir);
    let import = ImportConfig {
        staging_dir: paths.staging_dir.clone(),
        helper: HelperConfig {
            java_bin: helper.java_bin,
            helper_jar: helper.helper_jar,
            lib_dir: helper.lib_dir,
        },
        max_upload_bytes: DEFAULT_UPLOAD_BYTES,
        generated_db_path: paths.source_db.clone(),
    };
    let backup = BackupConfig {
        dir: paths.backup_dir.clone(),
        keep: BACKUP_KEEP,
    };
    let jobs = ImportJobs::new();

    // Crash leftovers and abandoned previews are swept before serving
    // (the 24 h TTL — issue #1).
    let swept = xmoney_application::import::sweep_staging(&import, &jobs, {
        xmoney_application::import::STAGING_TTL_SECS
    });
    if swept > 0 {
        eprintln!("xmoney-desktop: swept {swept} stale staging directories");
    }

    // Issue #7 / ADR-031: the same provider wiring the web edition
    // uses (Milano Finanza quotes, Frankfurter FX). The desktop host
    // honours the same XMONEY_QUOTE_*_SECS windows when they are set
    // in the environment; the defaults otherwise.
    let quote_provider: Arc<dyn MarketDataProvider> = Arc::new(MilanFinanzaAdapter::new());
    let fx_provider: Arc<dyn MarketDataProvider> = Arc::new(FrankfurterAdapter::new());
    let quotes = QuoteRefreshService::new(
        owned.clone(),
        Some(quote_provider),
        Some(fx_provider),
        QuoteConfig::from_env(),
    );

    Ok(AppState {
        source: SourceSlot::from_optional(source),
        owned,
        // The desktop edition runs under the local OS user: no
        // password gate (the frontend answers `enabled: false`).
        auth: None,
        backup,
        import,
        jobs,
        quotes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use xmoney_core::OwnedAccess;

    #[test]
    fn data_paths_are_all_under_app_data() {
        let paths = DataPaths::resolve(Path::new("/tmp/xmoney-appdata"));
        assert_eq!(paths.owned_db, Path::new("/tmp/xmoney-appdata/xmoney.sqlite"));
        assert_eq!(
            paths.source_db,
            Path::new("/tmp/xmoney-appdata/source/money.sqlite")
        );
        assert_eq!(paths.staging_dir, Path::new("/tmp/xmoney-appdata/imports"));
        assert_eq!(paths.backup_dir, Path::new("/tmp/xmoney-appdata/backups"));
    }

    #[test]
    fn unicode_paths_survive_the_layout() {
        let paths = DataPaths::resolve(Path::new("/tmp/ünïcødé ßéà"));
        assert!(paths.owned_db.to_string_lossy().contains("ünïcødé"));
    }

    #[test]
    fn helper_falls_back_to_path_java_without_resources() {
        let helper = HelperLocations::resolve(None);
        assert_eq!(helper.java_bin, "java");
        let helper = HelperLocations::resolve(Some(Path::new("/nonexistent")));
        assert_eq!(helper.java_bin, "java");
        assert_eq!(helper.helper_jar, Path::new("/opt/xmoney/mny-helper.jar"));
    }

    #[test]
    fn helper_uses_the_bundled_jar_and_jre_when_present() {
        let dir = std::env::temp_dir().join("xmoney-desktop-helper-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("jre/bin")).unwrap();
        std::fs::write(dir.join("mny-helper.jar"), b"jar").unwrap();
        // The binary name differs per platform (java.exe on Windows) —
        // stage the one `resolve` looks for, or the Windows run falls
        // back to PATH `java` (the GH runner caught exactly that).
        let java = dir.join("jre/bin").join(if cfg!(windows) { "java.exe" } else { "java" });
        std::fs::write(&java, b"fake").unwrap();
        let helper = HelperLocations::resolve(Some(&dir));
        assert_eq!(helper.helper_jar, dir.join("mny-helper.jar"));
        assert_eq!(helper.lib_dir, dir);
        assert_eq!(Path::new(&helper.java_bin), java);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bootstrap_opens_an_empty_migrated_database() {
        let dir = std::env::temp_dir().join(format!(
            "xmoney-desktop-bootstrap-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&dir);

        let state = bootstrap(&dir, None).expect("bootstrap");
        // The empty first run: no source, an empty owned database.
        assert!(state.source.database().is_none());
        assert!(state.source.service().is_none());
        assert!(state.source.domain().is_none());
        let accounts = state.owned.accounts().expect("accounts");
        assert!(accounts.is_empty());
        let info = state.owned.info().expect("info");
        assert_eq!(info.schema_version, 11);
        // The directories exist (backups/staging are created on demand
        // by their services; the app-data dir itself is not).
        assert!(paths_owned_created(&dir));

        // A second bootstrap over the same directory: migrations are
        // a no-op and the data survives (the upgrade story).
        let state2 = bootstrap(&dir, None).expect("re-bootstrap");
        assert_eq!(state2.owned.info().unwrap().schema_version, 11);
        assert!(state2.owned.accounts().unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    fn paths_owned_created(dir: &Path) -> bool {
        dir.join("xmoney.sqlite").is_file()
    }
}