import { Component, computed, inject, signal } from '@angular/core';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardTitle,
} from '@angular/material/card';
import { MatButton } from '@angular/material/button';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { RouterLink } from '@angular/router';
import { catchError, finalize, forkJoin, of, throwError } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { ApiService, isSourceMissing } from '../../core/api.service';
import { healthCheckIconId } from '../../core/entity-icon-mapping';
import {
  AnnualReport,
  DatabaseInfo,
  HealthResponse,
  OwnedAccount,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { FavoriteAccountsService } from '../../core/favorite-accounts.service';
import { AmountComponent } from '../../ui/amount.component';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
// The pure report helpers live with the reports page (single source of
// truth); importing them here is fine — they are plain functions.
import { latestReport, portfolioValue } from '../reports/reports.component';

/** Formats a byte count as a human-readable string (no locale surprises). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = 'B';
  for (const next of units) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${value.toFixed(1)} ${unit}`;
}

/**
 * Overview page: the financial summary (Task 009), backend health and
 * SQLite database status. Everything shown comes from the API — no
 * invented financial data.
 */
@Component({
  selector: 'app-overview',
  imports: [
    MatCard,
    MatCardContent,
    MatCardHeader,
    MatCardTitle,
    MatButton,
    MatProgressSpinner,
    MatTooltip,
    RouterLink,
    AmountComponent,
    XMoneyIconComponent,
  ],
  templateUrl: './overview.component.html',
  styleUrl: './overview.component.scss',
})
export class OverviewComponent {
  protected readonly api = inject(ApiService);
  protected readonly settings = inject(SettingsService);
  protected readonly favorites = inject(FavoriteAccountsService);

  /** Entity-catalogue pictogram per health check result (Task 016). */
  protected checkIcon(ok: boolean): string {
    return healthCheckIconId(ok);
  }

  protected readonly health = signal<HealthResponse | null>(null);
  protected readonly info = signal<DatabaseInfo | null>(null);
  protected readonly annual = signal<AnnualReport[]>([]);
  protected readonly accounts = signal<OwnedAccount[]>([]);
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);

  /** The newest year's aggregate (Task 009) — `null` until the ETL runs. */
  protected readonly latest = computed(() => latestReport(this.annual()));
  /** Best-effort investment total (Task 009). */
  protected readonly portfolio = computed(() => portfolioValue(this.accounts()));

  /**
   * Issue #14: the favorite accounts, rendered from the loaded ledger
   * in account order. A persisted id whose account no longer exists
   * (removed account, ledger replacement) simply stops matching — no
   * stale row, and the financial totals above stay independent.
   */
  protected readonly favoriteAccounts = computed(() => {
    const favorites = this.favorites.ids();
    return this.accounts().filter((account) => favorites.includes(account.id));
  });

  protected readonly formatBytes = formatBytes;

  constructor() {
    // Runs in the injection context, so `takeUntilDestroyed()` below binds
    // to this component's lifecycle.
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    forkJoin({
      health: this.api.health(),
      // Issue #1 (empty first run): the source-bound `/database/info`
      // answers 409 `source_missing` — that is a state, not a failure,
      // so the page shows the first-run card instead of the error card.
      info: this.api.databaseInfo().pipe(
        catchError((err: unknown) =>
          isSourceMissing(err) ? of(null) : throwError(() => err),
        ),
      ),
      annual: this.api.ownedAnnualReports(),
      accounts: this.api.ownedAccounts(),
    })
      .pipe(
        takeUntilDestroyed(),
        finalize(() => this.loading.set(false)),
      )
      .subscribe({
        next: ({ health, info, annual, accounts }) => {
          this.health.set(health);
          this.info.set(info);
          this.annual.set(annual);
          this.accounts.set(accounts);
        },
        error: (err: unknown) => {
          this.errorMessage.set(err instanceof Error ? err.message : String(err));
        },
      });
  }
}