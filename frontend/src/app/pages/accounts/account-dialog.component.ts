import {
  ChangeDetectionStrategy,
  Component,
  computed,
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
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatTooltip } from '@angular/material/tooltip';

import { accountKindIconId } from '../../core/entity-icon-mapping';
import { ApiService, apiErrorMessage } from '../../core/api.service';
import {
  FinancialInstitution,
  FinancialInstitutionsService,
} from '../../core/financial-institutions.service';
import { TranslationKey } from '../../core/i18n';
import { SettingsService } from '../../core/settings.service';
import { AccountKind, AccountInput, OwnedAccount, OwnedCurrency } from '../../core/models';
import { FinancialInstitutionIconComponent } from '../../ui/financial-institution-icon.component';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import { ACCOUNT_KIND_ORDER } from './accounts.component';

/** Inputs handed to the dialog when it opens. */
export interface AccountDialogData {
  /** The account being edited, or `null` when creating. */
  account: OwnedAccount | null;
  /** Currencies of the owned database (`GET /owned/currencies`); the
   * picker's vocabulary is the **owned id** (issue #1), so a currency
   * created inside XMoney can be selected too. */
  currencies: OwnedCurrency[];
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
    MatIconButton,
    ReactiveFormsModule,
    MatError,
    MatFormField,
    MatLabel,
    MatInput,
    MatSelect,
    MatOption,
    MatTooltip,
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

      .currency-row {
        display: flex;
        align-items: flex-start;
        gap: var(--xmoney-space-2, 8px);
      }

      .currency-row__field {
        flex: 1;
      }

      .currency-form {
        flex: 1;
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
    `,
  ],
})
export class AccountDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<AccountDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<AccountDialogComponent>);
  private readonly institutions = inject(FinancialInstitutionsService);
  private readonly api = inject(ApiService);

  protected readonly kindOrder = ACCOUNT_KIND_ORDER;

  // -- Currency setup (issue #1) --------------------------------------------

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

  // Pre-seeded with the **owned** id (issue #1): the picker's
  // vocabulary. An account on an XMoney-created currency has
  // `currency_id === null` (no source handle) but keeps its owned id.
  protected readonly currencyId = new FormControl<number | null>(
    this.data.account?.currency_owned_id ?? null,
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
          // Issue #37: the backend's message (e.g. the duplicate
          // conflict names the existing currency) when it carries one;
          // the transport's own message otherwise. The form stays open
          // for correction.
          this.currencyError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
        },
      });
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