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
import { MatCard, MatCardContent } from '@angular/material/card';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { RouterLink } from '@angular/router';
import { catchError, forkJoin, of } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { TranslationKey } from '../../core/i18n';
import {
  ConsolidatedHolding,
  HoldingLot,
  HoldingPosition,
  HoldingsReport,
  OwnedInvestmentTransaction,
  OwnedListing,
  OwnedSecurity,
  PortfolioHistory,
  PortfolioTotals,
  QuoteStatus,
  QuoteStatusReport,
  RefreshReport,
} from '../../core/models';
import {
  InstrumentType,
  MarketInstrumentIdentity,
  MarketRegistryService,
} from '../../core/market-registry.service';
import { PeriodKey, periodRange } from '../../core/period';
import { SettingsService } from '../../core/settings.service';
import { UiPreferencesService } from '../../core/ui-preferences.service';
import { ConfirmService } from '../../ui/confirm.service';
import { AmountComponent } from '../../ui/amount.component';
import { BadgeComponent } from '../../ui/badge.component';
import { DeltaComponent } from '../../ui/delta.component';
import { EmptyStateComponent } from '../../ui/empty-state.component';
import { ChartSeries, LineChartComponent } from '../../ui/line-chart.component';
import { XmTone } from '../../ui/tone';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import {
  ListingDialogComponent,
  ListingDialogData,
  ListingDialogResult,
} from './listing-dialog.component';

/** Today as an ISO `YYYY-MM-DD` (the as-of default). */
const todayIso = (): string => new Date().toISOString().slice(0, 10);

/** The automatic refresh cadence (the issue's "60 seconds"). */
const AUTO_REFRESH_MS = 60_000;

/** The sortable columns of the positions table. */
type SortKey =
  | 'name'
  | 'account'
  | 'quantity'
  | 'avgCost'
  | 'cost'
  | 'price'
  | 'dailyPct'
  | 'value'
  | 'gainPct'
  | 'gainAbs';

/** The account-filter sentinel for account-less positions. */
const NO_ACCOUNT = 'none';

/** The history chart's period keys (issue #9: 1W, 1M, 3M, 6M, YTD,
 * 1Y, 5Y and the maximum) and the persisted-value validator (a
 * hand-written storage value must be one of them). */
const PERIOD_KEYS: readonly PeriodKey[] = ['1w', '1m', '3m', '6m', 'ytd', '1y', '5y', 'max'];

function isPeriodKey(value: unknown): value is PeriodKey {
  return typeof value === 'string' && (PERIOD_KEYS as readonly string[]).includes(value);
}

/** One acquisition summary derived from a security's FIFO lots. */
interface AcquisitionSummary {
  /** ISO date of the earliest lot (when the source carries one). */
  readonly first: string;
  /** ISO date of the latest lot. */
  readonly last: string;
  /** How many lots back the dates. */
  readonly lots: number;
}

/** A filter select option. */
interface FilterOption {
  readonly value: string;
  readonly label: string;
}

/**
 * The portfolio dashboard (EPIC #3 / T05): the holdings report at an
 * as-of date (FIFO lots, per-(security, account) positions, the
 * cost-weighted totals), the quote-freshness strip with the manual
 * refresh and the optional 60 s automatic one, the summary cards
 * (market value, remaining cost, unrealised gain/loss, daily price
 * movement), the filters/search/sort/show-all-fields table and the
 * expanded row detail (metadata, registry identity, provider mapping,
 * FIFO lots, original transactions, the history link).
 *
 * Everything comes from the shipped REST/Tauri contracts — the browser
 * never calls the provider directly; the bundled registry copy only
 * resolves the offline identity (ISIN/MIC/type).
 */
