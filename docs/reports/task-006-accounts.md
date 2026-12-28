# Task 006 — Account Management — final report

**Scope.** The first financial feature: CRUD-ish management of the
XMoney-owned accounts. Balances stay **computed from the ledger**
(never `XACCT.amtBalance`, never a stored column); currency and
institution are first-class; close is non-destructive. Coverage
matrix rows ACC-001/ACC-002 move from L2 to **L3** (typed API +
owned-schema table + dedicated UI page).

Related: [xmoney-schema.md §6](../database/xmoney-schema.md),
[ADR-016](../architecture/decisions.md),
[functional-coverage.md](../functional-coverage.md),
[ROADMAP](../ROADMAP.md).

## 1. Activities performed

1. **Migration `0002_accounts_write.sql`** — rebuilds `accounts`
   (create-copy-drop-rename; the `transactions` FK re-resolves by
   name): `source_id` becomes **nullable** (`NULL` = created inside
   XMoney), adds `account_kind TEXT NOT NULL DEFAULT 'bank' CHECK
   (IN ('bank','cash','credit','investment','other'))`,
   `institution TEXT`, and `closed_on TEXT` (GLOB date shape, same
   rule as `transactions.date`). The migration catalogue and
   `OwnedAccess` in `xmoney-core` grow accordingly; `schema_version`
   is 2.
2. **Domain + persistence write path** (`xmoney-core::owned`,
   `xmoney-persistence::owned`): `AccountKind` enum, `AccountInput`,
   `OwnedAccount` (computed `balance` + `transactions`), and
   `create_account` / `update_account` / `set_account_closed` on the
   `OwnedAccess` trait. The read model resolves the currency through
   `currencies.source_id` — **currency identity is the source handle
   (`CRNC.hcrnc`) end-to-end**, so a read → edit round trip needs no
   translation. Close stamps `closed_on` once (`COALESCE`); reopen
   clears both. Validation: empty name → `InvalidParameter`, unknown
   currency handle → `InvalidParameter`, missing row → `NotFound`.
3. **ETL conflict policy** (`xmoney-persistence::etl`, ADR-016):
   `upsert_accounts` now seeds `account_kind` (from `ACCT.at` via
   `AccountKind::from_money_at`) and `institution` (via
   `ACCT.hfi → FI.szFull`; a dangling handle stays `NULL`). On
   re-run: source-derived fields (name, currency, kind, institution)
   re-sync; `closed = MAX(closed, excluded.closed)` keeps the close
   **monotonic**; user-created rows (`source_id IS NULL`) are never
   touched and the reconcile balance query skips them.
4. **API** (`xmoney-api`, tag `owned`): `GET /api/v1/owned/accounts`
   (computed balances, ordered by name), `POST` (201),
   `PATCH /{id}`, `POST /{id}/close`, `POST /{id}/reopen` — structured
   400/404 mapping like every other handler; utoipa schemas
   `AccountKind`/`AccountInput`/`OwnedAccount` + the five paths.
5. **Frontend** (`frontend/src/app/pages/accounts/`): models
   (`AccountKind`, `OwnedAccount`, `AccountInput`, owned info types)
   mirroring the Rust domain; `ApiService` owned-account methods;
   `xm-amount` renders a plain decimal when the currency is null
   (never an invented symbol); ~40 `accounts.*` i18n keys in **both**
   dictionaries (compile-enforced parity). The page: kind grouping in
   canonical order with **per-currency subtotals** (a pure, directly
   unit-tested `groupAccounts()`), search on name/institution,
   hide-closed toggle (default off — the real source has 56/67
   accounts closed), provenance badge on XMoney-created rows,
   reactive-forms create/edit dialog, non-destructive
   close/reopen, snackbar feedback. The `/accounts` route replaces
   its placeholder.
6. **Fixture** (`scripts/make_test_db.py`, regenerated): `FI` table,
   `ACCT.at`/`hfi`, a dangling-hfi row and a fourth account (kind
   `other`) so the ETL seeding and the reconcile skip are covered by
   the synthetic tests.
7. **Docs & captures** — xmoney-schema §6 + verification table,
   ADR-016, coverage matrix ACC-001/002 → L3 (+ §2/§11 refresh),
   ROADMAP ✅, README (status, endpoints, test counts), CLAUDE.md
   pitfalls, `tests/e2e/capture.mjs` (+2 screenshots), ui-ux README.

## 2. Design decisions

Full rationale in [ADR-016](../architecture/decisions.md); summary:

- **Nullable provenance** on `accounts.source_id` — the one table
  that gains user-created rows; every other table keeps
  `NOT NULL UNIQUE` provenance.
- **Handle-currency identity** end-to-end instead of a translation
  layer: the handle is already the identity in the domain models and
  the ETL.
- **Monotonic close** (`MAX`) instead of last-writer-wins: the source
  stays authoritative about closure across ETL re-runs, while user
  closes survive a source reopen.
