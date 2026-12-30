/**
 * Monthly spending breakdown maths (issue #25, T08 / ADR-042): the
 * «Spese mensili a confronto» slices, the «Altre» grouping, the
 * refund bucket, the stable category colour map, the per-category
 * comparison rows and the deterministic observations. Pure by
 * contract — the caller passes the T02 activity folds (the component
 * fires the two window-scoped `groupBy: 'category'` requests), so
 * the acceptance matrix (changed rankings, an empty month, different
 * category sets, new/discontinued spending without dividing by zero)
 * is pinned deterministically.
 *
 * The fold's contract: every row carries `expenses <= 0` (Money's
 * sign convention — T02) and the report's top-level `expenses` is the
 * sum of the rows'. The slice magnitudes therefore reconcile with
 * `|expenses|` EXACTLY (the acceptance's "reconcile the breakdown
 * with the expense totals"). A row with `expenses === 0` and a
 * positive net is a refund/positive balance: the pie cannot represent
 * it, so it moves to its own bucket.
 */

import { pctChange, type StatementComparison, type StatementDelta } from './statement';

/** One category row of the windowed T02 fold (structurally a
 * `models.ts` `ReportActivityRow` — the module stays import-free). */
export interface BreakdownFoldRow {
  readonly category_id: number | null;
  readonly category_name: string | null;
  readonly income: number;
  readonly expenses: number;
  readonly net: number;
}

/** The windowed fold the breakdown consumes (structurally a
 * `models.ts` `ReportActivity`). */
export interface BreakdownFold {
  readonly rows: readonly BreakdownFoldRow[];
  /** The report's top-level expenses (≤ 0) — the reconciliation
   * anchor (the acceptance's clause). */
  readonly expenses: number;
}

/** One pie slice: a category's spending magnitude for the month.
 * `categoryId === null` is the uncategorised bucket (a slice like
 * any other — it reconciles too). `share` is the fraction of the
 * month's expenses (0 when the total is 0 — the guard). */
export interface BreakdownSlice {
  readonly categoryId: number | null;
  readonly name: string | null;
  /** −expenses ≥ 0 (the fold convention). */
  readonly magnitude: number;
  readonly share: number;
}

/** A refund/positive balance: no expense leg, positive net. The pie
 * cannot represent it — the section lists it separately. */
export interface BreakdownRefund {
  readonly categoryId: number | null;
  readonly name: string | null;
  /** > 0 (the positive net). */
  readonly net: number;
}

/** One month's breakdown. `slices`/`others` are magnitude-descending
 * (ties: name, then category id — deterministic); `refunds` is
 * net-descending. `slicesTotal` is Σ kept + Σ other magnitudes and
 * equals `expensesTotal` under the fold convention. */
export interface BreakdownMonth {
  readonly period: string;
  readonly slices: readonly BreakdownSlice[];
  /** The «Altre» aggregate's members (inspectable). */
  readonly others: readonly BreakdownSlice[];
  readonly otherMagnitude: number;
  readonly otherShare: number;
  readonly refunds: readonly BreakdownRefund[];
  /** |report.expenses| ≥ 0 — the reconciliation anchor. */
  readonly expensesTotal: number;
  readonly slicesTotal: number;
}

/** The «Altre» cap: the smallest categories group while their
 * cumulative magnitude stays within 10% of the month's expenses. */
export const OTHER_SHARE_CAP = 0.1;

/** A chart hue slot (the validated pair of ADR-032/040 — the same
 * four tokens the account-history chart cycles). */
export type PieColor = 'chart-1' | 'chart-2' | 'chart-3' | 'chart-4';

/** The fixed hue order (the CHART_COLOR_CYCLE precedent — identity
 * never rests on the hue alone: the legend, the amounts, the shares
 * and the comparison table all name the category). */
export const PIE_COLOR_CYCLE: readonly PieColor[] = [
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
];

/** Name-ascending tie-breaker: the null name (the uncategorised
 * bucket) sorts LAST, case-insensitively otherwise. */
function cmpNameAsc(a: string | null, b: string | null): number {
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  return al < bl ? -1 : al > bl ? 1 : 0;
}

/** Deterministic slice ordering: magnitude descending, ties by name
 * ascending (null last), then by category id (null last). */
