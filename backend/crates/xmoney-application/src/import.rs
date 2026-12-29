//! The Money import service (issue #1): the job lifecycle over an
//! uploaded `.mny` file.
//!
//! One upload becomes one **job**: the bytes land in a private staging
//! directory (`XMONEY_IMPORT_DIR`, default `/imports` — a named volume,
//! never the read-only source mount), the native Money reader inspects
//! and exports them ([`xmoney_import::native`] — ADR-033) and
//! [`xmoney_import::source_builder`] builds the per-job source SQLite.
//! The preview (format, counts, balances-by-currency, skipped,
//! warnings, conflicts) is computed **before** the user confirms; the
//! confirm step then
//!
//! 1. claims the next lineage index and runs the namespaced ETL
//!    ([`xmoney_persistence::run_etl_with_offset`], ADR-027),
//! 2. records the lineage row (fingerprint, counts, SQLite clock),
//! 3. publishes the built source as the application's Money source —
//!    an atomic copy into `XMONEY_GENERATED_DB_PATH` plus a
//!    [`SourceSlot`](crate::state::SourceSlot) swap — and
//! 4. deletes the export dump (the biggest piece; the `.mny` and the
//!    per-job source stay for provenance).
//!
//! Job IDs are opaque (`job-<hash>-<n>`): the only path segment the API
//! accepts is the job id, and it is resolved through the in-memory
//! store before it ever touches the filesystem — no arbitrary server
//! path is exposed. The store dies with the process (a crash leaves the
//! staging directories behind); [`sweep_staging`] reclaims them by TTL
//! at startup and before every preview.
//!
//! The password travels with the preview call only (a multipart field —
//! never argv, never the environment, never logged, never on disk): the
//! reader verifies it when the file opens, and the confirm step
//! needs no password at all.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use sha2::{Digest, Sha256};
use utoipa::ToSchema;
use xmoney_core::owned::ImportLineage;
use xmoney_core::EtlReport;
use xmoney_core::{Error, Result};
use xmoney_import::helper::HelperConfig;
use xmoney_import::native;
use xmoney_import::source_builder;
use xmoney_import::{format, sha256_file};
use xmoney_persistence::{OwnedDatabase, SqliteDatabase};

use crate::state::SourceSlot;

/// Staging retention: a job directory older than this is swept (crash
/// leftovers, abandoned previews). A confirmed job keeps its `.mny` +
/// source for provenance until the same TTL reclaims it — the durable
/// records are the lineage row and the published source.
pub const STAGING_TTL_SECS: i64 = 24 * 3600;

/// Time budgets: the handlers wrap the blocking pipeline in them (a
/// 15 MB `.mny` export + build + ETL fits comfortably; the budget only
/// bounds the pathological case).
pub const PREVIEW_TIMEOUT_SECS: u64 = 300;
pub const CONFIRM_TIMEOUT_SECS: u64 = 600;

/// Default upload budget (megabytes) when `XMONEY_IMPORT_MAX_UPLOAD_MB`
/// is unset or invalid. The reference file (`papa.mny`) is 15 MB.
const DEFAULT_UPLOAD_MB: usize = 64;

/// Where the staging directories live, how big an upload may be and
/// where a confirmed import publishes its source. The `helper` field
/// is vestigial since the native reader (ADR-033) — retirement drops
/// it.
#[derive(Clone, Debug)]
pub struct ImportConfig {
    /// Per-job private staging root (created on demand).
    pub staging_dir: PathBuf,
    /// The Java helper transport (java binary, jar, library
    /// directory). **Vestigial since ADR-033**: the native reader
    /// ([`xmoney_import::native`]) ignores it; retirement deletes the
    /// field.
    pub helper: HelperConfig,
    /// Maximum accepted `.mny` size in bytes.
    pub max_upload_bytes: usize,
    /// Where a confirmed import publishes its source database.
    pub generated_db_path: PathBuf,
}

