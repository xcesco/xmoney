import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';

import { AnnualReport, OwnedAccount } from '../../core/models';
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
    // Grab both handles before flushing: forkJoin cancels the pending
    // sibling once one errors, and a cancelled request can no longer
    // be flushed.
    const reportsReq = http.expectOne('/api/v1/owned/reports/annual');
    const accountsReq = http.expectOne('/api/v1/owned/accounts');
    reportsReq.flush(ANNUAL);
    accountsReq.flush(ACCOUNTS);
  }

  function render(): HTMLElement {
    const fixture = TestBed.createComponent(ReportsComponent);
    flushAll();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('renders one row per year with the aggregates', () => {
    const root = render();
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
    const root = render();
    const portfolio = root.querySelector('[data-testid="portfolio-value"]');
    expect(portfolio?.textContent).toContain("5'000,00");
    const rows = root.querySelectorAll('[data-testid="balance-row"]');
    expect(rows.length).toBe(2);
    expect(root.querySelector('[data-testid="balance-table"]')?.textContent).toContain('Conto test');
    // Typed i18n: the kind label comes from the accounts dictionary.
    expect(root.querySelector('[data-testid="balance-table"]')?.textContent).toContain('Banca');
  });

  it('shows the empty states when the ledger has no data', () => {
    const fixture = TestBed.createComponent(ReportsComponent);
    http.expectOne('/api/v1/owned/reports/annual').flush([]);
    http.expectOne('/api/v1/owned/accounts').flush([]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="reports-annual-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="reports-accounts-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="portfolio-value"]')?.textContent).toContain('0,00');
  });

  it('shows an error card when the API fails', () => {
    const fixture = TestBed.createComponent(ReportsComponent);
    const reportsReq = http.expectOne('/api/v1/owned/reports/annual');
    const accountsReq = http.expectOne('/api/v1/owned/accounts');
    accountsReq.flush(ACCOUNTS);
    reportsReq.flush('boom', { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="reports-error"]')).toBeTruthy();
    expect(root.textContent).toContain('Errore');
  });
});