import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  provideZonelessChangeDetection,
  WritableSignal,
} from '@angular/core';
import { ActivatedRoute, provideRouter } from '@angular/router';
import {
  MAT_DIALOG_DATA,
  MatDialogRef,
} from '@angular/material/dialog';

import {
  adjacentIso,
  MonthAnchor,
  ViewMode,
} from '../../core/calendar';
import {
  CashFlowProjection,
  OwnedAccount,
  OwnedCategory,
  OwnedClassification,
  OwnedClassificationItem,
  OwnedOccurrence,
  OwnedPayee,
  OwnedRecurrence,
  OwnedTransaction,
} from '../../core/models';
import {
  isoPlusDays,
  ScheduleComponent,
  todayIso,
} from './schedule.component';
import {
  RecurrenceDialogComponent,
  RecurrenceDialogData,
} from './recurrence-dialog.component';

// --- Fixtures ---------------------------------------------------------------

function account(overrides: Partial<OwnedAccount> & Pick<OwnedAccount, 'id' | 'name'>): OwnedAccount {
  return {
    source_id: overrides.id,
    currency_id: 1,
    currency_owned_id: 1,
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

function category(overrides: Partial<OwnedCategory> & Pick<OwnedCategory, 'id' | 'name'>): OwnedCategory {
  return { source_id: null, parent_id: null, level: 0, tax: false, group_id: null, transaction_count: 0, ...overrides };
}

function payee(overrides: Partial<OwnedPayee> & Pick<OwnedPayee, 'id' | 'name'>): OwnedPayee {
  return { source_id: null, hidden: false, transaction_count: 0, ...overrides };
}

function recurrence(
  overrides: Partial<OwnedRecurrence> & Pick<OwnedRecurrence, 'id'>,
): OwnedRecurrence {
  return {
    source_id: 1000 + overrides.id,
    account_id: 1,
    account_name: 'Conto Test',
    currency_iso: 'EUR',
    category_id: null,
    category_name: null,
    payee_id: 1,
    payee_name: 'Datore Test',
    amount: 1500,
    vat: null,
    memo: null,
    frequency: 'monthly',
    start_date: '2026-02-01',
    end_date: null,
    paused: false,
    ...overrides,
  };
}

function occurrence(
  overrides: Partial<OwnedOccurrence> & Pick<OwnedOccurrence, 'id' | 'due_date'>,
): OwnedOccurrence {
  return {
    recurrence_id: 1,
    status: 'pending',
    transaction_id: null,
    account_id: 1,
    account_name: 'Conto Test',
    currency_iso: 'EUR',
    category_name: null,
    payee_name: 'Datore Test',
    amount: 1500,
    memo: null,
    frequency: 'monthly',
    paused: false,
    category_id: null,
    payee_id: null,
    estimated: false,
    ...overrides,
  };
}

// Distinct balances: the agenda's selection context shows the account's
// CURRENT balance (issue #32), so the two accounts must not tie.
const ACCOUNTS: OwnedAccount[] = [
  account({ id: 1, name: 'Conto Test', balance: 1000 }),
  account({ id: 2, name: 'Altro Conto', balance: 2500 }),
];

const CATEGORIES: OwnedCategory[] = [category({ id: 3, name: 'Stipendio', source_id: 12 })];
const PAYEES: OwnedPayee[] = [payee({ id: 1, name: 'Datore Test', source_id: 101 })];
// Issue #33: the reused transaction dialog needs the classification
// vocabulary — empty is a valid (honest) vocabulary.
const CLASSIFICATIONS: OwnedClassification[] = [];
const CLASSIFICATION_ITEMS: OwnedClassificationItem[] = [];

const RECURRENCES: OwnedRecurrence[] = [
  recurrence({ id: 1 }),
  recurrence({ id: 2, frequency: 'yearly', amount: -10, start_date: '2026-04-20', payee_name: null, memo: 'investimento' }),
];

const OCCURRENCES: OwnedOccurrence[] = [
  occurrence({ id: 11, due_date: '2026-11-01' }),
  occurrence({ id: 12, due_date: '2027-01-01' }),
  occurrence({ id: 13, due_date: '2026-10-01', status: 'recorded', transaction_id: 50 }),
];

const TRANSACTION: OwnedTransaction = {
  id: 50,
  source_id: null,
  account_id: 1,
  account_name: 'Conto Test',
  currency_iso: 'EUR',
  category_id: null,
  category_name: null,
  payee_id: 1,
  payee_name: 'Datore Test',
  date: '2026-11-01',
  amount: 1500,
  vat: null,
  memo: null,
  status: 'uncleared',
  transfer: null,
    classification_1_id: null,
    classification_2_id: null,
};

const PROJECTION: CashFlowProjection = {
  account_id: 1,
  account_name: 'Conto Test',
  currency_iso: 'EUR',
  from: '2026-11-01',
  to: '2027-01-30',
  opening: 1000,
  items: [
    { due_date: '2026-12-01', recurrence_id: 1, amount: 1500 },
    { due_date: null, recurrence_id: null, amount: -120 },
  ],
  closing: 2380,
};

// --- Pure helpers -------------------------------------------------------------

describe('todayIso / isoPlusDays', () => {
  it('formats the given date as ISO and shifts by days', () => {
    const now = new Date('2026-12-26T12:00:00Z');
    expect(todayIso(now)).toBe('2026-12-26');
    expect(isoPlusDays(5, now)).toBe('2026-12-31');
    expect(isoPlusDays(6, now)).toBe('2027-01-01');
  });
});

// --- Schedule page --------------------------------------------------------------

describe('ScheduleComponent', () => {
  let http: HttpTestingController;
  /** Query params the deep link would carry (empty = no deep link). */
  let routeParams: Record<string, string | null> = {};

  beforeEach(() => {
    localStorage.clear();
    routeParams = {};
    TestBed.configureTestingModule({
      imports: [ScheduleComponent, HttpClientTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        // The agenda's routerLink anchors (issue #32) need a Router;
        // the ActivatedRoute stub below (the deep-link family) wins.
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

  /** Flushes the seven load() GETs (all handles grabbed before
   *  flushing — the cancelled-siblings family, issue #33 grew it). */
  function flushLoad(
    recurrences: OwnedRecurrence[] = RECURRENCES,
    occurrences: OwnedOccurrence[] = OCCURRENCES,
  ): void {
    const r = http.expectOne('/api/v1/owned/recurrences');
    const o = http.expectOne('/api/v1/owned/occurrences');
    const a = http.expectOne('/api/v1/owned/accounts');
    const c = http.expectOne('/api/v1/owned/categories');
    const p = http.expectOne('/api/v1/owned/payees');
    const cl = http.expectOne('/api/v1/owned/classifications');
    const ci = http.expectOne('/api/v1/owned/classification-items');
    r.flush(recurrences);
    o.flush(occurrences);
    a.flush(ACCOUNTS);
    c.flush(CATEGORIES);
    p.flush(PAYEES);
    cl.flush(CLASSIFICATIONS);
    ci.flush(CLASSIFICATION_ITEMS);
  }

  function render(occurrences: OwnedOccurrence[] = OCCURRENCES) {
    const fixture = TestBed.createComponent(ScheduleComponent);
    flushLoad(RECURRENCES, occurrences);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  function rows(root: HTMLElement, testId: string): NodeListOf<Element> {
    return root.querySelectorAll(`[data-testid="${testId}"]`);
  }

  it('renders rules with frequency badges and amounts', () => {
    const { root } = render();
    const ruleRows = rows(root, 'schedule-rule-row');
    expect(ruleRows.length).toBe(2);
    expect(ruleRows[0].textContent).toContain('Conto Test');
    expect(ruleRows[0].textContent).toContain('Datore Test');
    expect(ruleRows[0].querySelector('[data-testid="xm-badge"]')?.textContent).toContain('Mensile');
    expect(ruleRows[1].textContent).toContain('Annuale');
    // The period column shows the open-ended label.
    expect(ruleRows[0].textContent).toContain('senza fine');
  });

  it('hides recorded occurrences by default; the persisted toggle shows them', () => {
    const { fixture, root } = render();
    const occRows = rows(root, 'schedule-occurrence-row');
    expect(occRows.length).toBe(2);
    expect(root.textContent).not.toContain('Registrata');

    root.querySelector<HTMLInputElement>('[data-testid="schedule-show-recorded"] input')!.click();
    fixture.detectChanges();
    TestBed.flushEffects();
    expect(localStorage.getItem('schedule.showRecorded')).toBe('true');

    // A re-created page (reload) comes back with the toggle applied.
    const second = TestBed.createComponent(ScheduleComponent);
    flushLoad();
    second.detectChanges();
    const reloaded = second.nativeElement as HTMLElement;
    expect(rows(reloaded, 'schedule-occurrence-row').length).toBe(3);
    expect(reloaded.textContent).toContain('Registrata');
  });

  it('records an occurrence: POST, then the reload shows it recorded', () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="schedule-record"]')!.click();
    const recordReq = http.expectOne('/api/v1/owned/occurrences/11/record');
    expect(recordReq.request.method).toBe('POST');
    recordReq.flush(TRANSACTION);
    // Recorded rows are hidden by default — turn the toggle on first.
    const component = fixture.componentInstance as unknown as {
      showRecorded: { set: (value: boolean) => void };
    };
    component.showRecorded.set(true);
    flushLoad(RECURRENCES, [
      occurrence({ id: 11, due_date: '2026-11-01', status: 'recorded', transaction_id: 50 }),
      occurrence({ id: 12, due_date: '2027-01-01' }),
    ]);
    fixture.detectChanges();
    const recorded = Array.from(rows(root, 'schedule-occurrence-row')).find((row) =>
      row.textContent?.includes('2026-11-01'),
    );
    expect(recorded?.getAttribute('data-status')).toBe('recorded');
    expect(recorded?.querySelector('[data-testid="schedule-record"]')).toBeNull();
  });

  // --- Issue #34: review before posting ------------------------------------

  it('«Revisiona» opens a pre-filled review; saving PATCHes the whole review with confirmed', async () => {
    const { fixture, root } = render([
      occurrence({ id: 11, due_date: '2026-11-01', estimated: true }),
      occurrence({ id: 12, due_date: '2027-01-01' }),
    ]);
    root.querySelector<HTMLButtonElement>('[data-testid="schedule-review"]')!.click();
    fixture.detectChanges();

    // The dialog renders into document.body (the overlay family).
    const dialog = document.querySelector('app-occurrence-review-dialog')!;
    expect(
      dialog.querySelector('[data-testid="review-dialog-title"]')?.textContent,
    ).toContain('Revisiona scadenza');
    expect(dialog.querySelector('[data-testid="review-estimated-hint"]')).toBeTruthy();
    expect(dialog.querySelector('[data-testid="review-scope-hint"]')).toBeTruthy();
    expect(dialog.querySelector<HTMLInputElement>('[data-testid="review-date"]')!.value).toBe(
      '2026-11-01',
    );
    expect(dialog.querySelector<HTMLInputElement>('[data-testid="review-amount"]')!.value).toBe(
      '1500',
    );

    // Adjust the amount and confirm — afterClosed SCHEDULES the PATCH
    // (the D11 family): the grab lives inside a waitFor.
    const amount = dialog.querySelector<HTMLInputElement>('[data-testid="review-amount"]')!;
    amount.value = '99.99';
    amount.dispatchEvent(new Event('input'));
    dialog.querySelector<HTMLButtonElement>('[data-testid="review-save"]')!.click();
    fixture.detectChanges();

    await vi.waitFor(() => {
      const patch = http.expectOne((req) => req.method === 'PATCH');
      expect(patch.request.body).toEqual({
        due_date: '2026-11-01',
        amount: 99.99,
        account_id: 1,
        category_id: null,
        payee_id: null,
        memo: '',
        confirmed: true,
      });
      patch.flush(
        occurrence({ id: 11, due_date: '2026-11-01', amount: 99.99, estimated: false }),
      );
    });

    // The review announces itself and reloads the page.
    flushLoad(RECURRENCES, [
      occurrence({ id: 11, due_date: '2026-11-01', amount: 99.99, estimated: false }),
      occurrence({ id: 12, due_date: '2027-01-01' }),
    ]);
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('mat-snack-bar-container')?.textContent).toContain(
        'Scadenza revisionata',
      );
    });
  });

  it('a record POST in flight disables the button — one click, one transaction', () => {
    const { fixture, root } = render();
    const recordBtn = root.querySelector<HTMLButtonElement>('[data-testid="schedule-record"]')!;
    recordBtn.click();
    const post = http.expectOne('/api/v1/owned/occurrences/11/record');
    expect(post.request.method).toBe('POST');
    fixture.detectChanges();
    expect(recordBtn.hasAttribute('disabled')).toBe(true);

    // A second click while the POST is in flight fires nothing (the
    // component guard AND the disabled attribute): the consumed POST
    // leaves `open` empty, and a stray second POST would show up here.
    recordBtn.click();
    fixture.detectChanges();
    expect(http.match(() => true).length).toBe(0);

    post.flush(TRANSACTION);
    flushLoad(RECURRENCES, [
      occurrence({ id: 11, due_date: '2026-11-01', status: 'recorded', transaction_id: 50 }),
      occurrence({ id: 12, due_date: '2027-01-01' }),
    ]);
    fixture.detectChanges();
    expect(http.match(() => true).length).toBe(0);
  });

  it('a one-off rule shows its single date as the period', () => {
    const fixture = TestBed.createComponent(ScheduleComponent);
    flushLoad(
      [
        recurrence({
          id: 3,
          frequency: 'once',
          start_date: '2027-03-01',
          end_date: null,
          payee_name: null,
          memo: 'una tantum',
        }),
      ],
      [],
    );
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const ruleRow = root.querySelector('[data-testid="schedule-rule-row"]')!;
    expect(ruleRow.querySelector('.period-cell')?.textContent).toBe('2027-03-01');
    expect(ruleRow.textContent).toContain('Una tantum');
  });

  it('highlights the deep-linked occurrence (dashboard reminders, issue #15)', async () => {
    // The reminders card deep-links `/schedule?occurrence=<id>`: the
    // row scrolls into view and keeps a highlight class. The lookup
    // runs in a microtask after the signal writes, so the assertion
    // waits one tick.
    routeParams = { occurrence: '12' };
    const { root } = render();
    const row = Array.from(rows(root, 'schedule-occurrence-row')).find(
      (candidate) => candidate.getAttribute('data-id') === '12',
    );
    expect(row).toBeTruthy();
    await vi.waitFor(() => {
      expect(row!.classList.contains('occurrence-row--linked')).toBe(true);
    });
  });

  it('skips a pending occurrence (PATCH status) and restores it', () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="schedule-skip"]')!.click();
    const patch = http.expectOne('/api/v1/owned/occurrences/11');
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({ status: 'skipped' });
    patch.flush(occurrence({ id: 11, due_date: '2026-11-01', status: 'skipped' }));
    flushLoad(RECURRENCES, [
      occurrence({ id: 11, due_date: '2026-11-01', status: 'skipped' }),
      occurrence({ id: 12, due_date: '2027-01-01' }),
    ]);
    fixture.detectChanges();
    const skipped = Array.from(rows(root, 'schedule-occurrence-row')).find((row) =>
      row.textContent?.includes('2026-11-01'),
    );
    expect(skipped?.getAttribute('data-status')).toBe('skipped');
    expect(skipped?.querySelector('[data-testid="schedule-restore"]')).toBeTruthy();

    // Restore flips back to pending.
    skipped!.querySelector<HTMLButtonElement>('[data-testid="schedule-restore"]')!.click();
    const restore = http.expectOne('/api/v1/owned/occurrences/11');
    expect(restore.request.body).toEqual({ status: 'pending' });
    restore.flush(occurrence({ id: 11, due_date: '2026-11-01' }));
    flushLoad();
    fixture.detectChanges();
    expect(root.textContent).toContain('Da registrare');
  });

  it('pauses a rule: the badge appears and the schedule empties', () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="schedule-pause"]')!.click();
    const pause = http.expectOne('/api/v1/owned/recurrences/1/pause');
    expect(pause.request.method).toBe('POST');
    pause.flush(recurrence({ id: 1, paused: true }));
    flushLoad([recurrence({ id: 1, paused: true }), RECURRENCES[1]], []);
    fixture.detectChanges();
    const pausedRow = Array.from(rows(root, 'schedule-rule-row')).find((row) =>
      row.getAttribute('data-id') === '1',
    );
    expect(pausedRow?.getAttribute('data-paused')).toBe('true');
    expect(pausedRow?.textContent).toContain('In pausa');
    expect(pausedRow?.querySelector('[data-testid="schedule-resume"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="schedule-occurrences-empty"]')).toBeTruthy();
  });

  it('filters occurrences by account', () => {
    const { fixture, root } = render();
    const component = fixture.componentInstance as unknown as {
      accountFilter: { set: (value: number | null) => void };
    };
    component.accountFilter.set(2);
    fixture.detectChanges();
    expect(rows(root, 'schedule-occurrence-row').length).toBe(0);
    expect(root.querySelector('[data-testid="schedule-occurrences-empty"]')).toBeTruthy();
  });

  it('computes the cash projection (BIL-002)', () => {
    const { fixture, root } = render();
    root.querySelector<HTMLButtonElement>('[data-testid="projection-compute"]')!.click();
    const req = http.expectOne(
      (request) =>
        request.url === '/api/v1/owned/projection' &&
        request.params.get('account') === '1' &&
        request.params.get('from') !== null &&
        request.params.get('to') !== null,
    );
    expect(req.request.method).toBe('GET');
    req.flush(PROJECTION);
    fixture.detectChanges();
    const result = root.querySelector('[data-testid="projection-result"]')!;
    expect(result.textContent).toContain('Saldo iniziale');
    expect(result.textContent).toContain('Saldo finale');
    expect(result.querySelectorAll('[data-testid="projection-item"]').length).toBe(2);
    // The aggregate row is labelled, the occurrence keeps its due date.
    expect(result.textContent).toContain('2026-12-01');
    expect(result.textContent).toContain('Altri movimenti del periodo');
  });

  it('deep link: opens the prefilled dialog from the register row', () => {
    routeParams = {
      recurrenceFrom: '50',
      account: '1',
      amount: '1500',
      memo: 'stipendio',
      category: '3',
      payee: '1',
      date: '2026-11-01',
    };
    const fixture = TestBed.createComponent(ScheduleComponent);
    flushLoad();
    fixture.detectChanges();
    // The dialog renders into the overlay (document.body), not the fixture.
    const hint = document.querySelector('[data-testid="recurrence-dialog-prefill"]');
    expect(hint).toBeTruthy();
    const dialogRoot = document.querySelector('[data-testid="recurrence-dialog-title"]');
    expect(dialogRoot?.textContent).toContain('Nuova regola ricorrente');
    // The prefilled values reached the form controls.
    const amountInput = document.querySelector<HTMLInputElement>('[data-testid="dialog-amount"]');
    expect(amountInput?.value).toBe('1500');
    const memoInput = document.querySelector<HTMLInputElement>('[data-testid="dialog-memo"]');
    expect(memoInput?.value).toBe('stipendio');
  });

  it('shows the empty states when nothing exists', () => {
    const fixture = TestBed.createComponent(ScheduleComponent);
    flushLoad([], []);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="schedule-rules-empty"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="schedule-occurrences-empty"]')).toBeTruthy();
  });

  // -- Agenda (issue #32) --------------------------------------------------

  /** The occurrence row ids sitting under a group heading (the
   *  headings and the rows are sibling `<tr>`s of one table). */
  function groupRows(root: HTMLElement, key: string): string[] {
    const heading = root.querySelector(`[data-testid="agenda-group-${key}"]`);
    if (heading === null) return [];
    const ids: string[] = [];
    let node: Element | null = heading.nextElementSibling;
    while (node !== null && !node.matches('[data-testid^="agenda-group-"]')) {
      if (node.matches('[data-testid="schedule-occurrence-row"]')) {
        ids.push(node.getAttribute('data-id') ?? '');
      }
      node = node.nextElementSibling;
    }
    return ids;
  }

  function rowWith(root: HTMLElement, id: string): HTMLElement {
    return Array.from(rows(root, 'schedule-occurrence-row')).find(
      (candidate) => candidate.getAttribute('data-id') === id,
    ) as HTMLElement;
  }

  function setHorizon(fixture: { componentInstance: unknown }, value: string): void {
    (fixture.componentInstance as unknown as {
      horizon: { set: (value: string) => void };
    }).horizon.set(value);
  }

  it('groups the agenda: overdue first, upcoming, recorded behind the toggle', () => {
    const { fixture, root } = render();
    expect(root.querySelector('[data-testid="agenda-group-overdue"]')?.textContent).toContain(
      'Scaduti',
    );
    expect(groupRows(root, 'overdue')).toEqual(['11']);
    expect(groupRows(root, 'upcoming')).toEqual(['12']);
    expect(root.querySelector('[data-testid="agenda-group-recorded"]')).toBeNull();

    root
      .querySelector<HTMLInputElement>('[data-testid="schedule-show-recorded"] input')!
      .click();
    fixture.detectChanges();
    expect(
      root.querySelector('[data-testid="agenda-group-recorded"]')?.textContent,
    ).toContain('Registrati');
    expect(groupRows(root, 'recorded')).toEqual(['13']);
  });

  it('bounds upcoming/recorded by the horizon; "all" lifts the bound', () => {
    const items = [
      ...OCCURRENCES,
      occurrence({ id: 14, due_date: '2027-06-01' }),
    ];
    const { fixture, root } = render(items);
    // Default horizon "1m": the June item is outside the window.
    expect(groupRows(root, 'upcoming')).toEqual(['12']);

    setHorizon(fixture, 'all');
    fixture.detectChanges();
    expect(groupRows(root, 'upcoming')).toEqual(['12', '14']);

    setHorizon(fixture, '3m');
    fixture.detectChanges();
    expect(groupRows(root, 'upcoming')).toEqual(['12']);
  });

  it('seeds the horizon from ?horizon= and falls back on an unknown key', () => {
    const items = [...OCCURRENCES, occurrence({ id: 14, due_date: '2027-06-01' })];
    routeParams = { horizon: 'all' };
    const first = TestBed.createComponent(ScheduleComponent);
    flushLoad(RECURRENCES, items);
    first.detectChanges();
    expect(groupRows(first.nativeElement as HTMLElement, 'upcoming')).toEqual([
      '12',
      '14',
    ]);

    // An unknown key (an older build's storage or a bad link) keeps
    // the default: the membership validator rejects it.
    routeParams = { horizon: '1y' };
    const second = TestBed.createComponent(ScheduleComponent);
    flushLoad(RECURRENCES, items);
    second.detectChanges();
    expect(groupRows(second.nativeElement as HTMLElement, 'upcoming')).toEqual(['12']);
  });

  it('selecting an item shows its account current balance; switching accounts switches the balance', () => {
    const items = [
      ...OCCURRENCES,
      occurrence({ id: 15, due_date: '2027-01-02', account_id: 2, account_name: 'Altro Conto', amount: -200 }),
    ];
    const { fixture, root } = render(items);
    // Click selection AND keyboard selection (Enter).
    rowWith(root, '12').click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="agenda-context"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="agenda-context"]')?.textContent).toContain(
      'Saldo attuale',
    );
    expect(root.querySelector('[data-testid="agenda-context"]')?.textContent).toContain(
      'Conto Test',
    );
    expect(
      root.querySelector('[data-testid="agenda-balance"]')?.textContent,
    ).toContain("1'000");

    rowWith(root, '15').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    expect(
      root.querySelector('[data-testid="agenda-context"]')?.textContent,
    ).toContain('Altro Conto');
    expect(
      root.querySelector('[data-testid="agenda-balance"]')?.textContent,
    ).toContain("2'500");
    expect(rowWith(root, '15').getAttribute('data-selected')).toBe('true');
  });

  it('the context panel links the payee, the ledger entry and the forecast', () => {
    const { fixture, root } = render();
    // Recorded item → the ledger link (the transaction is dated at the
    // due date, so the window finds it exactly).
    (
      fixture.componentInstance as unknown as {
        showRecorded: { set: (value: boolean) => void };
      }
    ).showRecorded.set(true);
    fixture.detectChanges();
    rowWith(root, '13').click();
    fixture.detectChanges();
    const ledger = root.querySelector<HTMLAnchorElement>('[data-testid="agenda-ledger"]');
    expect(ledger?.getAttribute('href')).toContain('/transactions');
    expect(ledger?.getAttribute('href')).toContain('account=1');
    expect(ledger?.getAttribute('href')).toContain('from=2026-10-01');
    expect(ledger?.getAttribute('href')).toContain('to=2026-10-01');
    const payee = root.querySelector<HTMLAnchorElement>('[data-testid="agenda-payee"]');
    expect(payee?.getAttribute('href')).toContain('/categories');
    expect(payee?.getAttribute('href')).toContain('payee=');

    // Forecast: the projection takes the SELECTED item's account (2).
    const items = [
      occurrence({ id: 15, due_date: '2027-01-02', account_id: 2, account_name: 'Altro Conto' }),
    ];
    const second = TestBed.createComponent(ScheduleComponent);
    flushLoad(RECURRENCES, items);
    second.detectChanges();
    const secondRoot = second.nativeElement as HTMLElement;
    rowWith(secondRoot, '15').click();
    second.detectChanges();
    secondRoot
      .querySelector<HTMLButtonElement>('[data-testid="agenda-forecast"]')!
      .click();
    const req = http.expectOne(
      (request) =>
        request.url === '/api/v1/owned/projection' && request.params.get('account') === '2',
    );
    req.flush({ ...PROJECTION, account_id: 2, account_name: 'Altro Conto' });
    second.detectChanges();
    expect(secondRoot.querySelector('[data-testid="projection-result"]')).toBeTruthy();
  });

  it('distinguishes incoming and outgoing with text and icon direction', () => {
    const items = [
      occurrence({ id: 16, due_date: '2027-01-03', amount: -200 }),
      occurrence({ id: 17, due_date: '2027-01-04', amount: 300 }),
    ];
    const { root } = render(items);
    const out = rowWith(root, '16').querySelector('[data-direction]')!;
    expect(out.getAttribute('data-direction')).toBe('out');
    expect(out.textContent).toContain('Pagamento');
    const inc = rowWith(root, '17').querySelector('[data-direction]')!;
    expect(inc.getAttribute('data-direction')).toBe('in');
    expect(inc.textContent).toContain('Incasso');
  });

  // -- Calendar view (issue #33) -------------------------------------------

  /** The component's protected calendar surface (the intersection-cast
   *  pattern — #19's ReportsInternal family). */
  type ScheduleInternal = ScheduleComponent & {
    calendarAnchor: WritableSignal<MonthAnchor>;
    accountFilter: WritableSignal<number | null>;
    viewMode: WritableSignal<ViewMode>;
    selectedDay: WritableSignal<string | null>;
  };

  function castInternal(fixture: { componentInstance: unknown }): ScheduleInternal {
    return fixture.componentInstance as unknown as ScheduleInternal;
  }

  /** Switches the schedule to the calendar view. */
  function switchToCalendar(
    fixture: { componentInstance: unknown; detectChanges(): void },
    root: HTMLElement,
  ): void {
    root
      .querySelector<HTMLButtonElement>('[data-testid="schedule-view-calendar"]')!
      .click();
    fixture.detectChanges();
  }

  function dayCell(root: HTMLElement, iso: string): HTMLElement {
    return root.querySelector(
      `[data-testid="calendar-day"][data-iso="${iso}"]`,
    ) as HTMLElement;
  }

  it('switches between the agenda list and the calendar, persisting the choice', () => {
    const { fixture, root } = render();
    expect(castInternal(fixture).viewMode()).toBe('list');
    expect(rows(root, 'schedule-occurrence-row').length).toBe(2);
    expect(rows(root, 'calendar-grid').length).toBe(0);

    switchToCalendar(fixture, root);
    expect(rows(root, 'calendar-grid').length).toBe(1);
    expect(rows(root, 'schedule-occurrence-row').length).toBe(0);

    // The ADR-017 write-back effect is anchored to the service injector.
    TestBed.flushEffects();
    expect(localStorage.getItem('schedule.viewMode')).toBe('"calendar"');

    // A re-created page (reload) comes back in the persisted view.
    const second = TestBed.createComponent(ScheduleComponent);
    flushLoad();
    second.detectChanges();
    expect(rows(second.nativeElement as HTMLElement, 'calendar-grid').length).toBe(1);

    // …and switching back works the same way.
    root
      .querySelector<HTMLButtonElement>('[data-testid="schedule-view-list"]')!
      .click();
    fixture.detectChanges();
    expect(rows(root, 'calendar-grid').length).toBe(0);
    expect(rows(root, 'schedule-occurrence-row').length).toBe(2);
  });

  it('renders the Monday-first grid, leap February included', () => {
    const { fixture, root } = render();
    switchToCalendar(fixture, root);
    castInternal(fixture).calendarAnchor.set({ year: 2024, month: 2 });
    fixture.detectChanges();

    expect(
      root.querySelector('[data-testid="calendar-month"]')?.textContent,
    ).toContain('Febbraio 2024');
    const headers = Array.from(root.querySelectorAll('.calendar-weekdays th')).map(
      (th) => th.textContent?.trim().toLowerCase() ?? '',
    );
    expect(headers).toHaveLength(7);
    expect(headers[0]).toContain('lun');
    expect(headers[6]).toContain('dom');

    const days = root.querySelectorAll('[data-testid="calendar-day"]');
    expect(days.length % 7).toBe(0);
    // 2024-02-01 is a Thursday: the Monday-first grid leads on 2024-01-29.
    expect(days[0].getAttribute('data-iso')).toBe('2024-01-29');
    expect((days[days.length - 1] as HTMLElement).getAttribute('data-iso')).toBe(
      '2024-03-03',
    );
    expect(
      root.querySelectorAll('.calendar-cell[data-in-month="true"]').length,
    ).toBe(29);
  });

  it('marks today once and gives the grid exactly one tab stop', () => {
    const { fixture, root } = render();
    switchToCalendar(fixture, root);
    const today = todayIso();
    const todayCell = dayCell(root, today);
    expect(todayCell.getAttribute('data-today')).toBe('true');
    expect(todayCell.getAttribute('aria-current')).toBe('date');
    // The default anchor is the current month: today IS the roving cell.
    const roving = root.querySelectorAll(
      '[data-testid="calendar-day"][tabindex="0"]',
    );
    expect(roving).toHaveLength(1);
    expect(roving[0].getAttribute('data-iso')).toBe(today);
  });

  it('navigates months across the year boundary and back to today', () => {
    const { fixture, root } = render();
    switchToCalendar(fixture, root);
    const internal = castInternal(fixture);
    internal.calendarAnchor.set({ year: 2026, month: 12 });
    fixture.detectChanges();
    expect(
      root.querySelector('[data-testid="calendar-month"]')?.textContent,
    ).toContain('Dicembre 2026');

    root
      .querySelector<HTMLButtonElement>('[data-testid="calendar-next"]')!
      .click();
    fixture.detectChanges();
    expect(internal.calendarAnchor()).toEqual({ year: 2027, month: 1 });
    expect(
      root.querySelector('[data-testid="calendar-month"]')?.textContent,
    ).toContain('Gennaio 2027');

    root
      .querySelector<HTMLButtonElement>('[data-testid="calendar-prev"]')!
      .click();
    root
      .querySelector<HTMLButtonElement>('[data-testid="calendar-prev"]')!
      .click();
    fixture.detectChanges();
    expect(internal.calendarAnchor()).toEqual({ year: 2026, month: 11 });

    root.querySelector<HTMLButtonElement>('[data-testid="calendar-today"]')!.click();
    fixture.detectChanges();
    const today = todayIso();
    expect(internal.calendarAnchor()).toEqual({
      year: Number(today.slice(0, 4)),
      month: Number(today.slice(5, 7)),
    });
    expect(dayCell(root, today).getAttribute('data-today')).toBe('true');
  });

  it('opens the day panel listing every distinct entry of the day', () => {
    const items = [
      occurrence({ id: 21, due_date: '2026-03-02', amount: 1500, estimated: true }),
      occurrence({
        id: 22,
        due_date: '2026-03-02',
        amount: -40,
        account_id: 2,
        account_name: 'Altro Conto',
        estimated: true,
      }),
      occurrence({ id: 23, due_date: '2026-03-02', status: 'recorded', transaction_id: 50 }),
      occurrence({ id: 24, due_date: '2026-03-02', status: 'skipped' }),
    ];
    const { fixture, root } = render(items);
    switchToCalendar(fixture, root);
    castInternal(fixture).calendarAnchor.set({ year: 2026, month: 3 });
    fixture.detectChanges();

    dayCell(root, '2026-03-02').click();
    fixture.detectChanges();

    const panel = root.querySelector('[data-testid="day-panel"]')!;
    expect(panel.textContent).toContain('Operazioni programmate per');
    expect(panel.textContent).toContain('marzo');
    expect(dayCell(root, '2026-03-02').getAttribute('data-selected')).toBe('true');

    // All four entries — including the two with the same payee.
    const entries = rows(root, 'day-entry');
    expect(entries.length).toBe(4);
    expect(
      Array.from(entries)
        .map((entry) => entry.getAttribute('data-id'))
        .sort(),
    ).toEqual(['21', '22', '23', '24']);

    // The estimated marker covers exactly the pending entries.
    expect(panel.textContent?.match(/Prevista/g)?.length).toBe(2);

    // Per-status actions: record/skip on pending, restore on skipped,
    // edit on the recorded entry.
    const entry = (id: string): HTMLElement =>
      Array.from(entries).find((candidate) =>
        candidate.getAttribute('data-id') === id,
      ) as HTMLElement;
    expect(entry('21').querySelector('[data-testid="schedule-record"]')).toBeTruthy();
    expect(entry('21').querySelector('[data-testid="schedule-skip"]')).toBeTruthy();
    expect(entry('24').querySelector('[data-testid="schedule-restore"]')).toBeTruthy();
    expect(entry('23').querySelector('[data-testid="day-entry-edit"]')).toBeTruthy();
  });

  it('collapses a crowded day to three chips and an overflow badge', () => {
    const items = [31, 32, 33, 34, 35].map((id) =>
      occurrence({ id, due_date: '2026-03-02' }),
    );
    const { fixture, root } = render(items);
    switchToCalendar(fixture, root);
    castInternal(fixture).calendarAnchor.set({ year: 2026, month: 3 });
    fixture.detectChanges();

    const cell = dayCell(root, '2026-03-02');
    expect(cell.querySelectorAll('.calendar-chip').length).toBe(3);
    expect(cell.querySelector('[data-testid="calendar-overflow"]')?.textContent).toContain(
      '+2',
    );
    expect(cell.getAttribute('aria-label')).toContain('5');
  });

  it('offers creation on an empty day', () => {
    const { fixture, root } = render();
    switchToCalendar(fixture, root);
    castInternal(fixture).calendarAnchor.set({ year: 2026, month: 3 });
    fixture.detectChanges();
    dayCell(root, '2026-03-15').click();
    fixture.detectChanges();

    expect(root.querySelector('[data-testid="day-panel-empty"]')).toBeTruthy();
    expect(
      root.querySelector('[data-testid="day-panel-new"]')?.textContent,
    ).toContain('Nuovo pagamento o incasso');
  });

  it('creates a payment prefilled with the chosen date', async () => {
    const { fixture, root } = render();
    switchToCalendar(fixture, root);
    castInternal(fixture).calendarAnchor.set({ year: 2026, month: 3 });
    fixture.detectChanges();
    dayCell(root, '2026-03-15').click();
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('[data-testid="day-panel-new"]')!.click();
    fixture.detectChanges();

    // The dialog renders into the overlay (document.body), not the fixture.
    const dialog = document.querySelector('app-transaction-dialog')!;
    expect(
      dialog.querySelector('[data-testid="transaction-dialog-title"]')?.textContent,
    ).toContain('Nuovo movimento');
    const dateInput = dialog.querySelector<HTMLInputElement>('[data-testid="dialog-date"]')!;
    expect(dateInput.value).toBe('2026-03-15');

    // Book it on «Conto Test» through the opened select panel.
    (dialog.querySelector('[data-testid="dialog-account"]') as HTMLElement).click();
    fixture.detectChanges();
    const option = Array.from(document.querySelectorAll('mat-option')).find(
      (candidate) => candidate.textContent?.includes('Conto Test'),
    ) as HTMLElement;
    option.click();
    fixture.detectChanges();
    const amount = dialog.querySelector<HTMLInputElement>('[data-testid="dialog-amount"]')!;
    amount.value = '-1500';
    amount.dispatchEvent(new Event('input'));
    dialog.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();

    await vi.waitFor(() => {
      const post = http.expectOne(
        (request) =>
          request.url === '/api/v1/owned/transactions' && request.method === 'POST',
      );
      expect(post.request.body).toEqual({
        account_id: 1,
        category_id: null,
        payee_id: null,
        classification_1_id: null,
        classification_2_id: null,
        date: '2026-03-15',
        amount: -1500,
        memo: null,
      });
      post.flush({ ...TRANSACTION, date: '2026-03-15', amount: -1500 });
    });
    fixture.detectChanges();

    // The dialog's afterClosed reloads the page (the shared load()).
    await vi.waitFor(() => flushLoad());
    fixture.detectChanges();
    expect(dayCell(root, '2026-03-15').querySelectorAll('.calendar-chip').length).toBe(0);
  });

  it('records a pending entry from the day panel', () => {
    const { fixture, root } = render();
    switchToCalendar(fixture, root);
    castInternal(fixture).calendarAnchor.set({ year: 2026, month: 11 });
    fixture.detectChanges();
    dayCell(root, '2026-11-01').click();
    fixture.detectChanges();

    rows(root, 'day-entry')[0]
      .querySelector<HTMLButtonElement>('[data-testid="schedule-record"]')!
      .click();
    const post = http.expectOne('/api/v1/owned/occurrences/11/record');
    expect(post.request.method).toBe('POST');
    post.flush(TRANSACTION);
    flushLoad(RECURRENCES, [
      occurrence({ id: 11, due_date: '2026-11-01', status: 'recorded', transaction_id: 50 }),
    ]);
    fixture.detectChanges();

    const entry = rows(root, 'day-entry')[0];
    expect(entry.getAttribute('data-status')).toBe('recorded');
    expect(entry.querySelector('[data-testid="schedule-record"]')).toBeNull();
    expect(entry.querySelector('[data-testid="day-entry-edit"]')).toBeTruthy();
  });

  it('navigates the grid with the arrow keys', () => {
    const { fixture, root } = render();
    switchToCalendar(fixture, root);
    const roving = root.querySelector<HTMLElement>(
      '[data-testid="calendar-day"][tabindex="0"]',
    )!;
    const from = roving.getAttribute('data-iso')!;
    roving.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    fixture.detectChanges();
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-iso')).toBe(
      adjacentIso(from, 1),
    );
  });

  it('applies the shared account filter to the calendar', () => {
    const items = [
      occurrence({
        id: 21,
        due_date: '2026-03-02',
        account_id: 2,
        account_name: 'Altro Conto',
        amount: -80,
      }),
    ];
    const { fixture, root } = render(items);
    switchToCalendar(fixture, root);
    castInternal(fixture).calendarAnchor.set({ year: 2026, month: 3 });
    fixture.detectChanges();
    expect(dayCell(root, '2026-03-02').querySelectorAll('.calendar-chip').length).toBe(1);

    castInternal(fixture).accountFilter.set(1);
    fixture.detectChanges();
    expect(dayCell(root, '2026-03-02').querySelectorAll('.calendar-chip').length).toBe(0);
    expect(dayCell(root, '2026-03-02').getAttribute('aria-label')).toContain('0');
  });

  it('edits a recorded entry through the transaction dialog', async () => {
    const { fixture, root } = render();
    switchToCalendar(fixture, root);
    castInternal(fixture).calendarAnchor.set({ year: 2026, month: 10 });
    fixture.detectChanges();
    dayCell(root, '2026-10-01').click();
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="day-entry-edit"]')!.click();
    fixture.detectChanges();
    const req = http.expectOne(
      (request) =>
        request.url === '/api/v1/owned/transactions' &&
        request.params.get('account') === '1' &&
        request.params.get('from') === '2026-10-01' &&
        request.params.get('to') === '2026-10-01',
    );
    expect(req.request.method).toBe('GET');
    req.flush({
      transactions: [{ ...TRANSACTION, date: '2026-10-01' }],
      total: 1,
      limit: 50,
      offset: 0,
    });
    fixture.detectChanges();

    const dialog = document.querySelector('app-transaction-dialog')!;
    expect(
      dialog.querySelector('[data-testid="transaction-dialog-title"]')?.textContent,
    ).toContain('Modifica movimento');
    expect(
      dialog.querySelector<HTMLInputElement>('[data-testid="dialog-date"]')!.value,
    ).toBe('2026-10-01');

    // Cancelling leaves the ledger untouched (no reload, no POST).
    dialog.querySelector<HTMLButtonElement>('[data-testid="dialog-cancel"]')!.click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(document.querySelector('app-transaction-dialog')).toBeNull();
    });
  });
});