- **Rebuild migration** (0002) instead of `ALTER TABLE ADD COLUMN`
  only — the nullability change of `source_id` needs a rebuild
  anyway; append-only catalogue preserved.
- **Grouping/subtotals in the frontend** from the typed payload —
  the API stays a plain list; the grouping function is pure and
  unit-tested without a DOM.

## 3. Tests executed and results

| Suite | Command | Result |
|---|---|---|
| Rust workspace | `docker run --rm -v "$PWD:/src" -w /src/backend -v xmone-cargo-cache:/usr/local/cargo rust:1-bookworm cargo test --workspace --no-fail-fast` | **74 passed** (api 20, core 22, persistence lib 10, etl 5, persistence 17) — new: migration-0002 rebuild + CHECKs, the rebuild over a *populated* v1 database, the account write path (create/update/close/reopen, 400/404, computed balances), the ETL re-run policy, seeded kind/institution |
| Angular unit (vitest) | `docker run --rm -v "$PWD/frontend:/w" -w /w node:22-bookworm-slim sh -c "npx ng test"` | **61 passed / 7 files** (was 46/6) — new `accounts.component.spec.ts` (pure `groupAccounts`, rendering/grouping/subtotals, search, hide-closed, empty state, error retry, dialog create/edit/validation/defaults), `xm-amount` null-currency case, owned write-path API cases |
| Playwright e2e | `docker compose --profile e2e build xmoney-e2e && … run --rm xmoney-e2e` | **17 passed** (was 14; the accounts describe adds grouping/subtotals, search filter, create → close → reopen, and the owned snapshot now asserts schema version 2) |
| Production build | `npx ng build` (container) | clean — initial 540.57 kB (< 600 kB warn); the accounts chunk is lazy (≈56 kB raw) |
| Smoke | `scripts/smoke.sh` | **29 passed, 0 failed** (schema-version probe now 2 + the 0002 migration name + two owned-accounts probes; source checksum unchanged) |

## 4. Acceptance verification

| Requirement (ROADMAP 006 / ACC-001 / ACC-002) | Evidence |
|---|---|
| Balances computed from transactions, never `XACCT.amtBalance` | `ACCOUNTS_SELECT`: `COALESCE(SUM(t.amount_minor),0)` + `COUNT(t.id)`; no balance column exists; persistence + api tests pin the seeded values |
| Account **type** modelled | `account_kind` CHECK enum, seeded from `ACCT.at` (`AccountKind::from_money_at`); fixture covers all four seeds + the `other` fallback |
| Institution | seeded via `ACCT.hfi → FI.szFull`; dangling handle → `NULL`; editable in the dialog |
| Currency | handle-currency identity end-to-end; optional (null renders without a symbol) |
| Open/close, non-destructive | `close` stamps `closed_on` once (idempotent), `reopen` clears; row + transactions survive (persistence test) |
| Write path (create/edit) | `POST`/`PATCH` with 400/404 mapping; dialog with required-name validation and trim |
| Grouped subtotals (ACC-002) | `/accounts` groups by kind with per-currency subtotals computed from the payload; pure function unit-tested |
| No invented data | null currency → decimal only; null institution → no sub-line; empty DB → empty state naming the ETL |
| Docs in English, UI it/en | i18n keys in both dictionaries (parity compile-enforced); report/docs in English |

## 5. Live-stack findings (found after the first green run)

- **0002 on a populated volume**: with `foreign_keys = ON` the
  rebuild's implicit `DELETE FROM accounts` violated
  `transactions.account_id` — the backend crash-looped on the live
  volume (the tests always migrated an empty database). `migrate()`
  now toggles the pragma around each migration; pinned by
  `migration_rebuild_survives_a_populated_v1_database`.
- **ETL row-count check**: after the first e2e-created accounts the
  `rows/accounts` reconciliation compared 67 source vs 73 owned —
  the count now filters `source_id IS NOT NULL` like the balance
  check.
- **NG0203**: `takeUntilDestroyed()` without an argument has no
  injection context inside a subscribe callback (the post-create
  reload) — vitest never hit that path; the browser did. `DestroyRef`
  is now injected once and passed.

## 6. Residual issues & known quirks

- **Statement/bank balance and as-of-date balances** (ACC-002
  remainder) wait for Task 009 — the page currently shows the owned
  ledger balance only.
- **Reconciled-vs-registered** distinction needs a transaction status
  column (Task 007, migration territory).
- The E2E create test **leaves its row** in the owned volume by
  design (idempotent assertions; the volume is disposable).
- `hideClosed` defaults to **off**: with the real source 56/67
  accounts are closed and an on-by-default toggle would look broken.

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

# Recapture the documentation screenshots (accounts-light/dialog added)
docker compose --profile e2e run --rm \
  -v "$PWD/docs/ui-ux/screenshots:/out" xmoney-e2e node capture.mjs
```

In the browser: sidebar → **Conti** — the account list grouped by
kind with per-currency subtotals; *Nuovo conto* opens the dialog;
the row actions close/reopen non-destructively; the search box and
*Nascondi i conti chiusi* filter the list.