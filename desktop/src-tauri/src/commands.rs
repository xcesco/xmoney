//! The typed IPC command surface (issue #2, item 3).
//!
//! One `#[tauri::command]` per frontend API method — the same 105
//! operations the REST handlers serve, calling the **same** core
//! services and the **same** transport-neutral [`ApiError`] codes, so
//! the frontend's error branches (`isSourceMissing`, the 409/404/422
//! verdicts) behave identically on both editions.
//!
//! Conventions:
//!
//! - Every database call runs inside Tauri's blocking pool via
//!   [`run`] — the IPC twin of `xmoney-api`'s `blocking` helper.
//! - Argument names follow Tauri's camelCase-JS ↔ snake_case-Rust
//!   conversion; optional filters are `Option`s (the frontend omits
//!   the keys it did not set).
//! - No generic SQL/shell/filesystem bridge: the frontend can only
//!   reach these named commands.

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use tauri::State;

// The three `*_backup`/`confirm_import` operations carry the same
// name as their `#[tauri::command]` wrappers below — the `run_*`
// bindings keep the module functions reachable (an earlier un-aliased
// import collided: E0255, and `generate_handler!` then picked up the
// private import and cascaded into a wall of CommandArg errors).
use xmoney_application::backup::{
    create_backup as run_create_backup, list_backups, restore_backup as run_restore_backup,
    BackupInfo,
};
use xmoney_application::errors::ApiError;
use xmoney_application::import::{
    cancel_job, confirm_import as run_confirm_import, job_view, list_lineages, preview_upload,
    ConfirmOutput, ImportPreview, JobView,
};
use xmoney_application::state::AppState;
use xmoney_core::domain::{
    Account, Budget, Category, Currency, Payee, Security, TransferPage, TransactionPage,
};
use xmoney_core::models::{
    DatabaseInfo, HealthCheck, HealthResponse, RecordPage, Relationship, SchemaDump, TableSchema,
    TableSummary,
};
use xmoney_core::owned::{
    AccountInput, AnnualReport, BudgetInput, BudgetItemInput, BudgetVariance, CashFlowProjection,
    CategoryInput, ClassificationInput, ClassificationItemInput, CurrencyInput, FxQuote,
    GroupInput, ImportLineage, ListingInput, OwnedClassification, OwnedClassificationItem,
    OccurrenceInput, OccurrenceQuery, OwnedAccess, OwnedAccount, OwnedBudget, OwnedBudgetItem,
    OwnedCategory, OwnedCurrency, OwnedGroup, OwnedListing, OwnedInvestmentTransaction,
    OwnedOccurrence, OwnedPayee,
    OwnedPosition, OwnedPriceObservation, OwnedRecurrence, OwnedSecurity, OwnedTransaction,
    OwnedTransactionPage, OwnedTransactionQuery, QuoteHistoryInput, QuoteHistoryReport,
    QuoteStatusReport, PayeeInput, PositionInput, PortfolioHistoryQuery, PortfolioQuery,
    PortfolioValuation, PriceObservationInput, PriceObservationQuery, ProjectionQuery,
    RecurrenceInput, RefreshReport, SecurityInput, SicMapping, SplitInput, TransactionInput,
    TransactionSplit, TransactionStatus,
};
use xmoney_core::portfolio::{HoldingLot, HoldingsReport, PortfolioHistory};
use xmoney_core::reports::{
    ReportAccountBalances, ReportAccountBalancesQuery, ReportAccountHistory,
    ReportAccountHistoryQuery, ReportActivity, ReportActivityQuery, ReportBalances,
    ReportBalancesQuery, ReportNetWorth, ReportNetWorthHistory, ReportNetWorthHistoryQuery,
    ReportNetWorthQuery,
};

/// A command's result: the same payload-or-`ApiError` pair the HTTP
/// adapter answers with (its status map lives in `xmoney-api`).
type CmdResult<T> = Result<T, ApiError>;

/// Runs a blocking core call on Tauri's blocking pool and unwraps the
/// join — the IPC twin of `xmoney-api`'s `blocking` helper.
async fn run<T, F>(f: F) -> CmdResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> xmoney_core::Result<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| ApiError::custom("join_failed", e.to_string()))?
        .map_err(ApiError::from_core)
}

/// The blocking-pool twin of [`run`] for services whose methods
/// already answer with [`ApiError`] (the market-data refresh service —
/// the IPC twin of `xmoney-api`'s `blocking_app` helper).
async fn run_app<T, F>(f: F) -> CmdResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> std::result::Result<T, ApiError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| ApiError::custom("join_failed", e.to_string()))?
}

/// Decodes the frontend's base64 upload payload.
fn decode_upload(data: &str) -> CmdResult<Vec<u8>> {
    BASE64
        .decode(data)
        .map_err(|e| ApiError::custom("invalid_parameter", format!("not valid base64: {e}")))
}

