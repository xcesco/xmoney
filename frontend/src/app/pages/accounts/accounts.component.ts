import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatCard, MatCardContent } from '@angular/material/card';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatMenu, MatMenuItem } from '@angular/material/menu';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { Router } from '@angular/router';
import { finalize, forkJoin } from 'rxjs';

import { ApiService, apiErrorMessage } from '../../core/api.service';
import { TranslationKey } from '../../core/i18n';
import { AccountKind, OwnedAccount, OwnedCurrency } from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { UiPreferencesService } from '../../core/ui-preferences.service';
import { FavoriteAccountsService } from '../../core/favorite-accounts.service';
import { accountKindIconId } from '../../core/entity-icon-mapping';
import {
  FinancialInstitution,
  FinancialInstitutionsService,
} from '../../core/financial-institutions.service';
import { ConfirmService } from '../../ui/confirm.service';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import { AmountComponent } from '../../ui/amount.component';
import { BadgeComponent } from '../../ui/badge.component';
import { EmptyStateComponent } from '../../ui/empty-state.component';
import { FinancialInstitutionIconComponent } from '../../ui/financial-institution-icon.component';
import { RowContextAnchorComponent } from '../../ui/row-context-anchor.component';
import {
  AccountDialogComponent,
  AccountDialogData,
  AccountDialogResult,
} from './account-dialog.component';

/** Canonical display order of the kinds — stable, never reordered by data. */
export const ACCOUNT_KIND_ORDER: readonly AccountKind[] = [
  'bank',
  'cash',
  'credit',
  'investment',
  'other',
];

/**
 * Entity-catalogue pictogram per kind (Task 016). The mapping lives in
 * `core/entity-icon-mapping.ts` — the page only renders it through
 * `<xm-icon>`, never through file paths.
 */

/** One currency slice inside a kind group, with its subtotal. */
export interface CurrencyGroup {
  /** ISO code of the currency; `null` = accounts without one (grouped last). */
  iso: string | null;
  accounts: OwnedAccount[];
  /** SUM of the balances of the slice's accounts (computed, never stored). */
  subtotal: number;
}

/** One account-kind group with its currency slices. */
export interface KindGroup {
  kind: AccountKind;
  label: string;
  currencyGroups: CurrencyGroup[];
  count: number;
}

/**
 * Groups accounts by kind (canonical order), then by currency, computing
 * one subtotal per currency slice. Pure function — tested directly.
 */
export function groupAccounts(
  accounts: readonly OwnedAccount[],
  t: (key: TranslationKey) => string,
): KindGroup[] {
  const groups: KindGroup[] = [];
  for (const kind of ACCOUNT_KIND_ORDER) {
    const inKind = accounts.filter((account) => account.account_kind === kind);
    if (inKind.length === 0) continue;

    const byCurrency = new Map<string | null, OwnedAccount[]>();
    for (const account of inKind) {
      const slice = byCurrency.get(account.currency_iso) ?? [];
      slice.push(account);
      byCurrency.set(account.currency_iso, slice);
    }
    const currencyGroups: CurrencyGroup[] = [...byCurrency.entries()]
      .map(([iso, slice]) => ({
        iso,
        accounts: slice,
        subtotal: slice.reduce((sum, account) => sum + account.balance, 0),
      }))
      .sort((a, b) => {
        // Currency-ordered slices; the no-currency slice goes last.
        if (a.iso === null) return 1;
        if (b.iso === null) return -1;
        return a.iso.localeCompare(b.iso);
      });

    groups.push({
      kind,
      label: t(`accounts.kind.${kind}` as TranslationKey),
      currencyGroups,
      count: inKind.length,
    });
  }
  return groups;
}

/**
 * Accounts page (Task 006): CRUD-ish management of the XMoney-owned
 * accounts. Balances come from the owned ledger (computed by the API,
 * never stored); grouping by kind and per-currency subtotals cover the
 * ACC-002 rows of the coverage matrix. Close/reopen is non-destructive.
 */
