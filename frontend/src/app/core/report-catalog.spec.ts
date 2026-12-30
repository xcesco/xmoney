import { describe, expect, it } from 'vitest';

import {
  CATALOG,
  DEFAULT_ENTRY_ID,
  GROUP_HEADINGS,
  buildCatalogGroups,
  entryOf,
  entryViewState,
  favoriteViewState,
  isFavorite,
  isFavoriteList,
  isKnownId,
  monthChartPoints,
  newFavoriteId,
  resolvePresetWindow,
  resolveViewState,
  type CatalogEntry,
  type FavoriteReport,
  type ReportActivityRowLike,
} from './report-catalog';

/** The identity translator — the specs assert on the key itself (or
 * on the `{title}` interpolation), never on the copy. */
const t = (key: string, params?: Readonly<Record<string, string>>): string =>
  params === undefined ? key : `${key}(${JSON.stringify(params)})`;

function fav(overrides: Partial<FavoriteReport> = {}): FavoriteReport {
  return {
    id: 'fav-1',
    name: 'Le mie spese',
    entryId: 'spending-category',
    ...overrides,
  };
}

/** A minimal activity row for the chart-mapping tests. */
function row(period: string | null, income = 0, expenses = 0): ReportActivityRowLike {
  return { period, income, expenses };
}

describe('report catalog registry', () => {
  it('has unique ids and the default entry inside the registry', () => {
    const ids = CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(CATALOG.some((entry) => entry.id === DEFAULT_ENTRY_ID)).toBe(true);
  });

  it('pins the deep-link contract ids (issue #13, #16 and #20 targets)', () => {
    for (const id of [
      'spending-category',
      'spending-payee',
      'balances',
      'monthly',
      'annual',
      'net-worth',
      'net-worth-history',
    ]) {
      expect(CATALOG.some((entry) => entry.id === id)).toBe(true);
    }
  });

  it('carries a grouping axis and/or a preset on every activity entry', () => {
    for (const entry of CATALOG) {
      if (entry.view !== 'activity') continue;
      expect(entry.groupBy).toBeDefined();
      // A preset is optional (some entries open on the manual range).
    }
    expect(
      CATALOG.filter((entry) => entry.preset !== undefined).every(
        (entry) => entry.preset === 'last12m',
      ),
    ).toBe(true);
  });

  it('lists the four acceptance headings in display order', () => {
    expect(GROUP_HEADINGS.map((heading) => heading.id)).toEqual([
      'spending',
      'availability',
      'monthly',
      'favorites',
    ]);
  });
});

describe('resolvePresetWindow', () => {
  it('resolves the last-12-months window ending today', () => {
    expect(resolvePresetWindow('last12m', '2026-12-30')).toEqual({
      from: '2025-12-30',
      to: '2026-12-30',
    });
  });

  it('resolves the YTD window to January 1st', () => {
    expect(resolvePresetWindow('ytd', '2026-03-15')).toEqual({
      from: '2026-01-01',
      to: '2026-03-15',
    });
    // The January-1st edge: the window is the single day.
    expect(resolvePresetWindow('ytd', '2026-01-01')).toEqual({
      from: '2026-01-01',
      to: '2026-01-01',
    });
  });

  it('clamps the month anniversary on a leap-year edge (period.ts maths)', () => {
    // 2024-02-29 − 12 months: February 2023 has no 29th → 28th.
    expect(resolvePresetWindow('last12m', '2024-02-29')).toEqual({
      from: '2023-02-28',
      to: '2024-02-29',
    });
  });
});

describe('isFavorite / isFavoriteList', () => {
  it('accepts a well-formed favourite', () => {
    expect(isFavorite(fav())).toBe(true);
    expect(isFavorite(fav({ account: 1, baseCurrency: 43, asOf: '2026-12-30' }))).toBe(true);
  });

  it('rejects missing identity fields and wrong-typed filters', () => {
    expect(isFavorite({ ...fav(), id: '' })).toBe(false);
    expect(isFavorite({ ...fav(), name: '' })).toBe(false);
    expect(isFavorite({ ...fav(), entryId: '' })).toBe(false);
    expect(isFavorite(fav({ account: '1' as unknown as number }))).toBe(false);
    expect(isFavorite(null)).toBe(false);
    expect(isFavorite('fav-1')).toBe(false);
  });

  it('validates the whole persisted list', () => {
    expect(isFavoriteList([fav(), fav({ id: 'fav-2' })])).toBe(true);
    expect(isFavoriteList([])).toBe(true);
    expect(isFavoriteList([fav(), { id: 'x' }])).toBe(false);
    expect(isFavoriteList(fav())).toBe(false);
  });
});

