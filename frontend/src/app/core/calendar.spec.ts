import { describe, expect, it } from 'vitest';
import {
  adjacentIso,
  CalendarCell,
  currentAnchor,
  dayOverflow,
  daysInMonth,
  groupByDay,
  formatDayTitle,
  isViewMode,
  MAX_DAY_CHIPS,
  monthGrid,
  monthLabel,
  MonthAnchor,
  rovingIso,
  shiftMonth,
  VIEW_MODES,
  weekdayLabels,
  weekStartFor,
} from './calendar';
import { OwnedOccurrence } from './models';

// --- fixtures -----------------------------------------------------------------

function occurrence(id: number, dueDate: string, status: OwnedOccurrence['status'] = 'pending'): OwnedOccurrence {
  return {
    id,
    recurrence_id: 1,
    due_date: dueDate,
    status,
    transaction_id: status === 'recorded' ? 500 + id : null,
    account_id: 1,
    account_name: 'Conto Test',
    currency_iso: 'EUR',
    category_name: null,
    payee_name: 'Datore Test',
    amount: 100 + id,
    memo: null,
    frequency: 'monthly',
    paused: false,
    category_id: null,
    payee_id: null,
    estimated: true,
  };
}

const ANCHOR_2026_03: MonthAnchor = { year: 2026, month: 3 };

// --- view mode validator --------------------------------------------------------

describe('isViewMode', () => {
  it('accepts the two modes and nothing else', () => {
    expect(VIEW_MODES).toEqual(['list', 'calendar']);
    expect(isViewMode('list')).toBe(true);
    expect(isViewMode('calendar')).toBe(true);
    expect(isViewMode('grid')).toBe(false);
    expect(isViewMode(undefined)).toBe(false);
  });
});

// --- month arithmetic -------------------------------------------------------------

describe('daysInMonth', () => {
  it('is leap-safe', () => {
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(1900, 2)).toBe(28); // divisible by 100, not 400
    expect(daysInMonth(2000, 2)).toBe(29);
    expect(daysInMonth(2026, 1)).toBe(31);
    expect(daysInMonth(2026, 12)).toBe(31);
  });
});

