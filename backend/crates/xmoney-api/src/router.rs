//! Router assembly: `/api/v1/*` + Swagger UI.

use axum::extract::DefaultBodyLimit;
use axum::response::Redirect;
use axum::routing::{delete, get, patch, post};
use axum::middleware;
use axum::Router;
use utoipa::OpenApi;
use utoipa_swagger_ui::SwaggerUi;

use crate::auth::require_auth;
use crate::handlers;
use crate::openapi::ApiDoc;
use crate::state::AppState;

/// Builds the full application router.
///
/// When `state.auth` is `Some` (a password is configured — Task 013)
/// the whole `/api/v1` nest is wrapped by [`require_auth`]; the
/// middleware itself keeps `/health` and `/auth/*` open.
pub fn build_router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(handlers::health))
        // Authentication (Task 013): status probe + password login.
        .route("/auth/status", get(handlers::auth_status))
        .route("/auth/login", post(handlers::auth_login))
        .route("/database/info", get(handlers::database_info))
        .route("/database/schema", get(handlers::database_schema))
        .route("/database/tables", get(handlers::database_tables))
        .route("/database/relationships", get(handlers::database_relationships))
        .route(
            "/database/tables/{table}/schema",
            get(handlers::table_schema),
        )
        .route(
            "/database/tables/{table}/records",
            get(handlers::table_records),
        )
        // Domain endpoints (Task 002): typed Money entities.
        .route("/domain/accounts", get(handlers::domain_accounts))
        .route("/domain/transactions", get(handlers::domain_transactions))
        .route("/domain/transfers", get(handlers::domain_transfers))
        .route("/domain/categories", get(handlers::domain_categories))
        .route("/domain/payees", get(handlers::domain_payees))
        .route("/domain/currencies", get(handlers::domain_currencies))
        .route("/domain/securities", get(handlers::domain_securities))
        .route("/domain/budgets", get(handlers::domain_budgets))
        // Owned database (Task 003): schema/migration/row-count snapshot.
        .route("/owned/info", get(handlers::owned_info))
        // ETL (Task 004): one-way source → owned migration + reconciliation.
        .route("/owned/etl", post(handlers::owned_etl))
        // Account management (Task 006): computed balances, create/edit,
        // non-destructive close/reopen.
        .route("/owned/accounts", get(handlers::owned_accounts))
        .route("/owned/accounts", post(handlers::owned_account_create))
        // Currencies (issue #1, empty first run): the currency setup
        // works with no source at all.
        .route("/owned/currencies", get(handlers::owned_currencies))
        .route("/owned/currencies", post(handlers::owned_currency_create))
        .route(
            "/owned/accounts/{id}",
            patch(handlers::owned_account_update),
        )
        .route(
            "/owned/accounts/{id}/close",
            post(handlers::owned_account_close),
        )
        .route(
            "/owned/accounts/{id}/reopen",
            post(handlers::owned_account_reopen),
        )
        // Transaction register (Task 007): filtered/paged owned ledger,
        // clearing status, splits and the filter dropdowns.
        .route("/owned/transactions", get(handlers::owned_transactions))
        // Manual entry (issue #1): create/edit transactions.
        .route("/owned/transactions", post(handlers::owned_transaction_create))
        .route(
            "/owned/transactions/{id}",
            patch(handlers::owned_transaction_update),
        )
        .route(
            "/owned/transactions/{id}/status",
            patch(handlers::owned_transaction_status),
        )
        .route(
            "/owned/transactions/{id}/splits",
            get(handlers::owned_transaction_splits),
        )
        .route(
            "/owned/transactions/{id}/splits",
            post(handlers::owned_split_create),
        )
        .route("/owned/splits/{id}", delete(handlers::owned_split_remove))
        // Categories & payees (Task 008): hierarchy write path, payee
        // management and the read-only SIC mappings.
        .route("/owned/categories", get(handlers::owned_categories))
        .route("/owned/categories", post(handlers::owned_category_create))
        .route(
            "/owned/categories/{id}",
            patch(handlers::owned_category_update),
        )
        .route("/owned/categories/{id}", delete(handlers::owned_category_remove))
        // Category groups (issue #28): management + assignment.
        .route("/owned/groups", get(handlers::owned_groups))
        .route("/owned/groups", post(handlers::owned_group_create))
        .route("/owned/groups/{id}", patch(handlers::owned_group_update))
        .route("/owned/groups/{id}", delete(handlers::owned_group_remove))
        // Classifications (issue #30): the two Money classification
        // dimensions and their item vocabularies (write path + the
        // ledger's two assignment filters).
        .route("/owned/classifications", get(handlers::owned_classifications))
        .route(
            "/owned/classifications",
            post(handlers::owned_classification_create),
        )
        .route(
            "/owned/classifications/{id}",
            patch(handlers::owned_classification_update),
        )
        .route(
            "/owned/classifications/{id}",
            delete(handlers::owned_classification_remove),
        )
        .route(
            "/owned/classification-items",
            get(handlers::owned_classification_items),
        )
        .route(
            "/owned/classification-items",
            post(handlers::owned_classification_item_create),
        )
        .route(
            "/owned/classification-items/{id}",
            patch(handlers::owned_classification_item_update),
        )
        .route(
            "/owned/classification-items/{id}",
            delete(handlers::owned_classification_item_remove),
        )
        .route("/owned/payees", get(handlers::owned_payees))
        .route("/owned/payees", post(handlers::owned_payee_create))
        .route("/owned/payees/{id}", patch(handlers::owned_payee_update))
        .route("/owned/payees/{id}", delete(handlers::owned_payee_remove))
        .route("/owned/sic-mappings", get(handlers::owned_sic_mappings))
        // Reports (Task 009): per-year income/expense/net aggregates.
        .route("/owned/reports/annual", get(handlers::owned_annual_reports))
        // Reports (issue #19): the flow report (period activity,
        // grouped + filtered + optionally base-converted) and the
        // position report (per-account balances at an as-of date).
        .route("/owned/reports/activity", get(handlers::owned_report_activity))
        .route("/owned/reports/balances", get(handlers::owned_report_balances))
        // Reports (issue #20): the net-worth snapshot (per-account
        // cash + T02 holdings valuation at an as-of date) and its
        // month-end history series.
        .route(
            "/owned/reports/net-worth",
            get(handlers::owned_report_net_worth),
        )
        .route(
            "/owned/reports/net-worth/history",
            get(handlers::owned_report_net_worth_history),
        )
        // Reports (issue #21): the grouped account balances and the
        // per-account month-end history (the net-worth cores, no
        // second engine).
        .route(
            "/owned/reports/account-balances",
            get(handlers::owned_report_account_balances),
        )
        .route(
            "/owned/reports/account-history",
            get(handlers::owned_report_account_history),
        )
        // Recurrences & schedule (Task 010): rules, occurrences
        // (record/skip/move), pause/resume and the cash-flow projection.
        .route("/owned/recurrences", get(handlers::owned_recurrences))
        .route("/owned/recurrences", post(handlers::owned_recurrence_create))
        .route(
            "/owned/recurrences/{id}",
            patch(handlers::owned_recurrence_update),
        )
        .route(
            "/owned/recurrences/{id}/pause",
            post(handlers::owned_recurrence_pause),
        )
        .route(
            "/owned/recurrences/{id}/resume",
            post(handlers::owned_recurrence_resume),
        )
        .route(
            "/owned/recurrences/{id}",
            delete(handlers::owned_recurrence_remove),
        )
        .route("/owned/occurrences", get(handlers::owned_occurrences))
        .route(
            "/owned/occurrences/{id}",
            patch(handlers::owned_occurrence_update),
        )
        .route(
            "/owned/occurrences/{id}/record",
            post(handlers::owned_occurrence_record),
        )
        .route("/owned/projection", get(handlers::owned_projection))
        // Budgets (Task 011): plan-vs-actual budgets — nested read
        // model, budget/line write path and the variance report.
        .route("/owned/budgets", get(handlers::owned_budgets))
        .route("/owned/budgets", post(handlers::owned_budget_create))
        .route(
            "/owned/budgets/{id}",
            patch(handlers::owned_budget_update),
        )
        .route("/owned/budgets/{id}", delete(handlers::owned_budget_remove))
        .route(
            "/owned/budgets/{id}/variance",
            get(handlers::owned_budget_variance),
        )
        .route("/owned/budget-items", post(handlers::owned_budget_item_create))
        .route(
            "/owned/budget-items/{id}",
            patch(handlers::owned_budget_item_update),
        )
        .route(
            "/owned/budget-items/{id}",
            delete(handlers::owned_budget_item_remove),
        )
        // Investments & portfolios (Task 012): the securities registry,
        // the position write path, the as-of portfolio valuation, the
        // manual price observations and the investment-transaction
        // expansion.
        .route("/owned/securities", get(handlers::owned_securities))
        // Issue #38: the manual registry vocabulary (clean-ledger
        // first-security creation; works with no source at all).
        .route("/owned/securities", post(handlers::owned_security_create))
        .route("/owned/positions", get(handlers::owned_positions))
        .route("/owned/positions", post(handlers::owned_position_create))
        .route(
            "/owned/positions/{id}",
            patch(handlers::owned_position_update),
        )
        .route("/owned/positions/{id}", delete(handlers::owned_position_remove))
        .route("/owned/portfolio", get(handlers::owned_portfolio))
        // Portfolio history (EPIC #3 / issue #9): the holdings
        // replayed at every grid date of a range.
        .route(
            "/owned/portfolio/history",
            get(handlers::owned_portfolio_history),
        )
        .route(
            "/owned/price-observations",
            get(handlers::owned_price_observations),
        )
        .route(
            "/owned/price-observations",
            post(handlers::owned_price_observation_create),
        )
        .route(
            "/owned/price-observations/{id}",
            delete(handlers::owned_price_observation_remove),
        )
        .route(
            "/owned/investment-transactions",
            get(handlers::owned_investment_transactions),
        )
        // Portfolio holdings (EPIC #3 / issue #6): the FIFO lot replay
        // over the transaction ledger, the per-security consolidation
        // and the lot history.
        .route("/owned/holdings", get(handlers::owned_holdings))
        .route(
            "/owned/holdings/{security_id}/lots",
            get(handlers::owned_holdings_lots),
        )
        // Market data (EPIC #3 / issue #7, ADR-031): the provider
        // listings CRUD and the quote refresh service (refresh,
        // freshness status, history backfill, FX).
        .route("/owned/listings", get(handlers::owned_listings))
        .route("/owned/listings", post(handlers::owned_listing_create))
        .route(
            "/owned/listings/{id}",
            patch(handlers::owned_listing_update),
        )
        .route("/owned/listings/{id}", delete(handlers::owned_listing_remove))
        .route("/owned/quotes/refresh", post(handlers::refresh_quotes))
        .route("/owned/quotes/status", get(handlers::quote_status))
        .route("/owned/quotes/history", post(handlers::refresh_quote_history))
        .route("/owned/quotes/fx", get(handlers::quote_fx))
        // Backup & restore (Task 014): timestamped snapshots of the
        // owned database in the backup directory, with retention.
        .route("/owned/backups", get(handlers::owned_backups))
        .route("/owned/backups", post(handlers::owned_backup_create))
        .route(
            "/owned/backups/{name}/restore",
            post(handlers::owned_backup_restore),
        )
        // Money import (issue #1): upload → preview → confirm, with the
        // job lifecycle (status/cancel) over the private staging
        // directory and the lineage history.
        .route("/owned/import", post(handlers::owned_import_preview))
        .route("/owned/imports", get(handlers::owned_imports))
        .route(
            "/owned/import/{job_id}",
            get(handlers::owned_import_job),
        )
        .route(
            "/owned/import/{job_id}/confirm",
            post(handlers::owned_import_confirm),
        )
        .route(
            "/owned/import/{job_id}/cancel",
            post(handlers::owned_import_cancel),
        );
    // NOTE: `/openapi.json` is served by the SwaggerUi merge below, so it
    // is not registered here (duplicate method routes panic at build
    // time); the conditional auth gate is applied below, after every
    // route.
    let api = if state.auth.is_some() {
        api.layer(middleware::from_fn_with_state(state.clone(), require_auth))
    } else {
        api
    };
    // Issue #1: the default 2 MB body limit would reject a real `.mny`
    // upload (the reference file is 15 MB) — the import's byte budget
    // (plus multipart overhead) is the limit for the whole nest; every
    // other endpoint's bodies are far below it.
    let api =
        api.layer(DefaultBodyLimit::max(state.import.max_upload_bytes.saturating_add(4096)));
    let api = api.with_state(state);

    Router::new()
        .nest("/api/v1", api)
        .route("/", get(|| async { Redirect::to("/swagger-ui/") }))
        .merge(SwaggerUi::new("/swagger-ui").url("/api/v1/openapi.json", ApiDoc::openapi()))
}