@Component({
  selector: 'app-portfolio',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AmountComponent,
    BadgeComponent,
    DeltaComponent,
    EmptyStateComponent,
    LineChartComponent,
    MatButton,
    MatCard,
    MatCardContent,
    MatCheckbox,
    MatFormField,
    MatIconButton,
    MatInput,
    MatLabel,
    MatOption,
    MatProgressSpinner,
    MatSelect,
    MatTooltip,
    RouterLink,
    XMoneyIconComponent,
  ],
  templateUrl: './portfolio.component.html',
  styleUrl: './portfolio.component.scss',
})
export class PortfolioComponent {
  protected readonly settings = inject(SettingsService);
  private readonly api = inject(ApiService);
  private readonly dialog = inject(MatDialog);
  private readonly snackbar = inject(MatSnackBar);
  private readonly confirmService = inject(ConfirmService);
  private readonly registry = inject(MarketRegistryService);
  private readonly prefs = inject(UiPreferencesService);
  // Captured once: `load()` also runs from subscribe callbacks, where
  // no injection context exists (NG0203 with the bare form).
  private readonly destroyRef = inject(DestroyRef);

  // -- Server state -------------------------------------------------------------

  protected readonly holdings = signal<HoldingsReport | null>(null);
  protected readonly quoteReport = signal<QuoteStatusReport | null>(null);
  protected readonly listings = signal<OwnedListing[]>([]);
  protected readonly securities = signal<OwnedSecurity[]>([]);
  /** Per-security FIFO lots (the acquisition dates and the detail). */
  protected readonly lots = signal<Record<number, HoldingLot[]>>({});
  /** Lazily fetched original transactions, keyed by security. */
  protected readonly txCache = signal<Record<number, OwnedInvestmentTransaction[]>>({});
  protected readonly loading = signal(true);
  protected readonly refreshing = signal(false);
  protected readonly errorMessage = signal<string | null>(null);

  // -- View state -------------------------------------------------------------------

  protected readonly asOf = signal(todayIso());
  protected readonly search = signal('');
  protected readonly accountFilter = signal('');
  protected readonly marketFilter = signal('');
  protected readonly typeFilter = signal<'all' | InstrumentType>('all');
  protected readonly currencyFilter = signal('');
  protected readonly sortKey = signal<SortKey>('name');
  protected readonly sortDir = signal<'asc' | 'desc'>('asc');
  protected readonly expanded = signal<Record<string, boolean>>({});

  /** Persisted across sessions (ADR-017). */
  protected readonly showAllFields = this.prefs.persistedSignal<boolean>(
    'portfolio.showAllFields',
    false,
  );
  protected readonly autoRefresh = this.prefs.persistedSignal<boolean>(
    'portfolio.autoRefresh',
    false,
  );
  /** The chart's window (persisted, ADR-017). */
  protected readonly chartPeriod = this.prefs.persistedSignal<PeriodKey>(
    'portfolio.chartPeriod',
    '6m',
    { validate: isPeriodKey },
  );
  /** The chart's own account scope: `'all'` or a numeric id — the
   * history endpoint has no account-less sentinel, so the chart scope
   * deliberately omits it. */
  protected readonly chartAccount = signal('all');
  protected readonly chartHistory = signal<PortfolioHistory | null>(null);
  protected readonly chartLoading = signal(false);

  private autoRefreshTimer: ReturnType<typeof setInterval> | null = null;

  // -- Derived lookups -----------------------------------------------------------------

  protected readonly totals = computed<PortfolioTotals | null>(
    () => this.holdings()?.totals ?? null,
  );

  protected readonly positions = computed<readonly HoldingPosition[]>(
    () => this.holdings()?.positions ?? [],
  );

  private readonly listingBySecurity = computed(() => {
    const map = new Map<number, OwnedListing>();
    for (const listing of this.listings()) {
      if (!map.has(listing.security_id)) map.set(listing.security_id, listing);
    }
    return map;
  });

  private readonly securityById = computed(() => {
    const map = new Map<number, OwnedSecurity>();
    for (const security of this.securities()) map.set(security.id, security);
    return map;
  });

