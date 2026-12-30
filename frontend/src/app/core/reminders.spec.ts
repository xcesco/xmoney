import { OwnedOccurrence } from './models';
import {
  REMINDER_PREVIEW_LIMIT,
  buildReminders,
  localTodayIso,
} from './reminders';

function occurrence(overrides: Partial<OwnedOccurrence> & { id: number }): OwnedOccurrence {
  return {
    id: overrides.id,
    recurrence_id: overrides.recurrence_id ?? 1,
    due_date: overrides.due_date ?? '2026-12-30',
    status: overrides.status ?? 'pending',
    transaction_id: overrides.transaction_id ?? null,
    account_id: overrides.account_id ?? 1,
    account_name: overrides.account_name ?? 'Conto E2E',
    currency_iso: overrides.currency_iso ?? 'EUR',
    category_name: overrides.category_name ?? null,
    payee_name: overrides.payee_name ?? 'Affitti',
    amount: overrides.amount ?? -500,
    memo: overrides.memo ?? null,
    frequency: overrides.frequency ?? 'monthly',
    paused: overrides.paused ?? false,
    category_id: overrides.category_id ?? null,
    payee_id: overrides.payee_id ?? null,
    estimated: overrides.estimated ?? true,
  };
}

describe('localTodayIso', () => {
  it('builds the LOCAL calendar date, not the UTC slice', () => {
    // 23:30 local on 30 December: the UTC slice of `toISOString()`
    // would answer 30 (same day here) — pin the local components by
    // building a date whose UTC day differs is not portable, so pin
    // the construction itself: zero-padded month/day, local getters.
    expect(localTodayIso(new Date(2026, 11, 30, 23, 30))).toBe('2026-12-30');
    expect(localTodayIso(new Date(2027, 0, 5, 0, 30))).toBe('2027-01-05');
  });

  it('keeps a due date equal to the local today in the TODAY group', () => {
    const today = localTodayIso(new Date(2026, 11, 30));
    const groups = buildReminders([occurrence({ id: 1, due_date: today })], today);
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe('today');
  });
});

describe('buildReminders', () => {
  it('excludes recorded (settled) and skipped (cancelled) occurrences', () => {
    const groups = buildReminders(
      [
        occurrence({ id: 1, due_date: '2026-11-01', status: 'recorded' }),
        occurrence({ id: 2, due_date: '2026-11-02', status: 'skipped' }),
        occurrence({ id: 3, due_date: '2026-12-01' }),
      ],
      '2026-12-30',
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].items.map((o) => o.id)).toEqual([3]);
  });

  it('excludes occurrences of paused rules', () => {
    const groups = buildReminders(
      [
        occurrence({ id: 1, due_date: '2026-12-01', paused: true }),
        occurrence({ id: 2, due_date: '2026-12-02' }),
      ],
      '2026-12-30',
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].items.map((o) => o.id)).toEqual([2]);
  });

  it('groups by the local today and orders each group by due date', () => {
    const groups = buildReminders(
      [
        occurrence({ id: 1, due_date: '2027-03-01' }),
        occurrence({ id: 2, due_date: '2026-12-01' }),
        occurrence({ id: 3, due_date: '2026-12-30' }),
        occurrence({ id: 4, due_date: '2027-01-15' }),
        occurrence({ id: 5, due_date: '2026-11-15' }),
      ],
      '2026-12-30',
    );
    expect(groups.map((g) => g.key)).toEqual(['overdue', 'today', 'upcoming']);
    expect(groups[0].items.map((o) => o.id)).toEqual([5, 2]);
    expect(groups[1].items.map((o) => o.id)).toEqual([3]);
    expect(groups[2].items.map((o) => o.id)).toEqual([4, 1]);
  });

  it('orders equal due dates by id (stable within a group)', () => {
    // Different rules (the (rule, date) dedup above would otherwise
    // collapse a same-rule pair before the sort ever sees it).
    const groups = buildReminders(
      [
        occurrence({ id: 9, recurrence_id: 7, due_date: '2026-11-15' }),
        occurrence({ id: 4, recurrence_id: 8, due_date: '2026-11-15' }),
      ],
      '2026-12-30',
    );
    expect(groups[0].items.map((o) => o.id)).toEqual([4, 9]);
  });

  it('collapses duplicate (recurrence_id, due_date) pairs', () => {
    const groups = buildReminders(
      [
        occurrence({ id: 1, recurrence_id: 7, due_date: '2026-11-15' }),
        occurrence({ id: 2, recurrence_id: 7, due_date: '2026-11-15' }),
        occurrence({ id: 3, recurrence_id: 8, due_date: '2026-11-15' }),
      ],
      '2026-12-30',
    );
    expect(groups[0].items.map((o) => o.id)).toEqual([1, 3]);
  });

  it('keeps the due dates of one recurring rule as separate reminders', () => {
    // «Recurring payments without duplicates»: three future due dates
    // of the SAME rule are three reminders (one per occurrence) — the
    // dedup above is per (rule, date), never per rule.
    const groups = buildReminders(
      [
        occurrence({ id: 1, recurrence_id: 7, due_date: '2027-01-15' }),
        occurrence({ id: 2, recurrence_id: 7, due_date: '2027-02-15' }),
        occurrence({ id: 3, recurrence_id: 7, due_date: '2027-03-15' }),
      ],
      '2026-12-30',
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe('upcoming');
    expect(groups[0].items.map((o) => o.id)).toEqual([1, 2, 3]);
  });

  it('drops empty groups and reports the preview overflow', () => {
    const many = Array.from({ length: REMINDER_PREVIEW_LIMIT + 2 }, (_, i) =>
      occurrence({ id: i + 1, due_date: `2026-11-${String(i + 1).padStart(2, '0')}` }),
    );
    const groups = buildReminders(many, '2026-12-30');
    expect(groups.map((g) => g.key)).toEqual(['overdue']);
    expect(groups[0].items).toHaveLength(REMINDER_PREVIEW_LIMIT + 2);
    expect(groups[0].hidden).toBe(2);
    const single = buildReminders([occurrence({ id: 1, due_date: '2026-12-30' })], '2026-12-30');
    expect(single[0].hidden).toBe(0);
  });

  it('drops every group when nothing is pending', () => {
    expect(
      buildReminders(
        [
          occurrence({ id: 1, status: 'recorded' }),
          occurrence({ id: 2, status: 'skipped' }),
          occurrence({ id: 3, paused: true }),
        ],
        '2026-12-30',
      ),
    ).toEqual([]);
  });
});