import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CdkDrag, CdkDragDrop, CdkDropList } from '@angular/cdk/drag-drop';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatCard, MatCardContent } from '@angular/material/card';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatDivider } from '@angular/material/divider';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { ActivatedRoute, Router } from '@angular/router';
import { finalize, forkJoin } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { TranslationKey } from '../../core/i18n';
import {
  OwnedAccount,
  OwnedCategory,
  OwnedClassification,
  OwnedClassificationItem,
  OwnedPayee,
  OwnedTransaction,
  OwnedTransactionPage,
  TransactionStatus,
} from '../../core/models';
import { transactionStatusIconId } from '../../core/entity-icon-mapping';
import { SettingsService } from '../../core/settings.service';
import { UiPreferencesService } from '../../core/ui-preferences.service';
import { ConfirmService } from '../../ui/confirm.service';
import { AmountComponent } from '../../ui/amount.component';
import { BadgeComponent } from '../../ui/badge.component';
import { EmptyStateComponent } from '../../ui/empty-state.component';
import { FinancialInstitutionIconComponent } from '../../ui/financial-institution-icon.component';
import { RowContextAnchorComponent } from '../../ui/row-context-anchor.component';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import { XmTone } from '../../ui/tone';
import { SplitsDialogComponent } from './splits-dialog.component';
import { TransactionDialogComponent } from './transaction-dialog.component';

/** Canonical order of the clearing statuses — stable, never reordered. */
export const TRANSACTION_STATUSES: readonly TransactionStatus[] = [
  'uncleared',
  'cleared',
  'reconciled',
];

/** Semantic tone per clearing status. */
export function statusTone(status: TransactionStatus): XmTone {
  switch (status) {
    case 'reconciled':
      return 'positive';
    case 'cleared':
      return 'info';
    default:
      return 'neutral';
  }
}

/** Register page size (the API caps it at 500). */
export const PAGE_SIZE = 50;

/**
 * Draggable register columns. The memo is **not** a column: it renders
 * as a sub-line under its transaction (a wide text in a narrow column
 * was unreadable, especially on phones).
 */
export type RegisterColumn = 'date' | 'account' | 'category' | 'payee' | 'amount' | 'status';

/** Canonical column order — the persisted preference falls back to this. */
export const DEFAULT_REGISTER_COLUMNS: readonly RegisterColumn[] = [
  'date',
  'account',
  'category',
  'payee',
  'amount',
  'status',
];

/** Pure column reorder (drag & drop) — tested directly. */
export function reorderColumns(
  order: readonly RegisterColumn[],
  from: number,
  to: number,
): RegisterColumn[] {
  if (from === to || from < 0 || to < 0 || from >= order.length || to >= order.length) {
    return [...order];
  }
  const next = [...order];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** Type guard: the persisted order must be a permutation of the defaults. */
export function isColumnOrder(value: unknown): value is RegisterColumn[] {
  return (
    Array.isArray(value) &&
    value.length === DEFAULT_REGISTER_COLUMNS.length &&
    DEFAULT_REGISTER_COLUMNS.every((column) => value.includes(column))
  );
}

/**
 * Transaction register (Task 007): the XMoney-owned ledger with server-side
 * filters (account, category, payee, status, memo, date range), the
 * clearing-status write path (D11 confirmation before every change) and
 * per-transaction splits. Transfer legs are flagged with their counterpart
 * account — the de-duplication itself happens in the SQL (TRN_XFER pairs).
 */
@Component({
  selector: 'app-transactions',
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
    MatDivider,
    MatMenu,
    MatMenuItem,
    MatMenuTrigger,
    MatOption,
    MatSelect,
    MatProgressSpinner,
    MatTooltip,
    XMoneyIconComponent,
    RowContextAnchorComponent,
    CdkDrag,
    CdkDropList,
  ],
  templateUrl: './transactions.component.html',
  styleUrl: './transactions.component.scss',
})
export class TransactionsComponent {
  protected readonly api = inject(ApiService);
  protected readonly settings = inject(SettingsService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);
  private readonly snackbar = inject(MatSnackBar);
  private readonly confirmService = inject(ConfirmService);
  // Captured once: `load()` also runs from subscribe callbacks, where no
  // injection context exists (NG0203 with the bare `takeUntilDestroyed()`).
  private readonly destroyRef = inject(DestroyRef);

