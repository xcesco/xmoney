import { describe, expect, it } from 'vitest';

import {
  buildCashFlowGrid,
  findFullYear,
  projectMonthly,
  reconcileAnnual,
  surplusState,
  type CashFlowInputRow,
} from './cash-flow';
import type { AnnualReport, ProjectionItem } from './models';

/** A month-grouped fold row (the Money sign convention: expenses ≤ 0). */
function row(
  period: string | null,
  income: number,
  expenses: number,
  operations = 1,
): CashFlowInputRow {
  return { period, income, expenses, net: income + expenses, operations };
}

function grid(
  rows: readonly CashFlowInputRow[],
  from: string | null,
  to: string | null,
  today = '2026-12-30',
) {
  return buildCashFlowGrid({ rows, from, to, today });
}

describe('buildCashFlowGrid', () => {
  it('gap-fills inactive months with zero figures and flags them', () => {
    const out = grid(
      [row('2026-10', 2000, -500)],
      '2026-08-01',
      '2026-12-30',
    );
    expect(out).toHaveLength(5);
    expect(out.map((m) => m.period)).toEqual([
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
    ]);
    const active = out[2];
    expect(active.active).toBe(true);
    expect(active.income).toBe(2000);
    expect(active.expenses).toBe(-500);
    expect(active.net).toBe(1500);
    expect(active.operations).toBe(1);
    for (const month of [out[0], out[1], out[3]]) {
      expect(month.active).toBe(false);
      expect(month.income).toBe(0);
      expect(month.expenses).toBe(0);
      expect(month.net).toBe(0);
      expect(month.operations).toBe(0);
    }
  });

  it('sums several fold rows into one month bucket', () => {
    const out = grid(
      [row('2026-10', 1000, -300), row('2026-10', 500, -200, 2)],
      '2026-10-01',
      '2026-10-31',
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      period: '2026-10',
      income: 1500,
      expenses: -500,
      net: 1000,
      operations: 3,
      active: true,
      partial: false,
    });
  });

  it('flags the current month and the clipped window edges partial', () => {
    // from mid-October, to the 20th of December, today inside
    // December: every edge month AND the current month are partial.
    const out = grid(
      [row('2026-10', 100, 0), row('2026-11', 100, 0), row('2026-12', 100, 0)],
      '2026-10-15',
      '2026-12-20',
      '2026-12-30',
    );
    expect(out.map((m) => [m.period, m.partial])).toEqual([
      ['2026-10', true], // clipped start
      ['2026-11', false], // fully covered interior month
      ['2026-12', true], // clipped end AND the current month
    ]);
  });

  it('marks the current month partial even when it is fully covered', () => {
    const out = grid([row('2026-12', 1, 0)], '2026-12-01', '2026-12-31', '2026-12-31');
    expect(out[0].partial).toBe(true);
    expect(out[0].active).toBe(true);
  });

  it('never marks a past month partial when the window covers it whole', () => {
    const out = grid([row('2025-02', 1, 0)], '2025-01-01', '2025-12-31', '2026-12-30');
    expect(out.every((m) => !m.partial)).toBe(true);
  });

  it('crosses a year boundary in order', () => {
    const out = grid(
      [row('2024-12', 900, -100), row('2025-01', 800, -100)],
      '2024-11-01',
      '2025-02-28',
      '2026-12-30',
    );
    expect(out.map((m) => m.period)).toEqual([
      '2024-11',
      '2024-12',
      '2025-01',
      '2025-02',
    ]);
    expect(out[1].net).toBe(800);
    expect(out[2].net).toBe(700);
  });

  it('skips undated rows (the fold counts them, never groups them)', () => {
    const out = grid(
      [row(null, 100, -50, 3), row('2026-10', 100, 0)],
      '2026-10-01',
      '2026-10-31',
    );
    expect(out[0].operations).toBe(1);
    expect(out[0].income).toBe(100);
  });

  it('keeps the Money sign convention (expenses ≤ 0, net the raw sum)', () => {
    const out = grid([row('2026-10', 100, -400)], '2026-10-01', '2026-10-31');
    expect(out[0].expenses).toBe(-400);
    expect(out[0].net).toBe(-300);
  });

  it('renders an empty grid for a missing or reversed window', () => {
    expect(grid([row('2026-10', 1, 0)], null, '2026-10-31')).toEqual([]);
    expect(grid([row('2026-10', 1, 0)], '2026-10-01', '')).toEqual([]);
    expect(grid([], '2026-11-01', '2026-10-01')).toEqual([]);
    expect(grid([], '', '')).toEqual([]);
  });

  it('renders a single-month window', () => {
    const out = grid([row('2026-02', 10, -4)], '2026-02-05', '2026-02-28');
    expect(out).toHaveLength(1);
    expect(out[0].period).toBe('2026-02');
    expect(out[0].partial).toBe(true); // clipped start AND end
  });
});

