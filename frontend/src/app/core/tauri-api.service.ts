/**
 * The desktop transport (issue #2 — Strategy B).
 *
 * `TauriApiService` extends the REST `ApiService` and overrides every
 * method with a Tauri `invoke` call: the same typed surface, the same
 * DTOs (`models.ts` mirrors the Rust domain by hand), zero duplicated
 * component logic. The web build never touches this file — the
 * `desktop` configuration's `__XMY_DESKTOP__` define selects it in
 * `app.config.ts`.
 *
 * Two conventions keep the parity honest:
 *
 * - **Error wrapping**: the Rust host rejects invokes with the
 *   transport-neutral `ApiError` (`{code, message}` — `xmoney-
 *   application`); `wrapError` rebuilds an `HttpErrorResponse` whose
 *   envelope and status mirror the HTTP adapter's exactly, so
 *   `isSourceMissing(err)` and every page's error branch work
 *   unchanged on both transports.
 * - **Args**: Tauri converts camelCase JS keys to snake_case Rust
 *   params; optional filters are simply omitted (Rust `Option`s).
 */
import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import {
  catchError,
  defer,
  from,
  Observable,
  switchMap,
  throwError,
} from 'rxjs';

import { ApiService } from './api.service';
import {
  Account,
  AccountInput,
  AnnualReport,
  BackupInfo,
  Budget,
  BudgetInput,
  BudgetItemInput,
  BudgetVariance,
  CashFlowProjection,
  Category,
  CategoryInput,
  ClassificationInput,
  ClassificationItemInput,
  Currency,
  CurrencyInput,
  DatabaseInfo,
  GroupInput,
  HealthResponse,
  HoldingLot,
  HoldingsReport,
  PortfolioHistory,
  ImportConfirmOutput,
  ImportJobView,
  ImportLineage,
  ImportPreview,
  OccurrenceInput,
  OccurrenceParams,
  OwnedAccount,
  OwnedBudget,
  OwnedBudgetItem,
  OwnedCategory,
  OwnedClassification,
  OwnedClassificationItem,
  OwnedCurrency,
  OwnedGroup,
  OwnedInvestmentTransaction,
  OwnedOccurrence,
  OwnedPayee,
  OwnedPosition,
  OwnedPriceObservation,
  OwnedRecurrence,
  OwnedSecurity,
  OwnedTransaction,
  OwnedTransactionPage,
  OwnedTransactionParams,
  Payee,
  PayeeInput,
  PortfolioValuation,
  PositionInput,
  PriceObservationInput,
  RecordPage,
  RecordsParams,
  RecurrenceInput,
  Relationship,
  SchemaDump,
  Security,
  SecurityInput,
  SicMapping,
  SplitInput,
  TableSchema,
  TableSummary,
  TransactionInput,
  TransactionPage,
  TransactionParams,
  TransactionSplit,
  TransactionStatus,
  TransferPage,
  TransferParams,
  FxQuote,
  ListingInput,
  OwnedListing,
  QuoteHistoryInput,
  QuoteHistoryReport,
  QuoteStatusReport,
  RefreshReport,
  ReportAccountBalances,
  ReportAccountBalancesParams,
  ReportAccountHistory,
  ReportAccountHistoryParams,
  ReportActivity,
  ReportActivityParams,
  ReportBalances,
  ReportBalancesParams,
  ReportNetWorth,
  ReportNetWorthHistory,
  ReportNetWorthHistoryParams,
  ReportNetWorthParams,
} from './models';

/**
 * The Rust `ApiError` codes and their HTTP equivalents — a mirror of
 * `ErrorResponse::status` in `xmoney-api/src/errors.rs`. Keep the two
 * in sync (the parity spec pins the codes this file relies on).
 */
const CODE_STATUS: Readonly<Record<string, number | undefined>> = {
  database_not_found: 503,
  table_not_found: 404,
  not_found: 404,
  in_use: 409,
  invalid_parameter: 400,
  unauthenticated: 401,
  auth_disabled: 409,
  source_missing: 409,
  wrong_password: 422,
  corrupt_file: 422,
  unsupported_format: 422,
  upload_too_large: 413,
  import_timeout: 504,
  // Issue #7 / ADR-031: the provider verdicts (same map as
  // `ErrorResponse::status` in `xmoney-api/src/errors.rs`).
  market_data_not_found: 404,
  market_data_rate_limited: 429,
  market_data_timeout: 504,
  market_data_unavailable: 502,
  market_data_bad_response: 502,
  market_data_unsupported: 422,
};

