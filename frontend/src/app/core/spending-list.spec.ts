// The grouped spending lists' pure contracts (issue #22 / T05) —
// unit-tested without TestBed (the #26 sortHelpers and the #21
// sortAccounts precedent).

import { describe, expect, it } from 'vitest';

import {
  buildSpendingGroups,
  filterByDirection,
  interleaveGroups,
  sharePercent,
  sumTotals,
  transferCount,
  type SpendingAxis,
} from './spending-list';
import {
  type OwnedCategory,
  type OwnedTransaction,
} from './models';

// --- Fixtures -----------------------------------------------------------------

function tx(id: number, overrides: Partial<OwnedTransaction> = {}): OwnedTransaction {
  return {
    id,
    source_id: null,
    account_id: 1,
    account_name: 'Conto test',
    currency_iso: 'EUR',
    category_id: 12,
    category_name: 'Alimentari',
    payee_id: 21,
    payee_name: 'Supermercato',
    date: '2026-01-15',
    amount: -50,
    vat: null,
    memo: null,
    status: 'uncleared',
    transfer: null,
    classification_1_id: null,
    classification_2_id: null,
    ...overrides,
  };
}

function category(
  id: number,
  name: string,
  parentId: number | null = null,
): OwnedCategory {
  return {
    id,
    name,
    source_id: id,
    parent_id: parentId,
    level: parentId === null ? 0 : 1,
    tax: false,
    group_id: null,
    transaction_count: 0,
  };
}

// --- filterByDirection ----------------------------------------------------------

describe('filterByDirection', () => {
  const rows = [
    tx(1, { amount: 100 }),
    tx(2, { amount: -50 }),
    tx(3, { amount: 0 }),
  ];

  it('keeps everything under «all» — a zero is neither income nor expense', () => {
    expect(filterByDirection(rows, 'all').map((row) => row.id)).toEqual([1, 2, 3]);
  });

  it('keeps the positive amounts under «income»', () => {
    expect(filterByDirection(rows, 'income').map((row) => row.id)).toEqual([1]);
  });

  it('keeps the negative amounts under «expense»', () => {
    expect(filterByDirection(rows, 'expense').map((row) => row.id)).toEqual([2]);
  });

  it('never mutates the input', () => {
    const input = [tx(1)];
    filterByDirection(input, 'all').push(tx(2));
    expect(input).toHaveLength(1);
  });
});

// --- sumTotals --------------------------------------------------------------------

describe('sumTotals', () => {
  it('applies the fold parity: income positive, expenses ≤ 0, net the raw sum', () => {
    const totals = sumTotals([
      tx(1, { amount: 100 }),
      tx(2, { amount: -50 }),
      tx(3, { amount: -25 }),
    ]);
    expect(totals).toEqual({ operations: 3, income: 100, expenses: -75, net: 25 });
  });

  it('counts an empty set as zero (the honest empty state)', () => {
    expect(sumTotals([])).toEqual({ operations: 0, income: 0, expenses: 0, net: 0 });
  });
});

// --- sharePercent ------------------------------------------------------------------

describe('sharePercent', () => {
  it('divides the part by the whole (signs kept: expenses ≤ 0 over ≤ 0)', () => {
    expect(sharePercent(-110, -440)).toBeCloseTo(0.25);
  });

  it('yields null on a zero denominator (the defined-denominator clause)', () => {
    expect(sharePercent(-110, 0)).toBeNull();
  });

  it('normalises a zero numerator to +0 (V8 would render «-0,0 %»)', () => {
    expect(Object.is(sharePercent(0, -110), 0)).toBe(true);
  });
});

// --- transferCount ------------------------------------------------------------------

describe('transferCount', () => {
  it('counts the rows carrying the counterpart link', () => {
    const rows = [
      tx(1, { transfer: { transaction_id: 2, account_name: 'Altro conto' } }),
      tx(2),
    ];
    expect(transferCount(rows)).toBe(1);
  });
});

// --- buildSpendingGroups: payee axis ------------------------------------------------

describe('buildSpendingGroups (payee axis)', () => {
  const rows = [
    tx(1, { payee_id: 22, payee_name: 'Zara' }),
    tx(2, { payee_id: 21, payee_name: 'Alimentari' }),
    tx(3, { payee_id: null, payee_name: null }),
  ];

  it('orders the named payees by name (NOCASE) and puts the unassigned bucket last', () => {
    const groups = buildSpendingGroups(rows, 'payee', [], 'Senza controparte');
    expect(groups.map((group) => group.key)).toEqual([21, 22, null]);
    expect(groups[2].label).toBe('Senza controparte');
    expect(groups[0].breadcrumb).toBeNull();
  });

  it('carries the group subtotal set and the single-currency rule', () => {
    const mixed = [
      tx(1, { payee_id: 21, payee_name: 'Mercato', amount: -50, currency_iso: 'EUR' }),
      tx(2, { payee_id: 21, payee_name: 'Mercato', amount: -20, currency_iso: 'USD' }),
    ];
    const groups = buildSpendingGroups(mixed, 'payee', [], '—');
    expect(groups[0].operations).toBe(2);
    expect(groups[0].expenses).toBe(-70);
    // Mixed currencies: no ISO code (plain-decimal subtotals).
    expect(groups[0].currencyIso).toBeNull();
    expect(buildSpendingGroups([mixed[0]], 'payee', [], '—')[0].currencyIso).toBe('EUR');
  });

  it('falls back to a handle label when a named payee lost its name', () => {
    const groups = buildSpendingGroups(
      [tx(1, { payee_id: 30, payee_name: null })],
      'payee',
      [],
      '—',
    );
    expect(groups[0].label).toBe('#30');
  });
});

