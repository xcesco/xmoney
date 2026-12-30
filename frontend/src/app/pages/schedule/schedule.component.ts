import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatCard, MatCardContent } from '@angular/material/card';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatError, MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { forkJoin } from 'rxjs';

import {
  buildAgenda,
  HORIZON_KEYS,
  HORIZON_LABELS,
  HorizonKey,
  isHorizonKey,
} from '../../core/agenda';
import { ApiService } from '../../core/api.service';
import { TranslationKey } from '../../core/i18n';
import {
  CashFlowProjection,
  OwnedAccount,
  OwnedCategory,
  OwnedOccurrence,
  OwnedPayee,
  OwnedRecurrence,
  RecurrenceFrequency,
} from '../../core/models';
import { SettingsService } from '../../core/settings.service';
import { UiPreferencesService } from '../../core/ui-preferences.service';
import { ConfirmService } from '../../ui/confirm.service';
import { BadgeComponent } from '../../ui/badge.component';
import { EmptyStateComponent } from '../../ui/empty-state.component';
import { AmountComponent } from '../../ui/amount.component';
import { XMoneyIconComponent } from '../../ui/xmoney-icon.component';
import {
  RecurrenceDialogComponent,
  RecurrenceDialogData,
  RecurrenceDialogResult,
  RecurrencePrefill,
} from './recurrence-dialog.component';

