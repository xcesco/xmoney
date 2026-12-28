# Task 004 — Data migration from Microsoft Money (ETL) — final report

Date: 2026-12-25 · Status: **complete** · Scope: everything below was
implemented and verified on this machine (NVIDIA Jetson, aarch64, Ubuntu
Noble); no test result is claimed without being executed. The source
database was not modified (SHA-256 verified before and after:
`ec0e54ce…167c9`).

## 1. Activities performed

1. **ETL engine** — `xmoney-persistence/src/etl.rs` (`run_etl`): the
   only module that sees both adapters. Migrates the nine source
   families (`CRNC`→currencies, `CAT`→categories, `PAY`→payees,
   `ACCT`→accounts, `SEC`→securities, `TRN`→transactions,
   `TRN_XFER`→transfers, `BGT`→budgets, `BGT_ITM`→budget_items) into
   the owned database **inside a single transaction, in FK order**;
   every row is an upsert on `source_id` (`ON CONFLICT … DO UPDATE`),
   so the run is idempotent and a wiped volume is refilled by re-running
   it. Categories resolve `parent_id` in a second pass (handle order is
   not guaranteed). The quirk mapping is **shared with the read path** —
   the `xmoney-persistence::domain` helpers (control-char names →
   `NULL`, single rounding step via `Amount::from_currency_units`,
   memos verbatim) were widened to `pub(crate)` rather than duplicated.
2. **Report models** — `xmoney-core/src/etl.rs`: `EtlReport`,
   `EtlCheck`, `EtlTableMigration` (Serialize + utoipa). A report
   carries **counts and aggregates only** — never names or
   per-transaction data — so it is safe for logs and responses alike
   (project rule: no personal financial data in logs).
3. **Reconciliation** — after the commit, source vs owned:
   - row counts per table (exact);
   - per-account balances vs Money's own `v_SALDI_CONTO` (67 accounts);
   - per-year income/expense/net vs `v_RENDCONTO_ANNUALE` (27 years),
     recomputed from the owned tables with the same exclusion rules the
     view applies (NULL dates, transfer legs via the `transfers` table,
     `Trasf.%` categories).
   Tolerance: 0.005 currency units (the Money views round to 2 decimals,
   the owned side stores exact ×10000 minor units). A missing key on
   either side compares as `NaN` → the check fails, so a silent gap can
   never pass as agreement.
4. **API** — `POST /api/v1/owned/etl` (new `owned` tag description,
   3 new OpenAPI schemas). The handler only triggers
   `xmoney_persistence::run_etl` inside `spawn_blocking` and logs
   `tables/checks/ok` — counts, never data. No startup ETL (fast boots,
   observable and reproducible runs); no migration 0002 was needed —
   the 0001 tables cover everything the ETL writes (positions/lots/
   prices/FX/status/splits stay deferred to Task 012). **ADR-014**
   records the decision.
5. **Fixture** — `scripts/make_test_db.py` extended: `ACCT` gained
   `dtOpen/amtOpen/dtEndRec/amtEndRec` (account 3 closed, with opening/
   closing balances) and the two Money views `v_SALDI_CONTO` /
   `v_RENDCONTO_ANNUALE` were copied **verbatim** from the real export,
   so the reconciliation tests run against the same SQL the real
   reconciliation uses. `tests/fixtures/money_test.sqlite` regenerated
   (no personal data).
6. **Tests** — 7 new tests (see §3): 3 persistence integration tests
   (migrate+reconcile, source-quirk preservation via direct SQL on the
   owned connection, idempotent re-run), 2 ETL unit tests (FK order of
   the migration list, tolerance boundary), 1 core unit test (report
   serialisation), 1 API test (`owned_etl_endpoint`: 200 + `ok` +
   counts + idempotent second run + `/owned/info` reflecting 7 rows —
   on a **dedicated** owned database, because the shared `OnceLock` one
   is asserted empty by `owned_info_endpoint`).
7. **Smoke + e2e** — `scripts/smoke.sh` gained a `POST /api/v1/owned/etl`
   probe plus two integrity checks (report `ok == true`;
   `"table":"transactions","rows":12988`). `tests/e2e/app.spec.ts`: the
   owned-snapshot test no longer asserts emptiness; a new test POSTs the
   ETL through the nginx proxy and asserts `ok`, nine migrated families
   in FK order, every check passing, and `/owned/info` reflecting the
   migrated source (image rebuilt after the spec change — the known
   stale-image pitfall).
8. **Documentation** — `xmoney-schema.md` §4 rewritten (what the ETL
   does, real results), ADR-014, ROADMAP (Task 004 ✅), README (status +
   REST API + test count), `overview.md` (crate bullets),
   `functional-coverage.md` (ACC-003 raised to L1; findings 1–2 updated:
   0002 resolved for 004, still required for 011), AGENTS.md rule 10,
   CLAUDE.md (task status + Task 004 pitfalls).

## 2. Design decisions