// --- buildSpendingGroups: category axis ----------------------------------------------

describe('buildSpendingGroups (category axis)', () => {
  const categories = [
    category(1, 'Spesa'),
    category(2, 'Alimentari', 1),
    category(3, 'Trasporti', 1),
    category(9, 'Stipendio'),
  ];

  it('walks the tree depth-first: roots by name, children under their parent', () => {
    const rows = [
      tx(1, { category_id: 2, category_name: 'Alimentari' }),
      tx(2, { category_id: 1, category_name: 'Spesa' }),
      tx(3, { category_id: 9, category_name: 'Stipendio' }),
      tx(4, { category_id: 3, category_name: 'Trasporti' }),
    ];
    const groups = buildSpendingGroups(rows, 'category', categories, '—');
    // Roots by name NOCASE ('spesa' < 'stipendio'), then each root's
    // children in tree order — the depth-first walk.
    expect(groups.map((group) => group.key)).toEqual([1, 2, 3, 9]);
    // The child carries its ancestor breadcrumb.
    expect(groups[1].label).toBe('Alimentari');
    expect(groups[1].breadcrumb).toBe('Spesa');
    expect(groups[0].breadcrumb).toBeNull();
  });

  it('promotes a child whose parent is missing from the list (the #28 rule)', () => {
    // Alimentari's parent (77) is NOT in the categories list: the
    // root walk never reaches it, the promotion loop walks it as a
    // root. Its breadcrumb stays null (the chain stops at the gap).
    const orphans = [
      category(1, 'Spesa'),
      category(3, 'Trasporti', 1),
      category(9, 'Stipendio'),
      category(2, 'Alimentari', 77),
    ];
    const rows = [tx(1, { category_id: 2, category_name: 'Alimentari' })];
    const groups = buildSpendingGroups(rows, 'category', orphans, '—');
    expect(groups.map((group) => group.key)).toEqual([2]);
    expect(groups[0].breadcrumb).toBeNull();
  });

  it('renders a present child under an absent-from-rows parent (the tree slot)', () => {
    const rows = [tx(1, { category_id: 2, category_name: 'Alimentari' })];
    const groups = buildSpendingGroups(rows, 'category', categories, '—');
    // Spesa (the parent) carries no rows: only Alimentari renders,
    // keeping its ancestor breadcrumb.
    expect(groups.map((group) => group.key)).toEqual([2]);
    expect(groups[0].breadcrumb).toBe('Spesa');
  });

  it('places a stale handle the tree does not know AFTER the tree, by name', () => {
    const rows = [
      tx(1, { category_id: 9, category_name: 'Stipendio' }),
      tx(2, { category_id: 77, category_name: 'Fantasia' }),
    ];
    const groups = buildSpendingGroups(rows, 'category', categories, '—');
    expect(groups.map((group) => group.key)).toEqual([9, 77]);
    expect(groups[1].label).toBe('Fantasia');
  });

  it('puts the uncategorised bucket last', () => {
    const rows = [tx(1, { category_id: null, category_name: null })];
    const groups = buildSpendingGroups(rows, 'category', categories, 'Senza categoria');
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBeNull();
    expect(groups[0].label).toBe('Senza categoria');
  });
});

// --- interleaveGroups -----------------------------------------------------------------

describe('interleaveGroups', () => {
  const axis: SpendingAxis = 'payee';
  const groups = buildSpendingGroups(
    [
      tx(1, { payee_id: 21, payee_name: 'Mercato' }),
      tx(2, { payee_id: 22, payee_name: 'Carrello' }),
    ],
    axis,
    [],
    '—',
  );

  it('heads every contiguous run with its group (a group spanning pages re-heads)', () => {
    const pageRows = [
      tx(1, { payee_id: 21 }),
      tx(2, { payee_id: 22 }),
      tx(3, { payee_id: 21 }),
    ];
    const blocks = interleaveGroups(pageRows, groups, axis);
    expect(blocks.map((block) => block.kind)).toEqual([
      'group',
      'row',
      'group',
      'row',
      'group',
      'row',
    ]);
    expect(blocks[0]).toMatchObject({ kind: 'group' });
    if (blocks[0].kind === 'group') {
      expect(blocks[0].group.label).toBe('Mercato');
    }
  });

  it('emits the rows untouched when no group matches their key', () => {
    const pageRows = [tx(9, { payee_id: 99, payee_name: 'Sconosciuto' })];
    const blocks = interleaveGroups(pageRows, groups, axis);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe('row');
  });
});