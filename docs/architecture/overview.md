# Architecture overview

## Principles

1. **Strict layer separation.** `xmoney-core` knows nothing about HTTP,
   SQLite or Axum; `xmoney-persistence` knows nothing about Axum; `xmoney-api`
   is a thin adapter. Dependencies point inward only:
   `api → persistence → core`.
2. **The source database is immutable.** Read-only open
   (`SQLITE_OPEN_READ_ONLY` + `PRAGMA query_only`), read-only Docker mount
   (`./data:/data:ro`), no migrations, no writes, SHA-256 verified before
   and after every run. The writable counterpart is the **XMoney-owned
   database** (Task 003, `/owned/xmoney.sqlite` on its own volume): declared
   foreign keys, `source_id` provenance, append-only migrations. See
   [xmoney-schema.md](../database/xmoney-schema.md).
3. **No arbitrary client SQL.** Clients name a table and pagination/ordering
   parameters; SQL is composed server-side from validated identifiers only.
4. **No invented data.** The UI renders exactly what the database contains —
   including its emptiness.
5. **Docker-only toolchain.** The host (a Jetson) has no Rust/Node/SQLite;
   every build, test and run happens in containers.

## Component view

```
┌──────────────────────────── host (:8080 on XMONEY_BIND) ──────────────────────┐
│                                                                                │
│  ┌──────────────────────── xmoney-frontend (nginx, unprivileged) ───────────┐  │
│  │  Angular SPA (static files)                                              │  │
│  │    /            → index.html + lazy chunks                                │  │
│  │    /api/        → reverse proxy ──┐                                       │  │
│  │    /swagger-ui/ → reverse proxy ──┤                                       │  │
│  └────────────────────────────────────┼──────────────────────────────────────┘  │
│                                       │ internal network `xmoney`               │
│  ┌────────────────────────────────────▼──────────────────────────────────────┐  │
│  │  xmoney-api (Axum, port 8080, NOT published)                              │  │
│  │    router → handlers → core services                                      │  │
│  │    OpenAPI spec + Swagger UI (utoipa)                                     │  │
│  │    spawn_blocking for every SQLite call                                   │  │
│  └────────────────────────────────────┬──────────────────────────────────────┘  │
│                                       │ rusqlite (read-only)                    │
│  ┌────────────────────────────────────▼──────────────────────────────────────┐  │
│  │  /data/money.sqlite   ← volume ./data mounted :ro (immutable source)      │  │
│  │  /owned/xmoney.sqlite ← named volume `xmoney-owned` (read-write, Task 003)│  │
│  └────────────────────────────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────────────────────┘
```

## Backend crates

### `xmoney-core` (no I/O)

- `models.rs` — domain models: `DatabaseInfo`, `TableSummary`, `TableSchema`,
  `Relationship` (+ `RelationshipKind::Verified | Hypothesized`), record pages,
  JSON value mapping (BLOBs as hex). All derive `Serialize`/`Deserialize` and
  `utoipa::ToJsonSchema` so the OpenAPI spec is generated from the models
  themselves.
- `repository.rs` — the repository **ports**: the `DatabaseIntrospection` and
  `RecordAccess` traits (plus the `RecordQuery` parameter object) that the
  persistence layer implements and the API consumes. Task 002 adds the
  `DomainAccess` port and the `PageQuery`/`TransactionQuery` parameter
  objects (limit bounds and `YYYY-MM-DD` date validation live here, in
  core).
- `service.rs` — `DatabaseService<I, R>`, the generic application service
  built over the two ports (health checks, database info, schema, records
  with limit/offset/ordering, relationships).
- `domain.rs` — the Task 002 domain model: `Amount` (×10000 minor units,
  single rounding step from the currency-unit reals the source stores),
  id newtypes, the typed entities (`Account`, `Transaction`,
  `TransferPair`/`TransferLeg`, `Category`, `Payee`, `Currency`,
  `Security`, `Budget`/`BudgetItem`) and `DomainService<D: DomainAccess>`.
  See [domain-model.md](domain-model.md) for the invariants.
- `owned.rs` — the Task 003 owned-database **port**: `OwnedAccess` plus the
  `OwnedInfo`/`OwnedMigrationInfo`/`OwnedTableInfo` models (schema version,
  migration history, per-table row counts) served by `/api/v1/owned/info`.