/// Parses the records sort direction — the same rule the HTTP handler
/// applies (`asc`/`desc`, anything else is a 400).
fn parse_order(order: Option<&str>) -> CmdResult<bool> {
    match order.map(str::to_ascii_lowercase) {
        Some(d) if d == "desc" => Ok(true),
        Some(d) if d == "asc" => Ok(false),
        Some(other) => Err(ApiError::custom(
            "invalid_parameter",
            format!("order must be 'asc' or 'desc' (got '{other}')"),
        )),
        None => Ok(false),
    }
}

// -- Health & database explorer ---------------------------------------------

#[tauri::command]
pub async fn health(state: State<'_, AppState>) -> CmdResult<HealthResponse> {
    // The empty first run: with no source the host is still healthy —
    // the owned database works, the source check reports the absence
    // explicitly (the same verdict as `GET /health`).
    match state.source.service() {
        Some(svc) => run(move || svc.health()).await,
        None => Ok(HealthResponse::new(vec![HealthCheck {
            name: "source".into(),
            ok: true,
            detail: Some("absent — no Microsoft Money source imported".into()),
        }])),
    }
}

#[tauri::command]
pub async fn database_info(state: State<'_, AppState>) -> CmdResult<DatabaseInfo> {
    let svc = state.require_service().map_err(ApiError::from_core)?;
    run(move || svc.database_info()).await
}

#[tauri::command]
pub async fn schema(state: State<'_, AppState>) -> CmdResult<SchemaDump> {
    let svc = state.require_service().map_err(ApiError::from_core)?;
    run(move || svc.schema()).await
}

#[tauri::command]
pub async fn tables(state: State<'_, AppState>) -> CmdResult<Vec<TableSummary>> {
    let svc = state.require_service().map_err(ApiError::from_core)?;
    run(move || svc.tables()).await
}

#[tauri::command]
pub async fn table_schema(state: State<'_, AppState>, table: String) -> CmdResult<TableSchema> {
    let svc = state.require_service().map_err(ApiError::from_core)?;
    run(move || svc.table_schema(&table)).await
}

#[tauri::command]
pub async fn table_records(
    state: State<'_, AppState>,
    table: String,
    limit: Option<u32>,
    offset: Option<u64>,
    order_by: Option<String>,
    order: Option<String>,
) -> CmdResult<RecordPage> {
    let descending = parse_order(order.as_deref())?;
    let svc = state.require_service().map_err(ApiError::from_core)?;
    run(move || svc.records(&table, order_by.clone(), descending, limit, offset)).await
}

#[tauri::command]
pub async fn relationships(state: State<'_, AppState>) -> CmdResult<Vec<Relationship>> {
    let svc = state.require_service().map_err(ApiError::from_core)?;
    run(move || svc.relationships()).await
}

// -- Domain endpoints (Task 002) ---------------------------------------------

#[tauri::command]
pub async fn domain_accounts(state: State<'_, AppState>) -> CmdResult<Vec<Account>> {
    let svc = state.require_domain().map_err(ApiError::from_core)?;
    run(move || svc.accounts()).await
}

#[tauri::command]
pub async fn domain_transactions(
    state: State<'_, AppState>,
    account: Option<i64>,
    category: Option<i64>,
    payee: Option<i64>,
    from: Option<String>,
    to: Option<String>,
    limit: Option<u32>,
    offset: Option<u64>,
) -> CmdResult<TransactionPage> {
    let svc = state.require_domain().map_err(ApiError::from_core)?;
    run(move || svc.query_transactions(account, category, payee, from, to, limit, offset)).await
}

#[tauri::command]
pub async fn domain_transfers(
    state: State<'_, AppState>,
    limit: Option<u32>,
    offset: Option<u64>,
) -> CmdResult<TransferPage> {
    let svc = state.require_domain().map_err(ApiError::from_core)?;
    run(move || svc.query_transfers(limit, offset)).await
}

#[tauri::command]
pub async fn domain_categories(state: State<'_, AppState>) -> CmdResult<Vec<Category>> {
    let svc = state.require_domain().map_err(ApiError::from_core)?;
    run(move || svc.categories()).await
}

#[tauri::command]
pub async fn domain_payees(state: State<'_, AppState>) -> CmdResult<Vec<Payee>> {
    let svc = state.require_domain().map_err(ApiError::from_core)?;
    run(move || svc.payees()).await
}

#[tauri::command]
pub async fn domain_currencies(state: State<'_, AppState>) -> CmdResult<Vec<Currency>> {
    let svc = state.require_domain().map_err(ApiError::from_core)?;
    run(move || svc.currencies()).await
}