describe('currentAnchor / shiftMonth', () => {
  it('reads the anchor from an ISO date', () => {
    expect(currentAnchor('2026-12-30')).toEqual({ year: 2026, month: 12 });
    expect(currentAnchor('2027-01-01')).toEqual({ year: 2027, month: 1 });
  });

  it('crosses year boundaries in both directions', () => {
    expect(shiftMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth({ year: 2027, month: 1 }, -1)).toEqual({ year: 2026, month: 12 });
    expect(shiftMonth({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftMonth(ANCHOR_2026_03, 0)).toEqual(ANCHOR_2026_03);
    expect(shiftMonth(ANCHOR_2026_03, 10)).toEqual({ year: 2027, month: 1 });
  });
});

// --- locale geometry ----------------------------------------------------------------

describe('weekStartFor / weekdayLabels', () => {
  it('Italian is Monday-first, English Sunday-first', () => {
    expect(weekStartFor('it')).toBe(1);
    expect(weekStartFor('en')).toBe(0);
  });

  it('emits seven localised labels starting at the week start', () => {
    const itLabels = weekdayLabels('it').map((l) => l.toLowerCase());
    expect(itLabels).toHaveLength(7);
    expect(itLabels[0]).toBe('lun'); // 2024-01-01 is a Monday
    expect(itLabels[6]).toBe('dom');
    const enLabels = weekdayLabels('en').map((l) => l.toLowerCase());
    expect(enLabels).toHaveLength(7);
    expect(enLabels[0]).toBe('sun'); // 2023-12-31 is a Sunday
    expect(enLabels[6]).toBe('sat');
  });
});

describe('monthLabel / formatDayTitle', () => {
  it('titles a month in the UI language, capitalised', () => {
    expect(monthLabel({ year: 2026, month: 12 }, 'it')).toBe('Dicembre 2026');
    expect(monthLabel({ year: 2025, month: 1 }, 'en')).toBe('January 2025');
  });

  it('titles a day in the UI language', () => {
    expect(formatDayTitle('2027-02-01', 'it')).toContain('febbraio');
    expect(formatDayTitle('2027-02-01', 'en')).toBe('February 1, 2027');
  });
});

// --- the grid ----------------------------------------------------------------------

describe('monthGrid', () => {
  function isoCells(cells: CalendarCell[]): string[] {
    return cells.map((cell) => cell.iso);
  }

  it('covers whole weeks and never drops a month day', () => {
    const cells = monthGrid(ANCHOR_2026_03, 'it', '2026-12-30');
    expect(cells.length % 7).toBe(0);
    expect(cells.filter((cell) => cell.inMonth)).toHaveLength(31);
    // 2026-03-01 is a Sunday: with a Monday week start the grid
    // leads on 2026-02-23 and runs to 2026-04-05 (6 weeks).
    expect(isoCells(cells)[0]).toBe('2026-02-23');
    expect(isoCells(cells)[isoCells(cells).length - 1]).toBe('2026-04-05');
    expect(cells.filter((cell) => !cell.inMonth).length).toBe(cells.length - 31);
  });

  it('marks leap February exactly', () => {
    const cells = monthGrid({ year: 2024, month: 2 }, 'it', '2024-02-10');
    expect(cells.filter((cell) => cell.inMonth)).toHaveLength(29);
    expect(cells.some((cell) => cell.iso === '2024-02-29')).toBe(true);
  });

  it('marks a non-leap February with 28 days', () => {
    const cells = monthGrid({ year: 2026, month: 2 }, 'it', '2026-02-10');
    expect(cells.filter((cell) => cell.inMonth)).toHaveLength(28);
    expect(cells.some((cell) => cell.iso === '2026-02-29')).toBe(false);
  });

  it('Sunday-first English grids lead on Sunday', () => {
    const cells = monthGrid({ year: 2026, month: 12 }, 'en', '2026-12-30');
    expect(isoCells(cells)[0]).toBe('2026-11-29'); // a Sunday
    expect(cells.length % 7).toBe(0);
    expect(cells.filter((cell) => cell.inMonth)).toHaveLength(31);
  });

  it('flags today and only today', () => {
    const cells = monthGrid(ANCHOR_2026_03, 'it', '2026-03-15');
    const today = cells.find((cell) => cell.isToday);
    expect(today?.iso).toBe('2026-03-15');
    expect(cells.filter((cell) => cell.isToday)).toHaveLength(1);
  });
});

describe('rovingIso', () => {
  it('lands on today when the grid shows it', () => {
    const cells = monthGrid(ANCHOR_2026_03, 'it', '2026-03-15');
    expect(rovingIso(cells)).toBe('2026-03-15');
  });

  it('falls back to the first in-month day otherwise', () => {
    const cells = monthGrid(ANCHOR_2026_03, 'it', '2026-12-30');
    expect(rovingIso(cells)).toBe('2026-03-01');
  });
});

// --- day bucketing and overflow -------------------------------------------------------

describe('groupByDay', () => {
  it('keeps every distinct entry of a day, ids ascending', () => {
    const byDay = groupByDay([
      occurrence(3, '2026-03-02'),
      occurrence(1, '2026-03-02'),
      occurrence(2, '2026-03-02'),
      occurrence(9, '2026-04-01'),
    ]);
    expect(byDay.size).toBe(2);
    expect(byDay.get('2026-03-02')?.map((o) => o.id)).toEqual([1, 2, 3]);
    expect(byDay.get('2026-04-01')?.map((o) => o.id)).toEqual([9]);
  });

  it('returns an empty map for an empty schedule', () => {
    expect(groupByDay([]).size).toBe(0);
  });
});

describe('dayOverflow', () => {
  it('caps the chips and counts the rest', () => {
    const entries = [1, 2, 3, 4, 5].map((id) => occurrence(id, '2026-03-02'));
    const collapsed = dayOverflow(entries);
    expect(collapsed.visible).toHaveLength(MAX_DAY_CHIPS);
    expect(collapsed.visible.map((o) => o.id)).toEqual([1, 2, 3]);
    expect(collapsed.overflow).toBe(2);
  });

  it('reports zero overflow at or below the cap', () => {
    const three = [1, 2, 3].map((id) => occurrence(id, '2026-03-02'));
    expect(dayOverflow(three).overflow).toBe(0);
    expect(dayOverflow(three).visible).toHaveLength(3);
    expect(dayOverflow([])).toEqual({ visible: [], overflow: 0 });
  });
});

// --- keyboard navigation ----------------------------------------------------------------

describe('adjacentIso', () => {
  it('steps days across month and year boundaries', () => {
    expect(adjacentIso('2026-03-01', -1)).toBe('2026-02-28');
    expect(adjacentIso('2026-12-31', 1)).toBe('2027-01-01');
    expect(adjacentIso('2027-01-01', -1)).toBe('2026-12-31');
    expect(adjacentIso('2026-03-15', 7)).toBe('2026-03-22');
    expect(adjacentIso('2026-03-15', -7)).toBe('2026-03-08');
    expect(adjacentIso('2024-02-28', 1)).toBe('2024-02-29'); // leap day
  });
});