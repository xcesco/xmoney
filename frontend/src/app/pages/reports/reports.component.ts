import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButton } from '@angular/material/button';
import { MatCard, MatCardContent } from '@angular/material/card';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { forkJoin } from 'rxjs';

import { ApiService, apiErrorMessage } from '../../core/api.service';
import { TranslationKey } from '../../core/i18n';
import {
  AccountKind,
  AnnualReport,
  OwnedAccount,
  OwnedCurrency,
  ReportActivity,
  ReportActivityParams,
  ReportActivityRow,
  ReportBalances,
  ReportBalancesParams,
  ReportGroupBy,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { AmountComponent } from '../../ui/amount.component';
import { BadgeComponent } from '../../ui/badge.component';
import { EmptyStateComponent } from '../../ui/empty-state.component';

/**
 * Best-effort portfolio value (Task 009): the sum of the investment-kind
 * account balances, in unconverted currency units. Positions and prices
 * arrive with Task 012 — this is the honest snapshot the ledger supports
 * today. Pure, so it is unit-tested directly.
 */
export function portfolioValue(accounts: readonly OwnedAccount[]): number {
  return accounts
    .filter((account) => account.account_kind === 'investment')
    .reduce((sum, account) => sum + account.balance, 0);
}

/**
 * The newest year's report. The API orders newest first, but a
 * hand-built list must not depend on that — the maximum year wins.
 * Pure, so it is unit-tested directly.
 */
export function latestReport(reports: readonly AnnualReport[]): AnnualReport | null {
  if (reports.length === 0) return null;
  return reports.reduce((best, report) => (report.year > best.year ? report : best));
}

/**
 * The flow report's grouping axes with their i18n labels. Typed on
 * purpose: `'reports.activity.groupBy.' + key` in a template would be
 * the TS2345 concatenation trap.
 */
const GROUP_BY_OPTIONS: ReadonlyArray<{ key: ReportGroupBy; label: TranslationKey }> = [
  { key: 'month', label: 'reports.activity.groupBy.month' },
  { key: 'category', label: 'reports.activity.groupBy.category' },
  { key: 'payee', label: 'reports.activity.groupBy.payee' },
  { key: 'account', label: 'reports.activity.groupBy.account' },
  { key: 'group', label: 'reports.activity.groupBy.group' },
];

/** The ISO date of today (the portfolio/investments precedent). */
const todayIso = (): string => new Date().toISOString().slice(0, 10);

/**
 * Reports page (Task 009, extended by issue #19): the per-year
 * income/expense/net aggregates of the owned ledger (the same exclusions
 * the source's `v_RENDCONTO_ANNUALE` applies), the migrated accounts'
 * balances and a best-effort investment portfolio total — plus the two
 * server-side reports of issue #19: the **flow report** (period
 * activity, grouped over an inclusive date window) and the **position
 * report** (per-account balances replayed at an as-of date). Both
 * convert to a shared base currency with dated rates and flag
 * incomplete totals; the unconverted per-currency subtotals always stay
 * complete. No full-ledger download: the backend folds the ledger.
 */
@Component({
  selector: 'app-reports',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AmountComponent,
    BadgeComponent,
    EmptyStateComponent,
    MatButton,
    MatCard,
    MatCardContent,
    MatFormField,
    MatInput,
    MatLabel,
    MatOption,
    MatProgressSpinner,
    MatSelect,
  ],
  templateUrl: './reports.component.html',
  styleUrl: './reports.component.scss',
})
export class ReportsComponent {
  protected readonly settings = inject(SettingsService);
  private readonly api = inject(ApiService);
  // Captured once: the error card's retry re-invokes `load()` from a
  // template event, where the bare `takeUntilDestroyed()` has no
  // injection context (NG0203 in the browser).
  private readonly destroyRef = inject(DestroyRef);

