import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
} from '@angular/core';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';
import { MatButton, MatIconButton } from '@angular/material/button';
import {
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  ValidatorFn,
} from '@angular/forms';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatTooltip } from '@angular/material/tooltip';

import { ApiService, apiErrorMessage } from '../../core/api.service';
import {
  OwnedCurrency,
  OwnedSecurity,
  SecurityInput,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';

/** Inputs handed to the dialog when it opens. */
export interface SecurityDialogData {
  /** Currencies of the owned database (`GET /owned/currencies`); the
   * picker's vocabulary is the owned id, and an empty catalog gets an
   * inline creation form (issue #38). */
  currencies: OwnedCurrency[];
  /** The securities registry — the duplicate-name **warning** keys on
   * it (a symbol alone is never a uniqueness key). */
  securities: OwnedSecurity[];
}

/** What the dialog resolves with when saved. Both consumers need the
 * created security's id (the position picker selects it, the page
 * selects it for the chart), so the dialog POSTs itself and closes
 * with the full read model. */
export interface SecurityDialogResult {
  security: OwnedSecurity;
}

/** The name is required (a real validator — Material 21 projects
 * `<mat-error>` only while the control's errorState is true). */
const nameRequired: ValidatorFn = (control): ValidationErrors | null => {
  const value = control.value;
  return value === null || value === undefined || String(value).trim() === ''
    ? { required: true }
    : null;
};

/** The coupon is optional; when present it must be a finite number. */
const couponValid: ValidatorFn = (control): ValidationErrors | null => {
  const value = control.value;
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? null : { invalidCoupon: true };
};

/**
 * Create dialog for a security inside XMoney (issue #38): the name
 * (required), the optional symbol, the quotation currency (owned id
 * vocabulary, with the account dialog's inline currency creation for
 * the empty-catalog path), the watchlist flag and the bond fields.
 * The duplicate check is name-based and **warns** without blocking —
 * a shared symbol (the same ticker on two exchanges) is legal.
 */
@Component({
  selector: 'app-security-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
    MatCheckbox,
    MatIconButton,
    ReactiveFormsModule,
    MatError,
    MatFormField,
    MatLabel,
    MatInput,
    MatOption,
    MatSelect,
    MatTooltip,
    XMoneyIconComponent,
  ],
  template: `
    <h2 mat-dialog-title>{{ settings.t('investments.dialog.newSecurityTitle') }}</h2>
    <mat-dialog-content>
      <form class="security-form" [formGroup]="form">
        <mat-form-field>
          <mat-label>{{ settings.t('investments.dialog.securityName') }}</mat-label>
          <input matInput formControlName="name" data-testid="security-dialog-name" />
          @if (form.controls.name.touched && form.controls.name.invalid) {
            <mat-error>{{ settings.t('investments.dialog.securityNameError') }}</mat-error>
          }
        </mat-form-field>
        @if (duplicate()) {
          <p class="dup-hint" data-testid="security-dialog-dup">
            {{ settings.t('investments.dialog.securityDuplicate') }}
          </p>
        }
        <mat-form-field>
          <mat-label>{{ settings.t('investments.dialog.securitySymbol') }}</mat-label>
          <input matInput formControlName="symbol" data-testid="security-dialog-symbol" />
        </mat-form-field>

        <!-- Currency picker (the account dialog's pattern): the owned
           vocabulary, with an inline creation form for the empty
           catalog (issue #38). -->
        <div class="currency-row">
          <mat-form-field class="currency-row__field">
            <mat-label>{{ settings.t('investments.dialog.securityCurrency') }}</mat-label>
            <mat-select [formControl]="currencyId" data-testid="security-dialog-currency">
              <mat-option value="">
                {{ settings.t('investments.dialog.securityCurrencyNone') }}
              </mat-option>
              @for (currency of currencies(); track currency.id) {
                <mat-option [value]="currency.id">
                  {{ currency.iso_code ?? currency.name }}
                </mat-option>
              }
            </mat-select>
          </mat-form-field>
          @if (!creatingCurrency()) {
            <button
              mat-icon-button
              type="button"
              [matTooltip]="settings.t('investments.dialog.currencyNew')"
              (click)="toggleCurrencyForm()"
              data-testid="security-dialog-currency-new"
            >
              <xm-icon icon="navigation:add" [size]="20" [decorative]="true" />
            </button>
          }
        </div>
        @if (creatingCurrency()) {
          <div class="currency-form" data-testid="security-dialog-currency-form">
            <mat-form-field>
              <mat-label>{{ settings.t('investments.dialog.currencyName') }}</mat-label>
              <input matInput [formControl]="newCurrencyName" data-testid="security-dialog-currency-name" />
              @if (newCurrencyName.invalid && newCurrencyName.touched) {
                <mat-error>{{ settings.t('investments.dialog.currencyNameError') }}</mat-error>
              }
            </mat-form-field>
            <mat-form-field>
              <mat-label>{{ settings.t('investments.dialog.currencyIso') }}</mat-label>
              <input matInput [formControl]="newCurrencyIso" data-testid="security-dialog-currency-iso" />
            </mat-form-field>
            <mat-form-field>
              <mat-label>{{ settings.t('investments.dialog.currencySymbol') }}</mat-label>
              <input matInput [formControl]="newCurrencySymbol" data-testid="security-dialog-currency-symbol" />
            </mat-form-field>
            <div class="currency-form__actions">
              <button mat-button type="button" (click)="toggleCurrencyForm()" data-testid="security-dialog-currency-cancel">
                {{ settings.t('common.cancel') }}
              </button>
              <button
                mat-flat-button
                type="button"
                [disabled]="currencySaving()"
                (click)="saveCurrency()"
                data-testid="security-dialog-currency-save"
              >
                {{ settings.t('investments.dialog.currencySave') }}
              </button>
            </div>
            @if (currencyError(); as message) {
              <p class="currency-form__error" data-testid="security-dialog-currency-error">{{ message }}</p>
            }
          </div>
        }

        <mat-checkbox [formControl]="watchlist" data-testid="security-dialog-watchlist">
          {{ settings.t('investments.dialog.securityWatchlist') }}
        </mat-checkbox>
        <mat-form-field>
          <mat-label>{{ settings.t('investments.dialog.securityMaturity') }}</mat-label>
          <input matInput type="date" formControlName="maturity" data-testid="security-dialog-maturity" />
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ settings.t('investments.dialog.securityCoupon') }}</mat-label>
          <input matInput type="number" step="any" formControlName="coupon"
                 data-testid="security-dialog-coupon" />
          @if (form.controls.coupon.touched && form.controls.coupon.invalid) {
            <mat-error>{{ settings.t('investments.dialog.securityCouponError') }}</mat-error>
          }
        </mat-form-field>
        @if (error(); as message) {
          <p class="form-error" data-testid="security-dialog-error">{{ message }}</p>
        }
      </form>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="cancel()" data-testid="security-dialog-cancel">
        {{ settings.t('common.cancel') }}
      </button>
      <button
        mat-flat-button
        type="button"
        [disabled]="saving()"
        data-testid="security-dialog-save"
        (click)="save()"
      >
        {{ settings.t('investments.dialog.save') }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .security-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }

      .dup-hint {
        margin: 0;
        color: var(--xmoney-warning, #9a6700);
        font-size: var(--xmoney-text-sm-size, 14px);
      }

      .currency-row {
        display: flex;
        align-items: flex-start;
        gap: var(--xmoney-space-2, 8px);
      }

      .currency-row__field {
        flex: 1;
      }

      .currency-form {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 0 var(--xmoney-space-2, 8px);
      }

      .currency-form__actions {
        grid-column: 1 / -1;
        display: flex;
        justify-content: flex-end;
        gap: var(--xmoney-space-2, 8px);
      }

      .currency-form__error {
        grid-column: 1 / -1;
        margin: 0;
        color: var(--xmoney-negative, #b3261e);
        font-size: var(--xmoney-text-sm-size, 14px);
      }

      .form-error {
        margin: 0;
        color: var(--xmoney-negative, #b3261e);
        font-size: var(--xmoney-text-sm-size, 14px);
      }
    `,
  ],
})
export class SecurityDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<SecurityDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<SecurityDialogComponent>);
  private readonly api = inject(ApiService);

  // -- Currency setup (the account dialog's pattern) ---------------------------

  /** The dialog's working copy of the currency list: a currency
   * created inline is appended and selectable without reopening. */
  protected readonly currencies = signal<OwnedCurrency[]>([...this.data.currencies]);

  /** True while the inline «nuova valuta» form replaces the select. */
  protected readonly creatingCurrency = signal(false);
  protected readonly newCurrencyName = new FormControl<string>('', { nonNullable: true });
  protected readonly newCurrencyIso = new FormControl<string>('', { nonNullable: true });
  protected readonly newCurrencySymbol = new FormControl<string>('', { nonNullable: true });
  protected readonly currencySaving = signal(false);
  protected readonly currencyError = signal<string | null>(null);

  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [nameRequired] }),
    symbol: new FormControl('', { nonNullable: true }),
    maturity: new FormControl('', { nonNullable: true }),
    coupon: new FormControl('', { nonNullable: true, validators: [couponValid] }),
  });

  protected readonly currencyId = new FormControl<number | null>(null);
  protected readonly watchlist = new FormControl<boolean>(false, { nonNullable: true });

  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  /** The live duplicate warning: the trimmed name matches an existing
   * security's name case-insensitively. A warning, never a block —
   * the backend rejects the exact duplicate (409) and the user may
   * mean the two.
   *
   * A **method**, not a computed: it reads `form.controls.name.value`,
   * a plain FormControl property that no signal tracks — a computed
   * would evaluate once and never re-run (the ADR-017 family). The
   * template calls it per change-detection cycle. */
  protected duplicate(): boolean {
    const name = this.form.controls.name.value.trim().toLowerCase();
    if (name.length === 0) return false;
    return this.data.securities.some(
      (security) => security.name.trim().toLowerCase() === name,
    );
  }

  /** Starts (or cancels) the inline currency creation. */
  protected toggleCurrencyForm(): void {
    this.creatingCurrency.update((open) => !open);
    this.currencyError.set(null);
  }

  /** Creates the currency, selects it and returns to the picker. */
  protected saveCurrency(): void {
    const name = this.newCurrencyName.value.trim();
    if (name.length === 0 || this.currencySaving()) {
      this.newCurrencyName.markAsTouched();
      return;
    }
    this.currencySaving.set(true);
    this.currencyError.set(null);
    this.api
      .createCurrency({
        name,
        iso_code: this.newCurrencyIso.value.trim() || null,
        symbol: this.newCurrencySymbol.value.trim() || null,
      })
      .subscribe({
        next: (created) => {
          this.currencies.update((list) => [...list, created]);
          this.currencyId.setValue(created.id);
          this.creatingCurrency.set(false);
          this.currencySaving.set(false);
        },
        error: (err: unknown) => {
          this.currencySaving.set(false);
          this.currencyError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
        },
      });
  }

  protected save(): void {
    // Re-run both validators and surface their errors (the budget-
    // dialog lesson: a control's validators only rerun on its own edits).
    this.form.controls.name.updateValueAndValidity({ emitEvent: false });
    this.form.controls.name.markAsTouched();
    this.form.controls.coupon.updateValueAndValidity({ emitEvent: false });
    this.form.controls.coupon.markAsTouched();
    if (this.form.controls.name.invalid || this.form.controls.coupon.invalid) {
      return;
    }
    if (this.saving()) return;
    this.saving.set(true);
    this.error.set(null);
    const value = this.form.value;
    const maturity = String(value.maturity ?? '').trim();
    const coupon = String(value.coupon ?? '').trim();
    const input: SecurityInput = {
      name: String(value.name).trim(),
      symbol: String(value.symbol ?? '').trim() || null,
      currency_id: this.currencyId.value,
      watchlist: this.watchlist.value,
      maturity_date: maturity.length > 0 ? maturity : null,
      coupon_rate: coupon.length > 0 ? Number(coupon) : null,
    };
    this.api.createOwnedSecurity(input).subscribe({
      next: (created) => {
        this.saving.set(false);
        this.dialogRef.close({ security: created } satisfies SecurityDialogResult);
      },
      error: (err: unknown) => {
        this.saving.set(false);
        // The backend's message (the duplicate conflict names the
        // existing security) when it carries one; the form stays open.
        this.error.set(
          apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
        );
      },
    });
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}