#[tauri::command]
pub async fn domain_securities(state: State<'_, AppState>) -> CmdResult<Vec<Security>> {
    let svc = state.require_domain().map_err(ApiError::from_core)?;
    run(move || svc.securities()).await
}

#[tauri::command]
pub async fn domain_budgets(state: State<'_, AppState>) -> CmdResult<Vec<Budget>> {
    let svc = state.require_domain().map_err(ApiError::from_core)?;
    run(move || svc.budgets()).await
}

// -- Owned database (Tasks 003/006) ------------------------------------------

#[tauri::command]
pub async fn owned_accounts(state: State<'_, AppState>) -> CmdResult<Vec<OwnedAccount>> {
    let owned = state.owned.clone();
    run(move || owned.accounts()).await
}

#[tauri::command]
pub async fn create_owned_account(
    state: State<'_, AppState>,
    input: AccountInput,
) -> CmdResult<OwnedAccount> {
    let owned = state.owned.clone();
    run(move || owned.create_account(&input)).await
}

#[tauri::command]
pub async fn update_owned_account(
    state: State<'_, AppState>,
    id: i64,
    input: AccountInput,
) -> CmdResult<OwnedAccount> {
    let owned = state.owned.clone();
    run(move || owned.update_account(id, &input)).await
}

#[tauri::command]
pub async fn close_owned_account(state: State<'_, AppState>, id: i64) -> CmdResult<OwnedAccount> {
    let owned = state.owned.clone();
    run(move || owned.set_account_closed(id, true)).await
}

#[tauri::command]
pub async fn reopen_owned_account(state: State<'_, AppState>, id: i64) -> CmdResult<OwnedAccount> {
    let owned = state.owned.clone();
    run(move || owned.set_account_closed(id, false)).await
}

// -- Currencies & manual entry (issue #1, empty first run) -------------------

#[tauri::command]
pub async fn owned_currencies(state: State<'_, AppState>) -> CmdResult<Vec<OwnedCurrency>> {
    let owned = state.owned.clone();
    run(move || owned.owned_currencies()).await
}

#[tauri::command]
pub async fn create_currency(
    state: State<'_, AppState>,
    input: CurrencyInput,
) -> CmdResult<OwnedCurrency> {
    let owned = state.owned.clone();
    run(move || owned.create_currency(&input)).await
}

#[tauri::command]
pub async fn create_transaction(
    state: State<'_, AppState>,
    input: TransactionInput,
) -> CmdResult<OwnedTransaction> {
    let owned = state.owned.clone();
    run(move || owned.create_transaction(&input)).await
}

#[tauri::command]
pub async fn update_transaction(
    state: State<'_, AppState>,
    id: i64,
    input: TransactionInput,
) -> CmdResult<OwnedTransaction> {
    let owned = state.owned.clone();
    run(move || owned.update_transaction(id, &input)).await
}

// -- Transaction register (Task 007) -----------------------------------------

#[tauri::command]
pub async fn owned_transactions(
    state: State<'_, AppState>,
    account: Option<i64>,
    category: Option<i64>,
    subtree: Option<bool>,
    payee: Option<i64>,
    classification_1: Option<i64>,
    classification_2: Option<i64>,
    status: Option<String>,
    q: Option<String>,
    from: Option<String>,
    to: Option<String>,
    limit: Option<u32>,
    offset: Option<u64>,
) -> CmdResult<OwnedTransactionPage> {
    let owned = state.owned.clone();
    run(move || {
        OwnedTransactionQuery::new(
            account,
            category,
            payee,
            classification_1,
            classification_2,
            status,
            q,
            from,
            to,
            limit,
            offset,
        )
        .map(|query| query.with_category_subtree(subtree.unwrap_or(false)))
        .and_then(|query| owned.owned_transactions(&query))
    })
    .await
}

#[tauri::command]
pub async fn set_transaction_status(
    state: State<'_, AppState>,
    id: i64,
    status: TransactionStatus,
) -> CmdResult<OwnedTransaction> {
    let owned = state.owned.clone();
    run(move || owned.set_transaction_status(id, status)).await
}

#[tauri::command]
pub async fn owned_categories(state: State<'_, AppState>) -> CmdResult<Vec<OwnedCategory>> {
    let owned = state.owned.clone();
    run(move || owned.owned_categories()).await
}

#[tauri::command]
pub async fn create_owned_category(
    state: State<'_, AppState>,
    input: CategoryInput,
) -> CmdResult<OwnedCategory> {
    let owned = state.owned.clone();
    run(move || owned.create_category(&input)).await
}

#[tauri::command]
pub async fn update_owned_category(
    state: State<'_, AppState>,
    id: i64,
    input: CategoryInput,
) -> CmdResult<OwnedCategory> {
    let owned = state.owned.clone();
    run(move || owned.update_category(id, &input)).await
}

