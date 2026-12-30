import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, WritableSignal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { ActivatedRoute } from '@angular/router';

import {
  OwnedAccount,
  OwnedCategory,
  OwnedClassification,
  OwnedClassificationItem,
  OwnedPayee,
  OwnedTransaction,
  OwnedTransactionPage,
  TransactionSplit,
} from '../../core/models';
import { CONTEXT_MENU_ENABLED } from '../../core/platform';
import {
  DEFAULT_REGISTER_COLUMNS,
  PAGE_SIZE,
  RegisterColumn,
  isColumnOrder,
  reorderColumns,
  statusTone,
  TransactionsComponent,
} from './transactions.component';
import { SplitsDialogComponent, SplitsDialogData } from './splits-dialog.component';

// --- Fixtures ---------------------------------------------------------------

function account(
  overrides: Partial<OwnedAccount> & Pick<OwnedAccount, 'id' | 'name'>,
): OwnedAccount {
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

function tx(overrides: Partial<OwnedTransaction> & Pick<OwnedTransaction, 'id'>): OwnedTransaction {
  return {
    source_id: 1000 + overrides.id,
    account_id: 1,
    account_name: 'Test corrente',
    currency_iso: 'EUR',
    category_id: null,
    category_name: null,
    payee_id: null,
    payee_name: null,
    date: '2026-03-01',
    amount: -10,
    vat: null,
    memo: null,
    status: 'uncleared',
    transfer: null,
    classification_1_id: null,
    classification_2_id: null,
    ...overrides,
  };
}

function pageOf(transactions: OwnedTransaction[], total = transactions.length): OwnedTransactionPage {
  return { transactions, total, limit: PAGE_SIZE, offset: 0 };
}

function normalize(text: string | null): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

// --- statusTone (pure) -------------------------------------------------------

describe('statusTone', () => {
  it('maps each clearing status to its semantic tone', () => {
    expect(statusTone('uncleared')).toBe('neutral');
    expect(statusTone('cleared')).toBe('info');
    expect(statusTone('reconciled')).toBe('positive');
  });
});

// --- Column order (pure) -------------------------------------------------------

describe('reorderColumns / isColumnOrder', () => {
  it('moves a column from one position to another, leaving the rest stable', () => {
    expect(reorderColumns(DEFAULT_REGISTER_COLUMNS, 0, 3)).toEqual([
      'account',
      'category',
      'payee',
      'date',
      'amount',
      'status',
    ]);
    expect(reorderColumns(DEFAULT_REGISTER_COLUMNS, 4, 0)).toEqual([
      'amount',
      'date',
      'account',
      'category',
      'payee',
      'status',
    ]);
  });

  it('is a no-op for same-position or out-of-range indices', () => {
    expect(reorderColumns(DEFAULT_REGISTER_COLUMNS, 2, 2)).toEqual(DEFAULT_REGISTER_COLUMNS);
    expect(reorderColumns(DEFAULT_REGISTER_COLUMNS, -1, 3)).toEqual(DEFAULT_REGISTER_COLUMNS);
    expect(reorderColumns(DEFAULT_REGISTER_COLUMNS, 0, 99)).toEqual(DEFAULT_REGISTER_COLUMNS);
  });

  it('accepts only permutations of the canonical order', () => {
    expect(isColumnOrder([...DEFAULT_REGISTER_COLUMNS])).toBe(true);
    expect(isColumnOrder(reorderColumns(DEFAULT_REGISTER_COLUMNS, 4, 0))).toBe(true);
    expect(isColumnOrder(['date'])).toBe(false); // missing columns
    expect(isColumnOrder(['date', 'date', ...DEFAULT_REGISTER_COLUMNS.slice(2)])).toBe(false);
    expect(isColumnOrder(['bogus', ...DEFAULT_REGISTER_COLUMNS.slice(1)])).toBe(false);
    expect(isColumnOrder('date')).toBe(false);
  });
});

// --- Transactions page --------------------------------------------------------

describe('TransactionsComponent', () => {
  let http: HttpTestingController;

  const ACCOUNTS: OwnedAccount[] = [
    account({ id: 1, name: 'Test corrente' }),
    account({ id: 2, name: 'Test risparmi' }),
  ];
  const CATEGORIES: OwnedCategory[] = [
    { id: 10, name: 'Alimentari', source_id: 10, parent_id: null, level: 1, tax: false, group_id: null, transaction_count: 0 },
    { id: 12, name: 'Stipendio', source_id: 12, parent_id: null, level: 0, tax: false, group_id: null, transaction_count: 0 },
  ];
  const PAYEES: OwnedPayee[] = [
    { id: 100, name: 'Supermercati Test', source_id: 100, hidden: false, transaction_count: 0 },
  ];
  // Issue #30: dimension 1 owns slot 1, dimension 2 owns slot 2.
  const CLASSIFICATIONS: OwnedClassification[] = [
    { id: 1, source_id: 1, slot: 1, name: 'Spese', item_count: 2 },
    { id: 2, source_id: 2, slot: 2, name: 'Redditi', item_count: 1 },
  ];
  const CLASSIFICATION_ITEMS: OwnedClassificationItem[] = [
    { id: 10, source_id: 10, classification_id: 1, name: 'Alimentari', parent_id: null, level: 0, assignment_count: 1 },
    { id: 11, source_id: 11, classification_id: 1, name: 'Supermercato', parent_id: 10, level: 1, assignment_count: 0 },
    { id: 12, source_id: 12, classification_id: 2, name: 'Stipendio', parent_id: null, level: 0, assignment_count: 0 },
  ];

  const ROW_A = tx({
    id: 1,
    date: '2026-03-02',
    memo: 'SPESA Caffetteria',
    amount: -2.5,
    status: 'uncleared',
  });
  const ROW_B = tx({
    id: 2,
    date: '2026-03-01',
    account_id: 2,
    account_name: 'Test risparmi',
    category_id: 10,
    category_name: 'Alimentari',
    payee_id: 100,
    payee_name: 'Supermercati Test',
    amount: -50.25,
    status: 'cleared',
    transfer: { transaction_id: 1, account_name: 'Test corrente' },
  });

  // The accounts page deep-links here with `?account=<id>`, the
  // account-history report with `?from=`/`?to=`, the categories page's
  // activity link with `?category=<id>` (issue #29) and the dashboard's
  // record shortcut with `?new=1` (issue #13); the fake route exposes
  // whatever the current test sets before creating the component
  // (null = no query param, the default for every other test).
  let queryAccount: string | null = null;
  let queryFrom: string | null = null;
  let queryTo: string | null = null;
  let queryCategory: string | null = null;
  let queryNew: string | null = null;

  beforeEach(() => {
    localStorage.clear();
    queryAccount = null;
    queryFrom = null;
    queryTo = null;
    queryCategory = null;
    queryNew = null;
    TestBed.configureTestingModule({
      imports: [TransactionsComponent, HttpClientTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: {
                get: (key: string) =>
                  key === 'account'
                    ? queryAccount
                    : key === 'from'
                      ? queryFrom
                      : key === 'to'
                        ? queryTo
                        : key === 'category'
                          ? queryCategory
                          : key === 'new'
                            ? queryNew
                            : null,
              },
            },
          },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function flushDropdowns(): void {
    http.expectOne('/api/v1/owned/accounts').flush(ACCOUNTS);
    http.expectOne('/api/v1/owned/categories').flush(CATEGORIES);
    http.expectOne('/api/v1/owned/payees').flush(PAYEES);
    http.expectOne('/api/v1/owned/classifications').flush(CLASSIFICATIONS);
    http.expectOne('/api/v1/owned/classification-items').flush(CLASSIFICATION_ITEMS);
  }

  function renderFixture(rows: OwnedTransaction[] = [ROW_A, ROW_B], total?: number) {
    const fixture = TestBed.createComponent(TransactionsComponent);
    flushDropdowns();
    http
      .expectOne((request) => request.url === '/api/v1/owned/transactions')
      .flush(pageOf(rows, total));
    fixture.detectChanges();
    return fixture;
  }

  function render(rows: OwnedTransaction[] = [ROW_A, ROW_B], total?: number): HTMLElement {
    return renderFixture(rows, total).nativeElement as HTMLElement;
  }

  it('renders the register with resolved names, amounts and status badges', () => {
    const root = render();
    const rows = root.querySelectorAll('[data-testid="transaction-row"]');
    expect(rows.length).toBe(2);

    expect(normalize(rows[0].textContent)).toContain('Non registrata');
    expect(normalize(rows[0].textContent)).toContain('2,50');

    // Row B carries the transfer badge (counterpart resolved) and "cleared".
    expect(normalize(rows[1].textContent)).toContain('Trasferimento');
    expect(normalize(rows[1].textContent)).toContain('Registrata');
    expect(normalize(rows[1].textContent)).toContain('Supermercati Test');
  });

  it('renders the memo as a sub-line under its row — never as a column', () => {
    const root = render();
    const memoRows = root.querySelectorAll('[data-testid="memo-row"]');
    // ROW_A has the memo, ROW_B does not: exactly one sub-line, right
    // after ROW_A, starting under the second column.
    expect(memoRows.length).toBe(1);
    expect(normalize(memoRows[0].textContent)).toContain('SPESA Caffetteria');
    expect(memoRows[0].previousElementSibling?.getAttribute('data-testid')).toBe(
      'transaction-row',
    );
    // The sub-line starts under the second column: an empty gutter
    // occupies the first column's track, the memo spans the rest.
    const cells = memoRows[0].querySelectorAll('td');
    expect(cells.length).toBe(2);
    expect(normalize(cells[0].textContent)).toBe('');
    expect(cells[1].getAttribute('colspan')).toBe(String(DEFAULT_REGISTER_COLUMNS.length));
    // The memo is gone from the transaction row itself.
    const rows = root.querySelectorAll('[data-testid="transaction-row"]');
    expect(normalize(rows[0].textContent)).not.toContain('SPESA Caffetteria');
  });

  it('reorders the columns (and persists the order), then restores it', async () => {
    localStorage.clear();
    const fixture = renderFixture();
    let root = fixture.nativeElement as HTMLElement;

    const headers = () =>
      Array.from(root.querySelectorAll('thead th.draggable-col')).map((th) =>
        normalize(th.textContent),
      );
    expect(headers()).toEqual(['Data', 'Conto', 'Categoria', 'Contropartito', 'Importo', 'Stato']);

    const instance = fixture.componentInstance as unknown as {
      columnOrder: WritableSignal<RegisterColumn[]>;
      moveColumn: (event: { previousIndex: number; currentIndex: number }) => void;
      resetColumns: () => void;
      columnsCustomized: () => boolean;
    };

    // Drag "Data" onto the last position.
    instance.moveColumn({ previousIndex: 0, currentIndex: 5 });
    fixture.detectChanges();
    expect(headers()).toEqual(['Conto', 'Categoria', 'Contropartito', 'Importo', 'Stato', 'Data']);
    // The cells follow the headers (the first row's first cell is the account).
    const firstRow = root.querySelector('[data-testid="transaction-row"]')!;
    expect(normalize(firstRow.querySelector('td')?.textContent ?? null)).toContain('Test corrente');
    // The order is persisted (ADR-017 write-back) and the reset appears.
    await vi.waitFor(() =>
      expect(localStorage.getItem('transactions.columns')).toContain('["account"'),
    );
    expect(root.querySelector('[data-testid="columns-reset"]')).not.toBeNull();

    instance.resetColumns();
    fixture.detectChanges();
    expect(headers()).toEqual(['Data', 'Conto', 'Categoria', 'Contropartito', 'Importo', 'Stato']);
    expect(root.querySelector('[data-testid="columns-reset"]')).toBeNull();
  });

  it('re-queries the register when the account filter changes', () => {
    const fixture = renderFixture();
    const root = fixture.nativeElement as HTMLElement;

    const instance = fixture.componentInstance as unknown as {
      accountFilter: WritableSignal<number | null>;
      applyFilters: () => void;
    };
    instance.accountFilter.set(2);
    instance.applyFilters();
    fixture.detectChanges();

    const request = http.expectOne((candidate) => candidate.url === '/api/v1/owned/transactions');
    expect(request.request.params.get('account')).toBe('2');
    expect(request.request.params.get('limit')).toBe('50');
    expect(request.request.params.get('offset')).toBe('0');
    request.flush(pageOf([ROW_B], 1));
    fixture.detectChanges();

    expect(root.querySelectorAll('[data-testid="transaction-row"]').length).toBe(1);
  });

  it('filters the register by the two classification dimensions (issue #30)', () => {
    const fixture = renderFixture();

    const instance = fixture.componentInstance as unknown as {
      classification1Filter: WritableSignal<number | null>;
      classification2Filter: WritableSignal<number | null>;
      applyFilters: () => void;
    };
    // Alimentari sits in dimension 1 (slot 1), Stipendio in dimension 2.
    instance.classification1Filter.set(10);
    instance.classification2Filter.set(12);
    instance.applyFilters();
    fixture.detectChanges();

    const request = http.expectOne((candidate) => candidate.url === '/api/v1/owned/transactions');
    expect(request.request.params.get('classification_1')).toBe('10');
    expect(request.request.params.get('classification_2')).toBe('12');
    request.flush(pageOf([ROW_A], 1));
    fixture.detectChanges();
  });

  it('offers each dimension its own items in the toolbar selects', async () => {
    const root = render();

    // Dimension 1's select offers dimension 1's items only.
    (root.querySelector('[data-testid="filter-classification-1"]') as HTMLElement).click();
    await vi.waitFor(() => {
      const options = Array.from(document.querySelectorAll('.mat-mdc-option')).map((option) =>
        normalize(option.textContent),
      );
      expect(options).toContain('Tutti');
      expect(options).toContain('Alimentari');
      expect(options).toContain('Supermercato');
      expect(options).not.toContain('Stipendio'); // dimension 2's item
    });
  });

  it('seeds the account filter from the ?account= query param (accounts deep link)', () => {
    queryAccount = '2';
    const fixture = TestBed.createComponent(TransactionsComponent);
    flushDropdowns();

    // The first register query must already carry the seeded filter.
    const request = http.expectOne((candidate) => candidate.url === '/api/v1/owned/transactions');
    expect(request.request.params.get('account')).toBe('2');
    request.flush(pageOf([ROW_B], 1));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelectorAll('[data-testid="transaction-row"]').length).toBe(1);
    // A non-numeric param is ignored (no crash, plain first query).
  });

  it('ignores a non-numeric ?account= param', () => {
    queryAccount = 'not-a-number';
    const fixture = TestBed.createComponent(TransactionsComponent);
    flushDropdowns();
    const request = http.expectOne((candidate) => candidate.url === '/api/v1/owned/transactions');
    expect(request.request.params.get('account')).toBeNull();
    request.flush(pageOf([ROW_A, ROW_B]));
    fixture.detectChanges();
  });

  it('seeds the date range from the ?from=/?to= params (account history deep link)', () => {
    queryAccount = '2';
    queryFrom = '2026-01-01';
    queryTo = '2026-01-31';
    const fixture = TestBed.createComponent(TransactionsComponent);
    flushDropdowns();

    // The first register query must already carry the seeded window.
    const request = http.expectOne((candidate) => candidate.url === '/api/v1/owned/transactions');
    expect(request.request.params.get('account')).toBe('2');
    expect(request.request.params.get('from')).toBe('2026-01-01');
    expect(request.request.params.get('to')).toBe('2026-01-31');
    request.flush(pageOf([ROW_B], 1));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelectorAll('[data-testid="transaction-row"]').length).toBe(1);
  });

  it('seeds the category filter from the ?category= deep link (issue #29)', () => {
    queryCategory = '10';
    const fixture = TestBed.createComponent(TransactionsComponent);
    flushDropdowns();

    // The first register query must already carry the seeded filter —
    // and NOT the subtree expansion (the displayed count is direct-only,
    // so the default register matches it by construction).
    const request = http.expectOne((candidate) => candidate.url === '/api/v1/owned/transactions');
    expect(request.request.params.get('category')).toBe('10');
    expect(request.request.params.has('subtree')).toBe(false);
    request.flush(pageOf([ROW_A, ROW_B], 2));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    // A selected category offers the explicit descendants opt-in.
    expect(root.querySelector('[data-testid="filter-subtree"]')).not.toBeNull();
  });

  it('expands the category filter to its subtree on demand (issue #29)', () => {
    queryCategory = '10';
    const fixture = TestBed.createComponent(TransactionsComponent);
    flushDropdowns();
    http
      .expectOne((candidate) => candidate.url === '/api/v1/owned/transactions')
      .flush(pageOf([ROW_A, ROW_B], 2));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    // The checkbox lives inside the mat-checkbox host — click its input
    // (the dead zone between circle and label, the #13 family).
    const checkbox = root.querySelector<HTMLInputElement>(
      '[data-testid="filter-subtree"] input',
    )!;
    checkbox.click();
    fixture.detectChanges();

    const expanded = http.expectOne(
      (candidate) => candidate.url === '/api/v1/owned/transactions',
    );
    expect(expanded.request.params.get('category')).toBe('10');
    expect(expanded.request.params.get('subtree')).toBe('true');
    expanded.flush(pageOf([ROW_A, ROW_B], 2));
    fixture.detectChanges();

    // Unticking drops the param again (never `subtree=false` on the wire).
    checkbox.click();
    fixture.detectChanges();
    const direct = http.expectOne(
      (candidate) => candidate.url === '/api/v1/owned/transactions',
    );
    expect(direct.request.params.has('subtree')).toBe(false);
    direct.flush(pageOf([ROW_A, ROW_B], 2));
    fixture.detectChanges();
  });

  it('resets the subtree opt-in when the category changes (issue #29)', () => {
    queryCategory = '10';
    const fixture = TestBed.createComponent(TransactionsComponent);
    flushDropdowns();
    http
      .expectOne((candidate) => candidate.url === '/api/v1/owned/transactions')
      .flush(pageOf([ROW_A, ROW_B], 2));
    fixture.detectChanges();

    // Switch the category through the real select (selectionChange is
    // where the reset lives): open the panel, pick Stipendio (id 12).
    const root = fixture.nativeElement as HTMLElement;
    (root.querySelector('[data-testid="filter-category"]') as HTMLElement).click();
    fixture.detectChanges();
    const option = Array.from(document.querySelectorAll<HTMLElement>('.mat-mdc-option')).find(
      (candidate) => normalize(candidate.textContent) === 'Stipendio',
    )!;
    option.click();
    fixture.detectChanges();

    const request = http.expectOne((candidate) => candidate.url === '/api/v1/owned/transactions');
    expect(request.request.params.get('category')).toBe('12');
    // A previously ticked opt-in never leaks onto the new category.
    expect(request.request.params.has('subtree')).toBe(false);
    request.flush(pageOf([ROW_B], 1));
    fixture.detectChanges();
  });

  it('resets the subtree opt-in through the clear button (issue #29)', () => {
    queryCategory = '10';
    const fixture = TestBed.createComponent(TransactionsComponent);
    flushDropdowns();
    http
      .expectOne((candidate) => candidate.url === '/api/v1/owned/transactions')
      .flush(pageOf([ROW_A, ROW_B], 2));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLInputElement>('[data-testid="filter-subtree"] input')!.click();
    fixture.detectChanges();
    http
      .expectOne((candidate) => candidate.url === '/api/v1/owned/transactions')
      .flush(pageOf([ROW_A, ROW_B], 2));
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="filters-clear"]')!.click();
    fixture.detectChanges();

    const request = http.expectOne((candidate) => candidate.url === '/api/v1/owned/transactions');
    expect(request.request.params.has('category')).toBe(false);
    expect(request.request.params.has('subtree')).toBe(false);
    request.flush(pageOf([ROW_A, ROW_B], 2));
    fixture.detectChanges();

    // No category selected → the checkbox is gone entirely.
    expect(root.querySelector('[data-testid="filter-subtree"]')).toBeNull();
  });

  it('renders the no-results state for a category with zero transactions (issue #29)', () => {
    queryCategory = '12';
    const fixture = TestBed.createComponent(TransactionsComponent);
    flushDropdowns();
    const request = http.expectOne((candidate) => candidate.url === '/api/v1/owned/transactions');
    expect(request.request.params.get('category')).toBe('12');
    request.flush(pageOf([], 0));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(normalize(root.textContent)).toContain('Nessun movimento');
    expect(root.querySelectorAll('[data-testid="transaction-row"]').length).toBe(0);
  });

  it('auto-opens the entry dialog on ?new=1 (dashboard shortcut, issue #13)', async () => {
    queryNew = '1';
    const fixture = TestBed.createComponent(TransactionsComponent);
    flushDropdowns();
    http
      .expectOne((candidate) => candidate.url === '/api/v1/owned/transactions')
      .flush(pageOf([ROW_A], 1));
    fixture.detectChanges();

    // The dropdown forkJoin opened the standard entry form (its lists
    // are populated — the dialog IS the form the shortcut promises).
    await vi.waitFor(() => {
      const title = document.querySelector('[data-testid="transaction-dialog-title"]');
      expect(title).toBeTruthy();
      expect(normalize(title!.textContent)).toBe('Nuovo movimento');
      expect(document.querySelector('[data-testid="dialog-save"]')).toBeTruthy();
    });
  });

  it('applies the memo search on Enter', () => {
    const fixture = renderFixture();
    const root = fixture.nativeElement as HTMLElement;

    const input = root.querySelector<HTMLInputElement>('[data-testid="filter-memo"]')!;
    input.value = 'caff';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }));
    fixture.detectChanges();

    const request = http.expectOne((candidate) => candidate.url === '/api/v1/owned/transactions');
    expect(request.request.params.get('q')).toBe('caff');
    request.flush(pageOf([ROW_A], 1));
    fixture.detectChanges();
  });

  it('resets every filter through the clear button', () => {
    const fixture = renderFixture();
    const root = fixture.nativeElement as HTMLElement;

    const instance = fixture.componentInstance as unknown as {
      accountFilter: WritableSignal<number | null>;
      memoQuery: WritableSignal<string>;
      applyFilters: () => void;
    };
    instance.accountFilter.set(2);
    instance.memoQuery.set('caff');
    instance.applyFilters();
    http
      .expectOne((candidate) => candidate.url === '/api/v1/owned/transactions')
      .flush(pageOf([ROW_B], 1));
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="filters-clear"]')!.click();
    fixture.detectChanges();

    const request = http.expectOne((candidate) => candidate.url === '/api/v1/owned/transactions');
    expect(request.request.params.has('account')).toBe(false);
    expect(request.request.params.has('q')).toBe(false);
    request.flush(pageOf([ROW_A, ROW_B]));
    fixture.detectChanges();

    // The memo search field stays visible like the other filters.
    const memo = root.querySelector<HTMLInputElement>('[data-testid="filter-memo"]')!;
    expect(memo).not.toBeNull();
    expect(memo.value).toBe('');
  });

  it('changes the status through the row menu and the confirmation dialog', async () => {
    const fixture = renderFixture([ROW_A]);
    const root = fixture.nativeElement as HTMLElement;

    root.querySelector<HTMLButtonElement>('[data-testid="tx-actions"]')!.click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="tx-status-cleared"]')).toBeTruthy();
    });

    // The row's current status is disabled in the menu.
    const current = document.querySelector('[data-testid="tx-status-uncleared"]')!;
    expect(current.hasAttribute('disabled')).toBe(true);

    (document.querySelector('[data-testid="tx-status-cleared"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeTruthy();
    });
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    expect(normalize(dialog.textContent)).toContain('Cambiare lo stato?');
    expect(normalize(dialog.textContent)).toContain('Registrata');

    (dialog.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      const request = http.expectOne(
        (candidate) =>
          candidate.method === 'PATCH' &&
          candidate.url === '/api/v1/owned/transactions/1/status',
      );
      expect(request.request.body).toEqual({ status: 'cleared' });
      request.flush(tx({ id: 1, status: 'cleared' }));
    });
    // The page reloads the register after the change.
    http
      .expectOne((candidate) => candidate.url === '/api/v1/owned/transactions')
      .flush(pageOf([tx({ id: 1, status: 'cleared' })]));
    fixture.detectChanges();

    expect(normalize(root.textContent)).toContain('Registrata');
  });

  it('leaves the status untouched when the confirmation is cancelled', async () => {
    const fixture = renderFixture([ROW_A]);
    const root = fixture.nativeElement as HTMLElement;

    root.querySelector<HTMLButtonElement>('[data-testid="tx-actions"]')!.click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="tx-status-reconciled"]')).toBeTruthy();
    });
    (document.querySelector('[data-testid="tx-status-reconciled"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeTruthy();
    });
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    (dialog.querySelector('[data-testid="confirm-cancel"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    });

    // No PATCH was made — afterEach `http.verify()` would catch one.
    expect(normalize(root.textContent)).toContain('Non registrata');
  });

  it('opens the manual-entry dialog from the header button (issue #1)', async () => {
    const fixture = renderFixture([ROW_A]);
    const root = fixture.nativeElement as HTMLElement;

    const button = root.querySelector<HTMLButtonElement>('[data-testid="transactions-new"]')!;
    expect(button).toBeTruthy();
    button.click();
    fixture.detectChanges();

    await vi.waitFor(() => {
      const title = document.querySelector('[data-testid="transaction-dialog-title"]');
      expect(title).toBeTruthy();
      expect(normalize(title!.textContent)).toBe('Nuovo movimento');
    });
    // Cancel closes it without any request.
    (document.querySelector('[data-testid="dialog-cancel"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="transaction-dialog-title"]')).toBeNull();
    });
  });

  it('edits a row through the menu, pre-filled (issue #1)', async () => {
    const fixture = renderFixture([ROW_A]);
    const root = fixture.nativeElement as HTMLElement;

    root.querySelector<HTMLButtonElement>('[data-testid="tx-actions"]')!.click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="tx-edit"]')).toBeTruthy();
    });
    (document.querySelector('[data-testid="tx-edit"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    await vi.waitFor(() => {
      const title = document.querySelector('[data-testid="transaction-dialog-title"]');
      expect(title).toBeTruthy();
      expect(normalize(title!.textContent)).toBe('Modifica movimento');
    });
    // The row's fields pre-fill the form (locale comma in the amount).
    const amount = document.querySelector<HTMLInputElement>('[data-testid="dialog-amount"]')!;
    expect(amount.value).toBe('-2,5');
    const date = document.querySelector<HTMLInputElement>('[data-testid="dialog-date"]')!;
    expect(date.value).toBe('2026-03-02');
  });

  it('pages through the register with the prev/next controls', () => {
    const rows = Array.from({ length: PAGE_SIZE }, (_, index) => tx({ id: index + 1 }));
    const fixture = renderFixture(rows, PAGE_SIZE + 1);
    const root = fixture.nativeElement as HTMLElement;

    // Re-query after every load: the pager block re-renders with the page.
    const pager = () => normalize(root.querySelector('[data-testid="transactions-pager"]')!.textContent);
    const prev = () => root.querySelector<HTMLButtonElement>('[data-testid="page-prev"]')!;
    const next = () => root.querySelector<HTMLButtonElement>('[data-testid="page-next"]')!;
    expect(pager()).toContain('Pagina 1 di 2');
    expect(pager()).toContain(`${PAGE_SIZE + 1} movimenti`);
    expect(prev().disabled).toBe(true);
    expect(next().disabled).toBe(false);

    next().click();
    fixture.detectChanges();
    const second = http.expectOne((candidate) => candidate.url === '/api/v1/owned/transactions');
    expect(second.request.params.get('offset')).toBe('50');
    second.flush(pageOf([tx({ id: PAGE_SIZE + 1 })], PAGE_SIZE + 1));
    fixture.detectChanges();

    expect(pager()).toContain('Pagina 2 di 2');
    expect(next().disabled).toBe(true);
    expect(prev().disabled).toBe(false);
  });

  it('distinguishes the empty register from the no-results state', () => {
    const fixture = renderFixture([]);
    const root = fixture.nativeElement as HTMLElement;
    expect(normalize(root.querySelector('[data-testid="xm-empty-state"]')!.textContent)).toContain(
      'Nessun movimento',
    );

    // With a filter active the empty page is a no-results state.
    const instance = fixture.componentInstance as unknown as {
      statusFilter: WritableSignal<string | null>;
      applyFilters: () => void;
    };
    instance.statusFilter.set('cleared');
    instance.applyFilters();
    fixture.detectChanges();
    http
      .expectOne((candidate) => candidate.url === '/api/v1/owned/transactions')
      .flush(pageOf([], 0));
    fixture.detectChanges();

    expect(normalize(root.querySelector('[data-testid="xm-empty-state"]')!.textContent)).toContain(
      'corrisponde ai filtri',
    );
  });

  it('shows the error card when the register query fails', () => {
    const fixture = TestBed.createComponent(TransactionsComponent);
    flushDropdowns();
    http
      .expectOne((request) => request.url === '/api/v1/owned/transactions')
      .flush('boom', { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="transactions-error"]')).toBeTruthy();
  });

  it('opens the splits dialog from the row menu', async () => {
    const fixture = renderFixture([ROW_A]);
    const root = fixture.nativeElement as HTMLElement;

    root.querySelector<HTMLButtonElement>('[data-testid="tx-actions"]')!.click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="tx-splits"]')).toBeTruthy();
    });
    (document.querySelector('[data-testid="tx-splits"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    await vi.waitFor(() => {
      expect(document.querySelector('app-splits-dialog')).toBeTruthy();
    });
    http
      .expectOne((request) => request.url === '/api/v1/owned/transactions/1/splits')
      .flush([]);
    fixture.detectChanges();

    const dialog = document.querySelector('app-splits-dialog')!;
    expect(normalize(dialog.textContent)).toContain('Ripartizioni');
    expect(normalize(dialog.querySelector('[data-testid="splits-empty"]')!.textContent)).toContain(
      'Nessuna ripartizione',
    );
  });
});