function cmpSliceDesc(a: BreakdownSlice, b: BreakdownSlice): number {
  if (a.magnitude !== b.magnitude) return b.magnitude - a.magnitude;
  const byName = cmpNameAsc(a.name, b.name);
  if (byName !== 0) return byName;
  const ai = a.categoryId ?? Number.POSITIVE_INFINITY;
  const bi = b.categoryId ?? Number.POSITIVE_INFINITY;
  return ai - bi;
}

/** The «Altre» rule (the acceptance's clause): walk the slices
 * smallest-first while the cumulative magnitude stays within
 * `OTHER_SHARE_CAP × expensesTotal`; a taken set of fewer than two
 * members promotes back (a lone "other" carries no information).
 * `sorted` is magnitude-descending (cmpSliceDesc); `others` comes
 * back magnitude-descending too (display order). */
export function groupAltre(
  sorted: readonly BreakdownSlice[],
  expensesTotal: number,
): { kept: BreakdownSlice[]; others: BreakdownSlice[] } {
  if (expensesTotal <= 0 || sorted.length < 2) {
    return { kept: [...sorted], others: [] };
  }
  const budget = OTHER_SHARE_CAP * expensesTotal;
  // The ascending walk: once `cum + magnitude` exceeds the budget,
  // every remaining slice is larger — the break is correct.
  const ascending = [...sorted].reverse();
  const taken: BreakdownSlice[] = [];
  let cum = 0;
  for (const slice of ascending) {
    if (cum + slice.magnitude > budget) break;
    cum += slice.magnitude;
    taken.push(slice);
  }
  if (taken.length < 2) return { kept: [...sorted], others: [] };
  const takenSet = new Set(taken);
  return {
    kept: sorted.filter((slice) => !takenSet.has(slice)),
    others: [...taken].reverse(),
  };
}

/** Builds one month's breakdown from its windowed fold. */
export function buildBreakdown(period: string, fold: BreakdownFold): BreakdownMonth {
  const expensesTotal = Math.abs(fold.expenses);
  const slices: BreakdownSlice[] = [];
  const refunds: BreakdownRefund[] = [];
  for (const row of fold.rows) {
    if (row.expenses < 0) {
      slices.push({
        categoryId: row.category_id,
        name: row.category_name,
        magnitude: -row.expenses,
        share: expensesTotal > 0 ? -row.expenses / expensesTotal : 0,
      });
    } else if (row.expenses === 0 && row.net > 0) {
      // The refund bucket: no expense leg, positive net.
      refunds.push({ categoryId: row.category_id, name: row.category_name, net: row.net });
    }
  }
  const sorted = [...slices].sort(cmpSliceDesc);
  const { kept, others } = groupAltre(sorted, expensesTotal);
  refunds.sort((a, b) => b.net - a.net);
  const otherMagnitude = others.reduce((sum, slice) => sum + slice.magnitude, 0);
  const slicesTotal =
    kept.reduce((sum, slice) => sum + slice.magnitude, 0) + otherMagnitude;
  return {
    period,
    slices: kept,
    others,
    otherMagnitude,
    otherShare: expensesTotal > 0 ? otherMagnitude / expensesTotal : 0,
    refunds,
    expensesTotal,
    slicesTotal,
  };
}

/** The stable colour map (the acceptance's "keep category colors
 * stable between months"): ONE map over the UNION of both months'
 * slices, keyed by category id (the uncategorised bucket's null key
 * included). Order: names ascending case-insensitively (ties by id
 * ascending), the null bucket LAST — then the fixed cycle. The same
 * map feeds both charts, so a category keeps its hue across months
 * and across the pair; the #21 deviation applies (identity never
 * rests on the hue alone). */
