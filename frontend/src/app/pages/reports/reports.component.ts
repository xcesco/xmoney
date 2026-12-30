import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatCard, MatCardContent } from '@angular/material/card';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatDialog } from '@angular/material/dialog';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltip } from '@angular/material/tooltip';
import { forkJoin, of } from 'rxjs';

import { ApiService, apiErrorMessage } from '../../core/api.service';
import {
  buildCashFlowGrid,
  findFullYear,
  projectMonthly,
  reconcileAnnual,
  surplusState,
  type AnnualReconciliation,
  type CashFlowGridRow,
  type ProjectedMonth,
  type SurplusState,
} from '../../core/cash-flow';
import { TranslationKey } from '../../core/i18n';
import {
  AccountBalanceGroup,
  AccountHistoryPoint,
  AccountHistorySeries,
  AccountKind,
  AnnualReport,
  BudgetVariance,
  CashFlowProjection,
  OwnedAccount,
  OwnedBudget,
  OwnedCategory,
  OwnedCurrency,
  OwnedPayee,
  ReportActivity,
  ReportActivityParams,
  ReportActivityRow,
  ReportAccountBalances,
  ReportAccountBalancesParams,
  ReportAccountHistory,
  ReportAccountHistoryParams,
  ReportBalances,
  ReportBalancesParams,
  ReportGroupBy,
  ReportNetWorth,
  ReportNetWorthHistory,
  ReportNetWorthHistoryParams,
  ReportNetWorthParams,
  OwnedTransaction,
  OwnedTransactionParams,
  TransactionSplit,
} from '../../core/models';
import {
  buildSpendingGroups,
  filterByDirection,
  interleaveGroups,
  sharePercent,
  sumTotals,
  transferCount,
  type SpendingAxis,
  type SpendingBlock,
  type SpendingDirection,
} from '../../core/spending-list';
import {
  DEFAULT_ENTRY_ID,
  buildCatalogGroups,
  entryOf,
  isFavoriteList,
  isKnownId,
  monthChartPoints,
  newFavoriteId,
  resolvePresetWindow,
  resolveViewState,
  type FavoriteReport,
  type PeriodPreset,
  type ViewState,
} from '../../core/report-catalog';
import { SettingsService } from '../../core/settings.service';
import { UiPreferencesService } from '../../core/ui-preferences.service';
import {
  buildStatementArchive,
  shiftPeriod,
  statementComparison as compareStatementMonths,
  statementMonthOf,
  statementWindow,
  type StatementDelta,
  type StatementMonth,
} from '../../core/statement';
import {
  buildBreakdown,
  buildCategoryComparison,
  buildObservations,
  buildStableColorMap,
  type BreakdownMonth,
  type BreakdownObservation,
  type CategoryComparisonRow,
} from '../../core/statement-breakdown';
import { AmountComponent } from '../../ui/amount.component';
import { BadgeComponent } from '../../ui/badge.component';
import { BarChartComponent, BarPoint } from '../../ui/bar-chart.component';
import { ConfirmService } from '../../ui/confirm.service';
import { DeltaComponent } from '../../ui/delta.component';
import { EmptyStateComponent } from '../../ui/empty-state.component';
import { regroup } from '../../ui/format';
import { ChartColor, ChartSeries, LineChartComponent } from '../../ui/line-chart.component';
import { PieChartComponent, type PieSliceInput } from '../../ui/pie-chart.component';
import {
  StatementDetailDialogComponent,
  DEFAULT_DETAIL_SORT,
  DETAIL_ROW_LIMIT,
  DETAIL_PAGE_SIZE,
  sortDetailRows,
  type StatementDetailCategory,
  type StatementDetailScope,
} from './statement-detail-dialog.component';
import {
  BudgetVarianceTableComponent,
  type BudgetVarianceRow,
} from '../budget/budget-variance-table.component';

/**
 * Best-effort portfolio value (Task 009): the sum of the investment-kind
 * account balances, in unconverted currency units. Positions and prices
 * arrive with Task 012 — this is the honest snapshot the ledger supports
 * today. Pure, so it is unit-tested directly.
 */
export function portfolioValue(accounts: readonly OwnedAccount[]): number {
  return accounts
    .filter((account) => account.account_kind === 'investment')
    .reduce((sum, account) => sum + account.balance, 0);
}

/**
 * The newest year's report. The API orders newest first, but a
 * hand-built list must not depend on that — the maximum year wins.
 * Pure, so it is unit-tested directly.
 */
export function latestReport(reports: readonly AnnualReport[]): AnnualReport | null {
  if (reports.length === 0) return null;
  return reports.reduce((best, report) => (report.year > best.year ? report : best));
}

/**
 * The flow report's grouping axes with their i18n labels. Typed on
 * purpose: `'reports.activity.groupBy.' + key` in a template would be
 * the TS2345 concatenation trap.
 */
const GROUP_BY_OPTIONS: ReadonlyArray<{ key: ReportGroupBy; label: TranslationKey }> = [
  { key: 'month', label: 'reports.activity.groupBy.month' },
  { key: 'category', label: 'reports.activity.groupBy.category' },
  { key: 'payee', label: 'reports.activity.groupBy.payee' },
  { key: 'account', label: 'reports.activity.groupBy.account' },
  { key: 'group', label: 'reports.activity.groupBy.group' },
];

/** The period presets with their i18n labels (the same typed-const
 * pattern; `custom` is the manual-range option and sits last). */
const PRESET_OPTIONS: ReadonlyArray<{ key: PeriodPreset; label: TranslationKey }> = [
  { key: 'last12m', label: 'reports.presets.last12m' },
  { key: 'ytd', label: 'reports.presets.ytd' },
  { key: 'custom', label: 'reports.presets.custom' },
];

/** The account-balances report's group labels (issue #21) — the same
 * typed-const pattern; the backend fixes the group order. */
const BALANCE_GROUP_LABELS: ReadonlyArray<{ key: AccountBalanceGroup; label: TranslationKey }> = [
  { key: 'bank_cash', label: 'reports.acctbal.group.bankCash' },
  { key: 'investment', label: 'reports.acctbal.group.investment' },
  { key: 'credit', label: 'reports.acctbal.group.credit' },
  { key: 'other', label: 'reports.acctbal.group.other' },
];

/** The four validated chart hues in fixed order. The account-history
 * view cycles them when more accounts are selected — the dataviz
 * "fixed order, never cycled" rule deviated on purpose: the legend,
 * the end-labels and the dated table carry the identity, so the hue
 * is never the only cue (ADR-040). */
const CHART_COLOR_CYCLE: readonly ChartColor[] = ['chart-1', 'chart-2', 'chart-3', 'chart-4'];

/** The account-details report's sortable columns (issue #21). */
export type AccountDetailColumn =
  | 'name'
  | 'institution'
  | 'customer_ref'
  | 'credit_limit'
  | 'opening_balance'
  | 'balance';

/** The details table's sort state (column + direction). */
export interface AccountDetailSort {
  readonly column: AccountDetailColumn;
  readonly dir: 'asc' | 'desc';
}

/** The details table's columns with their i18n labels and alignment
 * (the typed-const pattern again). */
const DETAIL_COLUMNS: ReadonlyArray<{ key: AccountDetailColumn; label: TranslationKey; num: boolean }> = [
  { key: 'name', label: 'reports.account', num: false },
  { key: 'institution', label: 'reports.accdetails.institution', num: false },
  { key: 'customer_ref', label: 'reports.accdetails.customerRef', num: false },
  { key: 'credit_limit', label: 'reports.accdetails.creditLimit', num: true },
  { key: 'opening_balance', label: 'reports.accdetails.openingBalance', num: true },
  { key: 'balance', label: 'reports.accdetails.currentBalance', num: true },
];

/**
 * Sorts the details table's rows. **Missing always sorts last** (both
 * directions) — a null limit/opening balance must not outrank a zero
 * one ("distinguish missing fields from zero", issue #21). Strings
 * compare case-insensitively; the sort is stable through the
 * account id as the final tie-breaker. Pure, so it is unit-tested
 * directly.
 */
export function sortAccounts(
  accounts: readonly OwnedAccount[],
  sort: AccountDetailSort,
): OwnedAccount[] {
  const value = (account: OwnedAccount): string | number | null => {
    switch (sort.column) {
      case 'name':
        return account.name;
      case 'institution':
        return account.institution;
      case 'customer_ref':
        return account.customer_ref;
      case 'credit_limit':
        return account.credit_limit;
      case 'opening_balance':
        return account.opening_balance;
      case 'balance':
        return account.balance;
    }
  };
  return [...accounts].sort((left, right) => {
    const leftValue = value(left);
    const rightValue = value(right);
    if (leftValue === null && rightValue === null) return left.id - right.id;
    if (leftValue === null) return 1;
    if (rightValue === null) return -1;
    let comparison: number;
    if (typeof leftValue === 'string' && typeof rightValue === 'string') {
      comparison = leftValue.toLowerCase().localeCompare(rightValue.toLowerCase());
      if (comparison !== 0) return sort.dir === 'asc' ? comparison : -comparison;
    } else {
      comparison = (leftValue as number) - (rightValue as number);
      if (comparison !== 0) return sort.dir === 'asc' ? comparison : -comparison;
    }
    return left.id - right.id;
  });
}

/** One rendered active-filter chip (the acceptance's "show reporting
 * currency and active filters"). */
interface FilterChip {
  readonly key: 'period' | 'account' | 'category' | 'payee' | 'baseCurrency';
  readonly label: string;
  /** `true` when the filter's row no longer exists (ledger switch). */
  readonly missing: boolean;
  readonly clearable: boolean;
}

/** The ISO date of today (the portfolio/investments precedent). */
const todayIso = (): string => new Date().toISOString().slice(0, 10);

