/**
 * Typed mirrors of the REST API contracts exposed by `xmoney-api`
 * (OpenAPI: `/api/v1/openapi.json`). No field is invented: every type
 * below corresponds 1:1 to a serde-serialised Rust model.
 */

/** A single cell value as serialised by the persistence layer. */
export type JsonValue =
  | null
  | string
  | number
  | boolean
  | { $blob_hex: string };

export interface HealthCheck {
  name: string;
  ok: boolean;
  detail: string | null;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  checks: HealthCheck[];
}

export interface DatabaseInfo {
  path: string;
  sqlite_version: string;
  page_size: number | null;
  size_bytes: number;
  read_only: boolean;
  integrity: string;
  table_count: number;
  view_count: number;
  index_count: number;
  trigger_count: number;
  total_records: number;
}

export interface TableSummary {
  name: string;
  kind: string;
  row_count: number | null;
  column_count: number;
  description: string | null;
}

export interface ColumnInfo {
  name: string;
  data_type: string | null;
  not_null: boolean;
  default_value: string | null;
  is_primary_key: boolean;
  primary_key_position: number | null;
}

export interface ForeignKeyInfo {
  from_columns: string[];
  to_table: string;
  to_columns: string[];
  on_update: string | null;
  on_delete: string | null;
}

export interface IndexInfo {
  name: string | null;
  columns: string[];
  unique: boolean;
  origin: string;
  partial: boolean;
}

export interface TableSchema {
  name: string;
  kind: string;
  row_count: number | null;
  columns: ColumnInfo[];
  primary_key: string[];
  foreign_keys: ForeignKeyInfo[];
  indexes: IndexInfo[];
  create_sql: string | null;
  description: string | null;
}

export interface ViewSchema {
  name: string;
  create_sql: string | null;
  description: string | null;
}

export interface SchemaDump {
  sqlite_version: string;
  tables: TableSchema[];
  views: ViewSchema[];
}

export interface Relationship {
  from_table: string;
  from_column: string;
  to_table: string;
  to_column: string;
  kind: 'verified' | 'hypothesized';
  note: string | null;
}

export interface RecordPage {
  table: string;
  columns: string[];
  /** One object per row, keyed by column name. */
  records: Record<string, JsonValue>[];
  total: number;
  limit: number;
  offset: number;
  order_by: string | null;
  order_descending: boolean;
}

/** Structured error envelope returned by the API. */
export interface ApiErrorResponse {
  error: { code: string; message: string };
}

/** Query parameters accepted by the records endpoint. */
export interface RecordsParams {
  limit?: number;
  offset?: number;
  order_by?: string;
  order?: 'asc' | 'desc';
}

// ---------------------------------------------------------------------------
// Domain model (Task 002) — `/api/v1/domain/*`
//
// Amounts are plain numbers in currency units: the export (Jackcess) already
// divided the Jet MONEY scale by 10000, and the backend re-scales exactly
// once into 1/10000 minor units (see `xmoney-core::domain::Amount`).
// ---------------------------------------------------------------------------

/** An account; `balance` is computed from TRN, never XACCT.amtBalance. */
export interface Account {
  id: number;
  name: string;
  currency: number | null;
  closed: boolean;
  balance: number;
}

/** A transaction with account/category/payee names already resolved. */
export interface Transaction {
  id: number;
  account: number;
  account_name: string;
  /** ISO `YYYY-MM-DD`; null for the single sentinel-date row. */
  date: string | null;
  category: number | null;
  category_name: string | null;
  payee: number | null;
  payee_name: string | null;
  amount: number;
  vat: number | null;
  memo: string | null;
  security: number | null;
  /** Currency the amount was entered in (differs on foreign-currency rows). */
  original_currency: number | null;
  original_amount: number | null;
}

/** One page of transactions (newest first). */
export interface TransactionPage {
  transactions: Transaction[];
  total: number;
  limit: number;
  offset: number;
}

/** Filters accepted by the transactions endpoint. */
export interface TransactionParams {
  account?: number;
  category?: number;
  payee?: number;
  /** Inclusive start date, ISO `YYYY-MM-DD`. */
  from?: string;
  /** Inclusive end date, ISO `YYYY-MM-DD`. */
  to?: string;
  limit?: number;
  offset?: number;
}

/** One leg of a transfer between two accounts. */
export interface TransferLeg {
  transaction: number;
  account: number;
  account_name: string;
  date: string | null;
  amount: number;
}

/** A transfer pair (TRN_XFER), reported once with both legs resolved. */
export interface TransferPair {
  from: TransferLeg;
  to: TransferLeg;
}

/** One page of transfer pairs (newest first). */
export interface TransferPage {
  transfers: TransferPair[];
  total: number;
  limit: number;
  offset: number;
}

/** Filters accepted by the transfers endpoint. */
export interface TransferParams {
  limit?: number;
  offset?: number;
}

/** A spending/income category (hierarchical). */
export interface Category {
  id: number;
  name: string;
  parent: number | null;
  level: number | null;
  tax: boolean;
}

/** A payee/counter. */
export interface Payee {
  id: number;
  name: string;
}

/** A currency. */
export interface Currency {
  id: number;
  name: string;
  iso_code: string | null;
  symbol: string | null;
}

/** A security (thin in this file: prices/lots were barely used). */
export interface Security {
  id: number;
  name: string;
  symbol: string | null;
  currency: number | null;
  country: number | null;
}

/** One budget line. */
export interface BudgetItem {
  id: number;
  budget: number;
  category: number | null;
  category_name: string | null;
  monthly: number;
  occasional: number;
}

/** A budget with its items; `name` is null when the source is uninterpretable. */
export interface Budget {
  id: number;
  name: string | null;
  start: string | null;
  end: string | null;
  items: BudgetItem[];
}

// ---------------------------------------------------------------------------
// Owned database (Tasks 003/006) — `/api/v1/owned/*`
//
// The writable half: accounts managed inside XMoney. `balance` is
// computed from the owned ledger (never stored); `currency_id` is a
// **source handle** (`CRNC.hcrnc`), the same identity the domain models
// use, so a read → edit round trip needs no translation.
// ---------------------------------------------------------------------------

/** The XMoney classification of an account (seeded from Money `ACCT.at`). */
export type AccountKind = 'bank' | 'cash' | 'credit' | 'investment' | 'other';

/** An account as stored in the owned database. */
export interface OwnedAccount {
  id: number;
  /** `ACCT.hacct` provenance; `null` = created inside XMoney. */
  source_id: number | null;
  name: string;
  /** Source currency handle (`CRNC.hcrnc`), when set. */
  currency_id: number | null;
  /** ISO code of the currency (never invented: `null` stays `null`). */
  currency_iso: string | null;
  /** Owned `currencies.id` of the account's currency, when set
   * (issue #1): the writable vocabulary — it reaches XMoney-created
   * currencies, which have no source handle. */
  currency_owned_id: number | null;
  account_kind: AccountKind;
  institution: string | null;
  /** `ACCT.mNum` — the customer reference, verbatim; `null` = absent
   * (never an empty string: missing stays missing, issue #21). */
  customer_ref: string | null;
  /** `ACCT.amtLimit` — the account limit, currency units; `null`
   * when the source carried none (distinct from 0). */
  credit_limit: number | null;
  /** `ACCT.amtOpen` — Money's cached opening balance; the report's
   * balance stays the pure transaction replay (never added here). */
  opening_balance: number | null;
  /** The account's icon: a bank-registry id (the picker's vocabulary)
   * or a legacy entity-catalogue id; `null` = the kind's pictogram. */
  icon_id: string | null;
  /** Hex colour of the icon; `null` = the catalogue's suggestion. */
  icon_color: string | null;
  closed: boolean;
  /** ISO `YYYY-MM-DD` of the close, when closed. */
  closed_on: string | null;
  /** SUM of the account's owned transactions, in currency units. */
  balance: number;
  /** Number of transactions the balance sums over. */
  transactions: number;
}

