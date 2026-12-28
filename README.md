# XMoney

A modern, open-source personal-finance application inspired by **Microsoft
Money**. XMoney reads a personal-finance database exported from Microsoft
Money (`papa.mny` → SQLite) and serves it through a REST API and an Angular
web interface, fully containerized with Docker Compose — and ships the
**same application** as a native Windows desktop app (Tauri 2, offline
installer, issue #2).

> **The database is an immutable source.** It is opened read-only, mounted
> read-only, never migrated and never written to; a SHA-256 checksum is
> verified before and after every run.

## Stack

| Layer | Technology |
|---|---|
| Domain core | Rust — `xmoney-core` (no HTTP, no SQLite, no Axum) |
| Persistence | Rust — `xmoney-persistence` (rusqlite, read-only, bundled SQLite) |
| Application layer | Rust — `xmoney-application` (transport-neutral: state, auth, backup, import) |
| REST API | Rust — `xmoney-api` (Axum + Tokio, utoipa OpenAPI, Swagger UI) |
| Desktop | Rust — Tauri 2 (`desktop/src-tauri`), typed IPC commands, no Axum |
| Frontend | Angular 21 (standalone components, lazy routes) + Angular Material 21, token-based [design system](docs/ui-ux/design-system.md), i18n (it/en), light/dark/system themes |
| Serving | nginx (unprivileged) — serves the SPA and reverse-proxies the API |
| Orchestration | Docker Compose (single published port, internal network, read-only data mount) |
| Tests | `cargo test` backend (145) + desktop workspace (8), Angular unit tests (vitest, 274), Playwright e2e (50), smoke (91) |

## Quick start

Prerequisites: **Docker** with the Compose plugin — nothing else (no local
Rust, Node or SQLite toolchain required).

```bash
cp .env.example .env          # optional: adjust port / paths
docker compose up -d --build  # build and start
```

Then open **http://localhost:8080**. The published interface is configurable
via `XMONEY_BIND` in `.env` (default `127.0.0.1` — loopback only). Setting
`XMONEY_AUTH_PASSWORD` to a non-blank value enables the single-user login
gate (Task 013); unset or blank keeps the stack open, as before.

- Swagger UI: <http://localhost:8080/swagger-ui/>
- REST API root: <http://localhost:8080/api/v1>
- The backend is **not** published on the host; it is reachable only through
  the frontend proxy on the internal network.

```bash
docker compose down           # stop (volumes survive)
docker compose logs -f        # logs
```

## Configuration

Everything is driven by `.env` — see [`.env.example`](.env.example), the only
env file in git (the real `.env`, with the actual password and bind address,
is gitignored):

| Variable | Default | Meaning |
|---|---|---|
| `XMONEY_BIND` | `127.0.0.1` | Host interface the frontend port is published on |
| `XMONEY_PORT` | `8080` | Host port |
| `XMONEY_DB_PATH` | `/data/money.sqlite` | Source database path *inside* the backend container (`./data` is mounted read-only at `/data`) |
| `XMONEY_OWN_DB_PATH` | `/owned/xmoney.sqlite` | Owned database path inside the container (named volume `xmoney-owned` at `/owned`) |
| `XMONEY_AUTH_PASSWORD` | *(blank)* | Non-blank → single-user login gate with 7-day bearer sessions |
| `XMONEY_BACKUP_DIR` | `/backups` | Backup directory inside the container (named volume `xmoney-backups`) |
| `XMONEY_BACKUP_KEEP` | `10` | Snapshots retained; the oldest are pruned after every backup |
| `XMONEY_GENERATED_DB_PATH` | `/source/money.sqlite` | Generated source database written by the Money import (named volume `xmoney-source`); takes precedence over `XMONEY_DB_PATH` |
| `XMONEY_IMPORT_DIR` | `/imports` | Per-job staging root of the Money import (named volume `xmoney-imports`; entries older than 24 h are swept) |
| `XMONEY_IMPORT_MAX_UPLOAD_MB` | `64` | Upload budget per `.mny` (413 beyond it) |
| `RUST_LOG` | `info` | Backend tracing filter |
| `E2E_BASE_URL` | `http://xmoney-frontend:8080` | Base URL used by the Playwright suite |

## Persistence

No database, backup or capture lives in the repository:

- **Source database** — `data/money.sqlite` (gitignored) is a host directory
  mounted **read-only** into the backend; the app never writes to it.
- **Owned database** — the named volume `xmoney-owned`, mounted at `/owned`
  inside the backend (pre-created and owned by the runtime user in the
  image): append-only migrations run automatically at startup and the ETL
  populates it. It is the only database the app writes to.
- **Backups** — the named volume `xmoney-backups`, mounted at `/backups`.
- `docker compose down` keeps both volumes; `down -v` removes them (the
  owned database is then re-created, re-migrated and re-ETL'd from the
  immutable source on demand).

## Backup & restore

Settings → «Backup» (Task 014). `GET /api/v1/owned/backups` lists the
snapshots, `POST …/owned/backups` runs a timestamped **online** SQLite
backup of the owned database (`xmoney-YYYYMMDD-HHMMSS.sqlite`, pruned to
`XMONEY_BACKUP_KEEP`) and `POST …/owned/backups/{name}/restore` restores
one through a confirmation dialog. A restore replaces the owned database
only — the immutable source is untouched.

## Importing Microsoft Money files (issue #1)

A fresh install is usable with **zero records**: the source database is
optional (`source: absent` in `/health`, 409 `source_missing` on the
source-bound views) and the overview offers a first-run card — currency
setup and manual transaction entry. A legacy `.mny` file can then be
imported **at any time** from the «Importa dati» page:

1. Upload the file (password asked **only** for protected files; it
   travels in the request and reaches the helper on stdin — never argv,
   logs, env or disk).
2. **Preview** — detected format (Jet 4 / MSISAM), table and row
   counts, balances per currency, skipped rows and warnings; nothing
   changes in the active ledger yet.
3. **Confirm** — the file is converted by the packaged Jackcess helper
   (a private JRE ships inside the backend image), the ETL runs into
   the import's own **lineage namespace** (handles + index × 1,000,000,
   so overlapping IDs across files never collide) and the generated
   source is promoted **live, without a restart**.

