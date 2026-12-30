//! The XMoney-owned database (Task 003): writable, versioned, FK-enforcing.
//!
//! Design notes:
//! - The **source** Money export stays immutable and read-only
//!   ([`crate::SqliteDatabase`]); this second file is the writable target
//!   of the ETL (Task 004). It lives on its own volume so the source
//!   mount can remain `:ro`.
//! - Like the source adapter it stores only the path and opens short-lived
//!   connections (safe inside `spawn_blocking`), but with
//!   `SQLITE_OPEN_READ_WRITE | SQLITE_OPEN_CREATE` and
//!   `PRAGMA foreign_keys = ON` (the declared FKs of
//!   `migrations/0001_init.sql` are only enforced when this pragma is on —
//!   it is a per-connection setting, exactly like `query_only` on the
//!   source).
//! - Migrations are a static catalogue applied in version order, each
//!   inside its own transaction and recorded in `schema_migrations`.
//!   `open` is idempotent: re-opening applies nothing.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OpenFlags, TransactionBehavior};
use xmoney_core::owned::{
    AccountInput, AccountKind, add_months, AnnualReport, BudgetInput, BudgetItemInput,
    BudgetVariance, BudgetVarianceItem, CashFlowProjection, CategoryInput, ClassificationInput,
    ClassificationItemInput, GroupInput,
    ListingInput,
    OccurrenceInput, OccurrenceQuery, OccurrenceStatus, OwnedAccess, OwnedAccount, OwnedBudget,
    OwnedBudgetItem, OwnedCategory, OwnedClassification, OwnedClassificationItem, OwnedCurrency,
    OwnedGroup, OwnedInfo,
    OwnedInvestmentTransaction,
    OwnedMigrationInfo, OwnedOccurrence, OwnedPayee, OwnedPosition, OwnedPriceObservation,
    OwnedQuoteStatus, OwnedListing, OwnedRecurrence, OwnedSecurity, OwnedTableInfo,
    OwnedTransaction, OwnedTransactionPage, ImportLineage, OwnedTransactionQuery,
    OwnedTransferLink, PayeeInput, PortfolioGroup, PortfolioHistoryQuery, PortfolioItem,
    PortfolioQuery, PortfolioValuation, PositionInput, PriceObservationInput,
    PriceObservationQuery, QuoteStatus,
    ProjectionItem, ProjectionQuery, RecordedQuote, RecurrenceFrequency, RecurrenceInput,
    SecurityInput, SecurityQuote, SicMapping, SplitInput, STALE_QUOTE_DAYS, CurrencyInput,
    TransactionInput, TransactionSplit, TransactionStatus,
};
use xmoney_core::domain::Amount;
use xmoney_core::market_data::{now_rfc3339, HistoryPoint};
use xmoney_core::portfolio::{
    ConsolidatedHolding, HoldingLot, HoldingPosition, HoldingsReport, LotEvent, LotTxn,
    PortfolioHistory, PortfolioHistoryPoint, PortfolioTotals, QTY_EPS, replay_lots,
};
use xmoney_core::reports::{
    ReportAccountBalances, ReportAccountBalancesQuery, ReportAccountHistory,
    ReportAccountHistoryQuery, ReportActivity, ReportActivityQuery, ReportBalances,
    ReportBalancesQuery, ReportNetWorth, ReportNetWorthHistory, ReportNetWorthHistoryQuery,
    ReportNetWorthQuery,
};
use xmoney_core::repository::normalise_date;
use xmoney_core::{Error, Result};

use crate::map_err;

/// The per-year income/expense/net aggregation shared by the
/// `annual_reports` endpoint (Task 009) and the ETL reconcile: the same
/// exclusion rules `v_RENDCONTO_ANNUALE` applies on the source — NULL
/// dates, transfer legs and `Trasf.%` categories. Columns, in order:
/// `anno` (TEXT year), operation count, negative sums (`uscite`),
/// positive sums (`entrate`) and the net; sorted newest year first.
/// The figures are unconverted sums across accounts and currencies —
/// exactly what the source view computes.
///
/// The head/tail split feeds two variants: the endpoint reports every
/// transaction (user-created included), the ETL reconcile reports only
/// the migrated ones — range-filtered to the lineage's source-handle
/// namespace (issue #1: `t.source_id >= lo AND t.source_id < hi`
/// replaces the old `IS NOT NULL`, which NULL rows fail like any other
/// predicate) between the two pieces. A recorded occurrence (Task 010)
/// has no source counterpart and must not break the parity checks.
/// Edit the pieces once, never inline a copy. (`concat!` takes literals
/// only, so the shared pieces are macros, not consts.)
macro_rules! annual_aggregates_head {
    () => {
        "SELECT strftime('%Y', t.date) AS anno, \
         COUNT(*) AS n, \
         ROUND(SUM(CASE WHEN t.amount_minor < 0 THEN t.amount_minor ELSE 0 END) / 10000.0, 2) AS uscite, \
         ROUND(SUM(CASE WHEN t.amount_minor > 0 THEN t.amount_minor ELSE 0 END) / 10000.0, 2) AS entrate, \
         ROUND(SUM(t.amount_minor) / 10000.0, 2) AS netto \
         FROM transactions t \
         LEFT JOIN categories c ON c.id = t.category_id \
         WHERE t.date IS NOT NULL \
           AND t.id NOT IN (SELECT from_transaction_id FROM transfers) \
           AND t.id NOT IN (SELECT to_transaction_id FROM transfers) \
           AND (c.name IS NULL OR c.name NOT LIKE 'Trasf.%')"
    };
}

macro_rules! annual_aggregates_tail {
    () => {
        " GROUP BY strftime('%Y', t.date) ORDER BY anno DESC"
    };
}

/// The endpoint variant: every transaction, user-created included.
pub(crate) const ANNUAL_AGGREGATES_SQL: &str = concat!(
    annual_aggregates_head!(),
    annual_aggregates_tail!()
);

/// The reconcile pieces (issue #1): the ETL builds the variant with a
/// lineage-range predicate between head and tail
/// (`format!("{HEAD} AND t.source_id >= {lo} AND t.source_id < {hi}{TAIL}")`).
pub(crate) const ANNUAL_AGGREGATES_HEAD: &str = annual_aggregates_head!();
pub(crate) const ANNUAL_AGGREGATES_TAIL: &str = annual_aggregates_tail!();

/// A schema migration: stable name, monotonically increasing version and
/// the DDL/DML to apply. Add new entries at the end — never edit applied
/// ones (the migration story is append-only).
struct Migration {
    version: i64,
    name: &'static str,
    sql: &'static str,
}

/// The migration catalogue, in application order.
const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "0001_init",
        sql: include_str!("migrations/0001_init.sql"),
    },
    Migration {
        version: 2,
        name: "0002_accounts_write",
        sql: include_str!("migrations/0002_accounts_write.sql"),
    },
    Migration {
        version: 3,
        name: "0003_transaction_status",
        sql: include_str!("migrations/0003_transaction_status.sql"),
    },
    Migration {
        version: 4,
        name: "0004_account_icons",
        sql: include_str!("migrations/0004_account_icons.sql"),
    },
    Migration {
        version: 5,
        name: "0005_categories_payees",
        sql: include_str!("migrations/0005_categories_payees.sql"),
    },
    Migration {
        version: 6,
        name: "0006_recurrences",
        sql: include_str!("migrations/0006_recurrences.sql"),
    },
    Migration {
        version: 7,
        name: "0007_budgets_write",
        sql: include_str!("migrations/0007_budgets_write.sql"),
    },
    Migration {
        version: 8,
        name: "0008_investments",
        sql: include_str!("migrations/0008_investments.sql"),
    },
    Migration {
        version: 9,
        name: "0009_currencies_write",
        sql: include_str!("migrations/0009_currencies_write.sql"),
    },
    Migration {
        version: 10,
        name: "0010_import_lineage",
        sql: include_str!("migrations/0010_import_lineage.sql"),
    },
    Migration {
        version: 11,
        name: "0011_market_data",
        sql: include_str!("migrations/0011_market_data.sql"),
    },
    Migration {
        version: 12,
        name: "0012_securities_write",
        sql: include_str!("migrations/0012_securities_write.sql"),
    },
    Migration {
        version: 13,
        name: "0013_category_groups",
        sql: include_str!("migrations/0013_category_groups.sql"),
    },
    Migration {
        version: 14,
        name: "0014_classifications",
        sql: include_str!("migrations/0014_classifications.sql"),
    },
    Migration {
        version: 15,
        name: "0015_account_details",
        sql: include_str!("migrations/0015_account_details.sql"),
    },
    Migration {
        version: 16,
        name: "0016_one_off_overrides",
        sql: include_str!("migrations/0016_one_off_overrides.sql"),
    },
];

/// Bookkeeping table (created by [`OwnedDatabase::open`] before any
/// migration runs).
const MIGRATIONS_TABLE: &str = "CREATE TABLE IF NOT EXISTS schema_migrations (
       version    INTEGER PRIMARY KEY,
       name       TEXT NOT NULL,
       applied_at TEXT NOT NULL
   )";

/// A writable SQLite database owned by XMoney.
///
/// Cloneable path holder, exactly like [`crate::SqliteDatabase`]; the
/// parent directory of the file is created when missing (the compose
/// stack mounts a named volume at `/owned`, pre-created and owned by the
/// runtime user).
#[derive(Clone, Debug)]
pub struct OwnedDatabase {
    path: PathBuf,
}

impl OwnedDatabase {
    /// Opens the database (creating the file and its parent directory when
    /// needed) and applies every pending migration.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() && !parent.exists() {
                std::fs::create_dir_all(parent).map_err(|e| {
                    Error::Database(format!("cannot create {}: {e}", parent.display()))
                })?;
            }
        }
        let owned = Self { path };
        let mut conn = owned.connect()?;
        owned.migrate(&mut conn)?;
        Ok(owned)
    }

    /// Path of the database file.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Opens a short-lived read-write connection with foreign keys on.
    ///
    /// Used by the ETL (Task 004) and by the integration tests; connections
    /// stay short-lived by design (see the module docs).
    pub fn connect(&self) -> Result<Connection> {
        let conn = Connection::open_with_flags(
            &self.path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
        )
        .map_err(map_err)?;
        conn.pragma_update(None, "foreign_keys", 1).map_err(map_err)?;
        Ok(conn)
    }

    /// Online-backs this database up into `dest` (Task 014 — ADR-025).
    ///
    /// SQLite's backup API copies the database page by page into a fresh
    /// standalone file; the destination is opened (and created) by rusqlite,
    /// so the parent directory must already exist. Restoring is the exact
    /// inverse via [`restore_from`](Self::restore_from).
    pub fn backup_to(&self, dest: &Path) -> Result<()> {
        let conn = self.connect()?;
        conn.backup(rusqlite::MAIN_DB, dest, rusqlite::backup::NO_PROGRESS)
            .map_err(map_err)
    }

    /// Restores this database from the backup file at `src`, replacing its
    /// contents in place (Task 014 — ADR-025). The source must exist; the
    /// caller validates the name/path before calling.
    pub fn restore_from(&self, src: &Path) -> Result<()> {
        let mut conn = self.connect()?;
        conn.restore(rusqlite::MAIN_DB, src, rusqlite::backup::NO_PROGRESS)
            .map_err(map_err)
    }

    /// The next free lineage index: `MAX(lineage_index) + 1` over the
    /// recorded imports (an empty table yields `1` — offset `0` is
    /// reserved for the legacy/first source and is never recorded).
    /// Exposed for the import service to plan a run before writing.
    pub fn next_lineage_index(&self) -> Result<i64> {
        let conn = self.connect()?;
        conn.query_row(
            "SELECT COALESCE(MAX(lineage_index), 0) + 1 FROM import_lineage",
            [],
            |r| r.get(0),
        )
        .map_err(map_err)
    }

    /// Records a completed import (issue #1): claims the next lineage
    /// index inside one transaction and stores the fingerprint, the
    /// per-table counts and the SQLite-clock timestamp. Returns the
    /// recorded row.
    pub fn record_lineage(
        &self,
        tag: &str,
        fingerprint: &str,
        filename: Option<&str>,
        source_path: &str,
        counts: &BTreeMap<String, i64>,
    ) -> Result<ImportLineage> {
        let counts_json = serde_json::to_string(counts).map_err(|e| {
            Error::Database(format!("cannot encode import counts: {e}"))
        })?;
        let mut conn = self.connect()?;
        let tx = conn.transaction().map_err(map_err)?;
        let index: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(lineage_index), 0) + 1 FROM import_lineage",
                [],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        tx.execute(
            "INSERT INTO import_lineage
                 (lineage_index, tag, fingerprint, filename, source_path, counts_json, imported_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, strftime('%Y-%m-%d %H:%M:%S', 'now'))",
            params![index, tag, fingerprint, filename, source_path, counts_json],
        )
        .map_err(map_err)?;
        let id: i64 = tx
            .query_row("SELECT last_insert_rowid()", [], |r| r.get(0))
            .map_err(map_err)?;
        tx.commit().map_err(map_err)?;
        Ok(ImportLineage {
            id,
            lineage_index: index,
            tag: tag.to_string(),
            fingerprint: fingerprint.to_string(),
            filename: filename.map(str::to_string),
            source_path: source_path.to_string(),
            counts_json,
            imported_at: self.lineage_timestamp(&conn)?,
        })
    }

    /// Reads back the timestamp SQLite wrote (kept in the returned model
    /// rather than re-formatted in Rust — same clock as the backups).
    fn lineage_timestamp(&self, conn: &Connection) -> Result<String> {
        conn.query_row(
            "SELECT imported_at FROM import_lineage ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .map_err(map_err)
    }

    /// Every recorded import, newest first.
    pub fn list_lineages(&self) -> Result<Vec<ImportLineage>> {
        let conn = self.connect()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, lineage_index, tag, fingerprint, filename, source_path,
                        counts_json, imported_at
                 FROM import_lineage ORDER BY lineage_index DESC",
            )
            .map_err(map_err)?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ImportLineage {
                    id: r.get(0)?,
                    lineage_index: r.get(1)?,
                    tag: r.get(2)?,
                    fingerprint: r.get(3)?,
                    filename: r.get(4)?,
                    source_path: r.get(5)?,
                    counts_json: r.get(6)?,
                    imported_at: r.get(7)?,
                })
            })
            .map_err(map_err)?;
        rows.collect::<std::result::Result<Vec<_>, _>>().map_err(map_err)
    }

    /// The lineage whose fingerprint matches (a replay of the same
    /// `.mny` bytes), newest first when several runs shared the file.
    pub fn lineage_by_fingerprint(&self, fingerprint: &str) -> Result<Option<ImportLineage>> {
        let conn = self.connect()?;
        conn.query_row(
            "SELECT id, lineage_index, tag, fingerprint, filename, source_path,
                    counts_json, imported_at
             FROM import_lineage WHERE fingerprint = ?1
             ORDER BY lineage_index DESC LIMIT 1",
            params![fingerprint],
            |r| {
                Ok(ImportLineage {
                    id: r.get(0)?,
                    lineage_index: r.get(1)?,
                    tag: r.get(2)?,
                    fingerprint: r.get(3)?,
                    filename: r.get(4)?,
                    source_path: r.get(5)?,
                    counts_json: r.get(6)?,
                    imported_at: r.get(7)?,
                })
            },
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(map_err(other)),
        })
    }

    /// Applies every migration whose version is not yet recorded, each in
    /// its own transaction. Idempotent.
    fn migrate(&self, conn: &mut Connection) -> Result<()> {
        conn.execute_batch(MIGRATIONS_TABLE).map_err(map_err)?;
        let applied: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        for migration in MIGRATIONS.iter().filter(|m| m.version > applied) {
            // `PRAGMA foreign_keys` is a per-connection no-op inside a
            // transaction, so toggle it around each migration: a rebuild
            // migration (0002 rebuilds `accounts`) drops a table whose
            // children still reference it, and with FKs on the implicit
            // `DELETE FROM` would fail on a populated database.
            conn.pragma_update(None, "foreign_keys", 0).map_err(map_err)?;
            let tx = conn.transaction().map_err(map_err)?;
            tx.execute_batch(migration.sql).map_err(map_err)?;
            tx.execute(
                "INSERT INTO schema_migrations (version, name, applied_at)
                 VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
                params![migration.version, migration.name],
            )
            .map_err(map_err)?;
            tx.commit().map_err(map_err)?;
            conn.pragma_update(None, "foreign_keys", 1).map_err(map_err)?;
        }
        Ok(())
    }
}

impl OwnedAccess for OwnedDatabase {
    fn info(&self) -> Result<OwnedInfo> {
        let conn = self.connect()?;
        let schema_version: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |r| r.get(0),
            )
            .map_err(map_err)?;

