import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideRouter } from '@angular/router';

import {
  ConsolidatedHolding,
  HoldingsReport,
  HoldingLot,
  HoldingPosition,
  OwnedInvestmentTransaction,
  OwnedListing,
  OwnedSecurity,
  PortfolioHistory,
  PortfolioTotals,
  QuoteRefreshOutcome,
  QuoteStatusReport,
  RefreshReport,
  SecurityQuote,
} from '../../core/models';
import { shiftDays, shiftMonths } from '../../core/period';
import { PortfolioComponent } from './portfolio.component';

// --- Fixtures (synthetic data only — no private figures) ----------------------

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

function quote(overrides: Partial<SecurityQuote>): SecurityQuote {
  return { price: 1, date: '2026-06-15', source: null, ...overrides };
}

function position(
  overrides: Partial<HoldingPosition> & Pick<HoldingPosition, 'security_id' | 'security_name'>,
): HoldingPosition {
  return {
    symbol: null,
    currency_iso: 'EUR',
    account_id: 10,
    account_name: 'Conto Sintetico',
    account_currency_iso: 'EUR',
    quantity: 1,
    cost: null,
    quote: null,
    quote_status: 'missing',
    value: null,
    unrealised: null,
    unrealised_pct: null,
    daily_change_pct: null,
    realised: null,
    income: null,
    converted_value: null,
    converted_cost: null,
    fx_missing: false,
    from_ledger: true,
    nonlinear: false,
    complete: false,
    ...overrides,
  };
}

function lot(overrides: Partial<HoldingLot> & Pick<HoldingLot, 'id'>): HoldingLot {
  return {
    account_id: null,
    account_name: null,
    opened_on: null,
    quantity: 1,
    original_quantity: 1,
    cost: 1,
    original_cost: 1,
    status: 'open',
    source_transaction: 1,
    ...overrides,
  };
}

function consolidated(
  overrides: Partial<ConsolidatedHolding> & Pick<ConsolidatedHolding, 'security_id' | 'security_name'>,
): ConsolidatedHolding {
  return {
    symbol: null,
    currency_iso: 'EUR',
    quantity: 0,
    cost: null,
    value: null,
    unrealised: null,
    unrealised_pct: null,
    daily_change_pct: null,
    realised: null,
    income: null,
    accounts: 1,
    from_ledger: true,
    nonlinear: false,
    complete: false,
    ...overrides,
  };
}

function totals(overrides: Partial<PortfolioTotals>): PortfolioTotals {
  return {
    market_value: null,
    invested_cost: null,
    unrealised: null,
    unrealised_pct: null,
    realised: null,
    income: null,
    positions: 0,
    comparable: 0,
    complete: true,
    ...overrides,
  };
}

function report(overrides: Partial<HoldingsReport>): HoldingsReport {
  return { as_of: TODAY, positions: [], consolidated: [], totals: totals({}), ...overrides };
}

function listing(overrides: Partial<OwnedListing> & Pick<OwnedListing, 'id' | 'security_id'>): OwnedListing {
  return {
    security_name: 'ENEL',
    symbol: null,
    provider: 'milano-finanza',
    provider_key: '2ae',
    provider_key2: null,
    mic: null,
    currency_iso: null,
    manual: false,
    updated_at: '2026-06-15T09:00:00Z',
    ...overrides,
  };
}

function quotesReport(overrides: Partial<QuoteStatusReport>): QuoteStatusReport {
  return {
    provider: {
      configured: true,
      name: 'milano-finanza',
      ttl_secs: 300,
      rate_limit_secs: 60,
      stale_after_secs: 86_400,
    },
    quotes: [],
    last_refresh: null,
    ...overrides,
  };
}

function investmentTx(
  overrides: Partial<OwnedInvestmentTransaction> & Pick<OwnedInvestmentTransaction, 'transaction_id'>,
): OwnedInvestmentTransaction {
  return {
    source_id: null,
    date: null,
    memo: null,
    amount: 0,
    currency_iso: 'EUR',
    price: 0,
    quantity: 0,
    commission: null,
    lot: null,
    kind: 'buy',
    ...overrides,
  };
}

// --- The synthetic portfolio ----------------------------------------------------

const SEC_ENEL = security({ id: 1, source_id: 101, name: 'ENEL', symbol: 'ENEL', watchlist: true });
const SEC_INDEX = security({ id: 2, name: 'FTSE MIB', currency_iso: null });
const SEC_BOND = security({
  id: 3,
  source_id: 103,
  name: 'Test Obbligazione',
  symbol: 'TB',
  maturity_date: '2030-12-31',
  coupon_rate: 3.5,
});
const SECURITIES = [SEC_ENEL, SEC_INDEX, SEC_BOND];

