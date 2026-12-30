import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatButton, MatIconButton } from '@angular/material/button';
import { Router } from '@angular/router';
import { forkJoin } from 'rxjs';

import { apiErrorMessage, ApiService } from '../../core/api.service';
import { regroup } from '../../ui/format';
import { AmountComponent } from '../../ui/amount.component';
import {
  type OwnedTransaction,
  type OwnedTransactionPage,
  type TransactionSplit,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';

/** The per-category row cap (the endpoint's MAX_LIMIT territory):
 * beyond it the dialog says so — an honest truncation, never a
 * silent partial list. */
export const DETAIL_ROW_LIMIT = 500;

/** The client-side page size (issue #26): the merged list pages
 * through the dialog itself — the register's pager precedent
 * (the full-result subtotal stays independent of paging). */
export const DETAIL_PAGE_SIZE = 25;

/** One category of the clicked selection: `id === null` is the
 * uncategorised bucket (the endpoint's `category` param cannot
 * express it — the rows are filtered client-side). */
export interface StatementDetailCategory {
  readonly id: number | null;
  readonly label: string;
}

/** The dialog's scope: the exact month and category set the user
 * clicked (a slice, a legend item, an «Altre» membership, a
 * comparison row, a month's expense total — or, issue #22, one
 * overview row: the `axis` switches the fold's param and the null
 * bucket's client-side filter to the payee). */
export interface StatementDetailScope {
  readonly title: string;
  readonly period: string;
  /** The month's window bounds (statementWindow), ISO dates. */
  readonly from: string;
  readonly to: string;
  readonly account: number | null;
  readonly categories: readonly StatementDetailCategory[];
  /** The grouping axis of `categories` (default: category — every
   * pre-#22 caller keeps the category fold). */
  readonly axis?: 'category' | 'payee';
}

// ---------------------------------------------------------------------------
// Sorting (issue #26): a pure, exported contract — the #21
// sortAccounts pattern (nulls last in BOTH directions, case-
// insensitive strings, id tie-breaker). The default order is the
// register's (date descending, the undated sentinel last).
// ---------------------------------------------------------------------------

export type DetailSortKey =
  | 'ref'
  | 'date'
  | 'account'
  | 'payee'
  | 'category'
  | 'amount';

export interface DetailSort {
  readonly key: DetailSortKey;
  readonly dir: 'asc' | 'desc';
}

export const DEFAULT_DETAIL_SORT: DetailSort = { key: 'date', dir: 'desc' };

/** The first click's direction per column: numeric/date columns
 * lead descending (the register's reading order), name columns
 * ascending (A→Z). */
const FIRST_CLICK_DIR: Readonly<Record<DetailSortKey, 'asc' | 'desc'>> = {
  ref: 'desc',
  date: 'desc',
  amount: 'desc',
  account: 'asc',
  payee: 'asc',
  category: 'asc',
};

/** The toggle rule: the same key flips the direction; a new key
 * starts at its column's natural direction. */
export function detailSortToggle(current: DetailSort, key: DetailSortKey): DetailSort {
  return current.key === key
    ? { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
    : { key, dir: FIRST_CLICK_DIR[key] };
}

function compareDetailRows(
  a: OwnedTransaction,
  b: OwnedTransaction,
  sort: DetailSort,
): number {
  let cmp = 0;
  switch (sort.key) {
    case 'ref':
      cmp = a.id - b.id;
      break;
    case 'amount':
      cmp = a.amount - b.amount;
      break;
    case 'date': {
      if (a.date === null && b.date === null) cmp = 0;
      else if (a.date === null) return 1; // the sentinel row stays last
      else if (b.date === null) return -1;
      else cmp = a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
      break;
    }
    default: {
      const av =
        sort.key === 'account'
          ? a.account_name
          : sort.key === 'payee'
            ? a.payee_name
            : a.category_name;
      const bv =
        sort.key === 'account'
          ? b.account_name
          : sort.key === 'payee'
            ? b.payee_name
            : b.category_name;
      if (av === null && bv === null) cmp = 0;
      else if (av === null) return 1; // nulls LAST in both directions
      else if (bv === null) return -1;
      else {
        const al = av.toLowerCase();
        const bl = bv.toLowerCase();
        cmp = al < bl ? -1 : al > bl ? 1 : 0;
        if (cmp !== 0) return sort.dir === 'asc' ? cmp : -cmp;
      }
      break; // equal (or both null) → the id tie-breaker below
    }
  }
  if (cmp !== 0) return sort.dir === 'asc' ? cmp : -cmp;
  return b.id - a.id; // the id-descending tie-breaker (register order)
}

/** Sorts a copy of the merged rows (pure — the component's
 * computed derives from it; the spec pins it directly). */
export function sortDetailRows(
  rows: readonly OwnedTransaction[],
  sort: DetailSort,
): OwnedTransaction[] {
  return [...rows].sort((a, b) => compareDetailRows(a, b, sort));
}

const LOCALES: Readonly<Record<'it' | 'en', string>> = { it: 'it-IT', en: 'en-GB' };

/**
 * The «Elenco operazioni» detail view (issue #25's seed, generalised
 * by issue #26 / T09): one request per selected category (the
 * endpoint's `category` param is single-valued — a set, the «Altre»
 * membership and the null bucket need the forkJoin), merged into one
 * sortable list with client-side paging, per-row splits (the
 * contributing portions beside the whole entry), the reference
 * number, the full-result subtotal (independent of paging) and the
 * sign/currency notes. A row opens the original register entry.
 * The scope is the caller's only contract — any T05–T08 view can
 * open it with its own month + category set.
 */
@Component({
  selector: 'xm-statement-detail-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButton, MatIconButton, AmountComponent],
  templateUrl: './statement-detail-dialog.component.html',
  styles: [
    `
      .sd-window {
        margin: 0 0 0.5rem;
        color: var(--xmoney-text-muted);
        font-size: 0.8125rem;
        font-variant-numeric: tabular-nums;
      }
      .sd-scroll {
        overflow-x: auto;
        max-height: 50vh;
      }
      .sd-table {
        width: 100%;
        border-collapse: collapse;
        font-variant-numeric: tabular-nums;
        font-size: 0.875rem;
      }
      .sd-table th,
      .sd-table td {
        padding: 0.375rem 0.625rem;
        border-bottom: 1px solid var(--xmoney-border);
        text-align: left;
        white-space: nowrap;
      }
      .sd-table thead th {
        color: var(--xmoney-text-muted);
        font-size: 0.8125rem;
        font-weight: 600;
      }
      .sd-sort {
        display: inline-flex;
        align-items: center;
        gap: 0.2rem;
        padding: 0;
        border: 0;
        background: none;
        font: inherit;
        color: inherit;
        cursor: pointer;
      }
      th[aria-sort='ascending'] .sd-sort::after {
        content: ' ↑';
      }
      th[aria-sort='descending'] .sd-sort::after {
        content: ' ↓';
      }
      .sd-num {
        text-align: right;
      }
      .sd-actions {
        width: 1%;
        text-align: right;
      }
      .sd-empty,
      .sd-error {
        margin: 0;
        color: var(--xmoney-text-muted);
        font-size: 0.875rem;
      }
      .sd-error {
        color: var(--xmoney-negative);
      }
      .sd-split-caption {
        color: var(--xmoney-text-muted);
        font-size: 0.8125rem;
      }
      .sd-split-list {
        margin: 0.25rem 0 0;
        padding: 0;
        list-style: none;
      }
      .sd-split-list li {
        display: flex;
        align-items: baseline;
        gap: 0.5rem;
        padding: 0.125rem 0;
        font-size: 0.8125rem;
      }
      .sd-split-memo {
        color: var(--xmoney-text-muted);
      }
      .sd-pager {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        margin-top: 0.5rem;
        font-size: 0.8125rem;
        font-variant-numeric: tabular-nums;
      }
      .sd-pager__spacer {
        flex: 1;
      }
      .sd-subtotal {
        margin: 0.5rem 0 0;
        font-weight: 600;
        font-size: 0.875rem;
        font-variant-numeric: tabular-nums;
      }
      .sd-note {
        margin: 0.375rem 0 0;
        color: var(--xmoney-text-muted);
        font-size: 0.8125rem;
      }
    `,
  ],
})
export class StatementDetailDialogComponent {
  protected readonly settings = inject(SettingsService);
  protected readonly data = inject<StatementDetailScope>(MAT_DIALOG_DATA);
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  private readonly dialogRef = inject(MatDialogRef);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly loading = signal(true);
  protected readonly rows = signal<readonly OwnedTransaction[]>([]);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly truncated = signal(false);

  /** The active sort (issue #26): the register's date-descending
   * default; the headers toggle through `detailSortToggle`. */
  protected readonly sort = signal<DetailSort>(DEFAULT_DETAIL_SORT);
  /** The 0-based page of the merged list (paging is client-side —
   * the merge already caps every category at DETAIL_ROW_LIMIT). */
  protected readonly page = signal(0);
  /** The current page's splits, keyed by transaction id (fetched
   * per page — the marker only appears when splits exist). */
  protected readonly splitsByTx = signal<
    ReadonlyMap<number, readonly TransactionSplit[]>
  >(new Map());
  protected readonly splitsLoading = signal(false);
  /** The row whose portions are expanded (one at a time). */
  protected readonly expandedSplitId = signal<number | null>(null);

  protected readonly sortedRows = computed(() =>
    sortDetailRows(this.rows(), this.sort()),
  );

  protected readonly pageRows = computed(() => {
    const start = this.page() * DETAIL_PAGE_SIZE;
    return this.sortedRows().slice(start, start + DETAIL_PAGE_SIZE);
  });

  protected readonly pageCount = computed(() =>
    Math.max(1, Math.ceil(this.sortedRows().length / DETAIL_PAGE_SIZE)),
  );

  protected readonly pageNumberLabel = computed(() => (this.page() + 1).toString());
  protected readonly pageCountLabel = computed(() => this.pageCount().toString());

  /** The signed subtotal of the FULL result (every merged row —
   * independent of the page, the acceptance's clause). Money's
   * convention: expenses negative. */
  protected readonly subtotal = computed(() =>
    this.rows().reduce((sum, row) => sum + row.amount, 0),
  );

  protected readonly subtotalLabel = computed(() => this.fmt(this.subtotal()));

  /** The truncation note's limit (a template-readable string —
   * `String(...)` is not a template global). */
  protected readonly limitLabel = DETAIL_ROW_LIMIT.toString();

  /** One distinct currency → it; mixed → the plain-decimal fallback. */
  protected readonly subtotalCurrency = computed(() => {
    const isos = new Set(this.rows().map((row) => row.currency_iso));
    return isos.size === 1 ? (isos.values().next().value ?? null) : null;
  });

  constructor() {
    const { from, to, account, categories } = this.data;
    if (categories.length === 0) {
      // A zero-category scope renders its empty state synchronously:
      // `forkJoin([])` emits ASYNCHRONOUSLY in this rxjs (the design
      // assumption was disproven in a probe), which would leave the
      // dialog stuck in its loading branch.
      this.rows.set([]);
      this.truncated.set(false);
      this.loading.set(false);
      return;
    }
    const axis = this.data.axis ?? 'category';
    const requests = categories.map((category) =>
      this.api.ownedTransactions({
        from,
        to,
        ...(account !== null ? { account } : {}),
        ...(category.id !== null
          ? axis === 'payee'
            ? { payee: category.id }
            : { category: category.id }
          : {}),
        limit: DETAIL_ROW_LIMIT,
      }),
    );
    forkJoin(requests).subscribe({
      next: (pages: OwnedTransactionPage[]) => {
        const merged = pages.flatMap((page, index) => {
          const category = categories[index];
          const rows =
            category?.id === null
              ? page.transactions.filter((row) =>
                  axis === 'payee' ? row.payee_id === null : row.category_id === null,
                )
              : page.transactions;
          return rows;
        });
        this.rows.set(merged);
        this.truncated.set(
          pages.some(
            (page) =>
              page.total > DETAIL_ROW_LIMIT ||
              page.transactions.length >= DETAIL_ROW_LIMIT,
          ),
        );
        this.loading.set(false);
        this.loadPageSplits();
      },
      error: (err: unknown) => {
        this.errorMessage.set(apiErrorMessage(err));
        this.loading.set(false);
      },
    });
  }

  /** The aria-sort of one column header (null when inactive — the
   * accessible twin's sort state). */
  protected ariaSort(key: DetailSortKey): 'ascending' | 'descending' | null {
    const active = this.sort();
    return active.key === key ? (active.dir === 'asc' ? 'ascending' : 'descending') : null;
  }

  protected toggleSort(key: DetailSortKey): void {
    this.sort.set(detailSortToggle(this.sort(), key));
    this.page.set(0);
    this.expandedSplitId.set(null);
    this.loadPageSplits();
  }

  protected prevPage(): void {
    if (this.page() > 0) this.goToPage(this.page() - 1);
  }

  protected nextPage(): void {
    if (this.page() < this.pageCount() - 1) this.goToPage(this.page() + 1);
  }

  private goToPage(index: number): void {
    this.page.set(index);
    this.expandedSplitId.set(null);
    this.loadPageSplits();
  }

  /** The splits of one transaction (empty when none — no marker). */
  protected splitsOf(id: number): readonly TransactionSplit[] {
    return this.splitsByTx().get(id) ?? [];
  }

  protected toggleSplits(id: number): void {
    this.expandedSplitId.update((current) => (current === id ? null : id));
  }

  /** Fetches the current page's splits (one request per row — the
   * real source carries none, so the markers stay honestly absent
   * until a user splits something). Imperative call sites: the
   * initial merge, every sort and every page change (the ADR-017
   * no-component-effect rule). */
  private loadPageSplits(): void {
    const rows = this.pageRows();
    if (rows.length === 0) {
      this.splitsByTx.set(new Map());
      return;
    }
    this.splitsLoading.set(true);
    forkJoin(rows.map((row) => this.api.transactionSplits(row.id)))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (lists) => {
          const map = new Map<number, readonly TransactionSplit[]>();
          rows.forEach((row, index) => map.set(row.id, lists[index]));
          this.splitsByTx.set(map);
          this.splitsLoading.set(false);
        },
        error: () => {
          // The portions are an annotation: a failure leaves the
          // list (and the markers) honest-empty, never broken.
          this.splitsByTx.set(new Map());
          this.splitsLoading.set(false);
        },
      });
  }

  /** Opens the original register entry: the row's account plus the
   * entry's own date (the undated sentinel keeps the month window —
   * the register seeds `?account=&from=&to=` read-once). The dialog
   * closes itself; the overlay would survive the navigation. */
  protected openRegister(row: OwnedTransaction): void {
    const query: Record<string, string> = {
      account: row.account_id.toString(),
      from: row.date ?? this.data.from,
      to: row.date ?? this.data.to,
    };
    this.dialogRef.close();
    void this.router.navigate(['/transactions'], { queryParams: query });
  }

  /** Currency formatting — the `xm-amount` idiom (locale + regroup +
   * the RangeError fallback for non-ISO codes). */
  private fmt(value: number): string {
    const locale = LOCALES[this.settings.language()];
    const currency = this.subtotalCurrency();
    if (currency) {
      try {
        return regroup(
          new Intl.NumberFormat(locale, {
            style: 'currency',
            currency,
            useGrouping: true,
          }).format(value),
          locale,
        );
      } catch {
        // Non-ISO code: fall through to the plain decimal.
      }
    }
    return regroup(
      new Intl.NumberFormat(locale, {
        style: 'decimal',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
        useGrouping: true,
      }).format(value),
      locale,
    );
  }
}