        let mut migrations = Vec::new();
        let mut stmt = conn
            .prepare(
                "SELECT version, name, applied_at FROM schema_migrations ORDER BY version",
            )
            .map_err(map_err)?;
        let rows = stmt
            .query_map([], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
            })
            .map_err(map_err)?;
        for row in rows {
            let (version, name, applied_at) = row.map_err(map_err)?;
            migrations.push(OwnedMigrationInfo {
                version,
                name,
                applied_at,
            });
        }

        // Table names come from sqlite_master (created by us), so quoting
        // them back is safe; the count query is built from validated names.
        let mut tables = Vec::new();
        let mut stmt = conn
            .prepare(
                "SELECT name FROM sqlite_master
                 WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
                 ORDER BY name",
            )
            .map_err(map_err)?;
        let names = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(map_err)?;
        for name in names {
            let name = name.map_err(map_err)?;
            let sql = format!("SELECT COUNT(*) FROM \"{name}\"");
            let rows: i64 = conn.query_row(&sql, [], |r| r.get(0)).map_err(map_err)?;
            tables.push(OwnedTableInfo { name, rows });
        }

        Ok(OwnedInfo {
            schema_version,
            migrations,
            tables,
        })
    }

    fn accounts(&self) -> Result<Vec<OwnedAccount>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(ACCOUNTS_SELECT).map_err(map_err)?;
        let rows = stmt
            .query_map([], |row| account_from_row(row))
            .map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn owned_currencies(&self) -> Result<Vec<OwnedCurrency>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(CURRENCIES_SELECT).map_err(map_err)?;
        let rows = stmt
            .query_map([], |row| currency_from_row(row))
            .map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn create_currency(&self, input: &CurrencyInput) -> Result<OwnedCurrency> {
        let conn = self.connect()?;
        let name = input.name.trim();
        if name.is_empty() {
            return Err(Error::InvalidParameter("currency name is empty".into()));
        }
        // Issue #37: the manual vocabulary rejects duplicates
        // (case-insensitive) so the picker never lists two «Euro». The
        // ETL writes source currencies straight through SQL, so a
        // source-side name collision cannot reach this guard.
        let duplicate: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM currencies WHERE name = ?1 COLLATE NOCASE",
                params![name],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if duplicate > 0 {
            // Name the **existing** currency (the canonical form), not
            // the submitted casing.
            let existing: String = conn
                .query_row(
                    "SELECT name FROM currencies WHERE name = ?1 COLLATE NOCASE LIMIT 1",
                    params![name],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            return Err(Error::Conflict(format!(
                "currency \"{existing}\" already exists"
            )));
        }
        conn.execute(
            "INSERT INTO currencies (id, source_id, name, iso_code, symbol) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM currencies), NULL, \
               ?1, ?2, ?3)",
            params![
                name,
                optional_trim(input.iso_code.as_deref()),
                optional_trim(input.symbol.as_deref())
            ],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM currencies", [], |r| r.get(0))
            .map_err(map_err)?;
        fetch_currency(&conn, id)
    }

    fn create_account(&self, input: &AccountInput) -> Result<OwnedAccount> {
        let conn = self.connect()?;
        validate_input(&conn, input)?;
        // The currency is addressed by its **source handle** (the same
        // identity the ETL and the domain use) or by the owned
        // `currencies.id` (the only way to reference an XMoney-created
        // currency, issue #1); the handle wins a tie. Stored as the
        // owned `currencies.id`.
        conn.execute(
            "INSERT INTO accounts \
               (id, source_id, name, currency_id, account_kind, institution, \
                icon_id, icon_color) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM accounts), NULL, ?1, \
               (SELECT id FROM currencies WHERE source_id = ?2 OR id = ?2 \
                 ORDER BY (source_id = ?2) DESC LIMIT 1), ?3, ?4, \
               ?5, ?6)",
            params![
                input.name.trim(),
                input.currency_id,
                input.account_kind.as_str(),
                input.institution.as_deref(),
                input.icon_id.as_deref(),
                input.icon_color.as_deref()
            ],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM accounts", [], |r| r.get(0))
            .map_err(map_err)?;
        fetch_account(&conn, id)
    }

    fn update_account(&self, id: i64, input: &AccountInput) -> Result<OwnedAccount> {
        let conn = self.connect()?;
        require_account(&conn, id)?;
        validate_input(&conn, input)?;
        conn.execute(
            "UPDATE accounts
                SET name = ?1,
                    currency_id = (SELECT id FROM currencies
                                    WHERE source_id = ?2 OR id = ?2
                                    ORDER BY (source_id = ?2) DESC LIMIT 1),
                    account_kind = ?3, institution = ?4,
                    icon_id = ?5, icon_color = ?6
              WHERE id = ?7",
            params![
                input.name.trim(),
                input.currency_id,
                input.account_kind.as_str(),
                input.institution.as_deref(),
                input.icon_id.as_deref(),
                input.icon_color.as_deref(),
                id
            ],
        )
        .map_err(map_err)?;
        fetch_account(&conn, id)
    }

    fn set_account_closed(&self, id: i64, closed: bool) -> Result<OwnedAccount> {
        let conn = self.connect()?;
        require_account(&conn, id)?;
        // Non-destructive close: the row (and its transactions) stay; the
        // close date is stamped once and survives further runs. Reopening
        // clears the stamp — the history of *when* it was closed is not
        // kept (no invented data).
        conn.execute(
            if closed {
                "UPDATE accounts
                    SET closed = 1,
                        closed_on = COALESCE(closed_on, strftime('%Y-%m-%d', 'now'))
                  WHERE id = ?"
            } else {
                "UPDATE accounts SET closed = 0, closed_on = NULL WHERE id = ?"
            },
            params![id],
        )
        .map_err(map_err)?;
        fetch_account(&conn, id)
    }

    // -- Transaction register (Task 007) ------------------------------------

    fn owned_transactions(&self, q: &OwnedTransactionQuery) -> Result<OwnedTransactionPage> {
        let conn = self.connect()?;
        let (cond, vals) = owned_transaction_filters(q);

        // The count query needs no joins: every filter column lives on
        // `transactions` itself.
        let count_sql = format!("SELECT COUNT(*) FROM transactions t WHERE 1 = 1{cond}");
        let total: i64 = conn
            .query_row(&count_sql, params_from_iter(vals.iter().cloned()), |r| r.get(0))
            .map_err(map_err)?;

        let mut sql = String::from(TRANSACTIONS_SELECT);
        sql.push_str(" WHERE 1 = 1");
        sql.push_str(&cond);
        // Newest first; the sentinel-date row (NULL) sorts last (explicit
        // key, not a reliance on SQLite's NULL ordering); `id` breaks
        // same-date ties deterministically (TRX-001's stable ordering).
        sql.push_str(" ORDER BY (t.date IS NULL), t.date DESC, t.id DESC LIMIT ? OFFSET ?");

        let mut page_vals = vals;
        page_vals.push(SqlValue::Integer(q.limit as i64));
        page_vals.push(SqlValue::Integer(q.offset as i64));

        let mut stmt = conn.prepare(&sql).map_err(map_err)?;
        let rows = stmt
            .query_map(params_from_iter(page_vals.into_iter()), owned_transaction_from_row)
            .map_err(map_err)?;
        let mut transactions = Vec::new();
        for row in rows {
            transactions.push(row.map_err(map_err)?);
        }

        Ok(OwnedTransactionPage {
            transactions,
            total: total as u64,
            limit: q.limit,
            offset: q.offset,
        })
    }

    fn owned_categories(&self) -> Result<Vec<OwnedCategory>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(CATEGORIES_SELECT).map_err(map_err)?;
        let rows = stmt.query_map([], category_from_row).map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn owned_payees(&self) -> Result<Vec<OwnedPayee>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(PAYEES_SELECT).map_err(map_err)?;
        let rows = stmt.query_map([], payee_from_row).map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    // -- Categories & payees write path (Task 008) ---------------------------

    fn create_category(&self, input: &CategoryInput) -> Result<OwnedCategory> {
        let conn = self.connect()?;
        let name = validate_name(&input.name)?;
        require_category_parent(&conn, input.parent_id)?;
        require_category_group(&conn, input.group_id)?;
        conn.execute(
            "INSERT INTO categories (id, source_id, name, parent_id, level, tax, group_id) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM categories), NULL, \
               ?1, ?2, NULL, ?3, ?4)",
            params![name, input.parent_id, input.tax as i64, input.group_id],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM categories", [], |r| r.get(0))
            .map_err(map_err)?;
        recompute_levels(&conn)?;
        fetch_category(&conn, id)
    }

    fn update_category(&self, id: i64, input: &CategoryInput) -> Result<OwnedCategory> {
        let conn = self.connect()?;
        require_category(&conn, id)?;
        let name = validate_name(&input.name)?;
        require_category_parent(&conn, input.parent_id)?;
        require_category_group(&conn, input.group_id)?;
        // A move into the category's own subtree would orphan it (and
        // every descendant): reject before writing.
        if let Some(parent) = input.parent_id {
            if parent == id || subtree_contains(&conn, id, parent)? {
                return Err(Error::InvalidParameter(format!(
                    "category {parent} is a descendant of category {id} (cycle)"
                )));
            }
        }
        conn.execute(
            "UPDATE categories SET name = ?1, parent_id = ?2, tax = ?3, group_id = ?4 \
             WHERE id = ?5",
            params![name, input.parent_id, input.tax as i64, input.group_id, id],
        )
        .map_err(map_err)?;
        recompute_levels(&conn)?;
        fetch_category(&conn, id)
    }

    fn delete_category(&self, id: i64) -> Result<()> {
        let conn = self.connect()?;
        require_category(&conn, id)?;
        // The delete policy: a category still referenced (transactions,
        // splits, budget items, recurrences, children, SIC mappings)
        // stays — the UI offers no cascade, the user detaches first.
        let mut parts: Vec<String> = Vec::new();
        for (table, label) in [
            ("transactions", "transaction(s)"),
            ("transaction_splits", "split(s)"),
            ("budget_items", "budget item(s)"),
            ("recurrences", "recurrence(s)"),
        ] {
            let sql = format!("SELECT COUNT(*) FROM {table} WHERE category_id = ?");
            let n: i64 = conn
                .query_row(&sql, params![id], |r| r.get(0))
                .map_err(map_err)?;
            if n > 0 {
                parts.push(format!("{n} {label}"));
            }
        }
        let children: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM categories WHERE parent_id = ?",
                params![id],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if children > 0 {
            parts.push(format!("{children} child categor{}/y", if children == 1 { "y" } else { "ies" }));
        }
        let sic: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sic_codes WHERE category_id = ?",
                params![id],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if sic > 0 {
            parts.push(format!("{sic} SIC mapping(s)"));
        }
        if !parts.is_empty() {
            return Err(Error::Conflict(parts.join(", ")));
        }
        conn.execute("DELETE FROM categories WHERE id = ?", params![id])
            .map_err(map_err)?;
        Ok(())
    }

    // -- Category groups (issue #28) ------------------------------------------

    fn owned_groups(&self) -> Result<Vec<OwnedGroup>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(GROUPS_SELECT).map_err(map_err)?;
        let rows = stmt.query_map([], group_from_row).map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn create_group(&self, input: &GroupInput) -> Result<OwnedGroup> {
        let conn = self.connect()?;
        let name = validate_name(&input.name)?;
        // The #37 duplicate guard: case-insensitive, naming the
        // existing group's canonical form. The ETL writes source
        // groups straight through SQL, so a source-side collision
        // cannot reach this guard.
        let duplicate: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM category_groups WHERE name = ?1 COLLATE NOCASE",
                params![name],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if duplicate > 0 {
            let existing: String = conn
                .query_row(
                    "SELECT name FROM category_groups WHERE name = ?1 COLLATE NOCASE LIMIT 1",
                    params![name],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            return Err(Error::Conflict(format!(
                "group \"{existing}\" already exists"
            )));
        }
        conn.execute(
            "INSERT INTO category_groups (id, source_id, name) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM category_groups), NULL, ?1)",
            params![name],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM category_groups", [], |r| r.get(0))
            .map_err(map_err)?;
        fetch_group(&conn, id)
    }

    fn update_group(&self, id: i64, input: &GroupInput) -> Result<OwnedGroup> {
        let conn = self.connect()?;
        require_group(&conn, id)?;
        let name = validate_name(&input.name)?;
        // The same guard, self-excluded (a rename to one's own name is
        // a no-op, not a conflict).
        let duplicate: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM category_groups \
                 WHERE name = ?1 COLLATE NOCASE AND id != ?2",
                params![name, id],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if duplicate > 0 {
            let existing: String = conn
                .query_row(
                    "SELECT name FROM category_groups \
                     WHERE name = ?1 COLLATE NOCASE AND id != ?2 LIMIT 1",
                    params![name, id],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            return Err(Error::Conflict(format!(
                "group \"{existing}\" already exists"
            )));
        }
        conn.execute(
            "UPDATE category_groups SET name = ?1 WHERE id = ?2",
            params![name, id],
        )
        .map_err(map_err)?;
        fetch_group(&conn, id)
    }

    fn delete_group(&self, id: i64) -> Result<()> {
        let conn = self.connect()?;
        require_group(&conn, id)?;
        // Deleting a group UNASSIGNS its categories (group_id NULL) —
        // never deletes them, and the FK stays valid without an
        // ON DELETE clause.
        conn.execute(
            "UPDATE categories SET group_id = NULL WHERE group_id = ?",
            params![id],
        )
        .map_err(map_err)?;
        conn.execute("DELETE FROM category_groups WHERE id = ?", params![id])
            .map_err(map_err)?;
        Ok(())
    }

    // -- Classifications (issue #30) ------------------------------------------

    fn owned_classifications(&self) -> Result<Vec<OwnedClassification>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(CLASSIFICATIONS_SELECT).map_err(map_err)?;
        let rows = stmt.query_map([], classification_from_row).map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn create_classification(&self, input: &ClassificationInput) -> Result<OwnedClassification> {
        let conn = self.connect()?;
        let name = validate_name(&input.name)?;
        // The #37 duplicate guard: case-insensitive, naming the
        // existing dimension's canonical form. The ETL writes source
        // dimensions straight through SQL, so a source-side collision
        // cannot reach this guard.
        let duplicate: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM classifications WHERE name = ?1 COLLATE NOCASE",
                params![name],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if duplicate > 0 {
            let existing: String = conn
                .query_row(
                    "SELECT name FROM classifications WHERE name = ?1 COLLATE NOCASE LIMIT 1",
                    params![name],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            return Err(Error::Conflict(format!(
                "classification \"{existing}\" already exists"
            )));
        }
        conn.execute(
            "INSERT INTO classifications (id, source_id, slot, name) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM classifications), NULL, NULL, ?1)",
            params![name],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM classifications", [], |r| r.get(0))
            .map_err(map_err)?;
        fetch_classification(&conn, id)
    }

    fn update_classification(&self, id: i64, input: &ClassificationInput) -> Result<OwnedClassification> {
        let conn = self.connect()?;
        require_classification(&conn, id)?;
        let name = validate_name(&input.name)?;
        // The same guard, self-excluded (a rename to one's own name is
        // a no-op, not a conflict).
        let duplicate: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM classifications \
                 WHERE name = ?1 COLLATE NOCASE AND id != ?2",
                params![name, id],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if duplicate > 0 {
            let existing: String = conn
                .query_row(
                    "SELECT name FROM classifications \
                     WHERE name = ?1 COLLATE NOCASE AND id != ?2 LIMIT 1",
                    params![name, id],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            return Err(Error::Conflict(format!(
                "classification \"{existing}\" already exists"
            )));
        }
        conn.execute(
            "UPDATE classifications SET name = ?1 WHERE id = ?2",
            params![name, id],
        )
        .map_err(map_err)?;
        fetch_classification(&conn, id)
    }

    fn delete_classification(&self, id: i64) -> Result<()> {
        let conn = self.connect()?;
        require_classification(&conn, id)?;
        // A dimension with items is a CONFLICT (the items' NOT NULL
        // FK) — contrast groups' unassign-then-delete: an item without
        // its dimension has nothing left to name it.
        let n: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM classification_items WHERE classification_id = ?",
                params![id],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if n > 0 {
            return Err(Error::Conflict(format!("{n} item(s)")));
        }
        conn.execute("DELETE FROM classifications WHERE id = ?", params![id])
            .map_err(map_err)?;
        Ok(())
    }

    fn owned_classification_items(&self) -> Result<Vec<OwnedClassificationItem>> {
        let conn = self.connect()?;
        let mut stmt = conn
            .prepare(CLASSIFICATION_ITEMS_SELECT)
            .map_err(map_err)?;
        let rows = stmt
            .query_map([], classification_item_from_row)
            .map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn create_classification_item(
        &self,
        input: &ClassificationItemInput,
    ) -> Result<OwnedClassificationItem> {
        let conn = self.connect()?;
        let name = validate_name(&input.name)?;
        // The dimension handle is the 400 family (require_ref); the
        // parent handle below stays the 404 family (the documented
        // categories inconsistency).
        require_ref(&conn, "classifications", input.classification_id, "classification")?;
        // A duplicate name is scoped to the SAME dimension (two
        // dimensions may share a name — the #37 guard, scoped).
        let duplicate: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM classification_items \
                 WHERE classification_id = ?1 AND name = ?2 COLLATE NOCASE",
                params![input.classification_id, name],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if duplicate > 0 {
            let existing: String = conn
                .query_row(
                    "SELECT name FROM classification_items \
                     WHERE classification_id = ?1 AND name = ?2 COLLATE NOCASE LIMIT 1",
                    params![input.classification_id, name],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            return Err(Error::Conflict(format!(
                "item \"{existing}\" already exists in this classification"
            )));
        }
        if let Some(parent_id) = input.parent_id {
            require_classification_item(&conn, parent_id)?;
            // The parent must sit in the TARGET dimension (a
            // cross-dimension parent would orphan the subtree).
            let owner: i64 = conn
                .query_row(
                    "SELECT classification_id FROM classification_items WHERE id = ?",
                    params![parent_id],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            if owner != input.classification_id {
                return Err(Error::InvalidParameter(
                    "the parent item belongs to another classification".to_string(),
                ));
            }
        }
        conn.execute(
            "INSERT INTO classification_items \
               (id, source_id, classification_id, name, parent_id, level) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM classification_items), \
               NULL, ?1, ?2, ?3, NULL)",
            params![input.classification_id, name, input.parent_id],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM classification_items", [], |r| r.get(0))
            .map_err(map_err)?;
        recompute_item_levels(&conn)?;
        fetch_classification_item(&conn, id)
    }

    fn update_classification_item(
        &self,
        id: i64,
        input: &ClassificationItemInput,
    ) -> Result<OwnedClassificationItem> {
        let conn = self.connect()?;
        require_classification_item(&conn, id)?;
        let name = validate_name(&input.name)?;
        require_ref(&conn, "classifications", input.classification_id, "classification")?;
        // The duplicate guard on the TARGET dimension, self-excluded.
        let duplicate: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM classification_items \
                 WHERE classification_id = ?1 AND name = ?2 COLLATE NOCASE AND id != ?3",
                params![input.classification_id, name, id],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if duplicate > 0 {
            let existing: String = conn
                .query_row(
                    "SELECT name FROM classification_items \
                     WHERE classification_id = ?1 AND name = ?2 COLLATE NOCASE AND id != ?3 LIMIT 1",
                    params![input.classification_id, name, id],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            return Err(Error::Conflict(format!(
                "item \"{existing}\" already exists in this classification"
            )));
        }
        if let Some(parent_id) = input.parent_id {
            require_classification_item(&conn, parent_id)?;
            // A move into the item's own subtree would orphan it (and
            // every descendant): reject before writing (the
            // update_category guard, mirrored).
            if parent_id == id || item_subtree_contains(&conn, id, parent_id)? {
                return Err(Error::InvalidParameter(format!(
                    "item {parent_id} is a descendant of item {id} (cycle)"
                )));
            }
            let owner: i64 = conn
                .query_row(
                    "SELECT classification_id FROM classification_items WHERE id = ?",
                    params![parent_id],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            if owner != input.classification_id {
                return Err(Error::InvalidParameter(
                    "the parent item belongs to another classification".to_string(),
                ));
            }
        }
        conn.execute(
            "UPDATE classification_items \
                SET name = ?1, classification_id = ?2, parent_id = ?3 WHERE id = ?4",
            params![name, input.classification_id, input.parent_id, id],
        )
        .map_err(map_err)?;
        recompute_item_levels(&conn)?;
        fetch_classification_item(&conn, id)
    }

    fn delete_classification_item(&self, id: i64) -> Result<()> {
        let conn = self.connect()?;
        require_classification_item(&conn, id)?;
        // Deleting an item UNASSIGNS the transactions (through BOTH
        // classification columns) and PROMOTES its children to roots —
        // never a conflict (the group precedent: vocabulary entries
        // never block a delete).
        conn.execute(
            "UPDATE transactions SET classification_1_id = NULL WHERE classification_1_id = ?",
            params![id],
        )
        .map_err(map_err)?;
        conn.execute(
            "UPDATE transactions SET classification_2_id = NULL WHERE classification_2_id = ?",
            params![id],
        )
        .map_err(map_err)?;
        conn.execute(
            "UPDATE classification_items SET parent_id = NULL WHERE parent_id = ?",
            params![id],
        )
        .map_err(map_err)?;
        conn.execute("DELETE FROM classification_items WHERE id = ?", params![id])
            .map_err(map_err)?;
        recompute_item_levels(&conn)?;
        Ok(())
    }

    fn create_payee(&self, input: &PayeeInput) -> Result<OwnedPayee> {
        let conn = self.connect()?;
        let name = validate_name(&input.name)?;
        conn.execute(
            "INSERT INTO payees (id, source_id, name, hidden) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM payees), NULL, ?1, ?2)",
            params![name, input.hidden as i64],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM payees", [], |r| r.get(0))
            .map_err(map_err)?;
        fetch_payee(&conn, id)
    }

    fn update_payee(&self, id: i64, input: &PayeeInput) -> Result<OwnedPayee> {
        let conn = self.connect()?;
        require_payee(&conn, id)?;
        let name = validate_name(&input.name)?;
        conn.execute(
            "UPDATE payees SET name = ?1, hidden = ?2 WHERE id = ?3",
            params![name, input.hidden as i64, id],
        )
        .map_err(map_err)?;
        fetch_payee(&conn, id)
    }

    fn delete_payee(&self, id: i64) -> Result<()> {
        let conn = self.connect()?;
        require_payee(&conn, id)?;
        let mut parts: Vec<String> = Vec::new();
        for (table, label) in [
            ("transactions", "transaction(s)"),
            ("recurrences", "recurrence(s)"),
        ] {
            let sql = format!("SELECT COUNT(*) FROM {table} WHERE payee_id = ?");
            let n: i64 = conn
                .query_row(&sql, params![id], |r| r.get(0))
                .map_err(map_err)?;
            if n > 0 {
                parts.push(format!("{n} {label}"));
            }
        }
        if !parts.is_empty() {
            return Err(Error::Conflict(parts.join(", ")));
        }
        conn.execute("DELETE FROM payees WHERE id = ?", params![id])
            .map_err(map_err)?;
        Ok(())
    }

    fn sic_mappings(&self) -> Result<Vec<SicMapping>> {
        const SQL: &str = "SELECT s.sic, c.id, c.name FROM sic_codes s \
             JOIN categories c ON c.id = s.category_id ORDER BY s.sic";
        let conn = self.connect()?;
        let mut stmt = conn.prepare(SQL).map_err(map_err)?;
        let rows = stmt.query_map([], |row| {
            Ok(SicMapping {
                sic: row.get(0)?,
                category_id: row.get(1)?,
                category_name: row.get(2)?,
            })
        })
        .map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn annual_reports(&self) -> Result<Vec<AnnualReport>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(ANNUAL_AGGREGATES_SQL).map_err(map_err)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, f64>(2)?,
                    row.get::<_, f64>(3)?,
                    row.get::<_, f64>(4)?,
                ))
            })
            .map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            let (year, operations, expenses, income, net) = row.map_err(map_err)?;
            let year = year.parse::<i32>().map_err(|_| {
                Error::Database(format!("non-numeric year '{year}' in annual aggregates"))
            })?;
            out.push(AnnualReport {
                year,
                operations,
                income,
                expenses,
                net,
            });
        }
        Ok(out)
    }

    // The reporting queries (issue #19) live in `reports.rs` — a
    // second impl block would conflict (E0119 is trait+type level),
    // so the trait delegates to the module's free functions.
    fn report_activity(&self, q: &ReportActivityQuery) -> Result<ReportActivity> {
        crate::reports::activity(self, q)
    }

    fn report_balances(&self, q: &ReportBalancesQuery) -> Result<ReportBalances> {
        crate::reports::balances(self, q)
    }

    // The net-worth reports (issue #20) live in `reports.rs` too —
    // same E0119 delegation.
    fn report_net_worth(&self, q: &ReportNetWorthQuery) -> Result<ReportNetWorth> {
        crate::reports::net_worth(self, q)
    }

    fn report_net_worth_history(
        &self,
        q: &ReportNetWorthHistoryQuery,
    ) -> Result<ReportNetWorthHistory> {
        crate::reports::net_worth_history(self, q)
    }

    // The account reports (issue #21) live in `reports.rs` too —
    // same E0119 delegation.
    fn report_account_balances(
        &self,
        q: &ReportAccountBalancesQuery,
    ) -> Result<ReportAccountBalances> {
        crate::reports::account_balances(self, q)
    }

    fn report_account_history(
        &self,
        q: &ReportAccountHistoryQuery,
    ) -> Result<ReportAccountHistory> {
        crate::reports::account_history(self, q)
    }

    fn set_transaction_status(&self, id: i64, status: TransactionStatus) -> Result<OwnedTransaction> {
        let conn = self.connect()?;
        require_transaction(&conn, id)?;
        conn.execute(
            "UPDATE transactions SET status = ? WHERE id = ?",
            params![status.as_str(), id],
        )
        .map_err(map_err)?;
        fetch_owned_transaction(&conn, id)
    }

    fn create_transaction(&self, input: &TransactionInput) -> Result<OwnedTransaction> {
        let conn = self.connect()?;
        let date = validate_transaction_input(&conn, input)?;
        // Manual entry (issue #1): `source_id` stays NULL and `status`
        // is omitted so the DEFAULT 'uncleared' seeds it — the same
        // policy the occurrence recording and the ETL use.
        conn.execute(
            "INSERT INTO transactions \
               (id, source_id, account_id, category_id, payee_id, date, \
                amount_minor, vat_minor, memo, security_id, \
                original_currency_id, original_amount_minor, \
                classification_1_id, classification_2_id) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM transactions), \
               NULL, ?1, ?2, ?3, ?4, ?5, NULL, ?6, NULL, NULL, NULL, ?7, ?8)",
            params![
                input.account_id,
                input.category_id,
                input.payee_id,
                date,
                input.amount.minor_units(),
                optional_trim(input.memo.as_deref()),
                input.classification_1_id,
                input.classification_2_id
            ],
        )
        .map_err(map_err)?;
        let txn_id: i64 = conn
            .query_row("SELECT MAX(id) FROM transactions", [], |r| r.get(0))
            .map_err(map_err)?;
        fetch_owned_transaction(&conn, txn_id)
    }

    fn update_transaction(&self, id: i64, input: &TransactionInput) -> Result<OwnedTransaction> {
        let conn = self.connect()?;
        require_transaction(&conn, id)?;
        let date = validate_transaction_input(&conn, input)?;
        // Full replace of the managed fields; `status` is not managed
        // here (it has its own endpoint, Task 007).
        conn.execute(
            "UPDATE transactions \
                SET account_id = ?1, category_id = ?2, payee_id = ?3, \
                    date = ?4, amount_minor = ?5, memo = ?6, \
                    classification_1_id = ?7, classification_2_id = ?8 \
              WHERE id = ?9",
            params![
                input.account_id,
                input.category_id,
                input.payee_id,
                date,
                input.amount.minor_units(),
                optional_trim(input.memo.as_deref()),
                input.classification_1_id,
                input.classification_2_id,
                id
            ],
        )
        .map_err(map_err)?;
        fetch_owned_transaction(&conn, id)
    }

    fn transaction_splits(&self, transaction_id: i64) -> Result<Vec<TransactionSplit>> {
        let conn = self.connect()?;
        require_transaction(&conn, transaction_id)?;
        let sql = format!("{SPLITS_SELECT} WHERE s.transaction_id = ? ORDER BY s.id");
        let mut stmt = conn.prepare(&sql).map_err(map_err)?;
        let rows = stmt
            .query_map(params![transaction_id], split_from_row)
            .map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn add_split(&self, transaction_id: i64, input: &SplitInput) -> Result<TransactionSplit> {
        let conn = self.connect()?;
        require_transaction(&conn, transaction_id)?;
        if let Some(category) = input.category_id {
            let known: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM categories WHERE id = ?",
                    params![category],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            if known == 0 {
                return Err(Error::InvalidParameter(format!(
                    "unknown category {category}"
                )));
            }
        }
        // Same idiom as `create_account`: the table has no AUTOINCREMENT,
        // so the next id is max + 1 (the fresh row is always the max).
        conn.execute(
            "INSERT INTO transaction_splits \
               (id, transaction_id, category_id, amount_minor, memo) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM transaction_splits), \
               ?1, ?2, ?3, ?4)",
            params![
                transaction_id,
                input.category_id,
                input.amount.minor_units(),
                input.memo.as_deref()
            ],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM transaction_splits", [], |r| r.get(0))
            .map_err(map_err)?;
        fetch_split(&conn, id)
    }

    fn remove_split(&self, split_id: i64) -> Result<()> {
        let conn = self.connect()?;
        let changed = conn
            .execute(
                "DELETE FROM transaction_splits WHERE id = ?",
                params![split_id],
            )
            .map_err(map_err)?;
        if changed == 0 {
            return Err(Error::NotFound(format!("split {split_id}")));
        }
        Ok(())
    }

    // -- Recurrences & occurrences (Task 010) ---------------------------------

    fn recurrences(&self) -> Result<Vec<OwnedRecurrence>> {
        let conn = self.connect()?;
        let sql = format!("{RECURRENCES_SELECT} ORDER BY a.name, r.start_date, r.id");
        let mut stmt = conn.prepare(&sql).map_err(map_err)?;
        let rows = stmt.query_map([], recurrence_from_row).map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn create_recurrence(&self, input: &RecurrenceInput) -> Result<OwnedRecurrence> {
        let conn = self.connect()?;
        input.validate()?;
        require_account_ref(&conn, input.account_id)?;
        if let Some(c) = input.category_id {
            require_category_ref(&conn, c)?;
        }
        if let Some(p) = input.payee_id {
            require_payee_ref(&conn, p)?;
        }
        // Same idiom as `create_category`: no AUTOINCREMENT, so the
        // next id is max + 1; `source_id` stays NULL (user-created).
        conn.execute(
            "INSERT INTO recurrences \
               (id, source_id, account_id, category_id, payee_id, amount_minor, \
                vat_minor, memo, frequency, start_date, end_date, paused, \
                materialized_until) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM recurrences), NULL, \
               ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, NULL)",
            params![
                input.account_id,
                input.category_id,
                input.payee_id,
                input.amount.minor_units(),
                input.vat.map(|v| v.minor_units()),
                input.memo,
                input.frequency.as_str(),
                input.start_date.trim(),
                input.end_date.as_deref().map(str::trim),
            ],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM recurrences", [], |r| r.get(0))
            .map_err(map_err)?;
        materialize_occurrences(&conn)?;
        fetch_recurrence(&conn, id)
    }

    fn update_recurrence(&self, id: i64, input: &RecurrenceInput) -> Result<OwnedRecurrence> {
        let conn = self.connect()?;
        input.validate()?;
        require_recurrence(&conn, id)?;
        require_account_ref(&conn, input.account_id)?;
        if let Some(c) = input.category_id {
            require_category_ref(&conn, c)?;
        }
        if let Some(p) = input.payee_id {
            require_payee_ref(&conn, p)?;
        }
        // Issue #34: the grid's anchor is start_date + frequency — a
        // change there makes EVERY pending row stale (reviewed ones
        // included; a `once` rule must be able to re-anchor), while a
        // managed-field-only edit keeps the reviewed rows (the
        // two-tier `drop_pending_for` policy).
        let (old_start, old_frequency): (String, String) = conn
            .query_row(
                "SELECT start_date, frequency FROM recurrences WHERE id = ?",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(map_err)?;
        let anchor_changed =
            old_start != input.start_date.trim() || old_frequency != input.frequency.as_str();
        // Full replace of the managed fields; `paused` is its own
        // endpoint (and the ETL never touches it — ADR-021).
        conn.execute(
            "UPDATE recurrences SET account_id = ?1, category_id = ?2, payee_id = ?3, \
               amount_minor = ?4, vat_minor = ?5, memo = ?6, frequency = ?7, \
               start_date = ?8, end_date = ?9 \
             WHERE id = ?10",
            params![
                input.account_id,
                input.category_id,
                input.payee_id,
                input.amount.minor_units(),
                input.vat.map(|v| v.minor_units()),
                input.memo,
                input.frequency.as_str(),
                input.start_date.trim(),
                input.end_date.as_deref().map(str::trim),
                id,
            ],
        )
        .map_err(map_err)?;
        // ADR-021: the grid is anchored at start_date/frequency, so a
        // change invalidates every **pending** occurrence (dropped and
        // re-materialised); recorded/skipped ones survive — the
        // UNIQUE(recurrence_id, due_date) + INSERT OR IGNORE keeps a
        // survivor on its date. Issue #34 narrows the no-anchor-change
        // case to the untouched rows (the reviewed ones survive).
        drop_pending_for(&conn, id, anchor_changed)?;
        conn.execute(
            "UPDATE recurrences SET materialized_until = NULL WHERE id = ?",
            params![id],
        )
        .map_err(map_err)?;
        materialize_occurrences(&conn)?;
        fetch_recurrence(&conn, id)
    }

    fn set_recurrence_paused(&self, id: i64, paused: bool) -> Result<OwnedRecurrence> {
        let conn = self.connect()?;
        require_recurrence(&conn, id)?;
        conn.execute(
            "UPDATE recurrences SET paused = ? WHERE id = ?",
            params![paused as i64, id],
        )
        .map_err(map_err)?;
        if !paused {
            // Resuming re-anchors the grid: due dates missed while
            // paused are re-materialised (cursor reset; recorded and
            // skipped rows survive the INSERT OR IGNORE).
            conn.execute(
                "UPDATE recurrences SET materialized_until = NULL WHERE id = ?",
                params![id],
            )
            .map_err(map_err)?;
            materialize_occurrences(&conn)?;
        }
        fetch_recurrence(&conn, id)
    }

    fn delete_recurrence(&self, id: i64) -> Result<()> {
        let conn = self.connect()?;
        require_recurrence(&conn, id)?;
        // The occurrences go with it (ON DELETE CASCADE); a recorded
        // transaction is a register row of its own and never moves.
        conn.execute("DELETE FROM recurrences WHERE id = ?", params![id])
            .map_err(map_err)?;
        Ok(())
    }

    fn occurrences(&self, q: &OccurrenceQuery) -> Result<Vec<OwnedOccurrence>> {
        let conn = self.connect()?;
        materialize_occurrences(&conn)?;
        let mut cond = String::from(" AND r.paused = 0");
        let mut vals: Vec<SqlValue> = Vec::new();
        if let Some(a) = q.account {
            // Issue #34: the filter follows the RESOLVED account — a
            // review override re-homes the occurrence into the chosen
            // account's schedule.
            cond.push_str(" AND COALESCE(o.account_id, r.account_id) = ?");
            vals.push(SqlValue::Integer(a));
        }
        if let Some(f) = &q.from {
            cond.push_str(" AND o.due_date >= ?");
            vals.push(SqlValue::Text(f.clone()));
        }
        if let Some(t) = &q.to {
            cond.push_str(" AND o.due_date <= ?");
            vals.push(SqlValue::Text(t.clone()));
        }
        let sql = format!("{OCCURRENCES_SELECT} WHERE 1 = 1{cond} ORDER BY o.due_date, o.id");
        let mut stmt = conn.prepare(&sql).map_err(map_err)?;
        let rows = stmt
            .query_map(params_from_iter(vals.into_iter()), occurrence_from_row)
            .map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn update_occurrence(&self, id: i64, input: &OccurrenceInput) -> Result<OwnedOccurrence> {
        let conn = self.connect()?;
        input.validate()?;
        require_occurrence(&conn, id)?;
        let status = occurrence_status(&conn, id)?;
        if status == OccurrenceStatus::Recorded {
            return Err(Error::Conflict(format!(
                "occurrence {id} is recorded (its transaction is in the register)"
            )));
        }
        // Issue #34: the review overrides are validated BEFORE any
        // write (an unknown handle must not leave a half-applied
        // edit); `require_*` answers 400, same as the rule's guards.
        if let Some(account) = input.account_id {
            require_account_ref(&conn, account)?;
        }
        if let Some(category) = input.category_id {
            require_category_ref(&conn, category)?;
        }
        if let Some(payee) = input.payee_id {
            require_payee_ref(&conn, payee)?;
        }
        if let Some(due) = &input.due_date {
            let due = due.trim().to_string();
            // A move onto another occurrence's date of the same rule
            // is a conflict (UNIQUE would surface as a 500 otherwise).
            let clash: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM recurrence_occurrences \
                       WHERE recurrence_id = \
                         (SELECT recurrence_id FROM recurrence_occurrences WHERE id = ?) \
                         AND due_date = ? AND id <> ?",
                    params![id, due, id],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            if clash > 0 {
                return Err(Error::Conflict(format!("due date {due} is already used")));
            }
            conn.execute(
                "UPDATE recurrence_occurrences SET due_date = ? WHERE id = ?",
                params![due, id],
            )
            .map_err(map_err)?;
        }
        if let Some(new_status) = input.status {
            if !matches!(new_status, OccurrenceStatus::Pending | OccurrenceStatus::Skipped) {
                return Err(Error::InvalidParameter(
                    "status must be pending or skipped (recorded is terminal)".into(),
                ));
            }
            conn.execute(
                "UPDATE recurrence_occurrences SET status = ? WHERE id = ?",
                params![new_status.as_str(), id],
            )
            .map_err(map_err)?;
        }
        if let Some(account) = input.account_id {
            conn.execute(
                "UPDATE recurrence_occurrences SET account_id = ? WHERE id = ?",
                params![account, id],
            )
            .map_err(map_err)?;
        }
        if let Some(category) = input.category_id {
            conn.execute(
                "UPDATE recurrence_occurrences SET category_id = ? WHERE id = ?",
                params![category, id],
            )
            .map_err(map_err)?;
        }
        if let Some(payee) = input.payee_id {
            conn.execute(
                "UPDATE recurrence_occurrences SET payee_id = ? WHERE id = ?",
                params![payee, id],
            )
            .map_err(map_err)?;
        }
        if let Some(amount) = &input.amount {
            conn.execute(
                "UPDATE recurrence_occurrences SET amount_minor = ? WHERE id = ?",
                params![amount.minor_units(), id],
            )
            .map_err(map_err)?;
        }
        if let Some(memo) = &input.memo {
            conn.execute(
                "UPDATE recurrence_occurrences SET memo = ? WHERE id = ?",
                params![optional_trim(Some(memo.as_str())), id],
            )
            .map_err(map_err)?;
        }
        if let Some(confirmed) = input.confirmed {
            // The review's verdict: `confirmed` clears the estimate
            // marker (the actual amount and posting date are now
            // confirmed); `false` puts it back.
            conn.execute(
                "UPDATE recurrence_occurrences SET estimated = ? WHERE id = ?",
                params![i64::from(!confirmed), id],
            )
            .map_err(map_err)?;
        }
        fetch_occurrence(&conn, id)
    }

    fn record_occurrence(&self, id: i64) -> Result<OwnedTransaction> {
        let mut conn = self.connect()?;
        // Issue #34's idempotency pin: the status re-check and the
        // insert commit atomically (Immediate), so a retry or a double
        // click can never create a second transaction — the second
        // call returns the first one (BIL-001's "record once", now
        // enforced by the transaction rather than by the caller).
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_err)?;
        require_occurrence(&tx, id)?;
        let (status, transaction_id, due_date): (OccurrenceStatus, Option<i64>, String) = tx
            .query_row(
                "SELECT status, transaction_id, due_date FROM recurrence_occurrences WHERE id = ?",
                params![id],
                |r| {
                    let raw: String = r.get(0)?;
                    Ok((
                        OccurrenceStatus::from_wire(&raw).unwrap_or(OccurrenceStatus::Pending),
                        r.get(1)?,
                        r.get(2)?,
                    ))
                },
            )
            .map_err(map_err)?;
        let txn_id = match status {
            OccurrenceStatus::Recorded => transaction_id.ok_or_else(|| {
                Error::Database(format!("occurrence {id} is recorded without a transaction"))
            })?,
            OccurrenceStatus::Skipped => {
                return Err(Error::Conflict(format!("occurrence {id} is skipped")));
            }
            OccurrenceStatus::Pending => {
                // BIL-001's "record once": the RESOLVED fields are
                // copied onto a new transaction — the first
                // user-created one (`source_id` NULL); `status` is
                // omitted so the DEFAULT 'uncleared' seeds it (same
                // policy as the ETL upsert, ADR-018). Recording IS
                // the final confirmation, so `estimated` clears (the
                // posted transaction carries the reviewed amount).
                tx.execute(
                    "INSERT INTO transactions \
                       (id, source_id, account_id, category_id, payee_id, date, \
                        amount_minor, vat_minor, memo, security_id, \
                        original_currency_id, original_amount_minor) \
                     SELECT (SELECT COALESCE(MAX(id), 0) + 1 FROM transactions), NULL, \
                       COALESCE(o.account_id, r.account_id), \
                       COALESCE(o.category_id, r.category_id), \
                       COALESCE(o.payee_id, r.payee_id), ?1, \
                       COALESCE(o.amount_minor, r.amount_minor), \
                       r.vat_minor, COALESCE(o.memo, r.memo), NULL, NULL, NULL \
                       FROM recurrence_occurrences o \
                       JOIN recurrences r ON r.id = o.recurrence_id \
                       WHERE o.id = ?2",
                    params![due_date, id],
                )
                .map_err(map_err)?;
                let txn_id: i64 = tx
                    .query_row("SELECT MAX(id) FROM transactions", [], |r| r.get(0))
                    .map_err(map_err)?;
                tx.execute(
                    "UPDATE recurrence_occurrences \
                        SET status = 'recorded', transaction_id = ?1, estimated = 0 \
                        WHERE id = ?2",
                    params![txn_id, id],
                )
                .map_err(map_err)?;
                txn_id
            }
        };
        tx.commit().map_err(map_err)?;
        fetch_owned_transaction(&conn, txn_id)
    }

    fn cash_flow_projection(&self, q: &ProjectionQuery) -> Result<CashFlowProjection> {
        let conn = self.connect()?;
        materialize_occurrences(&conn)?;
        require_account_ref(&conn, q.account)?;
        // The account name and currency ISO (never invented: NULL
        // stays NULL), same join as the accounts read model.
        let (account_name, currency_iso): (String, Option<String>) = conn
            .query_row(
                "SELECT a.name, cur.iso_code FROM accounts a \
                 LEFT JOIN currencies cur ON cur.id = a.currency_id \
                 WHERE a.id = ?",
                params![q.account],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(map_err)?;
        // Opening: every transaction dated strictly before the window
        // (NULL dates excluded — the same exclusion Money's own views
        // apply, and the reason the sentinel row never projects).
        let opening: i64 = conn
            .query_row(
                "SELECT COALESCE(SUM(amount_minor), 0) FROM transactions \
                 WHERE account_id = ? AND date IS NOT NULL AND date < ?",
                params![q.account, q.from],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        let mut sum = opening;
        let mut items: Vec<ProjectionItem> = Vec::new();
        // BIL-002's scheduled flows: pending occurrences inside the
        // window, oldest first (the grid was just materialised, so a
        // never-opened schedule projects too).
        let mut stmt = conn
            .prepare(
                "SELECT o.due_date, o.recurrence_id, COALESCE(o.amount_minor, r.amount_minor) \
                   FROM recurrence_occurrences o \
                   JOIN recurrences r ON r.id = o.recurrence_id \
                 WHERE COALESCE(o.account_id, r.account_id) = ? \
                   AND r.paused = 0 AND o.status = 'pending' \
                   AND o.due_date >= ? AND o.due_date <= ? \
                 ORDER BY o.due_date, o.id",
            )
            .map_err(map_err)?;
        let rows = stmt
            .query_map(
                params![q.account, q.from, q.to],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                },
            )
            .map_err(map_err)?;
        for row in rows {
            let (due_date, recurrence_id, amount_minor) = row.map_err(map_err)?;
            sum += amount_minor;
            items.push(ProjectionItem {
                due_date: Some(due_date),
                recurrence_id: Some(recurrence_id),
                amount: Amount(amount_minor),
            });
        }
        // No double counting: every *other* transaction inside the
        // window (a recorded occurrence's transaction and plain
        // register movements) collapses into one aggregate row — its
        // transactions are real, dated inside the window, and are not
        // occurrences, so the two families never overlap.
        let others: i64 = conn
            .query_row(
                "SELECT COALESCE(SUM(t.amount_minor), 0) FROM transactions t \
                 WHERE t.account_id = ? AND t.date IS NOT NULL \
                   AND t.date >= ? AND t.date <= ? \
                   AND t.id NOT IN (SELECT transaction_id \
                                      FROM recurrence_occurrences \
                                     WHERE transaction_id IS NOT NULL)",
                params![q.account, q.from, q.to],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if others != 0 {
            sum += others;
            items.push(ProjectionItem {
                due_date: None,
                recurrence_id: None,
                amount: Amount(others),
            });
        }
        Ok(CashFlowProjection {
            account_id: q.account,
            account_name,
            currency_iso,
            from: q.from.clone(),
            to: q.to.clone(),
            opening: Amount(opening),
            items,
            closing: Amount(sum),
        })
    }

    // -- Budgets (Task 011) ---------------------------------------------------

    fn budgets(&self) -> Result<Vec<OwnedBudget>> {
        let conn = self.connect()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, source_id, name, start_date, end_date \
                   FROM budgets ORDER BY id",
            )
            .map_err(map_err)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            })
            .map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            let (id, source_id, name, start_date, end_date) = row.map_err(map_err)?;
            out.push(OwnedBudget {
                id,
                source_id,
                name,
                start_date,
                end_date,
                items: budget_items_for(&conn, id)?,
            });
        }
        Ok(out)
    }

    fn create_budget(&self, input: &BudgetInput) -> Result<OwnedBudget> {
        let conn = self.connect()?;
        input.validate()?;
        // Same idiom as `create_category`: no AUTOINCREMENT, next id
        // is max + 1; `source_id` stays NULL (user-created).
        conn.execute(
            "INSERT INTO budgets (id, source_id, name, start_date, end_date) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM budgets), NULL, \
               ?1, ?2, ?3)",
            params![
                trim_to_null(input.name.as_deref()),
                normalise_date(input.start_date.clone(), "start_date")?,
                normalise_date(input.end_date.clone(), "end_date")?,
            ],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM budgets", [], |r| r.get(0))
            .map_err(map_err)?;
        fetch_budget(&conn, id)
    }

    fn update_budget(&self, id: i64, input: &BudgetInput) -> Result<OwnedBudget> {
        let conn = self.connect()?;
        input.validate()?;
        require_budget(&conn, id)?;
        // Full replace of the managed fields; the items are their own
        // endpoints (the ETL seeds the source budget once and leaves
        // the row alone — ADR-022).
        conn.execute(
            "UPDATE budgets SET name = ?1, start_date = ?2, end_date = ?3 \
             WHERE id = ?4",
            params![
                trim_to_null(input.name.as_deref()),
                normalise_date(input.start_date.clone(), "start_date")?,
                normalise_date(input.end_date.clone(), "end_date")?,
                id,
            ],
        )
        .map_err(map_err)?;
        fetch_budget(&conn, id)
    }

    fn delete_budget(&self, id: i64) -> Result<()> {
        let conn = self.connect()?;
        require_budget(&conn, id)?;
        // The items go with it (ON DELETE CASCADE, 0001).
        conn.execute("DELETE FROM budgets WHERE id = ?", params![id])
            .map_err(map_err)?;
        Ok(())
    }

    fn budget_variance(&self, id: i64) -> Result<BudgetVariance> {
        let conn = self.connect()?;
        require_budget(&conn, id)?;
        let (start_date, end_date): (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT start_date, end_date FROM budgets WHERE id = ?",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(map_err)?;
        // A closed period is required for the comparison: an open or
        // half-defined period leaves the plan standing alone (the
        // actuals have no window to sum).
        let months = match (&start_date, &end_date) {
            (Some(s), Some(e)) => Some(months_spanned(s, e)),
            _ => None,
        };
        let items = budget_items_for(&conn, id)?;

        // The actuals: one grouped query, Money's conventions — NULL
        // dates excluded, both legs of a transfer pair excluded, and
        // only categorised transactions (an uncategorised line has
        // nothing to compare; no category roll-up: a child category's
        // spend belongs to the child, not the parent — ADR-022).
        let actuals: BTreeMap<i64, i64> = match months {
            Some(_) => {
                let mut stmt = conn
                    .prepare(
                        "SELECT t.category_id, COALESCE(SUM(t.amount_minor), 0) \
                           FROM transactions t \
                          WHERE t.date IS NOT NULL \
                            AND t.date >= ? AND t.date <= ? \
                            AND t.category_id IS NOT NULL \
                            AND t.id NOT IN (SELECT from_transaction_id FROM transfers) \
                            AND t.id NOT IN (SELECT to_transaction_id FROM transfers) \
                          GROUP BY t.category_id",
                    )
                    .map_err(map_err)?;
                let rows = stmt
                    .query_map(params![start_date, end_date], |row| {
                        Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
                    })
                    .map_err(map_err)?;
                let mut map = BTreeMap::new();
                for row in rows {
                    let (category, sum) = row.map_err(map_err)?;
                    map.insert(category, sum);
                }
                map
            }
            None => BTreeMap::new(),
        };

        let mut planned_total = 0;
        let mut actual_total = 0;
        let mut out_items = Vec::new();
        for item in items {
            let planned = months.map(|m| item.monthly.minor_units() * m + item.occasional.minor_units());
            let actual = match (months, item.category_id) {
                (Some(_), Some(category)) => actuals.get(&category).copied(),
                _ => None,
            };
            if let Some(p) = planned {
                planned_total += p;
            }
            if let Some(a) = actual {
                actual_total += a;
            }
            out_items.push(BudgetVarianceItem {
                item_id: item.id,
                category_id: item.category_id,
                category_name: item.category_name,
                months,
                planned: planned.map(Amount),
                actual: actual.map(Amount),
                variance: match (planned, actual) {
                    (Some(p), Some(a)) => Some(Amount(a + p)),
                    _ => None,
                },
            });
        }
        Ok(BudgetVariance {
            budget_id: id,
            start_date,
            end_date,
            months,
            items: out_items,
            planned_total: months.map(|_| Amount(planned_total)),
            actual_total: months.map(|_| Amount(actual_total)),
            variance_total: months.map(|_| Amount(actual_total + planned_total)),
        })
    }

    fn create_budget_item(&self, input: &BudgetItemInput) -> Result<OwnedBudgetItem> {
        let conn = self.connect()?;
        input.validate()?;
        // The input handles are `invalid_parameter` (400) — the
        // recurrences' spelling; the own-id guards (404) sit on the
        // PATCH/DELETE endpoints only.
        require_ref(&conn, "budgets", input.budget_id, "budget")?;
        if let Some(c) = input.category_id {
            require_category_ref(&conn, c)?;
        }
        conn.execute(
            "INSERT INTO budget_items \
               (id, source_id, budget_id, category_id, monthly_minor, occasional_minor) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM budget_items), NULL, \
               ?1, ?2, ?3, ?4)",
            params![
                input.budget_id,
                input.category_id,
                input.monthly.minor_units(),
                input.occasional.minor_units(),
            ],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM budget_items", [], |r| r.get(0))
            .map_err(map_err)?;
        fetch_budget_item(&conn, id)
    }

    fn update_budget_item(&self, id: i64, input: &BudgetItemInput) -> Result<OwnedBudgetItem> {
        let conn = self.connect()?;
        input.validate()?;
        require_budget_item(&conn, id)?;
        require_ref(&conn, "budgets", input.budget_id, "budget")?;
        if let Some(c) = input.category_id {
            require_category_ref(&conn, c)?;
        }
        // Full replace of the managed fields (the owning budget moves
        // with the line — the CASCADE stays out of it).
        conn.execute(
            "UPDATE budget_items SET budget_id = ?1, category_id = ?2, \
               monthly_minor = ?3, occasional_minor = ?4 \
             WHERE id = ?5",
            params![
                input.budget_id,
                input.category_id,
                input.monthly.minor_units(),
                input.occasional.minor_units(),
                id,
            ],
        )
        .map_err(map_err)?;
        fetch_budget_item(&conn, id)
    }

    fn delete_budget_item(&self, id: i64) -> Result<()> {
        let conn = self.connect()?;
        require_budget_item(&conn, id)?;
        conn.execute("DELETE FROM budget_items WHERE id = ?", params![id])
            .map_err(map_err)?;
        Ok(())
    }

    // -- Investments & portfolios (Task 012) -------------------------------

    fn securities(&self) -> Result<Vec<OwnedSecurity>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(SECURITIES_SELECT).map_err(map_err)?;
        let rows = stmt
            .query_map([], security_from_row)
            .map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    /// Creates a security inside XMoney (issue #38). The currency
    /// resolves exactly like the account's (owned id **or** source
    /// handle, the handle wins a tie); duplicate names are rejected
    /// (the #37 currencies precedent — the message names the
    /// **existing** security's canonical form). `country` stays
    /// `NULL`: the manual vocabulary has no country picker, and an
    /// invented one would be a lie.
    fn create_security(&self, input: &SecurityInput) -> Result<OwnedSecurity> {
        let conn = self.connect()?;
        input.validate()?;
        let name = input.name.trim();
        let duplicate: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM securities WHERE name = ?1 COLLATE NOCASE",
                params![name],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if duplicate > 0 {
            let existing: String = conn
                .query_row(
                    "SELECT name FROM securities WHERE name = ?1 COLLATE NOCASE LIMIT 1",
                    params![name],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            return Err(Error::Conflict(format!(
                "security \"{existing}\" already exists"
            )));
        }
        if let Some(value) = input.currency_id {
            let known: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM currencies WHERE source_id = ? OR id = ?",
                    params![value, value],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            if known == 0 {
                return Err(Error::InvalidParameter(format!(
                    "unknown currency {value}"
                )));
            }
        }
        let maturity = normalise_date(input.maturity_date.clone(), "maturity_date")?;
        conn.execute(
            "INSERT INTO securities
               (id, source_id, name, symbol, currency_id, watchlist,
                maturity_date, coupon_rate) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM securities), NULL, ?1, ?2, \
               (SELECT id FROM currencies WHERE source_id = ?3 OR id = ?3 \
                 ORDER BY (source_id = ?3) DESC LIMIT 1), ?4, ?5, ?6)",
            params![
                name,
                optional_trim(input.symbol.as_deref()),
                input.currency_id,
                input.watchlist as i64,
                maturity,
                input.coupon_rate
            ],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM securities", [], |r| r.get(0))
            .map_err(map_err)?;
        fetch_security(&conn, id)
    }

    fn positions(&self) -> Result<Vec<OwnedPosition>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(POSITIONS_SELECT).map_err(map_err)?;
        let rows = stmt.query_map([], position_from_row).map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn create_position(&self, input: &PositionInput) -> Result<OwnedPosition> {
        let conn = self.connect()?;
        input.validate()?;
        require_ref(&conn, "securities", input.security_id, "security")?;
        if let Some(account) = input.account_id {
            require_ref(&conn, "accounts", account, "account")?;
        }
        conn.execute(
            "INSERT INTO positions (id, source_id, security_id, account_id, quantity) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM positions), NULL, ?1, ?2, ?3)",
            params![input.security_id, input.account_id, input.quantity],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM positions", [], |r| r.get(0))
            .map_err(map_err)?;
        fetch_position(&conn, id)
    }

    fn update_position(&self, id: i64, input: &PositionInput) -> Result<OwnedPosition> {
        let conn = self.connect()?;
        input.validate()?;
        require_position(&conn, id)?;
        require_ref(&conn, "securities", input.security_id, "security")?;
        if let Some(account) = input.account_id {
            require_ref(&conn, "accounts", account, "account")?;
        }
        conn.execute(
            "UPDATE positions SET security_id = ?1, account_id = ?2, quantity = ?3 \
             WHERE id = ?4",
            params![input.security_id, input.account_id, input.quantity, id],
        )
        .map_err(map_err)?;
        fetch_position(&conn, id)
    }

    fn delete_position(&self, id: i64) -> Result<()> {
        let conn = self.connect()?;
        require_position(&conn, id)?;
        conn.execute("DELETE FROM positions WHERE id = ?", params![id])
            .map_err(map_err)?;
        Ok(())
    }

    fn portfolio(&self, q: &PortfolioQuery) -> Result<PortfolioValuation> {
        let conn = self.connect()?;
        let fx = fx_rate_map(&conn, &q.as_of)?;
        let mut stmt = conn.prepare(PORTFOLIO_SELECT).map_err(map_err)?;
        let stale_modifier = format!("-{STALE_QUOTE_DAYS} days");
        let rows = stmt
            .query_map(params![q.as_of.clone(), stale_modifier], portfolio_row)
            .map_err(map_err)?;

        let mut groups: Vec<PortfolioGroup> = Vec::new();
        let mut complete = true;
        for row in rows {
            let r = row.map_err(map_err)?;
            let item = build_portfolio_item(&r, &fx);
            if item.value.is_none() {
                // T10: a missing quote makes the valuation
                // incomplete — the figure is never silently zero.
                complete = false;
            }
            match groups.last_mut() {
                Some(last) if last.account_id == r.account_id => last.items.push(item),
                _ => groups.push(PortfolioGroup {
                    account_id: r.account_id,
                    account_name: r.account_name,
                    currency_iso: r.account_currency_iso,
                    items: vec![item],
                    subtotal: None,
                }),
            }
        }
        // The subtotals sum the convertible items (best-effort); the
        // total sums the subtotals — the Task 009 unconverted-mix
        // policy, flagged by `complete`.
        let mut total_minor: i64 = 0;
        let mut any = false;
        for group in &mut groups {
            let mut sum: i64 = 0;
            let mut group_any = false;
            for item in &group.items {
                if let Some(converted) = &item.converted_value {
                    sum += converted.minor_units();
                    group_any = true;
                }
            }
            group.subtotal = if group_any { Some(Amount(sum)) } else { None };
            if group_any {
                any = true;
                total_minor += sum;
            }
        }
        Ok(PortfolioValuation {
            as_of: q.as_of.clone(),
            groups,
            total: if any { Some(Amount(total_minor)) } else { None },
            complete,
        })
    }

    fn price_observations(&self, q: &PriceObservationQuery) -> Result<Vec<OwnedPriceObservation>> {
        let conn = self.connect()?;
        let mut cond = String::new();
        let mut vals: Vec<SqlValue> = Vec::new();
        if let Some(s) = q.security {
            cond.push_str(" AND po.security_id = ?");
            vals.push(SqlValue::Integer(s));
        }
        if let Some(f) = &q.from {
            cond.push_str(" AND po.date >= ?");
            vals.push(SqlValue::Text(f.clone()));
        }
        if let Some(t) = &q.to {
            cond.push_str(" AND po.date <= ?");
            vals.push(SqlValue::Text(t.clone()));
        }
        let sql = format!("{PRICE_OBSERVATIONS_SELECT} WHERE 1 = 1{cond} ORDER BY po.date, po.id");
        let mut stmt = conn.prepare(&sql).map_err(map_err)?;
        let rows = stmt
            .query_map(params_from_iter(vals.into_iter()), observation_from_row)
            .map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn create_price_observation(&self, input: &PriceObservationInput) -> Result<OwnedPriceObservation> {
        let conn = self.connect()?;
        input.validate()?;
        require_ref(&conn, "securities", input.security_id, "security")?;
        conn.execute(
            "INSERT INTO price_observations \
               (id, source_id, security_id, date, price_minor, source) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM price_observations), NULL, \
                     ?1, ?2, ?3, NULL)",
            params![input.security_id, input.date, input.price.minor_units()],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row("SELECT MAX(id) FROM price_observations", [], |r| r.get(0))
            .map_err(map_err)?;
        fetch_observation(&conn, id)
    }

    fn delete_price_observation(&self, id: i64) -> Result<()> {
        let conn = self.connect()?;
        require_observation(&conn, id)?;
        conn.execute("DELETE FROM price_observations WHERE id = ?", params![id])
            .map_err(map_err)?;
        Ok(())
    }

    fn investment_transactions(
        &self,
        security: Option<i64>,
    ) -> Result<Vec<OwnedInvestmentTransaction>> {
        let conn = self.connect()?;
        let mut cond = String::new();
        let mut vals: Vec<SqlValue> = Vec::new();
        if let Some(s) = security {
            cond.push_str(" AND t.security_id = ?");
            vals.push(SqlValue::Integer(s));
        }
        let sql = format!(
            "{INVESTMENT_TRANSACTIONS_SELECT} WHERE 1 = 1{cond} \
             ORDER BY (t.date IS NULL), t.date DESC, t.id DESC"
        );
        let mut stmt = conn.prepare(&sql).map_err(map_err)?;
        let rows = stmt
            .query_map(params_from_iter(vals.into_iter()), investment_tx_from_row)
            .map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn holdings(&self, q: &PortfolioQuery) -> Result<HoldingsReport> {
        let conn = self.connect()?;
        let fx = fx_rate_map(&conn, &q.as_of)?;
        // 1. The ledger event stream, transfer-resolved in SQL, in
        //    timeline order — the engine consumes it as given.
        let mut stmt = conn.prepare(HOLDINGS_EVENTS_SELECT).map_err(map_err)?;
        let mut events: Vec<LotEvent> = Vec::new();
        for row in stmt.query_map([], event_from_row).map_err(map_err)? {
            if let Some(event) = row.map_err(map_err)? {
                events.push(event);
            }
        }
        let replay = replay_lots(&events, &q.as_of);
        // 2. The metadata maps (names, currency ids/ISOs, bond fields)
        //    and the quote/income maps — one query each, resolved in
        //    Rust (never invented: a NULL stays a NULL).
        let securities = security_meta_map(&conn)?;
        let accounts = account_meta_map(&conn)?;
        let quotes = quote_pick_map(&conn, &q.as_of)?;
        let income = income_map(&conn)?;
        // 3. The replayed positions: one row per held (security,
        //    account) key. Closed keys (zero remaining quantity) are
        //    excluded from the report — retained in the lot history.
        let mut held: BTreeMap<(i64, Option<i64>), (f64, i64)> = BTreeMap::new();
        let mut replayed_keys: BTreeSet<(i64, Option<i64>)> = BTreeSet::new();
        for lot in &replay.lots {
            replayed_keys.insert((lot.security_id, lot.account_id));
            let entry = held.entry((lot.security_id, lot.account_id)).or_insert((0.0, 0));
            entry.0 += lot.quantity;
            entry.1 += lot.cost_minor;
        }
        let mut positions: Vec<HoldingPosition> = Vec::new();
        for (key, (quantity, cost_minor)) in &held {
            if *quantity <= QTY_EPS {
                continue; // closed: history only (issue #6 scope)
            }
            let (security_id, account_id) = *key;
            let Some(sec) = securities.get(&security_id) else {
                continue; // the security vanished mid-transaction: skip honestly
            };
            let acc = account_id.and_then(|id| accounts.get(&id));
            positions.push(assemble_position(
                security_id,
                *quantity,
                Some(Amount(*cost_minor)),
                true,
                // A ledger position's realised gains are known: the
                // replay's cumulative sum, or a zero when it never
                // sold (the key exists once a sale replayed).
                Some(Amount(replay.realised_minor.get(key).copied().unwrap_or(0))),
                sec,
                acc,
                &quotes,
                &income,
                &fx,
            ));
        }
        // 4. The fallback rows: positions-table rows whose
        //    (security, account) key the replay never touched (the
        //    ledger wins every key it replays) and that hold
        //    something. [PORTFOLIO_SELECT] is re-used read-only —
        //    its cost/qty CTEs feed the flagged proportional
        //    allocation (ADR-030).
        let stale_modifier = format!("-{STALE_QUOTE_DAYS} days");
        let mut stmt = conn.prepare(PORTFOLIO_SELECT).map_err(map_err)?;
        let rows = stmt
            .query_map(params![q.as_of.clone(), stale_modifier], portfolio_row)
            .map_err(map_err)?;
        for row in rows {
            let r = row.map_err(map_err)?;
            let key = (r.security_id, r.account_id);
            if replayed_keys.contains(&key) || r.quantity <= QTY_EPS {
                continue;
            }
            let Some(sec) = securities.get(&r.security_id) else {
                continue;
            };
            let acc = r.account_id.and_then(|id| accounts.get(&id));
            let cost = match (r.cost_minor, r.qty_total) {
                (Some(cost_minor), Some(qty_total)) if qty_total > 0.0 => {
                    Some(Amount((cost_minor * (r.quantity / qty_total)).round() as i64))
                }
                _ => None,
            };
            positions.push(assemble_position(
                r.security_id,
                r.quantity,
                cost,
                false,
                None,
                sec,
                acc,
                &quotes,
                &income,
                &fx,
            ));
        }
        positions.sort_by(|a, b| {
            a.security_name
                .cmp(&b.security_name)
                .then_with(|| a.account_name.cmp(&b.account_name))
        });
        let consolidated = consolidate(&positions);
        let totals = totals(&positions, &securities, &accounts, &fx);
        Ok(HoldingsReport {
            as_of: q.as_of.clone(),
            positions,
            consolidated,
            totals,
        })
    }

    fn portfolio_history(&self, q: &PortfolioHistoryQuery) -> Result<PortfolioHistory> {
        // 0. The "maximum" period (issue #9): a missing `from`
        //    resolves to the earliest date the ledger covers — the
        //    minimum of the security transaction dates and the price
        //    observation dates; an uncovered ledger falls back to
        //    `to` (an honest single-day series, never an invented
        //    older date).
        let from = match &q.from {
            Some(from) => from.clone(),
            None => {
                let conn = self.connect()?;
                let earliest: Option<String> = conn
                    .query_row(
                        "SELECT MIN(d) FROM ( \
                           SELECT date AS d FROM transactions \
                             WHERE security_id IS NOT NULL AND date IS NOT NULL \
                           UNION ALL \
                           SELECT date AS d FROM price_observations \
                             WHERE date IS NOT NULL \
                         )",
                        [],
                        |row| row.get::<_, Option<String>>(0),
                    )
                    .map_err(map_err)?;
                earliest.unwrap_or_else(|| q.to.clone())
            }
        };
        // 1. The grid (issue #9): the range endpoints, every
        //    transaction date (they move the holdings) and every
        //    observation date (they move the values). Transaction
        //    dates are kept whole — they are few and they change the
        //    reconstruction; observation dates are thinned evenly
        //    (deterministically, the newest kept) when the total
        //    exceeds the cap.
        const MAX_POINTS: usize = 240;
        let mut grid: BTreeSet<String> = BTreeSet::new();
        grid.insert(from.clone());
        grid.insert(q.to.clone());
        {
            let conn = self.connect()?;
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT date FROM transactions \
                      WHERE security_id IS NOT NULL AND date IS NOT NULL \
                        AND date >= ?1 AND date <= ?2",
                )
                .map_err(map_err)?;
            let dates = stmt
                .query_map(params![from.clone(), q.to.clone()], |row| {
                    row.get::<_, String>(0)
                })
                .map_err(map_err)?;
            for date in dates {
                grid.insert(date.map_err(map_err)?);
            }
        }
        let mut observations: BTreeSet<String> = BTreeSet::new();
        {
            let conn = self.connect()?;
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT date FROM price_observations \
                      WHERE date >= ?1 AND date <= ?2",
                )
                .map_err(map_err)?;
            let dates = stmt
                .query_map(params![from.clone(), q.to.clone()], |row| {
                    row.get::<_, String>(0)
                })
                .map_err(map_err)?;
            for date in dates {
                let d = date.map_err(map_err)?;
                if !grid.contains(&d) {
                    observations.insert(d);
                }
            }
        }
        if grid.len() < MAX_POINTS && !observations.is_empty() {
            let budget = MAX_POINTS - grid.len();
            let total = observations.len();
            // ceil(total / budget): the thinned observation dates fit
            // the remaining budget, endpoints of the observation set
            // included (the newest price is the most relevant).
            let stride = (total + budget - 1) / budget.max(1);
            for (i, date) in observations.iter().enumerate() {
                if grid.len() >= MAX_POINTS {
                    break;
                }
                if i % stride == 0 || i == total - 1 {
                    grid.insert(date.clone());
                }
            }
        }
        // 2. One replay per grid date — the same `holdings()` the
        //    dashboard reads, struck at each date (the issue's
        //    reconstruction rule: historical operations, never
        //    today's quantities × old prices). An account filter
        //    scopes the positions before the sums; the comparable
        //    rule is `totals()`'s, and an empty portfolio is the
        //    honest zero (the `None` figure means unvaluable, never
        //    empty).
        let mut points: Vec<PortfolioHistoryPoint> = Vec::new();
        for date in grid {
            let report = self.holdings(&PortfolioQuery { as_of: date.clone() })?;
            let positions: Vec<&HoldingPosition> = report
                .positions
                .iter()
                .filter(|p| q.account.map_or(true, |a| p.account_id == Some(a)))
                .collect();
            let comparable: Vec<&HoldingPosition> = positions
                .iter()
                .copied()
                .filter(|p| p.value.is_some() && p.cost.is_some() && p.converted_value.is_some())
                .collect();
            let empty = positions.is_empty();
            points.push(PortfolioHistoryPoint {
                market_value: if empty {
                    Some(Amount(0))
                } else {
                    sum_options(comparable.iter().map(|p| p.converted_value.clone()))
                },
                invested_cost: if empty {
                    Some(Amount(0))
                } else {
                    sum_options(comparable.iter().map(|p| p.converted_cost.clone()))
                },
                positions: positions.len(),
                comparable: comparable.len(),
                complete: comparable.len() == positions.len(),
                date,
            });
        }
        Ok(PortfolioHistory {
            from,
            to: q.to.clone(),
            account_id: q.account,
            points,
        })
    }

    fn lot_history(&self, security_id: i64, q: &PortfolioQuery) -> Result<Vec<HoldingLot>> {
        let conn = self.connect()?;
        // The path id is the resource itself (the Task 012
        // position/observation spelling): an unknown security is
        // `not_found` → 404, not a bad parameter.
        let known: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM securities WHERE id = ?",
                params![security_id],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if known == 0 {
            return Err(Error::NotFound(format!("security {security_id}")));
        }
        let mut stmt = conn.prepare(HOLDINGS_EVENTS_SELECT).map_err(map_err)?;
        let mut events: Vec<LotEvent> = Vec::new();
        for row in stmt.query_map([], event_from_row).map_err(map_err)? {
            if let Some(event) = row.map_err(map_err)? {
                events.push(event);
            }
        }
        let replay = replay_lots(&events, &q.as_of);
        let accounts = account_meta_map(&conn)?;
        let mut lots: Vec<HoldingLot> = Vec::new();
        for lot in &replay.lots {
            if lot.security_id != security_id {
                continue;
            }
            let acc = lot.account_id.and_then(|id| accounts.get(&id));
            lots.push(HoldingLot {
                id: lot.id,
                account_id: lot.account_id,
                account_name: acc.map(|a| a.name.clone()),
                opened_on: lot.opened_on.clone(),
                quantity: lot.quantity,
                original_quantity: lot.original_quantity,
                cost: Amount(lot.cost_minor),
                original_cost: Amount(lot.original_cost_minor),
                status: lot.status(),
                source_transaction: lot.source_transaction,
            });
        }
        Ok(lots)
    }

    // -- Market data (EPIC #3 / issue #7, ADR-031) --------------------------

    fn listings(&self) -> Result<Vec<OwnedListing>> {
        let conn = self.connect()?;
        let sql = format!("{LISTINGS_SELECT}{LISTINGS_ORDER}");
        let mut stmt = conn.prepare(&sql).map_err(map_err)?;
        let rows = stmt.query_map([], listing_from_row).map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }

    fn create_listing(&self, input: &ListingInput) -> Result<OwnedListing> {
        let conn = self.connect()?;
        input.validate()?;
        require_ref(&conn, "securities", input.security_id, "security")?;
        // Re-creating the same (security, provider, provider_key)
        // updates the mapping — the unique index is the idempotency
        // key (the ETL upsert idiom).
        conn.execute(
            "INSERT INTO security_listings \
               (id, security_id, provider, provider_key, provider_key2, mic, \
                currency_iso, manual, updated_at) \
             VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM security_listings), \
                     ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) \
             ON CONFLICT(security_id, provider, provider_key) DO UPDATE SET \
               provider_key2 = excluded.provider_key2, \
               mic = excluded.mic, currency_iso = excluded.currency_iso, \
               manual = excluded.manual, updated_at = excluded.updated_at",
            params![
                input.security_id,
                input.provider.trim(),
                input.provider_key.trim(),
                input.provider_key2,
                input.mic,
                input.currency_iso,
                i64::from(input.manual),
                now_rfc3339(),
            ],
        )
        .map_err(map_err)?;
        let id: i64 = conn
            .query_row(
                "SELECT id FROM security_listings \
                 WHERE security_id = ?1 AND provider = ?2 AND provider_key = ?3",
                params![
                    input.security_id,
                    input.provider.trim(),
                    input.provider_key.trim()
                ],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        fetch_listing(&conn, id)
    }

    fn update_listing(&self, id: i64, input: &ListingInput) -> Result<OwnedListing> {
        let conn = self.connect()?;
        input.validate()?;
        require_listing(&conn, id)?;
        require_ref(&conn, "securities", input.security_id, "security")?;
        // Moving a listing's identity can collide with another
        // listing of the same security: surface the unique index as
        // a conflict (409) instead of a bare database error.
        let clash: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM security_listings \
                 WHERE id <> ?1 AND security_id = ?2 AND provider = ?3 \
                   AND provider_key = ?4",
                params![
                    id,
                    input.security_id,
                    input.provider.trim(),
                    input.provider_key.trim()
                ],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if clash > 0 {
            return Err(Error::Conflict(format!(
                "a listing for security {} on provider '{}' already exists",
                input.security_id,
                input.provider.trim()
            )));
        }
        conn.execute(
            "UPDATE security_listings SET security_id = ?1, provider = ?2, \
               provider_key = ?3, provider_key2 = ?4, mic = ?5, \
               currency_iso = ?6, manual = ?7, updated_at = ?8 \
             WHERE id = ?9",
            params![
                input.security_id,
                input.provider.trim(),
                input.provider_key.trim(),
                input.provider_key2,
                input.mic,
                input.currency_iso,
                i64::from(input.manual),
                now_rfc3339(),
                id,
            ],
        )
        .map_err(map_err)?;
        fetch_listing(&conn, id)
    }

    fn delete_listing(&self, id: i64) -> Result<()> {
        let conn = self.connect()?;
        require_listing(&conn, id)?;
        conn.execute("DELETE FROM security_listings WHERE id = ?", params![id])
            .map_err(map_err)?;
        Ok(())
    }

    fn record_quote(&self, quote: &RecordedQuote) -> Result<OwnedPriceObservation> {
        let conn = self.connect()?;
        validate_recorded(quote)?;
        require_ref(&conn, "securities", quote.security_id, "security")?;
        let id = upsert_quote(&conn, quote)?;
        fetch_observation(&conn, id)
    }

    fn record_history(
        &self,
        security_id: i64,
        provider: &str,
        points: &[HistoryPoint],
    ) -> Result<usize> {
        let conn = self.connect()?;
        require_ref(&conn, "securities", security_id, "security")?;
        if provider.trim().is_empty() {
            return Err(Error::InvalidParameter("'provider' is required".into()));
        }
        let retrieved_at = now_rfc3339();
        let mut n = 0;
        for point in points {
            // One price per date: the CLOSE stands as the
            // observation (the OHLC/volume detail is chart data the
            // port already returns — the table is the quote store).
            let quote = RecordedQuote {
                security_id,
                provider: provider.trim().to_string(),
                date: point.date.clone(),
                price: point.close,
                previous_close: None,
                observed_at: None,
                retrieved_at: Some(retrieved_at.clone()),
            };
            validate_recorded(&quote)?;
            upsert_quote(&conn, &quote)?;
            n += 1;
        }
        Ok(n)
    }

    fn quote_status(&self, security: Option<i64>) -> Result<Vec<OwnedQuoteStatus>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(QUOTE_STATUS_SELECT).map_err(map_err)?;
        let rows = stmt
            .query_map(params![security, security], quote_status_from_row)
            .map_err(map_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(map_err)?);
        }
        Ok(out)
    }
}

/// The listings read model (issue #7): the security name/symbol
/// resolved (never invented), ordered by security then provider.
const LISTINGS_SELECT: &str = "SELECT sl.id, sl.security_id, sec.name, sec.symbol, \
       sl.provider, sl.provider_key, sl.provider_key2, sl.mic, \
       sl.currency_iso, sl.manual, sl.updated_at \
  FROM security_listings sl \
  JOIN securities sec ON sec.id = sl.security_id";

/// The listings order (the trait contract): security name then
/// provider. Appended here, never inside the constant — the
/// `fetch_listing` wrapper re-uses the constant as a sub-select
/// (the `PRICE_OBSERVATIONS_SELECT` idiom).
const LISTINGS_ORDER: &str = " ORDER BY sec.name, sl.provider, sl.provider_key";

fn listing_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedListing> {
    Ok(OwnedListing {
        id: row.get(0)?,
        security_id: row.get(1)?,
        security_name: row.get(2)?,
        symbol: row.get(3)?,
        provider: row.get(4)?,
        provider_key: row.get(5)?,
        provider_key2: row.get(6)?,
        mic: row.get(7)?,
        currency_iso: row.get(8)?,
        manual: row.get::<_, i64>(9)? != 0,
        updated_at: row.get(10)?,
    })
}

fn fetch_listing(conn: &Connection, id: i64) -> Result<OwnedListing> {
    // The sub-select's columns lose the `sl.`/`sec.` prefixes —
    // filter on the bare `id` (it appears exactly once).
    let sql = format!("SELECT * FROM ({LISTINGS_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], listing_from_row)
        .map_err(map_err)
}

fn require_listing(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM security_listings WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("listing {id}")));
    }
    Ok(())
}

/// Validates a [`RecordedQuote`] the same way
/// [`PriceObservationInput::validate`] does (the 0008/0011 CHECKs
/// are the storage-level pins).
fn validate_recorded(quote: &RecordedQuote) -> Result<()> {
    normalise_date(Some(quote.date.clone()), "date")?
        .ok_or_else(|| Error::InvalidParameter("'date' is required".into()))?;
    if quote.price.minor_units() < 0 {
        return Err(Error::InvalidParameter("'price' must be >= 0".into()));
    }
    if quote.provider.trim().is_empty() {
        return Err(Error::InvalidParameter("'provider' is required".into()));
    }
    Ok(())
}

/// The refresh upsert (issue #7): routed through the partial unique
/// index `(security_id, date, provider_key) WHERE provider_key IS
/// NOT NULL` — ETL rows (`provider_key NULL`, `source_id NOT NULL`)
/// and manual entries never collide with it. Returns the row id.
fn upsert_quote(conn: &Connection, quote: &RecordedQuote) -> Result<i64> {
    conn.execute(
        "INSERT INTO price_observations \
           (id, source_id, security_id, date, price_minor, source, \
            observed_at, retrieved_at, previous_close_minor, provider_key) \
         VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM price_observations), \
                 NULL, ?1, ?2, ?3, NULL, ?4, ?5, ?6, ?7) \
         ON CONFLICT(security_id, date, provider_key) \
         WHERE provider_key IS NOT NULL DO UPDATE SET \
           price_minor = excluded.price_minor, \
           previous_close_minor = excluded.previous_close_minor, \
           observed_at = excluded.observed_at, \
           retrieved_at = excluded.retrieved_at",
        params![
            quote.security_id,
            quote.date,
            quote.price.minor_units(),
            quote.observed_at,
            quote.retrieved_at,
            quote.previous_close.map(|a| a.minor_units()),
            quote.provider.trim(),
        ],
    )
    .map_err(map_err)?;
    conn.query_row(
        "SELECT id FROM price_observations \
         WHERE security_id = ?1 AND date = ?2 AND provider_key = ?3",
        params![quote.security_id, quote.date, quote.provider.trim()],
        |r| r.get(0),
    )
    .map_err(map_err)
}

/// The per-security quote freshness read (issue #7): the latest
/// valid observation per security that has a listing **or** an
/// observation, with the first listing's identity. `stale` is left
/// `false` — the service computes it against the configured window.
const QUOTE_STATUS_SELECT: &str = "SELECT sec.id, sec.name, sec.symbol, \
       (SELECT sl.provider FROM security_listings sl \
         WHERE sl.security_id = sec.id ORDER BY sl.id LIMIT 1), \
       (SELECT sl.provider_key FROM security_listings sl \
         WHERE sl.security_id = sec.id ORDER BY sl.id LIMIT 1), \
       po.date, po.price_minor, po.previous_close_minor, \
       po.observed_at, po.retrieved_at \
  FROM securities sec \
  LEFT JOIN price_observations po ON po.id = ( \
           SELECT po2.id FROM price_observations po2 \
            WHERE po2.security_id = sec.id \
            ORDER BY po2.date DESC, po2.id DESC LIMIT 1) \
 WHERE sec.id IN (SELECT security_id FROM security_listings \
                  UNION SELECT security_id FROM price_observations) \
   AND (? IS NULL OR sec.id = ?) \
 ORDER BY sec.name, sec.id";

fn quote_status_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedQuoteStatus> {
    Ok(OwnedQuoteStatus {
        security_id: row.get(0)?,
        security_name: row.get(1)?,
        symbol: row.get(2)?,
        provider: row.get(3)?,
        provider_key: row.get(4)?,
        last_date: row.get(5)?,
        last_price: row.get::<_, Option<i64>>(6)?.map(Amount),
        previous_close: row.get::<_, Option<i64>>(7)?.map(Amount),
        observed_at: row.get(8)?,
        retrieved_at: row.get(9)?,
        stale: false,
    })
}

/// The budget-items read model: the category name resolved (never
/// invented: `NULL` stays `NULL`).
const BUDGET_ITEMS_SELECT: &str = "SELECT bi.id, bi.source_id, bi.budget_id, \
       bi.category_id, cat.name, bi.monthly_minor, bi.occasional_minor \
  FROM budget_items bi \
  LEFT JOIN categories cat ON cat.id = bi.category_id";

fn budget_item_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedBudgetItem> {
    Ok(OwnedBudgetItem {
        id: row.get(0)?,
        source_id: row.get(1)?,
        budget_id: row.get(2)?,
        category_id: row.get(3)?,
        category_name: row.get(4)?,
        monthly: Amount(row.get(5)?),
        occasional: Amount(row.get(6)?),
    })
}

fn budget_items_for(conn: &Connection, budget_id: i64) -> Result<Vec<OwnedBudgetItem>> {
    let sql = format!(
        "SELECT * FROM ({BUDGET_ITEMS_SELECT}) WHERE budget_id = ? ORDER BY id"
    );
    let mut stmt = conn.prepare(&sql).map_err(map_err)?;
    let rows = stmt
        .query_map(params![budget_id], budget_item_from_row)
        .map_err(map_err)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(map_err)?);
    }
    Ok(out)
}

fn fetch_budget(conn: &Connection, id: i64) -> Result<OwnedBudget> {
    conn.query_row(
        "SELECT id, source_id, name, start_date, end_date FROM budgets WHERE id = ?",
        params![id],
        |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
            ))
        },
    )
    .map_err(map_err)
    .and_then(|(id, source_id, name, start_date, end_date)| {
        budget_items_for(conn, id).map(|items| OwnedBudget {
            id,
            source_id,
            name,
            start_date,
            end_date,
            items,
        })
    })
}

fn fetch_budget_item(conn: &Connection, id: i64) -> Result<OwnedBudgetItem> {
    // Re-uses the read model verbatim (one SELECT, no drift between
    // list and detail); `id` is bound, not interpolated. The wrapper
    // sees the inner columns by bare name (`bi.` is inside the
    // subquery only).
    let sql = format!("SELECT * FROM ({BUDGET_ITEMS_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], budget_item_from_row)
        .map_err(map_err)
}

/// The own-id guard (Task 011): a PATCH/DELETE on an unknown handle is
/// `not_found` → 404 (the accounts/categories spelling — the id is the
/// resource itself).
fn require_budget(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM budgets WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("budget {id}")));
    }
    Ok(())
}

fn require_budget_item(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM budget_items WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("budget item {id}")));
    }
    Ok(())
}

// -- Investments & portfolios (Task 012) -----------------------------------

/// The securities read model: the currency ISO resolved (never
/// invented), Money's watchlist flag and the bond fields.
const SECURITIES_SELECT: &str = "SELECT s.id, s.source_id, s.name, s.symbol, cr.iso_code, \
       s.country, s.watchlist, s.maturity_date, s.coupon_rate \
  FROM securities s \
  LEFT JOIN currencies cr ON cr.id = s.currency_id \
 ORDER BY s.name, s.id";

fn security_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedSecurity> {
    Ok(OwnedSecurity {
        id: row.get(0)?,
        source_id: row.get(1)?,
        name: row.get(2)?,
        symbol: row.get(3)?,
        currency_iso: row.get(4)?,
        country: row.get(5)?,
        watchlist: row.get::<_, i64>(6)? != 0,
        maturity_date: row.get(7)?,
        coupon_rate: row.get(8)?,
    })
}

/// The positions read model: security and account names + currency
/// ISOs resolved (never invented; an account-less position keeps
/// NULL — the real `SOQ` rows 2/4 shape).
const POSITIONS_SELECT: &str = "SELECT p.id, p.source_id, p.security_id, sec.name, sec.symbol, \
       cr.iso_code, p.account_id, acc.name, accr.iso_code, p.quantity \
  FROM positions p \
  JOIN securities sec ON sec.id = p.security_id \
  LEFT JOIN currencies cr ON cr.id = sec.currency_id \
  LEFT JOIN accounts acc ON acc.id = p.account_id \
  LEFT JOIN currencies accr ON accr.id = acc.currency_id";

fn position_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedPosition> {
    Ok(OwnedPosition {
        id: row.get(0)?,
        source_id: row.get(1)?,
        security_id: row.get(2)?,
        security_name: row.get(3)?,
        security_symbol: row.get(4)?,
        currency_iso: row.get(5)?,
        account_id: row.get(6)?,
        account_name: row.get(7)?,
        account_currency_iso: row.get(8)?,
        quantity: row.get(9)?,
    })
}

fn fetch_position(conn: &Connection, id: i64) -> Result<OwnedPosition> {
    // Re-uses the read model verbatim (one SELECT, no drift between
    // list and detail); the inner alias is not visible outside, so
    // the bound column is the bare name (the budget idiom).
    let sql = format!("SELECT * FROM ({POSITIONS_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], position_from_row)
        .map_err(map_err)
}

/// The portfolio valuation query (Task 012 / VAL-001): every position
/// with its last-valid-quote pick — the newest observation dated on
/// or before `?1`, flagged fresh against `date(?1, ?2)` — its
/// security's cost basis (investment details, buys minus sells by the
/// transaction sign) and the total quantity per security (the cost
/// allocation denominator). Account-less positions sort last; groups
/// are contiguous by construction.
const PORTFOLIO_SELECT: &str = "WITH latest_quote AS ( \
       SELECT po.security_id, po.date, po.price_minor, po.source, \
              (po.date >= date(?1, ?2)) AS fresh \
         FROM price_observations po \
        WHERE po.date <= ?1 \
          AND po.date = (SELECT MAX(po2.date) \
                           FROM price_observations po2 \
                          WHERE po2.security_id = po.security_id \
                            AND po2.date <= ?1) \
     ), \
     cost AS ( \
       SELECT t.security_id, \
              SUM(CASE WHEN t.amount_minor < 0 \
                       THEN d.price_minor * d.quantity \
                       WHEN t.amount_minor > 0 \
                       THEN -(d.price_minor * d.quantity) \
                       ELSE 0 END) AS cost_minor \
         FROM investment_details d \
         JOIN transactions t ON t.id = d.transaction_id \
        WHERE t.security_id IS NOT NULL \
        GROUP BY t.security_id \
     ), \
     qty AS ( \
       SELECT security_id, SUM(quantity) AS qty_total \
         FROM positions GROUP BY security_id \
     ) \
     SELECT p.id, p.security_id, sec.name, sec.symbol, cr.iso_code, \
            sec.currency_id, p.account_id, acc.name, accr.iso_code, \
            accr.id, p.quantity, lq.date, lq.price_minor, lq.source, \
            lq.fresh, c.cost_minor, q.qty_total \
       FROM positions p \
       JOIN securities sec ON sec.id = p.security_id \
       LEFT JOIN currencies cr ON cr.id = sec.currency_id \
       LEFT JOIN accounts acc ON acc.id = p.account_id \
       LEFT JOIN currencies accr ON accr.id = acc.currency_id \
       LEFT JOIN latest_quote lq ON lq.security_id = p.security_id \
       LEFT JOIN cost c ON c.security_id = p.security_id \
       LEFT JOIN qty q ON q.security_id = p.security_id \
      ORDER BY (p.account_id IS NULL), acc.name, sec.name, p.id";

/// One raw row of [`PORTFOLIO_SELECT`] (private: [`build_portfolio_item`]
/// turns it into a [`PortfolioItem`]).
struct PortfolioRow {
    position_id: i64,
    security_id: i64,
    security_name: String,
    symbol: Option<String>,
    // Column 4 (`cr.iso_code`) is intentionally not mapped: the
    // valuation only needs the currency *ids* (the group carries the
    // ISO for display).
    currency_id: Option<i64>,
    account_id: Option<i64>,
    account_name: Option<String>,
    account_currency_iso: Option<String>,
    account_currency_id: Option<i64>,
    quantity: f64,
    quote_date: Option<String>,
    quote_price_minor: Option<i64>,
    quote_source: Option<i64>,
    fresh: Option<i64>,
    cost_minor: Option<f64>,
    qty_total: Option<f64>,
}

fn portfolio_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PortfolioRow> {
    Ok(PortfolioRow {
        position_id: row.get(0)?,
        security_id: row.get(1)?,
        security_name: row.get(2)?,
        symbol: row.get(3)?,
        currency_id: row.get(5)?,
        account_id: row.get(6)?,
        account_name: row.get(7)?,
        account_currency_iso: row.get(8)?,
        account_currency_id: row.get(9)?,
        quantity: row.get(10)?,
        quote_date: row.get(11)?,
        quote_price_minor: row.get(12)?,
        quote_source: row.get(13)?,
        fresh: row.get(14)?,
        cost_minor: row.get(15)?,
        qty_total: row.get(16)?,
    })
}

/// The FX rate map (Task 012 / VAL-001, extracted for the holdings
/// assembly — one implementation, two consumers): the rates dated on
/// or before `as_of`, ordered ascending so the newest effective date
/// overwrites the map entry (last-valid-rate, the same rule as the
/// quotes).
fn fx_rate_map(conn: &Connection, as_of: &str) -> Result<BTreeMap<(i64, i64), f64>> {
    let mut fx: BTreeMap<(i64, i64), f64> = BTreeMap::new();
    let mut stmt = conn
        .prepare(
            "SELECT f.from_currency_id, f.to_currency_id, f.rate \
               FROM fx_rates f \
              WHERE f.effective_date <= ?1 \
              ORDER BY f.effective_date",
        )
        .map_err(map_err)?;
    let rows = stmt
        .query_map(params![as_of], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, f64>(2)?,
            ))
        })
        .map_err(map_err)?;
    for row in rows {
        let (from, to, rate) = row.map_err(map_err)?;
        fx.insert((from, to), rate);
    }
    Ok(fx)
}

/// The FX conversion into the reporting currency (the Task 012 rule,
/// extracted for the holdings assembly — one implementation, two
/// consumers): same currency needs no rate; otherwise the newest
/// rate ≤ `as_of`, direct (divide) or reversed (multiply). `None`
/// when either currency is unknown or no rate resolves.
fn convert_fx(
    value: Option<&Amount>,
    from: Option<i64>,
    to: Option<i64>,
    fx: &BTreeMap<(i64, i64), f64>,
) -> Option<Amount> {
    let (v, sec_cur, acc_cur) = (value?, from?, to?);
    let minor = v.minor_units() as f64;
    if acc_cur == sec_cur {
        return Some(*v);
    }
    match (fx.get(&(acc_cur, sec_cur)), fx.get(&(sec_cur, acc_cur))) {
        (Some(&rate), _) if rate > 0.0 => Some(Amount((minor / rate).round() as i64)),
        (None, Some(&rate)) if rate > 0.0 => Some(Amount((minor * rate).round() as i64)),
        _ => None,
    }
}

/// Assembles one [`PortfolioItem`] from a raw valuation row: the
/// quote rule's pick with its freshness, the market value, the
/// proportionally allocated acquisition cost, the unrealised gain and
/// the FX conversion (the rate map holds the newest rate ≤ `as_of`
/// per (from, to) currency pair).
fn build_portfolio_item(r: &PortfolioRow, fx: &BTreeMap<(i64, i64), f64>) -> PortfolioItem {
    let quote = match (&r.quote_date, r.quote_price_minor) {
        (Some(date), Some(price_minor)) => Some(SecurityQuote {
            price: Amount(price_minor),
            date: date.clone(),
            source: r.quote_source,
        }),
        _ => None,
    };
    let quote_status = match (&quote, r.fresh) {
        (Some(_), Some(1)) => QuoteStatus::Fresh,
        (Some(_), _) => QuoteStatus::Stale,
        (None, _) => QuoteStatus::Missing,
    };
    // Market value: quantity × quote price in the security's
    // currency. A zero quantity is honestly zero — T10's "never
    // silently zero" is about the missing-quote case.
    let value = quote
        .as_ref()
        .map(|q| Amount((r.quantity * q.price.minor_units() as f64).round() as i64));
    // Allocated acquisition cost: the security's cost basis split
    // across its positions by quantity; a zero total quantity (the
    // real export's SOQ rows are all 0.0) allocates nothing.
    let cost = match (r.cost_minor, r.qty_total) {
        (Some(cost_minor), Some(qty_total)) if qty_total > 0.0 => {
            Some(Amount((cost_minor * (r.quantity / qty_total)).round() as i64))
        }
        _ => None,
    };
    let gain = match (value.as_ref(), cost.as_ref()) {
        (Some(v), Some(c)) => Some(Amount(v.minor_units() - c.minor_units())),
        _ => None,
    };
    // FX conversion into the account currency (the shared helper —
    // one implementation, the portfolio and the holdings consumers).
    let converted = convert_fx(value.as_ref(), r.currency_id, r.account_currency_id, fx);
    let fx_missing = value.is_some()
        && r.currency_id.is_some()
        && r.account_currency_id.is_some()
        && converted.is_none();
    PortfolioItem {
        position_id: r.position_id,
        security_id: r.security_id,
        security_name: r.security_name.clone(),
        symbol: r.symbol.clone(),
        quantity: r.quantity,
        quote_status,
        quote,
        value,
        cost,
        gain,
        converted_value: converted,
        fx_missing,
    }
}

/// The price-observations read model: the security name/symbol
/// resolved (never invented).
const PRICE_OBSERVATIONS_SELECT: &str = "SELECT po.id, po.source_id, po.security_id, \
       sec.name, sec.symbol, po.date, po.price_minor, po.source, \
       po.observed_at, po.retrieved_at, po.previous_close_minor, po.provider_key \
  FROM price_observations po \
  JOIN securities sec ON sec.id = po.security_id";

fn observation_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedPriceObservation> {
    Ok(OwnedPriceObservation {
        id: row.get(0)?,
        source_id: row.get(1)?,
        security_id: row.get(2)?,
        security_name: row.get(3)?,
        symbol: row.get(4)?,
        date: row.get(5)?,
        price: Amount(row.get(6)?),
        source: row.get(7)?,
        observed_at: row.get(8)?,
        retrieved_at: row.get(9)?,
        previous_close: row.get::<_, Option<i64>>(10)?.map(Amount),
        provider_key: row.get(11)?,
    })
}

fn fetch_observation(conn: &Connection, id: i64) -> Result<OwnedPriceObservation> {
    let sql = format!("SELECT * FROM ({PRICE_OBSERVATIONS_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], observation_from_row)
        .map_err(map_err)
}

/// The investment-transactions read model (Task 012 / INV-001): the
/// transaction's own ledger fields plus its `TRN_INV` details, the
/// account currency resolved.
const INVESTMENT_TRANSACTIONS_SELECT: &str = "SELECT t.id, t.source_id, t.date, t.memo, \
       t.amount_minor, cr.iso_code, d.price_minor, d.quantity, d.commission_minor, d.lot, \
       (SELECT COUNT(*) \
          FROM transfers x \
          JOIN transactions t2 ON t2.id = x.to_transaction_id \
          JOIN investment_details d2 ON d2.transaction_id = t2.id \
         WHERE x.from_transaction_id = t.id \
           AND t2.security_id = t.security_id) AS in_pair_ok, \
       (SELECT COUNT(*) \
          FROM transfers x \
          JOIN transactions t2 ON t2.id = x.from_transaction_id \
          JOIN investment_details d2 ON d2.transaction_id = t2.id \
         WHERE x.to_transaction_id = t.id \
           AND t2.security_id = t.security_id) AS out_pair_ok \
  FROM investment_details d \
  JOIN transactions t ON t.id = d.transaction_id \
  LEFT JOIN accounts acc ON acc.id = t.account_id \
  LEFT JOIN currencies cr ON cr.id = acc.currency_id";

fn investment_tx_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedInvestmentTransaction> {
    let in_pair_ok: i64 = row.get(10)?;
    let out_pair_ok: i64 = row.get(11)?;
    let amount_minor: i64 = row.get(4)?;
    // The replay's derivation (issue #9): the transfer pair wins over
    // the amount sign, the sign wins over the buy default (a zero
    // amount is a buy). Both legs of a pair are transfers — the pair
    // moves the lots between accounts, it is neither purchase nor
    // sale, and the history chart's markers key on the kind.
    let kind = if in_pair_ok > 0 || out_pair_ok > 0 {
        "transfer"
    } else if amount_minor > 0 {
        "sell"
    } else {
        "buy"
    };
    Ok(OwnedInvestmentTransaction {
        transaction_id: row.get(0)?,
        source_id: row.get(1)?,
        date: row.get(2)?,
        memo: row.get(3)?,
        amount: Amount(amount_minor),
        currency_iso: row.get(5)?,
        price: Amount(row.get(6)?),
        quantity: row.get(7)?,
        commission: row.get::<_, Option<i64>>(8)?.map(Amount),
        lot: row.get(9)?,
        kind: kind.to_string(),
    })
}

/// The own-id guards of the position/observation writes (Task 012):
/// a PATCH/DELETE on an unknown handle is `not_found` → 404 (the
/// accounts/categories spelling — the id is the resource itself).
fn require_position(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row("SELECT COUNT(*) FROM positions WHERE id = ?", params![id], |r| {
            r.get(0)
        })
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("position {id}")));
    }
    Ok(())
}

fn require_observation(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM price_observations WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("price observation {id}")));
    }
    Ok(())
}