  /** The registry identity per security (ISIN/MIC/type), `null` = no
   * registry entry — never a guess. */
  private readonly identityBySecurity = computed(() => {
    const map = new Map<number, MarketInstrumentIdentity | null>();
    for (const [id, security] of this.securityById()) {
      map.set(id, this.registry.resolve(security, this.listingBySecurity().get(id) ?? null));
    }
    return map;
  });

  protected listingOf(securityId: number): OwnedListing | null {
    return this.listingBySecurity().get(securityId) ?? null;
  }

  protected identityOf(securityId: number): MarketInstrumentIdentity | null {
    return this.identityBySecurity().get(securityId) ?? null;
  }

  protected securityOf(securityId: number): OwnedSecurity | null {
    return this.securityById().get(securityId) ?? null;
  }

  // -- Filters and sorting ---------------------------------------------------------------

  /** The instrument type of a position: bond fields first (the report
   * flags them), then the registry kind, else "other". */
  protected typeOf(position: HoldingPosition): InstrumentType {
    if (position.nonlinear) return 'bond';
    return this.identityOf(position.security_id)?.type ?? 'other';
  }

  /** The market (MIC) of a position: the registry identity first, the
   * listing's own MIC as the fallback, `null` = unknown. */
  protected marketOf(position: HoldingPosition): string | null {
    return (
      this.identityOf(position.security_id)?.mic ??
      this.listingOf(position.security_id)?.mic ??
      null
    );
  }

