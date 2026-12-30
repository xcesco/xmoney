import {
  HttpClientTestingModule,
  HttpTestingController,
  TestRequest,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, WritableSignal } from '@angular/core';
import { ActivatedRoute, provideRouter } from '@angular/router';

import {
  AccountKind,
  AnnualReport,
  BudgetVariance,
  CashFlowProjection,
  OwnedAccount,
  OwnedBudget,
  OwnedBudgetItem,
  OwnedCategory,
  OwnedCurrency,
  OwnedPayee,
  OwnedTransaction,
  OwnedTransactionPage,
  ReportAccountBalances,
  ReportAccountHistory,
  ReportActivity,
  ReportActivityRow,
  ReportBalances,
  ReportGroupBy,
  ReportNetWorth,
  ReportNetWorthHistory,
  ReportNetWorthRow,
  TransactionSplit,
} from '../../core/models';
import { entryOf, type FavoriteReport, type PeriodPreset } from '../../core/report-catalog';
import { shiftPeriod, statementMonthOf } from '../../core/statement';
import { shiftMonths } from '../../core/period';
import { type SpendingDirection } from '../../core/spending-list';
import { type ChartSeries } from '../../ui/line-chart.component';
import {
  DETAIL_PAGE_SIZE,
  DETAIL_ROW_LIMIT,
} from './statement-detail-dialog.component';
import {
  type AccountDetailColumn,
  type AccountDetailSort,
  latestReport,
  portfolioValue,
  ReportsComponent,
  sortAccounts,
} from './reports.component';

// --- Fixtures ---------------------------------------------------------------

const ANNUAL: AnnualReport[] = [
  { year: 2026, operations: 432, income: 46350.24, expenses: -15571.33, net: 30778.91 },
  { year: 2025, operations: 380, income: 44000, expenses: -16000, net: 28000 },
];

function account(overrides: Partial<OwnedAccount> & Pick<OwnedAccount, 'id' | 'name'>): OwnedAccount {
  return {
    source_id: overrides.id,
    currency_id: 43,
    currency_owned_id: 43,
    currency_iso: 'EUR',
    account_kind: 'bank',
    institution: null,
    customer_ref: null,
    credit_limit: null,
    opening_balance: null,
    icon_id: null,
    icon_color: null,
    closed: false,
    closed_on: null,
    balance: 0,
    transactions: 0,
    ...overrides,
  };
}

const ACCOUNTS: OwnedAccount[] = [
  account({ id: 1, name: 'Conto test', balance: 1439.75, transactions: 4 }),
  account({ id: 3, name: 'Titoli', account_kind: 'investment', balance: 5000, transactions: 2 }),
];

const CURRENCIES: OwnedCurrency[] = [
  { id: 43, source_id: 43, name: 'Euro', iso_code: 'EUR', symbol: '€', account_count: 2 },
  { id: 51, source_id: 51, name: 'Dollari', iso_code: 'USD', symbol: '$', account_count: 0 },
];

function category(overrides: Partial<OwnedCategory> & Pick<OwnedCategory, 'id' | 'name'>): OwnedCategory {
  return {
    source_id: overrides.id,
    parent_id: null,
    level: 0,
    tax: false,
    group_id: null,
    transaction_count: 0,
    ...overrides,
  };
}

const CATEGORIES: OwnedCategory[] = [
  category({ id: 7, name: 'Stipendio' }),
  category({ id: 12, name: 'Alimentari' }),
];

function payee(overrides: Partial<OwnedPayee> & Pick<OwnedPayee, 'id' | 'name'>): OwnedPayee {
  return {
    source_id: overrides.id,
    hidden: false,
    transaction_count: 0,
    ...overrides,
  };
}

const PAYEES: OwnedPayee[] = [
  payee({ id: 21, name: 'Supermercato' }),
  payee({ id: 22, name: 'Datore di lavoro' }),
];

// --- The register fold behind the spendlist views (issue #22) ------------------

const TX_URL = '/api/v1/owned/transactions';

function tx(id: number, overrides: Partial<OwnedTransaction> = {}): OwnedTransaction {
  return {
    id,
    source_id: null,
    account_id: 1,
    account_name: 'Conto test',
    currency_iso: 'EUR',
    category_id: 12,
    category_name: 'Alimentari',
    payee_id: 21,
    payee_name: 'Supermercato',
    date: '2026-01-15',
    amount: -50,
    vat: null,
    memo: null,
    status: 'uncleared',
    transfer: null,
    classification_1_id: null,
    classification_2_id: null,
    ...overrides,
  };
}

function txPage(rows: OwnedTransaction[], total = rows.length): OwnedTransactionPage {
  return { transactions: rows, total, limit: DETAIL_ROW_LIMIT, offset: 0 };
}

function split(
  id: number,
  transactionId: number,
  overrides: Partial<TransactionSplit> = {},
): TransactionSplit {
  return {
    id,
    transaction_id: transactionId,
    category_id: 12,
    category_name: 'Alimentari',
    amount: -25,
    memo: null,
    ...overrides,
  };
}

/** The default ledger: two Alimentari expenses, one Stipendio income
 * on a SECOND account and one uncategorised transfer leg — the null
 * bucket and the transfer identification in a single fixture. */
const TX_ROWS: OwnedTransaction[] = [
  tx(1, { date: '2026-01-20', amount: -80, memo: 'Spesa settimanale' }),
  tx(2, { date: '2026-01-10', amount: -30 }),
  tx(3, {
    date: '2026-01-05',
    amount: 2000,
    account_id: 3,
    account_name: 'Titoli',
    category_id: 7,
    category_name: 'Stipendio',
    payee_id: 22,
    payee_name: 'Datore di lavoro',
  }),
  tx(4, {
    date: '2026-01-25',
    amount: -15,
    category_id: null,
    category_name: null,
    payee_id: null,
    payee_name: null,
    transfer: { transaction_id: 99, account_name: 'Titoli' },
  }),
];

/** The per-page splits requests (the #26 dialog's helper, mirrored):
 * `match` splices them out of `open` so the throwing `verify()` stays
 * honest. */
function drainSplits(
  http: HttpTestingController,
  byId: ReadonlyMap<number, readonly TransactionSplit[]> = new Map(),
): void {
  for (const req of http.match((r) => r.url.includes('/splits'))) {
    const id = Number(req.request.url.split('/').at(-2));
    req.flush(byId.get(id) ?? []);
  }
}

function activityRow(overrides: Partial<ReportActivityRow>): ReportActivityRow {
  return {
    period: null,
    category_id: null,
    category_name: null,
    payee_id: null,
    payee_name: null,
    account_id: null,
    account_name: null,
    group_id: null,
    group_name: null,
    income: 0,
    expenses: 0,
    net: 0,
    operations: 0,
    ...overrides,
  };
}

/** The default flow report (group by month, no base currency). */
const ACTIVITY: ReportActivity = {
  group_by: 'month',
  from: null,
  to: null,
  base_currency_id: null,
  rows: [
    activityRow({ period: '2026-01', income: 2000, expenses: -110, net: 1890, operations: 3 }),
  ],
  income: 2000,
  expenses: -110,
  net: 1890,
  operations: 3,
  undated_operations: 1,
  transfer_operations: 2,
  complete: true,
  currency_subtotals: [
    { currency_id: 43, currency_iso: 'EUR', income: 2000, expenses: -110, net: 1890, operations: 3 },
  ],
};

/** The same ledger grouped by category over a one-month window. */
const ACTIVITY_BY_CATEGORY: ReportActivity = {
  group_by: 'category',
  from: '2026-01-01',
  to: '2026-01-31',
  base_currency_id: null,
  rows: [
    activityRow({
      category_id: 7,
      category_name: 'Stipendio',
      income: 2000,
      expenses: 0,
      net: 2000,
      operations: 1,
    }),
    activityRow({ income: 0, expenses: -110, net: -110, operations: 2 }),
  ],
  income: 2000,
  expenses: -110,
  net: 1890,
  operations: 3,
  undated_operations: 0,
  transfer_operations: 0,
  complete: true,
  currency_subtotals: [],
};

/** The same ledger grouped by payee over the same window (the
 * «Suddivisione spese» entry's fold). */
const ACTIVITY_BY_PAYEE: ReportActivity = {
  group_by: 'payee',
  from: '2026-01-01',
  to: '2026-01-31',
  base_currency_id: null,
  rows: [
    activityRow({
      payee_id: 21,
      payee_name: 'Supermercato',
      income: 0,
      expenses: -110,
      net: -110,
      operations: 2,
    }),
    activityRow({ income: 0, expenses: -15, net: -15, operations: 1 }),
  ],
  income: 0,
  expenses: -125,
  net: -125,
  operations: 3,
  undated_operations: 0,
  transfer_operations: 0,
  complete: true,
  currency_subtotals: [],
};

/** The converted view (USD base): incomplete, subtotals unconverted. */
const ACTIVITY_USD: ReportActivity = {
  group_by: 'month',
  from: null,
  to: null,
  base_currency_id: 51,
  rows: [
    activityRow({ period: '2026-01', income: 1000, expenses: -55, net: 945, operations: 3 }),
  ],
  income: 1000,
  expenses: -55,
  net: 945,
  operations: 3,
  undated_operations: 1,
  transfer_operations: 2,
  complete: false,
  currency_subtotals: [
    { currency_id: 43, currency_iso: 'EUR', income: 2000, expenses: -110, net: 1890, operations: 3 },
  ],
};

const BALANCES: ReportBalances = {
  as_of: '2026-12-30',
  base_currency_id: null,
  complete: true,
  rows: [
    {
      account_id: 1,
      account_name: 'Conto test',
      account_kind: 'bank' as AccountKind,
      currency_id: 43,
      currency_iso: 'EUR',
      closed: false,
      balance: 1439.75,
      balance_base: null,
    },
    {
      account_id: 3,
      account_name: 'Titoli',
      account_kind: 'investment' as AccountKind,
      currency_id: 43,
      currency_iso: 'EUR',
      closed: true,
      balance: 5000,
      balance_base: null,
    },
  ],
};

/** The converted position report (USD base): one rate resolves, one not. */
const BALANCES_USD: ReportBalances = {
  as_of: '2026-12-30',
  base_currency_id: 51,
  complete: false,
  rows: [
    {
      account_id: 1,
      account_name: 'Conto test',
      account_kind: 'bank' as AccountKind,
      currency_id: 43,
      currency_iso: 'EUR',
      closed: false,
      balance: 1439.75,
      balance_base: 719.88,
    },
    {
      account_id: 3,
      account_name: 'Titoli',
      account_kind: 'investment' as AccountKind,
      currency_id: 43,
      currency_iso: 'EUR',
      closed: true,
      balance: 5000,
      balance_base: null,
    },
  ],
};

/** The replay at an earlier date. */
const BALANCES_JAN: ReportBalances = {
  as_of: '2026-01-31',
  base_currency_id: null,
  complete: true,
  rows: [
    {
      account_id: 1,
      account_name: 'Conto test',
      account_kind: 'bank' as AccountKind,
      currency_id: 43,
      currency_iso: 'EUR',
      closed: false,
      balance: 5799.5,
      balance_base: null,
    },
  ],
};

const ACTIVITY_EMPTY: ReportActivity = {
  group_by: 'month',
  from: null,
  to: null,
  base_currency_id: null,
  rows: [],
  income: 0,
  expenses: 0,
  net: 0,
  operations: 0,
  undated_operations: 0,
  transfer_operations: 0,
  complete: true,
  currency_subtotals: [],
};

const BALANCES_EMPTY: ReportBalances = {
  as_of: '2026-12-30',
  base_currency_id: null,
  complete: true,
  rows: [],
};

// -- The breakdown's windowed folds (issue #25) --------------------------------

/** Builds the ReportActivity shape from category rows (the fold's
 * `from`/`to` are irrelevant — the component derives the windows and
 * `buildBreakdown` reads only rows + expenses). */
function bdFold(rows: ReportActivityRow[]): ReportActivity {
  return {
    group_by: 'category',
    from: null,
    to: null,
    base_currency_id: null,
    rows,
    income: rows.reduce((sum, row) => sum + row.income, 0),
    expenses: rows.reduce((sum, row) => sum + row.expenses, 0),
    net: rows.reduce((sum, row) => sum + row.net, 0),
    operations: rows.reduce((sum, row) => sum + row.operations, 0),
    undated_operations: 0,
    transfer_operations: 0,
    complete: true,
    currency_subtotals: [],
  };
}

/** The selected month's fold: four spending categories — two big
 * ones (kept as slices) and two small ones (15,00 each, within the
 * 10% «Altre» budget of 380,00 = 38,00 → 30,00 fits) — plus a
 * refund bucket (Stipendio: no expense leg, positive net). The
 * top-level expenses reconcile exactly (|−380| = 250+100+15+15). */
const BD_CURR: ReportActivity = bdFold([
  activityRow({ category_id: 12, category_name: 'Alimentari', expenses: -250, net: -250, operations: 3 }),
  activityRow({ category_id: 13, category_name: 'Affitti', expenses: -100, net: -100, operations: 1 }),
  activityRow({ category_id: 14, category_name: 'Trasporti', expenses: -15, net: -15, operations: 1 }),
  activityRow({ category_id: 15, category_name: 'Tempo libero', expenses: -15, net: -15, operations: 1 }),
  activityRow({ category_id: 7, category_name: 'Stipendio', income: 2000, net: 2000, operations: 1 }),
]);

/** The previous month's fold: only the two big categories (a lone
 * «Altre» member would promote back — the module's guard). */
const BD_PREV: ReportActivity = bdFold([
  activityRow({ category_id: 12, category_name: 'Alimentari', expenses: -200, net: -200, operations: 2 }),
  activityRow({ category_id: 13, category_name: 'Affitti', expenses: -150, net: -150, operations: 1 }),
]);

/** The empty month's fold (the acceptance's "empty month"). */
const BD_EMPTY: ReportActivity = bdFold([]);

// -- Net worth (issue #20) ----------------------------------------------------

