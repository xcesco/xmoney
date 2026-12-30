// ---------------------------------------------------------------------------
// The «Spese personali» grouped transaction lists (issue #22 / T05).
//
// Pure contracts, unit-tested without TestBed (the #26 sortHelpers and
// the #21 sortAccounts precedent): the direction filter, the Money sign
// convention (income positive, expenses ≤ 0, net the raw sum — the fold
// parity of issue #19), the category hierarchy ordering and the
// page-level group interleaving. The component owns the requests; this
// module owns every fold-time decision.
// ---------------------------------------------------------------------------

import {
  type OwnedCategory,
  type OwnedTransaction,
} from './models';

/** The direction filter of the grouped lists: «all» keeps zero-amount
 * rows too (a zero is neither an income nor an expense). */
export type SpendingDirection = 'all' | 'income' | 'expense';

/** The grouping axis of the grouped lists (issue #22's entries 3/4);
 * entry 5 («Operazioni conto») is a flat list and carries no axis. */
export type SpendingAxis = 'category' | 'payee';

/** Money's sign convention over one row set (the fold parity of
 * issue #19): income sums the positives, expenses the negatives and
 * stays ≤ 0, net the raw sum. */
export interface SpendingTotals {
  readonly operations: number;
  readonly income: number;
  readonly expenses: number;
  readonly net: number;
}

/** One group of the grouped list: the rows plus its own subtotal set
 * and — when every row shares one currency — the ISO code the
 * subtotal formats in (mixed currencies format as plain decimals,
 * the #26 dialog's rule). */
export interface SpendingGroup {
  /** The grouping handle (`null` = the bucket group). */
  readonly key: number | null;
  readonly label: string;
  /** The ancestor names joined with « / » (category children only —
   * the #31 breadcrumb precedent). */
  readonly breadcrumb: string | null;
  readonly operations: number;
  readonly income: number;
  readonly expenses: number;
  readonly net: number;
  readonly currencyIso: string | null;
  readonly rows: readonly OwnedTransaction[];
}

/** A rendered block of the grouped list: a group heading or one of
 * its rows, in page order (the heading rides the first row of its
 * group ON the page — a group spanning pages re-heads every page). */
export type SpendingBlock =
  | { readonly kind: 'group'; readonly group: SpendingGroup }
  | { readonly kind: 'row'; readonly row: OwnedTransaction };

/** The direction filter: «income» keeps the positive amounts,
 * «expense» the negatives, «all» every row (zero amounts only under
 * «all» — a zero is neither). */
export function filterByDirection(
  rows: readonly OwnedTransaction[],
  direction: SpendingDirection,
): OwnedTransaction[] {
  if (direction === 'all') return [...rows];
  return rows.filter((row) =>
    direction === 'income' ? row.amount > 0 : row.amount < 0,
  );
}

/** The sign-convention totals of one row set (the fold parity). */
export function sumTotals(rows: readonly OwnedTransaction[]): SpendingTotals {
  let income = 0;
  let expenses = 0;
  let net = 0;
  for (const row of rows) {
    net += row.amount;
    if (row.amount > 0) income += row.amount;
    else if (row.amount < 0) expenses += row.amount;
  }
  return { operations: rows.length, income, expenses, net };
}

/** The share of one part over a whole: `null` when the whole is zero
 * (the defined-denominator clause — a zero denominator renders
 * «—», never a divide-by-zero). Both arguments keep their sign: the
 * activity table passes expenses-over-expenses (≤ 0 / ≤ 0). A zero
 * numerator normalises to +0 — `0 / -110` is `-0` in IEEE-754 and
 * V8's Intl renders it «-0,0 %». */
export function sharePercent(part: number, whole: number): number | null {
  if (whole === 0) return null;
  return part === 0 ? 0 : part / whole;
}

/** The rows' transfer count (issue #22's «identify them separately
 * from spending»: a row is a transfer leg when it carries the
 * counterpart link). */
export function transferCount(rows: readonly OwnedTransaction[]): number {
  return rows.reduce((count, row) => (row.transfer !== null ? count + 1 : count), 0);
}

/** The single-currency rule of one row set: one distinct ISO code →
 * that code; mixed or empty → null (plain-decimal subtotals). */
function singleCurrencyIso(
  rows: readonly OwnedTransaction[],
): string | null {
  const isos = new Set(rows.map((row) => row.currency_iso));
  return isos.size === 1 ? (isos.values().next().value ?? null) : null;
}

interface CategoryNode {
  readonly category: OwnedCategory;
  readonly ancestors: readonly OwnedCategory[];
}

/** The ancestor chain of every category (orphan promotion: a category
 * whose parent is missing from the list behaves as a root — the #28
 * tree rule). Returns a map keyed by the category id. */
function categoryChainMap(
  categories: readonly OwnedCategory[],
): Map<number, CategoryNode> {
  const byId = new Map<number, OwnedCategory>();
  for (const category of categories) byId.set(category.id, category);
  const nodes = new Map<number, CategoryNode>();
  const walk = (category: OwnedCategory, seen: ReadonlySet<number>): CategoryNode => {
    const parent =
      category.parent_id !== null ? byId.get(category.parent_id) : undefined;
    const ancestors =
      parent === undefined || seen.has(parent.id)
        ? []
        : [...walk(parent, new Set([...seen, parent.id])).ancestors, parent];
    return { category, ancestors };
  };
  for (const category of categories) {
    nodes.set(category.id, walk(category, new Set([category.id])));
  }
  return nodes;
}

/** The breadcrumb of a category node (« / »-joined ancestor names,
 * null at the root or without a chain). */
