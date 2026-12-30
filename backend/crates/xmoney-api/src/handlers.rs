//! HTTP handlers: thin adapters from Axum to [`xmoney_core::DatabaseService`].
//!
//! Every database call runs inside `spawn_blocking`; handlers contain no
//! business rules.

use axum::extract::Multipart;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use utoipa::IntoParams;
use xmoney_core::domain::{
    Account, Budget, Category, Currency, Payee, Security, TransferPage, TransactionPage,
};
use xmoney_core::owned::{
    AccountInput, AnnualReport, BudgetInput, BudgetItemInput, BudgetVariance, CashFlowProjection,
    CategoryInput, ClassificationInput, ClassificationItemInput, CurrencyInput, FxQuote, GroupInput,
    ListingInput, OccurrenceInput,
    OccurrenceQuery, OwnedAccess, OwnedAccount, OwnedBudget, OwnedBudgetItem, OwnedCategory,
    OwnedClassification, OwnedClassificationItem, OwnedCurrency, OwnedGroup,
    OwnedInfo, OwnedInvestmentTransaction, OwnedOccurrence, OwnedPayee, OwnedPosition,
    OwnedPriceObservation, OwnedRecurrence, OwnedSecurity, OwnedListing, OwnedTransaction,
    OwnedTransactionPage, OwnedTransactionQuery, PayeeInput, PositionInput, PortfolioHistoryQuery,
    PortfolioQuery, PortfolioValuation, PriceObservationInput, PriceObservationQuery,
    ProjectionQuery,
    QuoteHistoryInput, QuoteHistoryReport, QuoteStatusReport, RecurrenceInput, RefreshReport,
    SecurityInput, SicMapping, SplitInput,
    TransactionInput, TransactionSplit, TransactionStatus,
};
use xmoney_core::EtlReport;
use xmoney_core::portfolio::{HoldingLot, HoldingsReport, PortfolioHistory};
use xmoney_core::reports::{
    ReportAccountBalances, ReportAccountBalancesQuery, ReportAccountHistory,
    ReportAccountHistoryQuery, ReportActivity, ReportActivityQuery, ReportBalances,
    ReportBalancesQuery, ReportNetWorth, ReportNetWorthHistory, ReportNetWorthHistoryQuery,
    ReportNetWorthQuery,
};
use xmoney_core::models::{
    DatabaseInfo, HealthCheck, HealthResponse, RecordPage, Relationship, SchemaDump, TableSchema,
    TableSummary,
};
use xmoney_core::Error;

use crate::backup::BackupInfo;
use crate::errors::{ApiError, ErrorResponse};
use crate::import;
use crate::import::{ConfirmOutput, ImportPreview, JobView};
use crate::state::AppState;
use xmoney_core::owned::ImportLineage;

/// Converts a core error into the structured HTTP error envelope.
fn api_error(e: Error) -> ErrorResponse {
    ErrorResponse::from_core(e)
}

/// Converts a transport-neutral application error (issue #7's quote
/// service answers [`ApiError`] directly) into the HTTP envelope.
fn api_error_app(e: ApiError) -> ErrorResponse {
    ErrorResponse::from_api(e)
}

/// Runs a blocking core call on the blocking pool and unwraps the join.
async fn blocking<T: Send + 'static, F: FnOnce() -> xmoney_core::Result<T> + Send + 'static>(
    f: F,
) -> xmoney_core::Result<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| Error::Database(format!("blocking task failed: {e}")))?
}

/// The [`blocking`] variant for calls answering the transport-neutral
/// [`ApiError`] (issue #7's quote service): the join failure keeps
/// the `database_error` code of the core variant.
async fn blocking_app<T: Send + 'static, F: FnOnce() -> std::result::Result<T, ApiError> + Send + 'static>(
    f: F,
) -> std::result::Result<T, ApiError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| {
            ApiError::custom("database_error", format!("blocking task failed: {e}"))
        })?
}

/// Query parameters of `GET /database/tables/{table}/records`.
#[derive(Deserialize, IntoParams)]
pub struct RecordsParams {
    /// Maximum number of records returned (1..=500, default 50).
    #[param(minimum = 1, maximum = 500)]
    pub limit: Option<u32>,
    /// Number of records to skip (default 0).
    #[param(minimum = 0)]
    pub offset: Option<u64>,
    /// Column to sort by; validated against the table schema.
    pub order_by: Option<String>,
    /// Sort direction: `asc` or `desc` (requires `order_by`).
    pub order: Option<String>,
}

/// `GET /api/v1/health`
#[utoipa::path(
    get,
    path = "/api/v1/health",
    tag = "health",
    responses(
        (status = 200, description = "Health report", body = HealthResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn health(State(state): State<AppState>) -> Result<Json<HealthResponse>, ErrorResponse> {
    // Issue #1's empty first run: with no source the API is still
    // healthy — the owned database works, the source views report the
    // absence explicitly instead of failing.
    match state.source.service() {
        Some(svc) => Ok(Json(blocking(move || svc.health()).await.map_err(api_error)?)),
        None => Ok(Json(HealthResponse::new(vec![HealthCheck {
            name: "source".into(),
            ok: true,
            detail: Some("absent — no Microsoft Money source imported".into()),
        }]))),
    }
}

/// `GET /api/v1/database/info`
#[utoipa::path(
    get,
    path = "/api/v1/database/info",
    tag = "database",
    responses(
        (status = 200, description = "Database information", body = DatabaseInfo),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
        (status = 503, description = "Database not found", body = ErrorResponse),
    )
)]
pub async fn database_info(State(state): State<AppState>) -> Result<Json<DatabaseInfo>, ErrorResponse> {
    let svc = state.require_service().map_err(api_error)?;
    Ok(Json(blocking(move || svc.database_info()).await.map_err(api_error)?))
}

/// `GET /api/v1/database/schema`
#[utoipa::path(
    get,
    path = "/api/v1/database/schema",
    tag = "database",
    responses(
        (status = 200, description = "Full schema dump", body = SchemaDump),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn database_schema(State(state): State<AppState>) -> Result<Json<SchemaDump>, ErrorResponse> {
    let svc = state.require_service().map_err(api_error)?;
    Ok(Json(blocking(move || svc.schema()).await.map_err(api_error)?))
}

/// `GET /api/v1/database/tables`
#[utoipa::path(
    get,
    path = "/api/v1/database/tables",
    tag = "database",
    responses(
        (status = 200, description = "Tables and views with row counts", body = Vec<TableSummary>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn database_tables(State(state): State<AppState>) -> Result<Json<Vec<TableSummary>>, ErrorResponse> {
    let svc = state.require_service().map_err(api_error)?;
    Ok(Json(blocking(move || svc.tables()).await.map_err(api_error)?))
}

/// `GET /api/v1/database/tables/{table}/schema`
#[utoipa::path(
    get,
    path = "/api/v1/database/tables/{table}/schema",
    tag = "database",
    params(("table" = String, Path, description = "Table or view name (case-insensitive)")),
    responses(
        (status = 200, description = "Table schema", body = TableSchema),
        (status = 400, description = "Invalid table name", body = ErrorResponse),
        (status = 404, description = "Table not found", body = ErrorResponse),
    )
)]
pub async fn table_schema(
    State(state): State<AppState>,
    Path(table): Path<String>,
) -> Result<Json<TableSchema>, ErrorResponse> {
    let svc = state.require_service().map_err(api_error)?;
    Ok(Json(blocking(move || svc.table_schema(&table)).await.map_err(api_error)?))
}

/// `GET /api/v1/database/tables/{table}/records`
#[utoipa::path(
    get,
    path = "/api/v1/database/tables/{table}/records",
    tag = "database",
    params(("table" = String, Path, description = "Table or view name (case-insensitive)"), RecordsParams),
    responses(
        (status = 200, description = "One page of records", body = RecordPage),
        (status = 400, description = "Invalid parameter (limit, order, order_by)", body = ErrorResponse),
        (status = 404, description = "Table not found", body = ErrorResponse),
    )
)]
pub async fn table_records(
    State(state): State<AppState>,
    Path(table): Path<String>,
    Query(params): Query<RecordsParams>,
) -> Result<Json<RecordPage>, ErrorResponse> {
    let descending = match params.order.as_deref().map(str::to_ascii_lowercase) {
        Some(d) if d == "desc" => true,
        Some(d) if d == "asc" => false,
        Some(other) => {
            return Err(api_error(Error::InvalidParameter(format!(
                "order must be 'asc' or 'desc' (got '{other}')"
            ))));
        }
        None => false,
    };
    let svc = state.require_service().map_err(api_error)?;
    Ok(Json(
        blocking(move || {
            svc.records(
                &table,
                params.order_by.clone(),
                descending,
                params.limit,
                params.offset,
            )
        })
        .await
        .map_err(api_error)?,
    ))
}

/// `GET /api/v1/database/relationships`
#[utoipa::path(
    get,
    path = "/api/v1/database/relationships",
    tag = "database",
    responses(
        (status = 200, description = "Table relationships (verified and hypothesized)", body = Vec<Relationship>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn database_relationships(
    State(state): State<AppState>,
) -> Result<Json<Vec<Relationship>>, ErrorResponse> {
    let svc = state.require_service().map_err(api_error)?;
    Ok(Json(blocking(move || svc.relationships()).await.map_err(api_error)?))
}

/// `GET /api/v1/openapi.json`
#[utoipa::path(
    get,
    path = "/api/v1/openapi.json",
    tag = "meta",
    responses((status = 200, description = "OpenAPI 3 document"))
)]
pub async fn openapi_spec() -> Json<serde_json::Value> {
    let spec = <crate::openapi::ApiDoc as utoipa::OpenApi>::openapi();
    let text = spec.to_json().unwrap_or_else(|_| "{}".to_string());
    Json(serde_json::from_str(&text).unwrap_or_else(|_| serde_json::json!({})))
}

// ---------------------------------------------------------------------------
// Domain endpoints (Task 002): typed Money entities under `/api/v1/domain`.
// ---------------------------------------------------------------------------

/// Query parameters of `GET /domain/transactions`.
#[derive(Deserialize, IntoParams)]
pub struct TransactionsParams {
    /// Restrict to one account (`ACCT.hacct`).
    pub account: Option<i64>,
    /// Restrict to one category (`CAT.hcat`).
    pub category: Option<i64>,
    /// Restrict to one payee (`PAY.hpay`).
    pub payee: Option<i64>,
    /// Inclusive start date, ISO `YYYY-MM-DD` (`TRN.dt >= from`).
    pub from: Option<String>,
    /// Inclusive end date, ISO `YYYY-MM-DD` (`TRN.dt <= to`).
    pub to: Option<String>,
    /// Maximum number of transactions returned (1..=500, default 50).
    #[param(minimum = 1, maximum = 500)]
    pub limit: Option<u32>,
    /// Number of transactions to skip (default 0).
    #[param(minimum = 0)]
    pub offset: Option<u64>,
}

/// Query parameters of `GET /domain/transfers`.
#[derive(Deserialize, IntoParams)]
pub struct TransfersParams {
    /// Maximum number of transfer pairs returned (1..=500, default 50).
    #[param(minimum = 1, maximum = 500)]
    pub limit: Option<u32>,
    /// Number of pairs to skip (default 0).
    #[param(minimum = 0)]
    pub offset: Option<u64>,
}

