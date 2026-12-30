import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardTitle,
} from '@angular/material/card';
import { MatButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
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
  OwnedOccurrence,
  ReportNetWorth,
  ReportNetWorthHistory,
} from '../../core/models';
import {
  REMINDER_PREVIEW_LIMIT,
  ReminderGroup,
  buildReminders,
  localTodayIso,
} from '../../core/reminders';
import { SettingsService } from '../../core/settings.service';
import { FavoriteAccountsService } from '../../core/favorite-accounts.service';
import { UiPreferencesService } from '../../core/ui-preferences.service';
import {
  DEFAULT_QUICK_ACTION_IDS,
  QUICK_ACTIONS,
  QuickActionId,
  isQuickActionList,
} from '../../core/quick-actions';
import { AmountComponent } from '../../ui/amount.component';
import { ChartSeries, LineChartComponent } from '../../ui/line-chart.component';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import { QuickActionsDialogComponent } from './quick-actions-dialog.component';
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
    LineChartComponent,
    XMoneyIconComponent,
  ],
  templateUrl: './overview.component.html',
  styleUrl: './overview.component.scss',
})
export class OverviewComponent {
  protected readonly api = inject(ApiService);
  protected readonly settings = inject(SettingsService);
  protected readonly favorites = inject(FavoriteAccountsService);
  private readonly dialog = inject(MatDialog);
  // `loadReminders()` also runs from the card's retry button (a click
  // callback, no injection context): the no-argument form would throw
  // NG0203 there (the Task 006 lesson).
  private readonly destroyRef = inject(DestroyRef);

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

  // -- Reminders (issue #15) --------------------------------------------------

  /**
   * The scheduler's own occurrences (`GET /owned/occurrences`) — the
   * same pending/recorded/skipped vocabulary the schedule page
   * renders. The request is SEPARATE from the page forkJoin: a
   * schedule failure must not hide the rest of the dashboard (the
   * #17 independent-states clause), so the card owns its loading and
   * error signals and its retry.
   */
  protected readonly reminders = signal<OwnedOccurrence[]>([]);
  protected readonly remindersLoading = signal(true);
  protected readonly remindersError = signal<string | null>(null);

  /** Overdue first, then today, then upcoming (the pure grouping). */
  protected readonly reminderGroups = computed<ReminderGroup[]>(() =>
    buildReminders(this.reminders(), localTodayIso()),
  );

  /** The compact preview: at most `REMINDER_PREVIEW_LIMIT` rows/group. */
  protected reminderPreview(group: ReminderGroup): readonly OwnedOccurrence[] {
    return group.items.slice(0, REMINDER_PREVIEW_LIMIT);
  }

  // -- Current financial position (issue #16) ---------------------------------

  /**
   * The #20 net-worth engine's own answers at the LOCAL today: the
   * snapshot (assets/liabilities/net worth, per-account rows — every
   * account, favorites never scope it) plus the month-end history
   * (the chart's payload). The card owns the request like the
   * reminders card: a position failure must not hide the rest of the
   * dashboard (the #17 independent-states clause).
   */
  protected readonly position = signal<ReportNetWorth | null>(null);
  protected readonly positionHistory = signal<ReportNetWorthHistory | null>(null);
  protected readonly positionLoading = signal(true);
  protected readonly positionError = signal<string | null>(null);

  /** The chart series: one net-worth point per month-end, dated by
   * the point's own snapshot date (never backfilled — the engine's
   * contract). The last point IS the snapshot's date, so it
   * reconciles with the headline figure by construction. */
  protected readonly positionChartSeries = computed<ChartSeries[]>(() => {
    const history = this.positionHistory();
    if (history === null || history.points.length === 0) return [];
    return [
      {
        label: this.settings.t('reports.catalog.netWorth.title'),
        color: 'chart-1',
        points: history.points.map((point) => ({
          date: point.as_of,
          value: point.net_worth,
        })),
      },
    ];
  });

  /** The incomplete-valuation flag: a row without a price or rate at
   * the date, an unresolved conversion, or an incomplete history
   * point — never a silent best-effort sum (the acceptance's clause). */
  protected readonly positionIncomplete = computed(() => {
    const report = this.position();
    const history = this.positionHistory();
    return (
      (report !== null &&
        (!report.complete ||
          report.rows.some((row) => row.price_missing || row.fx_missing))) ||
      (history !== null && !history.complete)
    );
  });

  // -- Frequent operations (issue #13) ---------------------------------------

  /**
   * The user's selection, persisted (ADR-017): the default is every
   * supported action; a corrupt or stale entry falls back to the
   * default via the membership validator. Calling `persistedSignal`
   * from a component is safe — the write-back effect anchors to the
   * UiPreferencesService injector (the ADR-017 trap was a BARE
   * component `effect()`).
   */
  protected readonly quickActions = inject(UiPreferencesService).persistedSignal<
    QuickActionId[]
  >('home.quickActions', [...DEFAULT_QUICK_ACTION_IDS], { validate: isQuickActionList });

  /** The rendered shortcuts: registry order, filtered by the selection. */
  protected readonly selectedQuickActions = computed(() =>
    QUICK_ACTIONS.filter((action) => this.quickActions().includes(action.id)),
  );

  /** Opens the customize dialog; the save resolves with the new list. */
  protected openQuickActionsCustomize(): void {
    const ref = this.dialog.open(QuickActionsDialogComponent, {
      width: 'min(420px, 92vw)',
      data: { selected: this.quickActions() },
    });
    ref.afterClosed().subscribe((result: QuickActionId[] | undefined) => {
      if (result) this.quickActions.set(result);
    });
  }

  constructor() {
    // Runs in the injection context, so `takeUntilDestroyed()` below binds
    // to this component's lifecycle.
    this.load();
    this.loadReminders();
    this.loadPosition();
  }

  /** The position card's own request (independent loading/error):
   * the snapshot and the history at the LOCAL today, one forkJoin —
   * the card is one unit, and the retry re-runs both. */
  loadPosition(): void {
    this.positionLoading.set(true);
    this.positionError.set(null);
    const today = localTodayIso();
    forkJoin({
      snapshot: this.api.ownedReportNetWorth({ asOf: today }),
      history: this.api.ownedReportNetWorthHistory({ to: today }),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ snapshot, history }) => {
          this.position.set(snapshot);
          this.positionHistory.set(history);
          this.positionLoading.set(false);
        },
        error: (err: unknown) => {
          this.positionError.set(err instanceof Error ? err.message : String(err));
          this.positionLoading.set(false);
        },
      });
  }

  /** The reminders card's own request (independent loading/error). */
  loadReminders(): void {
    this.remindersLoading.set(true);
    this.remindersError.set(null);
    this.api
      .ownedOccurrences()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (occurrences) => {
          this.reminders.set(occurrences);
          this.remindersLoading.set(false);
        },
        error: (err: unknown) => {
          this.remindersError.set(err instanceof Error ? err.message : String(err));
          this.remindersLoading.set(false);
        },
      });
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