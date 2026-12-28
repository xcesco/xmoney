# Task 007 — Transaction Register & Transfers — final report

**Scope.** The transaction register over the owned database: a
filterable, paginated list (date range, account, category, payee,
status, memo), a **cleared/reconciled status** and **splits** — both
XMoney-native (the source's `dtCleared` is empty on all 12,988 rows
and `TRN_SPLIT` has 0 rows, so nothing migrates into them) — and a
**de-duplicated view of the 726 `TRN_XFER` pairs** (one counterpart
link per leg instead of an opaque duplicated pair). Coverage matrix
rows TRX-001…TRX-004 move from L2 to **L3**; REC-001 moves from L– to
**L1** (the status column it needs — reconciliation *sessions* stay a
later task).

Related: [xmoney-schema.md §7](../database/xmoney-schema.md),
[ADR-018](../architecture/decisions.md),
[functional-coverage.md](../functional-coverage.md),
[ROADMAP](../ROADMAP.md).

## 1. Activities performed

1. **Migration `0003_transaction_status.sql`** — `ALTER TABLE
   transactions ADD COLUMN status TEXT NOT NULL DEFAULT 'uncleared'
   CHECK (IN ('uncleared','cleared','reconciled'))` and the new
   `transaction_splits` table (`transaction_id` FK **ON DELETE
   CASCADE**, nullable `category_id`, `amount_minor`, `memo`) with an
   index on `transaction_id`. The migration catalogue and
   `OwnedAccess` in `xmoney-core` grow accordingly; `schema_version`
   is 3.
2. **Domain + persistence** (`xmoney-core::owned`,
   `xmoney-persistence::owned`): `TransactionStatus` enum,
   `OwnedTransferLink`, `OwnedTransaction` (resolved names + the
   transfer counterpart), `OwnedTransactionPage`,
   `OwnedTransactionQuery`, `OwnedCategory`, `OwnedPayee`,
   `TransactionSplit`, `SplitInput` and seven `OwnedAccess` methods
   (`owned_transactions`, `owned_categories`, `owned_payees`,
   `set_transaction_status`, `transaction_splits`, `add_split`,
   `remove_split`). The register query pins the ordering
   `(t.date IS NULL), t.date DESC, t.id DESC` (the single NULL-date
   row sorts last, ties break stably) and returns `total` for the
   pager; the transfer counterpart resolves through the owned
   `transfers` pair table (verified pair-clean — the join is exact,
   no de-dup pass needed).
3. **ETL** (`xmoney-persistence::etl`): the transaction upsert seeds
   `status` via the column DEFAULT (`uncleared`) and its
   `ON CONFLICT … DO UPDATE` clause **never touches `status`** — a
   user's cleared/reconciled marking survives an ETL re-run, exactly
   like the accounts policy (ADR-016).
4. **API** (`xmoney-api`, tag `owned`):
   `GET /api/v1/owned/transactions` (filters `account`, `category`,
   `payee`, `status`, `q` on memo, `from`, `to`; `limit`/`offset` +
   `total`), `PATCH /{id}/status` (400 on an unknown status, 404 when
   absent; returns the updated row), `GET/POST /{id}/splits` (201 on
   add), `DELETE /api/v1/owned/splits/{id}` (204),
   `GET /api/v1/owned/categories` and `GET /api/v1/owned/payees`
   (the filter dropdowns). Structured 400/404 mapping and utoipa
   schemas/paths like every other handler.
5. **Frontend** (`frontend/src/app/pages/transactions/`): models
   mirroring the Rust domain; `ApiService` register/splits/dropdown
   methods; ~44 `transactions.*` i18n keys in **both** dictionaries
   (compile-enforced parity). The page: filter toolbar (four selects
   — account/category/payee/status — plus date range and a memo
   search that applies on Enter), register table (date, account +
   transfer badge with the counterpart tooltip, category/payee/memo,
   `xm-amount`, status badge, row-actions menu), status changes and
   split removal through the **D11 confirm dialog**, a pager
   (50/page, pure arithmetic over `total`), loading/error/empty/no-
   results states, and the **splits dialog** (context line, split
   list with a live computed total, add form with a comma-decimal
   tolerant numeric validator, per-row remove-with-confirm). The
   `/transactions` route replaces its placeholder; the filter
   dropdowns are fed by the owned endpoints (best-effort: a failed
   dropdown fetch never blocks the register).
