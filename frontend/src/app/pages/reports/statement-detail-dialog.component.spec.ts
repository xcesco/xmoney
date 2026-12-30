import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import {
  HttpClientTestingModule,
  HttpTestingController,
} from '@angular/common/http/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { Router } from '@angular/router';

import {
  DEFAULT_DETAIL_SORT,
  DETAIL_ROW_LIMIT,
  DETAIL_PAGE_SIZE,
  StatementDetailDialogComponent,
  detailSortToggle,
  sortDetailRows,
  type StatementDetailScope,
} from './statement-detail-dialog.component';
import {
  type OwnedTransaction,
  type OwnedTransactionPage,
  type TransactionSplit,
} from '../../core/models';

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
    payee_id: null,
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

function page(rows: OwnedTransaction[], total = rows.length): OwnedTransactionPage {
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

/** The per-page splits requests: the component fetches one per row
 * after every (re)load — `match` splices them out of `open` so the
 * throwing afterEach `verify()` stays honest. */
function drainSplits(
  http: HttpTestingController,
  byId: ReadonlyMap<number, readonly TransactionSplit[]> = new Map(),
): void {
  for (const req of http.match((r) => r.url.includes('/splits'))) {
    const id = Number(req.request.url.split('/').at(-2));
    req.flush(byId.get(id) ?? []);
  }
}

function rowsOf(root: HTMLElement): NodeListOf<Element> {
  return root.querySelectorAll('[data-testid="sd-row"]');
}

function render(scope: Partial<StatementDetailScope> = {}): {
  fixture: ComponentFixture<StatementDetailDialogComponent>;
  root: HTMLElement;
  http: HttpTestingController;
  navigate: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
} {
  const data: StatementDetailScope = {
    title: 'Alimentari',
    period: '2026-01',
    from: '2026-01-01',
    to: '2026-01-31',
    account: null,
    categories: [{ id: 12, label: 'Alimentari' }],
    ...scope,
  };
  const navigate = vi.fn().mockResolvedValue(true);
  const close = vi.fn();
  TestBed.configureTestingModule({
    imports: [StatementDetailDialogComponent, HttpClientTestingModule],
    providers: [
      provideZonelessChangeDetection(),
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: Router, useValue: { navigate } },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  const fixture = TestBed.createComponent(StatementDetailDialogComponent);
  fixture.detectChanges();
  return {
    fixture,
    root: fixture.nativeElement as HTMLElement,
    http: TestBed.inject(HttpTestingController),
    navigate,
    close,
  };
}

describe('statement detail dialog (issue #26 — Elenco operazioni)', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('titles the dialog with the scope and the month window', () => {
    const { root, fixture, http } = render();
    expect(
      root.querySelector('[data-testid="statement-detail-title"]')?.textContent,
    ).toContain('Dettaglio: Alimentari');
    expect(root.querySelector('[data-testid="sd-window"]')?.textContent).toContain(
      '2026-01 · 2026-01-01 – 2026-01-31',
    );
    // The loading state precedes the flush.
    expect(root.querySelector('[data-testid="sd-loading"]')).not.toBeNull();
    http.expectOne((r) => r.url === TX_URL).flush(page([tx(1)]));
    fixture.detectChanges();
    drainSplits(http);
    expect(root.querySelector('[data-testid="sd-table"]')).not.toBeNull();
  });

  it('renders the rows with the reference number, the signed subtotal and the notes', () => {
    const { root, fixture, http } = render();
    const req = http.expectOne((r) => r.url === TX_URL);
    expect(req.request.params.get('category')).toBe('12');
    expect(req.request.params.get('from')).toBe('2026-01-01');
    expect(req.request.params.get('limit')).toBe(String(DETAIL_ROW_LIMIT));
    req.flush(
      page([
        tx(1, { amount: -50, date: '2026-01-20' }),
        tx(2, { amount: -30, date: '2026-01-10' }),
      ]),
    );
    fixture.detectChanges();
    drainSplits(http);
    const rows = rowsOf(root);
    expect(rows).toHaveLength(2);
    // The reference number is the owned handle (the first cell).
    expect(rows[0].querySelector('[data-testid="sd-ref"]')?.textContent).toBe('1');
    // Date descending: the 01-20 row comes first.
    const dateCell = (row: Element) => row.querySelectorAll('td')[1]?.textContent;
    expect(dateCell(rows[0])).toContain('2026-01-20');
    expect(root.querySelector('[data-testid="sd-subtotal"]')?.textContent).toContain('80,00');
    expect(root.querySelector('[data-testid="sd-sign-note"]')?.textContent).toContain(
      'registro',
    );
    expect(root.querySelector('[data-testid="sd-currency-note"]')?.textContent).toContain(
      'valuta di conto',
    );
  });

  it('passes the account filter through to every request', () => {
    const { fixture, http } = render({ account: 3 });
    const req = http.expectOne((r) => r.url === TX_URL);
    expect(req.request.params.get('account')).toBe('3');
    req.flush(page([]));
    fixture.detectChanges();
  });

  it('filters the null bucket client-side (no category param)', () => {
    const { root, fixture, http } = render({
      categories: [{ id: null, label: 'Senza categoria' }],
    });
    const req = http.expectOne((r) => r.url === TX_URL);
    expect(req.request.params.has('category')).toBe(false);
    req.flush(
      page([
        tx(1, { category_id: null, category_name: null }),
        tx(2, { category_id: 12 }),
      ]),
    );
    fixture.detectChanges();
    drainSplits(http);
    const rows = rowsOf(root);
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Senza categoria');
  });

  it('folds by payee when the scope says so (issue #22)', () => {
    const { root, fixture, http } = render({
      axis: 'payee',
      categories: [{ id: 21, label: 'Supermercato' }],
    });
    const req = http.expectOne((r) => r.url === TX_URL);
    expect(req.request.params.get('payee')).toBe('21');
    expect(req.request.params.has('category')).toBe(false);
    req.flush(page([tx(1, { payee_id: 21, payee_name: 'Supermercato' })]));
    fixture.detectChanges();
    drainSplits(http);
    const rows = rowsOf(root);
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Supermercato');
  });

  it('filters the null bucket by payee_id on the payee axis', () => {
    const { root, fixture, http } = render({
      axis: 'payee',
      categories: [{ id: null, label: 'Senza controparte' }],
    });
    const req = http.expectOne((r) => r.url === TX_URL);
    expect(req.request.params.has('payee')).toBe(false);
    req.flush(
      page([
        tx(1, { payee_id: null, payee_name: null }),
        tx(2, { payee_id: 21, payee_name: 'Supermercato' }),
      ]),
    );
    fixture.detectChanges();
    drainSplits(http);
    const rows = rowsOf(root);
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Senza controparte');
  });

  it('merges and sorts two categories into one date-descending list', () => {
    const { root, fixture, http } = render({
      categories: [
        { id: 12, label: 'Alimentari' },
        { id: 13, label: 'Trasporti' },
      ],
    });
    // forkJoin: grab BOTH handles by their distinguishing param
    // before flushing any (the cancelled-sibling family).
    const first = http.expectOne(
      (r) => r.url === TX_URL && r.params.get('category') === '12',
    );
    const second = http.expectOne(
      (r) => r.url === TX_URL && r.params.get('category') === '13',
    );
    second.flush(
      page([
        tx(10, { category_id: 13, category_name: 'Trasporti', amount: -20, date: '2026-01-25' }),
        tx(9, { category_id: 13, category_name: 'Trasporti', amount: -5, date: null }),
      ]),
    );
    first.flush(
      page([
        tx(5, { amount: -70, date: '2026-01-20' }),
        tx(3, { amount: -10, date: '2026-01-20' }),
      ]),
    );
    fixture.detectChanges();
    drainSplits(http);
    const rows = rowsOf(root);
    expect(rows).toHaveLength(4);
    // Date desc, ties by id desc, the undated sentinel LAST.
    const dates = Array.from(rows).map((row) => row.querySelectorAll('td')[1]?.textContent);
    expect(dates[0]).toContain('2026-01-25');
    expect(dates[1]).toContain('2026-01-20');
    expect(dates[2]).toContain('2026-01-20');
    expect(dates[3]).toBe('—');
    expect(root.querySelector('[data-testid="sd-subtotal"]')?.textContent).toContain('105,00');
  });

  it('keeps duplicate payee names apart (the id tie-breaker)', () => {
    const { root, fixture, http } = render();
    http
      .expectOne((r) => r.url === TX_URL)
      .flush(
        page([
          tx(3, { payee_name: 'Supermercato', date: '2026-01-15' }),
          tx(8, { payee_name: 'Supermercato', date: '2026-01-15' }),
        ]),
      );
    fixture.detectChanges();
    drainSplits(http);
    const refs = Array.from(rowsOf(root)).map(
      (row) => row.querySelector('[data-testid="sd-ref"]')?.textContent,
    );
    // Same date tie → id descending (the register's order).
    expect(refs).toEqual(['8', '3']);
  });

  it('says so when a category hits the row limit', () => {
    const { root, fixture, http } = render();
    http
      .expectOne((r) => r.url === TX_URL)
      .flush(page([tx(1)], DETAIL_ROW_LIMIT + 1));
    fixture.detectChanges();
    drainSplits(http);
    expect(root.querySelector('[data-testid="sd-truncated"]')?.textContent).toContain('500');
  });

  it('shows the empty state and the error state honestly', () => {
    const { root, fixture, http } = render();
    http.expectOne((r) => r.url === TX_URL).flush(page([]));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="sd-empty"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="sd-table"]')).toBeNull();
    // No rows → no splits requests at all.
    expect(http.match(() => true)).toHaveLength(0);
  });

  it('surfaces the API error with a message', () => {
    const { root, fixture, http } = render();
    http
      .expectOne((r) => r.url === TX_URL)
      .flush(null, { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="sd-error"]')?.textContent).not.toBe('');
    expect(root.querySelector('[data-testid="sd-loading"]')).toBeNull();
  });

  it('offers the close button', () => {
    const { root, fixture, http } = render();
    http.expectOne((r) => r.url === TX_URL).flush(page([]));
    fixture.detectChanges();
    const close = root.querySelector<HTMLButtonElement>('[data-testid="statement-detail-close"]');
    expect(close?.textContent?.trim()).toBe('Chiudi');
  });

  // -- Issue #26: sorting, paging, splits, register -------------------------

  it('sorts by the clicked column (aria-sort on the headers, natural first direction)', () => {
    const { root, fixture, http } = render();
    http
      .expectOne((r) => r.url === TX_URL)
      .flush(page([tx(1, { date: '2026-01-10' }), tx(2, { date: '2026-01-20' })]));
    fixture.detectChanges();
    drainSplits(http);
    const refs = () =>
      Array.from(rowsOf(root)).map((row) => row.querySelector('[data-testid="sd-ref"]')?.textContent);
    const aria = (key: string) =>
      root.querySelector(`[data-testid="sd-th-${key}"]`)?.getAttribute('aria-sort');
    // The default is date-descending: id 2 (01-20) first.
    expect(refs()).toEqual(['2', '1']);
    // Same column flips to ascending.
    root.querySelector<HTMLButtonElement>('[data-testid="sd-sort-date"]')?.click();
    fixture.detectChanges();
    drainSplits(http);
    expect(aria('date')).toBe('ascending');
    expect(refs()).toEqual(['1', '2']);
    // Flipping back.
    root.querySelector<HTMLButtonElement>('[data-testid="sd-sort-date"]')?.click();
    fixture.detectChanges();
    drainSplits(http);
    expect(aria('date')).toBe('descending');
    expect(refs()).toEqual(['2', '1']);
    // A NEW column starts at its natural direction (ref: desc).
    root.querySelector<HTMLButtonElement>('[data-testid="sd-sort-ref"]')?.click();
    fixture.detectChanges();
    drainSplits(http);
    expect(aria('ref')).toBe('descending');
    expect(aria('date')).toBeNull();
    // Name columns lead ascending.
    root.querySelector<HTMLButtonElement>('[data-testid="sd-sort-payee"]')?.click();
    fixture.detectChanges();
    drainSplits(http);
    expect(aria('payee')).toBe('ascending');
  });

  it('pages the merged list with a full-result subtotal independent of paging', () => {
    const { root, fixture, http } = render();
    const rows = Array.from({ length: 30 }, (_, index) =>
      tx(index + 1, { amount: -50, date: '2026-01-15' }),
    );
    http.expectOne((r) => r.url === TX_URL).flush(page(rows));
    fixture.detectChanges();
    drainSplits(http);
    const pager = root.querySelector('[data-testid="sd-pager"]');
    expect(pager?.textContent).toContain('Pagina 1 di 2');
    expect(rowsOf(root)).toHaveLength(DETAIL_PAGE_SIZE);
    expect(
      root.querySelector('[data-testid="sd-page-prev"]')?.hasAttribute('disabled'),
    ).toBe(true);
    // The subtotal covers the FULL result (30 × −50), not the page.
    expect(root.querySelector('[data-testid="sd-subtotal"]')?.textContent).toContain(
      "1'500,00",
    );
    root.querySelector<HTMLButtonElement>('[data-testid="sd-page-next"]')?.click();
    fixture.detectChanges();
    drainSplits(http);
    expect(pager?.textContent).toContain('Pagina 2 di 2');
    expect(rowsOf(root)).toHaveLength(5);
    expect(
      root.querySelector('[data-testid="sd-page-next"]')?.hasAttribute('disabled'),
    ).toBe(true);
    expect(root.querySelector('[data-testid="sd-subtotal"]')?.textContent).toContain(
      "1'500,00",
    );
    // Back to the first page.
    root.querySelector<HTMLButtonElement>('[data-testid="sd-page-prev"]')?.click();
    fixture.detectChanges();
    drainSplits(http);
    expect(rowsOf(root)).toHaveLength(DETAIL_PAGE_SIZE);
  });

  it('identifies a split contributing portion separately from the whole entry', () => {
    const { root, fixture, http } = render();
    http
      .expectOne((r) => r.url === TX_URL)
      .flush(page([tx(1, { amount: -50, date: '2026-01-16' }), tx(2, { amount: -30 })]));
    fixture.detectChanges();
    drainSplits(http, new Map([[1, [
      split(101, 1, { amount: -30, memo: 'parte A' }),
      split(102, 1, { category_id: null, category_name: null, amount: -20 }),
    ]]]));
    fixture.detectChanges();
    const rows = rowsOf(root);
    // Only the split row carries the marker; its label counts them.
    expect(rows[0].querySelector('[data-testid="sd-split-toggle"]')).not.toBeNull();
    expect(
      rows[0].querySelector('[data-testid="sd-split-toggle"]')?.getAttribute('aria-label'),
    ).toBe('Mostra le 2 suddivisioni');
    expect(rows[1].querySelector('[data-testid="sd-split-toggle"]')).toBeNull();
    // Expanding lists the portions beside the whole entry.
    rows[0].querySelector<HTMLButtonElement>('[data-testid="sd-split-toggle"]')?.click();
    fixture.detectChanges();
    const portions = root.querySelectorAll('[data-testid="sd-split-portion"]');
    expect(portions).toHaveLength(2);
    expect(portions[0].textContent).toContain('Alimentari');
    expect(portions[0].textContent).toContain('parte A');
    expect(portions[1].textContent).toContain('— nessuna categoria —');
    // The whole entry stays visible above the portions (the minus
    // sign is U+2212 — assert the digits, never the sign glyph).
    expect(rows[0].textContent).toContain('50,00');
    // Collapsing again removes them.
    rows[0].querySelector<HTMLButtonElement>('[data-testid="sd-split-toggle"]')?.click();
    fixture.detectChanges();
    expect(root.querySelectorAll('[data-testid="sd-split-portion"]')).toHaveLength(0);
  });

  it('opens the original register entry from a row', () => {
    const { root, fixture, http, navigate, close } = render();
    http
      .expectOne((r) => r.url === TX_URL)
      .flush(page([tx(4, { date: '2026-01-18' })]));
    fixture.detectChanges();
    drainSplits(http);
    root.querySelector<HTMLButtonElement>('[data-testid="sd-open-entry"]')?.click();
    expect(close).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/transactions'], {
      queryParams: { account: '1', from: '2026-01-18', to: '2026-01-18' },
    });
  });

  it('keeps the month window for an undated row', () => {
    const { root, fixture, http, navigate } = render();
    http.expectOne((r) => r.url === TX_URL).flush(page([tx(6, { date: null })]));
    fixture.detectChanges();
    drainSplits(http);
    root.querySelector<HTMLButtonElement>('[data-testid="sd-open-entry"]')?.click();
    expect(navigate).toHaveBeenCalledWith(['/transactions'], {
      queryParams: { account: '1', from: '2026-01-01', to: '2026-01-31' },
    });
  });
});

