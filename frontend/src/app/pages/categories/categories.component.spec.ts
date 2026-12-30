import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, WritableSignal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';

import { FormControl } from '@angular/forms';
import {
  OwnedCategory,
  OwnedClassification,
  OwnedClassificationItem,
  OwnedGroup,
  OwnedPayee,
  SicMapping,
} from '../../core/models';
import {
  ClassificationItemDialogComponent,
  ClassificationItemDialogData,
} from './classification-item-dialog.component';
import {
  CategoryDialogComponent,
  CategoryDialogData,
  collectDescendantIds,
} from './category-dialog.component';
import {
  CategoryMoveDialogComponent,
  CategoryMoveDialogData,
} from './category-move-dialog.component';
import {
  CategoriesComponent,
  GroupFilter,
  buildCategoryTree,
  expandableIds,
  flattenCategoryTree,
} from './categories.component';
import {
  GroupDialogComponent,
  GroupDialogData,
} from './group-dialog.component';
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
    group_id: null,
    transaction_count: 0,
    ...overrides,
  };
}

function payee(overrides: Partial<OwnedPayee> & Pick<OwnedPayee, 'id' | 'name'>): OwnedPayee {
  return { source_id: overrides.id * 100, hidden: false, transaction_count: 0, ...overrides };
}

const CATEGORIES: OwnedCategory[] = [
  category({ id: 1, name: 'Alimentari', source_id: 10, group_id: 1, transaction_count: 2 }),
  // Unassigned child of an assigned parent: the group-filter tests pin
  // that the tree keeps its context (the orphan rule promotes it).
  category({ id: 2, name: 'Supermercato', source_id: 11, parent_id: 1, level: 1, transaction_count: 1 }),
  category({ id: 3, name: 'Stipendio', source_id: 12, tax: true, group_id: 2, transaction_count: 2 }),
  category({ id: 4, name: 'Libera', source_id: null }),
];

