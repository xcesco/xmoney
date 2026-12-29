/**
 * The chart period keys (EPIC #3 / issue #9): the full window set
 * the issue pins — 1W, 1M, 3M, 6M, YTD, 1Y, 5Y and the maximum —
 * ending "today". Pure string/date maths — no clock inside the
 * functions, the caller passes `today` (the page's ISO default), so
 * the specs pin every edge (month ends, leaps, year starts)
 * deterministically. The maximum window carries `from: null`: the
 * request omits the parameter and the backend anchors the series at
 * the earliest date the ledger covers.
 */
export type PeriodKey = '1w' | '1m' | '3m' | '6m' | 'ytd' | '1y' | '5y' | 'max';

/** The canonical months behind the month-anniversary keys. */
const PERIOD_MONTHS: Readonly<
  Record<Exclude<PeriodKey, '1w' | 'ytd' | 'max'>, number>
> = {
  '1m': 1,
  '3m': 3,
  '6m': 6,
  '1y': 12,
  '5y': 60,
};

/** Shifts an ISO `YYYY-MM-DD` back `n` whole calendar months,
 * clamping the day to the target month's length (2026-03-31 − 1 month
 * = 2026-02-28; February of a leap year keeps 29). */
export function shiftMonths(iso: string, n: number): string {
  const [year, month, day] = iso.split('-').map((part) => Number(part));
  const total = year * 12 + (month - 1) - n;
  const targetYear = Math.floor(total / 12);
  const targetMonth = total % 12; // 0-based
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDay);
  const mm = String(targetMonth + 1).padStart(2, '0');
  const dd = String(clampedDay).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
}

/** Shifts an ISO `YYYY-MM-DD` back `n` whole days (UTC epoch maths —
 * the 1W window, crossing month and year boundaries). */
export function shiftDays(iso: string, n: number): string {
  const ms = Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** The `[from, to]` range of a period key ending at `today`
 * (inclusive on both ends; `to` is `today` verbatim). `from` is
 * `null` only for the maximum key — the caller omits the parameter
 * and the backend resolves the coverage start. */
export function periodRange(
  key: PeriodKey,
  today: string,
): { from: string | null; to: string } {
  switch (key) {
    case '1w':
      return { from: shiftDays(today, -7), to: today };
    case 'ytd':
      // January 1st of `today`'s year — on January 1st itself the
      // window is the single day, which is the honest YTD.
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case 'max':
      return { from: null, to: today };
    default:
      return { from: shiftMonths(today, PERIOD_MONTHS[key]), to: today };
  }
}