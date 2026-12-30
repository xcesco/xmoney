import { describe, expect, it } from 'vitest';

import {
  buildBreakdown,
  buildCategoryComparison,
  buildObservations,
  buildStableColorMap,
  groupAltre,
  OTHER_SHARE_CAP,
  type BreakdownFold,
  type BreakdownFoldRow,
  type BreakdownSlice,
} from './statement-breakdown';
import { statementComparison, type StatementMonth } from './statement';

/** A windowed fold row (the T02 category-grouped shape). */
function row(
  categoryId: number | null,
  name: string | null,
  income = 0,
  expenses = 0,
  net = income + expenses,
): BreakdownFoldRow {
  return { category_id: categoryId, category_name: name, income, expenses, net };
}

function fold(rows: BreakdownFoldRow[]): BreakdownFold {
  const expenses = rows.reduce((sum, r) => sum + r.expenses, 0);
  return { rows, expenses };
}

function slice(
  categoryId: number | null,
  name: string | null,
  magnitude: number,
): BreakdownSlice {
  return { categoryId, name, magnitude, share: 0 };
}

function month(period: string, income: number, expenses: number): StatementMonth {
  return {
    period,
    income,
    expenses,
    net: income + expenses,
    operations: 1,
    partial: false,
    zeroActivity: false,
  };
}

describe('buildBreakdown', () => {
  it('derives slice magnitudes and shares, reconciling with |expenses|', () => {
    const bd = buildBreakdown(
      '2026-01',
      fold([
        row(1, 'Alimentari', 0, -700),
        row(2, 'Affitti', 0, -200),
        row(3, 'Trasporti', 0, -100),
      ]),
    );
    expect(bd.expensesTotal).toBe(1000);
    expect(bd.slicesTotal).toBe(1000);
    expect(bd.slices.map((s) => s.categoryId)).toEqual([1, 2, 3]);
    expect(bd.slices[0].magnitude).toBe(700);
    expect(bd.slices[0].share).toBeCloseTo(0.7);
    expect(bd.slices[1].share).toBeCloseTo(0.2);
    expect(bd.slices[2].share).toBeCloseTo(0.1);
  });

  it('orders ties deterministically: name ascending, then id, null last', () => {
    const bd = buildBreakdown(
      '2026-01',
      fold([
        row(9, 'beta', 0, -100),
        row(3, 'alpha', 0, -100),
        row(7, 'alpha', 0, -50),
        row(null, null, 0, -50),
        row(11, 'Alpha', 0, -50),
      ]),
    );
    // Magnitude descending groups the −100 pair first (ties by name
    // ascending: alpha < beta), then the −50 triple: the two 'alpha'
    // names tie-break by id (7 < 11) and the uncategorised bucket
    // (null name) sorts LAST.
    expect(bd.slices.map((s) => s.name)).toEqual(['alpha', 'beta', 'alpha', 'Alpha', null]);
    const alphaTies = bd.slices.filter((s) => s.name?.toLowerCase() === 'alpha' && s.magnitude === 50);
    expect(alphaTies.map((s) => s.categoryId)).toEqual([7, 11]);
  });

  it('splits refunds and positive balances out of the pie', () => {
    const bd = buildBreakdown(
      '2026-01',
      fold([
        row(1, 'Alimentari', 0, -300),
        row(9, 'Rimborsi', 0, 0, 80),
        row(7, 'Stipendio', 1000, 0, 1000),
        // A mixed row keeps its slice (the expenses leg wins).
        row(2, 'Misto', 50, -20, 30),
      ]),
    );
    expect(bd.slices.map((s) => s.categoryId).sort()).toEqual([1, 2]);
    expect(bd.slices.find((s) => s.categoryId === 2)?.magnitude).toBe(20);
    expect(bd.refunds.map((r) => r.categoryId)).toEqual([7, 9]);
    expect(bd.refunds[0].net).toBe(1000);
  });

  it('guards shares on a zero total', () => {
    const bd = buildBreakdown('2026-01', fold([]));
    expect(bd.expensesTotal).toBe(0);
    expect(bd.slices).toEqual([]);
    expect(bd.others).toEqual([]);
    expect(bd.slicesTotal).toBe(0);
  });
});