export function buildStableColorMap(
  slices: readonly BreakdownSlice[],
): ReadonlyMap<number | null, PieColor> {
  const byId = new Map<number | null, { name: string; id: number | null }>();
  for (const slice of slices) {
    if (!byId.has(slice.categoryId)) {
      byId.set(slice.categoryId, { name: slice.name ?? '', id: slice.categoryId });
    }
  }
  const entries = [...byId.values()].sort((a, b) => {
    if (a.id === null) return b.id === null ? 0 : 1;
    if (b.id === null) return -1;
    const an = a.name.toLowerCase();
    const bn = b.name.toLowerCase();
    if (an !== bn) return an < bn ? -1 : 1;
    return (a.id ?? 0) - (b.id ?? 0);
  });
  const map = new Map<number | null, PieColor>();
  entries.forEach((entry, index) => {
    map.set(entry.id, PIE_COLOR_CYCLE[index % PIE_COLOR_CYCLE.length]);
  });
  return map;
}

/** One row of the accessible per-category comparison table: the
 * category's spending magnitude in both months (0 = absent that
 * month — an honest zero, distinct from the unavailable history),
 * the guarded change and percentage. `prev === null` marks the
 * archive's oldest month (the whole column reads "no history"). */
export interface CategoryComparisonRow {
  readonly categoryId: number | null;
  readonly name: string | null;
  readonly prev: number | null;
  readonly curr: number;
  readonly abs: number | null;
  readonly pct: number | null;
}

/** The per-category comparison rows: the union of both months'
 * categories (kept + «Altre» members — the table is the accessible
 * twin, so every category gets its own row), sorted by current
 * magnitude descending, then previous magnitude, then name, then id.
 * The percentage guard is `pctChange`'s (a zero/negative baseline
 * yields `null` — "without dividing by zero"). */
export function buildCategoryComparison(
  prev: BreakdownMonth | null,
  curr: BreakdownMonth,
): CategoryComparisonRow[] {
  const merged = new Map<
    number | null,
    { name: string | null; prevMag: number; currMag: number }
  >();
  const put = (
    categoryId: number | null,
    name: string | null,
    magnitude: number,
    side: 'prev' | 'curr',
  ): void => {
    const existing = merged.get(categoryId);
    if (existing === undefined) {
      merged.set(categoryId, {
        name,
        prevMag: side === 'prev' ? magnitude : 0,
        currMag: side === 'curr' ? magnitude : 0,
      });
      return;
    }
    if (side === 'prev') existing.prevMag = magnitude;
    else existing.currMag = magnitude;
    // The current month's name wins (the newer fold).
    if (side === 'curr') existing.name = name;
  };
  for (const slice of curr.slices) put(slice.categoryId, slice.name, slice.magnitude, 'curr');
  for (const slice of curr.others) put(slice.categoryId, slice.name, slice.magnitude, 'curr');
  if (prev !== null) {
    for (const slice of prev.slices) put(slice.categoryId, slice.name, slice.magnitude, 'prev');
    for (const slice of prev.others) put(slice.categoryId, slice.name, slice.magnitude, 'prev');
  }
  const rows: CategoryComparisonRow[] = [];
  for (const [categoryId, entry] of merged) {
    rows.push({
      categoryId,
      name: entry.name,
      prev: prev === null ? null : entry.prevMag,
      curr: entry.currMag,
      abs: prev === null ? null : entry.currMag - entry.prevMag,
      pct: prev === null ? null : pctChange(entry.currMag, entry.prevMag),
    });
  }
  rows.sort((a, b) => {
    if (a.curr !== b.curr) return b.curr - a.curr;
    const ap = a.prev ?? -1;
    const bp = b.prev ?? -1;
    if (ap !== bp) return bp - ap;
    const byName = cmpNameAsc(a.name, b.name);
    if (byName !== 0) return byName;
    return (a.categoryId ?? 0) - (b.categoryId ?? 0);
  });
  return rows;
}

/** A deterministic observation. The ids map to i18n keys in the
 * page (the module stays i18n-free); `categoryId`/`name` carry the
 * spending observations' target (the click opens the detail view for
 * the exact month and category). */
export type ObservationId =
  | 'no-history'
  | 'no-spending'
  | 'income-up'
  | 'income-down'
  | 'income-flat'
  | 'savings-up'
  | 'savings-down'
  | 'savings-flat'
  | 'category-changed'
  | 'category-new'
  | 'category-discontinued';

export interface BreakdownObservation {
  readonly id: ObservationId;
  readonly categoryId: number | null;
  readonly name: string | null;
  /** The signed absolute change (metric rows) or the magnitude
   * (category rows). */
  readonly amount: number | null;
  readonly from: number | null;
  readonly to: number | null;
  readonly pct: number | null;
}

