/**
 * The report catalog (issue #18): the typed registry behind the
 * /reports page's grouped menu («Spese personali / Disponibilità /
 * Rendiconti mensili / Preferiti»), the deep-link targets Home #13
 * («spending-by-category») and #16 (detailed reports) consume, and
 * the pure favourite/period logic. Favourite snapshots keep their
 * **preset** (not resolved dates) so relative windows roll forward
 * on reopen; custom dates stay absolute. Pure by contract — every
 * function here is unit-tested without a component (the `period.ts`
 * precedent: the caller passes `today`).
 */

import { TranslationKey } from './i18n';
import { ReportGroupBy } from './models';
import { periodRange } from './period';

/** One of the acceptance's four menu groups. `favorites` is dynamic
 * (user-saved); the other three are static registry groups. */
export type ReportGroupId = 'spending' | 'availability' | 'monthly' | 'favorites';

/** The view an entry opens: the annual table, the flow report, the
 * monthly statement (issue #24: the archive + the month-over-month
 * comparison), the position/balances pair (issue #19's two report
 * families), the net-worth snapshot + month-end history (issue #20)
 * or the three account reports (issue #21: grouped balances,
 * per-account history, the account detail table or the four #23
 * entries (the cash-flow grid, the income/expense comparison and
 * the two budget views). */
export type ReportView =
  | 'annual'
  | 'activity'
  | 'statement'
  | 'spendlist'
  | 'position'
  | 'networth'
  | 'nwhistory'
  | 'acctbalances'
  | 'acchistory'
  | 'accdetails'
  | 'cashflow'
  | 'incomeexpense'
  | 'budget'
  | 'budgetvariance';

/** A flow report's period: the manual inclusive range or a relative
 * preset. `custom` keeps whatever the date inputs hold. */
export type PeriodPreset = 'custom' | 'last12m' | 'ytd';

/** One catalog entry: a menu item with its deep-link id, the view it
 * opens and (activity entries) the controls it presets. */
export interface CatalogEntry {
  readonly id: string;
  readonly group: Exclude<ReportGroupId, 'favorites'>;
  readonly view: ReportView;
  readonly titleKey: TranslationKey;
  readonly descriptionKey: TranslationKey;
  /** A Material Symbols ligature — the D13 split: UI actions wear
   * ligatures, semantic entities wear the icon catalogue. */
  readonly icon: string;
  /** Activity entries: the grouping axis the entry presets. */
  readonly groupBy?: ReportGroupBy;
  /** Activity entries: the period preset the entry presets. */
  readonly preset?: Exclude<PeriodPreset, 'custom'>;
}

/** The registry. Ids are the deep-link contract (`?report=<id>`) —
 * #13 links «spending-by-category», #16 links the detailed reports;
 * renaming an id is a breaking change for both. */