6. **Tests & captures** — vitest `transactions.component.spec.ts`
   (16 tests: rendering, every filter path, status change via the
   row menu + confirm with the PATCH body asserted, cancel path,
   pagination both directions, empty vs no-results, error retry,
   dialog open; dialog spec: list + total, comma-decimal add,
   non-numeric rejection, remove-with-confirm, close); e2e
   (+5 tests: register load, account filter + clear, status change
   through the confirm, prev/next paging, splits dialog open + add;
   the owned snapshot now asserts schema version 3 and the
   `0003_transaction_status` name); smoke (+3 endpoint probes, the
   schema-version/name probe, +2 integrity checks); `capture.mjs`
   (+3 screenshots: `transactions-light`, `transactions-splits`,
   `transactions-confirm`).
7. **Docs** — xmoney-schema §2/§5/§7 + verification table, ADR-018,
   coverage matrix TRX-001…004/REC-001 (+ §2/§11 refresh), ROADMAP ✅,
   README (status, endpoints, test counts), ui-ux README
   (screenshots, D11 rule), CLAUDE.md pitfalls.

## 2. Design decisions

Full rationale in [ADR-018](../architecture/decisions.md); summary:

- **Status and splits are XMoney-native features**, not migrations:
  the source columns are empty; the ETL seeds `uncleared` and never
  overwrites a user's status on re-run.
- **One counterpart link per leg** (`transfer: {transaction_id,
  account_name}`) instead of a joined pair view: both legs stay
  individually filterable; the UI shows a single "transfer to
  «account»" badge + tooltip.
- **Filter dropdowns come from the owned tables** — the register is
  an owned-DB page and the filter set matches the write path.
- **Ordering and pagination are backend-pinned** (NULL dates last,
  `id DESC` tie-break, `total` for the pager); the UI pager is pure
  arithmetic.
- **Splits live in a modal with a live total**, not inline grid
  editing: the source has no split data, so inline editing would be
  editing fiction.

## 3. Tests executed and results

| Suite | Command | Result |
|---|---|---|
| Rust workspace | `docker run --rm -v "$PWD:/src" -w /src/backend -v xmone-cargo-cache:/usr/local/cargo rust:1-bookworm cargo test --workspace --no-fail-fast` | **83 passed** (api 23, core 22, persistence lib 16, etl 5, persistence 17) — new: the register query (filters, ordering, `total`, transfer counterpart), the status write path (400/404), splits add/list/remove, migration 0003 in the catalogue and `info()` |
| Angular unit (vitest) | `docker run --rm -v "$PWD/frontend:/w" -w /w node:22-bookworm-slim sh -c "npx ng test"` | **91 passed / 9 files** (was 61/7) — new `transactions.component.spec.ts` (16 tests, page + dialog) |
| Playwright e2e | `docker compose --profile e2e build xmoney-e2e && … run --rm xmoney-e2e` | **23 passed** (was 18; the transactions describe adds register load, filter + clear, status change through confirm, paging, splits dialog; the owned snapshot asserts schema version 3) |
| Production build | `npx ng build` (container) | clean — initial 548.06 kB (< 600 kB warn); the transactions chunk is lazy (25.51 kB raw / 5.67 kB transfer) |
| Smoke | `scripts/smoke.sh` | **35 passed, 0 failed** (schema-version probe now 3 + the 0003 migration name + three owned probes: register, categories, payees; source checksum unchanged) |
| Live stack | `docker compose up -d --build` + the capture run | migration 0003 applied automatically to the **populated** `xmoney-owned` volume; `/owned/info`: 12,988 transactions / 726 transfers / `transaction_splits` 0 (+1 after the e2e add) |

## 4. Acceptance verification

| Requirement (ROADMAP 007 / TRX-001…004) | Evidence |
|---|---|
| Chronological list with date/account/category/payee/amount | `GET /owned/transactions`; ordering `(t.date IS NULL), t.date DESC, t.id DESC` pinned by a persistence test; NULL date renders «—» |
| Period range | `from`/`to` filters (inclusive date strings), applied by the toolbar |
| Account / category / payee filters | the three selects fed by `/owned/accounts|categories|payees`; re-query on selection, reset to page 1 |
| Status (cleared/reconciled) | `transactions.status` CHECK enum; `PATCH …/{id}/status` behind the D11 confirm; ETL re-runs never overwrite it |
| Transfer de-duplication via `TRN_XFER` pairs | the register row carries the counterpart (`transaction_id` + account name) for pair members; badge + tooltip; 2028-dated giroconti rows are correctly **not** pairs (verified against the real DB) |
| Splits | `transaction_splits` + the dialog: list, live total, add (comma-decimal validated), remove-with-confirm; `ON DELETE CASCADE` on the transaction FK |
| Memo search | `q` filter (LIKE on memo), applied on Enter and by the toolbar button |
| Pagination | `limit`/`offset` + `total`; 50/page; prev/next disabled at the edges (pinned by vitest and e2e) |
| No invented data | empty splits list renders the empty state; null category/payee render «—»; null-date row sorts last, never faked |
| Docs in English, UI it/en | i18n keys in both dictionaries (parity compile-enforced); report/docs in English |

