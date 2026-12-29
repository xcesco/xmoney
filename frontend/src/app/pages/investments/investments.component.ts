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
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { RouterLink } from '@angular/router';
import { forkJoin } from 'rxjs';

import { ApiService } from '../../core/api.service';
import { TranslationKey } from '../../core/i18n';
import {
  OwnedAccount,
  OwnedCurrency,
  OwnedInvestmentTransaction,
  OwnedPosition,
  OwnedPriceObservation,
  OwnedSecurity,
  PortfolioGroup,
  PortfolioItem,
  PortfolioValuation,
  QuoteStatus,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { ConfirmService } from '../../ui/confirm.service';
import { BadgeComponent } from '../../ui/badge.component';
import { EmptyStateComponent } from '../../ui/empty-state.component';
import { AmountComponent } from '../../ui/amount.component';
import { ChartMarker, ChartSeries, LineChartComponent } from '../../ui/line-chart.component';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import { XmTone } from '../../ui/tone';
import {
  PositionDialogComponent,
  PositionDialogData,
  PositionDialogResult,
} from './position-dialog.component';
import {
  PriceDialogComponent,
  PriceDialogData,
  PriceDialogResult,
} from './price-dialog.component';
import {
  SecurityDialogComponent,
  SecurityDialogResult,
} from './security-dialog.component';

/** Today as an ISO `YYYY-MM-DD` (the as-of default). */
const todayIso = (): string => new Date().toISOString().slice(0, 10);

/**
 * Investments & portfolios page (Task 012 / VAL-001): the as-of
 * portfolio (groups per account, quote-freshness badges, the FX
 * conversion column), the price history with manual entries (PRC-001),
 * the read-only watchlist and securities registry, and the investment
 * transactions (INV-001). A missing quote yields an em dash — never a
 * zero — and the completeness note says so.
 */
@Component({
  selector: 'app-investments',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AmountComponent,
    BadgeComponent,
    EmptyStateComponent,
    LineChartComponent,
    MatButton,
    MatCard,
    MatCardContent,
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
  templateUrl: './investments.component.html',
  styleUrl: './investments.component.scss',
})
export class InvestmentsComponent {
  protected readonly settings = inject(SettingsService);
  private readonly api = inject(ApiService);
  private readonly dialog = inject(MatDialog);
  private readonly snackbar = inject(MatSnackBar);
  private readonly confirmService = inject(ConfirmService);
  // Captured once: `load()` also runs from subscribe callbacks, where
  // no injection context exists (NG0203 with the bare takeUntilDestroyed).
  private readonly destroyRef = inject(DestroyRef);

  protected readonly securities = signal<OwnedSecurity[]>([]);
  protected readonly positions = signal<OwnedPosition[]>([]);
  protected readonly accounts = signal<OwnedAccount[]>([]);
  /** The owned-currency vocabulary (issue #38): the security dialog's
   * picker, passed through to the position dialog's nested one. */
  protected readonly currencies = signal<OwnedCurrency[]>([]);
  protected readonly transactions = signal<OwnedInvestmentTransaction[]>([]);
  protected readonly observations = signal<OwnedPriceObservation[]>([]);
  protected readonly portfolio = signal<PortfolioValuation | null>(null);
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);

  /** The valuation date (the portfolio's as-of; T05 — no future prices). */
  protected readonly asOf = signal(todayIso());

  /** The security whose price history is shown; `null` = none. */
  protected readonly historySecurityId = signal<number | null>(null);

  /** The buy/sell markers of the selected security's chart (issue
   * #9): the ledger transactions of *that* security — the global
   * list carries no `security_id`, so they come from the per-security
   * endpoint alongside the observations. */
  protected readonly historyMarkers = signal<ChartMarker[]>([]);

  /** The registry search query (name or symbol, case-insensitive). */
  protected readonly search = signal('');

  /** Money's watchlist securities (`SEC.fWatch`), read-only. */
  protected readonly watchlist = computed(() =>
    this.securities().filter((security) => security.watchlist),
  );

  /** The registry filtered by the search query (empty query = all). */
  protected readonly filteredSecurities = computed(() => {
    const query = this.search().trim().toLowerCase();
    if (query.length === 0) return this.securities();
    return this.securities().filter((security) => {
      const haystack = `${security.name} ${security.symbol ?? ''}`.toLowerCase();
      return haystack.includes(query);
    });
  });

  /** The security's quotation currency by owned handle (the value/cost/
   * gain cells render in it; the group header carries the account one). */
  private readonly currencyBySecurity = computed(() => {
    const map = new Map<number, string | null>();
    for (const security of this.securities()) {
      map.set(security.id, security.currency_iso);
    }
    return map;
  });

  protected currencyOf(securityId: number): string | null {
    return this.currencyBySecurity().get(securityId) ?? null;
  }

  /** The group's header: the account name, or the no-account label. */
  protected groupName(group: PortfolioGroup): string {
    return group.account_name ?? this.settings.t('investments.group.noAccount');
  }

  /** The quote-freshness badge label (the typed-i18n trap: never
   * concatenate the key). */
  protected quoteLabel(status: QuoteStatus): string {
    const key: TranslationKey =
      status === 'fresh'
        ? 'investments.quote.fresh'
        : status === 'stale'
          ? 'investments.quote.stale'
          : 'investments.quote.missing';
    return this.settings.t(key);
  }

  /** The badge tone per freshness: fresh = positive, stale = warning,
   * missing = neutral (an absent quote is not an error). */
  protected quoteTone(status: QuoteStatus): XmTone {
    return status === 'fresh' ? 'positive' : status === 'stale' ? 'warning' : 'neutral';
  }

  constructor() {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    forkJoin({
      securities: this.api.ownedSecurities(),
      positions: this.api.ownedPositions(),
      accounts: this.api.ownedAccounts(),
      currencies: this.api.ownedCurrencies(),
      portfolio: this.api.ownedPortfolio(this.asOf()),
      transactions: this.api.ownedInvestmentTransactions(),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ securities, positions, accounts, currencies, portfolio, transactions }) => {
          this.securities.set(securities);
          this.positions.set(positions);
          this.accounts.set(accounts);
          this.currencies.set(currencies);
          this.portfolio.set(portfolio);
          this.transactions.set(transactions);
          // Keep the history selection when it survived; otherwise fall
          // back to the first security (and to none when the registry
          // is empty).
          const current = this.historySecurityId();
          if (
            current === null ||
            !securities.some((security) => security.id === current)
          ) {
            this.historySecurityId.set(securities.length > 0 ? securities[0].id : null);
          }
          this.loading.set(false);
          this.loadObservations();
        },
        error: (err: unknown) => {
          this.errorMessage.set(err instanceof Error ? err.message : String(err));
          this.loading.set(false);
        },
      });
  }

  private loadObservations(): void {
    const securityId = this.historySecurityId();
    if (securityId === null) {
      this.observations.set([]);
      this.historyMarkers.set([]);
      return;
    }
    forkJoin({
      observations: this.api.ownedPriceObservations(securityId),
      transactions: this.api.ownedInvestmentTransactions(securityId),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ observations, transactions }) => {
          this.observations.set(observations);
          // Transfers moved a lot between accounts, they did not
          // open or close a position: the chart marks buys and sells.
          const markers: ChartMarker[] = [];
          for (const transaction of transactions) {
            if (transaction.kind === 'transfer' || transaction.date === null) continue;
            markers.push({ date: transaction.date, kind: transaction.kind });
          }
          this.historyMarkers.set(markers);
        },
        error: () => {
          this.observations.set([]);
          this.historyMarkers.set([]);
        },
      });
  }

  // -- Price chart (EPIC #3 / issue #9) --------------------------------------------

  /** The chart's single series: one point per observation, sorted by
   * date (the table twin below stays the full record). */
  protected readonly historySeries = computed<readonly ChartSeries[]>(() => {
    if (this.historySecurityId() === null) return [];
    return [
      {
        label: this.settings.t('investments.chart.price'),
        color: 'chart-1',
        points: [...this.observations()]
          .sort((a, b) => a.date.localeCompare(b.date))
          .map((observation) => ({ date: observation.date, value: observation.price })),
      },
    ];
  });

  /** The observations' currency (the security's quotation currency);
   * `null` renders plain decimals. */
  protected readonly historyCurrency = computed<string | null>(() => {
    const securityId = this.historySecurityId();
    return securityId === null ? null : this.currencyOf(securityId);
  });

  /** Re-values the portfolio at a new date (empty keeps the old one —
   * the backend 400s on a missing as_of). */
  protected setAsOf(value: string): void {
    const trimmed = value.trim();
    if (trimmed.length === 0) return;
    this.asOf.set(trimmed);
    this.portfolio.set(null);
    this.api
      .ownedPortfolio(trimmed)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (valuation) => this.portfolio.set(valuation),
        error: () => this.notify(this.settings.t('investments.actionFailed')),
      });
  }

  protected setSearch(value: string): void {
    this.search.set(value);
  }

  protected selectSecurity(id: number): void {
    this.historySecurityId.set(id);
    this.loadObservations();
  }

  // -- Securities (issue #38) -----------------------------------------------------

  /** Opens the «Nuovo titolo» dialog from the registry toolbar. The
   * dialog POSTs itself; on success the page notifies, refreshes the
   * registry and selects the new security for the price chart (the
   * load's selection-keeping logic honours the pre-set id). */
  protected openSecurityDialog(): void {
    const ref = this.dialog.open(SecurityDialogComponent, {
      width: 'min(440px, 92vw)',
      data: {
        currencies: this.currencies(),
        securities: this.securities(),
      },
    });
    ref
      .afterClosed()
      .subscribe((result: SecurityDialogResult | undefined) => {
        if (!result) return;
        this.notify(this.settings.t('investments.securityCreated'));
        this.historySecurityId.set(result.security.id);
        this.load();
      });
  }

  // -- Positions ----------------------------------------------------------------

  protected openPositionDialog(item: PortfolioItem | null): void {
    const position =
      item === null
        ? null
        : (this.positions().find((candidate) => candidate.id === item.position_id) ?? null);
    const data: PositionDialogData = {
      position,
      securities: this.securities(),
      accounts: this.accounts(),
      currencies: this.currencies(),
    };
    const ref = this.dialog.open(PositionDialogComponent, {
      width: 'min(440px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: PositionDialogResult | undefined) => {
        if (!result) return;
        const doneKey: TranslationKey = position ? 'investments.positionUpdated' : 'investments.positionCreated';
        const request = position
          ? this.api.updateOwnedPosition(position.id, result.input)
          : this.api.createOwnedPosition(result.input);
        request.subscribe({
          next: () => {
            this.notify(this.settings.t(doneKey));
            this.load();
          },
          error: () => this.notify(this.settings.t('investments.actionFailed')),
        });
      });
  }

  protected deletePosition(item: PortfolioItem): void {
    this.confirmService
      .confirm({
        title: this.settings.t('investments.positionDeleteConfirm.title'),
        message: this.settings.t('investments.positionDeleteConfirm.message', {
          name: item.security_name,
        }),
        icon: 'delete',
        tone: 'warning',
        confirmLabel: this.settings.t('investments.positionDelete'),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.deleteOwnedPosition(item.position_id).subscribe({
          next: () => {
            this.notify(this.settings.t('investments.positionDeleted'));
            this.load();
          },
          error: () => this.notify(this.settings.t('investments.actionFailed')),
        });
      });
  }

  // -- Price history ----------------------------------------------------------------

  protected openPriceDialog(): void {
    const data: PriceDialogData = {
      securities: this.securities(),
      prefillSecurityId: this.historySecurityId(),
    };
    const ref = this.dialog.open(PriceDialogComponent, {
      width: 'min(440px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: PriceDialogResult | undefined) => {
        if (!result) return;
        this.api.createOwnedPriceObservation(result.input).subscribe({
          next: () => {
            this.notify(this.settings.t('investments.priceCreated'));
            if (result.input.security_id !== this.historySecurityId()) {
              // Show what was just recorded.
              this.selectSecurity(result.input.security_id);
            } else {
              this.loadObservations();
            }
          },
          error: () => this.notify(this.settings.t('investments.actionFailed')),
        });
      });
  }

  protected deleteObservation(observation: OwnedPriceObservation): void {
    this.confirmService
      .confirm({
        title: this.settings.t('investments.priceDeleteConfirm.title'),
        message: this.settings.t('investments.priceDeleteConfirm.message', {
          date: observation.date,
        }),
        icon: 'delete',
        tone: 'warning',
        confirmLabel: this.settings.t('investments.priceDelete'),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.deleteOwnedPriceObservation(observation.id).subscribe({
          next: () => {
            this.notify(this.settings.t('investments.priceDeleted'));
            this.loadObservations();
          },
          error: () => this.notify(this.settings.t('investments.actionFailed')),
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