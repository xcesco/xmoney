/**
 * Monthly statement maths (issue #24, ADR-041): the «Rendiconti
 * mensili» archive and the month-over-month comparison. Pure by
 * contract — the caller passes `today`/`currentMonth` (the
 * `period.ts`/`report-catalog.ts` precedent), so the acceptance
 * matrix (January vs December year boundary, leap February, a
 * partial current month, the first available month, negative
 * savings, zero baselines) is pinned deterministically.
 *
 * `StatementMonth` keeps the Money sign convention the T02 activity
 * fold produces (income ≥ 0, expenses ≤ 0, net the raw sum); only
 * the comparison flips the expenses sign — the issue defines
 * potential savings as income minus expenses, so the comparison
 * reads expenses as a positive magnitude (ADR-041).
 */

/** One archive month: the fold's figures plus the two honest flags —
 * `partial` (the window stops at today: the current month) and
 * `zeroActivity` (a covered month the fold produced no row for —
 * the acceptance's "distinguish unavailable history and zero
 * activity"; `partial`/`zeroActivity` never collide because a month
 * with no rows is filled here, and the current month carries its
 * own figures). */
export interface StatementMonth {
  /** `YYYY-MM`. */
  readonly period: string;
  readonly income: number;
  /** ≤ 0 (the fold convention — the view negates for display). */
  readonly expenses: number;
  readonly net: number;
  readonly operations: number;
  readonly partial: boolean;
  readonly zeroActivity: boolean;
}

/** A month-grouped row of the T02 activity report — the archive's
 * raw material (structurally the `models.ts` `ReportActivityRow`). */
export interface StatementActivityRow {
  readonly period: string | null;
  readonly income: number;
  readonly expenses: number;
  readonly net: number;
  readonly operations: number;
}

/** The `YYYY-MM` a `YYYY-MM-DD` day belongs to. */
export function statementMonthOf(today: string): string {
  return today.slice(0, 7);
}

/** The absolute month index (`year * 12 + month − 1`): adjacency and
 * the year boundary (January vs December) never parse strings. */
export function monthIndex(period: string): number {
  const [year, month] = period.split('-').map(Number);
  return year * 12 + month - 1;
}

export function periodOfIndex(index: number): string {
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${month.toString().padStart(2, '0')}`;
}

/** `period` shifted by `delta` months (negative = older). */
export function shiftPeriod(period: string, delta: number): string {
  return periodOfIndex(monthIndex(period) + delta);
}

export function daysInMonth(period: string): number {
  const index = monthIndex(period);
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  // Day 0 of the NEXT month is this month's last day — the leap-year
  // and century rules live in `Date`.
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function monthEnd(period: string): string {
  return `${period}-${daysInMonth(period).toString().padStart(2, '0')}`;
}

/** The inclusive window of a statement month: from the 1st to the
 * month's end — except the CURRENT month, capped at `today` (the
 * partial period the acceptance demands). A future month keeps its
 * full window (the giroconto rows date beyond today). */
export function statementWindow(
  period: string,
  today: string,
): { from: string; to: string } {
  const from = `${period}-01`;
  const full = monthEnd(period);
  if (period === statementMonthOf(today) && full > today) {
    return { from, to: today };
  }
  return { from, to: full };
}

/** Builds the reverse-chronological archive from the month-grouped
 * fold's rows. The fold orders chronologically and never emits two
 * rows for one period; the archive spans the coverage start (the
 * oldest dated row) through the newest of (the last dated row, the
 * current month) — future-dated rows (the 2027/2028 giroconto) are
 * part of the ledger, and the current month is always an archive
 * boundary (zero activity included, flagged). Months between the
 * boundaries the fold produced no row for are filled as zero
 * activity; undated rows (period null) are the fold's counter, not a
 * month, and never join the archive. */
export function buildStatementArchive(
  rows: readonly StatementActivityRow[],
  currentMonth: string,
): StatementMonth[] {
  const byPeriod = new Map<string, StatementMonth>();
  let oldest = Number.POSITIVE_INFINITY;
  let newestRow = Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    if (row.period === null) continue;
    const index = monthIndex(row.period);
    oldest = Math.min(oldest, index);
    newestRow = Math.max(newestRow, index);
    if (byPeriod.has(row.period)) continue; // defensive: first wins
    byPeriod.set(row.period, {
      period: row.period,
      income: row.income,
      expenses: row.expenses,
      net: row.net,
      operations: row.operations,
      partial: row.period === currentMonth,
      zeroActivity: false,
    });
  }
  if (byPeriod.size === 0) return [];
  const current = monthIndex(currentMonth);
  const newest = Math.max(newestRow, current);
  const archive: StatementMonth[] = [];
  for (let index = oldest; index <= newest; index += 1) {
    const period = periodOfIndex(index);
    archive.push(
      byPeriod.get(period) ?? {
        period,
        income: 0,
        expenses: 0,
        net: 0,
        operations: 0,
        partial: period === currentMonth,
        zeroActivity: true,
      },
    );
  }
  // The acceptance's "reverse chronological list across years".
  return archive.reverse();
}

/** The percentage change of `current` over `baseline` — the
 * acceptance's "avoid misleading percentages for zero or negative
 * baselines": a percentage of a non-positive baseline is undefined
 * (`null`); the absolute change stays meaningful. */
export function pctChange(current: number, baseline: number): number | null {
  if (baseline <= 0) return null;
  return ((current - baseline) / baseline) * 100;
}

/** One metric's month-over-month delta. `prev` is `null` on the
 * first available month (the acceptance's "unavailable history" —
 * distinct from a zero-activity month): the current value still
 * shows, both deltas stay `null`. */
export interface StatementDelta {
  readonly prev: number | null;
  readonly curr: number;
  readonly abs: number | null;
  readonly pct: number | null;
}

/** The comparison section's three metrics: Reddito totale, Spese
 * totali (positive magnitude — ADR-041) and Risparmi potenziali (the
 * fold's raw net: income + expenses, where expenses is already ≤ 0 —
 * a negative baseline yields no percentage). */
export interface StatementComparison {
  readonly income: StatementDelta;
  readonly expenses: StatementDelta;
  readonly savings: StatementDelta;
}

function metric(
  prev: StatementMonth | null,
  curr: StatementMonth,
  pick: (month: StatementMonth) => number,
): StatementDelta {
  const prevValue = prev === null ? null : pick(prev);
  const currValue = pick(curr);
  return {
    prev: prevValue,
    curr: currValue,
    abs: prevValue === null ? null : currValue - prevValue,
    pct: prevValue === null ? null : pctChange(currValue, prevValue),
  };
}

/** The month-over-month comparison of the selected month against the
 * previous one (`null` = the archive's oldest month: unavailable
 * history). */
export function statementComparison(
  prev: StatementMonth | null,
  curr: StatementMonth,
): StatementComparison {
  return {
    income: metric(prev, curr, (month) => month.income),
    // Expenses flip to a positive magnitude: the fold keeps them ≤ 0,
    // the report reads «speso X» (ADR-041).
    expenses: metric(prev, curr, (month) => -month.expenses),
    // Savings = income − expenses = the fold's raw net.
    savings: metric(prev, curr, (month) => month.net),
  };
}