impl ImportConfig {
    /// Builds the config from the environment, with the image defaults:
    /// `XMONEY_IMPORT_DIR` (default `/imports`),
    /// `XMONEY_IMPORT_MAX_UPLOAD_MB` (default [`DEFAULT_UPLOAD_MB`])
    /// and `XMONEY_GENERATED_DB_PATH` (default `/source/money.sqlite` —
    /// the same path `main.rs` resolves the source from, so a published
    /// import survives a restart).
    pub fn from_env() -> Self {
        let staging_dir = std::env::var("XMONEY_IMPORT_DIR")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/imports"));
        let max_upload_bytes = std::env::var("XMONEY_IMPORT_MAX_UPLOAD_MB")
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .filter(|mb| *mb > 0)
            .unwrap_or(DEFAULT_UPLOAD_MB)
            * 1024 * 1024;
        let generated_db_path = std::env::var("XMONEY_GENERATED_DB_PATH")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/source/money.sqlite"));
        Self {
            staging_dir,
            helper: HelperConfig::from_env(),
            max_upload_bytes,
            generated_db_path,
        }
    }

    /// The private staging directory of a job.
    pub fn job_dir(&self, job_id: &str) -> PathBuf {
        self.staging_dir.join(job_id)
    }
}

/// The lifecycle state of an import job.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ImportJobStatus {
    /// Staged and previewed; awaiting confirm or cancel.
    Previewed,
    /// Confirmed: ETL ran in tolerance, lineage recorded, source
    /// published.
    Imported,
    /// Cancelled by the user (staging removed).
    Cancelled,
    /// Failed (the reconciliation left the run out of tolerance, or an
    /// error during confirm).
    Failed,
}

impl std::fmt::Display for ImportJobStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let word = match self {
            ImportJobStatus::Previewed => "previewed",
            ImportJobStatus::Imported => "imported",
            ImportJobStatus::Cancelled => "cancelled",
            ImportJobStatus::Failed => "failed",
        };
        f.write_str(word)
    }
}

/// The header facts of the uploaded file (the pure-Rust probe plus the
/// reader's `inspect` verdict).
#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct ImportFormatInfo {
    /// The engine string from the header (e.g. `Standard Jet DB`).
    pub engine: String,
    /// The raw format version byte.
    pub version: u8,
    /// The classified family (`jet4`, `msisam`, …).
    pub family: String,
    /// The page size the engine expects.
    pub page_size: u32,
    /// Whether the file stores a password.
    pub password_protected: bool,
    /// The format string Jackcess reports (e.g. `V2000`).
    pub format: String,
    /// The format family Jackcess reports (`Jet4`, `MSISAM`, …).
    pub format_family: String,
    /// The Money product, when the file carries it.
    pub product: Option<String>,
}

/// One table's row count from the reader's `inspect`.
#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct ImportTableCount {
    /// Table name.
    pub name: String,
    /// Rows iterated (the authoritative count).
    pub rows: i64,
    /// Whether the table is a system table (`MSys*`).
    pub system: bool,
}

/// One currency's transaction total in the uploaded file.
#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct ImportBalance {
    /// The ISO currency code, or `None` for transactions without a
    /// currency.
    pub currency: Option<String>,
    /// The summed transaction amount (Money's sign convention).
    pub total: f64,
    /// The number of transactions.
    pub transactions: i64,
}

/// A replay conflict: the same bytes were imported before (the lineage
/// fingerprint matches).
#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct ImportConflict {
    /// The lineage index of the earlier import.
    pub lineage_index: i64,
    /// Its free-form label.
    pub tag: String,
    /// Its file name, when known.
    pub filename: Option<String>,
    /// Its recording timestamp (`YYYY-MM-DD HH:MM:SS` UTC).
    pub imported_at: String,
}

