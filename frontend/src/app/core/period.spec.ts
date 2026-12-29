import { periodRange, shiftDays, shiftMonths } from './period';

describe('period range (EPIC #3 / issue #9)', () => {
  it('shifts whole calendar months back', () => {
    expect(shiftMonths('2026-06-15', 3)).toBe('2026-03-15');
    expect(shiftMonths('2026-06-15', 12)).toBe('2025-06-15');
  });

  it('clamps the day to the target month length', () => {
    // March has 31 days: 2026-03-31 − 1 month = February, clamped.
    expect(shiftMonths('2026-03-31', 1)).toBe('2026-02-28');
    // Leap year: February keeps the 29th when it exists.
    expect(shiftMonths('2027-03-29', 1)).toBe('2027-02-28');
    expect(shiftMonths('2028-03-29', 1)).toBe('2028-02-29');
  });

  it('crosses the year boundary', () => {
    expect(shiftMonths('2026-01-10', 1)).toBe('2025-12-10');
    expect(shiftMonths('2026-02-01', 12)).toBe('2025-02-01');
  });

  it('builds period ranges ending at today', () => {
    expect(periodRange('3m', '2026-12-29')).toEqual({
      from: '2026-09-29',
      to: '2026-12-29',
    });
    expect(periodRange('6m', '2026-12-29')).toEqual({
      from: '2026-06-29',
      to: '2026-12-29',
    });
    expect(periodRange('1y', '2026-12-29')).toEqual({
      from: '2025-12-29',
      to: '2026-12-29',
    });
  });

  it('clamps inside a period range too', () => {
    // 2026-05-31 minus 3 months → February 2026 (clamped day).
    expect(periodRange('3m', '2026-05-31').from).toBe('2026-02-28');
  });

  it('shifts whole days back (the 1W window)', () => {
    expect(shiftDays('2026-12-29', -7)).toBe('2026-12-22');
    // Month and year boundaries.
    expect(shiftDays('2026-01-05', -7)).toBe('2025-12-29');
    expect(shiftDays('2026-03-02', -7)).toBe('2026-02-23');
  });

  it('covers every period key of the issue', () => {
    expect(periodRange('1w', '2026-12-29')).toEqual({
      from: '2026-12-22',
      to: '2026-12-29',
    });
    expect(periodRange('1m', '2026-12-29')).toEqual({
      from: '2026-11-29',
      to: '2026-12-29',
    });
    expect(periodRange('1m', '2026-03-31')).toEqual({
      from: '2026-02-28',
      to: '2026-03-31',
    });
    expect(periodRange('5y', '2026-12-29')).toEqual({
      from: '2021-12-29',
      to: '2026-12-29',
    });
    expect(periodRange('ytd', '2026-12-29')).toEqual({
      from: '2026-01-01',
      to: '2026-12-29',
    });
    // On January 1st itself the YTD window is the single day.
    expect(periodRange('ytd', '2026-01-01')).toEqual({
      from: '2026-01-01',
      to: '2026-01-01',
    });
    // The maximum carries a null start: the request omits `from`
    // and the backend anchors the coverage.
    expect(periodRange('max', '2026-12-29')).toEqual({
      from: null,
      to: '2026-12-29',
    });
  });
});