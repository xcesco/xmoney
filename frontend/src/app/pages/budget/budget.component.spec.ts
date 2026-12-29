import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialogRef,
} from '@angular/material/dialog';

import {
  BudgetInput,
  BudgetItemInput,
  BudgetVariance,
  OwnedBudget,
  OwnedBudgetItem,
  OwnedCategory,
} from '../../core/models';
import { BudgetComponent } from './budget.component';
import { BudgetDialogComponent, BudgetDialogData } from './budget-dialog.component';
import {
  BudgetItemDialogComponent,
  BudgetItemDialogData,
} from './budget-item-dialog.component';

// --- Fixtures ---------------------------------------------------------------

function item(
  overrides: Partial<OwnedBudgetItem> & Pick<OwnedBudgetItem, 'id' | 'budget_id'>,
): OwnedBudgetItem {
  return {
    source_id: null,
    category_id: null,
    category_name: null,
    monthly: 0,
    occasional: 0,
    ...overrides,
  };
}

function budget(overrides: Partial<OwnedBudget> & Pick<OwnedBudget, 'id'>): OwnedBudget {
  return {
    source_id: null,
    name: null,
    start_date: null,
    end_date: null,
    items: [],
    ...overrides,
  };
}

function category(overrides: Partial<OwnedCategory> & Pick<OwnedCategory, 'id' | 'name'>): OwnedCategory {
  return { source_id: null, parent_id: null, level: 0, tax: false, group_id: null, transaction_count: 0, ...overrides };
}

/** Mirrors the ETL-seeded fixture of the api tests: budget 1 = 'Budget
 * test 2026' (2026, two lines — one categorised, one free), budget 2
 * = the nameless dateless one. */
const BUDGETS: OwnedBudget[] = [
  budget({
    id: 1,
    source_id: 1,
    name: 'Budget test 2026',
    start_date: '2026-01-01',
    end_date: '2026-12-31',
    items: [
      item({ id: 10, budget_id: 1, source_id: 10, category_id: 3, category_name: 'Alimentari', monthly: 300 }),
      item({ id: 11, budget_id: 1, source_id: 11, occasional: 50 }),
    ],
  }),
  budget({
    id: 2,
    source_id: 2,
    items: [item({ id: 12, budget_id: 2, source_id: 12, category_id: 4, category_name: 'Supermercato', monthly: 100 })],
  }),
];

const CATEGORIES: OwnedCategory[] = [
  category({ id: 3, name: 'Alimentari', source_id: 30 }),
  category({ id: 4, name: 'Supermercato', source_id: 31 }),
];

const VARIANCE_1: BudgetVariance = {
  budget_id: 1,
  start_date: '2026-01-01',
  end_date: '2026-12-31',
  months: 12,
  items: [
    {
      item_id: 10,
      category_id: 3,
      category_name: 'Alimentari',
      months: 12,
      planned: 3600,
      actual: -60.25,
      variance: 3539.75,
    },
    { item_id: 11, category_id: null, category_name: null, months: 12, planned: 50, actual: null, variance: null },
  ],
  planned_total: 3650,
  actual_total: -60.25,
  variance_total: 3589.75,
};

/** A dateless budget reports the plan alone: every figure stays null. */
const VARIANCE_2: BudgetVariance = {
  budget_id: 2,
  start_date: null,
  end_date: null,
  months: null,
  items: [
    { item_id: 12, category_id: 4, category_name: 'Supermercato', months: null, planned: null, actual: null, variance: null },
  ],
  planned_total: null,
  actual_total: null,
  variance_total: null,
};

// --- Budget page --------------------------------------------------------------

