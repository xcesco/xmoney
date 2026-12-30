import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import {
  FormControl,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';

import {
  OwnedAccount,
  OwnedCategory,
  OwnedPayee,
  OwnedRecurrence,
  RecurrenceFrequency,
  RecurrenceInput,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { TranslationKey } from '../../core/i18n';

/** Values captured from a register row (the `?recurrenceFrom=` deep link). */
export interface RecurrencePrefill {
  account_id: number;
  amount: number;
  memo: string | null;
  category_id: number | null;
  payee_id: number | null;
  /** ISO date of the source transaction (the grid's natural anchor). */
  start_date: string;
}

/** Inputs handed to the dialog when it opens. */
export interface RecurrenceDialogData {
  /** The rule being edited, or `null` when creating. */
  recurrence: OwnedRecurrence | null;
  accounts: OwnedAccount[];
  categories: OwnedCategory[];
  payees: OwnedPayee[];
  /** Deep-link prefill (create only; `null`/absent = blank form). */
  prefill?: RecurrencePrefill | null;
}

/** What the dialog resolves with when saved. */
export interface RecurrenceDialogResult {
  input: RecurrenceInput;
}

/**
 * Create/edit dialog for a recurrence rule (Task 010). Account, amount
 * and start date are required; the end date must not precede the start
 * (the backend re-checks). `paused` is deliberately absent — pause and
 * resume are their own endpoints, and the ETL never touches it (ADR-021).
 */
@Component({
  selector: 'app-recurrence-dialog',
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
    MatSelect,
    MatOption,
  ],
  templateUrl: './recurrence-dialog.component.html',
  styles: [
    `
      .recurrence-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }

      .prefill-hint {
        margin: 0;
        font-size: var(--xmoney-text-xs-size, 12px);
        color: var(--xmoney-text-muted);
      }

      .once-hint {
        margin: 0;
        font-size: var(--xmoney-text-xs-size, 12px);
        color: var(--xmoney-text-muted);
      }
    `,
  ],
})
export class RecurrenceDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<RecurrenceDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<RecurrenceDialogComponent>);

  /** The pickers' fixed vocabulary (the backend CHECK accepts these;
   * `once` is the one-off frequency of issue #34 — a rule that never
   * repeats, its single due date being the start date). */
  protected readonly frequencies: readonly RecurrenceFrequency[] = [
    'monthly',
    'quarterly',
    'yearly',
    'once',
  ];

  protected readonly title = computed(() =>
    this.data.recurrence
      ? this.settings.t('schedule.dialog.editTitle')
      : this.settings.t('schedule.dialog.newTitle'),
  );

  private readonly source = this.data.recurrence ?? this.data.prefill ?? null;

  protected readonly accountId = new FormControl<number | null>(
    this.data.recurrence?.account_id ?? this.data.prefill?.account_id ?? null,
    { validators: [Validators.required] },
  );

  protected readonly categoryId = new FormControl<number | null>(
    this.data.recurrence?.category_id ?? this.data.prefill?.category_id ?? null,
  );

  protected readonly payeeId = new FormControl<number | null>(
    this.data.recurrence?.payee_id ?? this.data.prefill?.payee_id ?? null,
  );

  protected readonly amount = new FormControl<number | null>(
    this.data.recurrence?.amount ?? this.data.prefill?.amount ?? null,
    { validators: [Validators.required] },
  );

  protected readonly vat = new FormControl<number | null>(
    this.data.recurrence?.vat ?? null,
  );

  protected readonly memo = new FormControl<string>(
    this.data.recurrence?.memo ?? this.data.prefill?.memo ?? '',
    { nonNullable: true },
  );

  protected readonly frequency = new FormControl<RecurrenceFrequency>(
    this.data.recurrence?.frequency ?? 'monthly',
    { nonNullable: true },
  );

  protected readonly startDate = new FormControl<string>(
    this.data.recurrence?.start_date ?? this.data.prefill?.start_date ?? '',
    { validators: [Validators.required] },
  );

  protected readonly endDate = new FormControl<string>(
    this.data.recurrence?.end_date ?? '',
    { nonNullable: true },
  );

  /** The source transaction's memo, shown as a hint when prefilled. */
  protected readonly prefilled = computed(() => this.source !== null);

  /** `once`-mode mirror: a computed never tracks `FormControl.value`
   *  (the #38 family), so the signal mirror drives the template — the
   *  end-date field hides and the hint shows for one-off items. */
  private readonly frequencyMirror = toSignal(this.frequency.valueChanges, {
    initialValue: this.frequency.value,
  });
  protected readonly isOnce = computed(() => this.frequencyMirror() === 'once');

  protected frequencyLabel(frequency: RecurrenceFrequency): string {
    // Concatenation leaves the literal union as `string` (TS2345 trap) —
    // cast through TranslationKey, the accounts-page pattern.
    return this.settings.t(('schedule.frequency.' + frequency) as TranslationKey);
  }

  protected save(): void {
    let invalid = false;
    for (const control of [this.accountId, this.amount, this.startDate]) {
      if (control.invalid) {
        control.markAsTouched();
        invalid = true;
      }
    }
    if (invalid) return;
    // A one-off rule has no period: the hidden end-date value (a
    // leftover from an earlier frequency) never rides along.
    const end = this.isOnce() ? '' : (this.endDate.value ?? '').trim();
    const start = (this.startDate.value ?? '').trim();
    if (!this.isOnce() && end.length > 0 && end < start) {
      this.endDate.markAsTouched();
      return;
    }
    const memo = this.memo.value.trim();
    const input: RecurrenceInput = {
      account_id: this.accountId.value as number,
      category_id: this.categoryId.value,
      payee_id: this.payeeId.value,
      amount: this.amount.value as number,
      vat: this.vat.value,
      memo: memo.length > 0 ? memo : null,
      frequency: this.frequency.value,
      start_date: start,
      end_date: end.length > 0 ? end : null,
    };
    this.dialogRef.close({ input } satisfies RecurrenceDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}