#[tauri::command]
pub async fn delete_owned_category(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    let owned = state.owned.clone();
    run(move || owned.delete_category(id)).await
}

#[tauri::command]
pub async fn owned_groups(state: State<'_, AppState>) -> CmdResult<Vec<OwnedGroup>> {
    let owned = state.owned.clone();
    run(move || owned.owned_groups()).await
}

#[tauri::command]
pub async fn create_owned_group(
    state: State<'_, AppState>,
    input: GroupInput,
) -> CmdResult<OwnedGroup> {
    let owned = state.owned.clone();
    run(move || owned.create_group(&input)).await
}

#[tauri::command]
pub async fn update_owned_group(
    state: State<'_, AppState>,
    id: i64,
    input: GroupInput,
) -> CmdResult<OwnedGroup> {
    let owned = state.owned.clone();
    run(move || owned.update_group(id, &input)).await
}

#[tauri::command]
pub async fn delete_owned_group(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    let owned = state.owned.clone();
    run(move || owned.delete_group(id)).await
}

// -- Classifications (issue #30) ----------------------------------------------

#[tauri::command]
pub async fn owned_classifications(
    state: State<'_, AppState>,
) -> CmdResult<Vec<OwnedClassification>> {
    let owned = state.owned.clone();
    run(move || owned.owned_classifications()).await
}

#[tauri::command]
pub async fn create_owned_classification(
    state: State<'_, AppState>,
    input: ClassificationInput,
) -> CmdResult<OwnedClassification> {
    let owned = state.owned.clone();
    run(move || owned.create_classification(&input)).await
}

#[tauri::command]
pub async fn update_owned_classification(
    state: State<'_, AppState>,
    id: i64,
    input: ClassificationInput,
) -> CmdResult<OwnedClassification> {
    let owned = state.owned.clone();
    run(move || owned.update_classification(id, &input)).await
}

#[tauri::command]
pub async fn delete_owned_classification(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    let owned = state.owned.clone();
    run(move || owned.delete_classification(id)).await
}

#[tauri::command]
pub async fn owned_classification_items(
    state: State<'_, AppState>,
) -> CmdResult<Vec<OwnedClassificationItem>> {
    let owned = state.owned.clone();
    run(move || owned.owned_classification_items()).await
}

#[tauri::command]
pub async fn create_owned_classification_item(
    state: State<'_, AppState>,
    input: ClassificationItemInput,
) -> CmdResult<OwnedClassificationItem> {
    let owned = state.owned.clone();
    run(move || owned.create_classification_item(&input)).await
}

#[tauri::command]
pub async fn update_owned_classification_item(
    state: State<'_, AppState>,
    id: i64,
    input: ClassificationItemInput,
) -> CmdResult<OwnedClassificationItem> {
    let owned = state.owned.clone();
    run(move || owned.update_classification_item(id, &input)).await
}

#[tauri::command]
pub async fn delete_owned_classification_item(
    state: State<'_, AppState>,
    id: i64,
) -> CmdResult<()> {
    let owned = state.owned.clone();
    run(move || owned.delete_classification_item(id)).await
}

#[tauri::command]
pub async fn owned_payees(state: State<'_, AppState>) -> CmdResult<Vec<OwnedPayee>> {
    let owned = state.owned.clone();
    run(move || owned.owned_payees()).await
}

#[tauri::command]
pub async fn create_owned_payee(
    state: State<'_, AppState>,
    input: PayeeInput,
) -> CmdResult<OwnedPayee> {
    let owned = state.owned.clone();
    run(move || owned.create_payee(&input)).await
}

#[tauri::command]
pub async fn update_owned_payee(
    state: State<'_, AppState>,
    id: i64,
    input: PayeeInput,
) -> CmdResult<OwnedPayee> {
    let owned = state.owned.clone();
    run(move || owned.update_payee(id, &input)).await
}

#[tauri::command]
pub async fn delete_owned_payee(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    let owned = state.owned.clone();
    run(move || owned.delete_payee(id)).await
}

#[tauri::command]
pub async fn owned_sic_mappings(state: State<'_, AppState>) -> CmdResult<Vec<SicMapping>> {
    let owned = state.owned.clone();
    run(move || owned.sic_mappings()).await
}

#[tauri::command]
pub async fn transaction_splits(
    state: State<'_, AppState>,
    id: i64,
) -> CmdResult<Vec<TransactionSplit>> {
    let owned = state.owned.clone();
    run(move || owned.transaction_splits(id)).await
}

#[tauri::command]
pub async fn add_split(
    state: State<'_, AppState>,
    id: i64,
    input: SplitInput,
) -> CmdResult<TransactionSplit> {
    let owned = state.owned.clone();
    run(move || owned.add_split(id, &input)).await
}

#[tauri::command]
pub async fn remove_split(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    let owned = state.owned.clone();
    run(move || owned.remove_split(id)).await
}