function metricObservation(
  up: ObservationId,
  down: ObservationId,
  flat: ObservationId,
  delta: StatementDelta,
): BreakdownObservation {
  const id =
    delta.abs === null ? flat : delta.abs > 0 ? up : delta.abs < 0 ? down : flat;
  return {
    id,
    categoryId: null,
    name: null,
    amount: delta.abs,
    from: delta.prev,
    to: delta.curr,
    pct: delta.pct,
  };
}

/** The localized observations' material (the page formats the
 * amounts/percentages). Deterministic order: the archive's oldest
 * month yields the single no-history note; otherwise income,
 * savings, then the spending categories — changed ones by |Δ|
 * descending (ties by name), new ones by magnitude descending,
 * discontinued ones by their previous magnitude descending. An empty
 * current month yields the no-spending note instead of a
 * discontinued list. The percentages guard on a non-positive
 * baseline (`pctChange`): a new category has none, a discontinued
 * one is −100% (a valid baseline). */
export function buildObservations(
  prevStatement: { period: string } | null,
  comparison: StatementComparison,
  prev: BreakdownMonth | null,
  curr: BreakdownMonth,
): BreakdownObservation[] {
  if (prevStatement === null) {
    return [
      { id: 'no-history', categoryId: null, name: null, amount: null, from: null, to: null, pct: null },
    ];
  }
  const out: BreakdownObservation[] = [
    metricObservation('income-up', 'income-down', 'income-flat', comparison.income),
    metricObservation('savings-up', 'savings-down', 'savings-flat', comparison.savings),
  ];
  const currEmpty = curr.slices.length === 0 && curr.others.length === 0;
  if (currEmpty) {
    out.push({
      id: 'no-spending',
      categoryId: null,
      name: null,
      amount: null,
      from: null,
      to: null,
      pct: null,
    });
    return out;
  }
  const prevSlices = new Map<number | null, BreakdownSlice>();
  if (prev !== null) {
    for (const slice of [...prev.slices, ...prev.others]) {
      prevSlices.set(slice.categoryId, slice);
    }
  }
  const currSlices = new Map<number | null, BreakdownSlice>();
  for (const slice of [...curr.slices, ...curr.others]) {
    currSlices.set(slice.categoryId, slice);
  }
  const changed: BreakdownObservation[] = [];
  const fresh: BreakdownObservation[] = [];
  const gone: BreakdownObservation[] = [];
  for (const [categoryId, slice] of currSlices) {
    const before = prevSlices.get(categoryId);
    if (before === undefined) {
      fresh.push({
        id: 'category-new',
        categoryId,
        name: slice.name,
        amount: slice.magnitude,
        from: null,
        to: slice.magnitude,
        // No baseline: the acceptance's "without dividing by zero".
        pct: null,
      });
    } else if (before.magnitude !== slice.magnitude) {
      changed.push({
        id: 'category-changed',
        categoryId,
        name: slice.name ?? before.name,
        amount: slice.magnitude - before.magnitude,
        from: before.magnitude,
        to: slice.magnitude,
        pct: pctChange(slice.magnitude, before.magnitude),
      });
    }
  }
  for (const [categoryId, slice] of prevSlices) {
    if (!currSlices.has(categoryId)) {
      gone.push({
        id: 'category-discontinued',
        categoryId,
        name: slice.name,
        amount: slice.magnitude,
        from: slice.magnitude,
        to: 0,
        // The baseline is positive: −100% is valid.
        pct: pctChange(0, slice.magnitude),
      });
    }
  }
  const byAbsDesc = (a: BreakdownObservation, b: BreakdownObservation): number => {
    const delta = Math.abs(b.amount ?? 0) - Math.abs(a.amount ?? 0);
    if (delta !== 0) return delta;
    const byName = cmpNameAsc(a.name, b.name);
    if (byName !== 0) return byName;
    return (a.categoryId ?? 0) - (b.categoryId ?? 0);
  };
  changed.sort(byAbsDesc);
  fresh.sort(byAbsDesc);
  gone.sort(byAbsDesc);
  out.push(...changed, ...fresh, ...gone);
  return out;
}