/// The pre-confirmation preview: everything the user sees before the
/// owned database is touched.
#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct ImportPreview {
    /// The opaque job id — confirm or cancel with it.
    pub job_id: String,
    /// SHA-256 of the uploaded bytes (the replay fingerprint).
    pub fingerprint: String,
    /// The uploaded file name, when the client sent one.
    pub filename: Option<String>,
    /// Size of the uploaded file in bytes.
    pub bytes: u64,
    /// The format verdict.
    pub format: ImportFormatInfo,
    /// Per-table row counts.
    pub tables: Vec<ImportTableCount>,
    /// Number of tables.
    pub table_count: i64,
    /// Total row count.
    pub row_count: i64,
    /// Transaction totals grouped by currency.
    pub balances: Vec<ImportBalance>,
    /// Diagnostics that do not lose content (PK demotions, index/view
    /// problems, reader warnings).
    pub warnings: Vec<String>,
    /// Content that did not make it into the per-job source (row-count
    /// mismatches, absent tables).
    pub skipped: Vec<String>,
    /// The earlier import of the identical bytes, when present.
    pub conflict: Option<ImportConflict>,
}

/// The confirm verdict.
#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct ConfirmOutput {
    /// The job that was confirmed.
    pub job_id: String,
    /// The claimed lineage index, when the run was recorded.
    pub lineage_index: Option<i64>,
    /// Whether the built source became the application's Money source.
    pub promoted: bool,
    /// Where it was published (`XMONEY_GENERATED_DB_PATH`).
    pub promoted_to: Option<String>,
    /// The full ETL report (the UI shows the reconciliation checks).
    pub etl: EtlReport,
}

/// One job's public view (the status endpoint).
#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct JobView {
    /// The opaque job id.
    pub id: String,
    /// The lifecycle state.
    pub status: ImportJobStatus,
    /// Creation time (Unix seconds).
    pub created_unix: i64,
    /// The failure reason, when the job failed.
    pub error: Option<String>,
    /// The preview, while it exists.
    pub preview: Option<ImportPreview>,
}

/// The in-memory job record (the staging paths are the durable part).
#[derive(Clone, Debug)]
struct JobRecord {
    id: String,
    created_unix: i64,
    status: ImportJobStatus,
    preview: Option<ImportPreview>,
    /// The staged original (kept for provenance; the API resolves the
    /// job through the store, never through this path).
    #[allow(dead_code)]
    mny_path: PathBuf,
    export_dir: PathBuf,
    source_path: PathBuf,
    error: Option<String>,
}

/// The job store: an id → record map behind a mutex. Crash-survival is
/// the filesystem's job (the staging directories + the TTL sweep); the
/// map itself is ephemeral by design.
#[derive(Clone)]
pub struct ImportJobs {
    inner: Arc<Mutex<HashMap<String, JobRecord>>>,
}

impl ImportJobs {
    /// An empty store.
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn guard(&self) -> std::sync::MutexGuard<'_, HashMap<String, JobRecord>> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn get(&self, id: &str) -> Result<JobRecord> {
        self.guard()
            .get(id)
            .cloned()
            .ok_or_else(|| Error::NotFound(format!("no import job {id}")))
    }

    fn register(&self, rec: JobRecord) {
        self.guard().insert(rec.id.clone(), rec);
    }

    fn set_status(&self, id: &str, status: ImportJobStatus, error: Option<String>) {
        if let Some(rec) = self.guard().get_mut(id) {
            rec.status = status;
            rec.error = error;
        }
    }

    fn forget(&self, id: &str) {
        self.guard().remove(id);
    }
}

impl Default for ImportJobs {
    fn default() -> Self {
        Self::new()
    }
}