/** The managed fields of an account (create = full body, update = replace). */
export interface AccountInput {
  name: string;
  /** An owned `currencies.id` **or** a source handle — the backend
   * resolves both (issue #1); the pickers send the owned id. */
  currency_id: number | null;
  account_kind: AccountKind;
  institution: string | null;
  /** Per-account icon choice (`null` = the kind's pictogram). */
  icon_id: string | null;
  /** Per-account icon colour (`null` = the catalogue's suggestion). */
  icon_color: string | null;
}

// ---------------------------------------------------------------------------
// Issue #1 — the empty-first-run setup half: currencies and the manual
// transaction entry. All rows carry `source_id: null` (created inside
// XMoney) until an import or the ETL gives them provenance.
// ---------------------------------------------------------------------------

/** A currency of the owned database (setup half of issue #1). */
export interface OwnedCurrency {
  id: number;
  /** `CRNC.hcrnc` provenance; `null` = created inside XMoney. */
  source_id: number | null;
  name: string;
  /** ISO code (e.g. `EUR`), stored verbatim; `null` allowed. */
  iso_code: string | null;
  /** Symbol (e.g. `€`), stored verbatim; `null` allowed. */
  symbol: string | null;
  /** Accounts referencing this currency (computed on read). */
  account_count: number;
}

/** The input of a currency create (name trimmed, must be non-empty). */
export interface CurrencyInput {
  name: string;
  iso_code?: string | null;
  symbol?: string | null;
}

/** The input of a manual transaction create/update (issue #1). */
export interface TransactionInput {
  /** Owned `accounts.id`. */
  account_id: number;
  category_id?: number | null;
  payee_id?: number | null;
  /** ISO `YYYY-MM-DD`; `null`/omitted = undated (sorts last). */
  date?: string | null;
  /** Currency units, Money's sign convention (expenses negative). */
  amount: number;
  memo?: string | null;
  /** Classification-1 item handle (owned `classification_items.id`,
   *  issue #30); `null`/omitted = unassigned. */
  classification_1_id?: number | null;
  /** Classification-2 item handle; `null`/omitted = unassigned. */
  classification_2_id?: number | null;
}

/** One applied schema migration of the owned database. */
export interface OwnedMigrationInfo {
  version: number;
  name: string;
  applied_at: string;
}

/** Row count of one table in the owned database. */
export interface OwnedTableInfo {
  name: string;
  rows: number;
}

/** Snapshot of the owned database: version, migrations, row counts. */
export interface OwnedInfo {
  schema_version: number;
  migrations: OwnedMigrationInfo[];
  tables: OwnedTableInfo[];
}

// ---------------------------------------------------------------------------
// Transaction register (Task 007) — `/api/v1/owned/transactions` & friends
//
// The writable register: filters use **owned** handles (never the source
// ones), the clearing status is XMoney's own (the ETL seeds every
// transaction `uncleared`) and splits have no source counterpart
// (`TRN_SPLIT` is empty).
// ---------------------------------------------------------------------------

/** The clearing status of a transaction (XMoney's own classification). */
export type TransactionStatus = 'uncleared' | 'cleared' | 'reconciled';

/** A transaction's counterpart leg when it belongs to a transfer pair. */
export interface OwnedTransferLink {
  /** Handle of the counterpart transaction. */
  transaction_id: number;
  /** Name of the counterpart's account. */
  account_name: string;
}

/** A transaction as stored in the owned database, names resolved. */
export interface OwnedTransaction {
  id: number;
  /** `TRN.htrn` provenance; `null` = created inside XMoney (Task 010). */
  source_id: number | null;
  /** Account handle (owned `accounts.id`). */
  account_id: number;
  account_name: string;
  /** ISO code of the account currency (never invented: `null` stays). */
  currency_iso: string | null;
  category_id: number | null;
  category_name: string | null;
  payee_id: number | null;
  payee_name: string | null;
  /** ISO `YYYY-MM-DD`; `null` for the sentinel-date row. */
  date: string | null;
  /** Amount in currency units. */
  amount: number;
  vat: number | null;
  memo: string | null;
  status: TransactionStatus;
  /** The counterpart leg, when part of a transfer pair. */
  transfer: OwnedTransferLink | null;
  /** Classification-1 item handle (owned `classification_items.id`,
   *  issue #30); `null` = unassigned. The ETL seeds it from
   *  `TRN.hcls1` and never re-syncs it (seed-once). */
  classification_1_id: number | null;
  /** Classification-2 item handle (the same policy — seeded from
   *  `TRN.hcls2`). */
  classification_2_id: number | null;
}

/** One page of owned transactions (newest first, NULL dates last). */
export interface OwnedTransactionPage {
  transactions: OwnedTransaction[];
  /** Total rows matching the filter (ignores pagination). */
  total: number;
  limit: number;
  offset: number;
}

/** Filters accepted by the owned-transactions endpoint. */
export interface OwnedTransactionParams {
  account?: number;
  category?: number;
  /** Expand the category filter to the category's full subtree (issue #29). */
  subtree?: boolean;
  payee?: number;
  /** Restrict to one classification-1 item (issue #30). */
  classification1?: number;
  /** Restrict to one classification-2 item. */
  classification2?: number;
  status?: TransactionStatus;
  /** Case-insensitive substring of the memo. */
  q?: string;
  /** Inclusive start date, ISO `YYYY-MM-DD`. */
  from?: string;
  /** Inclusive end date, ISO `YYYY-MM-DD`. */
  to?: string;
  limit?: number;
  offset?: number;
}

/** A category as stored in the owned database (Task 008 write path). */
export interface OwnedCategory {
  id: number;
  /** `CAT.hcat` provenance; `null` = created inside XMoney. */
  source_id: number | null;
  name: string;
  parent_id: number | null;
  level: number | null;
  tax: boolean;
  /** Category-group handle (owned `category_groups.id`); `null` = unassigned. */
  group_id: number | null;
  /** How many transactions reference the category (delete policy). */
  transaction_count: number;
}

/** The input of a category create/update. */
export interface CategoryInput {
  name: string;
  /** Parent category handle (owned `categories.id`); `null` = top level. */
  parent_id: number | null;
  tax: boolean;
  /** Group handle; `null` = unassigned (the serde default keeps
   *  partial bodies valid). */
  group_id?: number | null;
}

/** A category group as stored in the owned database (issue #28). */
export interface OwnedGroup {
  id: number;
  /** `CT.hct` provenance; `null` = created inside XMoney. */
  source_id: number | null;
  name: string;
  /** How many categories carry the group. */
  category_count: number;
  /** How many transactions reference a **direct** member (no
   *  subtree roll-up). */
  transaction_count: number;
}

/** The input of a group create/update. */
export interface GroupInput {
  name: string;
}

/** A classification dimension as stored in the owned database
 *  (issue #30): Money's `CT` rows with `hct <> 0`, user-manageable. */
export interface OwnedClassification {
  id: number;
  /** `CT.hct` provenance; `null` = created inside XMoney. */
  source_id: number | null;
  /** The slot the assignment columns reference (`CT.ctid` 1|2, else
   *  the 1-based rank); `null` = user-created. Slot 1 feeds the
   *  `classification_1` column, slot 2 the `classification_2` one. */
  slot: number | null;
  name: string;
  /** How many items belong to the dimension (direct, no roll-up). */
  item_count: number;
}

/** The input of a classification create/update. */
export interface ClassificationInput {
  name: string;
}

/** One classification item (issue #30): a `CAT` row with `hct <> 0`
 *  in the source, or user-created. The level is recomputed on every
 *  write (roots 0), never imported. */
export interface OwnedClassificationItem {
  id: number;
  /** `CAT.hcat` provenance; `null` = created inside XMoney. */
  source_id: number | null;
  /** The dimension this item belongs to (owned
   *  `classifications.id`). */
  classification_id: number;
  name: string;
  /** Parent item handle; `null` = top level. */
  parent_id: number | null;
  /** Hierarchy level within the dimension (roots 0). */
  level: number;
  /** Transactions assigned through **either** classification column
   *  (the delete policy unassigns them, never conflicts). */
  assignment_count: number;
}

/** The input of an item create/update. */
export interface ClassificationItemInput {
  name: string;
  /** Dimension handle (owned `classifications.id`). */
  classification_id: number;
  /** Parent item handle; `null`/omitted = top level. */
  parent_id?: number | null;
}

