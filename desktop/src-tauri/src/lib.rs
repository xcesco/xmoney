//! XMoney desktop host (issue #2, item 3): the Tauri 2 application.
//!
//! The same Angular frontend and the same Rust services as the web
//! edition — only the transport changes (IPC commands instead of Axum
//! HTTP). The host owns:
//!
//! - the [`setup::bootstrap`] lifecycle (per-user app-local data,
//!   never the install folder — item 4 of the issue),
//! - the managed [`AppState`] (one instance, shared by every command),
//! - the typed command surface ([`commands`]) — no generic
//!   SQL/shell/filesystem bridge leaks to the webview.

pub mod commands;
pub mod setup;

// `App::path()` / `App::manage()` come from this trait (tauri 2).
use tauri::Manager as _;

/// Builds, wires and runs the desktop application. Called by `main`.
///
/// The setup closure's error type accepts any
/// `std::error::Error + Send + Sync`, so its `?` converts both the
/// path-manager errors and the [`anyhow::Error`]s from bootstrap into
/// a failing start with the message kept intact.
///
/// The handler list is the whole command surface: one entry per
/// frontend API method — exactly the 105 `invoke()` names in
/// `core/tauri-api.service.ts`.
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let app_data = app.path().app_data_dir()?;
            let state = setup::bootstrap(&app_data)?;
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Health & database explorer (source-bound).
            commands::health,
            commands::database_info,
            commands::schema,
            commands::tables,
            commands::table_schema,
            commands::table_records,
            commands::relationships,
            // Domain endpoints (source-bound).
            commands::domain_accounts,
            commands::domain_transactions,
            commands::domain_transfers,
            commands::domain_categories,
            commands::domain_payees,
            commands::domain_currencies,
            commands::domain_securities,
            commands::domain_budgets,
            // Owned database: accounts & currencies.
            commands::owned_accounts,
            commands::create_owned_account,
            commands::update_owned_account,
            commands::close_owned_account,
            commands::reopen_owned_account,
            commands::owned_currencies,
            commands::create_currency,
            commands::create_transaction,
            commands::update_transaction,
            // Owned database: register, categories, payees, splits.
            commands::owned_transactions,
            commands::set_transaction_status,
            commands::owned_categories,
            commands::create_owned_category,
            commands::update_owned_category,
            commands::delete_owned_category,
            // Category groups (issue #28).
            commands::owned_groups,
            commands::create_owned_group,
            commands::update_owned_group,
            commands::delete_owned_group,
            // Classifications (issue #30).
            commands::owned_classifications,
            commands::create_owned_classification,
            commands::update_owned_classification,
            commands::delete_owned_classification,
            commands::owned_classification_items,
            commands::create_owned_classification_item,
            commands::update_owned_classification_item,
            commands::delete_owned_classification_item,
            commands::owned_payees,
            commands::create_owned_payee,
            commands::update_owned_payee,
            commands::delete_owned_payee,
            commands::owned_sic_mappings,
            commands::transaction_splits,
            commands::add_split,
            commands::remove_split,
            // Reports & schedule.
            commands::owned_annual_reports,
            commands::owned_report_activity,
            commands::owned_report_balances,
            commands::owned_report_net_worth,
            commands::owned_report_net_worth_history,
            commands::owned_report_account_balances,
            commands::owned_report_account_history,
            commands::owned_recurrences,
            commands::create_owned_recurrence,
            commands::update_owned_recurrence,
            commands::pause_owned_recurrence,
            commands::resume_owned_recurrence,
            commands::delete_owned_recurrence,
            commands::owned_occurrences,
            commands::update_owned_occurrence,
            commands::record_owned_occurrence,
            commands::owned_projection,
            // Budgets.
            commands::owned_budgets,
            commands::create_owned_budget,
            commands::update_owned_budget,
            commands::delete_owned_budget,
            commands::owned_budget_variance,
            commands::create_owned_budget_item,
            commands::update_owned_budget_item,
            commands::delete_owned_budget_item,
            // Investments & portfolios.
            commands::owned_securities,
            commands::create_owned_security,
            commands::owned_positions,
            commands::create_owned_position,
            commands::update_owned_position,
            commands::delete_owned_position,
            commands::owned_portfolio,
            commands::owned_price_observations,
            commands::create_owned_price_observation,
            commands::delete_owned_price_observation,
            commands::owned_investment_transactions,
            // Portfolio holdings (issue #6).
            commands::owned_holdings,
            commands::owned_holdings_lots,
            // Portfolio history (issue #9).
            commands::owned_portfolio_history,
            // Market data (EPIC #3 / issue #7).
            commands::owned_listings,
            commands::create_owned_listing,
            commands::update_owned_listing,
            commands::delete_owned_listing,
            commands::refresh_quotes,
            commands::quote_status,
            commands::refresh_quote_history,
            commands::quote_fx,
            // Backup & restore.
            commands::backups,
            commands::create_backup,
            commands::restore_backup,
            // Money import.
            commands::import_preview,
            commands::import_job,
            commands::confirm_import,
            commands::cancel_import,
            commands::import_lineages,
        ])
        .run(tauri::generate_context!())
        .expect("xmoney desktop failed to start");
}