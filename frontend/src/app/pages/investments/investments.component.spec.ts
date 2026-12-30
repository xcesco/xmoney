import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideRouter } from '@angular/router';
import {
  MAT_DIALOG_DATA,
  MatDialogRef,
} from '@angular/material/dialog';

import {
  OwnedAccount,
  OwnedCurrency,
  OwnedInvestmentTransaction,
  OwnedPosition,
  OwnedPriceObservation,
  OwnedSecurity,
  PortfolioItem,
  PortfolioValuation,
  PositionInput,
  PriceObservationInput,
  SecurityInput,
} from '../../core/models';
import { InvestmentsComponent } from './investments.component';
import {
  PositionDialogComponent,
  PositionDialogData,
} from './position-dialog.component';
import { PriceDialogComponent, PriceDialogData } from './price-dialog.component';
import {
  SecurityDialogComponent,
  SecurityDialogData,
} from './security-dialog.component';

// --- Fixtures -----------------------------------------------------------------

/** Today as the component computes it (the as-of default). */
const TODAY = new Date().toISOString().slice(0, 10);

function security(
  overrides: Partial<OwnedSecurity> & Pick<OwnedSecurity, 'id' | 'name'>,
): OwnedSecurity {
  return {
    source_id: null,
    symbol: null,
    currency_iso: 'EUR',
    country: null,
    watchlist: false,
    maturity_date: null,
    coupon_rate: null,
    ...overrides,
  };
}

const SECURITIES: OwnedSecurity[] = [
  security({ id: 1, source_id: 200, name: 'Test Index', symbol: 'TIX' }),
  security({
    id: 2,
    source_id: 201,
    name: 'Obbligazione Test',
    watchlist: true,
    maturity_date: '2030-12-31',
    coupon_rate: 3.5,
  }),
];