/// An opaque job id: `job-<sha256(nanos, counter, pid)[..6]>-<n>`.
/// Unique across processes and restarts; the only path segment the API
/// ever accepts (resolved through the store, never joined blindly).
fn new_job_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut h = Sha256::new();
    h.update(nanos.to_le_bytes());
    h.update(n.to_le_bytes());
    h.update((std::process::id() as u64).to_le_bytes());
    let digest = h.finalize();
    format!("job-{}-{}", hex::encode(&digest[..6]), n)
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Splits the builder's diagnostic issues into **warnings** (structure:
/// PK demotions, index/view problems) and **skipped** (content that did
/// not make it into the source: row-count mismatches, absent tables).
/// The issue strings are this crate's own vocabulary (source_builder),
/// so the substring match is the contract.
fn split_issues(issues: &[String]) -> (Vec<String>, Vec<String>) {
    let mut warnings = Vec::new();
    let mut skipped = Vec::new();
    for issue in issues {
        if issue.contains("rows exported") || issue.contains("absent") {
            skipped.push(issue.clone());
        } else {
            warnings.push(issue.clone());
        }
    }
    (warnings, skipped)
}

/// Transaction totals grouped by currency, computed from the freshly
/// built per-job source. A file without `TRN`/`CRNC` simply has no
/// balances (the ETL copes with either).
fn currency_balances(source_path: &Path) -> Result<Vec<ImportBalance>> {
    let conn = SqliteDatabase::connect(source_path)?;
    let present: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master \
             WHERE type = 'table' AND name IN ('TRN', 'CRNC')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| Error::Database(format!("balance probe failed: {e}")))?;
    if present < 2 {
        return Ok(Vec::new());
    }
    let mut stmt = conn
        .prepare(
            "SELECT c.szIsoCode AS code, \
                    ROUND(COALESCE(SUM(t.amt), 0), 2) AS total, \
                    COUNT(t.htrn) AS n \
             FROM TRN t \
             LEFT JOIN CRNC c ON c.hcrnc = t.lHcrncUser \
             GROUP BY c.szIsoCode \
             ORDER BY c.szIsoCode",
        )
        .map_err(|e| Error::Database(format!("balances: {e}")))?;
    let rows = stmt
        .query_map([], |r| {
            let code: Option<String> = r.get(0)?;
            let total: f64 = r.get(1)?;
            let n: i64 = r.get(2)?;
            Ok(ImportBalance {
                currency: code
                    .map(|c| c.trim().to_string())
                    .filter(|c| !c.is_empty()),
                total,
                transactions: n,
            })
        })
        .map_err(|e| Error::Database(format!("balances: {e}")))?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|e| Error::Database(format!("balances: {e}")))
}

