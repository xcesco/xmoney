/**
 * Cash-flow maths for the #23 views (ADR-045): the «Flusso di cassa
 * mensile» monthly grid, the «Incassi e spese» surplus state and the
 * annual reconciliation, and the scheduled-projection bucketing that
 * keeps the projection apart from the actuals. Pure by contract —
 * the caller passes `today` (the `statement.ts` precedent), so the
 * acceptance matrix (inactive months, incomplete periods, a year
 * boundary, the budget overrun and the missing budget) is pinned
 * deterministically.
 *
 * Sign convention: the Money convention the T02 fold produces
 * survives everywhere (income ≥ 0, expenses ≤ 0, net the raw sum) —
 * the charts negate the expenses series for display (the statement
 * comparison reads a positive magnitude; here the convention stays
 * the fold's own).
 */

import type { AnnualReport, ProjectionItem } from './models';
import { monthEnd, monthIndex, periodOfIndex } from './statement';

/** One month of the cash-flow grid: the fold's monthly figures plus
 * the two honest flags. `active: false` is a gap-filled month the
 * fold produced no row for (the acceptance's "show inactive
 * months"); `partial` is the current month or a window-clipped edge
 * (the acceptance's "label incomplete periods"). The two never
 * collide on the same figures: a gap-filled month with clipped edges
 * carries both flags honestly. */
export interface CashFlowGridRow {
  /** `YYYY-MM`. */
  readonly period: string;
  readonly income: number;
  /** ≤ 0 (the fold convention). */
  readonly expenses: number;
  readonly net: number;
  readonly operations: number;
  readonly active: boolean;
  readonly partial: boolean;
}

/** A month-grouped row of the T02 activity report — the grid's raw
 * material (structurally the `models.ts` `ReportActivityRow`). */
export interface CashFlowInputRow {
  readonly period: string | null;
  readonly income: number;
  readonly expenses: number;
  readonly net: number;
  readonly operations: number;
}

export interface CashFlowGridInput {
  readonly rows: readonly CashFlowInputRow[];
  /** The fold's RESOLVED window (the response carries it) — `null`
   * on an open fold renders the empty grid. */
  readonly from: string | null;
  readonly to: string | null;
  readonly today: string;
}

/** Builds the month grid between the window's months, gap-filling
 * every month the fold produced no row for. An empty/invalid window
 * (missing bounds or a reversed period) renders `[]` — the view
 * shows its empty state, never a bogus month. */
export function buildCashFlowGrid(input: CashFlowGridInput): CashFlowGridRow[] {
  const from = (input.from ?? '').trim();
  const to = (input.to ?? '').trim();
  if (!from || !to) return [];
  const fromPeriod = from.slice(0, 7);
  const toPeriod = to.slice(0, 7);
  const start = monthIndex(fromPeriod);
  const end = monthIndex(toPeriod);
  if (start > end) return [];

  const currentPeriod = input.today.slice(0, 7);
  const buckets = new Map<
    string,
    { income: number; expenses: number; net: number; operations: number }
  >();
  for (const row of input.rows) {
    // Undated rows are counted by the fold but never grouped (the
    // #19 rule) — they have no period to bucket.
    if (row.period === null) continue;
    const bucket = buckets.get(row.period) ?? {
      income: 0,
      expenses: 0,
      net: 0,
      operations: 0,
    };
    bucket.income += row.income;
    bucket.expenses += row.expenses;
    bucket.net += row.net;
    bucket.operations += row.operations;
    buckets.set(row.period, bucket);
  }

  const out: CashFlowGridRow[] = [];
  for (let index = start; index <= end; index += 1) {
    const period = periodOfIndex(index);
    const bucket = buckets.get(period);
    const clippedStart = period === fromPeriod && from.slice(8, 10) !== '01';
    const clippedEnd = period === toPeriod && to !== monthEnd(period);
    out.push({
      period,
      income: bucket?.income ?? 0,
      expenses: bucket?.expenses ?? 0,
      net: bucket?.net ?? 0,
      operations: bucket?.operations ?? 0,
      active: bucket !== undefined,
      // The current month is always partial (the window stops at
      // today — the statementWindow convention), even when today IS
      // the month's last day: an in-progress month never claims
      // completeness on its own.
      partial: period === currentPeriod || clippedStart || clippedEnd,
    });
  }
  return out;
}

/** The surplus state the «Incassi e spese» view badges: the fold's
 * raw net — positive is a surplus, negative a deficit, zero a
 * balance (Money's sign convention; no re-signing). */
export type SurplusState = 'surplus' | 'deficit' | 'balanced';

export function surplusState(net: number): SurplusState {
  return net > 0 ? 'surplus' : net < 0 ? 'deficit' : 'balanced';
}

/** The calendar year a window covers EXACTLY (the annual-parity
 * reconciliation's precondition), or `null` when the window is
 * open, partial or spans more than one year. The bounds must be the
 * literal `YYYY-01-01`/`YYYY-12-31` — a resolved coverage start is
 * not a calendar year. */
export function findFullYear(from: string | null, to: string | null): number | null {
  const f = (from ?? '').trim();
  const t = (to ?? '').trim();
  if (!f || !t) return null;
  const year = f.slice(0, 4);
  if (!/^\d{4}$/.test(year)) return null;
  if (f !== `${year}-01-01` || t !== `${year}-12-31`) return null;
  return Number(year);
}

export interface AnnualReconciliation {
  readonly year: number;
  /** `true` when all three deltas sit inside the tolerance. */
  readonly matches: boolean;
  readonly incomeDelta: number;
  readonly expensesDelta: number;
  readonly netDelta: number;
}

/** Reconciles the fold's window totals against the annual report of
 * a calendar year (the acceptance's "reconcile to T02 and the
 * existing annual report"): both sides share the #19 exclusions
 * (transfers, undated rows), so a matching scope produces deltas at
 * float-noise level — the tolerance (half a cent) absorbs them. */
export function reconcileAnnual(
  totals: { income: number; expenses: number; net: number },
  annual: AnnualReport,
  tolerance = 0.005,
): AnnualReconciliation {
  const incomeDelta = totals.income - annual.income;
  const expensesDelta = totals.expenses - annual.expenses;
  const netDelta = totals.net - annual.net;
  const within = (delta: number): boolean => Math.abs(delta) <= tolerance;
  return {
    year: annual.year,
    matches:
      within(incomeDelta) && within(expensesDelta) && within(netDelta),
    incomeDelta,
    expensesDelta,
    netDelta,
  };
}

/** One bucketed month of the scheduled projection. */
export interface ProjectedMonth {
  readonly period: string;
  readonly amount: number;
}

/** Buckets the projection's scheduled items by month (ascending).
 * The aggregate row (`due_date: null` — the rule-less total the
 * backend appends) is EXCLUDED: it would double the flows, and the
 * view shows the aggregate separately as the opening/closing pair.
 * `closing = opening + Σ items` is the projection's own invariant
 * (BIL-002), not recomputed here. */
export function projectMonthly(
  items: readonly ProjectionItem[],
): ProjectedMonth[] {
  const buckets = new Map<string, number>();
  for (const item of items) {
    if (item.due_date === null) continue;
    const period = item.due_date.slice(0, 7);
    buckets.set(period, (buckets.get(period) ?? 0) + item.amount);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([period, amount]) => ({ period, amount }));
}