/** A payee as stored in the owned database (Task 008 write path). */
export interface OwnedPayee {
  id: number;
  /** `PAY.hpay` provenance; `null` = created inside XMoney. */
  source_id: number | null;
  name: string;
  /** Hidden from the pick lists (`PAY.fHidden`). */
  hidden: boolean;
  /** How many transactions reference the payee (delete policy). */
  transaction_count: number;
}

/** The input of a payee create/update. */
export interface PayeeInput {
  name: string;
  hidden: boolean;
}

/** A SIC code mapped to a category (read-only; ETL-synced). */
export interface SicMapping {
  sic: number;
  category_id: number;
  category_name: string;
}

/** A split of a transaction (XMoney's own feature). */
export interface TransactionSplit {
  id: number;
  transaction_id: number;
  category_id: number | null;
  category_name: string | null;
  /** Split amount in currency units. */
  amount: number;
  memo: string | null;
}

/** The input of a new split. */
export interface SplitInput {
  category_id: number | null;
  amount: number;
  memo: string | null;
}

/**
 * One year of the owned ledger's annual report (Task 009) — mirrors the
 * source's `v_RENDCONTO_ANNUALE`: NULL dates, transfer legs and `Trasf.%`
 * categories excluded.
 *
 * Sign convention (Money's view semantics): `income` ≥ 0, `expenses` ≤ 0
 * (the sum of the negative amounts), `net = income + expenses`. The
 * figures are **unconverted sums across accounts and currencies** — no
 * FX policy is invented.
 */
export interface AnnualReport {
  year: number;
  operations: number;
  income: number;
  expenses: number;
  net: number;
}

// ---------------------------------------------------------------------------
// Reports (issue #19) — `/api/v1/owned/reports/activity` & `/balances`
//
// Two report shapes: a **flow report** (period activity, grouped over a
// date window) and a **position report** (per-account balances replayed
// at an as-of date). Both convert to a selected base currency with
// dated rates (each flow's own date / the as-of rate) and flag
// incompleteness when a currency has no rate; the unconverted per-
// currency subtotals stay complete. Mirrors the Rust `xmoney_core::
// reports` models by hand (vitest + e2e pin the shapes).
// ---------------------------------------------------------------------------

/** The grouping axis of a flow report (the REST/Tauri `group_by`). */
export type ReportGroupBy = 'month' | 'category' | 'payee' | 'account' | 'group';

/** The query parameters of `ownedReportActivity` (camelCase; the REST
 * adapter maps them to the snake query keys, Tauri converts them). */
export interface ReportActivityParams {
  /** Inclusive start date, ISO `YYYY-MM-DD` (omitted: open start). */
  from?: string;
  /** Inclusive end date, ISO `YYYY-MM-DD` (omitted: open end). */
  to?: string;
  /** The grouping axis (default `month`). */
  groupBy?: ReportGroupBy;
  /** Restrict to one account (owned handle). */
  account?: number;
  /** Restrict to one category (owned handle). */
  category?: number;
  /** Restrict to one payee (owned handle). */
  payee?: number;
  /** Restrict to one category group (owned handle). */
  group?: number;
  /** Restrict to one classification-1 item (owned handle). */
  classification1?: number;
  /** Restrict to one classification-2 item (owned handle). */
  classification2?: number;
  /** Include the transfer legs (default `false`). */
  includeTransfers?: boolean;
  /** Include the security-linked transactions (default `true`). */
  includeInvestments?: boolean;
  /** The base currency (owned `currencies.id`) the totals convert to. */
  baseCurrency?: number;
}

/** The query parameters of `ownedReportBalances`. */
export interface ReportBalancesParams {
  /** The as-of date, ISO `YYYY-MM-DD` (**required**). */
  asOf: string;
  /** The base currency (owned `currencies.id`) the balances convert to. */
  baseCurrency?: number;
}

/** One aggregated row of a flow report (only the active grouping
 * dimension is populated; the label travels with its id). */
export interface ReportActivityRow {
  /** The month (`YYYY-MM`) — set only when grouping by month. */
  period: string | null;
  category_id: number | null;
  /** `null` = the uncategorised bucket. */
  category_name: string | null;
  payee_id: number | null;
  /** `null` = the unassigned bucket. */
  payee_name: string | null;
  account_id: number | null;
  account_name: string | null;
  group_id: number | null;
  /** `null` = the unassigned bucket. */
  group_name: string | null;
  income: number;
  /** ≤ 0 (the sum of the negative amounts). */
  expenses: number;
  net: number;
  operations: number;
}

/** One currency's unconverted subtotal (never converted — the view
 * that stays complete even when the base totals are not). */
export interface ReportCurrencySubtotal {
  /** Owned `currencies.id` (`null` = an account without currency). */
  currency_id: number | null;
  currency_iso: string | null;
  income: number;
  expenses: number;
  net: number;
  operations: number;
}

/** A flow report: the grouped rows, the totals, the exclusion counters
 * and the completeness flag. */
export interface ReportActivity {
  /** The grouping the rows use (echoed). */
  group_by: ReportGroupBy;
  from: string | null;
  to: string | null;
  base_currency_id: number | null;
  rows: ReportActivityRow[];
  income: number;
  expenses: number;
  net: number;
  operations: number;
  /** Undated transactions inside the scope (never grouped). */
  undated_operations: number;
  /** Transactions classified as transfers inside the scope. */
  transfer_operations: number;
  /** `false` when a flow needed a conversion and no rate resolved. */
  complete: boolean;
  currency_subtotals: ReportCurrencySubtotal[];
}

/** One account's balance as of a date (the full ledger replay; the
 * legacy `amtOpen` opening balance is never imported). */
export interface ReportAccountBalance {
  account_id: number;
  account_name: string;
  account_kind: AccountKind;
  /** Owned `currencies.id` (`null` = an account without currency). */
  currency_id: number | null;
  currency_iso: string | null;
  /** Whether the account is closed (the row and its ledger stay). */
  closed: boolean;
  /** The balance in the account's own currency (never converted). */
  balance: number;
  /** The balance converted at the newest rate effective on `as_of`;
   * `null` when no rate resolves (the report is then incomplete). */
  balance_base: number | null;
}

/** A position report: the per-account balances at a date. */
export interface ReportBalances {
  as_of: string;
  base_currency_id: number | null;
  /** `false` when a balance needed a conversion and no rate resolved. */
  complete: boolean;
  rows: ReportAccountBalance[];
}

// ---------------------------------------------------------------------------
// Net worth (issue #20 — ADR-039) — `/api/v1/owned/reports/net-worth`
// & `/history`
//
// The snapshot merges the two legs **once** per account: the cash leg
// is the #19 ledger replay (negative cash is a liability — a credit
// card's balance), the securities leg is the T02 holdings valuation at
// the same date (converted into the account currency where the rate
// resolves). The history is one month-end snapshot per month, the
// partial month capped AT `to` (never interpolated).
// ---------------------------------------------------------------------------

/** The query parameters of `ownedReportNetWorth`. */
export interface ReportNetWorthParams {
  /** The as-of date, ISO `YYYY-MM-DD` (**required**). */
  asOf: string;
  /** The base currency (owned `currencies.id`) the figures convert to. */
  baseCurrency?: number;
}

/** One account's net worth at a date (the `account_id = null` row is
 * the account-less positions bucket — never dropped). */
export interface ReportNetWorthRow {
  account_id: number | null;
  /** `null` = the bucket row (the UI labels it). */
  account_name: string | null;
  account_kind: AccountKind | null;
  /** Owned `currencies.id` of the account (`null` = none / the bucket). */
  currency_id: number | null;
  currency_iso: string | null;
  /** Whether the account is closed (the row and its ledger stay). */
  closed: boolean;
  /** The ledger replay balance in the account's own currency (signed). */
  cash: number;
  /** Σ the holdings' market values at `as_of`, in the account's
   * currency (`fx_missing` says when a raw figure was used). */
  securities: number;
  /** True when a position had no valid quote at `as_of` (its value
   * stays out of `securities` — never silently zero). */
  price_missing: boolean;
  /** True when a position's value existed but no FX rate resolved. */
  fx_missing: boolean;
  /** Σ of the positive legs, own currency. */
  assets: number;
  /** Σ of the absolute value of the negative legs, own currency. */
  liabilities: number;
  /** `assets − liabilities`, own currency. */
  value: number;
  /** The row converted to the base currency at the newest rate
   * effective on `as_of`; `null` when no rate resolves. */
  value_base: number | null;
}