// -- Holdings & the lot replay (EPIC #3 / issue #6, ADR-030) ----------------

/// The lot-replay event stream: every ledger transaction carrying
/// investment details, with its transfer-pair resolution pre-computed
/// in SQL (`to_account_id` = the counterpart leg's account,
/// `out_pair_ok`/`in_pair_ok` = the counterpart leg carries the same
/// security's details). The engine consumes the resolved
/// [`LotEvent`]s **in this order** — the timeline is the SQL's
/// `(date IS NULL)`-last, `date`, `id` ordering (the register's
/// chronology, reversed).
const HOLDINGS_EVENTS_SELECT: &str = "SELECT t.id, t.date, t.account_id, t.security_id, \
       t.amount_minor, d.price_minor, d.quantity, d.commission_minor, \
       (SELECT t2.account_id \
          FROM transfers x \
          JOIN transactions t2 ON t2.id = x.to_transaction_id \
         WHERE x.from_transaction_id = t.id) AS to_account_id, \
       (SELECT COUNT(*) \
          FROM transfers x \
          JOIN transactions t2 ON t2.id = x.to_transaction_id \
          JOIN investment_details d2 ON d2.transaction_id = t2.id \
         WHERE x.from_transaction_id = t.id \
           AND t2.security_id = t.security_id) AS out_pair_ok, \
       (SELECT COUNT(*) \
          FROM transfers x \
          JOIN transactions t2 ON t2.id = x.from_transaction_id \
          JOIN investment_details d2 ON d2.transaction_id = t2.id \
         WHERE x.to_transaction_id = t.id \
           AND t2.security_id = t.security_id) AS in_pair_ok \
  FROM transactions t \
  JOIN investment_details d ON d.transaction_id = t.id \
 WHERE t.security_id IS NOT NULL \
 ORDER BY (t.date IS NULL), t.date, t.id";