- `etl.rs` — the Task 004 ETL **report models**: `EtlReport`,
  `EtlCheck` and `EtlTableMigration` (counts and aggregates only — log-
  and response-safe). The orchestration itself lives in persistence
  (the only crate that sees both adapters); see ADR-014.
- `descriptions.rs` — the curated English description catalogue for the 60
  tables and 6 views of the Money schema (the only place where Money-domain
  knowledge is hard-coded).
- `identifiers.rs` — safe-identifier validation (`is_valid_identifier`) and
  the Money *handle* convention (`handle_candidates`: `h<Table>` → candidate
  table names, camel-case aware).
- `error.rs` — the error enum shared by all layers (mapped to structured JSON
  errors with codes by the API).

### `xmoney-persistence` (rusqlite)

- `lib.rs` — `Database` implements the core repository trait. Opens with
  `SQLITE_OPEN_READ_ONLY` **and** sets `PRAGMA query_only = 1` per connection
  (the flag alone does not enable `query_only`).
- `introspection.rs` — schema discovery: `sqlite_master`, `PRAGMA
  table_info/table_xinfo/index_list/foreign_key_list`, row counts, declared FKs
  (none in the Money export), and relationship inference via the handle
  convention plus a small table of explicit overrides (`SPECIAL_HANDLES`).
- `records.rs` — paginated record fetches; identifiers are validated and
  quoted server-side; ordering is whitelist-checked.
- `domain.rs` — `impl DomainAccess for SqliteDatabase`: the read-only SQL
  mapping layer (balances as a correlated `SUM(TRN.amt)` subquery, transfer
  pairs via `TRN_XFER`, denormalised names via `LEFT JOIN`, control-char
  name cleaning, budget/item grouping).
- `owned.rs` + `migrations/0001_init.sql` — `OwnedDatabase`: opens (and
  creates, including parent directories) the writable owned database, sets
  `PRAGMA foreign_keys = ON` per connection and applies the embedded
  migration catalogue idempotently (history in `schema_migrations`, each
  migration in its own transaction); implements `OwnedAccess::info`.
- `etl.rs` — the Task 004 one-way ETL (`run_etl`): migrates the nine
  source families into the owned database inside a single transaction
  in FK order, every row an upsert on `source_id` (idempotent), reusing
  the same quirk-mapping helpers as the read path; then reconciles
  source vs owned (row counts, per-account balances vs
  `v_SALDI_CONTO`, per-year aggregates vs `v_RENDCONTO_ANNUALE`) and
  returns the `EtlReport`. See ADR-014.

### `xmoney-api` (Axum)

- `state.rs` — shared `AppState` holding an `Arc<DatabaseService<…>>`,
  the `DomainService<SqliteDatabase>` and the `OwnedDatabase` (all
  cloneable; SQLite connections are opened **per call** inside
  `spawn_blocking` — rusqlite `Connection` is not `Send`+`Sync`; a
  connection pool adds nothing for a single-user read-only workload).
- `router.rs` — `GET /api/v1/health`, `/database/info`, `/database/schema`,
  `/database/tables`, `/database/tables/{table}/schema`,
  `/database/tables/{table}/records`, `/database/relationships`, the eight
  `/domain/...` routes (Task 002), `/owned/info` (Task 003) and
  `POST /owned/etl` (Task 004), plus `/openapi.json` and Swagger UI
  (merged, so the spec is served once).
- `handlers.rs` — query-parameter parsing (limit/offset/order/order_by;
  domain filters/pagination), the `owned_info` and `owned_etl` handlers
  (the ETL handler only triggers `xmoney_persistence::run_etl` and logs
  counts), structured error responses.
- `errors.rs` — `ErrorResponse::from_core` mapping core errors to
  `{ "code", "message" }` JSON with status codes:
  `invalid_parameter` → 400, `table_not_found` → 404,
  `database_not_found` → 503, everything else → 500.
- `openapi.rs` — utoipa `OpenAPI` assembly.

## Frontend

- Angular 21, **standalone components**, lazy-loaded routes
  (`loadComponent` per page), zoneless change detection.