/** Rebuilds the REST-shaped failure from a rejected invoke. */
function wrapError(error: unknown): HttpErrorResponse {
  const shaped =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown; message?: unknown })
      : undefined;
  const code = shaped && 'code' in shaped ? String(shaped.code) : 'invoke_failed';
  const message =
    shaped && 'message' in shaped ? String(shaped.message) : String(error);
  return new HttpErrorResponse({
    status: CODE_STATUS[code] ?? 500,
    statusText: message,
    // The envelope shape `isSourceMissing` reads: `err.error.error.code`.
    error: { error: { code, message } },
  });
}

/** Keeps only the keys the caller actually set (Rust `Option`s). */
function pick(params: object, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const source = params as Record<string, unknown>;
  for (const key of keys) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

/** `File` → base64 (the IPC carries bytes as a string). */
function fileToBase64(file: File): Promise<string> {
  return file.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  });
}

/**
 * The seam over Tauri's `invoke`: one method, swappable in specs.
 * The real implementation is the tree-shaken `@tauri-apps/api/core`
 * invoke (no global-Tauri bundle needed).
 */
@Injectable({ providedIn: 'root' })
export class TauriIpc {
  call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    return invoke<T>(command, args);
  }
}

/**
 * Desktop replacement for [[ApiService]]: every REST operation becomes
 * an IPC command. Method names, signatures and return DTOs are
 * identical to the REST client — the prototype-parity spec enforces it.
 */
@Injectable({ providedIn: 'root' })
export class TauriApiService extends ApiService {
  private readonly ipc = inject(TauriIpc);

  private call<T>(command: string, args: Record<string, unknown> = {}): Observable<T> {
    return defer(() => from(this.ipc.call<T>(command, args))).pipe(
      catchError((error: unknown) => throwError(() => wrapError(error))),
    );
  }

  override health(): Observable<HealthResponse> {
    return this.call<HealthResponse>('health');
  }

  override databaseInfo(): Observable<DatabaseInfo> {
    return this.call<DatabaseInfo>('database_info');
  }

  override schema(): Observable<SchemaDump> {
    return this.call<SchemaDump>('schema');
  }

  override tables(): Observable<TableSummary[]> {
    return this.call<TableSummary[]>('tables');
  }

  override tableSchema(table: string): Observable<TableSchema> {
    return this.call<TableSchema>('table_schema', { table });
  }

  override tableRecords(table: string, params: RecordsParams = {}): Observable<RecordPage> {
    return this.call<RecordPage>('table_records', {
      table,
      ...pick(params, ['limit', 'offset', 'orderBy', 'order']),
    });
  }

  override relationships(): Observable<Relationship[]> {
    return this.call<Relationship[]>('relationships');
  }

  // -- Domain endpoints (Task 002) ------------------------------------------

  override accounts(): Observable<Account[]> {
    return this.call<Account[]>('domain_accounts');
  }

  override transactions(params: TransactionParams = {}): Observable<TransactionPage> {
    return this.call<TransactionPage>(
      'domain_transactions',
      pick(params, ['account', 'category', 'payee', 'from', 'to', 'limit', 'offset']),
    );
  }

  override transfers(params: TransferParams = {}): Observable<TransferPage> {
    return this.call<TransferPage>('domain_transfers', pick(params, ['limit', 'offset']));
  }

  override categories(): Observable<Category[]> {
    return this.call<Category[]>('domain_categories');
  }

  override payees(): Observable<Payee[]> {
    return this.call<Payee[]>('domain_payees');
  }

  override currencies(): Observable<Currency[]> {
    return this.call<Currency[]>('domain_currencies');
  }

  override securities(): Observable<Security[]> {
    return this.call<Security[]>('domain_securities');
  }

  override budgets(): Observable<Budget[]> {
    return this.call<Budget[]>('domain_budgets');
  }

  // -- Owned database (Tasks 003/006) ---------------------------------------

  override ownedAccounts(): Observable<OwnedAccount[]> {
    return this.call<OwnedAccount[]>('owned_accounts');
  }

