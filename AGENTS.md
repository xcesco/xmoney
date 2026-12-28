# AGENTS.md — guidance for coding agents

## What this project is

XMoney: a Microsoft Money-inspired personal-finance app. A Rust workspace
(`backend/crates/{xmoney-core,xmoney-persistence,xmoney-api}`) serves a
read-only SQLite database exported from Microsoft Money plus a second,
XMoney-owned writable database (Task 003); an Angular 21 + Material SPA is
served by unprivileged nginx, which also reverse-proxies the API. Everything
runs under Docker Compose.

## Hard rules

1. **The database is immutable.** `data/money.sqlite` is opened read-only
   (`SQLITE_OPEN_READ_ONLY` + `PRAGMA query_only=1` per connection), mounted
   `:ro`, never migrated, never written. Verify the SHA-256
   (`ec0e54ce…4ee167c9`) after any run that touches it.
2. **No real financial data in Git** — `data/`, `papa.mny`, `papa.lrd`,
   `papa.sqlite`, the root `*.zip` reference archives, the UI screenshots
   (`docs/ui-ux/screenshots/`, captures of the live stack) and the Italian
   source-file analysis (`docs/database/papa-mny-analysis.md`) are
   gitignored; they stay on the development machine only. Tests use the
   synthetic fixture `tests/fixtures/money_test.sqlite` (regenerate with
   `scripts/make_test_db.py`).
3. **No arbitrary client SQL.** Tables/columns go through
   `is_valid_identifier`; values are bound parameters; ordering is
   whitelist-checked.
4. **No invented data in the UI.** Render what the database contains,
   including emptiness.
5. **Layer separation.** `xmoney-core` has no Axum/SQLite/HTTP dependencies;
   dependencies point inward only (`api → persistence → core`). Repository
   changes go through the ports in `repository.rs`.
6. **Docs and code in English; UI in Italian + English.** i18n keys must
   exist in both dictionaries (`TranslationKey = keyof typeof it` makes a
   missing key a compile error).
7. **Never claim a test passed without running it.**
8. **No remote push** (GitHub etc.) without explicit user authorization.
9. **Respect task boundaries** — the ROADMAP lists Tasks 002–014; do not
   start the next task unless asked.
10. **The owned database is the writable half** (Task 003).
    `/owned/xmoney.sqlite` lives on the named volume `xmoney-owned`
    (never in Git, never on the `:ro` mount); its schema changes only
    through the **append-only** migration catalogue in
    `xmoney-persistence/src/migrations/` (recorded in `schema_migrations`,
    each migration in its own transaction). Note: `docker compose down -v`
    wipes the volume; migrations re-run at the next `up`, and the data is
    refilled by the **Task 004 ETL** (`POST /api/v1/owned/etl`,
    idempotent upserts on `source_id`, orchestrated by
    `xmoney-persistence::etl` — see ADR-014).

## Environment: Docker-only toolchain

The host has no Rust, Node or SQLite. Use containers:

```bash
# Rust tests (workspace)
docker run --rm -v "$PWD:/src" -w /src/backend \
  -v xmone-cargo-cache:/usr/local/cargo rust:1-bookworm \
  cargo test --workspace --no-fail-fast

# Angular unit tests
docker run --rm -v "$PWD/frontend:/w" -w /w node:22-bookworm-slim \
  sh -c "npm ci --no-audit --no-fund && npx ng test"

# Production build check
docker run --rm -v "$PWD/frontend:/w" -w /w node:22-bookworm-slim \
  sh -c "npm ci --no-audit --no-fund && npx ng build"

# Full stack
docker compose up -d --build          # → http://localhost:8080
scripts/smoke.sh                      # endpoint probes + checksum
docker compose --profile e2e run --rm xmoney-e2e

# Desktop workspace (issue #2) — needs the webkit/gtk system libs, so
# apt-install them inside the container; keep the target dir on a volume
docker run --rm -v "$PWD:/src" -w /src/desktop/src-tauri \
  -v xmone-cargo-cache:/usr/local/cargo \
  -v xmone-desktop-target:/src/desktop/src-tauri/target \
  rust:1-bookworm bash -c "apt-get update -qq && apt-get install -y -qq \
  libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev \
  libjavascriptcoregtk-4.1-dev libxdo-dev libssl-dev \
  libayatana-appindicator3-dev librsvg2-dev pkg-config && cargo test"

# Version single-source check (four manifests must agree)
bash scripts/check-version.sh
```

