import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { FormControl } from '@angular/forms';

import {
  OwnedAccount,
  OwnedCategory,
  OwnedClassification,
  OwnedClassificationItem,
  OwnedPayee,
  OwnedTransaction,
  TransactionStatus,
} from '../../core/models';
import {
  TransactionDialogComponent,
  TransactionDialogData,
} from './transaction-dialog.component';

// --- Fixtures ---------------------------------------------------------------

function account(overrides: Partial<OwnedAccount> & Pick<OwnedAccount, 'id' | 'name'>): OwnedAccount {
  return {
    source_id: overrides.id,
    currency_id: 43,
    currency_iso: 'EUR',
    currency_owned_id: 2,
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
  account({ id: 1, name: 'Test corrente' }),
  account({ id: 2, name: 'Test risparmi' }),
];

const CATEGORIES: OwnedCategory[] = [
  { id: 10, name: 'Alimentari', source_id: 10, parent_id: null, level: 1, tax: false, group_id: null, transaction_count: 0 },
];

const PAYEES: OwnedPayee[] = [
  { id: 100, name: 'Supermercati Test', source_id: 100, hidden: false, transaction_count: 0 },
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

function savedRow(overrides: Partial<OwnedTransaction> & Pick<OwnedTransaction, 'id'>): OwnedTransaction {
  return {
    source_id: null,
    account_id: 1,
    account_name: 'Test corrente',
    currency_iso: 'EUR',
    category_id: null,
    category_name: null,
    payee_id: null,
    payee_name: null,
    date: '2026-03-02',
    amount: -12.5,
    vat: null,
    memo: null,
    status: 'uncleared',
    transfer: null,
    classification_1_id: null,
    classification_2_id: null,
    ...overrides,
  };
}

/** The component instance through its protected members. */
interface Instance {
  accountId: FormControl<number | null>;
  date: FormControl<string>;
  amount: FormControl<string>;
  categoryId: FormControl<number | null>;
  payeeId: FormControl<number | null>;
  classification1Id: FormControl<number | null>;
  classification2Id: FormControl<number | null>;
  memo: FormControl<string>;
  dimensionItems(slot: number): OwnedClassificationItem[];
  save(): void;
}

// --- The dialog ----------------------------------------------------------------

describe('TransactionDialogComponent', () => {
  let http: HttpTestingController;

  function setup(data: Partial<TransactionDialogData> = {}, closeSpy = vi.fn()) {
    TestBed.configureTestingModule({
      imports: [TransactionDialogComponent, HttpClientTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: MAT_DIALOG_DATA,
          useValue: { transaction: null, classifications: [], classificationItems: [], ...data },
        },
        { provide: MatDialogRef, useValue: { close: closeSpy } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(TransactionDialogComponent);
    fixture.detectChanges();
    return {
      fixture,
      closeSpy,
      root: fixture.nativeElement as HTMLElement,
      instance: fixture.componentInstance as unknown as Instance,
    };
  }

  afterEach(() => http.verify());

  it('blocks the save without an account and flags the field', () => {
    const { root, instance, closeSpy } = setup({ accounts: ACCOUNTS });
    instance.amount.setValue('-12,50');
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    // save() marks the control touched; the error needs a render tick.
    return vi.waitFor(() => {
      expect(root.querySelector('[data-testid="dialog-account-error"]')).toBeTruthy();
      expect(closeSpy).not.toHaveBeenCalled();
    });
  });

  it('seeds a new transaction date from the prefill (issue #33)', () => {
    const { root, instance } = setup({
      accounts: ACCOUNTS,
      prefillDate: '2026-03-15',
    });
    expect(instance.date.value).toBe('2026-03-15');
    expect(
      (root.querySelector('[data-testid="dialog-date"]') as HTMLInputElement).value,
    ).toBe('2026-03-15');
  });

  it('ignores the prefill when editing an existing transaction', () => {
    const { instance } = setup({
      accounts: ACCOUNTS,
      prefillDate: '2026-03-15',
      transaction: savedRow({ id: 42, date: '2026-11-01' }),
    });
    expect(instance.date.value).toBe('2026-11-01');
  });

  it('records a transaction: the locale-comma amount, the empty date and null optionals', async () => {
    const { root, instance, closeSpy } = setup({
      accounts: ACCOUNTS,
      categories: CATEGORIES,
      payees: PAYEES,
    });
    instance.accountId.setValue(1);
    instance.amount.setValue('-12,50');
    instance.date.setValue('2026-03-02');

    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    await vi.waitFor(() => {
      const req = http.expectOne('/api/v1/owned/transactions');
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({
        account_id: 1,
        category_id: null,
        payee_id: null,
        classification_1_id: null,
        classification_2_id: null,
        date: '2026-03-02',
        amount: -12.5,
        memo: null,
      });
      req.flush(savedRow({ id: 42 }));
    });

    expect(closeSpy).toHaveBeenCalledWith({ saved: true });
  });

  it('an empty date posts null (undated, sorts last)', async () => {
    const { instance, closeSpy } = setup({ accounts: ACCOUNTS });
    instance.accountId.setValue(2);
    instance.amount.setValue('5');
    instance.date.setValue('');

    instance.save();
    await vi.waitFor(() => {
      const req = http.expectOne('/api/v1/owned/transactions');
      expect(req.request.body.date).toBeNull();
      req.flush(savedRow({ id: 43, account_id: 2, account_name: 'Test risparmi', date: null }));
    });
    expect(closeSpy).toHaveBeenCalledWith({ saved: true });
  });

  it('prefills an edit and PATCHes the same fields (status untouched)', async () => {
    const edited = savedRow({
      id: 7,
      date: '2026-03-01',
      amount: -50.25,
      category_id: 10,
      category_name: 'Alimentari',
      payee_id: 100,
      payee_name: 'Supermercati Test',
      classification_1_id: 10,
      classification_2_id: 12,
      memo: 'SPESA spesa',
      status: 'cleared',
    });
    const { root, instance, closeSpy } = setup({
      transaction: edited,
      accounts: ACCOUNTS,
      categories: CATEGORIES,
      payees: PAYEES,
      classifications: CLASSIFICATIONS,
      classificationItems: CLASSIFICATION_ITEMS,
    });

    // The form opens pre-filled (selects through the instance, inputs in the DOM).
    expect(instance.accountId.value).toBe(1);
    expect(instance.categoryId.value).toBe(10);
    expect(instance.payeeId.value).toBe(100);
    expect(instance.classification1Id.value).toBe(10);
    expect(instance.classification2Id.value).toBe(12);
    expect(instance.memo.value).toBe('SPESA spesa');
    const amountInput = root.querySelector<HTMLInputElement>('[data-testid="dialog-amount"]')!;
    expect(amountInput.value).toBe('-50,25');

    instance.amount.setValue('-51');
    root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!.click();
    await vi.waitFor(() => {
      const req = http.expectOne('/api/v1/owned/transactions/7');
      expect(req.request.method).toBe('PATCH');
      expect(req.request.body).toEqual({
        account_id: 1,
        category_id: 10,
        payee_id: 100,
        classification_1_id: 10,
        classification_2_id: 12,
        date: '2026-03-01',
        amount: -51,
        memo: 'SPESA spesa',
      });
      req.flush(
        savedRow({ id: 7, amount: -51, classification_1_id: 10, classification_2_id: 12, status: 'cleared' }),
      );
    });
    expect(closeSpy).toHaveBeenCalledWith({ saved: true });
  });

  it('offers each dimension its own items in the two selects (issue #30)', () => {
    const { instance } = setup({
      accounts: ACCOUNTS,
      classifications: CLASSIFICATIONS,
      classificationItems: CLASSIFICATION_ITEMS,
    });
    // Dimension 1 (slot 1) offers its items only — dimension 2's stay out.
    expect(instance.dimensionItems(1).map((item) => item.id)).toEqual([10, 11]);
    expect(instance.dimensionItems(2).map((item) => item.id)).toEqual([12]);
    // A dimension without a register column (or without any) offers none.
    expect(instance.dimensionItems(3)).toEqual([]);
  });

  it('disables the save and explains itself when the register has no account', () => {
    const { root, instance, closeSpy } = setup({ accounts: [] });
    const save = root.querySelector<HTMLButtonElement>('[data-testid="dialog-save"]')!;
    expect(save.disabled).toBe(true);
    expect(root.querySelector('[data-testid="transaction-dialog-no-accounts"]')).toBeTruthy();
    instance.save();
    http.expectNone('/api/v1/owned/transactions');
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('surfaces the API error without closing', async () => {
    const { root, instance, closeSpy } = setup({ accounts: ACCOUNTS });
    instance.accountId.setValue(1);
    instance.amount.setValue('-3');
    instance.save();
    await vi.waitFor(() => {
      http.expectOne('/api/v1/owned/transactions').flush(null, {
        status: 400,
        statusText: 'Bad Request',
      });
    });
    return vi.waitFor(() => {
      expect(root.querySelector('[data-testid="dialog-error"]')).toBeTruthy();
      expect(closeSpy).not.toHaveBeenCalled();
    });
  });
});