function nwRow(
  overrides: Partial<ReportNetWorthRow> & Pick<ReportNetWorthRow, 'account_id' | 'account_name'>,
): ReportNetWorthRow {
  return {
    account_kind: 'bank' as AccountKind,
    currency_id: 43,
    currency_iso: 'EUR',
    closed: false,
    cash: 0,
    securities: 0,
    price_missing: false,
    fx_missing: false,
    assets: 0,
    liabilities: 0,
    value: 0,
    value_base: null,
    ...overrides,
  };
}

/** The snapshot: two accounts, one quote-less row and the bucket. */
const NET_WORTH: ReportNetWorth = {
  as_of: '2026-12-30',
  base_currency_id: null,
  complete: true,
  rows: [
    nwRow({ account_id: 1, account_name: 'Conto test', cash: 1439.75, assets: 1439.75, value: 1439.75 }),
    nwRow({
      account_id: 3,
      account_name: 'Titoli',
      account_kind: 'investment' as AccountKind,
      closed: true,
      cash: 200,
      securities: 4800,
      assets: 5000,
      value: 5000,
    }),
    nwRow({
      account_id: 5,
      account_name: 'Valute',
      cash: 300,
      price_missing: true,
      assets: 300,
      value: 300,
    }),
    nwRow({
      account_id: null,
      account_name: null,
      account_kind: null,
      currency_id: null,
      currency_iso: null,
      securities: 120,
      assets: 120,
      value: 120,
    }),
  ],
  assets: 6859.75,
  liabilities: 0,
  net_worth: 6859.75,
};

/** The converted snapshot (USD base): one rate resolves, one not. */
const NET_WORTH_USD: ReportNetWorth = {
  ...NET_WORTH,
  base_currency_id: 51,
  complete: false,
  rows: NET_WORTH.rows.map((row, index) =>
    index === 0 ? { ...row, value_base: 719.88 } : { ...row, value_base: null },
  ),
};

const NET_WORTH_EMPTY: ReportNetWorth = {
  as_of: '2026-12-30',
  base_currency_id: null,
  complete: true,
  rows: [],
  assets: 0,
  liabilities: 0,
  net_worth: 0,
};

/** The month-end history (three closed months). */
const NW_HISTORY: ReportNetWorthHistory = {
  from: '2026-10-01',
  to: '2026-12-30',
  base_currency_id: null,
  complete: true,
  points: [
    { period: '2026-10', as_of: '2026-10-31', assets: 6000, liabilities: 200, net_worth: 5800, complete: true },
    { period: '2026-11', as_of: '2026-11-30', assets: 6400, liabilities: 200, net_worth: 6200, complete: true },
    { period: '2026-12', as_of: '2026-12-30', assets: 6859.75, liabilities: 0, net_worth: 6859.75, complete: true },
  ],
};

const NW_HISTORY_EMPTY: ReportNetWorthHistory = {
  from: '2026-12-01',
  to: '2026-12-30',
  base_currency_id: null,
  complete: true,
  points: [],
};

// -- Account reports (issue #21) ------------------------------------------------

/** The grouped snapshot: two non-empty groups (the backend drops the
 * empty ones — the fixture never carries them). */
const ACCT_BALANCES: ReportAccountBalances = {
  as_of: '2026-12-30',
  base_currency_id: null,
  complete: true,
  groups: [
    {
      group: 'bank_cash',
      rows: [
        nwRow({ account_id: 1, account_name: 'Conto test', cash: 1439.75, assets: 1439.75, value: 1439.75 }),
      ],
      assets: 1439.75,
      liabilities: 0,
      value: 1439.75,
      value_base: null,
    },
    {
      group: 'investment',
      rows: [
        nwRow({
          account_id: 3,
          account_name: 'Titoli',
          account_kind: 'investment' as AccountKind,
          closed: true,
          cash: 200,
          securities: 4800,
          assets: 5000,
          value: 5000,
        }),
      ],
      assets: 5000,
      liabilities: 0,
      value: 5000,
      value_base: null,
    },
  ],
  assets: 6439.75,
  liabilities: 0,
  net_worth: 6439.75,
};

const ACCT_BALANCES_EMPTY: ReportAccountBalances = {
  as_of: '2026-12-30',
  base_currency_id: null,
  complete: true,
  groups: [],
  assets: 0,
  liabilities: 0,
  net_worth: 0,
};

/** The account history: two series over two month-end points. */
const ACCT_HISTORY: ReportAccountHistory = {
  from: '2026-10-01',
  to: '2026-12-30',
  base_currency_id: null,
  complete: true,
  series: [
    {
      account_id: 1,
      account_name: 'Conto test',
      account_kind: 'bank' as AccountKind,
      currency_id: 43,
      currency_iso: 'EUR',
      closed: false,
      points: [
        { period: '2026-10', as_of: '2026-10-31', balance: 1000, balance_base: null },
        { period: '2026-11', as_of: '2026-11-30', balance: 1200, balance_base: null },
      ],
    },
    {
      account_id: 3,
      account_name: 'Titoli',
      account_kind: 'investment' as AccountKind,
      currency_id: 43,
      currency_iso: 'EUR',
      closed: true,
      points: [
        { period: '2026-10', as_of: '2026-10-31', balance: 4800, balance_base: null },
        { period: '2026-11', as_of: '2026-11-30', balance: 5000, balance_base: null },
      ],
    },
  ],
};

const ACCT_HISTORY_ONE: ReportAccountHistory = {
  ...ACCT_HISTORY,
  series: [ACCT_HISTORY.series[0]!],
};

const ACCT_HISTORY_EMPTY: ReportAccountHistory = {
  from: '2026-12-01',
  to: '2026-12-30',
  base_currency_id: null,
  complete: true,
  series: [],
};

/** The details-table accounts: every field combination the acceptance
 * asks about — missing (null) vs zero, closed, a customer reference,
 * an institution. Ids 1/3 share the case-insensitive 'cli-r001'
 * reference (the id tie-breaker probe). */
const DETAIL_ACCOUNTS: OwnedAccount[] = [
  account({
    id: 1,
    name: 'Conto test',
    balance: 1439.75,
    transactions: 4,
    institution: 'Banca Alpha',
    customer_ref: 'CLI-R001',
    credit_limit: null,
    opening_balance: 0,
  }),
  account({
    id: 2,
    name: 'Conto zero',
    balance: 0,
    transactions: 0,
    closed: true,
    credit_limit: 2000,
    opening_balance: null,
  }),
  account({
    id: 3,
    name: 'Beta conto',
    account_kind: 'investment' as AccountKind,
    balance: -50,
    transactions: 2,
    institution: 'Banca Alpha',
    customer_ref: 'cli-r001',
    credit_limit: 0,
    opening_balance: 100,
  }),
];

const ACTIVITY_URL = '/api/v1/owned/reports/activity';
const BALANCES_URL = '/api/v1/owned/reports/balances';
const NET_WORTH_URL = '/api/v1/owned/reports/net-worth';
const NW_HISTORY_URL = '/api/v1/owned/reports/net-worth/history';
const ACCT_BALANCES_URL = '/api/v1/owned/reports/account-balances';
const ACCT_HISTORY_URL = '/api/v1/owned/reports/account-history';
const PROJECTION_URL = '/api/v1/owned/projection';
const BUDGETS_URL = '/api/v1/owned/budgets';

// --- Issue #23 fixtures (ADR-045) ------------------------------------------

/** The cash-flow fold: 2026-01 active, 2026-02 a GAP month (the fold
 * produced no row — the grid must fill it), the window clipped at
 * 2026-03-15 (the acceptance's "incomplete periods"). */
const CF_FOLD: ReportActivity = {
  group_by: 'month',
  from: '2026-01-01',
  to: '2026-03-15',
  base_currency_id: null,
  rows: [
    activityRow({ period: '2026-01', income: 2000, expenses: -110, net: 1890, operations: 3 }),
    activityRow({ period: '2026-03', income: 500, expenses: -50, net: 450, operations: 1 }),
  ],
  income: 2500,
  expenses: -160,
  net: 2340,
  operations: 4,
  undated_operations: 0,
  transfer_operations: 0,
  complete: true,
  currency_subtotals: [],
};

/** The scheduled projection: two dated flows, one in a third month and
 * the aggregate row (excluded by `projectMonthly`). */
const PROJECTION: CashFlowProjection = {
  account_id: 1,
  account_name: 'Conto test',
  currency_iso: 'EUR',
  from: '2026-01-01',
  to: '2026-03-15',
  opening: 100,
  items: [
    { due_date: '2026-01-15', recurrence_id: 5, amount: -30 },
    { due_date: '2026-02-15', recurrence_id: 5, amount: -30 },
    { due_date: '2026-03-10', recurrence_id: 6, amount: 200 },
    { due_date: null, recurrence_id: null, amount: 140 },
  ],
  closing: 240,
};

/** The parity fold: an EXACT calendar year whose totals equal the
 * 2026 annual report (the reconciliation's matching scope). */
const IE_FOLD: ReportActivity = {
  group_by: 'month',
  from: '2026-01-01',
  to: '2026-12-31',
  base_currency_id: null,
  rows: [
    activityRow({
      period: '2026-01',
      income: 46350.24,
      expenses: -15571.33,
      net: 30778.91,
      operations: 432,
    }),
  ],
  income: 46350.24,
  expenses: -15571.33,
  net: 30778.91,
  operations: 432,
  undated_operations: 0,
  transfer_operations: 0,
  complete: true,
  currency_subtotals: [],
};

/** The same year, totals drifted: every delta non-zero. */
const IE_FOLD_DRIFT: ReportActivity = {
  ...IE_FOLD,
  rows: [],
  income: 46000,
  expenses: -15000,
  net: 31000,
  operations: 400,
};

function budgetItem(
  id: number,
  budgetId: number,
  overrides: Partial<OwnedBudgetItem> = {},
): OwnedBudgetItem {
  return {
    id,
    source_id: null,
    budget_id: budgetId,
    category_id: 12,
    category_name: 'Alimentari',
    monthly: 300,
    occasional: 0,
    ...overrides,
  };
}

/** The bounded budget (2026) with one within-budget line and one
 * OVERRUN line (the acceptance's overrun). */
const BUDGET: OwnedBudget = {
  id: 4,
  source_id: 2,
  name: 'Budget 2026',
  start_date: '2026-01-01',
  end_date: '2026-12-31',
  items: [
    budgetItem(11, 4),
    budgetItem(12, 4, { category_id: null, category_name: null, monthly: 100 }),
  ],
};

/** The unbounded budget (the plan-only acceptance): no name, no
 * period — the shared table's `budget.noPeriod` branch. */
const BUDGET_OPEN: OwnedBudget = {
  id: 5,
  source_id: null,
  name: null,
  start_date: null,
  end_date: null,
  items: [budgetItem(21, 5)],
};

const VARIANCE: BudgetVariance = {
  budget_id: 4,
  start_date: '2026-01-01',
  end_date: '2026-12-31',
  months: 12,
  items: [
    {
      item_id: 11,
      category_id: 12,
      category_name: 'Alimentari',
      months: 12,
      planned: 3600,
      actual: -3000,
      variance: 600,
    },
    {
      item_id: 12,
      category_id: null,
      category_name: null,
      months: 12,
      planned: 1200,
      actual: -1500,
      variance: -300,
    },
  ],
  planned_total: 4800,
  actual_total: -4500,
  variance_total: 300,
};

/** The plan-only variance: `months: null` everywhere (the service's
 * own unbounded-period shape). */
const VARIANCE_PLAN_ONLY: BudgetVariance = {
  budget_id: 5,
  start_date: null,
  end_date: null,
  months: null,
  items: [
    {
      item_id: 21,
      category_id: 12,
      category_name: 'Alimentari',
      months: null,
      planned: null,
      actual: null,
      variance: null,
    },
  ],
  planned_total: null,
  actual_total: null,
  variance_total: null,
};

// --- The route stub (the schedule-spec pattern) -------------------------------

/** Module-level so the provider's `get` closure reads the current
 * value at injection time (the constructor reads the deep link). */
let routeParams: Record<string, string | null> = {};

// --- Pure helpers -------------------------------------------------------------

describe('portfolioValue / latestReport', () => {
  it('sums only the investment-kind balances', () => {
    expect(portfolioValue(ACCOUNTS)).toBe(5000);
    expect(portfolioValue([])).toBe(0);
    // Closed or currency-less accounts still count (best-effort total).
    expect(
      portfolioValue([
        account({ id: 9, name: 'Vecchi titoli', account_kind: 'investment', balance: 120.5, closed: true }),
      ]),
    ).toBe(120.5);
  });

  it('picks the maximum year regardless of list order', () => {
    expect(latestReport(ANNUAL)?.year).toBe(2026);
    expect(latestReport([...ANNUAL].reverse())?.year).toBe(2026);
    expect(latestReport([])).toBeNull();
  });
});

describe('sortAccounts', () => {
  // The details table's sort contract (issue #21): missing (null)
  // fields stay last in BOTH directions — the acceptance's "distinguish
  // missing fields from zero" — and equal values fall back to the id.
  const a = account({ id: 1, name: 'Conto test', institution: 'Banca', credit_limit: null, opening_balance: null, balance: 5 });
  const b = account({ id: 2, name: 'alpha', institution: null, credit_limit: 0, opening_balance: 0, balance: -1 });
  const c = account({ id: 3, name: 'Beta', institution: 'banca', credit_limit: 10, opening_balance: 2, balance: 0 });
  const ids = (list: OwnedAccount[]): number[] => list.map((row) => row.id);

  it('sorts names case-insensitively in both directions', () => {
    expect(ids(sortAccounts([a, b, c], { column: 'name', dir: 'asc' }))).toEqual([2, 3, 1]);
    expect(ids(sortAccounts([a, b, c], { column: 'name', dir: 'desc' }))).toEqual([1, 3, 2]);
  });

  it('sorts numbers numerically, never lexicographically', () => {
    expect(ids(sortAccounts([a, b, c], { column: 'balance', dir: 'asc' }))).toEqual([2, 3, 1]);
    expect(ids(sortAccounts([a, b, c], { column: 'opening_balance', dir: 'desc' }))).toEqual([3, 2, 1]);
  });

  it('keeps nulls last in both directions', () => {
    // credit_limit: b 0, c 10, a null.
    expect(ids(sortAccounts([a, b, c], { column: 'credit_limit', dir: 'asc' }))).toEqual([2, 3, 1]);
    expect(ids(sortAccounts([a, b, c], { column: 'credit_limit', dir: 'desc' }))).toEqual([3, 2, 1]);
  });

  it('breaks ties by id (the case-insensitive collision)', () => {
    // 'Banca' and 'banca' compare equal: the id order wins, in both
    // directions, and the null institution stays last.
    expect(ids(sortAccounts([a, b, c], { column: 'institution', dir: 'asc' }))).toEqual([1, 3, 2]);
    expect(ids(sortAccounts([a, b, c], { column: 'institution', dir: 'desc' }))).toEqual([1, 3, 2]);
  });
});