Notes:

- Mount the **repo root** as `/src` for cargo runs: the integration tests
  locate the fixture by walking up from `CARGO_MANIFEST_DIR`.
- Containers write as root; after node/npm installs into the bind mount run
  `docker run --rm -v "$PWD:/w" node:22-bookworm-slim chown -R 1000:1000 /w/frontend`.
- npm 10.9.9 crashes on vitest 4 (`edgesOut` of null): install with
  `npm install -g npm@11` inside the container, then regenerate the
  lockfile and verify `npm ci`.
- Python helper scripts: run with `python3 -I` (stdlib only).
- Host-side SQLite inspection (read-only): `python3 -I` + `sqlite3` module
  against `data/money.sqlite` with `file:...?mode=ro`.
- The owned database path is `XMONEY_OWN_DB_PATH` (default
  `/owned/xmoney.sqlite` inside the backend container, named volume
  `xmoney-owned`); the backend image pre-creates `/owned` owned by
  `xmoney` (uid 10001) because a fresh named volume inherits that
  ownership. The backend image (`debian:bookworm-slim` + curl) has **no
  `sqlite3` CLI and no python3** — inspect the owned DB through
  `GET /api/v1/owned/info`, or mount the volume into a throwaway
  `rust:1-bookworm` container when raw SQL is needed.

## Conventions

- Rust: edition 2021, MSRV 1.100; errors via `xmoney_core::Error` with stable
  `code()` strings mapped to HTTP statuses in `xmoney-api/src/errors.rs`;
  OpenAPI derives live on the core models (`utoipa::ToJsonSchema`).
- Money schema quirks that must survive every refactor: balances come from
  `TRN` (never `XACCT.amtBalance`); transfers are `TRN_XFER` pairs
  (`htrnFrom`→`htrnLink`); `TRN.amt` stores a currency-unit real in the
  account currency (the Jet ×10000 scale was already divided at export —
  the domain `Amount` re-encodes to ×10000 minor units); original currency
  via `lHcrncUser`/`amtUser`. See `docs/architecture/domain-model.md`.
- Table/view descriptions live in `xmoney-core/src/descriptions.rs` — the
  single source of English domain knowledge; docs under `docs/database/`
  are generated from the live DB/API, prose docs are hand-written.
- Frontend: standalone components, lazy `loadComponent` routes, zoneless
  change detection, signals for state, typed API mirrors in
  `frontend/src/app/core/models.ts` (keep in sync with core models).
- Frontend UI (Task 005): colours/spacing/type/motion resolve to
  `--xmoney-*` tokens emitted from `frontend/src/styles/_tokens.scss` —
  components never hard-code a literal; generic financial-free
  components live in `frontend/src/app/ui/` and share one tone
  vocabulary (`$tone-tokens` ↔ `ui/tone.ts`); nav sections come from
  `core/nav-items.ts` (one table drives rail, breadcrumbs, drawer);
  every UI string is an i18n key present in both dictionaries;
  `docs/ui-ux/` documents the design system and shell — keep it in
  sync, and recapture its screenshots with `tests/e2e/capture.mjs`
  after UI changes.
- Desktop (issue #2, ADR-029): `desktop/src-tauri` is a **separate**
  Cargo workspace (path deps into `backend/crates/*`) — the backend
  workspace never compiles Tauri. Its 75 `#[tauri::command]`s are a
  lockstep contract with the 75 `invoke()` strings in
  `frontend/src/app/core/tauri-api.service.ts`. The application version
  lives in four manifests pinned together by `scripts/check-version.sh`.
- Commit trailer: `Co-Authored-By: Claude Code <noreply@anthropic.com>`
  (PR descriptions end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`).