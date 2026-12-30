import {
  DEFAULT_QUICK_ACTION_IDS,
  QUICK_ACTIONS,
  isQuickActionList,
} from './quick-actions';

describe('quick-actions registry (issue #13)', () => {
  it('covers the four supported actions with unique ids', () => {
    expect(QUICK_ACTIONS).toHaveLength(4);
    const ids = QUICK_ACTIONS.map((action) => action.id);
    expect(new Set(ids).size).toBe(4);
    // The default selection is exactly the registry, in order.
    expect(DEFAULT_QUICK_ACTION_IDS).toEqual(ids);
  });

  it('every action carries a route and typed i18n keys', () => {
    for (const action of QUICK_ACTIONS) {
      expect(action.route).toMatch(/^\/[a-z-]+$/);
      expect(action.labelKey).toMatch(/^overview\.quickActions\./);
      expect(action.descriptionKey).toMatch(/^overview\.quickActions\./);
    }
  });

  it('the record shortcut deep-links the register with ?new=1', () => {
    const record = QUICK_ACTIONS.find((action) => action.id === 'record-transaction');
    expect(record?.route).toBe('/transactions');
    expect(record?.queryParams).toEqual({ new: '1' });
  });

  it('the spending report shortcut deep-links the catalog entry', () => {
    const report = QUICK_ACTIONS.find((action) => action.id === 'spending-report');
    expect(report?.route).toBe('/reports');
    expect(report?.queryParams).toEqual({ report: 'spending-category' });
  });

  it('the scheduled-payments shortcut deep-links the agenda on the 1-month horizon', () => {
    const schedule = QUICK_ACTIONS.find((action) => action.id === 'scheduled-payments');
    expect(schedule?.route).toBe('/schedule');
    expect(schedule?.queryParams).toEqual({ horizon: '1m' });
  });
});

describe('isQuickActionList', () => {
  const all = [...DEFAULT_QUICK_ACTION_IDS];

  it('accepts the full list, subsets and the empty list', () => {
    expect(isQuickActionList(all)).toBe(true);
    expect(isQuickActionList(['record-transaction'])).toBe(true);
    expect(isQuickActionList([])).toBe(true);
  });

  it('rejects non-arrays, unknown ids, duplicates and non-strings', () => {
    expect(isQuickActionList('record-transaction')).toBe(false);
    expect(isQuickActionList(null)).toBe(false);
    expect(isQuickActionList({ x: 1 })).toBe(false);
    expect(isQuickActionList([...all, 'nope'])).toBe(false);
    expect(isQuickActionList(['record-transaction', 'record-transaction'])).toBe(false);
    expect(isQuickActionList([1, 2])).toBe(false);
  });
});