function account(overrides: Partial<OwnedAccount> & Pick<OwnedAccount, 'id' | 'name'>): OwnedAccount {
  return {
    source_id: null,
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
  account({ id: 1, source_id: 1, name: 'Test corrente' }),
];

function currency(
  overrides: Partial<OwnedCurrency> & Pick<OwnedCurrency, 'id' | 'name'>,
): OwnedCurrency {
  return {
    source_id: null,
    iso_code: null,
    symbol: null,
    account_count: 0,
    ...overrides,
  };
}

const CURRENCIES: OwnedCurrency[] = [
  currency({ id: 43, source_id: 43, name: 'Euro', iso_code: 'EUR', symbol: '€' }),
];

function position(
  overrides: Partial<OwnedPosition> & Pick<OwnedPosition, 'id' | 'security_id'>,
): OwnedPosition {
  return {
    source_id: null,
    security_name: 'Test Index',
    security_symbol: 'TIX',
    currency_iso: 'EUR',
    account_id: 1,
    account_name: 'Test corrente',
    account_currency_iso: 'EUR',
    quantity: 10,
    ...overrides,
  };
}

const POSITIONS: OwnedPosition[] = [
  position({ id: 1, source_id: 1, security_id: 1 }),
];

function item(overrides: Partial<PortfolioItem> & Pick<PortfolioItem, 'position_id' | 'security_id'>): PortfolioItem {
  return {
    security_name: 'Test Index',
    symbol: 'TIX',
    quantity: 10,
    quote_status: 'fresh',
    quote: { price: 24, date: '2026-06-15', source: 1 },
    value: 240,
    cost: 10,
    gain: 230,
    converted_value: 240,
    fx_missing: false,
    ...overrides,
  };
}

/** Mirrors the api tests' fixture: one account group, one fresh quote. */
const PORTFOLIO: PortfolioValuation = {
  as_of: TODAY,
  groups: [
    {
      account_id: 1,
      account_name: 'Test corrente',
      currency_iso: 'EUR',
      items: [item({ position_id: 1, security_id: 1 })],
      subtotal: 240,
    },
  ],
  total: 240,
  complete: true,
};

const PORTFOLIO_EMPTY: PortfolioValuation = {
  as_of: TODAY,
  groups: [],
  total: null,
  complete: true,
};

/** Stale + missing + FX-unconvertible: every badge tone and the
 * completeness note in one fixture. */
const PORTFOLIO_MIXED: PortfolioValuation = {
  as_of: TODAY,
  groups: [
    {
      account_id: 1,
      account_name: 'Test corrente',
      currency_iso: 'EUR',
      items: [
        item({
          position_id: 1,
          security_id: 1,
          quote_status: 'stale',
          quote: { price: 24, date: '2020-01-02', source: null },
          cost: null,
          gain: null,
        }),
        item({
          position_id: 2,
          security_id: 2,
          security_name: 'Obbligazione Test',
          symbol: null,
          quantity: 5,
          quote_status: 'missing',
          quote: null,
          value: null,
          cost: null,
          gain: null,
          converted_value: null,
        }),
        item({
          position_id: 3,
          security_id: 1,
          quantity: 4,
          value: 96,
          cost: 4,
          gain: 92,
          converted_value: null,
          fx_missing: true,
        }),
      ],
      subtotal: 240,
    },
  ],
  total: 240,
  complete: false,
};

/** An earlier date: the index has no quote yet (T05 — no future prices). */
const PORTFOLIO_EARLY: PortfolioValuation = {
  as_of: '2026-01-01',
  groups: [
    {
      account_id: 1,
      account_name: 'Test corrente',
      currency_iso: 'EUR',
      items: [
        item({
          position_id: 1,
          security_id: 1,
          quote_status: 'missing',
          quote: null,
          value: null,
          cost: null,
          gain: null,
          converted_value: null,
        }),
      ],
      subtotal: null,
    },
  ],
  total: null,
  complete: false,
};

const OBSERVATIONS: OwnedPriceObservation[] = [
  {
    id: 101,
    source_id: 10,
    security_id: 1,
    security_name: 'Test Index',
    symbol: 'TIX',
    date: '2026-06-15',
    price: 24,
    source: 1,
    // ETL row: the provider-quote columns stay null (issue #7).
    observed_at: null,
    retrieved_at: null,
    previous_close: null,
    provider_key: null,
  },
];

const TRANSACTIONS: OwnedInvestmentTransaction[] = [
  {
    transaction_id: 1004,
    source_id: 1004,
    date: '2026-04-20',
    memo: null,
    amount: -10,
    currency_iso: 'EUR',
    price: 1,
    quantity: 10,
    commission: 0,
    lot: 1,
    kind: 'buy',
  },
];

/** The per-security ledger the history chart's markers key on (issue
 * #9): a buy, a sell and a transfer — only the first two ever mark
 * the line, and the marker dates fall inside the chart's observations. */
const HISTORY_TXS: OwnedInvestmentTransaction[] = [
  {
    transaction_id: 2001,
    source_id: 2001,
    date: '2026-03-01',
    memo: 'Acquisto titolo',
    amount: -100,
    currency_iso: 'EUR',
    price: 20,
    quantity: 5,
    commission: 0,
    lot: 2,
    kind: 'buy',
  },
  {
    transaction_id: 2002,
    source_id: 2002,
    date: '2026-05-01',
    memo: 'Vendita titolo',
    amount: 120,
    currency_iso: 'EUR',
    price: 24,
    quantity: 5,
    commission: 0,
    lot: 1,
    kind: 'sell',
  },
  {
    transaction_id: 2003,
    source_id: null,
    date: '2026-06-01',
    memo: 'Giroconto',
    amount: 0,
    currency_iso: 'EUR',
    price: 0,
    quantity: 0,
    commission: null,
    lot: null,
    kind: 'transfer',
  },
];

// --- Investments page -------------------------------------------------------------

describe('InvestmentsComponent', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [InvestmentsComponent, HttpClientTestingModule],
      providers: [provideZonelessChangeDetection(), provideRouter([])],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  /** Grabs the six load() handles before flushing any (the
   * cancelled-sibling trap), then the history security's observations
   * and its per-security ledger (loadObservations is a forkJoin — the
   * url-only predicate matches the `?security=N` request because the
   * parameterless one was already grabbed and consumed above). */
  function flushLoad(
    securities: OwnedSecurity[] = SECURITIES,
    positions: OwnedPosition[] = POSITIONS,
    portfolio: PortfolioValuation = PORTFOLIO,
    observations: OwnedPriceObservation[] | null = OBSERVATIONS,
    transactions: OwnedInvestmentTransaction[] = TRANSACTIONS,
    historyTransactions: OwnedInvestmentTransaction[] = HISTORY_TXS,
  ) {
    const sec = http.expectOne('/api/v1/owned/securities');
    const pos = http.expectOne('/api/v1/owned/positions');
    const acc = http.expectOne('/api/v1/owned/accounts');
    const cur = http.expectOne('/api/v1/owned/currencies');
    const pf = http.expectOne((request) => request.url === '/api/v1/owned/portfolio');
    const tx = http.expectOne('/api/v1/owned/investment-transactions');
    sec.flush(securities);
    pos.flush(positions);
    acc.flush(ACCOUNTS);
    cur.flush(CURRENCIES);
    pf.flush(portfolio);
    tx.flush(transactions);
    if (observations !== null && securities.length > 0) {
      http
        .expectOne((request) => request.url === '/api/v1/owned/price-observations')
        .flush(observations);
      http
        .expectOne((request) => request.url === '/api/v1/owned/investment-transactions')
        .flush(historyTransactions);
    }
    return pf;
  }

  function render(
    securities: OwnedSecurity[] = SECURITIES,
    positions: OwnedPosition[] = POSITIONS,
    portfolio: PortfolioValuation = PORTFOLIO,
    observations: OwnedPriceObservation[] | null = OBSERVATIONS,
    transactions: OwnedInvestmentTransaction[] = TRANSACTIONS,
    historyTransactions: OwnedInvestmentTransaction[] = HISTORY_TXS,
  ) {
    const fixture = TestBed.createComponent(InvestmentsComponent);
    flushLoad(securities, positions, portfolio, observations, transactions, historyTransactions);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }


  it('requests the portfolio at today by default', () => {
    const fixture = TestBed.createComponent(InvestmentsComponent);
    const pf = flushLoad();
    expect(pf.request.params.get('as_of')).toBe(TODAY);
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector(
      '[data-testid="investments-asof"]',
    ) as HTMLInputElement;
    expect(input.value).toBe(TODAY);
  });

  it('renders the portfolio group, the quote badge and the totals', () => {
    const { root } = render();
    const group = root.querySelector('[data-testid="portfolio-group"]')!;
    expect(group.textContent).toContain('Test corrente');
    expect(group.textContent).toContain('EUR');

    const row = root.querySelector('[data-testid="position-row"]')!;
    expect(row.textContent).toContain('Test Index');
    expect(row.textContent).toContain('(TIX)');
    expect(row.textContent).toContain('Aggiornato'); // fresh badge
    // Value/cost/gain/converted: 240,00 / 10,00 / 230,00 / 240,00 (EUR).
    expect(row.textContent).toContain('240,00');
    expect(row.textContent).toContain('10,00');
    expect(row.textContent).toContain('230,00');
    // The quote cell carries the observation date.
    expect(row.querySelector('.quote-date')?.textContent).toContain('2026-06-15');

    const subtotal = root.querySelector('[data-testid="portfolio-subtotal"]')!;
    expect(subtotal.textContent).toContain('Subtotale');
    expect(subtotal.textContent).toContain('240,00');

    const total = root.querySelector('[data-testid="portfolio-total"]')!;
    expect(total.textContent).toContain('Totale portafoglio');
    expect(total.textContent).toContain('240,00');
    expect(root.querySelector('[data-testid="investments-incomplete"]')).toBeNull();
  });

  it('badges stale/missing quotes and flags the FX-missing row', () => {
    const { root } = render(
      SECURITIES,
      [
        POSITIONS[0],
        position({ id: 2, security_id: 2, security_name: 'Obbligazione Test', security_symbol: null, quantity: 5 }),
        position({ id: 3, security_id: 1, quantity: 4 }),
      ],
      PORTFOLIO_MIXED,
    );
    const rows = root.querySelectorAll('[data-testid="position-row"]');
    expect(rows.length).toBe(3);
    expect(rows[0].textContent).toContain('Vecchio'); // stale
    expect(rows[1].textContent).toContain('Senza prezzo'); // missing
    // A missing quote renders em dashes, never zeros.
    const dashes = rows[1].querySelectorAll('[data-testid="xm-amount"]');
    expect(
      Array.from(dashes).filter((el) => el.textContent?.trim() === '—').length,
    ).toBe(4);
    expect(rows[2].querySelector('.fx-warn')).toBeTruthy(); // fx_missing
    expect(root.querySelector('[data-testid="investments-incomplete"]')).toBeTruthy();
  });

  it('re-values the portfolio when the as-of changes (T05)', async () => {
    const { fixture, root } = render();
    const component = fixture.componentInstance as unknown as {
      setAsOf: (value: string) => void;
    };
    component.setAsOf('2026-01-01');
    fixture.detectChanges();
    await vi.waitFor(() => {
      const early = http.expectOne(
        (request) =>
          request.url === '/api/v1/owned/portfolio' &&
          request.params.get('as_of') === '2026-01-01',
      );
      early.flush(PORTFOLIO_EARLY);
    });
    fixture.detectChanges();
    // The index had no quote yet: missing badge + the note.
    const row = root.querySelector('[data-testid="position-row"]')!;
    expect(row.textContent).toContain('Senza prezzo');
    expect(root.querySelector('[data-testid="investments-incomplete"]')).toBeTruthy();
  });

  it('creates a position through the dialog and reloads', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="new-position"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('app-position-dialog');
    expect(dialog).toBeTruthy();

    // The security mat-select: open the panel (lazy in happy-dom) and
    // pick the option — the "opened overlay" pattern.
    const trigger = document.querySelector(
      '[data-testid="position-dialog-security"]',
    ) as HTMLElement;
    trigger.click();
    fixture.detectChanges();
    const option = Array.from(document.querySelectorAll<HTMLElement>('mat-option')).find(
      (candidate) => candidate.textContent?.includes('Test Index'),
    )!;
    expect(option).toBeTruthy();
    option.click();
    fixture.detectChanges();
    // The quantity input (a plain input — the control cast would need
    // the component instance; the DOM path keeps the test honest).
    const quantity = document.querySelector(
      '[data-testid="position-dialog-quantity"]',
    ) as HTMLInputElement;
    quantity.value = '10';
    quantity.dispatchEvent(new Event('input'));
    document
      .querySelector('[data-testid="position-dialog-save"]')!
      .dispatchEvent(new MouseEvent('click'));

    // The confirm-click trap again: afterClosed → subscribe only
    // *schedules* the API call, so the POST lands inside vi.waitFor.
    await vi.waitFor(() => {
      const post = http.expectOne('/api/v1/owned/positions');
      expect(post.request.method).toBe('POST');
      expect(post.request.body).toEqual({
        security_id: 1,
        account_id: null,
        quantity: 10,
      });
      post.flush(position({ id: 2, source_id: null, security_id: 1, account_id: null, account_name: null, account_currency_iso: null }));
      flushLoad();
    });
    fixture.detectChanges();
    expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
      'Posizione creata.',
    );
  });

  it('edits a position: the dialog starts from it and PATCHes', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="position-edit"]')!.click();
    fixture.detectChanges();
    expect(document.querySelector('app-position-dialog')).toBeTruthy();

    // The form starts prefilled from the position: change only the
    // quantity through the DOM.
    const quantity = document.querySelector(
      '[data-testid="position-dialog-quantity"]',
    ) as HTMLInputElement;
    expect(quantity.value).toBe('10');
    quantity.value = '12.5';
    quantity.dispatchEvent(new Event('input'));
    document
      .querySelector('[data-testid="position-dialog-save"]')!
      .dispatchEvent(new MouseEvent('click'));

    await vi.waitFor(() => {
      const patch = http.expectOne('/api/v1/owned/positions/1');
      expect(patch.request.method).toBe('PATCH');
      expect(patch.request.body).toEqual({
        security_id: 1,
        account_id: 1,
        quantity: 12.5,
      });
      patch.flush(position({ id: 1, source_id: 1, security_id: 1, quantity: 12.5 }));
      flushLoad();
    });
    fixture.detectChanges();
    expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
      'Posizione aggiornata.',
    );
  });

  it('deletes a position through the D11 confirm', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="position-delete"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    expect(dialog.textContent).toContain('Test Index');

    (dialog.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne('/api/v1/owned/positions/1')
        .flush(null, { status: 204, statusText: 'No Content' });
    });
    await vi.waitFor(() => {
      flushLoad(SECURITIES, [], PORTFOLIO_EMPTY);
    });
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="positions-empty"]')).toBeTruthy();
    expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
      'Posizione eliminata.',
    );
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    });
  });

  it('shows the price history of the first security by default', () => {
    const { root } = render();
    const rows = root.querySelectorAll('[data-testid="observation-row"]');
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('2026-06-15');
    expect(rows[0].textContent).toContain('24,00');
    // A source quote shows its provider id, not the manual badge.
    expect(rows[0].querySelector('[data-testid="xm-badge"]')).toBeNull();
  });

  it('charts the price history: one series, buy/sell markers, no transfer mark', () => {
    // The observations arrive out of order — the series sorts them.
    const { root } = render(SECURITIES, POSITIONS, PORTFOLIO, [
      OBSERVATIONS[0],
      { ...OBSERVATIONS[0], id: 100, source_id: 9, date: '2026-02-01', price: 20 },
    ]);
    const chart = root.querySelector('[data-testid="history-line-chart"]')!;
    expect(chart).toBeTruthy();
    // A single series never carries a legend; the line is there.
    expect(chart.querySelector('path.xm-chart__line')).toBeTruthy();
    expect(chart.querySelector('[data-testid="chart-legend"]')).toBeNull();
    // The buy (2026-03-01) and the sell (2026-05-01) mark the line in
    // ledger order; the giroconto never marks.
    const markers = chart.querySelectorAll('path.xm-chart__marker');
    expect(markers.length).toBe(2);
    expect(Array.from(markers, (marker) => marker.getAttribute('data-kind'))).toEqual([
      'buy',
      'sell',
    ]);
    // The gaps note travels with the chart (investments.chart.gaps).
    expect(chart.textContent).toContain('interruzioni');
  });

  it('switching the history security refetches the observations', () => {
    const fixture = TestBed.createComponent(InvestmentsComponent);
    flushLoad();
    fixture.detectChanges();
    const component = fixture.componentInstance as unknown as {
      selectSecurity: (id: number) => void;
    };
    component.selectSecurity(2);
    fixture.detectChanges();
    http
      .expectOne((request) => request.url === '/api/v1/owned/price-observations')
      .flush([]);
    http
      .expectOne((request) => request.url === '/api/v1/owned/investment-transactions')
      .flush(HISTORY_TXS);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelectorAll('[data-testid="observation-row"]').length).toBe(0);
    expect(root.querySelector('[data-testid="history-empty"]')).toBeTruthy();
  });

  it('records a manual price (PRC-001) and shows it', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="history-new-price"]')!.click();
    fixture.detectChanges();
    expect(document.querySelector('app-price-dialog')).toBeTruthy();

    // The date/price inputs through the DOM (the security select is
    // prefilled with the page's current selection — untouched).
    const date = document.querySelector(
      '[data-testid="price-dialog-date"]',
    ) as HTMLInputElement;
    date.value = '2026-07-01';
    date.dispatchEvent(new Event('input'));
    const price = document.querySelector(
      '[data-testid="price-dialog-price"]',
    ) as HTMLInputElement;
    price.value = '25.5';
    price.dispatchEvent(new Event('input'));
    document
      .querySelector('[data-testid="price-dialog-save"]')!
      .dispatchEvent(new MouseEvent('click'));

    await vi.waitFor(() => {
      const post = http.expectOne('/api/v1/owned/price-observations');
      expect(post.request.method).toBe('POST');
      expect(post.request.body).toEqual({
        security_id: 1,
        date: '2026-07-01',
        price: 25.5,
      });
      post.flush({
        id: 102,
        source_id: null,
        security_id: 1,
        security_name: 'Test Index',
        symbol: 'TIX',
        date: '2026-07-01',
        price: 25.5,
        source: null,
      });
      // The reload keeps the same security: the observations refresh.
      http
        .expectOne((request) => request.url === '/api/v1/owned/price-observations')
        .flush([
          OBSERVATIONS[0],
          {
            id: 102,
            source_id: null,
            security_id: 1,
            security_name: 'Test Index',
            symbol: 'TIX',
            date: '2026-07-01',
            price: 25.5,
            source: null,
          },
        ]);
      http
        .expectOne((request) => request.url === '/api/v1/owned/investment-transactions')
        .flush(HISTORY_TXS);
    });
    fixture.detectChanges();
    const rows = root.querySelectorAll('[data-testid="observation-row"]');
    expect(rows.length).toBe(2);
    // The manual entry carries the badge.
    expect(rows[1].textContent).toContain('Manuale');
    expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
      'Prezzo registrato.',
    );
  });

  it('deletes an observation through the confirm', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="observation-delete"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    expect(dialog.textContent).toContain('2026-06-15');

    (dialog.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne('/api/v1/owned/price-observations/101')
        .flush(null, { status: 204, statusText: 'No Content' });
    });
    await vi.waitFor(() => {
      http
        .expectOne((request) => request.url === '/api/v1/owned/price-observations')
        .flush([]);
      http
        .expectOne((request) => request.url === '/api/v1/owned/investment-transactions')
        .flush(HISTORY_TXS);
    });
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="history-empty"]')).toBeTruthy();
  });

  it('the watchlist shows only Money\'s fWatch securities', () => {
    const { root } = render();
    const rows = root.querySelectorAll('[data-testid="watchlist-row"]');
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('Obbligazione Test');
    expect(rows[0].textContent).toContain('2030-12-31');
    expect(rows[0].textContent).toContain('3.5%');
    expect(root.querySelector('[data-testid="watchlist-empty"]')).toBeNull();
  });

  it('the registry search filters by name or symbol', () => {
    const { fixture, root } = render();
    expect(root.querySelectorAll('[data-testid="security-row"]').length).toBe(2);

    const input = root.querySelector<HTMLInputElement>('[data-testid="securities-search"]')!;
    input.value = 'TIX';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const filtered = root.querySelectorAll('[data-testid="security-row"]');
    expect(filtered.length).toBe(1);
    expect(filtered[0].textContent).toContain('Test Index');

    input.value = 'zzz';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="securities-empty"]')).toBeTruthy();
  });

  it('creates a security from the registry toolbar and selects it', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="new-security"]')!.click();
    fixture.detectChanges();
    expect(document.querySelector('app-security-dialog')).toBeTruthy();

    const name = document.querySelector(
      '[data-testid="security-dialog-name"]',
    ) as HTMLInputElement;
    name.value = 'Titolo E2E';
    name.dispatchEvent(new Event('input'));
    document
      .querySelector('[data-testid="security-dialog-save"]')!
      .dispatchEvent(new MouseEvent('click'));

    // The dialog POSTs itself; on close the page notifies, refreshes
    // and selects the new security for the chart. Two phases: the
    // reload is driven by the dialog's afterClosed (a tick later), so
    // flushLoad must not run in the same synchronous body as the POST
    // flush — the position test gets away with one phase only because
    // its reload rides the POST's own flush.
    const created = security({ id: 3, name: 'Titolo E2E', symbol: null });
    await vi.waitFor(() => {
      const post = http.expectOne('/api/v1/owned/securities');
      expect(post.request.method).toBe('POST');
      expect(post.request.body).toEqual({
        name: 'Titolo E2E',
        symbol: null,
        currency_id: null,
        watchlist: false,
        maturity_date: null,
        coupon_rate: null,
      });
      post.flush(created);
    });
    await vi.waitFor(() => {
      flushLoad([...SECURITIES, created], POSITIONS, PORTFOLIO, []);
    });
    fixture.detectChanges();
    expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
      'Titolo creato.',
    );
    const rows = root.querySelectorAll('[data-testid="security-row"]');
    expect(rows.length).toBe(3);
    // The history section shows the new security's (empty) chart.
    expect(root.querySelector('[data-testid="history-empty"]')).toBeTruthy();
  });

  it('renders the investment transactions with their TRN_INV details', () => {
    const { root } = render();
    const rows = root.querySelectorAll('[data-testid="transaction-row"]');
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('2026-04-20');
    expect(rows[0].textContent).toContain('10,00'); // |amount|
    expect(rows[0].textContent).toContain('1,00'); // trade price
    expect(rows[0].textContent).toContain('0,00'); // commission
    expect(rows[0].textContent).toContain('1'); // lot
  });

  it('shows every empty state when nothing exists', () => {
    const { root } = render([], [], PORTFOLIO_EMPTY, null, []);
    expect(root.querySelector('[data-testid="positions-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="history-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="watchlist-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="securities-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="transactions-empty"]')).toBeTruthy();
  });

  it('surfaces a load error with a retry', async () => {
    const fixture = TestBed.createComponent(InvestmentsComponent);
    // Grab all six handles first; forkJoin cancels the pending
    // siblings when one errors — flush the failing one last.
    const sec = http.expectOne('/api/v1/owned/securities');
    const pos = http.expectOne('/api/v1/owned/positions');
    const acc = http.expectOne('/api/v1/owned/accounts');
    const cur = http.expectOne('/api/v1/owned/currencies');
    const tx = http.expectOne('/api/v1/owned/investment-transactions');
    const pf = http.expectOne((request) => request.url === '/api/v1/owned/portfolio');
    sec.flush(SECURITIES);
    pos.flush(POSITIONS);
    acc.flush(ACCOUNTS);
    cur.flush(CURRENCIES);
    tx.flush(TRANSACTIONS);
    pf.flush(null, { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="investments-error"]')).toBeTruthy();

    root.querySelector<HTMLButtonElement>('[data-testid="investments-error"] button')!.click();
    await vi.waitFor(() => {
      flushLoad();
    });
    fixture.detectChanges();
    expect(root.querySelectorAll('[data-testid="position-row"]').length).toBe(1);
  });
});