/** A net-worth snapshot: the per-account rows plus the report totals
 * (base currency when selected, unconverted sums otherwise). */
export interface ReportNetWorth {
  as_of: string;
  base_currency_id: number | null;
  /** `false` when a row needed a conversion and no rate resolved. */
  complete: boolean;
  /** One row per account (closed included), the bucket last. */
  rows: ReportNetWorthRow[];
  assets: number;
  liabilities: number;
  /** `assets − liabilities` — the headline figure. */
  net_worth: number;
}

/** The query parameters of `ownedReportNetWorthHistory`. */
export interface ReportNetWorthHistoryParams {
  /** Inclusive start date, ISO (omitted: the ledger's coverage start). */
  from?: string;
  /** Inclusive end date, ISO `YYYY-MM-DD` (**required**) — the month-end
   * grid is capped at it (the partial month is the capped last bar). */
  to: string;
  /** The base currency (owned `currencies.id`) the figures convert to. */
  baseCurrency?: number;
}

/** One month of the net-worth history (the month-end totals, capped
 * at the query's `to`). */
export interface ReportNetWorthHistoryPoint {
  /** The month the bar belongs to (`YYYY-MM`) — the bar's identity. */
  period: string;
  /** The snapshot date the totals were struck at (the month-end, or
   * `to` when the month-end lies past it). */
  as_of: string;
  assets: number;
  liabilities: number;
  /** `assets − liabilities` — the bar's height. */
  net_worth: number;
  /** The snapshot's completeness flag at that date. */
  complete: boolean;
}

/** A net-worth history: one point per month over `[from, to]`,
 * chronologically ordered — the chart's payload. */
export interface ReportNetWorthHistory {
  /** Inclusive start of the series (ISO) — the requested `from`, or
   * the earliest month the ledger covers when the request omitted it. */
  from: string;
  to: string;
  base_currency_id: number | null;
  /** `false` when **any** point is incomplete. */
  complete: boolean;
  points: ReportNetWorthHistoryPoint[];
}

// ---------------------------------------------------------------------------
// Account reports (issue #21 — ADR-040) — `/api/v1/owned/reports/
// account-balances` & `/account-history`
//
// The balances report partitions ONE net-worth snapshot into ordered
// groups (the rows are the snapshot's rows verbatim — the cash and
// securities legs stay inside the row, never duplicated); the history
// walks the same month-end grid as the net-worth history, one point
// per account per month (the account's cash+securities value).
// ---------------------------------------------------------------------------

/** The balance groups of the account-balances report (the fixed
 * display order bank/cash → investment → credit → other; the
 * account-less positions bucket joins `other`). */
export type AccountBalanceGroup = 'bank_cash' | 'investment' | 'credit' | 'other';

/** The query parameters of `ownedReportAccountBalances`. */
export interface ReportAccountBalancesParams {
  /** The as-of date, ISO `YYYY-MM-DD` (**required**). */
  asOf: string;
  /** The base currency (owned `currencies.id`) the figures convert to. */
  baseCurrency?: number;
}

/** One group of the account-balances report: its rows (the snapshot's
 * `ReportNetWorthRow`s verbatim) plus the group subtotal. The
 * subtotals sum the rows' own-currency figures (a mixed-currency
 * group is the best-effort unconverted sum); `value_base` skips the
 * rows that cannot convert. */
export interface ReportAccountBalanceGroupRow {
  group: AccountBalanceGroup;
  /** The snapshot's order (account name; the bucket last). */
  rows: ReportNetWorthRow[];
  assets: number;
  liabilities: number;
  value: number;
  /** Σ the rows' converted values; `null` without a base currency. */
  value_base: number | null;
}

/** The account-balances report: the grouped snapshot plus the report
 * totals (passed through from the snapshot). Empty groups are dropped
 * by the backend. */
export interface ReportAccountBalances {
  as_of: string;
  base_currency_id: number | null;
  /** `false` when a row needed a conversion and no rate resolved. */
  complete: boolean;
  /** The non-empty groups, in the fixed order. */
  groups: ReportAccountBalanceGroupRow[];
  assets: number;
  liabilities: number;
  /** `assets − liabilities` — the headline figure. */
  net_worth: number;
}

/** The query parameters of `ownedReportAccountHistory`. */
export interface ReportAccountHistoryParams {
  /** The selected accounts (owned `accounts.id`); empty/omitted =
   * every account. The backend keeps the request order. */
  accounts?: number[];
  /** Inclusive start date, ISO (omitted: the ledger's coverage start). */
  from?: string;
  /** Inclusive end date, ISO `YYYY-MM-DD` (**required**) — the
   * month-end grid is capped at it. */
  to: string;
  /** The base currency (owned `currencies.id`) the figures convert to. */
  baseCurrency?: number;
}

/** One month-end point of one account's history: the account's
 * cash+securities value at that date (signed — negative = debt). */
export interface AccountHistoryPoint {
  /** The month the point belongs to (`YYYY-MM`). */
  period: string;
  /** The date the balance was struck at (the month-end, or `to` when
   * the month-end lies past it). */
  as_of: string;
  /** In the account's own currency. */
  balance: number;
  /** Converted; `null` without a base currency or no rate. */
  balance_base: number | null;
}

/** One account's history series: its identity plus one point per
 * month over `[from, to]` — every series shares the same grid. */
export interface AccountHistorySeries {
  account_id: number;
  account_name: string;
  account_kind: AccountKind;
  currency_id: number | null;
  currency_iso: string | null;
  /** The series keeps accruing until its close date (#19/#20 rule). */
  closed: boolean;
  points: AccountHistoryPoint[];
}

/** The account history: one series per selected account (request
 * order; every account when the selection was empty) — the multi
 * -series line chart's payload. */
export interface ReportAccountHistory {
  /** Inclusive start of the series (ISO) — the requested `from`, or
   * the earliest month the ledger covers when the request omitted it. */
  from: string;
  to: string;
  base_currency_id: number | null;
  /** `false` when **any** point of **any** series is incomplete. */
  complete: boolean;
  series: AccountHistorySeries[];
}
// ---------------------------------------------------------------------------
// Scheduled & recurring transactions (Task 010) — `/api/v1/owned/recurrences`
// & friends
//
// One rule per source TRN family (`frq IN (3,4,5)`, anchored at the
// family's last transaction); the occurrence grid is materialised
// lazily (lookback −60 d / horizon +365 d) and each due date carries a
// pending/recorded/skipped state. Amounts/memos live on the rule —
// editing a rule propagates to its pending occurrences.
// ---------------------------------------------------------------------------

/** The repetition frequency of a rule (Money's `TRN.frq` 3/4/5, or
 * `once` — a one-off item that never repeats, issue #34). */
export type RecurrenceFrequency = 'monthly' | 'quarterly' | 'yearly' | 'once';

/** The state of one materialised due date. */
export type OccurrenceStatus = 'pending' | 'recorded' | 'skipped';

/** A recurrence rule as stored in the owned database, names resolved. */
export interface OwnedRecurrence {
  id: number;
  /** Family anchor `htrn`; `null` = created inside XMoney. */
  source_id: number | null;
  /** Account handle (owned `accounts.id`). */
  account_id: number;
  account_name: string;
  /** ISO code of the account currency (never invented: `null` stays). */
  currency_iso: string | null;
  category_id: number | null;
  category_name: string | null;
  payee_id: number | null;
  payee_name: string | null;
  /** Amount in the account currency. */
  amount: number;
  vat: number | null;
  memo: string | null;
  frequency: RecurrenceFrequency;
  /** ISO date the grid is anchored at (inclusive). */
  start_date: string;
  /** ISO date the rule stops at (inclusive); `null` = open-ended. */
  end_date: string | null;
  /** Whether the rule is paused (its occurrences leave the schedule). */
  paused: boolean;
}