// -- Reports (Task 009) ------------------------------------------------------

#[tauri::command]
pub async fn owned_annual_reports(state: State<'_, AppState>) -> CmdResult<Vec<AnnualReport>> {
    let owned = state.owned.clone();
    run(move || owned.annual_reports()).await
}

// -- Reports (issue #19 — flow & position reports) ---------------------------

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn owned_report_activity(
    state: State<'_, AppState>,
    from: Option<String>,
    to: Option<String>,
    group_by: Option<String>,
    account: Option<i64>,
    category: Option<i64>,
    payee: Option<i64>,
    group: Option<i64>,
    classification_1: Option<i64>,
    classification_2: Option<i64>,
    include_transfers: Option<bool>,
    include_investments: Option<bool>,
    base_currency: Option<i64>,
) -> CmdResult<ReportActivity> {
    let owned = state.owned.clone();
    run(move || {
        ReportActivityQuery::new(
            from,
            to,
            group_by,
            account,
            category,
            payee,
            group,
            classification_1,
            classification_2,
            include_transfers,
            include_investments,
            base_currency,
        )
        .and_then(|query| owned.report_activity(&query))
    })
    .await
}

#[tauri::command]
pub async fn owned_report_balances(
    state: State<'_, AppState>,
    as_of: Option<String>,
    base_currency: Option<i64>,
) -> CmdResult<ReportBalances> {
    let owned = state.owned.clone();
    run(move || {
        ReportBalancesQuery::new(as_of, base_currency)
            .and_then(|query| owned.report_balances(&query))
    })
    .await
}

// -- Net worth (issue #20) ---------------------------------------------------

#[tauri::command]
pub async fn owned_report_net_worth(
    state: State<'_, AppState>,
    as_of: Option<String>,
    base_currency: Option<i64>,
) -> CmdResult<ReportNetWorth> {
    let owned = state.owned.clone();
    run(move || {
        ReportNetWorthQuery::new(as_of, base_currency)
            .and_then(|query| owned.report_net_worth(&query))
    })
    .await
}

#[tauri::command]
pub async fn owned_report_net_worth_history(
    state: State<'_, AppState>,
    from: Option<String>,
    to: Option<String>,
    base_currency: Option<i64>,
) -> CmdResult<ReportNetWorthHistory> {
    let owned = state.owned.clone();
    run(move || {
        ReportNetWorthHistoryQuery::new(from, to, base_currency)
            .and_then(|query| owned.report_net_worth_history(&query))
    })
    .await
}

// -- Account reports (issue #21) ----------------------------------------------

#[tauri::command]
pub async fn owned_report_account_balances(
    state: State<'_, AppState>,
    as_of: Option<String>,
    base_currency: Option<i64>,
) -> CmdResult<ReportAccountBalances> {
    let owned = state.owned.clone();
    run(move || {
        ReportAccountBalancesQuery::new(as_of, base_currency)
            .and_then(|query| owned.report_account_balances(&query))
    })
    .await
}

#[tauri::command]
pub async fn owned_report_account_history(
    state: State<'_, AppState>,
    accounts: Option<Vec<i64>>,
    from: Option<String>,
    to: Option<String>,
    base_currency: Option<i64>,
) -> CmdResult<ReportAccountHistory> {
    let owned = state.owned.clone();
    run(move || {
        ReportAccountHistoryQuery::new(accounts.unwrap_or_default(), from, to, base_currency)
            .and_then(|query| owned.report_account_history(&query))
    })
    .await
}

// -- Schedule (Task 010) -----------------------------------------------------

#[tauri::command]
pub async fn owned_recurrences(state: State<'_, AppState>) -> CmdResult<Vec<OwnedRecurrence>> {
    let owned = state.owned.clone();
    run(move || owned.recurrences()).await
}

#[tauri::command]
pub async fn create_owned_recurrence(
    state: State<'_, AppState>,
    input: RecurrenceInput,
) -> CmdResult<OwnedRecurrence> {
    let owned = state.owned.clone();
    run(move || owned.create_recurrence(&input)).await
}

#[tauri::command]
pub async fn update_owned_recurrence(
    state: State<'_, AppState>,
    id: i64,
    input: RecurrenceInput,
) -> CmdResult<OwnedRecurrence> {
    let owned = state.owned.clone();
    run(move || owned.update_recurrence(id, &input)).await
}

#[tauri::command]
pub async fn pause_owned_recurrence(
    state: State<'_, AppState>,
    id: i64,
) -> CmdResult<OwnedRecurrence> {
    let owned = state.owned.clone();
    run(move || owned.set_recurrence_paused(id, true)).await
}