  protected readonly reports = signal<AnnualReport[]>([]);
  protected readonly accounts = signal<OwnedAccount[]>([]);
  protected readonly currencies = signal<OwnedCurrency[]>([]);
  protected readonly activity = signal<ReportActivity | null>(null);
  protected readonly balances = signal<ReportBalances | null>(null);
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);

  // -- The report controls (issue #19) ----------------------------------------
  // Ephemeral filters stay plain signals (a reload resets them — the
  // #31 family); the base currency is shared by both reports.

  protected readonly activityFrom = signal('');
  protected readonly activityTo = signal('');
  protected readonly groupBy = signal<ReportGroupBy>('month');
  protected readonly baseCurrency = signal<number | null>(null);
  protected readonly asOf = signal(todayIso());

  protected readonly activityLoading = signal(false);
  protected readonly activityError = signal<string | null>(null);
  protected readonly balancesLoading = signal(false);
  protected readonly balancesError = signal<string | null>(null);

  protected readonly portfolio = computed(() => portfolioValue(this.accounts()));

  /** The ISO code of the selected base currency (`null` = unconverted). */
  protected readonly baseIso = computed(() => {
    const id = this.baseCurrency();
    if (id === null) return null;
    return this.currencies().find((currency) => currency.id === id)?.iso_code ?? null;
  });

  /** Exposed for the template's `@for` (typed labels, no concatenation). */
  protected readonly groupByOptions = GROUP_BY_OPTIONS;

  /** Typed-i18n kind label (template concatenation is a compile error). */
  protected kindLabel(kind: AccountKind): string {
    return this.settings.t(`accounts.kind.${kind}` as TranslationKey);
  }

  /** The active grouping axis's label (the table's first column). */
  protected axisLabel(): string {
    const option = GROUP_BY_OPTIONS.find((candidate) => candidate.key === this.groupBy());
    return option ? this.settings.t(option.label) : '';
  }

  /**
   * A flow-report row's label on the active axis. The null buckets get
   * their named empty-state labels («Senza categoria», …) — the backend
   * never invents a name for them.
   */
  protected groupLabel(row: ReportActivityRow): string {
    const axis = this.activity()?.group_by ?? this.groupBy();
    switch (axis) {
      case 'month':
        return row.period ?? '—';
      case 'category':
        return row.category_name ?? this.settings.t('reports.bucket.category');
      case 'payee':
        return row.payee_name ?? this.settings.t('reports.bucket.payee');
      case 'account':
        return row.account_name ?? this.settings.t('reports.bucket.account');
      case 'group':
        return row.group_name ?? this.settings.t('reports.bucket.group');
    }
  }

  /** The base-currency select's option label (ISO — name). */
  protected currencyLabel(currency: OwnedCurrency): string {
    return currency.iso_code ? `${currency.iso_code} — ${currency.name}` : currency.name;
  }

  constructor() {
    this.load();
  }

  /** The page load: the three legacy datasets plus both reports. */
  load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    forkJoin({
      reports: this.api.ownedAnnualReports(),
      accounts: this.api.ownedAccounts(),
      currencies: this.api.ownedCurrencies(),
      activity: this.api.ownedReportActivity(),
      balances: this.api.ownedReportBalances({ asOf: this.asOf() }),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ reports, accounts, currencies, activity, balances }) => {
          this.reports.set(reports);
          this.accounts.set(accounts);
          this.currencies.set(currencies);
          this.activity.set(activity);
          this.balances.set(balances);
          this.loading.set(false);
        },
        error: (err: unknown) => {
          this.errorMessage.set(err instanceof Error ? err.message : String(err));
          this.loading.set(false);
        },
      });
  }

  /** Re-runs the flow report with the current controls. */
  protected applyActivity(): void {
    const params: ReportActivityParams = { groupBy: this.groupBy() };
    const from = this.activityFrom().trim();
    const to = this.activityTo().trim();
    if (from) params.from = from;
    if (to) params.to = to;
    const base = this.baseCurrency();
    if (base !== null) params.baseCurrency = base;
    this.runActivity(params);
  }

  private runActivity(params: ReportActivityParams): void {
    this.activityLoading.set(true);
    this.activityError.set(null);
    this.api
      .ownedReportActivity(params)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (activity) => {
          this.activity.set(activity);
          this.activityLoading.set(false);
        },
        error: (err: unknown) => {
          this.activityError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.activityLoading.set(false);
        },
      });
  }

  /** Re-runs the position report with the current controls. */
  protected applyBalances(): void {
    const asOf = this.asOf().trim();
    if (!asOf) {
      // A cleared date has no meaning for a position report: drop the
      // result instead of asking the backend for a missing as-of (the
      // endpoint 400s on an empty one).
      this.balances.set(null);
      this.balancesError.set(null);
      return;
    }
    const params: ReportBalancesParams = { asOf };
    const base = this.baseCurrency();
    if (base !== null) params.baseCurrency = base;
    this.runBalances(params);
  }

  private runBalances(params: ReportBalancesParams): void {
    this.balancesLoading.set(true);
    this.balancesError.set(null);
    this.api
      .ownedReportBalances(params)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (balances) => {
          this.balances.set(balances);
          this.balancesLoading.set(false);
        },
        error: (err: unknown) => {
          this.balancesError.set(
            apiErrorMessage(err) ?? (err instanceof Error ? err.message : String(err)),
          );
          this.balancesLoading.set(false);
        },
      });
  }

  /** The shared base-currency selector feeds BOTH reports. */
  protected setBaseCurrency(id: number | null): void {
    this.baseCurrency.set(id);
    this.applyActivity();
    this.applyBalances();
  }
}