import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import {
  AnnualReport,
  OwnedAccount,
  OwnedOccurrence,
  ReportNetWorth,
  ReportNetWorthHistory,
} from '../../core/models';
import { localTodayIso } from '../../core/reminders';
import { formatBytes, OverviewComponent } from './overview.component';

describe('formatBytes', () => {
  it('formats bytes with units', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KiB');
    expect(formatBytes(61440)).toBe('60.0 KiB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MiB');
  });
});

describe('OverviewComponent', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    // Issue #14: the favorites selection is persisted — start clean.
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [OverviewComponent, HttpClientTestingModule],
      // The financial card's "open reports" link needs a router.
      providers: [provideRouter([])],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  const INFO = {
    path: '/data/money.sqlite',
    sqlite_version: '3.45.1',
    page_size: 4096,
    size_bytes: 61440,
    read_only: true,
    integrity: 'ok',
    table_count: 60,
    view_count: 6,
    index_count: 11,
    trigger_count: 0,
    total_records: 19954,
  };

  const ANNUAL: AnnualReport[] = [
    { year: 2026, operations: 432, income: 46350.24, expenses: -15571.33, net: 30778.91 },
  ];

  const ACCOUNTS: OwnedAccount[] = [
    {
      id: 3,
      source_id: 3,
      name: 'Titoli',
      currency_id: 43,
      currency_owned_id: 2,
      currency_iso: 'EUR',
      account_kind: 'investment',
      institution: null,
      customer_ref: null,
      credit_limit: null,
      opening_balance: null,
      icon_id: null,
      icon_color: null,
      closed: false,
      closed_on: null,
      balance: 5000,
      transactions: 2,
    },
  ];

  // -- Issue #16: the position card's own fixtures --------------------------

  const POSITION_EMPTY: ReportNetWorth = {
    as_of: '2026-12-30',
    base_currency_id: null,
    complete: true,
    rows: [],
    assets: 0,
    liabilities: 0,
    net_worth: 0,
  };

  const POSITION_HISTORY_EMPTY: ReportNetWorthHistory = {
    from: '2026-12-01',
    to: '2026-12-30',
    base_currency_id: null,
    complete: true,
    points: [],
  };

  const POSITION_FULL: ReportNetWorth = {
    as_of: '2026-12-30',
    base_currency_id: null,
    complete: true,
    rows: [
      {
        account_id: 1,
        account_name: 'Conto Corrente',
        account_kind: 'bank',
        currency_id: 43,
        currency_iso: 'EUR',
        closed: false,
        cash: 12_500.75,
        securities: 0,
        price_missing: false,
        fx_missing: false,
        assets: 12_500.75,
        liabilities: 0,
        value: 12_500.75,
        value_base: null,
      },
      {
        account_id: 2,
        account_name: 'Mutuo',
        account_kind: 'credit',
        currency_id: 43,
        currency_iso: 'EUR',
        closed: false,
        cash: -8_000,
        securities: 0,
        price_missing: false,
        fx_missing: false,
        assets: 0,
        liabilities: 8_000,
        value: -8_000,
        value_base: null,
      },
    ],
    assets: 12_500.75,
    liabilities: 8_000,
    net_worth: 4_500.75,
  };

  /** The month-end series; its LAST point is the snapshot's own date
   * and figure (the reconciliation the acceptance pins). */
  const POSITION_HISTORY_FULL: ReportNetWorthHistory = {
    from: '2026-11-01',
    to: '2026-12-30',
    base_currency_id: null,
    complete: true,
    points: [
      {
        period: '2026-11',
        as_of: '2026-11-30',
        assets: 11_000,
        liabilities: 8_000,
        net_worth: 3_000,
        complete: true,
      },
      {
        period: '2026-12',
        as_of: '2026-12-30',
        assets: 12_500.75,
        liabilities: 8_000,
        net_worth: 4_500.75,
        complete: true,
      },
    ],
  };

  /** Flushes the position card's own pair (issue #16). The URLs carry
   *  query params — the predicate form matches on `url` alone (the
   *  T05 family; the string form would read "found none"). */
  function flushPosition(
    position: ReportNetWorth = POSITION_EMPTY,
    positionHistory: ReportNetWorthHistory = POSITION_HISTORY_EMPTY,
  ): void {
    http
      .expectOne((r) => r.url === '/api/v1/owned/reports/net-worth')
      .flush(position);
    http
      .expectOne((r) => r.url === '/api/v1/owned/reports/net-worth/history')
      .flush(positionHistory);
  }

  /** Flushes the seven GETs the page fires (health, info, annual,
   *  accounts, occurrences — issue #15 — and the position card's
   *  snapshot + history — issue #16, the last two). */
  function flushAll(
    annual: AnnualReport[] = [],
    accounts: OwnedAccount[] = [],
    occurrences: OwnedOccurrence[] = [],
    position: ReportNetWorth = POSITION_EMPTY,
    positionHistory: ReportNetWorthHistory = POSITION_HISTORY_EMPTY,
  ): void {
    http.expectOne('/api/v1/health').flush({
      status: 'ok',
      checks: [{ name: 'database_file', ok: true, detail: '61440 bytes' }],
    });
    http.expectOne('/api/v1/database/info').flush(INFO);
    http.expectOne('/api/v1/owned/reports/annual').flush(annual);
    http.expectOne('/api/v1/owned/accounts').flush(accounts);
    http.expectOne('/api/v1/owned/occurrences').flush(occurrences);
    flushPosition(position, positionHistory);
  }

  function render(
    annual: AnnualReport[] = [],
    accounts: OwnedAccount[] = [],
    occurrences: OwnedOccurrence[] = [],
    position: ReportNetWorth = POSITION_EMPTY,
    positionHistory: ReportNetWorthHistory = POSITION_HISTORY_EMPTY,
  ): HTMLElement {
    const fixture = TestBed.createComponent(OverviewComponent);
    flushAll(annual, accounts, occurrences, position, positionHistory);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('shows backend status ok and database counters', () => {
    const root = render();
    expect(root.querySelector('[data-testid="backend-status"]')?.textContent).toContain('OK');
    expect(root.querySelector('[data-testid="db-integrity"]')?.textContent).toContain('ok');
    expect(root.querySelector('[data-testid="db-table-count"]')?.textContent?.trim()).toBe('60');
    expect(root.querySelector('[data-testid="db-size"]')?.textContent?.trim()).toBe('60.0 KiB');
    expect(root.querySelector('[data-testid="db-total-records"]')?.textContent?.trim()).toBe('19954');
  });

  it('shows the degraded status when a check fails', () => {
    const fixture = TestBed.createComponent(OverviewComponent);
    http.expectOne('/api/v1/health').flush({
      status: 'degraded',
      checks: [{ name: 'integrity_check', ok: false, detail: null }],
    });
    http.expectOne('/api/v1/database/info').flush({
      path: '/data/money.sqlite',
      sqlite_version: '3.45.1',
      page_size: null,
      size_bytes: 0,
      read_only: true,
      integrity: 'ok',
      table_count: 0,
      view_count: 0,
      index_count: 0,
      trigger_count: 0,
      total_records: 0,
    });
    http.expectOne('/api/v1/owned/reports/annual').flush([]);
    http.expectOne('/api/v1/owned/accounts').flush([]);
    http.expectOne('/api/v1/owned/occurrences').flush([]);
    flushPosition();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="backend-status"]')?.textContent).toContain(
      'Degradato',
    );
  });

  it('shows the financial summary card when the ledger has data', () => {
    const root = render(ANNUAL, ACCOUNTS);
    expect(root.querySelector('[data-testid="financial-year"]')?.textContent).toContain('2026');
    expect(root.querySelector('[data-testid="financial-income"]')?.textContent).toContain(
      "46'350,24",
    );
    expect(root.querySelector('[data-testid="financial-net"]')?.textContent).toContain(
      "30'778,91",
    );
    expect(root.querySelector('[data-testid="financial-portfolio"]')?.textContent).toContain(
      "5'000,00",
    );
    expect(root.querySelector('[data-testid="financial-open"]')).toBeTruthy();
  });

  it('shows the empty hint when the ETL has not run', () => {
    const root = render();
    expect(root.querySelector('[data-testid="financial-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="financial-year"]')).toBeNull();
  });

  it('shows the first-run card when the Money source is absent (issue #1)', () => {
    const fixture = TestBed.createComponent(OverviewComponent);
    // Grab every request handle first (forkJoin cancels pending siblings):
    // `/database/info` is the one that answers 409 source_missing, so it
    // is flushed last.
    const infoReq = http.expectOne('/api/v1/database/info');
    const healthReq = http.expectOne('/api/v1/health');
    const annualReq = http.expectOne('/api/v1/owned/reports/annual');
    const accountsReq = http.expectOne('/api/v1/owned/accounts');
    const occReq = http.expectOne('/api/v1/owned/occurrences');
    healthReq.flush({
      status: 'ok',
      checks: [
        {
          name: 'source',
          ok: true,
          detail: 'absent — no Microsoft Money source imported',
        },
      ],
    });
    annualReq.flush([]);
    accountsReq.flush([]);
    occReq.flush([]);
    flushPosition();
    infoReq.flush(
      { error: { code: 'source_missing', message: 'no Money source database' } },
      { status: 409, statusText: 'Conflict' },
    );
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    // The page itself is fine (health ok, no error card) …
    expect(root.querySelector('[data-testid="overview-page"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="backend-status"]')).toBeTruthy();
    expect(root.textContent).not.toContain('Errore');
    // … the database cards give way to the first-run card.
    expect(root.querySelector('[data-testid="first-run-card"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="db-total-records"]')).toBeNull();
    expect(root.querySelector('[data-testid="first-run-entry"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="first-run-accounts"]')).toBeTruthy();
    // Issue #1: the first-run card also shortcuts to the import page.
    expect(root.querySelector('[data-testid="first-run-import"]')).toBeTruthy();
  });

  it('shows an error card when the API fails', () => {
    const fixture = TestBed.createComponent(OverviewComponent);
    // Grab every request handle first: forkJoin cancels the pending
    // siblings once one errors, and a cancelled request can no longer be
    // flushed. Flushing the healthy ones first keeps them flushable.
    const infoReq = http.expectOne('/api/v1/database/info');
    const healthReq = http.expectOne('/api/v1/health');
    const annualReq = http.expectOne('/api/v1/owned/reports/annual');
    const accountsReq = http.expectOne('/api/v1/owned/accounts');
    const occReq = http.expectOne('/api/v1/owned/occurrences');
    infoReq.flush({});
    annualReq.flush([]);
    accountsReq.flush([]);
    occReq.flush([]);
    flushPosition();
    healthReq.flush('boom', { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="overview-page"]')).toBeTruthy();
    expect(root.textContent).toContain('Errore');
  });

  // --- Issue #14: Conti preferiti -------------------------------------------

  it('lists favorite accounts with their balances and register links', () => {
    localStorage.setItem('home.favoriteAccounts', '[3]');
    const root = render(ANNUAL, ACCOUNTS);
    const row = root.querySelector('[data-testid="favorite-account-row"]');
    expect(row).toBeTruthy();
    expect(row?.textContent).toContain('Titoli');
    expect(row?.textContent).toContain("5'000,00");
    // The row deep-links to the register pre-filtered on the account.
    expect(row?.getAttribute('href')).toContain('account=3');
    expect(root.querySelector('[data-testid="favorites-all"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="favorites-empty"]')).toBeNull();
  });

  it('shows the pick prompt when nothing is favorite, totals unaffected', () => {
    const root = render(ANNUAL, ACCOUNTS);
    expect(root.querySelector('[data-testid="favorites-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="favorites-pick"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="favorite-account-row"]')).toBeNull();
    // Favorites drive the displayed list only: the financial summary
    // (an independent area) renders regardless.
    expect(root.querySelector('[data-testid="financial-year"]')).toBeTruthy();
  });

  it('drops favorites whose account no longer exists', () => {
    // 99 is a stale id (removed account / ledger replacement): it must
    // not render a row, and the surviving favorite still does.
    localStorage.setItem('home.favoriteAccounts', '[3, 99]');
    const root = render(ANNUAL, ACCOUNTS);
    expect(root.querySelectorAll('[data-testid="favorite-account-row"]').length).toBe(1);
    expect(root.querySelector('[data-testid="favorite-account-row"]')?.textContent).toContain(
      'Titoli',
    );
  });

  it('ignores a corrupt favorites entry', () => {
    localStorage.setItem('home.favoriteAccounts', '{"x":1}');
    const root = render(ANNUAL, ACCOUNTS);
    expect(root.querySelector('[data-testid="favorites-empty"]')).toBeTruthy();
  });

  it('renders zero and negative balances verbatim', () => {
    localStorage.setItem('home.favoriteAccounts', '[7, 8]');
    const mixed: OwnedAccount[] = [
      { ...ACCOUNTS[0], id: 7, name: 'Conto zero', balance: 0 },
      { ...ACCOUNTS[0], id: 8, name: 'Conto negativo', balance: -250.5 },
    ];
    const root = render(ANNUAL, mixed);
    const rows = root.querySelectorAll('[data-testid="favorite-account-row"]');
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('0,00');
    expect(rows[1].textContent).toContain('250,50');
  });

  // --- Issue #13: Operazioni frequenti --------------------------------------

  it('renders all four frequent-operation shortcuts by default', () => {
    const root = render(ANNUAL, ACCOUNTS);
    const rows = root.querySelectorAll('[data-testid="quick-action-row"]');
    expect(rows.length).toBe(4);
    // Registry order: the record shortcut comes first and deep-links
    // the register with `?new=1` (the dialog auto-open contract).
    expect(rows[0].getAttribute('data-action')).toBe('record-transaction');
    expect(rows[0].getAttribute('href')).toContain('new=1');
    // The spending report deep-links the catalog entry.
    const report = root.querySelector('[data-action="spending-report"]');
    expect(report?.getAttribute('href')).toContain('report=spending-category');
    // Each row carries its description (the missing-destination
    // disclosure lives there for the reconcile mapping).
    expect(root.querySelector('[data-action="reconcile-account"]')?.textContent).toContain(
      'riconciliazione',
    );
  });

  it('shows the empty state — and keeps the customize button — when nothing is selected', () => {
    localStorage.setItem('home.quickActions', '[]');
    const root = render(ANNUAL, ACCOUNTS);
    expect(root.querySelector('[data-testid="quick-actions-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="quick-action-row"]')).toBeNull();
    expect(root.querySelector('[data-testid="quick-actions-customize"]')).toBeTruthy();
  });

  it('falls back to the full default on a corrupt entry', () => {
    localStorage.setItem('home.quickActions', '{"x":1}');
    const root = render(ANNUAL, ACCOUNTS);
    expect(root.querySelectorAll('[data-testid="quick-action-row"]').length).toBe(4);
  });

  it('customizes the selection through the dialog and persists it', async () => {
    const fixture = TestBed.createComponent(OverviewComponent);
    flushAll(ANNUAL, ACCOUNTS);
    fixture.detectChanges();
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('[data-testid="quick-actions-customize"]')!
      .click();
    fixture.detectChanges();
    // The dialog renders into the overlay (document.body); a closed
    // dialog from an earlier test may still be attached — take the last.
    const dialogs = document.querySelectorAll('xm-quick-actions-dialog');
    const dialog = dialogs[dialogs.length - 1] as HTMLElement;
    expect(dialog).toBeTruthy();
    expect(dialog.querySelector('[data-testid="quick-actions-dialog-title"]')).toBeTruthy();
    // Uncheck the record shortcut (the checkbox input: the host's
    // dead zone), then save.
    const checkbox = dialog.querySelector(
      'mat-checkbox[data-action="record-transaction"] input',
    ) as HTMLInputElement;
    expect(checkbox).toBeTruthy();
    checkbox.click();
    (dialog.querySelector('[data-testid="quick-actions-save"]') as HTMLButtonElement).click();
    // afterClosed schedules the write (the D11 family) and the
    // write-back effect is anchored to the service's injector: poll
    // with an explicit flush + change-detection tick.
    await vi.waitFor(() => {
      TestBed.flushEffects();
      fixture.detectChanges();
      const raw = localStorage.getItem('home.quickActions');
      expect(raw).not.toBeNull();
      const parsed = JSON.parse(raw!) as string[];
      expect(parsed).toHaveLength(3);
      expect(parsed).not.toContain('record-transaction');
      expect(
        fixture.nativeElement.querySelectorAll('[data-testid="quick-action-row"]').length,
      ).toBe(3);
      expect(
        fixture.nativeElement.querySelector('[data-action="record-transaction"]'),
      ).toBeNull();
    });
  });

  it('cancel leaves the persisted selection untouched', async () => {
    localStorage.setItem(
      'home.quickActions',
      '["record-transaction","scheduled-payments"]',
    );
    const fixture = TestBed.createComponent(OverviewComponent);
    flushAll(ANNUAL, ACCOUNTS);
    fixture.detectChanges();
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('[data-testid="quick-actions-customize"]')!
      .click();
    fixture.detectChanges();
    const dialogs = document.querySelectorAll('xm-quick-actions-dialog');
    const dialog = dialogs[dialogs.length - 1] as HTMLElement;
    const checkbox = dialog.querySelector(
      'mat-checkbox[data-action="scheduled-payments"] input',
    ) as HTMLInputElement;
    checkbox.click();
    (dialog.querySelector('[data-testid="quick-actions-cancel"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    // Cancel never writes: the seeded selection survives verbatim and
    // the card keeps its two rows.
    expect(localStorage.getItem('home.quickActions')).toBe(
      '["record-transaction","scheduled-payments"]',
    );
    expect(
      fixture.nativeElement.querySelectorAll('[data-testid="quick-action-row"]').length,
    ).toBe(2);
  });

  // --- Issue #15: Promemoria -------------------------------------------------

  /** Today shifted by `days` LOCAL calendar days (the card's boundary). */
  function shiftIso(days: number): string {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return localTodayIso(date);
  }

  function occ(id: number, dueDate: string, extra: Partial<OwnedOccurrence> = {}): OwnedOccurrence {
    return {
      id,
      recurrence_id: 1,
      due_date: dueDate,
      status: 'pending',
      transaction_id: null,
      account_id: 3,
      account_name: 'Titoli',
      currency_iso: 'EUR',
      category_name: null,
      payee_name: 'Affitti',
      amount: -500,
      memo: null,
      frequency: 'monthly',
      paused: false,
      category_id: null,
      payee_id: null,
      estimated: true,
      ...extra,
    };
  }

  it('groups reminders overdue-first with an explicit count and deep links', () => {
    const root = render(ANNUAL, ACCOUNTS, [
      occ(11, shiftIso(20)), // upcoming, later
      occ(10, shiftIso(-30)), // overdue
      occ(12, shiftIso(0)), // today
      occ(13, shiftIso(-10), { status: 'recorded' }), // settled: excluded
      occ(14, shiftIso(-5), { status: 'skipped' }), // cancelled: excluded
      occ(15, shiftIso(-1), { paused: true }), // paused rule: excluded
    ]);
    const groups = root.querySelectorAll('[data-testid="reminder-group"]');
    expect(groups.length).toBe(3);
    expect(Array.from(groups).map((g) => g.getAttribute('data-group'))).toEqual([
      'overdue',
      'today',
      'upcoming',
    ]);
    // The overdue group is explicit in TEXT and carries its count.
    const overdue = groups[0];
    expect(overdue.querySelector('.reminder-group__title')?.textContent).toContain('In ritardo');
    expect(overdue.querySelector('.reminder-group__count')?.textContent).toBe('(1)');
    // One row per group, deep-linked at the occurrence, with the due
    // date, the payee and the signed amount.
    const row = overdue.querySelector('[data-testid="reminder-row"]')!;
    expect(row.getAttribute('href')).toContain('occurrence=10');
    expect(row.textContent).toContain(shiftIso(-30));
    expect(row.textContent).toContain('Affitti');
    expect(row.textContent).toContain('500,00');
    // The recorded/skipped/paused occurrences never render.
    expect(root.querySelectorAll('[data-testid="reminder-row"]').length).toBe(3);
    // The full-schedule link is always there.
    expect(root.querySelector('[data-testid="reminders-schedule"]')?.getAttribute('href')).toContain(
      '/schedule',
    );
  });

  it('caps each group at the preview limit and reports the overflow', () => {
    const root = render(ANNUAL, ACCOUNTS, [
      occ(1, shiftIso(-30)),
      occ(2, shiftIso(-25)),
      occ(3, shiftIso(-20)),
      occ(4, shiftIso(-15)),
      occ(5, shiftIso(-10)),
    ]);
    const overdue = root.querySelector('[data-testid="reminder-group"]')!;
    expect(overdue.querySelectorAll('[data-testid="reminder-row"]').length).toBe(3);
    expect(overdue.querySelector('[data-testid="reminder-more"]')?.textContent).toContain('2');
  });

  it('shows the no-reminders state when nothing is pending', () => {
    const root = render(ANNUAL, ACCOUNTS, [
      occ(1, shiftIso(-3), { status: 'recorded' }),
      occ(2, shiftIso(-2), { status: 'skipped' }),
    ]);
    expect(root.querySelector('[data-testid="reminders-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="reminder-row"]')).toBeNull();
    expect(root.querySelector('[data-testid="reminders-schedule"]')).toBeTruthy();
  });

  it('keeps its own error state and retries without touching the page', () => {
    const fixture = TestBed.createComponent(OverviewComponent);
    // The reminders request is SEPARATE from the page forkJoin: the
    // main four stay healthy while it fails.
    const infoReq = http.expectOne('/api/v1/database/info');
    const healthReq = http.expectOne('/api/v1/health');
    const annualReq = http.expectOne('/api/v1/owned/reports/annual');
    const accountsReq = http.expectOne('/api/v1/owned/accounts');
    const occReq = http.expectOne('/api/v1/owned/occurrences');
    healthReq.flush({
      status: 'ok',
      checks: [{ name: 'database_file', ok: true, detail: '61440 bytes' }],
    });
    infoReq.flush(INFO);
    annualReq.flush(ANNUAL);
    accountsReq.flush(ACCOUNTS);
    occReq.flush('boom', { status: 500, statusText: 'Server Error' });
    flushPosition();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="reminders-error"]')).toBeTruthy();
    // The independent areas rendered regardless (the #17 clause).
    expect(root.querySelector('[data-testid="financial-year"]')).toBeTruthy();
    // Retry re-fires the card's own request only.
    (root.querySelector('[data-testid="reminders-error"] button') as HTMLButtonElement).click();
    fixture.detectChanges();
    http.expectOne('/api/v1/owned/occurrences').flush([]);
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="reminders-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="reminders-error"]')).toBeNull();
  });

  // --- Issue #16: Situazione finanziaria corrente ---------------------------

  it('reconciles the headline total with the chart table twin', () => {
    const fixture = TestBed.createComponent(OverviewComponent);
    flushAll(ANNUAL, ACCOUNTS, [], POSITION_FULL, POSITION_HISTORY_FULL);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    // The loading state is gone and the headline figures render (the
    // unconverted sums — null currency, the annual/portfolio precedent)
    // with the valuation date.
    expect(root.querySelector('[data-testid="position-loading"]')).toBeNull();
    expect(root.querySelector('[data-testid="position-assets"]')?.textContent).toContain(
      "12'500,75",
    );
    expect(root.querySelector('[data-testid="position-liabilities"]')?.textContent).toContain(
      "8'000,00",
    );
    expect(root.querySelector('[data-testid="position-net"]')?.textContent).toContain(
      "4'500,75",
    );
    expect(root.querySelector('[data-testid="position-asof"]')?.textContent?.trim()).toBe(
      '2026-12-30',
    );
    // A complete snapshot stays silent about gaps.
    expect(root.querySelector('[data-testid="position-incomplete"]')).toBeNull();
    // The chart renders the month-end series …
    const chart = root.querySelector('[data-testid="position-chart"]')!;
    expect(chart.querySelector('[data-testid="chart-svg"]')).toBeTruthy();
    // … and its TABLE TWIN (the accessible equivalent) reconciles:
    // the most recent point is the displayed total for the same date
    // and scope (the acceptance clause — both go through the same
    // null-currency formatting idiom, so the strings must be equal).
    (chart.querySelector('[data-testid="chart-view-toggle"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const rows = chart.querySelectorAll('[data-testid="chart-table"] tbody tr');
    expect(rows.length).toBe(2);
    const lastRow = rows[rows.length - 1];
    expect(lastRow.querySelector('th')?.textContent).toContain('2026');
    expect(lastRow.querySelector('td')?.textContent?.trim()).toBe(
      (root.querySelector('[data-testid="position-net"]')?.textContent ?? '').trim(),
    );
    // The detailed-report deep link is always there.
    expect(root.querySelector('[data-testid="position-report"]')?.getAttribute('href')).toContain(
      'report=net-worth',
    );
  });

  it('flags incomplete valuations and stays silent when complete', () => {
    // A price-less position at the date: the note renders …
    const gapped: ReportNetWorth = {
      ...POSITION_FULL,
      rows: [{ ...POSITION_FULL.rows[0], price_missing: true }, POSITION_FULL.rows[1]],
    };
    const root = render(ANNUAL, ACCOUNTS, [], gapped, POSITION_HISTORY_FULL);
    expect(root.querySelector('[data-testid="position-incomplete"]')).toBeTruthy();
    // … or a history the engine flagged incomplete.
    const root2 = render(
      ANNUAL,
      ACCOUNTS,
      [],
      POSITION_FULL,
      { ...POSITION_HISTORY_FULL, complete: false },
    );
    expect(root2.querySelector('[data-testid="position-incomplete"]')).toBeTruthy();
    // The complete pair stays silent (asserted in the reconciliation
    // test above — same fixtures, no gap flags).
  });

  it('shows the empty state on an empty ledger and keeps the report link', () => {
    // The default fixtures: an empty snapshot and an empty history.
    const root = render();
    expect(root.querySelector('[data-testid="position-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="position-chart"]')).toBeNull();
    expect(root.querySelector('[data-testid="position-assets"]')).toBeNull();
    // The deep link survives the empty state.
    expect(root.querySelector('[data-testid="position-report"]')?.getAttribute('href')).toContain(
      'report=net-worth',
    );
  });

  it('owns its error state and retries without touching the page', () => {
    const fixture = TestBed.createComponent(OverviewComponent);
    // The position pair is SEPARATE from the page forkJoin: the main
    // five stay healthy while the snapshot fails. The card's own
    // forkJoin cancels its pending sibling once one errors — grab both
    // handles first and flush the HISTORY before the failing snapshot.
    const infoReq = http.expectOne('/api/v1/database/info');
    const healthReq = http.expectOne('/api/v1/health');
    const annualReq = http.expectOne('/api/v1/owned/reports/annual');
    const accountsReq = http.expectOne('/api/v1/owned/accounts');
    const occReq = http.expectOne('/api/v1/owned/occurrences');
    const histReq = http.expectOne((r) => r.url === '/api/v1/owned/reports/net-worth/history');
    const snapReq = http.expectOne((r) => r.url === '/api/v1/owned/reports/net-worth');
    healthReq.flush({
      status: 'ok',
      checks: [{ name: 'database_file', ok: true, detail: '61440 bytes' }],
    });
    infoReq.flush(INFO);
    annualReq.flush(ANNUAL);
    accountsReq.flush(ACCOUNTS);
    occReq.flush([]);
    histReq.flush(POSITION_HISTORY_FULL);
    snapReq.flush('boom', { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="position-error"]')).toBeTruthy();
    // The independent areas rendered regardless (the #17 clause).
    expect(root.querySelector('[data-testid="financial-year"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="backend-status"]')).toBeTruthy();
    // Retry re-fires the card's own pair only.
    (root.querySelector('[data-testid="position-error"] button') as HTMLButtonElement).click();
    fixture.detectChanges();
    flushPosition();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="position-error"]')).toBeNull();
    expect(root.querySelector('[data-testid="position-empty"]')).toBeTruthy();
  });

  it('renders a single-observation history with the sparse dot', () => {
    // One month-end point: the line would be zero-length (invisible),
    // so the chart dots sparse series — the acceptance's
    // single-observation case.
    const single: ReportNetWorthHistory = {
      from: '2026-12-01',
      to: '2026-12-30',
      base_currency_id: null,
      complete: true,
      points: [POSITION_HISTORY_FULL.points[1]],
    };
    const root = render(ANNUAL, ACCOUNTS, [], POSITION_FULL, single);
    const chart = root.querySelector('[data-testid="position-chart"]')!;
    expect(chart.querySelectorAll('circle.xm-chart__dot').length).toBe(1);
  });
});