const GROUPS: OwnedGroup[] = [
  { id: 1, source_id: 1, name: 'Spese', category_count: 2, transaction_count: 3 },
  { id: 2, source_id: 2, name: 'Redditi', category_count: 1, transaction_count: 2 },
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

// Issue #30: dimension 1 owns slot 1 (items 10/11), dimension 2 slot 2.
const CLASSIFICATIONS: OwnedClassification[] = [
  { id: 1, source_id: 1, slot: 1, name: 'Spese', item_count: 2 },
  { id: 2, source_id: 2, slot: 2, name: 'Redditi', item_count: 1 },
];
const CLASSIFICATION_ITEMS: OwnedClassificationItem[] = [
  { id: 10, source_id: 10, classification_id: 1, name: 'Alimentari', parent_id: null, level: 0, assignment_count: 1 },
  { id: 11, source_id: 11, classification_id: 1, name: 'Supermercato', parent_id: 10, level: 1, assignment_count: 0 },
  { id: 12, source_id: 12, classification_id: 2, name: 'Stipendio', parent_id: null, level: 0, assignment_count: 0 },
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
  /** Query params the deep link would carry (issue #32's `?payee=`;
   *  empty = no deep link). Read by the ActivatedRoute stub below —
   *  a module-level object because overrideProvider fails after the
   *  beforeEach's inject instantiated the module. */
  let routeParams: Record<string, string | null> = {};

  beforeEach(() => {
    localStorage.clear();
    routeParams = {};
    TestBed.configureTestingModule({
      imports: [CategoriesComponent, HttpClientTestingModule],
      // The component injects Router (issue #29's «Vai alla categoria»
      // deep link) — the provider must exist or every test NG0201s.
      // The ActivatedRoute stub (issue #32) comes AFTER provideRouter([])
      // so it wins the token.
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { queryParamMap: { get: (key: string) => routeParams[key] ?? null } },
          },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function flushAll(): void {
    http.expectOne('/api/v1/owned/categories').flush(CATEGORIES);
    http.expectOne('/api/v1/owned/groups').flush(GROUPS);
    http.expectOne('/api/v1/owned/classifications').flush(CLASSIFICATIONS);
    http.expectOne('/api/v1/owned/classification-items').flush(CLASSIFICATION_ITEMS);
    http.expectOne('/api/v1/owned/payees').flush(PAYEES);
    http.expectOne('/api/v1/owned/sic-mappings').flush(SIC_MAPPINGS);
  }

  /** Creates the page, flushes the six GETs and returns fixture + root. */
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

  /** The tax review section's rows (issue #31). */
  function taxRows(root: HTMLElement): NodeListOf<Element> {
    return root
      .querySelector('[data-testid="tax-table"]')!
      .querySelectorAll('[data-testid="tax-row"]');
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

  it('seeds the search from ?payee= (the agenda context deep link, issue #32)', () => {
    routeParams = { payee: 'Supermercati' };
    const { root } = render();
    // The shared page search narrows the payee list…
    const payeeRows = root
      .querySelector('[data-testid="payee-table"]')!
      .querySelectorAll('[data-testid="payee-row"]');
    expect(payeeRows.length).toBe(1);
    expect(payeeRows[0].textContent).toContain('Supermercati Test');
    // …and the search box shows the seed (ONE page-level search box
    // filters both the tree and the payees — the convention).
    expect(
      root.querySelector<HTMLInputElement>('[data-testid="categories-search"]')!.value,
    ).toBe('Supermercati');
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
    http.expectOne('/api/v1/owned/groups').flush([]);
    http.expectOne('/api/v1/owned/classifications').flush([]);
    http.expectOne('/api/v1/owned/classification-items').flush([]);
    http.expectOne('/api/v1/owned/payees').flush([]);
    http.expectOne('/api/v1/owned/sic-mappings').flush([]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const empties = root.querySelectorAll('[data-testid="xm-empty-state"]');
    expect(empties.length).toBe(6);
    expect(empties[0].textContent).toContain('Nessuna categoria');
    expect(empties[1].textContent).toContain('corrisponde al filtro');
    expect(empties[2].textContent).toContain('Nessun raggruppamento');
    expect(empties[3].textContent).toContain('Nessuna classificazione');
    expect(empties[4].textContent).toContain('Nessuna controparte');
  });

  it('shows the error card with retry when the API fails', () => {
    const fixture = TestBed.createComponent(CategoriesComponent);
    // Grab all six handles before flushing: forkJoin can cancel a sibling.
    const categoriesReq = http.expectOne('/api/v1/owned/categories');
    const groupsReq = http.expectOne('/api/v1/owned/groups');
    const classificationsReq = http.expectOne('/api/v1/owned/classifications');
    const itemsReq = http.expectOne('/api/v1/owned/classification-items');
    const payeesReq = http.expectOne('/api/v1/owned/payees');
    const sicReq = http.expectOne('/api/v1/owned/sic-mappings');
    categoriesReq.flush([]);
    groupsReq.flush([]);
    classificationsReq.flush([]);
    itemsReq.flush([]);
    // forkJoin cancels the pending siblings when one errors: the SIC
    // request must be flushed BEFORE the failing one.
    sicReq.flush([]);
    payeesReq.flush('boom', { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="categories-error"]')).toBeTruthy();
  });

  // --- Group column + filter (issue #28) ------------------------------------

  it('renders the Raggruppamento column with the group name or —', () => {
    const { root } = render();
    const alimentari = Array.from(categoryRows(root)).find((row) =>
      row.textContent?.includes('Alimentari'),
    )!;
    expect(
      alimentari.querySelector('[data-testid="category-group"]')!.textContent,
    ).toBe('Spese');
    const libera = Array.from(categoryRows(root)).find((row) =>
      row.textContent?.includes('Libera'),
    )!;
    expect(libera.querySelector('[data-testid="category-group"]')!.textContent).toBe('—');
  });

  it('filters the tree by group, keeping tree context (no double count)', () => {
    const { fixture, root } = render();
    const trigger = root.querySelector<HTMLElement>('[data-testid="group-filter"]')!;
    trigger.click();
    fixture.detectChanges();

    // The mat-select panel renders lazily into the document.
    const option = Array.from(document.querySelectorAll<HTMLElement>('mat-option')).find(
      (candidate) => candidate.textContent?.trim() === 'Spese',
    )!;
    option.click();
    fixture.detectChanges();

    const rows = Array.from(categoryRows(root)).map((row) => row.textContent);
    // The assigned member survives; the unassigned rows drop out
    // (Supermercato is also a child — collapsed, never rendered).
    expect(rows.some((text) => text!.includes('Alimentari'))).toBe(true);
    expect(rows.some((text) => text!.includes('Supermercato'))).toBe(false);
    expect(rows.some((text) => text!.includes('Stipendio'))).toBe(false);
    expect(rows.some((text) => text!.includes('Libera'))).toBe(false);
  });

  it('filters to the unassigned bucket, promoting orphans to roots', () => {
    // A fresh render per selection: happy-dom keeps the closed panel
    // attached (the D11 overlay family), so a second open in the same
    // test would click a stale option.
    const { fixture, root } = render();
    const trigger = root.querySelector<HTMLElement>('[data-testid="group-filter"]')!;
    trigger.click();
    fixture.detectChanges();
    const noneOption = Array.from(document.querySelectorAll<HTMLElement>('mat-option')).find(
      (candidate) => candidate.textContent?.trim() === 'Senza raggruppamento',
    )!;
    noneOption.click();
    fixture.detectChanges();

    // Supermercato's parent (Alimentari) is filtered out — the tree's
    // orphan rule promotes it, so both unassigned rows render.
    const rows = Array.from(categoryRows(root)).map((row) => row.textContent);
    expect(rows.some((text) => text!.includes('Supermercato'))).toBe(true);
    expect(rows.some((text) => text!.includes('Libera'))).toBe(true);
    expect(rows.some((text) => text!.includes('Alimentari'))).toBe(false);
    expect(rows.some((text) => text!.includes('Stipendio'))).toBe(false);
  });

  // --- Group management section (issue #28) ---------------------------------

  it('renders the groups section with names and counts', () => {
    const { root } = render();
    const section = root.querySelector('[data-testid="group-section"]')!;
    const rows = section.querySelectorAll('[data-testid="group-row"]');
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('Spese');
    expect(rows[0].textContent).toContain('Importato da Money');
    expect(rows[1].textContent).toContain('Redditi');
  });

  it('creates a group through the dialog and reloads', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="group-new"]')!.click();
    fixture.detectChanges();

    const dialog = document.querySelector('[data-testid="group-dialog-title"]');
    expect(dialog).toBeTruthy();
    const name = document.querySelector<HTMLInputElement>('[data-testid="dialog-name"]')!;
    name.value = '  Utenze  ';
    name.dispatchEvent(new Event('input'));
    document
      .querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!
      .click();

    await vi.waitFor(() => {
      http
        .expectOne((req) => req.url === '/api/v1/owned/groups' && req.method === 'POST')
        .flush({ id: 3, source_id: null, name: 'Utenze', category_count: 0, transaction_count: 0 });
    });
    flushAll();
    const snackbar = document.querySelector('mat-snack-bar-container');
    expect(snackbar?.textContent).toContain('Raggruppamento creato.');
  });

  it('surfaces the duplicate-name conflict (409) when saving a group', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="group-new"]')!.click();
    fixture.detectChanges();
    document.querySelector<HTMLInputElement>('[data-testid="dialog-name"]')!.value = 'Spese';
    document
      .querySelector('[data-testid="dialog-name"]')!
      .dispatchEvent(new Event('input'));
    document
      .querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!
      .click();

    await vi.waitFor(() => {
      http
        .expectOne((req) => req.url === '/api/v1/owned/groups' && req.method === 'POST')
        .flush(null, { status: 409, statusText: 'Conflict' });
    });
    // The 409 path only notifies — no reload, so nothing else to flush.
    const snackbar = document.querySelector('mat-snack-bar-container');
    expect(snackbar?.textContent).toContain('già in uso');
  });

  it('deletes a group after the D11 confirmation and reloads', async () => {
    const { fixture, root } = render();
    const row = Array.from(root.querySelectorAll('[data-testid="group-row"]')).find((candidate) =>
      candidate.textContent?.includes('Spese'),
    )!;

    row.querySelector<HTMLButtonElement>('[data-testid="group-delete"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain('Spese');

    (dialog!.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne((req) => req.url === '/api/v1/owned/groups/1' && req.method === 'DELETE')
        .flush(null, { status: 204, statusText: 'No Content' });
    });
    flushAll();
    const snackbar = document.querySelector('mat-snack-bar-container');
    expect(snackbar?.textContent).toContain('Raggruppamento eliminato.');
  });

  // --- Classifications section (issue #30) -----------------------------------

  it('renders one panel per dimension with its items', () => {
    const { root } = render();
    const section = root.querySelector('[data-testid="classification-section"]')!;
    const panels = section.querySelectorAll('[data-testid="classification-panel"]');
    expect(panels.length).toBe(2);
    // The slot order: Spese (column 1) before Redditi (column 2).
    expect(panels[0].querySelector('.panel-title')!.textContent).toBe('Spese');
    expect(panels[0].textContent).toContain('Importato da Money');
    expect(panels[0].textContent).toContain('Colonna 1');
    const items = panels[0].querySelectorAll('[data-testid="classification-item-row"]');
    expect(items.length).toBe(2); // Alimentari + its child
    expect(items[1].textContent).toContain('Supermercato');
    expect(panels[1].querySelector('.panel-title')!.textContent).toBe('Redditi');
    expect(panels[1].querySelectorAll('[data-testid="classification-item-row"]').length).toBe(1);
  });

  it('creates a classification through the dialog and reloads', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="classification-new"]')!.click();
    fixture.detectChanges();

    expect(document.querySelector('[data-testid="classification-dialog-title"]')).toBeTruthy();
    const name = document.querySelector<HTMLInputElement>('[data-testid="dialog-name"]')!;
    name.value = '  Fatture  ';
    name.dispatchEvent(new Event('input'));
    document.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();

    await vi.waitFor(() => {
      http
        .expectOne((req) => req.url === '/api/v1/owned/classifications' && req.method === 'POST')
        .flush({ id: 3, source_id: null, slot: null, name: 'Fatture', item_count: 0 });
    });
    flushAll();
    const snackbar = document.querySelector('mat-snack-bar-container');
    expect(snackbar?.textContent).toContain('Classificazione creata.');
  });

  it('deletes a classification after the D11 confirmation and reloads', async () => {
    const { fixture, root } = render();
    const panel = Array.from(root.querySelectorAll('[data-testid="classification-panel"]')).find(
      (candidate) => candidate.textContent?.includes('Redditi'),
    )!;

    panel.querySelector<HTMLButtonElement>('[data-testid="classification-delete"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain('Redditi');

    (dialog!.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne((req) => req.url === '/api/v1/owned/classifications/2' && req.method === 'DELETE')
        .flush(null, { status: 204, statusText: 'No Content' });
    });
    flushAll();
    const snackbar = document.querySelector('mat-snack-bar-container');
    expect(snackbar?.textContent).toContain('Classificazione eliminata.');
  });

  it('deletes an item after the D11 confirmation and reloads', async () => {
    const { fixture, root } = render();
    const row = Array.from(
      root.querySelectorAll('[data-testid="classification-item-row"]'),
    ).find((candidate) => candidate.textContent?.includes('Alimentari'))!;

    row.querySelector<HTMLButtonElement>('[data-testid="classification-item-delete"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain('Alimentari');

    (dialog!.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne(
          (req) => req.url === '/api/v1/owned/classification-items/10' && req.method === 'DELETE',
        )
        .flush(null, { status: 204, statusText: 'No Content' });
    });
    flushAll();
    const snackbar = document.querySelector('mat-snack-bar-container');
    expect(snackbar?.textContent).toContain('Voce eliminata.');
  });

  // --- Tax review section (issue #31) -----------------------------------------

  it('renders the tax review section with the marked count, badges and the breadcrumb', () => {
    const { root } = render();
    const section = root.querySelector('[data-testid="tax-section"]')!;
    // The header badge counts the marked categories (fixture: 1 — Stipendio).
    const countBadge = section.querySelector('[data-testid="xm-badge"]')!;
    expect(countBadge.textContent).toContain('1');

    const rows = section.querySelectorAll('[data-testid="tax-row"]');
    expect(rows.length).toBe(4);
    const stipendio = section.querySelector('[data-testid="tax-row"][data-id="3"]')!;
    expect(stipendio.textContent).toContain('Fiscale');
    expect(stipendio.textContent).toContain('Importato da Money');
    const alimentari = section.querySelector('[data-testid="tax-row"][data-id="1"]')!;
    expect(alimentari.textContent).not.toContain('Fiscale');

    // The child row carries its parent's name as review context.
    const supermercato = section.querySelector('[data-testid="tax-row"][data-id="2"]')!;
    expect(supermercato.querySelector('.tax-path')!.textContent).toBe('Alimentari / ');
  });

  it('filters the tax list to marked categories', () => {
    const { fixture, root } = render();
    root.querySelector<HTMLElement>('[data-testid="tax-filter"]')!.click();
    fixture.detectChanges();
    const option = Array.from(document.querySelectorAll<HTMLElement>('mat-option')).find(
      (candidate) => candidate.textContent?.trim() === 'Solo segnate',
    )!;
    option.click();
    fixture.detectChanges();

    const rows = taxRows(root);
    expect(rows.length).toBe(1);
    expect(rows[0].getAttribute('data-id')).toBe('3');
  });

  it('filters the tax list to unmarked categories', () => {
    // A fresh render per selection: happy-dom keeps the closed panel
    // attached (the D11 overlay family), like the group-filter tests.
    const { fixture, root } = render();
    root.querySelector<HTMLElement>('[data-testid="tax-filter"]')!.click();
    fixture.detectChanges();
    const option = Array.from(document.querySelectorAll<HTMLElement>('mat-option')).find(
      (candidate) => candidate.textContent?.trim() === 'Solo non segnate',
    )!;
    option.click();
    fixture.detectChanges();

    const rows = taxRows(root);
    expect(Array.from(rows, (row) => (row as HTMLElement).getAttribute('data-id'))).toEqual([
      '1',
      '2',
      '4',
    ]);
  });

  it('narrows the tax list with the page search', () => {
    const { fixture, root } = render();
    const input = root.querySelector<HTMLInputElement>('[data-testid="categories-search"]')!;
    input.value = 'super';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const rows = taxRows(root);
    expect(rows.length).toBe(1);
    expect(rows[0].getAttribute('data-id')).toBe('2');
  });

  it('marks an unmarked category through the D11 confirmation and reloads', async () => {
    const { fixture, root } = render();
    const row = root.querySelector('[data-testid="tax-row"][data-id="1"]')!;
    expect(row.textContent).not.toContain('Fiscale');

    row.querySelector<HTMLButtonElement>('[data-testid="tax-toggle"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain('Alimentari');

    (dialog!.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      const request = http.expectOne(
        (req) => req.url === '/api/v1/owned/categories/1' && req.method === 'PATCH',
      );
      // The group_id echo: the backend's UPDATE rewrites every column
      // of the input, so the toggle must re-send the assignment (the
      // serde-default trap) — the body pins it.
      expect(request.request.body).toEqual({
        name: 'Alimentari',
        parent_id: null,
        tax: true,
        group_id: 1,
      });
      request.flush({ ...CATEGORIES[0], tax: true });
    });
    // The reload comes back with the flag set: visible in BOTH views
    // (the acceptance's «visible in both views»).
    const marked = CATEGORIES.map((category) =>
      category.id === 1 ? { ...category, tax: true } : category,
    );
    http.expectOne('/api/v1/owned/categories').flush(marked);
    http.expectOne('/api/v1/owned/groups').flush(GROUPS);
    http.expectOne('/api/v1/owned/classifications').flush(CLASSIFICATIONS);
    http.expectOne('/api/v1/owned/classification-items').flush(CLASSIFICATION_ITEMS);
    http.expectOne('/api/v1/owned/payees').flush(PAYEES);
    http.expectOne('/api/v1/owned/sic-mappings').flush(SIC_MAPPINGS);
    fixture.detectChanges();
    const snackbar = document.querySelector('mat-snack-bar-container');
    expect(snackbar?.textContent).toContain('Categoria aggiornata.');
    expect(
      root.querySelector('[data-testid="category-row"][data-id="1"]')!.textContent,
    ).toContain('Fiscale');
    expect(
      root.querySelector('[data-testid="tax-row"][data-id="1"]')!.textContent,
    ).toContain('Fiscale');
    // The dialog's exit animation keeps it in the DOM (happy-dom trap).
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    });
  });

  it('sends nothing when the tax confirmation is cancelled', async () => {
    const { fixture, root } = render();
    const row = root.querySelector('[data-testid="tax-row"][data-id="3"]')!;

    row.querySelector<HTMLButtonElement>('[data-testid="tax-toggle"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    expect(dialog.textContent).toContain('Stipendio');
    expect(dialog.textContent).toContain('Rimuovere');

    (dialog.querySelector('[data-testid="confirm-cancel"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    });
    // The six initial GETs are consumed: the cancel path sent none.
    expect(http.match(() => true).length).toBe(0);
  });

  // --- Activity deep link + move (issue #29) ---------------------------------

  /** Spies on the router so the deep-link tests never navigate. */
  function navigateSpy() {
    const router = TestBed.inject(Router);
    return vi.spyOn(router, 'navigate').mockResolvedValue(true);
  }

  it('the count cell navigates to the register on the stable category id', async () => {
    const { fixture, root } = render();
    const navigate = navigateSpy();

    const button = root.querySelector<HTMLButtonElement>(
      '[data-testid="category-activity"][data-id="1"]',
    )!;
    // The count IS the link: the button's text matches the displayed
    // count and the accessible name carries the category.
    expect(button.textContent?.trim()).toBe('2');
    expect(button.getAttribute('aria-label')).toBe('Vai alla categoria Alimentari');

    button.click();
    fixture.detectChanges();
    expect(navigate).toHaveBeenCalledWith(['/transactions'], {
      queryParams: { category: 1 },
    });
    // The target persists for the focus restoration on return.
    await vi.waitFor(() =>
      expect(localStorage.getItem('categories.activityTarget')).toBe('1'),
    );
  });

  it('the row action goes to the activity as well, with its own id', async () => {
    const { fixture, root } = render();
    const navigate = navigateSpy();

    const stipendio = root.querySelector('[data-testid="category-row"][data-id="3"]')!;
    stipendio.querySelector<HTMLButtonElement>('[data-testid="category-go"]')!.click();
    fixture.detectChanges();
    expect(navigate).toHaveBeenCalledWith(['/transactions'], {
      queryParams: { category: 3 },
    });
    await vi.waitFor(() =>
      expect(localStorage.getItem('categories.activityTarget')).toBe('3'),
    );
  });

  it('restores focus on the target row and clears the persisted target', async () => {
    // Seeded as the return navigation leaves it: the parent expanded
    // (so the child row renders) and the target waiting for focus.
    localStorage.setItem('categories.expanded', '[1]');
    localStorage.setItem('categories.activityTarget', '2');
    const fixture = TestBed.createComponent(CategoriesComponent);
    flushAll();
    fixture.detectChanges();

    // The retry chain (#15 pattern) focuses the count button once the
    // table renders — Supermercato is two levels down.
    await vi.waitFor(() => {
      const focused = document.activeElement as HTMLElement | null;
      expect(focused?.getAttribute('data-testid')).toBe('category-activity');
      expect(focused?.getAttribute('data-id')).toBe('2');
    });
    // Cleared, so a later reload never steals focus again.
    await vi.waitFor(() =>
      expect(localStorage.getItem('categories.activityTarget')).toBe('null'),
    );
  });

  it('keeps the tree expansion across a re-created page', async () => {
    const first = TestBed.createComponent(CategoriesComponent);
    flushAll();
    first.detectChanges();

    (first.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('[data-testid="category-toggle"]')!
      .click();
    first.detectChanges();
    await vi.waitFor(() =>
      expect(localStorage.getItem('categories.expanded')).toContain('1'),
    );

    // The register deep link re-creates the page: the return comes
    // back with the expansion applied (the acceptance's «preserve
    // tree expansion … on return»).
    const second = TestBed.createComponent(CategoriesComponent);
    flushAll();
    second.detectChanges();
    const rows = (second.nativeElement as HTMLElement).querySelectorAll(
      '[data-testid="category-row"]',
    );
    expect(rows.length).toBe(4);
    expect(rows[1].textContent).toContain('Supermercato');
  });

  it('keeps the group filter across a re-created page', async () => {
    const first = TestBed.createComponent(CategoriesComponent);
    flushAll();
    first.detectChanges();

    // Drive the signal through an instance cast: happy-dom renders
    // closed mat-select panels lazily (the #18 family).
    const instance = first.componentInstance as unknown as {
      groupFilter: WritableSignal<GroupFilter>;
    };
    instance.groupFilter.set(2);
    first.detectChanges();
    await vi.waitFor(() => expect(localStorage.getItem('categories.groupFilter')).toBe('2'));

    const second = TestBed.createComponent(CategoriesComponent);
    flushAll();
    second.detectChanges();
    const rows = Array.from(
      (second.nativeElement as HTMLElement).querySelectorAll('[data-testid="category-row"]'),
    ).map((row) => row.textContent);
    // Only the Redditi member survives; the unassigned rows drop out.
    expect(rows.length).toBe(1);
    expect(rows[0]).toContain('Stipendio');
  });

  it('moves a category through the Sposta dialog — the subtree follows', async () => {
    const { fixture, root } = render();

    const alimentari = root.querySelector('[data-testid="category-row"][data-id="1"]')!;
    alimentari.querySelector<HTMLButtonElement>('[data-testid="category-move"]')!.click();
    fixture.detectChanges();

    expect(document.querySelector('[data-testid="category-move-dialog-title"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="dialog-move-name"]')!.textContent).toBe(
      'Alimentari',
    );

    // Pick Stipendio (id 3) as the new parent through the real select.
    (document.querySelector('[data-testid="dialog-move-parent"]') as HTMLElement).click();
    fixture.detectChanges();
    const option = Array.from(document.querySelectorAll<HTMLElement>('mat-option')).find(
      (candidate) => candidate.textContent?.includes('Stipendio'),
    )!;
    option.click();
    fixture.detectChanges();

    document.querySelector<HTMLButtonElement>('[data-testid="dialog-move-save"]')!.click();

    await vi.waitFor(() => {
      const request = http.expectOne(
        (req) => req.url === '/api/v1/owned/categories/1' && req.method === 'PATCH',
      );
      // The FULL echo (the #31 trap): the backend's UPDATE rewrites
      // every column of the input, so tax/group_id ride along.
      expect(request.request.body).toEqual({
        name: 'Alimentari',
        parent_id: 3,
        tax: false,
        group_id: 1,
      });
      request.flush({ ...CATEGORIES[0], parent_id: 3, level: 1 });
    });
    // The page reloads the moved tree.
    const moved = CATEGORIES.map((category) =>
      category.id === 1 ? { ...category, parent_id: 3, level: 1 } : category,
    );
    http.expectOne('/api/v1/owned/categories').flush(moved);
    http.expectOne('/api/v1/owned/groups').flush(GROUPS);
    http.expectOne('/api/v1/owned/classifications').flush(CLASSIFICATIONS);
    http.expectOne('/api/v1/owned/classification-items').flush(CLASSIFICATION_ITEMS);
    http.expectOne('/api/v1/owned/payees').flush(PAYEES);
    http.expectOne('/api/v1/owned/sic-mappings').flush(SIC_MAPPINGS);
    fixture.detectChanges();

    const snackbar = document.querySelector('mat-snack-bar-container');
    expect(snackbar?.textContent).toContain('Categoria spostata.');

    // The subtree follows by construction: Stipendio is now a parent
    // (its toggle renders), and expanding it — then Alimentari — still
    // reveals Supermercato underneath.
    const table = root.querySelector('[data-testid="category-table"]')!;
    const stipendioRow = Array.from(
      table.querySelectorAll('[data-testid="category-row"]'),
    ).find((row) => row.getAttribute('data-id') === '3')!;
    stipendioRow.querySelector<HTMLButtonElement>('[data-testid="category-toggle"]')!.click();
    fixture.detectChanges();
    let rows = Array.from(categoryRows(root)).map((row) => row.textContent);
    expect(rows.some((text) => text!.includes('Alimentari'))).toBe(true);

    const alimentareRow = Array.from(categoryRows(root)).find(
      (row) => row.getAttribute('data-id') === '1',
    )!;
    alimentareRow.querySelector<HTMLButtonElement>('[data-testid="category-toggle"]')!.click();
    fixture.detectChanges();
    rows = Array.from(categoryRows(root)).map((row) => row.textContent);
    expect(rows.some((text) => text!.includes('Supermercato'))).toBe(true);
  });

  it('keeps duplicate leaf names apart by stable id', async () => {
    // The backend has NO name guard (stable ids disambiguate): a
    // duplicate leaf renders as its own row and its own deep link.
    const duplicated: OwnedCategory[] = [
      ...CATEGORIES,
      category({ id: 5, name: 'Alimentari', source_id: 50, group_id: 1, transaction_count: 0 }),
    ];
    const fixture = TestBed.createComponent(CategoriesComponent);
    http.expectOne('/api/v1/owned/categories').flush(duplicated);
    http.expectOne('/api/v1/owned/groups').flush(GROUPS);
    http.expectOne('/api/v1/owned/classifications').flush(CLASSIFICATIONS);
    http.expectOne('/api/v1/owned/classification-items').flush(CLASSIFICATION_ITEMS);
    http.expectOne('/api/v1/owned/payees').flush(PAYEES);
    http.expectOne('/api/v1/owned/sic-mappings').flush(SIC_MAPPINGS);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const named = Array.from(categoryRows(root)).filter((row) =>
      row.querySelector('.name-cell__text')?.textContent?.includes('Alimentari'),
    );
    expect(named.length).toBe(2);

    const navigate = navigateSpy();
    root
      .querySelector<HTMLButtonElement>('[data-testid="category-activity"][data-id="5"]')!
      .click();
    fixture.detectChanges();
    // The deep link carries the ID, never the name.
    expect(navigate).toHaveBeenCalledWith(['/transactions'], {
      queryParams: { category: 5 },
    });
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

  it('creates with a trimmed name, no parent, no group and the tax flag', () => {
    const { fixture, closeSpy } = setup({
      category: null,
      categories: CATEGORIES,
      groups: GROUPS,
    });
    const root = fixture.nativeElement as HTMLElement;
    const name = root.querySelector<HTMLInputElement>('[data-testid="dialog-name"]');
    name!.value = '  Nuova categoria  ';
    name!.dispatchEvent(new Event('input'));
    root.querySelector<HTMLInputElement>('[data-testid="dialog-tax"] input')!.click();
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();

    expect(closeSpy).toHaveBeenCalledWith({
      input: { name: 'Nuova categoria', parent_id: null, tax: true, group_id: null },
    });
  });

  it('sends the picked group on save', async () => {
    const { fixture, closeSpy } = setup({
      category: null,
      categories: CATEGORIES,
      groups: GROUPS,
    });
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLInputElement>('[data-testid="dialog-name"]')!.value = 'Trasporti';
    root.querySelector('[data-testid="dialog-name"]')!.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    root.querySelector<HTMLElement>('[data-testid="dialog-group"]')!.click();
    fixture.detectChanges();
    const option = Array.from(document.querySelectorAll<HTMLElement>('mat-option')).find(
      (candidate) => candidate.textContent?.trim() === 'Spese',
    )!;
    option.click();
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();

    expect(closeSpy).toHaveBeenCalledWith({
      input: { name: 'Trasporti', parent_id: null, tax: false, group_id: 1 },
    });
  });

  it('refuses an empty name and shows the error', () => {
    const { fixture, closeSpy } = setup({
      category: null,
      categories: CATEGORIES,
      groups: GROUPS,
    });
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    fixture.detectChanges();
    expect(closeSpy).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="dialog-name-error"]')).toBeTruthy();
  });

  it('excludes the edited category and its subtree from the parent picker', () => {
    const { fixture } = setup({
      category: CATEGORIES[0],
      categories: CATEGORIES,
      groups: GROUPS,
    });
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

// --- Category move dialog (issue #29) ----------------------------------------------

describe('CategoryMoveDialogComponent', () => {
  function setup(data: CategoryMoveDialogData, closeSpy = vi.fn()) {
    TestBed.configureTestingModule({
      imports: [CategoryMoveDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close: closeSpy } },
      ],
    });
    const fixture = TestBed.createComponent(CategoryMoveDialogComponent);
    fixture.detectChanges();
    return {
      fixture,
      closeSpy,
      root: fixture.nativeElement as HTMLElement,
      instance: fixture.componentInstance as unknown as {
        parentId: FormControl<number | null>;
        parentOptions: () => OwnedCategory[];
      },
    };
  }

  it('shows the moved category and saves the full CategoryInput echo', () => {
    const { root, closeSpy, instance } = setup({
      category: CATEGORIES[0],
      categories: CATEGORIES,
    });
    expect(
      root.querySelector('[data-testid="category-move-dialog-title"]')!.textContent,
    ).toContain('Sposta categoria');
    expect(root.querySelector('[data-testid="dialog-move-name"]')!.textContent).toBe('Alimentari');

    instance.parentId.setValue(3);
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-move-save"]')!.click();

    // The echo carries name/tax/group_id (the #31 trap): the backend's
    // UPDATE rewrites every column, a partial body would clear them.
    expect(closeSpy).toHaveBeenCalledWith({
      input: { name: 'Alimentari', parent_id: 3, tax: false, group_id: 1 },
    });
  });

  it('moves back to the root level', () => {
    const { root, closeSpy, instance } = setup({
      category: CATEGORIES[1], // Supermercato: parent 1
      categories: CATEGORIES,
    });
    // Seeded from the stored parent.
    expect(instance.parentId.value).toBe(1);
    instance.parentId.setValue(null);
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-move-save"]')!.click();

    expect(closeSpy).toHaveBeenCalledWith({
      input: { name: 'Supermercato', parent_id: null, tax: false, group_id: null },
    });
  });

  it('excludes the moved category and its subtree from the picker', () => {
    const { instance } = setup({ category: CATEGORIES[0], categories: CATEGORIES });
    // Alimentari (1) and its descendant Supermercato (2) never appear.
    expect(instance.parentOptions().map((c) => c.id)).toEqual([3, 4]);
  });

  it('cancels without a result', () => {
    const { root, closeSpy } = setup({ category: CATEGORIES[0], categories: CATEGORIES });
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-move-cancel"]')!.click();
    expect(closeSpy).toHaveBeenCalledWith();
  });
});

// --- Group dialog (issue #28) ----------------------------------------------------

describe('GroupDialogComponent', () => {
  function setup(data: GroupDialogData, closeSpy = vi.fn()) {
    TestBed.configureTestingModule({
      imports: [GroupDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close: closeSpy } },
      ],
    });
    const fixture = TestBed.createComponent(GroupDialogComponent);
    fixture.detectChanges();
    return { fixture, closeSpy };
  }

  it('creates with a trimmed name', () => {
    const { fixture, closeSpy } = setup({ group: null });
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLInputElement>('[data-testid="dialog-name"]')!.value = '  Utenze  ';
    root.querySelector('[data-testid="dialog-name"]')!.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();

    expect(closeSpy).toHaveBeenCalledWith({ input: { name: 'Utenze' } });
  });

  it('refuses an empty name and shows the error', () => {
    const { fixture, closeSpy } = setup({ group: null });
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    fixture.detectChanges();
    expect(closeSpy).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="dialog-name-error"]')).toBeTruthy();
  });

  it('seeds the edit form and title from the stored group', () => {
    const { fixture } = setup({ group: GROUPS[0] });
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector<HTMLInputElement>('[data-testid="dialog-name"]')!.value).toBe(
      'Spese',
    );
    expect(root.querySelector('[data-testid="group-dialog-title"]')!.textContent).toContain(
      'Modifica raggruppamento',
    );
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

// --- Classification item dialog (issue #30) ------------------------------------

interface ItemDialogInstance {
  name: FormControl<string>;
  classificationId: FormControl<number | null>;
  parentId: FormControl<number | null>;
  parentCandidates(): OwnedClassificationItem[];
  onClassificationChange(): void;
  save(): void;
}

describe('ClassificationItemDialogComponent', () => {
  function setup(data: ClassificationItemDialogData, closeSpy = vi.fn()) {
    TestBed.configureTestingModule({
      imports: [ClassificationItemDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close: closeSpy } },
      ],
    });
    const fixture = TestBed.createComponent(ClassificationItemDialogComponent);
    fixture.detectChanges();
    return {
      fixture,
      closeSpy,
      root: fixture.nativeElement as HTMLElement,
      instance: fixture.componentInstance as unknown as ItemDialogInstance,
    };
  }

  it('creates with a trimmed name, the picked dimension and no parent', () => {
    const { closeSpy, instance } = setup({
      item: null,
      classifications: CLASSIFICATIONS,
      items: CLASSIFICATION_ITEMS,
    });
    instance.name.setValue('  Fatture  ');
    instance.classificationId.setValue(2);

    instance.save();

    expect(closeSpy).toHaveBeenCalledWith({
      input: { name: 'Fatture', classification_id: 2, parent_id: null },
    });
  });

  it('refuses an empty name or a missing dimension', () => {
    const { fixture, root, closeSpy, instance } = setup({
      item: null,
      classifications: CLASSIFICATIONS,
      items: CLASSIFICATION_ITEMS,
    });
    instance.name.setValue('Fatture');
    instance.save();
    expect(closeSpy).not.toHaveBeenCalled();

    instance.name.setValue('');
    instance.classificationId.setValue(1);
    instance.save();
    fixture.detectChanges();
    expect(closeSpy).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="dialog-name-error"]')).toBeTruthy();
  });

  it('switching the dimension resets the parent pick', () => {
    const { instance } = setup({
      item: null,
      classifications: CLASSIFICATIONS,
      items: CLASSIFICATION_ITEMS,
    });
    instance.parentId.setValue(10);
    instance.classificationId.setValue(2);

    instance.onClassificationChange();

    expect(instance.parentId.value).toBeNull();
  });

  it('prefills an edit and offers only the same dimension as parents', () => {
    const { instance } = setup({
      item: CLASSIFICATION_ITEMS[1], // Supermercato: dimension 1, parent 10
      classifications: CLASSIFICATIONS,
      items: CLASSIFICATION_ITEMS,
    });
    expect(instance.name.value).toBe('Supermercato');
    expect(instance.classificationId.value).toBe(1);
    expect(instance.parentId.value).toBe(10);
    // The self row is excluded; the other dimension's items never appear.
    expect(instance.parentCandidates().map((item) => item.id)).toEqual([10]);
  });

  it('refreshes the parent candidates once the user picks a dimension', () => {
    const { fixture, instance } = setup({
      item: null,
      classifications: CLASSIFICATIONS,
      items: CLASSIFICATION_ITEMS,
    });
    // The browser reads the computed with a null control FIRST (the
    // cached [] the plain-property trap would keep forever): the
    // template's @for runs on the initial change-detection cycle.
    expect(instance.parentCandidates()).toEqual([]);
    instance.classificationId.setValue(1);
    fixture.detectChanges();
    expect(instance.parentCandidates().map((item) => item.id)).toEqual([10, 11]);
  });
});