/// `GET /api/v1/domain/accounts`
#[utoipa::path(
    get,
    path = "/api/v1/domain/accounts",
    tag = "domain",
    responses(
        (status = 200, description = "Accounts with balances computed from TRN", body = Vec<Account>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn domain_accounts(State(state): State<AppState>) -> Result<Json<Vec<Account>>, ErrorResponse> {
    let svc = state.require_domain().map_err(api_error)?;
    Ok(Json(blocking(move || svc.accounts()).await.map_err(api_error)?))
}

/// `GET /api/v1/domain/transactions`
#[utoipa::path(
    get,
    path = "/api/v1/domain/transactions",
    tag = "domain",
    params(TransactionsParams),
    responses(
        (status = 200, description = "One page of transactions, newest first", body = TransactionPage),
        (status = 400, description = "Invalid filter (account, category, payee, from, to, limit)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn domain_transactions(
    State(state): State<AppState>,
    Query(params): Query<TransactionsParams>,
) -> Result<Json<TransactionPage>, ErrorResponse> {
    let svc = state.require_domain().map_err(api_error)?;
    Ok(Json(
        blocking(move || {
            svc.query_transactions(
                params.account,
                params.category,
                params.payee,
                params.from,
                params.to,
                params.limit,
                params.offset,
            )
        })
        .await
        .map_err(api_error)?,
    ))
}

/// `GET /api/v1/domain/transfers`
#[utoipa::path(
    get,
    path = "/api/v1/domain/transfers",
    tag = "domain",
    params(TransfersParams),
    responses(
        (status = 200, description = "One page of transfer pairs (TRN_XFER), newest first", body = TransferPage),
        (status = 400, description = "Invalid limit/offset", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn domain_transfers(
    State(state): State<AppState>,
    Query(params): Query<TransfersParams>,
) -> Result<Json<TransferPage>, ErrorResponse> {
    let svc = state.require_domain().map_err(api_error)?;
    Ok(Json(
        blocking(move || svc.query_transfers(params.limit, params.offset))
            .await
            .map_err(api_error)?,
    ))
}

/// `GET /api/v1/domain/categories`
#[utoipa::path(
    get,
    path = "/api/v1/domain/categories",
    tag = "domain",
    responses(
        (status = 200, description = "Categories (hierarchical)", body = Vec<Category>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn domain_categories(State(state): State<AppState>) -> Result<Json<Vec<Category>>, ErrorResponse> {
    let svc = state.require_domain().map_err(api_error)?;
    Ok(Json(blocking(move || svc.categories()).await.map_err(api_error)?))
}

/// `GET /api/v1/domain/payees`
#[utoipa::path(
    get,
    path = "/api/v1/domain/payees",
    tag = "domain",
    responses(
        (status = 200, description = "Payees/counters", body = Vec<Payee>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn domain_payees(State(state): State<AppState>) -> Result<Json<Vec<Payee>>, ErrorResponse> {
    let svc = state.require_domain().map_err(api_error)?;
    Ok(Json(blocking(move || svc.payees()).await.map_err(api_error)?))
}

/// `GET /api/v1/domain/currencies`
#[utoipa::path(
    get,
    path = "/api/v1/domain/currencies",
    tag = "domain",
    responses(
        (status = 200, description = "Currencies", body = Vec<Currency>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn domain_currencies(State(state): State<AppState>) -> Result<Json<Vec<Currency>>, ErrorResponse> {
    let svc = state.require_domain().map_err(api_error)?;
    Ok(Json(blocking(move || svc.currencies()).await.map_err(api_error)?))
}

/// `GET /api/v1/domain/securities`
#[utoipa::path(
    get,
    path = "/api/v1/domain/securities",
    tag = "domain",
    responses(
        (status = 200, description = "Securities", body = Vec<Security>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn domain_securities(State(state): State<AppState>) -> Result<Json<Vec<Security>>, ErrorResponse> {
    let svc = state.require_domain().map_err(api_error)?;
    Ok(Json(blocking(move || svc.securities()).await.map_err(api_error)?))
}

/// `GET /api/v1/domain/budgets`
#[utoipa::path(
    get,
    path = "/api/v1/domain/budgets",
    tag = "domain",
    responses(
        (status = 200, description = "Budgets with their items", body = Vec<Budget>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn domain_budgets(State(state): State<AppState>) -> Result<Json<Vec<Budget>>, ErrorResponse> {
    let svc = state.require_domain().map_err(api_error)?;
    Ok(Json(blocking(move || svc.budgets()).await.map_err(api_error)?))
}
/// `GET /api/v1/owned/info` — snapshot of the XMoney-owned database (Task 003).
#[utoipa::path(
    get,
    path = "/api/v1/owned/info",
    tag = "owned",
    responses(
        (status = 200, description = "Schema version, migration history and per-table row counts (no financial data)", body = OwnedInfo),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_info(State(state): State<AppState>) -> Result<Json<OwnedInfo>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.info()).await.map_err(api_error)?))
}

// ---------------------------------------------------------------------------
// ETL (Task 004): one-way source → owned migration, triggered explicitly.
// ---------------------------------------------------------------------------

/// `POST /api/v1/owned/etl` — runs the idempotent one-way ETL and returns
/// the reconciliation report.
#[utoipa::path(
    post,
    path = "/api/v1/owned/etl",
    tag = "owned",
    responses(
        (status = 200, description = "ETL report: rows upserted per table and reconciliation checks (counts/aggregates only)", body = EtlReport),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_etl(State(state): State<AppState>) -> Result<Json<EtlReport>, ErrorResponse> {
    // The ETL orchestration lives in `xmoney-persistence` (the only crate
    // that sees both adapters); the handler only triggers it. Both
    // adapters are cloneable path-holders, so this is cheap.
    let source = state.require_domain().map_err(api_error)?.domain().clone();
    let owned = state.owned.clone();
    let report = blocking(move || xmoney_persistence::run_etl(&source, &owned))
        .await
        .map_err(api_error)?;
    // Log-safe: counts and the overall verdict, never financial data.
    tracing::info!(
        tables = report.migrated.len(),
        checks = report.checks.len(),
        ok = report.ok,
        "owned database ETL completed"
    );
    Ok(Json(report))
}

// ---------------------------------------------------------------------------
// Account management (Task 006): CRUD-ish views over the owned database.
// Balances are computed from transactions, never stored; closing is
// non-destructive (the row and its transactions stay).
// ---------------------------------------------------------------------------

/// `GET /api/v1/owned/accounts` — every account with its computed
/// balance, ordered by name.
#[utoipa::path(
    get,
    path = "/api/v1/owned/accounts",
    tag = "owned",
    responses(
        (status = 200, description = "Accounts ordered by name, balances computed from the ledger", body = Vec<OwnedAccount>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_accounts(
    State(state): State<AppState>,
) -> Result<Json<Vec<OwnedAccount>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.accounts()).await.map_err(api_error)?))
}

/// `GET /api/v1/owned/currencies` — every currency with its provenance
/// and referencing-account count (issue #1): works with **no source**
/// (the empty first run's currency setup).
#[utoipa::path(
    get,
    path = "/api/v1/owned/currencies",
    tag = "owned",
    responses(
        (status = 200, description = "Currencies ordered by name", body = Vec<OwnedCurrency>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_currencies(
    State(state): State<AppState>,
) -> Result<Json<Vec<OwnedCurrency>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.owned_currencies()).await.map_err(api_error)?))
}

/// `POST /api/v1/owned/currencies` — creates a currency inside XMoney
/// (`source_id` stays `NULL`; an ETL re-sync never touches it).
#[utoipa::path(
    post,
    path = "/api/v1/owned/currencies",
    tag = "owned",
    request_body = CurrencyInput,
    responses(
        (status = 201, description = "The created currency", body = OwnedCurrency),
        (status = 400, description = "Invalid input (empty name)", body = ErrorResponse),
        (status = 409, description = "A currency with this name already exists (issue #37)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_currency_create(
    State(state): State<AppState>,
    Json(input): Json<CurrencyInput>,
) -> Result<(StatusCode, Json<OwnedCurrency>), ErrorResponse> {
    let owned = state.owned.clone();
    let currency = blocking(move || owned.create_currency(&input))
        .await
        .map_err(api_error)?;
    // Log-safe: the handle only, never the name.
    tracing::info!(currency_id = currency.id, "currency created");
    Ok((StatusCode::CREATED, Json(currency)))
}

/// `POST /api/v1/owned/accounts` — creates an account inside XMoney
/// (`source_id` stays `NULL`; the ETL never touches it).
#[utoipa::path(
    post,
    path = "/api/v1/owned/accounts",
    tag = "owned",
    request_body = AccountInput,
    responses(
        (status = 201, description = "The created account", body = OwnedAccount),
        (status = 400, description = "Invalid input (empty name or unknown currency)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_account_create(
    State(state): State<AppState>,
    Json(input): Json<AccountInput>,
) -> Result<(StatusCode, Json<OwnedAccount>), ErrorResponse> {
    let owned = state.owned.clone();
    let account = blocking(move || owned.create_account(&input))
        .await
        .map_err(api_error)?;
    // Log-safe: the handle only, never the name or the money.
    tracing::info!(account_id = account.id, "account created");
    Ok((StatusCode::CREATED, Json(account)))
}

/// `PATCH /api/v1/owned/accounts/{id}` — replaces the managed fields
/// (name, currency, kind, institution); a full replace, not a merge.
#[utoipa::path(
    patch,
    path = "/api/v1/owned/accounts/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned account handle")),
    request_body = AccountInput,
    responses(
        (status = 200, description = "The updated account", body = OwnedAccount),
        (status = 400, description = "Invalid input", body = ErrorResponse),
        (status = 404, description = "Unknown account", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_account_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<AccountInput>,
) -> Result<Json<OwnedAccount>, ErrorResponse> {
    let owned = state.owned.clone();
    let account = blocking(move || owned.update_account(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(account_id = account.id, "account updated");
    Ok(Json(account))
}

/// `POST /api/v1/owned/accounts/{id}/close` — non-destructive close: the
/// row and its transactions stay; `closed_on` is stamped once.
#[utoipa::path(
    post,
    path = "/api/v1/owned/accounts/{id}/close",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned account handle")),
    responses(
        (status = 200, description = "The closed account", body = OwnedAccount),
        (status = 404, description = "Unknown account", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_account_close(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<OwnedAccount>, ErrorResponse> {
    let owned = state.owned.clone();
    let account = blocking(move || owned.set_account_closed(id, true))
        .await
        .map_err(api_error)?;
    tracing::info!(account_id = account.id, closed = true, "account closed");
    Ok(Json(account))
}

/// `POST /api/v1/owned/accounts/{id}/reopen` — clears the close stamp;
/// no transaction is ever removed by a close/reopen cycle.
#[utoipa::path(
    post,
    path = "/api/v1/owned/accounts/{id}/reopen",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned account handle")),
    responses(
        (status = 200, description = "The reopened account", body = OwnedAccount),
        (status = 404, description = "Unknown account", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_account_reopen(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<OwnedAccount>, ErrorResponse> {
    let owned = state.owned.clone();
    let account = blocking(move || owned.set_account_closed(id, false))
        .await
        .map_err(api_error)?;
    tracing::info!(account_id = account.id, closed = false, "account reopened");
    Ok(Json(account))
}

// ---------------------------------------------------------------------------
// Transaction register (Task 007): the owned ledger with filters,
// pagination, transfer counterparts and the clearing status. Splits are
// XMoney's own feature (the source TRN_SPLIT is empty).
// ---------------------------------------------------------------------------

/// Query parameters of `GET /owned/transactions`.
#[derive(Deserialize, IntoParams)]
pub struct OwnedTransactionsParams {
    /// Restrict to one account (owned handle).
    pub account: Option<i64>,
    /// Restrict to one category (owned handle).
    pub category: Option<i64>,
    /// Expand the category filter to the category's full subtree
    /// (issue #29); a no-op without `category`.
    pub subtree: Option<bool>,
    /// Restrict to one payee (owned handle).
    pub payee: Option<i64>,
    /// Restrict to one classification-1 item (owned handle, issue
    /// #30).
    pub classification_1: Option<i64>,
    /// Restrict to one classification-2 item (owned handle, issue
    /// #30).
    pub classification_2: Option<i64>,
    /// Restrict to one clearing status: `uncleared`, `cleared` or
    /// `reconciled`.
    pub status: Option<String>,
    /// Case-insensitive substring of the memo.
    pub q: Option<String>,
    /// Inclusive start date, ISO `YYYY-MM-DD`.
    pub from: Option<String>,
    /// Inclusive end date, ISO `YYYY-MM-DD`.
    pub to: Option<String>,
    /// Maximum number of transactions returned (1..=500, default 50).
    #[param(minimum = 1, maximum = 500)]
    pub limit: Option<u32>,
    /// Number of transactions to skip (default 0).
    #[param(minimum = 0)]
    pub offset: Option<u64>,
}

/// `GET /api/v1/owned/transactions` — one page of the owned register,
/// newest first (NULL dates last), transfer counterparts resolved.
#[utoipa::path(
    get,
    path = "/api/v1/owned/transactions",
    tag = "owned",
    params(OwnedTransactionsParams),
    responses(
        (status = 200, description = "One page of owned transactions, newest first", body = OwnedTransactionPage),
        (status = 400, description = "Invalid filter (account, category, payee, classification_1, classification_2, status, q, from, to, limit)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_transactions(
    State(state): State<AppState>,
    Query(params): Query<OwnedTransactionsParams>,
) -> Result<Json<OwnedTransactionPage>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            OwnedTransactionQuery::new(
                params.account,
                params.category,
                params.payee,
                params.classification_1,
                params.classification_2,
                params.status,
                params.q,
                params.from,
                params.to,
                params.limit,
                params.offset,
            )
            .map(|query| query.with_category_subtree(params.subtree.unwrap_or(false)))
            .and_then(|query| owned.owned_transactions(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// Body of `PATCH /owned/transactions/{id}/status`.
#[derive(Deserialize, utoipa::ToSchema)]
pub struct TransactionStatusInput {
    /// The new clearing status.
    pub status: TransactionStatus,
}

/// `PATCH /api/v1/owned/transactions/{id}/status` — sets the clearing
/// status (XMoney's own: the ETL seeds every transaction `uncleared`).
#[utoipa::path(
    patch,
    path = "/api/v1/owned/transactions/{id}/status",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned transaction handle")),
    request_body = TransactionStatusInput,
    responses(
        (status = 200, description = "The updated transaction", body = OwnedTransaction),
        (status = 400, description = "Invalid status", body = ErrorResponse),
        (status = 404, description = "Unknown transaction", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_transaction_status(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<TransactionStatusInput>,
) -> Result<Json<OwnedTransaction>, ErrorResponse> {
    let owned = state.owned.clone();
    let transaction = blocking(move || owned.set_transaction_status(id, input.status))
        .await
        .map_err(api_error)?;
    // Log-safe: the handle and the status only, never the money.
    tracing::info!(
        transaction_id = transaction.id,
        status = transaction.status.as_str(),
        "transaction status changed"
    );
    Ok(Json(transaction))
}

/// `POST /api/v1/owned/transactions` — manual entry (issue #1): a
/// transaction created inside XMoney (`source_id` stays `NULL`, the
/// status is seeded `uncleared`). Works with **no source**.
#[utoipa::path(
    post,
    path = "/api/v1/owned/transactions",
    tag = "owned",
    request_body = TransactionInput,
    responses(
        (status = 201, description = "The created transaction", body = OwnedTransaction),
        (status = 400, description = "Invalid input (unknown account/category/payee, bad date)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_transaction_create(
    State(state): State<AppState>,
    Json(input): Json<TransactionInput>,
) -> Result<(StatusCode, Json<OwnedTransaction>), ErrorResponse> {
    let owned = state.owned.clone();
    let transaction = blocking(move || owned.create_transaction(&input))
        .await
        .map_err(api_error)?;
    // Log-safe: the handle only, never the money.
    tracing::info!(transaction_id = transaction.id, "transaction created");
    Ok((StatusCode::CREATED, Json(transaction)))
}

/// `PATCH /api/v1/owned/transactions/{id}` — replaces the managed
/// fields of a transaction (full replace; the status keeps its own
/// endpoint). Works on user-created and migrated rows alike.
#[utoipa::path(
    patch,
    path = "/api/v1/owned/transactions/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned transaction handle")),
    request_body = TransactionInput,
    responses(
        (status = 200, description = "The updated transaction", body = OwnedTransaction),
        (status = 400, description = "Invalid input", body = ErrorResponse),
        (status = 404, description = "Unknown transaction", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_transaction_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<TransactionInput>,
) -> Result<Json<OwnedTransaction>, ErrorResponse> {
    let owned = state.owned.clone();
    let transaction = blocking(move || owned.update_transaction(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(transaction_id = transaction.id, "transaction updated");
    Ok(Json(transaction))
}

/// `GET /api/v1/owned/categories` — every category with its owned handle
/// (the register's filter dropdowns; ordered by name).
#[utoipa::path(
    get,
    path = "/api/v1/owned/categories",
    tag = "owned",
    responses(
        (status = 200, description = "Categories ordered by name", body = Vec<OwnedCategory>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_categories(
    State(state): State<AppState>,
) -> Result<Json<Vec<OwnedCategory>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.owned_categories()).await.map_err(api_error)?))
}

/// `GET /api/v1/owned/payees` — every payee with its owned handle, the
/// hidden flag and the referencing-transaction count (the register's
/// filter dropdowns and the categories page; ordered by name).
#[utoipa::path(
    get,
    path = "/api/v1/owned/payees",
    tag = "owned",
    responses(
        (status = 200, description = "Payees ordered by name", body = Vec<OwnedPayee>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_payees(
    State(state): State<AppState>,
) -> Result<Json<Vec<OwnedPayee>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.owned_payees()).await.map_err(api_error)?))
}

/// `POST /api/v1/owned/categories` — creates a category inside XMoney
/// (`source_id` stays `NULL`; the ETL never touches it).
#[utoipa::path(
    post,
    path = "/api/v1/owned/categories",
    tag = "owned",
    request_body = CategoryInput,
    responses(
        (status = 201, description = "The created category", body = OwnedCategory),
        (status = 400, description = "Invalid input (empty name or unknown parent)", body = ErrorResponse),
        (status = 404, description = "Unknown parent category", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_category_create(
    State(state): State<AppState>,
    Json(input): Json<CategoryInput>,
) -> Result<(StatusCode, Json<OwnedCategory>), ErrorResponse> {
    let owned = state.owned.clone();
    let category = blocking(move || owned.create_category(&input))
        .await
        .map_err(api_error)?;
    // Log-safe: the handle only, never the name.
    tracing::info!(category_id = category.id, "category created");
    Ok((StatusCode::CREATED, Json(category)))
}

/// `PATCH /api/v1/owned/categories/{id}` — replaces the managed fields
/// (name, parent, tax); a parent move into the category's own subtree
/// is rejected (`invalid_parameter`).
#[utoipa::path(
    patch,
    path = "/api/v1/owned/categories/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned category handle")),
    request_body = CategoryInput,
    responses(
        (status = 200, description = "The updated category", body = OwnedCategory),
        (status = 400, description = "Invalid input (empty name, unknown parent or cycle)", body = ErrorResponse),
        (status = 404, description = "Unknown category or parent", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_category_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<CategoryInput>,
) -> Result<Json<OwnedCategory>, ErrorResponse> {
    let owned = state.owned.clone();
    let category = blocking(move || owned.update_category(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(category_id = category.id, "category updated");
    Ok(Json(category))
}

/// `DELETE /api/v1/owned/categories/{id}` — removes an unused category;
/// a category still referenced (transactions, splits, budget items,
/// children, SIC mappings) is a conflict (409).
#[utoipa::path(
    delete,
    path = "/api/v1/owned/categories/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned category handle")),
    responses(
        (status = 204, description = "The category was removed"),
        (status = 404, description = "Unknown category", body = ErrorResponse),
        (status = 409, description = "Category still in use", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_category_remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ErrorResponse> {
    let owned = state.owned.clone();
    blocking(move || owned.delete_category(id))
        .await
        .map_err(api_error)?;
    tracing::info!(category_id = id, "category deleted");
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/v1/owned/groups` — every category group with its owned
/// handle, the assigned-category count and the direct-member
/// transaction count (the categories page; ordered by name).
#[utoipa::path(
    get,
    path = "/api/v1/owned/groups",
    tag = "owned",
    responses(
        (status = 200, description = "Groups ordered by name", body = Vec<OwnedGroup>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_groups(
    State(state): State<AppState>,
) -> Result<Json<Vec<OwnedGroup>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.owned_groups()).await.map_err(api_error)?))
}

/// `POST /api/v1/owned/groups` — creates a category group inside
/// XMoney (`source_id` stays `NULL`); names are case-insensitively
/// unique (409 `in_use` naming the existing canonical form).
#[utoipa::path(
    post,
    path = "/api/v1/owned/groups",
    tag = "owned",
    request_body = GroupInput,
    responses(
        (status = 201, description = "The created group", body = OwnedGroup),
        (status = 400, description = "Invalid input (empty name)", body = ErrorResponse),
        (status = 409, description = "Group name already exists", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_group_create(
    State(state): State<AppState>,
    Json(input): Json<GroupInput>,
) -> Result<(StatusCode, Json<OwnedGroup>), ErrorResponse> {
    let owned = state.owned.clone();
    let group = blocking(move || owned.create_group(&input))
        .await
        .map_err(api_error)?;
    // Log-safe: the handle only, never the name.
    tracing::info!(group_id = group.id, "group created");
    Ok((StatusCode::CREATED, Json(group)))
}

/// `PATCH /api/v1/owned/groups/{id}` — renames a group (full replace);
/// the case-insensitive uniqueness guard excludes the group itself.
#[utoipa::path(
    patch,
    path = "/api/v1/owned/groups/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned group handle")),
    request_body = GroupInput,
    responses(
        (status = 200, description = "The updated group", body = OwnedGroup),
        (status = 400, description = "Invalid input (empty name)", body = ErrorResponse),
        (status = 404, description = "Unknown group", body = ErrorResponse),
        (status = 409, description = "Group name already exists", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_group_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<GroupInput>,
) -> Result<Json<OwnedGroup>, ErrorResponse> {
    let owned = state.owned.clone();
    let group = blocking(move || owned.update_group(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(group_id = group.id, "group updated");
    Ok(Json(group))
}

/// `DELETE /api/v1/owned/groups/{id}` — removes a group; its assigned
/// categories are **unassigned** (`group_id` becomes NULL), never
/// deleted.
#[utoipa::path(
    delete,
    path = "/api/v1/owned/groups/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned group handle")),
    responses(
        (status = 204, description = "The group was removed; its categories are unassigned"),
        (status = 404, description = "Unknown group", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_group_remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ErrorResponse> {
    let owned = state.owned.clone();
    blocking(move || owned.delete_group(id))
        .await
        .map_err(api_error)?;
    tracing::info!(group_id = id, "group deleted");
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Classifications (issue #30): the two Money classification dimensions
// and their item vocabularies. Dimensions are ordered by slot then
// name; items by name within the vocabulary.
// ---------------------------------------------------------------------------

/// `GET /api/v1/owned/classifications` — every classification
/// dimension (source imports and XMoney-created) with its owned
/// handle, slot, provenance and item count.
#[utoipa::path(
    get,
    path = "/api/v1/owned/classifications",
    tag = "owned",
    responses(
        (status = 200, description = "Dimensions ordered by slot then name", body = Vec<OwnedClassification>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_classifications(
    State(state): State<AppState>,
) -> Result<Json<Vec<OwnedClassification>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || owned.owned_classifications()).await.map_err(api_error)?,
    ))
}

/// `POST /api/v1/owned/classifications` — creates a dimension inside
/// XMoney (`source_id`/`slot` stay `NULL`); names are
/// case-insensitively unique (409 `in_use` naming the existing
/// canonical form).
#[utoipa::path(
    post,
    path = "/api/v1/owned/classifications",
    tag = "owned",
    request_body = ClassificationInput,
    responses(
        (status = 201, description = "The created dimension", body = OwnedClassification),
        (status = 400, description = "Invalid input (empty name)", body = ErrorResponse),
        (status = 409, description = "Dimension name already exists", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_classification_create(
    State(state): State<AppState>,
    Json(input): Json<ClassificationInput>,
) -> Result<(StatusCode, Json<OwnedClassification>), ErrorResponse> {
    let owned = state.owned.clone();
    let classification = blocking(move || owned.create_classification(&input))
        .await
        .map_err(api_error)?;
    // Log-safe: the handle only, never the name.
    tracing::info!(classification_id = classification.id, "classification created");
    Ok((StatusCode::CREATED, Json(classification)))
}

/// `PATCH /api/v1/owned/classifications/{id}` — renames a dimension
/// (full replace); the case-insensitive uniqueness guard excludes the
/// dimension itself.
#[utoipa::path(
    patch,
    path = "/api/v1/owned/classifications/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned classification handle")),
    request_body = ClassificationInput,
    responses(
        (status = 200, description = "The updated dimension", body = OwnedClassification),
        (status = 400, description = "Invalid input (empty name)", body = ErrorResponse),
        (status = 404, description = "Unknown classification", body = ErrorResponse),
        (status = 409, description = "Dimension name already exists", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_classification_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<ClassificationInput>,
) -> Result<Json<OwnedClassification>, ErrorResponse> {
    let owned = state.owned.clone();
    let classification = blocking(move || owned.update_classification(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(classification_id = classification.id, "classification updated");
    Ok(Json(classification))
}

/// `DELETE /api/v1/owned/classifications/{id}` — removes a dimension;
/// **409 while items exist** (their `classification_id` is NOT NULL —
/// delete the items first), never a silent unassign.
#[utoipa::path(
    delete,
    path = "/api/v1/owned/classifications/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned classification handle")),
    responses(
        (status = 204, description = "The dimension was removed"),
        (status = 404, description = "Unknown classification", body = ErrorResponse),
        (status = 409, description = "Items still reference the dimension", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_classification_remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ErrorResponse> {
    let owned = state.owned.clone();
    blocking(move || owned.delete_classification(id))
        .await
        .map_err(api_error)?;
    tracing::info!(classification_id = id, "classification deleted");
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/v1/owned/classification-items` — every classification
/// item (source imports and XMoney-created), ordered by name within
/// the vocabulary; the UI groups them by dimension and rebuilds the
/// tree client-side.
#[utoipa::path(
    get,
    path = "/api/v1/owned/classification-items",
    tag = "owned",
    responses(
        (status = 200, description = "Items ordered by name", body = Vec<OwnedClassificationItem>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_classification_items(
    State(state): State<AppState>,
) -> Result<Json<Vec<OwnedClassificationItem>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || owned.owned_classification_items()).await.map_err(api_error)?,
    ))
}

/// `POST /api/v1/owned/classification-items` — creates an item inside
/// XMoney (`source_id` stays `NULL`; the level is recomputed). An
/// unknown dimension is a 400, an unknown parent a 404, a
/// cross-dimension parent a 400 and a duplicate name **within the
/// same dimension** a 409.
#[utoipa::path(
    post,
    path = "/api/v1/owned/classification-items",
    tag = "owned",
    request_body = ClassificationItemInput,
    responses(
        (status = 201, description = "The created item", body = OwnedClassificationItem),
        (status = 400, description = "Invalid input (empty name, unknown dimension or cross-dimension parent)", body = ErrorResponse),
        (status = 404, description = "Unknown parent item", body = ErrorResponse),
        (status = 409, description = "Item name already exists in this classification", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_classification_item_create(
    State(state): State<AppState>,
    Json(input): Json<ClassificationItemInput>,
) -> Result<(StatusCode, Json<OwnedClassificationItem>), ErrorResponse> {
    let owned = state.owned.clone();
    let item = blocking(move || owned.create_classification_item(&input))
        .await
        .map_err(api_error)?;
    tracing::info!(item_id = item.id, "classification item created");
    Ok((StatusCode::CREATED, Json(item)))
}

/// `PATCH /api/v1/owned/classification-items/{id}` — replaces an
/// item's managed fields (full replace: name, dimension, parent);
/// the duplicate guard is scoped to the target dimension, the parent
/// move carries the cycle guard.
#[utoipa::path(
    patch,
    path = "/api/v1/owned/classification-items/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned classification item handle")),
    request_body = ClassificationItemInput,
    responses(
        (status = 200, description = "The updated item", body = OwnedClassificationItem),
        (status = 400, description = "Invalid input (empty name, unknown dimension, cross-dimension parent or cycle)", body = ErrorResponse),
        (status = 404, description = "Unknown item or parent", body = ErrorResponse),
        (status = 409, description = "Item name already exists in this classification", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_classification_item_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<ClassificationItemInput>,
) -> Result<Json<OwnedClassificationItem>, ErrorResponse> {
    let owned = state.owned.clone();
    let item = blocking(move || owned.update_classification_item(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(item_id = item.id, "classification item updated");
    Ok(Json(item))
}

/// `DELETE /api/v1/owned/classification-items/{id}` — removes an
/// item: the transactions assigned through **either** classification
/// column are unassigned and its children are promoted to roots
/// (never a conflict — the group precedent).
#[utoipa::path(
    delete,
    path = "/api/v1/owned/classification-items/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned classification item handle")),
    responses(
        (status = 204, description = "The item was removed; its assignments are cleared and its children promoted"),
        (status = 404, description = "Unknown item", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_classification_item_remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ErrorResponse> {
    let owned = state.owned.clone();
    blocking(move || owned.delete_classification_item(id))
        .await
        .map_err(api_error)?;
    tracing::info!(item_id = id, "classification item deleted");
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/v1/owned/payees` — creates a payee inside XMoney
/// (`source_id` stays `NULL`).
#[utoipa::path(
    post,
    path = "/api/v1/owned/payees",
    tag = "owned",
    request_body = PayeeInput,
    responses(
        (status = 201, description = "The created payee", body = OwnedPayee),
        (status = 400, description = "Invalid input (empty name)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_payee_create(
    State(state): State<AppState>,
    Json(input): Json<PayeeInput>,
) -> Result<(StatusCode, Json<OwnedPayee>), ErrorResponse> {
    let owned = state.owned.clone();
    let payee = blocking(move || owned.create_payee(&input))
        .await
        .map_err(api_error)?;
    tracing::info!(payee_id = payee.id, "payee created");
    Ok((StatusCode::CREATED, Json(payee)))
}

/// `PATCH /api/v1/owned/payees/{id}` — replaces the managed fields
/// (name, hidden); a full replace, not a merge.
#[utoipa::path(
    patch,
    path = "/api/v1/owned/payees/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned payee handle")),
    request_body = PayeeInput,
    responses(
        (status = 200, description = "The updated payee", body = OwnedPayee),
        (status = 400, description = "Invalid input", body = ErrorResponse),
        (status = 404, description = "Unknown payee", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_payee_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<PayeeInput>,
) -> Result<Json<OwnedPayee>, ErrorResponse> {
    let owned = state.owned.clone();
    let payee = blocking(move || owned.update_payee(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(payee_id = payee.id, "payee updated");
    Ok(Json(payee))
}

/// `DELETE /api/v1/owned/payees/{id}` — removes an unused payee; a
/// payee referenced by transactions is a conflict (409).
#[utoipa::path(
    delete,
    path = "/api/v1/owned/payees/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned payee handle")),
    responses(
        (status = 204, description = "The payee was removed"),
        (status = 404, description = "Unknown payee", body = ErrorResponse),
        (status = 409, description = "Payee still in use", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_payee_remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ErrorResponse> {
    let owned = state.owned.clone();
    blocking(move || owned.delete_payee(id))
        .await
        .map_err(api_error)?;
    tracing::info!(payee_id = id, "payee deleted");
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/v1/owned/sic-mappings` — every SIC → category mapping,
/// ordered by code (read-only: the ETL re-syncs it from the source).
#[utoipa::path(
    get,
    path = "/api/v1/owned/sic-mappings",
    tag = "owned",
    responses(
        (status = 200, description = "SIC mappings ordered by code", body = Vec<SicMapping>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_sic_mappings(
    State(state): State<AppState>,
) -> Result<Json<Vec<SicMapping>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.sic_mappings()).await.map_err(api_error)?))
}

/// `GET /api/v1/owned/reports/annual` — the per-year
/// income/expense/net aggregates of the owned ledger (Task 009),
/// newest year first: the same exclusions the source's
/// `v_RENDCONTO_ANNUALE` applies (NULL dates, transfer legs, `Trasf.%`
/// categories). The figures are unconverted sums across currencies.
#[utoipa::path(
    get,
    path = "/api/v1/owned/reports/annual",
    tag = "owned",
    responses(
        (status = 200, description = "Annual aggregates, newest year first", body = Vec<AnnualReport>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_annual_reports(
    State(state): State<AppState>,
) -> Result<Json<Vec<AnnualReport>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || owned.annual_reports())
            .await
            .map_err(api_error)?,
    ))
}

/// Query parameters of `GET /owned/reports/activity`.
#[derive(Deserialize, IntoParams)]
pub struct ReportActivityParams {
    /// Inclusive start date, ISO `YYYY-MM-DD` (omitted: the ledger's
    /// beginning).
    pub from: Option<String>,
    /// Inclusive end date, ISO `YYYY-MM-DD` (omitted: the ledger's
    /// end).
    pub to: Option<String>,
    /// Grouping axis: `month` (the default), `category`, `payee`,
    /// `account` or `group`.
    pub group_by: Option<String>,
    /// Restrict to one account (owned handle).
    pub account: Option<i64>,
    /// Restrict to one category (owned handle).
    pub category: Option<i64>,
    /// Restrict to one payee (owned handle).
    pub payee: Option<i64>,
    /// Restrict to one category group (owned handle).
    pub group: Option<i64>,
    /// Restrict to one classification-1 item (owned handle).
    pub classification_1: Option<i64>,
    /// Restrict to one classification-2 item (owned handle).
    pub classification_2: Option<i64>,
    /// Include the transfer legs (default `false` — the annual
    /// exclusions).
    pub include_transfers: Option<bool>,
    /// Include the security-linked transactions (default `true`).
    pub include_investments: Option<bool>,
    /// The base currency (owned `currencies.id`): every flow is
    /// converted with the newest rate effective on its own date.
    /// Omitted = unconverted sums (the annual view).
    pub base_currency: Option<i64>,
}

/// `GET /api/v1/owned/reports/activity` — the flow report (issue
/// #19): the ledger folded into one row per grouping axis value over
/// an inclusive date window, with the transfer/undated exclusion
/// counters and (optionally) per-currency unconverted subtotals. The
/// raw sums are exact integer arithmetic; the base conversion applies
/// the newest dated rate per flow and never a future quote. Σ months
/// reconciles with [`owned_annual_reports`] under matching filters.
#[utoipa::path(
    get,
    path = "/api/v1/owned/reports/activity",
    tag = "owned",
    params(ReportActivityParams),
    responses(
        (status = 200, description = "The aggregated flow report", body = ReportActivity),
        (status = 400, description = "Invalid input (bad dates, range or group_by)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_report_activity(
    State(state): State<AppState>,
    Query(params): Query<ReportActivityParams>,
) -> Result<Json<ReportActivity>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            ReportActivityQuery::new(
                params.from,
                params.to,
                params.group_by,
                params.account,
                params.category,
                params.payee,
                params.group,
                params.classification_1,
                params.classification_2,
                params.include_transfers,
                params.include_investments,
                params.base_currency,
            )
            .and_then(|query| owned.report_activity(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// Query parameters of `GET /owned/reports/balances`.
#[derive(Deserialize, IntoParams)]
pub struct ReportBalancesParams {
    /// The as-of date, ISO `YYYY-MM-DD` (**required** — the position
    /// report is always a valuation at a date; an empty string is
    /// absent and rejected, the `GET /owned/portfolio?as_of=`
    /// precedent).
    pub as_of: Option<String>,
    /// The base currency (owned `currencies.id`): every balance is
    /// converted with the newest rate effective on the as-of date.
    /// Omitted = the native-currency balances only.
    pub base_currency: Option<i64>,
}

/// `GET /api/v1/owned/reports/balances` — the position report (issue
/// #19): the per-account ledger replay at a **required** as-of date,
/// with the account kind and currency identity, and (optionally) the
/// converted balance. `complete` is false when a currency has no rate
/// on the as-of date (its `balance_base` stays `None`).
#[utoipa::path(
    get,
    path = "/api/v1/owned/reports/balances",
    tag = "owned",
    params(ReportBalancesParams),
    responses(
        (status = 200, description = "The per-account balances at the as-of date", body = ReportBalances),
        (status = 400, description = "Invalid input (missing/malformed as_of)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_report_balances(
    State(state): State<AppState>,
    Query(params): Query<ReportBalancesParams>,
) -> Result<Json<ReportBalances>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            ReportBalancesQuery::new(params.as_of, params.base_currency)
                .and_then(|query| owned.report_balances(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// Query parameters of `GET /owned/reports/net-worth`.
#[derive(Deserialize, IntoParams)]
pub struct ReportNetWorthParams {
    /// The as-of date, ISO `YYYY-MM-DD` (**required** — the snapshot
    /// is always a valuation at a date; an empty string is absent and
    /// rejected, the `GET /owned/reports/balances` precedent).
    pub as_of: Option<String>,
    /// The base currency (owned `currencies.id`): every converted
    /// figure uses the newest rate effective on the as-of date.
    /// Omitted = the unconverted totals (the annual view).
    pub base_currency: Option<i64>,
}

/// `GET /api/v1/owned/reports/net-worth` — the net-worth snapshot
/// (issue #20): per-account cash (the #19 ledger replay — negative
/// cash is a liability) merged **once** with the T02 holdings
/// valuation at the same date, with the assets/liabilities split, the
/// missing-price/rate flags and (optionally) the converted figures.
/// `complete` is false when a row needed a conversion and no rate
/// resolved on the as-of date.
#[utoipa::path(
    get,
    path = "/api/v1/owned/reports/net-worth",
    tag = "owned",
    params(ReportNetWorthParams),
    responses(
        (status = 200, description = "The net worth at the as-of date", body = ReportNetWorth),
        (status = 400, description = "Invalid input (missing/malformed as_of)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_report_net_worth(
    State(state): State<AppState>,
    Query(params): Query<ReportNetWorthParams>,
) -> Result<Json<ReportNetWorth>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            ReportNetWorthQuery::new(params.as_of, params.base_currency)
                .and_then(|query| owned.report_net_worth(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// Query parameters of `GET /owned/reports/net-worth/history`.
#[derive(Deserialize, IntoParams)]
pub struct ReportNetWorthHistoryParams {
    /// Inclusive start date, ISO `YYYY-MM-DD` (omitted: the earliest
    /// month the ledger covers — resolved by the persistence layer).
    pub from: Option<String>,
    /// Inclusive end date, ISO `YYYY-MM-DD` (**required**): the
    /// month-end grid is capped at it (a partial month is the capped
    /// last bar).
    pub to: Option<String>,
    /// The base currency (owned `currencies.id`), as the snapshot.
    pub base_currency: Option<i64>,
}

/// `GET /api/v1/owned/reports/net-worth/history` — the net-worth
/// history (issue #20): one month-end snapshot per month over
/// `[from, to]`, the month ends capped at `to`. Every point replays
/// its own date (no backfill from current balances); a missing price
/// or rate marks its own bar and the series' `complete`.
#[utoipa::path(
    get,
    path = "/api/v1/owned/reports/net-worth/history",
    tag = "owned",
    params(ReportNetWorthHistoryParams),
    responses(
        (status = 200, description = "The monthly net-worth series", body = ReportNetWorthHistory),
        (status = 400, description = "Invalid input (missing/malformed to, reversed range)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_report_net_worth_history(
    State(state): State<AppState>,
    Query(params): Query<ReportNetWorthHistoryParams>,
) -> Result<Json<ReportNetWorthHistory>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            ReportNetWorthHistoryQuery::new(params.from, params.to, params.base_currency)
                .and_then(|query| owned.report_net_worth_history(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// Query parameters of `GET /owned/reports/account-balances`.
#[derive(Deserialize, IntoParams)]
pub struct ReportAccountBalancesParams {
    /// The as-of date, ISO `YYYY-MM-DD` (**required**).
    pub as_of: Option<String>,
    /// The base currency (owned `currencies.id`): every converted
    /// figure uses the newest rate effective on the as-of date.
    /// Omitted = the unconverted totals (the annual view).
    pub base_currency: Option<i64>,
}

/// `GET /api/v1/owned/reports/account-balances` — the account
/// balances report (issue #21): the net-worth snapshot's rows
/// partitioned into the bank/cash → investment → credit → other
/// groups, each with its subtotal, plus the snapshot's totals. An
/// investment account's cash and securities legs stay separate inside
/// its row (never duplicated across groups).
#[utoipa::path(
    get,
    path = "/api/v1/owned/reports/account-balances",
    tag = "owned",
    params(ReportAccountBalancesParams),
    responses(
        (status = 200, description = "The grouped account balances at the as-of date", body = ReportAccountBalances),
        (status = 400, description = "Invalid input (missing/malformed as_of)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_report_account_balances(
    State(state): State<AppState>,
    Query(params): Query<ReportAccountBalancesParams>,
) -> Result<Json<ReportAccountBalances>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            ReportAccountBalancesQuery::new(params.as_of, params.base_currency)
                .and_then(|query| owned.report_account_balances(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// Deserialises the comma-separated `accounts` query parameter.
///
/// Axum's `Query` (serde_urlencoded) presents every query value as a
/// bare string, and serde's derived struct code rejects a **repeated**
/// key (`accounts=1&accounts=2`) at the field level before any custom
/// deserializer runs — so the wire format is a single comma-separated
/// parameter (`accounts=1,2`). The order is the series order; the
/// dedup (first occurrence wins) happens in `ReportAccountHistoryQuery::new`.
fn deserialize_accounts<'de, D>(deserializer: D) -> Result<Vec<i64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    use serde::de::{Error, Visitor};

    struct AccountsVisitor;
    impl<'de> Visitor<'de> for AccountsVisitor {
        type Value = Vec<i64>;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("a comma-separated list of account ids")
        }
        fn visit_i64<E: Error>(self, v: i64) -> Result<Vec<i64>, E> {
            Ok(vec![v])
        }
        fn visit_str<E: Error>(self, v: &str) -> Result<Vec<i64>, E> {
            if v.trim().is_empty() {
                return Ok(Vec::new());
            }
            v.split(',')
                .map(|part| {
                    part.trim()
                        .parse::<i64>()
                        .map_err(|_| E::custom(format!("invalid account id '{part}'")))
                })
                .collect()
        }
        fn visit_none<E: Error>(self) -> Result<Vec<i64>, E> {
            Ok(Vec::new())
        }
        fn visit_unit<E: Error>(self) -> Result<Vec<i64>, E> {
            Ok(Vec::new())
        }
    }

    deserializer.deserialize_any(AccountsVisitor)
}

/// Query parameters of `GET /owned/reports/account-history`.
#[derive(Deserialize, IntoParams)]
pub struct ReportAccountHistoryParams {
    /// The selected accounts (owned `accounts.id`), **comma-separated**
    /// (`accounts=1,2` — the request order is the series order);
    /// omitted = every account. An unknown id is a 400.
    #[serde(default, deserialize_with = "deserialize_accounts")]
    pub accounts: Vec<i64>,
    /// Inclusive start date, ISO `YYYY-MM-DD` (omitted: the earliest
    /// month the ledger covers — resolved by the persistence layer).
    pub from: Option<String>,
    /// Inclusive end date, ISO `YYYY-MM-DD` (**required**): the
    /// month-end grid is capped at it (the partial month is struck
    /// at `to`).
    pub to: Option<String>,
    /// The base currency (owned `currencies.id`), as the snapshot.
    pub base_currency: Option<i64>,
}

/// `GET /api/v1/owned/reports/account-history` — the account history
/// (issue #21): one month-end snapshot per month over `[from, to]`,
/// one series per selected account (the request order preserved;
/// every account when the selection is empty). Each point is the
/// account's cash+securities value at that date — a bank account's
/// series IS its ledger balance.
#[utoipa::path(
    get,
    path = "/api/v1/owned/reports/account-history",
    tag = "owned",
    params(ReportAccountHistoryParams),
    responses(
        (status = 200, description = "The per-account month-end series", body = ReportAccountHistory),
        (status = 400, description = "Invalid input (missing/malformed to, reversed range, unknown account)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_report_account_history(
    State(state): State<AppState>,
    Query(params): Query<ReportAccountHistoryParams>,
) -> Result<Json<ReportAccountHistory>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            ReportAccountHistoryQuery::new(
                params.accounts,
                params.from,
                params.to,
                params.base_currency,
            )
            .and_then(|query| owned.report_account_history(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// `GET /api/v1/owned/transactions/{id}/splits` — the splits of a
/// transaction, oldest first.
#[utoipa::path(
    get,
    path = "/api/v1/owned/transactions/{id}/splits",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned transaction handle")),
    responses(
        (status = 200, description = "The transaction's splits", body = Vec<TransactionSplit>),
        (status = 404, description = "Unknown transaction", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_transaction_splits(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<TransactionSplit>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || owned.transaction_splits(id)).await.map_err(api_error)?,
    ))
}

/// `POST /api/v1/owned/transactions/{id}/splits` — adds a split.
#[utoipa::path(
    post,
    path = "/api/v1/owned/transactions/{id}/splits",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned transaction handle")),
    request_body = SplitInput,
    responses(
        (status = 201, description = "The created split", body = TransactionSplit),
        (status = 400, description = "Invalid input (unknown category)", body = ErrorResponse),
        (status = 404, description = "Unknown transaction", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_split_create(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<SplitInput>,
) -> Result<(StatusCode, Json<TransactionSplit>), ErrorResponse> {
    let owned = state.owned.clone();
    let split = blocking(move || owned.add_split(id, &input))
        .await
        .map_err(api_error)?;
    // Log-safe: the handles only, never the amount.
    tracing::info!(transaction_id = id, split_id = split.id, "split added");
    Ok((StatusCode::CREATED, Json(split)))
}

/// `DELETE /api/v1/owned/splits/{id}` — removes a split (the transaction
/// itself is never removed).
#[utoipa::path(
    delete,
    path = "/api/v1/owned/splits/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned split handle")),
    responses(
        (status = 204, description = "The split was removed"),
        (status = 404, description = "Unknown split", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_split_remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ErrorResponse> {
    let owned = state.owned.clone();
    blocking(move || owned.remove_split(id)).await.map_err(api_error)?;
    tracing::info!(split_id = id, "split removed");
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Recurrences & schedule (Task 010): the recurrence rules, their
// lazily materialised occurrences (record/skip/move), pause/resume and
// the per-account cash-flow projection.
// ---------------------------------------------------------------------------

/// Query parameters of `GET /owned/occurrences`.
#[derive(Deserialize, IntoParams)]
pub struct OccurrencesParams {
    /// Restrict to one account (owned handle).
    pub account: Option<i64>,
    /// Inclusive start date, ISO `YYYY-MM-DD`.
    pub from: Option<String>,
    /// Inclusive end date, ISO `YYYY-MM-DD`.
    pub to: Option<String>,
}

/// Query parameters of `GET /owned/projection`.
#[derive(Deserialize, IntoParams)]
pub struct ProjectionParams {
    /// The account to project (owned handle; required).
    pub account: Option<i64>,
    /// Inclusive window start, ISO `YYYY-MM-DD` (required).
    pub from: Option<String>,
    /// Inclusive window end, ISO `YYYY-MM-DD` (required).
    pub to: Option<String>,
}

/// `GET /api/v1/owned/recurrences` — every recurrence rule, ordered by
/// account name then start date.
#[utoipa::path(
    get,
    path = "/api/v1/owned/recurrences",
    tag = "owned",
    responses(
        (status = 200, description = "Recurrence rules with resolved names", body = Vec<OwnedRecurrence>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_recurrences(
    State(state): State<AppState>,
) -> Result<Json<Vec<OwnedRecurrence>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.recurrences()).await.map_err(api_error)?))
}

/// `POST /api/v1/owned/recurrences` — creates a rule inside XMoney
/// (`source_id` stays `NULL`) and materialises its occurrence grid.
#[utoipa::path(
    post,
    path = "/api/v1/owned/recurrences",
    tag = "owned",
    request_body = RecurrenceInput,
    responses(
        (status = 201, description = "The created rule", body = OwnedRecurrence),
        (status = 400, description = "Invalid input (unknown handle, bad dates)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_recurrence_create(
    State(state): State<AppState>,
    Json(input): Json<RecurrenceInput>,
) -> Result<(StatusCode, Json<OwnedRecurrence>), ErrorResponse> {
    let owned = state.owned.clone();
    let recurrence = blocking(move || owned.create_recurrence(&input))
        .await
        .map_err(api_error)?;
    // Log-safe: the handle only, never the name or the money.
    tracing::info!(recurrence_id = recurrence.id, "recurrence created");
    Ok((StatusCode::CREATED, Json(recurrence)))
}

/// `PATCH /api/v1/owned/recurrences/{id}` — replaces the managed fields
/// (full replace; `paused` is its own endpoint). The rule's pending
/// occurrences are dropped and the grid re-materialised (ADR-021).
#[utoipa::path(
    patch,
    path = "/api/v1/owned/recurrences/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned recurrence handle")),
    request_body = RecurrenceInput,
    responses(
        (status = 200, description = "The updated rule", body = OwnedRecurrence),
        (status = 400, description = "Invalid input", body = ErrorResponse),
        (status = 404, description = "Unknown recurrence", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_recurrence_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<RecurrenceInput>,
) -> Result<Json<OwnedRecurrence>, ErrorResponse> {
    let owned = state.owned.clone();
    let recurrence = blocking(move || owned.update_recurrence(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(recurrence_id = recurrence.id, "recurrence updated");
    Ok(Json(recurrence))
}

/// `POST /api/v1/owned/recurrences/{id}/pause` — hides the rule's
/// occurrences from the schedule; the row and its recorded
/// transactions never move.
#[utoipa::path(
    post,
    path = "/api/v1/owned/recurrences/{id}/pause",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned recurrence handle")),
    responses(
        (status = 200, description = "The paused rule", body = OwnedRecurrence),
        (status = 404, description = "Unknown recurrence", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_recurrence_pause(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<OwnedRecurrence>, ErrorResponse> {
    let owned = state.owned.clone();
    let recurrence = blocking(move || owned.set_recurrence_paused(id, true))
        .await
        .map_err(api_error)?;
    tracing::info!(recurrence_id = recurrence.id, paused = true, "recurrence paused");
    Ok(Json(recurrence))
}

/// `POST /api/v1/owned/recurrences/{id}/resume` — re-anchors the grid
/// (due dates missed while paused are re-materialised).
#[utoipa::path(
    post,
    path = "/api/v1/owned/recurrences/{id}/resume",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned recurrence handle")),
    responses(
        (status = 200, description = "The resumed rule", body = OwnedRecurrence),
        (status = 404, description = "Unknown recurrence", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_recurrence_resume(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<OwnedRecurrence>, ErrorResponse> {
    let owned = state.owned.clone();
    let recurrence = blocking(move || owned.set_recurrence_paused(id, false))
        .await
        .map_err(api_error)?;
    tracing::info!(recurrence_id = recurrence.id, paused = false, "recurrence resumed");
    Ok(Json(recurrence))
}

/// `DELETE /api/v1/owned/recurrences/{id}` — removes the rule; its
/// occurrences go with it (cascade), recorded transactions stay.
#[utoipa::path(
    delete,
    path = "/api/v1/owned/recurrences/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned recurrence handle")),
    responses(
        (status = 204, description = "The rule was removed"),
        (status = 404, description = "Unknown recurrence", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_recurrence_remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ErrorResponse> {
    let owned = state.owned.clone();
    blocking(move || owned.delete_recurrence(id)).await.map_err(api_error)?;
    tracing::info!(recurrence_id = id, "recurrence removed");
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/v1/owned/occurrences` — the schedule: every occurrence
/// (materialising the grid first), oldest first, paused rules excluded.
#[utoipa::path(
    get,
    path = "/api/v1/owned/occurrences",
    tag = "owned",
    params(OccurrencesParams),
    responses(
        (status = 200, description = "Occurrences with resolved rule fields, oldest first", body = Vec<OwnedOccurrence>),
        (status = 400, description = "Invalid filter (account, from, to)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_occurrences(
    State(state): State<AppState>,
    Query(params): Query<OccurrencesParams>,
) -> Result<Json<Vec<OwnedOccurrence>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            OccurrenceQuery::new(params.account, params.from, params.to)
                .and_then(|query| owned.occurrences(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// `PATCH /api/v1/owned/occurrences/{id}` — moves a pending occurrence
/// or flips it between pending and skipped (recorded is terminal), or
/// **reviews** it (issue #34): override the account/category/payee/
/// amount/memo and confirm the actual figures (`confirmed`).
#[utoipa::path(
    patch,
    path = "/api/v1/owned/occurrences/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned occurrence handle")),
    request_body = OccurrenceInput,
    responses(
        (status = 200, description = "The updated occurrence", body = OwnedOccurrence),
        (status = 400, description = "Invalid input", body = ErrorResponse),
        (status = 404, description = "Unknown occurrence", body = ErrorResponse),
        (status = 409, description = "The occurrence is recorded (or the date is taken)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_occurrence_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<OccurrenceInput>,
) -> Result<Json<OwnedOccurrence>, ErrorResponse> {
    let owned = state.owned.clone();
    let occurrence = blocking(move || owned.update_occurrence(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(occurrence_id = occurrence.id, "occurrence updated");
    Ok(Json(occurrence))
}

/// `POST /api/v1/owned/occurrences/{id}/record` — BIL-001's "record
/// once": creates the transaction (the first user-created one —
/// `source_id` stays `NULL`, status defaults to `uncleared`) and marks
/// the occurrence recorded. **Idempotent** (issue #34): a retry or a
/// double click returns the SAME transaction (201), never a second
/// one — the status re-check and the insert commit atomically.
#[utoipa::path(
    post,
    path = "/api/v1/owned/occurrences/{id}/record",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned occurrence handle")),
    responses(
        (status = 201, description = "The transaction (created, or the existing one on a retry)", body = OwnedTransaction),
        (status = 404, description = "Unknown occurrence", body = ErrorResponse),
        (status = 409, description = "The occurrence is skipped", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_occurrence_record(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<(StatusCode, Json<OwnedTransaction>), ErrorResponse> {
    let owned = state.owned.clone();
    let transaction = blocking(move || owned.record_occurrence(id))
        .await
        .map_err(api_error)?;
    // Log-safe: the handles only, never the money.
    tracing::info!(
        occurrence_id = id,
        transaction_id = transaction.id,
        "occurrence recorded"
    );
    Ok((StatusCode::CREATED, Json(transaction)))
}

/// `GET /api/v1/owned/projection` — the cash-flow projection (BIL-002):
/// the account's balance at `from`, its scheduled flows inside
/// `[from, to]` and the closing balance.
#[utoipa::path(
    get,
    path = "/api/v1/owned/projection",
    tag = "owned",
    params(ProjectionParams),
    responses(
        (status = 200, description = "Opening balance, scheduled flows and closing balance", body = CashFlowProjection),
        (status = 400, description = "Invalid input (account, from and to are required)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_projection(
    State(state): State<AppState>,
    Query(params): Query<ProjectionParams>,
) -> Result<Json<CashFlowProjection>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            ProjectionQuery::new(params.account, params.from, params.to)
                .and_then(|query| owned.cash_flow_projection(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

// ---------------------------------------------------------------------------
// Budgets (Task 011): the plan-vs-actual budgets — nested read model,
// the write path for budgets and their lines, and the variance report.
// ---------------------------------------------------------------------------

/// `GET /api/v1/owned/budgets` — every budget with its lines, ordered
/// by id.
#[utoipa::path(
    get,
    path = "/api/v1/owned/budgets",
    tag = "owned",
    responses(
        (status = 200, description = "Budgets with their lines and resolved category names", body = Vec<OwnedBudget>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_budgets(
    State(state): State<AppState>,
) -> Result<Json<Vec<OwnedBudget>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.budgets()).await.map_err(api_error)?))
}

/// `POST /api/v1/owned/budgets` — creates a budget inside XMoney
/// (`source_id` stays `NULL`).
#[utoipa::path(
    post,
    path = "/api/v1/owned/budgets",
    tag = "owned",
    request_body = BudgetInput,
    responses(
        (status = 201, description = "The created budget", body = OwnedBudget),
        (status = 400, description = "Invalid input (bad dates or reversed period)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_budget_create(
    State(state): State<AppState>,
    Json(input): Json<BudgetInput>,
) -> Result<(StatusCode, Json<OwnedBudget>), ErrorResponse> {
    let owned = state.owned.clone();
    let budget = blocking(move || owned.create_budget(&input))
        .await
        .map_err(api_error)?;
    // Log-safe: the handle only, never the name or the money.
    tracing::info!(budget_id = budget.id, "budget created");
    Ok((StatusCode::CREATED, Json(budget)))
}

/// `PATCH /api/v1/owned/budgets/{id}` — replaces the managed fields
/// (name and period; the lines are their own endpoints).
#[utoipa::path(
    patch,
    path = "/api/v1/owned/budgets/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned budget handle")),
    request_body = BudgetInput,
    responses(
        (status = 200, description = "The updated budget", body = OwnedBudget),
        (status = 400, description = "Invalid input", body = ErrorResponse),
        (status = 404, description = "Unknown budget", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_budget_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<BudgetInput>,
) -> Result<Json<OwnedBudget>, ErrorResponse> {
    let owned = state.owned.clone();
    let budget = blocking(move || owned.update_budget(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(budget_id = budget.id, "budget updated");
    Ok(Json(budget))
}

/// `DELETE /api/v1/owned/budgets/{id}` — removes the budget; its lines
/// go with it (cascade, 0001).
#[utoipa::path(
    delete,
    path = "/api/v1/owned/budgets/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned budget handle")),
    responses(
        (status = 204, description = "The budget was removed"),
        (status = 404, description = "Unknown budget", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_budget_remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ErrorResponse> {
    let owned = state.owned.clone();
    blocking(move || owned.delete_budget(id)).await.map_err(api_error)?;
    tracing::info!(budget_id = id, "budget removed");
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/v1/owned/budgets/{id}/variance` — the plan-vs-actual
/// report (BUD-001): every line's plan for the period, the category's
/// ledger sum and the variance (positive = within budget). A budget
/// without a closed period reports the plan alone.
#[utoipa::path(
    get,
    path = "/api/v1/owned/budgets/{id}/variance",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned budget handle")),
    responses(
        (status = 200, description = "The variance report", body = BudgetVariance),
        (status = 404, description = "Unknown budget", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_budget_variance(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<BudgetVariance>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.budget_variance(id)).await.map_err(api_error)?))
}

/// `POST /api/v1/owned/budget-items` — adds a plan line to a budget
/// (`source_id` stays `NULL`); amounts are non-negative.
#[utoipa::path(
    post,
    path = "/api/v1/owned/budget-items",
    tag = "owned",
    request_body = BudgetItemInput,
    responses(
        (status = 201, description = "The created line", body = OwnedBudgetItem),
        (status = 400, description = "Invalid input (unknown handle, negative amount)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_budget_item_create(
    State(state): State<AppState>,
    Json(input): Json<BudgetItemInput>,
) -> Result<(StatusCode, Json<OwnedBudgetItem>), ErrorResponse> {
    let owned = state.owned.clone();
    let item = blocking(move || owned.create_budget_item(&input))
        .await
        .map_err(api_error)?;
    tracing::info!(budget_item_id = item.id, budget_id = item.budget_id, "budget item created");
    Ok((StatusCode::CREATED, Json(item)))
}

/// `PATCH /api/v1/owned/budget-items/{id}` — replaces the line's
/// managed fields (owning budget, category, amounts).
#[utoipa::path(
    patch,
    path = "/api/v1/owned/budget-items/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned budget-item handle")),
    request_body = BudgetItemInput,
    responses(
        (status = 200, description = "The updated line", body = OwnedBudgetItem),
        (status = 400, description = "Invalid input", body = ErrorResponse),
        (status = 404, description = "Unknown budget item", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_budget_item_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<BudgetItemInput>,
) -> Result<Json<OwnedBudgetItem>, ErrorResponse> {
    let owned = state.owned.clone();
    let item = blocking(move || owned.update_budget_item(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(budget_item_id = item.id, "budget item updated");
    Ok(Json(item))
}

/// `DELETE /api/v1/owned/budget-items/{id}` — removes the line; the
/// budget stays.
#[utoipa::path(
    delete,
    path = "/api/v1/owned/budget-items/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned budget-item handle")),
    responses(
        (status = 204, description = "The line was removed"),
        (status = 404, description = "Unknown budget item", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_budget_item_remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ErrorResponse> {
    let owned = state.owned.clone();
    blocking(move || owned.delete_budget_item(id)).await.map_err(api_error)?;
    tracing::info!(budget_item_id = id, "budget item removed");
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Investments & portfolios (Task 012): the securities registry, the
// position write path, the as-of portfolio valuation, the manual price
// observations and the investment-transaction expansion.
// ---------------------------------------------------------------------------

/// `GET /api/v1/owned/securities` — the securities registry, ordered
/// by name: the currency ISO resolved, Money's watchlist flag and the
/// bond fields (maturity/coupon) carried from the ETL.
#[utoipa::path(
    get,
    path = "/api/v1/owned/securities",
    tag = "owned",
    responses(
        (status = 200, description = "Securities with resolved currency ISO codes", body = Vec<OwnedSecurity>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_securities(
    State(state): State<AppState>,
) -> Result<Json<Vec<OwnedSecurity>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.securities()).await.map_err(api_error)?))
}

/// `POST /api/v1/owned/securities` — creates a security inside XMoney
/// (issue #38): `source_id` stays `NULL` and the ETL's wholesale
/// re-sync never touches it. Creating the security alone creates no
/// holdings and no cash movements.
#[utoipa::path(
    post,
    path = "/api/v1/owned/securities",
    tag = "owned",
    request_body = SecurityInput,
    responses(
        (status = 201, description = "The created security", body = OwnedSecurity),
        (status = 400, description = "Invalid input (empty name, unknown currency or malformed maturity/coupon)", body = ErrorResponse),
        (status = 409, description = "A security with this name already exists (issue #38)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_security_create(
    State(state): State<AppState>,
    Json(input): Json<SecurityInput>,
) -> Result<(StatusCode, Json<OwnedSecurity>), ErrorResponse> {
    let owned = state.owned.clone();
    let security = blocking(move || owned.create_security(&input))
        .await
        .map_err(api_error)?;
    // Log-safe: the handle only, never the name.
    tracing::info!(security_id = security.id, "security created");
    Ok((StatusCode::CREATED, Json(security)))
}

/// `GET /api/v1/owned/positions` — every position with its security
/// and account names and currency ISOs resolved (an account-less
/// position keeps `NULL`, exactly like the source's rows 2/4).
#[utoipa::path(
    get,
    path = "/api/v1/owned/positions",
    tag = "owned",
    responses(
        (status = 200, description = "Positions ordered by security name", body = Vec<OwnedPosition>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_positions(
    State(state): State<AppState>,
) -> Result<Json<Vec<OwnedPosition>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.positions()).await.map_err(api_error)?))
}

/// `POST /api/v1/owned/positions` — creates a position inside XMoney
/// (`source_id` stays `NULL`); the quantity is non-negative, the
/// account optional.
#[utoipa::path(
    post,
    path = "/api/v1/owned/positions",
    tag = "owned",
    request_body = PositionInput,
    responses(
        (status = 201, description = "The created position", body = OwnedPosition),
        (status = 400, description = "Invalid input (unknown handle, negative quantity)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_position_create(
    State(state): State<AppState>,
    Json(input): Json<PositionInput>,
) -> Result<(StatusCode, Json<OwnedPosition>), ErrorResponse> {
    let owned = state.owned.clone();
    let position = blocking(move || owned.create_position(&input))
        .await
        .map_err(api_error)?;
    // Log-safe: the handles only, never the name or the quantity.
    tracing::info!(position_id = position.id, "position created");
    Ok((StatusCode::CREATED, Json(position)))
}

/// `PATCH /api/v1/owned/positions/{id}` — replaces the position's
/// managed fields (security, account, quantity).
#[utoipa::path(
    patch,
    path = "/api/v1/owned/positions/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned position handle")),
    request_body = PositionInput,
    responses(
        (status = 200, description = "The updated position", body = OwnedPosition),
        (status = 400, description = "Invalid input", body = ErrorResponse),
        (status = 404, description = "Unknown position", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_position_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<PositionInput>,
) -> Result<Json<OwnedPosition>, ErrorResponse> {
    let owned = state.owned.clone();
    let position = blocking(move || owned.update_position(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(position_id = position.id, "position updated");
    Ok(Json(position))
}

/// `DELETE /api/v1/owned/positions/{id}` — removes the position; the
/// security and the price history stay.
#[utoipa::path(
    delete,
    path = "/api/v1/owned/positions/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned position handle")),
    responses(
        (status = 204, description = "The position was removed"),
        (status = 404, description = "Unknown position", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_position_remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ErrorResponse> {
    let owned = state.owned.clone();
    blocking(move || owned.delete_position(id)).await.map_err(api_error)?;
    tracing::info!(position_id = id, "position removed");
    Ok(StatusCode::NO_CONTENT)
}

/// Query parameters of `GET /owned/portfolio`.
#[derive(Deserialize, IntoParams)]
pub struct PortfolioParams {
    /// The valuation date, ISO `YYYY-MM-DD` (required): quotes and FX
    /// rates dated after it never appear (T05).
    pub as_of: Option<String>,
}

/// `GET /api/v1/owned/portfolio?as_of=` — the portfolio valuation
/// (VAL-001): positions grouped per account, each valued from its
/// last-valid quote (fresh/stale/missing, T06/T10), with the
/// allocated acquisition cost, the unrealised gain and the FX
/// conversion. `complete` is false while any position lacks a value.
#[utoipa::path(
    get,
    path = "/api/v1/owned/portfolio",
    tag = "owned",
    params(PortfolioParams),
    responses(
        (status = 200, description = "The portfolio valuation, grouped per account", body = PortfolioValuation),
        (status = 400, description = "Invalid input (missing or malformed as_of)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_portfolio(
    State(state): State<AppState>,
    Query(params): Query<PortfolioParams>,
) -> Result<Json<PortfolioValuation>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            PortfolioQuery::new(params.as_of).and_then(|query| owned.portfolio(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// Query parameters of `GET /owned/portfolio/history`.
#[derive(Deserialize, IntoParams)]
pub struct PortfolioHistoryParams {
    /// Inclusive start date, ISO `YYYY-MM-DD` (omitted: the series
    /// starts at the earliest date the ledger covers — the maximum
    /// period, issue #9).
    pub from: Option<String>,
    /// Inclusive end date, ISO `YYYY-MM-DD` (required).
    pub to: Option<String>,
    /// Restrict the series to one account (owned handle).
    pub account: Option<i64>,
}

/// `GET /api/v1/owned/portfolio/history?from=&to=&account=` — the
/// portfolio history series (issue #9 / T06): the cost-weighted
/// totals **replayed at every grid date** of the range (transaction
/// dates ∪ observation dates ∪ the endpoints, capped), optionally
/// scoped to one account. An empty portfolio at a date is the honest
/// zero; an unvaluable figure stays `None` (the partial-coverage
/// label) — the chart never interpolates across unknown coverage.
#[utoipa::path(
    get,
    path = "/api/v1/owned/portfolio/history",
    tag = "owned",
    params(PortfolioHistoryParams),
    responses(
        (status = 200, description = "The portfolio history series, one point per grid date", body = PortfolioHistory),
        (status = 400, description = "Invalid input (missing/malformed dates or a reversed range)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_portfolio_history(
    State(state): State<AppState>,
    Query(params): Query<PortfolioHistoryParams>,
) -> Result<Json<PortfolioHistory>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            PortfolioHistoryQuery::new(params.from, params.to, params.account)
                .and_then(|query| owned.portfolio_history(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// Query parameters of `GET /owned/price-observations`.
#[derive(Deserialize, IntoParams)]
pub struct PriceObservationsParams {
    /// Restrict to one security (owned handle).
    pub security: Option<i64>,
    /// Inclusive start date, ISO `YYYY-MM-DD`.
    pub from: Option<String>,
    /// Inclusive end date, ISO `YYYY-MM-DD`.
    pub to: Option<String>,
}

/// `GET /api/v1/owned/price-observations` — the price history, ordered
/// by date: source quotes and manual entries together.
#[utoipa::path(
    get,
    path = "/api/v1/owned/price-observations",
    tag = "owned",
    params(PriceObservationsParams),
    responses(
        (status = 200, description = "Price observations ordered by date", body = Vec<OwnedPriceObservation>),
        (status = 400, description = "Invalid input (reversed date range)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_price_observations(
    State(state): State<AppState>,
    Query(params): Query<PriceObservationsParams>,
) -> Result<Json<Vec<OwnedPriceObservation>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            PriceObservationQuery::new(params.security, params.from, params.to)
                .and_then(|query| owned.price_observations(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// `POST /api/v1/owned/price-observations` — records a manual price
/// entry (PRC-001): `source_id` stays `NULL` (manual), the price is
/// non-negative. Append-only history: the ETL never touches it.
#[utoipa::path(
    post,
    path = "/api/v1/owned/price-observations",
    tag = "owned",
    request_body = PriceObservationInput,
    responses(
        (status = 201, description = "The created observation", body = OwnedPriceObservation),
        (status = 400, description = "Invalid input (unknown handle, negative price)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_price_observation_create(
    State(state): State<AppState>,
    Json(input): Json<PriceObservationInput>,
) -> Result<(StatusCode, Json<OwnedPriceObservation>), ErrorResponse> {
    let owned = state.owned.clone();
    let observation = blocking(move || owned.create_price_observation(&input))
        .await
        .map_err(api_error)?;
    tracing::info!(observation_id = observation.id, "price observation created");
    Ok((StatusCode::CREATED, Json(observation)))
}

/// `DELETE /api/v1/owned/price-observations/{id}` — removes one
/// observation (a manual correction; the rest of the history stays).
#[utoipa::path(
    delete,
    path = "/api/v1/owned/price-observations/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned price-observation handle")),
    responses(
        (status = 204, description = "The observation was removed"),
        (status = 404, description = "Unknown price observation", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_price_observation_remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ErrorResponse> {
    let owned = state.owned.clone();
    blocking(move || owned.delete_price_observation(id)).await.map_err(api_error)?;
    tracing::info!(observation_id = id, "price observation removed");
    Ok(StatusCode::NO_CONTENT)
}

/// Query parameters of `GET /owned/investment-transactions`.
#[derive(Deserialize, IntoParams)]
pub struct InvestmentTransactionsParams {
    /// Restrict to one security (owned handle).
    pub security: Option<i64>,
}

/// `GET /api/v1/owned/investment-transactions` — the ledger
/// transactions that moved a security, with their `TRN_INV` details
/// (INV-001): amount/currency are the account ledger's, price/
/// quantity/commission/lot are the investment details.
#[utoipa::path(
    get,
    path = "/api/v1/owned/investment-transactions",
    tag = "owned",
    params(InvestmentTransactionsParams),
    responses(
        (status = 200, description = "Investment transactions, newest first", body = Vec<OwnedInvestmentTransaction>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_investment_transactions(
    State(state): State<AppState>,
    Query(params): Query<InvestmentTransactionsParams>,
) -> Result<Json<Vec<OwnedInvestmentTransaction>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || owned.investment_transactions(params.security))
            .await
            .map_err(api_error)?,
    ))
}

/// `GET /api/v1/owned/holdings?as_of=` — the portfolio holdings
/// report (EPIC #3 / issue #6, ADR-030): the FIFO lot engine replayed
/// from the ledger, one position per `(security, account)`, the
/// consolidated per-security view and the cost-weighted totals. The
/// positions-table fallback keeps its proportional allocation,
/// flagged (`complete: false`). Same `as_of` contract as
/// `GET /owned/portfolio` (required, ISO `YYYY-MM-DD`).
#[utoipa::path(
    get,
    path = "/api/v1/owned/holdings",
    tag = "owned",
    params(PortfolioParams),
    responses(
        (status = 200, description = "The holdings report at the valuation date", body = HoldingsReport),
        (status = 400, description = "Invalid input (missing or malformed as_of)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_holdings(
    State(state): State<AppState>,
    Query(params): Query<PortfolioParams>,
) -> Result<Json<HoldingsReport>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            PortfolioQuery::new(params.as_of).and_then(|query| owned.holdings(&query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// `GET /api/v1/owned/holdings/{security_id}/lots?as_of=` — the lot
/// history of one security (issue #6): every lot the replay touched —
/// open, partially consumed **and closed** — in creation order, with
/// the account names resolved and the originating buy's lineage.
/// An unknown security is 404.
#[utoipa::path(
    get,
    path = "/api/v1/owned/holdings/{security_id}/lots",
    tag = "owned",
    params(("security_id" = i64, Path, description = "Owned security handle"), PortfolioParams),
    responses(
        (status = 200, description = "The security's lots at the valuation date", body = Vec<HoldingLot>),
        (status = 400, description = "Invalid input (missing or malformed as_of)", body = ErrorResponse),
        (status = 404, description = "Unknown security", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_holdings_lots(
    State(state): State<AppState>,
    Path(security_id): Path<i64>,
    Query(params): Query<PortfolioParams>,
) -> Result<Json<Vec<HoldingLot>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(
        blocking(move || {
            PortfolioQuery::new(params.as_of)
                .and_then(|query| owned.lot_history(security_id, &query))
        })
        .await
        .map_err(api_error)?,
    ))
}

/// Body of `POST /auth/login` (Task 013).
#[derive(Deserialize, utoipa::ToSchema)]
pub struct LoginInput {
    /// The single-user password.
    pub password: String,
}

/// Body of a successful `POST /auth/login` (Task 013).
#[derive(serde::Serialize, utoipa::ToSchema)]
pub struct LoginOutput {
    /// The stateless session token (`Authorization: Bearer <token>`).
    pub token: String,
    /// Expiry, Unix epoch seconds.
    pub expires_at: i64,
}

/// Body of `GET /auth/status` (Task 013).
#[derive(serde::Serialize, utoipa::ToSchema)]
pub struct AuthStatus {
    /// Whether the password gate is enabled on this deployment.
    pub enabled: bool,
}

/// `GET /api/v1/auth/status` — lets the SPA decide whether to show
/// the login page. Always open (it reveals nothing but the mode).
#[utoipa::path(
    get,
    path = "/api/v1/auth/status",
    tag = "auth",
    responses(
        (status = 200, description = "Authentication mode", body = AuthStatus),
    )
)]
pub async fn auth_status(State(state): State<AppState>) -> Json<AuthStatus> {
    Json(AuthStatus {
        enabled: state.auth.is_some(),
    })
}

/// `POST /api/v1/auth/login` — verifies the password and issues a
/// stateless session token ([`crate::auth`]). When the gate is
/// disabled the endpoint answers `409 invalid_parameter`: the SPA
/// checks [`auth_status`] first and never calls it.
#[utoipa::path(
    post,
    path = "/api/v1/auth/login",
    tag = "auth",
    request_body = LoginInput,
    responses(
        (status = 200, description = "Session token issued", body = LoginOutput),
        (status = 401, description = "Wrong password", body = ErrorResponse),
        (status = 409, description = "Authentication disabled", body = ErrorResponse),
    )
)]
pub async fn auth_login(
    State(state): State<AppState>,
    Json(input): Json<LoginInput>,
) -> Result<(StatusCode, Json<LoginOutput>), ErrorResponse> {
    let config = state.auth.clone().ok_or_else(|| {
        ErrorResponse::auth("auth_disabled", "authentication is disabled on this deployment")
    })?;
    if !crate::auth::constant_time_eq(&config.password, &input.password) {
        return Err(ErrorResponse::auth("unauthenticated", "wrong password"));
    }
    let (token, expires_at) = config.issue();
    tracing::info!(expires_at, "session issued");
    Ok((StatusCode::OK, Json(LoginOutput { token, expires_at })))
}

// ---------------------------------------------------------------------------
// Backup & restore (Task 014 — ADR-025): timestamped snapshots of the
// XMoney-owned database in the backup directory, with retention pruning.
// ---------------------------------------------------------------------------

/// `GET /api/v1/owned/backups` — every backup file, newest first. An
/// empty list (not an error) before the first backup.
#[utoipa::path(
    get,
    path = "/api/v1/owned/backups",
    tag = "owned",
    responses(
        (status = 200, description = "Backup files ordered newest first (name, size, UTC timestamp)", body = Vec<BackupInfo>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_backups(State(state): State<AppState>) -> Result<Json<Vec<BackupInfo>>, ErrorResponse> {
    let config = state.backup.clone();
    Ok(Json(blocking(move || crate::backup::list_backups(&config)).await.map_err(api_error)?))
}

/// `POST /api/v1/owned/backups` — runs an online backup of the owned
/// database into `xmoney-<UTC stamp>.sqlite` and prunes everything
/// beyond the retention count.
#[utoipa::path(
    post,
    path = "/api/v1/owned/backups",
    tag = "owned",
    responses(
        (status = 200, description = "The freshly created backup", body = BackupInfo),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_backup_create(State(state): State<AppState>) -> Result<Json<BackupInfo>, ErrorResponse> {
    let owned = state.owned.clone();
    let config = state.backup.clone();
    let info = blocking(move || crate::backup::create_backup(&owned, &config))
        .await
        .map_err(api_error)?;
    // Log-safe: the file name and the size only.
    tracing::info!(name = %info.name, bytes = info.size_bytes, "owned database backed up");
    Ok(Json(info))
}

/// `POST /api/v1/owned/backups/{name}/restore` — replaces the owned
/// database's contents with the named backup, in place.
#[utoipa::path(
    post,
    path = "/api/v1/owned/backups/{name}/restore",
    tag = "owned",
    params(("name" = String, Path, description = "Backup file name (`xmoney-YYYYMMDD-HHMMSS.sqlite`)")),
    responses(
        (status = 200, description = "The restored backup", body = BackupInfo),
        (status = 400, description = "Name outside the backup pattern", body = ErrorResponse),
        (status = 404, description = "Unknown backup", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_backup_restore(
    State(state): State<AppState>,
    Path(name): Path<String>,
) -> Result<Json<BackupInfo>, ErrorResponse> {
    let owned = state.owned.clone();
    let config = state.backup.clone();
    let info = blocking(move || crate::backup::restore_backup(&owned, &config, &name))
        .await
        .map_err(api_error)?;
    tracing::info!(name = %info.name, "owned database restored from backup");
    Ok(Json(info))
}

// ---------------------------------------------------------------------------
// Money import (issue #1): upload → preview → confirm, with the job
// lifecycle over the private staging directory. The password rides the
// multipart body (never argv/env/logs/disk); the confirm step needs no
// password (the reader already verified it during the preview).
// ---------------------------------------------------------------------------

/// `POST /api/v1/owned/import` — uploads a `.mny` file (multipart:
/// `file` = the bytes with their file name, optional `password`),
/// stages it privately and computes the preview. The job id in the
/// response confirms (or cancels) the import; nothing touches the owned
/// database yet.
#[utoipa::path(
    post,
    path = "/api/v1/owned/import",
    tag = "import",
    request_body(
        content = String,
        content_type = "multipart/form-data",
        example = "file=<.mny bytes>, password=<optional>"
    ),
    responses(
        (status = 200, description = "The preview: format, counts, balances-by-currency, skipped, warnings and the replay conflict (if any)", body = ImportPreview),
        (status = 400, description = "Missing/empty file part or an unexpected field", body = ErrorResponse),
        (status = 413, description = "Upload beyond the byte budget", body = ErrorResponse),
        (status = 422, description = "Wrong password, corrupt file or unsupported format", body = ErrorResponse),
        (status = 500, description = "Helper failure", body = ErrorResponse),
        (status = 504, description = "Preview exceeded its time budget", body = ErrorResponse),
    )
)]
pub async fn owned_import_preview(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<Json<ImportPreview>, ErrorResponse> {
    let cfg = state.import.clone();
    let limit = cfg.max_upload_bytes;
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut filename: Option<String> = None;
    let mut password: Option<String> = None;
    while let Some(field) = multipart.next_field().await.map_err(|e| {
        ErrorResponse::custom("invalid_parameter", format!("multipart: {e}"))
    })? {
        match field.name().unwrap_or_default() {
            "file" => {
                filename = field.file_name().map(str::to_string);
                let data = field.bytes().await.map_err(|e| {
                    ErrorResponse::custom("invalid_parameter", format!("file part: {e}"))
                })?;
                if data.len() > limit {
                    return Err(ErrorResponse::custom(
                        "upload_too_large",
                        format!("{} bytes exceed the {} byte upload budget", data.len(), limit),
                    ));
                }
                file_bytes = Some(data.to_vec());
            }
            "password" => {
                password = Some(
                    field
                        .text()
                        .await
                        .map_err(|e| ErrorResponse::custom("invalid_parameter", format!("password part: {e}")))?,
                );
            }
            other => {
                return Err(ErrorResponse::custom(
                    "invalid_parameter",
                    format!("unexpected multipart field {other:?} (expected `file` or `password`)"),
                ));
            }
        }
    }
    let Some(bytes) = file_bytes else {
        return Err(ErrorResponse::custom(
            "invalid_parameter",
            "a `file` part is required (the .mny bytes)",
        ));
    };
    if bytes.is_empty() {
        return Err(ErrorResponse::custom(
            "invalid_parameter",
            "the uploaded file is empty",
        ));
    }
    let owned = state.owned.clone();
    let jobs = state.jobs.clone();
    let timeout = std::time::Duration::from_secs(import::PREVIEW_TIMEOUT_SECS);
    let preview = match tokio::time::timeout(
        timeout,
        blocking(move || import::preview_upload(&cfg, &jobs, &owned, filename, bytes, password)),
    )
    .await
    {
        Err(_elapsed) => {
            return Err(ErrorResponse::custom(
                "import_timeout",
                format!("preview exceeded {} s — the job can be retried", import::PREVIEW_TIMEOUT_SECS),
            ));
        }
        Ok(joined) => joined.map_err(api_error)?,
    };
    // Log-safe: ids, sizes and counts only — never the password, never
    // financial data.
    tracing::info!(
        job_id = %preview.job_id,
        bytes = preview.bytes,
        tables = preview.table_count,
        rows = preview.row_count,
        replay = preview.conflict.is_some(),
        "money import previewed"
    );
    Ok(Json(preview))
}

/// `GET /api/v1/owned/imports` — every recorded import (the lineage
/// table), newest first: fingerprint, counts and timestamp.
#[utoipa::path(
    get,
    path = "/api/v1/owned/imports",
    tag = "import",
    responses(
        (status = 200, description = "Recorded imports, newest first", body = Vec<ImportLineage>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_imports(
    State(state): State<AppState>,
) -> Result<Json<Vec<ImportLineage>>, ErrorResponse> {
    let owned = state.owned.clone();
    let lineages = blocking(move || import::list_lineages(&owned))
        .await
        .map_err(api_error)?;
    Ok(Json(lineages))
}

/// `GET /api/v1/owned/import/{job_id}` — one job's status and preview
/// (the progress poll; the preview pipeline itself runs synchronously
/// inside the upload call, so a `previewed` job is ready to confirm).
#[utoipa::path(
    get,
    path = "/api/v1/owned/import/{job_id}",
    tag = "import",
    params(("job_id" = String, Path, description = "Opaque job id from the preview response")),
    responses(
        (status = 200, description = "The job's status and preview", body = JobView),
        (status = 404, description = "Unknown job (the store is ephemeral: a restart forgets jobs)", body = ErrorResponse),
    )
)]
pub async fn owned_import_job(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> Result<Json<JobView>, ErrorResponse> {
    let jobs = state.jobs.clone();
    let view = blocking(move || import::job_view(&jobs, &job_id))
        .await
        .map_err(api_error)?;
    Ok(Json(view))
}

/// `POST /api/v1/owned/import/{job_id}/confirm` — claims the next
/// lineage index, runs the namespaced ETL, records the lineage and
/// publishes the built source as the application's Money source. No
/// password: the reader verified it during the preview.
#[utoipa::path(
    post,
    path = "/api/v1/owned/import/{job_id}/confirm",
    tag = "import",
    params(("job_id" = String, Path, description = "Opaque job id from the preview response")),
    responses(
        (status = 200, description = "The confirm verdict with the full ETL report", body = ConfirmOutput),
        (status = 404, description = "Unknown job", body = ErrorResponse),
        (status = 409, description = "Job already imported/cancelled/failed", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
        (status = 504, description = "Confirm exceeded its time budget", body = ErrorResponse),
    )
)]
pub async fn owned_import_confirm(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> Result<Json<ConfirmOutput>, ErrorResponse> {
    let cfg = state.import.clone();
    let owned = state.owned.clone();
    let jobs = state.jobs.clone();
    let slot = state.source.clone();
    let timeout = std::time::Duration::from_secs(import::CONFIRM_TIMEOUT_SECS);
    let output = match tokio::time::timeout(
        timeout,
        blocking(move || import::confirm_import(&cfg, &jobs, &owned, &slot, &job_id)),
    )
    .await
    {
        Err(_elapsed) => {
            return Err(ErrorResponse::custom(
                "import_timeout",
                format!("confirm exceeded {} s — the job stays retryable", import::CONFIRM_TIMEOUT_SECS),
            ));
        }
        Ok(joined) => joined.map_err(api_error)?,
    };
    tracing::info!(
        job_id = %output.job_id,
        promoted = output.promoted,
        lineage_index = ?output.lineage_index,
        "money import confirmed"
    );
    Ok(Json(output))
}

/// `POST /api/v1/owned/import/{job_id}/cancel` — cancels a previewed
/// job and removes its staging directory.
#[utoipa::path(
    post,
    path = "/api/v1/owned/import/{job_id}/cancel",
    tag = "import",
    params(("job_id" = String, Path, description = "Opaque job id from the preview response")),
    responses(
        (status = 200, description = "The job was cancelled", body = JobView),
        (status = 404, description = "Unknown job", body = ErrorResponse),
        (status = 409, description = "Job already imported/cancelled/failed", body = ErrorResponse),
    )
)]
pub async fn owned_import_cancel(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> Result<Json<JobView>, ErrorResponse> {
    let cfg = state.import.clone();
    let jobs = state.jobs.clone();
    let view = blocking(move || {
        import::cancel_job(&cfg, &jobs, &job_id)?;
        import::job_view(&jobs, &job_id)
    })
    .await
    .map_err(api_error)?;
    tracing::info!(job_id = %view.id, "money import cancelled");
    Ok(Json(view))
}

// ---------------------------------------------------------------------------
// Market data (EPIC #3 / issue #7, ADR-031): the provider listings,
// the quote refresh service (TTL cache + per-listing rate window) and
// the FX reading. The orchestration is transport-neutral
// (`xmoney-application::quotes`) — the handlers only wrap it.
// ---------------------------------------------------------------------------

/// `GET /api/v1/owned/listings` — the provider listings with the
/// security names resolved, ordered by security name.
#[utoipa::path(
    get,
    path = "/api/v1/owned/listings",
    tag = "owned",
    responses(
        (status = 200, description = "Listings ordered by security name", body = Vec<OwnedListing>),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_listings(
    State(state): State<AppState>,
) -> Result<Json<Vec<OwnedListing>>, ErrorResponse> {
    let owned = state.owned.clone();
    Ok(Json(blocking(move || owned.listings()).await.map_err(api_error)?))
}

/// `POST /api/v1/owned/listings` — creates a listing (the security
/// must exist; provider and key validate). Re-creating the same
/// (security, provider, provider_key) **updates** the mapping — the
/// unique index routes it, idempotent.
#[utoipa::path(
    post,
    path = "/api/v1/owned/listings",
    tag = "owned",
    request_body = ListingInput,
    responses(
        (status = 201, description = "The created (or re-routed) listing", body = OwnedListing),
        (status = 400, description = "Invalid input (blank provider/key, unknown security)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_listing_create(
    State(state): State<AppState>,
    Json(input): Json<ListingInput>,
) -> Result<(StatusCode, Json<OwnedListing>), ErrorResponse> {
    let owned = state.owned.clone();
    let listing = blocking(move || owned.create_listing(&input))
        .await
        .map_err(api_error)?;
    tracing::info!(listing_id = listing.id, "listing created");
    Ok((StatusCode::CREATED, Json(listing)))
}

/// `PATCH /api/v1/owned/listings/{id}` — replaces the managed fields
/// of a listing (security, provider, keys, mic, currency). Moving a
/// listing onto an identity another listing already holds is 409.
#[utoipa::path(
    patch,
    path = "/api/v1/owned/listings/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned listing handle")),
    request_body = ListingInput,
    responses(
        (status = 200, description = "The updated listing", body = OwnedListing),
        (status = 400, description = "Invalid input (unknown security)", body = ErrorResponse),
        (status = 404, description = "Unknown listing", body = ErrorResponse),
        (status = 409, description = "Another listing holds the identity", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_listing_update(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(input): Json<ListingInput>,
) -> Result<Json<OwnedListing>, ErrorResponse> {
    let owned = state.owned.clone();
    let listing = blocking(move || owned.update_listing(id, &input))
        .await
        .map_err(api_error)?;
    tracing::info!(listing_id = listing.id, "listing updated");
    Ok(Json(listing))
}

/// `DELETE /api/v1/owned/listings/{id}` — removes the listing; the
/// recorded observations stay (they are history, refreshed rows
/// included).
#[utoipa::path(
    delete,
    path = "/api/v1/owned/listings/{id}",
    tag = "owned",
    params(("id" = i64, Path, description = "Owned listing handle")),
    responses(
        (status = 204, description = "The listing was removed"),
        (status = 404, description = "Unknown listing", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn owned_listing_remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ErrorResponse> {
    let owned = state.owned.clone();
    blocking(move || owned.delete_listing(id)).await.map_err(api_error)?;
    tracing::info!(listing_id = id, "listing removed");
    Ok(StatusCode::NO_CONTENT)
}

/// Query parameters of `POST /owned/quotes/refresh`.
#[derive(Deserialize, IntoParams)]
pub struct RefreshParams {
    /// Restrict the refresh to one security (owned handle); omitted
    /// refreshes every listing.
    pub security: Option<i64>,
}

/// `POST /api/v1/owned/quotes/refresh` — runs the refresh contract
/// over every listing (or one security's): in-flight dedupe → TTL
/// cache → per-listing rate window → provider call → recorded quote.
/// Without a wired provider every outcome is `unconfigured` carrying
/// the last quote; a provider failure carries the last valid quote
/// (`stale`) or nothing (`failed`).
#[utoipa::path(
    post,
    path = "/api/v1/owned/quotes/refresh",
    tag = "owned",
    params(RefreshParams),
    responses(
        (status = 200, description = "One outcome per listing, in listing order", body = RefreshReport),
        (status = 400, description = "Invalid input (malformed security filter)", body = ErrorResponse),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn refresh_quotes(
    State(state): State<AppState>,
    Query(params): Query<RefreshParams>,
) -> Result<Json<RefreshReport>, ErrorResponse> {
    let quotes = state.quotes.clone();
    Ok(Json(
        blocking_app(move || quotes.refresh(params.security))
            .await
            .map_err(api_error_app)?,
    ))
}

/// `GET /api/v1/owned/quotes/status` — the freshness report: the
/// provider summary, one row per security with a listing or an
/// observation (latest quote, listing identity, `stale` against the
/// configured window) and the last refresh report. This is what the
/// dashboard reads offline — every quote carries its date/validity.
#[utoipa::path(
    get,
    path = "/api/v1/owned/quotes/status",
    tag = "owned",
    responses(
        (status = 200, description = "The quote freshness report", body = QuoteStatusReport),
        (status = 500, description = "Unexpected error", body = ErrorResponse),
    )
)]
pub async fn quote_status(
    State(state): State<AppState>,
) -> Result<Json<QuoteStatusReport>, ErrorResponse> {
    let quotes = state.quotes.clone();
    Ok(Json(
        blocking_app(move || quotes.status())
            .await
            .map_err(api_error_app)?,
    ))
}

/// `POST /api/v1/owned/quotes/history` — backfills the provider
/// history: the listing of `security_id` resolves (the first by id),
/// the provider serves the optional inclusive ISO range and every
/// CLOSE is recorded through the refresh route. An unknown security
/// is 404; an unwired provider is 409 (`source_missing`).
#[utoipa::path(
    post,
    path = "/api/v1/owned/quotes/history",
    tag = "owned",
    request_body = QuoteHistoryInput,
    responses(
        (status = 200, description = "The backfill report (recorded count and covered range)", body = QuoteHistoryReport),
        (status = 400, description = "Invalid input (malformed/reversed range)", body = ErrorResponse),
        (status = 404, description = "Unknown security or no listing for it", body = ErrorResponse),
        (status = 409, description = "No provider configured", body = ErrorResponse),
        (status = 422, description = "The provider does not implement history", body = ErrorResponse),
        (status = 502, description = "The provider answered unusably", body = ErrorResponse),
    )
)]
pub async fn refresh_quote_history(
    State(state): State<AppState>,
    Json(input): Json<QuoteHistoryInput>,
) -> Result<Json<QuoteHistoryReport>, ErrorResponse> {
    let quotes = state.quotes.clone();
    Ok(Json(
        blocking_app(move || quotes.backfill_history(&input))
            .await
            .map_err(api_error_app)?,
    ))
}

/// Query parameters of `GET /owned/quotes/fx`.
#[derive(Deserialize, IntoParams)]
pub struct FxParams {
    /// Source currency code (ISO 4217).
    pub from: String,
    /// Target currency code (ISO 4217).
    pub to: String,
    /// Optional rate date, ISO `YYYY-MM-DD`.
    pub on: Option<String>,
}

/// `GET /api/v1/owned/quotes/fx?from=&to=&on=` — one FX rate through
/// the FX provider (Frankfurter in production). No provider wired, or
/// a pair the provider does not know → `rate: null` (never an error):
/// the offline reading degrades the same way everywhere.
#[utoipa::path(
    get,
    path = "/api/v1/owned/quotes/fx",
    tag = "owned",
    params(FxParams),
    responses(
        (status = 200, description = "The FX rate (null when unknown/offline)", body = FxQuote),
        (status = 400, description = "Invalid input (blank code, malformed date)", body = ErrorResponse),
        (status = 502, description = "The provider answered unusably", body = ErrorResponse),
    )
)]
pub async fn quote_fx(
    State(state): State<AppState>,
    Query(params): Query<FxParams>,
) -> Result<Json<FxQuote>, ErrorResponse> {
    let quotes = state.quotes.clone();
    Ok(Json(
        blocking_app(move || {
            quotes.fx_rate(&params.from, &params.to, params.on.as_deref())
        })
        .await
        .map_err(api_error_app)?,
    ))
}
