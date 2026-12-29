import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';

import { OwnedCategory, OwnedPayee, SicMapping } from '../../core/models';
import {
  CategoryDialogComponent,
  CategoryDialogData,
  collectDescendantIds,
} from './category-dialog.component';
import {
  CategoriesComponent,
  buildCategoryTree,
  expandableIds,
  flattenCategoryTree,
} from './categories.component';
import { PayeeDialogComponent, PayeeDialogData } from './payee-dialog.component';

// --- Fixtures ---------------------------------------------------------------

function category(
  overrides: Partial<OwnedCategory> & Pick<OwnedCategory, 'id' | 'name'>,
): OwnedCategory {
  return {
    source_id: overrides.id * 10,
    parent_id: null,
    level: 0,
    tax: false,
    transaction_count: 0,
    ...overrides,
  };
}

function payee(overrides: Partial<OwnedPayee> & Pick<OwnedPayee, 'id' | 'name'>): OwnedPayee {
  return { source_id: overrides.id * 100, hidden: false, transaction_count: 0, ...overrides };
}

const CATEGORIES: OwnedCategory[] = [
  category({ id: 1, name: 'Alimentari', source_id: 10, transaction_count: 2 }),
  category({ id: 2, name: 'Supermercato', source_id: 11, parent_id: 1, level: 1, transaction_count: 1 }),
  category({ id: 3, name: 'Stipendio', source_id: 12, tax: true, transaction_count: 2 }),
  category({ id: 4, name: 'Libera', source_id: null }),
];

const PAYEES: OwnedPayee[] = [
  payee({ id: 1, name: 'Supermercati Test', source_id: 100, transaction_count: 2 }),
  payee({ id: 2, name: 'Datore Test', source_id: 101, hidden: true, transaction_count: 2 }),
];

const SIC_MAPPINGS: SicMapping[] = [
  { sic: 5411, category_id: 1, category_name: 'Alimentari' },
  { sic: 5812, category_id: 2, category_name: 'Supermercato' },
  { sic: 6012, category_id: 3, category_name: 'Stipendio' },
];

// --- Pure tree helpers ---------------------------------------------------------

describe('buildCategoryTree / flattenCategoryTree', () => {
  it('nests children under their parent and keeps root order', () => {
    const tree = buildCategoryTree(CATEGORIES);
    expect(tree.map((n) => n.category.name)).toEqual(['Alimentari', 'Stipendio', 'Libera']);
    expect(tree[0].children.map((n) => n.category.name)).toEqual(['Supermercato']);
    expect(tree[1].children).toEqual([]);
  });

  it('promotes a row whose parent is outside the list to a root', () => {
    const tree = buildCategoryTree([category({ id: 9, name: 'Orfana', parent_id: 999 })]);
    expect(tree.map((n) => n.category.id)).toEqual([9]);
  });

  it('shows children only while the parent is expanded, with the depth', () => {
    const tree = buildCategoryTree(CATEGORIES);

    const collapsed = flattenCategoryTree(tree, new Set());
    expect(collapsed.map((r) => r.category.name)).toEqual(['Alimentari', 'Stipendio', 'Libera']);
    expect(collapsed[0].childCount).toBe(1);

    const expanded = flattenCategoryTree(tree, new Set([1]));
    expect(expanded.map((r) => [r.category.name, r.depth])).toEqual([
      ['Alimentari', 0],
      ['Supermercato', 1],
      ['Stipendio', 0],
      ['Libera', 0],
    ]);
  });

  it('collects exactly the ids that have children', () => {
    expect(expandableIds(buildCategoryTree(CATEGORIES))).toEqual([1]);
  });
});

describe('collectDescendantIds', () => {
  it('walks the subtree only', () => {
    expect(collectDescendantIds(CATEGORIES, 1).sort()).toEqual([2]);
    expect(collectDescendantIds(CATEGORIES, 3)).toEqual([]);
  });
});