describe('newFavoriteId', () => {
  it('produces distinct non-empty ids', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newFavoriteId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id.length).toBeGreaterThan(4);
  });
});

describe('entryOf / isKnownId', () => {
  it('resolves a catalog entry by id', () => {
    expect(entryOf('spending-payee', []).id).toBe('spending-payee');
  });

  it('maps a favourite through its entryId', () => {
    const entry = entryOf('fav-1', [fav({ entryId: 'monthly' })]);
    expect(entry.id).toBe('monthly');
  });

  it('falls back to the default entry on unknown ids', () => {
    expect(entryOf('nope', []).id).toBe(DEFAULT_ENTRY_ID);
    // A favourite pointing at a removed entry also falls back.
    expect(entryOf('fav-1', [fav({ entryId: 'ghost' })]).id).toBe(DEFAULT_ENTRY_ID);
  });

  it('knows both entry ids and favourite ids', () => {
    expect(isKnownId('annual', [])).toBe(true);
    expect(isKnownId('fav-1', [fav()])).toBe(true);
    expect(isKnownId('ghost', [fav()])).toBe(false);
  });
});

describe('entryViewState', () => {
  const keep = { asOf: '2026-12-30', baseCurrency: 43 };

  it('applies a spending entry: axis, preset, resolved window, filters cleared', () => {
    const state = entryViewState(entryOf('spending-category', []), '2026-12-30', keep);
    expect(state.view).toBe('activity');
    expect(state.groupBy).toBe('category');
    expect(state.preset).toBe('last12m');
    expect(state.from).toBe('2025-12-30');
    expect(state.to).toBe('2026-12-30');
    expect(state.account).toBeNull();
    expect(state.category).toBeNull();
    expect(state.payee).toBeNull();
    // Page-level controls survive the selection.
    expect(state.asOf).toBe('2026-12-30');
    expect(state.baseCurrency).toBe(43);
  });

  it('opens the monthly entry on the statement view (issue #24)', () => {
    const state = entryViewState(entryOf('monthly', []), '2026-12-30', keep);
    expect(state.view).toBe('statement');
    // The statement always folds by month over the open range.
    expect(state.groupBy).toBe('month');
    expect(state.preset).toBe('custom');
    expect(state.from).toBe('');
    expect(state.to).toBe('');
  });

  it('opens position/annual/net-worth entries on their own views', () => {
    expect(entryViewState(entryOf('balances', []), '2026-12-30', keep).view).toBe('position');
    expect(entryViewState(entryOf('annual', []), '2026-12-30', keep).view).toBe('annual');
    expect(entryViewState(entryOf('net-worth', []), '2026-12-30', keep).view).toBe('networth');
    expect(
      entryViewState(entryOf('net-worth-history', []), '2026-12-30', keep).view,
    ).toBe('nwhistory');
  });
});

describe('favoriteViewState', () => {
  it('rolls a relative preset forward over today', () => {
    // Saved a year ago: the saved dates are stale, the preset wins.
    const state = favoriteViewState(
      fav({ preset: 'last12m', from: '2024-01-01', to: '2024-12-31' }),
      '2026-12-30',
    );
    expect(state.preset).toBe('last12m');
    expect(state.from).toBe('2025-12-30');
    expect(state.to).toBe('2026-12-30');
  });

  it('keeps custom dates as saved', () => {
    const state = favoriteViewState(
      fav({ preset: 'custom', from: '2024-03-01', to: '2024-03-31' }),
      '2026-12-30',
    );
    expect(state.from).toBe('2024-03-01');
    expect(state.to).toBe('2024-03-31');
  });

  it('carries the saved filters and falls back on absent ones', () => {
    const state = favoriteViewState(
      fav({ account: 2, category: 5, payee: 7, asOf: '2026-06-01', baseCurrency: 43 }),
      '2026-12-30',
    );
    expect(state.account).toBe(2);
    expect(state.category).toBe(5);
    expect(state.payee).toBe(7);
    expect(state.asOf).toBe('2026-06-01');
    expect(state.baseCurrency).toBe(43);

    const bare = favoriteViewState(fav(), '2026-12-30');
    expect(bare.account).toBeNull();
    expect(bare.category).toBeNull();
    expect(bare.payee).toBeNull();
    expect(bare.asOf).toBe('2026-12-30');
    expect(bare.baseCurrency).toBeNull();
    // A blank asOf string is the same as absent.
    expect(favoriteViewState(fav({ asOf: '  ' }), '2026-12-30').asOf).toBe('2026-12-30');
  });

  it('takes the entry view and axis for a preset-less custom favourite', () => {
    const state = favoriteViewState(fav({ entryId: 'spending-payee' }), '2026-12-30');
    expect(state.view).toBe('activity');
    expect(state.groupBy).toBe('payee');
    expect(state.preset).toBe('custom');
    expect(state.from).toBe('');
    expect(state.to).toBe('');
  });
});