  override createOwnedAccount(input: AccountInput): Observable<OwnedAccount> {
    return this.call<OwnedAccount>('create_owned_account', { input });
  }

  override updateOwnedAccount(id: number, input: AccountInput): Observable<OwnedAccount> {
    return this.call<OwnedAccount>('update_owned_account', { id, input });
  }

  override closeOwnedAccount(id: number): Observable<OwnedAccount> {
    return this.call<OwnedAccount>('close_owned_account', { id });
  }

  override reopenOwnedAccount(id: number): Observable<OwnedAccount> {
    return this.call<OwnedAccount>('reopen_owned_account', { id });
  }

  // -- Currencies & manual entry (issue #1, empty first run) -----------------

  override ownedCurrencies(): Observable<OwnedCurrency[]> {
    return this.call<OwnedCurrency[]>('owned_currencies');
  }

  override createCurrency(input: CurrencyInput): Observable<OwnedCurrency> {
    return this.call<OwnedCurrency>('create_currency', { input });
  }

  override createTransaction(input: TransactionInput): Observable<OwnedTransaction> {
    return this.call<OwnedTransaction>('create_transaction', { input });
  }

  override updateTransaction(id: number, input: TransactionInput): Observable<OwnedTransaction> {
    return this.call<OwnedTransaction>('update_transaction', { id, input });
  }

  // -- Transaction register (Task 007) ---------------------------------------

  override ownedTransactions(params: OwnedTransactionParams = {}): Observable<OwnedTransactionPage> {
    return this.call<OwnedTransactionPage>(
      'owned_transactions',
      pick(params, [
        'account',
        'category',
        'subtree',
        'payee',
        'classification1',
        'classification2',
        'status',
        'q',
        'from',
        'to',
        'limit',
        'offset',
      ]),
    );
  }

  override setTransactionStatus(id: number, status: TransactionStatus): Observable<OwnedTransaction> {
    return this.call<OwnedTransaction>('set_transaction_status', { id, status });
  }

  override ownedCategories(): Observable<OwnedCategory[]> {
    return this.call<OwnedCategory[]>('owned_categories');
  }

  override createOwnedCategory(input: CategoryInput): Observable<OwnedCategory> {
    return this.call<OwnedCategory>('create_owned_category', { input });
  }

  override updateOwnedCategory(id: number, input: CategoryInput): Observable<OwnedCategory> {
    return this.call<OwnedCategory>('update_owned_category', { id, input });
  }

  override deleteOwnedCategory(id: number): Observable<void> {
    return this.call<void>('delete_owned_category', { id });
  }

  override ownedGroups(): Observable<OwnedGroup[]> {
    return this.call<OwnedGroup[]>('owned_groups');
  }

  override createOwnedGroup(input: GroupInput): Observable<OwnedGroup> {
    return this.call<OwnedGroup>('create_owned_group', { input });
  }

  override updateOwnedGroup(id: number, input: GroupInput): Observable<OwnedGroup> {
    return this.call<OwnedGroup>('update_owned_group', { id, input });
  }

  override deleteOwnedGroup(id: number): Observable<void> {
    return this.call<void>('delete_owned_group', { id });
  }

  override ownedClassifications(): Observable<OwnedClassification[]> {
    return this.call<OwnedClassification[]>('owned_classifications');
  }

  override createOwnedClassification(input: ClassificationInput): Observable<OwnedClassification> {
    return this.call<OwnedClassification>('create_owned_classification', { input });
  }

  override updateOwnedClassification(
    id: number,
    input: ClassificationInput,
  ): Observable<OwnedClassification> {
    return this.call<OwnedClassification>('update_owned_classification', { id, input });
  }

  override deleteOwnedClassification(id: number): Observable<void> {
    return this.call<void>('delete_owned_classification', { id });
  }

  override ownedClassificationItems(): Observable<OwnedClassificationItem[]> {
    return this.call<OwnedClassificationItem[]>('owned_classification_items');
  }

  override createOwnedClassificationItem(
    input: ClassificationItemInput,
  ): Observable<OwnedClassificationItem> {
    return this.call<OwnedClassificationItem>('create_owned_classification_item', { input });
  }