// --- Position dialog -----------------------------------------------------------------

describe('PositionDialogComponent', () => {
  function setup(data: PositionDialogData) {
    const closed: { input?: unknown }[] = [];
    TestBed.configureTestingModule({
      imports: [PositionDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        {
          provide: MatDialogRef<PositionDialogComponent>,
          useValue: { close: (result?: unknown) => closed.push({ input: result }) },
        },
      ],
    });
    const fixture = TestBed.createComponent(PositionDialogComponent);
    fixture.detectChanges();
    return {
      fixture,
      instance: fixture.componentInstance,
      root: fixture.nativeElement as HTMLElement,
      closed,
    };
  }

  const blankData: PositionDialogData = {
    position: null,
    securities: SECURITIES,
    accounts: ACCOUNTS,
    currencies: CURRENCIES,
  };

  it('saves a PositionInput (the empty account stays null)', () => {
    const { fixture, instance, root, closed } = setup(blankData);
    const dlg = (instance as unknown) as {
      // `form` is a protected member — the cast reaches it.
      form: {
        controls: {
          security: { setValue: (value: number) => void };
          quantity: { setValue: (value: string) => void };
        };
      };
    };
    dlg.form.controls.security.setValue(2);
    dlg.form.controls.quantity.setValue('7.5');
    root.querySelector<HTMLButtonElement>('[data-testid="position-dialog-save"]')!.click();
    expect(closed.length).toBe(1);
    expect((closed[0].input as { input: PositionInput }).input).toEqual({
      security_id: 2,
      account_id: null,
      quantity: 7.5,
    });
  });

  it('blocks a missing security and a negative quantity', () => {
    const { fixture, instance, root, closed } = setup(blankData);
    const dlg = (instance as unknown) as {
      form: {
        controls: {
          quantity: { setValue: (value: string) => void };
        };
      };
    };
    dlg.form.controls.quantity.setValue('-5');
    root.querySelector<HTMLButtonElement>('[data-testid="position-dialog-save"]')!.click();
    fixture.detectChanges();
    expect(closed.length).toBe(0);
    expect(root.textContent).toContain('titolo'); // securityError
    expect(root.textContent).toContain('quantità valida'); // quantityError
  });

  it('edits an existing position: the form starts from it', () => {
    const { instance, root, closed } = setup({ ...blankData, position: POSITIONS[0] });
    expect(root.textContent).toContain('Modifica posizione');
    root.querySelector<HTMLButtonElement>('[data-testid="position-dialog-save"]')!.click();
    expect((closed[0].input as { input: PositionInput }).input).toEqual({
      security_id: 1,
      account_id: 1,
      quantity: 10,
    });
  });
});

