import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';

import { BudgetItemInput, OwnedBudgetItem, OwnedCategory } from '../../core/models';
import { SettingsService } from '../../core/settings.service';

/** Inputs handed to the dialog when it opens. */
export interface BudgetItemDialogData {
  /** The line being edited, or `null` when creating. */
  item: OwnedBudgetItem | null;
  /** The budget the line belongs to (owned handle). */
  budgetId: number;
  categories: OwnedCategory[];
}

/** What the dialog resolves with when saved. */
export interface BudgetItemDialogResult {
  input: BudgetItemInput;
}

/**
 * Create/edit dialog for a budget line (Task 011): an optional
 * category and the two plan amounts. Both amounts are required and
 * non-negative (the 0007 CHECK pins the storage side; the backend
 * re-validates).
 */
@Component({
  selector: 'app-budget-item-dialog',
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
  template: `
    <h2 mat-dialog-title>{{ title() }}</h2>
    <mat-dialog-content>
      <form class="item-form" [formGroup]="form">
        <mat-form-field>
          <mat-label>{{ settings.t('budget.dialog.category') }}</mat-label>
          <mat-select formControlName="category" data-testid="budget-item-dialog-category">
            <mat-option [value]="null">
              {{ settings.t('budget.dialog.categoryNone') }}
            </mat-option>
            @for (category of data.categories; track category.id) {
              <mat-option [value]="category.id">{{ category.name }}</mat-option>
            }
          </mat-select>
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ settings.t('budget.dialog.monthly') }}</mat-label>
          <input matInput type="number" step="0.01" min="0" formControlName="monthly"
                 data-testid="budget-item-dialog-monthly" />
          @if (form.controls.monthly.touched && amountInvalid(form.controls.monthly.value)) {
            <mat-error>{{ settings.t('budget.dialog.monthlyError') }}</mat-error>
          }
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ settings.t('budget.dialog.occasional') }}</mat-label>
          <input matInput type="number" step="0.01" min="0" formControlName="occasional"
                 data-testid="budget-item-dialog-occasional" />
          @if (form.controls.occasional.touched && amountInvalid(form.controls.occasional.value)) {
            <mat-error>{{ settings.t('budget.dialog.occasionalError') }}</mat-error>
          }
        </mat-form-field>
      </form>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="cancel()">
        {{ settings.t('common.cancel') }}
      </button>
      <button mat-flat-button type="button" data-testid="budget-item-dialog-save" (click)="save()">
        {{ settings.t('budget.dialog.save') }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .item-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }
    `,
  ],
})
export class BudgetItemDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<BudgetItemDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<BudgetItemDialogComponent>);

  protected readonly title = computed(() =>
    this.data.item
      ? this.settings.t('budget.itemEdit')
      : this.settings.t('budget.items.new'),
  );

  protected readonly form = new FormGroup({
    category: new FormControl<number | null>(this.data.item?.category_id ?? null),
    monthly: new FormControl<number | null>(this.data.item?.monthly ?? 0),
    occasional: new FormControl<number | null>(this.data.item?.occasional ?? 0),
  });

  // The plan amounts must be non-negative (the 0007 CHECK is the
  // storage-level pin; the backend re-validates). The native `min="0"`
  // attribute already contributes a min validator (Angular wires the
  // native constraint into the control), so mat-form-field projects the
  // mat-error once the control goes invalid; this helper additionally
  // rejects the null/NaN cases the native check misses.
  protected amountInvalid(value: number | null): boolean {
    return value === null || Number.isNaN(value) || value < 0;
  }

  protected save(): void {
    const monthly = this.form.controls.monthly.value;
    const occasional = this.form.controls.occasional.value;
    let invalid = false;
    if (this.amountInvalid(monthly)) {
      this.form.controls.monthly.markAsTouched();
      invalid = true;
    }
    if (this.amountInvalid(occasional)) {
      this.form.controls.occasional.markAsTouched();
      invalid = true;
    }
    if (invalid) return;
    const input: BudgetItemInput = {
      budget_id: this.data.budgetId,
      category_id: this.form.controls.category.value,
      monthly: monthly as number,
      occasional: occasional as number,
    };
    this.dialogRef.close({ input } satisfies BudgetItemDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}