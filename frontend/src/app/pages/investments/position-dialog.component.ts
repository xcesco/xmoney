import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  MatDialog,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatTooltip } from '@angular/material/tooltip';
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

import {
  OwnedAccount,
  OwnedCurrency,
  OwnedPosition,
  OwnedSecurity,
  PositionInput,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import {
  SecurityDialogComponent,
  SecurityDialogResult,
} from './security-dialog.component';

/** Inputs handed to the dialog when it opens. */
export interface PositionDialogData {
  /** The position being edited, or `null` when creating. */
  position: OwnedPosition | null;
  /** The securities registry (the picker's vocabulary). */
  securities: OwnedSecurity[];
  /** The accounts the position may hang from (`null` = none). */
  accounts: OwnedAccount[];
  /** The owned-currency vocabulary for the nested «Nuovo titolo»
   * dialog (issue #38 — the empty-catalog path creates inline). */
  currencies: OwnedCurrency[];
}

/** What the dialog resolves with when saved. */
export interface PositionDialogResult {
  input: PositionInput;
}

/** A security must be chosen (the select's empty string stays invalid —
 * a real validator because mat-form-field projects `<mat-error>` only
 * while the control's errorState is true; Material 21's matcher is
 * `invalid && (touched || submitted)`). */
const securityRequired: ValidatorFn = (control): ValidationErrors | null => {
  const value = control.value;
  return value === null || value === undefined || value === ''
    ? { securityRequired: true }
    : null;
};

/** The quantity must be a number ≥ 0 (0 is legal — the source's own
 * positions carry it; empty/NaN/negative are not). */
const quantityValid: ValidatorFn = (control): ValidationErrors | null => {
  const value = control.value;
  if (value === null || value === undefined || value === '') {
    return { invalidQuantity: true };
  }
  const n = Number(value);
  return Number.isNaN(n) || n < 0 ? { invalidQuantity: true } : null;
};

/**
 * Create/edit dialog for a position (Task 012): the security (required),
 * the account it hangs from (optional — the source's rows 2/4 carry
 * none) and the quantity (≥ 0). The backend re-checks every rule.
 */
@Component({
  selector: 'app-position-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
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
    <h2 mat-dialog-title>{{ title() }}</h2>
    <mat-dialog-content>
      <form class="position-form" [formGroup]="form">
        <div class="security-row">
          <mat-form-field class="security-row__field">
            <mat-label>{{ settings.t('investments.dialog.security') }}</mat-label>
            @if (securities().length === 0) {
              <!-- Issue #38: the empty registry gets its own creation
                 path — an empty select would be a dead end. -->
              <mat-select formControlName="security" [disabled]="true"
                         data-testid="position-dialog-security-empty">
                <mat-option value="">{{ settings.t('investments.dialog.securityEmpty') }}</mat-option>
              </mat-select>
            } @else {
              <mat-select formControlName="security" data-testid="position-dialog-security">
                @for (security of securities(); track security.id) {
                  <mat-option [value]="security.id">{{ securityLabel(security) }}</mat-option>
                }
              </mat-select>
            }
            @if (form.controls.security.touched && form.controls.security.invalid) {
              <mat-error>{{ settings.t('investments.dialog.securityError') }}</mat-error>
            }
          </mat-form-field>
          <button
            mat-icon-button
            type="button"
            [matTooltip]="settings.t('investments.newSecurity')"
            (click)="openSecurityDialog()"
            data-testid="position-dialog-new-security"
          >
            <xm-icon icon="navigation:add" [size]="20" [decorative]="true" />
          </button>
        </div>
        @if (securities().length === 0) {
          <p class="security-empty-hint" data-testid="position-dialog-security-hint">
            {{ settings.t('investments.dialog.securityEmptyHint') }}
          </p>
        }
        <mat-form-field>
          <mat-label>{{ settings.t('investments.dialog.account') }}</mat-label>
          <mat-select formControlName="account" data-testid="position-dialog-account">
            <mat-option value="">{{ settings.t('investments.dialog.accountNone') }}</mat-option>
            @for (account of data.accounts; track account.id) {
              <mat-option [value]="account.id">{{ account.name }}</mat-option>
            }
          </mat-select>
        </mat-form-field>
        <mat-form-field>
          <mat-label>{{ settings.t('investments.dialog.quantity') }}</mat-label>
          <input matInput type="number" step="any" formControlName="quantity"
                 data-testid="position-dialog-quantity" />
          @if (form.controls.quantity.touched && form.controls.quantity.invalid) {
            <mat-error>{{ settings.t('investments.dialog.quantityError') }}</mat-error>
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
        data-testid="position-dialog-save"
        (click)="save()"
      >
        {{ settings.t('investments.dialog.save') }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .position-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }

      .security-row {
        display: flex;
        align-items: flex-start;
        gap: var(--xmoney-space-2, 8px);
      }

      .security-row__field {
        flex: 1;
      }

      .security-empty-hint {
        margin: 0;
        color: var(--xmoney-muted, #666);
        font-size: var(--xmoney-text-sm-size, 14px);
      }
    `,
  ],
})
export class PositionDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<PositionDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<PositionDialogComponent>);
  private readonly dialog = inject(MatDialog);

  // -- Nested «Nuovo titolo» (issue #38) ------------------------------------

  /** The dialog's working copy of the registry: a security created
   * through the nested dialog is appended and selected **without
   * losing the draft** (account/quantity stay as typed). */
  protected readonly securities = signal<OwnedSecurity[]>([...this.data.securities]);
  private readonly currenciesWorking = signal<OwnedCurrency[]>([...this.data.currencies]);

  protected openSecurityDialog(): void {
    const ref = this.dialog.open(SecurityDialogComponent, {
      width: 'min(440px, 92vw)',
      data: {
        currencies: this.currenciesWorking(),
        securities: this.securities(),
      },
    });
    ref.afterClosed().subscribe((result: SecurityDialogResult | undefined) => {
      if (!result) return;
      this.securities.update((list) => [...list, result.security]);
      this.form.controls.security.setValue(result.security.id);
    });
  }

  protected readonly title = computed(() =>
    this.data.position
      ? this.settings.t('investments.dialog.editTitle')
      : this.settings.t('investments.dialog.newTitle'),
  );

  protected readonly form = new FormGroup({
    security: new FormControl(this.data.position?.security_id ?? '', [securityRequired]),
    account: new FormControl(this.data.position?.account_id ?? ''),
    quantity: new FormControl(this.data.position?.quantity.toString() ?? '', [quantityValid]),
  });

  /** Label with the ticker in parentheses when it exists. */
  protected securityLabel(security: OwnedSecurity): string {
    return security.symbol ? `${security.name} (${security.symbol})` : security.name;
  }

  protected save(): void {
    // Re-run both validators and surface their errors (a control's
    // validators only rerun on *its own* edits — the budget-dialog
    // lesson).
    this.form.controls.security.updateValueAndValidity({ emitEvent: false });
    this.form.controls.security.markAsTouched();
    this.form.controls.quantity.updateValueAndValidity({ emitEvent: false });
    this.form.controls.quantity.markAsTouched();
    if (this.form.controls.security.invalid || this.form.controls.quantity.invalid) {
      return;
    }
    const value = this.form.value;
    const account = value.account;
    const input: PositionInput = {
      security_id: Number(value.security),
      account_id:
        account === null || account === undefined || account === ''
          ? null
          : Number(account),
      quantity: Number(value.quantity),
    };
    this.dialogRef.close({ input } satisfies PositionDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}