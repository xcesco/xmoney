import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, WritableSignal } from '@angular/core';

import {
  AccountKind,
  AnnualReport,
  OwnedAccount,
  OwnedCurrency,
  ReportActivity,
  ReportActivityRow,
  ReportBalances,
  ReportGroupBy,
} from '../../core/models';
import { latestReport, portfolioValue, ReportsComponent } from './reports.component';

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

const ACTIVITY_URL = '/api/v1/owned/reports/activity';
const BALANCES_URL = '/api/v1/owned/reports/balances';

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

// --- The page -------------------------------------------------------------------

/**
 * The protected controls, exposed for the specs (the schedule-spec
 * pattern: mat-select panels are lazy in happy-dom, so the controls are
 * driven through the component instance).
 */
type ReportsInternal = ReportsComponent & {
  activityFrom: WritableSignal<string>;
  activityTo: WritableSignal<string>;
  groupBy: WritableSignal<ReportGroupBy>;
  baseCurrency: WritableSignal<number | null>;
  asOf: WritableSignal<string>;
  applyActivity(): void;
  applyBalances(): void;
  setBaseCurrency(id: number | null): void;
};

describe('ReportsComponent', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [ReportsComponent, HttpClientTestingModule],
      providers: [provideZonelessChangeDetection()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function flushAll(): void {
    // Grab every handle before flushing: forkJoin cancels the pending
    // siblings once one errors, and a cancelled request can no longer
    // be flushed. The balances request carries the dynamic as-of param,
    // so it matches through a predicate (TestRequest.url excludes it).
    const annualReq = http.expectOne('/api/v1/owned/reports/annual');
    const accountsReq = http.expectOne('/api/v1/owned/accounts');
    const currenciesReq = http.expectOne('/api/v1/owned/currencies');
    const activityReq = http.expectOne(ACTIVITY_URL);
    const balancesReq = http.expectOne((r) => r.url === BALANCES_URL);
    annualReq.flush(ANNUAL);
    accountsReq.flush(ACCOUNTS);
    currenciesReq.flush(CURRENCIES);
    activityReq.flush(ACTIVITY);
    balancesReq.flush(BALANCES);
  }

  function render() {
    const fixture = TestBed.createComponent(ReportsComponent);
    flushAll();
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
    const { root } = render();
    const portfolio = root.querySelector('[data-testid="portfolio-value"]');
    expect(portfolio?.textContent).toContain("5'000,00");
    const rows = root.querySelectorAll('[data-testid="balance-row"]');
    expect(rows.length).toBe(2);
    expect(root.querySelector('[data-testid="balance-table"]')?.textContent).toContain('Conto test');
    // Typed i18n: the kind label comes from the accounts dictionary.
    expect(root.querySelector('[data-testid="balance-table"]')?.textContent).toContain('Banca');
  });

  it('renders the flow report with totals, exclusion counters and subtotals', () => {
    const { root } = render();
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
    const { fixture, root, internal } = render();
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

  it('converts both reports to the base currency and flags incomplete totals', () => {
    const { fixture, root, internal } = render();
    internal.setBaseCurrency(51);
    fixture.detectChanges();

    // The shared selector reloads BOTH reports (the cancelled-sibling
    // family: two independent subscribes, grab both handles).
    const activityReq = http.expectOne(
      (r) => r.url === ACTIVITY_URL && r.params.get('base_currency') === '51',
    );
    const balancesReq = http.expectOne(
      (r) => r.url === BALANCES_URL && r.params.get('base_currency') === '51',
    );
    activityReq.flush(ACTIVITY_USD);
    balancesReq.flush(BALANCES_USD);
    fixture.detectChanges();

    // The activity's incomplete flag renders; its subtotals stay the
    // unconverted EUR view.
    expect(root.querySelector('[data-testid="activity-incomplete"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="activity-subtotals"]')?.textContent).toContain('EUR');
    // The position report grows the converted column: the resolving
    // rate renders, the unresolvable one an em dash.
    const bases = root.querySelectorAll('[data-testid="position-base"]');
    expect(bases.length).toBe(2);
    expect(bases[0].textContent).toContain('719,88');
    expect(bases[1].textContent?.trim()).toBe('—');
    expect(root.querySelector('[data-testid="position-incomplete"]')).toBeTruthy();
  });

  it('marks the closed accounts in the position report', () => {
    const { root } = render();
    const closed = root.querySelector('[data-testid="position-row"][data-id="3"]');
    expect(closed?.textContent).toContain('Titoli');
    expect(closed?.textContent).toContain('Chiuso');
    const open = root.querySelector('[data-testid="position-row"][data-id="1"]');
    expect(open?.textContent).not.toContain('Chiuso');
  });

  it('replays the position report at the as-of date', () => {
    const { fixture, root, internal } = render();
    internal.asOf.set('2026-01-31');
    internal.applyBalances();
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

  it('shows the empty states when the ledger has no data', () => {
    const fixture = TestBed.createComponent(ReportsComponent);
    http.expectOne('/api/v1/owned/reports/annual').flush([]);
    http.expectOne('/api/v1/owned/accounts').flush([]);
    http.expectOne('/api/v1/owned/currencies').flush([]);
    http.expectOne(ACTIVITY_URL).flush(ACTIVITY_EMPTY);
    http.expectOne((r) => r.url === BALANCES_URL).flush(BALANCES_EMPTY);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="reports-annual-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="reports-accounts-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="activity-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="position-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="portfolio-value"]')?.textContent).toContain('0,00');
  });

  it('shows an error card when the API fails', () => {
    const fixture = TestBed.createComponent(ReportsComponent);
    // Grab every handle before flushing: the failing request goes last
    // (a cancelled sibling can never be flushed).
    const reportsReq = http.expectOne('/api/v1/owned/reports/annual');
    const accountsReq = http.expectOne('/api/v1/owned/accounts');
    const currenciesReq = http.expectOne('/api/v1/owned/currencies');
    const activityReq = http.expectOne(ACTIVITY_URL);
    const balancesReq = http.expectOne((r) => r.url === BALANCES_URL);
    accountsReq.flush(ACCOUNTS);
    currenciesReq.flush(CURRENCIES);
    activityReq.flush(ACTIVITY);
    balancesReq.flush(BALANCES);
    reportsReq.flush('boom', { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="reports-error"]')).toBeTruthy();
    expect(root.textContent).toContain('Errore');
  });
});