/// Resolves one event row into its [`LotEvent`] (or `None` when the
/// row is a transfer's `to` leg — the `from` leg's transfer covers
/// it, so no transaction is ever counted twice). The pair wins over
/// the amount sign; the sign wins over the buy default (a zero amount
/// is a buy — the documented tiebreak).
fn event_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<LotEvent>> {
    let in_pair_ok: i64 = row.get(10)?;
    if in_pair_ok > 0 {
        return Ok(None);
    }
    let out_pair_ok: i64 = row.get(9)?;
    let to_account_id: Option<i64> = row.get(8)?;
    let amount_minor: i64 = row.get(4)?;
    let txn = LotTxn {
        transaction_id: row.get(0)?,
        date: row.get(1)?,
        account_id: row.get(2)?,
        security_id: row.get(3)?,
        quantity: row.get(6)?,
        price_minor: row.get(5)?,
        commission_minor: row.get(7)?,
    };
    if out_pair_ok > 0 {
        return Ok(Some(LotEvent::Transfer { txn, to_account_id }));
    }
    Ok(Some(if amount_minor > 0 {
        LotEvent::Sell(txn)
    } else {
        LotEvent::Buy(txn)
    }))
}

/// A security's display/valuation metadata (the holdings assembly's
/// denormalisation source: names, currency ids/ISOs, bond fields).
struct SecurityMeta {
    name: String,
    symbol: Option<String>,
    currency_iso: Option<String>,
    currency_id: Option<i64>,
    /// True = the security carries bond fields (maturity/coupon): the
    /// share formula is indicative, the non-linear valuation is not
    /// modelled (issue #6's "do not apply blindly" rule).
    nonlinear: bool,
}

fn security_meta_map(conn: &Connection) -> Result<BTreeMap<i64, SecurityMeta>> {
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.name, s.symbol, cr.iso_code, s.currency_id, \
                    s.maturity_date, s.coupon_rate \
               FROM securities s \
               LEFT JOIN currencies cr ON cr.id = s.currency_id",
        )
        .map_err(map_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<f64>>(6)?,
            ))
        })
        .map_err(map_err)?;
    let mut map = BTreeMap::new();
    for row in rows {
        let (id, name, symbol, currency_iso, currency_id, maturity_date, coupon_rate) =
            row.map_err(map_err)?;
        let nonlinear = maturity_date.is_some() || coupon_rate.unwrap_or(0.0) > 0.0;
        map.insert(
            id,
            SecurityMeta {
                name,
                symbol,
                currency_iso,
                currency_id,
                nonlinear,
            },
        );
    }
    Ok(map)
}

/// An account's display/valuation metadata (same role for the
/// reporting-currency side).
struct AccountMeta {
    id: i64,
    name: String,
    currency_iso: Option<String>,
    currency_id: Option<i64>,
}

fn account_meta_map(conn: &Connection) -> Result<BTreeMap<i64, AccountMeta>> {
    let mut stmt = conn
        .prepare(
            "SELECT a.id, a.name, cr.iso_code, a.currency_id \
               FROM accounts a \
               LEFT JOIN currencies cr ON cr.id = a.currency_id",
        )
        .map_err(map_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<i64>>(3)?,
            ))
        })
        .map_err(map_err)?;
    let mut map = BTreeMap::new();
    for row in rows {
        let (id, name, currency_iso, currency_id) = row.map_err(map_err)?;
        map.insert(id, AccountMeta { id, name, currency_iso, currency_id });
    }
    Ok(map)
}

/// The last-valid quote **plus its previous observation** per
/// security (the daily price change's denominator — issue #6's
/// formula). The freshness flag is computed in SQL against
/// `date(?1, ?2)`, the same rule [`PORTFOLIO_SELECT`] applies.
struct QuotePick {
    date: String,
    price_minor: i64,
    source: Option<i64>,
    fresh: bool,
    previous_price_minor: Option<i64>,
}

fn quote_pick_map(conn: &Connection, as_of: &str) -> Result<BTreeMap<i64, QuotePick>> {
    let stale_modifier = format!("-{STALE_QUOTE_DAYS} days");
    let mut stmt = conn
        .prepare(
            "WITH ranked AS ( \
               SELECT po.security_id, po.date, po.price_minor, po.source, \
                      (po.date >= date(?1, ?2)) AS fresh, \
                      ROW_NUMBER() OVER (PARTITION BY po.security_id \
                                         ORDER BY po.date DESC, po.id DESC) AS rn \
                 FROM price_observations po \
                WHERE po.date <= ?1 \
             ) \
             SELECT security_id, date, price_minor, source, fresh, rn \
               FROM ranked \
              WHERE rn <= 2 \
              ORDER BY security_id, rn",
        )
        .map_err(map_err)?;
    let rows = stmt
        .query_map(params![as_of, stale_modifier], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, Option<i64>>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
            ))
        })
        .map_err(map_err)?;
    let mut map: BTreeMap<i64, QuotePick> = BTreeMap::new();
    for row in rows {
        let (security_id, date, price_minor, source, fresh, rn) = row.map_err(map_err)?;
        if rn == 1 {
            map.insert(
                security_id,
                QuotePick {
                    date,
                    price_minor,
                    source,
                    fresh: fresh != 0,
                    previous_price_minor: None,
                },
            );
        } else if let Some(pick) = map.get_mut(&security_id) {
            pick.previous_price_minor = Some(price_minor);
        }
    }
    Ok(map)
}

/// Dividends/coupons per `(security, account)`: the security's
/// transactions **without** investment details (Money's sign
/// convention — income positive). Grouped in SQL; a position whose
/// account is unknown gets `None` (never attributed by guesswork).
fn income_map(conn: &Connection) -> Result<BTreeMap<(i64, i64), i64>> {
    let mut stmt = conn
        .prepare(
            "SELECT t.security_id, t.account_id, SUM(t.amount_minor) \
               FROM transactions t \
              WHERE t.security_id IS NOT NULL \
                AND NOT EXISTS (SELECT 1 FROM investment_details d \
                                 WHERE d.transaction_id = t.id) \
              GROUP BY t.security_id, t.account_id",
        )
        .map_err(map_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(map_err)?;
    let mut map = BTreeMap::new();
    for row in rows {
        let (security_id, account_id, sum) = row.map_err(map_err)?;
        map.insert((security_id, account_id), sum);
    }
    Ok(map)
}

/// Sums `Option<Amount>`s with None-propagation (a figure missing on
/// any feeding row stays `None` on the consolidated row — the
/// partial coverage is disclosed by `complete`, never invented). An
/// **empty** input is `None`, not zero: the totals' "no comparable
/// position" verdict must not read as a 0.00 figure.
fn sum_options(values: impl Iterator<Item = Option<Amount>>) -> Option<Amount> {
    let mut total: i64 = 0;
    let mut any = false;
    for v in values {
        total += v?.minor_units();
        any = true;
    }
    if any {
        Some(Amount(total))
    } else {
        None
    }
}

/// Assembles one [`HoldingPosition`] — the single valuation core of
/// the report (the share formula of issue #6): market value = held
/// quantity × quote price; unrealised = value − cost; gain % =
/// unrealised / cost × 100; daily change = (latest − previous) /
/// previous × 100. The ledger and the fallback differ only in their
/// inputs (`cost`, `from_ledger`, `realised`) — the fallback's
/// `complete` is always false (ADR-030: flagged, never silently
/// mixed with replayed lots).
#[allow(clippy::too_many_arguments)]
fn assemble_position(
    security_id: i64,
    quantity: f64,
    cost: Option<Amount>,
    from_ledger: bool,
    realised: Option<Amount>,
    sec: &SecurityMeta,
    acc: Option<&AccountMeta>,
    quotes: &BTreeMap<i64, QuotePick>,
    income: &BTreeMap<(i64, i64), i64>,
    fx: &BTreeMap<(i64, i64), f64>,
) -> HoldingPosition {
    let pick = quotes.get(&security_id);
    let quote = pick.map(|p| SecurityQuote {
        price: Amount(p.price_minor),
        date: p.date.clone(),
        source: p.source,
    });
    let quote_status = match pick {
        Some(p) if p.fresh => QuoteStatus::Fresh,
        Some(_) => QuoteStatus::Stale,
        None => QuoteStatus::Missing,
    };
    let value = pick
        .map(|p| Amount((quantity * p.price_minor as f64).round() as i64));
    let unrealised = match (value.as_ref(), cost.as_ref()) {
        (Some(v), Some(c)) => Some(Amount(v.minor_units() - c.minor_units())),
        _ => None,
    };
    let unrealised_pct = match (unrealised.as_ref(), cost.as_ref()) {
        (Some(u), Some(c)) if c.minor_units() != 0 => {
            Some(u.minor_units() as f64 / c.minor_units() as f64 * 100.0)
        }
        _ => None,
    };
    let daily_change_pct = pick
        .filter(|p| p.previous_price_minor.map_or(false, |prev| prev > 0))
        .map(|p| {
            let prev = p.previous_price_minor.unwrap_or(0) as f64;
            (p.price_minor as f64 - prev) / prev * 100.0
        });
    // Income: attributed per account — an account-less position gets
    // `None` (the query cannot attribute it), a tied one a **known
    // zero** when no dividend/coupon transaction exists.
    let income_amount =
        acc.map(|a| Amount(income.get(&(security_id, a.id)).copied().unwrap_or(0)));
    let acc_cur = acc.and_then(|a| a.currency_id);
    let converted_value = convert_fx(value.as_ref(), sec.currency_id, acc_cur, fx);
    let converted_cost = convert_fx(cost.as_ref(), sec.currency_id, acc_cur, fx);
    let fx_missing = value.is_some() && sec.currency_id.is_some() && acc_cur.is_some() && converted_value.is_none();
    HoldingPosition {
        security_id,
        security_name: sec.name.clone(),
        symbol: sec.symbol.clone(),
        currency_iso: sec.currency_iso.clone(),
        account_id: acc.map(|a| a.id),
        account_name: acc.map(|a| a.name.clone()),
        account_currency_iso: acc.and_then(|a| a.currency_iso.clone()),
        quantity,
        cost,
        quote,
        quote_status,
        value,
        unrealised,
        unrealised_pct,
        daily_change_pct,
        realised,
        income: income_amount,
        converted_value,
        converted_cost,
        fx_missing,
        from_ledger,
        nonlinear: sec.nonlinear,
        complete: from_ledger && value.is_some() && cost.is_some() && converted_value.is_some(),
    }
}

/// The consolidated per-security view (issue #6's consolidated
/// view): same-security rows share the quote currency, so the sums
/// are currency-safe. `daily_change_pct` is taken from any row (the
/// quote is per security). Ordered by security name.
fn consolidate(positions: &[HoldingPosition]) -> Vec<ConsolidatedHolding> {
    let mut by_security: BTreeMap<i64, Vec<&HoldingPosition>> = BTreeMap::new();
    for p in positions {
        by_security.entry(p.security_id).or_default().push(p);
    }
    let mut out: Vec<ConsolidatedHolding> = Vec::new();
    for (security_id, rows) in by_security {
        let first = &rows[0];
        let quantity: f64 = rows.iter().map(|p| p.quantity).sum();
        let cost = sum_options(rows.iter().map(|p| p.cost.clone()));
        let value = sum_options(rows.iter().map(|p| p.value.clone()));
        let unrealised = match (value.as_ref(), cost.as_ref()) {
            (Some(v), Some(c)) => Some(Amount(v.minor_units() - c.minor_units())),
            _ => None,
        };
        let unrealised_pct = match (unrealised.as_ref(), cost.as_ref()) {
            (Some(u), Some(c)) if c.minor_units() != 0 => {
                Some(u.minor_units() as f64 / c.minor_units() as f64 * 100.0)
            }
            _ => None,
        };
        out.push(ConsolidatedHolding {
            security_id,
            security_name: first.security_name.clone(),
            symbol: first.symbol.clone(),
            currency_iso: first.currency_iso.clone(),
            quantity,
            cost,
            value,
            unrealised,
            unrealised_pct,
            daily_change_pct: first.daily_change_pct,
            realised: sum_options(rows.iter().map(|p| p.realised.clone())),
            income: sum_options(rows.iter().map(|p| p.income.clone())),
            accounts: rows.len(),
            from_ledger: rows.iter().all(|p| p.from_ledger),
            nonlinear: rows.iter().any(|p| p.nonlinear),
            complete: rows.iter().all(|p| p.complete),
        });
    }
    out.sort_by(|a, b| a.security_name.cmp(&b.security_name));
    out
}

/// The cost-weighted totals (issue #6's pinned example's **−3%**):
/// only *comparable* positions — valued, costed and converted — feed
/// `market_value` / `invested_cost` / `unrealised`, and
/// `unrealised_pct` = `unrealised / invested_cost × 100` (never the
/// simple mean of per-position percentages). `realised`/`income` sum
/// **every** ledger key (a closed position's gains are retained),
/// converting each where the rate resolves and falling back to the
/// raw figure otherwise (the Task 009 unconverted-mix policy).
fn totals(
    positions: &[HoldingPosition],
    securities: &BTreeMap<i64, SecurityMeta>,
    accounts: &BTreeMap<i64, AccountMeta>,
    fx: &BTreeMap<(i64, i64), f64>,
) -> PortfolioTotals {
    let comparable: Vec<&HoldingPosition> = positions
        .iter()
        .filter(|p| p.value.is_some() && p.cost.is_some() && p.converted_value.is_some())
        .collect();
    let market_value = sum_options(comparable.iter().map(|p| p.converted_value.clone()));
    let invested_cost = sum_options(comparable.iter().map(|p| p.converted_cost.clone()));
    let unrealised = match (market_value.as_ref(), invested_cost.as_ref()) {
        (Some(v), Some(c)) => Some(Amount(v.minor_units() - c.minor_units())),
        _ => None,
    };
    let unrealised_pct = match (unrealised.as_ref(), invested_cost.as_ref()) {
        (Some(u), Some(c)) if c.minor_units() != 0 => {
            Some(u.minor_units() as f64 / c.minor_units() as f64 * 100.0)
        }
        _ => None,
    };
    let sum_with_conversion = |pick: fn(&HoldingPosition) -> Option<Amount>| -> Option<Amount> {
        let mut total: i64 = 0;
        let mut any = false;
        for p in positions {
            let Some(v) = pick(p) else { continue };
            let from = securities.get(&p.security_id).and_then(|s| s.currency_id);
            let to = p
                .account_id
                .and_then(|id| accounts.get(&id))
                .and_then(|a| a.currency_id);
            match convert_fx(Some(&v), from, to, fx) {
                Some(converted) => total += converted.minor_units(),
                None => total += v.minor_units(), // the unconverted-mix fallback
            }
            any = true;
        }
        if any {
            Some(Amount(total))
        } else {
            None
        }
    };
    let positions_count = positions.len();
    let comparable_count = comparable.len();
    PortfolioTotals {
        market_value,
        invested_cost,
        unrealised,
        unrealised_pct,
        realised: sum_with_conversion(|p| p.realised.clone()),
        income: sum_with_conversion(|p| p.income.clone()),
        positions: positions_count,
        comparable: comparable_count,
        complete: comparable_count == positions_count,
    }
}

/// Trims an optional name; an empty/whitespace name stores `NULL`
/// (the UI renders the fallback «Budget N» — never a blank row).
fn trim_to_null(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// The number of calendar months a period **touches** (inclusive):
/// `2026-01-15 → 2026-03-10` spans 3 (a monthly plan pays three
/// times). Both dates are ISO-shaped (validated upstream); the
/// formula is pure calendar arithmetic, no crate.
fn months_spanned(start: &str, end: &str) -> i64 {
    let y1: i64 = start[..4].parse().unwrap_or(0);
    let m1: i64 = start[5..7].parse().unwrap_or(0);
    let y2: i64 = end[..4].parse().unwrap_or(0);
    let m2: i64 = end[5..7].parse().unwrap_or(0);
    ((y2 * 12 + m2) - (y1 * 12 + m1)).max(0) + 1
}

/// The owned-accounts read model: joins the currency **source handle**
/// and ISO code (never invented: `NULL` stays `NULL`) and computes
/// balance/count per account in one grouped aggregate.
const ACCOUNTS_SELECT: &str = "SELECT a.id, a.source_id, a.name, c.source_id, c.iso_code, \
       a.account_kind, a.institution, a.icon_id, a.icon_color, \
       a.closed, a.closed_on, \
       COALESCE(SUM(t.amount_minor), 0), COUNT(t.id), c.id, \
       a.customer_ref, a.credit_limit_minor, a.opening_balance_minor \
  FROM accounts a \
  LEFT JOIN currencies c ON c.id = a.currency_id \
  LEFT JOIN transactions t ON t.account_id = a.id \
  GROUP BY a.id, a.source_id, a.name, c.source_id, c.iso_code, c.id, \
           a.account_kind, a.institution, a.icon_id, a.icon_color, \
           a.closed, a.closed_on, a.customer_ref, a.credit_limit_minor, \
           a.opening_balance_minor \
  ORDER BY a.name COLLATE NOCASE, a.id";

fn account_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedAccount> {
    let kind: String = row.get(5)?;
    // The CHECK constraint confines the column to the five spellings;
    // the fallthrough keeps a corrupted row honest instead of panicking.
    let account_kind = match kind.as_str() {
        "cash" => AccountKind::Cash,
        "credit" => AccountKind::Credit,
        "investment" => AccountKind::Investment,
        "other" => AccountKind::Other,
        _ => AccountKind::Bank,
    };
    Ok(OwnedAccount {
        id: row.get(0)?,
        source_id: row.get(1)?,
        name: row.get(2)?,
        currency_id: row.get(3)?,
        currency_iso: row.get(4)?,
        account_kind,
        institution: row.get(6)?,
        icon_id: row.get(7)?,
        icon_color: row.get(8)?,
        closed: row.get::<_, i64>(9)? != 0,
        closed_on: row.get(10)?,
        balance: Amount(row.get(11)?),
        transactions: row.get(12)?,
        currency_owned_id: row.get(13)?,
        customer_ref: row.get(14)?,
        credit_limit: row.get::<_, Option<i64>>(15)?.map(Amount),
        opening_balance: row.get::<_, Option<i64>>(16)?.map(Amount),
    })
}

fn fetch_account(conn: &Connection, id: i64) -> Result<OwnedAccount> {
    // Re-uses the read model verbatim (one SELECT, no drift between
    // list and detail); `id` is bound, not interpolated.
    let sql = format!("SELECT * FROM ({ACCOUNTS_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], |row| account_from_row(row))
        .map_err(map_err)
}

fn require_account(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row("SELECT COUNT(*) FROM accounts WHERE id = ?", params![id], |r| {
            r.get(0)
        })
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("account {id}")));
    }
    Ok(())
}

// -- Categories & payees helpers (Task 008) ----------------------------------

/// The owned categories read model (Task 008, extended by issue #28):
/// provenance `source_id`, the group assignment and the
/// referencing-transaction count (the delete policy) travel with the
/// row, exactly like the accounts' balance.
const CATEGORIES_SELECT: &str = "SELECT c.id, c.source_id, c.name, c.parent_id, c.level, c.tax, \
       c.group_id, \
       (SELECT COUNT(*) FROM transactions t WHERE t.category_id = c.id) \
  FROM categories c ORDER BY c.name COLLATE NOCASE, c.id";

/// The owned groups read model (issue #28): provenance `source_id`,
/// the **direct-member** category count and the transaction count on
/// those members — no subtree roll-up, so a parent's transactions are
/// never double-counted through its children (the acceptance case).
const GROUPS_SELECT: &str = "SELECT g.id, g.source_id, g.name, \
       (SELECT COUNT(*) FROM categories c WHERE c.group_id = g.id), \
       (SELECT COUNT(*) FROM transactions t \
         WHERE t.category_id IN (SELECT id FROM categories WHERE group_id = g.id)) \
  FROM category_groups g ORDER BY g.name COLLATE NOCASE, g.id";

/// The owned payees read model (Task 008): provenance `source_id`, the
/// `PAY.fHidden` flag and the referencing-transaction count.
const PAYEES_SELECT: &str = "SELECT p.id, p.source_id, p.name, p.hidden, \
       (SELECT COUNT(*) FROM transactions t WHERE t.payee_id = p.id) \
  FROM payees p ORDER BY p.name COLLATE NOCASE, p.id";

fn category_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedCategory> {
    Ok(OwnedCategory {
        id: row.get(0)?,
        source_id: row.get(1)?,
        name: row.get(2)?,
        parent_id: row.get(3)?,
        level: row.get(4)?,
        tax: row.get::<_, i64>(5)? != 0,
        group_id: row.get(6)?,
        transaction_count: row.get(7)?,
    })
}

fn group_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedGroup> {
    Ok(OwnedGroup {
        id: row.get(0)?,
        source_id: row.get(1)?,
        name: row.get(2)?,
        category_count: row.get(3)?,
        transaction_count: row.get(4)?,
    })
}

fn payee_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedPayee> {
    Ok(OwnedPayee {
        id: row.get(0)?,
        source_id: row.get(1)?,
        name: row.get(2)?,
        hidden: row.get::<_, i64>(3)? != 0,
        transaction_count: row.get(4)?,
    })
}