describe('resolveViewState', () => {
  const keep = { asOf: '2026-12-30', baseCurrency: null };

  it('routes a favourite id through favoriteViewState', () => {
    const state = resolveViewState('fav-1', [fav({ preset: 'ytd' })], '2026-12-30', keep);
    expect(state.preset).toBe('ytd');
    expect(state.from).toBe('2026-01-01');
  });

  it('routes an entry id through entryViewState', () => {
    const state = resolveViewState('spending-category', [], '2026-12-30', keep);
    expect(state.groupBy).toBe('category');
    expect(state.preset).toBe('last12m');
  });

  it('falls back to the default entry on an unknown id', () => {
    const state = resolveViewState('ghost', [], '2026-12-30', keep);
    expect(state.view).toBe('annual');
  });
});

describe('monthChartPoints', () => {
  it('maps rows to first-of-month points, skipping undated rows', () => {
    const points = monthChartPoints(
      [row('2026-01', 100, -40), row(null, 5, -5), row('2026-02', 200, -80)],
      (r) => r.income + r.expenses,
    );
    expect(points).toEqual([
      { date: '2026-01-01', value: 60 },
      { date: '2026-02-01', value: 120 },
    ]);
  });

  it('handles an empty ledger honestly', () => {
    expect(monthChartPoints([], (r) => r.income)).toEqual([]);
  });
});

describe('buildCatalogGroups', () => {
  it('drops the empty favourites group (the acceptance clause)', () => {
    const groups = buildCatalogGroups(t, [], 'annual');
    expect(groups.map((group) => group.id)).toEqual(['spending', 'availability', 'monthly']);
    expect(groups.flatMap((group) => group.items)).toHaveLength(17);
    // The issue-#20 entries and the three issue-#21 account reports
    // live under the availability heading; the three issue-#22
    // grouped spending lists join the spending heading — and the four
    // issue-#23 entries (cash flow, income vs expenses, the budget
    // pair) complete it.
    const availability = groups.find((group) => group.id === 'availability');
    expect(availability?.items.map((item) => item.id)).toContain('net-worth');
    expect(availability?.items.map((item) => item.id)).toContain('net-worth-history');
    expect(availability?.items.map((item) => item.id)).toContain('account-balances');
    expect(availability?.items.map((item) => item.id)).toContain('account-history');
    expect(availability?.items.map((item) => item.id)).toContain('account-details');
  });

  it('appends favourites under the favourites heading with the entry hint', () => {
    const groups = buildCatalogGroups(t, [fav({ name: 'Budget spese' })], 'annual');
    const favorites = groups.find((group) => group.id === 'favorites');
    expect(favorites).toBeDefined();
    expect(favorites?.items).toHaveLength(1);
    const item = favorites?.items[0];
    expect(item?.id).toBe('fav-1');
    expect(item?.title).toBe('Budget spese');
    expect(item?.icon).toBe('star');
    expect(item?.isFavorite).toBe(true);
    // The hint interpolates the entry's translated title.
    expect(item?.description).toContain('reports.favorites.entryHint');
    expect(item?.description).toContain('reports.catalog.destinations.title');
  });

  it('marks the active item and keeps the static groups intact', () => {
    const groups = buildCatalogGroups(t, [fav()], 'spending-category');
    const spending = groups.find((group) => group.id === 'spending');
    // The nine «Spese personali» entries: the five issue-#22 entries
    // keep their order, the four issue-#23 entries complete them.
    expect(spending?.items.map((item) => [item.id, item.active])).toEqual([
      ['spending-category', true],
      ['spending-payee', false],
      ['spend-by-category', false],
      ['spend-by-payee', false],
      ['account-operations', false],
      ['cash-flow', false],
      ['income-expense', false],
      ['budget-personal', false],
      ['budget-variance', false],
    ]);
  });
});

// The structural guard: every entry's group key is one of the
// non-favourites headings (a typo would silently drop the item).
describe('registry typing', () => {
  it('maps every entry onto a static heading', () => {
    const staticHeadings = GROUP_HEADINGS.filter((heading) => heading.id !== 'favorites').map(
      (heading) => heading.id,
    );
    for (const entry of CATALOG as readonly CatalogEntry[]) {
      expect(staticHeadings).toContain(entry.group);
    }
  });
});