// --- Price dialog ------------------------------------------------------------------------

describe('PriceDialogComponent', () => {
  function setup(data: PriceDialogData) {
    const closed: { input?: unknown }[] = [];
    TestBed.configureTestingModule({
      imports: [PriceDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        {
          provide: MatDialogRef<PriceDialogComponent>,
          useValue: { close: (result?: unknown) => closed.push({ input: result }) },
        },
      ],
    });
    const fixture = TestBed.createComponent(PriceDialogComponent);
    fixture.detectChanges();
    return {
      fixture,
      instance: fixture.componentInstance,
      root: fixture.nativeElement as HTMLElement,
      closed,
    };
  }

  const blankData: PriceDialogData = {
    securities: SECURITIES,
    prefillSecurityId: null,
  };

  it('saves a PriceObservationInput', () => {
    const { instance, root, closed } = setup({ ...blankData, prefillSecurityId: 2 });
    const dlg = (instance as unknown) as {
      form: {
        controls: {
          date: { setValue: (value: string) => void };
          price: { setValue: (value: number) => void };
        };
      };
    };
    dlg.form.controls.date.setValue('2026-07-01');
    dlg.form.controls.price.setValue(25.5);
    root.querySelector<HTMLButtonElement>('[data-testid="price-dialog-save"]')!.click();
    expect(closed.length).toBe(1);
    expect((closed[0].input as { input: PriceObservationInput }).input).toEqual({
      security_id: 2,
      date: '2026-07-01',
      price: 25.5,
    });
  });

  it('blocks an empty date and a negative price', () => {
    const { fixture, instance, root, closed } = setup({ ...blankData, prefillSecurityId: 1 });
    const dlg = (instance as unknown) as {
      form: {
        controls: {
          price: { setValue: (value: number) => void };
        };
      };
    };
    dlg.form.controls.price.setValue(-1);
    root.querySelector<HTMLButtonElement>('[data-testid="price-dialog-save"]')!.click();
    fixture.detectChanges();
    expect(closed.length).toBe(0);
    expect(root.textContent).toContain('data'); // dateError
    expect(root.textContent).toContain('prezzo valido'); // priceError
  });
});