/// Re-uses the read model verbatim (one SELECT, no drift between list
/// and detail); `id` is bound, not interpolated (the accounts idiom).
fn fetch_category(conn: &Connection, id: i64) -> Result<OwnedCategory> {
    let sql = format!("SELECT * FROM ({CATEGORIES_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], category_from_row)
        .map_err(map_err)
}

/// The same idiom for the groups (issue #28).
fn fetch_group(conn: &Connection, id: i64) -> Result<OwnedGroup> {
    let sql = format!("SELECT * FROM ({GROUPS_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], group_from_row)
        .map_err(map_err)
}

fn fetch_payee(conn: &Connection, id: i64) -> Result<OwnedPayee> {
    let sql = format!("SELECT * FROM ({PAYEES_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], payee_from_row)
        .map_err(map_err)
}

fn require_category(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM categories WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("category {id}")));
    }
    Ok(())
}

/// The parent handle of a category input, when set, must exist.
fn require_category_parent(conn: &Connection, parent: Option<i64>) -> Result<()> {
    if let Some(pid) = parent {
        require_category(&conn, pid)?;
    }
    Ok(())
}

fn require_group(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM category_groups WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("group {id}")));
    }
    Ok(())
}

/// The group handle of a category input, when set, must exist — the
/// currency family (`require_ref` → `InvalidParameter` → 400), while
/// the parent handle stays the 404 family (documented inconsistency).
fn require_category_group(conn: &Connection, group: Option<i64>) -> Result<()> {
    if let Some(gid) = group {
        require_ref(conn, "category_groups", gid, "group")?;
    }
    Ok(())
}

fn require_payee(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM payees WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("payee {id}")));
    }
    Ok(())
}

/// Shared name validation: trimmed, non-empty (the accounts idiom).
fn validate_name(raw: &str) -> Result<String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(Error::InvalidParameter("name must not be empty".into()));
    }
    Ok(name.to_string())
}

/// Recomputes `categories.level` for the whole hierarchy: roots are
/// `COALESCE(level, 0)`, every descendant one deeper. Runs after every
/// create/parent-move so a user-created subtree is consistent even
/// though the insert seeds `NULL` (the ETL-seeded rows already carry
/// their source levels and are unchanged by it).
fn recompute_levels(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "WITH roots(id, lvl) AS ( \
            SELECT id, COALESCE(level, 0) FROM categories WHERE parent_id IS NULL \
            UNION ALL \
            SELECT c.id, roots.lvl + 1 FROM categories c JOIN roots ON c.parent_id = roots.id \
         ) \
         UPDATE categories SET level = roots.lvl FROM roots \
         WHERE categories.id = roots.id",
    )
    .map_err(map_err)
}

/// True when `candidate` sits inside the subtree rooted at `id`
/// (walking parents upward). Used by the parent-move cycle guard; the
/// depth guard only fires on a corrupted hierarchy.
fn subtree_contains(conn: &Connection, id: i64, candidate: i64) -> Result<bool> {
    let mut current = candidate;
    for _ in 0..1000 {
        let parent: Option<i64> = conn
            .query_row(
                "SELECT parent_id FROM categories WHERE id = ?",
                params![current],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        match parent {
            None => return Ok(false),
            Some(p) if p == id => return Ok(true),
            Some(p) => current = p,
        }
    }
    Err(Error::Database("category hierarchy is cyclic".into()))
}

// -- Classifications helpers (issue #30) --------------------------------------

/// The owned classifications read model: provenance `source_id`, the
/// positional `slot` (CT.ctid when 1|2, else the rank among the source
/// dimensions — NULL for user-created ones) and the **direct-item**
/// count (no subtree roll-up — the GROUPS_SELECT precedent). Ordered
/// by slot then name: the UI pairs slot 1 with the `classification_1`
/// column and slot 2 with `classification_2` (Money's assignment
/// columns are inherently positional).
const CLASSIFICATIONS_SELECT: &str = "SELECT c.id, c.source_id, c.slot, c.name, \
       (SELECT COUNT(*) FROM classification_items i WHERE i.classification_id = c.id) \
  FROM classifications c \
 ORDER BY (c.slot IS NULL), c.slot, c.name COLLATE NOCASE, c.id";

/// The owned classification-items read model: provenance `source_id`,
/// the dimension handle, the item tree (`parent_id`/`level` — the
/// level is RECOMPUTED, never the source's full-tree `nLevel`) and
/// the assignment count through **either** transaction column.
const CLASSIFICATION_ITEMS_SELECT: &str = "SELECT i.id, i.source_id, i.classification_id, \
       i.name, i.parent_id, i.level, \
       (SELECT COUNT(*) FROM transactions t \
         WHERE t.classification_1_id = i.id OR t.classification_2_id = i.id) \
  FROM classification_items i ORDER BY i.name COLLATE NOCASE, i.id";

fn classification_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedClassification> {
    Ok(OwnedClassification {
        id: row.get(0)?,
        source_id: row.get(1)?,
        slot: row.get(2)?,
        name: row.get(3)?,
        item_count: row.get(4)?,
    })
}

fn classification_item_from_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<OwnedClassificationItem> {
    Ok(OwnedClassificationItem {
        id: row.get(0)?,
        source_id: row.get(1)?,
        classification_id: row.get(2)?,
        name: row.get(3)?,
        parent_id: row.get(4)?,
        level: row.get(5)?,
        assignment_count: row.get(6)?,
    })
}

/// Re-uses the read model verbatim (one SELECT, no drift between list
/// and detail); `id` is bound, not interpolated (the accounts idiom).
fn fetch_classification(conn: &Connection, id: i64) -> Result<OwnedClassification> {
    let sql = format!("SELECT * FROM ({CLASSIFICATIONS_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], classification_from_row)
        .map_err(map_err)
}

fn fetch_classification_item(
    conn: &Connection,
    id: i64,
) -> Result<OwnedClassificationItem> {
    let sql = format!("SELECT * FROM ({CLASSIFICATION_ITEMS_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], classification_item_from_row)
        .map_err(map_err)
}

fn require_classification(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM classifications WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("classification {id}")));
    }
    Ok(())
}

fn require_classification_item(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM classification_items WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("classification item {id}")));
    }
    Ok(())
}

/// Recomputes `classification_items.level` for every dimension's tree:
/// roots are `COALESCE(level, 0)`, every descendant one deeper. Runs
/// after every create/move/delete so the owned levels stay consistent
/// even though the inserts seed `NULL` (the ETL runs it too — the
/// source `nLevel` is never imported, ADR-035).
pub(crate) fn recompute_item_levels(conn: &Connection) -> Result<()> {
    // The root seed is the LITERAL 0, never `COALESCE(level, 0)`: a
    // promoted child (delete_classification_item sets parent_id NULL)
    // keeps its old level 1, and seeding from it would leave the
    // promotion invisible (the classification_write_path test pinned
    // it). Items inside a corrupted cycle keep their level — the
    // UPDATE simply never reaches them.
    conn.execute_batch(
        "WITH roots(id, lvl) AS ( \
            SELECT id, 0 FROM classification_items WHERE parent_id IS NULL \
            UNION ALL \
            SELECT i.id, roots.lvl + 1 FROM classification_items i \
              JOIN roots ON i.parent_id = roots.id \
         ) \
         UPDATE classification_items SET level = roots.lvl FROM roots \
         WHERE classification_items.id = roots.id",
    )
    .map_err(map_err)
}

/// True when `candidate` sits inside the subtree rooted at `id`
/// (walking parents upward) — the `subtree_contains` mirror for the
/// item tree; the depth guard only fires on a corrupted hierarchy.
fn item_subtree_contains(conn: &Connection, id: i64, candidate: i64) -> Result<bool> {
    let mut current = candidate;
    for _ in 0..1000 {
        let parent: Option<i64> = conn
            .query_row(
                "SELECT parent_id FROM classification_items WHERE id = ?",
                params![current],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        match parent {
            None => return Ok(false),
            Some(p) if p == id => return Ok(true),
            Some(p) => current = p,
        }
    }
    Err(Error::Database("classification item hierarchy is cyclic".into()))
}

/// The owned-transactions read model (Task 007, extended by issue
/// #30): names resolved (account/category/payee), the account's
/// currency ISO (for formatting), the transfer counterpart resolved
/// through the `transfers` pair table (pair-clean since the ETL: one
/// row per `TRN_XFER` pair) and the two classification item handles
/// (ids only — the UI resolves the names from the vocabulary lists).
/// A transaction that is a leg of several pairs reports one
/// counterpart (the from-leg wins); `None` when it belongs to no pair.
const TRANSACTIONS_SELECT: &str = "SELECT t.id, t.source_id, t.account_id, a.name, cur.iso_code, \
       t.category_id, cat.name, t.payee_id, pay.name, t.date, t.amount_minor, t.vat_minor, \
       t.memo, t.status, \
       COALESCE(xf.to_transaction_id, xt.from_transaction_id), ca.name, \
       t.classification_1_id, t.classification_2_id \
  FROM transactions t \
  JOIN accounts a ON a.id = t.account_id \
  LEFT JOIN currencies cur ON cur.id = a.currency_id \
  LEFT JOIN categories cat ON cat.id = t.category_id \
  LEFT JOIN payees pay ON pay.id = t.payee_id \
  LEFT JOIN transfers xf ON xf.from_transaction_id = t.id \
  LEFT JOIN transfers xt ON xt.to_transaction_id = t.id \
  LEFT JOIN transactions ct ON ct.id = COALESCE(xf.to_transaction_id, xt.from_transaction_id) \
  LEFT JOIN accounts ca ON ca.id = ct.account_id";

fn owned_transaction_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedTransaction> {
    let status: String = row.get(13)?;
    // The CHECK confines the column to the three spellings; the
    // fallthrough keeps a corrupted row honest instead of panicking
    // (same idiom as the account kind).
    let status = TransactionStatus::from_wire(&status).unwrap_or(TransactionStatus::Uncleared);
    let transfer = match (row.get::<_, Option<i64>>(14)?, row.get::<_, Option<String>>(15)?) {
        (Some(id), Some(name)) => Some(OwnedTransferLink {
            transaction_id: id,
            account_name: name,
        }),
        _ => None,
    };
    Ok(OwnedTransaction {
        id: row.get(0)?,
        source_id: row.get(1)?,
        account_id: row.get(2)?,
        account_name: row.get(3)?,
        currency_iso: row.get(4)?,
        category_id: row.get(5)?,
        category_name: row.get(6)?,
        payee_id: row.get(7)?,
        payee_name: row.get(8)?,
        date: row.get(9)?,
        amount: Amount(row.get(10)?),
        vat: row.get::<_, Option<i64>>(11)?.map(Amount),
        memo: row.get(12)?,
        status,
        transfer,
        classification_1_id: row.get(16)?,
        classification_2_id: row.get(17)?,
    })
}

fn fetch_owned_transaction(conn: &Connection, id: i64) -> Result<OwnedTransaction> {
    // Re-uses the read model verbatim (one SELECT, no drift between list
    // and detail); `id` is bound, not interpolated.
    let sql = format!("SELECT * FROM ({TRANSACTIONS_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], owned_transaction_from_row)
        .map_err(map_err)
}

fn require_transaction(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM transactions WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("transaction {id}")));
    }
    Ok(())
}

/// Filter fragment shared by the page and count queries (same idiom as
/// the domain `transaction_filters`). A row with `date IS NULL` matches
/// only when no date filter is given — the range comparison is textual.
fn owned_transaction_filters(q: &OwnedTransactionQuery) -> (String, Vec<SqlValue>) {
    let mut cond = String::new();
    let mut vals: Vec<SqlValue> = Vec::new();
    if let Some(v) = q.account {
        cond.push_str(" AND t.account_id = ?");
        vals.push(SqlValue::Integer(v));
    }
    if let Some(v) = q.category {
        if q.category_subtree {
            // The subtree expansion (issue #29): a recursive walk of
            // `categories.parent_id` — the same vocabulary as the
            // create/update cycle guard and `collectDescendantIds` on
            // the frontend. Direct-only stays the default (the
            // categories page's count matches it).
            cond.push_str(
                " AND t.category_id IN (WITH RECURSIVE subtree(id) AS (\
                 SELECT id FROM categories WHERE id = ? \
                 UNION ALL \
                 SELECT c.id FROM categories c JOIN subtree s ON c.parent_id = s.id) \
                 SELECT id FROM subtree)",
            );
        } else {
            cond.push_str(" AND t.category_id = ?");
        }
        vals.push(SqlValue::Integer(v));
    }
    if let Some(v) = q.payee {
        cond.push_str(" AND t.payee_id = ?");
        vals.push(SqlValue::Integer(v));
    }
    if let Some(v) = q.classification_1 {
        cond.push_str(" AND t.classification_1_id = ?");
        vals.push(SqlValue::Integer(v));
    }
    if let Some(v) = q.classification_2 {
        cond.push_str(" AND t.classification_2_id = ?");
        vals.push(SqlValue::Integer(v));
    }
    if let Some(s) = q.status {
        cond.push_str(" AND t.status = ?");
        vals.push(SqlValue::Text(s.as_str().to_string()));
    }
    if let Some(f) = &q.from {
        cond.push_str(" AND t.date >= ?");
        vals.push(SqlValue::Text(f.clone()));
    }
    if let Some(t) = &q.to {
        cond.push_str(" AND t.date <= ?");
        vals.push(SqlValue::Text(t.clone()));
    }
    if let Some(m) = &q.memo {
        // LIKE is case-insensitive for ASCII by default; the wildcard
        // characters of the user's text are escaped (ESCAPE '\').
        cond.push_str(" AND t.memo LIKE ? ESCAPE '\\'");
        let escaped = m
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        vals.push(SqlValue::Text(format!("%{escaped}%")));
    }
    (cond, vals)
}

/// The splits read model: category name resolved, amounts in minor units.
const SPLITS_SELECT: &str = "SELECT s.id, s.transaction_id, s.category_id, cat.name, \
       s.amount_minor, s.memo \
  FROM transaction_splits s \
  LEFT JOIN categories cat ON cat.id = s.category_id";

fn split_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TransactionSplit> {
    Ok(TransactionSplit {
        id: row.get(0)?,
        transaction_id: row.get(1)?,
        category_id: row.get(2)?,
        category_name: row.get(3)?,
        amount: Amount(row.get(4)?),
        memo: row.get(5)?,
    })
}

fn fetch_split(conn: &Connection, id: i64) -> Result<TransactionSplit> {
    let sql = format!("SELECT * FROM ({SPLITS_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], split_from_row)
        .map_err(map_err)
}

/// The recurrences read model (Task 010): names resolved (account/
/// category/payee) and the account's currency ISO (for formatting),
/// same join family as [`TRANSACTIONS_SELECT`].
const RECURRENCES_SELECT: &str = "SELECT r.id, r.source_id, r.account_id, a.name, cur.iso_code, \
       r.category_id, cat.name, r.payee_id, pay.name, r.amount_minor, r.vat_minor, \
       r.memo, r.frequency, r.start_date, r.end_date, r.paused \
  FROM recurrences r \
  JOIN accounts a ON a.id = r.account_id \
  LEFT JOIN currencies cur ON cur.id = a.currency_id \
  LEFT JOIN categories cat ON cat.id = r.category_id \
  LEFT JOIN payees pay ON pay.id = r.payee_id";

fn recurrence_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedRecurrence> {
    let frequency: String = row.get(12)?;
    // The CHECK confines the column to the three spellings; the
    // fallthrough keeps a corrupted row honest instead of panicking
    // (same idiom as the transaction status).
    let frequency =
        RecurrenceFrequency::from_wire(&frequency).unwrap_or(RecurrenceFrequency::Monthly);
    let paused: i64 = row.get(15)?;
    Ok(OwnedRecurrence {
        id: row.get(0)?,
        source_id: row.get(1)?,
        account_id: row.get(2)?,
        account_name: row.get(3)?,
        currency_iso: row.get(4)?,
        category_id: row.get(5)?,
        category_name: row.get(6)?,
        payee_id: row.get(7)?,
        payee_name: row.get(8)?,
        amount: Amount(row.get(9)?),
        vat: row.get::<_, Option<i64>>(10)?.map(Amount),
        memo: row.get(11)?,
        frequency,
        start_date: row.get(13)?,
        end_date: row.get(14)?,
        paused: paused != 0,
    })
}

/// The occurrences read model (Task 010): the rule's fields resolved
/// through the join — amounts and memos are **not** stored on the
/// occurrence rows, so editing a rule propagates to its pending
/// occurrences for free.
/// The occurrence read model (issue #34): every review-overridable
/// column COALESCEs the occurrence's override over the rule's, so the
/// UI sees ONE resolved row. The currency follows the resolved
/// account (an overridden account's currency is the row's); VAT has
/// no override (the rule's stays — documented in ADR-054).
const OCCURRENCES_SELECT: &str = "SELECT o.id, o.recurrence_id, o.due_date, o.status, \
       o.transaction_id, COALESCE(o.account_id, r.account_id), a.name, cur.iso_code, \
       COALESCE(o.category_id, r.category_id), cat.name, \
       COALESCE(o.payee_id, r.payee_id), pay.name, \
       COALESCE(o.amount_minor, r.amount_minor), r.vat_minor, \
       COALESCE(o.memo, r.memo), r.frequency, r.paused, o.estimated \
  FROM recurrence_occurrences o \
  JOIN recurrences r ON r.id = o.recurrence_id \
  JOIN accounts a ON a.id = COALESCE(o.account_id, r.account_id) \
  LEFT JOIN currencies cur ON cur.id = a.currency_id \
  LEFT JOIN categories cat ON cat.id = COALESCE(o.category_id, r.category_id) \
  LEFT JOIN payees pay ON pay.id = COALESCE(o.payee_id, r.payee_id)";

fn occurrence_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedOccurrence> {
    let status: String = row.get(3)?;
    let status = OccurrenceStatus::from_wire(&status).unwrap_or(OccurrenceStatus::Pending);
    let frequency: String = row.get(15)?;
    let frequency =
        RecurrenceFrequency::from_wire(&frequency).unwrap_or(RecurrenceFrequency::Monthly);
    let paused: i64 = row.get(16)?;
    let estimated: i64 = row.get(17)?;
    Ok(OwnedOccurrence {
        id: row.get(0)?,
        recurrence_id: row.get(1)?,
        due_date: row.get(2)?,
        status,
        transaction_id: row.get(4)?,
        account_id: row.get(5)?,
        account_name: row.get(6)?,
        currency_iso: row.get(7)?,
        category_id: row.get(8)?,
        category_name: row.get(9)?,
        payee_id: row.get(10)?,
        payee_name: row.get(11)?,
        amount: Amount(row.get(12)?),
        memo: row.get(14)?,
        frequency,
        paused: paused != 0,
        estimated: estimated != 0,
    })
}

fn fetch_recurrence(conn: &Connection, id: i64) -> Result<OwnedRecurrence> {
    let sql = format!("SELECT * FROM ({RECURRENCES_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], recurrence_from_row)
        .map_err(map_err)
}

fn fetch_occurrence(conn: &Connection, id: i64) -> Result<OwnedOccurrence> {
    let sql = format!("SELECT * FROM ({OCCURRENCES_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], occurrence_from_row)
        .map_err(map_err)
}

fn require_recurrence(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM recurrences WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("recurrence {id}")));
    }
    Ok(())
}

fn require_occurrence(conn: &Connection, id: i64) -> Result<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM recurrence_occurrences WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    if exists == 0 {
        return Err(Error::NotFound(format!("occurrence {id}")));
    }
    Ok(())
}

