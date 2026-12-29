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

import { ListingInput, OwnedListing } from '../../core/models';
import { SettingsService } from '../../core/settings.service';

/** Inputs handed to the dialog when it opens. */
export interface ListingDialogData {
  /** The listing being edited, or `null` when creating. */
  listing: OwnedListing | null;
  /** The security the mapping points at (fixed on create). */
  securityId: number;
  /** Its display name (the dialog's context line). */
  securityName: string;
}

/** What the dialog resolves with when saved. */
export interface ListingDialogResult {
  input: ListingInput;
}

/** The provider id must be present (a real validator because
 * mat-form-field projects `<mat-error>` only while the control's
 * errorState is true — the Material 21 lesson). */
const providerRequired: ValidatorFn = (control): ValidationErrors | null => {
  const value = control.value;
  return value === null || value === undefined || String(value).trim() === ''
    ? { providerRequired: true }
    : null;
};

/** The provider instrument key must be present. */
const keyRequired: ValidatorFn = (control): ValidationErrors | null => {
  const value = control.value;
  return value === null || value === undefined || String(value).trim() === ''
    ? { keyRequired: true }
    : null;
};

/**
 * Create/edit dialog for a provider mapping (EPIC #3 / T05): the
 * security is fixed by the row that opened it; the provider, its
 * instrument key (and the optional secondary key / MIC / quotation
 * currency) are what the refresh service resolves before calling the
 * port. The API writes always carry `manual: true`.
 */
@Component({
  selector: 'app-listing-dialog',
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
      <p class="context">{{ data.securityName }}</p>
      <form class="listing-form" [formGroup]="form">
        <mat-form-field>
          <mat-label>{{ settings.t('portfolio.dialog.provider') }}</mat-label>
          <input
            matInput
            type="text"
            formControlName="provider"
            data-testid="listing-dialog-provider"
          />
          @if (form.controls.provider.touched && form.controls.provider.invalid) {
            <mat-error>{{ settings.t('portfolio.dialog.providerError') }}</mat-error>
          }
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ settings.t('portfolio.dialog.providerKey') }}</mat-label>
          <input
            matInput
            type="text"
            formControlName="provider_key"
            data-testid="listing-dialog-key"
          />
          @if (form.controls.provider_key.touched && form.controls.provider_key.invalid) {
            <mat-error>{{ settings.t('portfolio.dialog.keyError') }}</mat-error>
          }
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ settings.t('portfolio.dialog.providerKey2') }}</mat-label>
          <input
            matInput
            type="text"
            formControlName="provider_key2"
            data-testid="listing-dialog-key2"
          />
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ settings.t('portfolio.dialog.mic') }}</mat-label>
          <input matInput type="text" formControlName="mic" data-testid="listing-dialog-mic" />
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ settings.t('portfolio.dialog.currency') }}</mat-label>
          <input
            matInput
            type="text"
            formControlName="currency_iso"
            data-testid="listing-dialog-currency"
          />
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
        data-testid="listing-dialog-save"
        (click)="save()"
      >
        {{ settings.t('portfolio.dialog.save') }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .context {
        margin: 0 0 var(--xmoney-space-2, 8px);
        font-size: var(--xmoney-text-sm-size, 0.875rem);
        color: var(--xmoney-text-muted);
      }

      .listing-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }
    `,
  ],
})
export class ListingDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<ListingDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<ListingDialogComponent>);

  protected readonly title = computed(() =>
    this.data.listing
      ? this.settings.t('portfolio.dialog.editTitle')
      : this.settings.t('portfolio.dialog.title'),
  );

  protected readonly form = new FormGroup({
    provider: new FormControl(this.data.listing?.provider ?? 'milano-finanza', [
      providerRequired,
    ]),
    provider_key: new FormControl(this.data.listing?.provider_key ?? '', [keyRequired]),
    provider_key2: new FormControl(this.data.listing?.provider_key2 ?? ''),
    mic: new FormControl(this.data.listing?.mic ?? ''),
    currency_iso: new FormControl(this.data.listing?.currency_iso ?? ''),
  });

  protected save(): void {
    // Re-run both validators and surface their errors (a control's
    // validators only rerun on *its own* edits — the budget-dialog
    // lesson).
    this.form.controls.provider.updateValueAndValidity({ emitEvent: false });
    this.form.controls.provider.markAsTouched();
    this.form.controls.provider_key.updateValueAndValidity({ emitEvent: false });
    this.form.controls.provider_key.markAsTouched();
    if (this.form.controls.provider.invalid || this.form.controls.provider_key.invalid) {
      return;
    }
    const value = this.form.value;
    const optional = (raw: string | null | undefined): string | null => {
      const trimmed = (raw ?? '').trim();
      return trimmed.length === 0 ? null : trimmed;
    };
    const input: ListingInput = {
      security_id: this.data.securityId,
      provider: String(value.provider).trim(),
      provider_key: String(value.provider_key).trim(),
      provider_key2: optional(value.provider_key2),
      mic: optional(value.mic),
      currency_iso: optional(value.currency_iso),
    };
    this.dialogRef.close({ input } satisfies ListingDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}