/**
 * Reports page (Task 009 + issue #19, restructured by issue #18):
 * a **report catalog** — the grouped menu (Spese personali /
 * Disponibilità / Rendiconti mensili / Preferiti) with deep-linkable
 * entries (`?report=<id>`, the Home #13/#16 targets) — opens **one
 * view at a time**: the annual result, the flow report, the position
 * pair or the net-worth snapshot/history (issue #20). Per-view
 * controls (period presets with roll-forward, grouping axis,
 * account/category/payee filters, as-of, base currency), active
 * filter chips, and named **favorite reports** (snapshots of the
 * controls, persisted through the ADR-017 port; relative presets roll
 * forward on reopen). The server still folds the ledger (issue #19):
 * no full-ledger download, dated rates, incomplete-total flags.
 *
 * Issue #21 adds the three account reports under Disponibilità:
 * **Saldo conti** (`acctbalances`, the net-worth snapshot partitioned
 * by group with subtotals and totals), **Andamento storico del conto**
 * (`acchistory`, one line-chart series + a dated table per selected
 * account, rows deep-linking to the register) and **Dettagli conto**
 * (`accdetails`, a client-side sortable table over the loaded
 * accounts — no endpoint of its own).
 *
 * Issue #23 completes the spending group: **Flusso di cassa mensile**
 * (`cashflow`, the month grid with the scheduled-projection panel —
 * the pure `core/cash-flow.ts` module owns the maths), **Incassi e
 * spese** (`incomeexpense`, the surplus/deficit comparison with the
 * annual parity reconciliation) and the two budget views (`budget`,
 * `budgetvariance` — the shared `BudgetVarianceTableComponent` the
 * budgets page renders interactively). No new endpoint: the T02 fold,
 * the projection and the variance service are reused as they are.
 */
@Component({
  selector: 'app-reports',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AmountComponent,
    BadgeComponent,
    BarChartComponent,
    BudgetVarianceTableComponent,
    DeltaComponent,
    EmptyStateComponent,
    LineChartComponent,
    PieChartComponent,
    MatButton,
    MatCard,
    MatCardContent,
    MatCheckbox,
    MatFormField,
    MatIconButton,
    MatInput,
    MatLabel,
    MatOption,
    MatProgressSpinner,
    MatSelect,
    MatTooltip,
    RouterLink,
  ],
  templateUrl: './reports.component.html',
  styleUrl: './reports.component.scss',
})
export class ReportsComponent {
  protected readonly settings = inject(SettingsService);
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly snackbar = inject(MatSnackBar);
  private readonly confirm = inject(ConfirmService);
  private readonly dialog = inject(MatDialog);
  private readonly uiPrefs = inject(UiPreferencesService);
  // Captured once: the error card's retry re-invokes `load()` from a
  // template event, where the bare `takeUntilDestroyed()` has no
  // injection context (NG0203 in the browser).
  private readonly destroyRef = inject(DestroyRef);