/// The stored status of an occurrence (existence already checked).
fn occurrence_status(conn: &Connection, id: i64) -> Result<OccurrenceStatus> {
    let raw: String = conn
        .query_row(
            "SELECT status FROM recurrence_occurrences WHERE id = ?",
            params![id],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    Ok(OccurrenceStatus::from_wire(&raw).unwrap_or(OccurrenceStatus::Pending))
}

/// Drops the **stale pending** occurrences of a rule and is reused by
/// the ETL re-sync too (recorded/skipped always survive — ADR-021).
/// Issue #34's two-tier policy:
///
///   * `anchor_changed = false` (a rule edit that keeps the grid's
///     anchor, or an ETL re-sync without one): only **untouched**
///     rows are dropped — a pending row that carries any review
///     override (account/category/payee/amount/memo set, or
///     `estimated = 0` — the review confirmed it) survives
///     regeneration with its edits; the untouched estimates re-sync
///     from the rule (ADR-021's propagation stays true for them). A
///     bare due-date move through the API leaves the row estimated
///     and override-free, so it is still dropped — the review dialog
///     is the UI path for dates, and it confirms.
///   * `anchor_changed = true` (start_date/frequency moved — the
///     ETL's own condition, or the rule editor's): every pending row
///     is stale and goes, reviewed ones included; the grid is
///     re-materialised clean (a `once` rule must be able to re-anchor
///     onto a new date even when its single entry was reviewed).
pub(crate) fn drop_pending_for(
    conn: &Connection,
    recurrence_id: i64,
    anchor_changed: bool,
) -> Result<()> {
    conn.execute(
        "DELETE FROM recurrence_occurrences \
         WHERE recurrence_id = ?1 AND status = 'pending' \
           AND (?2 = 1 OR (estimated = 1 \
             AND account_id IS NULL AND category_id IS NULL \
             AND payee_id IS NULL AND amount_minor IS NULL AND memo IS NULL))",
        params![recurrence_id, anchor_changed as i64],
    )
    .map_err(map_err)?;
    Ok(())
}

/// The owned-handle guards of a recurrence input: an unknown account/
/// category/payee is an `invalid_parameter` (same spelling as
/// `add_split`'s category check).
fn require_account_ref(conn: &Connection, id: i64) -> Result<()> {
    require_ref(conn, "accounts", id, "account")
}

fn require_category_ref(conn: &Connection, id: i64) -> Result<()> {
    require_ref(conn, "categories", id, "category")
}

fn require_payee_ref(conn: &Connection, id: i64) -> Result<()> {
    require_ref(conn, "payees", id, "payee")
}

fn require_ref(conn: &Connection, table: &str, id: i64, label: &str) -> Result<()> {
    let sql = format!("SELECT COUNT(*) FROM {table} WHERE id = ?");
    let known: i64 = conn
        .query_row(&sql, params![id], |r| r.get(0))
        .map_err(map_err)?;
    if known == 0 {
        return Err(Error::InvalidParameter(format!("unknown {label} {id}")));
    }
    Ok(())
}

/// The occurrence-grid window (BIL-001): due dates from 60 days before
/// today (missed payments stay visible) up to 365 days ahead. The
/// per-rule cursor `recurrences.materialized_until` makes every run
/// incremental — it only inserts the grid dates past the cursor, and
/// a user-edited or skipped due date is never resurrected.
pub(crate) const MATERIALIZE_LOOKBACK: &str = "-60 days";
pub(crate) const MATERIALIZE_HORIZON: &str = "+365 days";

/// Grid iteration guard: the anchor could be decades old, so the loop
/// is capped (a yearly rule from year 1 would otherwise run ~2000
/// iterations before the horizon check).
const MAX_GRID_STEPS: i64 = 2000;

/// Materialises every unpaused rule's occurrence grid (called by the
/// read endpoints and by the ETL backfill; both live in this crate,
/// hence `pub(crate)`).
pub(crate) fn materialize_occurrences(conn: &Connection) -> Result<()> {
    let window_start: String = conn
        .query_row(
            &format!("SELECT date('now', '{MATERIALIZE_LOOKBACK}')"),
            [],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    let horizon: String = conn
        .query_row(
            &format!("SELECT date('now', '{MATERIALIZE_HORIZON}')"),
            [],
            |r| r.get(0),
        )
        .map_err(map_err)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, start_date, end_date, frequency, materialized_until \
               FROM recurrences WHERE paused = 0 ORDER BY id",
        )
        .map_err(map_err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(map_err)?;
    for row in rows {
        let (id, start_date, end_date, frequency, cursor) = row.map_err(map_err)?;
        let end_date = end_date.as_deref();
        let cursor = cursor.as_deref();
        materialize_rule(conn, id, &start_date, end_date, &frequency, cursor, &window_start, &horizon)?;
    }
    Ok(())
}

/// Walks one rule's grid (`start_date + n × frequency`), inserting the
/// due dates past the cursor and inside the window. The cursor advances
/// over every **considered** date — including the ones skipped as older
/// than the window — so a re-run never rescans (or resurrects) them.
///
/// Issue #34's `once` rules branch out first: the grid IS the single
/// `start_date` (no stepping, `end_date` ignored). The once branch
/// deliberately ignores the −60 d lookback — a one-off item the user
/// placed on a past date is their own entry and stays visible as
/// overdue (the agenda's overdue group is unbounded); only the horizon
/// gates it, and a date beyond the horizon leaves the cursor NULL so a
/// later run materialises it once the horizon catches up.
#[allow(clippy::too_many_arguments)]
fn materialize_rule(
    conn: &Connection,
    id: i64,
    start_date: &str,
    end_date: Option<&str>,
    frequency: &str,
    cursor: Option<&str>,
    window_start: &str,
    horizon: &str,
) -> Result<()> {
    if frequency == RecurrenceFrequency::Once.as_str() {
        if cursor.is_some_and(|c| start_date <= c) || start_date > horizon {
            return Ok(());
        }
        // A once rule owns exactly ONE occurrence row: INSERT OR IGNORE
        // (UNIQUE(recurrence_id, due_date)) plus the NOT EXISTS guard
        // — a reviewed (date-moved), recorded or skipped entry survives
        // a rule edit and is never re-anchored beside it.
        conn.execute(
            "INSERT OR IGNORE INTO recurrence_occurrences \
               (id, recurrence_id, due_date, status, transaction_id) \
             SELECT (SELECT COALESCE(MAX(id), 0) + 1 FROM recurrence_occurrences), \
               ?1, ?2, 'pending', NULL \
             WHERE NOT EXISTS \
               (SELECT 1 FROM recurrence_occurrences WHERE recurrence_id = ?1)",
            params![id, start_date],
        )
        .map_err(map_err)?;
        conn.execute(
            "UPDATE recurrences SET materialized_until = ?1 WHERE id = ?2",
            params![start_date, id],
        )
        .map_err(map_err)?;
        return Ok(());
    }
    let step = RecurrenceFrequency::from_wire(frequency)
        .map(|f| f.months())
        .unwrap_or(1);
    let mut n: i64 = 0;
    let mut new_cursor: Option<String> = None;
    while n <= MAX_GRID_STEPS {
        n += 1;
        let due = add_months(start_date, n * step)?;
        if end_date.is_some_and(|e| due.as_str() > e) || due.as_str() > horizon {
            break;
        }
        if cursor.is_some_and(|c| due.as_str() <= c) {
            continue; // already materialised (or deliberately skipped)
        }
        if due.as_str() >= window_start {
            // INSERT OR IGNORE: a recorded/skipped row on the same date
            // survives (UNIQUE(recurrence_id, due_date)).
            conn.execute(
                "INSERT OR IGNORE INTO recurrence_occurrences \
                   (id, recurrence_id, due_date, status, transaction_id) \
                 VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM recurrence_occurrences), \
                   ?1, ?2, 'pending', NULL)",
                params![id, due],
            )
            .map_err(map_err)?;
        }
        new_cursor = Some(due);
    }
    if let Some(due) = new_cursor {
        conn.execute(
            "UPDATE recurrences SET materialized_until = ?1 WHERE id = ?2",
            params![due, id],
        )
        .map_err(map_err)?;
    }
    Ok(())
}

/// Shared validation for create/update: non-empty trimmed name, known
/// currency (by source handle).
fn validate_input(conn: &Connection, input: &AccountInput) -> Result<()> {
    if input.name.trim().is_empty() {
        return Err(Error::InvalidParameter("account name is empty".into()));
    }
    if let Some(value) = input.currency_id {
        let known: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM currencies WHERE source_id = ? OR id = ?",
                params![value, value],
                |r| r.get(0),
            )
            .map_err(map_err)?;
        if known == 0 {
            return Err(Error::InvalidParameter(format!(
                "unknown currency {value}"
            )));
        }
    }
    Ok(())
}

/// Trims an optional free-text field; blank becomes `NULL` (never
/// stored as an empty string — same policy as the dates).
fn optional_trim(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// The owned currencies read model (issue #1): provenance `source_id`
/// and the referencing-account count travel with the row, exactly like
/// the categories'/payees' referencing counts.
const CURRENCIES_SELECT: &str = "SELECT c.id, c.source_id, c.name, c.iso_code, c.symbol, \
       (SELECT COUNT(*) FROM accounts a WHERE a.currency_id = c.id) \
  FROM currencies c ORDER BY c.name COLLATE NOCASE, c.id";

fn currency_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<OwnedCurrency> {
    Ok(OwnedCurrency {
        id: row.get(0)?,
        source_id: row.get(1)?,
        name: row.get(2)?,
        iso_code: row.get(3)?,
        symbol: row.get(4)?,
        account_count: row.get(5)?,
    })
}

fn fetch_currency(conn: &Connection, id: i64) -> Result<OwnedCurrency> {
    let sql = format!("SELECT * FROM ({CURRENCIES_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], |row| currency_from_row(row))
        .map_err(map_err)
}

fn fetch_security(conn: &Connection, id: i64) -> Result<OwnedSecurity> {
    let sql = format!("SELECT * FROM ({SECURITIES_SELECT}) WHERE id = ?");
    conn.query_row(&sql, params![id], |row| security_from_row(row))
        .map_err(map_err)
}

/// Validates a manual transaction entry (issue #1, extended by issue
/// #30) and returns the normalised date. Unknown
/// account/category/payee/classification handles are rejected; the
/// date goes through the shared ISO validator.
fn validate_transaction_input(
    conn: &Connection,
    input: &TransactionInput,
) -> Result<Option<String>> {
    require_account_ref(conn, input.account_id)?;
    for (label, table, id) in [
        ("category", "categories", input.category_id),
        ("payee", "payees", input.payee_id),
        (
            "classification-1 item",
            "classification_items",
            input.classification_1_id,
        ),
        (
            "classification-2 item",
            "classification_items",
            input.classification_2_id,
        ),
    ] {
        if let Some(id) = id {
            let known: i64 = conn
                .query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE id = ?"),
                    params![id],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            if known == 0 {
                return Err(Error::InvalidParameter(format!("unknown {label} {id}")));
            }
        }
    }
    normalise_date(input.date.clone(), "date")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Unique-per-test temp database path (no tempfile dependency).
    fn temp_path(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "xmoney-owned-{}-{}-{}",
            tag,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.subsec_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).expect("temp dir");
        dir.join("xmoney.sqlite")
    }

    fn cleanup(path: &Path) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::remove_dir_all(parent);
        }
    }

    /// Inserts one row per table family, in FK order; returns nothing.
    fn seed(conn: &Connection) -> Result<()> {
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code, symbol)
             VALUES (1, 43, 'Euro', 'EUR', '€');
             INSERT INTO accounts (id, source_id, name, currency_id, closed)
             VALUES (1, 100, 'Conto test', 1, 0);
             INSERT INTO transactions (id, source_id, account_id, date, amount_minor)
             VALUES (1, 1000, 1, '2026-01-15', -1234500),
                    (2, 1001, 1, '2026-01-16', 1234500);
             INSERT INTO transfers (id, source_id, from_transaction_id, to_transaction_id)
             VALUES (1, 500, 1, 2);",
        )
        .map_err(map_err)?;
        Ok(())
    }

    #[test]
    fn open_creates_parent_directory_and_schema() {
        let path = temp_path("open").join("nested").join("deeper.sqlite");
        let owned = OwnedDatabase::open(&path).expect("open");
        assert!(path.exists(), "database file must be created");
        assert_eq!(owned.path(), path);
        let info = owned.info().expect("info");
        assert_eq!(info.schema_version, 16);
        assert_eq!(info.migrations.len(), 16);
        assert_eq!(info.migrations[0].name, "0001_init");
        assert_eq!(info.migrations[1].name, "0002_accounts_write");
        assert_eq!(info.migrations[2].name, "0003_transaction_status");
        assert_eq!(info.migrations[3].name, "0004_account_icons");
        assert_eq!(info.migrations[4].name, "0005_categories_payees");
        assert_eq!(info.migrations[5].name, "0006_recurrences");
        assert_eq!(info.migrations[6].name, "0007_budgets_write");
        assert_eq!(info.migrations[7].name, "0008_investments");
        assert_eq!(info.migrations[8].name, "0009_currencies_write");
        assert_eq!(info.migrations[9].name, "0010_import_lineage");
        assert_eq!(info.migrations[10].name, "0011_market_data");
        assert_eq!(info.migrations[11].name, "0012_securities_write");
        assert_eq!(info.migrations[12].name, "0013_category_groups");
        assert_eq!(info.migrations[13].name, "0014_classifications");
        assert_eq!(info.migrations[14].name, "0015_account_details");
        assert_eq!(info.migrations[15].name, "0016_one_off_overrides");
        let names: Vec<&str> = info.tables.iter().map(|t| t.name.as_str()).collect();
        for expected in [
            "accounts",
            "budget_items",
            "budgets",
            "categories",
            "category_groups",
            "classification_items",
            "classifications",
            "currencies",
            "fx_rates",
            "import_lineage",
            "investment_details",
            "payees",
            "positions",
            "price_observations",
            "recurrence_occurrences",
            "recurrences",
            "securities",
            "security_listings",
            "sic_codes",
            "schema_migrations",
            "transaction_splits",
            "transactions",
            "transfers",
        ] {
            assert!(names.contains(&expected), "missing table {expected}");
        }
        cleanup(&path);
    }

    #[test]
    fn reopening_applies_nothing() {
        let path = temp_path("idem");
        let first = OwnedDatabase::open(&path).expect("first open");
        let applied = first.info().expect("info").migrations[0].applied_at.clone();
        drop(first);
        let second = OwnedDatabase::open(&path).expect("second open");
        let info = second.info().expect("info");
        assert_eq!(info.schema_version, 16);
        assert_eq!(info.migrations.len(), 16, "migrations must not re-apply");
        assert_eq!(info.migrations[0].applied_at, applied);
        cleanup(&path);
    }

    #[test]
    fn investments_schema_pins_the_checks() {
        let path = temp_path("investments");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO accounts (id, source_id, name, currency_id, closed)
             VALUES (1, 100, 'Conto test', 1, 0);
             INSERT INTO securities (id, source_id, name, currency_id)
             VALUES (1, 10, 'Titolo test', 1);",
        )
        .expect("seed");
        // The 0008 ALTERs landed: the watchlist defaults to 0.
        let watchlist: i64 = conn
            .query_row("SELECT watchlist FROM securities WHERE id = 1", [], |r| {
                r.get(0)
            })
            .expect("read watchlist");
        assert_eq!(watchlist, 0);
        // A negative quantity fails the CHECK.
        let err = conn
            .execute(
                "INSERT INTO positions (id, security_id, account_id, quantity)
                 VALUES (1, 1, 1, -2.0)",
                [],
            )
            .expect_err("the quantity CHECK must bite");
        assert!(err.to_string().contains("CHECK"), "got {err}");
        // Multiple NULL `source_id`s coexist (UNIQUE admits NULLs) —
        // XMoney-created positions, including the account-less ones
        // (the real SOQ rows 2/4 shape).
        conn.execute(
            "INSERT INTO positions (id, security_id, account_id, quantity)
             VALUES (2, 1, NULL, 3.0), (3, 1, 1, 0.0)",
            [],
        )
        .expect("user positions");
        // A negative or malformed price fails the observation CHECKs.
        let err = conn
            .execute(
                "INSERT INTO price_observations (id, security_id, date, price_minor)
                 VALUES (1, 1, '2026-06-15', -1)",
                [],
            )
            .expect_err("the price CHECK must bite");
        assert!(err.to_string().contains("CHECK"), "got {err}");
        let err = conn
            .execute(
                "INSERT INTO price_observations (id, security_id, date, price_minor)
                 VALUES (2, 1, '15/06/2026', 100)",
                [],
            )
            .expect_err("the date GLOB must bite");
        assert!(err.to_string().contains("CHECK"), "got {err}");
        // The fx triple is the key: the same (from, to, date) twice
        // fails, a different date does not.
        conn.execute(
            "INSERT INTO fx_rates (id, from_currency_id, to_currency_id, rate, effective_date)
             VALUES (1, 1, 1, 1.5, '2001-01-10')",
            [],
        )
        .expect("first rate");
        let err = conn
            .execute(
                "INSERT INTO fx_rates (id, from_currency_id, to_currency_id, rate, effective_date)
                 VALUES (2, 1, 1, 2.0, '2001-01-10')",
                [],
            )
            .expect_err("the fx triple UNIQUE must bite");
        assert!(
            err.to_string().contains("UNIQUE") || err.to_string().contains("unique"),
            "got {err}"
        );
        conn.execute(
            "INSERT INTO fx_rates (id, from_currency_id, to_currency_id, rate, effective_date)
             VALUES (3, 1, 1, 2.0, '2002-01-10')",
            [],
        )
        .expect("a different date is a different key");
        cleanup(&path);
    }

    #[test]
    fn foreign_keys_are_enforced() {
        let path = temp_path("fk");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        // Orphan account → currencies miss.
        let err = conn
            .execute(
                "INSERT INTO accounts (id, source_id, name, currency_id) VALUES (1, 10, 'X', 99)",
                [],
            )
            .expect_err("FK must reject an unknown currency");
        assert!(err.to_string().contains("FOREIGN KEY"), "got: {err}");
        // Transaction without account.
        let err = conn
            .execute(
                "INSERT INTO transactions (id, source_id, account_id, amount_minor)
                 VALUES (1, 100, 99, 0)",
                [],
            )
            .expect_err("FK must reject an unknown account");
        assert!(err.to_string().contains("FOREIGN KEY"), "got: {err}");
        cleanup(&path);
    }

    #[test]
    fn source_ids_are_unique_and_dates_shape_checked() {
        let path = temp_path("uniq");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute(
            "INSERT INTO currencies (id, source_id, name) VALUES (1, 43, 'Euro')",
            [],
        )
        .map_err(map_err)
        .expect("seed currency");
        let err = conn
            .execute(
                "INSERT INTO currencies (id, source_id, name) VALUES (2, 43, 'Duplicata')",
                [],
            )
            .expect_err("source_id must be UNIQUE");
        assert!(err.to_string().contains("UNIQUE"), "got: {err}");
        // Shape-only date check (calendar exactness lives in core).
        conn.execute(
            "INSERT INTO transactions (id, source_id, account_id, date, amount_minor)
             VALUES (0, 0, 0, '2026-13-40', 0)",
            [],
        )
        .expect_err("account 0 does not exist (FK) — retry with a real account");
        conn.execute(
            "INSERT INTO accounts (id, source_id, name) VALUES (1, 100, 'Conto')",
            [],
        )
        .map_err(map_err)
        .expect("seed account");
        conn.execute(
            "INSERT INTO transactions (id, source_id, account_id, date, amount_minor)
             VALUES (1, 1000, 1, '2026-13-40', 0)",
            [],
        )
        .map_err(map_err)
        .expect("shape-valid date must pass");
        conn.execute(
            "INSERT INTO transactions (id, source_id, account_id, date, amount_minor)
             VALUES (2, 1001, 1, NULL, 0)",
            [],
        )
        .map_err(map_err)
        .expect("NULL date must pass");
        let err = conn
            .execute(
                "INSERT INTO transactions (id, source_id, account_id, date, amount_minor)
                 VALUES (3, 1002, 1, 'ieri', 0)",
                [],
            )
            .expect_err("non-ISO date must fail the CHECK");
        assert!(err.to_string().contains("CHECK"), "got: {err}");
        cleanup(&path);
    }

    #[test]
    fn budget_items_cascade_and_counts_work() {
        let path = temp_path("cascade");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO budgets (id, source_id, name) VALUES (1, 1, 'Budget test');
             INSERT INTO budget_items (id, source_id, budget_id, monthly_minor)
             VALUES (1, 10, 1, 3000000), (2, 11, 1, 0);",
        )
        .map_err(map_err)
        .expect("seed budget");
        let info = owned.info().expect("info");
        let count = |name: &str| {
            info.tables
                .iter()
                .find(|t| t.name == name)
                .map(|t| t.rows)
                .expect("table present")
        };
        assert_eq!(count("budgets"), 1);
        assert_eq!(count("budget_items"), 2);
        conn.execute("DELETE FROM budgets WHERE id = 1", [])
            .map_err(map_err)
            .expect("delete budget");
        assert_eq!(count("budget_items"), 2, "info is a snapshot; re-read below");
        let info = owned.info().expect("info");
        assert_eq!(
            info.tables
                .iter()
                .find(|t| t.name == "budget_items")
                .map(|t| t.rows),
            Some(0),
            "ON DELETE CASCADE must remove the items"
        );
        cleanup(&path);
    }

    #[test]
    fn seed_data_round_trips_through_info() {
        let path = temp_path("seed");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        seed(&conn).expect("seed");
        let info = owned.info().expect("info");
        let count = |name: &str| {
            info.tables
                .iter()
                .find(|t| t.name == name)
                .map(|t| t.rows)
                .expect("table present")
        };
        assert_eq!(count("currencies"), 1);
        assert_eq!(count("accounts"), 1);
        assert_eq!(count("transactions"), 2);
        assert_eq!(count("transfers"), 1);
        assert_eq!(count("transaction_splits"), 0);
        assert_eq!(count("schema_migrations"), 16);
        cleanup(&path);
    }

    /// The 0002 rebuild must preserve the migrated rows and let the new
    /// write path work on top of them (balance is computed, never stored).
    #[test]
    fn account_write_path_and_computed_balances() {
        let path = temp_path("accounts");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        seed(&conn).expect("seed");

        // Seeded row: balance = -1234500 + 1234500 = 0, two transactions.
        let accounts = owned.accounts().expect("accounts");
        assert_eq!(accounts.len(), 1);
        let seeded = &accounts[0];
        assert_eq!(seeded.id, 1);
        assert_eq!(seeded.source_id, Some(100));
        assert_eq!(seeded.currency_iso.as_deref(), Some("EUR"));
        assert_eq!(seeded.balance.0, 0);
        assert_eq!(seeded.transactions, 2);

        // Create: user-made accounts have source_id NULL, kind defaulting.
        // The currency is addressed by source handle (43 = the seeded
        // EUR row), never by the owned table id.
        let created = owned
            .create_account(&AccountInput {
                name: "  Conto secondario ".into(),
                currency_id: Some(43),
                account_kind: AccountKind::Credit,
                institution: Some("Banca Provini".into()),
                icon_id: Some("account:credit-card".into()),
                icon_color: Some("#0033A0".into()),
            })
            .expect("create");
        assert_eq!(created.currency_id, Some(43), "handle round-trips");
        assert_eq!(created.source_id, None);
        assert_eq!(created.name, "Conto secondario", "name must be trimmed");
        assert_eq!(created.account_kind, AccountKind::Credit);
        assert_eq!(created.balance.0, 0);
        assert_eq!(created.transactions, 0);
        assert_eq!(
            created.icon_id.as_deref(),
            Some("account:credit-card"),
            "icon id round-trips"
        );
        assert_eq!(
            created.icon_color.as_deref(),
            Some("#0033A0"),
            "icon colour round-trips"
        );

        // Update replaces the editable fields wholesale — including the
        // icons: omitting them clears them (no hidden state).
        let updated = owned
            .update_account(
                created.id,
                &AccountInput {
                    name: "Conto secondario".into(),
                    currency_id: None,
                    account_kind: AccountKind::Cash,
                    institution: None,
                    icon_id: None,
                    icon_color: None,
                },
            )
            .expect("update");
        assert_eq!(updated.currency_id, None);
        assert_eq!(updated.account_kind, AccountKind::Cash);
        assert_eq!(updated.institution, None);
        assert_eq!(updated.icon_id, None, "icon cleared by the update");
        assert_eq!(updated.icon_color, None, "icon colour cleared too");

        // Validation: empty name / unknown currency → InvalidParameter.
        let err = owned
            .create_account(&AccountInput {
                name: "   ".into(),
                currency_id: None,
                account_kind: AccountKind::Other,
                institution: None,
                icon_id: None,
                icon_color: None,
            })
            .expect_err("empty name must be rejected");
        assert!(matches!(err, Error::InvalidParameter(_)), "got: {err}");
        let err = owned
            .create_account(&AccountInput {
                name: "X".into(),
                currency_id: Some(999),
                account_kind: AccountKind::Other,
                institution: None,
                icon_id: None,
                icon_color: None,
            })
            .expect_err("unknown currency must be rejected");
        assert!(matches!(err, Error::InvalidParameter(_)), "got: {err}");

        // Close/reopen: stamped once, monotonic; unknown id → NotFound.
        let closed = owned.set_account_closed(created.id, true).expect("close");
        assert!(closed.closed);
        assert!(closed.closed_on.is_some());
        let closed_again = owned.set_account_closed(created.id, true).expect("re-close");
        assert_eq!(closed_again.closed_on, closed.closed_on, "stamp is idempotent");
        let reopened = owned.set_account_closed(created.id, false).expect("reopen");
        assert!(!reopened.closed);
        assert_eq!(reopened.closed_on, None);
        let err = owned.set_account_closed(404, true).expect_err("unknown id");
        assert!(matches!(err, Error::NotFound(_)), "got: {err}");
        let err = owned
            .update_account(404, &AccountInput {
                name: "X".into(),
                currency_id: None,
                account_kind: AccountKind::Other,
                institution: None,
                icon_id: None,
                icon_color: None,
            })
            .expect_err("unknown id");
        assert!(matches!(err, Error::NotFound(_)), "got: {err}");

        // The rebuilt table keeps the CHECK constraints (kind + date shape).
        let err = conn
            .execute(
                "INSERT INTO accounts (id, name, account_kind) VALUES (50, 'X', 'savings')",
                [],
            )
            .expect_err("account_kind CHECK must hold after the rebuild");
        assert!(err.to_string().contains("CHECK"), "got: {err}");

        cleanup(&path);
    }

    /// Seeds the register fixture (Task 007): two accounts, categories,
    /// payees and five transactions covering dated/NULL-date rows, a
    /// transfer pair (3 → 4) and the three statuses.
    fn seed_register(conn: &Connection) -> Result<()> {
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO accounts (id, source_id, name, currency_id)
             VALUES (1, 100, 'Conto A', 1), (2, 101, 'Conto B', 1);
             INSERT INTO categories (id, source_id, name)
             VALUES (1, 10, 'Spese'), (2, 11, 'Stipendio');
             INSERT INTO payees (id, source_id, name)
             VALUES (1, 20, 'Supermercato'), (2, 21, 'Datore');
             INSERT INTO transactions
               (id, source_id, account_id, category_id, payee_id, date,
                amount_minor, vat_minor, memo, status)
             VALUES
               (1, 1000, 1, 1, 1, '2026-01-15', -1234500, NULL, 'Spesa grande', 'uncleared'),
               (2, 1001, 1, NULL, NULL, NULL, 500000, NULL, NULL, 'uncleared'),
               (3, 1002, 1, 2, 2, '2026-02-01', 9000000, NULL, 'Stipendio gennaio', 'cleared'),
               (4, 1003, 2, NULL, NULL, '2026-02-01', -9000000, NULL, 'Trasferimento', 'uncleared'),
               (5, 1004, 1, NULL, NULL, '2026-01-20', -250000, NULL, 'caffè', 'reconciled');
             INSERT INTO transfers (id, source_id, from_transaction_id, to_transaction_id)
             VALUES (1, 500, 3, 4);",
        )
        .map_err(map_err)?;
        Ok(())
    }

    fn default_query() -> OwnedTransactionQuery {
        OwnedTransactionQuery::new(None, None, None, None, None, None, None, None, None, None, None)
            .expect("default query must validate")
    }

    #[test]
    fn register_orders_newest_first_and_null_dates_last() {
        let path = temp_path("register-order");
        let owned = OwnedDatabase::open(&path).expect("open");
        seed_register(&owned.connect().expect("connect")).expect("seed");

        let page = owned.owned_transactions(&default_query()).expect("page");
        assert_eq!(page.total, 5);
        assert_eq!(page.limit, 50, "default page size");
        let order: Vec<i64> = page.transactions.iter().map(|t| t.id).collect();
        // Dated rows newest first (same-date ties break by id DESC),
        // the NULL-date row last (TRX-001's stable ordering).
        assert_eq!(order, vec![4, 3, 5, 1, 2], "got: {order:?}");

        // The read model resolves every name and the currency.
        let t4 = &page.transactions[0];
        assert_eq!(t4.account_name, "Conto B");
        assert_eq!(t4.currency_iso.as_deref(), Some("EUR"));
        assert_eq!(t4.amount.0, -9000000);
        let t3 = &page.transactions[1];
        assert_eq!(t3.category_name.as_deref(), Some("Stipendio"));
        assert_eq!(t3.payee_name.as_deref(), Some("Datore"));
        assert_eq!(t3.memo.as_deref(), Some("Stipendio gennaio"));

        cleanup(&path);
    }

    #[test]
    fn register_filters_and_pagination() {
        let path = temp_path("register-filters");
        let owned = OwnedDatabase::open(&path).expect("open");
        seed_register(&owned.connect().expect("connect")).expect("seed");

        let ids = |q: &OwnedTransactionQuery| {
            let page = owned.owned_transactions(q).expect("page");
            (page.total, page.transactions.iter().map(|t| t.id).collect::<Vec<_>>())
        };

        // Account filter (owned handle): rows 1, 2, 3, 5 — dated rows
        // newest first, the NULL-date row last.
        assert_eq!(
            ids(&OwnedTransactionQuery::new(Some(1), None, None, None, None, None, None, None, None, None, None).unwrap()),
            (4, vec![3, 5, 1, 2])
        );
        // Category + payee filters.
        assert_eq!(
            ids(&OwnedTransactionQuery::new(None, Some(1), Some(1), None, None, None, None, None, None, None, None).unwrap()),
            (1, vec![1])
        );
        // Status filter.
        assert_eq!(
            ids(&OwnedTransactionQuery::new(None, None, None, None, None, Some("uncleared".into()), None, None, None, None, None).unwrap()),
            (3, vec![4, 1, 2])
        );
        // Date range: the NULL-date row drops out of a range filter.
        assert_eq!(
            ids(&OwnedTransactionQuery::new(None, None, None, None, None, None, None, Some("2026-02-01".into()), Some("2026-02-01".into()), None, None).unwrap()),
            (2, vec![4, 3])
        );
        // Memo substring, case-insensitive.
        assert_eq!(
            ids(&OwnedTransactionQuery::new(None, None, None, None, None, None, Some("CAFF".into()), None, None, None, None).unwrap()),
            (1, vec![5])
        );
        // Pagination: the total ignores the page size.
        let page = owned
            .owned_transactions(
                &OwnedTransactionQuery::new(None, None, None, None, None, None, None, None, None, Some(2), Some(2))
                    .unwrap(),
            )
            .expect("page");
        assert_eq!(page.total, 5);
        assert_eq!(page.limit, 2);
        assert_eq!(page.offset, 2);
        assert_eq!(page.transactions.iter().map(|t| t.id).collect::<Vec<_>>(), vec![5, 1]);

        // Validation errors.
        assert!(matches!(
            OwnedTransactionQuery::new(None, None, None, None, None, Some("pending".into()), None, None, None, None, None),
            Err(Error::InvalidParameter(_))
        ));
        assert!(matches!(
            OwnedTransactionQuery::new(None, None, None, None, None, None, None, Some("2026-06-01".into()), Some("2026-01-01".into()), None, None),
            Err(Error::InvalidParameter(_))
        ));
        // A whitespace-only memo filter is absent.
        let q = OwnedTransactionQuery::new(None, None, None, None, None, None, Some("   ".into()), None, None, None, None).unwrap();
        assert_eq!(q.memo, None);

        cleanup(&path);
    }

    /// Issue #29: the category filter can expand to the full subtree
    /// (a recursive walk of `parent_id`, the same vocabulary as the
    /// cycle guard) — direct-only stays the default so the categories
    /// page's count keeps matching the register.
    #[test]
    fn register_category_subtree_expansion() {
        let path = temp_path("register-subtree");
        let owned = OwnedDatabase::open(&path).expect("open");
        {
            let conn = owned.connect().expect("connect");
            seed_register(&conn).expect("seed");
            conn.execute_batch(
                "INSERT INTO categories (id, source_id, name, parent_id, level)
                 VALUES (10, 12, 'Alimentari', 1, 1), (11, 13, 'Supermercato', 10, 2);
                 INSERT INTO transactions
                   (id, source_id, account_id, category_id, payee_id, date,
                    amount_minor, vat_minor, memo, status)
                 VALUES
                   (10, 1005, 1, 10, 1, '2026-03-01', -100000, NULL, 'pane', 'uncleared'),
                   (11, 1006, 1, 11, 1, '2026-03-02', -200000, NULL, 'spesa grande', 'uncleared');",
            )
            .expect("seed hierarchy");
        }
        let ids = |q: &OwnedTransactionQuery| {
            let page = owned.owned_transactions(q).expect("page");
            (page.total, page.transactions.iter().map(|t| t.id).collect::<Vec<_>>())
        };
        let cat = |id: i64| {
            OwnedTransactionQuery::new(None, Some(id), None, None, None, None, None, None, None, None, None)
                .unwrap()
        };

        // The default is direct-only: the parent's own row, and the
        // setter never mutates a query that was not asked to expand.
        assert!(!cat(1).category_subtree);
        assert_eq!(ids(&cat(1)), (1, vec![1]));

        // Expanded: the whole subtree of «Spese» (1 → 10 → 11), dated
        // rows newest first.
        assert_eq!(
            ids(&cat(1).with_category_subtree(true)),
            (3, vec![11, 10, 1])
        );
        // A leaf's subtree is itself.
        assert_eq!(ids(&cat(11).with_category_subtree(true)), (1, vec![11]));

        // The flag without a category is a no-op (the full register).
        let no_cat = OwnedTransactionQuery::new(
            None, None, None, None, None, None, None, None, None, None, None,
        )
        .unwrap()
        .with_category_subtree(true);
        assert_eq!(ids(&no_cat), (7, vec![11, 10, 4, 3, 5, 1, 2]));

        cleanup(&path);
    }

    #[test]
    fn register_resolves_transfer_counterparts() {
        let path = temp_path("register-transfer");
        let owned = OwnedDatabase::open(&path).expect("open");
        seed_register(&owned.connect().expect("connect")).expect("seed");

        let page = owned.owned_transactions(&default_query()).expect("page");
        let by_id = |id: i64| page.transactions.iter().find(|t| t.id == id).expect("row");

        // The pair is resolved from both directions (3 is the from-leg,
        // 4 the to-leg); every other row has no counterpart.
        let from = by_id(3).transfer.as_ref().expect("from-leg link");
        assert_eq!(from.transaction_id, 4);
        assert_eq!(from.account_name, "Conto B");
        let to = by_id(4).transfer.as_ref().expect("to-leg link");
        assert_eq!(to.transaction_id, 3);
        assert_eq!(to.account_name, "Conto A");
        assert!(by_id(1).transfer.is_none());
        assert!(by_id(2).transfer.is_none());

        cleanup(&path);
    }

    #[test]
    fn register_status_write_path() {
        let path = temp_path("register-status");
        let owned = OwnedDatabase::open(&path).expect("open");
        seed_register(&owned.connect().expect("connect")).expect("seed");

        // The ETL-equivalent default: every seeded row keeps its status;
        // a fresh insert without the column defaults to 'uncleared'.
        let conn = owned.connect().expect("connect");
        conn.execute(
            "INSERT INTO transactions (id, source_id, account_id, amount_minor)
             VALUES (6, 1005, 1, -10000)",
            [],
        )
        .map_err(map_err)
        .expect("insert");
        let fresh = owned
            .owned_transactions(
                &OwnedTransactionQuery::new(None, None, None, None, None, None, None, None, None, None, None)
                    .unwrap(),
            )
            .expect("page");
        assert!(
            fresh.transactions.iter().any(|t| t.id == 6 && t.status == TransactionStatus::Uncleared),
            "the column default must be uncleared"
        );

        // Status changes stick and re-read through the same SELECT.
        let updated = owned
            .set_transaction_status(1, TransactionStatus::Reconciled)
            .expect("update");
        assert_eq!(updated.status, TransactionStatus::Reconciled);
        assert_eq!(updated.id, 1);
        let err = owned
            .set_transaction_status(404, TransactionStatus::Cleared)
            .expect_err("unknown transaction");
        assert!(matches!(err, Error::NotFound(_)), "got: {err}");

        // The CHECK survives the ALTER (a corrupted row cannot appear).
        let err = conn
            .execute(
                "INSERT INTO transactions (id, source_id, account_id, amount_minor, status)
                 VALUES (7, 1006, 1, 0, 'pending')",
                [],
            )
            .expect_err("status CHECK must hold");
        assert!(err.to_string().contains("CHECK"), "got: {err}");

        cleanup(&path);
    }

    #[test]
    fn splits_add_list_remove() {
        let path = temp_path("splits");
        let owned = OwnedDatabase::open(&path).expect("open");
        seed_register(&owned.connect().expect("connect")).expect("seed");

        let input = SplitInput {
            category_id: Some(1),
            amount: Amount::from_currency_units(-617.25),
            memo: Some("parte 1".into()),
        };
        let split = owned.add_split(1, &input).expect("add");
        assert_eq!(split.transaction_id, 1);
        assert_eq!(split.category_id, Some(1));
        assert_eq!(split.category_name.as_deref(), Some("Spese"));
        assert_eq!(split.amount.0, -6172500);
        assert_eq!(split.memo.as_deref(), Some("parte 1"));

        // A second split and the list ordering.
        owned
            .add_split(
                1,
                &SplitInput {
                    category_id: None,
                    amount: Amount::from_currency_units(-617.25),
                    memo: None,
                },
            )
            .expect("add second");
        let splits = owned.transaction_splits(1).expect("list");
        assert_eq!(splits.len(), 2);
        assert_eq!(splits[0].id, split.id);
        assert!(splits[1].category_name.is_none());

        // Removal: the transaction itself is never removed.
        owned.remove_split(splits[1].id).expect("remove");
        assert_eq!(owned.transaction_splits(1).expect("list").len(), 1);
        assert!(matches!(
            owned.remove_split(splits[1].id),
            Err(Error::NotFound(_))
        ));

        // Validation: unknown category / unknown transaction.
        assert!(matches!(
            owned.add_split(1, &SplitInput {
                category_id: Some(999),
                amount: Amount::from_currency_units(1.0),
                memo: None,
            }),
            Err(Error::InvalidParameter(_))
        ));
        assert!(matches!(
            owned.add_split(404, &SplitInput {
                category_id: None,
                amount: Amount::from_currency_units(1.0),
                memo: None,
            }),
            Err(Error::NotFound(_))
        ));
        assert!(matches!(
            owned.transaction_splits(404),
            Err(Error::NotFound(_))
        ));

        cleanup(&path);
    }

    #[test]
    fn owned_filter_dropdowns_are_ordered_by_name() {
        let path = temp_path("dropdowns");
        let owned = OwnedDatabase::open(&path).expect("open");
        seed_register(&owned.connect().expect("connect")).expect("seed");

        let categories = owned.owned_categories().expect("categories");
        let names: Vec<&str> = categories.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, vec!["Spese", "Stipendio"], "ordered by name");
        assert!(categories.iter().all(|c| c.id > 0), "owned handles");

        let payees = owned.owned_payees().expect("payees");
        let names: Vec<&str> = payees.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["Datore", "Supermercato"]);

        cleanup(&path);
    }

    /// Regression for the live-volume failure: 0002 rebuilds `accounts`,
    /// whose implicit `DELETE FROM` violates `transactions.account_id`
    /// while `foreign_keys = ON` — so `migrate` must toggle the pragma
    /// around each migration. Simulates a *populated* version-1 database
    /// (the tests above always migrate an empty one).
    #[test]
    fn migration_rebuild_survives_a_populated_v1_database() {
        let path = temp_path("rebuild");
        {
            let conn = Connection::open_with_flags(
                &path,
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
            )
            .expect("open v1");
            conn.pragma_update(None, "foreign_keys", 1).expect("pragma");
            conn.execute_batch(MIGRATIONS_TABLE).expect("migrations table");
            conn.execute_batch(MIGRATIONS[0].sql).expect("0001");
            conn.execute(
                "INSERT INTO schema_migrations (version, name, applied_at)
                 VALUES (1, ?1, '2026-01-01T00:00:00Z')",
                params![MIGRATIONS[0].name],
            )
            .expect("stamp");
            seed(&conn).expect("seed");
        }

        // Opening applies 0002 over the seeded rows: the rebuild must not
        // fail on the FK, and the row (with its balance) must survive.
        let owned = OwnedDatabase::open(&path).expect("0002 over populated v1");
        let info = owned.info().expect("info");
        assert_eq!(info.schema_version, 16, "0002…0016 all apply");
        let accounts = owned.accounts().expect("accounts");
        assert_eq!(accounts.len(), 1);
        assert_eq!(accounts[0].name, "Conto test");
        assert_eq!(accounts[0].balance.0, 0, "transactions survived");
        assert_eq!(accounts[0].transactions, 2);

        cleanup(&path);
    }

    /// 0007 (Task 011): the budgets rebuild preserves the v6 rows,
    /// relaxes `source_id` to nullable-UNIQUE (several user-created
    /// budgets coexist) and the plan CHECKs reject a negative amount.
    #[test]
    fn budgets_rebuild_preserves_rows_and_pins_the_check() {
        let path = temp_path("budwrite");
        {
            // A populated version-6 database: 0001…0006 applied and
            // stamped, one source budget + line through the pre-0007
            // schema (there `source_id` is still NOT NULL).
            let conn = Connection::open_with_flags(
                &path,
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
            )
            .expect("open v6");
            conn.pragma_update(None, "foreign_keys", 1).expect("pragma");
            conn.execute_batch(MIGRATIONS_TABLE).expect("migrations table");
            for (i, migration) in MIGRATIONS[..6].iter().enumerate() {
                conn.execute_batch(migration.sql)
                    .expect("migration");
                conn.execute(
                    "INSERT INTO schema_migrations (version, name, applied_at)
                     VALUES (?1, ?2, '2026-01-01T00:00:00Z')",
                    params![i as i64 + 1, migration.name],
                )
                .expect("stamp");
            }
            conn.execute_batch(
                "INSERT INTO currencies (id, source_id, name, iso_code)
                 VALUES (1, 43, 'Euro', 'EUR');
                 INSERT INTO accounts (id, source_id, name, currency_id)
                 VALUES (1, 100, 'Conto test', 1);
                 INSERT INTO categories (id, source_id, name, parent_id, level, tax)
                 VALUES (1, 10, 'Alimentari', NULL, 0, 0);
                 INSERT INTO budgets (id, source_id, name, start_date, end_date)
                 VALUES (1, 7, 'Vecchio budget', '2026-01-01', '2026-12-31');
                 INSERT INTO budget_items (id, source_id, budget_id, category_id,
                                           monthly_minor, occasional_minor)
                 VALUES (10, 70, 1, 1, 3000000, 0);",
            )
            .expect("seed v6 budgets");
        }

        let owned = OwnedDatabase::open(&path).expect("0007 over populated v6");
        let info = owned.info().expect("info");
        assert_eq!(info.schema_version, 16);
        let budgets = owned.budgets().expect("budgets");
        assert_eq!(budgets.len(), 1, "the seeded budget survived");
        assert_eq!(budgets[0].name.as_deref(), Some("Vecchio budget"));
        assert_eq!(budgets[0].items.len(), 1);
        assert_eq!(budgets[0].items[0].monthly.minor_units(), 3_000_000);

        // Two user-created budgets (NULL source_id) coexist — SQLite's
        // UNIQUE admits multiple NULLs.
        let a = owned
            .create_budget(&BudgetInput {
                name: Some("Mio".into()),
                start_date: None,
                end_date: None,
            })
            .expect("create a");
        let b = owned
            .create_budget(&BudgetInput {
                name: None,
                start_date: None,
                end_date: None,
            })
            .expect("create b");
        assert!(a.source_id.is_none() && b.source_id.is_none());

        // The plan CHECK: a negative monthly amount is rejected.
        let conn = owned.connect().expect("connect");
        let err = conn
            .execute(
                "INSERT INTO budget_items (id, source_id, budget_id, monthly_minor)
                 VALUES (99, NULL, ?, -1)",
                params![a.id],
            )
            .expect_err("negative plan");
        assert!(err.to_string().to_uppercase().contains("CHECK"), "{err}");

        cleanup(&path);
    }

    /// 0016 (issue #34): the recurrences rebuild preserves the v15
    /// rows, the occurrences' ADD COLUMNs keep the two indexes and
    /// default `estimated` to 1, and the frequency CHECK now admits
    /// 'once' (while still rejecting anything else).
    #[test]
    fn one_off_rebuild_preserves_rows_and_pins_the_check() {
        let path = temp_path("oneoff");
        {
            // A populated version-15 database: 0001…0015 applied and
            // stamped, one rule + one pending occurrence.
            let conn = Connection::open_with_flags(
                &path,
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
            )
            .expect("open v15");
            conn.pragma_update(None, "foreign_keys", 1).expect("pragma");
            conn.execute_batch(MIGRATIONS_TABLE).expect("migrations table");
            for (i, migration) in MIGRATIONS[..15].iter().enumerate() {
                conn.execute_batch(migration.sql).expect("migration");
                conn.execute(
                    "INSERT INTO schema_migrations (version, name, applied_at)
                     VALUES (?1, ?2, '2026-01-01T00:00:00Z')",
                    params![i as i64 + 1, migration.name],
                )
                .expect("stamp");
            }
            conn.execute_batch(
                "INSERT INTO currencies (id, source_id, name, iso_code)
                 VALUES (1, 43, 'Euro', 'EUR');
                 INSERT INTO accounts (id, source_id, name, currency_id)
                 VALUES (1, 100, 'Conto test', 1);
                 INSERT INTO recurrences (id, source_id, account_id, category_id,
                                          payee_id, amount_minor, vat_minor, memo,
                                          frequency, start_date, end_date, paused,
                                          materialized_until)
                 VALUES (1, NULL, 1, NULL, NULL, 1234500, NULL, 'canone',
                         'monthly', '2026-01-20', NULL, 0, NULL);
                 INSERT INTO recurrence_occurrences (id, recurrence_id, due_date,
                                                     status, transaction_id)
                 VALUES (10, 1, '2026-01-20', 'pending', NULL);",
            )
            .expect("seed v15 recurrence family");
        }

        let owned = OwnedDatabase::open(&path).expect("0016 over populated v15");
        let info = owned.info().expect("info");
        assert_eq!(info.schema_version, 16);

        let conn = owned.connect().expect("connect");
        // The rows survived the rebuild, verbatim.
        let (rules, occurrences): (i64, i64) = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM recurrences),
                        (SELECT COUNT(*) FROM recurrence_occurrences)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("counts");
        assert_eq!((rules, occurrences), (1, 1), "the seeded rows survived");
        let memo: String = conn
            .query_row(
                "SELECT memo FROM recurrences WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .expect("memo");
        assert_eq!(memo, "canone");

        // ADD COLUMN keeps the two occurrence indexes alive.
        let indexes: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'index' AND name IN
                   ('idx_occurrences_recurrence', 'idx_occurrences_due')",
                [],
                |row| row.get(0),
            )
            .expect("index count");
        assert_eq!(indexes, 2, "the occurrence indexes survived");

        // Every existing occurrence defaults to the estimate marker.
        let estimated: i64 = conn
            .query_row(
                "SELECT estimated FROM recurrence_occurrences WHERE id = 10",
                [],
                |row| row.get(0),
            )
            .expect("estimated");
        assert_eq!(estimated, 1);

        // The rebuild's CHECK admits 'once' — and only 'once' beyond
        // the three recurring frequencies.
        conn.execute(
            "INSERT INTO recurrences (id, source_id, account_id, amount_minor,
                                      frequency, start_date)
             VALUES (2, NULL, 1, 50000, 'once', '2026-06-01')",
            [],
        )
        .expect("once accepted");
        let err = conn
            .execute(
                "INSERT INTO recurrences (id, source_id, account_id, amount_minor,
                                          frequency, start_date)
                 VALUES (3, NULL, 1, 50000, 'weekly', '2026-06-01')",
                [],
            )
            .expect_err("weekly rejected");
        assert!(err.to_string().to_uppercase().contains("CHECK"), "{err}");

        cleanup(&path);
    }

    /// A categories/payees/transactions fixture for the Task 008 write
    /// path: one referenced category (with a child) and one referenced
    /// payee, plus an unused category and payee.
    fn seed_catpay(conn: &Connection) -> Result<()> {
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO accounts (id, source_id, name, currency_id)
             VALUES (1, 100, 'Conto test', 1);
             INSERT INTO categories (id, source_id, name, parent_id, level, tax)
             VALUES (1, 10, 'Alimentari', NULL, 0, 0),
                    (2, 11, 'Supermercato', 1, 1, 0),
                    (3, 12, 'Libera', NULL, 0, 0);
             INSERT INTO payees (id, source_id, name, hidden)
             VALUES (1, 100, 'Pay test', 0),
                    (2, 101, 'Pay libera', 0);
             INSERT INTO transactions (id, source_id, account_id, category_id, payee_id, date, amount_minor)
             VALUES (1, 1000, 1, 1, 1, '2026-01-15', -1234500);",
        )
        .map_err(map_err)
    }

    /// Task 008: the categories write path — create (`source_id` NULL,
    /// trimmed name, levels recomputed), rename, parent move with a
    /// cycle guard, and the delete policy (in use → conflict).
    #[test]
    fn category_write_path() {
        let path = temp_path("catwrite");
        let owned = OwnedDatabase::open(&path).expect("open");
        seed_catpay(&owned.connect().expect("connect")).expect("seed");

        // Read model: provenance and the referencing count.
        let cats = owned.owned_categories().expect("categories");
        let cat1 = cats.iter().find(|c| c.id == 1).unwrap();
        assert_eq!(cat1.source_id, Some(10));
        assert_eq!(cat1.transaction_count, 1);

        // Create: trimmed name, top level, no provenance.
        let created = owned
            .create_category(&CategoryInput {
                name: "  Trasporti  ".into(),
                parent_id: None,
                tax: false,
                group_id: None,
            })
            .expect("create");
        assert_eq!(created.name, "Trasporti");
        assert_eq!(created.source_id, None);
        assert_eq!(created.level, Some(0));

        // Create a child: the level is derived from the parent.
        let child = owned
            .create_category(&CategoryInput {
                name: "Metro".into(),
                parent_id: Some(created.id),
                tax: false,
                group_id: None,
            })
            .expect("create child");
        assert_eq!(child.level, Some(1));

        // Move: the migrated parent follows its child's new root.
        let moved = owned
            .update_category(
                2,
                &CategoryInput {
                    name: "Supermercato".into(),
                    parent_id: Some(created.id),
                    tax: true,
                    group_id: None,
                },
            )
            .expect("move");
        assert_eq!(moved.parent_id, Some(created.id));
        assert_eq!(moved.level, Some(1));
        assert!(moved.tax);

        // Cycle guard: a move into the category's own subtree is
        // rejected (Trasporti → Metro would loop: Metro's parent is
        // Trasporti).
        let err = owned
            .update_category(
                created.id,
                &CategoryInput {
                    name: "Trasporti".into(),
                    parent_id: Some(child.id),
                    tax: false,
                    group_id: None,
                },
            )
            .expect_err("cycle");
        assert_eq!(err.code(), "invalid_parameter");
        // Self-parent is the same rejection.
        assert_eq!(
            owned
                .update_category(
                    1,
                    &CategoryInput {
                        name: "Alimentari".into(),
                        parent_id: Some(1),
                        tax: false,
                        group_id: None,
                    },
                )
                .expect_err("self").code(),
            "invalid_parameter"
        );

        // Empty name is rejected.
        assert_eq!(
            owned
                .create_category(&CategoryInput {
                    name: "   ".into(),
                    parent_id: None,
                    tax: false,
                    group_id: None,
                })
                .expect_err("empty")
                .code(),
            "invalid_parameter"
        );

        // Delete policy: in use (child + transaction) → conflict; the
        // unused category deletes fine.
        assert_eq!(owned.delete_category(1).expect_err("in use").code(), "in_use");
        owned.delete_category(3).expect("unused deletes");
        owned.delete_category(created.id).expect_err("children remain");
        owned.delete_category(child.id).expect("child deletes");
        // The moved category is still a child of `created`: detach it
        // (back to the root) before the parent can go.
        owned
            .update_category(
                2,
                &CategoryInput {
                    name: "Supermercato".into(),
                    parent_id: None,
                    tax: false,
                    group_id: None,
                },
            )
            .expect("detach");
        owned.delete_category(created.id).expect("parent deletes");

        cleanup(&path);
    }

    /// Issue #28: the category-group write path — create (trimmed
    /// name, no provenance, zero counts), the case-insensitive
    /// duplicate guard, the rename's self-exclusion, the assignment
    /// round trip and the delete-unassigns policy.
    #[test]
    fn category_group_write_path() {
        let path = temp_path("groupwrite");
        let owned = OwnedDatabase::open(&path).expect("open");

        // Create: trimmed name, no provenance, zero counts.
        let g = owned
            .create_group(&GroupInput { name: "  Spese  ".into() })
            .expect("create");
        assert_eq!(g.name, "Spese");
        assert_eq!(g.source_id, None);
        assert_eq!(g.category_count, 0);
        assert_eq!(g.transaction_count, 0);

        // Duplicate: case-insensitive, the message names the existing
        // canonical form (the #37 pattern).
        let err = owned
            .create_group(&GroupInput { name: "SPESE".into() })
            .expect_err("duplicate");
        assert_eq!(err.code(), "in_use");

        // Rename: a self-rename is a no-op, a clash with another group
        // is rejected.
        let g2 = owned
            .create_group(&GroupInput { name: "Redditi".into() })
            .expect("create second");
        owned
            .update_group(g.id, &GroupInput { name: "Spese".into() })
            .expect("self rename");
        assert_eq!(
            owned
                .update_group(g2.id, &GroupInput { name: "spese".into() })
                .expect_err("clash")
                .code(),
            "in_use"
        );

        // Assignment round trip on a category; the counts follow.
        let cat = owned
            .create_category(&CategoryInput {
                name: "Alimentari".into(),
                parent_id: None,
                tax: false,
                group_id: Some(g.id),
            })
            .expect("create category");
        let fetched = owned
            .owned_categories()
            .unwrap()
            .into_iter()
            .find(|c| c.id == cat.id)
            .unwrap();
        assert_eq!(fetched.group_id, Some(g.id));
        let g1 = owned
            .owned_groups()
            .unwrap()
            .into_iter()
            .find(|x| x.id == g.id)
            .unwrap();
        assert_eq!(g1.category_count, 1);

        // An unknown group in a category input is a 400 (the
        // require_ref family — the parent stays a 404, documented).
        assert_eq!(
            owned
                .create_category(&CategoryInput {
                    name: "Orfane".into(),
                    parent_id: None,
                    tax: false,
                    group_id: Some(999),
                })
                .expect_err("unknown group")
                .code(),
            "invalid_parameter"
        );

        // Delete UNASSIGNS: the category survives with group_id NULL;
        // an unknown group is not-found.
        owned.delete_group(g.id).expect("delete");
        let after = owned
            .owned_categories()
            .unwrap()
            .into_iter()
            .find(|c| c.id == cat.id)
            .unwrap();
        assert_eq!(after.group_id, None);
        assert_eq!(after.name, "Alimentari");
        assert!(owned
            .owned_groups()
            .unwrap()
            .into_iter()
            .all(|x| x.id != g.id));
        assert_eq!(owned.delete_group(999).expect_err("missing").code(), "not_found");

        cleanup(&path);
    }

    /// Issue #30: the classification write path — dimension create
    /// (trimmed name, no provenance, no slot, zero counts), the
    /// case-insensitive duplicate guard, the rename's self-exclusion,
    /// the items-with-dimension 409, the item tree (duplicate scoped
    /// to the dimension, cross-dimension parent 400, cycle guard,
    /// recomputed levels), the transaction assignment round trip (the
    /// count is the OR of both columns) and the delete policy
    /// (dimension conflicts while items exist; item delete unassigns
    /// and promotes).
    #[test]
    fn classification_write_path() {
        let path = temp_path("clswrite");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        seed(&conn).expect("seed");

        // Create: trimmed name, no provenance, no slot, zero counts.
        let c = owned
            .create_classification(&ClassificationInput { name: "  Spese  ".into() })
            .expect("create");
        assert_eq!(c.name, "Spese");
        assert_eq!(c.source_id, None);
        assert_eq!(c.slot, None);
        assert_eq!(c.item_count, 0);

        // Duplicate: case-insensitive, the message names the existing
        // canonical form (the #37 pattern).
        let err = owned
            .create_classification(&ClassificationInput { name: "SPESE".into() })
            .expect_err("duplicate");
        assert_eq!(err.code(), "in_use");

        // Rename: a self-rename is a no-op; a clash with another
        // dimension is rejected.
        let c2 = owned
            .create_classification(&ClassificationInput { name: "Redditi".into() })
            .expect("create second");
        owned
            .update_classification(c.id, &ClassificationInput { name: "Spese".into() })
            .expect("self rename");
        assert_eq!(
            owned
                .update_classification(c2.id, &ClassificationInput { name: "spese".into() })
                .expect_err("clash")
                .code(),
            "in_use"
        );

        // Items: created with a NULL level, recomputed to 0 (root) /
        // 1 (child); a duplicate is scoped to the dimension — the
        // same name in ANOTHER dimension is fine.
        let root = owned
            .create_classification_item(&ClassificationItemInput {
                name: "Alimentari".into(),
                classification_id: c.id,
                parent_id: None,
            })
            .expect("create item");
        assert_eq!(root.source_id, None);
        assert_eq!(root.level, 0);
        let child = owned
            .create_classification_item(&ClassificationItemInput {
                name: "Supermercato".into(),
                classification_id: c.id,
                parent_id: Some(root.id),
            })
            .expect("create child");
        assert_eq!(child.level, 1);
        assert_eq!(
            owned
                .create_classification_item(&ClassificationItemInput {
                    name: "alimentari".into(),
                    classification_id: c.id,
                    parent_id: None,
                })
                .expect_err("duplicate in dimension")
                .code(),
            "in_use"
        );
        let other_root = owned
            .create_classification_item(&ClassificationItemInput {
                name: "Alimentari".into(),
                classification_id: c2.id,
                parent_id: None,
            })
            .expect("cross-dimension duplicate");
        assert_eq!(other_root.level, 0);

        // An unknown dimension is a 400 (require_ref); an unknown
        // parent is a 404 (the documented categories inconsistency);
        // a cross-dimension parent is a 400.
        assert_eq!(
            owned
                .create_classification_item(&ClassificationItemInput {
                    name: "Orfane".into(),
                    classification_id: 999,
                    parent_id: None,
                })
                .expect_err("unknown dimension")
                .code(),
            "invalid_parameter"
        );
        assert_eq!(
            owned
                .create_classification_item(&ClassificationItemInput {
                    name: "Orfano".into(),
                    classification_id: c.id,
                    parent_id: Some(999),
                })
                .expect_err("unknown parent")
                .code(),
            "not_found"
        );
        assert_eq!(
            owned
                .create_classification_item(&ClassificationItemInput {
                    name: "Stipendio".into(),
                    classification_id: c.id,
                    parent_id: Some(other_root.id),
                })
                .expect_err("cross-dimension parent")
                .code(),
            "invalid_parameter"
        );

        // Cycle guard on a move: a descendant cannot host the parent,
        // and a self-parent is the same cycle (the update_category
        // guard, mirrored).
        assert_eq!(
            owned
                .update_classification_item(
                    root.id,
                    &ClassificationItemInput {
                        name: "Alimentari".into(),
                        classification_id: c.id,
                        parent_id: Some(child.id),
                    },
                )
                .expect_err("cycle")
                .code(),
            "invalid_parameter"
        );
        assert_eq!(
            owned
                .update_classification_item(
                    root.id,
                    &ClassificationItemInput {
                        name: "Alimentari".into(),
                        classification_id: c.id,
                        parent_id: Some(root.id),
                    },
                )
                .expect_err("self parent")
                .code(),
            "invalid_parameter"
        );

        // Transaction assignment round trip: ONE row assigned through
        // col1 and ANOTHER through col2 — the item's count is the OR
        // of both columns (2). The register filter round trip; an
        // unknown item is a 400.
        let txn = owned
            .create_transaction(&TransactionInput {
                account_id: 1,
                category_id: None,
                payee_id: None,
                date: Some("2026-02-01".into()),
                amount: Amount::from_currency_units(-12.5),
                memo: Some("spesa classificata".into()),
                classification_1_id: Some(root.id),
                classification_2_id: Some(other_root.id),
            })
            .expect("create transaction");
        let txn_b = owned
            .create_transaction(&TransactionInput {
                account_id: 1,
                category_id: None,
                payee_id: None,
                date: Some("2026-02-02".into()),
                amount: Amount::from_currency_units(3.0),
                memo: None,
                classification_1_id: None,
                classification_2_id: Some(root.id),
            })
            .expect("create second transaction");
        assert_eq!(txn.classification_1_id, Some(root.id));
        assert_eq!(txn.classification_2_id, Some(other_root.id));
        let items = owned.owned_classification_items().expect("items");
        assert_eq!(
            items.iter().find(|i| i.id == root.id).unwrap().assignment_count,
            2,
            "the count is the OR of both classification columns"
        );
        assert_eq!(
            items
                .iter()
                .find(|i| i.id == other_root.id)
                .unwrap()
                .assignment_count,
            1
        );
        let page = owned
            .owned_transactions(
                &OwnedTransactionQuery::new(
                    None, None, None, Some(root.id), None, None, None, None, None, None, None,
                )
                .expect("query"),
            )
            .expect("filtered");
        assert_eq!(page.total, 1);
        assert_eq!(page.transactions[0].id, txn.id);
        assert_eq!(
            owned
                .create_transaction(&TransactionInput {
                    account_id: 1,
                    category_id: None,
                    payee_id: None,
                    date: None,
                    amount: Amount::from_currency_units(1.0),
                    memo: None,
                    classification_1_id: Some(999),
                    classification_2_id: None,
                })
                .expect_err("unknown item")
                .code(),
            "invalid_parameter"
        );

        // Dimension delete: items exist → conflict; the item delete
        // UNASSIGNS (both columns) and PROMOTES children to roots;
        // an empty dimension deletes; unknown handles are not-found.
        assert_eq!(
            owned.delete_classification(c.id).expect_err("in use").code(),
            "in_use"
        );
        owned
            .delete_classification_item(other_root.id)
            .expect("delete item");
        owned.delete_classification(c2.id).expect("empty dimension deletes");
        owned.delete_classification_item(root.id).expect("delete root");
        let promoted = owned
            .owned_classification_items()
            .expect("items")
            .into_iter()
            .find(|i| i.id == child.id)
            .expect("child survives");
        assert_eq!(promoted.parent_id, None);
        assert_eq!(promoted.level, 0, "the child was promoted to a root");
        let register = owned
            .owned_transactions(
                &OwnedTransactionQuery::new(
                    None, None, None, None, None, None, None, None, None, None, None,
                )
                .expect("query"),
            )
            .expect("register");
        let txn_row = register
            .transactions
            .iter()
            .find(|t| t.id == txn.id)
            .unwrap();
        assert_eq!(txn_row.classification_1_id, None);
        assert_eq!(txn_row.classification_2_id, None);
        let txn_b_row = register
            .transactions
            .iter()
            .find(|t| t.id == txn_b.id)
            .unwrap();
        assert_eq!(txn_b_row.classification_2_id, None);
        owned.delete_classification_item(child.id).expect("delete child");
        owned.delete_classification(c.id).expect("empty dimension deletes");
        assert_eq!(
            owned.delete_classification(999).expect_err("unknown").code(),
            "not_found"
        );
        assert_eq!(
            owned.delete_classification_item(999).expect_err("unknown").code(),
            "not_found"
        );

        cleanup(&path);
    }

    /// Task 008: the payees write path — create, rename, the hidden
    /// toggle and the delete policy; plus the SIC read model.
    #[test]
    fn payee_write_path_and_sic() {
        let path = temp_path("paywrite");
        let owned = OwnedDatabase::open(&path).expect("open");
        seed_catpay(&owned.connect().expect("connect")).expect("seed");

        let payees = owned.owned_payees().expect("payees");
        let pay1 = payees.iter().find(|p| p.id == 1).unwrap();
        assert_eq!(pay1.source_id, Some(100));
        assert!(!pay1.hidden);
        assert_eq!(pay1.transaction_count, 1);

        let created = owned
            .create_payee(&PayeeInput {
                name: " Fornitore ".into(),
                hidden: false,
            })
            .expect("create");
        assert_eq!(created.name, "Fornitore");
        assert_eq!(created.source_id, None);
        assert!(!created.hidden);

        let renamed = owned
            .update_payee(
                created.id,
                &PayeeInput {
                    name: "Fornitore Test".into(),
                    hidden: true,
                },
            )
            .expect("update");
        assert_eq!(renamed.name, "Fornitore Test");
        assert!(renamed.hidden);

        // Delete policy: referenced → conflict; unused → gone.
        assert_eq!(owned.delete_payee(1).expect_err("in use").code(), "in_use");
        owned.delete_payee(created.id).expect("unused deletes");
        assert_eq!(
            owned.delete_payee(999).expect_err("unknown").code(),
            "not_found"
        );

        // SIC mappings: empty until rows exist, then resolved by name.
        assert!(owned.sic_mappings().expect("sic").is_empty());
        let conn = owned.connect().expect("connect");
        conn.execute(
            "INSERT INTO sic_codes (sic, category_id) VALUES (5411, 1)",
            [],
        )
        .expect("sic insert");
        let mappings = owned.sic_mappings().expect("sic");
        assert_eq!(mappings.len(), 1);
        assert_eq!(mappings[0].sic, 5411);
        assert_eq!(mappings[0].category_name, "Alimentari");

        cleanup(&path);
    }

    #[test]
    fn annual_reports_aggregate_per_year() {
        let path = temp_path("annual");
        let owned = OwnedDatabase::open(&path).expect("open");
        {
            let conn = owned.connect().expect("connect");
            // `seed` contributes rows 1/2, a transfer pair (both legs
            // excluded) dated 2026-01.
            seed(&conn).expect("seed");
            conn.execute_batch(
                "INSERT INTO categories (id, source_id, name)
                 VALUES (1, 10, 'Trasf. interno');
                 INSERT INTO transactions
                   (id, source_id, account_id, category_id, date, amount_minor)
                 VALUES
                   (3, 1002, 1, NULL, '2026-02-01', -502500),
                   (4, 1003, 1, NULL, '2025-06-01',  100000),
                   (5, 1004, 1, 1,    '2026-03-01',  700000),
                   (6, 1005, 1, NULL, '2026-04-01',  800000),
                   (7, 1006, 1, NULL, NULL,          900000);",
            )
            .expect("extra seed");
        }
        // Row 3 counts (expense); row 4 counts (2025 income); row 5 is
        // excluded by the `Trasf.%` category rule; row 6 counts
        // (income); row 7 is excluded by the NULL date; rows 1/2 by the
        // transfer-leg rule.
        let reports = owned.annual_reports().expect("annual");
        assert_eq!(
            reports,
            vec![
                AnnualReport {
                    year: 2026,
                    operations: 2,
                    income: 80.0,
                    expenses: -50.25,
                    net: 29.75,
                },
                AnnualReport {
                    year: 2025,
                    operations: 1,
                    income: 10.0,
                    expenses: 0.0,
                    net: 10.0,
                },
            ]
        );
        cleanup(&path);
    }

    /// Issue #1 (empty first run): the currency setup half and the
    /// manual transaction entry work on a database with **no source**
    /// — XMoney-created rows carry `source_id IS NULL`, the currency
    /// resolution accepts owned ids, and the register write path
    /// validates like every other input.
    #[test]
    fn currency_write_path_and_manual_transactions() {
        let path = temp_path("currency-setup");
        let owned = OwnedDatabase::open(&path).expect("open");
        let db = &owned;

        // Fresh database: no currencies at all.
        assert!(db.owned_currencies().expect("currencies").is_empty());

        // Create trims the name; blank → invalid_parameter.
        let euro = db
            .create_currency(&CurrencyInput {
                name: "  Euro  ".into(),
                iso_code: Some(" EUR ".into()),
                symbol: Some("".into()),
            })
            .expect("create currency");
        assert_eq!(euro.name, "Euro");
        assert_eq!(euro.iso_code.as_deref(), Some("EUR"));
        assert_eq!(euro.symbol, None, "blank symbol stores as NULL");
        assert_eq!(euro.source_id, None);
        assert_eq!(euro.account_count, 0);
        assert!(matches!(
            db.create_currency(&CurrencyInput {
                name: "   ".into(),
                iso_code: None,
                symbol: None
            }),
            Err(Error::InvalidParameter(_))
        ));

        // Issue #37: a duplicate name (case-insensitive, trimmed) is
        // rejected — the manual vocabulary never lists two «Euro».
        assert!(matches!(
            db.create_currency(&CurrencyInput {
                name: " eURO ".into(),
                iso_code: None,
                symbol: None
            }),
            Err(Error::Conflict(_))
        ));

        // An account may reference the XMoney-created currency by its
        // owned id — the only way to reach a `source_id IS NULL` row.
        let account = db
            .create_account(&AccountInput {
                name: "Conto vuoto".into(),
                currency_id: Some(euro.id),
                account_kind: AccountKind::Bank,
                institution: None,
                icon_id: None,
                icon_color: None,
            })
            .expect("create account");
        assert_eq!(
            account.currency_owned_id,
            Some(euro.id),
            "the write vocabulary reaches XMoney-created currencies"
        );
        assert_eq!(
            account.currency_id, None,
            "a user-created currency has no source handle"
        );

        // The usage count travels with the read model.
        let currencies = db.owned_currencies().expect("currencies");
        assert_eq!(currencies.len(), 1);
        assert_eq!(currencies[0].account_count, 1);

        // Manual transaction: NULL provenance, status seeded.
        let tx = db
            .create_transaction(&TransactionInput {
                account_id: account.id,
                category_id: None,
                payee_id: None,
                date: Some("2026-01-15".into()),
                amount: Amount::from_currency_units(-12.5),
                memo: Some("spesa test".into()),
                classification_1_id: None,
                classification_2_id: None,
            })
            .expect("create transaction");
        assert_eq!(tx.source_id, None);
        assert_eq!(tx.status, TransactionStatus::Uncleared);
        assert_eq!(tx.amount, Amount::from_currency_units(-12.5));

        // Full-replace edit: status untouched.
        db.set_transaction_status(tx.id, TransactionStatus::Cleared)
            .expect("status");
        let edited = db
            .update_transaction(
                tx.id,
                &TransactionInput {
                    account_id: account.id,
                    category_id: None,
                    payee_id: None,
                    date: Some("2026-02-20".into()),
                    amount: Amount::from_currency_units(30.25),
                    memo: None,
                    classification_1_id: None,
                    classification_2_id: None,
                },
            )
            .expect("update");
        assert_eq!(edited.date.as_deref(), Some("2026-02-20"));
        assert_eq!(edited.amount, Amount::from_currency_units(30.25));
        assert_eq!(edited.memo, None);
        assert_eq!(edited.status, TransactionStatus::Cleared);

        // Validation: unknown account, bad date, unknown transaction.
        assert!(matches!(
            db.create_transaction(&TransactionInput {
                account_id: 999,
                category_id: None,
                payee_id: None,
                date: None,
                amount: Amount::from_currency_units(1.0),
                memo: None,
                classification_1_id: None,
                classification_2_id: None,
            }),
            Err(Error::InvalidParameter(_))
        ));
        assert!(matches!(
            db.create_transaction(&TransactionInput {
                account_id: account.id,
                category_id: None,
                payee_id: None,
                date: Some("2026-13-01".into()),
                amount: Amount::from_currency_units(1.0),
                memo: None,
                classification_1_id: None,
                classification_2_id: None,
            }),
            Err(Error::InvalidParameter(_))
        ));
        assert!(matches!(
            db.update_transaction(
                404,
                &TransactionInput {
                    account_id: account.id,
                    category_id: None,
                    payee_id: None,
                    date: None,
                    amount: Amount::from_currency_units(1.0),
                    memo: None,
                    classification_1_id: None,
                    classification_2_id: None,
                }
            ),
            Err(Error::NotFound(_))
        ));

        // The computed balance follows the ledger.
        let fetched = db.accounts().expect("accounts");
        assert_eq!(fetched[0].balance, Amount::from_currency_units(30.25));
        assert_eq!(fetched[0].transactions, 1);

        cleanup(&path);
    }

    /// Issue #38: the manual securities vocabulary — trimmed name and
    /// symbol, currency resolution (owned id **or** source handle),
    /// the #37 duplicate guard (the message names the **existing**
    /// canonical form) and the validation errors.
    #[test]
    fn security_write_path() {
        let path = temp_path("secwrite");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        seed(&conn).expect("seed"); // currencies(id=1, source_id=43)
        let db = &owned;

        // The happy path: name/symbol trimmed, currency resolved
        // through the **source handle** (43), bond fields verbatim.
        let alpha = db
            .create_security(&SecurityInput {
                name: "  Test Alpha  ".into(),
                symbol: Some(" TLA ".into()),
                currency_id: Some(43),
                watchlist: true,
                maturity_date: Some("2030-12-31".into()),
                coupon_rate: Some(2.5),
            })
            .expect("create security");
        assert_eq!(alpha.source_id, None);
        assert_eq!(alpha.name, "Test Alpha");
        assert_eq!(alpha.symbol.as_deref(), Some("TLA"));
        assert_eq!(alpha.currency_iso.as_deref(), Some("EUR"));
        assert!(alpha.watchlist);
        assert_eq!(alpha.maturity_date.as_deref(), Some("2030-12-31"));
        assert_eq!(alpha.coupon_rate, Some(2.5));

        // Round-trip through the read model.
        let secs = db.securities().expect("securities");
        assert_eq!(secs.len(), 1);
        assert_eq!(secs[0].id, alpha.id);
        assert_eq!(secs[0].name, "Test Alpha");

        // The owned-id branch resolves too (the account precedent).
        let beta = db
            .create_security(&SecurityInput {
                name: "Beta".into(),
                symbol: None,
                currency_id: Some(1),
                watchlist: false,
                maturity_date: None,
                coupon_rate: None,
            })
            .expect("create beta");
        assert_eq!(beta.currency_iso.as_deref(), Some("EUR"));
        assert_eq!(beta.maturity_date, None);
        assert_eq!(beta.coupon_rate, None);

        // Blank name → invalid_parameter; a blank symbol stores NULL.
        assert!(matches!(
            db.create_security(&SecurityInput {
                name: "   ".into(),
                symbol: None,
                currency_id: None,
                watchlist: false,
                maturity_date: None,
                coupon_rate: None
            }),
            Err(Error::InvalidParameter(_))
        ));
        let gamma = db
            .create_security(&SecurityInput {
                name: "Gamma".into(),
                symbol: Some("  ".into()),
                currency_id: None,
                watchlist: false,
                maturity_date: None,
                coupon_rate: None,
            })
            .expect("create gamma");
        assert_eq!(gamma.symbol, None, "blank symbol stores as NULL");

        // Duplicate name (case-insensitive, trimmed) → conflict naming
        // the existing canonical form (the #37 currencies precedent).
        let err = db
            .create_security(&SecurityInput {
                name: " test alpha ".into(),
                symbol: None,
                currency_id: None,
                watchlist: false,
                maturity_date: None,
                coupon_rate: None,
            })
            .expect_err("duplicate");
        let Error::Conflict(msg) = &err else {
            panic!("expected conflict, got {err:?}");
        };
        assert!(msg.contains("Test Alpha"), "{msg}");

        // Unknown currency and a bad maturity are invalid_parameter.
        assert!(matches!(
            db.create_security(&SecurityInput {
                name: "Delta".into(),
                symbol: None,
                currency_id: Some(999),
                watchlist: false,
                maturity_date: None,
                coupon_rate: None
            }),
            Err(Error::InvalidParameter(_))
        ));
        assert!(matches!(
            db.create_security(&SecurityInput {
                name: "Eps".into(),
                symbol: None,
                currency_id: None,
                watchlist: false,
                maturity_date: Some("2030-13-99".into()),
                coupon_rate: None
            }),
            Err(Error::InvalidParameter(_))
        ));

        cleanup(&path);
    }

    /// 0012 (issue #38): the securities rebuild preserves the v11 rows
    /// (every column — the 0006 trap) and relaxes `source_id` to
    /// nullable-UNIQUE, so user-created securities coexist.
    #[test]
    fn securities_rebuild_preserves_rows_and_allows_null_source() {
        let path = temp_path("sec-rebuild");
        {
            // A populated version-11 database: 0001…0011 applied and
            // stamped, one source security through the pre-0012
            // schema (there `source_id` is still NOT NULL).
            let conn = Connection::open_with_flags(
                &path,
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
            )
            .expect("open v11");
            conn.pragma_update(None, "foreign_keys", 1).expect("pragma");
            conn.execute_batch(MIGRATIONS_TABLE).expect("migrations table");
            for (i, migration) in MIGRATIONS[..11].iter().enumerate() {
                conn.execute_batch(migration.sql).expect("migration");
                conn.execute(
                    "INSERT INTO schema_migrations (version, name, applied_at)
                     VALUES (?1, ?2, '2026-01-01T00:00:00Z')",
                    params![i as i64 + 1, migration.name],
                )
                .expect("stamp");
            }
            seed(&conn).expect("seed");
            conn.execute(
                "INSERT INTO securities (id, source_id, name, symbol,
                                          currency_id, country, watchlist,
                                          maturity_date, coupon_rate)
                 VALUES (1, 200, 'Vecchio titolo', 'OLD', 1, NULL, 1,
                         '2030-12-31', 1.5)",
                [],
            )
            .expect("seed v11 securities");
        }

        let owned = OwnedDatabase::open(&path).expect("0012 over populated v11");
        let info = owned.info().expect("info");
        assert_eq!(info.schema_version, 16);
        let secs = owned.securities().expect("securities");
        assert_eq!(secs.len(), 1, "the seeded security survived");
        assert_eq!(secs[0].source_id, Some(200));
        assert_eq!(secs[0].name, "Vecchio titolo");
        assert_eq!(secs[0].symbol.as_deref(), Some("OLD"));
        assert!(secs[0].watchlist, "the 0008 column survived");
        assert_eq!(secs[0].maturity_date.as_deref(), Some("2030-12-31"));
        assert_eq!(secs[0].coupon_rate, Some(1.5));

        // The relaxed constraint: a user-created security (NULL
        // source_id) lands next to the source row.
        let created = owned
            .create_security(&SecurityInput {
                name: "Nuovo titolo".into(),
                symbol: None,
                currency_id: None,
                watchlist: false,
                maturity_date: None,
                coupon_rate: None,
            })
            .expect("create after rebuild");
        assert_eq!(created.source_id, None);
        assert_eq!(owned.securities().expect("securities").len(), 2);

        cleanup(&path);
    }

    /// 0010 (issue #1): the lineage bookkeeping — sequential indexes
    /// starting at 1 (offset 0 is the legacy source), fingerprint
    /// lookup, newest-first listing and JSON-encoded counts.
    #[test]
    fn lineage_records_claim_sequential_indexes() {
        let path = temp_path("lineage");
        let owned = OwnedDatabase::open(&path).expect("open");

        // Empty table: the first claim is index 1, never 0.
        assert_eq!(owned.next_lineage_index().expect("next index"), 1);
        assert!(owned.list_lineages().expect("list").is_empty());
        assert!(owned
            .lineage_by_fingerprint("deadbeef")
            .expect("lookup")
            .is_none());

        let mut counts = BTreeMap::new();
        counts.insert("transactions".to_string(), 7_i64);
        counts.insert("accounts".to_string(), 4_i64);
        let first = owned
            .record_lineage("papa.mny", "aaa", Some("papa.mny"), "/jobs/1/source.sqlite", &counts)
            .expect("record first");
        assert_eq!(first.lineage_index, 1);
        assert_eq!(first.tag, "papa.mny");
        assert_eq!(first.filename.as_deref(), Some("papa.mny"));
        assert!(first.imported_at.contains('-'), "SQLite-clock timestamp");

        let second = owned
            .record_lineage("second.mny", "bbb", None, "/jobs/2/source.sqlite", &counts)
            .expect("record second");
        assert_eq!(second.lineage_index, 2, "MAX + 1");

        assert_eq!(owned.next_lineage_index().expect("next index"), 3);

        let listed = owned.list_lineages().expect("list");
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].lineage_index, 2, "newest first");

        let by_fp = owned.lineage_by_fingerprint("aaa").expect("lookup").expect("found");
        assert_eq!(by_fp.id, first.id);
        let decoded: serde_json::Value =
            serde_json::from_str(&by_fp.counts_json).expect("counts json");
        assert_eq!(decoded["transactions"], 7);
        assert_eq!(decoded["accounts"], 4);

        cleanup(&path);
    }

    // -- Holdings & the lot replay (EPIC #3 / issue #6) --------------------

    /// The holdings seed: EUR currency, one account, two securities
    /// and the ledger half of the pinned example (ADR-030): buy
    /// Alpha 10×20 and Beta 20×40, quoted at 25 and 36 on
    /// 2026-06-15. The −3% cost-weighted total is the assertion.
    fn seed_holdings(conn: &Connection) -> Result<()> {
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO accounts (id, source_id, name, currency_id, closed)
             VALUES (1, 100, 'Conto test', 1, 0);
             INSERT INTO securities (id, source_id, name, symbol, currency_id)
             VALUES (1, 200, 'Test Alpha', '$T:ALPHA', 1),
                    (2, 201, 'Test Beta', '$T:BETA', 1);
             INSERT INTO transactions (id, source_id, account_id, date, amount_minor, security_id)
             VALUES (10, 1010, 1, '2026-01-01', -2000000, 1),
                    (11, 1011, 1, '2026-01-02', -8000000, 2);
             INSERT INTO investment_details (transaction_id, price_minor, quantity)
             VALUES (10, 200000, 10.0),
                    (11, 400000, 20.0);
             INSERT INTO price_observations (id, source_id, security_id, date, price_minor)
             VALUES (1, 3001, 1, '2026-06-15', 250000),
                    (2, 3002, 2, '2026-06-15', 360000);",
        )
        .map_err(map_err)?;
        Ok(())
    }

    fn minor(amount: &Option<Amount>) -> Option<i64> {
        amount.as_ref().map(Amount::minor_units)
    }

    #[test]
    fn holdings_replays_the_pinned_cost_basis_example() {
        let path = temp_path("holdings-pinned");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        seed_holdings(&conn).expect("seed");
        drop(conn);
        let q = PortfolioQuery::new(Some("2026-06-30".to_string())).expect("query");
        let report = owned.holdings(&q).expect("holdings");
        assert_eq!(report.as_of, "2026-06-30");
        assert_eq!(report.positions.len(), 2);
        // Ordered by security name: Alpha before Beta.
        let alpha = &report.positions[0];
        let beta = &report.positions[1];
        assert_eq!(alpha.security_name, "Test Alpha");
        assert_eq!(beta.security_name, "Test Beta");
        // The replayed cost bases: 200.00 and 800.00 (minor units).
        assert_eq!(minor(&alpha.cost), Some(2_000_000));
        assert_eq!(minor(&beta.cost), Some(8_000_000));
        assert!(alpha.from_ledger && beta.from_ledger);
        assert_eq!(alpha.quantity, 10.0);
        assert_eq!(beta.quantity, 20.0);
        // The share formula: value = qty × quote; gain % = gain /
        // cost × 100 (+25% and −10%).
        assert_eq!(minor(&alpha.value), Some(2_500_000));
        assert_eq!(minor(&alpha.unrealised), Some(500_000));
        assert!((alpha.unrealised_pct.unwrap_or(f64::NAN) - 25.0).abs() < 1e-9);
        assert_eq!(minor(&beta.value), Some(7_200_000));
        assert_eq!(minor(&beta.unrealised), Some(-800_000));
        assert!((beta.unrealised_pct.unwrap_or(f64::NAN) + 10.0).abs() < 1e-9);
        // Fresh quotes (2026-06-15 ≥ 2026-06-30 − 30 days), no
        // previous observation → no daily change, no sales → known
        // zeros, dividends → known zeros (account tied).
        assert_eq!(alpha.quote_status, QuoteStatus::Fresh);
        assert_eq!(beta.quote_status, QuoteStatus::Fresh);
        assert!(alpha.daily_change_pct.is_none());
        assert_eq!(minor(&alpha.realised), Some(0));
        assert_eq!(minor(&alpha.income), Some(0));
        assert!(alpha.complete && beta.complete);
        // The pinned totals: −3% cost-weighted, never the +7.5% mean.
        let t = &report.totals;
        assert_eq!(minor(&t.market_value), Some(9_700_000));
        assert_eq!(minor(&t.invested_cost), Some(10_000_000));
        assert_eq!(minor(&t.unrealised), Some(-300_000));
        assert!((t.unrealised_pct.unwrap_or(f64::NAN) + 3.0).abs() < 1e-9);
        assert_eq!(t.positions, 2);
        assert_eq!(t.comparable, 2);
        assert!(t.complete);
        // The consolidated view: one row per security, sums pinned.
        assert_eq!(report.consolidated.len(), 2);
        let c_alpha = &report.consolidated[0];
        assert_eq!(c_alpha.security_name, "Test Alpha");
        assert_eq!(c_alpha.quantity, 10.0);
        assert_eq!(minor(&c_alpha.cost), Some(2_000_000));
        assert_eq!(minor(&c_alpha.value), Some(2_500_000));
        assert_eq!(c_alpha.accounts, 1);
        assert!(c_alpha.complete);
        cleanup(&path);
    }

    #[test]
    fn holdings_transfer_moves_lots_across_accounts() {
        let path = temp_path("holdings-transfer");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO accounts (id, source_id, name, currency_id, closed)
             VALUES (1, 100, 'Conto test', 1, 0),
                    (2, 101, 'Altro conto', 1, 0);
             INSERT INTO securities (id, source_id, name, currency_id)
             VALUES (1, 200, 'Test Alpha', 1);
             -- the buy on account 1
             INSERT INTO transactions (id, source_id, account_id, date, amount_minor, security_id)
             VALUES (10, 1010, 1, '2026-01-01', -2000000, 1);
             INSERT INTO investment_details (transaction_id, price_minor, quantity)
             VALUES (10, 200000, 10.0);
             -- the transfer pair: both legs carry the security's details
             INSERT INTO transactions (id, source_id, account_id, date, amount_minor, security_id)
             VALUES (20, 1020, 1, '2026-02-01', -1000000, 1),
                    (21, 1021, 2, '2026-02-01', 1000000, 1);
             INSERT INTO investment_details (transaction_id, price_minor, quantity)
             VALUES (20, 0, 10.0),
                    (21, 0, 10.0);
             INSERT INTO transfers (id, source_id, from_transaction_id, to_transaction_id)
             VALUES (1, 600, 20, 21);",
        )
        .map_err(map_err)
        .expect("seed");
        drop(conn);
        let q = PortfolioQuery::new(Some("2026-06-30".to_string())).expect("query");
        let report = owned.holdings(&q).expect("holdings");
        assert_eq!(report.positions.len(), 1);
        let pos = &report.positions[0];
        assert_eq!(pos.account_id, Some(2));
        assert_eq!(pos.account_name.as_deref(), Some("Altro conto"));
        assert_eq!(pos.quantity, 10.0);
        assert_eq!(minor(&pos.cost), Some(2_000_000), "the cost moved with the lot");
        assert_eq!(minor(&pos.realised), Some(0), "a move is not a disposal");
        // The lot history: one lot, the origin's opened_on/cost/
        // lineage preserved, now on the receiving account.
        let lots = owned.lot_history(1, &q).expect("lots");
        assert_eq!(lots.len(), 1);
        let lot = &lots[0];
        assert_eq!(lot.id, 1);
        assert_eq!(lot.account_id, Some(2));
        assert_eq!(lot.account_name.as_deref(), Some("Altro conto"));
        assert_eq!(lot.opened_on.as_deref(), Some("2026-01-01"));
        assert_eq!(lot.source_transaction, 10);
        assert_eq!(lot.quantity, 10.0);
        assert_eq!(lot.cost.minor_units(), 2_000_000);
        assert_eq!(lot.status, xmoney_core::portfolio::LotStatus::Open);
        cleanup(&path);
    }

    #[test]
    fn holdings_convert_multicurrency_values() {
        let path = temp_path("holdings-fx");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR'),
                    (2, 24, 'Lira', 'ITL');
             INSERT INTO accounts (id, source_id, name, currency_id, closed)
             VALUES (1, 100, 'Conto test', 1, 0);
             INSERT INTO securities (id, source_id, name, currency_id)
             VALUES (1, 200, 'Test ITL', 2);
             INSERT INTO transactions (id, source_id, account_id, date, amount_minor, security_id)
             VALUES (10, 1010, 1, '2026-01-01', -2000000, 1);
             INSERT INTO investment_details (transaction_id, price_minor, quantity)
             VALUES (10, 200000, 10.0);
             INSERT INTO price_observations (id, source_id, security_id, date, price_minor)
             VALUES (1, 3001, 1, '2026-06-15', 250000);
             INSERT INTO fx_rates (id, from_currency_id, to_currency_id, rate, effective_date)
             VALUES (1, 1, 2, 1936.27, '2001-01-10');",
        )
        .map_err(map_err)
        .expect("seed");
        drop(conn);
        let q = PortfolioQuery::new(Some("2026-06-30".to_string())).expect("query");
        let report = owned.holdings(&q).expect("holdings");
        let pos = &report.positions[0];
        assert_eq!(pos.currency_iso.as_deref(), Some("ITL"));
        assert_eq!(pos.account_currency_iso.as_deref(), Some("EUR"));
        // 10 × 25.00 = 250.00 ITL → 250.00 / 1936.27 ≈ 0.13 EUR.
        assert_eq!(minor(&pos.value), Some(2_500_000));
        assert_eq!(minor(&pos.converted_value), Some(1_291));
        assert_eq!(minor(&pos.converted_cost), Some(1_033));
        assert!(!pos.fx_missing);
        assert!(pos.complete, "ledger + valued + costed + converted");
        cleanup(&path);
    }

    #[test]
    fn holdings_flag_fallbacks_bonds_and_missing_data() {
        let path = temp_path("holdings-fallback");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO accounts (id, source_id, name, currency_id, closed)
             VALUES (1, 100, 'Conto test', 1, 0);
             INSERT INTO securities (id, source_id, name, currency_id, maturity_date, coupon_rate)
             VALUES (1, 200, 'Test Bond', 1, '2030-12-31', 3.5),
                    (2, 201, 'Test Nope', 1, NULL, NULL),
                    (3, 202, 'Test Zero', 1, NULL, NULL);
             -- no ledger at all: every position is a flagged fallback
             INSERT INTO positions (id, source_id, security_id, account_id, quantity)
             VALUES (1, 4001, 1, 1, 5.0),
                    (2, 4002, 2, NULL, 3.0),
                    (3, 4003, 3, 1, 0.0);",
        )
        .map_err(map_err)
        .expect("seed");
        drop(conn);
        let q = PortfolioQuery::new(Some("2026-06-30".to_string())).expect("query");
        let report = owned.holdings(&q).expect("holdings");
        // The zero-quantity position is honestly excluded; the two
        // remaining ones sort by name.
        assert_eq!(report.positions.len(), 2);
        let bond = &report.positions[0];
        assert_eq!(bond.security_name, "Test Bond");
        assert!(!bond.from_ledger);
        assert!(!bond.complete, "the fallback is always flagged");
        assert_eq!(bond.quantity, 5.0);
        assert_eq!(bond.cost, None, "no ledger details → no cost");
        assert_eq!(bond.quote_status, QuoteStatus::Missing);
        assert_eq!(bond.value, None);
        assert_eq!(bond.realised, None, "the positions table carries no sale history");
        assert_eq!(minor(&bond.income), Some(0), "account tied → known zero");
        assert!(bond.nonlinear, "bond fields → the share formula is indicative");
        let nope = &report.positions[1];
        assert_eq!(nope.security_name, "Test Nope");
        assert_eq!(nope.account_id, None);
        assert_eq!(nope.income, None, "account-less → income unattributed");
        assert!(!nope.nonlinear);
        // Totals: nothing comparable, the flags say so.
        let t = &report.totals;
        assert_eq!(t.positions, 2);
        assert_eq!(t.comparable, 0);
        assert!(!t.complete);
        assert_eq!(t.market_value, None);
        assert_eq!(t.invested_cost, None);
        // The lot history of a security with no ledger: empty (the
        // endpoint still resolves the security).
        assert!(owned.lot_history(1, &q).expect("lots").is_empty());
        // An unknown security is 404-shaped (not_found).
        let err = owned.lot_history(99, &q).expect_err("unknown security");
        assert!(matches!(err, Error::NotFound(_)), "{err:?}");
        cleanup(&path);
    }

    // -- Portfolio history (EPIC #3 / issue #9) ------------------------------

    /// The acceptance scenario (issue #9): a portfolio bought in two
    /// tranches (10 @ 20.00 on 2026-01-01, 5 @ 30.00 on 2026-03-01)
    /// and partially sold (4 @ 25.00 on 2026-05-01), with price
    /// observations straddling the range (22.00 on 2026-02-01,
    /// 25.00 on 2026-06-15). Every figure below is hand-computed.
    fn seed_history(conn: &Connection) -> Result<()> {
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO accounts (id, source_id, name, currency_id, closed)
             VALUES (1, 100, 'Conto test', 1, 0),
                    (2, 101, 'Altro conto', 1, 0);
             INSERT INTO securities (id, source_id, name, symbol, currency_id)
             VALUES (1, 200, 'Test Alpha', '$T:ALPHA', 1);
             INSERT INTO transactions (id, source_id, account_id, date, amount_minor, security_id)
             VALUES (10, 1010, 1, '2026-01-01', -2000000, 1),
                    (11, 1011, 1, '2026-03-01', -1500000, 1),
                    (12, 1012, 1, '2026-05-01', 1000000, 1);
             INSERT INTO investment_details (transaction_id, price_minor, quantity)
             VALUES (10, 200000, 10.0),
                    (11, 300000, 5.0),
                    (12, 250000, 4.0);
             INSERT INTO price_observations (id, source_id, security_id, date, price_minor)
             VALUES (1, 3001, 1, '2026-02-01', 220000),
                    (2, 3002, 1, '2026-06-15', 250000);",
        )
        .map_err(map_err)?;
        Ok(())
    }

    /// Finds one grid point by date (the grid is deterministic, but
    /// the lookup keeps the assertions readable).
    fn point<'a>(history: &'a PortfolioHistory, date: &str) -> &'a PortfolioHistoryPoint {
        history
            .points
            .iter()
            .find(|p| p.date == date)
            .unwrap_or_else(|| panic!("no point for {date}"))
    }

    #[test]
    fn portfolio_history_reconstructs_bought_later_and_partially_sold() {
        let path = temp_path("history-replay");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        seed_history(&conn).expect("seed");
        drop(conn);
        let q = PortfolioHistoryQuery::new(
            Some("2026-01-01".to_string()),
            Some("2026-06-30".to_string()),
            None,
        )
        .expect("query");
        let history = owned.portfolio_history(&q).expect("history");
        // The grid: the endpoints, every transaction date and every
        // observation date — six points, chronologically ordered.
        let dates: Vec<&str> = history.points.iter().map(|p| p.date.as_str()).collect();
        assert_eq!(
            dates,
            vec![
                "2026-01-01",
                "2026-02-01",
                "2026-03-01",
                "2026-05-01",
                "2026-06-15",
                "2026-06-30"
            ],
            "the grid is endpoints ∪ transaction dates ∪ observation dates"
        );
        assert_eq!(history.from, "2026-01-01");
        assert_eq!(history.to, "2026-06-30");
        assert_eq!(history.account_id, None);

        // Before the first observation the holdings exist but nothing
        // is comparable: the figures stay None (unvaluable, never a
        // zero) and `complete` labels the partial series.
        let p = point(&history, "2026-01-01");
        assert_eq!(p.positions, 1);
        assert_eq!(p.comparable, 0);
        assert_eq!(p.market_value, None);
        assert_eq!(p.invested_cost, None);
        assert!(!p.complete);

        // At the first observation: 10 × 22.00 = 220.00, cost 200.00.
        let p = point(&history, "2026-02-01");
        assert_eq!(minor(&p.market_value), Some(2_200_000));
        assert_eq!(minor(&p.invested_cost), Some(2_000_000));
        assert_eq!(p.comparable, 1);
        assert!(p.complete);

        // The second tranche: 15 units, cost 350.00; the last-valid
        // quote rule still prices at 22.00 → 330.00.
        let p = point(&history, "2026-03-01");
        assert_eq!(minor(&p.market_value), Some(3_300_000));
        assert_eq!(minor(&p.invested_cost), Some(3_500_000));

        // The FIFO sale: 4 of the 10 @ 20.00 lots go — 11 units
        // remain, cost 6×20.00 + 5×30.00 = 270.00; valued at 22.00.
        let p = point(&history, "2026-05-01");
        assert_eq!(minor(&p.market_value), Some(2_420_000));
        assert_eq!(minor(&p.invested_cost), Some(2_700_000));

        // The new observation prices the remainder at 25.00; the
        // endpoint re-uses the last-valid quote (no newer one).
        let p = point(&history, "2026-06-15");
        assert_eq!(minor(&p.market_value), Some(2_750_000));
        assert_eq!(minor(&p.invested_cost), Some(2_700_000));
        let p = point(&history, "2026-06-30");
        assert_eq!(minor(&p.market_value), Some(2_750_000));
        assert_eq!(minor(&p.invested_cost), Some(2_700_000));
        assert!(p.complete);
        cleanup(&path);
    }

    #[test]
    fn portfolio_history_empty_portfolio_is_the_honest_zero() {
        let path = temp_path("history-empty");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        seed_history(&conn).expect("seed");
        drop(conn);
        let q = PortfolioHistoryQuery::new(
            Some("2025-12-01".to_string()),
            Some("2026-01-15".to_string()),
            None,
        )
        .expect("query");
        let history = owned.portfolio_history(&q).expect("history");
        let dates: Vec<&str> = history.points.iter().map(|p| p.date.as_str()).collect();
        assert_eq!(dates, vec!["2025-12-01", "2026-01-01", "2026-01-15"]);
        // Before the first purchase the portfolio is empty: the zero
        // is the honest figure (`None` would mean "unvaluable").
        let p = point(&history, "2025-12-01");
        assert_eq!(p.positions, 0);
        assert_eq!(p.comparable, 0);
        assert_eq!(minor(&p.market_value), Some(0));
        assert_eq!(minor(&p.invested_cost), Some(0));
        assert!(p.complete);
        // After the purchase but before any observation: held but
        // unvaluable → None figures, complete false.
        let p = point(&history, "2026-01-15");
        assert_eq!(p.positions, 1);
        assert_eq!(p.comparable, 0);
        assert_eq!(p.market_value, None);
        assert!(!p.complete);
        cleanup(&path);
    }

    #[test]
    fn portfolio_history_account_filter_scopes_the_positions() {
        let path = temp_path("history-filter");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        seed_history(&conn).expect("seed");
        conn.execute_batch(
            "INSERT INTO transactions (id, source_id, account_id, date, amount_minor, security_id)
             VALUES (13, 1013, 2, '2026-04-01', -900000, 1);
             INSERT INTO investment_details (transaction_id, price_minor, quantity)
             VALUES (13, 300000, 3.0);",
        )
        .map_err(map_err)
        .expect("seed extra");
        drop(conn);
        // Unfiltered at the endpoint: both accounts' positions.
        let q = PortfolioHistoryQuery::new(
            Some("2026-01-01".to_string()),
            Some("2026-06-30".to_string()),
            None,
        )
        .expect("query");
        let history = owned.portfolio_history(&q).expect("history");
        assert_eq!(history.account_id, None);
        let p = point(&history, "2026-06-30");
        assert_eq!(p.positions, 2);
        assert_eq!(p.comparable, 2);
        // 11 × 25.00 + 3 × 25.00 = 350.00; costs 270.00 + 90.00.
        assert_eq!(minor(&p.market_value), Some(3_500_000));
        assert_eq!(minor(&p.invested_cost), Some(3_600_000));
        // Scoped to account 1: the other account's rows vanish.
        let q = PortfolioHistoryQuery::new(
            Some("2026-01-01".to_string()),
            Some("2026-06-30".to_string()),
            Some(1),
        )
        .expect("query");
        let history = owned.portfolio_history(&q).expect("history");
        assert_eq!(history.account_id, Some(1));
        let p = point(&history, "2026-06-30");
        assert_eq!(p.positions, 1);
        assert_eq!(p.comparable, 1);
        assert_eq!(minor(&p.market_value), Some(2_750_000));
        assert_eq!(minor(&p.invested_cost), Some(2_700_000));
        cleanup(&path);
    }

    #[test]
    fn portfolio_history_uses_the_historical_fx_rate() {
        let path = temp_path("history-fx");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR'),
                    (2, 24, 'Lira', 'ITL');
             INSERT INTO accounts (id, source_id, name, currency_id, closed)
             VALUES (1, 100, 'Conto test', 1, 0);
             INSERT INTO securities (id, source_id, name, currency_id)
             VALUES (1, 200, 'Test ITL', 2);
             INSERT INTO transactions (id, source_id, account_id, date, amount_minor, security_id)
             VALUES (10, 1010, 1, '2026-01-01', -5000000, 1);
             INSERT INTO investment_details (transaction_id, price_minor, quantity)
             VALUES (10, 500000, 10.0);
             INSERT INTO price_observations (id, source_id, security_id, date, price_minor)
             VALUES (1, 3001, 1, '2026-03-01', 500000),
                    (2, 3002, 1, '2026-06-15', 500000);
             -- The historical convention: each date's valuation uses
             -- the rate effective at that date (fx_rate_map: effective
             -- date <= as_of, the newest wins).
             INSERT INTO fx_rates (id, from_currency_id, to_currency_id, rate, effective_date)
             VALUES (1, 1, 2, 1000.0, '2026-01-01'),
                    (2, 1, 2, 2000.0, '2026-05-01');",
        )
        .map_err(map_err)
        .expect("seed");
        drop(conn);
        let q = PortfolioHistoryQuery::new(
            Some("2026-01-01".to_string()),
            Some("2026-06-30".to_string()),
            None,
        )
        .expect("query");
        let history = owned.portfolio_history(&q).expect("history");
        // 10 × 50.00 ITL = 500.00 ITL; at 2026-03-01 the effective
        // rate is 1000.0 → 0.50 EUR (5,000 minor units).
        let p = point(&history, "2026-03-01");
        assert_eq!(minor(&p.market_value), Some(5_000));
        assert_eq!(minor(&p.invested_cost), Some(5_000));
        // After 2026-05-01 the same holdings price at 2000.0 → 0.25
        // EUR (2,500 minor units): the series follows the historical
        // rates, never one current rate.
        let p = point(&history, "2026-06-15");
        assert_eq!(minor(&p.market_value), Some(2_500));
        assert_eq!(minor(&p.invested_cost), Some(2_500));
        cleanup(&path);
    }

    #[test]
    fn investment_transactions_derive_buy_sell_transfer_kinds() {
        let path = temp_path("history-kind");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO accounts (id, source_id, name, currency_id, closed)
             VALUES (1, 100, 'Conto test', 1, 0),
                    (2, 101, 'Altro conto', 1, 0);
             INSERT INTO securities (id, source_id, name, currency_id)
             VALUES (1, 200, 'Test Alpha', 1);
             -- a plain purchase (negative amount)
             INSERT INTO transactions (id, source_id, account_id, date, amount_minor, security_id)
             VALUES (10, 1010, 1, '2026-01-01', -2000000, 1);
             INSERT INTO investment_details (transaction_id, price_minor, quantity)
             VALUES (10, 200000, 10.0);
             -- a transfer pair: both legs carry the security's details
             INSERT INTO transactions (id, source_id, account_id, date, amount_minor, security_id)
             VALUES (20, 1020, 1, '2026-02-01', -1000000, 1),
                    (21, 1021, 2, '2026-02-01', 1000000, 1);
             INSERT INTO investment_details (transaction_id, price_minor, quantity)
             VALUES (20, 0, 10.0),
                    (21, 0, 10.0);
             INSERT INTO transfers (id, source_id, from_transaction_id, to_transaction_id)
             VALUES (1, 600, 20, 21);
             -- a plain sale (positive amount)
             INSERT INTO transactions (id, source_id, account_id, date, amount_minor, security_id)
             VALUES (30, 1030, 1, '2026-05-01', 1000000, 1);
             INSERT INTO investment_details (transaction_id, price_minor, quantity)
             VALUES (30, 250000, 4.0);",
        )
        .map_err(map_err)
        .expect("seed");
        drop(conn);
        let rows = owned.investment_transactions(None).expect("rows");
        // Newest first (the endpoint's ordering). The pair legs pin
        // the precedence: the transfer pair wins over the amount
        // sign (leg 21 is positive — a sale by sign alone).
        let kinds: Vec<(&i64, &str)> = rows
            .iter()
            .map(|r| (&r.transaction_id, r.kind.as_str()))
            .collect();
        assert_eq!(
            kinds,
            vec![(&30, "sell"), (&21, "transfer"), (&20, "transfer"), (&10, "buy")]
        );
        cleanup(&path);
    }

    #[test]
    fn portfolio_history_query_validates_the_range() {
        // A missing `from` is the maximum period (issue #9): valid,
        // the coverage start resolves in the persistence layer.
        let q = PortfolioHistoryQuery::new(None, Some("2026-06-30".into()), None)
            .expect("valid without from");
        assert_eq!(q.from, None);
        // `to` stays required, the direction rule holds when `from`
        // is set.
        assert!(matches!(
            PortfolioHistoryQuery::new(None, None, None),
            Err(Error::InvalidParameter(_))
        ));
        assert!(matches!(
            PortfolioHistoryQuery::new(
                Some("2026-06-30".into()),
                Some("2026-01-01".into()),
                None
            ),
            Err(Error::InvalidParameter(_))
        ));
        let q = PortfolioHistoryQuery::new(
            Some("2026-01-01".into()),
            Some("2026-06-30".into()),
            None,
        )
        .expect("valid");
        assert_eq!(q.from.as_deref(), Some("2026-01-01"));
        assert_eq!(q.account, None);
    }

    /// The maximum period (issue #9): a missing `from` anchors the
    /// series at the earliest date the ledger covers — the first
    /// purchase here, not an invented older date.
    #[test]
    fn portfolio_history_maximum_period_anchors_at_the_coverage_start() {
        let path = temp_path("history-max");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        seed_history(&conn).expect("seed");
        drop(conn);
        let q = PortfolioHistoryQuery::new(None, Some("2026-06-30".to_string()), None)
            .expect("query");
        let history = owned.portfolio_history(&q).expect("history");
        assert_eq!(history.from, "2026-01-01");
        assert_eq!(history.to, "2026-06-30");
        assert_eq!(history.points.first().map(|p| p.date.as_str()), Some("2026-01-01"));
        // The full acceptance scenario still replays: the endpoint
        // carries the final position value (11 × 25.00).
        let last = point(&history, "2026-06-15");
        assert_eq!(minor(&last.market_value), Some(2_750_000));
        cleanup(&path);
    }

    // -- Market data (EPIC #3 / issue #7) -----------------------------------

    /// 0011: the listing identity index, the refresh partial UNIQUE
    /// (NULL `provider_key` rows coexist freely) and the
    /// `previous_close_minor` CHECK.
    #[test]
    fn market_data_migration_pins_the_indexes_and_checks() {
        let path = temp_path("mktdata");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO securities (id, source_id, name, currency_id)
             VALUES (1, 10, 'Titolo test', 1);",
        )
        .expect("seed");
        // Two provider rows on the same (security, date, provider_key)
        // collide — the refresh upsert is the only writer that
        // updates instead of failing.
        let err = conn
            .execute(
                "INSERT INTO price_observations \
                   (id, security_id, date, price_minor, provider_key) \
                 VALUES (1, 1, '2026-06-15', 100, 'mf'), \
                        (2, 1, '2026-06-15', 200, 'mf')",
                [],
            )
            .expect_err("the provider/date UNIQUE must bite");
        assert!(
            err.to_string().contains("UNIQUE") || err.to_string().contains("unique"),
            "got {err}"
        );
        // provider_key NULL rows coexist (the ETL + manual family).
        conn.execute(
            "INSERT INTO price_observations \
               (id, source_id, security_id, date, price_minor) \
             VALUES (10, 77, 1, '2026-06-15', 300), (11, NULL, 1, '2026-06-15', 400)",
            [],
        )
        .expect("ETL + manual rows");
        // A negative previous close fails the 0011 CHECK.
        let err = conn
            .execute(
                "INSERT INTO price_observations \
                   (id, security_id, date, price_minor, previous_close_minor) \
                 VALUES (3, 1, '2026-06-16', 100, -1)",
                [],
            )
            .expect_err("the previous_close CHECK must bite");
        assert!(err.to_string().contains("CHECK"), "got {err}");
        // The listing identity index bites.
        conn.execute(
            "INSERT INTO security_listings \
               (id, security_id, provider, provider_key, manual, updated_at) \
             VALUES (1, 1, 'mf', 'A2A', 1, '2026-12-29T00:00:00Z')",
            [],
        )
        .expect("listing");
        let err = conn
            .execute(
                "INSERT INTO security_listings \
                   (id, security_id, provider, provider_key, manual, updated_at) \
                 VALUES (2, 1, 'mf', 'A2A', 1, '2026-12-29T00:00:00Z')",
                [],
            )
            .expect_err("the identity UNIQUE must bite");
        assert!(
            err.to_string().contains("UNIQUE") || err.to_string().contains("unique"),
            "got {err}"
        );
        cleanup(&path);
    }

    /// Listings CRUD: create, idempotent re-create (the unique index
    /// routes it), update with a collision guard, delete, the
    /// not_found/invalid-parameter spellings.
    #[test]
    fn listings_crud_and_idempotent_recreate() {
        let path = temp_path("listings");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO securities (id, source_id, name, currency_id)
             VALUES (1, 10, 'Titolo test', 1);",
        )
        .expect("seed");

        let input = ListingInput {
            security_id: 1,
            provider: "milano-finanza".into(),
            provider_key: "A2A".into(),
            provider_key2: Some("a2a".into()),
            mic: Some("MI".into()),
            currency_iso: Some("EUR".into()),
            manual: true,
        };
        let created = owned.create_listing(&input).expect("create");
        assert_eq!(created.security_name, "Titolo test");
        assert!(created.manual);
        assert!(!created.updated_at.is_empty());

        // Re-creating the same identity updates the mapping — the
        // ETL-upsert idiom, not a second row.
        let again = owned
            .create_listing(&ListingInput {
                mic: Some("MI.EX".into()),
                ..input.clone()
            })
            .expect("recreate");
        assert_eq!(again.id, created.id, "the unique index routes it");
        assert_eq!(again.mic.as_deref(), Some("MI.EX"));
        assert_eq!(owned.listings().expect("listings").len(), 1);

        // Update moves the identity.
        let updated = owned
            .update_listing(
                created.id,
                &ListingInput {
                    provider_key: "BTZ".into(),
                    ..input.clone()
                },
            )
            .expect("update");
        assert_eq!(updated.provider_key, "BTZ");

        // A collision on the move is a conflict (409), not a bare
        // database error.
        owned
            .create_listing(&ListingInput {
                provider_key: "A2A".into(),
                ..input.clone()
            })
            .expect("second listing");
        let err = owned
            .update_listing(
                updated.id,
                &ListingInput {
                    provider_key: "A2A".into(),
                    ..input.clone()
                },
            )
            .expect_err("clash");
        assert!(matches!(err, Error::Conflict(_)), "{err:?}");

        // Unknown ids are not_found (the path-id spelling).
        let err = owned.delete_listing(999).expect_err("unknown");
        assert!(matches!(err, Error::NotFound(_)), "{err:?}");
        let err = owned
            .update_listing(999, &input)
            .expect_err("unknown");
        assert!(matches!(err, Error::NotFound(_)), "{err:?}");

        // Delete works; the second delete is a 404.
        owned.delete_listing(updated.id).expect("delete");
        let err = owned.delete_listing(updated.id).expect_err("gone");
        assert!(matches!(err, Error::NotFound(_)), "{err:?}");

        // Validation: blank provider/key, unknown security.
        let err = owned
            .create_listing(&ListingInput {
                provider: "  ".into(),
                ..input.clone()
            })
            .expect_err("blank provider");
        assert!(matches!(err, Error::InvalidParameter(_)), "{err:?}");
        let err = owned
            .create_listing(&ListingInput {
                provider_key: "".into(),
                ..input.clone()
            })
            .expect_err("blank key");
        assert!(matches!(err, Error::InvalidParameter(_)), "{err:?}");
        let err = owned
            .create_listing(&ListingInput {
                security_id: 99,
                ..input.clone()
            })
            .expect_err("unknown security");
        assert!(matches!(err, Error::InvalidParameter(_)), "{err:?}");

        cleanup(&path);
    }

    /// record_quote: the refresh upsert updates instead of
    /// duplicating, ETL/manual rows never collide with it, and
    /// quote_status reads the latest per security (stale left false
    /// — the service computes it).
    #[test]
    fn record_quote_upserts_and_quote_status_reads_the_latest() {
        let path = temp_path("quotes");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO securities (id, source_id, name, currency_id)
             VALUES (1, 10, 'Alpha', 1), (2, 11, 'Beta', 1);",
        )
        .expect("seed");

        let quote = RecordedQuote {
            security_id: 1,
            provider: "milano-finanza".into(),
            date: "2026-06-15".into(),
            price: Amount(22_190),
            previous_close: Some(Amount(22_000)),
            observed_at: Some("2026-06-15T17:30:00Z".into()),
            retrieved_at: Some("2026-06-15T17:31:00Z".into()),
        };
        let stored = owned.record_quote(&quote).expect("record");
        assert_eq!(stored.provider_key.as_deref(), Some("milano-finanza"));
        assert_eq!(stored.price.minor_units(), 22_190);
        assert_eq!(stored.previous_close, Some(Amount(22_000)));
        assert!(stored.source_id.is_none(), "refresh rows carry no source id");
        assert!(stored.source.is_none());
        assert!(stored.observed_at.is_some() && stored.retrieved_at.is_some());

        // Same (security, date, provider) → the row updates.
        let moved = RecordedQuote {
            price: Amount(22_500),
            ..quote.clone()
        };
        let updated = owned.record_quote(&moved).expect("re-record");
        assert_eq!(updated.id, stored.id, "the upsert updates in place");
        assert_eq!(updated.price.minor_units(), 22_500);

        // A later date is a different row — the status reads it.
        owned
            .record_quote(&RecordedQuote {
                date: "2026-06-16".into(),
                price: Amount(23_000),
                ..quote.clone()
            })
            .expect("later quote");

        // An ETL-style row (source_id NOT NULL, provider_key NULL)
        // on an earlier date coexists and stays untouched.
        conn.execute(
            "INSERT INTO price_observations \
               (id, source_id, security_id, date, price_minor) \
             VALUES (50, 77, 1, '2026-06-14', 99)",
            [],
        )
        .expect("etl row");
        // A manual entry (create_price_observation) on the same date
        // as the provider row coexists (provider_key NULL).
        owned
            .create_price_observation(&PriceObservationInput {
                security_id: 1,
                date: "2026-06-15".into(),
                price: Amount(21_000),
            })
            .expect("manual entry");

        // Beta has a listing but no observation: it shows up with
        // nulls (the offline reading).
        owned
            .create_listing(&ListingInput {
                security_id: 2,
                provider: "milano-finanza".into(),
                provider_key: "BTZ".into(),
                provider_key2: None,
                mic: None,
                currency_iso: None,
                manual: true,
            })
            .expect("listing b");

        let status = owned.quote_status(None).expect("status");
        assert_eq!(status.len(), 2, "Alpha + Beta");
        assert_eq!(status[0].security_name, "Alpha");
        assert!(!status[0].stale, "persistence leaves stale false");
        assert_eq!(status[0].last_date.as_deref(), Some("2026-06-16"));
        assert_eq!(status[0].last_price, Some(Amount(23_000)));
        assert_eq!(status[0].provider, None, "Alpha has no listing");
        assert_eq!(status[1].security_name, "Beta");
        assert_eq!(status[1].last_date, None);
        assert_eq!(status[1].last_price, None);
        assert_eq!(
            status[1].provider.as_deref(),
            Some("milano-finanza"),
            "the listing identity resolves"
        );
        assert_eq!(status[1].provider_key.as_deref(), Some("BTZ"));

        // The filter restricts to one security.
        let only = owned.quote_status(Some(2)).expect("filtered");
        assert_eq!(only.len(), 1);
        assert_eq!(only[0].security_id, 2);

        cleanup(&path);
    }

    /// record_history: the CLOSE of every point is recorded through
    /// the refresh route; a re-run updates instead of duplicating.
    #[test]
    fn record_history_backfills_closes_through_the_refresh_route() {
        let path = temp_path("history");
        let owned = OwnedDatabase::open(&path).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO securities (id, source_id, name, currency_id)
             VALUES (1, 10, 'Alpha', 1);",
        )
        .expect("seed");

        let point = |date: &str, close: i64| HistoryPoint {
            date: date.into(),
            open: Amount(close),
            high: Amount(close + 500),
            low: Amount(close - 500),
            close: Amount(close),
            volume: Some(1_000),
        };
        let points = vec![
            point("2026-06-26", 10_200),
            point("2026-06-29", 10_400),
            point("2026-06-30", 10_600),
        ];
        let n = owned
            .record_history(1, "milano-finanza", &points)
            .expect("backfill");
        assert_eq!(n, 3);

        // Idempotent: a re-run updates the same rows.
        let n2 = owned
            .record_history(1, "milano-finanza", &points)
            .expect("re-run");
        assert_eq!(n2, 3);

        let q = PriceObservationQuery::new(None, None, None).expect("query");
        let obs = owned.price_observations(&q).expect("observations");
        assert_eq!(obs.len(), 3, "one row per date");
        assert!(obs
            .iter()
            .all(|o| o.provider_key.as_deref() == Some("milano-finanza")));
        assert!(obs.iter().all(|o| o.source_id.is_none()));
        let closes: Vec<i64> = obs.iter().map(|o| o.price.minor_units()).collect();
        assert_eq!(closes, vec![10_200, 10_400, 10_600], "chronological");

        // An unknown security is invalid-parameter (require_ref), a
        // blank provider likewise.
        let err = owned
            .record_history(99, "milano-finanza", &points)
            .expect_err("unknown");
        assert!(matches!(err, Error::InvalidParameter(_)), "{err:?}");
        let err = owned
            .record_history(1, "  ", &points)
            .expect_err("blank provider");
        assert!(matches!(err, Error::InvalidParameter(_)), "{err:?}");

        cleanup(&path);
    }
}