/// Stages the upload, runs the helper and builds the per-job source,
/// then assembles the preview. On any failure the job directory is
/// removed and the error propagates (a wrong password leaves nothing
/// behind).
pub fn preview_upload(
    cfg: &ImportConfig,
    jobs: &ImportJobs,
    owned: &OwnedDatabase,
    filename: Option<String>,
    bytes: Vec<u8>,
    password: Option<String>,
) -> Result<ImportPreview> {
    sweep_staging(cfg, jobs, STAGING_TTL_SECS);
    let id = new_job_id();
    let dir = cfg.job_dir(&id);
    let mny = dir.join("money.mny");
    let export_dir = dir.join("export");
    let source_path = dir.join("source.sqlite");
    std::fs::create_dir_all(&dir)
        .map_err(|e| Error::Database(format!("cannot create {}: {e}", dir.display())))?;
    let outcome = (|| -> Result<ImportPreview> {
        std::fs::write(&mny, &bytes)
            .map_err(|e| Error::Database(format!("cannot stage {}: {e}", mny.display())))?;
        let fingerprint = sha256_file(&mny)?;
        // The pure-Rust probe first: a garbage upload never reaches
        // the reader.
        let header = format::probe(&mny)?;
        // The native reader (ADR-033): the password ladder runs at
        // open, and `inspect`/`export` reproduce the Java helper's
        // facts byte-for-byte (pinned by the parity gate in
        // `xmoney-import`).
        let db = native::open_mny(&mny, password.as_deref())?;
        let facts = db.inspect()?;
        let export = db.export(&export_dir)?;
        let built = source_builder::build(&export_dir, &source_path)?;
        let balances = currency_balances(&source_path)?;
        let conflict = owned
            .lineage_by_fingerprint(&fingerprint)?
            .map(|lineage| ImportConflict {
                lineage_index: lineage.lineage_index,
                tag: lineage.tag,
                filename: lineage.filename,
                imported_at: lineage.imported_at,
            });
        let (mut warnings, skipped) = split_issues(&built.issues);
        warnings.extend(facts.warnings);
        warnings.extend(export.warnings);
        Ok(ImportPreview {
            job_id: id.clone(),
            fingerprint,
            filename,
            bytes: facts.bytes,
            format: ImportFormatInfo {
                engine: header.engine,
                version: header.version,
                family: header.family.as_str().to_string(),
                page_size: header.page_size,
                password_protected: header.encrypted,
                format: facts.format,
                format_family: facts.format_family,
                product: facts.product,
            },
            tables: facts
                .tables
                .iter()
                .map(|t| ImportTableCount {
                    name: t.name.clone(),
                    rows: t.rows,
                    system: t.system,
                })
                .collect(),
            table_count: facts.table_count,
            row_count: facts.row_count,
            balances,
            warnings,
            skipped,
            conflict,
        })
    })();
    match outcome {
        Ok(preview) => {
            jobs.register(JobRecord {
                id: id.clone(),
                created_unix: now_unix(),
                status: ImportJobStatus::Previewed,
                preview: Some(preview.clone()),
                mny_path: mny.clone(),
                export_dir: export_dir.clone(),
                source_path: source_path.clone(),
                error: None,
            });
            Ok(preview)
        }
        Err(e) => {
            // A failed preview leaves nothing behind: the staging
            // directory goes with it (the sweep would eventually, but
            // an explicit cleanup keeps the volume tidy).
            let _ = std::fs::remove_dir_all(&dir);
            Err(e)
        }
    }
}

/// Publishes the job's source database as the application's Money
/// source: an atomic copy into the generated path (same directory:
/// `<generated>.tmp` + rename), stale sidecars dropped, then the
/// [`SourceSlot`] swap.
fn publish_source(cfg: &ImportConfig, source_path: &Path, slot: &SourceSlot) -> Result<()> {
    let dest = &cfg.generated_db_path;
    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| Error::Database(format!("cannot create {}: {e}", parent.display())))?;
        }
    }
    let tmp = dest.with_extension("tmp");
    std::fs::copy(source_path, &tmp)
        .map_err(|e| Error::Database(format!("cannot publish to {}: {e}", dest.display())))?;
    std::fs::rename(&tmp, dest)
        .map_err(|e| Error::Database(format!("cannot rename into place: {e}")))?;
    for suffix in ["-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", dest.display()));
    }
    let db = SqliteDatabase::new(dest)?;
    slot.publish(db);
    Ok(())
}

