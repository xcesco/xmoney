import { describe, expect, it } from 'vitest';

import {
  buildStatementArchive,
  daysInMonth,
  monthEnd,
  monthIndex,
  pctChange,
  periodOfIndex,
  shiftPeriod,
  statementComparison,
  statementMonthOf,
  statementWindow,
  type StatementActivityRow,
  type StatementMonth,
} from './statement';

/** A fold row (the T02 month-grouped shape). */
function row(
  period: string | null,
  income = 0,
  expenses = 0,
  operations = 1,
): StatementActivityRow {
  return { period, income, expenses, net: income + expenses, operations };
}

/** A fold row as an archive month (for the comparison tests). */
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

describe('statement month maths', () => {
  it('maps periods to absolute indices and back', () => {
    expect(monthIndex('2026-12')).toBe(2026 * 12 + 11);
    expect(periodOfIndex(monthIndex('2024-02'))).toBe('2024-02');
    expect(periodOfIndex(monthIndex('2026-12'))).toBe('2026-12');
  });

  it('shifts across the year boundary (January vs December)', () => {
    expect(shiftPeriod('2026-01', -1)).toBe('2025-12');
    expect(shiftPeriod('2025-12', 1)).toBe('2026-01');
    expect(shiftPeriod('2026-01', -12)).toBe('2025-01');
    expect(shiftPeriod('2026-01', 12)).toBe('2027-01');
  });

  it('computes leap-aware month ends', () => {
    expect(daysInMonth('2024-02')).toBe(29);
    expect(monthEnd('2024-02')).toBe('2024-02-29');
    expect(daysInMonth('2026-02')).toBe(28);
    expect(monthEnd('2026-02')).toBe('2026-02-28');
    // The century rule: divisible by 400 IS a leap year.
    expect(monthEnd('2000-02')).toBe('2000-02-29');
    expect(monthEnd('1900-02')).toBe('1900-02-28');
    expect(monthEnd('2026-12')).toBe('2026-12-31');
  });

  it('reads the month of a day', () => {
    expect(statementMonthOf('2026-12-30')).toBe('2026-12');
    expect(statementMonthOf('2026-01-01')).toBe('2026-01');
  });
});

describe('statementWindow', () => {
  const today = '2026-12-30';

  it('spans a complete calendar month', () => {
    expect(statementWindow('2026-04', today)).toEqual({
      from: '2026-04-01',
      to: '2026-04-30',
    });
  });

  it('caps the CURRENT month at today (the partial period)', () => {
    expect(statementWindow('2026-12', today)).toEqual({
      from: '2026-12-01',
      to: '2026-12-30',
    });
  });

  it('spans a leap February in full', () => {
    expect(statementWindow('2024-02', today)).toEqual({
      from: '2024-02-01',
      to: '2024-02-29',
    });
  });

  it('keeps a future month whole (the giroconto rows)', () => {
    expect(statementWindow('2027-01', today)).toEqual({
      from: '2027-01-01',
      to: '2027-01-31',
    });
  });
});

describe('buildStatementArchive', () => {
  it('returns an empty archive without dated rows', () => {
    expect(buildStatementArchive([], '2026-12')).toEqual([]);
    // The undated fold count is a counter, never a month.
    expect(buildStatementArchive([row(null, 100, 0)], '2026-12')).toEqual([]);
  });

  it('orders the archive reverse-chronologically across years', () => {
    const rows = [
      row('2025-11', 1000, -400),
      row('2025-12', 1200, -300),
      row('2026-01', 900, -100),
      row('2026-02', 1100, -200),
    ];
    const archive = buildStatementArchive(rows, '2026-02');
    expect(archive.map((entry) => entry.period)).toEqual([
      '2026-02',
      '2026-01',
      '2025-12',
      '2025-11',
    ]);
    // The figures travel verbatim (Money's sign convention kept).
    expect(archive[0].income).toBe(1100);
    expect(archive[0].expenses).toBe(-200);
    expect(archive[3].income).toBe(1000);
  });

  it('fills covered gap months with zero activity', () => {
    const rows = [row('2026-01', 500, -100), row('2026-03', 600, -150)];
    const archive = buildStatementArchive(rows, '2026-03');
    expect(archive.map((entry) => entry.period)).toEqual(['2026-03', '2026-02', '2026-01']);
    const gap = archive[1];
    expect(gap.zeroActivity).toBe(true);
    expect(gap.income).toBe(0);
    expect(gap.expenses).toBe(0);
    expect(gap.net).toBe(0);
    expect(gap.operations).toBe(0);
    expect(gap.partial).toBe(false);
    // The fold's own months are never flagged.
    expect(archive[0].zeroActivity).toBe(false);
    expect(archive[2].zeroActivity).toBe(false);
  });

  it('marks the current month partial and includes it without activity', () => {
    const rows = [row('2026-11', 800, -200)];
    const archive = buildStatementArchive(rows, '2026-12');
    expect(archive[0].period).toBe('2026-12');
    expect(archive[0].partial).toBe(true);
    expect(archive[0].zeroActivity).toBe(true);
    expect(archive[1].period).toBe('2026-11');
    expect(archive[1].partial).toBe(false);
  });

  it('includes future-dated months and stops at the newest', () => {
    // The real ledger carries 2027/2028 giroconto rows: they belong
    // to the archive, and the current month is no longer its head.
    const rows = [row('2027-01', 100, 0), row('2028-01', 200, 0)];
    const archive = buildStatementArchive(rows, '2026-12');
    // 2027-01 … 2028-01: the eleven months in between are covered
    // gaps (zero activity), the current month is no longer the head.
    expect(archive).toHaveLength(13);
    expect(archive[0].period).toBe('2028-01');
    expect(archive[0].partial).toBe(false);
    expect(archive[1].period).toBe('2027-12');
    expect(archive[1].zeroActivity).toBe(true);
    expect(archive[archive.length - 1].period).toBe('2027-01');
  });

  it('starts the archive at the first covered month (unavailable history)', () => {
    const rows = [row('2025-11', 100, 0), row('2026-01', 200, 0)];
    const archive = buildStatementArchive(rows, '2026-12');
    // The oldest month is the coverage start: nothing older exists.
    expect(archive[archive.length - 1].period).toBe('2025-11');
    expect(
      archive.some((entry) => entry.period === '2025-10'),
    ).toBe(false);
  });

  it('keeps the first row of a duplicated period (defensive)', () => {
    const rows = [row('2026-01', 500, 0), row('2026-01', 700, 0)];
    const archive = buildStatementArchive(rows, '2026-01');
    expect(archive).toHaveLength(1);
    expect(archive[0].income).toBe(500);
  });
});

