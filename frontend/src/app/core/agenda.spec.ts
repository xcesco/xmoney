import { describe, expect, it } from 'vitest';
import {
  AGENDA_GROUP_ORDER,
  buildAgenda,
  HORIZON_KEYS,
  horizonEnd,
  isHorizonKey,
} from './agenda';
import { OwnedOccurrence } from './models';

// --- fixtures -----------------------------------------------------------------

function occurrence(
  overrides: Partial<OwnedOccurrence> & { id: number; due_date: string },
): OwnedOccurrence {
  return {
    recurrence_id: 1,
    status: 'pending',
    transaction_id: null,
    account_id: 1,
    account_name: 'Conto Test',
    currency_iso: 'EUR',
    category_name: null,
    payee_name: 'Datore Test',
    amount: -1500,
    memo: null,
    frequency: 'monthly',
    paused: false,
    category_id: null,
    payee_id: null,
    estimated: true,
    ...overrides,
  };
}

const TODAY = '2026-12-30';

// --- horizonEnd ----------------------------------------------------------------

describe('horizonEnd', () => {
  it('adds whole months to the horizon end', () => {
    expect(horizonEnd(TODAY, '1m')).toBe('2027-01-30');
    expect(horizonEnd(TODAY, '3m')).toBe('2027-03-30');
    expect(horizonEnd(TODAY, '6m')).toBe('2027-06-30');
  });

  it('clamps to the target month last day at month end', () => {
    // 2026-01-31 + 1 month must be 2026-02-28, never March 3.
    expect(horizonEnd('2026-01-31', '1m')).toBe('2026-02-28');
    // Leap year: 2028-01-31 + 1 month is 2028-02-29.
    expect(horizonEnd('2028-01-31', '1m')).toBe('2028-02-29');
    // 31 January + 3 months clamps April 30.
    expect(horizonEnd('2026-01-31', '3m')).toBe('2026-04-30');
  });

  it('returns null for the unbounded "all" horizon', () => {
    expect(horizonEnd(TODAY, 'all')).toBeNull();
  });

  it('is a membership validator', () => {
    HORIZON_KEYS.forEach((key) => expect(isHorizonKey(key)).toBe(true));
    expect(isHorizonKey('1y')).toBe(false);
    expect(isHorizonKey(null)).toBe(false);
    expect(isHorizonKey(42)).toBe(false);
  });
});

// --- buildAgenda ----------------------------------------------------------------

describe('buildAgenda', () => {
  it('groups by due date against today, keeping the group order', () => {
    const groups = buildAgenda(
      [
        occurrence({ id: 1, due_date: '2026-12-01' }), // overdue
        occurrence({ id: 2, due_date: TODAY }), // today
        occurrence({ id: 3, due_date: '2027-01-15' }), // upcoming
        occurrence({ id: 4, due_date: '2027-01-20', status: 'recorded', transaction_id: 9 }),
        occurrence({ id: 5, due_date: '2027-01-25', status: 'skipped' }),
      ],
      { today: TODAY },
    );
    expect(groups.map((g) => g.key)).toEqual(AGENDA_GROUP_ORDER);
  });

  it('keeps old arrears in the overdue group even far before the horizon', () => {
    // A two-year-old unpaid item: overdue is UNBOUNDED.
    const groups = buildAgenda(
      [occurrence({ id: 1, due_date: '2024-12-01' })],
      { today: TODAY, horizon: '1m' },
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe('overdue');
    expect(groups[0].items.map((i) => i.id)).toEqual([1]);
  });

  it('bounds upcoming/recorded/skipped by the horizon', () => {
    const items = [
      occurrence({ id: 1, due_date: '2027-01-30' }), // inside 1m
      occurrence({ id: 2, due_date: '2027-02-01' }), // just outside 1m
      occurrence({ id: 3, due_date: '2027-03-01', status: 'recorded', transaction_id: 9 }),
      occurrence({ id: 4, due_date: '2027-02-02', status: 'skipped' }),
    ];
    const bounded = buildAgenda(items, { today: TODAY, horizon: '1m' });
    const upcoming = bounded.find((g) => g.key === 'upcoming');
    expect(upcoming?.items.map((i) => i.id)).toEqual([1]);
    expect(bounded.some((g) => g.key === 'recorded')).toBe(false);
    expect(bounded.some((g) => g.key === 'skipped')).toBe(false);

    const all = buildAgenda(items, { today: TODAY, horizon: 'all' });
    expect(all.find((g) => g.key === 'upcoming')?.items.map((i) => i.id)).toEqual([1, 2]);
    expect(all.find((g) => g.key === 'recorded')?.items.map((i) => i.id)).toEqual([3]);
    expect(all.find((g) => g.key === 'skipped')?.items.map((i) => i.id)).toEqual([4]);
  });

  it('applies the #15 pending rules: dedup per recurrence+date, paused drops', () => {
    const groups = buildAgenda(
      [
        occurrence({ id: 1, recurrence_id: 7, due_date: '2027-01-15' }),
        occurrence({ id: 2, recurrence_id: 7, due_date: '2027-01-15' }), // same rule+date: dup
        occurrence({ id: 3, recurrence_id: 8, due_date: '2027-01-15' }), // other rule: kept
        occurrence({ id: 4, recurrence_id: 9, due_date: '2027-01-16', paused: true }),
        occurrence({ id: 5, recurrence_id: 9, due_date: '2026-12-01', paused: true }),
      ],
      { today: TODAY },
    );
    const upcoming = groups.find((g) => g.key === 'upcoming');
    expect(upcoming?.items.map((i) => i.id)).toEqual([1, 3]);
    expect(groups.some((g) => g.key === 'overdue')).toBe(false);
  });

  it('keeps distinct occurrences on the same day', () => {
    // Different rules, same day: both stay, sorted by id.
    const groups = buildAgenda(
      [
        occurrence({ id: 2, recurrence_id: 8, due_date: TODAY, amount: -10 }),
        occurrence({ id: 1, recurrence_id: 7, due_date: TODAY, amount: -20 }),
      ],
      { today: TODAY },
    );
    const today = groups.find((g) => g.key === 'today');
    expect(today?.items.map((i) => i.id)).toEqual([1, 2]);
  });

  it('sorts each group due-ascending with the id tie-breaker', () => {
    const groups = buildAgenda(
      [
        occurrence({ id: 3, recurrence_id: 5, due_date: '2027-02-01' }),
        occurrence({ id: 2, recurrence_id: 5, due_date: '2027-01-15' }),
        occurrence({ id: 1, recurrence_id: 6, due_date: '2027-01-15' }),
      ],
      { today: TODAY, horizon: '6m' },
    );
    const upcoming = groups.find((g) => g.key === 'upcoming');
    expect(upcoming?.items.map((i) => i.id)).toEqual([1, 2, 3]);
  });

  it('drops empty groups and returns none for an empty input', () => {
    const groups = buildAgenda([], { today: TODAY });
    expect(groups).toEqual([]);
  });

  it('defaults today to the local calendar date', () => {
    // No today option: uses localTodayIso() — same date in the test
    // environment, so an overdue-by-yesterday item lands in overdue.
    const today = new Date();
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    const yIso = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
    const groups = buildAgenda([occurrence({ id: 1, due_date: yIso })], {
      horizon: '1m',
    });
    expect(groups[0].key).toBe('overdue');
    expect(groups[0].items[0].due_date).toBe(yIso);
  });
});