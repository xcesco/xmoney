import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import {
  Account,
  AccountInput,
  AnnualReport,
  ApiErrorResponse,
  BackupInfo,
  Budget,
  BudgetInput,
  BudgetItemInput,
  BudgetVariance,
  Category,
  CategoryInput,
  ClassificationInput,
  ClassificationItemInput,
  Currency,
  GroupInput,
  CurrencyInput,
  DatabaseInfo,
  HealthResponse,
  OwnedAccount,
  OwnedCurrency,
  OwnedBudget,
  OwnedBudgetItem,
  OwnedCategory,
  OwnedClassification,
  OwnedClassificationItem,
  OwnedGroup,
  OwnedPayee,
  OwnedTransaction,
  OwnedTransactionPage,
  OwnedTransactionParams,
  Payee,
  PayeeInput,
  RecordPage,
  RecordsParams,
  Relationship,
  SchemaDump,
  Security,
  SecurityInput,
  SicMapping,
  SplitInput,
  TableSchema,
  TableSummary,
  TransactionSplit,
  TransactionStatus,
  TransferPage,
  TransferParams,
  CashFlowProjection,
  OccurrenceInput,
  OccurrenceParams,
  OwnedOccurrence,
  OwnedRecurrence,
  RecurrenceInput,
  TransactionInput,
  TransactionPage,
  TransactionParams,
  OwnedInvestmentTransaction,
  OwnedPosition,
  OwnedPriceObservation,
  OwnedSecurity,
  PortfolioValuation,
  PositionInput,
  PriceObservationInput,
  HoldingLot,
  HoldingsReport,
  PortfolioHistory,
  FxQuote,
  ListingInput,
  OwnedListing,
  QuoteHistoryInput,
  QuoteHistoryReport,
  QuoteStatusReport,
  RefreshReport,
  ImportPreview,
  ImportConfirmOutput,
  ImportJobView,
  ImportLineage,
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

const API_BASE = '/api/v1';

/**
 * True when the request failed because **no Money source exists**
 * (issue #1's empty first run): the source-bound views answer
 * `409 source_missing`. Pages use it to swap the error card for a
 * first-run empty state.
 */
export function isSourceMissing(err: unknown): boolean {
  return (
    err instanceof HttpErrorResponse &&
    err.status === 409 &&
    (err.error as { error?: { code?: string } } | null)?.error?.code === 'source_missing'
  );
}

/**
 * The backend's human-readable message from a failed request
 * (issue #37's «actionable errors»), or `null` when the failure
 * carries none. Works on **both transports**: the REST envelope
 * (`{error: {code, message}}`) and the Tauri host's `wrapError`
 * reconstruction land in the same `err.error.error.message` shape.
 * Pages fall back to their own generic key when this is `null`.
 */
export function apiErrorMessage(err: unknown): string | null {
  if (err instanceof HttpErrorResponse) {
    const message = (err.error as ApiErrorResponse | null)?.error?.message;
    if (message) return message;
  }
  return null;
}

/**
 * Typed client for the XMoney REST API. Every method maps 1:1 to an
 * OpenAPI operation; the API is same-origin (nginx proxies `/api/`).
 */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);

  health(): Observable<HealthResponse> {
    return this.http.get<HealthResponse>(`${API_BASE}/health`);
  }

  databaseInfo(): Observable<DatabaseInfo> {
    return this.http.get<DatabaseInfo>(`${API_BASE}/database/info`);
  }

  schema(): Observable<SchemaDump> {
    return this.http.get<SchemaDump>(`${API_BASE}/database/schema`);
  }

  tables(): Observable<TableSummary[]> {
    return this.http.get<TableSummary[]>(`${API_BASE}/database/tables`);
  }

  tableSchema(table: string): Observable<TableSchema> {
    return this.http.get<TableSchema>(
      `${API_BASE}/database/tables/${encodeURIComponent(table)}/schema`,
    );
  }

  tableRecords(table: string, params: RecordsParams = {}): Observable<RecordPage> {
    let httpParams = new HttpParams();
    if (params.limit !== undefined) httpParams = httpParams.set('limit', params.limit);
    if (params.offset !== undefined) httpParams = httpParams.set('offset', params.offset);
    if (params.order_by !== undefined) httpParams = httpParams.set('order_by', params.order_by);
    if (params.order !== undefined) httpParams = httpParams.set('order', params.order);
    return this.http.get<RecordPage>(
      `${API_BASE}/database/tables/${encodeURIComponent(table)}/records`,
      { params: httpParams },
    );
  }

  relationships(): Observable<Relationship[]> {
    return this.http.get<Relationship[]>(`${API_BASE}/database/relationships`);
  }

  // -- Domain endpoints (Task 002) ------------------------------------------

  /** Accounts with balances computed from TRN. */
  accounts(): Observable<Account[]> {
    return this.http.get<Account[]>(`${API_BASE}/domain/accounts`);
  }

  /** One page of transactions, newest first. */
  transactions(params: TransactionParams = {}): Observable<TransactionPage> {
    let httpParams = new HttpParams();
    if (params.account !== undefined) httpParams = httpParams.set('account', params.account);
    if (params.category !== undefined) httpParams = httpParams.set('category', params.category);
    if (params.payee !== undefined) httpParams = httpParams.set('payee', params.payee);
    if (params.from !== undefined) httpParams = httpParams.set('from', params.from);
    if (params.to !== undefined) httpParams = httpParams.set('to', params.to);
    if (params.limit !== undefined) httpParams = httpParams.set('limit', params.limit);
    if (params.offset !== undefined) httpParams = httpParams.set('offset', params.offset);
    return this.http.get<TransactionPage>(`${API_BASE}/domain/transactions`, {
      params: httpParams,
    });
  }

  /** One page of transfer pairs, newest first. */
  transfers(params: TransferParams = {}): Observable<TransferPage> {
    let httpParams = new HttpParams();
    if (params.limit !== undefined) httpParams = httpParams.set('limit', params.limit);
    if (params.offset !== undefined) httpParams = httpParams.set('offset', params.offset);
    return this.http.get<TransferPage>(`${API_BASE}/domain/transfers`, {
      params: httpParams,
    });
  }

  /** Categories (hierarchical). */
  categories(): Observable<Category[]> {
    return this.http.get<Category[]>(`${API_BASE}/domain/categories`);
  }

  /** Payees/counters. */
  payees(): Observable<Payee[]> {
    return this.http.get<Payee[]>(`${API_BASE}/domain/payees`);
  }

  /** Currencies. */
  currencies(): Observable<Currency[]> {
    return this.http.get<Currency[]>(`${API_BASE}/domain/currencies`);
  }

  /** Securities. */
  securities(): Observable<Security[]> {
    return this.http.get<Security[]>(`${API_BASE}/domain/securities`);
  }

  /** Budgets with their items. */
  budgets(): Observable<Budget[]> {
    return this.http.get<Budget[]>(`${API_BASE}/domain/budgets`);
  }

  // -- Owned database (Tasks 003/006) ---------------------------------------

  /** Every owned account with its computed balance, ordered by name. */
  ownedAccounts(): Observable<OwnedAccount[]> {
    return this.http.get<OwnedAccount[]>(`${API_BASE}/owned/accounts`);
  }

  /** Creates an account inside XMoney (`source_id` stays null). */
  createOwnedAccount(input: AccountInput): Observable<OwnedAccount> {
    return this.http.post<OwnedAccount>(`${API_BASE}/owned/accounts`, input);
  }

  /** Replaces the managed fields of an account (full replace). */
  updateOwnedAccount(id: number, input: AccountInput): Observable<OwnedAccount> {
    return this.http.patch<OwnedAccount>(`${API_BASE}/owned/accounts/${id}`, input);
  }

  /** Non-destructive close: the row and its transactions stay. */
  closeOwnedAccount(id: number): Observable<OwnedAccount> {
    return this.http.post<OwnedAccount>(`${API_BASE}/owned/accounts/${id}/close`, {});
  }

  /** Clears the close stamp; nothing is ever removed by the cycle. */
  reopenOwnedAccount(id: number): Observable<OwnedAccount> {
    return this.http.post<OwnedAccount>(`${API_BASE}/owned/accounts/${id}/reopen`, {});
  }

  // -- Currencies & manual entry (issue #1, empty first run) -----------------

  /** Every owned currency with its referencing-account count. */
  ownedCurrencies(): Observable<OwnedCurrency[]> {
    return this.http.get<OwnedCurrency[]>(`${API_BASE}/owned/currencies`);
  }

  /** Creates a currency inside XMoney (`source_id` stays null). */
  createCurrency(input: CurrencyInput): Observable<OwnedCurrency> {
    return this.http.post<OwnedCurrency>(`${API_BASE}/owned/currencies`, input);
  }

  /** Records a transaction by hand (`source_id` null, status uncleared). */
  createTransaction(input: TransactionInput): Observable<OwnedTransaction> {
    return this.http.post<OwnedTransaction>(`${API_BASE}/owned/transactions`, input);
  }

  /** Replaces the managed fields of a transaction (status untouched). */
  updateTransaction(id: number, input: TransactionInput): Observable<OwnedTransaction> {
    return this.http.patch<OwnedTransaction>(`${API_BASE}/owned/transactions/${id}`, input);
  }

  // -- Transaction register (Task 007) ---------------------------------------

  /** One page of the owned register: newest first, NULL dates last. */
  ownedTransactions(params: OwnedTransactionParams = {}): Observable<OwnedTransactionPage> {
    let httpParams = new HttpParams();
    if (params.account !== undefined) httpParams = httpParams.set('account', params.account);
    if (params.category !== undefined) httpParams = httpParams.set('category', params.category);
    if (params.subtree !== undefined) httpParams = httpParams.set('subtree', params.subtree);
    if (params.payee !== undefined) httpParams = httpParams.set('payee', params.payee);
    if (params.classification1 !== undefined)
      httpParams = httpParams.set('classification_1', params.classification1);
    if (params.classification2 !== undefined)
      httpParams = httpParams.set('classification_2', params.classification2);
    if (params.status !== undefined) httpParams = httpParams.set('status', params.status);
    if (params.q !== undefined) httpParams = httpParams.set('q', params.q);
    if (params.from !== undefined) httpParams = httpParams.set('from', params.from);
    if (params.to !== undefined) httpParams = httpParams.set('to', params.to);
    if (params.limit !== undefined) httpParams = httpParams.set('limit', params.limit);
    if (params.offset !== undefined) httpParams = httpParams.set('offset', params.offset);
    return this.http.get<OwnedTransactionPage>(`${API_BASE}/owned/transactions`, {
      params: httpParams,
    });
  }

  /** Changes a transaction's clearing status; resolves with the new row. */
  setTransactionStatus(id: number, status: TransactionStatus): Observable<OwnedTransaction> {
    return this.http.patch<OwnedTransaction>(`${API_BASE}/owned/transactions/${id}/status`, {
      status,
    });
  }

  /** Categories stored in the owned database (dropdowns + categories page). */
  ownedCategories(): Observable<OwnedCategory[]> {
    return this.http.get<OwnedCategory[]>(`${API_BASE}/owned/categories`);
  }

  /** Creates a category inside XMoney. */
  createOwnedCategory(input: CategoryInput): Observable<OwnedCategory> {
    return this.http.post<OwnedCategory>(`${API_BASE}/owned/categories`, input);
  }

  /** Replaces the managed fields of a category (full replace). */
  updateOwnedCategory(id: number, input: CategoryInput): Observable<OwnedCategory> {
    return this.http.patch<OwnedCategory>(`${API_BASE}/owned/categories/${id}`, input);
  }

  /** Removes an unused category; 409 while it is still referenced. */
  deleteOwnedCategory(id: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/owned/categories/${id}`);
  }

  /** Category groups stored in the owned database (issue #28). */
  ownedGroups(): Observable<OwnedGroup[]> {
    return this.http.get<OwnedGroup[]>(`${API_BASE}/owned/groups`);
  }

  /** Creates a category group inside XMoney. */
  createOwnedGroup(input: GroupInput): Observable<OwnedGroup> {
    return this.http.post<OwnedGroup>(`${API_BASE}/owned/groups`, input);
  }

  /** Replaces a group's name (full replace). */
  updateOwnedGroup(id: number, input: GroupInput): Observable<OwnedGroup> {
    return this.http.patch<OwnedGroup>(`${API_BASE}/owned/groups/${id}`, input);
  }

  /** Removes a group; its categories become unassigned (never deleted). */
  deleteOwnedGroup(id: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/owned/groups/${id}`);
  }

  // -- Classifications (issue #30) --------------------------------------------

  /** Classification dimensions (slot-ordered; the two assignment
   *  vocabularies). */
  ownedClassifications(): Observable<OwnedClassification[]> {
    return this.http.get<OwnedClassification[]>(`${API_BASE}/owned/classifications`);
  }

  /** Creates a classification dimension inside XMoney. */
  createOwnedClassification(input: ClassificationInput): Observable<OwnedClassification> {
    return this.http.post<OwnedClassification>(`${API_BASE}/owned/classifications`, input);
  }

  /** Renames a dimension (full replace). */
  updateOwnedClassification(id: number, input: ClassificationInput): Observable<OwnedClassification> {
    return this.http.patch<OwnedClassification>(`${API_BASE}/owned/classifications/${id}`, input);
  }

  /** Removes a dimension; 409 while items exist. */
  deleteOwnedClassification(id: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/owned/classifications/${id}`);
  }

  /** Classification items (name-ordered; the UI rebuilds the trees). */
  ownedClassificationItems(): Observable<OwnedClassificationItem[]> {
    return this.http.get<OwnedClassificationItem[]>(`${API_BASE}/owned/classification-items`);
  }

  /** Creates a classification item inside XMoney. */
  createOwnedClassificationItem(
    input: ClassificationItemInput,
  ): Observable<OwnedClassificationItem> {
    return this.http.post<OwnedClassificationItem>(`${API_BASE}/owned/classification-items`, input);
  }

  /** Replaces an item's managed fields (full replace; cycle guard). */
  updateOwnedClassificationItem(
    id: number,
    input: ClassificationItemInput,
  ): Observable<OwnedClassificationItem> {
    return this.http.patch<OwnedClassificationItem>(
      `${API_BASE}/owned/classification-items/${id}`,
      input,
    );
  }

  /** Removes an item: assignments unassign, children promote. */
  deleteOwnedClassificationItem(id: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/owned/classification-items/${id}`);
  }

  /** Payees stored in the owned database (dropdowns + categories page). */
  ownedPayees(): Observable<OwnedPayee[]> {
    return this.http.get<OwnedPayee[]>(`${API_BASE}/owned/payees`);
  }

  /** Creates a payee inside XMoney. */
  createOwnedPayee(input: PayeeInput): Observable<OwnedPayee> {
    return this.http.post<OwnedPayee>(`${API_BASE}/owned/payees`, input);
  }

  /** Replaces the managed fields of a payee (full replace). */
  updateOwnedPayee(id: number, input: PayeeInput): Observable<OwnedPayee> {
    return this.http.patch<OwnedPayee>(`${API_BASE}/owned/payees/${id}`, input);
  }

  /** Removes an unused payee; 409 while transactions reference it. */
  deleteOwnedPayee(id: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/owned/payees/${id}`);
  }

  /** SIC → category mappings (read-only; ordered by code). */
  ownedSicMappings(): Observable<SicMapping[]> {
    return this.http.get<SicMapping[]>(`${API_BASE}/owned/sic-mappings`);
  }

  /** The splits of one transaction. */
  transactionSplits(id: number): Observable<TransactionSplit[]> {
    return this.http.get<TransactionSplit[]>(`${API_BASE}/owned/transactions/${id}/splits`);
  }

  /** Adds a split to a transaction. */
  addSplit(id: number, input: SplitInput): Observable<TransactionSplit> {
    return this.http.post<TransactionSplit>(`${API_BASE}/owned/transactions/${id}/splits`, input);
  }

  /** Removes a split; 204 on success. */
  removeSplit(id: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/owned/splits/${id}`);
  }

  // -- Reports (Task 009) --------------------------------------------------

  /** Per-year income/expense/net aggregates, newest year first. */
  ownedAnnualReports(): Observable<AnnualReport[]> {
    return this.http.get<AnnualReport[]>(`${API_BASE}/owned/reports/annual`);
  }

  /** The flow report (issue #19): the ledger folded into one row per
   * grouping axis over an inclusive date window, optionally converted
   * to a base currency with each flow's own dated rate. */
  ownedReportActivity(params: ReportActivityParams = {}): Observable<ReportActivity> {
    let httpParams = new HttpParams();
    if (params.from !== undefined) httpParams = httpParams.set('from', params.from);
    if (params.to !== undefined) httpParams = httpParams.set('to', params.to);
    if (params.groupBy !== undefined) httpParams = httpParams.set('group_by', params.groupBy);
    if (params.account !== undefined) httpParams = httpParams.set('account', params.account);
    if (params.category !== undefined) httpParams = httpParams.set('category', params.category);
    if (params.payee !== undefined) httpParams = httpParams.set('payee', params.payee);
    if (params.group !== undefined) httpParams = httpParams.set('group', params.group);
    if (params.classification1 !== undefined)
      httpParams = httpParams.set('classification_1', params.classification1);
    if (params.classification2 !== undefined)
      httpParams = httpParams.set('classification_2', params.classification2);
    if (params.includeTransfers !== undefined)
      httpParams = httpParams.set('include_transfers', params.includeTransfers);
    if (params.includeInvestments !== undefined)
      httpParams = httpParams.set('include_investments', params.includeInvestments);
    if (params.baseCurrency !== undefined)
      httpParams = httpParams.set('base_currency', params.baseCurrency);
    return this.http.get<ReportActivity>(`${API_BASE}/owned/reports/activity`, {
      params: httpParams,
    });
  }

  /** The position report (issue #19): the per-account balances
   * replayed at a required as-of date, optionally converted to a base
   * currency with the newest rate effective on that date. */
  ownedReportBalances(params: ReportBalancesParams): Observable<ReportBalances> {
    let httpParams = new HttpParams().set('as_of', params.asOf);
    if (params.baseCurrency !== undefined)
      httpParams = httpParams.set('base_currency', params.baseCurrency);
    return this.http.get<ReportBalances>(`${API_BASE}/owned/reports/balances`, {
      params: httpParams,
    });
  }

  /** The net-worth snapshot (issue #20): the per-account cash +
   * securities legs at a required as-of date, split into assets and
   * liabilities by sign, optionally converted to a base currency with
   * the newest rate effective on that date. */
  ownedReportNetWorth(params: ReportNetWorthParams): Observable<ReportNetWorth> {
    let httpParams = new HttpParams().set('as_of', params.asOf);
    if (params.baseCurrency !== undefined)
      httpParams = httpParams.set('base_currency', params.baseCurrency);
    return this.http.get<ReportNetWorth>(`${API_BASE}/owned/reports/net-worth`, {
      params: httpParams,
    });
  }

  /** The net-worth history (issue #20): one month-end snapshot per
   * month over `[from, to]`, the partial month capped AT `to` — each
   * point replays its own date (no backfill from current balances). */
  ownedReportNetWorthHistory(
    params: ReportNetWorthHistoryParams,
  ): Observable<ReportNetWorthHistory> {
    let httpParams = new HttpParams().set('to', params.to);
    if (params.from !== undefined) httpParams = httpParams.set('from', params.from);
    if (params.baseCurrency !== undefined)
      httpParams = httpParams.set('base_currency', params.baseCurrency);
    return this.http.get<ReportNetWorthHistory>(`${API_BASE}/owned/reports/net-worth/history`, {
      params: httpParams,
    });
  }

  /** The account balances report (issue #21): the net-worth snapshot
   * partitioned per account into the bank/cash, investment, credit and
   * other groups, with per-group subtotals and the report totals. */
  ownedReportAccountBalances(
    params: ReportAccountBalancesParams,
  ): Observable<ReportAccountBalances> {
    let httpParams = new HttpParams().set('as_of', params.asOf);
    if (params.baseCurrency !== undefined)
      httpParams = httpParams.set('base_currency', params.baseCurrency);
    return this.http.get<ReportAccountBalances>(`${API_BASE}/owned/reports/account-balances`, {
      params: httpParams,
    });
  }

  /** The account history report (issue #21): one month-end balance per
   * month over `[from, to]` for the selected accounts (comma-separated
   * `accounts` param — the request order is the series order; omitted =
   * every account). Each point replays its own date. */
  ownedReportAccountHistory(
    params: ReportAccountHistoryParams,
  ): Observable<ReportAccountHistory> {
    let httpParams = new HttpParams().set('to', params.to);
    if (params.accounts !== undefined && params.accounts.length > 0)
      httpParams = httpParams.set('accounts', params.accounts.join(','));
    if (params.from !== undefined) httpParams = httpParams.set('from', params.from);
    if (params.baseCurrency !== undefined)
      httpParams = httpParams.set('base_currency', params.baseCurrency);
    return this.http.get<ReportAccountHistory>(`${API_BASE}/owned/reports/account-history`, {
      params: httpParams,
    });
  }

  // -- Schedule (Task 010) --------------------------------------------------

  /** Every recurrence rule, ordered by account and start date. */
  ownedRecurrences(): Observable<OwnedRecurrence[]> {
    return this.http.get<OwnedRecurrence[]>(`${API_BASE}/owned/recurrences`);
  }

  /** Creates a recurrence rule inside XMoney (the grid appears at once). */
  createOwnedRecurrence(input: RecurrenceInput): Observable<OwnedRecurrence> {
    return this.http.post<OwnedRecurrence>(`${API_BASE}/owned/recurrences`, input);
  }

  /** Replaces the managed fields of a rule (full replace; `paused` is
   * not managed here — pause/resume is its own endpoint). */
  updateOwnedRecurrence(id: number, input: RecurrenceInput): Observable<OwnedRecurrence> {
    return this.http.patch<OwnedRecurrence>(`${API_BASE}/owned/recurrences/${id}`, input);
  }

  /** Pauses a rule: its occurrences leave the schedule. */
  pauseOwnedRecurrence(id: number): Observable<OwnedRecurrence> {
    return this.http.post<OwnedRecurrence>(`${API_BASE}/owned/recurrences/${id}/pause`, {});
  }

  /** Resumes a paused rule: the grid re-materialises. */
  resumeOwnedRecurrence(id: number): Observable<OwnedRecurrence> {
    return this.http.post<OwnedRecurrence>(`${API_BASE}/owned/recurrences/${id}/resume`, {});
  }

  /** Removes a rule; its occurrences cascade away. */
  deleteOwnedRecurrence(id: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/owned/recurrences/${id}`);
  }

  /** Materialised due dates (oldest first), optionally filtered. */
  ownedOccurrences(params: OccurrenceParams = {}): Observable<OwnedOccurrence[]> {
    let httpParams = new HttpParams();
    if (params.account !== undefined) httpParams = httpParams.set('account', params.account);
    if (params.from !== undefined) httpParams = httpParams.set('from', params.from);
    if (params.to !== undefined) httpParams = httpParams.set('to', params.to);
    return this.http.get<OwnedOccurrence[]>(`${API_BASE}/owned/occurrences`, {
      params: httpParams,
    });
  }

  /** Moves a pending occurrence or flips pending ⇄ skipped. */
  updateOwnedOccurrence(id: number, input: OccurrenceInput): Observable<OwnedOccurrence> {
    return this.http.patch<OwnedOccurrence>(`${API_BASE}/owned/occurrences/${id}`, input);
  }

  /** Records an occurrence: creates the transaction, resolves with it. */
  recordOwnedOccurrence(id: number): Observable<OwnedTransaction> {
    return this.http.post<OwnedTransaction>(`${API_BASE}/owned/occurrences/${id}/record`, {});
  }

  /** Cash-flow projection for one account and window (BIL-002). */
  ownedProjection(account: number, from: string, to: string): Observable<CashFlowProjection> {
    const httpParams = new HttpParams()
      .set('account', account)
      .set('from', from)
      .set('to', to);
    return this.http.get<CashFlowProjection>(`${API_BASE}/owned/projection`, {
      params: httpParams,
    });
  }

  // -- Budgets (Task 011) ---------------------------------------------------

  /** Every budget with its lines, ordered by id. */
  ownedBudgets(): Observable<OwnedBudget[]> {
    return this.http.get<OwnedBudget[]>(`${API_BASE}/owned/budgets`);
  }

  /** Creates a budget inside XMoney (`source_id` stays null). */
  createOwnedBudget(input: BudgetInput): Observable<OwnedBudget> {
    return this.http.post<OwnedBudget>(`${API_BASE}/owned/budgets`, input);
  }

  /** Replaces the managed fields of a budget (full replace; the lines
   * are their own endpoints). */
  updateOwnedBudget(id: number, input: BudgetInput): Observable<OwnedBudget> {
    return this.http.patch<OwnedBudget>(`${API_BASE}/owned/budgets/${id}`, input);
  }

  /** Removes a budget; its lines cascade away. */
  deleteOwnedBudget(id: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/owned/budgets/${id}`);
  }

  /** The plan-vs-actual report of one budget (BUD-001). */
  ownedBudgetVariance(id: number): Observable<BudgetVariance> {
    return this.http.get<BudgetVariance>(`${API_BASE}/owned/budgets/${id}/variance`);
  }

  /** Adds a plan line to a budget. */
  createOwnedBudgetItem(input: BudgetItemInput): Observable<OwnedBudgetItem> {
    return this.http.post<OwnedBudgetItem>(`${API_BASE}/owned/budget-items`, input);
  }

  /** Replaces the managed fields of a budget line (full replace). */
  updateOwnedBudgetItem(id: number, input: BudgetItemInput): Observable<OwnedBudgetItem> {
    return this.http.patch<OwnedBudgetItem>(`${API_BASE}/owned/budget-items/${id}`, input);
  }

  /** Removes a budget line; the budget stays. */
  deleteOwnedBudgetItem(id: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/owned/budget-items/${id}`);
  }

  // -- Investments & portfolios (Task 012) ---------------------------------

  /** The securities registry, ordered by name. */
  ownedSecurities(): Observable<OwnedSecurity[]> {
    return this.http.get<OwnedSecurity[]>(`${API_BASE}/owned/securities`);
  }

  /** Creates a security inside XMoney (issue #38; `source_id` stays
   * null — the ETL's wholesale re-sync never touches it). */
  createOwnedSecurity(input: SecurityInput): Observable<OwnedSecurity> {
    return this.http.post<OwnedSecurity>(`${API_BASE}/owned/securities`, input);
  }

  /** Every position with its security/account names resolved. */
  ownedPositions(): Observable<OwnedPosition[]> {
    return this.http.get<OwnedPosition[]>(`${API_BASE}/owned/positions`);
  }

  /** Creates a position inside XMoney (`source_id` stays null). */
  createOwnedPosition(input: PositionInput): Observable<OwnedPosition> {
    return this.http.post<OwnedPosition>(`${API_BASE}/owned/positions`, input);
  }

  /** Replaces the managed fields of a position (full replace). */
  updateOwnedPosition(id: number, input: PositionInput): Observable<OwnedPosition> {
    return this.http.patch<OwnedPosition>(`${API_BASE}/owned/positions/${id}`, input);
  }

  /** Removes a position; the security and the price history stay. */
  deleteOwnedPosition(id: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/owned/positions/${id}`);
  }

  /** The as-of portfolio valuation (VAL-001): quotes and FX rates
   * dated after `asOf` never appear (T05). */
  ownedPortfolio(asOf: string): Observable<PortfolioValuation> {
    return this.http.get<PortfolioValuation>(`${API_BASE}/owned/portfolio`, {
      params: new HttpParams().set('as_of', asOf),
    });
  }

  /** The price history, ordered by date (optional security filter
   * and date window). */
  ownedPriceObservations(
    security?: number,
    from?: string,
    to?: string,
  ): Observable<OwnedPriceObservation[]> {
    let params = new HttpParams();
    if (security !== undefined) {
      params = params.set('security', security);
    }
    if (from !== undefined) {
      params = params.set('from', from);
    }
    if (to !== undefined) {
      params = params.set('to', to);
    }
    return this.http.get<OwnedPriceObservation[]>(`${API_BASE}/owned/price-observations`, {
      params,
    });
  }

  /** Records a manual price entry (PRC-001; `source_id` stays null). */
  createOwnedPriceObservation(
    input: PriceObservationInput,
  ): Observable<OwnedPriceObservation> {
    return this.http.post<OwnedPriceObservation>(`${API_BASE}/owned/price-observations`, input);
  }

  /** Removes one observation (a manual correction). */
  deleteOwnedPriceObservation(id: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/owned/price-observations/${id}`);
  }

  /** The ledger transactions that moved a security (INV-001). */
  ownedInvestmentTransactions(security?: number): Observable<OwnedInvestmentTransaction[]> {
    let params = new HttpParams();
    if (security !== undefined) {
      params = params.set('security', security);
    }
    return this.http.get<OwnedInvestmentTransaction[]>(
      `${API_BASE}/owned/investment-transactions`,
      { params },
    );
  }

  // -- Portfolio holdings (EPIC #3 / issue #6 — ADR-030) ---------------------

  /** The holdings report at `asOf`: the FIFO lot replay valued per
   * (security, account), the per-security consolidation and the
   * cost-weighted totals. Same `asOf` contract as `ownedPortfolio`. */
  holdings(asOf: string): Observable<HoldingsReport> {
    return this.http.get<HoldingsReport>(`${API_BASE}/owned/holdings`, {
      params: new HttpParams().set('as_of', asOf),
    });
  }

  /** The lot history of one security at `asOf`: open, partially
   * consumed **and closed** lots, in creation order. An unknown
   * security 404s. */
  holdingLots(securityId: number, asOf: string): Observable<HoldingLot[]> {
    return this.http.get<HoldingLot[]>(
      `${API_BASE}/owned/holdings/${securityId}/lots`,
      { params: new HttpParams().set('as_of', asOf) },
    );
  }

  // -- Portfolio history (EPIC #3 / issue #9) -------------------------------

  /** The portfolio history series over `[from, to]`: one point per
   * grid date (the endpoints, every transaction date and the
   * observation dates), each the holdings replayed **at** that date —
   * historical operations, never today's quantities × old prices.
   * `account` scopes the series to one account. */
  /** The history series (issue #9). A `null` `from` is the maximum
   * period: the parameter is omitted and the backend anchors the
   * series at the earliest date the ledger covers. */
  portfolioHistory(from: string | null, to: string, account?: number): Observable<PortfolioHistory> {
    let params = new HttpParams().set('to', to);
    if (from !== null) {
      params = params.set('from', from);
    }
    if (account !== undefined) {
      params = params.set('account', account);
    }
    return this.http.get<PortfolioHistory>(`${API_BASE}/owned/portfolio/history`, { params });
  }

  // -- Market data (EPIC #3 / issue #7 — ADR-031) ----------------------------

  /** Every provider listing (security ↔ provider-key mapping). */
  ownedListings(): Observable<OwnedListing[]> {
    return this.http.get<OwnedListing[]>(`${API_BASE}/owned/listings`);
  }

  /** Creates a listing (the unique (security, provider, provider_key)
   * identity makes re-creation an update). */
  createOwnedListing(input: ListingInput): Observable<OwnedListing> {
    return this.http.post<OwnedListing>(`${API_BASE}/owned/listings`, input);
  }

  /** Moves a listing (full replace of the managed fields). */
  updateOwnedListing(id: number, input: ListingInput): Observable<OwnedListing> {
    return this.http.patch<OwnedListing>(`${API_BASE}/owned/listings/${id}`, input);
  }

  /** Removes a listing; its recorded quotes stay. */
  deleteOwnedListing(id: number): Observable<void> {
    return this.http.delete<void>(`${API_BASE}/owned/listings/${id}`);
  }

  /** Runs the six-step refresh (TTL cache, rate window, in-flight
   * dedupe, offline `unconfigured` mode); `security` refreshes only
   * that listing. */
  refreshQuotes(security?: number): Observable<RefreshReport> {
    let params = new HttpParams();
    if (security !== undefined) {
      params = params.set('security', security);
    }
    return this.http.post<RefreshReport>(`${API_BASE}/owned/quotes/refresh`, {}, { params });
  }

  /** The freshness report: the last valid quote per security with
   * its date and validity — the offline reading. */
  quoteStatus(): Observable<QuoteStatusReport> {
    return this.http.get<QuoteStatusReport>(`${API_BASE}/owned/quotes/status`);
  }

  /** Backfills the provider history (one close per date) into the
   * price observations. */
  refreshQuoteHistory(input: QuoteHistoryInput): Observable<QuoteHistoryReport> {
    return this.http.post<QuoteHistoryReport>(`${API_BASE}/owned/quotes/history`, input);
  }

  /** One FX rate through the FX provider; `rate: null` = the pair is
   * unknown to it (not an error). */
  quoteFx(from: string, to: string, on?: string): Observable<FxQuote> {
    let params = new HttpParams().set('from', from).set('to', to);
    if (on !== undefined && on !== '') {
      params = params.set('on', on);
    }
    return this.http.get<FxQuote>(`${API_BASE}/owned/quotes/fx`, { params });
  }

  // Backup & restore of the owned database (Task 014 — ADR-025).

  /** Every backup file, newest first (empty before the first one). */
  backups(): Observable<BackupInfo[]> {
    return this.http.get<BackupInfo[]>(`${API_BASE}/owned/backups`);
  }

  /** Runs an online backup of the owned database. */
  createBackup(): Observable<BackupInfo> {
    return this.http.post<BackupInfo>(`${API_BASE}/owned/backups`, {});
  }

  /** Restores the owned database from the named backup, in place. */
  restoreBackup(name: string): Observable<BackupInfo> {
    return this.http.post<BackupInfo>(
      `${API_BASE}/owned/backups/${encodeURIComponent(name)}/restore`,
      {},
    );
  }

  // -- Money import (issue #1 — ADR-028) ------------------------------------

  /** Uploads a `.mny` file (multipart) and previews the import job.
   * The password is optional (protected files need it); it travels as
   * its own multipart part and never reaches disk on the server. */
  importPreview(file: File, password?: string): Observable<ImportPreview> {
    const form = new FormData();
    form.append('file', file, file.name);
    if (password !== undefined && password !== '') {
      form.append('password', password);
    }
    return this.http.post<ImportPreview>(`${API_BASE}/owned/import`, form);
  }

  /** One job's status and preview (the progress poll). */
  importJob(id: string): Observable<ImportJobView> {
    return this.http.get<ImportJobView>(
      `${API_BASE}/owned/import/${encodeURIComponent(id)}`,
    );
  }

  /** Confirms a previewed job: namespaced ETL, lineage, source promotion. */
  confirmImport(id: string): Observable<ImportConfirmOutput> {
    return this.http.post<ImportConfirmOutput>(
      `${API_BASE}/owned/import/${encodeURIComponent(id)}/confirm`,
      {},
    );
  }

  /** Cancels a previewed job and frees its staging directory. */
  cancelImport(id: string): Observable<ImportJobView> {
    return this.http.post<ImportJobView>(
      `${API_BASE}/owned/import/${encodeURIComponent(id)}/cancel`,
      {},
    );
  }

  /** Every recorded import (the lineage table), newest first. */
  importLineages(): Observable<ImportLineage[]> {
    return this.http.get<ImportLineage[]>(`${API_BASE}/owned/imports`);
  }
}