#[tauri::command]
pub async fn resume_owned_recurrence(
    state: State<'_, AppState>,
    id: i64,
) -> CmdResult<OwnedRecurrence> {
    let owned = state.owned.clone();
    run(move || owned.set_recurrence_paused(id, false)).await
}

#[tauri::command]
pub async fn delete_owned_recurrence(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    let owned = state.owned.clone();
    run(move || owned.delete_recurrence(id)).await
}

#[tauri::command]
pub async fn owned_occurrences(
    state: State<'_, AppState>,
    account: Option<i64>,
    from: Option<String>,
    to: Option<String>,
) -> CmdResult<Vec<OwnedOccurrence>> {
    let owned = state.owned.clone();
    run(move || {
        OccurrenceQuery::new(account, from, to)
            .and_then(|query| owned.occurrences(&query))
    })
    .await
}

#[tauri::command]
pub async fn update_owned_occurrence(
    state: State<'_, AppState>,
    id: i64,
    input: OccurrenceInput,
) -> CmdResult<OwnedOccurrence> {
    let owned = state.owned.clone();
    run(move || owned.update_occurrence(id, &input)).await
}

#[tauri::command]
pub async fn record_owned_occurrence(
    state: State<'_, AppState>,
    id: i64,
) -> CmdResult<OwnedTransaction> {
    let owned = state.owned.clone();
    run(move || owned.record_occurrence(id)).await
}

#[tauri::command]
pub async fn owned_projection(
    state: State<'_, AppState>,
    account: i64,
    from: String,
    to: String,
) -> CmdResult<CashFlowProjection> {
    let owned = state.owned.clone();
    run(move || {
        ProjectionQuery::new(Some(account), Some(from), Some(to))
            .and_then(|query| owned.cash_flow_projection(&query))
    })
    .await
}

// -- Budgets (Task 011) ------------------------------------------------------

#[tauri::command]
pub async fn owned_budgets(state: State<'_, AppState>) -> CmdResult<Vec<OwnedBudget>> {
    let owned = state.owned.clone();
    run(move || owned.budgets()).await
}

#[tauri::command]
pub async fn create_owned_budget(
    state: State<'_, AppState>,
    input: BudgetInput,
) -> CmdResult<OwnedBudget> {
    let owned = state.owned.clone();
    run(move || owned.create_budget(&input)).await
}

#[tauri::command]
pub async fn update_owned_budget(
    state: State<'_, AppState>,
    id: i64,
    input: BudgetInput,
) -> CmdResult<OwnedBudget> {
    let owned = state.owned.clone();
    run(move || owned.update_budget(id, &input)).await
}

#[tauri::command]
pub async fn delete_owned_budget(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    let owned = state.owned.clone();
    run(move || owned.delete_budget(id)).await
}

#[tauri::command]
pub async fn owned_budget_variance(
    state: State<'_, AppState>,
    id: i64,
) -> CmdResult<BudgetVariance> {
    let owned = state.owned.clone();
    run(move || owned.budget_variance(id)).await
}

#[tauri::command]
pub async fn create_owned_budget_item(
    state: State<'_, AppState>,
    input: BudgetItemInput,
) -> CmdResult<OwnedBudgetItem> {
    let owned = state.owned.clone();
    run(move || owned.create_budget_item(&input)).await
}

#[tauri::command]
pub async fn update_owned_budget_item(
    state: State<'_, AppState>,
    id: i64,
    input: BudgetItemInput,
) -> CmdResult<OwnedBudgetItem> {
    let owned = state.owned.clone();
    run(move || owned.update_budget_item(id, &input)).await
}

#[tauri::command]
pub async fn delete_owned_budget_item(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    let owned = state.owned.clone();
    run(move || owned.delete_budget_item(id)).await
}

// -- Investments & portfolios (Task 012) -------------------------------------

#[tauri::command]
pub async fn owned_securities(state: State<'_, AppState>) -> CmdResult<Vec<OwnedSecurity>> {
    let owned = state.owned.clone();
    run(move || owned.securities()).await
}

/// Issue #38: the manual registry vocabulary — creates a security
/// inside XMoney (`source_id` stays NULL; the ETL never touches it).
#[tauri::command]
pub async fn create_owned_security(
    state: State<'_, AppState>,
    input: SecurityInput,
) -> CmdResult<OwnedSecurity> {
    let owned = state.owned.clone();
    run(move || owned.create_security(&input)).await
}

#[tauri::command]
pub async fn owned_positions(state: State<'_, AppState>) -> CmdResult<Vec<OwnedPosition>> {
    let owned = state.owned.clone();
    run(move || owned.positions()).await
}

#[tauri::command]
pub async fn create_owned_position(
    state: State<'_, AppState>,
    input: PositionInput,
) -> CmdResult<OwnedPosition> {
    let owned = state.owned.clone();
    run(move || owned.create_position(&input)).await
}

