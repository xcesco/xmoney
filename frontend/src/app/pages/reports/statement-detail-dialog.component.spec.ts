import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import {
  HttpClientTestingModule,
  HttpTestingController,
} from '@angular/common/http/testing';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';

import {
  DETAIL_ROW_LIMIT,
  StatementDetailDialogComponent,
  type StatementDetailScope,
} from './statement-detail-dialog.component';
import {
  type OwnedTransaction,
  type OwnedTransactionPage,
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

function render(scope: Partial<StatementDetailScope> = {}): {
  fixture: ComponentFixture<StatementDetailDialogComponent>;
  root: HTMLElement;
  http: HttpTestingController;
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
  TestBed.configureTestingModule({
    imports: [StatementDetailDialogComponent, HttpClientTestingModule],
    providers: [
      provideZonelessChangeDetection(),
      { provide: MAT_DIALOG_DATA, useValue: data },
    ],
  });
  const fixture = TestBed.createComponent(StatementDetailDialogComponent);
  fixture.detectChanges();
  return {
    fixture,
    root: fixture.nativeElement as HTMLElement,
    http: TestBed.inject(HttpTestingController),
  };
}

describe('statement detail dialog (issue #25)', () => {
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
    expect(root.querySelector('[data-testid="sd-table"]')).not.toBeNull();
  });

  it('renders the rows with the signed subtotal and the sign note', () => {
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
    const rows = root.querySelectorAll('[data-testid="sd-table"] tbody tr');
    expect(rows).toHaveLength(2);
    // Date descending: the 01-20 row comes first.
    expect(rows[0].querySelector('td')?.textContent).toContain('2026-01-20');
    expect(root.querySelector('[data-testid="sd-subtotal"]')?.textContent).toContain('80,00');
    expect(root.querySelector('.sd-note')?.textContent).toContain('registro');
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
    const rows = root.querySelectorAll('[data-testid="sd-table"] tbody tr');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Senza categoria');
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
    const rows = root.querySelectorAll('[data-testid="sd-table"] tbody tr');
    expect(rows).toHaveLength(4);
    // Date desc, ties by id desc, the undated sentinel LAST.
    const dates = Array.from(rows).map((row) => row.querySelector('td')?.textContent);
    expect(dates[0]).toContain('2026-01-25');
    expect(dates[1]).toContain('2026-01-20');
    expect(dates[2]).toContain('2026-01-20');
    expect(dates[3]).toBe('—');
    expect(root.querySelector('[data-testid="sd-subtotal"]')?.textContent).toContain('105,00');
  });

  it('says so when a category hits the row limit', () => {
    const { root, fixture, http } = render();
    http
      .expectOne((r) => r.url === TX_URL)
      .flush(page([tx(1)], DETAIL_ROW_LIMIT + 1));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="sd-truncated"]')?.textContent).toContain('500');
  });

  it('shows the empty state and the error state honestly', () => {
    const { root, fixture, http } = render();
    http.expectOne((r) => r.url === TX_URL).flush(page([]));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="sd-empty"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="sd-table"]')).toBeNull();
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
});