# Task 001 — Project Bootstrap & SQLite Discovery — final report

Date: 2026-12-25 · Status: **complete** · Scope: everything below was
implemented and verified on this machine (NVIDIA Jetson, aarch64, Ubuntu
Noble); no test result is claimed without being executed.

## 1. Activities performed

1. **Discovery of the source data.** `papa.mny` (Microsoft Money for Windows,
   Jet 4, password-protected) was converted offline to SQLite with the Java
   dumper in `tools/` (`DumpMoney.java` → `load_sqlite.py` → `run.sh`); the
   result `papa.sqlite` was copied to `data/money.sqlite`. The old Italian
   analysis was preserved as
   [docs/database/papa-mny-analysis.md](../database/papa-mny-analysis.md)
   *(local-only — gitignored: it quotes the family file's real data)*.
2. **Repository bootstrap.** Full layout created (backend workspace, Angular
   frontend, Docker files, scripts, tests, docs, compose stack, `.env.example`,
   `.gitignore`, `AGENTS.md`, `CLAUDE.md`, English `README.md`).
3. **Backend (Rust workspace).** Three crates with strict inward-only
   dependencies: `xmoney-core` (models, error enum, repository ports,
   `DatabaseService`, description catalogue, identifier/handle logic — no
   Axum/SQLite/HTTP), `xmoney-persistence` (rusqlite read-only + schema
   introspection), `xmoney-api` (Axum adapter, utoipa OpenAPI + Swagger UI).
4. **Frontend (Angular 21).** Standalone components, lazy routes, zoneless
   change detection, Angular Material, typed API service mirroring the core
   models, signals-based settings (language it/en, light/dark theme), three
   pages: Overview, Database Explorer, Settings.
5. **Containerization.** Multi-stage Dockerfiles (backend: cargo build →
   slim runtime; frontend: node build → unprivileged nginx with reverse
   proxy; e2e: Playwright image). Compose stack with internal network,
   read-only data mount, healthchecks, restart policy, single published port
   on a configurable interface (`XMONEY_BIND`, loopback by default; `192.168.1.65`
   on this host).
6. **Testing.** Rust unit + integration tests on a synthetic fixture, Angular
   unit tests (vitest), Playwright e2e against the real stack, smoke script
   with checksum verification.
7. **Documentation.** Schema catalog, data dictionary (973 columns), entity
   relationships (Mermaid ER, verified vs hypothesized), Money domain
   mapping, architecture overview, ADRs, roadmap, this report.

## 2. Final project structure

```
.
├── AGENTS.md / CLAUDE.md          agent guidance
├── README.md                      English project README
├── compose.yaml                   the stack (backend, frontend, e2e profile)
├── .env.example / .gitignore
├── backend/
│   ├── Cargo.toml                 workspace (edition 2021, MSRV 1.100)
│   └── crates/
│       ├── xmoney-core/           models.rs, error.rs, repository.rs,
│       │                          service.rs, descriptions.rs, identifiers.rs
│       ├── xmoney-persistence/    lib.rs, introspection.rs, records.rs
│       └── xmoney-api/            main.rs, lib.rs, router.rs, handlers.rs,
│                                  errors.rs, state.rs, openapi.rs
├── frontend/                      Angular 21 SPA
│   └── src/app/                   app shell + core/ (api, i18n, settings,
│                                  models, version) + pages/ (overview,
│                                  explorer, settings)
├── data/money.sqlite              the real database (read-only, gitignored)
├── docker/{backend,frontend,tests}/  Dockerfiles + nginx.conf
├── scripts/                       smoke.sh, make_test_db.py
├── tests/
│   ├── fixtures/money_test.sqlite synthetic fixture (64 KB, no personal data)
│   └── e2e/                       Playwright suite (5 specs)
├── tools/                         DumpMoney.java, load_sqlite.py, run.sh
└── docs/
    ├── architecture/              overview.md, decisions.md (11 ADRs)
    ├── database/                  schema.md, data-dictionary.md,
    │                              entity-relationships.md,
    │                              money-domain-mapping.md,
    │                              papa-mny-analysis.md
    ├── reports/                   this report
    └── ROADMAP.md                 Tasks 002–014 (not implemented)
```

## 3. Technology versions (as executed)

| Component | Version |
|---|---|
| Rust toolchain | rustc 1.100.1 (`rust:1-bookworm`) |
| Axum / Tokio | 0.8.9 / 1.55.0 |
| rusqlite (bundled SQLite engine) | 0.44.0 (SQLite 3.55.0 at runtime) |
| Serde / serde_json | 1.0.230 |
| utoipa / utoipa-swagger-ui | 6.0.0 / 10.0.2 |
| tracing / tracing-subscriber | 0.1.45 / 0.3.24 |
| Angular / Material / CDK | 21.2.28 / 21.2.14 / 21.2.14 |
| TypeScript | 5.9.x |
| vitest / happy-dom | 4.1.12 / 20.14.6 |
| Node.js (build & test container) | 22.24.0 |
| Playwright | 1.66.1 (chromium) |
| nginx (unprivileged, frontend) | 1.30.6 |

## 4. Database analysis result

From the live API (`GET /api/v1/database/info`):

- Path `/data/money.sqlite`, **3,059,712 bytes**, page size 4096.
- **Read-only: true** (`query_only` pragma verified per connection).
- `PRAGMA integrity_check`: **ok**.
- **60 tables, 6 views, 11 indexes, 0 triggers, 19,954 total rows.**
- **0 declared foreign keys** — relationships are implicit in Money *handle*
  columns and were inferred (see §6).
- Largest tables: `TRN` 12,988 · `CRIT` 3,655 · `TRN_XFER` 726 · `ACCT` 67 ·
  `CAT` 346 · `PAY` 203 · `SIC` 127 · `SEC` 64 · `CRNC` 44.
- Views: `v_TRN`, `v_TRN_XFER`, `v_SALDI_CONTO`, `v_RENDCONTO_ANNUALE`,
  `v_TITOLI`, `v_PREZZI_TITOLI`.
- Every table and view (66 objects) is described in English in
  `xmoney-core/src/descriptions.rs`; all 973 columns are documented in
  [data-dictionary.md](../database/data-dictionary.md), with prefix-derived
  meanings (`h`=handle, `sz`=string, `m`=memo, `f`=boolean, `amt`=amount ×10000
  *(corrected in Task 002: the export already divided by 10,000 — stored
  values are currency-unit reals)*, `n`/`l`=integers, `dt`=date) and
  *uninterpreted* markers where the Money schema gives no safe reading.

## 5. Financial entities identified

**Populated core entities:** Account (`ACCT` + `XACCT` extension, `FI`
institution, `ADDR` address) · Transaction (`TRN`, transfer pairs in
`TRN_XFER`, investment detail in `TRN_INV`) · Category (`CAT` hierarchy,
`SIC` mapping) · Payee (`PAY` + `XPAY`) · Currency (`CRNC`, `CRNC_EXCHG`
fixed 2001-01-10 rates, `CNTRY`) · Security (`SEC`, positions `SOQ`, price
history `SP`).

**Sparse:** budgets (`BGT` 1 row, `BGT_ITM` 5 rows, no amounts).

**Unused (zero rows):** recurring/automatic (`PMT`, `AUTO`), lots
(`LOT`, `LSTEP`), statements, splits, invoices, online-transaction tracking,
most online-service tables. Full mapping with consequences in
[money-domain-mapping.md](../database/money-domain-mapping.md).

## 6. Main relationships detected

`GET /api/v1/database/relationships` reports **79 relationships across 36
source tables: 74 verified, 5 hypothesized** (all self-references such as
`ACCT.hacctRel`, `LOT.hlotLink`, `SEC.hsecLink`, `TRN.htrnSrc`). Highlights:

- `TRN.hacct → ACCT.hacct`, `TRN.hcat → CAT.hcat`, `TRN.hpay → PAY.hpay`,
  `TRN.hsec → SEC.hsec`, `TRN.lHcrncUser → CRNC.hcrnc`.
- `TRN_XFER.htrnFrom/htrnLink → TRN.htrn` (transfer pairs).
- `ACCT.hcrnc → CRNC.hcrnc`, `ACCT.hfi → FI.hfi`, `ACCT.hcatInterest /
  hcatPrincipal / hcatService / hcatOpenAdj / hcatEndAdj / hcatEmpMatch /
  hcatEmpMatchPost → CAT.hcat`.
- `SEC.hcntry → CNTRY.hcntry`, `SEC.hcrnc → CRNC.hcrnc`, `SOQ/SP/LOT → SEC`.
- `CRNC_EXCHG.hcrncFrom/hcrncTo → CRNC.hcrnc`, `CNTRY.hcrncDef → CRNC.hcrnc`.
- `BGT_ITM.hbgt → BGT.hbgt`, `BGT_ITM.hcat → CAT.hcat`, `CAT.hcatParent → CAT`
  (hierarchy).

Mermaid ER diagram and the full 79-row table:
[entity-relationships.md](../database/entity-relationships.md).

## 7. Tests executed and results

| Suite | Command | Result |
|---|---|---|
| Rust unit + integration | `docker run … rust:1-bookworm cargo test --workspace --no-fail-fast` | **38 passed, 0 failed** (core 13, persistence 13, api 12) |
| Angular unit | `docker run … node:22-bookworm-slim sh -c "npm ci && npx ng test"` | **23 passed** across 4 spec files (settings service, i18n parity, API service, overview component) |
| Production build | `ng build` | OK — initial bundle 408.02 kB (budget 500 kB), lazy per-page chunks |
| E2E (Playwright) | `docker compose --profile e2e run --rm xmoney-e2e` | **5 passed** (overview, explorer search/paging, settings i18n+theme, API same-origin, Swagger UI) |
| Smoke (real DB) | `scripts/smoke.sh` | **15 passed, 0 failed** (11 endpoint probes + health/read-only/integrity + checksum) |

All suites ran against the real stack; the smoke script re-probed every
endpoint through the nginx proxy and checked the SHA-256 before/after.

## 8. Residual issues & known quirks

1. `XACCT.amtBalance` is a Jet null-sentinel for most rows — balances must
   be computed from `TRN` (documented; `v_SALDI_CONTO` is authoritative).
2. Several Money tables are unused (see §5); Tasks 010–012 treat them as
   best-effort.
3. npm 10.9.9's arborist crashes installing vitest 4 (`edgesOut` of null) —
   the lockfile was regenerated with npm 11 inside the build container and
   `npm ci` verified.
4. Containers write as root into the bind-mounted workspace; `chown -R
   1000:1000` is applied after node installs (documented in CLAUDE.md).
5. `PRAGMA query_only` is not implied by `SQLITE_OPEN_READ_ONLY` — it is set
   explicitly per connection (caught by tests, fixed in `connect()`).
6. The e2e TRN filter expectation matches 6 `TRN*` tables + 2 views (real
   data), not a single table.
7. No authentication yet: the published interface is configurable
   (`XMONEY_BIND`) so the LAN exposure can be turned off again easily
   (auth arrives with Task 013).

## 9. Database immutability verification

```
$ sha256sum data/money.sqlite
ec0e54ce58ccea4f5579e759b4408dac9624dcfde707b2b104cb202f4ee167c9  data/money.sqlite
```

Identical before and after every run (checked by `scripts/smoke.sh` and
re-verified at the end of Task 001). The `./data` volume is mounted `:ro`;
connections are read-only with `query_only=1`; nothing in the repo writes to
the database. The file, `papa.mny`, `papa.lrd`, `papa.sqlite` and `data/`
are gitignored — **no real financial data entered Git**.

## 10. How to start the application

```bash
cd /home/odino/git/xmoney
cp .env.example .env            # optional
docker compose up -d --build
# → http://localhost:8080            (Angular UI, Italian default)
# → http://localhost:8080/swagger-ui/ (API docs)
# → http://localhost:8080/api/v1/...  (REST API via the proxy)

docker compose down               # stop
scripts/smoke.sh                  # probe everything + checksum
docker compose --profile e2e run --rm xmoney-e2e   # Playwright suite
```

## 11. Proposal for the next task (Task 002 — XMoney domain model)

**Goal.** Define the XMoney-owned domain model that sits *above* the Money
export, without touching the immutable source.

1. Model the populated entities first: `Account`, `Transaction`,
   `TransferPair`, `Category` (hierarchical), `Payee`, `Currency`/`ExchangeRate`,
   `Security`/`PriceQuote`, `Budget` (sparse-aware).
2. Encode the discovered quirks as invariants, not comments: balances
   computed from transactions (never `XACCT.amtBalance`), transfer de-
   duplication via `TRN_XFER` legs, `amt × 10000` integer amounts
   *(Task 002 correction: the export stores currency-unit reals; the
   domain `Amount` re-encodes ×10000 minor units — see the Task 002
   report)*, original-currency amount via `lHcrncUser`/`amtUser`.
3. Add a read-only **mapping layer** in `xmoney-core`/`xmoney-persistence`
   (`TRN` → `Transaction`, …) exposed through new core ports, so Tasks 003–004
   can migrate into the definitive schema without re-deriving semantics.
4. Keep the API additive (`/api/v1/domain/...`), extend the OpenAPI + typed
   frontend models, and extend the fixture with synthetic rows for the new
   ports.
5. Acceptance: `cargo test`, `ng test`, e2e and smoke all green; checksum
   unchanged; docs updated (domain model section + ADR).

Estimated risk: low — the discovery work (descriptions catalogue, handle
inference, verified relationships) is the foundation; Task 002 mainly
formalises it.

---

*Task 001 stops here. Task 002 was **not** started, per the task brief.*