describe('surplusState', () => {
  it('maps the raw net to the three states', () => {
    expect(surplusState(12.5)).toBe('surplus');
    expect(surplusState(-0.01)).toBe('deficit');
    expect(surplusState(0)).toBe('balanced');
  });
});

describe('findFullYear', () => {
  it('recognises exactly one calendar year', () => {
    expect(findFullYear('2025-01-01', '2025-12-31')).toBe(2025);
    // A leap year keeps the same bounds.
    expect(findFullYear('2024-01-01', '2024-12-31')).toBe(2024);
  });

  it('rejects partial, open and multi-year windows', () => {
    expect(findFullYear(null, '2025-12-31')).toBeNull();
    expect(findFullYear('2025-01-01', null)).toBeNull();
    expect(findFullYear('2025-03-01', '2025-12-31')).toBeNull();
    expect(findFullYear('2025-01-01', '2025-02-29')).toBeNull();
    expect(findFullYear('2024-01-01', '2025-12-31')).toBeNull();
    expect(findFullYear('2025-01-02', '2025-12-31')).toBeNull();
    expect(findFullYear('', '  ')).toBeNull();
  });
});

describe('reconcileAnnual', () => {
  const annual: AnnualReport = {
    year: 2025,
    operations: 10,
    income: 1000.0,
    expenses: -400.0,
    net: 600.0,
  };

  it('matches when all three deltas sit inside the tolerance', () => {
    const out = reconcileAnnual(
      { income: 1000.001, expenses: -400.0, net: 600.001 },
      annual,
    );
    expect(out.matches).toBe(true);
    expect(out.year).toBe(2025);
  });

  it('matches at exactly the tolerance boundary', () => {
    const out = reconcileAnnual(
      { income: 1000.005, expenses: -400.0, net: 600.005 },
      annual,
    );
    expect(out.matches).toBe(true);
  });

  it('fails when one delta exceeds the tolerance and reports all three', () => {
    const out = reconcileAnnual(
      { income: 999.0, expenses: -400.0, net: 599.0 },
      annual,
    );
    expect(out.matches).toBe(false);
    expect(out.incomeDelta).toBeCloseTo(-1, 6);
    expect(out.expensesDelta).toBe(0);
    expect(out.netDelta).toBeCloseTo(-1, 6);
  });
});

describe('projectMonthly', () => {
  function item(due: string | null, amount: number): ProjectionItem {
    return { due_date: due, recurrence_id: due === null ? null : 7, amount };
  }

  it('buckets dated items by month, ascending, summing same-month items', () => {
    const out = projectMonthly([
      item('2026-02-15', 50),
      item('2026-01-10', -30),
      item('2026-02-28', -20),
    ]);
    expect(out).toEqual([
      { period: '2026-01', amount: -30 },
      { period: '2026-02', amount: 30 },
    ]);
  });

  it('excludes the undated aggregate row', () => {
    const out = projectMonthly([item(null, 999), item('2026-03-01', 10)]);
    expect(out).toEqual([{ period: '2026-03', amount: 10 }]);
  });

  it('returns an empty list for an empty projection', () => {
    expect(projectMonthly([])).toEqual([]);
  });
});