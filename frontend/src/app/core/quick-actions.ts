import { TranslationKey } from './i18n';

/**
 * Frequent operations (issue #13): the dashboard's shortcut card. The
 * registry is a PURE module (the report-catalog precedent) — labels and
 * descriptions are typed i18n keys, destinations are route + query
 * params, and a shortcut never posts anything by itself: it opens the
 * relevant form or filtered view, preserving the normal confirmation
 * and validation steps.
 *
 * "Reconcile an account" is the documented mapping gap (the acceptance
 * asks to identify missing destination flows explicitly): the guided
 * reconciliation sessions are deferred (REC-001), so the shortcut opens
 * the account register — the flow Money's reconciliation starts from.
 */
export type QuickActionId =
  | 'record-transaction'
  | 'reconcile-account'
  | 'scheduled-payments'
  | 'spending-report';

export interface QuickAction {
  readonly id: QuickActionId;
  readonly labelKey: TranslationKey;
  readonly descriptionKey: TranslationKey;
  /** The destination route (a page, never an action). */
  readonly route: string;
  /** Query params for the destination, when the flow needs them. */
  readonly queryParams?: Record<string, string | number>;
}

/** Canonical order of the supported actions — the customize dialog's. */
export const QUICK_ACTIONS: readonly QuickAction[] = [
  {
    id: 'record-transaction',
    labelKey: 'overview.quickActions.record.label',
    descriptionKey: 'overview.quickActions.record.desc',
    // `?new=1` auto-opens the entry dialog on the register (the
    // schedule prefill pattern) — the dialog IS the form: deposits
    // and cheques are ordinary transactions, recorded with a sign.
    route: '/transactions',
    queryParams: { new: '1' },
  },
  {
    id: 'reconcile-account',
    labelKey: 'overview.quickActions.reconcile.label',
    descriptionKey: 'overview.quickActions.reconcile.desc',
    route: '/transactions',
  },
  {
    id: 'scheduled-payments',
    labelKey: 'overview.quickActions.schedule.label',
    descriptionKey: 'overview.quickActions.schedule.desc',
    // Issue #32 direct access: the agenda opens on the acceptance's
    // «entro 1 mese» horizon (the page reads `?horizon=` once).
    route: '/schedule',
    queryParams: { horizon: '1m' },
  },
  {
    id: 'spending-report',
    labelKey: 'overview.quickActions.report.label',
    descriptionKey: 'overview.quickActions.report.desc',
    route: '/reports',
    queryParams: { report: 'spending-category' },
  },
];

/** The default selection: every supported action, in registry order. */
export const DEFAULT_QUICK_ACTION_IDS: readonly QuickActionId[] = QUICK_ACTIONS.map(
  (action) => action.id,
);

/**
 * The persistedSignal validator (the register-columns pattern: shape +
 * membership + uniqueness, so a hand-edited or stale entry falls back
 * to the default instead of breaking the card). A PARTIAL selection is
 * valid — an empty list renders the card's empty state.
 */
export function isQuickActionList(value: unknown): value is QuickActionId[] {
  if (!Array.isArray(value)) return false;
  const known: readonly string[] = DEFAULT_QUICK_ACTION_IDS;
  if (!value.every((id) => typeof id === 'string' && known.includes(id))) return false;
  return new Set(value).size === value.length;
}