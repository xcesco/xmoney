import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import { FormControl, ReactiveFormsModule, ValidatorFn, Validators } from '@angular/forms';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';

import { ApiService } from '../../core/api.service';
import { SettingsService } from '../../core/settings.service';
import {
  OwnedAccount,
  OwnedCategory,
  OwnedClassification,
  OwnedClassificationItem,
  OwnedPayee,
  OwnedTransaction,
  TransactionInput,
} from '../../core/models';

/** Inputs handed to the dialog when it opens. */
export interface TransactionDialogData {
  /** The transaction being edited, or `null` when recording a new one. */
  transaction: OwnedTransaction | null;
  /** Owned accounts (the picker's vocabulary: owned ids). */
  accounts: OwnedAccount[];
  /** Owned categories (optional). */
  categories: OwnedCategory[];
  /** Owned payees/counters (optional). */
  payees: OwnedPayee[];
  /** The two classification dimensions (issue #30). */
  classifications: OwnedClassification[];
  /** Every classification item across dimensions. */
  classificationItems: OwnedClassificationItem[];
  /** Seed for a NEW transaction's date (issue #33: the calendar's
   *  «new payment/deposit» on the chosen day). Ignored when editing. */
  prefillDate?: string;
}

/** What the dialog resolves with when saved. */
export interface TransactionDialogResult {
  saved: boolean;
}

/**
 * Manual transaction entry (issue #1): records or replaces one row of
 * the owned register. The account is required (owned id); the date is
 * optional (empty = undated, sorts last); the amount follows Money's
 * sign convention (expenses negative — a locale comma is accepted).
 * Category, payee and memo are optional. On save the row's `source_id`
 * stays null and its status is seeded `uncleared` (the edit never
 * touches the status — ADR-016/018 policy).
 */
@Component({
  selector: 'app-transaction-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
    ReactiveFormsModule,
    MatError,
    MatFormField,
    MatLabel,
    MatInput,
    MatOption,
    MatSelect,
  ],
  templateUrl: './transaction-dialog.component.html',
  styles: [
    `
      .transaction-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }

      .transaction-form__no-accounts {
        margin: 0;
        font-size: var(--xmoney-text-sm-size, 14px);
        color: var(--xmoney-muted, #666);
      }

      .dialog-error {
        margin: 0;
        font-size: var(--xmoney-text-sm-size, 14px);
        color: var(--xmoney-negative, #b3261e);
      }
    `,
  ],
})
export class TransactionDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<TransactionDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<TransactionDialogComponent>);
  private readonly api = inject(ApiService);

  protected readonly title = computed(() =>
    this.data.transaction
      ? this.settings.t('transactions.dialog.editTitle')
      : this.settings.t('transactions.dialog.newTitle'),
  );

  /** True when the register has no account to book on yet. */
  protected readonly noAccounts = computed(() => this.data.accounts.length === 0);

  protected readonly accountId = new FormControl<number | null>(
    this.data.transaction?.account_id ?? null,
    { validators: [Validators.required] },
  );

  protected readonly date = new FormControl<string>(
    this.data.transaction?.date ?? this.data.prefillDate ?? '',
  );

  protected readonly amount = new FormControl<string>(
    this.data.transaction === null
      ? ''
      : String(this.data.transaction.amount).replace('.', ','),
    { validators: [Validators.required, finiteAmount] },
  );

  protected readonly categoryId = new FormControl<number | null>(
    this.data.transaction?.category_id ?? null,
  );

  protected readonly payeeId = new FormControl<number | null>(
    this.data.transaction?.payee_id ?? null,
  );

  protected readonly classification1Id = new FormControl<number | null>(
    this.data.transaction?.classification_1_id ?? null,
  );

  protected readonly classification2Id = new FormControl<number | null>(
    this.data.transaction?.classification_2_id ?? null,
  );

  protected readonly memo = new FormControl<string>(this.data.transaction?.memo ?? '');

  /** Items of one dimension, ordered as the API returns them. */
  protected dimensionItems(slot: number): OwnedClassificationItem[] {
    const dimension = this.data.classifications.find((c) => c.slot === slot);
    if (!dimension) return [];
    return this.data.classificationItems.filter((i) => i.classification_id === dimension.id);
  }

  protected readonly saving = signal(false);
  protected readonly errorMessage = signal<string | null>(null);

  protected save(): void {
    this.accountId.markAsTouched();
    this.amount.markAsTouched();
    if (this.accountId.invalid || this.amount.invalid || this.saving()) return;

    const rawAmount = String(this.amount.value ?? '').trim().replace(',', '.');
    const input: TransactionInput = {
      account_id: this.accountId.value as number,
      category_id: this.categoryId.value,
      payee_id: this.payeeId.value,
      classification_1_id: this.classification1Id.value,
      classification_2_id: this.classification2Id.value,
      date: (this.date.value ?? '').trim() || null,
      amount: Number(rawAmount),
      memo: (this.memo.value ?? '').trim() || null,
    };

    this.saving.set(true);
    this.errorMessage.set(null);
    const transaction = this.data.transaction;
    const request =
      transaction === null
        ? this.api.createTransaction(input)
        : this.api.updateTransaction(transaction.id, input);
    request.subscribe({
      next: () => {
        this.saving.set(false);
        this.dialogRef.close({ saved: true } satisfies TransactionDialogResult);
      },
      error: (err: unknown) => {
        this.saving.set(false);
        this.errorMessage.set(err instanceof Error ? err.message : String(err));
      },
    });
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}

/** The amount must be a finite number; a locale comma decimal is allowed. */
const finiteAmount: ValidatorFn = (control) => {
  const raw = String(control.value ?? '')
    .trim()
    .replace(',', '.');
  return raw.length > 0 && Number.isFinite(Number(raw)) ? null : { amountInvalid: true };
};