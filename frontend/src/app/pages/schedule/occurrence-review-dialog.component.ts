import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';

import {
  OccurrenceInput,
  OwnedAccount,
  OwnedCategory,
  OwnedOccurrence,
  OwnedPayee,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';

/** Inputs handed to the dialog when it opens (issue #34). */
export interface OccurrenceReviewDialogData {
  /** The pending occurrence being reviewed — every field is pre-filled
   *  with its RESOLVED value (the override when set, the rule's
   *  otherwise), so saving echoes the whole review back. */
  occurrence: OwnedOccurrence;
  accounts: OwnedAccount[];
  categories: OwnedCategory[];
  payees: OwnedPayee[];
}

/** What the dialog resolves with when saved. */
export interface OccurrenceReviewDialogResult {
  input: OccurrenceInput;
}

/**
 * Review dialog for one pending occurrence (issue #34): adjust date,
 * amount, account, payee, category and memo, then confirm — the save
 * PATCHes every field with `confirmed: true`, which clears the
 * `estimated` marker (the recording itself is the final
 * confirmation). Cancelling changes nothing: the ledger and the rule
 * stay as they are, and the occurrence keeps its estimate.
 */
@Component({
  selector: 'app-occurrence-review-dialog',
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
  templateUrl: './occurrence-review-dialog.component.html',
  styles: [
    `
      .review-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }

      .review-hint {
        margin: 0;
        font-size: var(--xmoney-text-xs-size, 12px);
        color: var(--xmoney-text-muted);
      }
    `,
  ],
})
export class OccurrenceReviewDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<OccurrenceReviewDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<OccurrenceReviewDialogComponent>);

  /** The estimate marker the confirmation clears. */
  protected readonly estimated = this.data.occurrence.estimated;

  protected readonly dueDate = new FormControl<string>(this.data.occurrence.due_date, {
    validators: [Validators.required],
  });

  protected readonly amount = new FormControl<number | null>(this.data.occurrence.amount, {
    validators: [Validators.required],
  });

  protected readonly accountId = new FormControl<number | null>(this.data.occurrence.account_id, {
    validators: [Validators.required],
  });

  protected readonly categoryId = new FormControl<number | null>(
    this.data.occurrence.category_id,
  );

  protected readonly payeeId = new FormControl<number | null>(this.data.occurrence.payee_id);

  protected readonly memo = new FormControl<string>(this.data.occurrence.memo ?? '', {
    nonNullable: true,
  });

  protected save(): void {
    let invalid = false;
    for (const control of [this.dueDate, this.amount, this.accountId]) {
      if (control.invalid) {
        control.markAsTouched();
        invalid = true;
      }
    }
    if (invalid) return;
    const memo = this.memo.value.trim();
    const input: OccurrenceInput = {
      due_date: (this.dueDate.value ?? '').trim(),
      amount: this.amount.value as number,
      account_id: this.accountId.value as number,
      category_id: this.categoryId.value,
      payee_id: this.payeeId.value,
      memo,
      confirmed: true,
    };
    this.dialogRef.close({ input } satisfies OccurrenceReviewDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}