## 5. Residual issues & known quirks

- **Reconciliation sessions** (REC-001) are deferred: the per-item
  status column is the foundation, but the session table (opening/
  closing balance, selection, residual difference) is a dedicated
  future task.
- **Running balance column / configurable columns / statement
  summary** (TRX-001 remainder) wait for Task 009 (reports).
- **Edit-without-duplicates** (TRX-002 remainder): the register
  edits status and splits only; full transaction editing lands with
  a later task.
- The e2e splits test **leaves its split row** in the owned volume by
  design (the volume is disposable; assertions are idempotent).
- Transfer-level **FX/fee fields** are out of scope until a task
  needs them (the 5 foreign-currency rows keep their original-
  currency fields from the ETL).

## 6. Post-task follow-up (user request)

**Accounts → register deep link**: every account row on `/accounts`
carries a *Movimenti del conto* button (`receipt_long`) that
navigates to `/transactions?account=<id>`; the register seeds its
account filter from the query param before the first query (a
non-numeric param is ignored). Pinned by vitest (navigation +
seeded first query, both dictionaries) and e2e (click → URL +
filtered rows).

**Responsive register: scroll wrapper, reorderable columns, memo
sub-lines** (phone screenshot feedback): the table was squashed past
the toolbar width on narrow screens — it now lives in a
`.table-scroll` wrapper (`overflow-x: auto`, table `min-width`
760 px), so narrow viewports scroll instead of breaking words.
The memo left the column grid entirely: rows with a memo render it
as a sub-line directly underneath (sticky-note icon, muted,
colspan across every column; the separator sits under the
sub-line). The six data columns are **drag-reorderable** via
`cdkDrag`/`cdkDropList` (`CdkDragDrop` on the header row); the
order persists through `UiPreferencesService.persistedSignal`
(key `transactions.columns`, validated against the canonical six)
and a «Ripristina ordine colonne» button appears only while the
order differs from the default. The toolbar gained a «Filtri»
label so the filter row reads as one group. Pinned by vitest
(**99 passed / 9 files**: pure `reorderColumns`/`isColumnOrder`
guards, memo sub-line rendering, reorder + persist + reset) and
e2e (**26 passed**: memo sub-lines on the live ledger, header drag
→ reset).

**Second phone-feedback round** (toolbar ergonomics): the memo
search text box no longer occupies a toolbar row while unused — a
`search` icon toggle (`filter-memo-toggle`) reveals it and it hides
again when its query is gone (or on «Azzera filtri»); the account
filter leads the toolbar at the full table width
(`.toolbar__account { flex: 1 1 100% }` + full-width inner
wrapper) with the remaining filters flowing after it; and the memo
sub-line now **starts under the second column** — an empty gutter
cell occupies the first column's track, the memo cell spans the
remaining six. Pinned by the updated vitest assertions (gutter +
colspan, toggle-before-typing, hide-after-clear) and e2e (same,
plus an account-filter width probe and a new
`transactions-mobile.png` capture).

**Third phone-feedback round** (toolbar clarity): the «Filtri»
label with its filter icon is gone; the memo search field is a
plain filter like every other one (always visible, no toggle); and
the toolbar's buttons («Ripristina ordine colonne» when the order
is customized, «Azzera filtri») sit on their own row below the
filters (`.toolbar__actions { flex-basis: 100% }`). The e2e pins
the row separation (the clear button's box sits below the memo
field's). The shell's global search was removed in the same round
(see the Task 005 report §6).

## 7. How to verify

```bash
docker compose up -d --build          # http://192.168.1.65:8080
scripts/smoke.sh

# Rust workspace
docker run --rm -v "$PWD:/src" -w /src/backend \
  -v xmone-cargo-cache:/usr/local/cargo rust:1-bookworm \
  cargo test --workspace --no-fail-fast

# Angular unit tests
docker run --rm -v "$PWD/frontend:/w" -w /w node:22-bookworm-slim sh -c "npx ng test"

# e2e (rebuild first: the image COPYs tests/e2e/)
docker compose --profile e2e build xmoney-e2e
docker compose --profile e2e run --rm xmoney-e2e

# Recapture the documentation screenshots (transactions-* added)
docker compose --profile e2e run --rm \
  -v "$PWD/docs/ui-ux/screenshots:/out" xmoney-e2e node capture.mjs
```

In the browser: sidebar → **Movimenti** — the filter toolbar narrows
the register (account/category/payee/status selects, date range, memo
search); each row offers status changes (confirm dialog) and splits
from the row-actions menu; the pager walks the full 12,988-row
ledger 50 rows at a time; transfer rows show the counterpart account
as a badge with a tooltip.