  protected readonly accountOptions = computed<readonly FilterOption[]>(() => {
    const seen = new Map<string, string>();
    for (const position of this.positions()) {
      const value = position.account_id === null ? NO_ACCOUNT : String(position.account_id);
      if (!seen.has(value)) {
        seen.set(
          value,
          position.account_name ?? this.settings.t('portfolio.filter.noAccount'),
        );
      }
    }
    return [...seen.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  });

  protected readonly marketOptions = computed<readonly FilterOption[]>(() => {
    const mics = new Set<string>();
    for (const position of this.positions()) {
      const mic = this.marketOf(position);
      if (mic !== null) mics.add(mic);
    }
    return [...mics].sort().map((mic) => ({ value: mic, label: mic }));
  });

  protected readonly currencyOptions = computed<readonly FilterOption[]>(() => {
    const currencies = new Set<string>();
    for (const position of this.positions()) {
      if (position.currency_iso !== null) currencies.add(position.currency_iso);
    }
    return [...currencies].sort().map((currency) => ({ value: currency, label: currency }));
  });

  protected readonly typeOptions = computed<readonly FilterOption[]>(() => [
    { value: 'all', label: this.settings.t('portfolio.filter.all') },
    { value: 'stock', label: this.settings.t('portfolio.type.stock') },
    { value: 'index', label: this.settings.t('portfolio.type.index') },
    { value: 'bond', label: this.settings.t('portfolio.type.bond') },
    { value: 'other', label: this.settings.t('portfolio.type.other') },
  ]);

  protected readonly hasActiveFilters = computed(
    () =>
      this.search().trim().length > 0 ||
      this.accountFilter() !== '' ||
      this.marketFilter() !== '' ||
      this.typeFilter() !== 'all' ||
      this.currencyFilter() !== '',
  );

  protected readonly filteredRows = computed<readonly HoldingPosition[]>(() => {
    const needle = this.search().trim().toLowerCase();
    return this.positions().filter((position) => {
      if (needle.length > 0) {
        const haystack =
          `${position.security_name} ${position.symbol ?? ''}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      const account =
        position.account_id === null ? NO_ACCOUNT : String(position.account_id);
      if (this.accountFilter() !== '' && account !== this.accountFilter()) return false;
      if (this.marketFilter() !== '' && this.marketOf(position) !== this.marketFilter()) {
        return false;
      }
      if (this.typeFilter() !== 'all' && this.typeOf(position) !== this.typeFilter()) {
        return false;
      }
      if (
        this.currencyFilter() !== '' &&
        position.currency_iso !== this.currencyFilter()
      ) {
        return false;
      }
      return true;
    });
  });

  /** Nulls sort last in both directions (the report's honest gaps are
   * never "smallest"). */
  protected readonly sortedRows = computed<readonly HoldingPosition[]>(() => {
    const rows = [...this.filteredRows()];
    const key = this.sortKey();
    const dir = this.sortDir() === 'asc' ? 1 : -1;
    const known: HoldingPosition[] = [];
    const unknown: HoldingPosition[] = [];
    for (const row of rows) {
      if (this.sortValue(row, key) === null && key !== 'name' && key !== 'account') {
        unknown.push(row);
      } else {
        known.push(row);
      }
    }
    known.sort((a, b) => {
      const av = this.sortValue(a, key);
      const bv = this.sortValue(b, key);
      if (typeof av === 'string' && typeof bv === 'string') {
        return av.localeCompare(bv) * dir;
      }
      return ((av as number) - (bv as number)) * dir;
    });
    return [...known, ...unknown];
  });

  private sortValue(row: HoldingPosition, key: SortKey): number | string | null {
    switch (key) {
      case 'name':
        return row.security_name;
      case 'account':
        return row.account_name ?? '';
      case 'quantity':
        return row.quantity;
      case 'avgCost':
        return this.avgCostOf(row);
      case 'cost':
        return row.cost;
      case 'price':
        return row.quote?.price ?? null;
      case 'dailyPct':
        return row.daily_change_pct;
      case 'value':
        return row.value;
      case 'gainPct':
        return row.unrealised_pct;
      case 'gainAbs':
        return this.gainAbsOf(row);
    }
  }

  protected toggleSort(key: SortKey): void {
    if (this.sortKey() === key) {
      this.sortDir.update((dir) => (dir === 'asc' ? 'desc' : 'asc'));
      return;
    }
    this.sortKey.set(key);
    this.sortDir.set('asc');
  }

  protected sortArrow(key: SortKey): string {
    if (this.sortKey() !== key) return '';
    return this.sortDir() === 'asc' ? '↑' : '↓';
  }

  protected ariaSort(key: SortKey): 'ascending' | 'descending' | 'none' {
    if (this.sortKey() !== key) return 'none';
    return this.sortDir() === 'asc' ? 'ascending' : 'descending';
  }

  // -- Row derivations --------------------------------------------------------------------

  /** Stable row key: the (security, account) pair. */
  protected rowKey(position: HoldingPosition): string {
    return `${position.security_id}:${position.account_id ?? NO_ACCOUNT}`;
  }

  protected avgCostOf(position: HoldingPosition): number | null {
    if (position.cost === null || position.quantity <= 0) return null;
    return position.cost / position.quantity;
  }

  /** The absolute gain in the account's reporting currency (the
   * converted chain); `null` while either side or the FX is missing. */
  protected gainAbsOf(position: HoldingPosition): number | null {
    if (position.converted_value === null || position.converted_cost === null) {
      return null;
    }
    return position.converted_value - position.converted_cost;
  }

  protected lotsOf(securityId: number): readonly HoldingLot[] {
    return this.lots()[securityId] ?? [];
  }

  protected transactionsOf(securityId: number): readonly OwnedInvestmentTransaction[] {
    return this.txCache()[securityId] ?? [];
  }

  /** The acquisition summary of a security's lots: one date when there
   * is a single purchase, the "multiple purchases" summary otherwise,
   * `null` when the lots carry no dated origin. */
  protected acquisitionOf(securityId: number): AcquisitionSummary | null {
    const lots = this.lotsOf(securityId);
    if (lots.length === 0) return null;
    const dates = [
      ...new Set(lots.map((lot) => lot.opened_on).filter((date): date is string => date !== null)),
    ].sort();
    if (dates.length === 0) return null;
    return { first: dates[0], last: dates[dates.length - 1], lots: lots.length };
  }

  // -- Summary derivations ------------------------------------------------------------------

  /** The estimated daily price movement: Σ value − value/(1 + pct/100)
   * over the positions that carry both. Price/FX movement only — the
   * capital flows live in the history view. `null` = nothing to say. */
  protected readonly dailyChange = computed<number | null>(() => {
    let sum = 0;
    let any = false;
    for (const position of this.positions()) {
      const value = position.value;
      const pct = position.daily_change_pct;
      if (value === null || pct === null || pct <= -100) continue;
      sum += value - value / (1 + pct / 100);
      any = true;
    }
    return any ? sum : null;
  });

  /** The distinct-security quote-status counts of the report. */
  protected readonly quoteCounts = computed(() => {
    const statusBySecurity = new Map<number, QuoteStatus>();
    for (const position of this.positions()) {
      statusBySecurity.set(position.security_id, position.quote_status);
    }
    const counts = { fresh: 0, stale: 0, missing: 0 };
    for (const status of statusBySecurity.values()) counts[status] += 1;
    return counts;
  });

  protected readonly providerConfigured = computed(
    () => this.quoteReport()?.provider.configured ?? false,
  );

  protected readonly providerName = computed(() => this.quoteReport()?.provider.name ?? null);

  protected readonly lastRefreshedAt = computed(
    () => this.quoteReport()?.last_refresh?.at ?? null,
  );

  protected readonly lastRefreshedLabel = computed(() => {
    const at = this.lastRefreshedAt();
    return at === null
      ? this.settings.t('portfolio.quotes.never')
      : this.settings.t('portfolio.quotes.lastRefresh', { at: formatStamp(at) });
  });

  // -- History chart (EPIC #3 / issue #9) --------------------------------------------

  protected readonly periodKeys = PERIOD_KEYS;

  /** The chart's account select: "all" first, then the numeric
   * accounts of the positions (sorted). Account-less positions have
   * no entry here — the endpoint's `account` param cannot express
   * the sentinel, so the chart scope simply omits them. */
  protected readonly chartAccountOptions = computed<readonly FilterOption[]>(() => {
    const seen = new Map<string, string>();
    for (const position of this.positions()) {
      if (position.account_id === null) continue;
      const value = String(position.account_id);
      if (!seen.has(value)) seen.set(value, position.account_name ?? value);
    }
    const accounts = [...seen.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return [{ value: 'all', label: this.settings.t('portfolio.chart.accountAll') }, ...accounts];
  });

  /** The two series of the history endpoint (market value / remaining
   * cost). A `null` figure stays `null`: the chart breaks the line
   * there instead of inventing a zero. */
  protected readonly chartSeries = computed<readonly ChartSeries[]>(() => {
    const history = this.chartHistory();
    if (history === null) return [];
    return [
      {
        label: this.settings.t('portfolio.chart.marketValue'),
        color: 'chart-1',
        points: history.points.map((point) => ({ date: point.date, value: point.market_value })),
      },
      {
        label: this.settings.t('portfolio.chart.investedCost'),
        color: 'chart-2',
        points: history.points.map((point) => ({ date: point.date, value: point.invested_cost })),
      },
    ];
  });

  /** The newest point's coverage label ("n/m positions valued"). */
  protected readonly chartCoverage = computed<string | null>(() => {
    const last = this.chartHistory()?.points.at(-1);
    if (last === undefined) return null;
    return this.settings.t('portfolio.chart.coverage', {
      n: last.comparable.toString(),
      m: last.positions.toString(),
    });
  });

  protected periodLabel(key: PeriodKey): string {
    switch (key) {
      case '1w':
        return this.settings.t('portfolio.chart.period1w');
      case '1m':
        return this.settings.t('portfolio.chart.period1m');
      case '3m':
        return this.settings.t('portfolio.chart.period3m');
      case '6m':
        return this.settings.t('portfolio.chart.period6m');
      case 'ytd':
        return this.settings.t('portfolio.chart.periodytd');
      case '1y':
        return this.settings.t('portfolio.chart.period1y');
      case '5y':
        return this.settings.t('portfolio.chart.period5y');
      case 'max':
        return this.settings.t('portfolio.chart.periodmax');
    }
  }

  protected setChartPeriod(key: PeriodKey): void {
    this.chartPeriod.set(key);
    this.loadChart();
  }

  protected setChartAccount(value: string): void {
    this.chartAccount.set(value);
    this.loadChart();
  }

  /** The history window: the period key measured back from the
   * dashboard's as-of date — the chart never runs ahead of the
   * valuation date. Re-runs with the page load and on any scope
   * change. */
  private loadChart(): void {
    const range = periodRange(this.chartPeriod(), this.asOf());
    const account = this.chartAccount();
    this.chartLoading.set(true);
    this.api
      .portfolioHistory(range.from, range.to, account === 'all' ? undefined : Number(account))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (history) => {
          this.chartHistory.set(history);
          this.chartLoading.set(false);
        },
        error: () => {
          this.chartHistory.set(null);
          this.chartLoading.set(false);
        },
      });
  }

  // -- Loading ------------------------------------------------------------------------------

  constructor() {
    this.load();
    this.autoRefreshTimer = setInterval(() => {
      // The issue's cadence: only while enabled, the provider is wired
      // and no run is in flight — never a redundant per-client poll.
      if (!this.autoRefresh() || !this.providerConfigured()) return;
      if (this.loading() || this.refreshing()) return;
      this.silentRefresh();
    }, AUTO_REFRESH_MS);
    this.destroyRef.onDestroy(() => {
      if (this.autoRefreshTimer !== null) clearInterval(this.autoRefreshTimer);
    });
  }

  load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    forkJoin({
      holdings: this.api.holdings(this.asOf()),
      quotes: this.api.quoteStatus(),
      listings: this.api.ownedListings(),
      securities: this.api.ownedSecurities(),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ holdings, quotes, listings, securities }) => {
          this.holdings.set(holdings);
          this.quoteReport.set(quotes);
          this.listings.set(listings);
          this.securities.set(securities);
          this.expanded.set({});
          this.loading.set(false);
          this.loadLots();
          this.loadChart();
        },
        error: (err: unknown) => {
          this.errorMessage.set(err instanceof Error ? err.message : String(err));
          this.loading.set(false);
        },
      });
  }

  /** The per-security lots (one request each; a 404 never sinks the
   * page — the acquisition column simply stays honest). */
  private loadLots(): void {
    const ids = [...new Set(this.positions().map((position) => position.security_id))];
    if (ids.length === 0) {
      this.lots.set({});
      return;
    }
    const requests = ids.map((id) =>
      this.api
        .holdingLots(id, this.asOf())
        .pipe(catchError(() => of([] as HoldingLot[]))),
    );
    forkJoin(requests)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (results) => {
          const map: Record<number, HoldingLot[]> = {};
          ids.forEach((id, index) => {
            map[id] = results[index];
          });
          this.lots.set(map);
        },
        error: () => this.lots.set({}),
      });
  }

  /** Re-values the whole dashboard at a new date. */
  protected setAsOf(value: string): void {
    const trimmed = value.trim();
    if (trimmed.length === 0) return;
    this.asOf.set(trimmed);
    this.load();
  }

  protected setSearch(value: string): void {
    this.search.set(value);
  }

  protected setAccountFilter(value: string): void {
    this.accountFilter.set(value);
  }

  protected setMarketFilter(value: string): void {
    this.marketFilter.set(value);
  }

  protected setTypeFilter(value: string): void {
    this.typeFilter.set(value === 'all' ? 'all' : (value as InstrumentType));
  }

  protected setCurrencyFilter(value: string): void {
    this.currencyFilter.set(value);
  }

  protected resetFilters(): void {
    this.search.set('');
    this.accountFilter.set('');
    this.marketFilter.set('');
    this.typeFilter.set('all');
    this.currencyFilter.set('');
  }

  // -- Refresh ------------------------------------------------------------------------------

  /** The manual refresh: progress state, then the outcome snackbar and
   * a full reload (the quotes feed the holdings). */
  protected refresh(): void {
    if (this.refreshing()) return;
    this.refreshing.set(true);
    this.api
      .refreshQuotes()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (report) => {
          this.refreshing.set(false);
          this.notifyRefresh(report);
          this.load();
        },
        error: (err: unknown) => {
          this.refreshing.set(false);
          this.notify(err instanceof Error ? err.message : String(err));
        },
      });
  }

  /** The 60 s automatic run: silent (the strip keeps showing the last
   * quotes while offline), guarded against overlaps. */
  private silentRefresh(): void {
    this.api
      .refreshQuotes()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => this.load(),
        error: () => undefined,
      });
  }

  private notifyRefresh(report: RefreshReport): void {
    if (report.outcomes.length === 0) {
      this.notify(this.settings.t('portfolio.refreshEmpty'));
      return;
    }
    const counts = new Map<string, number>();
    for (const outcome of report.outcomes) {
      counts.set(outcome.kind, (counts.get(outcome.kind) ?? 0) + 1);
    }
    const parts: string[] = [];
    for (const [kind, count] of counts) {
      const label = this.outcomeLabel(kind);
      if (label !== null) parts.push(`${count} ${this.settings.t(label)}`);
    }
    this.notify(parts.length > 0 ? parts.join(' · ') : this.settings.t('portfolio.refreshEmpty'));
  }

  private outcomeLabel(kind: string): TranslationKey | null {
    switch (kind) {
      case 'refreshed':
        return 'portfolio.outcome.refreshed';
      case 'cached':
        return 'portfolio.outcome.cached';
      case 'deduped':
        return 'portfolio.outcome.deduped';
      case 'rate_limited':
        return 'portfolio.outcome.rateLimited';
      case 'stale':
        return 'portfolio.outcome.stale';
      case 'failed':
        return 'portfolio.outcome.failed';
      case 'unconfigured':
        return 'portfolio.outcome.unconfigured';
      default:
        return null;
    }
  }

  // -- Row detail -----------------------------------------------------------------------------

  protected isExpanded(key: string): boolean {
    return this.expanded()[key] === true;
  }

  protected toggleExpand(key: string, securityId: number): void {
    const opening = !this.isExpanded(key);
    this.expanded.update((state) => ({ ...state, [key]: opening }));
    if (opening) this.ensureTransactions(securityId);
  }

  private ensureTransactions(securityId: number): void {
    if (this.txCache()[securityId] !== undefined) return;
    this.api
      .ownedInvestmentTransactions(securityId)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        catchError(() => of([] as OwnedInvestmentTransaction[])),
      )
      .subscribe((list) => this.txCache.update((cache) => ({ ...cache, [securityId]: list })));
  }

  // -- Listing (mapping) dialogs -----------------------------------------------------------------

  protected openListingDialog(listing: OwnedListing | null, securityId: number): void {
    const security = this.securityOf(securityId);
    const data: ListingDialogData = {
      listing,
      securityId,
      securityName: security?.name ?? listing?.security_name ?? String(securityId),
    };
    const ref = this.dialog.open(ListingDialogComponent, {
      width: 'min(440px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: ListingDialogResult | undefined) => {
        if (!result) return;
        const doneKey: TranslationKey = listing
          ? 'portfolio.mappingUpdated'
          : 'portfolio.mappingCreated';
        const request = listing
          ? this.api.updateOwnedListing(listing.id, result.input)
          : this.api.createOwnedListing(result.input);
        request.subscribe({
          next: () => {
            this.notify(this.settings.t(doneKey));
            this.load();
          },
          error: () => this.notify(this.settings.t('portfolio.actionFailed')),
        });
      });
  }

  protected deleteListing(listing: OwnedListing): void {
    this.confirmService
      .confirm({
        title: this.settings.t('portfolio.mappingDeleteConfirm.title'),
        message: this.settings.t('portfolio.mappingDeleteConfirm.message', {
          name: listing.security_name,
        }),
        icon: 'delete',
        tone: 'warning',
        confirmLabel: this.settings.t('portfolio.mappingDelete'),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.deleteOwnedListing(listing.id).subscribe({
          next: () => {
            this.notify(this.settings.t('portfolio.mappingDeleted'));
            this.load();
          },
          error: () => this.notify(this.settings.t('portfolio.actionFailed')),
        });
      });
  }

  // -- Shared labels ------------------------------------------------------------------------------

  /** The typed-i18n route for an instrument type (the concatenation
   * trap: `'portfolio.type.' + type` would not compile). */
  protected typeLabelKey(type: InstrumentType): TranslationKey {
    return type === 'stock'
      ? 'portfolio.type.stock'
      : type === 'index'
        ? 'portfolio.type.index'
        : type === 'bond'
          ? 'portfolio.type.bond'
          : 'portfolio.type.other';
  }

  protected quoteLabel(status: QuoteStatus): string {
    const key: TranslationKey =
      status === 'fresh'
        ? 'portfolio.quote.fresh'
        : status === 'stale'
          ? 'portfolio.quote.stale'
          : 'portfolio.quote.missing';
    return this.settings.t(key);
  }

  protected quoteTone(status: QuoteStatus): XmTone {
    return status === 'fresh' ? 'positive' : status === 'stale' ? 'warning' : 'neutral';
  }

  protected lotStatusLabel(status: HoldingLot['status']): string {
    const key: TranslationKey =
      status === 'open'
        ? 'portfolio.lot.open'
        : status === 'partially_consumed'
          ? 'portfolio.lot.partial'
          : 'portfolio.lot.closed';
    return this.settings.t(key);
  }

  protected lotStatusTone(status: HoldingLot['status']): XmTone {
    return status === 'closed' ? 'neutral' : status === 'partially_consumed' ? 'info' : 'positive';
  }

  /** The gain/loss card title flips with the sign (the +/− labels
   * beyond colour). */
  protected gainTitle(): string {
    const unrealised = this.totals()?.unrealised ?? null;
    return unrealised !== null && unrealised < 0
      ? this.settings.t('portfolio.summary.loss')
      : this.settings.t('portfolio.summary.gain');
  }

  /** The consolidation flags of a security (the detail's honesty row). */
  protected consolidationLabel(position: HoldingPosition): string {
    if (!position.from_ledger) return this.settings.t('portfolio.flag.fallback');
    return position.complete
      ? this.settings.t('portfolio.flag.complete')
      : this.settings.t('portfolio.flag.incomplete');
  }

  /** The consolidated view of a security (when several accounts feed
   * it) — the detail's disclosure line. */
  protected consolidatedOf(securityId: number): ConsolidatedHolding | null {
    return (
      (this.holdings()?.consolidated ?? []).find(
        (holding) => holding.security_id === securityId,
      ) ?? null
    );
  }

  private notify(message: string): void {
    this.snackbar.open(message, this.settings.t('common.ok'), {
      duration: 4000,
      panelClass: 'xm-snackbar',
    });
  }
}

/** An RFC 3339 UTC stamp as a compact local-ish string (the strip's
 * "last updated"; deterministic, no timezone guessing). */
function formatStamp(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}