// --- Categories page -------------------------------------------------------------

describe('CategoriesComponent', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [CategoriesComponent, HttpClientTestingModule],
      providers: [provideZonelessChangeDetection()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function flushAll(): void {
    http.expectOne('/api/v1/owned/categories').flush(CATEGORIES);
    http.expectOne('/api/v1/owned/payees').flush(PAYEES);
    http.expectOne('/api/v1/owned/sic-mappings').flush(SIC_MAPPINGS);
  }

  /** Creates the page, flushes the three GETs and returns fixture + root. */
  function render() {
    const fixture = TestBed.createComponent(CategoriesComponent);
    flushAll();
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  /** The category table's rows only (payee/SIC tables reuse the class). */
  function categoryRows(root: HTMLElement): NodeListOf<Element> {
    return root
      .querySelector('[data-testid="category-table"]')!
      .querySelectorAll('[data-testid="category-row"]');
  }

  it('renders the tree collapsed: roots visible, children hidden', () => {
    const { root } = render();
    expect(categoryRows(root).length).toBe(3);
    const table = root.querySelector('[data-testid="category-table"]')!;
    expect(table.textContent).toContain('Alimentari');
    // The child sits in the SIC table as a category *name*, so scope
    // the assertion to the category table itself.
    expect(table.textContent).not.toContain('Supermercato');
    // The provenance badge is reserved for imports: imported rows
    // carry it (the tax badge stays FIRST on Stipendio), and the
    // XMoney-created row carries none.
    const alimentari = Array.from(categoryRows(root)).find((row) =>
      row.textContent?.includes('Alimentari'),
    );
    expect(alimentari?.querySelector('[data-testid="xm-badge"]')?.textContent).toContain(
      'Importato da Money',
    );
    const libera = Array.from(categoryRows(root)).find((row) =>
      row.textContent?.includes('Libera'),
    );
    expect(libera?.querySelector('[data-testid="xm-badge"]')).toBeNull();
    const stipendio = Array.from(categoryRows(root)).find((row) =>
      row.textContent?.includes('Stipendio'),
    );
    expect(stipendio?.querySelector('[data-testid="xm-badge"]')?.textContent).toContain(
      'Fiscale',
    );
  });

  it('expands a parent on toggle and collapses again', () => {
    const { fixture, root } = render();
    const table = root.querySelector('[data-testid="category-table"]')!;

    table.querySelector<HTMLButtonElement>('[data-testid="category-toggle"]')!.click();
    fixture.detectChanges();
    const rows = table.querySelectorAll('[data-testid="category-row"]');
    expect(rows.length).toBe(4);
    expect(rows[1].textContent).toContain('Supermercato');
    // The child row is indented one level deeper than its parent.
    const childIndent = rows[1].querySelector<HTMLElement>('.name-cell__indent');
    expect(childIndent!.style.width).toBe('24px');

    table.querySelector<HTMLButtonElement>('[data-testid="category-toggle"]')!.click();
    fixture.detectChanges();
    expect(table.querySelectorAll('[data-testid="category-row"]').length).toBe(3);
  });

  it('expand-all / collapse-all drive the whole tree', () => {
    const { fixture, root } = render();

    root.querySelector<HTMLButtonElement>('[data-testid="expand-all"]')!.click();
    fixture.detectChanges();
    expect(categoryRows(root).length).toBe(4);

    root.querySelector<HTMLButtonElement>('[data-testid="collapse-all"]')!.click();
    fixture.detectChanges();
    expect(categoryRows(root).length).toBe(3);
  });

  it('search switches the tree to a flat filtered list', () => {
    const { fixture, root } = render();
    const input = root.querySelector<HTMLInputElement>('[data-testid="categories-search"]');
    input!.value = 'super';
    input!.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const rows = categoryRows(root);
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('Supermercato');
    // While searching, the expand/collapse buttons are hidden.
    expect(root.querySelector('[data-testid="expand-all"]')).toBeNull();
  });

  it('hides hidden payees until the persisted toggle is set (ADR-017)', () => {
    const first = TestBed.createComponent(CategoriesComponent);
    flushAll();
    first.detectChanges();
    let root = first.nativeElement as HTMLElement;

    const payeeRows = root
      .querySelector('[data-testid="payee-table"]')!
      .querySelectorAll('[data-testid="payee-row"]');
    expect(payeeRows.length).toBe(1);
    expect(payeeRows[0].textContent).toContain('Supermercati Test');
    expect(root.textContent).not.toContain('Datore Test');

    root.querySelector<HTMLInputElement>('[data-testid="show-hidden-payees"] input')!.click();
    first.detectChanges();
    expect(localStorage.getItem('categories.showHiddenPayees')).toBe('true');

    // A re-created page (reload) comes back with the toggle applied.
    const second = TestBed.createComponent(CategoriesComponent);
    flushAll();
    second.detectChanges();
    root = second.nativeElement as HTMLElement;
    const again = root
      .querySelector('[data-testid="payee-table"]')!
      .querySelectorAll('[data-testid="payee-row"]');
    expect(again.length).toBe(2);
    expect(again[1].textContent).toContain('Datore Test');
    expect(again[1].querySelector('[data-testid="xm-badge"]')?.textContent).toContain('Nascosta');
    expect(root.querySelector<HTMLInputElement>('[data-testid="show-hidden-payees"] input')!.checked).toBe(
      true,
    );
  });

  it('renders the SIC table read-only', () => {
    const { root } = render();
    const sicRows = root
      .querySelector('[data-testid="sic-table"]')!
      .querySelectorAll('[data-testid="sic-row"]');
    expect(sicRows.length).toBe(3);
    expect(sicRows[0].textContent).toContain('5411');
    expect(sicRows[0].textContent).toContain('Alimentari');
    expect(sicRows[0].querySelector('button')).toBeNull();
  });

  it('confirms before deleting: accept deletes and reloads', async () => {
    const { fixture, root } = render();
    const row = Array.from(categoryRows(root)).find((candidate) =>
      candidate.textContent?.includes('Alimentari'),
    )!;

    row.querySelector<HTMLButtonElement>('[data-testid="category-delete"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain('Alimentari');

    (dialog!.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http.expectOne('/api/v1/owned/categories/1').flush(null, {
        status: 204,
        statusText: 'No Content',
      });
    });
    flushAll();
    // The dialog's exit animation keeps it in the DOM (happy-dom trap).
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    });
  });

  it('surfaces the in-use conflict (409) with its own message', async () => {
    const { fixture, root } = render();
    const row = Array.from(categoryRows(root)).find((candidate) =>
      candidate.textContent?.includes('Alimentari'),
    )!;

    row.querySelector<HTMLButtonElement>('[data-testid="category-delete"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    (dialog.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne('/api/v1/owned/categories/1')
        .flush(null, { status: 409, statusText: 'Conflict' });
    });
    // The 409 path only notifies — no reload, so nothing else to flush.
    const snackbar = document.querySelector('mat-snack-bar-container');
    expect(snackbar?.textContent).toContain('ancora in uso');
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    });
  });

  it('shows the empty states when the owned database has no rows', () => {
    const fixture = TestBed.createComponent(CategoriesComponent);
    http.expectOne('/api/v1/owned/categories').flush([]);
    http.expectOne('/api/v1/owned/payees').flush([]);
    http.expectOne('/api/v1/owned/sic-mappings').flush([]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const empties = root.querySelectorAll('[data-testid="xm-empty-state"]');
    expect(empties.length).toBe(3);
    expect(empties[0].textContent).toContain('Nessuna categoria');
    expect(empties[1].textContent).toContain('Nessuna controparte');
  });

  it('shows the error card with retry when the API fails', () => {
    const fixture = TestBed.createComponent(CategoriesComponent);
    // Grab all three handles before flushing: forkJoin can cancel a sibling.
    const categoriesReq = http.expectOne('/api/v1/owned/categories');
    const payeesReq = http.expectOne('/api/v1/owned/payees');
    const sicReq = http.expectOne('/api/v1/owned/sic-mappings');
    categoriesReq.flush([]);
    // forkJoin cancels the pending siblings when one errors: the SIC
    // request must be flushed BEFORE the failing one.
    sicReq.flush([]);
    payeesReq.flush('boom', { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="categories-error"]')).toBeTruthy();
  });
});

