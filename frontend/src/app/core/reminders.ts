import { OwnedOccurrence } from './models';
import { TranslationKey } from './i18n';

// ---------------------------------------------------------------------------
// Issue #15 (Promemoria, Home T03): the pure grouping module of the
// dashboard reminders card. Input = the scheduler's own occurrences
// (`GET /owned/occurrences`, same statuses the schedule page renders);
// output = up to three groups — overdue FIRST, then today, then
// upcoming — each ordered by due date. Settled/cancelled occurrences
// (`recorded`/`skipped`) and paused rules never appear.
// ---------------------------------------------------------------------------

export type ReminderGroupKey = 'overdue' | 'today' | 'upcoming';

/** The group heading i18n keys (the typed-union route: a template
 *  concatenation would be the TS2345 trap again). */
export const REMINDER_GROUP_LABELS: Record<ReminderGroupKey, TranslationKey> = {
  overdue: 'overview.reminders.overdue',
  today: 'overview.reminders.today',
  upcoming: 'overview.reminders.upcoming',
};

export interface ReminderGroup {
  key: ReminderGroupKey;
  labelKey: TranslationKey;
  /** Due-date ascending within the group (id tie-breaker). */
  items: readonly OwnedOccurrence[];
  /** Items beyond the preview cap (the card renders a «more» note). */
  hidden: number;
}

/** How many rows of each group the dashboard card previews. */
export const REMINDER_PREVIEW_LIMIT = 3;

/**
 * Today as a LOCAL-calendar ISO date. The schedule page's `todayIso`
 * slices `toISOString()` (UTC); the reminders card deliberately does
 * not — the acceptance asks for the local date boundary to be tested,
 * and a due date is a local calendar day in Money's world. Documented
 * in ADR-048.
 */
export function localTodayIso(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function byDueDate(a: OwnedOccurrence, b: OwnedOccurrence): number {
  if (a.due_date !== b.due_date) return a.due_date < b.due_date ? -1 : 1;
  return a.id - b.id;
}

/**
 * Groups the pending, non-paused occurrences into the three reminder
 * groups. Empty groups drop (the card renders its no-reminders state
 * when nothing is left). Duplicate `(recurrence_id, due_date)` pairs
 * collapse — the materialised grid should never produce them, but a
 * recurring payment must never nag twice for the same date.
 */
export function buildReminders(
  occurrences: readonly OwnedOccurrence[],
  today: string = localTodayIso(),
): ReminderGroup[] {
  const seen = new Set<string>();
  const pending = occurrences.filter((occurrence) => {
    if (occurrence.status !== 'pending' || occurrence.paused) return false;
    const key = `${occurrence.recurrence_id}:${occurrence.due_date}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const groups: Array<{ key: ReminderGroupKey; items: OwnedOccurrence[] }> = [
    { key: 'overdue', items: pending.filter((o) => o.due_date < today) },
    { key: 'today', items: pending.filter((o) => o.due_date === today) },
    { key: 'upcoming', items: pending.filter((o) => o.due_date > today) },
  ];

  return groups
    .filter((group) => group.items.length > 0)
    .map(({ key, items }) => {
      const sorted = [...items].sort(byDueDate);
      return {
        key,
        labelKey: REMINDER_GROUP_LABELS[key],
        items: sorted,
        hidden: Math.max(0, sorted.length - REMINDER_PREVIEW_LIMIT),
      };
    });
}