  override updateOwnedClassificationItem(
    id: number,
    input: ClassificationItemInput,
  ): Observable<OwnedClassificationItem> {
    return this.call<OwnedClassificationItem>('update_owned_classification_item', { id, input });
  }

  override deleteOwnedClassificationItem(id: number): Observable<void> {
    return this.call<void>('delete_owned_classification_item', { id });
  }

  override ownedPayees(): Observable<OwnedPayee[]> {
    return this.call<OwnedPayee[]>('owned_payees');
  }

  override createOwnedPayee(input: PayeeInput): Observable<OwnedPayee> {
    return this.call<OwnedPayee>('create_owned_payee', { input });
  }

  override updateOwnedPayee(id: number, input: PayeeInput): Observable<OwnedPayee> {
    return this.call<OwnedPayee>('update_owned_payee', { id, input });
  }

  override deleteOwnedPayee(id: number): Observable<void> {
    return this.call<void>('delete_owned_payee', { id });
  }

  override ownedSicMappings(): Observable<SicMapping[]> {
    return this.call<SicMapping[]>('owned_sic_mappings');
  }

  override transactionSplits(id: number): Observable<TransactionSplit[]> {
    return this.call<TransactionSplit[]>('transaction_splits', { id });
  }

  override addSplit(id: number, input: SplitInput): Observable<TransactionSplit> {
    return this.call<TransactionSplit>('add_split', { id, input });
  }

  override removeSplit(id: number): Observable<void> {
    return this.call<void>('remove_split', { id });
  }

  // -- Reports (Task 009) --------------------------------------------------

  override ownedAnnualReports(): Observable<AnnualReport[]> {
    return this.call<AnnualReport[]>('owned_annual_reports');
  }

  override ownedReportActivity(params: ReportActivityParams = {}): Observable<ReportActivity> {
    return this.call<ReportActivity>(
      'owned_report_activity',
      pick(params, [
        'from',
        'to',
        'groupBy',
        'account',
        'category',
        'payee',
        'group',
        'classification1',
        'classification2',
        'includeTransfers',
        'includeInvestments',
        'baseCurrency',
      ]),
    );
  }

  override ownedReportBalances(params: ReportBalancesParams): Observable<ReportBalances> {
    return this.call<ReportBalances>(
      'owned_report_balances',
      pick(params, ['asOf', 'baseCurrency']),
    );
  }

  override ownedReportNetWorth(params: ReportNetWorthParams): Observable<ReportNetWorth> {
    return this.call<ReportNetWorth>(
      'owned_report_net_worth',
      pick(params, ['asOf', 'baseCurrency']),
    );
  }

  override ownedReportNetWorthHistory(
    params: ReportNetWorthHistoryParams,
  ): Observable<ReportNetWorthHistory> {
    return this.call<ReportNetWorthHistory>(
      'owned_report_net_worth_history',
      pick(params, ['from', 'to', 'baseCurrency']),
    );
  }

  override ownedReportAccountBalances(
    params: ReportAccountBalancesParams,
  ): Observable<ReportAccountBalances> {
    return this.call<ReportAccountBalances>(
      'owned_report_account_balances',
      pick(params, ['asOf', 'baseCurrency']),
    );
  }

  override ownedReportAccountHistory(
    params: ReportAccountHistoryParams,
  ): Observable<ReportAccountHistory> {
    return this.call<ReportAccountHistory>(
      'owned_report_account_history',
      pick(params, ['accounts', 'from', 'to', 'baseCurrency']),
    );
  }

  // -- Schedule (Task 010) --------------------------------------------------

  override ownedRecurrences(): Observable<OwnedRecurrence[]> {
    return this.call<OwnedRecurrence[]>('owned_recurrences');
  }

  override createOwnedRecurrence(input: RecurrenceInput): Observable<OwnedRecurrence> {
    return this.call<OwnedRecurrence>('create_owned_recurrence', { input });
  }

  override updateOwnedRecurrence(id: number, input: RecurrenceInput): Observable<OwnedRecurrence> {
    return this.call<OwnedRecurrence>('update_owned_recurrence', { id, input });
  }

  override pauseOwnedRecurrence(id: number): Observable<OwnedRecurrence> {
    return this.call<OwnedRecurrence>('pause_owned_recurrence', { id });
  }

