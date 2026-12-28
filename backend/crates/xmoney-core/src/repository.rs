//! Repository contracts (dependency inversion).
//!
//! The core defines *what* is needed; `xmoney-persistence` implements it
//! with rusqlite/SQLite and `xmoney-api` consumes it through the services.

use crate::domain::{
    Account, Budget, Category, Currency, Payee, Security, TransferPage, TransactionPage,
};
use crate::error::Result;
use crate::models::{
    DatabaseInfo, HealthResponse, Relationship, RecordPage, SchemaDump, TableSchema, TableSummary,
};

/// Default page size for record queries.
pub const DEFAULT_LIMIT: u32 = 50;
/// Hard maximum page size (protects the database and the browser).
pub const MAX_LIMIT: u32 = 500;

/// Normalised, validated parameters for a paged record query.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecordQuery {
    /// Column to sort by (already validated against the table schema).
    pub order_by: Option<String>,
    /// Sort direction.
    pub descending: bool,
    /// Page size (between 1 and [`MAX_LIMIT`]).
    pub limit: u32,
    /// Rows to skip.
    pub offset: u64,
}

impl RecordQuery {
    /// Builds a query from raw optional parameters, applying defaults and
    /// bounds. Returns an error when `limit`/`offset` are out of range or
    /// `descending` is requested without `order_by`.
    pub fn new(
        order_by: Option<String>,
        descending: bool,
        limit: Option<u32>,
        offset: Option<u64>,
    ) -> Result<Self> {
        let limit = limit.unwrap_or(DEFAULT_LIMIT);
        if limit == 0 {
            return Err(crate::error::Error::InvalidParameter(
                "limit must be >= 1".to_string(),
            ));
        }
        if limit > MAX_LIMIT {
            return Err(crate::error::Error::InvalidParameter(format!(
                "limit must be <= {MAX_LIMIT} (got {limit})"
            )));
        }
        let offset = offset.unwrap_or(0);
        let order_by = order_by
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if order_by.is_none() && descending {
            // Not an error per se, but meaningless; keep it explicit.
            return Err(crate::error::Error::InvalidParameter(
                "order=desc requires order_by".to_string(),
            ));
        }
        let descending = order_by.is_some() && descending;
        Ok(Self {
            order_by,
            descending,
            limit,
            offset,
        })
    }
}

/// Read-only introspection of the SQLite database.
pub trait DatabaseIntrospection: Send + Sync {
    /// General database information (version, size, counts, integrity).
    fn database_info(&self) -> Result<DatabaseInfo>;
    /// Full schema dump: tables with columns/PK/FK/indexes, plus views.
    fn schema(&self) -> Result<SchemaDump>;
    /// Lightweight list of tables and views with row counts.
    fn tables(&self) -> Result<Vec<TableSummary>>;
    /// Detailed schema of a single table or view.
    fn table_schema(&self, table: &str) -> Result<TableSchema>;
    /// Relationships: declared foreign keys plus handle-convention inference.
    fn relationships(&self) -> Result<Vec<Relationship>>;
    /// Health of the database connection and integrity check.
    fn health(&self) -> Result<HealthResponse>;
}

/// Paged, ordered access to the records of a table or view.
pub trait RecordAccess: Send + Sync {
    /// Fetches one page of records.
    ///
    /// `table` must already be a canonical name present in the schema.
    fn records(&self, table: &str, query: &RecordQuery) -> Result<RecordPage>;
}

/// Normalised, validated pagination parameters (limit/offset only).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PageQuery {
    /// Page size (between 1 and [`MAX_LIMIT`]).
    pub limit: u32,
    /// Rows to skip.
    pub offset: u64,
}

impl PageQuery {
    /// Builds a page query from raw optional parameters, applying the same
    /// defaults and bounds as [`RecordQuery`].
    pub fn new(limit: Option<u32>, offset: Option<u64>) -> Result<Self> {
        let limit = limit.unwrap_or(DEFAULT_LIMIT);
        if limit == 0 {
            return Err(crate::error::Error::InvalidParameter(
                "limit must be >= 1".to_string(),
            ));
        }
        if limit > MAX_LIMIT {
            return Err(crate::error::Error::InvalidParameter(format!(
                "limit must be <= {MAX_LIMIT} (got {limit})"
            )));
        }
        Ok(Self {
            limit,
            offset: offset.unwrap_or(0),
        })
    }
}

/// Normalised, validated filters for the transaction query.
///
/// Invariant: dates are ISO `YYYY-MM-DD` text (the storage format of
/// `TRN.dt`); an empty/whitespace-only filter is treated as absent; a
/// reversed `from`/`to` range is rejected.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransactionQuery {
    /// Restrict to one account (`TRN.hacct`).
    pub account: Option<crate::domain::AccountId>,
    /// Restrict to one category (`TRN.hcat`).
    pub category: Option<crate::domain::CategoryId>,
    /// Restrict to one payee (`TRN.hpay`).
    pub payee: Option<crate::domain::PayeeId>,
    /// Inclusive start date (`TRN.dt >= from`).
    pub from: Option<String>,
    /// Inclusive end date (`TRN.dt <= to`).
    pub to: Option<String>,
    /// Page size (between 1 and [`MAX_LIMIT`]).
    pub limit: u32,
    /// Rows to skip.
    pub offset: u64,
}