/// Confirms a previewed job: namespaced ETL → lineage row → publish →
/// export-dump cleanup. A run whose reconciliation leaves the tolerance
/// is **not** recorded and **not** published (the job fails, its
/// staging stays for a retry); the ETL upserts are idempotent, so a
/// retry converges.
pub fn confirm_import(
    cfg: &ImportConfig,
    jobs: &ImportJobs,
    owned: &OwnedDatabase,
    source: &SourceSlot,
    job_id: &str,
) -> Result<ConfirmOutput> {
    let rec = jobs.get(job_id)?;
    match rec.status {
        ImportJobStatus::Previewed => {}
        other => {
            return Err(Error::Conflict(format!(
                "import job {job_id} is {other} — preview it again"
            )));
        }
    }
    let preview = rec
        .preview
        .clone()
        .ok_or_else(|| Error::Database(format!("job {job_id} lost its preview")))?;
    let outcome = (|| -> Result<(EtlReport, Option<ImportLineage>)> {
        let index = owned.next_lineage_index()?;
        let src = SqliteDatabase::new(&rec.source_path)?;
        let report = xmoney_persistence::run_etl_with_offset(&src, owned, index)?;
        if !report.ok {
            return Ok((report, None));
        }
        let counts: BTreeMap<String, i64> = report
            .migrated
            .iter()
            .map(|m| (m.table.clone(), m.rows))
            .collect();
        let tag = preview
            .filename
            .clone()
            .unwrap_or_else(|| "import.mny".to_string());
        let lineage = owned.record_lineage(
            &tag,
            &preview.fingerprint,
            preview.filename.as_deref(),
            &rec.source_path.to_string_lossy(),
            &counts,
        )?;
        publish_source(cfg, &rec.source_path, source)?;
        // The export dump is the biggest piece of the staging: gone
        // after a success (the `.mny` + source stay for provenance).
        let _ = std::fs::remove_dir_all(&rec.export_dir);
        Ok((report, Some(lineage)))
    })();
    match outcome {
        Ok((report, lineage)) => {
            let imported = lineage.is_some();
            jobs.set_status(
                job_id,
                if imported {
                    ImportJobStatus::Imported
                } else {
                    ImportJobStatus::Failed
                },
                if imported {
                    None
                } else {
                    Some("reconciliation out of tolerance".to_string())
                },
            );
            tracing::info!(
                job_id,
                index = ?lineage.as_ref().map(|l| l.lineage_index),
                promoted = imported,
                "money import confirmed"
            );
            Ok(ConfirmOutput {
                job_id: job_id.to_string(),
                lineage_index: lineage.as_ref().map(|l| l.lineage_index),
                promoted: imported,
                promoted_to: imported.then(|| cfg.generated_db_path.display().to_string()),
                etl: report,
            })
        }
        Err(e) => {
            jobs.set_status(job_id, ImportJobStatus::Failed, Some(e.to_string()));
            Err(e)
        }
    }
}

/// Cancels a previewed job and removes its staging directory.
pub fn cancel_job(cfg: &ImportConfig, jobs: &ImportJobs, job_id: &str) -> Result<()> {
    let rec = jobs.get(job_id)?;
    match rec.status {
        ImportJobStatus::Previewed => {}
        other => {
            return Err(Error::Conflict(format!(
                "import job {job_id} is {other} — nothing to cancel"
            )));
        }
    }
    let _ = std::fs::remove_dir_all(cfg.job_dir(job_id));
    jobs.set_status(job_id, ImportJobStatus::Cancelled, None);
    Ok(())
}

/// The public view of one job.
pub fn job_view(jobs: &ImportJobs, job_id: &str) -> Result<JobView> {
    let rec = jobs.get(job_id)?;
    Ok(JobView {
        id: rec.id,
        status: rec.status,
        created_unix: rec.created_unix,
        error: rec.error,
        preview: rec.preview,
    })
}

/// Every recorded import, newest first (the lineage table).
pub fn list_lineages(owned: &OwnedDatabase) -> Result<Vec<ImportLineage>> {
    owned.list_lineages()
}