// --- The page -------------------------------------------------------------------

/**
 * The protected controls, exposed for the specs (the schedule-spec
 * pattern: mat-select panels are lazy in happy-dom, so the controls are
 * driven through the component instance).
 */
type ReportsInternal = ReportsComponent & {
  preset: WritableSignal<PeriodPreset>;
  activityFrom: WritableSignal<string>;
  activityTo: WritableSignal<string>;
  groupBy: WritableSignal<ReportGroupBy>;
  accountFilter: WritableSignal<number | null>;
  categoryFilter: WritableSignal<number | null>;
  payeeFilter: WritableSignal<number | null>;
  baseCurrency: WritableSignal<number | null>;
  asOf: WritableSignal<string>;
  favorites: WritableSignal<FavoriteReport[]>;
  lastEntry: WritableSignal<string>;
  saveName: WritableSignal<string>;
  historyAccounts: WritableSignal<number[]>;
  closedOnly: WritableSignal<boolean>;
  zeroOnly: WritableSignal<boolean>;
  detailSort: WritableSignal<AccountDetailSort>;
  statementMonth: WritableSignal<string>;
  historyChartSeries(): ChartSeries[];
  select(id: string): void;
  applyActivity(): void;
  applyStatement(): void;
  openStatementMonth(period: string): void;
  setStatementAccount(id: number | null): void;
  applyBalances(): void;
  applyNetWorth(): void;
  applyHistory(): void;
  applyAccountBalances(): void;
  applyAccountHistory(): void;
  toggleHistoryAccount(id: number, checked: boolean): void;
  toggleSort(column: AccountDetailColumn): void;
  setBaseCurrency(id: number | null): void;
  setAsOf(value: string): void;
  setGroupBy(axis: ReportGroupBy): void;
  setAccountFilter(id: number | null): void;
  setCategoryFilter(id: number | null): void;
  setPayeeFilter(id: number | null): void;
  clearFilters(): void;
  openSave(): void;
  closeSave(): void;
  saveFavorite(): void;
  removeFavorite(favorite: FavoriteReport): void;
  // -- The spendlist views (issue #22) --------------------------------------
  spendAccounts: WritableSignal<number[]>;
  spendDirection: WritableSignal<SpendingDirection>;
  applySpendList(): void;
  toggleSpendAccount(id: number, checked: boolean): void;
  setSpendDirection(direction: SpendingDirection): void;
  nextSpendPage(): void;
  shareText(row: ReportActivityRow, report: ReportActivity): string;
  totalShareText(report: ReportActivity): string;
  // -- The issue #23 views (ADR-045) ----------------------------------------
  budgets: WritableSignal<OwnedBudget[]>;
  selectedBudgetId: WritableSignal<number | null>;
  budgetVariance: WritableSignal<BudgetVariance | null>;
  applyCashFlow(): void;
  applyIncomeExpense(): void;
  applyBudget(): void;
  selectReportBudget(id: number): void;
  ieRegisterQuery(): Record<string, string>;
};

interface BaseOverrides {
  annual?: AnnualReport[];
  accounts?: OwnedAccount[];
  currencies?: OwnedCurrency[];
  categories?: OwnedCategory[];
  payees?: OwnedPayee[];
}

interface RenderOptions extends BaseOverrides {
  activity?: ReportActivity;
  balances?: ReportBalances;
  netWorth?: ReportNetWorth;
  nwhHistory?: ReportNetWorthHistory;
  acctBalances?: ReportAccountBalances;
  acctHistory?: ReportAccountHistory;
  breakdownPrev?: ReportActivity;
  breakdownCurr?: ReportActivity;
  /** The spendlist views' register fold (issue #22): the default
   * TX_ROWS ledger. */
  transactions?: OwnedTransactionPage;
  /** The per-row splits of the fold (keyed by transaction id). */
  splitsById?: ReadonlyMap<number, readonly TransactionSplit[]>;
  /** The issue #23 views: the month-grouped fold (cash flow AND the
   * parity view share the request shape). */
  cashFlow?: ReportActivity;
  projection?: CashFlowProjection;
  budgets?: OwnedBudget[];
  variance?: BudgetVariance;
}