#[tauri::command]
pub async fn update_owned_position(
    state: State<'_, AppState>,
    id: i64,
    input: PositionInput,
) -> CmdResult<OwnedPosition> {
    let owned = state.owned.clone();
    run(move || owned.update_position(id, &input)).await
}

#[tauri::command]
pub async fn delete_owned_position(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    let owned = state.owned.clone();
    run(move || owned.delete_position(id)).await
}

#[tauri::command]
pub async fn owned_portfolio(
    state: State<'_, AppState>,
    as_of: String,
) -> CmdResult<PortfolioValuation> {
    let owned = state.owned.clone();
    run(move || {
        PortfolioQuery::new(Some(as_of)).and_then(|query| owned.portfolio(&query))
    })
    .await
}

#[tauri::command]
pub async fn owned_price_observations(
    state: State<'_, AppState>,
    security: Option<i64>,
    from: Option<String>,
    to: Option<String>,
) -> CmdResult<Vec<OwnedPriceObservation>> {
    let owned = state.owned.clone();
    run(move || {
        PriceObservationQuery::new(security, from, to)
            .and_then(|query| owned.price_observations(&query))
    })
    .await
}

#[tauri::command]
pub async fn create_owned_price_observation(
    state: State<'_, AppState>,
    input: PriceObservationInput,
) -> CmdResult<OwnedPriceObservation> {
    let owned = state.owned.clone();
    run(move || owned.create_price_observation(&input)).await
}

#[tauri::command]
pub async fn delete_owned_price_observation(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    let owned = state.owned.clone();
    run(move || owned.delete_price_observation(id)).await
}

#[tauri::command]
pub async fn owned_investment_transactions(
    state: State<'_, AppState>,
    security: Option<i64>,
) -> CmdResult<Vec<OwnedInvestmentTransaction>> {
    let owned = state.owned.clone();
    run(move || owned.investment_transactions(security)).await
}

// -- Portfolio holdings (EPIC #3 / issue #6 — ADR-030) ------------------------

#[tauri::command]
pub async fn owned_holdings(state: State<'_, AppState>, as_of: String) -> CmdResult<HoldingsReport> {
    let owned = state.owned.clone();
    run(move || {
        PortfolioQuery::new(Some(as_of)).and_then(|query| owned.holdings(&query))
    })
    .await
}

#[tauri::command]
pub async fn owned_holdings_lots(
    state: State<'_, AppState>,
    security_id: i64,
    as_of: String,
) -> CmdResult<Vec<HoldingLot>> {
    let owned = state.owned.clone();
    run(move || {
        PortfolioQuery::new(Some(as_of)).and_then(|query| owned.lot_history(security_id, &query))
    })
    .await
}

// -- Portfolio history (EPIC #3 / issue #9) ----------------------------------

#[tauri::command]
pub async fn owned_portfolio_history(
    state: State<'_, AppState>,
    from: Option<String>,
    to: String,
    account: Option<i64>,
) -> CmdResult<PortfolioHistory> {
    let owned = state.owned.clone();
    run(move || {
        PortfolioHistoryQuery::new(from, Some(to), account)
            .and_then(|query| owned.portfolio_history(&query))
    })
    .await
}

// -- Market data (EPIC #3 / issue #7 — ADR-031) ------------------------------

#[tauri::command]
pub async fn owned_listings(state: State<'_, AppState>) -> CmdResult<Vec<OwnedListing>> {
    let owned = state.owned.clone();
    run(move || owned.listings()).await
}

#[tauri::command]
pub async fn create_owned_listing(
    state: State<'_, AppState>,
    input: ListingInput,
) -> CmdResult<OwnedListing> {
    let owned = state.owned.clone();
    run(move || owned.create_listing(&input)).await
}

#[tauri::command]
pub async fn update_owned_listing(
    state: State<'_, AppState>,
    id: i64,
    input: ListingInput,
) -> CmdResult<OwnedListing> {
    let owned = state.owned.clone();
    run(move || owned.update_listing(id, &input)).await
}

#[tauri::command]
pub async fn delete_owned_listing(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    let owned = state.owned.clone();
    run(move || owned.delete_listing(id)).await
}

/// The six-step refresh contract lives in the service (TTL cache,
/// per-listing rate window, in-flight dedupe, offline `unconfigured`
/// mode); `security` None refreshes every listed security.
#[tauri::command]
pub async fn refresh_quotes(
    state: State<'_, AppState>,
    security: Option<i64>,
) -> CmdResult<RefreshReport> {
    let quotes = state.quotes.clone();
    run_app(move || quotes.refresh(security)).await
}

#[tauri::command]
pub async fn quote_status(state: State<'_, AppState>) -> CmdResult<QuoteStatusReport> {
    let quotes = state.quotes.clone();
    run_app(move || quotes.status()).await
}

