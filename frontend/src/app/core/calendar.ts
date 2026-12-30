import { Language } from './i18n';
import { OwnedOccurrence } from './models';

// ---------------------------------------------------------------------------
// Issue #33 (calendar view): the pure month-grid module of the /schedule
// page. The calendar and the agenda list share the SAME occurrence rows
// (one load(), the same account filter, the same actions) — this module
// only decides the geometry: which weeks a month occupies in a given
// locale, where today and the selection land, and how a crowded day
// collapses its chips without losing entries.
//
// Locale rule (the acceptance's «Monday first for Italian»): `it` is
// Monday-first (weekStart 1); `en` is Sunday-first (weekStart 0) — the
// repo's en-GB formatting precedent would be Monday-first too and kill
// the contrast, so the calendar uses its own CAL_LOCALES with en-US.
// ---------------------------------------------------------------------------

/** A month under navigation: `month` is 1-based (1 = January). */
export interface MonthAnchor {
  year: number;
  month: number;
}

/** The two view modes of the due-dates section. */
export type ViewMode = 'list' | 'calendar';

export const VIEW_MODES: readonly ViewMode[] = ['list', 'calendar'];

export function isViewMode(value: unknown): value is ViewMode {
  return value === 'list' || value === 'calendar';
}

/** Chips shown inside a day cell before the «+N others» badge. */
export const MAX_DAY_CHIPS = 3;

const CAL_LOCALES: Readonly<Record<Language, string>> = {
  it: 'it-IT',
  en: 'en-US',
};

/** The weekday column count is always 7; only the start differs. */
export function weekStartFor(lang: Language): number {
  return lang === 'it' ? 1 : 0;
}

/** Leap-safe day count of a month (month is 1-based). */
export function daysInMonth(year: number, month: number): number {
  // Date.UTC(year, month, 0) is the LAST day of month `month`.
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function currentAnchor(todayIso: string): MonthAnchor {
  const [year, month] = todayIso.slice(0, 7).split('-').map(Number);
  return { year, month };
}

export function shiftMonth(anchor: MonthAnchor, delta: number): MonthAnchor {
  const zero = anchor.year * 12 + (anchor.month - 1) + delta;
  return {
    year: Math.floor(zero / 12),
    month: ((zero % 12) + 12) % 12 + 1,
  };
}

/** Localised short weekday labels, ordered from `weekStartFor(lang)`. */
export function weekdayLabels(lang: Language): string[] {
  // Deterministic UTC anchors: 2024-01-01 is a Monday, 2023-12-31 a
  // Sunday — seven consecutive days from the locale's week start.
  const epoch = weekStartFor(lang) === 0
    ? Date.UTC(2023, 11, 31)
    : Date.UTC(2024, 0, 1);
  const fmt = new Intl.DateTimeFormat(CAL_LOCALES[lang], {
    weekday: 'short',
    timeZone: 'UTC',
  });
  const labels: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    labels.push(fmt.format(new Date(epoch + i * 86400000)));
  }
  return labels;
}

/** Localised «December 2026»-style month title (capitalised). */
export function monthLabel(anchor: MonthAnchor, lang: Language): string {
  const fmt = new Intl.DateTimeFormat(CAL_LOCALES[lang], {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const raw = fmt.format(new Date(Date.UTC(anchor.year, anchor.month - 1, 1)));
  return raw.charAt(0).toLocaleUpperCase(lang === 'it' ? 'it-IT' : 'en-US') +
    raw.slice(1);
}

/** Localised long date for the day panel's title. */
export function formatDayTitle(iso: string, lang: Language): string {
  const [year, month, day] = iso.split('-').map(Number);
  const fmt = new Intl.DateTimeFormat(CAL_LOCALES[lang], {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return fmt.format(new Date(Date.UTC(year, month - 1, day)));
}

/** One day cell of the rendered grid (includes the leading/trailing
 *  days of the adjacent months so the grid is always whole weeks). */
export interface CalendarCell {
  /** The cell's ISO date — the stable key of every probe below. */
  iso: string;
  /** Day-of-month (1–31) — meaningful only inside the month. */
  day: number;
  inMonth: boolean;
  isToday: boolean;
}

/** The whole visible range of a month: `weeks * 7` cells, weeks being
 *  4–6 depending on the anchor's weekday alignment and length. */
export function monthGrid(
  anchor: MonthAnchor,
  lang: Language,
  todayIso: string,
): CalendarCell[] {
  const weekStart = weekStartFor(lang);
  const first = new Date(Date.UTC(anchor.year, anchor.month - 1, 1));
  const lead = (first.getUTCDay() - weekStart + 7) % 7;
  const total = lead + daysInMonth(anchor.year, anchor.month);
  const weeks = Math.ceil(total / 7);
  const cells: CalendarCell[] = [];
  for (let i = 0; i < weeks * 7; i += 1) {
    const date = new Date(
      Date.UTC(anchor.year, anchor.month - 1, 1 - lead + i),
    );
    const y = date.getUTCFullYear();
    const m = date.getUTCMonth() + 1;
    const d = date.getUTCDate();
    const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push({
      iso,
      day: d,
      inMonth: y === anchor.year && m === anchor.month,
      isToday: iso === todayIso,
    });
  }
  return cells;
}

/** The ISO date the roving tabindex lands on: today when the grid
 *  shows it, otherwise the first day of the month. */
export function rovingIso(cells: CalendarCell[]): string {
  const today = cells.find((cell) => cell.isToday);
  if (today) {
    return today.iso;
  }
  const firstMonth = cells.find((cell) => cell.inMonth);
  return firstMonth ? firstMonth.iso : '';
}

/** Occurrences bucketed by due date; ids ascending so a day's
 *  entries are stable (and «all distinct entries» reproducible). */
export function groupByDay(
  occurrences: readonly OwnedOccurrence[],
): Map<string, OwnedOccurrence[]> {
  const byDay = new Map<string, OwnedOccurrence[]>();
  for (const occurrence of occurrences) {
    const bucket = byDay.get(occurrence.due_date);
    if (bucket) {
      bucket.push(occurrence);
    } else {
      byDay.set(occurrence.due_date, [occurrence]);
    }
  }
  for (const bucket of byDay.values()) {
    bucket.sort((a, b) => a.id - b.id);
  }
  return byDay;
}

/** A day's chip collapse: at most `MAX_DAY_CHIPS` visible entries plus
 *  the overflow count — the day panel always lists every entry. */
export function dayOverflow(
  entries: readonly OwnedOccurrence[],
): { visible: OwnedOccurrence[]; overflow: number } {
  const visible = entries.slice(0, MAX_DAY_CHIPS);
  return { visible, overflow: Math.max(0, entries.length - visible.length) };
}

/** ISO date ±n days — the keyboard-navigation step (n = ±1 / ±7). */
export function adjacentIso(iso: string, deltaDays: number): string {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}