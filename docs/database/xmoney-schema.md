# The XMoney-owned schema (Task 003)

XMoney works with **two databases**:

| | Source | Owned |
|---|---|---|
| File | `data/money.sqlite` | `xmoney.sqlite` (inside the container: `/owned/xmoney.sqlite`) |
| Origin | Jackcess export of `papa.mny` | Created and migrated by the backend |
| Mount | `./data:/data:ro` (read-only) | named volume `xmoney-owned:/owned` (writable) |
| Connections | `SQLITE_OPEN_READ_ONLY` + `query_only` | `READ_WRITE \| CREATE` + `foreign_keys = ON` |
| Foreign keys | **none** (handle convention only) | **declared and enforced** |
| Content | 60 tables / 6 views / 19,954 rows | the domain model (populated by the Task 004 ETL) |
| Lifecycle | immutable, checksum-verified | disposable: drop the volume, re-run the ETL |

The source stays immutable by design; the owned database is where XMoney
owns its storage layout, keys, indexes and migration story. The owned
schema **mirrors the domain model** ([domain-model.md](../architecture/domain-model.md))
— it does not copy the Money schema (104 `ACCT` columns stay in the
source, browsable through the explorer).

## 1. Design rules

1. **Surrogate key + provenance.** Every table has
   `id INTEGER PRIMARY KEY` (owned) and
   `source_id INTEGER NOT NULL UNIQUE` (the Money handle the row was
   migrated from: `hcrnc`, `hcat`, `hpay`, `hacct`, `hsec`, `htrn`,
   `TRN_XFER.htrnFrom`, `hbgt`, `hbgtitm`). `UNIQUE(source_id)` makes the
   ETL (Task 004) idempotent — re-runs upsert on conflict instead of
   duplicating — and keeps a stable join back to the source for
   reconciliation. Exception since migration 0002 (Task 006):
   `accounts.source_id` is **nullable** — rows created inside XMoney have
   no Money handle, and the ETL's conflict policy never touches them.
2. **Amounts are minor units.** `amount_minor`, `vat_minor`,
   `original_amount_minor`, `monthly_minor`, `occasional_minor` are
   `INTEGER` at the Jet MONEY ×10000 scale — the same representation
   `xmoney_core::domain::Amount` uses. The single rounding step from the
   source's currency-unit reals happens in `Amount::from_currency_units`,
   never in SQL.
3. **Balances are not stored.** Computed as
   `SUM(transactions.amount_minor)` per account (invariant: the source's
   `XACCT.amtBalance` is a Jet null-sentinel).
4. **Names are plain `TEXT NOT NULL`** except `budgets.name`, which is
   nullable: the control-char placeholder quirk (`BGT.szFull` =
   `'\x01\x02\x03'`) resolves to `NULL` at migration time — junk is never
   stored.
5. **Dates are `TEXT 'YYYY-MM-DD'` or `NULL`**, shape-checked by a DDL
   `CHECK … GLOB` on `transactions.date`; calendar exactness (and the
   single NULL-date row of the source) is core's business, not the
   schema's.
6. **Declared foreign keys** (enforced per connection with
   `PRAGMA foreign_keys = ON` — a per-connection pragma, exactly like
   `query_only` on the source):
   - `accounts.currency_id → currencies(id)` (nullable: `ACCT.hcrnc` may
     be unset, mirroring the domain);
   - `categories.parent_id → categories(id)` (self-reference);
   - `transactions.account_id → accounts(id)` **NOT NULL**, plus nullable
     `category_id`, `payee_id`, `security_id`, `original_currency_id`;
   - `securities.currency_id → currencies(id)` (nullable);
   - `transfers.from_transaction_id` / `to_transaction_id →
     transactions(id)`, both `UNIQUE`, `CHECK (from <> to)`;
   - `budget_items.budget_id → budgets(id)` **ON DELETE CASCADE**,
     nullable `category_id`;
   - `transaction_splits.transaction_id → transactions(id)` **ON DELETE
     CASCADE**, nullable `category_id → categories(id)` (since 0003).
7. **Indexes** on the hot access paths (the same ones the source has):
   `transactions(account_id, date)`, `transactions(date)`,
   `transactions(category_id)`, `transactions(payee_id)`,
   `budget_items(budget_id)`. The `UNIQUE` constraints create their own
   indexes (`source_id`, transfer legs).

## 2. Tables