// --- Security dialog (issue #38) ---------------------------------------------------

describe('SecurityDialogComponent', () => {
  let http: HttpTestingController;

  function setup(data: Partial<SecurityDialogData> = {}) {
    const closed: unknown[] = [];
    TestBed.configureTestingModule({
      imports: [SecurityDialogComponent, HttpClientTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: MAT_DIALOG_DATA,
          useValue: { currencies: CURRENCIES, securities: SECURITIES, ...data },
        },
        {
          provide: MatDialogRef<SecurityDialogComponent>,
          useValue: { close: (result?: unknown) => closed.push(result) },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(SecurityDialogComponent);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement, closed };
  }

  afterEach(() => http.verify());

  it('POSTs the trimmed input and closes with the created security', async () => {
    const { fixture, root, closed } = setup();
    const name = root.querySelector('[data-testid="security-dialog-name"]') as HTMLInputElement;
    name.value = '  Titolo Manuale  ';
    name.dispatchEvent(new Event('input'));
    const symbol = root.querySelector(
      '[data-testid="security-dialog-symbol"]',
    ) as HTMLInputElement;
    symbol.value = 'TM';
    symbol.dispatchEvent(new Event('input'));
    // The currency select (lazy panel in happy-dom: set the control
    // through the instance cast — the established pattern).
    const watch = root.querySelector('[data-testid="security-dialog-watchlist"] input') as HTMLInputElement;
    watch.click();
    const maturity = root.querySelector(
      '[data-testid="security-dialog-maturity"]',
    ) as HTMLInputElement;
    maturity.value = '2031-06-30';
    maturity.dispatchEvent(new Event('input'));
    const coupon = root.querySelector(
      '[data-testid="security-dialog-coupon"]',
    ) as HTMLInputElement;
    coupon.value = '2.5';
    coupon.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    root.querySelector('[data-testid="security-dialog-save"]')!.dispatchEvent(
      new MouseEvent('click'),
    );

    const created = security({ id: 9, name: 'Titolo Manuale', symbol: 'TM' });
    await vi.waitFor(() => {
      const post = http.expectOne('/api/v1/owned/securities');
      expect(post.request.method).toBe('POST');
      expect(post.request.body).toEqual({
        name: 'Titolo Manuale',
        symbol: 'TM',
        currency_id: null,
        watchlist: true,
        maturity_date: '2031-06-30',
        coupon_rate: 2.5,
      });
      post.flush(created);
    });
    expect(closed.length).toBe(1);
    expect(closed[0]).toEqual({ security: created });
  });

  it('blocks an empty name and surfaces the backend error', async () => {
    const { fixture, root, closed } = setup();
    root.querySelector('[data-testid="security-dialog-save"]')!.dispatchEvent(
      new MouseEvent('click'),
    );
    fixture.detectChanges();
    expect(closed.length).toBe(0);
    expect(root.textContent).toContain('Indica un nome');

    const name = root.querySelector('[data-testid="security-dialog-name"]') as HTMLInputElement;
    name.value = 'Test Index';
    name.dispatchEvent(new Event('input'));
    root.querySelector('[data-testid="security-dialog-save"]')!.dispatchEvent(
      new MouseEvent('click'),
    );
    await vi.waitFor(() => {
      const post = http.expectOne('/api/v1/owned/securities');
      post.flush(
        { error: { code: 'in_use', message: 'security "Test Index" already exists' } },
        { status: 409, statusText: 'Conflict' },
      );
    });
    fixture.detectChanges();
    // Issue #37's pattern: the backend's message lands inline.
    expect(root.querySelector('[data-testid="security-dialog-error"]')?.textContent).toContain(
      'security "Test Index" already exists',
    );
    expect(closed.length).toBe(0);
  });

  it('warns about a duplicate name without blocking', () => {
    const { fixture, root } = setup();
    const name = root.querySelector('[data-testid="security-dialog-name"]') as HTMLInputElement;
    name.value = 'test index';
    name.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="security-dialog-dup"]')).toBeTruthy();
    // A fresh name clears the warning.
    name.value = 'Altro';
    name.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="security-dialog-dup"]')).toBeNull();
  });

  it('creates a currency inline when the catalog is empty', async () => {
    const { fixture, root, closed } = setup({ currencies: [], securities: [] });
    // The empty catalog still offers the inline creation form.
    root
      .querySelector('[data-testid="security-dialog-currency-new"]')!
      .dispatchEvent(new MouseEvent('click'));
    fixture.detectChanges();
    const form = root.querySelector('[data-testid="security-dialog-currency-form"]');
    expect(form).toBeTruthy();

    const name = form!.querySelector('[data-testid="security-dialog-currency-name"]') as HTMLInputElement;
    name.value = 'Franco';
    name.dispatchEvent(new Event('input'));
    const iso = form!.querySelector('[data-testid="security-dialog-currency-iso"]') as HTMLInputElement;
    iso.value = 'CHF';
    iso.dispatchEvent(new Event('input'));
    form!
      .querySelector('[data-testid="security-dialog-currency-save"]')!
      .dispatchEvent(new MouseEvent('click'));

    const created = currency({ id: 2, name: 'Franco', iso_code: 'CHF' });
    await vi.waitFor(() => {
      const post = http.expectOne('/api/v1/owned/currencies');
      expect(post.request.method).toBe('POST');
      expect(post.request.body).toEqual({ name: 'Franco', iso_code: 'CHF', symbol: null });
      post.flush(created);
    });
    fixture.detectChanges();
    // The new currency is selected (the picker's value) and the form closed.
    expect(root.querySelector('[data-testid="security-dialog-currency-form"]')).toBeNull();
    expect(closed.length).toBe(0);
  });
});