  /**
   * Deep link from the dashboard's "Record a new transaction"
   * shortcut (issue #13): `?new=1` auto-opens the entry dialog —
   * read once at field init, opened by the dropdown forkJoin (the
   * dialog's lists must be populated) and guarded so later reloads
   * never re-open it (the schedule prefill pattern).
   */
  private readonly autoOpenEntry =
    this.route.snapshot.queryParamMap.get('new') === '1';
  private autoOpenDone = false;

  protected readonly statuses = TRANSACTION_STATUSES;

  /**
   * Column order, persisted across sessions (ADR-017): drag a header
   * to reorder; a corrupt or outdated entry falls back to the
   * canonical order.
   */
  protected readonly columnOrder = inject(UiPreferencesService).persistedSignal<
    RegisterColumn[]
  >('transactions.columns', [...DEFAULT_REGISTER_COLUMNS], { validate: isColumnOrder });

  /** True when the order deviates from the canonical one (reset offered). */
  protected readonly columnsCustomized = computed(
    () => this.columnOrder().join(',') !== DEFAULT_REGISTER_COLUMNS.join(','),
  );

  // -- Filter state (all server-side; every change re-queries) ---------------

  protected readonly accountFilter = signal<number | null>(null);
  protected readonly categoryFilter = signal<number | null>(null);
  /**
   * Expand the category filter to its full subtree (issue #29): the
   * categories page's count is direct-only, so the deep link matches
   * it by default and the descendants are the explicit opt-in. Only
   * meaningful (and only rendered) while a category is selected —
   * every selection change and the clear-all reset it.
   */
  protected readonly subtreeFilter = signal(false);
  protected readonly payeeFilter = signal<number | null>(null);
  protected readonly classification1Filter = signal<number | null>(null);
  protected readonly classification2Filter = signal<number | null>(null);
  protected readonly statusFilter = signal<TransactionStatus | null>(null);
  protected readonly memoQuery = signal('');
  protected readonly fromFilter = signal('');
  protected readonly toFilter = signal('');
  /** Current page's first row; `applyFilters()` resets it to 0. */
  protected readonly offset = signal(0);

  // -- Data ------------------------------------------------------------------