  override resumeOwnedRecurrence(id: number): Observable<OwnedRecurrence> {
    return this.call<OwnedRecurrence>('resume_owned_recurrence', { id });
  }

  override deleteOwnedRecurrence(id: number): Observable<void> {
    return this.call<void>('delete_owned_recurrence', { id });
  }

  override ownedOccurrences(params: OccurrenceParams = {}): Observable<OwnedOccurrence[]> {
    return this.call<OwnedOccurrence[]>(
      'owned_occurrences',
      pick(params, ['account', 'from', 'to']),
    );
  }

  override updateOwnedOccurrence(id: number, input: OccurrenceInput): Observable<OwnedOccurrence> {
    return this.call<OwnedOccurrence>('update_owned_occurrence', { id, input });
  }

  override recordOwnedOccurrence(id: number): Observable<OwnedTransaction> {
    return this.call<OwnedTransaction>('record_owned_occurrence', { id });
  }

  override ownedProjection(account: number, from: string, to: string): Observable<CashFlowProjection> {
    return this.call<CashFlowProjection>('owned_projection', { account, from, to });
  }

  // -- Budgets (Task 011) ---------------------------------------------------

  override ownedBudgets(): Observable<OwnedBudget[]> {
    return this.call<OwnedBudget[]>('owned_budgets');
  }

  override createOwnedBudget(input: BudgetInput): Observable<OwnedBudget> {
    return this.call<OwnedBudget>('create_owned_budget', { input });
  }

  override updateOwnedBudget(id: number, input: BudgetInput): Observable<OwnedBudget> {
    return this.call<OwnedBudget>('update_owned_budget', { id, input });
  }

  override deleteOwnedBudget(id: number): Observable<void> {
    return this.call<void>('delete_owned_budget', { id });
  }

  override ownedBudgetVariance(id: number): Observable<BudgetVariance> {
    return this.call<BudgetVariance>('owned_budget_variance', { id });
  }

  override createOwnedBudgetItem(input: BudgetItemInput): Observable<OwnedBudgetItem> {
    return this.call<OwnedBudgetItem>('create_owned_budget_item', { input });
  }

  override updateOwnedBudgetItem(id: number, input: BudgetItemInput): Observable<OwnedBudgetItem> {
    return this.call<OwnedBudgetItem>('update_owned_budget_item', { id, input });
  }

  override deleteOwnedBudgetItem(id: number): Observable<void> {
    return this.call<void>('delete_owned_budget_item', { id });
  }

  // -- Investments & portfolios (Task 012) ---------------------------------

  override ownedSecurities(): Observable<OwnedSecurity[]> {
    return this.call<OwnedSecurity[]>('owned_securities');
  }

  override createOwnedSecurity(input: SecurityInput): Observable<OwnedSecurity> {
    return this.call<OwnedSecurity>('create_owned_security', { input });
  }

  override ownedPositions(): Observable<OwnedPosition[]> {
    return this.call<OwnedPosition[]>('owned_positions');
  }

  override createOwnedPosition(input: PositionInput): Observable<OwnedPosition> {
    return this.call<OwnedPosition>('create_owned_position', { input });
  }

  override updateOwnedPosition(id: number, input: PositionInput): Observable<OwnedPosition> {
    return this.call<OwnedPosition>('update_owned_position', { id, input });
  }

  override deleteOwnedPosition(id: number): Observable<void> {
    return this.call<void>('delete_owned_position', { id });
  }

  override ownedPortfolio(asOf: string): Observable<PortfolioValuation> {
    return this.call<PortfolioValuation>('owned_portfolio', { asOf });
  }

  override ownedPriceObservations(
    security?: number,
    from?: string,
    to?: string,
  ): Observable<OwnedPriceObservation[]> {
    const args: Record<string, unknown> = {};
    if (security !== undefined) {
      args['security'] = security;
    }
    if (from !== undefined) {
      args['from'] = from;
    }
    if (to !== undefined) {
      args['to'] = to;
    }
    return this.call<OwnedPriceObservation[]>('owned_price_observations', args);
  }

  override createOwnedPriceObservation(
    input: PriceObservationInput,
  ): Observable<OwnedPriceObservation> {
    return this.call<OwnedPriceObservation>('create_owned_price_observation', { input });
  }

