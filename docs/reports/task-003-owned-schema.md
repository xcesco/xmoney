# Task 003 — Definitive SQLite schema (XMoney-owned) — final report

Date: 2026-12-25 · Status: **complete** · Scope: everything below was
implemented and verified on this machine (NVIDIA Jetson, aarch64, Ubuntu
Noble); no test result is claimed without being executed. The source
database was not modified (SHA-256 verified before and after).

## 1. Activities performed

1. **Design of the XMoney-owned schema** —
   [docs/database/xmoney-schema.md](../database/xmoney-schema.md): a
   second, writable SQLite file (`/owned/xmoney.sqlite` on the named
   volume `xmoney-owned`) mirroring the domain model, with surrogate
   `id` + `UNIQUE source_id` provenance, declared foreign keys,
   minor-unit amounts, no stored balances, shape-checked dates and
   hot-path indexes. **ADR-013** records the decision.
2. **Migration mechanism** — `xmoney-persistence/src/migrations/0001_init.sql`
   (embedded via `include_str!` into a static, append-only catalogue in
   `xmoney-persistence/src/owned.rs`); `OwnedDatabase::open` creates the
   file (and parent directories), enables `PRAGMA foreign_keys` and
   applies pending migrations transactionally, recording version/name/
   `applied_at` in `schema_migrations`. Re-opening is a no-op.
3. **Core contract** — `xmoney-core/src/owned.rs`: `OwnedInfo`,
   `OwnedMigrationInfo`, `OwnedTableInfo` models (Serialize + utoipa)
   and the `OwnedAccess` port; re-exported from `lib.rs`.
4. **API** — `GET /api/v1/owned/info` (new `owned` OpenAPI tag, 3 new
   schemas); `AppState.owned: OwnedDatabase`; `XMONEY_OWN_DB_PATH`
   environment variable (default `/owned/xmoney.sqlite`); startup logs
   schema version/migration/table counts — no financial data.
5. **Containerization** — backend Dockerfile pre-creates `/owned` owned
   by uid 10001 (a fresh named volume inherits the ownership; the
   Jetson has no `sudo`); compose mounts `xmoney-owned:/owned`
   alongside the read-only source mount; `.env.example` documents the
   new variable.
6. **Tests** — 6 unit tests in `xmoney-persistence/src/owned.rs`
   (schema creation + parent dirs, idempotent re-open, FK enforcement,
   `source_id` uniqueness + date `CHECK`, budget cascade + counts,
   seeded round-trip), 1 API test (`owned_info_endpoint`), extended
   OpenAPI assertions, 1 e2e test, 3 smoke checks.
7. **Documentation** — schema doc, ADR-013, ROADMAP (Task 003 ✅),
   README/overview/CLAUDE/AGENTS updates, this report.

## 2. Design decisions

- **Two databases, not one**: the source stays immutable (`:ro`, no
  writes ever); the owned file is the writable target. Ownership/volume
  split keeps both guarantees visible in `compose.yaml`.
- **`source_id UNIQUE` provenance** on every table: the ETL (Task 004)
  upserts on conflict → idempotent re-runs; reconciliation can always
  join back to the source handles.
- **Amounts stored as `*_minor` INTEGER (×10000)** — the domain `Amount`
  representation; the currency-unit → minor-unit rounding happens once,
  in core, never in SQL.
- **Balances not stored** (computed from `transactions`), continuing the
  Task 001/002 invariant.
- **`budgets.name` nullable**: the control-char placeholder becomes
  `NULL` at migration time — junk is never stored.
- **Append-only migration catalogue**: never edit an applied migration;
  add `0002_…`. The owned DB is disposable (`down -v` + restart
  rebuilds the schema; Task 004 refills it).
- **Owned DB mirrors the domain model, not the Money schema**: the ~99
  remaining `ACCT` columns, `CRNC_EXCHG`, `SP`/`SOQ`, `TRN_SPLIT`,
  `PMT`/`AUTO` stay in the source until a task needs them.

## 3. Tests executed and results

| Suite | Command | Result |
|---|---|---|
| Rust unit + integration | `docker run … rust:1-bookworm cargo test --workspace --no-fail-fast` | **61 passed, 0 failed** (core 21, persistence 17 integration + 6 owned unit, api 17) — zero compiler warnings |
| Angular unit | `docker run … node:22-bookworm-slim sh -c "npm ci && npx ng test"` | **28 passed** (unchanged; frontend untouched by Task 003) |
| E2E (Playwright) | `docker compose --profile e2e build xmoney-e2e && … run --rm xmoney-e2e` | **7 passed** (1 new: "Owned database (Task 003) › serves the owned-database snapshot through the proxy") |
| Smoke (real DB) | `scripts/smoke.sh` | **23 passed, 0 failed** (3 new: `/owned/info` probe, schema version 1, domain tables exposed) |

Live-stack verification: the named volume holds `/owned/xmoney.sqlite`
owned by `xmoney:10001`, `schema_version = 1`, migration `0001_init`
recorded with a UTC timestamp, all domain tables at 0 rows (the ETL is
Task 004); the source checksum is unchanged
(`ec0e54ce…4ee167c9`).

## 4. Acceptance verification (Task 001 report §15 / ROADMAP scope)

| Criterion | Status |
|---|---|
| XMoney-owned SQLite schema designed (storage layout) | ✅ two-database design, `xmoney-schema.md` |
| Keys | ✅ surrogate `id` + `UNIQUE source_id` + declared FKs (enforced per connection) |
| Indexes | ✅ hot access paths (account/date, date, category, payee, budget items) |
| Migration story | ✅ `schema_migrations` + append-only embedded catalogue, idempotent, transactional |
| Source stays immutable | ✅ `:ro` mount untouched, checksum verified before/after |
| All suites green | ✅ 61 / 28 / 7 / 23 |
| Docs updated | ✅ schema doc, ADR-013, ROADMAP, README, overview, CLAUDE/AGENTS |

## 5. Residual issues & known quirks

- The owned database is **empty by design** — `/owned/info` reports zero
  rows until the Task 004 ETL runs; no invented data anywhere.
- `transactions.date` `CHECK` validates the *shape* only (`YYYY-MM-DD`
  glob); calendar exactness stays a core concern (same rule as the API).
- Migration `applied_at` uses SQLite's `strftime` (UTC, millisecond
  precision) — no timestamp dependency was added.
- The e2e image still embeds `tests/e2e/` via `COPY`: rebuild after spec
  changes (noted in CLAUDE.md since Task 002).
- `docker compose down -v` removes the owned data — acceptable (the ETL
  rebuilds it), but worth knowing before running it.

## 6. How to verify

```bash
docker compose up -d --build          # backend creates + migrates /owned
docker compose exec xmoney-backend ls -la /owned
curl -fsS http://192.168.1.65:8080/api/v1/owned/info
bash scripts/smoke.sh                 # 23 checks incl. owned/info
```

---

*Task 003 stops here. Task 004 was **not** started, per the task brief.*