describe('detail sorting helpers (issue #26)', () => {
  it('flips the active column and gives a new column its natural direction', () => {
    expect(detailSortToggle(DEFAULT_DETAIL_SORT, 'date')).toEqual({
      key: 'date',
      dir: 'asc',
    });
    expect(detailSortToggle({ key: 'date', dir: 'asc' }, 'date')).toEqual({
      key: 'date',
      dir: 'desc',
    });
    expect(detailSortToggle(DEFAULT_DETAIL_SORT, 'payee')).toEqual({
      key: 'payee',
      dir: 'asc',
    });
    expect(detailSortToggle(DEFAULT_DETAIL_SORT, 'ref')).toEqual({
      key: 'ref',
      dir: 'desc',
    });
  });

  it('sorts names case-insensitively with nulls last in BOTH directions', () => {
    const rows = [
      tx(1, { payee_name: 'beta' }),
      tx(2, { payee_name: null }),
      tx(3, { payee_name: 'Alpha' }),
    ];
    expect(sortDetailRows(rows, { key: 'payee', dir: 'asc' }).map((r) => r.id)).toEqual([
      3, 1, 2,
    ]);
    expect(sortDetailRows(rows, { key: 'payee', dir: 'desc' }).map((r) => r.id)).toEqual([
      1, 3, 2,
    ]);
  });

  it('keeps the undated sentinel last and ties by id descending', () => {
    const rows = [
      tx(1, { date: '2026-01-05' }),
      tx(2, { date: null }),
      tx(3, { date: '2026-01-05' }),
    ];
    expect(sortDetailRows(rows, { key: 'date', dir: 'desc' }).map((r) => r.id)).toEqual([
      3, 1, 2,
    ]);
    expect(sortDetailRows(rows, { key: 'date', dir: 'asc' }).map((r) => r.id)).toEqual([
      3, 1, 2,
    ]);
  });

  it('orders numeric columns numerically', () => {
    const rows = [tx(5, { amount: -10 }), tx(9, { amount: -100 }), tx(2, { amount: -5 })];
    expect(sortDetailRows(rows, { key: 'amount', dir: 'desc' }).map((r) => r.id)).toEqual([
      2, 5, 9,
    ]);
    expect(sortDetailRows(rows, { key: 'ref', dir: 'asc' }).map((r) => r.id)).toEqual([
      2, 5, 9,
    ]);
  });

  it('does not mutate the input list', () => {
    const rows = [tx(2), tx(1)];
    const sorted = sortDetailRows(rows, DEFAULT_DETAIL_SORT);
    expect(rows.map((r) => r.id)).toEqual([2, 1]);
    expect(sorted).not.toBe(rows);
  });
});