/** The managed fields of a rule (create = full body, update = replace). */
export interface RecurrenceInput {
  account_id: number;
  category_id: number | null;
  payee_id: number | null;
  amount: number;
  vat: number | null;
  memo: string | null;
  frequency: RecurrenceFrequency;
  start_date: string;
  end_date: string | null;
}

/** One materialised occurrence, rule fields resolved for the UI.
 * Every managed field is the review **override** when set, the
 * rule's otherwise (the backend COALESCEs server-side). */
export interface OwnedOccurrence {
  id: number;
  recurrence_id: number;
  /** ISO due date. */
  due_date: string;
  status: OccurrenceStatus;
  /** The transaction created by `record`, when recorded. */
  transaction_id: number | null;
  account_id: number;
  account_name: string;
  currency_iso: string | null;
  /** Category handle, resolved the same way as the account. */
  category_id: number | null;
  category_name: string | null;
  /** Payee handle, resolved the same way as the account. */
  payee_id: number | null;
  payee_name: string | null;
  /** Amount in the account currency. */
  amount: number;
  memo: string | null;
  frequency: RecurrenceFrequency;
  /** Whether the rule is paused (paused rules leave the schedule). */
  paused: boolean;
  /** Whether the row still carries the rule's unconfirmed estimate —
   * `true` until the review confirms it or `record` runs (the
   * recording itself is the final confirmation, issue #34). */
  estimated: boolean;
}

/** The managed fields of an occurrence: move date / skip / restore
 * (Task 010) plus the review overrides (issue #34 — `null`/absent =
 * inherit the rule's value). */
export interface OccurrenceInput {
  /** New due date (ISO `YYYY-MM-DD`); pending occurrences only. */
  due_date?: string | null;
  /** New status; only `pending` ⇄ `skipped` transitions apply. */
  status?: OccurrenceStatus | null;
  /** Account override (owned handle). */
  account_id?: number | null;
  /** Category override (owned handle). */
  category_id?: number | null;
  /** Payee override (owned handle). */
  payee_id?: number | null;
  /** Amount override (currency units). */
  amount?: number | null;
  /** Memo override (trimmed; empty = no override). */
  memo?: string | null;
  /** `true` = the review confirmed the actual figures (clears
   * `estimated`); `false` = back to estimate. */
  confirmed?: boolean | null;
}

/** One line of a cash-flow projection (an occurrence or the aggregate). */
export interface ProjectionItem {
  /** ISO due date; `null` on the synthetic aggregate row. */
  due_date: string | null;
  /** The rule the occurrence belongs to; `null` on the aggregate. */
  recurrence_id: number | null;
  amount: number;
}

/** A cash-flow projection for one account and window (BIL-002).
 * `closing = opening + Σ items` by construction. */
export interface CashFlowProjection {
  account_id: number;
  account_name: string;
  currency_iso: string | null;
  /** Inclusive window start. */
  from: string;
  /** Inclusive window end. */
  to: string;
  /** Balance at `from` (transactions dated strictly before it). */
  opening: number;
  /** The scheduled flows, oldest first, then the aggregate row. */
  items: ProjectionItem[];
  closing: number;
}

/** Filters accepted by the occurrences endpoint. */
export interface OccurrenceParams {
  account?: number;
  /** Inclusive start date, ISO `YYYY-MM-DD`. */
  from?: string;
  /** Inclusive end date, ISO `YYYY-MM-DD`. */
  to?: string;
}

// -- Budgets (Task 011) ------------------------------------------------------

/** One budget line (owned database): a planned amount per category. */
export interface OwnedBudgetItem {
  id: number;
  /** `BGT_ITM.hbgtitm`; `null` = created inside XMoney. */
  source_id: number | null;
  budget_id: number;
  category_id: number | null;
  /** Never invented: `null` stays `null`. */
  category_name: string | null;
  /** Planned amount per month (currency units). */
  monthly: number;
  /** Planned one-off amount for the whole period. */
  occasional: number;
}

/** The managed fields of a budget line (create = full body, update =
 * replace; every id is an owned handle). */
export interface BudgetItemInput {
  budget_id: number;
  category_id: number | null;
  monthly: number;
  occasional: number;
}

/** A budget with its lines (owned database, BUD-001). */
export interface OwnedBudget {
  id: number;
  /** `BGT.hbgt`; `null` = created inside XMoney. */
  source_id: number | null;
  /** `null` when the source name is uninterpretable (control chars). */
  name: string | null;
  /** ISO period start (inclusive), when set. */
  start_date: string | null;
  /** ISO period end (inclusive), when set. */
  end_date: string | null;
  items: OwnedBudgetItem[];
}

/** The managed fields of a budget (create = full body, update =
 * replace; the lines are their own endpoints). */
export interface BudgetInput {
  name: string | null;
  start_date: string | null;
  end_date: string | null;
}

/** One line inside a variance report. Money's sign convention: actuals
 * are raw ledger sums (expenses negative), so
 * `variance = actual + planned` — positive means within budget. */
export interface BudgetVarianceItem {
  item_id: number;
  category_id: number | null;
  category_name: string | null;
  /** Calendar months the period touches; `null` without a period. */
  months: number | null;
  planned: number | null;
  actual: number | null;
  variance: number | null;
}

/** The plan-vs-actual report of one budget (BUD-001). */
export interface BudgetVariance {
  budget_id: number;
  start_date: string | null;
  end_date: string | null;
  months: number | null;
  items: BudgetVarianceItem[];
  planned_total: number | null;
  actual_total: number | null;
  variance_total: number | null;
}

// -- Investments & portfolios (Task 012) --------------------------------------

/** Freshness of the quote backing a valuation (T06/T10). */
export type QuoteStatus = 'fresh' | 'stale' | 'missing';

/** A security from the owned registry: the currency ISO resolved,
 * Money's watchlist flag and the bond fields. */
export interface OwnedSecurity {
  id: number;
  /** `SEC.hsec`; `null` = created inside XMoney. */
  source_id: number | null;
  name: string;
  /** Ticker/symbol, when set. */
  symbol: string | null;
  /** Quotation currency ISO, when resolvable. */
  currency_iso: string | null;
  /** Country handle, when set. */
  country: number | null;
  /** Money's watchlist flag (`SEC.fWatch`). */
  watchlist: boolean;
  /** Bond maturity (ISO date), when set. */
  maturity_date: string | null;
  /** Coupon rate (percent), when set. */
  coupon_rate: number | null;
}

/** One position: a quantity of a security, optionally tied to an
 * account (the source's rows 2/4 carry none — `null` stays `null`). */
export interface OwnedPosition {
  id: number;
  /** `SOQ.hsoq`; `null` = created inside XMoney. */
  source_id: number | null;
  security_id: number;
  security_name: string;
  security_symbol: string | null;
  /** The security's quotation currency ISO. */
  currency_iso: string | null;
  account_id: number | null;
  account_name: string | null;
  /** The account's currency ISO. */
  account_currency_iso: string | null;
  /** Shares/units held (never minor units — a REAL quantity). */
  quantity: number;
}

/** The managed fields of a position (create = full body, update =
 * replace; every id is an owned handle). */
export interface PositionInput {
  security_id: number;
  account_id: number | null;
  quantity: number;
}

/** The input of a security create (issue #38): `name` trimmed and
 * non-empty (duplicate names are rejected with 409); `currency_id` is
 * an owned `currencies.id` or a source handle; `symbol` is not a
 * uniqueness key. */
export interface SecurityInput {
  name: string;
  symbol?: string | null;
  /** Quotation currency (owned id or source handle); omitted = none. */
  currency_id?: number | null;
  /** Money's watchlist flag; omitted = false. */
  watchlist?: boolean;
  /** Bond maturity, ISO `YYYY-MM-DD`; omitted = none. */
  maturity_date?: string | null;
  /** Coupon rate in percent; omitted = none. */
  coupon_rate?: number | null;
}

/** The last-valid quote of a security on a valuation date (never a
 * future price — T05). */
export interface SecurityQuote {
  /** Currency units (the security's currency). */
  price: number;
  /** ISO observation date. */
  date: string;
  /** `SP.src` provider id, when the observation came from the source. */
  source: number | null;
}