// --- Category dialog --------------------------------------------------------------

describe('CategoryDialogComponent', () => {
  function setup(data: CategoryDialogData, closeSpy = vi.fn()) {
    TestBed.configureTestingModule({
      imports: [CategoryDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close: closeSpy } },
      ],
    });
    const fixture = TestBed.createComponent(CategoryDialogComponent);
    fixture.detectChanges();
    return { fixture, closeSpy };
  }

  it('creates with a trimmed name, no parent and the tax flag', () => {
    const { fixture, closeSpy } = setup({ category: null, categories: CATEGORIES });
    const root = fixture.nativeElement as HTMLElement;
    const name = root.querySelector<HTMLInputElement>('[data-testid="dialog-name"]');
    name!.value = '  Nuova categoria  ';
    name!.dispatchEvent(new Event('input'));
    root.querySelector<HTMLInputElement>('[data-testid="dialog-tax"] input')!.click();
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();

    expect(closeSpy).toHaveBeenCalledWith({
      input: { name: 'Nuova categoria', parent_id: null, tax: true },
    });
  });

  it('refuses an empty name and shows the error', () => {
    const { fixture, closeSpy } = setup({ category: null, categories: CATEGORIES });
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    fixture.detectChanges();
    expect(closeSpy).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="dialog-name-error"]')).toBeTruthy();
  });

  it('excludes the edited category and its subtree from the parent picker', () => {
    const { fixture } = setup({ category: CATEGORIES[0], categories: CATEGORIES });
    const instance = fixture.componentInstance as unknown as {
      parentOptions: () => OwnedCategory[];
      indentFor: (c: OwnedCategory) => string;
    };
    const ids = instance.parentOptions().map((c) => c.id);
    expect(ids).toEqual([3, 4]);
    // The picker indents by level (typed method, no template concat).
    expect(instance.indentFor(category({ id: 5, name: 'X', level: 2 }))).toContain('·');
  });
});