/// Removes staging directories older than `max_age_secs` and forgets
/// their jobs (crash leftovers, abandoned previews). Returns how many
/// directories were reclaimed. Called at startup and before every
/// preview.
pub fn sweep_staging(cfg: &ImportConfig, jobs: &ImportJobs, max_age_secs: i64) -> usize {
    let now = now_unix();
    let entries = match std::fs::read_dir(&cfg.staging_dir) {
        Ok(entries) => entries,
        Err(_) => return 0,
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Ok(modified) = entry.metadata().and_then(|m| m.modified()) else {
            continue;
        };
        let modified = modified
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(now);
        if now - modified <= max_age_secs {
            continue;
        }
        let _ = std::fs::remove_dir_all(&path);
        if let Some(name) = path.file_name() {
            jobs.forget(&name.to_string_lossy());
        }
        removed += 1;
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn job_ids_are_opaque_and_unique() {
        let a = new_job_id();
        let b = new_job_id();
        assert!(a.starts_with("job-"), "{a}");
        assert_ne!(a, b);
        // The id is a single path segment: no separator inside.
        assert!(!a.contains('/') && !a.contains('\\'), "{a}");
    }

    #[test]
    fn split_issues_separates_content_from_structure() {
        let issues = vec![
            "TRN: 12 != 13 rows exported".to_string(),
            "idx_TRN_hacct: table TRN absent — index skipped".to_string(),
            "ACCT: PK not unique — PK clause dropped".to_string(),
            "v_TRN: no such column".to_string(),
        ];
        let (warnings, skipped) = split_issues(&issues);
        assert_eq!(skipped.len(), 2, "{skipped:?}");
        assert!(skipped[0].contains("rows exported"));
        assert!(skipped[1].contains("absent"));
        assert_eq!(warnings.len(), 2, "{warnings:?}");
        assert!(warnings.iter().any(|w| w.contains("PK not unique")));
        assert!(warnings.iter().any(|w| w.contains("v_TRN")));
    }

    #[test]
    fn status_words_are_stable() {
        assert_eq!(ImportJobStatus::Previewed.to_string(), "previewed");
        assert_eq!(ImportJobStatus::Imported.to_string(), "imported");
        assert_eq!(ImportJobStatus::Cancelled.to_string(), "cancelled");
        assert_eq!(ImportJobStatus::Failed.to_string(), "failed");
    }

    #[test]
    fn config_from_env_reads_the_three_vars() {
        // The vars are process-global; this test is the only reader.
        let root = std::env::temp_dir().join(format!("xmoney-import-cfg-{}", std::process::id()));
        std::env::set_var("XMONEY_IMPORT_DIR", root.join("staging"));
        std::env::set_var("XMONEY_IMPORT_MAX_UPLOAD_MB", "7");
        std::env::set_var("XMONEY_GENERATED_DB_PATH", root.join("money.sqlite"));
        let cfg = ImportConfig::from_env();
        assert_eq!(cfg.staging_dir, root.join("staging"));
        assert_eq!(cfg.max_upload_bytes, 7 * 1024 * 1024);
        assert_eq!(cfg.generated_db_path, root.join("money.sqlite"));
        assert_eq!(cfg.job_dir("job-x").parent().unwrap(), cfg.staging_dir.as_path());
        std::env::remove_var("XMONEY_IMPORT_DIR");
        std::env::remove_var("XMONEY_IMPORT_MAX_UPLOAD_MB");
        std::env::remove_var("XMONEY_GENERATED_DB_PATH");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn sweep_removes_only_stale_directories() {
        let root = std::env::temp_dir().join(format!("xmoney-import-sweep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let cfg = ImportConfig {
            staging_dir: root.clone(),
            helper: HelperConfig::with_paths("java", "/x.jar", "/x"),
            max_upload_bytes: 1024,
            generated_db_path: root.join("money.sqlite"),
        };
        let jobs = ImportJobs::new();
        std::fs::create_dir_all(root.join("job-fresh")).unwrap();
        std::fs::create_dir_all(root.join("job-stale")).unwrap();
        // Age the stale directory past the TTL (std `FileTimes`; a
        // read-only fd is enough — `futimens` never writes the file).
        let dir = std::fs::File::open(root.join("job-stale")).unwrap();
        let stale = SystemTime::now() - std::time::Duration::from_secs(48 * 3600);
        dir.set_modified(stale).unwrap();
        let removed = sweep_staging(&cfg, &jobs, STAGING_TTL_SECS);
        assert_eq!(removed, 1);
        assert!(root.join("job-fresh").is_dir());
        assert!(!root.join("job-stale").exists());
        // The missing-directory case is a no-op.
        let missing = ImportConfig {
            staging_dir: root.join("does-not-exist"),
            ..cfg.clone()
        };
        assert_eq!(sweep_staging(&missing, &jobs, STAGING_TTL_SECS), 0);
        let _ = std::fs::remove_dir_all(&root);
    }
}