impl TransactionQuery {
    /// Builds a query from raw client parameters, validating dates and
    /// pagination bounds.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        account: Option<i64>,
        category: Option<i64>,
        payee: Option<i64>,
        from: Option<String>,
        to: Option<String>,
        limit: Option<u32>,
        offset: Option<u64>,
    ) -> Result<Self> {
        let page = PageQuery::new(limit, offset)?;
        let from = normalise_date(from, "from")?;
        let to = normalise_date(to, "to")?;
        if let (Some(f), Some(t)) = (from.as_deref(), to.as_deref()) {
            if f > t {
                return Err(crate::error::Error::InvalidParameter(format!(
                    "'from' ({f}) must be <= 'to' ({t})"
                )));
            }
        }
        Ok(Self {
            account: account.map(crate::domain::AccountId),
            category: category.map(crate::domain::CategoryId),
            payee: payee.map(crate::domain::PayeeId),
            from,
            to,
            limit: page.limit,
            offset: page.offset,
        })
    }
}

/// Trims an optional date filter and validates the ISO `YYYY-MM-DD` shape.
///
/// Month is checked to be 1..=12 and day 1..=31 (calendar exactness, e.g.
/// 31 February, is intentionally not enforced — the comparison is textual
/// and the source stores the same format).
///
/// `pub`: shared with the owned-register query (Task 007) and the
/// budget write path (Task 011), which validate their dates with the
/// exact same rules.
pub fn normalise_date(raw: Option<String>, name: &str) -> Result<Option<String>> {
    let Some(raw) = raw else { return Ok(None) };
    let s = raw.trim();
    if s.is_empty() {
        return Ok(None);
    }
    let bytes = s.as_bytes();
    let valid = bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[..4].iter().all(u8::is_ascii_digit)
        && bytes[5..7].iter().all(u8::is_ascii_digit)
        && bytes[8..10].iter().all(u8::is_ascii_digit);
    let month_ok = valid && {
        let m: i64 = s[5..7].parse().unwrap_or(0);
        (1..=12).contains(&m)
    };
    let day_ok = valid && {
        let d: i64 = s[8..10].parse().unwrap_or(0);
        (1..=31).contains(&d)
    };
    if !month_ok || !day_ok {
        return Err(crate::error::Error::InvalidParameter(format!(
            "'{name}' must be an ISO date YYYY-MM-DD (got '{s}')"
        )));
    }
    Ok(Some(s.to_string()))
}

/// Read-only access to the XMoney domain entities (Task 002).
///
/// Implemented by the persistence layer over short-lived read-only SQLite
/// connections; consumed by [`crate::DomainService`]. Every query returns
/// fully-resolved entities (names joined, balances computed) — clients
/// never stitch handles together.
pub trait DomainAccess: Send + Sync {
    /// Accounts with balances computed from `TRN` (never `XACCT.amtBalance`).
    fn accounts(&self) -> Result<Vec<Account>>;
    /// One page of transactions matching the query, newest first.
    fn transactions(&self, query: &TransactionQuery) -> Result<TransactionPage>;
    /// One page of transfer pairs (`TRN_XFER`), newest first.
    fn transfers(&self, query: &PageQuery) -> Result<TransferPage>;
    /// Categories (hierarchical).
    fn categories(&self) -> Result<Vec<Category>>;
    /// Payees/counters.
    fn payees(&self) -> Result<Vec<Payee>>;
    /// Currencies.
    fn currencies(&self) -> Result<Vec<Currency>>;
    /// Securities.
    fn securities(&self) -> Result<Vec<Security>>;
    /// Budgets with their items.
    fn budgets(&self) -> Result<Vec<Budget>>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_query_defaults_and_bounds() {
        let q = PageQuery::new(None, None).unwrap();
        assert_eq!(q.limit, DEFAULT_LIMIT);
        assert_eq!(q.offset, 0);
        assert!(matches!(
            PageQuery::new(Some(0), None),
            Err(crate::error::Error::InvalidParameter(_))
        ));
        assert!(matches!(
            PageQuery::new(Some(MAX_LIMIT + 1), None),
            Err(crate::error::Error::InvalidParameter(_))
        ));
    }

    #[test]
    fn transaction_query_validates_dates() {
        let q = TransactionQuery::new(None, None, None, None, None, None, None).unwrap();
        assert_eq!(q.limit, DEFAULT_LIMIT);
        assert!(q.from.is_none() && q.to.is_none());

        // Whitespace-only filters are absent:
        let q = TransactionQuery::new(None, None, None, Some("  ".into()), None, None, None)
            .unwrap();
        assert!(q.from.is_none());

        // Valid ISO dates survive (trimmed):
        let q = TransactionQuery::new(
            Some(1),
            Some(2),
            Some(3),
            Some(" 2026-01-01 ".into()),
            Some("2026-12-31".into()),
            None,
            None,
        )
        .unwrap();
        assert_eq!(q.from.as_deref(), Some("2026-01-01"));
        assert_eq!(q.to.as_deref(), Some("2026-12-31"));
        assert_eq!(q.account.map(|a| a.0), Some(1));

        // Malformed / out-of-range:
        for bad in ["2026-13-01", "2026-01-32", "2026-1-1", "not-a-date", "20260101"] {
            assert!(
                matches!(
                    TransactionQuery::new(None, None, None, Some(bad.into()), None, None, None),
                    Err(crate::error::Error::InvalidParameter(_))
                ),
                "{bad} should be rejected"
            );
        }

        // Reversed range:
        assert!(matches!(
            TransactionQuery::new(
                None, None, None,
                Some("2026-06-01".into()), Some("2026-01-01".into()),
                None, None
            ),
            Err(crate::error::Error::InvalidParameter(_))
        ));
    }
}