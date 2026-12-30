import { OwnedOccurrence } from './models';
import { TranslationKey } from './i18n';
import { localTodayIso } from './reminders';

// ---------------------------------------------------------------------------
// Issue #32 (Agenda, Schedule epic): the pure grouping module of the
// /schedule page's chronological agenda. Same pending-item and status
// rules as #15 (pending ∧ ¬paused, the `(recurrence_id, due_date)`
// dedup key, the local-date boundary via `localTodayIso`) plus the
// two settled-status groups (recorded/skipped) and a selectable
// horizon. Group order: overdue FIRST (unbounded — older unpaid
// items always show), then today, upcoming (bounded by the
// horizon), recorded and skipped (both bounded by the horizon).
// ---------------------------------------------------------------------------

export type AgendaGroupKey =
  | 'overdue'
  | 'today'
  | 'upcoming'
  | 'recorded'
  | 'skipped';

/** The group heading i18n keys (the typed-union route: a template
 *  concatenation would be the TS2345 trap again). */
export const AGENDA_GROUP_LABELS: Record<AgendaGroupKey, TranslationKey> = {
  overdue: 'schedule.agenda.group.overdue',
  today: 'schedule.agenda.group.today',
  upcoming: 'schedule.agenda.group.upcoming',
  recorded: 'schedule.agenda.group.recorded',
  skipped: 'schedule.agenda.group.skipped',
};

/** The fixed group order (the template renders them in this order). */
export const AGENDA_GROUP_ORDER: readonly AgendaGroupKey[] = [
  'overdue',
  'today',
  'upcoming',
  'recorded',
  'skipped',
];

// --- Horizon -----------------------------------------------------------------

/** The selectable horizon of the agenda. `'1m'` is the acceptance's
 *  «entro 1 mese»; `'all'` drops the upcoming bound entirely. */
export type HorizonKey = '1m' | '3m' | '6m' | 'all';

export const HORIZON_KEYS: readonly HorizonKey[] = ['1m', '3m', '6m', 'all'];

export function isHorizonKey(value: unknown): value is HorizonKey {
  return (
    typeof value === 'string' &&
    (HORIZON_KEYS as readonly string[]).includes(value)
  );
}

/** The horizon i18n keys (labels: «entro 1 mese», «entro 3 mesi», …). */
export const HORIZON_LABELS: Record<HorizonKey, TranslationKey> = {
  '1m': 'schedule.agenda.horizon.1m',
  '3m': 'schedule.agenda.horizon.3m',
  '6m': 'schedule.agenda.horizon.6m',
  all: 'schedule.agenda.horizon.all',
};

const HORIZON_MONTHS: Record<Exclude<HorizonKey, 'all'>, number> = {
  '1m': 1,
  '3m': 3,
  '6m': 6,
};

/**
 * The last day the horizon covers, or `null` for `'all'`.
 * The month arithmetic CLAMPS to the target month's last day:
 * 2026-01-31 + 1 month is 2026-02-28 (29 in a leap year), never
 * March 3 — the acceptance's month-end boundary.
 */
export function horizonEnd(today: string, horizon: HorizonKey): string | null {
  if (horizon === 'all') return null;
  const [year, month, day] = today.split('-').map(Number);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day)
  ) {
    return null;
  }
  const shifted = new Date(Date.UTC(year, month - 1 + HORIZON_MONTHS[horizon], 1));
  // The UTC day 0 of the next month IS the target month's last day.
  const lastDay = new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const clamped = Math.min(day, lastDay);
  const yy = String(shifted.getUTCFullYear()).padStart(4, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(clamped).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

// --- Grouping ----------------------------------------------------------------

export interface AgendaGroup {
  key: AgendaGroupKey;
  labelKey: TranslationKey;
  /** Due-date ascending within the group (id tie-breaker — #15's
   *  comparator contract); distinct occurrences on the same day
   *  stay distinct (the dedup key is per recurrence). */
  items: readonly OwnedOccurrence[];
}

export interface AgendaOptions {
  /** Local-calendar ISO date (defaults to `localTodayIso()` — the
   *  #15 boundary; the page's UTC `todayIso` stays the badge's). */
  today?: string;
  horizon?: HorizonKey;
}

function byDueDate(a: OwnedOccurrence, b: OwnedOccurrence): number {
  if (a.due_date !== b.due_date) return a.due_date < b.due_date ? -1 : 1;
  return a.id - b.id;
}

/**
 * Groups the occurrences into the five agenda groups.
 *
 * - The PENDING groups reuse #15's rules verbatim: `status ===
 *   'pending'` ∧ `¬paused`, the `(recurrence_id, due_date)` dedup
 *   (a recurring payment never nags twice for one date) and the
 *   local-date boundary.
 * - The settled groups (`recorded`/`skipped`) carry the same
 *   `¬paused` filter — the endpoint already drops paused rules
 *   (`WHERE r.paused = 0`), the module mirrors it defensively so a
 *   hand-built fixture cannot resurrect them.
 * - The horizon bounds `upcoming`, `recorded` and `skipped`
 *   (`due_date <= horizonEnd`); `overdue` is UNBOUNDED — older
 *   unpaid items show even when they predate the horizon window
 *   (the acceptance's «old arrears» clause). `'all'` bounds
 *   nothing.
 * - Empty groups drop (the page renders its no-items state when
 *   every group is empty).
 */
export function buildAgenda(
  occurrences: readonly OwnedOccurrence[],
  options: AgendaOptions = {},
): AgendaGroup[] {
  const today = options.today ?? localTodayIso();
  const horizon = options.horizon ?? '1m';
  const end = horizonEnd(today, horizon);

  const seen = new Set<string>();
  const kept = occurrences.filter((occurrence) => {
    if (occurrence.paused) return false;
    if (occurrence.status === 'pending') {
      const key = `${occurrence.recurrence_id}:${occurrence.due_date}`;
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  });

  const inHorizon = (occurrence: OwnedOccurrence): boolean =>
    end === null || occurrence.due_date <= end;

  const buckets: Array<{ key: AgendaGroupKey; items: OwnedOccurrence[] }> = [
    {
      key: 'overdue',
      items: kept.filter(
        (o) => o.status === 'pending' && o.due_date < today,
      ),
    },
    {
      key: 'today',
      items: kept.filter((o) => o.status === 'pending' && o.due_date === today),
    },
    {
      key: 'upcoming',
      items: kept.filter(
        (o) => o.status === 'pending' && o.due_date > today && inHorizon(o),
      ),
    },
    {
      key: 'recorded',
      items: kept.filter((o) => o.status === 'recorded' && inHorizon(o)),
    },
    {
      key: 'skipped',
      items: kept.filter((o) => o.status === 'skipped' && inHorizon(o)),
    },
  ];

  return buckets
    .filter((bucket) => bucket.items.length > 0)
    .map(({ key, items }) => ({
      key,
      labelKey: AGENDA_GROUP_LABELS[key],
      items: [...items].sort(byDueDate),
    }));
}