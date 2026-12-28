# Task 002 — XMoney Domain Model — final report

Date: 2026-12-25 · Status: **complete** · Scope: everything below was
implemented and verified on this machine (NVIDIA Jetson, aarch64, Ubuntu
Noble); no test result is claimed without being executed. The source
database was not modified (SHA-256 verified before and after).

## 1. Activities performed

1. **Invariant verification against the real database** (read-only
   queries, no personal figures reproduced in code or docs):
   - `TRN_XFER`: 726 rows / 726 distinct pairs / 0 mirrored duplicates /
     0 orphan legs → transfer queries can `INNER JOIN` without a
     de-duplication pass.
   - `BGT.szFull`: TEXT holding only Jet placeholder control characters
     (`'\x01\x02\x03'`) → maps to `None` in the domain; the fixture
     reproduces the quirk.
   - `TRN.lHcrncUser`/`amtUser`: never null (12,988 rows); exactly 5 rows
     where the entered currency differs from the account currency.
   - `TRN.dt`: exactly 1 NULL row.
   - **Amount-scale correction**: the Task 001 proposal described stored
     amounts as `amt × 10000`; the Jackcess-based export already divided
     by 10,000, so `data/money.sqlite` stores *currency-unit reals*
     (e.g. `TRN.amt = -4961672.5123`). All docs stating otherwise were
     corrected (see §5).
2. **`xmoney-core/src/domain.rs`** — the domain model: `Amount` (i64
   minor units, ×10000 scale, single rounding step from currency units),
   eight `i64` id newtypes, entities `Account`, `Transaction`,
   `TransactionPage`, `TransferLeg`, `TransferPair`, `TransferPage`,
   `Category`, `Payee`, `Currency`, `Security`, `BudgetItem`, `Budget`,
   and `DomainService<D: DomainAccess>` (validation, defaults,
   delegation). Every Money quirk is documented as an invariant in the
   module doc.
3. **Core ports** (`repository.rs`) — `DomainAccess` (8 methods),
   `PageQuery` (limit 1..=500, default 50; offset ≥ 0) and
   `TransactionQuery` (account/category/payee filters, `YYYY-MM-DD` date
   validation, `from <= to`).
4. **`xmoney-persistence/src/domain.rs` + `impl DomainAccess for
   SqliteDatabase`** — the read-only mapping layer: per-call connections,
   balances as a correlated `SUM(TRN.amt)` subquery (never
   `XACCT.amtBalance`), denormalised names via `LEFT JOIN ACCT/CAT/PAY`,
   control-char stripping, transfer pairs with both legs resolved,
   budget/item sequential grouping.
5. **Additive API** — 8 `GET /api/v1/domain/...` routes
   (`accounts`, `transactions`, `transfers`, `categories`, `payees`,
   `currencies`, `securities`, `budgets`) with typed query parameters,
   structured 400/500 errors, and OpenAPI schemas (20 new component
   schemas, `value_type` overrides for `Amount`/ids) under a new
   **domain** tag. The Task 001 endpoints are untouched.
6. **Frontend mirrors** — `core/models.ts` interfaces for every entity
   and `ApiService` methods (query parameters appended only when set);
   covered by vitest and e2e.
7. **Fixture extension** (`scripts/make_test_db.py`) — added `BGT` and
   `BGT_ITM` tables (including the control-char quirk and a
   foreign-currency transaction row), `szSymbol` to `CRNC`, `nLevel`/
   `fTax` to `CAT`, `hcntry` to `SEC`, `lHcrncUser`/`amtUser` to `TRN`,
   and the `idx_BGT_ITM_hbgt` index. `TRN` stays at 7 rows so every
   pre-existing row-count assertion remains valid.
8. **Documentation** — new
   [architecture/domain-model.md](../architecture/domain-model.md),
   **ADR-012**, ROADMAP updated (Task 002 ✅ + verified facts), and the
   ×10000 wording corrected in the generated data dictionary/schema
   (regenerated), `money-domain-mapping.md`, `AGENTS.md` and the ROADMAP
   refinement notes.

## 2. Design decisions

- **`Amount`**: `i64` minor units at the Jet ×10000 scale;
  `from_currency_units` does the *only* rounding (`(v * 10000).round()`);
  serde serialises currency-unit `f64` and the OpenAPI schema declares
  `value_type = f64`, so the integer scale never leaks. `checked_add`
  keeps future aggregation overflow-safe.
- **Balances** come from `TRN` per account (invariant carried over from
  Task 001; `v_SALDI_CONTO` confirms the convention).
- **Transfers** are exposed as pairs (`TransferPair { from, to }`), one
  per `TRN_XFER` row — verified pair-clean, so no de-dup pass and
  `INNER JOIN` is safe.
- **Names** are denormalised server-side (`account_name`,
  `category_name`, `payee_name`); dangling handles yield `null`, control-
  char-only names yield `None`.
- **Ids** are newtypes so handle columns cannot be mixed up across
  entities.
- **Validation lives in core** (query objects), not in SQL or handlers:
  the same rules apply to every future caller (Tasks 006–011).