  override deleteOwnedPriceObservation(id: number): Observable<void> {
    return this.call<void>('delete_owned_price_observation', { id });
  }

  override ownedInvestmentTransactions(security?: number): Observable<OwnedInvestmentTransaction[]> {
    return this.call<OwnedInvestmentTransaction[]>(
      'owned_investment_transactions',
      security !== undefined ? { security } : {},
    );
  }

  // -- Portfolio holdings (EPIC #3 / issue #6 — ADR-030) ---------------------

  override holdings(asOf: string): Observable<HoldingsReport> {
    return this.call<HoldingsReport>('owned_holdings', { asOf });
  }

  override holdingLots(securityId: number, asOf: string): Observable<HoldingLot[]> {
    return this.call<HoldingLot[]>('owned_holdings_lots', { securityId, asOf });
  }

  // -- Portfolio history (EPIC #3 / issue #9) -------------------------------

  override portfolioHistory(
    from: string | null,
    to: string,
    account?: number,
  ): Observable<PortfolioHistory> {
    const args: Record<string, unknown> = { to };
    if (from !== null) {
      args['from'] = from;
    }
    if (account !== undefined) {
      args['account'] = account;
    }
    return this.call<PortfolioHistory>('owned_portfolio_history', args);
  }

  // -- Market data (EPIC #3 / issue #7 — ADR-031) ----------------------------

  override ownedListings(): Observable<OwnedListing[]> {
    return this.call<OwnedListing[]>('owned_listings');
  }

  override createOwnedListing(input: ListingInput): Observable<OwnedListing> {
    return this.call<OwnedListing>('create_owned_listing', { input });
  }

  override updateOwnedListing(id: number, input: ListingInput): Observable<OwnedListing> {
    return this.call<OwnedListing>('update_owned_listing', { id, input });
  }

  override deleteOwnedListing(id: number): Observable<void> {
    return this.call<void>('delete_owned_listing', { id });
  }

  override refreshQuotes(security?: number): Observable<RefreshReport> {
    return this.call<RefreshReport>(
      'refresh_quotes',
      security !== undefined ? { security } : {},
    );
  }

  override quoteStatus(): Observable<QuoteStatusReport> {
    return this.call<QuoteStatusReport>('quote_status');
  }

  override refreshQuoteHistory(input: QuoteHistoryInput): Observable<QuoteHistoryReport> {
    return this.call<QuoteHistoryReport>('refresh_quote_history', { input });
  }

  override quoteFx(from: string, to: string, on?: string): Observable<FxQuote> {
    return this.call<FxQuote>('quote_fx', {
      from,
      to,
      ...(on !== undefined && on !== '' ? { on } : {}),
    });
  }

  // Backup & restore of the owned database (Task 014 — ADR-025).

  override backups(): Observable<BackupInfo[]> {
    return this.call<BackupInfo[]>('backups');
  }

  override createBackup(): Observable<BackupInfo> {
    return this.call<BackupInfo>('create_backup');
  }

  override restoreBackup(name: string): Observable<BackupInfo> {
    return this.call<BackupInfo>('restore_backup', { name });
  }

  // -- Money import (issue #1 — ADR-028) ------------------------------------

  /**
   * The desktop upload: `File` → base64 → IPC. The password rides
   * alongside (the host stages it exactly like the multipart part —
   * never argv, never disk beyond the staging copy).
   */
  override importPreview(file: File, password?: string): Observable<ImportPreview> {
    return defer(() => fileToBase64(file)).pipe(
      switchMap((data) =>
        from(
          this.ipc.call<ImportPreview>('import_preview', {
            filename: file.name,
            data,
            ...(password !== undefined && password !== '' ? { password } : {}),
          }),
        ),
      ),
      catchError((error: unknown) => throwError(() => wrapError(error))),
    );
  }

  override importJob(id: string): Observable<ImportJobView> {
    return this.call<ImportJobView>('import_job', { id });
  }

  override confirmImport(id: string): Observable<ImportConfirmOutput> {
    return this.call<ImportConfirmOutput>('confirm_import', { id });
  }

  override cancelImport(id: string): Observable<ImportJobView> {
    return this.call<ImportJobView>('cancel_import', { id });
  }

  override importLineages(): Observable<ImportLineage[]> {
    return this.call<ImportLineage[]>('import_lineages');
  }
}