// --- Splits dialog ------------------------------------------------------------

describe('SplitsDialogComponent', () => {
  let http: HttpTestingController;

  const TRANSACTION = tx({
    id: 7,
    date: '2026-03-01',
    account_name: 'Test corrente',
    amount: -50.25,
  });
  const SPLITS: TransactionSplit[] = [
    {
      id: 1,
      transaction_id: 7,
      category_id: 10,
      category_name: 'Alimentari',
      amount: -25.125,
      memo: 'Prima parte',
    },
    { id: 2, transaction_id: 7, category_id: null, category_name: null, amount: -25.125, memo: null },
  ];

  function setup(closeSpy = vi.fn()) {
    TestBed.configureTestingModule({
      imports: [SplitsDialogComponent, HttpClientTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: MAT_DIALOG_DATA,
          useValue: { transaction: TRANSACTION, categories: CATEGORIES_FOR_DIALOG } satisfies SplitsDialogData,
        },
        { provide: MatDialogRef, useValue: { close: closeSpy } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(SplitsDialogComponent);
    http
      .expectOne((request) => request.url === '/api/v1/owned/transactions/7/splits')
      .flush(SPLITS);
    fixture.detectChanges();
    return { fixture, closeSpy };
  }

  afterEach(() => http.verify());

  const CATEGORIES_FOR_DIALOG: OwnedCategory[] = [
    { id: 10, name: 'Alimentari', source_id: 10, parent_id: null, level: 1, tax: false, group_id: null, transaction_count: 0 },
  ];

  it('lists the splits with names, memos and the split total', () => {
    const { fixture } = setup();
    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelectorAll('[data-testid="split-row"]').length).toBe(2);
    expect(normalize(root.textContent)).toContain('Alimentari');
    expect(normalize(root.textContent)).toContain('Prima parte');
    expect(normalize(root.querySelector('[data-testid="split-total"]')!.textContent)).toContain(
      'Totale ripartito',
    );
    expect(normalize(root.textContent)).toContain('50,25');
  });

  it('adds a split with a comma-decimal amount and reloads the list', async () => {
    const { fixture } = setup();
    const root = fixture.nativeElement as HTMLElement;

    const amount = root.querySelector<HTMLInputElement>('[data-testid="splits-add-amount"]')!;
    amount.value = '25,5';
    amount.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="splits-add"]')!.click();
    fixture.detectChanges();

    const added: TransactionSplit = {
      id: 3,
      transaction_id: 7,
      category_id: null,
      category_name: null,
      amount: 25.5,
      memo: null,
    };
    const post = http.expectOne((request) => request.method === 'POST');
    expect(post.request.body).toEqual({ category_id: null, amount: 25.5, memo: null });
    post.flush(added);

    http
      .expectOne((request) => request.url === '/api/v1/owned/transactions/7/splits')
      .flush([...SPLITS, added]);
    fixture.detectChanges();

    expect(root.querySelectorAll('[data-testid="split-row"]').length).toBe(3);
  });

  it('rejects a non-numeric amount and shows the field error', () => {
    const { fixture } = setup();
    const root = fixture.nativeElement as HTMLElement;

    const amount = root.querySelector<HTMLInputElement>('[data-testid="splits-add-amount"]')!;
    amount.value = 'abc';
    amount.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="splits-add"]')!.click();
    fixture.detectChanges();

    expect(normalize(root.querySelector('mat-error')?.textContent ?? '')).toContain(
      'deve essere un numero',
    );
    // No POST was made — afterEach `http.verify()` would catch one.
  });

  it('removes a split through the confirmation dialog', async () => {
    const { fixture } = setup();
    const root = fixture.nativeElement as HTMLElement;

    root.querySelector<HTMLButtonElement>('[data-testid="split-remove"]')!.click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeTruthy();
    });
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    expect(normalize(dialog.textContent)).toContain('Rimuovere la ripartizione?');

    (dialog.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne(
          (request) => request.method === 'DELETE' && request.url === '/api/v1/owned/splits/1',
        )
        .flush(null);
    });
    http
      .expectOne((request) => request.url === '/api/v1/owned/transactions/7/splits')
      .flush([SPLITS[1]]);
    fixture.detectChanges();

    expect(root.querySelectorAll('[data-testid="split-row"]').length).toBe(1);
  });

  it('closes through the dialog action button', () => {
    const { fixture, closeSpy } = setup();
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('[data-testid="splits-close"]')!.click();
    expect(closeSpy).toHaveBeenCalled();
  });
});