/** One valued position inside the portfolio (VAL-001): a missing
 * quote yields `null` value/cost/gain/converted — never a zero. */
export interface PortfolioItem {
  position_id: number;
  security_id: number;
  security_name: string;
  symbol: string | null;
  quantity: number;
  quote_status: QuoteStatus;
  quote: SecurityQuote | null;
  /** Quantity × quote price, in the security's currency. */
  value: number | null;
  /** Allocated acquisition cost (buys − sells, by quantity). */
  cost: number | null;
  /** value − cost; `null` while either side is missing. */
  gain: number | null;
  /** Value converted into the account currency (FX applied). */
  converted_value: number | null;
  /** True when a value existed but no FX rate could convert it. */
  fx_missing: boolean;
}

/** One account group of the portfolio: contiguous by construction,
 * subtotals sum the convertible items (best-effort). */
export interface PortfolioGroup {
  account_id: number | null;
  account_name: string | null;
  /** The account's currency ISO. */
  currency_iso: string | null;
  items: PortfolioItem[];
  subtotal: number | null;
}

/** The as-of portfolio valuation: groups per account, the total and
 * the completeness flag (false while any position lacks a value). */
export interface PortfolioValuation {
  as_of: string;
  groups: PortfolioGroup[];
  total: number | null;
  complete: boolean;
}

/** One price observation: a source quote or a manual entry (PRC-001;
 * `source_id === null` marks the manual ones). */
export interface OwnedPriceObservation {
  id: number;
  /** `SP.hsp`; `null` = manual entry. */
  source_id: number | null;
  security_id: number;
  security_name: string;
  symbol: string | null;
  /** ISO observation date. */
  date: string;
  /** Currency units (the security's currency). */
  price: number;
  /** `SP.src` provider id, when carried. */
  source: number | null;
  /** Market timestamp of a provider quote (RFC 3339); `null` on
   * ETL/manual rows (issue #7). */
  observed_at: string | null;
  /** Retrieval timestamp of a provider quote (RFC 3339); `null` on
   * ETL/manual rows (issue #7). */
  retrieved_at: string | null;
  /** Previous close carried by the provider quote (currency units);
   * `null` on ETL/manual rows (issue #7). */
  previous_close: number | null;
  /** The provider name when the row came from a refresh upsert
   * (issue #7); `null` on ETL/manual rows. */
  provider_key: string | null;
}

/** The managed fields of a manual price entry. */
export interface PriceObservationInput {
  security_id: number;
  /** ISO date (required). */
  date: string;
  /** Currency units, non-negative. */
  price: number;
}

/** The replay's derivation of a ledger transaction's kind (issue
 * #9): a transfer-pair leg is `transfer` (the pair wins over the
 * amount sign), a positive amount is `sell`, anything else `buy` (a
 * zero amount defaults to buy). Mirrors the Rust mapper in
 * `xmoney-persistence`. */
export type InvestmentTransactionKind = 'buy' | 'sell' | 'transfer';

/** One investment transaction (INV-001): a ledger transaction that
 * moved a security, with its `TRN_INV` details. Amount/currency are
 * the account ledger's own. */
export interface OwnedInvestmentTransaction {
  transaction_id: number;
  /** `TRN.htrn`; `null` = created inside XMoney. */
  source_id: number | null;
  date: string | null;
  memo: string | null;
  /** The ledger amount (currency units). */
  amount: number;
  currency_iso: string | null;
  /** `TRN_INV.dPrice` (currency units). */
  price: number;
  /** `TRN_INV.qty`. */
  quantity: number;
  /** `TRN_INV.amtCmn`, when set. */
  commission: number | null;
  /** `TRN_INV.lott`, when set. */
  lot: number | null;
  /** The derivation above — the history chart's markers key on it. */
  kind: InvestmentTransactionKind;
}

// -- Portfolio holdings (EPIC #3 / issue #6 — ADR-030) -------------------------
//
// These mirror the Rust schemas in `xmoney-core/src/portfolio.rs` by
// hand (the models.ts convention). Amounts are currency units (the
// Rust `Amount` serialises as a number); quantities are fractional
// REALs, never minor units.

/** The lifecycle of a FIFO lot (the Rust `LotStatus`). */
export type LotStatus = 'open' | 'partially_consumed' | 'closed';

/** One FIFO lot: the replay's unit of cost basis — created by a buy,
 * consumed by sells oldest-first, **moved** (never re-costed) by
 * account transfers. Closed lots stay in the history. */
export interface HoldingLot {
  /** Synthetic lot handle (creation order; stable per replay). */
  id: number;
  /** The holding account, when tied. */
  account_id: number | null;
  /** Account name (denormalised for the UI), when tied. */
  account_name: string | null;
  /** ISO date of the originating buy; `null` when the source carries
   * none. */
  opened_on: string | null;
  /** Units still held (fractional). */
  quantity: number;
  /** Units at opening. */
  original_quantity: number;
  /** Remaining cost (currency units) — fees included. */
  cost: number;
  /** Cost at opening (currency units). */
  original_cost: number;
  /** Open / partially consumed / closed. */
  status: LotStatus;
  /** The originating buy's transaction id (lineage). */
  source_transaction: number;
}

/** One holding: a `(security, account)` pair valued from the ledger
 * replay — or the flagged positions-table fallback (`from_ledger:
 * false`, `complete: false`; ADR-030 never mixes the two silently). */
export interface HoldingPosition {
  /** Security handle (owned `securities.id`). */
  security_id: number;
  /** Security name (denormalised for the UI). */
  security_name: string;
  /** Security symbol, when set. */
  symbol: string | null;
  /** Quotation-currency ISO, when set. */
  currency_iso: string | null;
  /** Account handle, when tied. */
  account_id: number | null;
  /** Account name, when tied. */
  account_name: string | null;
  /** Account-currency ISO, when tied (the conversion target). */
  account_currency_iso: string | null;
  /** Units held (fractional). */
  quantity: number;
  /** Remaining cost (Σ lots, currency units); `null` unknown. */
  cost: number | null;
  /** The last-valid quote at `as_of` (the Task 012 rule). */
  quote: SecurityQuote | null;
  /** Fresh / stale / missing. */
  quote_status: QuoteStatus;
  /** `quantity × quote price` in the security's currency; `null` on a
   * missing quote (never silently zero). */
  value: number | null;
  /** `value − cost`; `null` while either side is. */
  unrealised: number | null;
  /** `unrealised / cost × 100`; `null` without the chain. */
  unrealised_pct: number | null;
  /** `(latest − previous) / previous × 100`; `null` without a
   * previous observation. */
  daily_change_pct: number | null;
  /** Cumulative realised gains up to `as_of` (`0` for a ledger
   * position without sales; `null` on the fallback). */
  realised: number | null;
  /** Dividends/coupons summed for the position's account (`null`
   * when account-less). */
  income: number | null;
  /** `value` converted into the account currency. */
  converted_value: number | null;
  /** `cost` converted at the same rate. */
  converted_cost: number | null;
  /** A value existed but no FX rate could convert it. */
  fx_missing: boolean;
  /** True = derived from the ledger replay; false = the flagged
   * positions-table fallback. */
  from_ledger: boolean;
  /** True = the security carries bond fields (the share formula is
   * indicative — the non-linear valuation is not modelled). */
  nonlinear: boolean;
  /** True = replayed, valued, costed **and** converted — the figure
   * the dashboard may treat as exact. */
  complete: boolean;
}

/** The same holdings consolidated per security: a figure missing on
 * **any** feeding row stays `null` (the partial coverage is disclosed
 * by `complete` and `accounts`). */