export const CATALOG: readonly CatalogEntry[] = [
  {
    id: 'spending-category',
    group: 'spending',
    view: 'activity',
    titleKey: 'reports.catalog.destinations.title',
    descriptionKey: 'reports.catalog.destinations.description',
    icon: 'pie_chart',
    groupBy: 'category',
    preset: 'last12m',
  },
  {
    id: 'spending-payee',
    group: 'spending',
    view: 'activity',
    titleKey: 'reports.catalog.breakdown.title',
    descriptionKey: 'reports.catalog.breakdown.description',
    icon: 'receipt_long',
    groupBy: 'payee',
    preset: 'last12m',
  },
  {
    id: 'spend-by-category',
    group: 'spending',
    view: 'spendlist',
    titleKey: 'reports.catalog.spendByCategory.title',
    descriptionKey: 'reports.catalog.spendByCategory.description',
    icon: 'category',
    groupBy: 'category',
  },
  {
    id: 'spend-by-payee',
    group: 'spending',
    view: 'spendlist',
    titleKey: 'reports.catalog.spendByPayee.title',
    descriptionKey: 'reports.catalog.spendByPayee.description',
    icon: 'sell',
    groupBy: 'payee',
  },
  {
    id: 'account-operations',
    group: 'spending',
    view: 'spendlist',
    titleKey: 'reports.catalog.accountOperations.title',
    descriptionKey: 'reports.catalog.accountOperations.description',
    icon: 'list_alt',
  },
  {
    id: 'cash-flow',
    group: 'spending',
    view: 'cashflow',
    titleKey: 'reports.catalog.cashFlow.title',
    descriptionKey: 'reports.catalog.cashFlow.description',
    icon: 'water',
    preset: 'last12m',
  },
  {
    id: 'income-expense',
    group: 'spending',
    view: 'incomeexpense',
    titleKey: 'reports.catalog.incomeExpense.title',
    descriptionKey: 'reports.catalog.incomeExpense.description',
    icon: 'compare_arrows',
    preset: 'last12m',
  },
  {
    id: 'budget-personal',
    group: 'spending',
    view: 'budget',
    titleKey: 'reports.catalog.budgetPersonal.title',
    descriptionKey: 'reports.catalog.budgetPersonal.description',
    icon: 'wallet',
  },
  {
    id: 'budget-variance',
    group: 'spending',
    view: 'budgetvariance',
    titleKey: 'reports.catalog.budgetVariance.title',
    descriptionKey: 'reports.catalog.budgetVariance.description',
    icon: 'balance',
  },
  {
    id: 'balances',
    group: 'availability',
    view: 'position',
    titleKey: 'reports.catalog.balances.title',
    descriptionKey: 'reports.catalog.balances.description',
    icon: 'account_balance',
  },
  {
    id: 'net-worth',
    group: 'availability',
    view: 'networth',
    titleKey: 'reports.catalog.netWorth.title',
    descriptionKey: 'reports.catalog.netWorth.description',
    icon: 'savings',
  },
  {
    id: 'net-worth-history',
    group: 'availability',
    view: 'nwhistory',
    titleKey: 'reports.catalog.netWorthHistory.title',
    descriptionKey: 'reports.catalog.netWorthHistory.description',
    icon: 'trending_up',
  },
  {
    id: 'account-balances',
    group: 'availability',
    view: 'acctbalances',
    titleKey: 'reports.catalog.accountBalances.title',
    descriptionKey: 'reports.catalog.accountBalances.description',
    icon: 'account_balance_wallet',
  },
  {
    id: 'account-history',
    group: 'availability',
    view: 'acchistory',
    titleKey: 'reports.catalog.accountHistory.title',
    descriptionKey: 'reports.catalog.accountHistory.description',
    icon: 'show_chart',
  },
  {
    id: 'account-details',
    group: 'availability',
    view: 'accdetails',
    titleKey: 'reports.catalog.accountDetails.title',
    descriptionKey: 'reports.catalog.accountDetails.description',
    icon: 'table_chart',
  },
  {
    id: 'monthly',
    group: 'monthly',
    view: 'statement',
    titleKey: 'reports.catalog.monthly.title',
    descriptionKey: 'reports.catalog.monthly.description',
    icon: 'calendar_month',
  },
  {
    id: 'annual',
    group: 'monthly',
    view: 'annual',
    titleKey: 'reports.catalog.annual.title',
    descriptionKey: 'reports.catalog.annual.description',
    icon: 'assessment',
  },
];

/** The entry an unknown/stale id resolves to (deep links and
 * persisted selections survive catalog edits — issue #20+ adds
 * entries, never removes ids). */
export const DEFAULT_ENTRY_ID = 'annual';

/** The group headings in display order (the favourites heading is
 * rendered only while favourites exist). */
export const GROUP_HEADINGS: ReadonlyArray<{
  id: ReportGroupId;
  titleKey: TranslationKey;
}> = [
  { id: 'spending', titleKey: 'reports.group.spending' },
  { id: 'availability', titleKey: 'reports.group.availability' },
  { id: 'monthly', titleKey: 'reports.group.monthly' },
  { id: 'favorites', titleKey: 'reports.group.favorites' },
];

// ---------------------------------------------------------------------------
// Favourites
// ---------------------------------------------------------------------------

/** A saved favourite: a named snapshot of one view's controls. The
 * period keeps its **preset** so relative windows roll forward when
 * the favourite is reopened; custom dates stay as saved. */
export interface FavoriteReport {
  readonly id: string;
  readonly name: string;
  /** The catalog entry the favourite reopens. */
  readonly entryId: string;
  readonly preset?: PeriodPreset;
  readonly from?: string;
  readonly to?: string;
  readonly groupBy?: ReportGroupBy;
  readonly account?: number;
  readonly category?: number;
  readonly payee?: number;
  readonly asOf?: string;
  readonly baseCurrency?: number;
}