describe('pctChange', () => {
  it('computes meaningful percentages over positive baselines', () => {
    expect(pctChange(120, 100)).toBe(20);
    expect(pctChange(80, 100)).toBe(-20);
    expect(pctChange(100, 100)).toBe(0);
  });

  it('returns null on a zero baseline', () => {
    expect(pctChange(50, 0)).toBeNull();
    expect(pctChange(0, 0)).toBeNull();
  });

  it('returns null on a negative baseline', () => {
    expect(pctChange(200, -100)).toBeNull();
    expect(pctChange(-50, -100)).toBeNull();
  });
});

describe('statementComparison', () => {
  it('compares the three metrics with the guarded percentages', () => {
    const prev = month('2026-11', 1000, -400);
    const curr = month('2026-12', 1200, -300);
    const comparison = statementComparison(prev, curr);
    // Income: +200 over +20%.
    expect(comparison.income).toEqual({ prev: 1000, curr: 1200, abs: 200, pct: 20 });
    // Expenses read as a positive magnitude: 400 → 300 is −25%.
    expect(comparison.expenses).toEqual({ prev: 400, curr: 300, abs: -100, pct: -25 });
    // Savings = income − expenses = the fold's raw net.
    expect(comparison.savings).toEqual({ prev: 600, curr: 900, abs: 300, pct: 50 });
  });

  it('marks the first available month as unavailable history', () => {
    const curr = month('2026-12', 500, -200);
    const comparison = statementComparison(null, curr);
    expect(comparison.income).toEqual({ prev: null, curr: 500, abs: null, pct: null });
    expect(comparison.expenses).toEqual({ prev: null, curr: 200, abs: null, pct: null });
    expect(comparison.savings).toEqual({ prev: null, curr: 300, abs: null, pct: null });
  });

  it('guards a negative savings baseline (the acceptance case)', () => {
    // November spent more than it earned; December saves.
    const prev = month('2026-11', 100, -200);
    const curr = month('2026-12', 300, -150);
    const comparison = statementComparison(prev, curr);
    expect(comparison.savings.prev).toBe(-100);
    expect(comparison.savings.curr).toBe(150);
    expect(comparison.savings.abs).toBe(250);
    // A percentage of a negative baseline is misleading: null.
    expect(comparison.savings.pct).toBeNull();
    // The other metrics keep their percentages.
    expect(comparison.income.pct).toBe(200);
    expect(comparison.expenses.pct).toBe(-25);
  });

  it('guards a zero baseline on every metric', () => {
    const prev = month('2026-11', 0, 0);
    const curr = month('2026-12', 100, -50);
    const comparison = statementComparison(prev, curr);
    expect(comparison.income.pct).toBeNull();
    expect(comparison.expenses.pct).toBeNull();
    expect(comparison.savings.pct).toBeNull();
    // The absolute changes stay meaningful (expenses grew 0 → 50).
    expect(comparison.income.abs).toBe(100);
    expect(comparison.expenses.abs).toBe(50);
    expect(comparison.savings.abs).toBe(50);
  });
});