const POS_ENEL = position({
  security_id: 1,
  security_name: 'ENEL',
  symbol: 'ENEL',
  quantity: 100,
  cost: 150,
  quote: quote({ price: 2 }),
  quote_status: 'fresh',
  value: 200,
  unrealised: 50,
  unrealised_pct: 33.3333,
  daily_change_pct: 1.5,
  realised: 0,
  income: 5,
  converted_value: 200,
  converted_cost: 150,
  complete: true,
});
const POS_INDEX = position({ security_id: 2, security_name: 'FTSE MIB', currency_iso: null, quantity: 10 });
const POS_BOND = position({
  security_id: 3,
  security_name: 'Test Obbligazione',
  symbol: 'TB',
  account_id: null,
  account_name: null,
  account_currency_iso: null,
  quantity: 5,
  cost: 100,
  quote: quote({ price: 99, date: '2025-01-01' }),
  quote_status: 'stale',
  value: 495,
  unrealised: 395,
  unrealised_pct: 395,
  converted_value: 495,
  converted_cost: 100,
  fx_missing: true,
  from_ledger: false,
  nonlinear: true,
});
const POSITIONS = [POS_ENEL, POS_INDEX, POS_BOND];

const CONSOL_ENEL = consolidated({
  security_id: 1,
  security_name: 'ENEL',
  quantity: 100,
  cost: 150,
  value: 200,
  unrealised: 50,
  unrealised_pct: 33.3333,
  daily_change_pct: 1.5,
  realised: 0,
  income: 5,
  accounts: 1,
  complete: true,
});
const CONSOL_BOND = consolidated({
  security_id: 3,
  security_name: 'Test Obbligazione',
  quantity: 5,
  cost: 100,
  value: 495,
  unrealised: 395,
  unrealised_pct: 395,
  daily_change_pct: null,
  realised: null,
  income: null,
  from_ledger: false,
  nonlinear: true,
});

const DEFAULT_TOTALS = totals({
  market_value: 695,
  invested_cost: 250,
  unrealised: 445,
  unrealised_pct: 178,
  realised: 0,
  income: 5,
  positions: 3,
  comparable: 2,
  complete: false,
});

const REPORT = report({
  positions: POSITIONS,
  consolidated: [CONSOL_ENEL, CONSOL_BOND],
  totals: DEFAULT_TOTALS,
});

// --- The history chart (EPIC #3 / issue #9) -----------------------------------

/** The endpoint's grid: two dates, the newest one only partially
 * comparable (1/2) — the coverage note and the gap behaviour both
 * key on it. */
const HISTORY: PortfolioHistory = {
  from: shiftMonths(TODAY, 6),
  to: TODAY,
  account_id: null,
  points: [
    {
      date: shiftMonths(TODAY, 6),
      market_value: 1000,
      invested_cost: 900,
      positions: 1,
      comparable: 1,
      complete: true,
    },
    {
      date: TODAY,
      market_value: 1500,
      invested_cost: 1400,
      positions: 2,
      comparable: 1,
      complete: false,
    },
  ],
};

const LOTS_ENEL = [
  lot({
    id: 1,
    account_id: 10,
    account_name: 'Conto Sintetico',
    opened_on: '2026-01-10',
    quantity: 100,
    original_quantity: 100,
    cost: 150,
    original_cost: 150,
    status: 'open',
    source_transaction: 501,
  }),
];
const LOTS_BOND = [
  lot({
    id: 2,
    opened_on: '2025-06-01',
    quantity: 5,
    original_quantity: 5,
    cost: 100,
    original_cost: 100,
    status: 'open',
    source_transaction: 502,
  }),
];
const LOTS: Record<number, HoldingLot[]> = { 1: LOTS_ENEL, 2: [], 3: LOTS_BOND };
/** Only the bond's lots — for the single-position report variant. */
const LOTS_BOND_ONLY: Record<number, HoldingLot[]> = { 3: LOTS_BOND };

/** Two dated purchases of the same security: the acquisition summary
 * collapses them into the "multiple purchases" link. */
const LOTS_MULTI: Record<number, HoldingLot[]> = {
  1: [
    LOTS_ENEL[0],
    lot({
      id: 3,
      account_id: 10,
      account_name: 'Conto Sintetico',
      opened_on: '2026-03-01',
      quantity: 50,
      original_quantity: 50,
      cost: 75,
      original_cost: 75,
      status: 'partially_consumed',
      source_transaction: 503,
    }),
  ],
  2: [],
  3: LOTS_BOND,
};

const LISTING_ENEL = listing({
  id: 7,
  security_id: 1,
  security_name: 'ENEL',
  symbol: 'ENEL',
  provider_key: '2ae',
  provider_key2: '008b',
  mic: 'MTA',
  currency_iso: 'EUR',
});
const LISTINGS = [LISTING_ENEL];