@Component({
  selector: 'app-accounts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AmountComponent,
    BadgeComponent,
    EmptyStateComponent,
    FinancialInstitutionIconComponent,
    MatButton,
    MatCard,
    MatCardContent,
    MatCheckbox,
    MatFormField,
    MatIconButton,
    MatInput,
    MatLabel,
    MatMenu,
    MatMenuItem,
    MatProgressSpinner,
    MatTooltip,
    XMoneyIconComponent,
    RowContextAnchorComponent,
  ],
  templateUrl: './accounts.component.html',
  styleUrl: './accounts.component.scss',
})
export class AccountsComponent {
  protected readonly api = inject(ApiService);
  protected readonly settings = inject(SettingsService);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);
  private readonly snackbar = inject(MatSnackBar);
  private readonly confirmService = inject(ConfirmService);
  private readonly institutions = inject(FinancialInstitutionsService);
  // Captured once: `load()` also runs from subscribe callbacks, where no
  // injection context exists (NG0203 with the bare `takeUntilDestroyed()`).
  private readonly destroyRef = inject(DestroyRef);

  protected readonly accounts = signal<OwnedAccount[]>([]);
  protected readonly currencies = signal<OwnedCurrency[]>([]);
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly search = signal('');
  /** Persisted across sessions (ADR-017); the search box stays ephemeral. */
  protected readonly hideClosed = inject(UiPreferencesService).persistedSignal<boolean>(
    'accounts.hideClosed',
    false,
  );
  /** Issue #14: the shared favorite selection (the star toggles it). */
  protected readonly favorites = inject(FavoriteAccountsService);

  /** Search (name/institution) + hide-closed filter. */
  protected readonly visible = computed(() => {
    const needle = this.search().trim().toLowerCase();
    return this.accounts().filter((account) => {
      if (this.hideClosed() && account.closed) return false;
      if (needle.length === 0) return true;
      return (
        account.name.toLowerCase().includes(needle) ||
        (account.institution ?? '').toLowerCase().includes(needle)
      );
    });
  });

  protected readonly groups = computed(() =>
    groupAccounts(this.visible(), (key) => this.settings.t(key)),
  );

  constructor() {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    forkJoin({
      accounts: this.api.ownedAccounts(),
      // Issue #1: the **owned** currency list (the writable vocabulary)
      // instead of the domain's — it works with no source at all, and
      // its ids reach XMoney-created currencies.
      currencies: this.api.ownedCurrencies(),
    })
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.loading.set(false)),
      )
      .subscribe({
        next: ({ accounts, currencies }) => {
          this.accounts.set(accounts);
          this.currencies.set(currencies);
        },
        error: (err: unknown) => {
          this.errorMessage.set(err instanceof Error ? err.message : String(err));
        },
      });
  }

  /**
   * Marks or unmarks the account as a dashboard favorite (issue #14).
   * A display preference, not a data mutation: no confirmation dialog
   * (the D11 family) — the filled star is the feedback.
   */
  protected toggleFavorite(account: OwnedAccount): void {
    this.favorites.toggle(account.id);
  }

  protected isFavorite(id: number): boolean {
    return this.favorites.isFavorite(id);
  }

  /** Opens the transaction register pre-filtered on this account. */
  protected viewTransactions(account: OwnedAccount): void {
    void this.router.navigate(['/transactions'], {
      queryParams: { account: account.id },
    });
  }

  protected kindLabel(kind: AccountKind): string {
    return this.settings.t(`accounts.kind.${kind}` as TranslationKey);
  }

  protected kindIcon(kind: AccountKind): string {
    return accountKindIconId(kind);
  }

  /**
   * The account's icon is a **bank logo** when the stored `icon_id`
   * resolves to an institution (the picker's vocabulary — Task 016
   * follow-up, user feedback); `null` otherwise (the kind's default,
   * or a legacy entity-catalogue id rendered through `accountIcon`).
   */
  protected accountBank(account: OwnedAccount): FinancialInstitution | null {
    return account.icon_id === null ? null : this.institutions.byId(account.icon_id);
  }

  /**
   * The account's entity pictogram: the user's choice when one is
   * stored, the kind's pictogram otherwise. The colour is bound
   * separately in the template (`custom` when `icon_color` is set,
   * `semantic` otherwise).
   */
  protected accountIcon(account: OwnedAccount): string {
    return account.icon_id ?? accountKindIconId(account.account_kind);
  }

  /** Opens the create/edit dialog; the result drives create-or-update. */
  protected openDialog(account: OwnedAccount | null): void {
    const data: AccountDialogData = { account, currencies: this.currencies() };
    const ref = this.dialog.open(AccountDialogComponent, {
      width: 'min(480px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: AccountDialogResult | undefined) => {
        if (!result) return;
        const doneKey: TranslationKey = account ? 'accounts.updated' : 'accounts.created';
        const request = account
          ? this.api.updateOwnedAccount(account.id, result.input)
          : this.api.createOwnedAccount(result.input);
        request.subscribe({
          next: () => {
            this.notify(this.settings.t(doneKey));
            this.load();
          },
          // Issue #37: surface the backend's message when it carries
          // one (actionable), the generic key otherwise.
          error: (err: unknown) =>
            this.notify(
              apiErrorMessage(err) ?? this.settings.t('accounts.actionFailed'),
            ),
        });
      });
  }

  /**
   * Closes or reopens an account (non-destructive both ways). Every
   * state-changing operation opens the generic confirmation dialog
   * first (UI kit rule): cancel leaves the account untouched.
   */
  protected toggleClosed(account: OwnedAccount): void {
    const closing = !account.closed;
    this.confirmService
      .confirm({
        title: this.settings.t(
          closing ? 'accounts.closeConfirm.title' : 'accounts.reopenConfirm.title',
        ),
        message: this.settings.t(
          closing ? 'accounts.closeConfirm.message' : 'accounts.reopenConfirm.message',
          { name: account.name },
        ),
        icon: closing ? 'archive' : 'unarchive',
        tone: closing ? 'warning' : 'positive',
        confirmLabel: this.settings.t(closing ? 'accounts.close' : 'accounts.reopen'),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        const request = closing
          ? this.api.closeOwnedAccount(account.id)
          : this.api.reopenOwnedAccount(account.id);
        request.subscribe({
          next: () => {
            this.notify(
              this.settings.t(
                closing ? 'accounts.closedMessage' : 'accounts.reopenedMessage',
              ),
            );
            this.load();
          },
          // Issue #37: actionable error when the backend names one.
          error: (err: unknown) =>
            this.notify(
              apiErrorMessage(err) ?? this.settings.t('accounts.actionFailed'),
            ),
        });
      });
  }

  private notify(message: string): void {
    this.snackbar.open(message, this.settings.t('common.ok'), {
      duration: 4000,
      panelClass: 'xm-snackbar',
    });
  }
}