export interface ConsolidatedHolding {
  /** Security handle (owned `securities.id`). */
  security_id: number;
  /** Security name. */
  security_name: string;
  /** Security symbol, when set. */
  symbol: string | null;
  /** Quotation-currency ISO, when set. */
  currency_iso: string | null;
  /** Units held across every account (fractional). */
  quantity: number;
  /** Remaining cost (Σ, currency units); `null` when any feeding row
   * lacks it. */
  cost: number | null;
  /** Market value (Σ, currency units); `null` without a quote. */
  value: number | null;
  /** `value − cost`; `null` while either side is. */
  unrealised: number | null;
  /** `unrealised / cost × 100` (cost-weighted within the security). */
  unrealised_pct: number | null;
  /** The security's daily price change (same quote on every row). */
  daily_change_pct: number | null;
  /** Realised gains (Σ); `null` when any feeding row lacks it. */
  realised: number | null;
  /** Dividends/coupons (Σ); `null` when any feeding row lacks it. */
  income: number | null;
  /** How many account rows feed the consolidation. */
  accounts: number;
  /** True = every feeding row is ledger-derived. */
  from_ledger: boolean;
  /** True = any feeding row carries bond fields. */
  nonlinear: boolean;
  /** True = every feeding row is complete. */
  complete: boolean;
}

/** Cost-weighted totals: only *comparable* positions (valued, costed
 * and converted) feed the value/cost/percentage chain; the percentage
 * is cost-weighted, never a mean of per-position percentages. */
export interface PortfolioTotals {
  /** Σ comparable converted market values; `null` when none. */
  market_value: number | null;
  /** Σ comparable converted remaining costs (same rule). */
  invested_cost: number | null;
  /** `market_value − invested_cost`; `null` while either side is. */
  unrealised: number | null;
  /** `unrealised / invested_cost × 100`; `null` without the chain. */
  unrealised_pct: number | null;
  /** Σ realised gains (every ledger key; converted where possible). */
  realised: number | null;
  /** Σ dividends/coupons (same rule). */
  income: number | null;
  /** How many positions the report covers. */
  positions: number;
  /** How many of them are comparable. */
  comparable: number;
  /** True = every position was comparable. */
  complete: boolean;
}

/** The holdings report of a valuation date: the per-(security,
 * account) positions, the per-security consolidation and the
 * cost-weighted totals. */
export interface HoldingsReport {
  /** ISO valuation date (`YYYY-MM-DD`). */
  as_of: string;
  positions: HoldingPosition[];
  consolidated: ConsolidatedHolding[];
  totals: PortfolioTotals;
}

// -- Portfolio history (EPIC #3 / issue #9) -----------------------------------

/** One grid point of the history series: the holdings replayed at
 * `date`. Mirrors the Rust `PortfolioHistoryPoint`. A figure is
 * `null` when nothing was comparable at the date (unvaluable —
 * never an invented zero); an empty portfolio is the honest `0`. */
export interface PortfolioHistoryPoint {
  /** ISO date the holdings were replayed at (a grid date). */
  date: string;
  /** Σ comparable converted market values (currency units). */
  market_value: number | null;
  /** Σ comparable converted remaining costs (currency units). */
  invested_cost: number | null;
  /** Position rows the replay held at the date (after the account
   * filter, when the query scoped one). */
  positions: number;
  /** How many of them are comparable (feed the two sums). */
  comparable: number;
  /** `comparable === positions` — the partial-coverage label. */
  complete: boolean;
}

/** The portfolio history series: one point per grid date over
 * `[from, to]` (optionally scoped to one account). The grid is
 * built by the backend — the endpoints, every transaction date and
 * (thinned) every observation date — so every plotted date is a
 * date something happened or a price was observed. Mirrors the Rust
 * `PortfolioHistory`. */
export interface PortfolioHistory {
  /** Inclusive start of the series (ISO) — the requested `from`, or
   * the earliest date the ledger covers when the request omitted it
   * (the maximum period, issue #9). */
  from: string;
  /** Inclusive end of the requested range (ISO). */
  to: string;
  /** The account the series is scoped to, when filtered. */
  account_id: number | null;
  /** One point per grid date, chronologically ordered. */
  points: PortfolioHistoryPoint[];
}

// -- Market data (EPIC #3 / issue #7 — ADR-031) --------------------------------
//
// These mirror the Rust schemas in `xmoney-core/src/owned.rs` (the
// market-data block) by hand. Amounts are currency units (the Rust
// `Amount` serialises as a number); timestamps are RFC 3339 UTC.

/** One provider listing of a security: the (security, provider,
 * provider_key) mapping the refresh service resolves before calling
 * the port. Mirrors the Rust `OwnedListing`. */
export interface OwnedListing {
  /** Owned-database handle. */
  id: number;
  /** Security handle (owned `securities.id`). */
  security_id: number;
  /** Security name (denormalised for the UI). */
  security_name: string;
  /** Security symbol, when set. */
  symbol: string | null;
  /** Provider id (`milano-finanza`, …). */
  provider: string;
  /** Provider instrument key (e.g. the MF `codiceStrumento`). */
  provider_key: string;
  /** Secondary provider key (e.g. the MF `stockCodeRT`). */
  provider_key2: string | null;
  /** Market identifier centre (Borsa Italiana `MI`, …). */
  mic: string | null;
  /** ISO 4217 quotation currency, when the provider carries none. */
  currency_iso: string | null;
  /** User-created mapping (every API write sets it `true`). */
  manual: boolean;
  /** RFC 3339 UTC timestamp of the last create/update. */
  updated_at: string;
}

/** The input of a listing create/update. Mirrors the Rust
 * `ListingInput`; the API writes always carry `manual: true`. */
export interface ListingInput {
  /** Security handle (owned `securities.id`). */
  security_id: number;
  /** Provider id (non-empty). */
  provider: string;
  /** Provider instrument key (non-empty). */
  provider_key: string;
  /** Secondary provider key. */
  provider_key2?: string | null;
  /** Market identifier centre. */
  mic?: string | null;
  /** ISO 4217 quotation currency. */
  currency_iso?: string | null;
  /** Marks a user-created mapping. */
  manual?: boolean;
}

/** Per-security quote freshness: the latest valid observation and
 * its listing identity. `stale` is service-computed. Mirrors the
 * Rust `OwnedQuoteStatus`. */
export interface OwnedQuoteStatus {
  /** Security handle (owned `securities.id`). */
  security_id: number;
  /** Security name. */
  security_name: string;
  /** Security symbol, when set. */
  symbol: string | null;
  /** The listing provider, when a listing exists. */
  provider: string | null;
  /** The listing provider key, when a listing exists. */
  provider_key: string | null;
  /** Date of the latest valid observation. */
  last_date: string | null;
  /** Latest valid price (currency units). */
  last_price: number | null;
  /** Previous close of the latest quote, when carried. */
  previous_close: number | null;
  /** Market timestamp of the latest quote, when known. */
  observed_at: string | null;
  /** Retrieval timestamp of the latest quote, when known. */
  retrieved_at: string | null;
  /** True once `retrieved_at` is older than the configured stale
   * window (or there is no quote at all). */
  stale: boolean;
}

/** Which provider the service is configured with: `configured:
 * false` with the last quotes and their dates is the documented
 * offline behaviour, never an error. Mirrors the Rust
 * `ProviderSummary`. */
export interface ProviderSummary {
  /** False when no provider is wired (fresh/offline installs). */
  configured: boolean;
  /** The provider id when configured. */
  name: string | null;
  /** TTL of the in-process quote cache, seconds. */
  ttl_secs: number;
  /** Minimum spacing between provider calls, seconds. */
  rate_limit_secs: number;
  /** A quote older than this is flagged stale, seconds. */
  stale_after_secs: number;
}

/** The outcome of one listing in a refresh run: `refreshed` —
 * fetched and recorded; `cached` — served from the TTL cache;
 * `deduped` — another in-flight run serves this listing;
 * `rate_limited` — the call window is not elapsed (the last valid
 * quote is carried); `stale` — the provider failed and the last
 * valid quote is carried (with `error`); `failed` — nothing to
 * carry; `unconfigured` — no provider is wired. Mirrors the Rust
 * `QuoteRefreshOutcome`. */
export interface QuoteRefreshOutcome {
  /** Security handle. */
  security_id: number;
  /** Security name. */
  security_name: string;
  /** The listing provider. */
  provider: string;
  /** The listing provider key. */
  provider_key: string;
  /** The outcome kind (see above). */
  kind: string;
  /** The carried quote price (currency units), when one exists. */
  price: number | null;
  /** Its market timestamp, when known. */
  observed_at: string | null;
  /** Its retrieval timestamp, when known. */
  retrieved_at: string | null;
  /** The `MarketDataError` code when the provider failed. */
  error: string | null;
}