function breadcrumbOf(node: CategoryNode | undefined): string | null {
  if (node === undefined || node.ancestors.length === 0) return null;
  return node.ancestors.map((ancestor) => ancestor.name).join(' / ');
}

/** Groups the rows on one axis, in the module's fixed order:
 *
 * - category axis: **depth-first over the category tree** — roots by
 *   name (NOCASE), then each root's children recursively (the
 *   hierarchy the issue asks for); categories missing from the tree
 *   land after the roots, by name; the uncategorised bucket last.
 * - payee axis: name ascending (NOCASE), the unassigned bucket last.
 *
 * Only keys present in the rows produce a group; the rows inside a
 * group keep their input order (the caller sorts first — the
 * register's date-descending order). */
export function buildSpendingGroups(
  rows: readonly OwnedTransaction[],
  axis: SpendingAxis,
  categories: readonly OwnedCategory[],
  nullLabel: string,
): SpendingGroup[] {
  const buckets = new Map<number | null, OwnedTransaction[]>();
  for (const row of rows) {
    const key = axis === 'category' ? row.category_id : row.payee_id;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(row);
    else buckets.set(key, [row]);
  }

  const groupOf = (key: number | null, label: string, breadcrumb: string | null): SpendingGroup => {
    const members = buckets.get(key) ?? [];
    const totals = sumTotals(members);
    return {
      key,
      label,
      breadcrumb,
      ...totals,
      currencyIso: singleCurrencyIso(members),
      rows: members,
    };
  };

  if (axis === 'payee') {
    const named = new Map<number, string>();
    for (const row of rows) {
      if (row.payee_id !== null && !named.has(row.payee_id)) {
        named.set(row.payee_id, row.payee_name ?? `#${row.payee_id}`);
      }
    }
    const order = [...named.entries()].sort((a, b) =>
      a[1].toLowerCase() === b[1].toLowerCase()
        ? a[0] - b[0]
        : a[1].toLowerCase() < b[1].toLowerCase()
          ? -1
          : 1,
    );
    const groups = order.map(([id, name]) => groupOf(id, name, null));
    if (buckets.has(null)) groups.push(groupOf(null, nullLabel, null));
    return groups;
  }

  // -- the category axis ----------------------------------------------------
  const chains = categoryChainMap(categories);
  const childrenOf = new Map<number, OwnedCategory[]>();
  for (const category of categories) {
    if (category.parent_id === null) continue;
    const siblings = childrenOf.get(category.parent_id);
    if (siblings) siblings.push(category);
    else childrenOf.set(category.parent_id, [category]);
  }
  const present = new Set<number>();
  for (const key of buckets.keys()) {
    if (key !== null) present.add(key);
  }
  const groups: SpendingGroup[] = [];
  const emitGroup = (category: OwnedCategory): void => {
    groups.push(groupOf(category.id, category.name, breadcrumbOf(chains.get(category.id))));
  };
  // Depth-first over the whole tree (a present node under an absent
  // parent still rides its parent's slot — the hierarchy the issue
  // asks for, not a flat list): roots by name, then their children.
  const visited = new Set<number>();
  const walk = (category: OwnedCategory): void => {
    if (visited.has(category.id)) return; // cycle guard
    visited.add(category.id);
    if (present.has(category.id)) emitGroup(category);
    for (const child of childrenOf.get(category.id) ?? []) walk(child);
  };
  const byName = (a: OwnedCategory, b: OwnedCategory): number =>
    a.name.toLowerCase() === b.name.toLowerCase()
      ? a.id - b.id
      : a.name.toLowerCase() < b.name.toLowerCase()
        ? -1
        : 1;
  for (const root of categories
    .filter((category) => category.parent_id === null)
    .sort(byName)) {
    walk(root);
  }
  // Orphan promotion (#28 rule): a category whose parent is missing
  // from the list walks as a root, by name.
  for (const orphan of categories
    .filter(
      (category) =>
        category.parent_id !== null && !visited.has(category.id),
    )
    .sort(byName)) {
    walk(orphan);
  }
  // Stale handles the tree does not know at all: after the tree, by
  // the row's own name, then the id tie-breaker (deterministic).
  for (const id of [...present].filter((id) => !visited.has(id)).sort((a, b) => {
    const an = rows.find((row) => row.category_id === a)?.category_name ?? '';
    const bn = rows.find((row) => row.category_id === b)?.category_name ?? '';
    return an.toLowerCase() === bn.toLowerCase() ? a - b : an.toLowerCase() < bn.toLowerCase() ? -1 : 1;
  })) {
    const row = rows.find((candidate) => candidate.category_id === id);
    groups.push(groupOf(id, row?.category_name ?? `#${id}`, null));
  }
  if (buckets.has(null)) groups.push(groupOf(null, nullLabel, null));
  return groups;
}

/** The page's render blocks: a group heading before the FIRST row of
 * its group on the page (a group spanning pages re-heads — the
 * heading carries the full-set subtotal, never the page's partial
 * one). `groups` must be in the same order as the rows' grouping. */
export function interleaveGroups(
  pageRows: readonly OwnedTransaction[],
  groups: readonly SpendingGroup[],
  axis: SpendingAxis,
): SpendingBlock[] {
  const keyOf = (row: OwnedTransaction): number | null =>
    axis === 'category' ? row.category_id : row.payee_id;
  const blocks: SpendingBlock[] = [];
  let current: number | null | undefined;
  for (const row of pageRows) {
    const key = keyOf(row);
    if (key !== current) {
      const group = groups.find((candidate) => candidate.key === key);
      if (group) blocks.push({ kind: 'group', group });
      current = key;
    }
    blocks.push({ kind: 'row', row });
  }
  return blocks;
}