const CREATED_LISTING = listing({
  id: 8,
  security_id: 2,
  security_name: 'FTSE MIB',
  provider_key: '2ad',
  provider_key2: '0007',
  manual: true,
});

const QUOTES = quotesReport({});

const QUOTES_OFFLINE = quotesReport({
  provider: {
    configured: false,
    name: null,
    ttl_secs: 0,
    rate_limit_secs: 0,
    stale_after_secs: 0,
  },
});

function outcome(
  securityId: number,
  name: string,
  kind: string,
): QuoteRefreshOutcome {
  return {
    security_id: securityId,
    security_name: name,
    provider: 'milano-finanza',
    provider_key: '2ae',
    kind,
    price: kind === 'refreshed' ? 2 : null,
    observed_at: kind === 'refreshed' ? '2026-06-15T16:00:00Z' : null,
    retrieved_at: kind === 'refreshed' ? '2026-06-15T16:05:00Z' : null,
    error: kind === 'failed' ? 'provider_error' : null,
  };
}

const REFRESH_REPORT: RefreshReport = {
  at: '2026-06-15T16:10:00Z',
  outcomes: [outcome(1, 'ENEL', 'refreshed'), outcome(2, 'FTSE MIB', 'failed')],
};

const TXS_ENEL = [
  investmentTx({
    transaction_id: 501,
    source_id: 900,
    date: '2026-01-10',
    memo: 'Acquisto sintetico ENEL',
    amount: -150,
    price: 1.5,
    quantity: 100,
    commission: 0,
    lot: 1,
  }),
];

// --- The spec -------------------------------------------------------------------

/** The protected members the DOM cannot always reach (the lazy
 * mat-select panels in happy-dom). */
interface PortfolioAccess {
  setAsOf(value: string): void;
  setSearch(value: string): void;
  setAccountFilter(value: string): void;
  setMarketFilter(value: string): void;
  setTypeFilter(value: string): void;
  setCurrencyFilter(value: string): void;
  resetFilters(): void;
  setChartAccount(value: string): void;
  chartAccountOptions(): ReadonlyArray<{ value: string; label: string }>;
}

const access = (fixture: { componentInstance: unknown }): PortfolioAccess =>
  fixture.componentInstance as unknown as PortfolioAccess;

const rowKeys = (root: HTMLElement): (string | null)[] =>
  Array.from(root.querySelectorAll('[data-testid="holding-row"]')).map((row) =>
    row.getAttribute('data-key'),
  );