describe('BudgetComponent', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [BudgetComponent, HttpClientTestingModule],
      providers: [provideZonelessChangeDetection()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  /** Grabs both load() handles before flushing any (cancelled-sibling
   * trap), then the selected budget's variance request. */
  function flushLoad(
    budgets: OwnedBudget[] = BUDGETS,
    variance: BudgetVariance | null = VARIANCE_1,
  ): void {
    const b = http.expectOne('/api/v1/owned/budgets');
    const c = http.expectOne('/api/v1/owned/categories');
    b.flush(budgets);
    c.flush(CATEGORIES);
    if (variance !== null) {
      http.expectOne(`/api/v1/owned/budgets/${variance.budget_id}/variance`).flush(variance);
    }
  }

  function render(budgets: OwnedBudget[] = BUDGETS, variance: BudgetVariance | null = VARIANCE_1) {
    const fixture = TestBed.createComponent(BudgetComponent);
    flushLoad(budgets, variance);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  function rows(root: HTMLElement): NodeListOf<Element> {
    return root.querySelectorAll('[data-testid="budget-item-row"]');
  }

  it('renders the plan-vs-actual table with the period and totals', () => {
    const { root } = render();
    // The period header and the comparison note.
    expect(root.querySelector('[data-testid="budget-period"]')?.textContent).toContain(
      '2026-01-01',
    );
    expect(root.querySelector('[data-testid="budget-period-note"]')?.textContent).toContain('12 mesi');

    const itemRows = rows(root);
    expect(itemRows.length).toBe(2);
    // Line 1: categorised — planned/actual/variance all present.
    expect(itemRows[0].textContent).toContain('Alimentari');
    expect(itemRows[0].textContent).toContain('300,00'); // monthly
    expect(itemRows[0].textContent).toContain('3\'600,00'); // planned
    expect(itemRows[0].textContent).toContain('60,25'); // actual
    expect(itemRows[0].textContent).toContain('3\'539,75'); // variance
    // Line 2: no category — the plan alone, the actual stays an em dash.
    expect(itemRows[1].textContent).toContain('Senza categoria');
    expect(itemRows[1].textContent).toContain('50,00'); // occasional = planned
    // The template wraps the interpolation in whitespace — trim.
    const dashes = itemRows[1].querySelectorAll('[data-testid="xm-amount"]');
    expect(Array.from(dashes).filter((el) => el.textContent?.trim() === '—').length).toBe(2);

    // Totals row.
    const total = root.querySelector('[data-testid="budget-total-row"]');
    expect(total?.textContent).toContain('Totale');
    expect(total?.textContent).toContain('3\'650,00');
  });

  it('selects the first budget by default; another budget switches the report', () => {
    const { fixture, root } = render();
    expect(rows(root).length).toBe(2);

    // The dateless budget: fallback name, plan-only figures.
    const component = fixture.componentInstance as unknown as {
      selectBudget: (id: number) => void;
      budgetLabel: (budget: OwnedBudget) => string;
    };
    component.selectBudget(2);
    http.expectOne('/api/v1/owned/budgets/2/variance').flush(VARIANCE_2);
    fixture.detectChanges();

    expect(component.budgetLabel(BUDGETS[1])).toBe('Budget 2');
    expect(root.querySelector('[data-testid="budget-period"]')).toBeNull();
    expect(root.querySelector('[data-testid="budget-period-note"]')?.textContent).toContain(
      'periodo',
    );
    const itemRows = rows(root);
    expect(itemRows.length).toBe(1);
    expect(itemRows[0].textContent).toContain('Supermercato');
    expect(itemRows[0].textContent).toContain('100,00'); // monthly plan survives
  });

  it('creates a budget through the dialog and reloads', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="budget-new"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="budget-dialog-name"]')!.closest('mat-dialog-container')!;
    expect(dialog.textContent).toContain('Nuovo budget');

    (dialog.querySelector('[data-testid="budget-dialog-name"]') as HTMLInputElement).value =
      ' Feste ';
    dialog
      .querySelector('[data-testid="budget-dialog-name"]')!
      .dispatchEvent(new Event('input'));
    (dialog.querySelector('[data-testid="budget-dialog-start"]') as HTMLInputElement).value =
      '2026-01-01';
    dialog
      .querySelector('[data-testid="budget-dialog-start"]')!
      .dispatchEvent(new Event('input'));
    (dialog.querySelector('[data-testid="budget-dialog-end"]') as HTMLInputElement).value =
      '2026-12-31';
    dialog
      .querySelector('[data-testid="budget-dialog-end"]')!
      .dispatchEvent(new Event('input'));
    (dialog.querySelector('[data-testid="budget-dialog-save"]') as HTMLButtonElement).click();

    // The confirm-click trap again: afterClosed → subscribe only
    // *schedules* the API call, so the POST lands inside vi.waitFor.
    const created = budget({ id: 3, name: 'Feste', start_date: '2026-01-01', end_date: '2026-12-31' });
    await vi.waitFor(() => {
      const post = http.expectOne('/api/v1/owned/budgets');
      expect(post.request.method).toBe('POST');
      expect(post.request.body).toEqual({
        name: 'Feste',
        start_date: '2026-01-01',
        end_date: '2026-12-31',
      });
      post.flush(created);
      flushLoad([BUDGETS[0], BUDGETS[1], created]);
    });
    fixture.detectChanges();
    const snackbar = document.querySelector('mat-snack-bar-container');
    expect(snackbar?.textContent).toContain('Budget creato.');
  });

  it('edits a budget: the dialog starts from it and PATCHes', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="budget-edit"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="budget-dialog-name"]')!.closest('mat-dialog-container')!;
    expect(dialog.textContent).toContain('Modifica budget');
    expect((dialog.querySelector('[data-testid="budget-dialog-name"]') as HTMLInputElement).value).toBe(
      'Budget test 2026',
    );

    (dialog.querySelector('[data-testid="budget-dialog-name"]') as HTMLInputElement).value =
      'Budget 2026 rivisto';
    dialog
      .querySelector('[data-testid="budget-dialog-name"]')!
      .dispatchEvent(new Event('input'));
    (dialog.querySelector('[data-testid="budget-dialog-save"]') as HTMLButtonElement).click();

    const revised = { ...BUDGETS[0], name: 'Budget 2026 rivisto' };
    await vi.waitFor(() => {
      const patch = http.expectOne('/api/v1/owned/budgets/1');
      expect(patch.request.method).toBe('PATCH');
      expect(patch.request.body).toEqual({
        name: 'Budget 2026 rivisto',
        start_date: '2026-01-01',
        end_date: '2026-12-31',
      });
      patch.flush(revised);
      flushLoad([revised, BUDGETS[1]]);
    });
    fixture.detectChanges();
    expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
      'Budget aggiornato.',
    );
  });

  it('deletes a budget through the D11 confirm', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="budget-delete"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain('Budget test 2026');

    (dialog!.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne('/api/v1/owned/budgets/1')
        .flush(null, { status: 204, statusText: 'No Content' });
    });
    // The selection drops: the reload lands on the remaining budget.
    await vi.waitFor(() => {
      flushLoad([BUDGETS[1]], VARIANCE_2);
    });
    fixture.detectChanges();
    expect(rows(root).length).toBe(1);
    expect(root.textContent).toContain('Supermercato');
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    });
  });

  it('adds a plan line through the item dialog', async () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="budget-item-new"]')!.click();
    fixture.detectChanges();
    const dialog = document
      .querySelector('[data-testid="budget-item-dialog-monthly"]')!
      .closest('mat-dialog-container')!;

    (dialog.querySelector('[data-testid="budget-item-dialog-monthly"]') as HTMLInputElement).value =
      '120.5';
    dialog
      .querySelector('[data-testid="budget-item-dialog-monthly"]')!
      .dispatchEvent(new Event('input'));
    (dialog.querySelector('[data-testid="budget-item-dialog-occasional"]') as HTMLInputElement).value =
      '10';
    dialog
      .querySelector('[data-testid="budget-item-dialog-occasional"]')!
      .dispatchEvent(new Event('input'));
    (dialog.querySelector('[data-testid="budget-item-dialog-save"]') as HTMLButtonElement).click();

    // The save click only *schedules* the API call (afterClosed →
    // subscribe), so the POST lands inside vi.waitFor.
    await vi.waitFor(() => {
      const post = http.expectOne('/api/v1/owned/budget-items');
      expect(post.request.method).toBe('POST');
      expect(post.request.body).toEqual({
        budget_id: 1,
        category_id: null,
        monthly: 120.5,
        occasional: 10,
      });
      post.flush(item({ id: 13, budget_id: 1, monthly: 120.5, occasional: 10 }));
      flushLoad(
        BUDGETS.map((b) =>
          b.id === 1
            ? { ...b, items: [...b.items, item({ id: 13, budget_id: 1, monthly: 120.5, occasional: 10 })] }
            : b,
        ),
      );
    });
    fixture.detectChanges();
    expect(rows(root).length).toBe(3);
  });

  it('deletes a plan line through the confirm', async () => {
    const { fixture, root } = render();
    const row = Array.from(rows(root)).find((candidate) =>
      candidate.getAttribute('data-id') === '10',
    )!;
    row.querySelector<HTMLButtonElement>('[data-testid="budget-item-delete"]')!.click();
    fixture.detectChanges();
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    expect(dialog.textContent).toContain('Alimentari');

    (dialog.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      http
        .expectOne('/api/v1/owned/budget-items/10')
        .flush(null, { status: 204, statusText: 'No Content' });
    });
    await vi.waitFor(() => {
      flushLoad([
        { ...BUDGETS[0], items: [BUDGETS[0].items[1]] },
        BUDGETS[1],
      ]);
    });
    fixture.detectChanges();
    expect(rows(root).length).toBe(1);
  });

  it('shows the empty states when nothing exists', () => {
    const fixture = TestBed.createComponent(BudgetComponent);
    const b = http.expectOne('/api/v1/owned/budgets');
    const c = http.expectOne('/api/v1/owned/categories');
    b.flush([]);
    c.flush(CATEGORIES);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="budget-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="budget-new"]')).toBeTruthy();

    // A budget without lines: the items empty state, no table.
    const fixture2 = TestBed.createComponent(BudgetComponent);
    const b2 = http.expectOne('/api/v1/owned/budgets');
    const c2 = http.expectOne('/api/v1/owned/categories');
    b2.flush([budget({ id: 9, name: 'Senza righe' })]);
    c2.flush(CATEGORIES);
    // The selection lands on id 9, so its variance report is requested.
    http.expectOne('/api/v1/owned/budgets/9/variance').flush({
      budget_id: 9,
      start_date: null,
      end_date: null,
      months: null,
      items: [],
      planned_total: null,
      actual_total: null,
      variance_total: null,
    });
    fixture2.detectChanges();
    const root2 = fixture2.nativeElement as HTMLElement;
    expect(root2.querySelector('[data-testid="budget-items-empty"]')).toBeTruthy();
    expect(root2.querySelector('[data-testid="budget-total-row"]')).toBeNull();
  });

  it('surfaces a load error with a retry', async () => {
    const fixture = TestBed.createComponent(BudgetComponent);
    // Grab both handles first; the forkJoin cancels the pending sibling
    // when one errors — flush categories before the failing budgets.
    const b = http.expectOne('/api/v1/owned/budgets');
    const c = http.expectOne('/api/v1/owned/categories');
    c.flush(CATEGORIES);
    b.flush(null, { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="budget-error"]')).toBeTruthy();

    root.querySelector<HTMLButtonElement>('[data-testid="budget-error"] button')!.click();
    await vi.waitFor(() => {
      flushLoad();
    });
    fixture.detectChanges();
    expect(rows(root).length).toBe(2);
  });
});