- **Orchestration in persistence, not core or API.** Only
  `xmoney-persistence` sees both adapters; core holds the report shapes
  (ports & adapters preserved), the API is a thin trigger. Dependencies
  still point inward only.
- **Explicit POST trigger, not startup.** Idempotency makes the run
  re-runnable at any time (after `down -v`, after a re-export); the
  report is the acceptance verdict.
- **One transaction.** A failure mid-run rolls everything back — no
  half-migrated owned database, no partial reconciliation.
- **Upsert on `source_id`** (the 0001 `UNIQUE` provenance column) is
  the dedupe mechanism: re-runs converge instead of duplicating, which
  is also the answer to the reference's import tests I01–I06 at the
  data layer.
- **Money's views are the reference.** Reconciliation compares against
  `v_SALDI_CONTO`/`v_RENDCONTO_ANNUALE` themselves (finding 5 of the
  coverage matrix), not against hand-written expectations — the same
  SQL the original application ran.
- **Two-pass categories.** A forward FK subquery in a single pass would
  silently NULL the parent of any child whose handle sorts later; the
  second pass resolves every `parent_id` through `source_id`.

## 3. Tests executed and results

`cargo test --workspace --no-fail-fast` (rust:1-bookworm, Docker):

| Suite | Result |
|---|---|
| `xmoney-core` unit tests | 22 passed (1 new: report serialisation) |
| `xmoney-persistence` unit tests | 8 passed (2 new: FK order, tolerance) |
| `xmoney-persistence/tests/persistence.rs` | 17 passed (unchanged) |
| `xmoney-persistence/tests/etl.rs` | **3 passed (new)** |
| `xmoney-api/tests/api.rs` | 18 passed (1 new: `owned_etl_endpoint`) |
| **Total** | **68 passed, 0 failed, 0 warnings** |

Playwright e2e (real stack): **8 passed** (1 new).

The ETL integration tests assert against the fixture: exact per-table
row counts (3/3/2/3/1/7/2/2/3), `report.ok`, the 20-check set (9 row
counts + 3 balances + 8 annual), and — via direct SQL on the owned
connection — that the source quirks survive: NULL date on TRN 1006,
control-char budget name → `NULL`, TRN 1003 original amount
−97.0 EUR = −970 000 minor with currency source_id 43, VAT 11.05 →
110 500, category 11's parent → 10, category 12 `tax = 1`, account 3
`closed = 1`, transfer legs (1001→1002, 1005→1006), computed balances
1439.75 / 125.5 / −97000.0, budget-item minor units. The idempotency
test runs the ETL twice and asserts identical migration counts and
unchanged row counts.

## 4. Acceptance verification (ROADMAP scope)

> One-way ETL → XMoney schema, with reconciliation checks (row counts,
> sums per account/year) against `v_SALDI_CONTO` and
> `v_RENDCONTO_ANNUALE`.

On the **real stack** (`docker compose up -d --build`, backend healthy):

```
POST /api/v1/owned/etl → ok: true, 184 checks, 0 failed
  currencies 44 · categories 346 · payees 203 · accounts 67
  securities 64 · transactions 12,988 · transfers 726
  budgets 1 · budget_items 5
GET /api/v1/owned/info → transactions rows = 12,988 (schema_version 1)
scripts/smoke.sh → 26 passed, 0 failed
source SHA-256 before == after (ec0e54ce…167c9)
```

184 = 9 row-count checks + 67 per-account balance checks + 27 years ×
4 annual metrics. The second run (inside smoke) is idempotent.

## 5. Residual issues & known quirks

- **Not carried over (deliberately):** `TRN.htrnSrc` (import
  provenance, non-null on 59 rows), `BGT_ITM.szFull` (budget-item
  names), account type (`ACCT.at`), opening/closing balances — none has
  a 0001 column; they land with **migration 0002** (Task 012 scope,
  plus the reconciliation status column).
- **No UI trigger yet** — the ETL is API-only by design; a "migrate /
  refresh" action belongs to Tasks 006+ (the frontend is untouched).
- `v_RENDCONTO_ANNUALE` excludes `Trasf.%` categories and transfer
  legs; the owned recomputation mirrors those exclusions, so a future
  category renamed into/out of `Trasf.` changes both sides equally.
- The owned database remains **disposable**: `down -v` + one POST (or
  smoke) refills it.

## 6. How to verify

```bash
# Unit + integration tests (fixture, no personal data)
docker run --rm -v "$PWD:/src" -w /src/backend \
  -v xmone-cargo-cache:/usr/local/cargo rust:1-bookworm \
  cargo test --workspace --no-fail-fast

# Real stack + ETL + smoke + e2e
docker compose up -d --build
curl -X POST http://192.168.1.65:8080/api/v1/owned/etl   # → "ok": true
curl http://192.168.1.65:8080/api/v1/owned/info          # → transactions 12988
scripts/smoke.sh                                         # → 26 passed, 0 failed
docker compose --profile e2e build xmoney-e2e            # spec changed → rebuild
docker compose --profile e2e run --rm xmoney-e2e         # → 8 passed
```