describe('groupAltre', () => {
  it('groups the smallest categories within the 10% cap', () => {
    const sorted = [
      slice(1, 'A', 700),
      slice(2, 'B', 200),
      slice(3, 'C', 60),
      slice(4, 'D', 40),
    ];
    const { kept, others } = groupAltre(sorted, 1000);
    expect(kept.map((s) => s.categoryId)).toEqual([1, 2]);
    // The «Altre» members come back magnitude-descending (display).
    expect(others.map((s) => s.categoryId)).toEqual([3, 4]);
  });

  it('promotes a lone taken slice back (no information in one member)', () => {
    // Total 115, budget 11.5: only the 5 fits — promoted back.
    const sorted = [slice(1, 'A', 100), slice(2, 'B', 10), slice(3, 'C', 5)];
    const { kept, others } = groupAltre(sorted, 115);
    expect(kept.map((s) => s.categoryId)).toEqual([1, 2, 3]);
    expect(others).toEqual([]);
    expect(OTHER_SHARE_CAP).toBe(0.1);
  });

  it('allows a fully-grouped pie of two small categories', () => {
    // Both within the cap (4% + 4% of 100 = 8 ≤ 10): kept is empty.
    // The equal-magnitude tie orders by name, and the «Altre» members
    // come back in that (display) order.
    const sorted = [slice(1, 'A', 4), slice(2, 'B', 4)];
    const { kept, others } = groupAltre(sorted, 100);
    expect(kept).toEqual([]);
    expect(others.map((s) => s.categoryId)).toEqual([1, 2]);
  });

  it('never groups a single-slice month or a zero total', () => {
    const one = [slice(1, 'A', 1)];
    expect(groupAltre(one, 100).others).toEqual([]);
    expect(groupAltre(one, 0).kept).toEqual(one);
  });

  it('keeps the slices reconciling through the grouping', () => {
    const bd = buildBreakdown(
      '2026-01',
      fold([
        row(1, 'A', 0, -700),
        row(2, 'B', 0, -200),
        row(3, 'C', 0, -60),
        row(4, 'D', 0, -40),
      ]),
    );
    expect(bd.otherMagnitude).toBe(100);
    expect(bd.otherShare).toBeCloseTo(0.1);
    expect(bd.slicesTotal).toBe(bd.expensesTotal);
  });
});

describe('buildStableColorMap', () => {
  it('assigns hues by name order, independent of input order', () => {
    const union = [
      slice(2, 'Trasporti', 100),
      slice(1, 'Alimentari', 300),
      slice(5, 'Affitti', 200),
    ];
    const map = buildStableColorMap(union);
    const shuffled = buildStableColorMap([...union].reverse());
    // Names ascending case-insensitively: Affitti < Alimentari <
    // Trasporti ('af' < 'al').
    expect(map.get(5)).toBe('chart-1');
    expect(map.get(1)).toBe('chart-2');
    expect(map.get(2)).toBe('chart-3');
    // The same map for both months (stability between months).
    expect(shuffled.get(1)).toBe(map.get(1));
    expect(shuffled.get(5)).toBe(map.get(5));
    expect(shuffled.get(2)).toBe(map.get(2));
  });

  it('puts the uncategorised bucket last and cycles beyond four', () => {
    const union = [
      slice(null, null, 10),
      slice(1, 'a', 90),
      slice(2, 'b', 80),
      slice(3, 'c', 70),
      slice(4, 'd', 60),
      slice(5, 'e', 50),
    ];
    const map = buildStableColorMap(union);
    expect(map.get(1)).toBe('chart-1');
    expect(map.get(2)).toBe('chart-2');
    expect(map.get(3)).toBe('chart-3');
    expect(map.get(4)).toBe('chart-4');
    // The 5th cycles back to chart-1 (the #21 deviation: identity
    // never rests on the hue alone); the 6th (the null bucket, last
    // by order) cycles to chart-2.
    expect(map.get(5)).toBe('chart-1');
    expect(map.get(null)).toBe('chart-2');
  });

  it('gives the same category the same hue across two month maps', () => {
    // The component builds ONE map over the union; the union order
    // here mimics feeding it prev-first vs curr-first.
    const prevSlices = [slice(1, 'Alimentari', 300), slice(2, 'Trasporti', 100)];
    const currSlices = [slice(1, 'Alimentari', 200), slice(3, 'Affitti', 400)];
    const prevMap = buildStableColorMap([...prevSlices, ...currSlices]);
    const currMap = buildStableColorMap([...currSlices, ...prevSlices]);
    for (const key of [1, 2, 3] as const) {
      expect(prevMap.get(key)).toBe(currMap.get(key));
    }
  });
});