// --- Budget dialog --------------------------------------------------------------

describe('BudgetDialogComponent', () => {
  function setup(data: BudgetDialogData) {
    const closed: { input?: unknown }[] = [];
    TestBed.configureTestingModule({
      imports: [BudgetDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        {
          provide: MatDialogRef<BudgetDialogComponent>,
          useValue: { close: (result?: unknown) => closed.push({ input: result }) },
        },
      ],
    });
    const fixture = TestBed.createComponent(BudgetDialogComponent);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement, closed };
  }

  it('saves a trimmed BudgetInput (empty name = null)', () => {
    const { root, closed } = setup({ budget: null });
    const nameInput = root.querySelector<HTMLInputElement>('[data-testid="budget-dialog-name"]')!;
    nameInput.value = '  Feste  ';
    nameInput.dispatchEvent(new Event('input'));
    root.querySelector<HTMLButtonElement>('[data-testid="budget-dialog-save"]')!.click();
    expect(closed.length).toBe(1);
    expect((closed[0].input as { input: BudgetInput }).input).toEqual({
      name: 'Feste',
      start_date: null,
      end_date: null,
    });
  });

  it('blocks an end date before the start and flags the error', () => {
    const { fixture, root, closed } = setup({ budget: null });
    const start = root.querySelector<HTMLInputElement>('[data-testid="budget-dialog-start"]')!;
    start.value = '2026-06-01';
    start.dispatchEvent(new Event('input'));
    const end = root.querySelector<HTMLInputElement>('[data-testid="budget-dialog-end"]')!;
    end.value = '2026-05-01';
    end.dispatchEvent(new Event('input'));
    root.querySelector<HTMLButtonElement>('[data-testid="budget-dialog-save"]')!.click();
    fixture.detectChanges();
    expect(closed.length).toBe(0);
    expect(root.textContent).toContain('data di fine');
  });

  it('edits an existing budget: the form starts from it', () => {
    const { root, closed } = setup({ budget: BUDGETS[0] });
    expect(root.textContent).toContain('Modifica budget');
    expect((root.querySelector('[data-testid="budget-dialog-name"]') as HTMLInputElement).value).toBe(
      'Budget test 2026',
    );
    root.querySelector<HTMLButtonElement>('[data-testid="budget-dialog-save"]')!.click();
    expect((closed[0].input as { input: BudgetInput }).input).toEqual({
      name: 'Budget test 2026',
      start_date: '2026-01-01',
      end_date: '2026-12-31',
    });
  });
});