| Table | Purpose | Source | Keys |
|---|---|---|---|
| `currencies` | ISO code + symbol + name | `CRNC` | `id`, `UNIQUE(source_id)` |
| `categories` | hierarchy (`parent_id`, `level`) + `tax` flag; `source_id` **nullable** since 0005 (user-created rows) | `CAT` | `id`, `UNIQUE(source_id)`, FK `parent_id` |
| `payees` | payee/counter names + `hidden` (`PAY.fHidden`) since 0005; `source_id` **nullable** since 0005 | `PAY` | `id`, `UNIQUE(source_id)` |
| `sic_codes` | SIC → category mapping (127 rows), XMoney-native since 0005 | `SIC` | `sic` PK, FK `category_id` |
| `accounts` | name, currency, `account_kind`, `institution`, `closed`/`closed_on` — **no balance column**; `source_id` **nullable** since 0002 (user-created rows); `icon_id`/`icon_color` (the per-account pictogram choice, NULL = the kind's default / the catalogue's suggestion) since 0004 | `ACCT` (+ `ACCT.at`, `FI`) | `id`, `UNIQUE(source_id)`, FK `currency_id` |
| `securities` | name, symbol, currency, country; `watchlist`/`maturity_date`/`coupon_rate` since 0008 (`SEC.fWatch`/`dtMaturity`/`dIntRate`) | `SEC` | `id`, `UNIQUE(source_id)`, FK `currency_id` |
| `transactions` | the ledger: account/category/payee/date/amounts/vat/memo/security/original-currency; `status` (`uncleared`/`cleared`/`reconciled`) since 0003; `source_id` **nullable** since 0006 (user-created rows — recording an occurrence) | `TRN` (+ `status`, XMoney-only) | `id`, `UNIQUE(source_id)`, 5 FKs, date `CHECK`, status `CHECK` |
| `transfers` | one row per `TRN_XFER` pair, both legs | `TRN_XFER` | `id`, `UNIQUE(source_id)`, 2 FKs `UNIQUE`, `CHECK` |
| `transaction_splits` | category shares of a transaction (XMoney-native since 0003; `TRN_SPLIT` is empty in the source) | — | `id`, FK `transaction_id` CASCADE, FK `category_id` |
| `recurrences` | the recurrence rule (frequency `monthly`/`quarterly`/`yearly`, start/end, `paused`, the `materialized_until` grid cursor); `source_id` = the TRN family anchor's `htrn`, NULL = created in XMoney — XMoney-native since 0006 | `TRN` (`frq` groups) | `id`, `UNIQUE(source_id)`, FK `account_id`, date `CHECK`s |
| `recurrence_occurrences` | lazily materialised due dates (`pending`/`recorded`/`skipped`, `transaction_id` when recorded) — XMoney-native since 0006 | — | `id`, `UNIQUE(recurrence_id, due_date)`, FK `recurrence_id` CASCADE, FK `transaction_id` |
| `budgets` | name (nullable), start/end; `source_id` **nullable** since 0007 (the ETL seeds the source's one budget once — ADR-022) | `BGT` | `id`, `UNIQUE(source_id)`, date `CHECK`s |
| `budget_items` | budget line: category, monthly/occasional minor amounts (`CHECK (... >= 0)` since 0007); `source_id` **nullable** since 0007 (user-created lines) | `BGT_ITM` | `id`, `UNIQUE(source_id)`, FK `budget_id` CASCADE |
| `positions` | quantity per security (**REAL**, `CHECK >= 0`); nullable `account_id` (the source's rows 2/4 carry none); `source_id` **nullable** since 0008 (user-created rows) | `SOQ` | `id`, `UNIQUE(source_id)`, FK `security_id` CASCADE, FK `account_id` SET NULL |
| `price_observations` | one price per security and date (`price_minor`, provider `source` verbatim; NULL source = manual entry) | `SP` | `id`, `UNIQUE(source_id)`, FK `security_id` CASCADE |
| `investment_details` | per-transaction price/quantity/commission/lot of an investment transaction | `TRN_INV` | `transaction_id` PK, FK `transactions(id)` CASCADE |
| `fx_rates` | exchange rate per (from, to, effective date); `reversed` verbatim (`fReversed`); ETL-only family (no `source_id` — `CRNC_EXCHG` has no handle) | `CRNC_EXCHG` | `id`, UNIQUE(from, to, effective date), 2 FKs |
| `schema_migrations` | migration bookkeeping (created before any migration) | — | `version` |

## 3. Migration story

- Migrations live in
  `xmoney-persistence/src/migrations/*.sql` and are embedded with
  `include_str!` into a **static, append-only catalogue** in
  `xmoney-persistence/src/owned.rs` (`MIGRATIONS`: version, name, SQL).
- `OwnedDatabase::open` creates the file (and its parent directory),
  enables `foreign_keys`, creates `schema_migrations` if missing and
  applies every migration with a version greater than the recorded
  maximum — each inside its own transaction, stamped with a UTC
  `applied_at`. **Idempotent**: re-opening (every backend start, every
  test) applies nothing.
- Rules: never edit an applied migration; add a new file and append an
  entry with the next version (`0003_…`). The catalogue is code-reviewed
  like any other migration. Migrations toggle `foreign_keys` around
  themselves (a rebuild on a **populated** volume otherwise fails — see
  CLAUDE.md).
- The owned database is otherwise **disposable**: `docker compose down -v`
  (or dropping the `xmoney-owned` volume) plus a backend start rebuilds
  the empty schema; Task 004 refills it from the source.
- Ownership: the backend image pre-creates `/owned` owned by uid 10001,
  so a *fresh* named volume inherits the right ownership and the
  runtime user can write without any host-side setup (the Jetson has no
  `sudo`).

## 4. The ETL (Task 004)

`POST /api/v1/owned/etl` runs the one-way migration, orchestrated by
`xmoney-persistence::etl` — the only crate that sees both adapters
(**ADR-014**). It is idempotent and runs the fifteen families in FK order
inside a single owned-database transaction:

1. `currencies` → `categories` → `payees` → `sic_codes` → `accounts`
   → `securities` (categories resolve `parent_id` in a second pass
   through the `source_id` subquery, so handle order does not matter;
   the securities upsert carries the watchlist flag and the bond
   fields since Task 012);
2. `transactions` (mapping `TRN.amt` through `Amount::from_currency_units`
   to `amount_minor`, preserving the NULL-date row and the
   `lHcrncUser`/`amtUser` original-currency fields);
3. `transfers` (one row per `TRN_XFER`, verified pair-clean: 726/726/0/0;
   `source_id` = `htrnFrom`, the pair table's PK);
4. `positions` (`SOQ`) → `price_observations` (`SP`) →
   `investment_details` (`TRN_INV` JOIN `TRN`) → `fx_rates`
   (`CRNC_EXCHG`) — Task 012's five families, wholesale re-syncs;
5. `budgets` → `budget_items` (control-char names → `NULL`; the
   budget row seeds once — ADR-022);
6. `recurrences` (Task 010's backfill, outside the FK order — it
   only reads `transactions`).

Every step is an upsert on `source_id`, so a re-run converges
(`sic_codes` re-syncs wholesale — the mapping is source-owned;
`payees.hidden` is monotonic, see ADR-019). After the commit,
reconciliation compares source vs owned:

- row counts per table (exact; `accounts`, `categories` and `payees`
  count **only** rows with a `source_id`, so XMoney-created rows never
  break the check);
- per-account balances vs `v_SALDI_CONTO` (67 accounts);
- per-year income/expense/net vs `v_RENDCONTO_ANNUALE` (27 years),
  recomputed from the owned tables with the same exclusion rules the
  view applies (NULL dates, transfer legs, `Trasf.%` categories).

Tolerance is half a cent (0.005 currency units): the Money views round
to 2 decimals while the owned side stores exact ×10000 minor units.
On the real source the run migrates **44 currencies / 346 categories /
203 payees / 127 SIC mappings / 67 accounts / 64 securities / 12,988
transactions / 726 transfers / 4 positions / 12 price observations /
2 investment details / 11 fx rates / 1 budget / 5 budget items** and
every check passes (`ok: true`). The report carries counts and aggregates
only — never names — so it is log-safe.

## 5. Deliberately not carried over

`TRN_SPLIT` (splits — the table is **empty** in the source, so Task
007's `transaction_splits` is an XMoney-native feature, not a
migration), `LOT`/`IVTY`/`SEC_SPLIT` (empty in the source — lots and
splits are deferred, ADR-023) and the ~99 remaining `ACCT` columns
stay in the **source** — queryable through the explorer, modelled by
the tasks that need them. (`CRNC_EXCHG`, `SP` and `SOQ` were on this
list until Task 012 modelled them — §12. So are the tax columns:
`TAXLINE` is **empty** in the source and `Tax Rate Custom Pool`
(**5 rows** — Money's standard 26-column US tax tables) is
**dormant and unreferenced** (no `CAT` column points at it, its only
consumer TAXLINE is empty); `CAT.dVat` (345 NULLs + 1 zero) and
`CAT.fBusiness` (constant 0) are dead. Issue #31's tax review
surface reads `CAT.fTax` — the only live tax column — and defers the
pool, ADR-036.) The owned schema adds no meaning the domain model
does not have yet.

## 6. The accounts write path (Task 006, migration 0002)

`0002_accounts_write.sql` **rebuilds** `accounts` (create-copy-drop-rename,
the transactions FK re-resolves by name) and adds the write path:

- `source_id` becomes nullable — `NULL` marks a row created inside
  XMoney; the ETL's reconcile query skips them (`WHERE source_id IS NOT
  NULL`) and its upsert policy never overwrites user edits on them;
- `account_kind TEXT NOT NULL DEFAULT 'bank' CHECK (IN ('bank','cash',
  'credit','investment','other'))` — the XMoney classification seeded
  from `ACCT.at` (uninterpreted in the domain model);
- `institution TEXT` — the financial institution, seeded via
  `ACCT.hfi → FI.szFull` (a dangling `hfi` stays `NULL`);
- `closed` stays `0/1 CHECK`, plus `closed_on TEXT` with the same
  `GLOB` date shape as `transactions.date` — stamped once on close
  (`COALESCE` keeps the first stamp; reopen clears it). Close is
  non-destructive: the row and its transactions remain.

**Currency identity is the source handle end-to-end** (`CRNC.hcrnc`):
`AccountInput.currency_id` is the handle, resolved to the owned
`currencies.id` on write (`SELECT id … WHERE source_id = ?`) and
exposed back as the handle on read. A read → edit round trip needs no
translation table.

API surface (`xmoney-api`, tag `owned`):

| Endpoint | Behaviour |
|---|---|
| `GET /api/v1/owned/accounts` | every account with **computed** balance (`COALESCE(SUM(amount_minor),0)`) and transaction count, ordered by name |
| `POST /api/v1/owned/accounts` | create (`201`); name required (trimmed, empty → `400`), currency handle checked (`400` if unknown) |
| `PATCH /api/v1/owned/accounts/{id}` | full replace of the managed fields; `404` when absent |
| `POST /api/v1/owned/accounts/{id}/close` | stamps `closed`/`closed_on` (idempotent); `404` when absent |
| `POST /api/v1/owned/accounts/{id}/reopen` | clears both; `404` when absent |

ETL conflict policy for re-runs (**ADR-016**): source-derived fields
(name, currency, kind, institution) re-sync from the source;
`closed = MAX(closed, excluded.closed)` makes the close monotonic (a
user reopen is re-closed by the next ETL, but a user *close* survives a
source reopen); user-created rows are never touched.

## 7. The transaction register (Task 007, migration 0003)

`0003_transaction_status.sql` adds the register's write path — both
additions are **XMoney's own features** (nothing is migrated into
them): the source's `dtCleared` is empty on all 12,988 rows and
`TRN_SPLIT` has 0 rows.

- `transactions.status TEXT NOT NULL DEFAULT 'uncleared' CHECK (IN
  ('uncleared','cleared','reconciled'))` — the clearing status, a
  stepping stone towards reconciliation *sessions* (REC-001); the ETL
  seeds every transaction `uncleared`.
- `transaction_splits` (`id`, `transaction_id` FK **ON DELETE
  CASCADE**, nullable `category_id`, `amount_minor`, `memo`) plus an
  index on `transaction_id` — one transaction's category shares,
  modelled XMoney-native.

API surface (`xmoney-api`, tag `owned`):

| Endpoint | Behaviour |
|---|---|
| `GET /api/v1/owned/transactions` | the register: filters `account`/`category`/`payee`/`status`/`q` (memo)/`from`/`to`, `limit`/`offset` pagination with `total`; ordered `(t.date IS NULL), t.date DESC, t.id DESC`; each row carries the resolved names **and**, for `TRN_XFER` members, the transfer counterpart (`transfer: {transaction_id, account_name}`) so the UI shows one "transfer to «account»" link instead of a duplicated pair |
| `PATCH /api/v1/owned/transactions/{id}/status` | set the clearing status; `400` on an unknown status, `404` when absent |
| `GET /api/v1/owned/transactions/{id}/splits` | the transaction's splits |
| `POST /api/v1/owned/transactions/{id}/splits` | add a split (amount required, category/memo optional); `201` |
| `DELETE /api/v1/owned/splits/{id}` | remove a split; `204` |
| `GET /api/v1/owned/categories` | owned categories (filter dropdown) |
| `GET /api/v1/owned/payees` | owned payees (filter dropdown) |

## 8. Categories & payees (Task 008, migration 0005)

`0005_categories_payees.sql` rebuilds the two 0001 mirror tables and
adds the SIC mapping, following the 0002 pattern (create-copy-drop-
rename, `foreign_keys` toggled around it):

- `categories.source_id` becomes **nullable** — `NULL` marks a row
  created inside XMoney (the ETL never touches it); `parent_id`/
  `level`/`tax` keep their 0001 shape;
- `payees.source_id` becomes nullable and `payees.hidden` carries
  `PAY.fHidden` (source-seeded, user-togglable; the ETL re-run is
  monotonic — `hidden = MAX(hidden, excluded.hidden)`);
- `sic_codes` (`sic` PK, `category_id` FK NOT NULL) stores the
  source's SIC → category mapping (127 rows, every `hcat` resolvable
  in `CAT`) with an index on `category_id`.

Write-path policy (**ADR-019**):

- **Level recompute** — `categories.level` is recomputed by a
  recursive CTE after every create/update, so it always matches the
  real parent chain (the source's `nLevel` is a hint, not a truth);
  a parent that would create a **cycle** is rejected (`400`).
- **Delete-in-use** — a category is deleted only when nothing
  references it: no transactions, no splits, no budget items, no
  children, no SIC mappings (otherwise `409 in_use`); children are
  *not* cascaded (they must be moved or deleted first). A payee is
  deleted only when no transaction references it (`409 in_use`).
- **ETL re-run** — source fields re-sync (name/parent/level/tax,
  `hidden` monotonic, `sic_codes` wholesale re-sync); user-created
  rows (`source_id IS NULL`) are untouched (same policy as `status`,
  ADR-018).

API surface (`xmoney-api`, tag `owned`):

| Endpoint | Behaviour |
|---|---|
| `GET /api/v1/owned/categories` | owned categories with `source_id`, `parent_id`, `level`, `tax` and a computed `transaction_count` (transactions + splits) |
| `POST /api/v1/owned/categories` | create inside XMoney (`source_id NULL`); `parent_id` optional, cycles rejected |
| `PATCH /api/v1/owned/categories/{id}` | update name/parent/tax; level recomputed; `404` when absent |
| `DELETE /api/v1/owned/categories/{id}` | delete-in-use policy above; `204` or `409 in_use` |
| `GET /api/v1/owned/payees` | owned payees with `source_id`, `hidden` and a computed `transaction_count` |
| `POST /api/v1/owned/payees` | create inside XMoney (`source_id NULL`) |
| `PATCH /api/v1/owned/payees/{id}` | update name/hidden; `404` when absent |
| `DELETE /api/v1/owned/payees/{id}` | delete-in-use policy above; `204` or `409 in_use` |
| `GET /api/v1/owned/sic-mappings` | the SIC → category mapping with resolved category names (read-only) |

**Tax review surface (issue #31, ADR-036).** The `/categories` page
carries a dedicated «Categorie di imposta» section: a flat review
list of **every** category (the API's `CATEGORIES_SELECT` order —
`name COLLATE NOCASE, id` — no client sort), a marked-count badge, a
tri-state **ephemeral** filter (all/marked/unmarked; a signal, never
persisted), a `parentNameFor` breadcrumb on child rows (the
hierarchy context a flat list needs to «find unmarked entries»), the
per-row transaction count (balances-unchanged made visible) and the
#40 origin badge. Toggling a row's flag is a **direct row action →
D11 confirm** (mark: positive tone; unmark: neutral) and reuses
`PATCH /owned/categories/{id}`: the backend UPDATE rewrites every
column of the input and `CategoryInput.group_id` is
`#[serde(default)]`, so the toggle **echoes** `name`/`parent_id`/
`group_id` — omitting `group_id` would silently clear the
assignment. The flag never propagates to children and never touches
balances. Source verification: `CAT.fTax` is the only live tax
column (56 of 346 in the real database); `TAXLINE` empty; `Tax Rate
Custom Pool` dormant/unreferenced; `CAT.dVat`/`CAT.fBusiness` dead
(§5). ETL policy: `tax` re-syncs **wholesale** (the family policy) —
an imported category's toggle is re-synced from the source at the
next ETL run, while user-created rows (`source_id IS NULL`) are
never touched.

## 9. Reports (Task 009)

No migration: the reports read the owned tables the earlier tasks
already populated (`transactions`, `transfers`, `categories`,
`accounts`).

**Annual aggregation** — `GET /api/v1/owned/reports/annual` (tag
`owned`) returns `[AnnualReport]` (`year`, `operations`, `income`,
`expenses`, `net`, newest year first). The query is a single shared
constant, `ANNUAL_AGGREGATES_SQL` in `xmoney-persistence/src/owned.rs`,
used by **both** the endpoint and the ETL reconcile step 3 (the
`annual/<year>/*` checks against `v_RENDCONTO_ANNUALE`) — so the
reconcile exercises the exact query the endpoint serves and the two
cannot drift (**ADR-020**). Its semantics:

- grouped by `strftime('%Y', t.date)`, ordered `anno DESC`;
- **exclusions** (the `v_RENDCONTO_ANNUALE`-parity rules): NULL
  dates, both legs of a `transfers` pair, and rows whose category
  name starts `Trasf.` (`c.name NOT LIKE 'Trasf.%'`, or the
  category is NULL) — Money's own transfer categories;
- **sign convention** (Money's): `income` sums positive amounts,
  `expenses` sums negative amounts (so `expenses` is ≤ 0), `net` is
  the raw sum;
- the sums are **unconverted** across currencies (one `f64` per
  year — no FX policy yet; see ADR-020), rounded to 2 decimals;
- a non-numeric year is `Error::Database` (the TEXT cast cannot
  silently drop rows).

**Balances & portfolio** — the `/reports` page reuses
`GET /owned/accounts` (computed balances, never stored) for the
per-account balances table; the portfolio figure is **best-effort**:
the sum of the `investment`-kind account balances, unconverted (the
real net-worth engine with valuation + FX is Task 012). The overview
page's financial card shows the latest year (`latestReport`) and the
same best-effort portfolio total — the two pure helpers
(`latestReport`, `portfolioValue`) live in the reports component
module and are imported by the overview (single source of truth).

API surface (tag `owned`):

| Endpoint | Behaviour |
|---|---|
| `GET /api/v1/owned/reports/annual` | per-year income/expense/net + operation counts, newest first; `[]` before the ETL has run |

## 10. Schedule — rules, occurrences & projection (Task 010, migration 0006)

`0006_recurrences.sql` rebuilds `transactions` (the standard
create-copy-drop-rename pattern of 0002/0005, `foreign_keys`
toggled around it) to relax `source_id` to **nullable** — `NULL`
marks a row created inside XMoney, and recording an occurrence is
the first user-transaction creation — recreates the four 0001
indexes verbatim, and adds the recurrence family (**ADR-021**):

- `recurrences` — one rule per TRN family (`frq IN (3,4,5)` grouped
  by account/category/payee/frequency; the family's **last**
  transaction is the best-effort anchor: its date seeds the grid,
  its `htrn` is the rule's `source_id`). `paused`, `end_date` and
  the `materialized_until` grid cursor are XMoney-native fields the
  ETL never touches.
- `recurrence_occurrences` — due dates materialised **lazily** by
  `materialize_occurrences()` (called by the read endpoints and the
  ETL backfill) over a −60 days / +365 days window; only dates past
  the per-rule cursor are inserted (`INSERT OR IGNORE`, so a
  user-edited row survives); `MAX_GRID_STEPS` caps the walk.
  Amounts/memos are **not** stored — the read model joins the rule,
  so a rule edit propagates to pending occurrences and a recorded
  occurrence touches only its own row.

Write-path policy (**ADR-021**):

- **ETL backfill** — 24 families in the real DB; a group whose
  account dangles skips. Re-run: source fields re-sync, `paused`/
  `end_date`/`materialized_until` untouched, a changed anchor drops
  the rule's *pending* occurrences and resets the cursor
  (recorded/skipped survive).
- **Recording** — `POST /owned/occurrences/{id}/record` inserts the
  transaction (`source_id NULL`, `status uncleared`, date =
  due_date) and marks the occurrence `recorded`; recording twice is
  `409 in_use`. Skipping/moving/un-skipping keep the grid intact.
- **Projection** — opening balance (transactions strictly before
  `from`, NULL dates excluded) + pending occurrences in the range;
  every other in-window transaction folds into one aggregate row
  (no double counting — BIL-002).

API surface (`xmoney-api`, tag `owned`):

| Endpoint | Behaviour |
|---|---|
| `GET /api/v1/owned/recurrences` | rules with resolved account/category/payee names, amounts, frequency, period and `paused` |
| `POST /api/v1/owned/recurrences` | create a rule (`source_id NULL`); `end < start` → `400` |
| `PATCH /api/v1/owned/recurrences/{id}` | update the rule; pending occurrences follow (no copy) |
| `POST /api/v1/owned/recurrences/{id}/pause` · `/resume` | toggle `paused`; occurrences leave/return to the schedule |
| `DELETE /api/v1/owned/recurrences/{id}` | delete the rule and its occurrences (CASCADE); `204` |
| `GET /api/v1/owned/occurrences` | materialised due dates (account/status filters); each run materialises first |
| `PATCH /api/v1/owned/occurrences/{id}` | move a due date (a clash on the rule's grid → `409`) |
| `POST /api/v1/owned/occurrences/{id}/record` | create the transaction, mark `recorded`; `201`, twice → `409 in_use` |
| `GET /api/v1/owned/projection?account&from&to` | cash-flow projection (opening + pending occurrences + aggregate row) |

## 11. Budgets — plan vs actual (Task 011, migration 0007)

`0007_budgets_write.sql` rebuilds `budgets` and `budget_items` (the
standard create-copy-drop-rename pattern, `foreign_keys` toggled
around them) to relax `source_id` to **nullable** on both — the ETL
seeds the source's one budget **once** (`ON CONFLICT(source_id) DO
NOTHING`: the real `BGT` row is junk — a control-char name, NULL
dates — and the user is expected to rename/period it inside XMoney,
**ADR-022**) — and adds `CHECK (... >= 0)` to the two amount columns
(a plan never holds a negative line). `budget_items`' index dies
with the table and is recreated; the `UNIQUE(source_id)` is
re-declared in the DDL (SQLite's UNIQUE admits multiple NULLs, so
user-created lines coexist).

Variance semantics (`GET /owned/budgets/{id}/variance`):

- **months** = the calendar months the *closed* period spans
  (`months_spanned`, inclusive: 2026-01-01 → 2026-12-31 = 12). A
  half-defined or dateless period leaves **every figure null** — the
  plan stands alone, there is no window to compare against.
- **planned** = `monthly × months + occasional` per line (the
  minor-unit amounts re-encoded through `Amount`).
- **actual** = the category ledger sum inside the period, Money's
  conventions: NULL dates excluded, **both legs of a transfer pair**
  excluded, only categorised transactions, **no category roll-up**
  (a child category's spend belongs to the child — one grouped
  query, never a recursive walk).
- **variance** = `actual + planned` (Money's sign convention: a
  negative expense plus a positive plan; **positive = within
  budget**). Totals are the per-line sums.

Guard split (the ADR-016/019 convention): an owned-table id that
does not exist → `404` (`require_budget`); an input **source handle**
that dangles (category, budget) → `400` (`require_ref`).

API surface (`xmoney-api`, tag `owned`):

| Endpoint | Behaviour |
|---|---|
| `GET /api/v1/owned/budgets` | budgets with their plan lines (category names resolved, amounts in currency units) |
| `POST /api/v1/owned/budgets` | create a budget (`source_id NULL`); `end < start` → `400` |
| `PATCH /api/v1/owned/budgets/{id}` | update name/period; `404` on an unknown id |
| `DELETE /api/v1/owned/budgets/{id}` | delete the budget and its lines (CASCADE); `204` |
| `GET /api/v1/owned/budgets/{id}/variance` | the plan-vs-actual report (null figures without a closed period) |
| `POST /api/v1/owned/budget-items` | add a plan line (`source_id NULL`); dangling category/budget → `400`; negative amounts → `400` |
| `PATCH /api/v1/owned/budget-items/{id}` | update category/amounts; `404` on an unknown id |
| `DELETE /api/v1/owned/budget-items/{id}` | delete the line; `204` |

ETL re-run policy (**ADR-022**): the budget row itself is
**seed-once** (the conflict clause does nothing — a user's name or
period never gets clobbered); the lines re-sync **wholesale** (they
are the real plan data: `budget_id`/`category_id`/amounts), while
user-created lines (`source_id IS NULL`) are untouched.

## 12. Investments — securities, positions, prices & FX (Task 012, migration 0008)

`0008_investments.sql` extends the registry and adds the four
investment tables (**ADR-023**):

- `securities` gains **three source-backed columns via ALTER** (the
  0004 pattern — no rebuild): `watchlist` (`SEC.fWatch`),
  `maturity_date` (`SEC.dtMaturity`, empty-string-filtered) and
  `coupon_rate` (`SEC.dIntRate`, verbatim). Unlike 0004's user
  columns these are source fields: the ETL re-syncs them wholesale.
- `positions` mirrors `SOQ`: quantity per security (**REAL** — Money's
  share quantity is fractional, `TRN_INV.fFract` exists for it; only
  prices/commissions are `*_minor` integers), nullable `account_id`
  (the real export's rows 2/4 carry no account), `source_id UNIQUE`
  (NULL = created in XMoney). `CHECK (quantity >= 0)`.
- `price_observations` mirrors `SP`: one price per security and date,
  the provider (`SP.src`) carried verbatim; NULL `source` marks a
  **manual entry** (the page's manual-price dialog).
- `investment_details` mirrors `TRN_INV`, keyed on the transaction it
  describes (`TRN_INV.htrn` = `transactions.source_id`): price,
  quantity, commission and lot. The ETL JOINs `TRN_INV` against
  `TRN`, so a dangling `htrn` row is skipped rather than failing the
  FK.
- `fx_rates` mirrors `CRNC_EXCHG` — no handle in the source, so the
  (from, to, effective date) triple is the upsert key (UNIQUE index).
  `reversed` (`fReversed`) is carried verbatim (all 0 in the source)
  and consumed by the valuation; the family is ETL-only (no user
  rows).

Valuation semantics (`GET /owned/portfolio?as_of=` — the parameter
is **required**, there is no implicit "today"):

- **Quote** = the newest observation with `date <= as_of` (never a
  future price — T05's rule, expressed as a `MAX(date)` correlated
  subquery in `PORTFOLIO_SELECT`). `quote_status`: `fresh` when the
  quote is dated within `STALE_QUOTE_DAYS` (30) of `as_of`, else
  `stale`, else `missing`.
- **Value** = quantity × quote price in the security's currency. A
  zero quantity is honestly zero; a missing quote leaves the value
  **null** and flips the valuation's `complete` flag — never a
  silent zero (T10).
- **Cost** = Σ(buy) − Σ(sell) over the security's investment
  transactions (sign from the transaction amount), allocated across
  the security's positions **proportionally by quantity**; a zero
  total quantity allocates nothing (the real `SOQ` rows are all 0.0,
  so the real portfolio's cost column is null today).
- **Gain** = value − cost, Money's convention (null when either
  side is null).
- **FX**: the newest `fx_rates` row with `effective_date <= as_of`
  per currency pair (ascending scan, last write wins — the same
  last-valid rule as quotes). Same currency needs no rate; a direct
  rate divides, a reversed rate multiplies; no rate at all →
  `converted_value` null + `fx_missing` (the page renders a warning
  icon, the figure is never invented).
- **Groups**: positions group by account (the NULL-account group
  sorts last); the group subtotal and the portfolio total sum the
  *convertible* items only (best-effort — the Task 009
  unconverted-mix policy), flagged by `complete`.

ETL re-run policy (ADR-023): securities and the four families
re-sync **wholesale** per source handle (they are source data);
user-created rows (`source_id IS NULL` — positions and manual price
observations) are never touched. The reconcile gained `rows/*`
checks for all five families.

API surface (`xmoney-api`, tag `owned`):

| Endpoint | Behaviour |
|---|---|
| `GET /api/v1/owned/securities` | the registry (watchlist/bond fields, currency ISO resolved) |
| `GET /api/v1/owned/positions` | positions with security/account names resolved |
| `POST /api/v1/owned/positions` | create (`source_id NULL`); dangling security/account → `400` |
| `PATCH /api/v1/owned/positions/{id}` | update security/account/quantity; `404` on an unknown id |
| `DELETE /api/v1/owned/positions/{id}` | delete; `204` |
| `GET /api/v1/owned/portfolio?as_of=` | the as-of valuation (required param; empty string → `400`) |
| `GET /api/v1/owned/price-observations` | history, optional `security`/`from`/`to` filters |
| `POST /api/v1/owned/price-observations` | manual entry (`source_id`/`source` NULL) |
| `DELETE /api/v1/owned/price-observations/{id}` | delete an entry; `204` |
| `GET /api/v1/owned/investment-transactions` | `TRN_INV`-expanded ledger rows, optional `security` filter |

## 13. Market data, listings & portfolio history (EPIC #3, migration 0011)

`0011_market_data.sql` (schema version **11**, **ADR-031**) adds the
provider layer and the quote-provenance columns; the valuation
semantics it feeds are **ADR-030** (FIFO lots, cost basis) and
**ADR-032** (history grid, honest gaps):

- `security_listings` maps a security to a provider listing (the
  port's `ListingRef`): `provider` + `provider_key` (+ optional
  `provider_key2`), `mic` and a `currency_iso` quotation override.
  The unique index `(security_id, provider, provider_key)` is the
  refresh service's idempotency key — re-creating a listing **updates
  the mapping** (the api flow test pins it); `manual = 1` marks a
  user-created mapping (every API write sets it) and
  `CHECK (manual IN (0,1))` is the only integrity rule.
- `price_observations` gains four provider columns **via ALTER** (the
  0004/0008 pattern — no rebuild): `observed_at`/`retrieved_at`
  (RFC 3339), `previous_close_minor` (the same ×10000 scale as every
  money column, `CHECK ≥ 0`) and `provider_key` — the provider NAME
  of the row, **NULL** on ETL and manual entries. The partial unique
  index `(security_id, date, provider_key) WHERE provider_key IS NOT
  NULL` is the refresh upsert's conflict target: one provider row per
  security and date, while the ETL's wholesale re-sync
  (`ON CONFLICT(source_id)`) and the manual entries (provider_key
  NULL) never collide with it (SQLite allows multiple NULLs in a
  UNIQUE index).

The **refresh service** (`xmoney-application/src/quotes.rs`) is
transport-neutral: `POST /owned/quotes/refresh` (REST) and the
`owned_refresh_quotes`/`owned_quote_status`/`owned_refresh_quote_history`
Tauri commands call the same `QuoteRefreshService`. Its windows are
the `XMONEY_QUOTE_*_SECS` env family (`QuoteConfig::from_env`, both
editions): `XMONEY_QUOTE_TTL_SECS` (default 300 — in-process cache),
`XMONEY_QUOTE_RATE_LIMIT_SECS` (default 60 — per-listing spacing) and
`XMONEY_QUOTE_STALE_SECS` (default 86400 — the status flag). Offline
or on provider failure the service keeps serving the last recorded
quotes **with their dates**; a failure never fabricates a price.

The providers are **compiled in** (no selection env): **Milano
Finanza** serves the quotes (ADR-031 — the user-approved keyless
endpoints + the bundled listings registry
`xmoney-marketdata/src/market-listings.json`) and **Frankfurter**
(ECB) the FX rates. `GET /owned/quotes/status` reports per-listing
freshness and the last refresh; `POST /owned/quotes/history`
backfills closes through the same refresh route; `GET /owned/quotes/fx`
resolves a rate on demand.

**Portfolio history** (`GET /owned/portfolio/history?to=&from=&account=`,
**ADR-032**): the grid is the range's endpoint dates ∪ every security
transaction date (kept whole — a transaction moves the holdings) ∪
every observation date (thinned deterministically under a 240-point
cap, newest kept); each point replays `holdings(as_of = date)` — the
ADR-030 FIFO lots struck at that date, never today's quantities ×
old prices. The honest shape: `market_value`/`invested_cost` null =
unvaluable (never an invented zero), an empty portfolio is `Some(0)`,
`comparable` = value ∧ cost ∧ converted value all present,
`complete` = comparable == positions. A missing `from` is the
**maximum period**: persistence resolves the earliest date the ledger
covers (MIN of the security-transaction and observation dates,
falling back to `to`), and the response's `from` is always the
resolved date.

API surface (tag `owned`, EPIC #3 additions):

| Endpoint | Behaviour |
|---|---|
| `GET /owned/holdings?as_of=` | the FIFO lot replay consolidated per security (quantity, cost basis, value via `price_observations`) |
| `GET /owned/holdings/{security_id}/lots?as_of=` | the lot history for one security |
| `GET/POST /owned/listings` · `PATCH/DELETE /owned/listings/{id}` | provider listing CRUD; recreate updates (idempotent key) |
| `POST /owned/quotes/refresh` | refresh every mapped listing (TTL cache + rate limit + dedupe) |
| `GET /owned/quotes/status` | freshness report per listing |
| `POST /owned/quotes/history` | backfill historical closes through the refresh route |
| `GET /owned/quotes/fx?from=&to=&date=` | on-demand FX rate (Frankfurter) |
| `GET /owned/portfolio/history?to=&from=&account=` | the reconstructed history grid (see above) |

## 14. Category groups (issue #28, migration 0013)

`0013_category_groups.sql` (schema version **13**, **ADR-034**)
turns Money's `CT` table into an owned, user-manageable vocabulary:

- `category_groups (id INTEGER PRIMARY KEY, source_id INTEGER UNIQUE,
  name TEXT NOT NULL)` — `source_id` = `CT.hct` (NULL = created in
  XMoney, the 0005/0009/0012 provenance pattern); `name` = `CT.szFull`.
- `categories.group_id INTEGER REFERENCES category_groups(id)` —
  nullable; NULL = unassigned. **Never inferred**: no group comes
  from a name, a parent, a SIC code or the tax flag (the real
  export's classification is degenerate — one `CT` row, `CAT.hct`
  constant 0 — and is imported as-is).
- No index on `group_id` (the `parent_id` precedent carries none;
  the page loads the whole hierarchy anyway).

ETL policy: `upsert_category_groups` runs immediately before the
categories upsert, guarded on `sqlite_master` for `CT` (a source
without CT leaves the table empty, `Ok(0)`). Group **names re-sync
wholesale**; the **assignment is seed-once** — the categories
upsert's ON CONFLICT clause never touches `group_id` (the ADR-018
`status` family), so a user's regrouping or clearing survives every
re-run. A NULL `hct` resolves to a NULL `group_id`. The reconcile
gains a range-filtered `rows/category_groups` check.

Write path: duplicate names (trim + `COLLATE NOCASE`) → 409 `in_use`
naming the existing canonical form (the #37 pattern); an unknown
group on a category input → 400 `invalid_parameter` (not 404);
`delete_group` **unassigns first, then deletes** (a group is a
vocabulary entry, not a referenced spine — no in-use 409).

Read model (`GROUPS_SELECT`): `category_count` = assigned
categories; `transaction_count` = transactions whose category is a
**direct** member — no subtree roll-up (the grouped-totals question
belongs to #19/#22). API: `GET/POST /owned/groups` +
`PATCH/DELETE /owned/groups/{id}`; the desktop commands
`owned_groups`/`create_owned_group`/`update_owned_group`/
`delete_owned_group` (lockstep count 91).

## 15. Classification dimensions (issue #30, migration 0014)

`0014_classifications.sql` (schema version **14**, **ADR-035**)
supports Money's two classification dimensions — the vocabularies
behind `TRN.hcls1`/`hcls2`:

- `classifications (id INTEGER PRIMARY KEY, source_id INTEGER UNIQUE,
  slot INTEGER, name TEXT NOT NULL)` — one row per dimension. The
  **real source's single `CT` row** (`hct = 0`, «Categoria») **is the
  category tree itself, not a dimension**: only `hct ≠ 0` rows are
  imported. `source_id` = `CT.hct` (NULL = created in XMoney);
  `slot` = `CT.ctid` when it is 1|2 (the slots the assignment columns
  reference), else the 1-based rank among the `hct ≠ 0` rows ordered
  by `hct`; NULL for user-created dimensions.
- `classification_items (id, source_id UNIQUE, classification_id
  NOT NULL REFERENCES classifications(id), name, parent_id FK,
  level)` — items live in the **same source `CAT` table** as
  categories, told apart by `hct ≠ 0`. `level` is **recomputed** by a
  recursive CTE after every write and after the ETL upsert — never
  the source `nLevel`, which measures the full category tree, not
  this subset (a child whose parent's `hct` is NULL would carry a
  wrong imported level). A dangling `hct` (naming no dimension) is
  skipped at import.
- `transactions.classification_1_id`/`classification_2_id` — plain
  ALTERs (the 0004 precedent, no rebuild); NULL = none (the `-1`
  sentinel and dangling handles resolve to NULL at import). No
  indexes on the two FK columns (the 0013 no-index rationale).

ETL policy: the family list grows 16 → **18** — `classifications`
(index 2) and `classification_items` (index 3) run between
`category_groups` and `categories` (FK order). Dimension/item **names
re-sync wholesale**; the **assignment is seed-once** — the
transactions upsert's ON CONFLICT list never touches the two columns
(the ADR-018 `status` family); the `-1` sentinel never takes the
lineage offset. The reconcile gains `rows/classifications` +
`rows/classification_items` (check count 28 → 30).

Write path: dimension duplicate names (trim + `COLLATE NOCASE`) →
409 `in_use` naming the existing canonical form (the #37 pattern);
item duplicates are scoped to the **same dimension** (two dimensions
may share a name) → 409; an unknown dimension → 400; an unknown
parent → 404; a cross-dimension parent → 400; a cycle on update →
400. **Deleting a dimension with items is a 409** (the items' NOT
NULL FK — contrast groups' unassign-then-delete); **deleting an
item** unassigns the transactions through **both** columns and
promotes its children to roots, then recomputes levels.

Read model: `CLASSIFICATIONS_SELECT` orders
`(slot IS NULL), slot, name COLLATE NOCASE, id` (slotted dimensions
first, user-created ones last by name); `item_count` counts direct
items. `CLASSIFICATION_ITEMS_SELECT` orders `name COLLATE NOCASE,
id`; its assignment count goes through **either** transaction
column. API: `GET/POST /owned/classifications[/{id}]` +
`PATCH/DELETE /owned/classification-items[/{id}]`; the register query
keys are `classification_1`/`classification_2`; the desktop commands
`owned_classifications`, `create|update|delete_owned_classification`,
`owned_classification_items`, `create|update|delete_owned_classification_item`
(lockstep count **99**).

## 16. Reporting cores — flow & position reports (issue #19)

No migration: both reports read the owned tables the earlier tasks
already populated (`transactions`, `transfers`, `categories`,
`category_groups`, `payees`, `accounts`, `currencies`, `fx_rates`).
The calculation core of EPIC Reports #27 (issue #19) — the keystone
#20–#26 and Home #16 consume (**ADR-037**).

**Flow report** — `GET /api/v1/owned/reports/activity`
(`ReportActivityQuery` → `ReportActivity`): the period activity
grouped by **month/category/payee/account/category group**
(`group_by`), with the inclusive `from`/`to` filters (reversed →
400), the `account`/`category`/`payee`/`group`/`classification_1`/
`classification_2` id filters and two exclusion toggles:

- `include_transfers` (default **false** — the annual report's
  exclusions): a row is a transfer when it is a `transfers` pair
  leg **or** its category name starts `Trasf.` — the same
  disjunction `v_RENDCONTO_ANNUALE` applies, so a month-grouped
  report **reconciles with `annual_reports()`** under matching
  filters. Excluded legs never enter rows/totals; the
  `transfer_operations` counter counts them (it increments before
  the include check).
- `include_investments` (default **true** — the annual parity): the
  security-linked rows (the investment principal) are kept by
  default; `false` is the operations-only view.
- **Undated sentinel rows** are counted in `undated_operations` and
  **never grouped** (no date to place them — whatever the window);
  the real database carries exactly one.
- `base_currency` (owned `currencies.id`): every flow converts with
  the newest rate effective on **its own date** (`fx_rates`
  timelines, binary search); an unresolvable flow stays in the
  counters and the currency subtotals, is omitted from the base
  totals and flips `complete` to `false`. Without a base currency
  the totals are **unconverted** — exactly the annual report's
  view.
- `currency_subtotals`: one **always-unconverted** subtotal per
  currency present (ordered by handle) — the view that stays
  complete even when the base totals do not.
- Sign convention (Money's): `income` ≥ 0, `expenses` ≤ 0, `net`
  the raw sum; the fold runs on `amount_minor` (i64 ×10000 minor
  units).

The fold is **Rust-side** (one fetch of the filtered ledger,
`ACTIVITY_SELECT` in `xmoney-persistence/src/reports.rs`, then the
fold): the transfer classification needs the pair table and the
name rule together, the undated rows must be counted but never
grouped and the per-flow FX needs each row's own date — fold-time
decisions, not SQL predicates. Split lines are never double-counted
(the fold reads `transactions` only — splits are details of the
parent's amount); refunds and fees are ordinary signed flows; the
ledger has no voided status (`TransactionStatus` =
uncleared/cleared/reconciled); the scheduled projections stay the
schedule page's concern (the reports read posted activity only).

**Position report** — `GET /api/v1/owned/reports/balances?as_of=`
(`as_of` **required**; empty → 400): the per-account ledger replay
up to the date (`date IS NULL OR date <= as_of` — the undated
sentinel rows ride along because `v_SALDI_CONTO` and the accounts
page sum every row, keeping the views reconcilable), one row per
account **including closed ones** (their ledger keeps accruing
until the close date; the row carries `closed`). The conversion
uses **one** dated rate — the newest effective on `as_of` (a
valuation, not a flow; the holdings' last-valid-rate rule of
Task 012). `ACCT.amtOpen` is **not** part of the replay: the ETL
never imports the opening balance, so the ledger replay is the only
balance XMoney knows (the documented legacy difference). The
securities side of the position axis reuses the portfolio core
(`PortfolioHistoryQuery`) — no second valuation engine.

**Transport**: the REST endpoints and the two desktop commands
(`owned_report_activity`/`owned_report_balances` — lockstep 99 →
101) call the **same** service functions, so REST ≡ IPC by
construction; the tauri parity loop pins the contract. Synthetic
fixture: `tests/fixtures/money_reports.sqlite` (regenerated by
`scripts/make_reports_db.py`, expected totals derived in its
comments) — the monthly fold reconciling with the annual report,
dated FX (a superseded rate, a future guard that must never leak,
the fixed pre-euro ITL rate), a closed account with the
never-imported `amtOpen`, a transfer pair, an undated sentinel, a
security transaction with a commission and a TEST currency with no
rate at all (the completeness flag).

## 17. Verification

| Check | Where |
|---|---|
| Schema created, all 23 tables present (incl. `sic_codes`, `recurrences`, `recurrence_occurrences`, `positions`, `price_observations`, `investment_details`, `fx_rates`, `import_lineage`, `security_listings`, `category_groups`, `classifications`, `classification_items`), parent dirs auto-created | `xmoney-persistence/src/owned.rs` unit tests |
| Re-opening applies nothing (idempotent migrations) | same |
| FKs enforced (orphan account/transaction rejected) | same |
| `source_id` UNIQUE, date `CHECK` (shape), NULL date allowed | same |
| `budget_items` cascade + row counts via `info()` | same |
| `GET /api/v1/owned/info` (version 14, all fourteen migrations recorded, `migrations[13]` = `0014_classifications`) | `xmoney-api/tests/api.rs`, smoke, e2e |
| 0002 rebuild preserves rows; CHECKs survive (`account_kind`, `closed_on` shape) | `xmoney-persistence/src/owned.rs` unit tests |
| 0005 rebuild preserves rows; `payees.hidden`/`sic_codes` shape | `xmoney-persistence/src/owned.rs` unit tests |
| Account create/update/close/reopen + computed balances; 400/404 mapping | `xmoney-persistence` + `xmoney-api` tests |
| Category create/update/delete + level recompute + cycle guard + delete-in-use 409 | `xmoney-persistence/src/owned.rs` unit tests |
| Payee create/update/delete + hidden flag + delete-in-use 409; SIC mappings | `xmoney-persistence/src/owned.rs` + `xmoney-api/tests/api.rs` |
| ETL re-run policy: source fields re-sync, close monotonic, user rows untouched | `xmoney-persistence/tests/etl.rs` |
| ETL migrates `PAY.fHidden` and the 127 SIC mappings; reconcile excludes user-created categories/payees | `xmoney-persistence/tests/etl.rs` |
| Register filters + pagination ordering; status transition 400/404; splits add/list/remove | `xmoney-persistence` + `xmoney-api` tests |
| Annual aggregation: transfer legs, `Trasf.%` categories and NULL dates excluded; Money sign convention | `xmoney-persistence/src/owned.rs` unit test (`annual_reports_aggregate_per_year`) |
| `GET /owned/reports/annual`: `[]` pre-ETL, then fixture years newest-first with exact figures; OpenAPI schema/path | `xmoney-api/tests/api.rs` + smoke probes |
| ETL reconcile exercises the endpoint's exact query (shared `ANNUAL_AGGREGATES_SQL`) | `xmoney-persistence/tests/etl.rs` |
| 0006 rebuild preserves rows incl. `status`; the 4 indexes recreated | `xmoney-persistence/src/owned.rs` unit tests |
| Recurrence flow: ETL backfill, record/skip/move/un-skip, pause/resume, projection, user-created rules | `xmoney-api/tests/api.rs` (`owned_recurrence_flow`) + smoke |
| Reconcile ignores user-created transactions (row counts, balances, `_MIGRATED` annual variant) | `xmoney-persistence/tests/etl.rs` + e2e (`report.ok`) |
| Schedule page (rules grid, record/skip, persisted show-recorded toggle, register deep link, projection) | vitest + e2e (`tests/e2e/app.spec.ts`) |
| Reports page + overview financial card (annual figures, balances table, portfolio total) | vitest + e2e (`tests/e2e/app.spec.ts`) |
| 0007 rebuild preserves rows; the `UNIQUE(source_id)` re-declared; the amount `CHECK`s survive | `xmoney-persistence/src/owned.rs` unit tests |
| Budget flow: seed-once ETL, create/update/delete (404 vs 400 split), variance figures (fixture-exact), null figures without a period | `xmoney-persistence` + `xmoney-api/tests/api.rs` |
| ETL: budgets seed-once (a user's name/period survives a re-run), items re-sync wholesale, user-created lines untouched | `xmoney-persistence/tests/etl.rs` |
| Budget page (selector, plan-vs-actual table, totals, period note, dialogs, D11 deletes) | vitest + e2e (`tests/e2e/app.spec.ts`) |
| 0008 ALTERs keep the `securities` rows; the new tables' CHECKs/UNIQUEs pinned | `xmoney-persistence/src/owned.rs` unit test (`investments_schema_pins_the_checks`) |
| Investment flow: registry fields, positions (account-less row), as-of valuation (fresh/stale/missing, cost allocation, ITL→EUR FX, incomplete flag), manual prices, guards | `xmoney-api/tests/api.rs` (`owned_investment_flow`) |
| ETL: securities/positions/observations/details/fx re-sync, watchlist + bond fields, reconcile `rows/*` for the five families | `xmoney-persistence/tests/etl.rs` (`migrates_investments`) |
| Investments page (portfolio groups + as-of, price history + manual entries, watchlist, registry search, investment ledger) | vitest + e2e (`tests/e2e/app.spec.ts`) |
| 0012 rebuild preserves all nine `securities` columns; user-created rows survive the NULL-source_id re-run policy | `xmoney-persistence/src/owned.rs` unit tests + `tests/etl.rs` (`rerun_policy_for_user_securities`) |
| Group write path: CRUD, duplicate-name 409 `in_use`, unknown-group category input 400, delete unassigns-then-deletes, direct-member counts (no roll-up) | `xmoney-persistence/src/owned.rs` unit tests (`category_group_write_path`) + `xmoney-api/tests/api.rs` (`owned_group_endpoints`) |
| ETL: CT import with the lineage offset, a source without CT leaves the table empty, names re-sync while `group_id` stays seed-once, guarded `rows/category_groups` reconcile | `xmoney-persistence/tests/etl.rs` (`rerun_policy_for_category_groups`, `etl_without_a_ct_table`) |
| Categories page (Raggruppamento column, group filter with tree context, «Raggruppamenti» section, category-dialog group picker, it/en) | vitest + e2e (`tests/e2e/app.spec.ts`) |
| Smoke probes: group counts, create 201, duplicate 409 `in_use`, category accepts the group, delete 204 + unassignment | `scripts/smoke.sh` |
| Classification write path: dimension CRUD (duplicate 409 `in_use`, delete-in-items 409), item CRUD (same-dimension duplicate 409, unknown dimension 400, unknown parent 404, cross-dimension parent 400, cycle 400), delete unassigns both columns + promotes children + recomputes levels | `xmoney-persistence/src/owned.rs` unit tests + `xmoney-api/tests/api.rs` (`owned_classification_endpoints`) |
| ETL: the two new families at indices 2/3 with the lineage offset, the `-1` sentinel and dangling handles → NULL, `level` recomputed (never `nLevel`), names re-sync while assignments stay seed-once, guarded `rows/classifications` + `rows/classification_items` reconcile | `xmoney-persistence/tests/etl.rs` |
| Register: `classification_1`/`classification_2` filters round-trip through the query; the transaction dialog assigns both dimensions | `xmoney-api/tests/api.rs` + vitest (`transactions.component.spec.ts`, `transaction-dialog.component.spec.ts`) |
| Categories page (one panel per dimension with slot badge and counts, item tree + dialogs, D11 deletes, it/en) + register toolbar filters and dialog selects | vitest + e2e (`tests/e2e/app.spec.ts` — «Classifications (issue #30)») |
| The live stack is honest-empty on both axes (zero `CT` dimensions): the panels render the empty state, the ETL `m.rows > 0` pin skips the two tables | e2e (`app.spec.ts`) + smoke probes (`answer (issue #30)`) |
| Tax review surface: mark/unmark through the D11 confirm reuses the PATCH with the echoed `group_id` (pinned by the body assertion), the filter is ephemeral, the breadcrumb keeps the hierarchy context, no child propagation, the badge shows in both views and persists across reload; imported and locally created categories covered | vitest (`categories.component.spec.ts`) + e2e (`app.spec.ts` — «Tax category review (issue #31)») |
| Reporting cores: the monthly fold reconciles with the annual report under matching filters; the exclusion counters and the completeness flag; the per-flow dated FX with the future-rate guard; the unconverted currency subtotals; the include flags toggle the exclusions | `xmoney-persistence/src/reports.rs` unit tests + `tests/reports.rs` (`monthly_fold_reconciles_with_the_annual_report`, `base_conversion_flags_incomplete_and_subtotals`, `include_flags_toggle_the_exclusions`) |
| Position replay: the as-of balances (undated sentinels ride along, closed accounts included, `amtOpen` excluded), `as_of` required (empty → 400), the bad-parameter rejections | `xmoney-persistence/tests/reports.rs` (`position_report_replays_balances`) + `xmoney-api/tests/api.rs` (`owned_report_activity_endpoint`, `owned_report_balances_endpoint`) |
| Reports page: the flow section (grouping axis, totals, counters, subtotals, incomplete flag), the position section (as-of, base column, closed badge) and the shared base-currency selector; the annual/portfolio sections untouched; REST ≡ IPC through the parity loop | vitest (`reports.component.spec.ts`, 11 tests) + e2e (`app.spec.ts` — «Folds the ledger into the flow report…») + 4 smoke probes (`scripts/smoke.sh`) |
| Source checksum unchanged after all of the above | `scripts/smoke.sh` |