/** The refresh report: every listing considered, in listing order,
 * with its outcome. Mirrors the Rust `RefreshReport`. */
export interface RefreshReport {
  /** RFC 3339 UTC timestamp of the run. */
  at: string;
  /** One outcome per listing. */
  outcomes: QuoteRefreshOutcome[];
}

/** The freshness report: one row per security with a listing or an
 * observation, the provider summary and the last refresh report —
 * what the dashboard reads offline. Mirrors the Rust
 * `QuoteStatusReport`. */
export interface QuoteStatusReport {
  /** The provider configuration. */
  provider: ProviderSummary;
  /** One row per security, ordered by security name. */
  quotes: OwnedQuoteStatus[];
  /** The last refresh report, when one ran in this process. */
  last_refresh: RefreshReport | null;
}

/** The input of a provider history backfill: the security plus the
 * optional inclusive ISO range. Mirrors the Rust `QuoteHistoryInput`. */
export interface QuoteHistoryInput {
  /** Security handle (owned `securities.id`). */
  security_id: number;
  /** Inclusive start date. */
  from?: string | null;
  /** Inclusive end date. */
  to?: string | null;
}

/** The backfill report: how many closes were recorded and the
 * covered date range. Mirrors the Rust `QuoteHistoryReport`. */
export interface QuoteHistoryReport {
  /** Security handle. */
  security_id: number;
  /** Number of recorded observations (one close per date). */
  recorded: number;
  /** Earliest date recorded by this run. */
  first: string | null;
  /** Latest date recorded by this run. */
  last: string | null;
}

/** One FX rate: `None` = the provider does not know the pair (not
 * an error). Mirrors the Rust `FxQuote`. */
export interface FxQuote {
  /** Source currency (ISO 4217). */
  from: string;
  /** Target currency (ISO 4217). */
  to: string;
  /** The requested date, when dated. */
  on: string | null;
  /** The rate (1 unit `from` = `rate` units `to`); `null` = unknown
   * pair. */
  rate: number | null;
  /** The provider id when wired. */
  provider: string | null;
}

/** One owned-database backup (Task 014 — ADR-025): a timestamped
 * snapshot file of the writable database, kept under the retention
 * count (`XMONEY_BACKUP_KEEP`). Mirrors the Rust `BackupInfo`. */
export interface BackupInfo {
  /** File name — also the restore identifier
   * (`xmoney-YYYYMMDD-HHMMSS.sqlite`). */
  name: string;
  /** Size of the backup file in bytes. */
  size_bytes: number;
  /** RFC 3339 UTC timestamp decoded from the file name. */
  created_at: string;
}

// -- Import service (issue #1 — ADR-028) --------------------------------------
//
// These mirror the Rust schemas in `xmoney-api/src/import.rs` /
// `xmoney-core` by hand (the models.ts convention): the preview/confirm
// job lifecycle of the `.mny` upload.

/** The lifecycle state of an import job (the Rust `ImportJobStatus`). */
export type ImportJobStatus = 'previewed' | 'imported' | 'cancelled' | 'failed';

/** The header facts of the uploaded file (probe + helper verdict). */
export interface ImportFormatInfo {
  /** The engine string from the header (e.g. `Standard Jet DB`). */
  engine: string;
  /** The raw format version byte. */
  version: number;
  /** The classified family (`jet4`, `msisam`, …). */
  family: string;
  /** The page size the engine expects. */
  page_size: number;
  /** Whether the file stores a password. */
  password_protected: boolean;
  /** The format string Jackcess reports (e.g. `V2000`). */
  format: string;
  /** The format family Jackcess reports (`JET4`, `MSISAM`, …). */
  format_family: string;
  /** The Money product, when the file carries it. */
  product: string | null;
}

/** One table's row count from the helper's `inspect`. */
export interface ImportTableCount {
  /** Table name. */
  name: string;
  /** Rows iterated (the authoritative count). */
  rows: number;
  /** Whether the table is a system table (`MSys*`). */
  system: boolean;
}

/** One currency's transaction total in the uploaded file. */
export interface ImportBalance {
  /** The ISO currency code, or `null` for currency-less transactions. */
  currency: string | null;
  /** The summed transaction amount (Money's sign convention). */
  total: number;
  /** The number of transactions. */
  transactions: number;
}

/** A replay conflict: the same bytes were imported before. */
export interface ImportConflict {
  /** The lineage index of the earlier import. */
  lineage_index: number;
  /** Its free-form label. */
  tag: string;
  /** Its file name, when known. */
  filename: string | null;
  /** Its recording timestamp (`YYYY-MM-DD HH:MM:SS` UTC). */
  imported_at: string;
}

/** The pre-confirmation preview (the `POST /owned/import` response). */
export interface ImportPreview {
  /** The opaque job id — confirm or cancel with it. */
  job_id: string;
  /** SHA-256 of the uploaded bytes (the replay fingerprint). */
  fingerprint: string;
  /** The uploaded file name, when the client sent one. */
  filename: string | null;
  /** Size of the uploaded file in bytes. */
  bytes: number;
  /** The format verdict. */
  format: ImportFormatInfo;
  /** Per-table row counts. */
  tables: ImportTableCount[];
  /** Number of tables. */
  table_count: number;
  /** Total row count. */
  row_count: number;
  /** Transaction totals grouped by currency. */
  balances: ImportBalance[];
  /** Diagnostics that do not lose content. */
  warnings: string[];
  /** Content that did not make it into the per-job source. */
  skipped: string[];
  /** The earlier import of the identical bytes, when present. */
  conflict: ImportConflict | null;
}

/** Rows upserted into one owned table by an ETL run. */
export interface EtlTableMigration {
  /** Owned table name (e.g. `transactions`). */
  table: string;
  /** Source rows processed into the table. */
  rows: number;
}

/** One ETL reconciliation check (source aggregate vs owned recompute). */
export interface EtlCheck {
  /** Stable check name (`rows/<table>`, `balance/<id>`, `annual/<y>/<m>`). */
  name: string;
  /** Value computed from the source. */
  source: number;
  /** Value computed from the owned database. */
  owned: number;
  /** Whether the two agree within tolerance. */
  ok: boolean;
}

/** The result of one ETL run (Task 004); embedded in the confirm output. */
export interface EtlReport {
  /** UTC timestamp of the run. */
  ran_at: string;
  /** Rows upserted per owned table, in foreign-key order. */
  migrated: EtlTableMigration[];
  /** Reconciliation checks. */
  checks: EtlCheck[];
  /** True when every check is within tolerance. */
  ok: boolean;
}

/** The confirm verdict (`POST /owned/import/{id}/confirm`). */
export interface ImportConfirmOutput {
  /** The job that was confirmed. */
  job_id: string;
  /** The claimed lineage index, when the run was recorded. */
  lineage_index: number | null;
  /** Whether the built source became the application's Money source. */
  promoted: boolean;
  /** Where it was published (`XMONEY_GENERATED_DB_PATH`). */
  promoted_to: string | null;
  /** The full ETL report (the UI shows the reconciliation checks). */
  etl: EtlReport;
}

/** One job's public view (`GET /owned/import/{id}`). */
export interface ImportJobView {
  /** The opaque job id. */
  id: string;
  /** The lifecycle state. */
  status: ImportJobStatus;
  /** Creation time (Unix seconds). */
  created_unix: number;
  /** The failure reason, when the job failed. */
  error: string | null;
  /** The preview, while it exists. */
  preview: ImportPreview | null;
}

/** One recorded `.mny` import (the lineage table, `GET /owned/imports`). */
export interface ImportLineage {
  /** Owned-table autoincrement id. */
  id: number;
  /** Namespace index of the import. */
  lineage_index: number;
  /** Free-form label (the file's original name). */
  tag: string;
  /** SHA-256 of the imported `.mny` bytes. */
  fingerprint: string;
  /** The uploaded file name, when known. */
  filename: string | null;
  /** Where the generated per-job source SQLite lives. */
  source_path: string;
  /** Per-table upserted row counts as a JSON object (string). */
  counts_json: string;
  /** UTC timestamp (`YYYY-MM-DD HH:MM:SS`) of the recording. */
  imported_at: string;
}