describe('buildCategoryComparison', () => {
  const prev = buildBreakdown(
    '2025-12',
    fold([
      row(1, 'Alimentari', 0, -300),
      row(2, 'Trasporti', 0, -100),
    ]),
  );
  const curr = buildBreakdown(
    '2026-01',
    fold([
      row(1, 'Alimentari', 0, -200),
      row(3, 'Affitti', 0, -400),
    ]),
  );

  it('merges the union and marks absent categories as honest zeros', () => {
    const rows = buildCategoryComparison(prev, curr);
    expect(rows.map((r) => r.name)).toEqual(['Affitti', 'Alimentari', 'Trasporti']);
    expect(rows[0]).toMatchObject({
      categoryId: 3,
      prev: 0,
      curr: 400,
      abs: 400,
      pct: null, // the zero baseline guard: "without dividing by zero"
    });
    expect(rows[1]).toMatchObject({
      categoryId: 1,
      prev: 300,
      curr: 200,
      abs: -100,
    });
    expect(rows[1].pct).toBeCloseTo(-33.333333, 3);
    expect(rows[2]).toMatchObject({ categoryId: 2, prev: 100, curr: 0, abs: -100 });
    expect(rows[2].pct).toBe(-100);
  });

  it('marks the whole column unavailable on the oldest archive month', () => {
    const rows = buildCategoryComparison(null, curr);
    expect(rows.every((r) => r.prev === null && r.abs === null && r.pct === null)).toBe(true);
    expect(rows[0]).toMatchObject({ name: 'Affitti', curr: 400 });
  });

  it('sorts by current magnitude, then previous, then name, then id', () => {
    const prev2 = buildBreakdown(
      '2025-12',
      fold([
        row(1, 'x', 0, -100),
        row(2, 'x', 0, -50),
        row(null, null, 0, -20),
      ]),
    );
    const curr2 = buildBreakdown('2026-01', fold([]));
    const rows = buildCategoryComparison(prev2, curr2);
    // All curr magnitudes are 0: the previous magnitude decides
    // (100, 50, 20), then the name/id tie-breakers.
    expect(rows.map((r) => r.categoryId)).toEqual([1, 2, null]);
  });
});