// --- Budget line dialog -----------------------------------------------------------

describe('BudgetItemDialogComponent', () => {
  function setup(data: BudgetItemDialogData) {
    const closed: { input?: unknown }[] = [];
    TestBed.configureTestingModule({
      imports: [BudgetItemDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        {
          provide: MatDialogRef<BudgetItemDialogComponent>,
          useValue: { close: (result?: unknown) => closed.push({ input: result }) },
        },
      ],
    });
    const fixture = TestBed.createComponent(BudgetItemDialogComponent);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement, closed };
  }

  const blankData: BudgetItemDialogData = {
    item: null,
    budgetId: 1,
    categories: CATEGORIES,
  };

  it('saves a BudgetItemInput carrying the budget handle', () => {
    const { root, closed } = setup(blankData);
    const monthly = root.querySelector<HTMLInputElement>('[data-testid="budget-item-dialog-monthly"]')!;
    monthly.value = '42.5';
    monthly.dispatchEvent(new Event('input'));
    const occasional = root.querySelector<HTMLInputElement>('[data-testid="budget-item-dialog-occasional"]')!;
    occasional.value = '5';
    occasional.dispatchEvent(new Event('input'));
    root.querySelector<HTMLButtonElement>('[data-testid="budget-item-dialog-save"]')!.click();
    expect(closed.length).toBe(1);
    expect((closed[0].input as { input: BudgetItemInput }).input).toEqual({
      budget_id: 1,
      category_id: null,
      monthly: 42.5,
      occasional: 5,
    });
  });

  it('blocks negative plan amounts and flags the errors', () => {
    const { fixture, root, closed } = setup(blankData);
    const monthly = root.querySelector<HTMLInputElement>('[data-testid="budget-item-dialog-monthly"]')!;
    monthly.value = '-5';
    monthly.dispatchEvent(new Event('input'));
    root.querySelector<HTMLButtonElement>('[data-testid="budget-item-dialog-save"]')!.click();
    fixture.detectChanges();
    expect(closed.length).toBe(0);
    expect(root.textContent).toContain('piano mensile');
  });

  it('edits an existing line: the form starts from it', () => {
    const { root, closed } = setup({ ...blankData, item: BUDGETS[0].items[0] });
    expect((root.querySelector('[data-testid="budget-item-dialog-monthly"]') as HTMLInputElement).value).toBe(
      '300',
    );
    root.querySelector<HTMLButtonElement>('[data-testid="budget-item-dialog-save"]')!.click();
    expect((closed[0].input as { input: BudgetItemInput }).input).toEqual({
      budget_id: 1,
      category_id: 3,
      monthly: 300,
      occasional: 0,
    });
  });
});