// --- Payee dialog -----------------------------------------------------------------

describe('PayeeDialogComponent', () => {
  function setup(data: PayeeDialogData, closeSpy = vi.fn()) {
    TestBed.configureTestingModule({
      imports: [PayeeDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close: closeSpy } },
      ],
    });
    const fixture = TestBed.createComponent(PayeeDialogComponent);
    fixture.detectChanges();
    return { fixture, closeSpy };
  }

  it('creates with a trimmed name and the hidden flag', () => {
    const { fixture, closeSpy } = setup({ payee: null });
    const root = fixture.nativeElement as HTMLElement;
    const name = root.querySelector<HTMLInputElement>('[data-testid="dialog-name"]');
    name!.value = '  Nuova controparte  ';
    name!.dispatchEvent(new Event('input'));
    root.querySelector<HTMLInputElement>('[data-testid="dialog-hidden"] input')!.click();
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();

    expect(closeSpy).toHaveBeenCalledWith({
      input: { name: 'Nuova controparte', hidden: true },
    });
  });

  it('seeds the edit form from the stored payee', () => {
    const { fixture } = setup({ payee: PAYEES[1] });
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector<HTMLInputElement>('[data-testid="dialog-name"]')!.value).toBe(
      'Datore Test',
    );
    expect(
      root.querySelector<HTMLInputElement>('[data-testid="dialog-hidden"] input')!.checked,
    ).toBe(true);
  });
});