describe('PortfolioComponent', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [PortfolioComponent, HttpClientTestingModule],
      providers: [provideZonelessChangeDetection(), provideRouter([])],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  /** Grabs the four load() handles before flushing any (the
   * cancelled-sibling trap), then one lots request per distinct
   * security and the chart's history request (load() fires it from
   * the subscribe callback). Returns the holdings request (its
   * `as_of` param is the default-date assertion). */
  function flushLoad(
    reportFixture: HoldingsReport = REPORT,
    quotesFixture: QuoteStatusReport = QUOTES,
    listingsFixture: OwnedListing[] = LISTINGS,
    securitiesFixture: OwnedSecurity[] = SECURITIES,
    lotsFixture: Record<number, HoldingLot[]> = LOTS,
    historyFixture: PortfolioHistory = HISTORY,
  ) {
    const holdings = http.expectOne((r) => r.url === '/api/v1/owned/holdings');
    const quotes = http.expectOne('/api/v1/owned/quotes/status');
    const listings = http.expectOne('/api/v1/owned/listings');
    const securities = http.expectOne('/api/v1/owned/securities');
    holdings.flush(reportFixture);
    quotes.flush(quotesFixture);
    listings.flush(listingsFixture);
    securities.flush(securitiesFixture);
    for (const id of Object.keys(lotsFixture)) {
      http
        .expectOne((r) => r.url === `/api/v1/owned/holdings/${id}/lots`)
        .flush(lotsFixture[+id]);
    }
    http
      .expectOne((r) => r.url === '/api/v1/owned/portfolio/history')
      .flush(historyFixture);
    return holdings;
  }

  function render(
    reportFixture: HoldingsReport = REPORT,
    quotesFixture: QuoteStatusReport = QUOTES,
    listingsFixture: OwnedListing[] = LISTINGS,
    securitiesFixture: OwnedSecurity[] = SECURITIES,
    lotsFixture: Record<number, HoldingLot[]> = LOTS,
  ) {
    const fixture = TestBed.createComponent(PortfolioComponent);
    flushLoad(reportFixture, quotesFixture, listingsFixture, securitiesFixture, lotsFixture);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  /** Expands a row and flushes its lazily fetched transactions. */
  async function expandRow(
    root: HTMLElement,
    fixture: { detectChanges(): void },
    key: string,
    transactions: OwnedInvestmentTransaction[],
  ) {
    const row = root.querySelector(`[data-testid="holding-row"][data-key="${key}"]`)!;
    (row.querySelector('[data-testid="expand-button"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      http
        .expectOne((r) => r.url === '/api/v1/owned/investment-transactions')
        .flush(transactions);
    });
    fixture.detectChanges();
    return row;
  }

  it('requests the holdings at today by default', () => {
    const fixture = TestBed.createComponent(PortfolioComponent);
    const holdings = flushLoad();
    expect(holdings.request.params.get('as_of')).toBe(TODAY);
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector(
      '[data-testid="portfolio-asof"]',
    ) as HTMLInputElement;
    expect(input.value).toBe(TODAY);
  });

  it('renders the rows, the freshness badges, the summary cards and the totals', () => {
    const { root } = render();

    // The three synthetic rows, name-sorted by default.
    expect(rowKeys(root)).toEqual(['1:10', '2:10', '3:none']);

    const enel = root.querySelector('[data-testid="holding-row"][data-key="1:10"]')!;
    expect(enel.textContent).toContain('ENEL');
    expect(enel.textContent).toContain('(ENEL)');
    expect(enel.textContent).toContain('Conto Sintetico');
    expect(enel.textContent).toContain('100');
    expect(enel.querySelector('[data-testid="quote-badge"]')?.textContent).toContain('Aggiornata');
    expect(enel.querySelector('.quote-date')?.textContent).toContain('2026-06-15');
    // Quantity × price = 200,00; the gain in the account currency = 50,00.
    expect(enel.textContent).toContain('200,00');
    expect(enel.textContent).toContain('50,00');

    const index = root.querySelector('[data-testid="holding-row"][data-key="2:10"]')!;
    expect(index.querySelector('[data-testid="quote-badge"]')?.textContent).toContain('Senza prezzo');
    // A missing quote renders em dashes, never zeros.
    const dashes = index.querySelectorAll('[data-testid="xm-amount"]');
    expect(
      Array.from(dashes).filter((el) => el.textContent?.trim() === '—').length,
    ).toBeGreaterThanOrEqual(2);

    const bond = root.querySelector('[data-testid="holding-row"][data-key="3:none"]')!;
    expect(bond.textContent).toContain('Nessun conto');
    expect(bond.querySelector('[data-testid="quote-badge"]')?.textContent).toContain('Vecchia');
    expect(bond.querySelector('.fx-warn')).toBeTruthy();

    // The summary cards.
    expect(root.querySelector('[data-testid="summary-value"]')?.textContent?.trim()).toContain('695,00');
    expect(root.querySelector('[data-testid="summary-cost"]')?.textContent?.trim()).toContain('250,00');
    expect(root.querySelector('[data-testid="summary-gain"]')?.textContent?.trim()).toContain('445,00');
    expect(root.querySelector('[data-testid="summary-gain-label"]')?.textContent).toContain(
      'Plusvalenza latente',
    );
    // The daily estimate: 200 − 200/1,015 ≈ 2,96 (price movement only).
    expect(root.querySelector('[data-testid="summary-daily"]')?.textContent?.trim()).toContain('2,96');
    expect(root.querySelector('[data-testid="daily-history-link"]')).toBeTruthy();
    // The partial-coverage note (2 of 3 comparable).
    expect(root.querySelector('[data-testid="summary-partial"]')?.textContent).toContain(
      'Parziale: 2/3 posizioni comparabili',
    );

    // The totals row carries the API's cost-weighted figures.
    const totalsRow = root.querySelector('[data-testid="totals-row"]')!;
    expect(totalsRow.textContent).toContain('Totale (pesato sul costo)');
    expect(totalsRow.querySelector('[data-testid="totals-value"]')?.textContent).toContain('695,00');
    expect(totalsRow.querySelector('[data-testid="totals-partial"]')?.textContent).toContain('2/3');

    // The quote strip: provider, the freshness counts, the offline-safe label.
    expect(root.querySelector('[data-testid="quote-provider"]')?.textContent).toContain(
      'Provider: milano-finanza',
    );
    const counts = root.querySelector('[data-testid="quote-counts"]')!;
    expect(counts.textContent).toContain('1 aggiornate');
    expect(counts.textContent).toContain('1 vecchie');
    expect(counts.textContent).toContain('1 senza prezzo');
    expect(root.querySelector('[data-testid="last-refreshed"]')?.textContent).toContain(
      'Mai aggiornato in questa sessione',
    );
  });

  it('flips the gain card title with the sign and keeps the daily card honest', () => {
    const { root } = render(
      report({
        positions: [POS_BOND],
        consolidated: [],
        totals: totals({
          market_value: 100,
          invested_cost: 150,
          unrealised: -50,
          unrealised_pct: -33.3333,
          positions: 1,
          comparable: 1,
          complete: true,
        }),
      }),
      QUOTES,
      [],
      SECURITIES,
      LOTS_BOND_ONLY,
    );
    expect(root.querySelector('[data-testid="summary-gain-label"]')?.textContent).toContain(
      'Minusvalenza latente',
    );
    // No daily percentage anywhere: the card stays an em dash, never 0.
    expect(root.querySelector('[data-testid="summary-daily"]')?.textContent?.trim()).toBe('—');
  });

  it('shows the offline note when no provider is configured', () => {
    const { root } = render(REPORT, QUOTES_OFFLINE);
    expect(root.querySelector('[data-testid="quote-offline"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="quote-provider"]')).toBeNull();
    expect(root.querySelector('[data-testid="last-refreshed"]')?.textContent).toContain(
      'Mai aggiornato in questa sessione',
    );
  });

  it('shows the error card when the holdings request fails', () => {
    const fixture = TestBed.createComponent(PortfolioComponent);
    // forkJoin: grab all four handles before flushing any, and flush
    // the error LAST — a cancelled sibling can never be flushed.
    const holdings = http.expectOne((r) => r.url === '/api/v1/owned/holdings');
    const quotes = http.expectOne('/api/v1/owned/quotes/status');
    const listings = http.expectOne('/api/v1/owned/listings');
    const securities = http.expectOne('/api/v1/owned/securities');
    quotes.flush(QUOTES);
    listings.flush(LISTINGS);
    securities.flush(SECURITIES);
    holdings.flush(null, { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="portfolio-error"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="holdings-table"]')).toBeNull();
  });

  it('renders the honest empty state for an empty ledger', () => {
    const { root } = render(report({}), QUOTES, LISTINGS, SECURITIES, {});
    expect(root.querySelector('[data-testid="portfolio-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="empty-history-link"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="holdings-table"]')).toBeNull();
    expect(root.querySelector('[data-testid="summary-value"]')?.textContent?.trim()).toBe('—');
  });

  it('searches by name and symbol, and resets', () => {
    const { fixture, root } = render();
    const input = root.querySelector('[data-testid="portfolio-search"]') as HTMLInputElement;
    input.value = 'ftse';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(rowKeys(root)).toEqual(['2:10']);

    input.value = 'tb';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(rowKeys(root)).toEqual(['3:none']);

    input.value = 'zzz';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="portfolio-no-results"]')).toBeTruthy();
    (root.querySelector('[data-testid="no-results-reset"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(rowKeys(root)).toHaveLength(3);
    expect(input.value).toBe('');
  });

  it('filters by account, market, type and currency, and resets', () => {
    const { fixture, root } = render();
    const api = access(fixture);

    api.setAccountFilter('10');
    fixture.detectChanges();
    expect(rowKeys(root)).toEqual(['1:10', '2:10']);
    api.setAccountFilter('none');
    fixture.detectChanges();
    expect(rowKeys(root)).toEqual(['3:none']);
    api.resetFilters();
    fixture.detectChanges();
    expect(rowKeys(root)).toHaveLength(3);

    api.setMarketFilter('MTA');
    fixture.detectChanges();
    expect(rowKeys(root)).toEqual(['1:10']);
    api.resetFilters();

    api.setTypeFilter('bond');
    fixture.detectChanges();
    expect(rowKeys(root)).toEqual(['3:none']);
    api.setTypeFilter('stock');
    fixture.detectChanges();
    expect(rowKeys(root)).toEqual(['1:10']);
    api.setTypeFilter('index');
    fixture.detectChanges();
    expect(rowKeys(root)).toEqual(['2:10']);
    api.resetFilters();

    api.setCurrencyFilter('EUR');
    fixture.detectChanges();
    expect(rowKeys(root)).toEqual(['1:10', '3:none']);
    api.resetFilters();
    fixture.detectChanges();
    expect(rowKeys(root)).toHaveLength(3);
    // With no active filter the reset button is disabled.
    expect((root.querySelector('[data-testid="filter-reset"]') as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('sorts by value with nulls last in both directions', () => {
    const { fixture, root } = render();
    (root.querySelector('[data-testid="sort-value"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(root.querySelector('th[aria-sort="ascending"]')?.textContent).toContain('Valore');
    expect(rowKeys(root)).toEqual(['1:10', '3:none', '2:10']);

    (root.querySelector('[data-testid="sort-value"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(root.querySelector('th[aria-sort="descending"]')).toBeTruthy();
    expect(rowKeys(root)).toEqual(['3:none', '1:10', '2:10']);
  });

  it('expands a row: metadata, registry identity, mapping, lots and transactions', async () => {
    const { fixture, root } = render();
    await expandRow(root, fixture, '1:10', TXS_ENEL);

    const detail = root.querySelector('[data-testid="detail-row"]')!;
    const metadata = detail.querySelector('[data-testid="detail-metadata"]')!;
    expect(metadata.textContent).toContain('ENEL');
    expect(metadata.textContent).toContain('In watchlist');
    expect(metadata.textContent).toContain('Completa');

    const identity = detail.querySelector('[data-testid="detail-identity"]')!;
    expect(identity.querySelector('[data-testid="identity-isin"]')?.textContent).toBe(
      'IT0003128367',
    );
    expect(identity.querySelector('[data-testid="identity-mic"]')?.textContent).toBe('MTA');
    expect(identity.textContent).toContain('Azioni');

    const mapping = detail.querySelector('[data-testid="mapping-facts"]')!;
    expect(mapping.textContent).toContain('milano-finanza');
    expect(mapping.textContent).toContain('2ae');
    expect(mapping.textContent).toContain('008b');
    expect(detail.querySelector('[data-testid="edit-mapping"]')).toBeTruthy();
    expect(detail.querySelector('[data-testid="delete-mapping"]')).toBeTruthy();

    const lots = detail.querySelector('[data-testid="detail-lots"]')!;
    const lotRow = lots.querySelector('[data-testid="lot-row"]')!;
    expect(lotRow.textContent).toContain('2026-01-10');
    expect(lotRow.textContent).toContain('Aperto');
    expect(lotRow.textContent).toContain('Conto Sintetico');
    expect(lotRow.textContent).toContain('501');

    const transactions = detail.querySelector('[data-testid="detail-transactions"]')!;
    expect(transactions.textContent).toContain('Acquisto sintetico ENEL');
    expect(transactions.querySelector('[data-testid="tx-row"]')).toBeTruthy();
    expect(transactions.querySelector('[data-testid="history-link"]')).toBeTruthy();
  });

  it('expands an account-less fallback row: identity none, bond fields, empty transactions', async () => {
    const { fixture, root } = render();
    await expandRow(root, fixture, '3:none', []);

    const detail = root.querySelector('[data-testid="detail-row"]')!;
    expect(detail.querySelector('[data-testid="identity-none"]')).toBeTruthy();
    expect(detail.querySelector('[data-testid="mapping-none"]')).toBeTruthy();
    expect(detail.querySelector('[data-testid="assign-mapping"]')).toBeTruthy();

    const metadata = detail.querySelector('[data-testid="detail-metadata"]')!;
    expect(metadata.textContent).toContain('2030-12-31');
    expect(metadata.textContent).toContain('3.5');
    expect(metadata.textContent).toContain('Da tabella posizioni');

    const lots = detail.querySelector('[data-testid="detail-lots"]')!;
    expect(lots.querySelector('[data-testid="lot-row"]')?.textContent).toContain('2025-06-01');
    expect(detail.querySelector('[data-testid="tx-empty"]')).toBeTruthy();
  });

  it('survives a failing lots request', async () => {
    const fixture = TestBed.createComponent(PortfolioComponent);
    const holdings = http.expectOne((r) => r.url === '/api/v1/owned/holdings');
    http.expectOne('/api/v1/owned/quotes/status').flush(QUOTES);
    http.expectOne('/api/v1/owned/listings').flush(LISTINGS);
    http.expectOne('/api/v1/owned/securities').flush(SECURITIES);
    holdings.flush(REPORT);
    http
      .expectOne((r) => r.url === '/api/v1/owned/holdings/1/lots')
      .flush(LOTS_ENEL);
    http.expectOne((r) => r.url === '/api/v1/owned/holdings/2/lots').flush([]);
    http
      .expectOne((r) => r.url === '/api/v1/owned/holdings/3/lots')
      .flush(null, { status: 404, statusText: 'Not Found' });
    http
      .expectOne((r) => r.url === '/api/v1/owned/portfolio/history')
      .flush(HISTORY);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    await expandRow(root, fixture, '3:none', []);
    expect(root.querySelector('[data-testid="detail-row"] [data-testid="lots-empty"]')).toBeTruthy();
  });

  it('assigns a provider mapping through the dialog (create → POST → reload)', async () => {
    const { fixture, root } = render();
    await expandRow(root, fixture, '2:10', []);

    const assign = document.querySelector('[data-testid="assign-mapping"]') as HTMLButtonElement;
    expect(assign).toBeTruthy();
    assign.click();
    fixture.detectChanges();

    const keyInput = document.querySelector(
      '[data-testid="listing-dialog-key"]',
    ) as HTMLInputElement;
    expect(keyInput).toBeTruthy();
    keyInput.value = '2ad';
    keyInput.dispatchEvent(new Event('input'));
    (document.querySelector('[data-testid="listing-dialog-save"]') as HTMLButtonElement).click();

    await vi.waitFor(() => {
      const post = http.expectOne(
        (r) => r.method === 'POST' && r.url === '/api/v1/owned/listings',
      );
      expect(post.request.body).toMatchObject({
        security_id: 2,
        provider: 'milano-finanza',
        provider_key: '2ad',
        provider_key2: null,
      });
      post.flush(CREATED_LISTING);
    });
    await vi.waitFor(() => {
      expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
        'Mapping creato.',
      );
    });
    flushLoad(REPORT, QUOTES, [LISTING_ENEL, CREATED_LISTING], SECURITIES, LOTS);
    fixture.detectChanges();
  });

  it('deletes a mapping through the confirm dialog', async () => {
    const { fixture, root } = render();
    await expandRow(root, fixture, '1:10', TXS_ENEL);

    (document.querySelector('[data-testid="delete-mapping"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeTruthy();
    });
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    expect(dialog.textContent).toContain('ENEL');
    (dialog.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();

    await vi.waitFor(() => {
      http
        .expectOne((r) => r.method === 'DELETE' && r.url === '/api/v1/owned/listings/7')
        .flush(null);
    });
    await vi.waitFor(() => {
      expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
        'Mapping eliminato.',
      );
    });
    flushLoad(REPORT, QUOTES, [], SECURITIES, LOTS);
    fixture.detectChanges();
  });

  it('manual refresh reports the outcomes and reloads', async () => {
    const { fixture, root } = render();
    (root.querySelector('[data-testid="refresh-button"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      const post = http.expectOne(
        (r) => r.method === 'POST' && r.url === '/api/v1/owned/quotes/refresh',
      );
      expect(post.request.body).toEqual({});
      post.flush(REFRESH_REPORT);
    });
    await vi.waitFor(() => {
      const container = document.querySelector('mat-snack-bar-container');
      expect(container?.textContent).toContain('1 aggiornate');
      expect(container?.textContent).toContain('1 fallite');
    });
    flushLoad();
    fixture.detectChanges();
  });

  it('says so when there is nothing to refresh', async () => {
    const { fixture, root } = render();
    (root.querySelector('[data-testid="refresh-button"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      http
        .expectOne((r) => r.method === 'POST' && r.url === '/api/v1/owned/quotes/refresh')
        .flush({ at: '2026-06-15T16:10:00Z', outcomes: [] });
    });
    await vi.waitFor(() => {
      expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
        'Nessun mapping da aggiornare.',
      );
    });
    flushLoad();
    fixture.detectChanges();
  });

  it('auto-refreshes silently on the 60 s cadence when enabled', () => {
    vi.useFakeTimers();
    const fixture = TestBed.createComponent(PortfolioComponent);
    flushLoad();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    // Disabled: the cadence never polls.
    vi.advanceTimersByTime(120_000);
    let posted = false;
    try {
      http.expectOne(
        (r) => r.method === 'POST' && r.url === '/api/v1/owned/quotes/refresh',
      );
      posted = true;
    } catch {
      // no refresh request was made — the expected state
    }
    expect(posted).toBe(false);

    const checkbox = root.querySelector<HTMLInputElement>('[data-testid="auto-refresh"] input')!;
    checkbox.click();
    fixture.detectChanges();
    TestBed.flushEffects();
    expect(localStorage.getItem('portfolio.autoRefresh')).toBe('true');

    vi.advanceTimersByTime(60_000);
    const post = http.expectOne(
      (r) => r.method === 'POST' && r.url === '/api/v1/owned/quotes/refresh',
    );
    post.flush(REFRESH_REPORT);
    // The silent run reloads the dashboard.
    flushLoad();
    fixture.detectChanges();
    vi.useRealTimers();
  });

  it('persists the show-all-fields preference across page re-creations (ADR-017)', () => {
    const first = TestBed.createComponent(PortfolioComponent);
    flushLoad();
    first.detectChanges();
    const root = first.nativeElement as HTMLElement;

    const toggle = root.querySelector<HTMLInputElement>('[data-testid="show-all-fields"] input')!;
    toggle.click();
    first.detectChanges();
    TestBed.flushEffects();
    expect(localStorage.getItem('portfolio.showAllFields')).toBe('true');

    // The all-fields columns appear, with the mapping and the acquisition date.
    expect(root.textContent).toContain('Dividendi e cedole');
    const enel = root.querySelector('[data-testid="holding-row"][data-key="1:10"]')!;
    expect(enel.querySelector('.mapping-cell')?.textContent).toContain('2ae/008b');
    expect(enel.textContent).toContain('2026-01-10');

    // A re-created page (reload) must come back with the columns shown.
    const second = TestBed.createComponent(PortfolioComponent);
    flushLoad();
    second.detectChanges();
    const root2 = second.nativeElement as HTMLElement;
    expect(root2.querySelectorAll('[data-testid="holding-row"]').length).toBe(3);
    expect(
      root2.querySelector<HTMLInputElement>('[data-testid="show-all-fields"] input')!.checked,
    ).toBe(true);
    expect(root2.querySelector('[data-testid="totals-cost"]')).toBeTruthy();
  });

  it('summarises multiple acquisitions and opens the detail', async () => {
    const fixture = TestBed.createComponent(PortfolioComponent);
    flushLoad(REPORT, QUOTES, LISTINGS, SECURITIES, LOTS_MULTI);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    const toggle = root.querySelector<HTMLInputElement>('[data-testid="show-all-fields"] input')!;
    toggle.click();
    fixture.detectChanges();
    TestBed.flushEffects();

    const button = root.querySelector('[data-testid="acquisition-multi"]') as HTMLButtonElement;
    expect(button.textContent).toContain('2 acquisti · 2026-01-10 – 2026-03-01');
    // The link opens the row's detail — the lazy transactions arrive too.
    button.click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      http
        .expectOne((r) => r.url === '/api/v1/owned/investment-transactions')
        .flush(TXS_ENEL);
    });
    fixture.detectChanges();

    const detail = root.querySelector('[data-testid="detail-row"]')!;
    const lotRows = detail.querySelectorAll('[data-testid="lot-row"]');
    expect(lotRows).toHaveLength(2);
    expect(detail.querySelector('[data-testid="detail-transactions"]')?.textContent).toContain(
      'Acquisto sintetico ENEL',
    );
  });

  // -- History chart (EPIC #3 / issue #9) --------------------------------------

  it('renders the two-series chart with the legend and the coverage note', () => {
    const { root } = render();
    const chart = root.querySelector('[data-testid="portfolio-chart"]')!;
    expect(chart).toBeTruthy();
    // Two series → the legend and the direct end-labels.
    expect(
      chart.querySelectorAll('[data-testid="chart-legend"] .xm-chart__legend-item'),
    ).toHaveLength(2);
    expect(chart.querySelectorAll('path.xm-chart__line')).toHaveLength(2);
    // The newest point is 1/2 comparable — the coverage note says so.
    expect(chart.querySelector('[data-testid="chart-coverage"]')?.textContent).toContain('1/2');
    // The chart view is the default (the table twin is opt-in).
    expect(chart.querySelector('[data-testid="chart-table"]')).toBeNull();
  });

  it('re-requests the history when the period changes (and persists it)', () => {
    const { fixture, root } = render();
    const buttons = Array.from(
      root.querySelectorAll<HTMLButtonElement>('[data-testid="chart-period"]'),
    );
    // The issue's window set: 1W / 1M / 3M / 6M / YTD / 1Y / 5Y / Max.
    expect(buttons).toHaveLength(8);
    // The persisted default is 6M.
    expect(buttons[3].getAttribute('aria-pressed')).toBe('true');

    buttons[0].click(); // 1W — a day window, not months.
    fixture.detectChanges();
    const request = http.expectOne((r) => r.url === '/api/v1/owned/portfolio/history');
    expect(request.request.params.get('from')).toBe(shiftDays(TODAY, -7));
    expect(request.request.params.get('to')).toBe(TODAY);
    expect(request.request.params.get('account')).toBeNull();
    request.flush(HISTORY);
    fixture.detectChanges();
    TestBed.flushEffects();
    expect(localStorage.getItem('portfolio.chartPeriod')).toBe('"1w"');
  });

  it('omits the from parameter on the maximum period', () => {
    const { fixture, root } = render();
    const buttons = Array.from(
      root.querySelectorAll<HTMLButtonElement>('[data-testid="chart-period"]'),
    );
    buttons[7].click(); // Max — the backend anchors the coverage start.
    fixture.detectChanges();
    const request = http.expectOne((r) => r.url === '/api/v1/owned/portfolio/history');
    expect(request.request.params.get('from')).toBeNull();
    expect(request.request.params.get('to')).toBe(TODAY);
    request.flush(HISTORY);
    fixture.detectChanges();
    TestBed.flushEffects();
    expect(localStorage.getItem('portfolio.chartPeriod')).toBe('"max"');
  });

  it('scopes the chart through its own account select (no account-less sentinel)', () => {
    const { fixture, root } = render();
    const api = access(fixture);
    // "All" first, then the numeric account of the positions — the
    // endpoint's `account` param cannot express the account-less
    // sentinel, so the chart scope deliberately omits it.
    expect(api.chartAccountOptions()).toEqual([
      { value: 'all', label: 'Tutti i conti' },
      { value: '10', label: 'Conto Sintetico' },
    ]);

    api.setChartAccount('10');
    fixture.detectChanges();
    const request = http.expectOne((r) => r.url === '/api/v1/owned/portfolio/history');
    expect(request.request.params.get('account')).toBe('10');
    request.flush(HISTORY);
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="portfolio-line-chart"] svg')).toBeTruthy();
  });
});