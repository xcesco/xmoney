import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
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
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  ValidatorFn,
} from '@angular/forms';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';

import { BudgetInput, OwnedBudget } from '../../core/models';
import { SettingsService } from '../../core/settings.service';

/** Inputs handed to the dialog when it opens. */
export interface BudgetDialogData {
  /** The budget being edited, or `null` when creating. */
  budget: OwnedBudget | null;
}

/** What the dialog resolves with when saved. */
export interface BudgetDialogResult {
  input: BudgetInput;
}

/**
 * The end date must not precede the start (both optional; a
 * half-defined period is accepted). A real validator — not just a
 * manual save()-time check — because mat-form-field projects its
 * `<mat-error>` only while the control's `errorState` is true, and
 * that follows `invalid` (Material 21's ErrorStateMatcher).
 */
const endNotBeforeStart: ValidatorFn = (control): ValidationErrors | null => {
  const start = control.parent?.get('start')?.value;
  const end = control.value;
  if (typeof start !== 'string' || start.length === 0) return null;
  if (typeof end !== 'string' || end.length === 0) return null;
  return end < start ? { endBeforeStart: true } : null;
};

/**
 * Create/edit dialog for a budget (Task 011): an optional name and an
 * optional period. When both dates are present the end must not
 * precede the start (the backend re-checks); a half-defined period is
 * accepted and simply leaves the variance without a comparison window.
 * The plan lines are their own dialog — this one never touches them.
 */
@Component({
  selector: 'app-budget-dialog',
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
  ],
  template: `
    <h2 mat-dialog-title>{{ title() }}</h2>
    <mat-dialog-content>
      <form class="budget-form" [formGroup]="form">
        <mat-form-field>
          <mat-label>{{ settings.t('budget.dialog.name') }}</mat-label>
          <input matInput formControlName="name" data-testid="budget-dialog-name" />
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ settings.t('budget.dialog.start') }}</mat-label>
          <input matInput type="date" formControlName="start" data-testid="budget-dialog-start" />
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ settings.t('budget.dialog.end') }}</mat-label>
          <input matInput type="date" formControlName="end" data-testid="budget-dialog-end" />
          @if (form.controls.end.touched && form.controls.end.invalid) {
            <mat-error>{{ settings.t('budget.dialog.endError') }}</mat-error>
          }
        </mat-form-field>
      </form>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="cancel()">
        {{ settings.t('common.cancel') }}
      </button>
      <button mat-flat-button type="button" data-testid="budget-dialog-save" (click)="save()">
        {{ settings.t('budget.dialog.save') }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .budget-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }
    `,
  ],
})
export class BudgetDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<BudgetDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<BudgetDialogComponent>);

  protected readonly title = computed(() =>
    this.data.budget
      ? this.settings.t('budget.dialog.editTitle')
      : this.settings.t('budget.dialog.newTitle'),
  );

  protected readonly form = new FormGroup({
    name: new FormControl(this.data.budget?.name ?? ''),
    start: new FormControl(this.data.budget?.start_date ?? ''),
    end: new FormControl(this.data.budget?.end_date ?? '', {
      validators: [endNotBeforeStart],
    }),
  });

  protected save(): void {
    const value = this.form.value;
    const name = (value.name ?? '').trim();
    const start = (value.start ?? '').trim();
    const end = (value.end ?? '').trim();
    // Re-run the end validator against the (possibly edited since)
    // start — the control's own validator only reruns on its edits —
    // then surface the error through touched + invalid.
    this.form.controls.end.updateValueAndValidity({ emitEvent: false });
    this.form.controls.end.markAsTouched();
    if (this.form.controls.end.invalid) {
      return;
    }
    const input: BudgetInput = {
      name: name.length > 0 ? name : null,
      start_date: start.length > 0 ? start : null,
      end_date: end.length > 0 ? end : null,
    };
    this.dialogRef.close({ input } satisfies BudgetDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}