import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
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
import { MatOption, MatSelect } from '@angular/material/select';

import { OwnedSecurity, PriceObservationInput } from '../../core/models';
import { SettingsService } from '../../core/settings.service';

/** Inputs handed to the dialog when it opens. */
export interface PriceDialogData {
  /** The securities registry (the picker's vocabulary). */
  securities: OwnedSecurity[];
  /** The page's current history selection, when any (the prefill). */
  prefillSecurityId: number | null;
}

/** What the dialog resolves with when saved. */
export interface PriceDialogResult {
  input: PriceObservationInput;
}

/** Every field is required and the price must be a number ≥ 0 — real
 * validators so the `<mat-error>` projection works (Material 21's
 * errorState = invalid && (touched || submitted)). */
const required: ValidatorFn = (control): ValidationErrors | null => {
  const value = control.value;
  return value === null || value === undefined || value === ''
    ? { required: true }
    : null;
};

const priceValid: ValidatorFn = (control): ValidationErrors | null => {
  const value = control.value;
  if (value === null || value === undefined || value === '') {
    return { invalidPrice: true };
  }
  const n = Number(value);
  return Number.isNaN(n) || n < 0 ? { invalidPrice: true } : null;
};

/**
 * The manual price-entry dialog (Task 012 / PRC-001): the security,
 * the observation date and the price in currency units. The source's
 * quotes stay untouched — this only adds rows with `source_id = null`.
 */
@Component({
  selector: 'app-price-dialog',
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
  template: `
    <h2 mat-dialog-title>{{ settings.t('investments.newPrice') }}</h2>
    <mat-dialog-content>
      <form class="price-form" [formGroup]="form">
        <mat-form-field>
          <mat-label>{{ settings.t('investments.dialog.security') }}</mat-label>
          <mat-select formControlName="security" data-testid="price-dialog-security">
            @for (security of data.securities; track security.id) {
              <mat-option [value]="security.id">{{ securityLabel(security) }}</mat-option>
            }
          </mat-select>
          @if (form.controls.security.touched && form.controls.security.invalid) {
            <mat-error>{{ settings.t('investments.dialog.securityError') }}</mat-error>
          }
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ settings.t('investments.priceDialog.date') }}</mat-label>
          <input matInput type="date" formControlName="date" data-testid="price-dialog-date" />
          @if (form.controls.date.touched && form.controls.date.invalid) {
            <mat-error>{{ settings.t('investments.priceDialog.dateError') }}</mat-error>
          }
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ settings.t('investments.priceDialog.price') }}</mat-label>
          <input matInput type="number" step="any" formControlName="price"
                 data-testid="price-dialog-price" />
          @if (form.controls.price.touched && form.controls.price.invalid) {
            <mat-error>{{ settings.t('investments.priceDialog.priceError') }}</mat-error>
          }
        </mat-form-field>
      </form>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="cancel()">
        {{ settings.t('common.cancel') }}
      </button>
      <button
        mat-flat-button
        type="button"
        data-testid="price-dialog-save"
        (click)="save()"
      >
        {{ settings.t('investments.dialog.save') }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .price-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }
    `,
  ],
})
export class PriceDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<PriceDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<PriceDialogComponent>);

  protected readonly form = new FormGroup({
    security: new FormControl(this.data.prefillSecurityId ?? '', [required]),
    date: new FormControl('', [required]),
    price: new FormControl('', [priceValid]),
  });

  /** Label with the ticker in parentheses when it exists. */
  protected securityLabel(security: OwnedSecurity): string {
    return security.symbol ? `${security.name} (${security.symbol})` : security.name;
  }

  protected save(): void {
    // Re-run every validator and surface the errors (the control's own
    // validators only rerun on *its own* edits — the budget-dialog lesson).
    this.form.controls.security.updateValueAndValidity({ emitEvent: false });
    this.form.controls.security.markAsTouched();
    this.form.controls.date.updateValueAndValidity({ emitEvent: false });
    this.form.controls.date.markAsTouched();
    this.form.controls.price.updateValueAndValidity({ emitEvent: false });
    this.form.controls.price.markAsTouched();
    if (
      this.form.controls.security.invalid ||
      this.form.controls.date.invalid ||
      this.form.controls.price.invalid
    ) {
      return;
    }
    const value = this.form.value;
    const input: PriceObservationInput = {
      security_id: Number(value.security),
      date: String(value.date),
      price: Number(value.price),
    };
    this.dialogRef.close({ input } satisfies PriceDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}