- **Deliberate deviations from the Task 001 proposal §11**: `ExchangeRate`
  (`CRNC_EXCHG`, pre-euro window only) and `PriceQuote`/positions
  (`SP` 12 rows, `SOQ` 4 rows) are *not* modelled — they arrive with
  Tasks 009/012 rather than being half-modelled now; `Budget`/`BudgetItem`
  are modelled (sparse-aware), as proposed.

## 3. Tests executed and results

| Suite | Command | Result |
|---|---|---|
| Rust unit + integration | `docker run … rust:1-bookworm cargo test --workspace --no-fail-fast` | **54 passed, 0 failed** (core 21, persistence 17, api 16) — 16 new: 8 core domain tests (amount scale/rounding, JSON round-trip, checked_add, fake delegation, query validation/normalisation), 4 persistence tests (balances, filters/pagination, transfer pairs, master data/budgets), 4 api tests (endpoint shapes, parameter validation → 400s, OpenAPI domain schema) |
| Angular unit | `docker run … node:22-bookworm-slim sh -c "npm ci && npx ng test"` | **28 passed** (5 new: domain GETs, query-parameter building/omission, master-data shapes) |
| E2E (Playwright) | `docker compose --profile e2e build xmoney-e2e && … run --rm xmoney-e2e` | **6 passed** (1 new: "Domain (Task 002) › serves typed domain entities through the proxy" — accounts/transactions/transfers shapes against the real database) |
| Smoke (real DB) | `scripts/smoke.sh` | **20 passed, 0 failed** (5 new checks: domain accounts/transactions/transfers/budgets probes + balance presence) |

The e2e image embeds `tests/e2e/` via `COPY`, so the suite must be
**rebuilt** (`docker compose --profile e2e build xmoney-e2e`) after any
spec change — `run` alone reuses a stale image (hit once, noted in
CLAUDE.md). `smoke.sh` now sources `.env` and probes `${XMONEY_BIND}`
(the stack publishes on `192.168.1.65`, not loopback).

## 4. Acceptance verification (Task 001 report §11)

| Criterion | Status |
|---|---|
| Model the populated entities | ✅ accounts, transactions, transfers, categories, payees, currencies, securities, budgets (+items) |
| Quirks as invariants | ✅ balances from `TRN`; transfer pairs; amount scale (corrected: export stores currency-unit reals, `Amount` re-encodes ×10000 minor units); original currency via `lHcrncUser`/`amtUser`; control-char names → `None` |
| Read-only mapping layer via new core ports | ✅ `DomainAccess` + `TransactionQuery`/`PageQuery` in core; SQL only in `xmoney-persistence` |
| API additive + OpenAPI + typed frontend models + fixture | ✅ 8 `/domain/...` routes, 20 schemas + `domain` tag, `models.ts` mirrors, fixture extended (TRN row count preserved) |
| `cargo test`, `ng test`, e2e, smoke green | ✅ 54 / 28 / 6 / 20, zero failures |
| Checksum unchanged | ✅ `ec0e54ce58ccea4f5579e759b4408dac9624dcfde707b2b104cb202f4ee167c9` |
| Docs updated (domain model section + ADR) | ✅ `domain-model.md`, ADR-012, ROADMAP, corrected ×10000 wording |

## 5. Residual issues & known quirks

- **Date validation is shape-only**: `YYYY-MM-DD`, month 1..=12, day
  1..=31 — calendar exactness (`2026-02-30`) is deliberately not
  enforced; the source stores dates as text and one row has `dt IS NULL`
  (excluded by range filters, kept in unfiltered listings).
- **Unmodelled source areas**: `CRNC_EXCHG` (exchange rates), `SP`/`SOQ`
  (prices/positions), `TRN_SPLIT`, `PMT`/`AUTO` (recurrence) — Tasks
  006/008/009/011.
- **Budgets are sparse in the source** (1 budget, 5 items; monthly sums
  to 0, one occasional 310.0) — the model exposes them as-is; the budget
  *editor* is Task 011.
- **Frontend mirrors are hand-synced** with the Rust models (no code
  generation); vitest + e2e pin the shapes.
- The docs generators (`gen_docs.py`, `gen_rels.py`) live in `/tmp` and
  read `/tmp` JSON inventories; regenerating `docs/database/*` after a
  future DB change requires rebuilding those inventories first.

## 6. How to verify

```bash
# Rust (workspace, real fixture)
docker run --rm -v "$PWD:/src" -w /src/backend \
  -v xmone-cargo-cache:/usr/local/cargo rust:1-bookworm \
  cargo test --workspace --no-fail-fast
# Angular unit
docker run --rm -v "$PWD/frontend:/w" -w /w node:22-bookworm-slim \
  sh -c "npm ci --no-audit --no-fund && npx ng test"
# E2E (rebuild the image first — it COPYs tests/e2e/)
docker compose --profile e2e build xmoney-e2e
docker compose --profile e2e run --rm xmoney-e2e
# Smoke against the live stack (sources .env for XMONEY_BIND)
bash scripts/smoke.sh
```

---

*Task 002 stops here. Task 003 was **not** started, per the task brief.*