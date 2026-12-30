import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { forkJoin } from 'rxjs';

import { apiErrorMessage, ApiService } from '../../core/api.service';
import { regroup } from '../../ui/format';
import { AmountComponent } from '../../ui/amount.component';
import {
  type OwnedTransaction,
  type OwnedTransactionPage,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';

/** The per-category row cap (the endpoint's MAX_LIMIT territory):
 * beyond it the dialog says so — an honest truncation, never a
 * silent partial list. */
export const DETAIL_ROW_LIMIT = 500;

/** One category of the clicked selection: `id === null` is the
 * uncategorised bucket (the endpoint's `category` param cannot
 * express it — the rows are filtered client-side). */
export interface StatementDetailCategory {
  readonly id: number | null;
  readonly label: string;
}

/** The dialog's scope: the exact month and category set the user
 * clicked (a slice, a legend item, an «Altre» membership or a
 * comparison row). */
export interface StatementDetailScope {
  readonly title: string;
  readonly period: string;
  /** The month's window bounds (statementWindow), ISO dates. */
  readonly from: string;
  readonly to: string;
  readonly account: number | null;
  readonly categories: readonly StatementDetailCategory[];
}

const LOCALES: Readonly<Record<'it' | 'en', string>> = { it: 'it-IT', en: 'en-GB' };

/**
 * The monthly statement's detail dialog (issue #25, the #26 seed):
 * one request per selected category (the endpoint's `category` param
 * is single-valued — a set, the «Altre» membership and the null
 * bucket need the forkJoin), merged into one date-descending list
 * with the signed subtotal of the shown rows and the honest
 * truncation note. #26 generalises it into the reusable «Elenco
 * operazioni» (sorting, paging, splits).
 */
@Component({
  selector: 'xm-statement-detail-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, AmountComponent],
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
      .sd-num {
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

  protected readonly loading = signal(true);
  protected readonly rows = signal<readonly OwnedTransaction[]>([]);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly truncated = signal(false);

  /** The signed subtotal of the SHOWN rows (Money's convention:
   * expenses negative). Unconverted when the rows mix currencies —
   * the annual/portfolio precedent. */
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
    const requests = categories.map((category) =>
      this.api.ownedTransactions({
        from,
        to,
        ...(account !== null ? { account } : {}),
        ...(category.id !== null ? { category: category.id } : {}),
        limit: DETAIL_ROW_LIMIT,
      }),
    );
    forkJoin(requests).subscribe({
      next: (pages: OwnedTransactionPage[]) => {
        const merged = pages.flatMap((page, index) => {
          const category = categories[index];
          const rows =
            category?.id === null
              ? page.transactions.filter((row) => row.category_id === null)
              : page.transactions;
          return rows;
        });
        merged.sort(compareRows);
        this.rows.set(merged);
        this.truncated.set(
          pages.some(
            (page) =>
              page.total > DETAIL_ROW_LIMIT ||
              page.transactions.length >= DETAIL_ROW_LIMIT,
          ),
        );
        this.loading.set(false);
      },
      error: (err: unknown) => {
        this.errorMessage.set(apiErrorMessage(err));
        this.loading.set(false);
      },
    });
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

/** The merged order: date descending (the undated sentinel row
 * LAST — the register's ordering), then id descending. */
function compareRows(a: OwnedTransaction, b: OwnedTransaction): number {
  if (a.date === null && b.date === null) return b.id - a.id;
  if (a.date === null) return 1;
  if (b.date === null) return -1;
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  return b.id - a.id;
}