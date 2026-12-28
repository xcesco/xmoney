import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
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
import { MatCheckbox } from '@angular/material/checkbox';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';

import { accountKindIconId } from '../../core/entity-icon-mapping';
import {
  FinancialInstitution,
  FinancialInstitutionsService,
} from '../../core/financial-institutions.service';
import { TranslationKey } from '../../core/i18n';
import { SettingsService } from '../../core/settings.service';
import { AccountKind, AccountInput, Currency, OwnedAccount } from '../../core/models';
import { FinancialInstitutionIconComponent } from '../../ui/financial-institution-icon.component';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import { ACCOUNT_KIND_ORDER } from './accounts.component';

/** Inputs handed to the dialog when it opens. */
export interface AccountDialogData {
  /** The account being edited, or `null` when creating. */
  account: OwnedAccount | null;
  /** Currencies from the domain models (`Currency.id` = source handle). */
  currencies: Currency[];
}

/** What the dialog resolves with when saved. */
export interface AccountDialogResult {
  input: AccountInput;
}

/** The custom colour seeded when the account had none. */
const DEFAULT_CUSTOM_COLOR = '#E2001A';

/**
 * Create/edit dialog for an owned account (Task 006). Name is required
 * and trimmed; currency is optional ("— nessuna valuta —" → `null`);
 * the kind list follows the canonical order; institution is optional.
 *
 * Task 016 follow-up: the account's icon is a **bank logo** chosen
 * from the institution catalogue (user feedback: the generic kind
 * pictogram for every account was not enough). `null` icon = the
 * kind's pictogram; the suggested-colour checkbox stores `null`
 * colour. A stored entity-catalogue id (pre-follow-up values) still
 * renders through `<xm-icon>`.
 */
@Component({
  selector: 'app-account-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
    MatCheckbox,
    ReactiveFormsModule,
    MatError,
    MatFormField,
    MatLabel,
    MatInput,
    MatSelect,
    MatOption,
    FinancialInstitutionIconComponent,
    XMoneyIconComponent,
  ],
  templateUrl: './account-dialog.component.html',
  styles: [
    `
      .account-form {
        display: grid;
        gap: var(--xmoney-space-3, 12px);
        padding-block-end: var(--xmoney-space-2, 8px);
      }

      .icon-color-row {
        display: flex;
        align-items: center;
        gap: var(--xmoney-space-3, 12px);
        flex-wrap: wrap;
      }

      .icon-color-row__label {
        font-size: var(--xmoney-text-sm-size, 14px);
      }

      .icon-color-input {
        inline-size: 40px;
        block-size: 32px;
        padding: 0;
        border: 1px solid var(--xmoney-border, #ccc);
        border-radius: var(--xmoney-radius-sm, 4px);
        background: none;
        cursor: pointer;
      }
    `,
  ],
})
export class AccountDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<AccountDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<AccountDialogComponent>);
  private readonly institutions = inject(FinancialInstitutionsService);

  protected readonly kindOrder = ACCOUNT_KIND_ORDER;

  /** The bank logos the picker offers, in registry order. */
  protected readonly banks: readonly FinancialInstitution[] = this.institutions.institutions;

  protected readonly title = computed(() =>
    this.data.account
      ? this.settings.t('accounts.dialog.editTitle')
      : this.settings.t('accounts.dialog.newTitle'),
  );

  protected readonly name = new FormControl<string>(this.data.account?.name ?? '', {
    nonNullable: true,
    validators: [Validators.required],
  });

  protected readonly currencyId = new FormControl<number | null>(
    this.data.account?.currency_id ?? null,
  );

  protected readonly kind = new FormControl<AccountKind>(
    this.data.account?.account_kind ?? 'bank',
    { nonNullable: true },
  );

  protected readonly institution = new FormControl<string>(
    this.data.account?.institution ?? '',
    { nonNullable: true },
  );

  /** `null` = the kind's pictogram; a bank id = the user's choice. */
  protected readonly iconId = new FormControl<string | null>(
    this.data.account?.icon_id ?? null,
  );

  /** The suggested-colour checkbox: checked → `null` colour is saved. */
  protected readonly useSuggestedColor = signal(this.data.account?.icon_color == null);

  /** The custom colour; seeded from the stored one, never from the data. */
  protected readonly customColor = signal(
    this.data.account?.icon_color ?? DEFAULT_CUSTOM_COLOR,
  );

  protected kindLabel(kind: AccountKind): string {
    return this.settings.t(`accounts.kind.${kind}` as TranslationKey);
  }

  protected kindIcon(kind: AccountKind): string {
    return accountKindIconId(kind);
  }

  /**
   * The chosen icon when it is a bank id (the picker's vocabulary);
   * a stored entity-catalogue id resolves to `null` here and the
   * preview falls through to the entity pictogram.
   */
  protected previewBank(): FinancialInstitution | null {
    const id = this.iconId.value;
    return id === null ? null : this.institutions.byId(id);
  }

  /** The picker's live preview: the chosen icon, or the kind's default. */
  protected previewIcon(): string {
    return this.iconId.value ?? accountKindIconId(this.kind.value);
  }

  /** The colour the preview should use (custom mode only when unset). */
  protected previewColor(): string | null {
    return this.useSuggestedColor() ? null : this.customColor();
  }

  protected save(): void {
    if (this.name.invalid) {
      this.name.markAsTouched();
      return;
    }
    const input: AccountInput = {
      name: this.name.value.trim(),
      currency_id: this.currencyId.value,
      account_kind: this.kind.value,
      institution: this.institution.value.trim() || null,
      icon_id: this.iconId.value,
      icon_color: this.useSuggestedColor() ? null : this.customColor(),
    };
    this.dialogRef.close({ input } satisfies AccountDialogResult);
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}