- Angular Material 21 with two `mat.theme()` passes (light + `html.dark-theme`),
  re-tuned by overriding `--mat-sys-*` from the brand maps; the whole
  visual identity is a token layer — `styles/_tokens.scss` emits
  `--xmoney-*` custom properties (colour per theme, space, radii,
  elevation, type scale, motion, z-index, sidebar metrics) and
  components consume tokens only (Task 005; see
  [docs/ui-ux/](../ui-ux/README.md)).
- The **application shell** (`app.{ts,html,scss}`): nav items from
  `core/nav-items.ts` drive a collapsible sidebar (extended /
  icons-only rail / phone overlay drawer), top-bar breadcrumbs, a
  global-search provision, the theme cycle and the settings menu;
  unimplemented financial sections render placeholders. A dev-only
  **UI Gallery** (`/ui-gallery`) showcases tokens and components.
- `core/api.service.ts` — typed `HttpClient` wrapper mirroring the API models
  (`core/models.ts`), single `API_BASE = /api/v1` (relative → same origin,
  the nginx proxy handles routing); includes the eight domain methods
  (Task 002) with conditional query parameters.
- `core/settings.service.ts` — signals-backed language (it/en, default it) and
  theme mode (light/dark/**system**, following `prefers-color-scheme`
  live), persisted to `localStorage` and applied to `<html>` before
  first paint; `core/sidebar.service.ts` persists the collapsed state.
- `core/i18n.ts` — typed dictionaries; `TranslationKey = keyof typeof it`
  guarantees key parity between languages (tested).
- Generic financial-free components in `app/ui/` (`xm-amount`,
  `xm-delta`, `xm-badge`, empty/loading/error states) sharing one tone
  vocabulary; pages compose them instead of re-formatting.
- Pages: **Overview** (health + database facts), **Database Explorer**
  (table list, filter, schema, paginated records, relationships),
  **Settings** (language, theme mode, version), plus placeholder
  sections for Tasks 006–012 and the dev-only **UI Gallery**.

## Data flow example — `GET /api/v1/database/tables/TRN/records`

1. nginx proxies `/api/` to `xmoney-backend:8080`.
2. Axum extracts `table` + query params; `is_valid_identifier("TRN")` passes.
3. Handler calls the service inside `spawn_blocking`.
4. Persistence opens a read-only connection, validates/quotes identifiers,
   runs `SELECT … LIMIT ? OFFSET ?` with bound parameters.
5. Rows are mapped to `Record<String, JsonValue>` (BLOB → hex), wrapped in a
   page envelope with `total`, `limit`, `offset`.
6. Errors map to structured JSON; successes return `200` (nginx adds
   `Cache-Control: public` only for fingerprinted static assets, never for
   API responses).

## Testing strategy

| Level | Tooling | Scope |
|---|---|---|
| Unit | `cargo test` (core: identifiers, models, services) | Pure logic, no I/O |
| Integration | `cargo test` (persistence, api) | Real SQLite — the **synthetic fixture** `tests/fixtures/money_test.sqlite` (generated by `scripts/make_test_db.py`, no personal data) |
| Frontend unit | vitest (`ng test`) | Services (settings, i18n parity, API URLs) + component rendering |
| E2E | Playwright (`docker compose --profile e2e`) | The real stack against the real database |
| Smoke | `scripts/smoke.sh` | Live endpoints + SHA-256 before/after |

## Configuration

Environment variables (see `.env.example`):

- `XMONEY_DB_PATH` — path of the SQLite file inside the backend container
  (default `/data/money.sqlite`; the volume `./data` is mounted read-only).
- `XMONEY_OWN_DB_PATH` — path of the XMoney-owned database inside the
  backend container (default `/owned/xmoney.sqlite`; the named volume
  `xmoney-owned` is mounted read-write — it holds the Task 003 schema
  and the Task 004 ETL output, refilled by `POST /api/v1/owned/etl`).
  Migrations run at startup; note that `docker compose down -v`
  **wipes** it.
- `XMONEY_BIND` — host interface the frontend port is published on (default
  `127.0.0.1`; set to the LAN IP, e.g. `192.168.1.65`, to expose it on the
  network).
- `XMONEY_PORT` — host port published by the frontend (default `8080`).
- `RUST_LOG` — tracing filter for the backend.
- `E2E_BASE_URL` — base URL for the Playwright suite inside the compose
  network.

No personal financial data appears in logs: the backend logs only status
lines, counts and identifiers.