/** The persistedSignal validator (the register-columns pattern:
 * shape + membership, so a hand-edited or stale entry falls back to
 * the default instead of breaking the page). */
export function isFavorite(value: unknown): value is FavoriteReport {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (typeof record['id'] !== 'string' || record['id'].length === 0) return false;
  if (typeof record['name'] !== 'string' || record['name'].length === 0) return false;
  if (typeof record['entryId'] !== 'string' || record['entryId'].length === 0) return false;
  for (const key of ['account', 'category', 'payee', 'baseCurrency'] as const) {
    const field = record[key];
    if (field !== undefined && typeof field !== 'number') return false;
  }
  return true;
}

export function isFavoriteList(value: unknown): value is FavoriteReport[] {
  return Array.isArray(value) && value.every(isFavorite);
}

/** A fresh favourite id (unique per save; the validator only
 * requires a non-empty string). */
export function newFavoriteId(): string {
  return `fav-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// ---------------------------------------------------------------------------
// View state
// ---------------------------------------------------------------------------

/** The full control state one selection/favourite application owns. */
export interface ViewState {
  readonly view: ReportView;
  readonly groupBy: ReportGroupBy;
  readonly preset: PeriodPreset;
  /** `''` = open start (the manual range inputs' empty value). */
  readonly from: string;
  /** `''` = open end. */
  readonly to: string;
  readonly account: number | null;
  readonly category: number | null;
  readonly payee: number | null;
  readonly asOf: string;
  readonly baseCurrency: number | null;
}

function findEntry(id: string): CatalogEntry | undefined {
  return CATALOG.find((candidate) => candidate.id === id);
}

/** The catalog entry an id resolves to: a favourite maps through its
 * `entryId`; unknown ids fall back to the default entry (the
 * registry invariant `DEFAULT_ENTRY_ID ∈ CATALOG` is pinned by the
 * spec). */
export function entryOf(id: string, favorites: readonly FavoriteReport[]): CatalogEntry {
  const favorite = favorites.find((candidate) => candidate.id === id);
  const target = favorite ? favorite.entryId : id;
  return findEntry(target) ?? findEntry(DEFAULT_ENTRY_ID) ?? CATALOG[0];
}

/** Whether an id is a known deep-link target (a catalog entry or a
 * favourite). Unknown ids fall back to the default selection. */
export function isKnownId(id: string, favorites: readonly FavoriteReport[]): boolean {
  return findEntry(id) !== undefined || favorites.some((fav) => fav.id === id);
}

/** The inclusive `[from, to]` window a relative preset covers over
 * `today` — the `period.ts` maths (month-anniversary clamping, the
 * January-1st YTD edge) reused verbatim. */
export function resolvePresetWindow(
  preset: Exclude<PeriodPreset, 'custom'>,
  today: string,
): { from: string; to: string } {
  const range = periodRange(preset === 'last12m' ? '1y' : 'ytd', today);
  // '1y' and 'ytd' never carry the null `from` (only 'max' does);
  // the fallback keeps the type honest if that ever changes.
  return { from: range.from ?? today, to: range.to };
}

/** The state an entry selection applies: its view/axis/preset, the
 * filters cleared, the page-level controls (as-of, base currency)
 * kept — opening a report from the menu is a clean open. */
export function entryViewState(
  entry: CatalogEntry,
  today: string,
  keep: { asOf: string; baseCurrency: number | null },
): ViewState {
  const window = entry.preset
    ? resolvePresetWindow(entry.preset, today)
    : { from: '', to: '' };
  return {
    view: entry.view,
    groupBy: entry.groupBy ?? 'month',
    preset: entry.preset ?? 'custom',
    from: window.from,
    to: window.to,
    account: null,
    category: null,
    payee: null,
    asOf: keep.asOf,
    baseCurrency: keep.baseCurrency,
  };
}

/** The state a favourite reopens: relative presets roll forward over
 * `today` (the acceptance's clause); custom dates stay as saved;
 * absent fields take the same defaults a fresh selection would. */
export function favoriteViewState(fav: FavoriteReport, today: string): ViewState {
  const entry = entryOf(fav.entryId, []);
  const preset = fav.preset ?? 'custom';
  const savedFrom = fav.from?.trim() ?? '';
  const savedTo = fav.to?.trim() ?? '';
  const window = preset === 'custom' ? { from: savedFrom, to: savedTo } : resolvePresetWindow(preset, today);
  const asOf = fav.asOf !== undefined && fav.asOf.trim().length > 0 ? fav.asOf.trim() : today;
  return {
    view: entry.view,
    groupBy: fav.groupBy ?? entry.groupBy ?? 'month',
    preset,
    from: window.from,
    to: window.to,
    account: fav.account ?? null,
    category: fav.category ?? null,
    payee: fav.payee ?? null,
    asOf,
    baseCurrency: fav.baseCurrency ?? null,
  };
}

/** The state one id (a catalog entry or a favourite) applies — the
 * single entry point the component uses on init, on menu selection
 * and on favourite reopen. */
export function resolveViewState(
  id: string,
  favorites: readonly FavoriteReport[],
  today: string,
  keep: { asOf: string; baseCurrency: number | null },
): ViewState {
  const favorite = favorites.find((candidate) => candidate.id === id);
  if (favorite) return favoriteViewState(favorite, today);
  return entryViewState(entryOf(id, favorites), today, keep);
}

// ---------------------------------------------------------------------------
// Chart support (the monthly axis only — a line chart over category
// rows would be a bar chart in disguise)
// ---------------------------------------------------------------------------

/** The minimal shape `monthChartPoints` reads — the component passes
 * full `ReportActivityRow`s, the spec hand-builds these. */
export interface ReportActivityRowLike {
  readonly period: string | null;
  readonly income: number;
  readonly expenses: number;
}

/** One chart point per month-axis row: the month's first day (the
 * chart's x-axis dates are full ISO dates) and the picked figure.
 * Rows without a period never reach here — the component guards on
 * the response's `group_by === 'month'`. */
export function monthChartPoints(
  rows: readonly ReportActivityRowLike[],
  pick: (row: ReportActivityRowLike) => number,
): Array<{ date: string; value: number }> {
  const points: Array<{ date: string; value: number }> = [];
  for (const row of rows) {
    if (row.period === null) continue;
    points.push({ date: `${row.period}-01`, value: pick(row) });
  }
  return points;
}

// ---------------------------------------------------------------------------
// The rendered menu
// ---------------------------------------------------------------------------

/** A rendered menu item (the component translates the registry
 * entries and appends the favourites). */
export interface CatalogItem {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly icon: string;
  readonly isFavorite: boolean;
  readonly favorite: FavoriteReport | null;
  readonly active: boolean;
}

/** A rendered catalog group. */
export interface CatalogGroup {
  readonly id: ReportGroupId;
  readonly titleKey: TranslationKey;
  readonly items: readonly CatalogItem[];
}

/** Builds the page's menu: the static entries per group heading, the
 * favourites appended under «Preferiti», and **empty groups dropped**
 * (the acceptance's "do not expose empty menu sections" — the
 * favourites group is invisible until the first save). Pure: the
 * caller supplies the translator (the component passes
 * `settings.t`, so a language switch re-renders). */
export function buildCatalogGroups(
  t: (key: TranslationKey, params?: Readonly<Record<string, string>>) => string,
  favorites: readonly FavoriteReport[],
  activeId: string,
): CatalogGroup[] {
  const groups: CatalogGroup[] = [];
  for (const heading of GROUP_HEADINGS) {
    const items: CatalogItem[] = [];
    for (const entry of CATALOG) {
      if (entry.group !== heading.id) continue;
      items.push({
        id: entry.id,
        title: t(entry.titleKey),
        description: t(entry.descriptionKey),
        icon: entry.icon,
        isFavorite: false,
        favorite: null,
        active: activeId === entry.id,
      });
    }
    if (heading.id === 'favorites') {
      for (const favorite of favorites) {
        const entry = entryOf(favorite.entryId, []);
        items.push({
          id: favorite.id,
          title: favorite.name,
          description: t('reports.favorites.entryHint', { title: t(entry.titleKey) }),
          icon: 'star',
          isFavorite: true,
          favorite,
          active: activeId === favorite.id,
        });
      }
    }
    if (items.length > 0) {
      groups.push({ id: heading.id, titleKey: heading.titleKey, items });
    }
  }
  return groups;
}