describe('ReportsComponent', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    routeParams = {};
    TestBed.configureTestingModule({
      imports: [ReportsComponent, HttpClientTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        // The account-history deep links are routerLinks (Task 009).
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: { get: (key: string) => routeParams[key] ?? null },
            },
          },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  /** Flushes the five base datasets (grabbing every handle before any
   * flush: the cancelled-sibling family). */
  function flushBase(overrides: BaseOverrides = {}): void {
    const annualReq = http.expectOne('/api/v1/owned/reports/annual');
    const accountsReq = http.expectOne('/api/v1/owned/accounts');
    const currenciesReq = http.expectOne('/api/v1/owned/currencies');
    const categoriesReq = http.expectOne('/api/v1/owned/categories');
    const payeesReq = http.expectOne('/api/v1/owned/payees');
    annualReq.flush(overrides.annual ?? ANNUAL);
    accountsReq.flush(overrides.accounts ?? ACCOUNTS);
    currenciesReq.flush(overrides.currencies ?? CURRENCIES);
    categoriesReq.flush(overrides.categories ?? CATEGORIES);
    payeesReq.flush(overrides.payees ?? PAYEES);
  }

  /** Flushes the pending breakdown pair (issue #25): the windowed
   * category folds `refreshBreakdown` fires after every statement
   * re-run (the fold callback AND every month navigation). The pair
   * is sorted by window start — the earlier month is the previous
   * one; a SINGLE request means the archive's oldest month is
   * selected (the `of(null)` placeholder keeps the forkJoin's
   * shape). Returns the flushed requests so a test can assert the
   * shared scope (the acceptance's "preserve all filters"). */
  function drainBreakdown(
    folds: { breakdownPrev?: ReportActivity; breakdownCurr?: ReportActivity } = {},
  ): TestRequest[] {
    const pair = http.match(
      (r) => r.url === ACTIVITY_URL && r.params.get('group_by') === 'category',
    );
    pair.sort((a, b) =>
      (a.request.params.get('from') ?? '').localeCompare(
        b.request.params.get('from') ?? '',
      ),
    );
    pair.forEach((request, index) => {
      const isPrev = pair.length > 1 && index === 0;
      request.flush(
        isPrev ? (folds.breakdownPrev ?? BD_PREV) : (folds.breakdownCurr ?? BD_CURR),
      );
    });
    return pair;
  }

  /**
   * Renders the page for a catalog entry (the deep link is the cheapest
   * way to drive the selection — clicking the menu item needs the same
   * flushes plus an extra round). The active view's report request
   * fires synchronously inside the last base flush, so it is grabbed
   * right after.
   */
  function render(view = 'annual', options: RenderOptions = {}) {
    routeParams['report'] = view;
    const fixture = TestBed.createComponent(ReportsComponent);
    flushBase(options);
    const entry = entryOf(view, []);
    if (entry.view === 'activity') {
      http.expectOne((r) => r.url === ACTIVITY_URL).flush(options.activity ?? ACTIVITY);
    } else if (entry.view === 'statement') {
      // The statement's single open-range request — the archive's
      // source (issue #24, "T02 actuals").
      http.expectOne((r) => r.url === ACTIVITY_URL).flush(options.activity ?? ACTIVITY);
      // The breakdown's windowed folds follow SYNCHRONOUSLY (the
      // ADR-017 imperative refresh fires inside the flush callback):
      // drain the pair (issue #25).
      drainBreakdown(options);
    } else if (entry.view === 'position') {
      http.expectOne((r) => r.url === BALANCES_URL).flush(options.balances ?? BALANCES);
    } else if (entry.view === 'networth') {
      http.expectOne((r) => r.url === NET_WORTH_URL).flush(options.netWorth ?? NET_WORTH);
    } else if (entry.view === 'nwhistory') {
      http
        .expectOne((r) => r.url === NW_HISTORY_URL)
        .flush(options.nwhHistory ?? NW_HISTORY);
    } else if (entry.view === 'acctbalances') {
      http
        .expectOne((r) => r.url === ACCT_BALANCES_URL)
        .flush(options.acctBalances ?? ACCT_BALANCES);
    } else if (entry.view === 'acchistory') {
      http
        .expectOne((r) => r.url === ACCT_HISTORY_URL)
        .flush(options.acctHistory ?? ACCT_HISTORY);
    } else if (entry.view === 'spendlist') {
      // The register fold: ONE request while no account is selected
      // (the endpoint's own «every account»), then the per-page
      // splits requests (one per rendered row).
      http.expectOne((r) => r.url === TX_URL).flush(options.transactions ?? txPage(TX_ROWS));
      drainSplits(http, options.splitsById);
    } else if (entry.view === 'cashflow' || entry.view === 'incomeexpense') {
      // The month-grouped fold (the same request shape as the
      // statement's — the component forces `group_by=month`).
      http.expectOne((r) => r.url === ACTIVITY_URL).flush(options.cashFlow ?? CF_FOLD);
      // The projection chains ONLY with a surviving account filter —
      // the default render has none, so the hint renders instead.
    } else if (entry.view === 'budget' || entry.view === 'budgetvariance') {
      // The budget list, then the variance INSIDE its flush callback
      // (the load path chains them synchronously). An EMPTY list
      // selects nothing — no variance request fires.
      const list = options.budgets ?? [BUDGET];
      http.expectOne((r) => r.url === BUDGETS_URL).flush(list);
      if (list.length > 0) {
        http
          .expectOne((r) => r.url.includes('/variance'))
          .flush(options.variance ?? VARIANCE);
      }
    }
    // 'accdetails' reads the loaded accounts list — no request.
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const internal = fixture.componentInstance as unknown as ReportsInternal;
    return { fixture, root, internal };
  }

  it('renders one row per year with the aggregates', () => {
    const { root } = render();
    const rows = root.querySelectorAll('[data-testid="annual-row"]');
    expect(rows.length).toBe(2);
    const first = rows[0] as HTMLElement;
    expect(first.getAttribute('data-year')).toBe('2026');
    expect(first.textContent).toContain('2026');
    expect(first.textContent).toContain('432');
    // Unconverted sums: plain decimals (no invented currency symbol),
    // Swiss-style apostrophe grouping.
    expect(first.textContent).toContain("46'350,24");
    expect(first.textContent).toContain("15'571,33");
    expect(first.textContent).toContain("30'778,91");
  });

  it('shows the best-effort portfolio total and the account balances', () => {
    const { root } = render('balances');
    const portfolio = root.querySelector('[data-testid="portfolio-value"]');
    expect(portfolio?.textContent).toContain("5'000,00");
    const rows = root.querySelectorAll('[data-testid="balance-row"]');
    expect(rows.length).toBe(2);
    expect(root.querySelector('[data-testid="balance-table"]')?.textContent).toContain('Conto test');
    // Typed i18n: the kind label comes from the accounts dictionary.
    expect(root.querySelector('[data-testid="balance-table"]')?.textContent).toContain('Banca');
  });

  it('renders the flow report with totals, exclusion counters and subtotals', () => {
    // The flow report lives on the category entry now — «monthly» is
    // the statement view (issue #24).
    const { root } = render('spending-category');
    const rows = root.querySelectorAll('[data-testid="activity-row"]');
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('2026-01');
    // The totals row carries the figures (null currency: plain decimals).
    const total = root.querySelector('[data-testid="activity-total"]');
    expect(total?.textContent).toContain('3');
    expect(total?.textContent).toContain("2'000,00");
    expect(total?.textContent).toContain("110,00");
    // The exclusion counters report the undated/transfer operations.
    const notes = root.querySelector('[data-testid="activity-notes"]');
    expect(notes?.textContent).toContain('senza data');
    expect(notes?.textContent).toContain('trasferimento');
    expect(notes?.querySelector('[data-testid="activity-incomplete"]')).toBeNull();
    // The currency subtotals stay unconverted (complete even when the
    // base totals are not).
    const subtotals = root.querySelector('[data-testid="activity-subtotals"]');
    expect(subtotals?.textContent).toContain('EUR');
    expect(subtotals?.textContent).toContain("2'000,00");
  });

  it('regroups the flow report and reloads with the current filters', () => {
    const { fixture, root, internal } = render('spending-category');
    internal.groupBy.set('category');
    internal.activityFrom.set('2026-01-01');
    internal.activityTo.set('2026-01-31');
    internal.applyActivity();
    fixture.detectChanges();

    const request = http.expectOne(
      (r) =>
        r.url === ACTIVITY_URL &&
        r.params.get('group_by') === 'category' &&
        r.params.get('from') === '2026-01-01' &&
        r.params.get('to') === '2026-01-31',
    );
    request.flush(ACTIVITY_BY_CATEGORY);
    fixture.detectChanges();

    const rows = root.querySelectorAll('[data-testid="activity-row"]');
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('Stipendio');
    // The null bucket gets its named empty-state label.
    expect(rows[1].textContent).toContain('Senza categoria');
    // The axis label follows the active grouping.
    expect(root.querySelector('[data-testid="activity-table"]')?.textContent).toContain(
      'Categoria',
    );
  });

  it('converts the flow report to the base currency and flags incomplete totals', () => {
    const { fixture, root, internal } = render('spending-category');
    internal.setBaseCurrency(51);
    fixture.detectChanges();

    const request = http.expectOne(
      (r) => r.url === ACTIVITY_URL && r.params.get('base_currency') === '51',
    );
    request.flush(ACTIVITY_USD);
    fixture.detectChanges();

    expect(root.querySelector('[data-testid="activity-incomplete"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="activity-subtotals"]')?.textContent).toContain('EUR');
  });

  it('converts the position report and grows the converted column', () => {
    const { fixture, root, internal } = render('balances');
    internal.setBaseCurrency(51);
    fixture.detectChanges();

    const request = http.expectOne(
      (r) => r.url === BALANCES_URL && r.params.get('base_currency') === '51',
    );
    request.flush(BALANCES_USD);
    fixture.detectChanges();

    // The resolving rate renders, the unresolvable one an em dash.
    const bases = root.querySelectorAll('[data-testid="position-base"]');
    expect(bases.length).toBe(2);
    expect(bases[0].textContent).toContain('719,88');
    expect(bases[1].textContent?.trim()).toBe('—');
    expect(root.querySelector('[data-testid="position-incomplete"]')).toBeTruthy();
  });

  it('marks the closed accounts in the position report', () => {
    const { root } = render('balances');
    const closed = root.querySelector('[data-testid="position-row"][data-id="3"]');
    expect(closed?.textContent).toContain('Titoli');
    expect(closed?.textContent).toContain('Chiuso');
    const open = root.querySelector('[data-testid="position-row"][data-id="1"]');
    expect(open?.textContent).not.toContain('Chiuso');
  });

  it('replays the position report at the as-of date', () => {
    const { fixture, root, internal } = render('balances');
    internal.setAsOf('2026-01-31');
    fixture.detectChanges();

    const request = http.expectOne(
      (r) => r.url === BALANCES_URL && r.params.get('as_of') === '2026-01-31',
    );
    request.flush(BALANCES_JAN);
    fixture.detectChanges();

    const rows = root.querySelectorAll('[data-testid="position-row"]');
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('Conto test');
    expect(rows[0].textContent).toContain("5'799,50");
  });

  // -- The net worth (issue #20) ------------------------------------------------

  it('renders the net-worth snapshot rows, the bucket label and the totals', () => {
    const { root } = render('net-worth');
    const rows = root.querySelectorAll('[data-testid="networth-row"]');
    expect(rows.length).toBe(4);
    // The account-less positions bucket gets its named label.
    expect(rows[3].textContent).toContain('Senza conto');
    // The closed account keeps its badge; the quote-less row its flag.
    const closed = root.querySelector('[data-testid="networth-row"][data-id="3"]');
    expect(closed?.textContent).toContain('Titoli');
    expect(closed?.textContent).toContain('Chiuso');
    const priceMissing = root.querySelector('[data-testid="networth-row"][data-id="5"]');
    expect(priceMissing?.textContent).toContain('Prezzo mancante');
    // The headline figure on the totals row (unconverted: null base).
    const total = root.querySelector('[data-testid="networth-total"]');
    expect(total?.textContent).toContain("6'859,75");
    expect(root.querySelector('[data-testid="networth-incomplete"]')).toBeNull();
  });

  it('converts the net-worth snapshot and flags the unresolvable rows', () => {
    const { fixture, root, internal } = render('net-worth');
    internal.setBaseCurrency(51);
    fixture.detectChanges();

    const request = http.expectOne(
      (r) => r.url === NET_WORTH_URL && r.params.get('base_currency') === '51',
    );
    request.flush(NET_WORTH_USD);
    fixture.detectChanges();

    // The resolving rate renders, the unresolvable ones an em dash.
    const bases = root.querySelectorAll('[data-testid="networth-base"]');
    expect(bases.length).toBe(4);
    expect(bases[0].textContent).toContain('719,88');
    expect(bases[1].textContent?.trim()).toBe('—');
    expect(root.querySelector('[data-testid="networth-incomplete"]')).toBeTruthy();
  });

  it('charts the month-end history and re-runs on the period', () => {
    const { fixture, root, internal } = render('net-worth-history');
    const chart = root.querySelector('[data-testid="nwhistory-chart"]');
    expect(chart).toBeTruthy();
    // One bar per month (the table twin is the chart's own contract).
    expect(chart?.querySelectorAll('.xm-chart__fill').length).toBe(3);
    const rows = root.querySelectorAll('[data-testid="nwhistory-row"]');
    expect(rows.length).toBe(3);
    expect(rows[2].textContent).toContain("6'859,75");

    internal.activityFrom.set('2026-11-01');
    internal.activityTo.set('2026-12-31');
    internal.applyHistory();
    fixture.detectChanges();
    const request = http.expectOne(
      (r) =>
        r.url === NW_HISTORY_URL &&
        r.params.get('from') === '2026-11-01' &&
        r.params.get('to') === '2026-12-31',
    );
    request.flush({
      ...NW_HISTORY,
      from: '2026-11-01',
      to: '2026-12-31',
      points: NW_HISTORY.points.slice(1),
    });
    fixture.detectChanges();
    // Re-query through the testid (captured refs go stale — Task 007).
    expect(root.querySelectorAll('[data-testid="nwhistory-row"]').length).toBe(2);
    expect(
      root.querySelector('[data-testid="nwhistory-chart"]')?.querySelectorAll('.xm-chart__fill')
        .length,
    ).toBe(2);
  });

  it('charts the snapshot headline figures and links the account balances', () => {
    const { fixture, root } = render('net-worth');
    const chart = root.querySelector('[data-testid="networth-chart"]');
    expect(chart).toBeTruthy();
    // Three categorical bars: assets, liabilities, net worth — the
    // same figures the total row carries.
    expect(chart?.querySelectorAll('.xm-chart__fill').length).toBe(3);
    const ticks = Array.from(chart?.querySelectorAll('text.xm-chart__tick') ?? []).map((el) =>
      (el.textContent ?? '').trim(),
    );
    expect(ticks).toContain('Attività');
    expect(ticks).toContain('Passività');
    expect(ticks).toContain('Patrimonio netto');

    // The balances link opens the position report (the contributing
    // account balances of the same date).
    root.querySelector<HTMLButtonElement>('[data-testid="networth-balances-link"]')!.click();
    fixture.detectChanges();
    http.expectOne((r) => r.url === BALANCES_URL).flush(BALANCES);
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="position-controls"]')).toBeTruthy();
  });

  it('opens the snapshot for a selected history bar', () => {
    const { fixture, root, internal } = render('net-worth-history');
    const bars = root
      .querySelector('[data-testid="nwhistory-chart"]')!
      .querySelectorAll('path.xm-chart__fill');
    // The first bar is the October month end.
    (bars[0] as SVGPathElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();

    // The selection moved to the snapshot entry…
    expect(internal.lastEntry()).toBe('net-worth');
    // …and the snapshot's request carries the bar's date as as-of.
    const request = http.expectOne(
      (r) => r.url === NET_WORTH_URL && r.params.get('as_of') === '2026-10-31',
    );
    request.flush({ ...NET_WORTH, as_of: '2026-10-31' });
    fixture.detectChanges();

    expect(root.querySelector('[data-testid="networth-table"]')).toBeTruthy();
    const asOf = root.querySelector<HTMLInputElement>('[data-testid="networth-asof"]');
    expect(asOf?.value).toBe('2026-10-31');
  });

  // -- The account reports (issue #21) -----------------------------------------

  it('groups the account balances with subtotals and the net-worth total', () => {
    const { root } = render('account-balances');
    // The backend drops the empty groups: the two fixtures carry two.
    const groups = root.querySelectorAll('[data-testid="acctbal-group"]');
    expect(groups.length).toBe(2);
    expect(groups[0].getAttribute('data-group')).toBe('bank_cash');
    expect(groups[0].textContent).toContain('Banca e cassa');
    expect(groups[1].textContent).toContain('Investimenti');

    const rows = root.querySelectorAll('[data-testid="acctbal-row"]');
    expect(rows.length).toBe(2);
    // The closed investment account keeps its badge (the #20 rule).
    const closed = root.querySelector('[data-testid="acctbal-row"][data-id="3"]');
    expect(closed?.textContent).toContain('Titoli');
    expect(closed?.textContent).toContain('Chiuso');

    // The group subtotals (unconverted: null currency, plain decimals
    // with the apostrophe grouping).
    const subtotals = root.querySelectorAll('[data-testid="acctbal-subtotal"]');
    expect(subtotals.length).toBe(2);
    expect(subtotals[0].textContent).toContain("1'439,75");
    expect(subtotals[1].textContent).toContain("5'000,00");

    // The headline figure on the totals row.
    const total = root.querySelector('[data-testid="acctbal-total"]');
    expect(total?.textContent).toContain("6'439,75");
    expect(root.querySelector('[data-testid="acctbal-incomplete"]')).toBeNull();
  });

  it('replays the account balances at the as-of date and in the base currency', () => {
    const { fixture, root, internal } = render('account-balances');
    internal.setAsOf('2026-01-31');
    fixture.detectChanges();
    const replay = http.expectOne(
      (r) => r.url === ACCT_BALANCES_URL && r.params.get('as_of') === '2026-01-31',
    );
    replay.flush({ ...ACCT_BALANCES, as_of: '2026-01-31' });
    fixture.detectChanges();
    expect(root.querySelectorAll('[data-testid="acctbal-row"]').length).toBe(2);

    // The base currency grows the converted column (the #20 pattern).
    internal.setBaseCurrency(51);
    fixture.detectChanges();
    const converted = http.expectOne(
      (r) => r.url === ACCT_BALANCES_URL && r.params.get('base_currency') === '51',
    );
    converted.flush({ ...ACCT_BALANCES, base_currency_id: 51, complete: false });
    fixture.detectChanges();
    // One converted cell per account row (the subtotals carry none).
    expect(root.querySelectorAll('[data-testid="acctbal-base"]').length).toBe(2);
    expect(root.querySelector('[data-testid="acctbal-incomplete"]')).toBeTruthy();
  });

  it('charts the account history with the table twin and register deep links', () => {
    const { fixture, root, internal } = render('account-history');
    const chart = root.querySelector('[data-testid="acchist-chart"]');
    expect(chart).toBeTruthy();
    // The legend carries one label per series (identity is never
    // colour-alone) and the hues cycle the validated slots.
    expect(chart?.textContent).toContain('Conto test');
    expect(chart?.textContent).toContain('Titoli');
    expect(internal.historyChartSeries().map((series) => series.color)).toEqual([
      'chart-1',
      'chart-2',
    ]);

    // The dated table twin: one row per (series, point).
    const rows = root.querySelectorAll('[data-testid="acchist-row"]');
    expect(rows.length).toBe(4);
    expect(rows[0].textContent).toContain('Conto test');
    expect(rows[0].textContent).toContain('2026-10');
    // The figure in the account's currency (grouped, apostrophe).
    expect(rows[0].textContent).toContain("1'000,00");
    // The closed series keeps its badge.
    expect(rows[2].textContent).toContain('Chiuso');

    // The empty selection means every account (the backend's rule):
    // the hint says so.
    expect(root.querySelector('[data-testid="acchist-all-hint"]')).toBeTruthy();

    // The deep link opens the register over the point's own window.
    const open = root.querySelector('[data-testid="acchist-open"]') as HTMLAnchorElement;
    expect(open).toBeTruthy();
    const href = open.getAttribute('href') ?? '';
    expect(href).toContain('account=1');
    expect(href).toContain('from=2026-10-01');
    expect(href).toContain('to=2026-10-31');
  });

  it('re-runs the account history for the selected accounts', () => {
    const { fixture, root, internal } = render('account-history');
    internal.toggleHistoryAccount(3, true);
    fixture.detectChanges();

    const request = http.expectOne(
      (r) => r.url === ACCT_HISTORY_URL && r.params.get('accounts') === '3',
    );
    request.flush(ACCT_HISTORY_ONE);
    fixture.detectChanges();

    // One series → two rows; the hint disappears with the selection.
    expect(root.querySelectorAll('[data-testid="acchist-row"]').length).toBe(2);
    expect(root.querySelector('[data-testid="acchist-all-hint"]')).toBeNull();
  });

  it('drops a stale account id from the history selection', () => {
    const { fixture, root, internal } = render('account-history');
    internal.historyAccounts.set([99]);
    internal.applyAccountHistory();
    fixture.detectChanges();

    // The unknown id is filtered against the loaded accounts: the
    // request carries no accounts param (every account).
    const request = http.expectOne((r) => r.url === ACCT_HISTORY_URL);
    expect(request.request.params.has('accounts')).toBe(false);
    request.flush(ACCT_HISTORY);
    fixture.detectChanges();
    expect(root.querySelectorAll('[data-testid="acchist-row"]').length).toBe(4);
  });

  it('sorts the account details table and distinguishes missing from zero', () => {
    const { fixture, root } = render('account-details', { accounts: DETAIL_ACCOUNTS });

    // The default sort: name ascending, case-insensitive.
    const rows = root.querySelectorAll('[data-testid="accdetails-row"]');
    expect(rows.length).toBe(3);
    expect(rows[0].textContent).toContain('Beta conto');
    expect(rows[1].textContent).toContain('Conto test');
    expect(rows[2].textContent).toContain('Conto zero');

    // Missing (null) fields render an em dash; zeros render a figure.
    const cells = (id: string): string[] =>
      Array.from(
        (root.querySelector(`[data-testid="accdetails-row"][data-id="${id}"]`) as HTMLElement)
          .children,
      ).map((cell) => (cell.textContent ?? '').trim());
    // Columns: name, institution, customer_ref, credit_limit,
    // opening_balance, balance.
    const r1 = cells('1'); // Conto test: null credit limit, ZERO opening balance.
    expect(r1[3]).toBe('—');
    expect(r1[4]).toContain('0,00');
    const r2 = cells('2'); // Conto zero: null institution/customer_ref/opening.
    expect(r2[1]).toBe('—');
    expect(r2[2]).toBe('—');
    expect(r2[3]).toContain("2'000,00");
    expect(r2[4]).toBe('—');
    const r3 = cells('3'); // Beta conto: zero credit limit, stored casing kept.
    expect(r3[2]).toBe('cli-r001');
    expect(r3[3]).toContain('0,00');
    expect(r3[4]).toContain('100,00');

    // A header click sorts that column ascending; a second click flips
    // the direction (nulls last both ways). Re-query: captured refs go
    // stale after the re-render (Task 007).
    const limitButton = (): HTMLElement =>
      root.querySelectorAll('[data-testid="accd-sort"]')[3] as HTMLElement;
    limitButton().click();
    fixture.detectChanges();
    let sorted = root.querySelectorAll('[data-testid="accdetails-row"]');
    expect(sorted[0].textContent).toContain('Beta conto'); // limit 0
    expect(sorted[1].textContent).toContain('Conto zero'); // limit 2000
    expect(sorted[2].textContent).toContain('Conto test'); // null last
    limitButton().click();
    fixture.detectChanges();
    sorted = root.querySelectorAll('[data-testid="accdetails-row"]');
    expect(sorted[0].textContent).toContain('Conto zero');
    expect(sorted[1].textContent).toContain('Beta conto');
    expect(sorted[2].textContent).toContain('Conto test'); // still null last
  });

  it('filters the account details table (closed / zero balances)', () => {
    const { fixture, root, internal } = render('account-details', { accounts: DETAIL_ACCOUNTS });
    internal.closedOnly.set(true);
    fixture.detectChanges();
    let rows = root.querySelectorAll('[data-testid="accdetails-row"]');
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('Conto zero');

    internal.closedOnly.set(false);
    internal.zeroOnly.set(true);
    fixture.detectChanges();
    rows = root.querySelectorAll('[data-testid="accdetails-row"]');
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('Conto zero');
  });

  it('shows the empty states when the ledger has no data', () => {
    const annual = render('annual', { annual: [] });
    expect(annual.root.querySelector('[data-testid="reports-annual-empty"]')).toBeTruthy();

    const position = render('balances', { accounts: [], balances: BALANCES_EMPTY });
    expect(position.root.querySelector('[data-testid="position-empty"]')).toBeTruthy();
    expect(position.root.querySelector('[data-testid="reports-accounts-empty"]')).toBeTruthy();
    expect(position.root.querySelector('[data-testid="portfolio-value"]')?.textContent).toContain(
      '0,00',
    );

    const flow = render('spending-category', { activity: ACTIVITY_EMPTY });
    expect(flow.root.querySelector('[data-testid="activity-empty"]')).toBeTruthy();

    // The statement's empty state: an undated-only ledger has no
    // archive month at all (the pure module returns an empty archive).
    const statement = render('monthly', { activity: ACTIVITY_EMPTY });
    expect(statement.root.querySelector('[data-testid="statement-empty"]')).toBeTruthy();

    const snapshot = render('net-worth', { netWorth: NET_WORTH_EMPTY });
    expect(snapshot.root.querySelector('[data-testid="networth-empty"]')).toBeTruthy();

    const trend = render('net-worth-history', { nwhHistory: NW_HISTORY_EMPTY });
    expect(trend.root.querySelector('[data-testid="nwhistory-empty"]')).toBeTruthy();

    const grouped = render('account-balances', {
      accounts: [],
      acctBalances: ACCT_BALANCES_EMPTY,
    });
    expect(grouped.root.querySelector('[data-testid="acctbal-empty"]')).toBeTruthy();

    const history = render('account-history', { accounts: [], acctHistory: ACCT_HISTORY_EMPTY });
    expect(history.root.querySelector('[data-testid="acchist-empty"]')).toBeTruthy();

    const details = render('account-details', { accounts: [] });
    expect(details.root.querySelector('[data-testid="accdetails-empty"]')).toBeTruthy();
  });

  it('shows an error card when the API fails', () => {
    const fixture = TestBed.createComponent(ReportsComponent);
    // Grab every handle before flushing: the failing request goes last
    // (a cancelled sibling can never be flushed).
    const reportsReq = http.expectOne('/api/v1/owned/reports/annual');
    const accountsReq = http.expectOne('/api/v1/owned/accounts');
    const currenciesReq = http.expectOne('/api/v1/owned/currencies');
    const categoriesReq = http.expectOne('/api/v1/owned/categories');
    const payeesReq = http.expectOne('/api/v1/owned/payees');
    accountsReq.flush(ACCOUNTS);
    currenciesReq.flush(CURRENCIES);
    categoriesReq.flush(CATEGORIES);
    payeesReq.flush(PAYEES);
    reportsReq.flush('boom', { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="reports-error"]')).toBeTruthy();
    expect(root.textContent).toContain('Errore');
  });

  // -- The catalog menu (issue #18) ---------------------------------------------

  it('renders the acceptance groups and hides the empty favorites', () => {
    const { root } = render();
    const groups = root.querySelectorAll('[data-testid="report-catalog"] [data-group]');
    expect(groups.length).toBe(3);
    expect(root.querySelector('[data-group="spending"]')).toBeTruthy();
    expect(root.querySelector('[data-group="availability"]')).toBeTruthy();
    expect(root.querySelector('[data-group="monthly"]')).toBeTruthy();
    expect(root.querySelector('[data-group="favorites"]')).toBeNull();
    // Seventeen registry entries (the seven of issue #18/#20, the three
    // account reports of issue #21, the three grouped spending lists of
    // issue #22 and the four issue-#23 entries), the default one active.
    const entries = root.querySelectorAll('[data-entry]');
    expect(entries.length).toBe(17);
    for (const id of [
      'account-balances',
      'account-history',
      'account-details',
      'spend-by-category',
      'spend-by-payee',
      'account-operations',
      'cash-flow',
      'income-expense',
      'budget-personal',
      'budget-variance',
    ]) {
      expect(root.querySelector(`[data-entry="${id}"]`)).toBeTruthy();
    }
    const active = root.querySelector('[data-entry="annual"]');
    expect(active?.classList.contains('catalog__item--active')).toBe(true);
    // Every entry carries its concise description.
    expect(root.querySelector('[data-entry="spending-category"]')?.textContent).toContain(
      'ripiegate per categoria',
    );
  });

  it('selects an entry through its deep link with the preset params', () => {
    routeParams['report'] = 'spending-category';
    const fixture = TestBed.createComponent(ReportsComponent);
    flushBase();
    const request = http.expectOne((r) => r.url === ACTIVITY_URL);
    // The entry presets the category axis and the last-12-months
    // window, resolved over today (the roll-forward maths).
    expect(request.request.params.get('group_by')).toBe('category');
    const today = new Date().toISOString().slice(0, 10);
    expect(request.request.params.get('from')).toBe(shiftMonths(today, 12));
    expect(request.request.params.get('to')).toBe(today);
    request.flush(ACTIVITY_BY_CATEGORY);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="view-title"]')?.textContent).toContain(
      'Destinazioni di spesa',
    );
    expect(root.querySelector('[data-entry="spending-category"]')?.classList.contains('catalog__item--active')).toBe(true);
  });

  it('falls back to the default entry on an unknown deep link', () => {
    routeParams['report'] = 'ghost';
    const fixture = TestBed.createComponent(ReportsComponent);
    flushBase();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const internal = fixture.componentInstance as unknown as ReportsInternal;
    expect(root.querySelector('[data-testid="annual-table"]')).toBeTruthy();
    expect(internal.lastEntry()).toBe('annual');
  });

  // -- The favorites (issue #18) -------------------------------------------------

  it('saves a favorite, shows it under Preferiti and guards duplicates', () => {
    const { fixture, root, internal } = render('monthly');
    internal.openSave();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="fav-form"]')).toBeTruthy();

    // An empty name is rejected inline.
    internal.saveName.set('   ');
    internal.saveFavorite();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="fav-error"]')?.textContent).toContain('nome');
    expect(internal.favorites().length).toBe(0);

    internal.saveName.set('Le mie spese');
    internal.saveFavorite();
    fixture.detectChanges();
    expect(internal.favorites().length).toBe(1);
    expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
      'Preferito salvato',
    );
    // The favorites group appears with the named item.
    const favoriteGroup = root.querySelector('[data-group="favorites"]');
    expect(favoriteGroup).toBeTruthy();
    const item = favoriteGroup?.querySelector('[data-entry]');
    expect(item?.textContent).toContain('Le mie spese');

    // A case-insensitive duplicate is rejected (the #37 pattern).
    internal.openSave();
    internal.saveName.set('LE MIE SPESE');
    internal.saveFavorite();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="fav-error"]')?.textContent).toContain('già');
    expect(internal.favorites().length).toBe(1);
  });

  it('persists favorites across restarts and reopens one with its controls', () => {
    const { internal } = render('monthly');
    internal.openSave();
    internal.saveName.set('Rotante');
    internal.saveFavorite();
    // The write-back effect needs a flush (the ADR-017 family).
    TestBed.flushEffects();
    const stored = JSON.parse(localStorage.getItem('reports.favorites') ?? '[]') as FavoriteReport[];
    expect(stored.length).toBe(1);
    expect(stored[0].name).toBe('Rotante');
    expect(stored[0].entryId).toBe('monthly');

    // A fresh component (the restart) reads the persisted favorite.
    const fixture2 = TestBed.createComponent(ReportsComponent);
    flushBase();
    http.expectOne((r) => r.url === ACTIVITY_URL).flush(ACTIVITY);
    drainBreakdown();
    fixture2.detectChanges();
    const root2 = fixture2.nativeElement as HTMLElement;
    const favoriteItem = root2.querySelector('[data-group="favorites"] [data-entry]') as HTMLElement;
    expect(favoriteItem).toBeTruthy();
    expect(favoriteItem.textContent).toContain('Rotante');

    // Reopening applies the snapshot: the monthly entry's own controls
    // (month axis, no preset window).
    favoriteItem.click();
    fixture2.detectChanges();
    const reopened = http.expectOne((r) => r.url === ACTIVITY_URL);
    expect(reopened.request.params.get('group_by')).toBe('month');
    expect(reopened.request.params.has('from')).toBe(false);
    reopened.flush(ACTIVITY);
    drainBreakdown();
    fixture2.detectChanges();
    const active = root2.querySelector('[data-group="favorites"] [data-entry]');
    expect(active?.classList.contains('catalog__item--active')).toBe(true);
  });

  it('rolls a relative preset forward when a favorite reopens', () => {
    const { fixture, internal } = render('monthly');
    internal.favorites.update((list) => [
      ...list,
      {
        id: 'fav-x',
        name: 'Sempre recenti',
        entryId: 'spending-category',
        preset: 'last12m',
        // Stale dates from a year ago: the preset must win.
        from: '2024-01-01',
        to: '2024-12-31',
        groupBy: 'category',
      },
    ]);
    internal.select('fav-x');
    fixture.detectChanges();

    const request = http.expectOne(
      (r) => r.url === ACTIVITY_URL && r.params.get('group_by') === 'category',
    );
    const today = new Date().toISOString().slice(0, 10);
    expect(request.request.params.get('from')).toBe(shiftMonths(today, 12));
    expect(request.request.params.get('to')).toBe(today);
    request.flush(ACTIVITY_BY_CATEGORY);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="view-title"]')?.textContent).toContain('Sempre recenti');
    expect(root.querySelector('[data-group="favorites"] [data-entry]')?.classList.contains('catalog__item--active')).toBe(true);
  });

  it('removes a favorite through the confirm dialog', async () => {
    const { fixture, root, internal } = render('monthly');
    internal.openSave();
    internal.saveName.set('Temporanea');
    internal.saveFavorite();
    internal.select(internal.favorites()[0].id);
    fixture.detectChanges();
    http.expectOne((r) => r.url === ACTIVITY_URL).flush(ACTIVITY);
    drainBreakdown();
    fixture.detectChanges();

    const removeButton = root.querySelector(
      '[data-group="favorites"] [data-testid="fav-remove"]',
    ) as HTMLElement;
    expect(removeButton).toBeTruthy();
    removeButton.click();
    fixture.detectChanges();

    // D11: the dialog renders into document.body and needs a CD tick;
    // the closed dialog stays in the DOM in happy-dom.
    await vi.waitFor(() => {
      const dialog = document.querySelector('[data-testid="confirm-dialog"]');
      expect(dialog).toBeTruthy();
      expect(dialog?.textContent).toContain('Temporanea');
    });
    const accept = document.querySelector(
      '[data-testid="confirm-dialog"] [data-testid="confirm-accept"]',
    ) as HTMLElement;
    accept.click();
    await vi.waitFor(() => {
      expect(internal.favorites().length).toBe(0);
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    });
    // Two snackbars can be in flight (the save one is still exiting —
    // the #14 family): assert on ANY container, not the first.
    const containers = document.querySelectorAll('mat-snack-bar-container');
    expect(
      Array.from(containers).some((container) =>
        container.textContent?.includes('Preferito rimosso'),
      ),
    ).toBe(true);
    // The removed favorite was the active selection: the default
    // entry takes over and the empty group disappears.
    expect(internal.lastEntry()).toBe('annual');
    expect(root.querySelector('[data-testid="annual-table"]')).toBeTruthy();
    expect(root.querySelector('[data-group="favorites"]')).toBeNull();
  });

  // -- The filters & chips (issue #18) -------------------------------------------

  it('drops a filter whose row vanished and flags it (the ledger switch)', () => {
    const { fixture, root, internal } = render('monthly');
    internal.setAccountFilter(99);
    fixture.detectChanges();

    // The request carries no account param (the row is gone).
    const request = http.expectOne((r) => r.url === ACTIVITY_URL);
    expect(request.request.params.has('account')).toBe(false);
    request.flush(ACTIVITY);
    drainBreakdown();
    fixture.detectChanges();

    expect(root.querySelector('[data-testid="filters-gone"]')).toBeTruthy();
    const chip = root.querySelector('[data-chip="account"]');
    expect(chip?.classList.contains('chip--missing')).toBe(true);
    expect(chip?.textContent).toContain('#99');

    internal.clearFilters();
    fixture.detectChanges();
    const cleared = http.expectOne((r) => r.url === ACTIVITY_URL);
    cleared.flush(ACTIVITY);
    drainBreakdown();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="filters-gone"]')).toBeNull();
  });

  it('shows the active filter chips and clears them individually', () => {
    const { fixture, root, internal } = render('monthly');
    internal.setAccountFilter(1);
    fixture.detectChanges();
    const accountReq = http.expectOne((r) => r.url === ACTIVITY_URL);
    expect(accountReq.request.params.get('account')).toBe('1');
    accountReq.flush(ACTIVITY);
    drainBreakdown();
    internal.setBaseCurrency(43);
    fixture.detectChanges();
    const baseReq = http.expectOne((r) => r.url === ACTIVITY_URL);
    expect(baseReq.request.params.get('base_currency')).toBe('43');
    baseReq.flush(ACTIVITY);
    drainBreakdown();
    fixture.detectChanges();

    const chips = root.querySelectorAll('[data-testid="filter-chips"] [data-chip]');
    expect(chips.length).toBe(2);
    const accountChip = root.querySelector('[data-chip="account"]');
    expect(accountChip?.textContent).toContain('Conto test');
    expect(accountChip?.classList.contains('chip--missing')).toBe(false);
    const baseChip = root.querySelector('[data-chip="baseCurrency"]');
    expect(baseChip?.textContent).toContain('EUR');

    const clear = accountChip?.querySelector('[data-testid="chip-clear"]') as HTMLElement;
    clear.click();
    fixture.detectChanges();
    const after = http.expectOne((r) => r.url === ACTIVITY_URL);
    expect(after.request.params.has('account')).toBe(false);
    after.flush(ACTIVITY);
    drainBreakdown();
    fixture.detectChanges();
    expect(root.querySelector('[data-chip="account"]')).toBeNull();
  });

  it('charts the month axis and hides the chart on the other axes', () => {
    // The category entry presets the category axis: no chart there.
    const { fixture, root, internal } = render('spending-category', {
      activity: ACTIVITY_BY_CATEGORY,
    });
    expect(root.querySelector('[data-testid="activity-chart"]')).toBeNull();

    internal.setGroupBy('month');
    fixture.detectChanges();
    const request = http.expectOne((r) => r.url === ACTIVITY_URL);
    request.flush(ACTIVITY);
    fixture.detectChanges();
    const chart = root.querySelector('[data-testid="activity-chart"]');
    expect(chart).toBeTruthy();
    // The legend carries the two series (Money's sign convention:
    // expenses stay negative, plotted as returned).
    expect(chart?.textContent).toContain('Entrate');
    expect(chart?.textContent).toContain('Uscite');

    internal.setGroupBy('category');
    fixture.detectChanges();
    const back = http.expectOne((r) => r.url === ACTIVITY_URL);
    back.flush(ACTIVITY_BY_CATEGORY);
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="activity-chart"]')).toBeNull();
    expect(root.querySelectorAll('[data-testid="activity-row"]')).toHaveLength(2);
  });

  // -- The monthly statement (issue #24) ----------------------------------------

  /** Builds a statement fixture over the REAL clock (the component's
   * `todayIso` is the real today): the current month (partial), the
   * previous month (negative savings — the percentage guard), a
   * zero-activity gap (covered, no fold row) and the oldest month
   * (unavailable history). */
  function statementActivity(): ReportActivity {
    const current = statementMonthOf(new Date().toISOString().slice(0, 10));
    return {
      ...ACTIVITY_EMPTY,
      rows: [
        activityRow({ period: current, income: 1000, expenses: -400, net: 600, operations: 5 }),
        activityRow({
          period: shiftPeriod(current, -1),
          income: 100,
          expenses: -300,
          net: -200,
          operations: 2,
        }),
        activityRow({
          period: shiftPeriod(current, -3),
          income: 500,
          expenses: -500,
          net: 0,
          operations: 1,
        }),
      ],
      income: 1600,
      expenses: -1200,
      net: 400,
      operations: 8,
    };
  }

  it('renders the archive reverse-chronologically with the honest flags', () => {
    const current = statementMonthOf(new Date().toISOString().slice(0, 10));
    const { root } = render('monthly', { activity: statementActivity() });

    const rows = root.querySelectorAll('[data-testid="statement-month"]');
    // The covered gap month is filled as zero activity: four months.
    expect(rows.length).toBe(4);
    expect(
      Array.from(rows).map((row) => (row as HTMLElement).getAttribute('data-period')),
    ).toEqual([
      current,
      shiftPeriod(current, -1),
      shiftPeriod(current, -2),
      shiftPeriod(current, -3),
    ]);
    // The current month opens selected and flagged in progress.
    const head = rows[0] as HTMLElement;
    expect(head.classList.contains('statement-row--selected')).toBe(true);
    expect(head.textContent).toContain('In corso');
    // The zero-activity month is distinguished from unavailable
    // history (the acceptance's clause).
    expect((rows[2] as HTMLElement).textContent).toContain('Nessun movimento');
    // The expenses read as a positive magnitude (ADR-041).
    expect(head.textContent).toContain('400,00');
    // The partial month's note carries its window.
    expect(root.querySelector('[data-testid="statement-partial"]')?.textContent).toContain(
      'Periodo parziale',
    );

    // The comparison section: the three metrics.
    const comparison = root.querySelector('[data-testid="statement-comparison"]');
    const metrics = comparison?.querySelectorAll('[data-testid="comparison-row"]');
    expect(metrics).toHaveLength(3);
    expect(comparison?.textContent).toContain('Reddito totale');
    expect(comparison?.textContent).toContain('Spese totali');
    expect(comparison?.textContent).toContain('Risparmi potenziali');
    // The negative savings baseline (−200): the absolute change stays
    // meaningful (600 − (−200) = 800) and the misleading percentage
    // becomes «—».
    expect(metrics?.[2]?.textContent).toContain('800,00');
    expect(metrics?.[2]?.textContent).toContain('—');
  });

  it('navigates the archive without losing the account scope', () => {
    const current = statementMonthOf(new Date().toISOString().slice(0, 10));
    const { fixture, root, internal } = render('monthly', { activity: statementActivity() });

    // The statement's own select re-runs the fold over the whole
    // coverage: the month grouping, the account, no from/to.
    internal.setStatementAccount(1);
    fixture.detectChanges();
    const scoped = http.expectOne((r) => r.url === ACTIVITY_URL);
    expect(scoped.request.params.get('account')).toBe('1');
    expect(scoped.request.params.get('group_by')).toBe('month');
    expect(scoped.request.params.has('from')).toBe(false);
    expect(scoped.request.params.has('to')).toBe(false);
    scoped.flush(statementActivity());
    fixture.detectChanges();

    // The breakdown pair follows the scope: EVERY windowed fold
    // carries the account and the category grouping (issue #25's
    // "preserve all filters, including the correct comparison
    // month").
    const pair = drainBreakdown();
    expect(pair.length).toBe(2);
    for (const request of pair) {
      expect(request.request.params.get('account')).toBe('1');
      expect(request.request.params.get('group_by')).toBe('category');
      expect(request.request.params.has('from')).toBe(true);
    }

    // The shared chip carries the scope.
    const chip = () => root.querySelector('[data-testid="filter-chips"] [data-chip="account"]');
    expect(chip()?.textContent).toContain('Conto test');
    const selected = () => root.querySelector('.statement-row--selected') as HTMLElement;
    expect(selected().getAttribute('data-period')).toBe(current);

    // Previous month: the archive is NOT re-requested (the selection
    // is client-side), but the breakdown pair follows — and the
    // scope survives by construction (the acceptance's clause).
    (root.querySelector('[data-testid="statement-prev"]') as HTMLElement).click();
    fixture.detectChanges();
    const navPair = drainBreakdown();
    for (const request of navPair) {
      expect(request.request.params.get('account')).toBe('1');
    }
    expect(selected().getAttribute('data-period')).toBe(shiftPeriod(current, -1));
    expect(chip()?.textContent).toContain('Conto test');

    // Next month: back to the current month.
    (root.querySelector('[data-testid="statement-next"]') as HTMLElement).click();
    fixture.detectChanges();
    drainBreakdown();
    expect(selected().getAttribute('data-period')).toBe(current);
  });

  it('guards the percentages and marks the unavailable history', () => {
    const current = statementMonthOf(new Date().toISOString().slice(0, 10));
    const { fixture, root } = render('monthly', { activity: statementActivity() });

    // The month AFTER the zero-activity gap: its previous month
    // EXISTS (zeros) — the comparison shows them, and the percentages
    // of a zero baseline stay «—» (the misleading-percentage clause).
    const afterGap = root.querySelector(
      `[data-testid="statement-month"][data-period="${shiftPeriod(current, -1)}"]`,
    ) as HTMLElement;
    afterGap.click();
    fixture.detectChanges();
    drainBreakdown();
    const metrics = root.querySelectorAll('[data-testid="comparison-row"]');
    expect(metrics.length).toBe(3);
    for (const metric of metrics) {
      // The prev cell carries the gap month's zeros.
      expect(metric.textContent).toContain('0,00');
      // The change % column: «—» on every row (zero baselines).
      expect(metric.lastElementChild?.textContent?.trim()).toBe('—');
    }

    // The oldest month: no previous month in the archive — the
    // comparison reads unavailable history, not zeros.
    const oldest = root.querySelector(
      `[data-testid="statement-month"][data-period="${shiftPeriod(current, -3)}"]`,
    ) as HTMLElement;
    oldest.click();
    fixture.detectChanges();
    // The oldest month has no previous fold: the pair is a SINGLE
    // windowed request (the of(null) placeholder).
    drainBreakdown();
    expect(root.querySelector('[data-testid="statement-comparison"]')?.textContent).toContain(
      'Storia non disponibile',
    );
  });

  // -- The spending breakdown (issue #25) ------------------------------------

  it('compares two months with stable colours, the Altre membership and the refund bucket', () => {
    const { fixture, root } = render('monthly', { activity: statementActivity() });

    expect(
      root.querySelector('[data-testid="statement-breakdown"]')?.textContent,
    ).toContain('Spese mensili a confronto');
    const prevFig = root.querySelector('[data-testid="pie-fig-prev"]');
    const currFig = root.querySelector('[data-testid="pie-fig-curr"]');
    expect(prevFig?.querySelector('[data-testid="pie-svg"]')).toBeTruthy();
    expect(currFig?.querySelector('[data-testid="pie-svg"]')).toBeTruthy();

    // The current pie: the two big categories stay slices; the two
    // small ones (15,00 each) group under «Altre» (the 10% cap of
    // 380,00 = 38,00 → 30,00 fits).
    const legend = currFig?.querySelectorAll('[data-testid="pie-legend-item"]');
    expect(legend?.length).toBe(3);
    expect(legend?.[0]?.textContent).toContain('Alimentari');
    expect(legend?.[1]?.textContent).toContain('Affitti');
    expect(legend?.[2]?.textContent).toContain('Altre');
    expect(legend?.[2]?.textContent).toContain('30,00');

    // The «Altre» membership is inspectable (magnitude-descending
    // display order, the tie falls to the name).
    (currFig?.querySelector('[data-testid="pie-other-toggle"]') as HTMLElement).click();
    fixture.detectChanges();
    const members = currFig?.querySelectorAll(
      '[data-testid="pie-members"] .xm-pie__member-label',
    );
    expect(
      Array.from(members ?? []).map((el) => el.textContent?.trim()),
    ).toEqual(['Tempo libero', 'Trasporti']);

    // The previous pie: both categories kept — a lone «Altre»
    // member would carry no information (the module's guard).
    const prevLegend = prevFig?.querySelectorAll('[data-testid="pie-legend-item"]');
    expect(prevLegend?.length).toBe(2);
    expect(prevFig?.querySelector('[data-testid="pie-other-toggle"]')).toBeNull();

    // Colour stability: the union map orders names ascending
    // (Affitti chart-1, Alimentari chart-2) — the SAME hue on both
    // pies (the acceptance's clause).
    const chipOf = (fig: Element | null, label: string): string => {
      const item = Array.from(
        fig?.querySelectorAll('[data-testid="pie-legend-item"]') ?? [],
      ).find((candidate) => candidate.textContent?.includes(label));
      return item?.querySelector('.xm-pie__chip')?.className ?? '';
    };
    const currChip = chipOf(currFig, 'Alimentari');
    expect(currChip).toContain('xm-pie__chip--chart-2');
    expect(chipOf(prevFig, 'Alimentari')).toBe(currChip);

    // The refund bucket (Stipendio: no expense leg, positive net —
    // the pie cannot represent it).
    const refunds = root.querySelector('[data-testid="statement-refunds"]');
    expect(refunds?.textContent).toContain('Stipendio');
    // The apostrophe regrouping applies (useGrouping forces it even
    // for 4-digit integers in it-IT): "2'000,00".
    expect(refunds?.textContent).toContain("2'000,00");

    // The reconciliation note anchors on |expenses| (380,00).
    expect(root.querySelector('[data-testid="statement-reconciled"]')?.textContent).toContain(
      '380,00',
    );
  });

  it('twins the pies with an accessible comparison table and the observations', () => {
    const { root } = render('monthly', { activity: statementActivity() });

    const rows = root.querySelectorAll('[data-testid="category-comparison-row"]');
    expect(rows.length).toBe(4);
    // Current magnitude descending; the 15,00 tie falls to the name
    // (Tempo libero before Trasporti).
    expect(rows[0]?.textContent).toContain('Alimentari');
    expect(rows[0]?.textContent).toContain('200,00');
    expect(rows[0]?.textContent).toContain('250,00');
    expect(rows[0]?.textContent).toContain('50,00');
    expect(rows[1]?.textContent).toContain('Affitti');
    expect(rows[1]?.textContent).toContain('150,00');
    expect(rows[1]?.textContent).toContain('100,00');
    expect(rows[2]?.textContent).toContain('Tempo libero');
    expect(rows[3]?.textContent).toContain('Trasporti');
    // The honest zero baseline: prev 0,00 shows, but the percentage
    // stays «—» (no division by zero).
    expect(rows[2]?.textContent).toContain('0,00');
    expect(rows[2]?.lastElementChild?.textContent?.trim()).toBe('—');

    // The observations: income up (+900 over a positive baseline →
    // the percentage shows), savings up (+800 over a NEGATIVE
    // baseline → the percentage stays out), the changed categories
    // by |Δ| descending, then the new ones.
    const obs = root.querySelectorAll(
      '[data-testid="statement-observations"] [data-testid="observation"]',
    );
    expect(obs.length).toBe(6);
    expect(obs[0]?.textContent).toContain('Reddito in aumento di 900,00');
    expect(obs[1]?.textContent).toContain('Risparmi in aumento di 800,00');
    // The changed pair ties on |Δ| = 50,00 — the name tie-break
    // orders Affitti before Alimentari (the module's contract).
    expect(obs[2]?.textContent).toContain('Variazione «Affitti»');
    expect(obs[2]?.textContent).toContain('50,00');
    expect(obs[3]?.textContent).toContain('Variazione «Alimentari»');
    expect(obs[3]?.textContent).toContain('50,00');
    expect(obs[4]?.textContent).toContain('Nuova spesa: Tempo libero (15,00)');
    expect(obs[5]?.textContent).toContain('Nuova spesa: Trasporti (15,00)');
    // The category observations are the clickable ones (the metric
    // notes are plain text).
    expect(obs[0]?.tagName).toBe('SPAN');
    expect(obs[2]?.tagName).toBe('BUTTON');
  });

  it('opens the detail dialog for the clicked month and category', async () => {
    const current = statementMonthOf(new Date().toISOString().slice(0, 10));
    const { fixture, root } = render('monthly', { activity: statementActivity() });

    (
      root.querySelector(
        '[data-testid="pie-fig-curr"] [data-testid="pie-legend-item"]',
      ) as HTMLElement
    ).click();
    fixture.detectChanges();

    // The dialog renders into document.body (the D11 family).
    const title = document.querySelector('[data-testid="statement-detail-title"]');
    expect(title?.textContent).toContain('Dettaglio: Alimentari');
    expect(document.querySelector('[data-testid="sd-window"]')?.textContent).toContain(
      `${current}-01`,
    );

    // The dialog's request: the month window + the category + the
    // row cap (no account param — the filter is unset).
    const txReq = http.expectOne(
      (r) => r.url === '/api/v1/owned/transactions' && r.params.get('category') === '12',
    );
    expect(txReq.request.params.get('from')).toBe(`${current}-01`);
    expect(txReq.request.params.get('limit')).toBe('500');
    expect(txReq.request.params.has('account')).toBe(false);
    txReq.flush({ transactions: [], total: 0, limit: 500, offset: 0 });
    fixture.detectChanges();
    expect(document.querySelector('[data-testid="sd-empty"]')).toBeTruthy();

    // The close button closes it (happy-dom keeps the closed dialog
    // attached — wait the removal out, the D11 family).
    (
      document.querySelector('[data-testid="statement-detail-close"]') as HTMLElement
    ).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="statement-detail-title"]')).toBeNull();
    });
  });

  it('reports an empty month honestly (no pie, no division by zero)', () => {
    const current = statementMonthOf(new Date().toISOString().slice(0, 10));
    const gap = shiftPeriod(current, -2);
    const { fixture, root } = render('monthly', { activity: statementActivity() });

    // The zero-activity gap month: the pair re-fires, the selected
    // fold comes back empty.
    (
      root.querySelector(
        `[data-testid="statement-month"][data-period="${gap}"]`,
      ) as HTMLElement
    ).click();
    fixture.detectChanges();
    drainBreakdown({ breakdownCurr: BD_EMPTY });
    // The flush lands inside the drain: the view re-renders only on
    // the next change-detection tick (the zoneless pin).
    fixture.detectChanges();

    const currFig = root.querySelector('[data-testid="pie-fig-curr"]');
    expect(currFig?.querySelector('[data-testid="chart-empty"]')).toBeTruthy();
    expect(currFig?.querySelector('[data-testid="pie-svg"]')).toBeNull();

    const obs = root.querySelectorAll(
      '[data-testid="statement-observations"] [data-testid="observation"]',
    );
    expect(
      Array.from(obs).some((o) => o.textContent?.includes('Nessuna spesa registrata')),
    ).toBe(true);

    // The comparison table: only the previous month's categories —
    // every current cell reads the honest zero.
    const rows = root.querySelectorAll('[data-testid="category-comparison-row"]');
    expect(rows.length).toBe(2);
    expect(rows[0]?.textContent).toContain('0,00');
  });

  it('marks the oldest month as unavailable history (one fold, no previous pie)', () => {
    const current = statementMonthOf(new Date().toISOString().slice(0, 10));
    const oldest = shiftPeriod(current, -3);
    const { fixture, root } = render('monthly', { activity: statementActivity() });

    (
      root.querySelector(
        `[data-testid="statement-month"][data-period="${oldest}"]`,
      ) as HTMLElement
    ).click();
    fixture.detectChanges();
    // The archive's oldest month has no previous fold: ONE windowed
    // request (the of(null) placeholder keeps the forkJoin's shape).
    const pair = drainBreakdown();
    expect(pair.length).toBe(1);
    fixture.detectChanges();

    expect(root.querySelector('[data-testid="pie-fig-prev"]')).toBeNull();
    const obs = root.querySelectorAll(
      '[data-testid="statement-observations"] [data-testid="observation"]',
    );
    expect(obs.length).toBe(1);
    expect(obs[0]?.textContent).toContain('Storia non disponibile');
    // The comparison table's prev column reads the same.
    expect(root.querySelector('[data-testid="category-comparison"]')?.textContent).toContain(
      'Storia non disponibile',
    );
  });

  // -- Issue #26: the month-total detail view ---------------------------------

  it('opens the month total over the WHOLE category set', async () => {
    const current = statementMonthOf(new Date().toISOString().slice(0, 10));
    const { fixture, root } = render('monthly', { activity: statementActivity() });

    (root.querySelector('[data-testid="pie-total-curr"]') as HTMLElement).click();
    fixture.detectChanges();

    const title = document.querySelector('[data-testid="statement-detail-title"]');
    expect(title?.textContent).toContain('Totale spese');
    expect(document.querySelector('[data-testid="sd-window"]')?.textContent).toContain(
      `${current}-01`,
    );

    // ONE request per category of the month: the two kept slices
    // (12, 13) plus the «Altre» membership (14, 15) — the slices sum
    // to |expenses| exactly, so the dialog's full-result subtotal
    // reconciles with the clicked measure.
    const requests = http.match((r) => r.url === '/api/v1/owned/transactions');
    expect(requests).toHaveLength(4);
    const categories = requests
      .map((request) => request.request.params.get('category'))
      .sort();
    expect(categories).toEqual(['12', '13', '14', '15']);
    for (const request of requests) {
      expect(request.request.params.get('from')).toBe(`${current}-01`);
    }
    requests.forEach((request) =>
      request.flush({ transactions: [], total: 0, limit: 500, offset: 0 }),
    );
    fixture.detectChanges();
    expect(document.querySelector('[data-testid="sd-empty"]')).toBeTruthy();

    (
      document.querySelector('[data-testid="statement-detail-close"]') as HTMLElement
    ).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="statement-detail-title"]')).toBeNull();
    });
  });

  it('opens the previous month total with its own window', async () => {
    const current = statementMonthOf(new Date().toISOString().slice(0, 10));
    const prev = shiftPeriod(current, -1);
    const { fixture, root } = render('monthly', { activity: statementActivity() });

    (root.querySelector('[data-testid="pie-total-prev"]') as HTMLElement).click();
    fixture.detectChanges();

    expect(document.querySelector('[data-testid="sd-window"]')?.textContent).toContain(
      `${prev}-01`,
    );

    // The previous fold has NO «Altre» members (the module's
    // promote-back guard): two categories, two requests over the
    // previous month's own window.
    const requests = http.match((r) => r.url === '/api/v1/owned/transactions');
    expect(requests).toHaveLength(2);
    const categories = requests
      .map((request) => request.request.params.get('category'))
      .sort();
    expect(categories).toEqual(['12', '13']);
    for (const request of requests) {
      expect(request.request.params.get('from')).toBe(`${prev}-01`);
    }
    requests.forEach((request) =>
      request.flush({ transactions: [], total: 0, limit: 500, offset: 0 }),
    );
    fixture.detectChanges();
    expect(document.querySelector('[data-testid="sd-empty"]')).toBeTruthy();

    (
      document.querySelector('[data-testid="statement-detail-close"]') as HTMLElement
    ).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="statement-detail-title"]')).toBeNull();
    });
  });

  it('reports the empty month total honestly (zero requests)', async () => {
    const current = statementMonthOf(new Date().toISOString().slice(0, 10));
    const gap = shiftPeriod(current, -2);
    const { fixture, root } = render('monthly', { activity: statementActivity() });

    // The zero-activity gap month: the pair re-fires, the selected
    // fold comes back empty.
    (
      root.querySelector(
        `[data-testid="statement-month"][data-period="${gap}"]`,
      ) as HTMLElement
    ).click();
    fixture.detectChanges();
    drainBreakdown({ breakdownCurr: BD_EMPTY });
    fixture.detectChanges();

    (root.querySelector('[data-testid="pie-total-curr"]') as HTMLElement).click();
    fixture.detectChanges();

    // The empty-category guard renders the empty state synchronously
    // (forkJoin([]) emits asynchronously in this rxjs — the component
    // guards it before the forkJoin), and fires zero requests.
    expect(document.querySelector('[data-testid="sd-empty"]')).toBeTruthy();
    expect(http.match(() => true)).toHaveLength(0);

    (
      document.querySelector('[data-testid="statement-detail-close"]') as HTMLElement
    ).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="statement-detail-title"]')).toBeNull();
    });
  });

  it('restores the keyboard focus on close (the acceptance clause)', async () => {
    const { fixture, root } = render('monthly', { activity: statementActivity() });

    const row = root.querySelector(
      '[data-testid="category-comparison-row"]',
    ) as HTMLElement;
    row.focus();
    expect(document.activeElement).toBe(row);
    row.click();
    fixture.detectChanges();

    // The dialog's single request (the Alimentari category).
    const request = http.expectOne(
      (r) => r.url === '/api/v1/owned/transactions' && r.params.get('category') === '12',
    );
    request.flush({ transactions: [], total: 0, limit: 500, offset: 0 });
    fixture.detectChanges();

    (
      document.querySelector('[data-testid="statement-detail-close"]') as HTMLElement
    ).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="statement-detail-title"]')).toBeNull();
    });
    // The invoker's element holds the focus again (the connected
    // guard skips a re-rendered invoker — this row is still there).
    expect(document.activeElement).toBe(row);
  });

  // --- The grouped spending lists (issue #22 / T05) --------------------------

  it('renders the grouped spending list with headings and subtotals', () => {
    const { root } = render('spend-by-category');

    const groups = root.querySelectorAll('[data-testid="spend-group"]');
    expect(groups.length).toBe(3);
    // The headings follow the LEDGER order (date descending): the
    // transfer leg (01-25) opens the list with the null bucket, then
    // Alimentari (01-20 / 01-10), then Stipendio (01-05) — the group
    // list orders membership, the register orders the runs.
    expect(groups[0]?.textContent).toContain('Senza categoria');
    expect(groups[0]?.textContent).toContain('Operazioni: 1');
    expect(groups[1]?.textContent).toContain('Alimentari');
    expect(groups[1]?.textContent).toContain('Operazioni: 2');
    expect(groups[1]?.textContent).toContain('-110,00');
    expect(groups[2]?.textContent).toContain('Stipendio');
    // The regrouped apostrophe (the ADR-017 idiom): 2.000,00 -> 2'000,00.
    expect(groups[2]?.textContent).toContain("2'000,00");

    const rows = root.querySelectorAll('[data-testid="spend-row"]');
    expect(rows.length).toBe(4);
    // The register order: date descending (the 01-25 leg first).
    expect(rows[0]?.getAttribute('data-id')).toBe('4');

    // The grand total over the WHOLE merged ledger: net = -80 - 30 +
    // 2000 - 15 = 1875 (Money's raw-sign convention).
    expect(root.querySelector('[data-testid="spend-total"]')?.textContent).toContain(
      "1'875,00",
    );
    expect(root.querySelector('[data-testid="spend-sign-note"]')).toBeTruthy();
  });

  it('lists the flat account-operations view without group headings', () => {
    const { root } = render('account-operations');
    expect(root.querySelectorAll('[data-testid="spend-group"]').length).toBe(0);
    expect(root.querySelectorAll('[data-testid="spend-row"]').length).toBe(4);
    expect(root.querySelector('[data-testid="spend-table"]')).toBeTruthy();
  });

  it('groups by payee with the null bucket last in its run', () => {
    const { root } = render('spend-by-payee');
    const groups = root.querySelectorAll('[data-testid="spend-group"]');
    expect(groups.length).toBe(3);
    // Same ledger order: the uncategorised leg (01-25) first, then
    // Supermercato (01-20 / 01-10), then Datore di lavoro (01-05).
    expect(groups[0]?.textContent).toContain('Senza controparte');
    expect(groups[1]?.textContent).toContain('Supermercato');
    expect(groups[2]?.textContent).toContain('Datore di lavoro');
  });

  it('filters by direction client-side, never refetching', () => {
    const { fixture, root, internal } = render('spend-by-category');

    internal.setSpendDirection('expense');
    drainSplits(http);
    fixture.detectChanges();

    // The income row is gone; the two expense groups remain.
    expect(root.querySelectorAll('[data-testid="spend-row"]').length).toBe(3);
    const groups = root.querySelectorAll('[data-testid="spend-group"]');
    expect(groups.length).toBe(2);
    expect(groups[1]?.textContent).toContain('Alimentari');
    // No new register request: the direction filter is a computed.
    expect(http.match(() => true)).toHaveLength(0);

    internal.setSpendDirection('income');
    drainSplits(http);
    fixture.detectChanges();
    expect(root.querySelectorAll('[data-testid="spend-row"]').length).toBe(1);
    expect(root.querySelector('[data-testid="spend-group"]')?.textContent).toContain(
      'Stipendio',
    );
    expect(http.match(() => true)).toHaveLength(0);
  });

  it('merges one register request per selected account', () => {
    const { fixture, root, internal } = render('account-operations');

    internal.toggleSpendAccount(1, true);
    const one = http.expectOne((r) => r.url === TX_URL && r.params.get('account') === '1');
    one.flush(txPage([tx(1)]));
    drainSplits(http);

    // Both accounts selected: TWO requests, one per account.
    internal.toggleSpendAccount(3, true);
    const pair = http.match((r) => r.url === TX_URL);
    expect(pair.length).toBe(2);
    expect(
      pair.map((r) => r.request.params.get('account')).sort(),
    ).toEqual(['1', '3']);
    pair
      .sort((a, b) =>
        (a.request.params.get('account') ?? '').localeCompare(
          b.request.params.get('account') ?? '',
        ),
      )
      .forEach((request, index) =>
        request.flush(
          txPage([
            index === 0
              ? tx(1, { date: '2026-01-20', amount: -80 })
              : tx(3, {
                  date: '2026-01-05',
                  account_id: 3,
                  account_name: 'Titoli',
                  category_id: 7,
                  category_name: 'Stipendio',
                  payee_id: 22,
                  payee_name: 'Datore di lavoro',
                  amount: 2000,
                }),
          ]),
        ),
      );
    drainSplits(http);
    fixture.detectChanges();

    // The merged list keeps the register order (date descending) and
    // each row keeps its own account name.
    const rows = root.querySelectorAll('[data-testid="spend-row"]');
    expect(rows.length).toBe(2);
    expect(rows[0]?.getAttribute('data-id')).toBe('1');
    expect(rows[0]?.textContent).toContain('Conto test');
    expect(rows[1]?.textContent).toContain('Titoli');
  });

  it('identifies transfers separately from spending', () => {
    const { root } = render('spend-by-category');
    expect(root.querySelector('[data-testid="spend-transfers"]')?.textContent).toContain(
      'di cui 1 trasferimenti',
    );
    // The transfer leg carries the counterpart badge.
    const row4 = root.querySelector('[data-testid="spend-row"][data-id="4"]');
    expect(row4?.querySelector('.sl-transfer')).toBeTruthy();
  });

  it('shows the honest empty state for no spending', () => {
    const { root } = render('spend-by-category', { transactions: txPage([]) });
    expect(root.querySelector('[data-testid="spend-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="spend-table"]')).toBeNull();
    // Zero rows fire zero splits requests.
    expect(http.match(() => true)).toHaveLength(0);
  });

  it('pages the merged list client-side', () => {
    const many = Array.from({ length: DETAIL_PAGE_SIZE + 1 }, (_, index) => tx(100 + index));
    const { fixture, root, internal } = render('account-operations', {
      transactions: txPage(many),
    });

    expect(root.querySelectorAll('[data-testid="spend-row"]').length).toBe(DETAIL_PAGE_SIZE);
    const prev = () =>
      root.querySelector('[data-testid="spend-page-prev"]') as HTMLButtonElement;
    expect(prev().disabled).toBe(true);

    internal.nextSpendPage();
    drainSplits(http);
    fixture.detectChanges();

    const page2 = root.querySelectorAll('[data-testid="spend-row"]');
    expect(page2.length).toBe(1);
    // Every row shares the fixture date: the id tie-break (descending)
    // puts the lowest id on the last page.
    expect(page2[0]?.getAttribute('data-id')).toBe('100');
    expect(prev().disabled).toBe(false);
  });

  it('computes the share column with a defined denominator', () => {
    const { root } = render('spending-category', { activity: ACTIVITY_BY_CATEGORY });
    const shares = root.querySelectorAll('[data-testid="activity-share"]');
    expect(shares.length).toBe(2);
    // Stipendio: 0 of -110 -> 0,0 % (the -0 normalisation).
    expect(shares[0]?.textContent?.trim()).toBe('0,0%');
    // The uncategorised bucket: -110 of -110 -> 100,0 %.
    expect(shares[1]?.textContent?.trim()).toBe('100,0%');
    // The total row reconciles the column at 100,0 %.
    expect(root.querySelector('[data-testid="activity-total"]')?.textContent).toContain(
      '100,0%',
    );
  });

  it('renders the em dash when the denominator is zero', () => {
    const zero: ReportActivity = {
      ...ACTIVITY_BY_CATEGORY,
      income: 0,
      expenses: 0,
      net: 0,
      rows: [
        activityRow({ category_id: 7, category_name: 'Stipendio', income: 0, operations: 1 }),
      ],
    };
    const { internal } = render('spending-category', { activity: zero });
    expect(internal.shareText(zero.rows[0], zero)).toBe('—');
    expect(internal.totalShareText(zero)).toBe('—');
  });

  it('opens the exact contributing detail from a category row', () => {
    const { fixture, root, internal } = render('spending-category', {
      activity: ACTIVITY_BY_CATEGORY,
    });
    internal.activityFrom.set('2026-01-01');
    internal.activityTo.set('2026-01-31');

    const trigger = root.querySelector('[data-testid="activity-detail"]') as HTMLElement;
    expect(trigger.textContent).toContain('Stipendio');
    trigger.click();
    fixture.detectChanges();

    // The dialog folds by the clicked axis: the category param, the
    // shared window and the row cap.
    const req = http.expectOne((r) => r.url === TX_URL && r.params.get('category') === '7');
    expect(req.request.params.get('from')).toBe('2026-01-01');
    expect(req.request.params.get('to')).toBe('2026-01-31');
    req.flush(
      txPage([
        tx(5, {
          category_id: 7,
          category_name: 'Stipendio',
          payee_id: 22,
          payee_name: 'Datore di lavoro',
          amount: 2000,
        }),
      ]),
    );
    drainSplits(http);
    fixture.detectChanges();

    expect(
      document.querySelector('[data-testid="statement-detail-title"]')?.textContent,
    ).toContain('Stipendio');
    expect(document.querySelector('[data-testid="sd-window"]')?.textContent).toContain(
      '2026-01-01',
    );
  });

  it('opens the payee fold from a payee-axis row', () => {
    const { fixture, root } = render('spending-payee', { activity: ACTIVITY_BY_PAYEE });
    const trigger = root.querySelector('[data-testid="activity-detail"]') as HTMLElement;
    expect(trigger.textContent).toContain('Supermercato');
    trigger.click();
    fixture.detectChanges();

    // The payee axis switches the fold's param key.
    const req = http.expectOne((r) => r.url === TX_URL && r.params.get('payee') === '21');
    req.flush(txPage([tx(6)]));
    drainSplits(http);
    fixture.detectChanges();
    expect(
      document.querySelector('[data-testid="statement-detail-title"]')?.textContent,
    ).toContain('Supermercato');
  });

  it('reveals the split portions per row', () => {
    const { fixture, root } = render('spend-by-category', {
      splitsById: new Map([
        [
          1,
          [
            split(11, 1, { category_name: 'Alimentari', amount: -50 }),
            split(12, 1, { category_name: 'Trasporti', amount: -30 }),
          ],
        ],
      ]),
    });

    // The marker only renders for rows WITH splits.
    const toggle = () =>
      root.querySelector('[data-testid="spend-split-toggle"]') as HTMLElement;
    expect(root.querySelectorAll('[data-testid="spend-split-toggle"]').length).toBe(1);
    toggle().click();
    fixture.detectChanges();

    const portions = root.querySelectorAll('[data-testid="spend-split-portion"]');
    expect(portions.length).toBe(2);
    expect(portions[0]?.textContent).toContain('Alimentari');
    expect(portions[1]?.textContent).toContain('-30,00');

    // Re-query through a closure: the expansion re-rendered the row.
    toggle().click();
    fixture.detectChanges();
    expect(root.querySelectorAll('[data-testid="spend-split-portion"]').length).toBe(0);
  });

  // -- Issue #23: the cash-flow grid, the parity view, the budget pair -------

  it('renders the cash-flow grid with the gap month and the partial flag', () => {
    const { root } = render('cash-flow', { cashFlow: CF_FOLD });
    const rows = root.querySelectorAll('[data-testid="cashflow-row"]');
    // The window spans 2026-01..2026-03: the gap month is FILLED.
    expect(rows.length).toBe(3);
    const byPeriod = new Map(
      Array.from(rows).map((row) => [
        (row as HTMLElement).getAttribute('data-period'),
        row as HTMLElement,
      ]),
    );
    expect(byPeriod.get('2026-02')?.textContent).toContain('Nessun movimento');
    expect(byPeriod.get('2026-02')?.querySelector('xm-badge')).toBeTruthy();
    // The clipped end (to = 2026-03-15) is the incomplete period.
    expect(byPeriod.get('2026-03')?.textContent).toContain('In corso');
    expect(byPeriod.get('2026-01')?.querySelector('xm-badge')).toBeNull();
    // The chart carries three series (income/expenses/net).
    expect(root.querySelector('[data-testid="cashflow-chart"]')).toBeTruthy();
  });

  it('shows the projection hint without an account and chains the projection', () => {
    const { fixture, root, internal } = render('cash-flow', { cashFlow: CF_FOLD });
    expect(root.querySelector('[data-testid="cashflow-projection-hint"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="cashflow-projection"]')).toBeNull();

    // The account filter survives the ledger-switch clause → the fold
    // re-runs and the projection chains on the RESOLVED window.
    internal.setAccountFilter(1);
    fixture.detectChanges();
    http.expectOne((r) => r.url === ACTIVITY_URL).flush(CF_FOLD);
    const projectionReq = http.expectOne((r) => r.url === PROJECTION_URL);
    expect(projectionReq.request.params.get('account')).toBe('1');
    expect(projectionReq.request.params.get('from')).toBe('2026-01-01');
    projectionReq.flush(PROJECTION);
    fixture.detectChanges();

    expect(root.querySelector('[data-testid="cashflow-projection-hint"]')).toBeNull();
    const panel = root.querySelector('[data-testid="cashflow-projection"]');
    expect(panel).toBeTruthy();
    expect(panel?.textContent).toContain('Proiezione');
    expect(panel?.querySelector('[data-testid="cashflow-opening"]')?.textContent).toContain('100');
    expect(panel?.querySelector('[data-testid="cashflow-closing"]')?.textContent).toContain('240');
  });

  it('projects the dated items only (the aggregate row stays out)', () => {
    const { fixture, root, internal } = render('cash-flow', { cashFlow: CF_FOLD });
    internal.setAccountFilter(1);
    fixture.detectChanges();
    http.expectOne((r) => r.url === ACTIVITY_URL).flush(CF_FOLD);
    http.expectOne((r) => r.url === PROJECTION_URL).flush(PROJECTION);
    fixture.detectChanges();

    const months = root.querySelectorAll('[data-testid="cashflow-projected-month"]');
    expect(months.length).toBe(3);
    expect((months[0] as HTMLElement).getAttribute('data-period')).toBe('2026-01');
    expect((months[1] as HTMLElement).getAttribute('data-period')).toBe('2026-02');
    expect((months[2] as HTMLElement).getAttribute('data-period')).toBe('2026-03');
  });

  it('badges the surplus and reconciles the exact calendar year', () => {
    const { root, internal } = render('income-expense', { cashFlow: IE_FOLD });
    expect(root.querySelector('[data-testid="incomeexpense-state"]')?.textContent).toContain(
      'Avanzo',
    );
    const reconciliation = root.querySelector('[data-testid="incomeexpense-reconciliation"]');
    expect(reconciliation?.textContent).toContain('Riconciliazione');
    expect(reconciliation?.querySelector('[data-testid="incomeexpense-reconciled"]')?.textContent)
      .toContain('2026');
    expect(reconciliation?.querySelector('[data-testid="incomeexpense-mismatch"]')).toBeNull();
    // The contributing entries' deep link carries the resolved window.
    const link = root.querySelector('[data-testid="incomeexpense-open"]');
    expect(link).toBeTruthy();
    expect(internal.ieRegisterQuery()).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });

  it('reports the mismatch deltas when the totals drift', () => {
    const { root } = render('income-expense', { cashFlow: IE_FOLD_DRIFT });
    // Net 31000 > 0 → surplus; the deltas read in the note.
    expect(root.querySelector('[data-testid="incomeexpense-state"]')?.textContent).toContain(
      'Avanzo',
    );
    const mismatch = root.querySelector('[data-testid="incomeexpense-mismatch"]');
    expect(mismatch).toBeTruthy();
    expect(mismatch?.textContent).toContain('2026');
    expect(mismatch?.textContent).toContain('350,24');
    expect(mismatch?.textContent).toContain('571,33');
    expect(mismatch?.textContent).toContain('221,09');
  });

  it('renders the budget summary with figures, the overrun and the manage link', () => {
    const { root } = render('budget-personal');
    expect(root.querySelector('[data-testid="budget-name"]')?.textContent).toContain(
      'Budget 2026',
    );
    expect(root.querySelector('[data-testid="budget-period"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="budget-plan-only"]')).toBeNull();
    const figures = root.querySelector('[data-testid="budget-figures"]');
    expect(figures?.textContent).toContain('Risparmi disponibili');
    expect(figures?.textContent).toContain('300');
    // The overrun line: the shared table renders the variance cells.
    const table = root.querySelector('[data-testid="budget-items-table"]');
    expect(table).toBeTruthy();
    expect(table?.querySelectorAll('[data-testid="budget-item-row"]').length).toBe(2);
    expect(root.querySelector('[data-testid="budget-convention"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="budget-manage"]')).toBeTruthy();
  });

  it('falls back to the plan-only note without a bounded period', () => {
    const { root } = render('budget-personal', { budgets: [BUDGET_OPEN], variance: VARIANCE_PLAN_ONLY });
    expect(root.querySelector('[data-testid="budget-plan-only"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="budget-period"]')).toBeNull();
    // The figures line disappears (no bounded variance) and the shared
    // table renders its own plan-only period note.
    expect(root.querySelector('[data-testid="budget-figures"]')).toBeNull();
    // The shared table's own period note falls back to the plan-only
    // wording (the `months: null` branch).
    const note = root.querySelector('[data-testid="budget-period-note"]');
    expect(note?.textContent).toContain('senza periodo definito');
  });

  it('shows the empty state when no budget exists', () => {
    const { root } = render('budget-personal', { budgets: [] });
    expect(root.querySelector('[data-testid="budget-empty"]')).toBeTruthy();
  });

  it('selects a budget in the variance view and reloads its variance', () => {
    const { fixture, root, internal } = render('budget-variance', {
      budgets: [BUDGET, BUDGET_OPEN],
    });
    expect(root.querySelector('[data-testid="budgetvariance-table"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="budgetvariance-convention"]')).toBeTruthy();

    // The selector re-runs the variance service for the new budget.
    internal.selectReportBudget(5);
    fixture.detectChanges();
    const reload = http.expectOne((r) => r.url.includes('/variance'));
    expect(reload.request.url).toContain('/budgets/5/variance');
    reload.flush(VARIANCE_PLAN_ONLY);
    fixture.detectChanges();
    const note = root.querySelector('[data-testid="budget-period-note"]');
    expect(note?.textContent).toContain('senza periodo definito');
  });
});