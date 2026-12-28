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
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { forkJoin } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { TranslationKey } from '../../core/i18n';
import { AccountKind, AnnualReport, OwnedAccount } from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { AmountComponent } from '../../ui/amount.component';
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
 * Reports page (Task 009): the per-year income/expense/net aggregates of
 * the owned ledger (the same exclusions the source's
 * `v_RENDCONTO_ANNUALE` applies), the migrated accounts' balances and a
 * best-effort investment portfolio total. Figures are unconverted sums —
 * no currency is invented (xm-amount renders a plain decimal).
 */
@Component({
  selector: 'app-reports',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AmountComponent,
    EmptyStateComponent,
    MatButton,
    MatCard,
    MatCardContent,
    MatProgressSpinner,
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
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);

  protected readonly portfolio = computed(() => portfolioValue(this.accounts()));

  /** Typed-i18n kind label (template concatenation is a compile error). */
  protected kindLabel(kind: AccountKind): string {
    return this.settings.t(`accounts.kind.${kind}` as TranslationKey);
  }

  constructor() {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    forkJoin({
      reports: this.api.ownedAnnualReports(),
      accounts: this.api.ownedAccounts(),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ reports, accounts }) => {
          this.reports.set(reports);
          this.accounts.set(accounts);
          this.loading.set(false);
        },
        error: (err: unknown) => {
          this.errorMessage.set(err instanceof Error ? err.message : String(err));
          this.loading.set(false);
        },
      });
  }
}