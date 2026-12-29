import { TranslationKey } from './i18n';

/**
 * A sidebar navigation entry. The label is an i18n key (never hardcoded) and
 * the icon is a **qualified entity-icon id** (Task 016 catalogue, e.g.
 * `navigation:accounts`) rendered through `<xm-icon>` — the shell never
 * touches file paths.
 */
export interface NavItem {
  /** Section id used for the breadcrumb label map. */
  readonly id: string;
  readonly route: string;
  /** Entity-catalogue id (`navigation:*`); unknown ids fall back to generic. */
  readonly icon: string;
  readonly labelKey: TranslationKey;
  /** Shown only in development mode (UI Gallery). */
  readonly devOnly?: boolean;
}

/**
 * The sidebar navigation model: a *main* group holding the product
 * sections (Dashboard → Impostazioni) and a *tools* group holding the
 * schema explorer and the development-only UI gallery.
 *
 * The sections themselves are placeholder pages until their feature tasks
 * (006–012) implement them; the shell, icons and i18n keys are the reusable
 * base the later tasks extend.
 */
export const MAIN_NAV_ITEMS: readonly NavItem[] = [
  { id: 'dashboard', route: '/dashboard', icon: 'navigation:dashboard', labelKey: 'nav.dashboard' },
  { id: 'accounts', route: '/accounts', icon: 'navigation:accounts', labelKey: 'nav.accounts' },
  {
    id: 'transactions',
    route: '/transactions',
    icon: 'navigation:transactions',
    labelKey: 'nav.transactions',
  },
  { id: 'investments', route: '/investments', icon: 'navigation:investments', labelKey: 'nav.investments' },
  { id: 'portfolio', route: '/portfolio', icon: 'investment:portfolio', labelKey: 'nav.portfolio' },
  { id: 'schedule', route: '/schedule', icon: 'navigation:calendar', labelKey: 'nav.schedule' },
  { id: 'budget', route: '/budget', icon: 'navigation:budgets', labelKey: 'nav.budget' },
  { id: 'reports', route: '/reports', icon: 'navigation:reports', labelKey: 'nav.reports' },
  { id: 'settings', route: '/settings', icon: 'navigation:settings', labelKey: 'nav.settings' },
] as const;

// Documented gaps (Task 016): the catalogue has no schema/database
// pictogram and no palette pictogram — both tool entries use the
// generic fallback until the package grows them.
export const TOOLS_NAV_ITEMS: readonly NavItem[] = [
  // Issue #1: the permanent «import at any time» action (the first-run
  // card on the dashboard carries the shortcut too).
  { id: 'import', route: '/import', icon: 'entity:import', labelKey: 'nav.import' },
  { id: 'categories', route: '/categories', icon: 'entity:category', labelKey: 'nav.categories' },
  { id: 'explorer', route: '/explorer', icon: 'navigation:generic', labelKey: 'nav.explorer' },
  { id: 'ui-gallery', route: '/ui-gallery', icon: 'navigation:generic', labelKey: 'nav.gallery', devOnly: true },
] as const;

/** First path segment → its human label key, for the breadcrumb trail. */
export const CRUMB_LABEL_KEYS: Readonly<Record<string, TranslationKey>> = {
  ...Object.fromEntries(
    [...MAIN_NAV_ITEMS, ...TOOLS_NAV_ITEMS].map((item) => [item.id, item.labelKey]),
  ),
};