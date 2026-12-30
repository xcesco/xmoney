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
import {
  adjacentIso,
  CalendarCell,
  currentAnchor,
  dayOverflow,
  formatDayTitle,
  groupByDay,
  isViewMode,
  monthGrid,
  monthLabel,
  MonthAnchor,
  rovingIso,
  shiftMonth,
  VIEW_MODES,
  ViewMode,
  weekdayLabels,
} from '../../core/calendar';
import { TranslationKey } from '../../core/i18n';
import {
  CashFlowProjection,
  OwnedAccount,
  OwnedCategory,
  OwnedClassification,
  OwnedClassificationItem,
  OwnedOccurrence,
  OwnedPayee,
  OwnedRecurrence,
  OwnedTransaction,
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
  TransactionDialogComponent,
  TransactionDialogData,
  TransactionDialogResult,
} from '../transactions/transaction-dialog.component';
import {
  RecurrenceDialogComponent,
  RecurrenceDialogData,
  RecurrenceDialogResult,
  RecurrencePrefill,
} from './recurrence-dialog.component';
import {
  OccurrenceReviewDialogComponent,
  OccurrenceReviewDialogData,
  OccurrenceReviewDialogResult,
} from './occurrence-review-dialog.component';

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

  /** View mode (issue #33): persisted with a membership validator —
   *  a storage written by an older build falls back to the list. */
  protected readonly viewMode = inject(UiPreferencesService).persistedSignal<ViewMode>(
    'schedule.viewMode',
    'list',
    { validate: isViewMode },
  );

  /** The month the calendar shows, and the open day panel's date. */
  protected readonly calendarAnchor = signal<MonthAnchor>(currentAnchor(todayIso()));
  protected readonly selectedDay = signal<string | null>(null);

  /** Vocabulary for the reused transaction dialog (issue #33): the
   *  day panel creates a payment/deposit with the chosen date. */
  protected readonly classifications = signal<OwnedClassification[]>([]);
  protected readonly classificationItems = signal<OwnedClassificationItem[]>([]);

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

  // -- Calendar view (issue #33) -------------------------------------------
  // The calendar shares the SAME rows, account filter and actions as
  // the list: one `load()` covers the whole materialised grid (the
  // acceptance's «do not restrict the calendar to the rolling agenda
  // horizon» — no per-month request exists at all). Status is a
  // column of the day panel, so the list's show-recorded toggle does
  // not apply here; ALL statuses render.

  protected readonly calendarCells = computed(() =>
    monthGrid(this.calendarAnchor(), this.settings.language(), todayIso()),
  );

  protected readonly weekdayHeaders = computed(() =>
    weekdayLabels(this.settings.language()),
  );

  protected readonly monthTitle = computed(() =>
    monthLabel(this.calendarAnchor(), this.settings.language()),
  );

  /** The roving tabindex lands on today, else the first month day. */
  protected readonly rovingCellIso = computed(() => rovingIso(this.calendarCells()));

  /** The grid as whole `<tr>` rows of seven cells. */
  protected readonly calendarWeeks = computed(() => {
    const cells = this.calendarCells();
    const weeks: CalendarCell[][] = [];
    for (let i = 0; i < cells.length; i += 7) {
      weeks.push(cells.slice(i, i + 7));
    }
    return weeks;
  });

  /** Calendar entries: the account filter applies, all statuses show. */
  protected readonly calendarOccurrences = computed(() => {
    const account = this.accountFilter();
    return this.occurrences().filter(
      (occurrence) => account === null || occurrence.account_id === account,
    );
  });

  protected readonly dayGroups = computed(() => groupByDay(this.calendarOccurrences()));

  protected readonly selectedDayEntries = computed(() => {
    const iso = this.selectedDay();
    return iso === null ? [] : (this.dayGroups().get(iso) ?? []);
  });

  protected readonly dayTitle = computed(() => {
    const iso = this.selectedDay();
    return iso === null
      ? ''
      : this.settings.t('schedule.day.title', { date: formatDayTitle(iso, this.settings.language()) });
  });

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
      // Issue #33: the reused transaction dialog needs the full
      // classification vocabulary (the register's forkJoin shape).
      classifications: this.api.ownedClassifications(),
      classificationItems: this.api.ownedClassificationItems(),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({
          recurrences,
          occurrences,
          accounts,
          categories,
          payees,
          classifications,
          classificationItems,
        }) => {
          this.recurrences.set(recurrences);
          this.occurrences.set(occurrences);
          this.accounts.set(accounts);
          this.categories.set(categories);
          this.payees.set(payees);
          this.classifications.set(classifications);
          this.classificationItems.set(classificationItems);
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

  /** Period cell: `start – end`, the open-ended label, or a
   *  one-off's single date (issue #34 — a `once` rule has no
   *  period; its start date IS the due date). */
  protected periodOf(recurrence: OwnedRecurrence): string {
    const start = recurrence.start_date;
    if (recurrence.frequency === 'once') return start;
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

  // -- Occurrence review & recording (issue #34) -----------------------------

  /** Ids with a `record` POST in flight: the backend is idempotent
   *  (a retry re-posts the same transaction), but the UI never fires
   *  a second POST while one is running — the acceptance's "exactly
   *  one linked transaction even on retry or double click". */
  private readonly recordingIds = signal<ReadonlySet<number>>(new Set());

  protected isRecording(id: number): boolean {
    return this.recordingIds().has(id);
  }

  private dropRecording(id: number): void {
    this.recordingIds.update((ids) => {
      const next = new Set(ids);
      next.delete(id);
      return next;
    });
  }

  protected record(occurrence: OwnedOccurrence): void {
    if (this.isRecording(occurrence.id)) return;
    this.recordingIds.update((ids) => new Set(ids).add(occurrence.id));
    this.api.recordOwnedOccurrence(occurrence.id).subscribe({
      next: () => {
        this.dropRecording(occurrence.id);
        this.notify(this.settings.t('schedule.recorded'));
        this.load();
      },
      error: () => {
        this.dropRecording(occurrence.id);
        this.notify(this.settings.t('schedule.actionFailed'));
      },
    });
  }

  /** «Revisiona» on a pending row: review one occurrence before
   *  posting it — the dialog pre-fills the resolved values and its
   *  save PATCHes the whole review with `confirmed: true` (the
   *  recording itself is the final confirmation). Cancelling changes
   *  nothing: the ledger and the rule stay as they are. */
  protected review(occurrence: OwnedOccurrence): void {
    const data: OccurrenceReviewDialogData = {
      occurrence,
      accounts: this.accounts(),
      categories: this.categories(),
      payees: this.payees(),
    };
    const ref = this.dialog.open(OccurrenceReviewDialogComponent, {
      width: 'min(480px, 92vw)',
      data,
    });
    ref
      .afterClosed()
      .subscribe((result: OccurrenceReviewDialogResult | undefined) => {
        if (!result) return;
        this.api.updateOwnedOccurrence(occurrence.id, result.input).subscribe({
          next: () => {
            this.notify(this.settings.t('schedule.reviewed'));
            this.load();
          },
          error: () => this.notify(this.settings.t('schedule.actionFailed')),
        });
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

  // -- Calendar navigation & day panel (issue #33) ----------------------------

  protected readonly viewModes = VIEW_MODES;

  protected setViewMode(mode: ViewMode): void {
    this.viewMode.set(mode);
    // The day panel belongs to the calendar view.
    this.selectedDay.set(null);
  }

  protected prevMonth(): void {
    this.calendarAnchor.update((anchor) => shiftMonth(anchor, -1));
  }

  protected nextMonth(): void {
    this.calendarAnchor.update((anchor) => shiftMonth(anchor, 1));
  }

  protected goToday(): void {
    this.calendarAnchor.set(currentAnchor(todayIso()));
  }

  protected dayEntries(iso: string): OwnedOccurrence[] {
    return this.dayGroups().get(iso) ?? [];
  }

  /** A day cell's chip collapse: at most `MAX_DAY_CHIPS` chips plus
   *  the «+N others» badge — the day panel lists every entry. */
  protected daySummary(iso: string): { visible: OwnedOccurrence[]; overflow: number } {
    return dayOverflow(this.dayEntries(iso));
  }

  protected dayCellLabel(iso: string): string {
    return this.settings.t('schedule.calendar.cellLabel', {
      n: this.dayEntries(iso).length.toString(),
    });
  }

  protected dayOverflowLabel(iso: string): string {
    return this.settings.t('schedule.calendar.overflow', {
      n: this.dayOverflowCount(iso).toString(),
    });
  }

  protected dayOverflowCount(iso: string): number {
    return dayOverflow(this.dayEntries(iso)).overflow;
  }

  /** The estimated marker: the row still carries the rule's
   *  UNCONFIRMED estimate (issue #34) — the review's confirmation
   *  and the recording itself clear it; a recorded row is never
   *  estimated, a pending-but-reviewed one is not either. */
  protected isEstimated(occurrence: OwnedOccurrence): boolean {
    return occurrence.estimated;
  }

  protected openDay(iso: string): void {
    this.selectedDay.set(iso);
  }

  /** Close the panel and restore focus: the day cells are always in
   *  the DOM, so the refocus is synchronous (no retry chain). */
  protected closeDay(): void {
    const iso = this.selectedDay();
    this.selectedDay.set(null);
    if (iso !== null) {
      document
        .querySelector<HTMLButtonElement>(
          `[data-testid="calendar-day"][data-iso="${iso}"]`,
        )
        ?.focus();
    }
  }

  /** Roving-tabindex navigation: arrows step ±1/±7 days; a target
   *  outside the rendered grid keeps the focus (the grid clamps). */
  protected dayKeydown(event: KeyboardEvent, iso: string): void {
    const steps: Readonly<Record<string, number>> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    const delta = steps[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    document
      .querySelector<HTMLButtonElement>(
        `[data-testid="calendar-day"][data-iso="${adjacentIso(iso, delta)}"]`,
      )
      ?.focus();
  }

  /** «Nuovo pagamento o incasso»: the reused register dialog, seeded
   *  with the chosen day. The dialog POSTs itself and resolves; the
   *  reload refreshes list, calendar, forecast and reminders at once
   *  (the shared `load()` — the ADR-017 imperative-refresh family). */
  protected openDayTransaction(): void {
    const iso = this.selectedDay();
    if (iso === null) return;
    this.openTransactionDialog(null, iso);
  }

  /** «Modifica» on a recorded entry: the ledger window
   *  `{account, from: due, to: due}` finds the transaction (the #32
   *  ledger deep link's proven window), then the SAME dialog edits it. */
  protected editDayEntry(occurrence: OwnedOccurrence): void {
    if (occurrence.transaction_id === null) return;
    this.api
      .ownedTransactions({
        account: occurrence.account_id,
        from: occurrence.due_date,
        to: occurrence.due_date,
        limit: 50,
      })
      .subscribe({
        next: (page) => {
          const transaction = page.transactions.find(
            (candidate) => candidate.id === occurrence.transaction_id,
          );
          if (transaction === undefined) {
            this.notify(this.settings.t('schedule.actionFailed'));
            return;
          }
          this.openTransactionDialog(transaction, null);
        },
        error: () => this.notify(this.settings.t('schedule.actionFailed')),
      });
  }

  private openTransactionDialog(
    transaction: OwnedTransaction | null,
    prefillDate: string | null,
  ): void {
    const ref = this.dialog.open(TransactionDialogComponent, {
      width: 'min(480px, 92vw)',
      data: {
        transaction,
        accounts: this.accounts(),
        categories: this.categories(),
        payees: this.payees(),
        classifications: this.classifications(),
        classificationItems: this.classificationItems(),
        ...(prefillDate !== null ? { prefillDate } : {}),
      } satisfies TransactionDialogData,
    });
    ref
      .afterClosed()
      .subscribe((result: TransactionDialogResult | undefined) => {
        if (!result?.saved) return;
        this.notify(
          transaction === null
            ? this.settings.t('transactions.dialog.created')
            : this.settings.t('transactions.dialog.updated'),
        );
        this.load();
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