// --- Recurrence dialog -----------------------------------------------------------

describe('RecurrenceDialogComponent', () => {
  function setup(data: RecurrenceDialogData) {
    const closed: { input?: unknown }[] = [];
    TestBed.configureTestingModule({
      imports: [RecurrenceDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        {
          provide: MatDialogRef<RecurrenceDialogComponent>,
          useValue: { close: (result: unknown) => closed.push({ input: result }) },
        },
      ],
    });
    const fixture = TestBed.createComponent(RecurrenceDialogComponent);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement, closed };
  }

  const blankData: RecurrenceDialogData = {
    recurrence: null,
    accounts: ACCOUNTS,
    categories: CATEGORIES,
    payees: PAYEES,
  };

  it('saves a RecurrenceInput from the form', () => {
    const { fixture, root, closed } = setup(blankData);
    root.querySelector<HTMLInputElement>('[data-testid="dialog-amount"]')!.value = '42.5';
    root.querySelector<HTMLInputElement>('[data-testid="dialog-amount"]')!.dispatchEvent(
      new Event('input'),
    );
    root.querySelector<HTMLInputElement>('[data-testid="dialog-memo"]')!.value = ' abbonamento ';
    root.querySelector<HTMLInputElement>('[data-testid="dialog-memo"]')!.dispatchEvent(
      new Event('input'),
    );
    root.querySelector<HTMLInputElement>('[data-testid="dialog-start-date"]')!.value = '2026-06-01';
    root.querySelector<HTMLInputElement>('[data-testid="dialog-start-date"]')!.dispatchEvent(
      new Event('input'),
    );
    // The account select: set through the control (the overlay panel is
    // lazy in happy-dom, the accounts-page pattern).
    const component = fixture.componentInstance as unknown as {
      accountId: { setValue: (value: number) => void };
    };
    component.accountId.setValue(1);
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    expect(closed.length).toBe(1);
    const result = closed[0].input as { input: Record<string, unknown> };
    expect(result.input).toEqual({
      account_id: 1,
      category_id: null,
      payee_id: null,
      amount: 42.5,
      vat: null,
      memo: 'abbonamento',
      frequency: 'monthly',
      start_date: '2026-06-01',
      end_date: null,
    });
  });

  it('blocks save without account/amount/start and flags the errors', () => {
    const { fixture, root, closed } = setup(blankData);
    root.querySelector<HTMLInputElement>('[data-testid="dialog-amount"]')!.value = '5';
    root.querySelector<HTMLInputElement>('[data-testid="dialog-amount"]')!.dispatchEvent(
      new Event('input'),
    );
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    fixture.detectChanges();
    expect(closed.length).toBe(0);
    expect(root.querySelector('[data-testid="dialog-account-error"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="dialog-start-date-error"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="dialog-amount-error"]')).toBeNull();
  });

  it('edits an existing rule: the form starts from it', () => {
    const { root, closed } = setup({
      ...blankData,
      recurrence: RECURRENCES[0],
    });
    expect(root.querySelector('[data-testid="recurrence-dialog-title"]')?.textContent).toContain(
      'Modifica regola ricorrente',
    );
    const memo = root.querySelector<HTMLInputElement>('[data-testid="dialog-memo"]');
    expect(memo?.value).toBe('');
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    expect((closed[0].input as { input: Record<string, unknown> }).input['start_date']).toBe(
      '2026-02-01',
    );
  });

  it('rejects an end date before the start', () => {
    const { root, closed } = setup(blankData);
    root.querySelector<HTMLInputElement>('[data-testid="dialog-amount"]')!.value = '5';
    root.querySelector<HTMLInputElement>('[data-testid="dialog-amount"]')!.dispatchEvent(
      new Event('input'),
    );
    root.querySelector<HTMLInputElement>('[data-testid="dialog-start-date"]')!.value = '2026-06-01';
    root.querySelector<HTMLInputElement>('[data-testid="dialog-start-date"]')!.dispatchEvent(
      new Event('input'),
    );
    root.querySelector<HTMLInputElement>('[data-testid="dialog-end-date"]')!.value = '2026-05-01';
    root.querySelector<HTMLInputElement>('[data-testid="dialog-end-date"]')!.dispatchEvent(
      new Event('input'),
    );
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    expect(closed.length).toBe(0);
  });

  // --- Issue #34: the one-off («Una tantum») frequency --------------------

  /** Fills the required trio through the controls (the account select's
   *  overlay panel is lazy in happy-dom — the cast idiom above). */
  function fillRequired(
    fixture: ComponentFixture<RecurrenceDialogComponent>,
  ): void {
    const component = fixture.componentInstance as unknown as {
      accountId: { setValue: (value: number) => void };
      amount: { setValue: (value: number) => void };
      startDate: { setValue: (value: string) => void };
      frequency: { setValue: (value: string) => void };
      endDate: { setValue: (value: string) => void };
    };
    component.accountId.setValue(1);
    component.amount.setValue(1500);
    component.startDate.setValue('2027-01-01');
  }

  it('selecting «once» shows the hint and hides the end-date field', () => {
    const { fixture, root, closed } = setup(blankData);
    expect(root.querySelector('[data-testid="dialog-end-date"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="recurrence-dialog-once-hint"]')).toBeNull();

    fillRequired(fixture);
    (fixture.componentInstance as unknown as {
      frequency: { setValue: (value: string) => void };
    }).frequency.setValue('once');
    fixture.detectChanges();

    expect(root.querySelector('[data-testid="recurrence-dialog-once-hint"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="dialog-end-date"]')).toBeNull();
    expect(closed.length).toBe(0);
  });

  it('a one-off save drops any leftover end date', () => {
    const { fixture, root, closed } = setup(blankData);
    fillRequired(fixture);
    const component = fixture.componentInstance as unknown as {
      frequency: { setValue: (value: string) => void };
      endDate: { setValue: (value: string) => void };
    };
    component.endDate.setValue('2027-12-31'); // a leftover from an earlier frequency
    component.frequency.setValue('once');
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    expect(closed.length).toBe(1);
    const result = closed[0].input as { input: Record<string, unknown> };
    expect(result.input['frequency']).toBe('once');
    expect(result.input['end_date']).toBeNull();
  });

  it('the period check stays gated off for one-off items', () => {
    const { fixture, root, closed } = setup(blankData);
    fillRequired(fixture);
    const component = fixture.componentInstance as unknown as {
      frequency: { setValue: (value: string) => void };
      endDate: { setValue: (value: string) => void };
    };
    component.endDate.setValue('2026-01-01'); // before the 2027-01-01 start
    component.frequency.setValue('once');
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    // The end<start guard only runs for non-one-off rules.
    expect(closed.length).toBe(1);
    expect((closed[0].input as { input: Record<string, unknown> }).input['end_date']).toBeNull();
  });

  it('editing an existing one-off rule keeps its shape', () => {
    const { root } = setup({
      ...blankData,
      recurrence: {
        ...RECURRENCES[0],
        frequency: 'once',
        start_date: '2027-03-01',
        end_date: null,
      },
    });
    expect(root.querySelector('[data-testid="recurrence-dialog-once-hint"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="dialog-end-date"]')).toBeNull();
  });
});