  protected readonly page = signal<OwnedTransactionPage | null>(null);
  protected readonly accounts = signal<OwnedAccount[]>([]);
  protected readonly categories = signal<OwnedCategory[]>([]);
  protected readonly payees = signal<OwnedPayee[]>([]);
  protected readonly classifications = signal<OwnedClassification[]>([]);
  protected readonly classificationItems = signal<OwnedClassificationItem[]>([]);
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);

  /**
   * Filter vocabulary for one classification dimension: the items of
   * the dimension sitting at that column slot. Money's schema has
   * exactly two dimensions; a third one (user-created or an exotic
   * source) has no register column and stays unfiltered.
   */
  protected dimensionItems(slot: number): OwnedClassificationItem[] {
    const dimension = this.classifications().find((c) => c.slot === slot);
    if (!dimension) return [];
    return this.classificationItems().filter((i) => i.classification_id === dimension.id);
  }

  /** True when any filter deviates from its default (empty vs no-results). */
  protected readonly anyFilterActive = computed(
    () =>
      this.accountFilter() !== null ||
      this.categoryFilter() !== null ||
      this.payeeFilter() !== null ||
      this.classification1Filter() !== null ||
      this.classification2Filter() !== null ||
      this.statusFilter() !== null ||
      this.subtreeFilter() ||
      this.memoQuery().trim().length > 0 ||
      this.fromFilter().trim().length > 0 ||
      this.toFilter().trim().length > 0,
  );

  // -- Pagination ------------------------------------------------------------

  protected readonly hasNext = computed(() => {
    const current = this.page();
    return current !== null && this.offset() + PAGE_SIZE < current.total;
  });

  protected readonly pageNumber = computed(() => Math.floor(this.offset() / PAGE_SIZE) + 1);

  protected readonly pageCount = computed(() => {
    const current = this.page();
    return current === null ? 1 : Math.max(1, Math.ceil(current.total / PAGE_SIZE));
  });

  protected readonly countText = computed(() =>
    this.settings.t('transactions.count', { count: (this.page()?.total ?? 0).toString() }),
  );

  constructor() {
    // Deep link from the accounts page: `?account=<id>` seeds the
    // account filter before the first query (read once — later changes
    // go through the toolbar select like any other filter).
    const accountParam = this.route.snapshot.queryParamMap.get('account');
    if (accountParam !== null) {
      const id = Number(accountParam);
      if (Number.isFinite(id)) this.accountFilter.set(id);
    }

    // Deep link from the account history report (issue #21: "selecting
    // a period opens the corresponding register"): `?from=`/`?to=` seed
    // the date range before the first query, same read-once rule.
    const fromParam = this.route.snapshot.queryParamMap.get('from');
    if (fromParam !== null) this.fromFilter.set(fromParam);
    const toParam = this.route.snapshot.queryParamMap.get('to');
    if (toParam !== null) this.toFilter.set(toParam);

    // Deep link from the categories page (issue #29: "Vai alla
    // categoria"): `?category=<id>` seeds the category filter before
    // the first query. The subtree stays OFF — the displayed count is
    // direct-only, so the default register matches it; the descendants
    // are the toolbar checkbox's explicit opt-in.
    const categoryParam = this.route.snapshot.queryParamMap.get('category');
    if (categoryParam !== null) {
      const id = Number(categoryParam);
      if (Number.isFinite(id)) this.categoryFilter.set(id);
    }

    // Filter dropdowns load once; the register itself loads per query.
    // The dropdowns are best-effort (a failure leaves them empty); the
    // register query reports its own errors through the error card.
    forkJoin({
      accounts: this.api.ownedAccounts(),
      categories: this.api.ownedCategories(),
      payees: this.api.ownedPayees(),
      classifications: this.api.ownedClassifications(),
      classificationItems: this.api.ownedClassificationItems(),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ accounts, categories, payees, classifications, classificationItems }) => {
          this.accounts.set(accounts);
          this.categories.set(categories);
          this.payees.set(payees);
          this.classifications.set(classifications);
          this.classificationItems.set(classificationItems);
          // Issue #13 (`?new=1`): open the entry dialog once the lists
          // above are populated — the dialog IS the form the shortcut
          // promises; its save/cancel steps stay the normal ones.
          if (this.autoOpenEntry && !this.autoOpenDone) {
            this.autoOpenDone = true;
            this.openEntryDialog(null);
          }
        },
        error: () => undefined,
      });
    this.load();
  }

  protected statusLabel(status: TransactionStatus): string {
    return this.settings.t(`transactions.status.${status}` as TranslationKey);
  }

  protected statusIcon(status: TransactionStatus): string {
    return transactionStatusIconId(status);
  }

  /** Typed-i18n column label (template concatenation would not compile). */
  protected columnLabel(column: RegisterColumn): string {
    return this.settings.t(`transactions.col.${column}` as TranslationKey);
  }

  /** Applies a header drag: reorders (and persists) the column order. */
  protected moveColumn(event: CdkDragDrop<RegisterColumn[]>): void {
    if (event.previousIndex === event.currentIndex) return;
    this.columnOrder.set(reorderColumns(this.columnOrder(), event.previousIndex, event.currentIndex));
  }

  /** Restores the canonical column order. */
  protected resetColumns(): void {
    this.columnOrder.set([...DEFAULT_REGISTER_COLUMNS]);
  }

  protected statusTone(status: TransactionStatus): XmTone {
    return statusTone(status);
  }

  /** Re-queries from the first row after any filter change. */
  protected applyFilters(): void {
    this.offset.set(0);
    this.load();
  }

  protected clearFilters(): void {
    this.accountFilter.set(null);
    this.categoryFilter.set(null);
    this.subtreeFilter.set(false);
    this.payeeFilter.set(null);
    this.classification1Filter.set(null);
    this.classification2Filter.set(null);
    this.statusFilter.set(null);
    this.memoQuery.set('');
    this.fromFilter.set('');
    this.toFilter.set('');
    this.applyFilters();
  }

  protected previousPage(): void {
    if (this.offset() === 0) return;
    this.offset.set(Math.max(0, this.offset() - PAGE_SIZE));
    this.load();
  }

  protected nextPage(): void {
    if (!this.hasNext()) return;
    this.offset.set(this.offset() + PAGE_SIZE);
    this.load();
  }

  /**
   * Changes a transaction's clearing status. Every state-changing
   * operation opens the generic confirmation dialog first (UI kit rule);
   * the row's current status is disabled in the menu.
   */
  protected changeStatus(transaction: OwnedTransaction, status: TransactionStatus): void {
    this.confirmService
      .confirm({
        title: this.settings.t('transactions.statusConfirm.title'),
        message: this.settings.t('transactions.statusConfirm.message', {
          date: transaction.date ?? this.settings.t('transactions.noDate'),
          account: transaction.account_name,
          status: this.statusLabel(status),
        }),
        icon: 'rule',
        tone: statusTone(status),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.setTransactionStatus(transaction.id, status).subscribe({
          next: () => {
            this.notify(this.settings.t('transactions.statusUpdated'));
            this.load();
          },
          error: () => this.notify(this.settings.t('transactions.actionFailed')),
        });
      });
  }

  /**
   * Opens the manual-entry dialog (issue #1): `transaction === null`
   * records a new row, otherwise the row's fields prefill an edit.
   * The saved row reloads the register (its status survives edits —
   * ADR-018 policy).
   */
  protected openEntryDialog(transaction: OwnedTransaction | null): void {
    const ref = this.dialog.open(TransactionDialogComponent, {
      width: 'min(480px, 92vw)',
      data: {
        transaction,
        accounts: this.accounts(),
        categories: this.categories(),
        payees: this.payees(),
        classifications: this.classifications(),
        classificationItems: this.classificationItems(),
      },
    });
    ref.afterClosed().subscribe((result: { saved: boolean } | undefined) => {
      if (!result?.saved) return;
      this.notify(
        transaction === null
          ? this.settings.t('transactions.dialog.created')
          : this.settings.t('transactions.dialog.updated'),
      );
      this.load();
    });
  }

  /** Opens the splits dialog for one transaction. */
  protected openSplits(transaction: OwnedTransaction): void {
    this.dialog.open(SplitsDialogComponent, {
      width: 'min(520px, 92vw)',
      data: { transaction, categories: this.categories() },
    });
  }

  /** Deep link to the schedule page: prefill a new rule from this row. */
  protected makeRecurring(transaction: OwnedTransaction): void {
    void this.router.navigate(['/schedule'], {
      queryParams: {
        recurrenceFrom: transaction.id,
        account: transaction.account_id,
        amount: transaction.amount,
        memo: transaction.memo ?? '',
        category: transaction.category_id,
        payee: transaction.payee_id,
        date: transaction.date ?? '',
      },
    });
  }

  protected load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    const memo = this.memoQuery().trim();
    const from = this.fromFilter().trim();
    const to = this.toFilter().trim();
    this.api
      .ownedTransactions({
        account: this.accountFilter() ?? undefined,
        category: this.categoryFilter() ?? undefined,
        subtree:
          this.categoryFilter() !== null && this.subtreeFilter() ? true : undefined,
        payee: this.payeeFilter() ?? undefined,
        classification1: this.classification1Filter() ?? undefined,
        classification2: this.classification2Filter() ?? undefined,
        status: this.statusFilter() ?? undefined,
        q: memo.length > 0 ? memo : undefined,
        from: from.length > 0 ? from : undefined,
        to: to.length > 0 ? to : undefined,
        limit: PAGE_SIZE,
        offset: this.offset(),
      })
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.loading.set(false)),
      )
      .subscribe({
        next: (page) => this.page.set(page),
        error: (err: unknown) => {
          this.errorMessage.set(err instanceof Error ? err.message : String(err));
        },
      });
  }

  private notify(message: string): void {
    this.snackbar.open(message, this.settings.t('common.ok'), {
      duration: 4000,
      panelClass: 'xm-snackbar',
    });
  }
}