// --- Issue #39 (D14): the row context menu ----------------------------------

describe('TransactionsComponent — row context menu (issue #39)', () => {
  let http: HttpTestingController;

  const ACCOUNTS: OwnedAccount[] = [
    account({ id: 1, name: 'Test corrente' }),
    account({ id: 2, name: 'Test risparmi' }),
  ];
  const CATEGORIES: OwnedCategory[] = [
    { id: 10, name: 'Alimentari', source_id: 10, parent_id: null, level: 1, tax: false, group_id: null, transaction_count: 0 },
    { id: 12, name: 'Stipendio', source_id: 12, parent_id: null, level: 0, tax: false, group_id: null, transaction_count: 0 },
  ];
  const PAYEES: OwnedPayee[] = [
    { id: 100, name: 'Supermercati Test', source_id: 100, hidden: false, transaction_count: 0 },
  ];
  // ROW_A carries a memo: the memo sub-line renders under it.
  const ROW_A = tx({
    id: 1,
    date: '2026-03-02',
    memo: 'SPESA Caffetteria',
    amount: -2.5,
    status: 'uncleared',
  });

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [TransactionsComponent, HttpClientTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { queryParamMap: { get: () => null } },
          },
        },
        { provide: CONTEXT_MENU_ENABLED, useValue: true },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function renderFixture(rows: OwnedTransaction[] = [ROW_A]) {
    const fixture = TestBed.createComponent(TransactionsComponent);
    http.expectOne('/api/v1/owned/accounts').flush(ACCOUNTS);
    http.expectOne('/api/v1/owned/categories').flush(CATEGORIES);
    http.expectOne('/api/v1/owned/payees').flush(PAYEES);
    http.expectOne('/api/v1/owned/classifications').flush([]);
    http.expectOne('/api/v1/owned/classification-items').flush([]);
    http
      .expectOne((request) => request.url === '/api/v1/owned/transactions')
      .flush(pageOf(rows));
    fixture.detectChanges();
    return fixture;
  }

  function render(rows: OwnedTransaction[] = [ROW_A]): HTMLElement {
    return renderFixture(rows).nativeElement as HTMLElement;
  }

  function rightClick(row: HTMLElement, x = 8, y = 16): void {
    row.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }),
    );
  }

  it('right-click opens the row menu — the same items as the icon button', async () => {
    const root = render();
    rightClick(root.querySelector('[data-testid="transaction-row"]') as HTMLElement);

    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="tx-status-cleared"]')).toBeTruthy();
      expect(document.querySelector('[data-testid="tx-edit"]')).toBeTruthy();
      expect(document.querySelector('[data-testid="tx-recurring"]')).toBeTruthy();
      expect(document.querySelector('[data-testid="tx-splits"]')).toBeTruthy();
    });
    // The row's current status stays disabled in the menu (row semantics).
    expect(
      document.querySelector('[data-testid="tx-status-uncleared"]')!.hasAttribute('disabled'),
    ).toBe(true);
    // The anchor moved to the pointer: the menu opens under it.
    const span = root.querySelector('.ctx-anchor') as HTMLElement;
    expect(span.style.left).toBe('8px');
    expect(span.style.top).toBe('16px');
  });

  it('the memo sub-line right-click opens the very same row menu', async () => {
    const root = render();
    const memoRow = root.querySelector('[data-testid="memo-row"]') as HTMLElement;
    expect(memoRow).toBeTruthy(); // ROW_A carries a memo
    rightClick(memoRow);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="tx-edit"]')).toBeTruthy(),
    );
  });

  it('a status change through the context menu runs the D11 confirm flow', async () => {
    const fixture = renderFixture([ROW_A]);
    const root = fixture.nativeElement as HTMLElement;

    rightClick(root.querySelector('[data-testid="transaction-row"]') as HTMLElement);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="tx-status-cleared"]')).toBeTruthy(),
    );
    (document.querySelector('[data-testid="tx-status-cleared"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeTruthy();
    });
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    expect(normalize(dialog.textContent)).toContain('Cambiare lo stato?');

    (dialog.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      const request = http.expectOne(
        (candidate) =>
          candidate.method === 'PATCH' &&
          candidate.url === '/api/v1/owned/transactions/1/status',
      );
      expect(request.request.body).toEqual({ status: 'cleared' });
      request.flush(tx({ id: 1, status: 'cleared' }));
    });
    // The page reloads the register after the change.
    http
      .expectOne((candidate) => candidate.url === '/api/v1/owned/transactions')
      .flush(pageOf([tx({ id: 1, status: 'cleared' })]));
    fixture.detectChanges();

    expect(normalize(root.textContent)).toContain('Registrata');
  });

  it('opening and dismissing the menu changes nothing on the ledger', async () => {
    const root = render();
    expect(http.match(() => true).length).toBe(0);

    rightClick(root.querySelector('[data-testid="transaction-row"]') as HTMLElement);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="tx-edit"]')).toBeTruthy(),
    );
    // Opening the menu is HTTP-free.
    expect(http.match(() => true).length).toBe(0);

    const panel = document.querySelector('.mat-mdc-menu-panel') as HTMLElement;
    // Material's menu switches on `keyCode` (ESCAPE = 27), not `key`:
    // a constructor-built KeyboardEvent leaves keyCode at 0 otherwise.
    panel.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }),
    );
    await vi.waitFor(() =>
      expect(document.querySelector('.mat-mdc-menu-panel')).toBeNull(),
    );
    expect(http.match(() => true).length).toBe(0);
  });
});