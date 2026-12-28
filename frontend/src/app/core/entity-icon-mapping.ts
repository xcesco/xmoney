import { AccountKind, TransactionStatus } from './models';

/**
 * The semantic mapping between XMoney's *real* entity types and the
 * entity-icon catalogue (Task 016) — presentation level only: the
 * database and the API keep the type identifiers, never SVG paths.
 *
 * Rules:
 *   • every enum value of the migrated schema has exactly one entry
 *     (the `Record<>` types make exhaustiveness a compile error);
 *   • unknown / null values degrade to the catalogue fallback
 *     (`navigation:generic`) — never an error, never a guess;
 *   • the package's ids are *proposed* graphics, not a verified
 *     mapping of the Money schema: where the package lacks a pictogram
 *     (e.g. a generic "other" account, a distinct "cleared" state) the
 *     closest semantic wins and the gap is documented in the report.
 */

/** Fallback id — mirrors `FALLBACK_ICON_ID` without importing the service. */
const GENERIC = 'navigation:generic';

/** Account kinds (migration `0002_accounts_write`, seeded from `ACCT.at`). */
export const ACCOUNT_KIND_ICON_IDS: Readonly<Record<AccountKind, string>> = {
  bank: 'account:bank-account',
  cash: 'account:cash-account',
  credit: 'account:credit-card-account',
  investment: 'account:investment-account',
  // Gap: the catalogue has no generic-account pictogram; the fallback
  // (the `category` glyph) doubles as "Altro" — the same glyph the
  // shell used before Task 016.
  other: GENERIC,
};

/**
 * Transaction statuses (migration `0003_transaction_status`).
 * Gap: the catalogue has one "done" pictogram (`check_circle`), so
 * `cleared` and `reconciled` share it — the textual label and the
 * badge tone keep them distinct (colour/shape is never the only
 * identifier).
 */
export const TRANSACTION_STATUS_ICON_IDS: Readonly<Record<TransactionStatus, string>> = {
  uncleared: 'status:pending',
  cleared: 'status:reconciled',
  reconciled: 'status:reconciled',
};

/** Dashboard health checks (Task 005 overview page): ok vs failed. */
export function healthCheckIconId(ok: boolean): string {
  return ok ? 'status:reconciled' : 'status:error';
}

/** Icon id for an account kind; unknown values fall back. */
export function accountKindIconId(kind: AccountKind | string | null): string {
  if (kind !== null && kind in ACCOUNT_KIND_ICON_IDS) {
    return ACCOUNT_KIND_ICON_IDS[kind as AccountKind];
  }
  return GENERIC;
}

/** Icon id for a transaction status; unknown values fall back. */
export function transactionStatusIconId(status: TransactionStatus | string | null): string {
  if (status !== null && status in TRANSACTION_STATUS_ICON_IDS) {
    return TRANSACTION_STATUS_ICON_IDS[status as TransactionStatus];
  }
  return GENERIC;
}