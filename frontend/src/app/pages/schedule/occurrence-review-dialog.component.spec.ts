import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import {
  FormControl,
  Validators,
} from '@angular/forms';
import {
  MAT_DIALOG_DATA,
  MatDialogRef,
} from '@angular/material/dialog';

import {
  OwnedAccount,
  OwnedCategory,
  OwnedOccurrence,
  OwnedPayee,
} from '../../core/models';
import {
  OccurrenceReviewDialogComponent,
  OccurrenceReviewDialogData,
} from './occurrence-review-dialog.component';

// --- Fixtures -----------------------------------------------------------------

function occurrence(
  overrides: Partial<OwnedOccurrence> & Pick<OwnedOccurrence, 'id'>,
): OwnedOccurrence {
  return {
    recurrence_id: 1,
    due_date: '2026-11-01',
    status: 'pending',
    transaction_id: null,
    account_id: 1,
    account_name: 'Conto Test',
    currency_iso: 'EUR',
    category_id: null,
    category_name: null,
    payee_id: null,
    payee_name: null,
    amount: 1500,
    memo: null,
    frequency: 'monthly',
    paused: false,
    estimated: true,
    ...overrides,
  };
}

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

const ACCOUNTS: OwnedAccount[] = [
  account({ id: 1, name: 'Conto Test' }),
  account({ id: 2, name: 'Altro Conto' }),
];
const CATEGORIES: OwnedCategory[] = [category({ id: 3, name: 'Stipendio' })];
const PAYEES: OwnedPayee[] = [payee({ id: 1, name: 'Datore Test' })];

// --- Spec ----------------------------------------------------------------------

describe('OccurrenceReviewDialogComponent', () => {
  let fixture: ComponentFixture<OccurrenceReviewDialogComponent>;
  let root: HTMLElement;
  const close = vi.fn();

  /** Protected controls read through an intersection cast (the
   *  happy-dom lazy-panel workaround: closed mat-selects render no
   *  options, so the selects are driven through the instance). */
  type Internal = OccurrenceReviewDialogComponent & {
    dueDate: FormControl<string>;
    amount: FormControl<number | null>;
    accountId: FormControl<number | null>;
    categoryId: FormControl<number | null>;
    payeeId: FormControl<number | null>;
    memo: FormControl<string>;
  };

  function render(data: Partial<OccurrenceReviewDialogData> = {}): void {
    TestBed.configureTestingModule({
      imports: [OccurrenceReviewDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            occurrence: occurrence({ id: 11 }),
            accounts: ACCOUNTS,
            categories: CATEGORIES,
            payees: PAYEES,
            ...data,
          } satisfies OccurrenceReviewDialogData,
        },
        { provide: MatDialogRef, useValue: { close } },
      ],
    });
    fixture = TestBed.createComponent(OccurrenceReviewDialogComponent);
    close.mockClear();
    fixture.detectChanges();
    root = fixture.nativeElement as HTMLElement;
  }

  function input(testId: string): HTMLInputElement {
    return root.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
  }

  it('pre-fills every field with the resolved values', () => {
    render({
      occurrence: occurrence({
        id: 11,
        due_date: '2026-11-15',
        amount: 99.99,
        account_id: 2,
        category_id: 3,
        payee_id: 1,
        memo: 'revisionata',
        estimated: false,
      }),
    });
    expect(input('review-date').value).toBe('2026-11-15');
    expect(input('review-amount').value).toBe('99.99');
    expect(input('review-memo').value).toBe('revisionata');
    const internal = fixture.componentInstance as unknown as Internal;
    expect(internal.accountId.value).toBe(2);
    expect(internal.categoryId.value).toBe(3);
    expect(internal.payeeId.value).toBe(1);
  });

  it('shows the estimate hint while the occurrence is estimated', () => {
    render(); // estimated: true (the fixture default)
    expect(root.querySelector('[data-testid="review-estimated-hint"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="review-scope-hint"]')).toBeTruthy();
  });

  it('a confirmed occurrence hides the estimate hint; the scope hint stays', () => {
    render({ occurrence: occurrence({ id: 12, estimated: false }) });
    expect(root.querySelector('[data-testid="review-estimated-hint"]')).toBeNull();
    expect(root.querySelector('[data-testid="review-scope-hint"]')).toBeTruthy();
  });

  it('save closes with the whole review and confirmed: true', () => {
    render();
    input('review-date').value = '2026-11-20';
    input('review-date').dispatchEvent(new Event('input'));
    input('review-amount').value = '-150.5';
    input('review-amount').dispatchEvent(new Event('input'));
    const internal = fixture.componentInstance as unknown as Internal;
    internal.accountId.setValue(2);
    internal.categoryId.setValue(3);
    internal.payeeId.setValue(1);
    internal.memo.setValue(' bollettino ');
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="review-save"]')!.click();
    fixture.detectChanges();

    expect(close).toHaveBeenCalledWith({
      input: {
        due_date: '2026-11-20',
        amount: -150.5,
        account_id: 2,
        category_id: 3,
        payee_id: 1,
        memo: 'bollettino',
        confirmed: true,
      },
    });
  });

  it('an empty amount blocks the save and renders the error', () => {
    render();
    input('review-amount').value = '';
    input('review-amount').dispatchEvent(new Event('input'));
    fixture.detectChanges();

    root.querySelector<HTMLButtonElement>('[data-testid="review-save"]')!.click();
    fixture.detectChanges();

    expect(close).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="review-amount-error"]')).toBeTruthy();
  });

  it('cancel closes with nothing — the occurrence keeps its estimate', () => {
    render();
    root.querySelector<HTMLButtonElement>('[data-testid="review-cancel"]')!.click();
    expect(close).toHaveBeenCalledWith();
  });

  it('the pre-filled controls carry their validators (the required trio)', () => {
    render();
    const internal = fixture.componentInstance as unknown as Internal;
    expect(internal.dueDate.hasValidator(Validators.required)).toBe(true);
    expect(internal.amount.hasValidator(Validators.required)).toBe(true);
    expect(internal.accountId.hasValidator(Validators.required)).toBe(true);
    expect(internal.categoryId.hasValidator(Validators.required)).toBe(false);
  });
});