#[tauri::command]
pub async fn refresh_quote_history(
    state: State<'_, AppState>,
    input: QuoteHistoryInput,
) -> CmdResult<QuoteHistoryReport> {
    let quotes = state.quotes.clone();
    run_app(move || quotes.backfill_history(&input)).await
}

#[tauri::command]
pub async fn quote_fx(
    state: State<'_, AppState>,
    from: String,
    to: String,
    on: Option<String>,
) -> CmdResult<FxQuote> {
    let quotes = state.quotes.clone();
    run_app(move || quotes.fx_rate(&from, &to, on.as_deref())).await
}

// -- Backup & restore (Task 014 — ADR-025) -----------------------------------

#[tauri::command]
pub async fn backups(state: State<'_, AppState>) -> CmdResult<Vec<BackupInfo>> {
    let config = state.backup.clone();
    run(move || list_backups(&config)).await
}

#[tauri::command]
pub async fn create_backup(state: State<'_, AppState>) -> CmdResult<BackupInfo> {
    let owned = state.owned.clone();
    let config = state.backup.clone();
    run(move || run_create_backup(&owned, &config)).await
}

#[tauri::command]
pub async fn restore_backup(state: State<'_, AppState>, name: String) -> CmdResult<BackupInfo> {
    let owned = state.owned.clone();
    let config = state.backup.clone();
    run(move || run_restore_backup(&owned, &config, &name)).await
}

// -- Money import (issue #1 — ADR-028) ---------------------------------------

/// The desktop upload: the frontend sends the `.mny` bytes as base64
/// (the multipart form is a web concern); the staging pipeline is the
/// very same [`preview_upload`] the REST handler runs. The password
/// rides alongside and never reaches disk.
#[tauri::command]
pub async fn import_preview(
    state: State<'_, AppState>,
    filename: Option<String>,
    data: String,
    password: Option<String>,
) -> CmdResult<ImportPreview> {
    let bytes = decode_upload(&data)?;
    let config = state.import.clone();
    let jobs = state.jobs.clone();
    let owned = state.owned.clone();
    run(move || preview_upload(&config, &jobs, &owned, filename, bytes, password)).await
}

#[tauri::command]
pub async fn import_job(state: State<'_, AppState>, id: String) -> CmdResult<JobView> {
    let jobs = state.jobs.clone();
    run(move || job_view(&jobs, &id)).await
}

#[tauri::command]
pub async fn confirm_import(state: State<'_, AppState>, id: String) -> CmdResult<ConfirmOutput> {
    let config = state.import.clone();
    let jobs = state.jobs.clone();
    let owned = state.owned.clone();
    let source = state.source.clone();
    run(move || run_confirm_import(&config, &jobs, &owned, &source, &id)).await
}

#[tauri::command]
pub async fn cancel_import(state: State<'_, AppState>, id: String) -> CmdResult<JobView> {
    let config = state.import.clone();
    let jobs = state.jobs.clone();
    run(move || {
        cancel_job(&config, &jobs, &id)?;
        job_view(&jobs, &id)
    })
    .await
}

#[tauri::command]
pub async fn import_lineages(state: State<'_, AppState>) -> CmdResult<Vec<ImportLineage>> {
    let owned = state.owned.clone();
    run(move || list_lineages(&owned)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_order_mirrors_the_http_handler() {
        assert_eq!(parse_order(None), Ok(false));
        assert_eq!(parse_order(Some("asc")), Ok(false));
        assert_eq!(parse_order(Some("ASC")), Ok(false));
        assert_eq!(parse_order(Some("desc")), Ok(true));
        assert_eq!(parse_order(Some("Desc")), Ok(true));
        let err = parse_order(Some("sideways")).unwrap_err();
        assert_eq!(err.code, "invalid_parameter");
        assert!(err.message.contains("sideways"));
    }

    #[test]
    fn decode_upload_roundtrips_bytes() {
        let bytes = decode_upload("bW55IQ==").unwrap();
        assert_eq!(bytes, b"mny!");
        // The empty upload decodes to empty (the host rejects it
        // later with `corrupt_file`, never here).
        assert_eq!(decode_upload("").unwrap(), Vec::<u8>::new());
        let err = decode_upload("!!!").unwrap_err();
        assert_eq!(err.code, "invalid_parameter");
    }

    #[test]
    fn the_error_codes_the_frontend_maps_are_preserved() {
        // `isSourceMissing` needs the 409-shaped code from the core
        // error; the mapping is `ApiError::from_core` (code passthrough).
        let api = ApiError::from_core(xmoney_core::Error::SourceMissing("import first".into()));
        assert_eq!(api.code, "source_missing");
        let api = ApiError::from_core(xmoney_core::Error::NotFound("nope".into()));
        assert_eq!(api.code, "not_found");
    }
}