describe('buildObservations', () => {
  const prevMonth = month('2025-12', 1000, -800);
  const currMonth = month('2026-01', 1500, -900);

  it('yields the single no-history note on the oldest archive month', () => {
    const obs = buildObservations(null, statementComparison(null, currMonth), null, buildBreakdown('2026-01', fold([])));
    expect(obs).toEqual([
      { id: 'no-history', categoryId: null, name: null, amount: null, from: null, to: null, pct: null },
    ]);
  });

  it('observes income and savings changes with guarded percentages', () => {
    const obs = buildObservations(prevMonth, statementComparison(prevMonth, currMonth), null, buildBreakdown('2026-01', fold([])));
    expect(obs[0]).toMatchObject({ id: 'income-up', amount: 500, from: 1000, to: 1500 });
    expect(obs[0].pct).toBe(50);
    expect(obs[1]).toMatchObject({ id: 'savings-up', amount: 400 });
    // Savings 200 → 600: +200%.
    expect(obs[1].pct).toBe(200);
  });

  it('reports flat metrics as flat observations', () => {
    const obs = buildObservations(
      prevMonth,
      statementComparison(prevMonth, prevMonth),
      null,
      buildBreakdown('2026-01', fold([])),
    );
    expect(obs[0].id).toBe('income-flat');
    expect(obs[1].id).toBe('savings-flat');
    expect(obs[0].amount).toBe(0);
  });

  it('identifies changed, new and discontinued categories without dividing by zero', () => {
    const prev = buildBreakdown(
      '2025-12',
      fold([
        row(1, 'Alimentari', 0, -300),
        row(2, 'Trasporti', 0, -100),
      ]),
    );
    const curr = buildBreakdown(
      '2026-01',
      fold([
        row(1, 'Alimentari', 0, -200),
        row(3, 'Affitti', 0, -400),
      ]),
    );
    const obs = buildObservations(
      prevMonth,
      statementComparison(prevMonth, currMonth),
      prev,
      curr,
    );
    expect(obs.map((o) => o.id)).toEqual([
      'income-up',
      'savings-up',
      'category-changed',
      'category-new',
      'category-discontinued',
    ]);
    const changed = obs.find((o) => o.id === 'category-changed')!;
    expect(changed).toMatchObject({ categoryId: 1, name: 'Alimentari', amount: -100, from: 300, to: 200 });
    expect(changed.pct).toBeCloseTo(-33.333333, 3);
    const fresh = obs.find((o) => o.id === 'category-new')!;
    expect(fresh).toMatchObject({ categoryId: 3, name: 'Affitti', amount: 400, from: null, to: 400 });
    expect(fresh.pct).toBeNull(); // no baseline: no percentage.
    const gone = obs.find((o) => o.id === 'category-discontinued')!;
    expect(gone).toMatchObject({ categoryId: 2, name: 'Trasporti', amount: 100, from: 100, to: 0 });
    expect(gone.pct).toBe(-100); // a valid baseline.
  });

  it('orders changed observations by |Δ| descending, ties by name', () => {
    const prev = buildBreakdown(
      '2025-12',
      fold([
        row(1, 'a', 0, -100),
        row(2, 'b', 0, -200),
        row(3, 'c', 0, -50),
      ]),
    );
    const curr = buildBreakdown(
      '2026-01',
      fold([
        row(1, 'a', 0, -150), // Δ 50
        row(2, 'b', 0, -400), // Δ 200 — first
        row(3, 'c', 0, -150), // Δ 100
      ]),
    );
    const obs = buildObservations(
      prevMonth,
      statementComparison(prevMonth, currMonth),
      prev,
      curr,
    );
    const changed = obs.filter((o) => o.id === 'category-changed');
    expect(changed.map((o) => o.categoryId)).toEqual([2, 3, 1]);
  });

  it('replaces the discontinued list with the no-spending note on an empty month', () => {
    const prev = buildBreakdown('2025-12', fold([row(1, 'Alimentari', 0, -300)]));
    const curr = buildBreakdown('2026-01', fold([]));
    const obs = buildObservations(
      prevMonth,
      statementComparison(prevMonth, currMonth),
      prev,
      curr,
    );
    expect(obs.map((o) => o.id)).toEqual(['income-up', 'savings-up', 'no-spending']);
    expect(obs.some((o) => o.id === 'category-discontinued')).toBe(false);
  });

  it('treats every current category as new when the prev breakdown is absent', () => {
    // Defensive: a non-null prev month without a prev fold (the
    // component never hits it — the prev fetch is honest).
    const curr = buildBreakdown('2026-01', fold([row(1, 'Alimentari', 0, -300)]));
    const obs = buildObservations(prevMonth, statementComparison(prevMonth, currMonth), null, curr);
    expect(obs.filter((o) => o.id === 'category-new').map((o) => o.categoryId)).toEqual([1]);
  });
});