/** Today as ISO `YYYY-MM-DD` (the grid's horizon reference). */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Today + `days` as ISO `YYYY-MM-DD` (the projection's default window). */
export function isoPlusDays(days: number, now: Date = new Date()): string {
  const date = new Date(now);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Scheduled & recurring transactions page (Task 010): the rule list
 * (pause/resume, edit, delete), the materialised due dates as a
 * chronological AGENDA (issue #32: overdue/today/upcoming groups plus
 * recorded/skipped, a selectable horizon, a selection context panel
 * with the account's current balance — record / skip / restore,
 * account filter, persisted show-recorded toggle) and the cash-flow
 * projection for one account and window (BIL-002). The register deep
 * links here with `?recurrenceFrom=<txnId>&…` to prefill a new rule
 * from a transaction; the dashboard's frequent operations arrive with
 * `?horizon=1m` (issue #13 direct access).
 */
@Component({
  selector: 'app-schedule',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AmountComponent,
    BadgeComponent,
    EmptyStateComponent,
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
  templateUrl: './schedule.component.html',
  styleUrl: './schedule.component.scss',
})
export class ScheduleComponent {
  protected readonly settings = inject(SettingsService);
  private readonly api = inject(ApiService);
  private readonly dialog = inject(MatDialog);
  private readonly snackbar = inject(MatSnackBar);
  private readonly confirmService = inject(ConfirmService);
  private readonly route = inject(ActivatedRoute);
  // Captured once: `load()` also runs from subscribe callbacks, where
  // no injection context exists (NG0203 with the bare takeUntilDestroyed).
  private readonly destroyRef = inject(DestroyRef);

  protected readonly recurrences = signal<OwnedRecurrence[]>([]);
  protected readonly occurrences = signal<OwnedOccurrence[]>([]);
  protected readonly accounts = signal<OwnedAccount[]>([]);
  protected readonly categories = signal<OwnedCategory[]>([]);
  protected readonly payees = signal<OwnedPayee[]>([]);
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);

  /** Ephemeral account filter of the occurrences table. */
  protected readonly accountFilter = signal<number | null>(null);

  /** Persisted across sessions (ADR-017): hide `recorded` rows by default. */
  protected readonly showRecorded = inject(UiPreferencesService).persistedSignal<boolean>(
    'schedule.showRecorded',
    false,
  );

  /** Agenda horizon (issue #32): persisted with a membership
   *  validator — a storage written by an older build falls back. */
  protected readonly horizon = inject(UiPreferencesService).persistedSignal<HorizonKey>(
    'schedule.agendaHorizon',
    '1m',
    { validate: isHorizonKey },
  );

  /** The `?horizon=` deep link (the #13 frequent-operation entry):
   *  a constructor read-once seed, the prefill family. */
  private readonly horizonParam = this.route.snapshot.queryParamMap.get('horizon');

  /** Projection inputs (BIL-002): account + inclusive window. */
  protected readonly projectionAccount = signal<number | null>(null);
  protected readonly projectionFrom = signal(todayIso());
  protected readonly projectionTo = signal(isoPlusDays(90));
  protected readonly projection = signal<CashFlowProjection | null>(null);

  /** Occurrences after the account filter and the recorded toggle. */
  protected readonly visibleOccurrences = computed(() => {
    const account = this.accountFilter();
    const showRecorded = this.showRecorded();
    return this.occurrences().filter((occurrence) => {
      if (account !== null && occurrence.account_id !== account) return false;
      if (!showRecorded && occurrence.status === 'recorded') return false;
      return true;
    });
  });

  /** The agenda groups (issue #32): #15's pending rules over the
   *  filtered list, bounded by the horizon (overdue stays unbounded). */
  protected readonly agendaGroups = computed(() =>
    buildAgenda(this.visibleOccurrences(), { horizon: this.horizon() }),
  );

  /** The selected agenda item's id; the item itself is re-resolved
   *  from `occurrences()` so its status refreshes after every load. */
  protected readonly selectedId = signal<number | null>(null);
  protected readonly selectedOccurrence = computed(() => {
    const id = this.selectedId();
    if (id === null) return null;
    return this.occurrences().find((occurrence) => occurrence.id === id) ?? null;
  });

  /** The deep-linked transaction id, when the register sent us here. */
  private readonly prefillParam = this.route.snapshot.queryParamMap.get('recurrenceFrom');
  private prefillOpen = false;

  /** The `?occurrence=<id>` deep link of the dashboard reminders card
   *  (issue #15): scroll the row into view and highlight it. */
  private readonly occurrenceParam = this.route.snapshot.queryParamMap.get('occurrence');
  private occurrenceLinked = false;

  constructor() {
    // A `?horizon=` link WINS over the persisted choice (the seed
    // semantics): an unknown key falls back to the default, never to
    // a storage value written by an earlier session.
    const param = this.horizonParam;
    if (param !== null) {
      this.horizon.set(isHorizonKey(param) ? param : '1m');
    }
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    forkJoin({
      recurrences: this.api.ownedRecurrences(),
      occurrences: this.api.ownedOccurrences(),
      accounts: this.api.ownedAccounts(),
      categories: this.api.ownedCategories(),
      payees: this.api.ownedPayees(),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ recurrences, occurrences, accounts, categories, payees }) => {
          this.recurrences.set(recurrences);
          this.occurrences.set(occurrences);
          this.accounts.set(accounts);
          this.categories.set(categories);
          this.payees.set(payees);
          if (this.projectionAccount() === null && accounts.length > 0) {
            this.projectionAccount.set(accounts[0].id);
          }
          this.loading.set(false);
          this.openPrefilledDialog();
          this.highlightLinkedOccurrence();
        },
        error: (err: unknown) => {
          this.errorMessage.set(err instanceof Error ? err.message : String(err));
          this.loading.set(false);
        },
      });
  }

  // -- Labels (typed-i18n: concatenation needs the cast, TS2345 trap) -------

  protected frequencyLabel(frequency: RecurrenceFrequency): string {
    return this.settings.t(('schedule.frequency.' + frequency) as TranslationKey);
  }

  protected statusLabel(status: OwnedOccurrence['status']): string {
    return this.settings.t(('schedule.status.' + status) as TranslationKey);
  }

  protected isOverdue(occurrence: OwnedOccurrence): boolean {
    return occurrence.status === 'pending' && occurrence.due_date < todayIso();
  }

  /** Incoming (deposit) vs outgoing (payment): the sign decides. */
  protected isIncoming(occurrence: OwnedOccurrence): boolean {
    return occurrence.amount >= 0;
  }

  protected readonly horizonKeys = HORIZON_KEYS;
  protected horizonLabel(key: HorizonKey): string {
    return this.settings.t(HORIZON_LABELS[key]);
  }

  // -- Agenda selection (issue #32) ------------------------------------------

  /** Select (or re-select) an agenda item: the context panel shows
   *  the account's CURRENT balance, kept separate from the forecast. */
  protected select(occurrence: OwnedOccurrence): void {
    this.selectedId.set(occurrence.id);
  }

  protected accountFor(occurrence: OwnedOccurrence | null): OwnedAccount | null {
    if (occurrence === null) return null;
    return this.accounts().find((account) => account.id === occurrence.account_id) ?? null;
  }

  /** «Vai alla previsione»: the projection card takes the item's
   *  account and recomputes, then scrolls into view. */
  protected showForecast(occurrence: OwnedOccurrence): void {
    this.projectionAccount.set(occurrence.account_id);
    this.computeProjection();
    document
      .querySelector('[data-testid="projection-card"]')
      ?.scrollIntoView?.({ block: 'start' });
  }

  /** Period cell: `start – end` or the open-ended label. */
  protected periodOf(recurrence: OwnedRecurrence): string {
    const start = recurrence.start_date;
    return recurrence.end_date === null
      ? `${start} — ${this.settings.t('schedule.rules.periodOpen')}`
      : `${start} — ${recurrence.end_date}`;
  }

  // -- Rules -----------------------------------------------------------------

  protected openDialog(recurrence: OwnedRecurrence | null): void {
    const data: RecurrenceDialogData = {
      recurrence,
      accounts: this.accounts(),
      categories: this.categories(),
      payees: this.payees(),
    };
    const ref = this.dialog.open(RecurrenceDialogComponent, {
      width: 'min(480px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: RecurrenceDialogResult | undefined) => {
        if (!result) return;
        const doneKey: TranslationKey = recurrence ? 'schedule.updated' : 'schedule.created';
        const request = recurrence
          ? this.api.updateOwnedRecurrence(recurrence.id, result.input)
          : this.api.createOwnedRecurrence(result.input);
        request.subscribe({
          next: () => {
            this.notify(this.settings.t(doneKey));
            this.load();
          },
          error: () => this.notify(this.settings.t('schedule.actionFailed')),
        });
      });
  }

  /** The `?recurrenceFrom=` deep link: prefill a new rule from the row. */
  private openPrefilledDialog(): void {
    if (this.prefillParam === null || this.prefillOpen) return;
    this.prefillOpen = true;
    const params = this.route.snapshot.queryParamMap;
    const accountParam = params.get('account');
    const account = accountParam !== null ? Number(accountParam) : NaN;
    if (!Number.isInteger(account)) return;
    const amountParam = params.get('amount');
    const amount = amountParam !== null ? Number(amountParam) : NaN;
    if (!Number.isFinite(amount)) return;
    const memo = params.get('memo');
    const category = params.get('category');
    const payee = params.get('payee');
    const date = params.get('date');
    const prefill: RecurrencePrefill = {
      account_id: account,
      amount,
      memo: memo !== null && memo.length > 0 ? memo : null,
      category_id: category !== null ? Number(category) : null,
      payee_id: payee !== null ? Number(payee) : null,
      start_date: date !== null && date.length > 0 ? date : todayIso(),
    };
    const ref = this.dialog.open(RecurrenceDialogComponent, {
      width: 'min(480px, 92vw)',
      data: {
        recurrence: null,
        accounts: this.accounts(),
        categories: this.categories(),
        payees: this.payees(),
        prefill,
      } satisfies RecurrenceDialogData,
    });
    ref
      .afterClosed()
      .subscribe((result: RecurrenceDialogResult | undefined) => {
        if (!result) return;
        this.api.createOwnedRecurrence(result.input).subscribe({
          next: () => {
            this.notify(this.settings.t('schedule.created'));
            this.load();
          },
          error: () => this.notify(this.settings.t('schedule.actionFailed')),
        });
      });
  }

  /**
   * Scrolls the deep-linked occurrence row into view and marks it.
   * The row renders on a change-detection tick AFTER the signal
   * writes above — and in the browser that tick is NOT guaranteed to
   * precede a single queued microtask (the first e2e run found the
   * row class-less after 15 s). The lookup therefore retries on a
   * short timeout chain (the component-side twin of the e2e
   * `expect.poll` idiom), which is deterministic in the specs too.
   */
  private highlightLinkedOccurrence(attempt = 0): void {
    const id = this.occurrenceParam;
    if (id === null || this.occurrenceLinked) return;
    const row = document.querySelector(
      `[data-testid="schedule-occurrence-row"][data-id="${id}"]`,
    );
    if (row !== null) {
      this.occurrenceLinked = true;
      // happy-dom ships no scroll geometry: the optional call keeps
      // the highlight (the assertion target) independent of it.
      row.scrollIntoView?.({ block: 'center' });
      row.classList.add('occurrence-row--linked');
      return;
    }
    if (attempt < 20) {
      setTimeout(() => this.highlightLinkedOccurrence(attempt + 1), 25);
    }
  }

  protected togglePaused(recurrence: OwnedRecurrence): void {
    const request = recurrence.paused
      ? this.api.resumeOwnedRecurrence(recurrence.id)
      : this.api.pauseOwnedRecurrence(recurrence.id);
    request.subscribe({
      next: () => {
        this.notify(this.settings.t(recurrence.paused ? 'schedule.resumed' : 'schedule.pausedDone'));
        this.load();
      },
      error: () => this.notify(this.settings.t('schedule.actionFailed')),
    });
  }

  protected deleteRecurrence(recurrence: OwnedRecurrence): void {
    const name = recurrence.payee_name ?? recurrence.memo ?? recurrence.account_name;
    this.confirmService
      .confirm({
        title: this.settings.t('schedule.rules.deleteConfirm.title'),
        message: this.settings.t('schedule.rules.deleteConfirm.message', { name }),
        icon: 'delete',
        tone: 'warning',
        confirmLabel: this.settings.t('schedule.rules.delete'),
      })
      .subscribe((confirmed) => {
        if (!confirmed) return;
        this.api.deleteOwnedRecurrence(recurrence.id).subscribe({
          next: () => {
            this.notify(this.settings.t('schedule.deleted'));
            this.load();
          },
          error: (err: unknown) =>
            this.notify(
              err instanceof HttpErrorResponse && err.status === 409
                ? this.settings.t('schedule.inUse')
                : this.settings.t('schedule.actionFailed'),
            ),
        });
      });
  }

  // -- Occurrences -------------------------------------------------------------

  protected record(occurrence: OwnedOccurrence): void {
    this.api.recordOwnedOccurrence(occurrence.id).subscribe({
      next: () => {
        this.notify(this.settings.t('schedule.recorded'));
        this.load();
      },
      error: () => this.notify(this.settings.t('schedule.actionFailed')),
    });
  }

  protected skip(occurrence: OwnedOccurrence): void {
    this.api
      .updateOwnedOccurrence(occurrence.id, { status: 'skipped' })
      .subscribe({
        next: () => {
          this.notify(this.settings.t('schedule.skipped'));
          this.load();
        },
        error: () => this.notify(this.settings.t('schedule.actionFailed')),
      });
  }

  protected restore(occurrence: OwnedOccurrence): void {
    this.api
      .updateOwnedOccurrence(occurrence.id, { status: 'pending' })
      .subscribe({
        next: () => {
          this.notify(this.settings.t('schedule.restored'));
          this.load();
        },
        error: () => this.notify(this.settings.t('schedule.actionFailed')),
      });
  }

  // -- Projection (BIL-002) ------------------------------------------------------

  protected computeProjection(): void {
    const account = this.projectionAccount();
    const from = this.projectionFrom();
    const to = this.projectionTo();
    if (account === null || from.length === 0 || to.length === 0 || from > to) return;
    this.api.ownedProjection(account, from, to).subscribe({
      next: (projection) => this.projection.set(projection),
      error: () => this.notify(this.settings.t('schedule.actionFailed')),
    });
  }

  private notify(message: string): void {
    this.snackbar.open(message, this.settings.t('common.ok'), {
      duration: 4000,
      panelClass: 'xm-snackbar',
    });
  }
}