Repeat imports of the same file are detected by SHA-256 fingerprint;
every confirmed import is recorded in the lineage table (newest first).
Originals stay read-only and are never written into. See
[ADR-026/027/028](docs/architecture/decisions.md) and the
[issue #1 report](docs/reports/issue-1-import.md).

## Authentication

When `XMONEY_AUTH_PASSWORD` is non-blank (Task 013): `GET /auth/status` and
`POST /auth/login` stay open while the rest of `/api/v1` requires a bearer
token. Tokens are **stateless** (`<expiry>.<HMAC-SHA256(password, expiry)>`,
7-day TTL) — no users table and no stored sessions; the frontend keeps the
token behind the same storage port as the UI preferences and a route guard
redirects to `/login`. The e2e and smoke suites read the same variable and
skip their auth checks when it is blank.

## Desktop edition (Windows, issue #2)

The same Angular frontend and the same Rust services run natively on
Windows under **Tauri 2** — no server listener, no loopback REST, no
Docker and no Axum on that edition:

- **One app, two transports.** `TauriApiService` (a subclass of
  `ApiService`) overrides all 75 API methods with typed `invoke()`
  calls to the commands in `desktop/src-tauri/src/commands.rs`; the
  provider swap happens at build time through the esbuild-defined
  `__XMY_DESKTOP__` flag (`npm run build:desktop`). Error semantics
  are identical — the commands answer the same `{code, message}`
  envelope the REST adapter serialises.
- **Offline installer.** `desktop/src-tauri` builds an NSIS setup with
  the **offline WebView2 installer** (`webviewInstallMode.type =
  offlineInstaller`): one download, no first-launch fetch, no
  prerequisites. The Jackcess helper jar and a Temurin 17 JRE are
  bundled as resources, so the `.mny` import works with no host Java.
- **Data lifecycle.** Everything writable lives in the per-user
  app-local directory (`%APPDATA%\it.xmoney`): owned database,
  generated source, import staging and backups. The install folder is
  never written to and the data survives uninstall/upgrade. A fresh
  install starts **empty and usable** (import a `.mny` from the Import
  page); auth is the local OS user (no login screen).
- **CI.** `.github/workflows/ci.yml` runs the full web regression on
  every push (version single-source check, cargo tests, vitest, both
  production builds, clean-install e2e + smoke); `docker.yml` builds
  the backend/frontend images for linux/amd64 + linux/arm64;
  `windows.yml` (manual dispatch) produces
  `XMoney-<version>-x64-setup.exe` + `SHA256SUMS.txt`. Publishing
  (GHCR tags, releases) waits for an explicit authorization.
- **Release path.** `compose.release.yaml` runs the published
  versioned images (`XMONEY_IMAGE_TAG=0.1.0`, or a
  `0.1.0-<sha>` tag for rollback) instead of building locally;
  `compose.yaml` remains the dev path.

See [ADR-029](docs/architecture/decisions.md) and the
[issue #2 report](docs/reports/issue-2-windows.md).

## Database

The source database lives in `data/money.sqlite` (gitignored — it holds
personal financial data). It was produced from `papa.mny` (Microsoft Money
for Windows, Jet 4) with the offline converter in `tools/`:

```bash
tools/run.sh                   # papa.mny (+ password) → papa.sqlite → data/money.sqlite
```

The database was discovered and documented in full:

- [Schema catalog](docs/database/schema.md) — tables, views, indexes, columns, row counts
- [Data dictionary](docs/database/data-dictionary.md) — every column with its inferred meaning
- [Entity relationships](docs/database/entity-relationships.md) — verified vs hypothesized (Mermaid ER diagram)
- [Money domain mapping](docs/database/money-domain-mapping.md) — domain concepts → tables
- [papa.mny analysis](docs/database/papa-mny-analysis.md) — the original Italian analysis of the export

Since **Task 003** there is a second, XMoney-owned database
(`/owned/xmoney.sqlite` on the named volume `xmoney-owned`, created and
migrated by the backend at startup): a writable schema mirroring the
domain model with declared foreign keys, `source_id` provenance and
append-only migrations — populated by the **Task 004 ETL**
(`POST /api/v1/owned/etl`). See the
[XMoney-owned schema](docs/database/xmoney-schema.md).

## REST API

`GET /api/v1/...` — health, database info, schema, tables, table schema,
paginated records, relationships. Plus the **domain** endpoints (Task 002):
`/api/v1/domain/{accounts,transactions,transfers,categories,payees,currencies,securities,budgets}`
— typed entities with filters and pagination (OpenAPI tag `domain`) — and
the **owned** endpoints (Tasks 003–007): `/api/v1/owned/info` (schema
version, migration history, per-table row counts),
`POST /api/v1/owned/etl` — the idempotent one-way migration from the
source with reconciliation checks — the **accounts write path**
(Task 006): `GET/POST /api/v1/owned/accounts`,
`PATCH /api/v1/owned/accounts/{id}` and
`POST …/{id}/close|reopen`, balances always computed from the owned
ledger — and the **transaction register** (Task 007):
`GET /api/v1/owned/transactions` (account/category/payee/status/
date-range/memo filters, pagination, transfer counterpart links),
`PATCH …/{id}/status`, `GET/POST …/{id}/splits`,
`DELETE /api/v1/owned/splits/{id}`, `GET /api/v1/owned/categories|payees`
(OpenAPI tag `owned`). Tasks 008–014 add the categories/payees write path
and `GET /owned/sic-mappings`, `GET /owned/reports/annual`, the
`/owned/recurrences|occurrences|projection` grid, `/owned/budgets` with
`GET …/{id}/variance`, the investments family
(`/owned/securities|positions|portfolio|price-observations|
investment-transactions`, as-of valuation) and the three
`/owned/backups*` endpoints.
Structured JSON errors; no arbitrary client SQL; safe-identifier validation
only. Full spec served at `/api/v1/openapi.json` and rendered by Swagger UI.

## Testing

```bash
# Rust unit + integration tests (uses the synthetic fixture, no personal data)
docker run --rm -v "$PWD:/src" -w /src/backend \
  -v xmone-cargo-cache:/usr/local/cargo rust:1-bookworm \
  cargo test --workspace --no-fail-fast

# Angular unit tests (vitest via the @angular/build unit-test builder)
docker run --rm -v "$PWD/frontend:/w" -w /w node:22-bookworm-slim \
  sh -c "npm ci --no-audit --no-fund && npx ng test"

# End-to-end (Playwright, against the running stack)
# NOTE: the e2e image COPYs tests/e2e/ and tests/fixtures/*.mny —
# rebuild after changing the suite or the fixtures
docker compose --profile e2e build xmoney-e2e
docker compose --profile e2e run --rm xmoney-e2e

# Clean-install e2e (wipes the stateful volumes, runs the suite,
# restores the real-source baseline)
bash scripts/e2e.sh

# Smoke test on the original database (checksum before/after)
bash scripts/smoke.sh

# The import helper jar (gitignored artefact; temurin:17-jdk stage)
bash scripts/build-helper.sh
```

The synthetic fixture used by backend and frontend tests is generated by
`scripts/make_test_db.py` — it contains **no personal financial data**.
Note the e2e stack instead serves the **real** `data/money.sqlite` and its
owned-database volume accumulates rows across runs: e2e assertions are
written against shapes (regexes, digit counts), never exact figures.

## Project layout

```
backend/crates/xmoney-core          domain models, descriptions, identifiers
backend/crates/xmoney-persistence   read-only SQLite access + schema introspection
                                   + the owned database (migrations/)
                                   + the one-way ETL (etl.rs)
backend/crates/xmoney-application   transport-neutral layer: AppState/SourceSlot,
                                   auth tokens, backup, the import service
backend/crates/xmoney-api           Axum routes, handlers, OpenAPI
backend/crates/xmoney-import        .mny format probe, packaged-helper
                                   invocation, source builder, fingerprints
frontend/                           Angular SPA (shell, pages: overview, explorer,
                                   accounts, transactions, categories, reports,
                                   schedule, budget, investments, settings,
                                   import, login, ui-gallery; ui/ design-system
                                   components, styles/_tokens.scss design tokens,
                                   public/fonts/; core/tauri-api.service.ts —
                                   the desktop transport)
desktop/src-tauri/                  the Tauri 2 desktop host: tauri.conf.json,
                                   capabilities/, icons/, 75 typed IPC commands
                                   (src/commands.rs), data bootstrap (src/setup.rs)
data/                               money.sqlite (read-only mount, gitignored)
docker/{backend,frontend,tests}/    multi-stage Dockerfiles + nginx config
.github/workflows/                  ci.yml (regression), docker.yml (multi-arch
                                   images), windows.yml (offline EXE + checksums)
scripts/                            smoke test, e2e runner, fixture generator,
                                   helper build (build-helper.sh), version check
tests/e2e/                          Playwright end-to-end suite + screenshot capture
tests/fixtures/                     synthetic .mny fixtures + golden export
docs/                               architecture, database, ui-ux, roadmap, reports
                                    (docs/ui-ux/screenshots/ is local-only)
tools/                              papa.mny → sqlite converter + mny-helper
compose.yaml                        the stack (source :ro + owned volume) — dev path
compose.release.yaml                the same stack on the published GHCR images
                                    (XMONEY_IMAGE_TAG = version or version-sha)
```

## Documentation

- [Architecture overview](docs/architecture/overview.md)
- [Architecture decisions](docs/architecture/decisions.md)
- [Domain model (Task 002)](docs/architecture/domain-model.md)
- [UI/UX documentation (Task 005)](docs/ui-ux/README.md) — design
  system, shell layout, UI decision log, screenshots
- [XMoney-owned schema (Task 003)](docs/database/xmoney-schema.md)
- [Roadmap](docs/ROADMAP.md) — Tasks 001–016, all complete
- [Functional coverage matrix](docs/functional-coverage.md) — the
  Microsoft Money reference set mapped against the implemented stack
- [Microsoft Money reference set](docs/reference/xmoney-money-reference/README.md)
  — functional guide, addendum, visual catalog and image manifest
- [Per-task reports](docs/reports/) — one report per task (001–016)
- [Issue #1 report](docs/reports/issue-1-import.md) — the Money import
  (empty first run, packaged helper, lineage, import page)
- [Issue #2 report](docs/reports/issue-2-windows.md) — the Windows
  desktop packaging (transport boundary, Tauri host, offline EXE,
  multi-arch images, CI)
- [papa.mny analysis](docs/database/papa-mny-analysis.md) — the original
  Italian analysis of the export *(local-only: gitignored, it quotes the
  family file's real names and balances)*
- [AGENTS.md](AGENTS.md) — guidance for coding agents
- [CLAUDE.md](CLAUDE.md) — Claude Code session notes

## Status

**The roadmap (Tasks 001–016) is complete.** The stack grew from a
read-only browser of the discovered database into a full personal-finance
application: an immutable source plus an owned writable database with
append-only migrations and an idempotent, reconciled ETL; accounts, the
transaction register with splits, categories/payees/SIC mappings, annual
reports and the financial dashboard, the scheduled-transactions grid,
budgets with plan-vs-actual variance, investments with as-of portfolio
valuation; the token-based design system and responsive shell with
persisted UI preferences, institution/entity icon catalogues,
single-user authentication and online backup/restore. Every task has a
report in [docs/reports/](docs/reports/), the architecture decisions are
logged as ADRs in [docs/architecture/decisions.md](docs/architecture/decisions.md)
and the Microsoft Money reference set is mapped against the implementation
in the [functional coverage matrix](docs/functional-coverage.md).

**Issue #1 (the Money import) is complete**: an optional source with a
usable empty first run, the packaged Jackcess-helper import (preview →
confirm → live promotion, lineage namespaces, password privacy) and the
import page — see the [issue #1 report](docs/reports/issue-1-import.md)
and ADR-026/027/028.

**Issue #2 (the Windows packaging) is complete**: the transport-neutral
`xmoney-application` layer, the DI-swapped Angular transport (75 typed
IPC commands, identical error semantics), the Tauri 2 desktop host with
per-user app-local data, the offline NSIS installer pipeline, the
multi-arch Docker images and the CI/release workflows — see the
[issue #2 report](docs/reports/issue-2-windows.md) and ADR-029.

Deferred by design: reconciliation *sessions* (REC-001), investment
lots/FIFO and XIRR/TWR plus the market-data provider port (ADR-023),
and the issue #2 release-gate extras (a clean Windows 11 VM install
run, image publishing to GHCR) that wait for authorization.