  protected readonly reports = signal<AnnualReport[]>([]);
  protected readonly accounts = signal<OwnedAccount[]>([]);
  protected readonly currencies = signal<OwnedCurrency[]>([]);
  protected readonly categories = signal<OwnedCategory[]>([]);
  protected readonly payees = signal<OwnedPayee[]>([]);
  protected readonly activity = signal<ReportActivity | null>(null);
  protected readonly balances = signal<ReportBalances | null>(null);
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);

  // -- The selection & the favorites (issue #18) -------------------------------

  /** The persisted last selection (the "return to the same selection"
   * acceptance); a `?report=<id>` deep link wins at construction. */
  protected readonly lastEntry = this.uiPrefs.persistedSignal<string>(
    'reports.lastEntry',
    DEFAULT_ENTRY_ID,
    { validate: (value): value is string => typeof value === 'string' && value.length > 0 },
  );

  /** The named favorite snapshots (the ADR-017 port; the register-
   * columns validate-on-load pattern keeps a stale shape harmless). */
  protected readonly favorites = this.uiPrefs.persistedSignal<FavoriteReport[]>(
    'reports.favorites',
    [],
    { validate: isFavoriteList },
  );

  protected readonly saveOpen = signal(false);
  protected readonly saveName = signal('');
  protected readonly saveError = signal<string | null>(null);

  /** The catalog entry the current selection resolves to (a favorite
   * maps through its `entryId`; a stale id falls back to the default). */
  protected readonly activeEntry = computed(() =>
    entryOf(this.lastEntry(), this.favorites()),
  );
  protected readonly activeView = computed(() => this.activeEntry().view);

  protected readonly activeTitle = computed(() => {
    const favorite = this.favorites().find((candidate) => candidate.id === this.lastEntry());
    if (favorite) return favorite.name;
    return this.settings.t(this.activeEntry().titleKey);
  });

  protected readonly activeDescription = computed(() =>
    this.settings.t(this.activeEntry().descriptionKey),
  );

  /** The rendered menu (empty groups dropped — the acceptance's
   * "do not expose empty menu sections"). */
  protected readonly catalogGroups = computed(() =>
    buildCatalogGroups(
      (key, params) => this.settings.t(key, params),
      this.favorites(),
      this.lastEntry(),
    ),
  );

  // -- The view controls -------------------------------------------------------
  // Ephemeral filters stay plain signals (a reload resets them — the
  // #31 family); the selection itself persists through `lastEntry`.

  protected readonly preset = signal<PeriodPreset>('custom');
  protected readonly activityFrom = signal('');
  protected readonly activityTo = signal('');
  protected readonly groupBy = signal<ReportGroupBy>('month');
  protected readonly accountFilter = signal<number | null>(null);
  protected readonly categoryFilter = signal<number | null>(null);
  protected readonly payeeFilter = signal<number | null>(null);
  protected readonly baseCurrency = signal<number | null>(null);
  protected readonly asOf = signal(todayIso());

  protected readonly activityLoading = signal(false);
  protected readonly activityError = signal<string | null>(null);
  protected readonly balancesLoading = signal(false);
  protected readonly balancesError = signal<string | null>(null);
  protected readonly netWorth = signal<ReportNetWorth | null>(null);
  protected readonly netWorthHistory = signal<ReportNetWorthHistory | null>(null);
  protected readonly nwLoading = signal(false);
  protected readonly nwError = signal<string | null>(null);
  protected readonly nwhLoading = signal(false);
  protected readonly nwhError = signal<string | null>(null);
  protected readonly acctBalances = signal<ReportAccountBalances | null>(null);
  protected readonly acctHistory = signal<ReportAccountHistory | null>(null);
  protected readonly abLoading = signal(false);
  protected readonly abError = signal<string | null>(null);
  protected readonly ahLoading = signal(false);
  protected readonly ahError = signal<string | null>(null);

  // -- The monthly statement (issue #24) ---------------------------------------

  /** The statement fold's response (the month-grouped activity
   * report — the archive's single source, ADR-041). */
  protected readonly statement = signal<ReportActivity | null>(null);
  protected readonly statementLoading = signal(false);
  protected readonly statementError = signal<string | null>(null);
  /** The selected archive month (`YYYY-MM`): the current month by
   * default, reset on every view-state application. */
  protected readonly statementMonth = signal(statementMonthOf(todayIso()));

  // -- Issue #25's breakdown state (T08) ------------------------------------
  // The two windowed category folds: the previous month's only when
  // the archive has one. The refresh is IMPERATIVE (never a component
  // `effect()` — the ADR-017 browser trap): `runStatement`'s callback
  // and `openStatementMonth` drive it, so every selection path
  // (nav buttons, archive rows, the account filter, favorites) flows
  // through the same pair of requests.

  protected readonly breakdownPrev = signal<ReportActivity | null>(null);
  protected readonly breakdownCurr = signal<ReportActivity | null>(null);
  protected readonly breakdownLoading = signal(false);
  protected readonly breakdownError = signal<string | null>(null);

  // -- Issue #22's grouped spending lists (T05) --------------------------------
  // The register rows behind the «Spese personali» grouped lists:
  // one request per selected account (empty selection = the
  // endpoint's own «every account», a single request), merged and sorted in
  // the register's order by the #26 pure helpers, then direction-
  // filtered and grouped by the spending-list module. The account
  // selection is ephemeral (the acchistory checkbox precedent — a
  // favourite's single-account snapshot does not carry over).

  /** The merged, register-ordered rows (the direction filter and the
   * grouping are computeds over this — a direction change never
   * re-fetches). */
  protected readonly spendMerged = signal<readonly OwnedTransaction[]>([]);
  protected readonly spendAccounts = signal<number[]>([]);
  protected readonly spendDirection = signal<SpendingDirection>('all');
  protected readonly spendLoading = signal(false);
  protected readonly spendError = signal<string | null>(null);
  protected readonly spendTruncated = signal(false);
  protected readonly spendSplitsByTx = signal<
    ReadonlyMap<number, readonly TransactionSplit[]>
  >(new Map());
  protected readonly spendSplitsLoading = signal(false);
  protected readonly spendExpandedSplitId = signal<number | null>(null);
  protected readonly spendPage = signal(0);

  /** The grouping axis of the spendlist entry (`undefined` = the
   * flat «Operazioni conto» list — the entry carries no groupBy). */
  protected readonly spendAxis = computed<SpendingAxis | undefined>(() => {
    const groupBy = this.activeEntry().groupBy;
    return groupBy === 'category' || groupBy === 'payee' ? groupBy : undefined;
  });

  protected readonly spendRows = computed(() =>
    filterByDirection(this.spendMerged(), this.spendDirection()),
  );

  protected readonly spendGroups = computed(() => {
    const axis = this.spendAxis();
    if (axis === undefined) return [];
    const nullLabel = this.settings.t(
      axis === 'category' ? 'reports.bucket.category' : 'reports.bucket.payee',
    );
    return buildSpendingGroups(this.spendRows(), axis, this.categories(), nullLabel);
  });

  protected readonly spendPageRows = computed(() => {
    const start = this.spendPage() * DETAIL_PAGE_SIZE;
    return this.spendRows().slice(start, start + DETAIL_PAGE_SIZE);
  });

  /** The page's render blocks: group headings + rows (flat list:
   * rows only). */
  protected readonly spendBlocks = computed<readonly SpendingBlock[]>(() => {
    const axis = this.spendAxis();
    const rows = this.spendPageRows();
    if (axis === undefined) {
      return rows.map((row) => ({ kind: 'row', row }) as const);
    }
    return interleaveGroups(rows, this.spendGroups(), axis);
  });

  protected readonly spendPageCount = computed(() =>
    Math.max(1, Math.ceil(this.spendRows().length / DETAIL_PAGE_SIZE)),
  );
  protected readonly spendPageNumberLabel = computed(() => (this.spendPage() + 1).toString());
  protected readonly spendPageCountLabel = computed(() => this.spendPageCount().toString());
  protected readonly spendTotals = computed(() => sumTotals(this.spendRows()));
  /** The grand total's currency (the single-currency rule — mixed
   * rows format as plain decimals, the #26 dialog's rule). */
  protected readonly spendTotalIso = computed(() => {
    const isos = new Set(this.spendRows().map((row) => row.currency_iso));
    return isos.size === 1 ? (isos.values().next().value ?? null) : null;
  });
  protected readonly spendTransferCount = computed(() =>
    transferCount(this.spendRows()),
  );
  /** The truncation note's limit (a template-readable string —
   * `String(...)` is not a template global). */
  protected readonly spendLimitLabel = DETAIL_ROW_LIMIT.toString();

  // -- Issue #21's ephemeral controls (the #31 family: a reload resets
  // them — only the selection itself persists through `lastEntry`).

  /** The account-history checkbox selection (empty = every account —
   * the backend's own rule). */
  protected readonly historyAccounts = signal<number[]>([]);
  /** The details table's closed/zero-balance filters. */
  protected readonly closedOnly = signal(false);
  protected readonly zeroOnly = signal(false);
  /** The details table's sort state (default: account name, asc). */
  protected readonly detailSort = signal<AccountDetailSort>({ column: 'name', dir: 'asc' });

  // -- Issue #23: the cash-flow grid, income-vs-expenses parity and the
  // budget pair (ADR-045) ----------------------------------------------------
  // Three folds, no new endpoint: the month-grouped activity fold
  // (the T02 request shape) drives the grid and the parity view, the
  // projection endpoint the scheduled overlay, the budget list +
  // variance service the budget pair. The refresh is the shared
  // `refreshActive()` dispatch (imperative, the ADR-017 rule).

  /** The cash-flow fold's response (month-grouped activity). */
  protected readonly cashFlow = signal<ReportActivity | null>(null);
  /** The projection overlay (only with a known account filter — the
   * projection endpoint requires an account). */
  protected readonly projection = signal<CashFlowProjection | null>(null);
  /** The income-vs-expenses fold's response (same request shape). */
  protected readonly incomeExpense = signal<ReportActivity | null>(null);
  protected readonly cfLoading = signal(false);
  protected readonly cfError = signal<string | null>(null);
  protected readonly ieLoading = signal(false);
  protected readonly ieError = signal<string | null>(null);

  /** The budget list and the selected budget's variance. */
  protected readonly budgets = signal<OwnedBudget[]>([]);
  protected readonly selectedBudgetId = signal<number | null>(null);
  protected readonly budgetVariance = signal<BudgetVariance | null>(null);
  protected readonly budgetLoading = signal(false);
  protected readonly budgetError = signal<string | null>(null);

  // -- Issue #23's derived state ---------------------------------------------

  /** The cash-flow grid: the fold's month rows bucketed over the
   * RESOLVED window (the response's `from`/`to`, not the controls —
   * an open window resolves to the ledger coverage), gap months
   * filled and partial periods flagged (the pure module's rule). */
  protected readonly cashFlowMonths = computed<readonly CashFlowGridRow[]>(() => {
    const fold = this.cashFlow();
    if (fold === null) return [];
    return buildCashFlowGrid({
      rows: fold.rows,
      from: fold.from,
      to: fold.to,
      today: todayIso(),
    });
  });

  /** The monthly chart: income / expenses / net as three series
   * (each point keyed on the month's first day — the chart's track
   * key convention; Money's signs survive: expenses stay ≤ 0). */
  protected readonly cashFlowSeries = computed<readonly ChartSeries[]>(() => {
    const months = this.cashFlowMonths();
    if (months.length === 0) return [];
    const LABELS: Readonly<Record<'income' | 'expenses' | 'net', TranslationKey>> = {
      income: 'reports.income',
      expenses: 'reports.expenses',
      net: 'reports.net',
    };
    const COLORS: Readonly<Record<'income' | 'expenses' | 'net', ChartColor>> = {
      income: 'chart-1',
      expenses: 'chart-2',
      net: 'chart-3',
    };
    const key = (field: 'income' | 'expenses' | 'net'): ChartSeries => ({
      label: this.settings.t(LABELS[field]),
      color: COLORS[field],
      points: months.map((month) => ({ date: `${month.period}-01`, value: month[field] })),
    });
    return [key('income'), key('expenses'), key('net')];
  });

  /** The projection's monthly overlay (dated items only — the
   * aggregate row is excluded by the module). */
  protected readonly projectedMonths = computed<readonly ProjectedMonth[]>(() =>
    projectMonthly(this.projection()?.items ?? []),
  );

  /** The income-vs-expenses surplus state (the raw net's sign). */
  protected readonly ieState = computed<SurplusState>(() =>
    surplusState(this.incomeExpense()?.net ?? 0),
  );

  /** The annual-report parity check: available only over an exact
   * calendar-year window with NO entity filters and NO base-currency
   * conversion (the annual report is an unconverted sum — a converted
   * fold would never match). */
  protected readonly ieReconciliation = computed<AnnualReconciliation | null>(() => {
    const fold = this.incomeExpense();
    if (fold === null) return null;
    const year = findFullYear(fold.from, fold.to);
    if (year === null) return null;
    if (
      this.accountFilter() !== null ||
      this.categoryFilter() !== null ||
      this.payeeFilter() !== null ||
      this.baseCurrency() !== null
    ) {
      return null;
    }
    const annual = this.reports().find((report) => report.year === year);
    if (annual === undefined) return null;
    return reconcileAnnual(
      { income: fold.income, expenses: fold.expenses, net: fold.net },
      annual,
    );
  });

  /** The variance rows for the shared table (the budget page's
   * merge: every budget line paired with its variance line). */
  protected readonly budgetRows = computed<readonly BudgetVarianceRow[]>(() => {
    const budget = this.selectedBudget();
    if (budget === null) return [];
    const variance = this.budgetVariance();
    const lines = variance?.items ?? [];
    return budget.items.map((item) => ({
      item,
      variance: lines.find((line) => line.item_id === item.id) ?? null,
    }));
  });

  /** The selected budget (the id selection with a first-budget
   * fallback — the load path sets it when the list arrives). */
  protected readonly selectedBudget = computed<OwnedBudget | null>(() => {
    const list = this.budgets();
    return list.find((budget) => budget.id === this.selectedBudgetId()) ?? list[0] ?? null;
  });

  // -- The monthly statement's derived state (issue #24, ADR-041) --------------

  /** The archive: the month-grouped fold's rows in reverse
   * chronological order, covered gap months filled as zero activity
   * (the pure `core/statement.ts` module owns the maths). */
  protected readonly statementArchive = computed<StatementMonth[]>(() =>
    buildStatementArchive(this.statement()?.rows ?? [], statementMonthOf(todayIso())),
  );

  /** The month the view displays: the selection, or the archive's
   * newest month when the selection is stale (a future-only ledger
   * never contains the current month — the honest fallback). */
  protected readonly statementView = computed(() => {
    const archive = this.statementArchive();
    return (
      archive.find((month) => month.period === this.statementMonth()) ??
      archive[0] ??
      null
    );
  });

  /** The month before the selected one (`null` = the archive's
   * oldest: the acceptance's unavailable history). */
  protected readonly previousStatement = computed(() => {
    const view = this.statementView();
    if (view === null) return null;
    return (
      this.statementArchive().find(
        (month) => month.period === shiftPeriod(view.period, -1),
      ) ?? null
    );
  });

  /** The month-over-month comparison (the pure module's guarded
   * percentages — a zero or negative baseline yields no percentage). */
  protected readonly statementComparison = computed(() => {
    const view = this.statementView();
    if (view === null) return null;
    return compareStatementMonths(this.previousStatement(), view);
  });

  /** The comparison's metric rows, exposed for the template's `@for`
   * (typed labels, no concatenation — the GROUP_BY_OPTIONS family). */
  protected readonly comparisonRows = computed<
    ReadonlyArray<{ key: TranslationKey; delta: StatementDelta }>
  >(() => {
    const comparison = this.statementComparison();
    if (comparison === null) return [];
    return [
      { key: 'reports.statement.totalIncome', delta: comparison.income },
      { key: 'reports.statement.totalExpenses', delta: comparison.expenses },
      { key: 'reports.statement.savings', delta: comparison.savings },
    ];
  });

  // -- Issue #25's derived breakdown state ----------------------------------

  /** The previous month's breakdown (null: the archive's oldest
   * month — the acceptance's unavailable history). */
  protected readonly prevBreakdown = computed<BreakdownMonth | null>(() => {
    const fold = this.breakdownPrev();
    const prev = this.previousStatement();
    if (fold === null || prev === null) return null;
    return buildBreakdown(prev.period, fold);
  });

  /** The selected month's breakdown. */
  protected readonly currBreakdown = computed<BreakdownMonth | null>(() => {
    const fold = this.breakdownCurr();
    const view = this.statementView();
    if (fold === null || view === null) return null;
    return buildBreakdown(view.period, fold);
  });

  /** ONE colour map over the union of both months' slices: a
   * category keeps its hue between the two pies (the acceptance's
   * "keep category colors stable between months"; the #21 deviation
   * applies — identity never rests on the hue alone). */
  protected readonly breakdownColorMap = computed(() => {
    const prev = this.prevBreakdown();
    const curr = this.currBreakdown();
    if (curr === null) return null;
    return buildStableColorMap([
      ...(prev?.slices ?? []),
      ...(prev?.others ?? []),
      ...curr.slices,
      ...curr.others,
    ]);
  });

  /** The two pies' slice inputs (the «Altre» slice carries its
   * inspectable membership; the ids embed period + category). */
  protected readonly pieSlicesPrev = computed<PieSliceInput[]>(() => {
    const month = this.prevBreakdown();
    return month === null ? [] : this.pieInputs(month);
  });
  protected readonly pieSlicesCurr = computed<PieSliceInput[]>(() => {
    const month = this.currBreakdown();
    return month === null ? [] : this.pieInputs(month);
  });

  /** The accessible per-category comparison rows (the pies' twin). */
  protected readonly categoryRows = computed<ReadonlyArray<CategoryComparisonRow>>(
    () => {
      const curr = this.currBreakdown();
      if (curr === null) return [];
      return buildCategoryComparison(this.prevBreakdown(), curr);
    },
  );

  /** The deterministic observations' material (the page formats
   * them — the module stays i18n-free). */
  protected readonly observations = computed<ReadonlyArray<BreakdownObservation>>(
    () => {
      const curr = this.currBreakdown();
      const comparison = this.statementComparison();
      if (curr === null || comparison === null) return [];
      return buildObservations(
        this.previousStatement(),
        comparison,
        this.prevBreakdown(),
        curr,
      );
    },
  );

  /** The reconciliation note's formatted anchor (|expenses| — the
   * slices sum to it exactly under the fold convention). */
  protected readonly reconciledAmount = computed(() => {
    const curr = this.currBreakdown();
    return curr === null ? '' : this.fmtAmount(curr.expensesTotal);
  });

  /** The navigation bounds: the prev/next buttons disable at the
   * archive's oldest/newest months (the acceptance's "navigate
   * previous/next without losing account scope"). */
  protected readonly canPrevStatement = computed(() => {
    const archive = this.statementArchive();
    const view = this.statementView();
    return view !== null && archive.indexOf(view) < archive.length - 1;
  });

  protected readonly canNextStatement = computed(() => {
    const archive = this.statementArchive();
    const view = this.statementView();
    return view !== null && archive.indexOf(view) > 0;
  });

  protected readonly portfolio = computed(() => portfolioValue(this.accounts()));

  /** The ISO code of the selected base currency (`null` = unconverted). */
  protected readonly baseIso = computed(() => {
    const id = this.baseCurrency();
    if (id === null) return null;
    return this.currencies().find((currency) => currency.id === id)?.iso_code ?? null;
  });

  /** Exposed for the template's `@for` (typed labels, no concatenation). */
  protected readonly groupByOptions = GROUP_BY_OPTIONS;
  protected readonly presetOptions = PRESET_OPTIONS;
  protected readonly detailColumns = DETAIL_COLUMNS;

  /**
   * The month-axis chart series (issue #18's chart/table switching:
   * the `xm-line-chart` component owns the toggle and the keyboard
   * crosshair). A category/payee axis would be a bar chart in
   * disguise, so the chart stays month-only. Money's sign convention
   * holds: expenses stay negative.
   */
  protected readonly chartSeries = computed<ChartSeries[]>(() => {
    const report = this.activity();
    if (!report || report.group_by !== 'month' || report.rows.length === 0) return [];
    return [
      {
        label: this.settings.t('reports.income'),
        color: 'chart-1',
        points: monthChartPoints(report.rows, (row) => row.income),
      },
      {
        label: this.settings.t('reports.expenses'),
        color: 'chart-2',
        points: monthChartPoints(report.rows, (row) => row.expenses),
      },
    ];
  });

  /**
   * The net-worth history's bar series (issue #20): one bar per
   * month-end snapshot, the bar's height being the net worth at
   * `as_of`. The snapshot date (not the period) is the bar's identity
   * — the partial month's capped date is the honest one.
   */
  protected readonly historyChartPoints = computed<BarPoint[]>(() => {
    const history = this.netWorthHistory();
    if (!history || history.points.length === 0) return [];
    return history.points.map((point) => ({ date: point.as_of, value: point.net_worth }));
  });

  /**
   * The snapshot's headline chart (issue #20's acceptance: the figures
   * "in a bar chart and table"): three categorical bars over the
   * report totals — the same figures the table's total row carries.
   * Without a base currency the totals are unconverted sums, plotted
   * with a null currency (the annual/portfolio precedent).
   */
  protected readonly netWorthChartPoints = computed<BarPoint[]>(() => {
    const report = this.netWorth();
    if (!report) return [];
    return [
      {
        date: 'assets',
        label: this.settings.t('reports.networth.assets'),
        value: report.assets,
      },
      {
        date: 'liabilities',
        label: this.settings.t('reports.networth.liabilities'),
        value: report.liabilities,
      },
      {
        date: 'net-worth',
        label: this.settings.t('reports.catalog.netWorth.title'),
        value: report.net_worth,
      },
    ];
  });

  /**
   * The account-history chart series (issue #21): one line per selected
   * account over the shared month-end grid. The hue cycles the four
   * validated slots (the deliberate deviation documented on
   * `CHART_COLOR_CYCLE` — identity lives in the legend/end-labels and
   * the table view). The chart carries ONE currency input, so the
   * converted figures ride `baseIso()` (null = plain decimals, the
   * annual/portfolio precedent).
   */
  protected readonly historyChartSeries = computed<ChartSeries[]>(() => {
    const history = this.acctHistory();
    if (!history) return [];
    return history.series.map((series, index) => ({
      label: series.account_name,
      color: CHART_COLOR_CYCLE[index % CHART_COLOR_CYCLE.length]!,
      points: series.points.map((point) => ({ date: point.as_of, value: point.balance })),
    }));
  });

  /**
   * The details table's rows (issue #21): the loaded accounts through
   * the two ephemeral filters, then the sort. Missing fields stay
   * missing — `xm-amount` renders `null` as an em dash, never zero.
   */
  protected readonly detailRows = computed<OwnedAccount[]>(() => {
    let list = this.accounts();
    if (this.closedOnly()) list = list.filter((account) => account.closed);
    if (this.zeroOnly()) list = list.filter((account) => account.balance === 0);
    return sortAccounts(list, this.detailSort());
  });

  /** The active-filter chips (period, the three entity filters, the
   * base currency) — the acceptance's "show reporting currency and
   * active filters". */
  protected readonly filterChips = computed<FilterChip[]>(() => {
    const chips: FilterChip[] = [];
    const preset = this.preset();
    if (preset === 'custom') {
      const from = this.activityFrom().trim();
      const to = this.activityTo().trim();
      if (from || to) {
        chips.push({ key: 'period', label: `${from || '…'} → ${to || '…'}`, missing: false, clearable: false });
      }
    } else {
      const option = PRESET_OPTIONS.find((candidate) => candidate.key === preset);
      chips.push({
        key: 'period',
        label: option ? this.settings.t(option.label) : preset,
        missing: false,
        clearable: false,
      });
    }
    const account = this.accountFilter();
    if (account !== null) {
      const found = this.accounts().find((candidate) => candidate.id === account);
      chips.push({
        key: 'account',
        label: found?.name ?? `#${account}`,
        missing: !found,
        clearable: true,
      });
    }
    const category = this.categoryFilter();
    if (category !== null) {
      const found = this.categories().find((candidate) => candidate.id === category);
      chips.push({
        key: 'category',
        label: found?.name ?? `#${category}`,
        missing: !found,
        clearable: true,
      });
    }
    const payee = this.payeeFilter();
    if (payee !== null) {
      const found = this.payees().find((candidate) => candidate.id === payee);
      chips.push({
        key: 'payee',
        label: found?.name ?? `#${payee}`,
        missing: !found,
        clearable: true,
      });
    }
    const base = this.baseCurrency();
    if (base !== null) {
      chips.push({
        key: 'baseCurrency',
        label: this.baseIso() ?? `#${base}`,
        missing: false,
        clearable: true,
      });
    }
    return chips;
  });

  /** `true` when a filter's row vanished (the ledger-switch clause). */
  protected readonly missingFilter = computed(() =>
    this.filterChips().some((chip) => chip.missing),
  );

  /** Typed-i18n kind label (template concatenation is a compile error). */
  protected kindLabel(kind: AccountKind): string {
    return this.settings.t(`accounts.kind.${kind}` as TranslationKey);
  }

  /** The active grouping axis's label (the table's first column). */
  protected axisLabel(): string {
    const option = GROUP_BY_OPTIONS.find((candidate) => candidate.key === this.groupBy());
    return option ? this.settings.t(option.label) : '';
  }

  /**
   * A flow-report row's label on the active axis. The null buckets get
   * their named empty-state labels («Senza categoria», …) — the backend
   * never invents a name for them.
   */
  protected groupLabel(row: ReportActivityRow): string {
    const axis = this.activity()?.group_by ?? this.groupBy();
    switch (axis) {
      case 'month':
        return row.period ?? '—';
      case 'category':
        return row.category_name ?? this.settings.t('reports.bucket.category');
      case 'payee':
        return row.payee_name ?? this.settings.t('reports.bucket.payee');
      case 'account':
        return row.account_name ?? this.settings.t('reports.bucket.account');
      case 'group':
        return row.group_name ?? this.settings.t('reports.bucket.group');
    }
  }

  /** The base-currency select's option label (ISO — name). */
  protected currencyLabel(currency: OwnedCurrency): string {
    return currency.iso_code ? `${currency.iso_code} — ${currency.name}` : currency.name;
  }

  constructor() {
    // The deep link wins at construction (the schedule-page pattern):
    // a known `?report=<id>` becomes the selection; an unknown id
    // keeps the persisted/default one (resolveViewState falls back).
    const deepLink = this.route.snapshot.queryParamMap.get('report');
    if (deepLink !== null && isKnownId(deepLink, this.favorites())) {
      this.lastEntry.set(deepLink);
    }
    const today = todayIso();
    this.applyViewState(
      resolveViewState(this.lastEntry(), this.favorites(), today, {
        asOf: today,
        baseCurrency: null,
      }),
    );
    this.load();
  }

  /** The page load: the five base datasets (the catalog menu, the
   * filter lists, the portfolio and the annual report all read from
   * them), then the active view's report — whose params can only be
   * validated against the lists once they exist. */
  load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    forkJoin({
      reports: this.api.ownedAnnualReports(),
      accounts: this.api.ownedAccounts(),
      currencies: this.api.ownedCurrencies(),
      categories: this.api.ownedCategories(),
      payees: this.api.ownedPayees(),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ reports, accounts, currencies, categories, payees }) => {
          this.reports.set(reports);
          this.accounts.set(accounts);
          this.currencies.set(currencies);
          this.categories.set(categories);
          this.payees.set(payees);
          this.loading.set(false);
          this.refreshActive();
        },
        error: (err: unknown) => {
          this.errorMessage.set(err instanceof Error ? err.message : String(err));
          this.loading.set(false);
        },
      });
  }

  /** Re-runs the report the active view owns (the controls only
   * dispatch to their own view's report — the base-currency bar is
   * the one page-level control that feeds both). */
  private refreshActive(): void {
    const view = this.activeView();
    if (view === 'activity') this.applyActivity();
    else if (view === 'statement') this.applyStatement();
    else if (view === 'spendlist') this.applySpendList();
    else if (view === 'position') this.applyBalances();
    else if (view === 'networth') this.applyNetWorth();
    else if (view === 'nwhistory') this.applyHistory();
    else if (view === 'acctbalances') this.applyAccountBalances();
    else if (view === 'acchistory') this.applyAccountHistory();
    else if (view === 'cashflow') this.applyCashFlow();
    else if (view === 'incomeexpense') this.applyIncomeExpense();
    else if (view === 'budget' || view === 'budgetvariance') this.applyBudget();
    // `accdetails` reads the loaded accounts list — nothing to re-run.
  }

  /** Applies a resolved view state (a selection, a favorite reopen or
   * the constructor's first resolution). The view itself is derived
   * from `lastEntry` — never a signal of its own. */
  private applyViewState(state: ViewState): void {
    this.preset.set(state.preset);
    this.activityFrom.set(state.from);
    this.activityTo.set(state.to);
    this.groupBy.set(state.groupBy);
    this.accountFilter.set(state.account);
    this.categoryFilter.set(state.category);
    this.payeeFilter.set(state.payee);
    this.asOf.set(state.asOf);
    this.baseCurrency.set(state.baseCurrency);
    // The statement always opens on the current month (the archive's
    // newest boundary): a stale selection from a previous visit must
    // not survive the view-state application.
    if (state.view === 'statement') {
      this.statementMonth.set(statementMonthOf(todayIso()));
    }
  }

  /** The menu selection (or the favorite reopen): resolve, apply,
   * persist the selection, re-run the view's report. */
  protected select(id: string): void {
    const today = todayIso();
    const state = resolveViewState(id, this.favorites(), today, {
      asOf: this.asOf(),
      baseCurrency: this.baseCurrency(),
    });
    this.lastEntry.set(id);
    this.applyViewState(state);
    this.saveOpen.set(false);
    this.refreshActive();
  }

  // -- The flow report's controls ----------------------------------------------

  protected setPreset(key: PeriodPreset): void {
    this.preset.set(key);
    if (key !== 'custom') {
      const window = resolvePresetWindow(key, todayIso());
      this.activityFrom.set(window.from);
      this.activityTo.set(window.to);
    }
    // The window controls are shared by the activity AND the
    // spendlist views (issue #22's shared filters): the reload
    // dispatches through the active view.
    this.refreshActive();
  }

  /** A manual date edit flips the preset to `custom` (the window is
   * now the user's own — a favorite saves absolute dates). The date
   * inputs are shared with the net-worth history view, so the reload
   * dispatches through the active view. */
  protected setCustomFrom(value: string): void {
    this.activityFrom.set(value);
    this.preset.set('custom');
    this.refreshActive();
  }

  protected setCustomTo(value: string): void {
    this.activityTo.set(value);
    this.preset.set('custom');
    this.refreshActive();
  }

  protected setGroupBy(axis: ReportGroupBy): void {
    this.groupBy.set(axis);
    this.applyActivity();
  }

  // The three filters feed the activity fold AND the spendlist
  // lists (the shared-filter clause): every dispatch goes through
  // the active view.
  protected setAccountFilter(id: number | null): void {
    this.accountFilter.set(id);
    this.refreshActive();
  }

  protected setCategoryFilter(id: number | null): void {
    this.categoryFilter.set(id);
    this.refreshActive();
  }

  protected setPayeeFilter(id: number | null): void {
    this.payeeFilter.set(id);
    this.refreshActive();
  }

  protected clearFilters(): void {
    this.accountFilter.set(null);
    this.categoryFilter.set(null);
    this.payeeFilter.set(null);
    // The active view owns its reload (the statement view reads the
    // same filter signals — issue #24).
    this.refreshActive();
  }

  protected clearChip(key: FilterChip['key']): void {
    switch (key) {
      case 'account':
        this.accountFilter.set(null);
        this.refreshActive();
        break;
      case 'category':
        this.categoryFilter.set(null);
        this.refreshActive();
        break;
      case 'payee':
        this.payeeFilter.set(null);
        this.refreshActive();
        break;
      case 'baseCurrency':
        this.setBaseCurrency(null);
        break;
      case 'period':
        // The period chip is informational (the date inputs own it).
        break;
    }
  }

  /** The flow report's params: the current controls, minus any filter
   * whose row vanished from the loaded lists (the ledger-switch
   * clause — the backend would fold an empty scope otherwise). */
  private buildActivityParams(): ReportActivityParams {
    const params: ReportActivityParams = { groupBy: this.groupBy() };
    const from = this.activityFrom().trim();
    const to = this.activityTo().trim();
    if (from) params.from = from;
    if (to) params.to = to;
    const account = this.accountFilter();
    if (account !== null && this.accounts().some((candidate) => candidate.id === account)) {
      params.account = account;
    }
    const category = this.categoryFilter();
    if (
      category !== null &&
      this.categories().some((candidate) => candidate.id === category)
    ) {
      params.category = category;
    }
    const payee = this.payeeFilter();
    if (payee !== null && this.payees().some((candidate) => candidate.id === payee)) {
      params.payee = payee;
    }
    const base = this.baseCurrency();
    if (base !== null) params.baseCurrency = base;
    return params;
  }

  /** Re-runs the flow report with the current controls. */
  protected applyActivity(): void {
    this.runActivity(this.buildActivityParams());
  }

  private runActivity(params: ReportActivityParams): void {
    this.activityLoading.set(true);
    this.activityError.set(null);
    this.api
      .ownedReportActivity(params)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (activity) => {
          this.activity.set(activity);
          this.activityLoading.set(false);
        },
        error: (err: unknown) => {
          this.activityError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.activityLoading.set(false);
        },
      });
  }

  // -- The monthly statement's controls ----------------------------------------

  /** Selects an archive month (the membership check clamps a stale
   * selection). The archive fold is NOT re-requested (one open-range
   * request is its single source) — but the breakdown's windowed
   * folds are month-scoped, so they refresh. The account scope
   * survives by construction (the acceptance's clause). */
  protected openStatementMonth(period: string): void {
    if (this.statementArchive().some((month) => month.period === period)) {
      this.statementMonth.set(period);
      this.refreshBreakdown();
    }
  }

  protected prevStatementMonth(): void {
    const view = this.statementView();
    if (view !== null) this.openStatementMonth(shiftPeriod(view.period, -1));
  }

  protected nextStatementMonth(): void {
    const view = this.statementView();
    if (view !== null) this.openStatementMonth(shiftPeriod(view.period, 1));
  }

  /** The statement's account filter: the same signal the flow report
   * reads (the chip and the scope are shared), but the statement's
   * own select re-runs the statement fold. */
  protected setStatementAccount(id: number | null): void {
    this.accountFilter.set(id);
    this.applyStatement();
  }

  /** The statement's params: the validated filters (the ledger-switch
   * clause — a filter whose row vanished is dropped), forced to the
   * month grouping over the ledger's whole coverage. ONE open-range
   * request is the archive's single source ("T02 actuals", ADR-041). */
  private buildStatementParams(): ReportActivityParams {
    const params: ReportActivityParams = { groupBy: 'month' };
    const account = this.accountFilter();
    if (account !== null && this.accounts().some((candidate) => candidate.id === account)) {
      params.account = account;
    }
    const category = this.categoryFilter();
    if (
      category !== null &&
      this.categories().some((candidate) => candidate.id === category)
    ) {
      params.category = category;
    }
    const payee = this.payeeFilter();
    if (payee !== null && this.payees().some((candidate) => candidate.id === payee)) {
      params.payee = payee;
    }
    const base = this.baseCurrency();
    if (base !== null) params.baseCurrency = base;
    return params;
  }

  /** Re-runs the statement fold (the archive + the comparison's
   * single request). */
  protected applyStatement(): void {
    this.runStatement(this.buildStatementParams());
  }

  private runStatement(params: ReportActivityParams): void {
    this.statementLoading.set(true);
    this.statementError.set(null);
    this.api
      .ownedReportActivity(params)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (activity) => {
          this.statement.set(activity);
          this.statementLoading.set(false);
          // The breakdown's windowed folds follow the archive (the
          // account scope is shared — the acceptance's clause).
          this.refreshBreakdown();
        },
        error: (err: unknown) => {
          this.statementError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.statementLoading.set(false);
        },
      });
  }

  /** The localized month label («dicembre 2025»): the statement's
   * month head — the one place the acceptance demands a readable
   * month (the house style keeps raw ISO for table periods). The
   * locale follows the language signal (the xm-delta LOCALES
   * precedent). */
  protected monthLabel(period: string): string {
    const [year, month] = period.split('-').map(Number);
    const locale = this.settings.language() === 'it' ? 'it-IT' : 'en-GB';
    return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(
      new Date(Date.UTC(year, month - 1, 1)),
    );
  }

  /** The month's comparison window in ISO (language-neutral — the
   * house style; the partial month's window stops at today). */
  protected statementWindowLabel(period: string): string {
    const window = statementWindow(period, todayIso());
    return `${window.from} – ${window.to}`;
  }

  /** The register deep link of a statement month (the acceptance's
   * "link summary amounts to T09" — #26's detail panel will consume
   * it): the account filter (when set) plus the month's own window. */
  protected statementRegisterQuery(period: string): Record<string, string> {
    const query: Record<string, string> = {
      from: `${period}-01`,
      to: statementWindow(period, todayIso()).to,
    };
    const account = this.accountFilter();
    if (account !== null) query['account'] = account.toString();
    return query;
  }

  // -- Issue #25's breakdown plumbing (T08) ----------------------------------

  /** Fetches the two windowed category folds (the breakdown's single
   * source). The previous month is fetched ONLY when the archive has
   * one — the `of(null)` placeholder keeps the forkJoin's shape
   * stable. The account/category/payee/base-currency scope is shared
   * with the statement fold (the acceptance's "preserve all
   * filters"). */
  protected refreshBreakdown(): void {
    const view = this.statementView();
    if (view === null) {
      this.breakdownPrev.set(null);
      this.breakdownCurr.set(null);
      return;
    }
    const prev = this.previousStatement();
    const scope = this.buildStatementParams();
    this.breakdownLoading.set(true);
    this.breakdownError.set(null);
    forkJoin({
      prev:
        prev === null
          ? of(null)
          : this.api.ownedReportActivity(this.windowedParams(scope, prev.period)),
      curr: this.api.ownedReportActivity(this.windowedParams(scope, view.period)),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ prev: prevFold, curr: currFold }) => {
          this.breakdownPrev.set(prevFold);
          this.breakdownCurr.set(currFold);
          this.breakdownLoading.set(false);
        },
        error: (err: unknown) => {
          this.breakdownError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.breakdownLoading.set(false);
        },
      });
  }

  /** One month's windowed fold params: the validated scope with the
   * category grouping forced over the month's own window (the
   * partial month stops at today — `statementWindow`). */
  private windowedParams(
    scope: ReportActivityParams,
    period: string,
  ): ReportActivityParams {
    const window = statementWindow(period, todayIso());
    return { ...scope, from: window.from, to: window.to, groupBy: 'category' };
  }

  /** The pie inputs of one month: stable-hue slices + the «Altre»
   * aggregate with its inspectable membership. The id embeds the
   * period and the category — `openSlice` re-derives the dialog
   * scope from it. */
  private pieInputs(month: BreakdownMonth): PieSliceInput[] {
    const colors = this.breakdownColorMap();
    const slices: PieSliceInput[] = month.slices.map((slice) => ({
      id: `${month.period}:${slice.categoryId ?? 'null'}`,
      kind: 'slice',
      label: this.categoryLabel(slice.categoryId, slice.name ?? '—'),
      value: slice.magnitude,
      share: slice.share,
      color: colors?.get(slice.categoryId),
    }));
    if (month.others.length > 0) {
      slices.push({
        id: `${month.period}:other`,
        kind: 'other',
        label: this.settings.t('reports.breakdown.other'),
        value: month.otherMagnitude,
        share: month.otherShare,
        members: month.others.map((other) => ({
          label: this.categoryLabel(other.categoryId, other.name ?? '—'),
          value: other.magnitude,
        })),
      });
    }
    return slices;
  }

  /** The category's display label: the review-list breadcrumb
   * idiom (`parent / child`, #31), the uncategorised bucket's key,
   * or the fold's own name for a row that vanished from the loaded
   * list. */
  protected categoryLabel(id: number | null, fallback: string): string {
    if (id === null) return this.settings.t('reports.bucket.category');
    const category = this.categories().find((candidate) => candidate.id === id);
    if (category === undefined) return fallback;
    if (category.parent_id === null) return category.name;
    const parent = this.categories().find(
      (candidate) => candidate.id === category.parent_id,
    );
    return parent === undefined ? category.name : `${parent.name} / ${category.name}`;
  }

  /** A pie/legend selection opens the detail dialog for the exact
   * month and category set (the acceptance's clause). «Altre»
   * selects its whole membership. */
  protected openSlice(slice: PieSliceInput): void {
    const period = slice.id.slice(0, 7);
    const view = this.statementView();
    if (view === null) return;
    const month =
      period === view.period ? this.currBreakdown() : this.prevBreakdown();
    if (month === null) return;
    if (slice.kind === 'other') {
      const categories = month.others.map((other) => ({
        id: other.categoryId,
        label: this.categoryLabel(other.categoryId, other.name ?? '—'),
      }));
      this.openDetail(
        period,
        `${this.monthLabel(period)} · ${this.settings.t('reports.breakdown.other')}`,
        categories,
      );
      return;
    }
    const raw = slice.id.slice(8);
    const categoryId = raw === 'null' ? null : Number(raw);
    const target = [...month.slices, ...month.others].find(
      (candidate) => candidate.categoryId === categoryId,
    );
    const label =
      target === undefined
        ? slice.label
        : this.categoryLabel(target.categoryId, target.name ?? '—');
    this.openDetail(period, label, [{ id: categoryId, label }]);
  }

  /** A comparison row opens the dialog for the selected month and
   * that one category (the accessible twin's click target). */
  protected openCategory(row: CategoryComparisonRow): void {
    const view = this.statementView();
    if (view === null) return;
    const label = this.categoryLabel(row.categoryId, row.name ?? '—');
    this.openDetail(view.period, label, [{ id: row.categoryId, label }]);
  }

  /** The category observations are buttons (they carry a target);
   * the metric/no-history/no-spending notes are plain text. */
  protected isCategoryObservation(obs: BreakdownObservation): boolean {
    return (
      obs.id === 'category-changed' ||
      obs.id === 'category-new' ||
      obs.id === 'category-discontinued'
    );
  }

  protected openCategoryObservation(obs: BreakdownObservation): void {
    const view = this.statementView();
    if (view === null) return;
    const label = this.categoryLabel(obs.categoryId, obs.name ?? '—');
    this.openDetail(view.period, label, [{ id: obs.categoryId, label }]);
  }

  /** The detail dialog: the exact month window, the validated
   * account scope and the clicked category set (#26 generalises it
   * into the reusable «Elenco operazioni»). The focus/scroll
   * restoration clause: the overlay steals focus and the dialog's
   * scroll lives inside it — the invoker's element and the page's
   * scroll position are captured before opening and restored on
   * close (the connected guard skips a re-rendered invoker). */
  private openDetail(
    period: string,
    title: string,
    categories: readonly StatementDetailCategory[],
  ): void {
    const monthWindow = statementWindow(period, todayIso());
    const scope: StatementDetailScope = {
      title,
      period,
      from: monthWindow.from,
      to: monthWindow.to,
      account: this.detailAccount(),
      categories,
    };
    const trigger = document.activeElement;
    const scrollY = window.scrollY;
    const ref = this.dialog.open(StatementDetailDialogComponent, {
      width: 'min(720px, 92vw)',
      data: scope,
    });
    ref.afterClosed().subscribe(() => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
      window.scrollTo(0, scrollY);
    });
  }

  /** The month's expense total opens the dialog over the WHOLE
   * category set of that month (the slices plus the «Altre»
   * membership — the breakdown's slices sum to |expenses| exactly,
   * so the detail's full-result subtotal reconciles with the clicked
   * measure). The total buttons under each pie are the entry
   * points. */
  protected openMonthTotal(period: string): void {
    const view = this.statementView();
    const month =
      view !== null && period === view.period
        ? this.currBreakdown()
        : this.prevBreakdown();
    if (month === null) return;
    const categories = [...month.slices, ...month.others].map((entry) => ({
      id: entry.categoryId,
      label: this.categoryLabel(entry.categoryId, entry.name ?? '—'),
    }));
    this.openDetail(
      period,
      `${this.monthLabel(period)} · ${this.settings.t('reports.breakdown.expenseTotal')}`,
      categories,
    );
  }

  /** The validated account filter (a filter whose row vanished from
   * the loaded list is dropped — the ledger-switch clause). */
  private detailAccount(): number | null {
    const account = this.accountFilter();
    return account !== null &&
      this.accounts().some((candidate) => candidate.id === account)
      ? account
      : null;
  }

  // -- The grouped spending lists (issue #22 / T05) ---------------------------

  /** Re-runs the register fold behind the spendlist view: one request
   * per selected account (or the endpoint's own «every account» when
   * none is selected), merged in the register's order by the #26
   * pure helpers. The direction filter and the grouping are computeds
   * over the merged rows — they never re-fetch. */
  protected applySpendList(): void {
    const params: OwnedTransactionParams = {};
    const from = this.activityFrom().trim();
    const to = this.activityTo().trim();
    if (from) params.from = from;
    if (to) params.to = to;
    const category = this.categoryFilter();
    if (
      category !== null &&
      this.categories().some((candidate) => candidate.id === category)
    ) {
      params.category = category;
    }
    const payee = this.payeeFilter();
    if (payee !== null && this.payees().some((candidate) => candidate.id === payee)) {
      params.payee = payee;
    }
    const selected = this.spendAccounts().filter((id) =>
      this.accounts().some((candidate) => candidate.id === id),
    );
    this.spendLoading.set(true);
    this.spendError.set(null);
    const requests =
      selected.length === 0
        ? [this.api.ownedTransactions(params)]
        : selected.map((id) =>
            this.api.ownedTransactions({ ...params, account: id }),
          );
    forkJoin(requests)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (pages) => {
          const merged = pages.flatMap((page) => page.transactions);
          this.spendMerged.set(sortDetailRows(merged, DEFAULT_DETAIL_SORT));
          this.spendTruncated.set(
            pages.some(
              (page) =>
                page.total > DETAIL_ROW_LIMIT ||
                page.transactions.length >= DETAIL_ROW_LIMIT,
            ),
          );
          this.spendPage.set(0);
          this.spendExpandedSplitId.set(null);
          this.spendLoading.set(false);
          this.loadSpendPageSplits();
        },
        error: (err: unknown) => {
          this.spendError.set(apiErrorMessage(err));
          this.spendLoading.set(false);
        },
      });
  }

  /** The account checkbox selection (empty = every account — the
   * acchistory precedent). */
  protected toggleSpendAccount(id: number, checked: boolean): void {
    this.spendAccounts.update((list) =>
      checked
        ? list.includes(id)
          ? list
          : [...list, id]
        : list.filter((candidate) => candidate !== id),
    );
    this.applySpendList();
  }

  /** The direction filter: client-side (the computeds re-filter the
   * merged rows — no re-fetch); the page and the splits reload with
   * it (imperative, the ADR-017 family). */
  protected setSpendDirection(direction: SpendingDirection): void {
    this.spendDirection.set(direction);
    this.spendPage.set(0);
    this.spendExpandedSplitId.set(null);
    this.loadSpendPageSplits();
  }

  protected prevSpendPage(): void {
    if (this.spendPage() > 0) this.goToSpendPage(this.spendPage() - 1);
  }

  protected nextSpendPage(): void {
    if (this.spendPage() < this.spendPageCount() - 1) {
      this.goToSpendPage(this.spendPage() + 1);
    }
  }

  private goToSpendPage(index: number): void {
    this.spendPage.set(index);
    this.spendExpandedSplitId.set(null);
    this.loadSpendPageSplits();
  }

  /** The current page's splits (one request per row — the #26
   * dialog's honest-empty rule: a failure leaves the markers absent,
   * never the list broken). Imperative call sites: the load, every
   * page change and the direction filter. */
  protected loadSpendPageSplits(): void {
    const rows = this.spendPageRows();
    if (rows.length === 0) {
      this.spendSplitsByTx.set(new Map());
      this.spendSplitsLoading.set(false);
      return;
    }
    this.spendSplitsLoading.set(true);
    forkJoin(
      rows.map((row) => this.api.transactionSplits(row.id)),
    )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (splits) => {
          const map = new Map<number, readonly TransactionSplit[]>();
          splits.forEach((list, index) => {
            map.set(rows[index].id, list);
          });
          this.spendSplitsByTx.set(map);
          this.spendSplitsLoading.set(false);
        },
        error: () => {
          this.spendSplitsByTx.set(new Map());
          this.spendSplitsLoading.set(false);
        },
      });
  }

  /** The splits of one transaction (empty when none — no marker). */
  protected spendSplitsOf(id: number): readonly TransactionSplit[] {
    return this.spendSplitsByTx().get(id) ?? [];
  }

  protected toggleSpendSplits(id: number): void {
    this.spendExpandedSplitId.update((current) => (current === id ? null : id));
  }

  /** A row opens the original register entry (the #26 dialog's rule —
   * the row's account plus its own date; the undated sentinel keeps
   * the window). */
  protected openSpendRegister(row: OwnedTransaction): void {
    const query: Record<string, string> = {
      account: row.account_id.toString(),
      from: row.date ?? this.activityFrom().trim(),
      to: row.date ?? this.activityTo().trim(),
    };
    void this.router.navigate(['/transactions'], { queryParams: query });
  }

  /** The group heading's amounts in the group's own single currency
   * (the `singleCurrencyIso` rule of the spending-list module — mixed
   * groups fall back to the plain decimal). */
  protected fmtGroupAmount(value: number, iso: string | null): string {
    const locale = this.settings.language() === 'it' ? 'it-IT' : 'en-GB';
    if (iso !== null) {
      try {
        return regroup(
          new Intl.NumberFormat(locale, {
            style: 'currency',
            currency: iso,
            useGrouping: true,
          }).format(value),
          locale,
        );
      } catch {
        // Non-ISO code: fall through to the plain decimal.
      }
    }
    return regroup(
      new Intl.NumberFormat(locale, {
        style: 'decimal',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
        useGrouping: true,
      }).format(value),
      locale,
    );
  }

  /** The activity table's share column (issue #22): the row's expense
   * magnitude over the report's total expense — a DEFINED denominator
   * (the acceptance's clause): both sums are ≤ 0, so the ratio is
   * positive; a zero denominator yields «—». */
  protected shareText(row: ReportActivityRow, report: ReportActivity): string {
    return this.fmtShare(sharePercent(row.expenses, report.expenses));
  }

  /** The total row's share (always 100 % when the denominator is
   * defined — the column's own reconciliation). */
  protected totalShareText(report: ReportActivity): string {
    return this.fmtShare(sharePercent(report.expenses, report.expenses));
  }

  private fmtShare(share: number | null): string {
    if (share === null) return '—';
    const locale = this.settings.language() === 'it' ? 'it-IT' : 'en-GB';
    return new Intl.NumberFormat(locale, {
      style: 'percent',
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(share);
  }

  /** The active axis of the flow report: the category/payee entries
   * open their exact contributing rows in the T09 dialog (the
   * acceptance's clause); any other axis leaves the rows plain. */
  protected activityRowAxis(): 'category' | 'payee' | null {
    const axis = this.groupBy();
    return axis === 'category' || axis === 'payee' ? axis : null;
  }

  /** Opens the T09 «Elenco operazioni» dialog for one activity row:
   * the exact period window and the clicked group (the fold's own
   * name for a group that vanished from the loaded lists). The focus/
   * scroll restoration is the #26 rule. */
  protected openActivityDetail(row: ReportActivityRow, report: ReportActivity): void {
    const axis = this.groupBy();
    if (axis !== 'category' && axis !== 'payee') return;
    const id = axis === 'category' ? row.category_id : row.payee_id;
    const label = this.groupLabel(row);
    const from = this.activityFrom().trim();
    const to = this.activityTo().trim();
    const preset = this.preset();
    const option = PRESET_OPTIONS.find((candidate) => candidate.key === preset);
    const period = option ? this.settings.t(option.label) : '';
    const scope: StatementDetailScope = {
      title: label,
      period,
      from,
      to,
      account: this.detailAccount(),
      categories: [{ id, label }],
      axis,
    };
    const trigger = document.activeElement;
    const scrollY = window.scrollY;
    const ref = this.dialog.open(StatementDetailDialogComponent, {
      width: 'min(720px, 92vw)',
      data: scope,
    });
    ref.afterClosed().subscribe(() => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
      window.scrollTo(0, scrollY);
    });
  }

  /** The observation sentence's percentage suffix (` (+12,5 %)` or
   * '' when the guard yielded no percentage — "without dividing by
   * zero"). */
  private fmtPctText(value: number | null): string {
    if (value === null) return '';
    const locale = this.settings.language() === 'it' ? 'it-IT' : 'en-GB';
    return ` (${new Intl.NumberFormat(locale, {
      style: 'percent',
      maximumFractionDigits: 1,
      signDisplay: 'exceptZero',
    }).format(value / 100)})`;
  }

  /** Currency formatting — the `xm-amount` idiom (locale + regroup +
   * the RangeError fallback for non-ISO codes), for the observation
   * sentences and the reconciliation note. */
  protected fmtAmount(value: number): string {
    const locale = this.settings.language() === 'it' ? 'it-IT' : 'en-GB';
    const currency = this.baseIso();
    if (currency !== null) {
      try {
        return regroup(
          new Intl.NumberFormat(locale, {
            style: 'currency',
            currency,
            useGrouping: true,
          }).format(value),
          locale,
        );
      } catch {
        // Non-ISO code: fall through to the plain decimal.
      }
    }
    return regroup(
      new Intl.NumberFormat(locale, {
        style: 'decimal',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
        useGrouping: true,
      }).format(value),
      locale,
    );
  }

  /** The localized observation text (the module stays i18n-free; the
   * keys carry the `{amount}`/`{pct}`/`{name}`/`{delta}` slots —
   * `translate()` substitutes single-brace placeholders). */
  protected observationText(obs: BreakdownObservation): string {
    const amount = obs.amount === null ? '' : this.fmtAmount(obs.amount);
    const pct = this.fmtPctText(obs.pct);
    const name = this.categoryLabel(obs.categoryId, obs.name ?? '—');
    const t = (key: TranslationKey, params?: Record<string, string>): string =>
      this.settings.t(key, params);
    switch (obs.id) {
      case 'no-history':
        return t('reports.breakdown.obs.noHistory');
      case 'no-spending':
        return t('reports.breakdown.obs.noSpending');
      case 'income-up':
        return t('reports.breakdown.obs.incomeUp', { amount, pct });
      case 'income-down':
        return t('reports.breakdown.obs.incomeDown', { amount, pct });
      case 'income-flat':
        return t('reports.breakdown.obs.incomeFlat');
      case 'savings-up':
        return t('reports.breakdown.obs.savingsUp', { amount, pct });
      case 'savings-down':
        return t('reports.breakdown.obs.savingsDown', { amount, pct });
      case 'savings-flat':
        return t('reports.breakdown.obs.savingsFlat');
      case 'category-changed':
        return t('reports.breakdown.obs.categoryChanged', { name, delta: amount, pct });
      case 'category-new':
        return t('reports.breakdown.obs.categoryNew', { name, amount });
      case 'category-discontinued':
        return t('reports.breakdown.obs.categoryDiscontinued', { name, amount });
    }
  }

  // -- The position report's controls -------------------------------------------

  /** The as-of control is shared with the net-worth snapshot view,
   * so the reload dispatches through the active view. */
  protected setAsOf(value: string): void {
    this.asOf.set(value);
    this.refreshActive();
  }

  /** Re-runs the position report with the current controls. */
  protected applyBalances(): void {
    const asOf = this.asOf().trim();
    if (!asOf) {
      // A cleared date has no meaning for a position report: drop the
      // result instead of asking the backend for a missing as-of (the
      // endpoint 400s on an empty one).
      this.balances.set(null);
      this.balancesError.set(null);
      return;
    }
    const params: ReportBalancesParams = { asOf };
    const base = this.baseCurrency();
    if (base !== null) params.baseCurrency = base;
    this.runBalances(params);
  }

  private runBalances(params: ReportBalancesParams): void {
    this.balancesLoading.set(true);
    this.balancesError.set(null);
    this.api
      .ownedReportBalances(params)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (balances) => {
          this.balances.set(balances);
          this.balancesLoading.set(false);
        },
        error: (err: unknown) => {
          this.balancesError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.balancesLoading.set(false);
        },
      });
  }

  // -- The net-worth snapshot's controls (issue #20) ---------------------------

  /** Re-runs the net-worth snapshot with the current controls. */
  protected applyNetWorth(): void {
    const asOf = this.asOf().trim();
    if (!asOf) {
      // Same guard as the position report: a cleared date has no
      // meaning for a snapshot (the endpoint 400s on an empty one).
      this.netWorth.set(null);
      this.nwError.set(null);
      return;
    }
    const params: ReportNetWorthParams = { asOf };
    const base = this.baseCurrency();
    if (base !== null) params.baseCurrency = base;
    this.runNetWorth(params);
  }

  private runNetWorth(params: ReportNetWorthParams): void {
    this.nwLoading.set(true);
    this.nwError.set(null);
    this.api
      .ownedReportNetWorth(params)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (report) => {
          this.netWorth.set(report);
          this.nwLoading.set(false);
        },
        error: (err: unknown) => {
          this.nwError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.nwLoading.set(false);
        },
      });
  }

  /** The history bar's deep link (issue #20's acceptance: "open the
   * snapshot for a selected bar"): the bar's date IS the snapshot's
   * as-of date — set it, then select the snapshot entry (the
   * selection persists through `lastEntry` like any menu pick, and
   * `select`'s keep-values carry the new as-of into the request). */
  protected openSnapshotAt(date: string): void {
    this.asOf.set(date);
    this.select('net-worth');
  }

  /** Re-runs the net-worth history with the current controls. The
   * history view shares the page's period inputs: an empty `to` falls
   * back to today (the endpoint requires it), an empty `from` omits
   * the param (the backend resolves the ledger's coverage start). */
  protected applyHistory(): void {
    const to = this.activityTo().trim() || todayIso();
    const params: ReportNetWorthHistoryParams = { to };
    const from = this.activityFrom().trim();
    if (from) params.from = from;
    const base = this.baseCurrency();
    if (base !== null) params.baseCurrency = base;
    this.runHistory(params);
  }

  private runHistory(params: ReportNetWorthHistoryParams): void {
    this.nwhLoading.set(true);
    this.nwhError.set(null);
    this.api
      .ownedReportNetWorthHistory(params)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (history) => {
          this.netWorthHistory.set(history);
          this.nwhLoading.set(false);
        },
        error: (err: unknown) => {
          this.nwhError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.nwhLoading.set(false);
        },
      });
  }

  /** The shared base-currency selector feeds the ACTIVE view's report
   * (the annual view converts nothing; switching views re-runs with
   * the current selection). */
  protected setBaseCurrency(id: number | null): void {
    this.baseCurrency.set(id);
    this.refreshActive();
  }

  // -- The account reports (issue #21) ------------------------------------------

  /** The account-balances report's group label (the typed-const
   * pattern — a template concatenation would be the TS2345 trap). */
  protected balanceGroupLabel(group: AccountBalanceGroup): string {
    const option = BALANCE_GROUP_LABELS.find((candidate) => candidate.key === group);
    return option ? this.settings.t(option.label) : group;
  }

  /** Re-runs the account-balances report with the current controls
   * (the same as-of guard as the position report: a cleared date has
   * no meaning for a snapshot — the endpoint 400s on an empty one). */
  protected applyAccountBalances(): void {
    const asOf = this.asOf().trim();
    if (!asOf) {
      this.acctBalances.set(null);
      this.abError.set(null);
      return;
    }
    const params: ReportAccountBalancesParams = { asOf };
    const base = this.baseCurrency();
    if (base !== null) params.baseCurrency = base;
    this.runAccountBalances(params);
  }

  private runAccountBalances(params: ReportAccountBalancesParams): void {
    this.abLoading.set(true);
    this.abError.set(null);
    this.api
      .ownedReportAccountBalances(params)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (report) => {
          this.acctBalances.set(report);
          this.abLoading.set(false);
        },
        error: (err: unknown) => {
          this.abError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.abLoading.set(false);
        },
      });
  }

  /** Toggles one account in the history selection and re-runs the
   * report (empty selection = every account, the backend's rule). */
  protected toggleHistoryAccount(id: number, checked: boolean): void {
    this.historyAccounts.update((list) =>
      checked ? [...list, id] : list.filter((candidate) => candidate !== id),
    );
    this.applyAccountHistory();
  }

  /** Re-runs the account-history report. It shares the page's period
   * inputs: an empty `to` falls back to today (the endpoint requires
   * it), an empty `from` omits the param (the backend resolves the
   * ledger's coverage start). The selection is filtered against the
   * loaded accounts (a stale id would 400 — the ledger-switch clause). */
  protected applyAccountHistory(): void {
    const to = this.activityTo().trim() || todayIso();
    const params: ReportAccountHistoryParams = { to };
    const from = this.activityFrom().trim();
    if (from) params.from = from;
    const known = new Set(this.accounts().map((account) => account.id));
    const selected = this.historyAccounts().filter((id) => known.has(id));
    if (selected.length > 0) params.accounts = selected;
    const base = this.baseCurrency();
    if (base !== null) params.baseCurrency = base;
    this.runAccountHistory(params);
  }

  private runAccountHistory(params: ReportAccountHistoryParams): void {
    this.ahLoading.set(true);
    this.ahError.set(null);
    this.api
      .ownedReportAccountHistory(params)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (history) => {
          this.acctHistory.set(history);
          this.ahLoading.set(false);
        },
        error: (err: unknown) => {
          this.ahError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.ahLoading.set(false);
        },
      });
  }

  /** The register deep link of a history point (the acceptance's
   * "selecting a period opens the corresponding register"): the
   * account filter plus the month's own window (from the 1st to the
   * point's snapshot date). */
  protected registerQuery(
    series: AccountHistorySeries,
    point: AccountHistoryPoint,
  ): Record<string, string> {
    return {
      account: series.account_id.toString(),
      from: `${point.period}-01`,
      to: point.as_of,
    };
  }

  /** The details table's header sort toggle: a different column starts
   * ascending, the active one flips direction. */
  protected toggleSort(column: AccountDetailColumn): void {
    this.detailSort.update((current) =>
      current.column === column
        ? { column, dir: current.dir === 'asc' ? 'desc' : 'asc' }
        : { column, dir: 'asc' },
    );
  }

  /** The active column's direction word (the sort button's aria-label
   * suffix — the typed keys, never a concatenation in the template). */
  protected sortDirectionLabel(): string {
    return this.detailSort().dir === 'asc'
      ? this.settings.t('reports.accdetails.sortAsc')
      : this.settings.t('reports.accdetails.sortDesc');
  }

  // -- Issue #23: the cash-flow grid, the parity view and the budget
  // pair (ADR-045) ---------------------------------------------------------------

  /** The cash-flow fold's params: the shared validated filters forced
   * to the month grouping (the statement's open-range pattern — the
   * fold's own `from`/`to` may be null for an open window, and the
   * grid reads the RESOLVED window from the response). */
  private buildCashFlowParams(): ReportActivityParams {
    return { ...this.buildActivityParams(), groupBy: 'month' };
  }

  /** Re-runs the cash-flow fold, then chains the projection overlay
   * (only when an account filter survives the ledger-switch clause
   * and the resolved window is non-empty — the endpoint requires an
   * account). */
  protected applyCashFlow(): void {
    this.cfLoading.set(true);
    this.cfError.set(null);
    this.projection.set(null);
    this.api
      .ownedReportActivity(this.buildCashFlowParams())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (fold) => {
          this.cashFlow.set(fold);
          this.cfLoading.set(false);
          this.loadProjection(fold);
        },
        error: (err: unknown) => {
          this.cfError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.cfLoading.set(false);
        },
      });
  }

  private loadProjection(fold: ReportActivity): void {
    const account = this.accountFilter();
    if (account === null || fold.from === null || fold.to === null) return;
    if (!this.accounts().some((candidate) => candidate.id === account)) return;
    this.api
      .ownedProjection(account, fold.from, fold.to)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        // A failed projection is an honest absence (the hint
        // renders), never a fold failure.
        next: (projection) => this.projection.set(projection),
        error: () => this.projection.set(null),
      });
  }

  /** Re-runs the income-vs-expenses fold (the same month-grouped
   * request shape; the grid/parity views never chain anything). */
  protected applyIncomeExpense(): void {
    this.ieLoading.set(true);
    this.ieError.set(null);
    this.api
      .ownedReportActivity(this.buildCashFlowParams())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (fold) => {
          this.incomeExpense.set(fold);
          this.ieLoading.set(false);
        },
        error: (err: unknown) => {
          this.ieError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.ieLoading.set(false);
        },
      });
  }

  /** The budget pair's list: loads it once, keeps the current
   * selection when it survives, falls back to the first budget —
   * then the variance service runs for it. */
  protected applyBudget(): void {
    this.budgetLoading.set(true);
    this.budgetError.set(null);
    this.api
      .ownedBudgets()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (list) => {
          this.budgets.set(list);
          const keep = list.some((budget) => budget.id === this.selectedBudgetId());
          if (!keep && list.length > 0) this.selectedBudgetId.set(list[0]!.id);
          this.budgetLoading.set(false);
          this.loadBudgetVariance();
        },
        error: (err: unknown) => {
          this.budgetError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.budgetLoading.set(false);
        },
      });
  }

  /** The variance service for the selected budget (the budget page's
   * exact pattern): a budget WITHOUT a bounded period still gets the
   * call — the service reports `months: null` and the shared table
   * falls back to the plan-only note (the acceptance clause). */
  private loadBudgetVariance(): void {
    const budget = this.selectedBudget();
    if (budget === null) {
      this.budgetVariance.set(null);
      return;
    }
    this.api
      .ownedBudgetVariance(budget.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (variance) => this.budgetVariance.set(variance),
        error: () => this.budgetVariance.set(null),
      });
  }

  /** The parity view's register deep link (the contributing entries):
   * the fold's RESOLVED window plus the surviving account filter. */
  protected ieRegisterQuery(): Record<string, string> {
    const fold = this.incomeExpense();
    const query: Record<string, string> = {};
    if (fold !== null && fold.from !== null) query['from'] = fold.from;
    if (fold !== null && fold.to !== null) query['to'] = fold.to;
    const account = this.accountFilter();
    if (account !== null) query['account'] = account.toString();
    return query;
  }

  /** The variance view's budget selector. */
  protected selectReportBudget(id: number): void {
    this.selectedBudgetId.set(id);
    this.loadBudgetVariance();
  }

  /** The budget's display name (the budget page's `budgetLabel`,
   * shared convention: an uninterpretable source name falls back). */
  protected budgetLabel(budget: OwnedBudget): string {
    if (budget.name !== null && budget.name.length > 0) return budget.name;
    return this.settings.t('budget.fallbackName', { n: budget.id.toString() });
  }

  // -- The favorites (issue #18) ------------------------------------------------

  protected openSave(): void {
    this.saveName.set('');
    this.saveError.set(null);
    this.saveOpen.set(true);
  }

  protected closeSave(): void {
    this.saveOpen.set(false);
    this.saveError.set(null);
  }

  /** Saves the current view's controls under a name (case-insensitive
   * duplicate guard, the #37 currency pattern). The snapshot keeps
   * the **preset** so relative windows roll forward on reopen. */
  protected saveFavorite(): void {
    const name = this.saveName().trim();
    if (!name) {
      this.saveError.set(this.settings.t('reports.favorites.emptyName'));
      return;
    }
    const lower = name.toLowerCase();
    const duplicate = this.favorites().some(
      (candidate) => candidate.name.trim().toLowerCase() === lower,
    );
    if (duplicate) {
      this.saveError.set(this.settings.t('reports.favorites.duplicate'));
      return;
    }
    const account = this.accountFilter();
    const category = this.categoryFilter();
    const payee = this.payeeFilter();
    const base = this.baseCurrency();
    const from = this.activityFrom().trim();
    const to = this.activityTo().trim();
    const asOf = this.asOf().trim();
    const favorite: FavoriteReport = {
      id: newFavoriteId(),
      name,
      entryId: this.activeEntry().id,
      preset: this.preset(),
      groupBy: this.groupBy(),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(account !== null ? { account } : {}),
      ...(category !== null ? { category } : {}),
      ...(payee !== null ? { payee } : {}),
      ...(asOf ? { asOf } : {}),
      ...(base !== null ? { baseCurrency: base } : {}),
    };
    this.favorites.update((list) => [...list, favorite]);
    this.saveOpen.set(false);
    this.notify(this.settings.t('reports.favorites.saved'));
  }

  /** Removes a favorite through D11 (the direct row-level action);
   * removing the active one falls back to the default entry. */
  protected removeFavorite(favorite: FavoriteReport): void {
    this.confirm
      .confirm({
        title: this.settings.t('reports.favorites.removeTitle'),
        message: this.settings.t('reports.favorites.removeMessage', { name: favorite.name }),
        icon: 'delete',
        confirmLabel: this.settings.t('reports.favorites.removeLabel'),
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.favorites.update((list) => list.filter((candidate) => candidate.id !== favorite.id));
        this.notify(this.settings.t('reports.favorites.removed'));
        if (this.lastEntry() === favorite.id) this.select(DEFAULT_ENTRY_ID);
      });
  }

  private notify(message: string): void {
    this.snackbar.open(message, this.settings.t('common.ok'), {
      duration: 4000,
      panelClass: 'xm-snackbar',
    });
  }
}