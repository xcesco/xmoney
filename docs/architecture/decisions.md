# Architecture decisions

Lightweight ADRs. Format: context → decision → consequences.

## ADR-001 — Docker-only toolchain

**Context.** The development host is an NVIDIA Jetson (aarch64, Ubuntu
Noble) with **no** local Rust, Node.js or SQLite toolchain, and installing
them natively is painful (cross-compiled rustup, arm64 node builds, Jet 4
converter absent).

**Decision.** Every build, test and run happens inside Docker containers
(`rust:1-bookworm`, `node:22-bookworm-slim`, `nginxinc/nginx-unprivileged`).
The repo ships multi-stage Dockerfiles and a Compose stack; helper commands
are documented in the README. Python (stdlib only, run with `-I`) is used
for one-off documentation generation and the fixture script.

**Consequences.** Reproducible builds anywhere; host stays clean. Costs:
container startup time per test run, a cargo/npm cache volume to keep
rebuilds fast, and `chown` fixups when containers write as root into the
bind-mounted workspace.

## ADR-002 — Three-crate layering with ports & adapters

**Context.** The task mandates strict separation: a core with no Axum /
SQLite / HTTP dependencies, a persistence layer, and an API adapter.

**Decision.** Cargo workspace with `xmoney-core` (models, error enum,
repository traits `DatabaseIntrospection` + `RecordAccess`, generic
`DatabaseService<I, R>`, description catalogue, identifier/handle logic),
`xmoney-persistence` (rusqlite, bundled SQLite) and `xmoney-api` (Axum,
utoipa). Dependencies point inward only. The utoipa `ToJsonSchema` derives
live on the **core models** so the OpenAPI spec and the TypeScript mirrors
describe the same shapes.

**Consequences.** Core is unit-testable without I/O; the API crate stays a
thin adapter (~6 small modules); swapping SQLite for another store means
implementing two traits. Slight cost: models carry utoipa derives (a
serialization concern) in core — accepted because the OpenAPI contract is a
product requirement.

## ADR-003 — Immutable database enforcement (three layers)

**Context.** The SQLite file is an export of `papa.mny` and must never be
modified: no writes, no migrations, no WAL churn, no checksum drift.

**Decision.** Enforce immutability at three levels:

1. **Filesystem** — `./data` mounted `:ro` into the backend container;
   `data/` and the `papa.*` sources are gitignored.
2. **Connection** — `SQLITE_OPEN_READ_ONLY` **plus** an explicit
   `PRAGMA query_only = 1` per connection (the open flag alone does not set
   `query_only`; a test caught this).
3. **Verification** — `scripts/smoke.sh` SHA-256s the file before and after
   the run (`ec0e54ce…4ee167c9` for the current export).

**Consequences.** Any accidental write fails loudly instead of silently
mutating the source. WAL mode is irrelevant (read-only connections cannot
checkpoint); health reports `read_only: true` from the live pragma.

## ADR-004 — Per-call connections in `spawn_blocking`, no pool

**Context.** rusqlite's `Connection` is `Send` but not `Sync`; Axum handlers
are async and share state.

**Decision.** Open a connection per call inside `spawn_blocking` instead of
wrapping a pool (r2d2/deadpool) or a single mutexed connection.

**Consequences.** Zero pool dependencies, trivially `Sync` state, and the
read-only pragma is guaranteed per connection. A single-user local workload
does not benefit from pooling; if concurrency grows, a `r2d2_sqlite` pool is
the obvious next step.

## ADR-005 — Synthetic fixture for tests, real DB for smoke/e2e

**Context.** The real database holds personal financial data and must not
enter the repo, CI logs, or test expectations verbatim.

**Decision.** `scripts/make_test_db.py` generates `tests/fixtures/money_test.sqlite`
(a miniature Money-shaped schema with synthetic rows, including tricky
identifiers like `Odd"Name`). Backend integration tests and frontend tests
use the fixture; `scripts/smoke.sh` and the Playwright suite run against
the real stack and assert only structural facts (counts > 0, checksum,
status codes), never financial values.

**Consequences.** Tests are hermetic and shareable; e2e expectations must
survive real-data quirks (e.g. the TRN filter matching 6 tables + 2 views).

## ADR-006 — vitest + happy-dom, zoneless Angular

**Context.** Angular 21's `@angular/build:unit-test` builder supersedes
Karma; the app uses standalone components, lazy routes and signal-based
state.

**Decision.** Unit tests run on vitest (happy-dom environment); specs use
`TestBed.flushEffects()` for signal effects and `HttpClientTesting`
controller flushing. Change detection is zoneless
(`provideZonelessChangeDetection`).

**Consequences.** Fast, watch-capable test runs. npm 10.9.9's arborist had
an `edgesOut` crash installing vitest 4 — resolved by regenerating the
lockfile with npm 11 inside the container (documented in CLAUDE.md).
`takeUntilDestroyed` comes from `@angular/core/rxjs-interop`, not `rxjs`.

## ADR-007 — Single published port, backend internal-only, 127.0.0.1 bind

**Context.** No authentication yet, and the database holds personal
financial data; the app should not leak onto the LAN by accident.

**Decision.** The frontend nginx is the **only** published port
(`${XMONEY_BIND:-127.0.0.1}:${XMONEY_PORT:-8080}` — the bind interface is
configurable; the loopback default keeps personal data off the LAN until
auth exists, and this host sets `XMONEY_BIND=192.168.1.65`); the backend is
`expose`d on the internal
`xmoney` network only. nginx serves the SPA, reverse-proxies `/api/` and
`/swagger-ui/` to `xmoney-backend:8080` (resolved via Docker's embedded DNS
at request time, so nginx boots even if the backend is still starting).

**Consequences.** One URL to remember; the backend can never be reached
directly from the host. Both containers run unprivileged with healthchecks;
`depends_on: service_healthy` orders startup.

## ADR-008 — Relationship inference: handle convention + overrides

**Context.** The Money schema declares **zero** foreign keys; relationships
are implicit in `h<Table>` handle columns.

**Decision.** Infer relationships in `xmoney-persistence::introspection`:
declared FKs first (none today, honoured anyway), then the handle convention
(`handle_candidates`: `hXxx` → `XXX`, plus the camel-case prefix before the
first internal capital: `htrnFrom` → `TRN`), then a small `SPECIAL_HANDLES`
table for columns whose target differs (`TRN_XFER.htrnFrom` → `TRN.htrn`,
`ACCT.hcatInterest` → `CAT.hcat`, `CRNC_EXCHG.hcrncFrom/To` → `CRNC.hcrnc`,
…). Classification: **verified** when the target column is the target's PK
or an index covers source/target; otherwise **hypothesized**. Trivial PK
self-matches are skipped; genuine hierarchy self-references are kept.

**Consequences.** The UI can show real structure despite no declared FKs;
docs and API cannot drift because `docs/database/entity-relationships.md`
is generated from the live endpoint output.

## ADR-009 — Typed i18n with key parity enforced by TypeScript

**Context.** The UI must support Italian and English; technical docs and
code stay English.

**Decision.** `core/i18n.ts` defines the Italian dictionary as the source of
truth (`TranslationKey = keyof typeof it`); the English dictionary is typed
`Record<TranslationKey, string>`, so a missing key is a **compile error**.
A spec additionally asserts no empty values and language-list integrity.
Settings (language, theme) are signals persisted to `localStorage` and
applied to `<html>` (`lang` attribute, `dark-theme` class).

**Consequences.** Two languages cannot silently diverge; adding a key
forces both translations at build time.

## ADR-010 — Documentation generated from the live database

**Context.** 60 tables / 6 views / 973 columns hand-written would rot
immediately.

**Decision.** `docs/database/schema.md`, `data-dictionary.md` and
`entity-relationships.md` are generated by small Python scripts from a JSON
inventory dumped from the real database (read-only) and from the live API
(`/relationships`). The curated English prose (descriptions, domain
mapping) lives in `xmoney-core/src/descriptions.rs` and the docs themselves.

**Consequences.** Regenerating docs after a DB change is one command;
numbers in docs always match the served API.

## ADR-011 — No arbitrary client SQL

**Context.** The explorer must browse any table without letting the client
inject SQL.

**Decision.** The records endpoint accepts only `limit`, `offset`,
`order_by`, `order_desc`; table/column names pass `is_valid_identifier`
(letters, digits, `_`, `"`, spaces allowed; quoting doubles inner quotes;
`;`/comment bait rejected) and are quoted server-side. Values are bound
parameters.

**Consequences.** Injection surface is nil; the 400-error path is tested
with hostile identifiers.
## ADR-012 — Typed domain model over the immutable source (Task 002)

**Context.** Tasks 002+ need typed entities (accounts, transactions,
transfers, categories, payees, currencies, securities, budgets) without
touching the source database, and without leaking the Money schema
(`hacct`, `szFull`, ×10000 scales, control-char placeholders) into the
API or the frontend.

**Decision.** A new `xmoney-core::domain` module defines the entities and
`DomainService`; a `DomainAccess` port (implemented by
`xmoney-persistence::SqliteDatabase`) keeps SQL out of core. The Money
quirks become invariants: `Amount` is an `i64` of ×10000 minor units with
a **single** rounding step from the currency-unit reals the export
actually stores (serde serves `f64` currency units, OpenAPI declares
`value_type = f64`); balances are `SUM(TRN.amt)` per account, never
`XACCT.amtBalance`; transfers are `TRN_XFER` pairs with both legs
resolved (INNER JOIN is safe: 726 pairs, 0 duplicates, 0 orphans); names
are denormalised via `LEFT JOIN`s and control-char-only names map to
`None`; `lHcrncUser`/`amtUser` are exposed as
`original_currency`/`original_amount`; ids are `i64` newtypes. The API is
additive: eight `GET /api/v1/domain/...` routes, OpenAPI tag `domain`,
validation (limit 1..=500, `YYYY-MM-DD` dates, `from <= to`) in core.

**Consequences.** Core stays I/O-free and unit-testable against a fake
`DomainAccess`; the Task 001 endpoints and their tests are untouched;
frontend mirrors in `core/models.ts` must be kept in sync (vitest + e2e
cover the shapes). Splits, recurrence, positions and price history stay
unmodelled until Tasks 007/010/012 — the model does not invent meanings
for empty tables.

## ADR-013 — The XMoney-owned database: second file, declared FKs, append-only migrations (Task 003)

**Context.** The source export must stay immutable (read-only mount, no
writes, no migrations), yet the application needs writable storage with
the integrity the source lacks: declared foreign keys (the Money export
has none), provenance back to the source handles, and a migration story
for the ETL of Task 004.

**Decision.** A **second SQLite file** owned by XMoney
(`/owned/xmoney.sqlite` on the named volume `xmoney-owned`; the source
mount stays `:ro`). Rules encoded in
[`migrations/0001_init.sql`](../../backend/crates/xmoney-persistence/src/migrations/0001_init.sql):
surrogate `id` + `UNIQUE source_id` provenance on every table; amounts
as `*_minor` INTEGER at the ×10000 scale (the single rounding step lives
in `Amount`); balances never stored (computed from `transactions`);
control-char names resolved to `NULL` at migration time; dates shape-
checked by DDL; `PRAGMA foreign_keys = ON` per connection (like
`query_only` on the source); `budget_items` cascade on budget delete.
Migrations are a **static, append-only catalogue** embedded with
`include_str!`, applied transactionally at `OwnedDatabase::open` and
recorded in `schema_migrations` — idempotent re-opens, never edit an
applied migration. The image pre-creates `/owned` owned by uid 10001 so
a fresh named volume inherits ownership (no host `sudo` on the Jetson).
`GET /api/v1/owned/info` exposes version/migrations/row counts only —
no financial data.

**Consequences.** The owned DB is disposable (`down -v` + restart
rebuilds it; Task 004 refills it by upserting on `source_id`,
reconciliation against `v_SALDI_CONTO`/`v_RENDCONTO_ANNUALE`). The
source remains the only place where Money-schema knowledge lives; the
owned schema mirrors the domain model, not the Money schema. The ETL
cannot duplicate rows on re-runs, and the migration history is
code-reviewable.

## ADR-014 — The ETL: persistence-orchestrated, POST-triggered, view-reconciled (Task 004)

**Context.** The owned database (ADR-013) is disposable: `docker compose
down -v` wipes it and only the empty 0001 schema comes back. Something
must move data from the immutable source into it — re-runnable, without
duplicating rows, without hiding failures, and without leaking personal
financial data into logs.

**Decision.**
- **Orchestration lives in `xmoney-persistence::etl`** — the only crate
  that sees both adapters. Core holds only the *report* shapes
  (`EtlReport`/`EtlCheck`/`EtlTableMigration`, counts and aggregates
  only); the API merely triggers the run.
- **Explicit trigger, not startup**: `POST /api/v1/owned/etl`. The run
  is idempotent (every family upserts on `source_id`), so it can be
  re-run after a volume wipe or to refresh from a re-exported source;
  keeping it out of startup preserves fast boots and makes the run
  observable and reproducible.
- **One transaction, FK order**: currencies → categories → payees →
  accounts → securities → transactions → transfers → budgets →
  budget_items. A failure rolls the whole run back (no half-migrated
  database). Categories resolve `parent_id` in a second pass, so
  handle order does not matter.
- **Quirk mapping is shared, not duplicated**: the ETL reuses the same
  `xmoney-persistence::domain` helpers as the read path (control-char
  names → `NULL`, single rounding step via `Amount::from_currency_units`,
  memos verbatim) — widened to `pub(crate)` for this purpose.
- **Reconciliation against Money's own views**: per-table row counts
  (exact), per-account balances vs `v_SALDI_CONTO`, per-year
  income/expense/net vs `v_RENDCONTO_ANNUALE` (recomputed from the
  owned tables with the same exclusion rules: NULL dates, transfer
  legs, `Trasf.%` categories). Tolerance 0.005 currency units — the
  views round to 2 decimals, the owned side stores exact ×10000 minor
  units. The report's `ok` is the acceptance verdict.
- **No migration 0002**: the 0001 tables cover everything the ETL
  writes. Positions, lots, price observations, FX, status and splits
  stay deferred to Task 012 (which will add 0002).

**Consequences.** After a volume wipe the database is refilled by one
POST (or by `scripts/smoke.sh`, which probes it). The source remains
immutable and is never written by the ETL. `TRN.htrnSrc` (import
provenance, non-null on **58** rows — re-probed 2026-12-30, the
original "59" was a miscount) is *not* carried as a column — 0001 has
none, and the promised "lands with migration 0002" never materialised
(0002 has no htrnSrc column either). Issue #35 (ADR-051) consumes it
at **ETL time only** — probed per source with `table_has_column`,
never stored — so the source column stays a read-path-only fact. The
ETL report is the contract
the frontend (Task 006+) and the smoke test can rely on: counts,
checks and a boolean, nothing else.

## ADR-015 — Design system as tokens + a skinned Material shell (Task 005)

**Context.** Tasks 006–012 each add a financial page. Without a
shared visual base every page would invent its own colours, spacing
and component idioms, and the light/dark identity would drift. The
brief (Task 005) asks for a recognisable identity — Material Design 3
with discrete neon accents — centralised in a reusable design system
and a responsive shell, with **no financial logic** in either.

**Decision.**
- **The design system is a SCSS token map emitted as CSS custom
  properties** (`frontend/src/styles/_tokens.scss` → `--xmoney-*`):
  colour per theme (`xm-color-tokens`), plus mode-independent
  space/radius/elevation/type/motion/z-index/sidebar metrics
  (`xm-static-tokens`). Components consume tokens only; the theme
  switch is a class flip on `<html>`, applied before first paint.
- **Material 21 is the engine, not the skin-owner**: `mat.theme()`
  baselines are re-tuned by overriding `--mat-sys-*` with the same
  brand maps, so Material surfaces and XMoney chrome stay coherent in
  both themes. Neon accents are the dark-theme references; the light
  theme uses AA-contrast tonal variants of the same hues.
- **Generic financial-free components live in `frontend/src/app/ui/`**
  (`xm-badge`, `xm-amount`, `xm-delta`, `xm-empty-state`,
  `xm-loading`, `xm-error-state`) sharing one tone vocabulary
  (`$tone-tokens` ↔ `ui/tone.ts`). Pages format via `Intl.NumberFormat`
  in the active locale; `null` renders an em dash, never a fake zero.
- **The shell is one component** (`app.{ts,html,scss}`): a nav-item
  table (`core/nav-items.ts`) drives sidebar, breadcrumbs and mobile
  drawer; the desktop sidebar collapses to an icons-only rail by
  swapping `--mat-sidenav-container-width` (the drawer stays open);
  below 960 px it becomes a Material overlay drawer. Theme mode is
  light/dark/**system** with live `prefers-color-scheme` following,
  persisted in `localStorage`.
- **The UI Gallery (`/ui-gallery`) is a dev-build navigation entry
  and an always-on route**: it renders every token, component and
  state and is the review surface for the design system.
- UI-local rationale and rejected alternatives:
  [docs/ui-ux/design-decisions.md](../ui-ux/design-decisions.md);
  the documentation set is [docs/ui-ux/](../ui-ux/README.md).

**Consequences.** Adding a financial page means: one route, one nav
entry (if it belongs in the rail), and composition of the generic
components — no new colour literals, no new formatting code. The
source database, the API and the owned schema are untouched by this
task (the shell renders shell facts only; the Overview page keeps its
database status from Tasks 001/003). Budgets: `angular.json` initial
budget was raised to 600 kB warn / 1 MB error because the shell +
Material pull the bundle past the old 500 kB warning line (the error
line still guards regressions).

## ADR-016 — The accounts write path: nullable provenance, handle-currency, monotonic close (Task 006)

**Context.** ACC-001 of the coverage matrix required an account
*write* path: create/edit, a kind classification (Money's `ACCT.at`
was never interpreted), institution, and a non-destructive close —
with balances still computed from the ledger, never stored. The owned
`accounts` table predated this (Task 003) with `source_id NOT NULL`
(ETL-only) and no classification columns, so the write path needed a
schema change **plus** a policy for what a re-run of the idempotent
ETL does to user edits.

**Decision.**
- **Migration 0002 rebuilds `accounts`** (create-copy-drop-rename;
  the `transactions` FK re-resolves by name): `source_id` becomes
  **nullable** (`NULL` = created inside XMoney), and adds
  `account_kind` (TEXT CHECK over bank/cash/credit/investment/other),
  `institution` (seeded via `ACCT.hfi → FI.szFull`) and `closed_on`
  (GLOB date shape, stamped once via `COALESCE`, cleared on reopen).
  Applied migrations are never edited (ADR-013's append-only rule).
- **Currency identity is the source handle end-to-end**
  (`CRNC.hcrnc`): `AccountInput.currency_id` carries the handle, the
  write resolves it to the owned `currencies.id`
  (`SELECT id … WHERE source_id = ?`), and the read model exposes the
  handle back. A read → edit round trip needs no translation table —
  the same identity the domain models and the ETL already use.
- **ETL conflict policy on re-run** (`ON CONFLICT(source_id)`):
  source-derived fields (name, currency, kind, institution) re-sync
  from the source; `closed = MAX(closed, excluded.closed)` makes the
  close **monotonic** (a user reopen is re-closed by the next ETL —
  the source is authoritative about closure — while the reconcile
  balance query skips user-created rows with `WHERE source_id IS
  NOT NULL`); user-created rows are never touched.
- **Close is non-destructive**: the row and its transactions remain;
  the UI dims the row and offers reopen. Balance is always
  `COALESCE(SUM(amount_minor), 0)` + `COUNT(id)` computed in SQL —
  the no-stored-balance invariant (design rule 3) survives the write
  path.
- **API shape**: `GET/POST /owned/accounts`,
  `PATCH /owned/accounts/{id}`, `POST …/{id}/close|reopen` — errors
  map to `400 invalid_parameter` (empty name, unknown currency
  handle) and `404 not_found`, like every other handler.
- **Frontend**: one lazy-loaded page composing the Task 005 UI kit
  (`xm-amount`/`xm-badge`/`xm-empty-state`), grouping accounts by
  kind in a canonical order with **per-currency subtotals**
  (ACC-002); search on name/institution; hide-closed toggle;
  reactive-forms dialog for create/edit; snackbar feedback. The
  grouping function is pure and unit-tested directly.

**Consequences.** The owned database gains its first *user-visible*
writes while the ETL stays idempotent and log-safe. The accounts page
is the template for Tasks 007+ pages (lazy route + UI kit + dialog +
snackbar). `xm-amount` learned to render a plain decimal when the
currency is null (never an invented symbol). Budgets: the accounts
chunk is lazy (≈56 kB raw); the initial bundle stays under the 600 kB
warning line.

---

## ADR-017 — Persisted UI preferences behind a storage port

- **Status**: accepted (2026-12-25, after Task 006)
- **Context**: interface settings such as the accounts page's
  *hide closed* filter must survive a reload — and a future desktop
  build (Tauri/Electron) must be able to persist them somewhere other
  than `localStorage` without touching any consumer. The shell
  services (language, theme, sidebar) already persisted directly
  against the browser global.
- **Decision**:
  - **A port, not an API**: `UiStorage` (`get`/`set`/`remove`) behind
    the `UI_STORAGE` injection token (frontend flavour of the ADR-002
    ports & adapters convention). The default adapter
    `LocalUiStorage` wraps `localStorage` and degrades to no-persistence
    when the engine refuses access (preferences then live in memory
    only, exactly like before). A desktop build swaps the provider:
    `{ provide: UI_STORAGE, useClass: MyNativeStore }` — services and
    components keep depending on the token, never on the browser API.
  - **A generic persisted-signal factory**:
    `UiPreferencesService.persistedSignal<T>(key, fallback, { validate })`
    returns a `WritableSignal<T>` seeded from the port (JSON-encoded;
    a corrupt or wrong-typed entry falls back instead of breaking the
    page) with a write-back effect. Components bind signals as usual;
    the storage is invisible to them. The first consumer is
    `accounts.hideClosed`.
  - **The write-back effect is anchored to the service's own
    injector**, not the caller's. A component-scoped effect (the naive
    `effect()` inside a lazy route component) **never flushed in the
    browser under zoneless change detection** — the e2e reload test
    caught it while vitest stayed green because
    `TestBed.flushEffects()` forces the flush.
  - **Legacy keys keep their names and encodings**
    (`xmoney.language`, `xmoney.theme`, `xmoney.sidebar`) so existing
    preferences survive; `SettingsService` and `SidebarService` were
    refactored onto the same port (their `'1'`/`'0'` sidebar encoding
    is intentionally preserved). The `index.html` pre-boot theme
    snippet still reads `localStorage` directly — it runs before DI
    exists.
- **Consequences**: interface preferences are one mechanism, tested
  once (round-trip, corrupt JSON, validation, adapter swap). Desktop
  readiness is a provider swap, not a refactor. The zoneless
  component-effect trap is documented in CLAUDE.md so future pages do
  not re-introduce it.

---

## ADR-018 — The transaction register: status as XMoney-native data, splits without a source, one counterpart link per leg (Task 007)

- **Status**: accepted (2026-12-25, after Task 007)
- **Context**: TRX-001…004 required a real transaction register:
  filters (date range, account, category, payee), a cleared/reconciled
  status (Money's `dtCleared` is empty on all 12,988 rows), splits
  (`TRN_SPLIT` has **0 rows**) and a de-duplicated view of the 726
  `TRN_XFER` pairs. The owned schema had no status column and no
  splits table, and the domain read path exposed neither.
- **Decision**:
  - **Migration 0003 adds both, as XMoney-native features** — nothing
    migrates into them (the ETL seeds every transaction `uncleared`;
    splits start empty). `transactions.status` is a CHECKed enum
    (uncleared/cleared/reconciled); `transaction_splits` carries
    `amount_minor` + nullable `category_id`/`memo`, FK on the
    transaction **ON DELETE CASCADE**. Status is the *stepping stone*
    towards REC-001: reconciliation sessions (selections, residual
    difference) build on per-item status rather than replacing it.
  - **One counterpart link per leg, not a joined pair view**: the
    register row carries `transfer: {transaction_id, account_name}`
    when the transaction is a member of a `TRN_XFER` pair (the ETL's
    pair table is verified pair-clean, so the join is exact and needs
    no de-dup pass). Both legs stay visible and individually
    filterable; the UI renders a single "transfer to «account»" badge
    + tooltip instead of hiding the mirror leg. FX/fee columns stay
    out until a task needs them (no invented data).
  - **Filter dropdowns are fed by the owned tables**
    (`GET /owned/categories`, `GET /owned/payees`, `/owned/accounts`):
    the register is an *owned-DB* page — the filter set matches what
    the write path can filter on, and the names shown are the owned
    names (the source handles resolve to them at ETL time).
  - **Ordering and pagination are backend-pinned**:
    `(t.date IS NULL), t.date DESC, t.id DESC` with
    `limit`/`offset` + `total` (50/page in the UI) — the NULL-date row
    sorts last deterministically, and `id DESC` breaks date ties
    stably. The page's pager is pure arithmetic over `total`.
  - **Status changes go through the D11 confirm dialog** (title +
    message naming date/account/target status); the PATCH returns the
    updated row so the UI re-renders from the server's truth, then
    reloads the page. Same rule for split removal.
  - **Splits are a modal over the transaction**, not inline grid
    editing: the dialog lists splits with a **live computed total**,
    an add form (comma-decimal tolerant numeric validator — the
    amount is stored as minor units by the existing `Amount` path) and
    per-row remove-with-confirm. The source has no split data, so
    inline editing would be editing fiction.
- **Consequences**: the owned database gains user-visible writes on
  `transactions` and its first `ON DELETE CASCADE` table. The register
  becomes the template for later transaction features (recurrence 010,
  reconciliation sessions, budgets 011): status filters, the memo
  search and the pagination contract are already there. The
  reconciliation *session* (REC-001) is the remaining gap — a session
  table plus selection UI — deliberately deferred rather than half
  built here.

## ADR-019 — Categories & payees: provenance by nullable handle, monotonic hidden, delete-in-use as 409 (Task 008)

- **Status**: accepted (2026-12-26, after Task 008)
- **Context**: CAT-001…003 required a category hierarchy editor, a
  payee directory and the SIC → category mapping as first-class
  owned data. The 0001 `categories`/`payees` tables mirrored the
  source with `source_id NOT NULL`, so an XMoney-created row could
  not exist; `payees` had no `hidden`; the source's `SIC` table (127
  rows, every `hcat` resolvable in `CAT`) had no owned home. The
  register (Task 007) already filtered by category/payee, so the
  names users see in dropdowns must come from the owned tables.
- **Decision**:
  - **Migration 0005 rebuilds both tables** (the 0002 pattern:
    create-copy-drop-rename, `foreign_keys` toggled around it, FKs
    re-resolving by name): `source_id` becomes **nullable** — `NULL`
    is the marker "created inside XMoney", the same convention as
    `accounts` (ADR-016); `payees.hidden` carries `PAY.fHidden`;
    `sic_codes` is new (source-owned, read-only in the UI).
  - **`level` is a derived value, not source data**: every
    create/update recomputes `categories.level` through a recursive
    CTE, so the stored level always matches the real parent chain
    (Money's `nLevel` is a hint). A parent that would close a cycle
    is rejected with `400`; the dialog additionally never offers the
    edited category or its subtree.
  - **Delete-in-use is a 409, not a cascade**: a category is
    deletable only when no transaction, split, budget item, child or
    SIC mapping references it — children must be moved or deleted
    first (a cascade would silently re-home a whole branch); a
    payee only when no transaction references it. The UI confirms
    through D11 and renders the `in_use` conflict as a named
    snackbar.
  - **ETL re-run policy extends ADR-016/018**: source fields
    re-sync (name/parent/level/tax); `payees.hidden` is **monotonic**
    (`hidden = MAX(hidden, excluded.hidden)` — a source row that
    hides a payee the user revealed stays hidden until the user
    hides it again, never the reverse); `sic_codes` re-syncs
    wholesale (the mapping is source-owned); user-created rows
    (`source_id IS NULL`) are untouched. The reconcile row-count
    checks count `accounts`/`categories`/`payees` with
    `WHERE source_id IS NOT NULL`, so e2e-created rows never break
    the verdict.
  - **The UI is one page, three sections**: a lazy tree (expand/
    collapse persisted in component state, search switches to a flat
    filtered list), the payee directory with the persisted
    show-hidden toggle (ADR-017: `persistedSignal`), and a read-only
    SIC table. Rows carry 24 px `entity:category`/`entity:payee`/
    `entity:tag` chips (D13) and provenance badges («Creato in
    XMoney» when `source_id IS NULL`).
- **Consequences**: the owned database gains user-visible writes on
  `categories`/`payees` and its second SIC surface. The register's
  category/payee dropdowns and the splits dialog now list *owned*
  names (including user-created rows). The reconcile checks gained
  the provenance filter, which also documents the e2e accumulation
  quirk (the e2e volume keeps every run's rows). Later tasks
  (budgets 011, reports 009) consume the same owned hierarchy.

## ADR-020 — Reports: view-parity exclusions, Money's sign convention, one shared aggregation (Task 009)

- **Status**: accepted (2026-12-26, after Task 009)
- **Context**: REP-001…003 needed the annual income/expense/net
  result, the per-account balances and a portfolio figure. Money's
  own report layer is the shipped views (`v_RENDCONTO_ANNUALE`,
  `v_SALDI_CONTO`), and the coverage matrix (§10, finding 5) asked
  the reports to be *validated against the same views* — while the
  ETL reconcile (ADR-014) already compares its annual checks against
  `v_RENDCONTO_ANNUALE` with its own inline SQL. Three copies of one
  aggregation would drift silently.
- **Decision**:
  - **One SQL constant, two consumers**: `ANNUAL_AGGREGATES_SQL`
    (`xmoney-persistence/src/owned.rs`, `pub(crate)`) backs both
    `GET /owned/reports/annual` and the reconcile's step-3
    `annual/<year>/{n_operazioni,uscite,entrate,netto}` checks. The
    reconcile therefore exercises the exact query the endpoint
    serves, and the endpoint is validated against Money's view by
    construction.
  - **Exclusions follow the view's semantics**: NULL dates, both
    legs of a `transfers` pair (the pair table, not the category
    name alone) and rows whose category name starts `Trasf.` — the
    real DB's transfer categories. `operations` counts only the
    kept rows.
  - **Money's sign convention is kept**: `income` sums positive
    amounts, `expenses` sums negative amounts and stays ≤ 0, `net`
    is the raw sum. The UI renders the negatives as-is (the register
    already does) — re-signing in the backend would break parity
    with the view and surprise a Money user.
  - **Unconverted sums, stated as such**: each year is one set of
    `f64` figures across all currencies (5 foreign-currency rows
    exist; no FX policy until 012) — the backend never invents a
    conversion rate. The report's note («Somma dei saldi dei conti
    di investimento…») and the «Valore indicativo» label state the
    limitation, the no-invented-data rule in the spirit of the
    quote-staleness indicators.
  - **The portfolio figure is best-effort and labelled**: the sum
    of the `investment`-kind account balances, unconverted. It is a
    *bridge* to REP-003, not the net-worth engine (valuation + FX
    history → 012); a future engine replaces the computation, and
    the note under the figure documents the limitation.
  - **The dashboard reuses, never duplicates**: the overview card
    imports `latestReport`/`portfolioValue` from the reports
    component module (pure exported functions) and extends the
    existing four-request `forkJoin` — no second data path.
- **Consequences**: schema version stays 5 (no migration — the
  reports read tables 004–008 populated). The `/reports` page and
  the overview financial card are the first *report* surfaces; the
  eight REP rows of the coverage matrix keep their gaps except
  REP-001/002/003, which reach UI/best-effort levels. A non-numeric
  year (impossible from `strftime('%Y', …)` today) surfaces as
  `Error::Database` rather than being dropped, so a future schema
  change cannot silently lose a year.

## ADR-021 — Schedule: rule vs occurrence vs transaction, cursor-materialised grid, TRN-family backfill (Task 010)

- **Status**: accepted (2026-12-26, after Task 010)
- **Context**: BIL-001/002 needed a recurrence model, but the source
  carries none: `PMT`/`AUTO` are empty and Money's own rule fields
  (`fDefPmt*`, `cpmtsRemaining`) are all off — the recurrence truth
  lives inside `TRN` as `frq IN (3,4,5)` on 29 rows (one family per
  account/category/payee/frequency group). Recording an occurrence
  also creates the **first user-written transaction**, which broke
  two earlier invariants: `transactions.source_id` was `NOT NULL`
  (provenance-by-handle, ADR-016/018/019) and the ETL reconcile
  counted/summed *every* owned transaction against the source.
- **Decision**:
  - **Three-tier model** (migration `0006_recurrences`):
    `recurrences` (the rule) → `recurrence_occurrences` (due dates,
    `pending`/`recorded`/`skipped`, `UNIQUE(recurrence_id, due_date)`)
    → `transactions` (the recorded instance). Occurrences store
    **no amount/memo** — the read model joins the rule, so editing a
    rule propagates to its pending occurrences for free, while
    recording or moving one occurrence touches only that row (the
    BIL-001 "change one without touching the others" requirement).
  - **`transactions.source_id` becomes nullable** (the 0006 rebuild,
    the standard create-copy-drop-rename pattern): `NULL` marks a row
    created inside XMoney. The ETL never touches those rows — the
    same policy as accounts/categories/payees and `status`
    (ADR-016/018/019). `transfers`/`transaction_splits` re-resolve
    by name; the four 0001 indexes are recreated verbatim.
  - **Lazy materialisation with a per-rule cursor**: the read
    endpoints (and the ETL backfill) call
    `materialize_occurrences()`, which walks each unpaused rule's
    grid (`start_date + n × frequency`) over a **−60 days / +365
    days** window (`MATERIALIZE_LOOKBACK`/`HORIZON`) and inserts only
    the due dates past `recurrences.materialized_until`
    (`INSERT OR IGNORE` — a recorded/skipped row on the same date
    survives). The cursor advances over every considered date, so a
    re-run never rescans or resurrects a moved/skipped date;
    `MAX_GRID_STEPS` (2000) caps a decades-old yearly anchor. The
    window's lookback keeps **missed payments visible** (BIL-001).
  - **Backfill from TRN families** (the ETL's 11th family): rows
    with `frq IN (3,4,5) AND dt IS NOT NULL`, grouped in Rust by
    (account, category, payee, frequency); the group's **last**
    transaction (max `(dt, htrn)`) is the best-effort anchor — its
    date seeds the grid, its amount/VAT/memo seed the rule, its
    `htrn` is the rule's `source_id` (stable across re-runs).
    `frq` 3/4/5 → monthly/quarterly/yearly. A group whose account is
    dangling (or NULL) skips — the rule's `account_id` is NOT NULL.
  - **ETL re-run policy** (extends ADR-016/018): source fields
    (account/category/payee/amount/vat/memo/frequency/start_date)
    re-sync; `paused`, `end_date` and `materialized_until` are
    XMoney-native and never touched; a **changed anchor** (date or
    frequency) drops the rule's *pending* occurrences and resets the
    grid cursor — recorded/skipped rows survive, and the read
    endpoints re-materialise.
  - **The reconcile learns about user-created transactions**:
    `rows/transactions` counts `WHERE source_id IS NOT NULL`; the
    balance check's join carries `AND t.source_id IS NOT NULL`; the
    annual aggregation gains a `ANNUAL_AGGREGATES_SQL_MIGRATED`
    variant (the shared head/tail SQL is now two `concat!` macros —
    `concat!` takes literals only) used by the reconcile, while the
    endpoint keeps reporting every transaction. The ADR-020
    "one SQL, two consumers" invariant survives: one definition
    site, three derived constants.
  - **Projection = opening balance + pending occurrences** (BIL-002):
    `GET /owned/projection?account&from&to` computes the account's
    **opening balance** (every transaction strictly before `from`,
    NULL dates excluded) plus the materialised **pending**
    occurrences inside the range — and folds every other in-window
    transaction (a recorded occurrence's transaction included) into
    one aggregate row, so the two families never overlap and actual
    vs projected stays distinguishable by construction.
- **Consequences**: schema version 6 (six migrations recorded);
  the `/schedule` page (Scadenzario) replaces the Task 005
  placeholder and the register's row menu gains «Rendi ricorrente»
  (a deep link that prefills the rule dialog — no per-id GET exists,
  the row's own fields travel as query params). The e2e volume
  accumulates every run's recorded transactions, so the reconcile
  filters and the e2e row lookups had to become provenance-aware.
  BIL-001/BIL-002 reach L3; TRX-002's "recurring actions" gap
  closes.

## ADR-022 — Budgets: seed-once budget row, wholesale line re-sync, no category roll-up (Task 011)

- **Status**: accepted (2026-12-26, after Task 011)
- **Context**: BUD-001 needed a budget editor, but the source is
  nearly empty: the real export carries **one** `BGT` row whose
  `szFull` is control characters (→ `NULL` name) with **NULL dates**,
  and five `BGT_ITM` lines (four with zero amounts, one with a 310.0
  occasional). Money's own budget model — versions, period
  rollovers — has no source counterpart, and the variance report has
  to decide *how* a plan compares against the ledger.
- **Decision**:
  - **Migration `0007_budgets_write`** (schema version 7): the
    standard create-copy-drop-rename rebuilds relax `source_id` to
    **nullable** on `budgets` and `budget_items` (SQLite cannot relax
    `NOT NULL` in place) and add `CHECK (... >= 0)` to the two amount
    columns — a plan never holds a negative line. The rebuild's
    implicit `DELETE FROM budgets` is why `migrate()` toggles
    `foreign_keys` around each migration (the ADR-016 lesson, applied
    to a populated volume).
  - **ETL seed-once for the budget row, wholesale re-sync for the
    lines**: the source budget's own fields are XMoney-**native**
    after the first run — the export holds only junk and the user is
    expected to rename/period the budget inside XMoney — so the
    conflict clause **does nothing** (`ON CONFLICT(source_id) DO
    NOTHING`): a re-run never clobbers a user's name or period. The
    items are the real plan data and re-sync wholesale
    (`budget_id`/`category_id`/amounts); user-created lines
    (`source_id IS NULL`) are untouched. This extends the ADR-016/018
    re-run policy: monotonic flags became *seed-once* fields, and
    "source fields re-sync" no longer applies to the budget header.
  - **Variance semantics** (`GET /owned/budgets/{id}/variance`):
    `months` = the calendar months the **closed** period spans
    (inclusive); `planned = monthly × months + occasional`; `actual`
    = the category ledger sum inside the period under Money's
    conventions (NULL dates excluded, **both legs of a transfer
    pair** excluded, categorised transactions only); `variance =
    actual + planned` — Money's sign convention, so **positive =
    within budget**. A half-defined or dateless period leaves every
    figure `null`: the plan stands alone, there is no window to
    compare against.
  - **No category roll-up**: a line's actual is *its own category's*
    spend — a child category's spend belongs to the child, not the
    parent (one grouped query keyed on `category_id`, never a
    recursive walk; the fixture's parent/child pair
    Alimentari/Supermercato is exactly the shape the rule is about).
  - **Guard split** (the ADR-016/019 convention): an owned-table id
    that does not exist → `404`; an input **source handle** that
    dangles → `400`.
- **Consequences**: the `/budget` page (Budget: selector over the
  budgets, plan-vs-actual table with totals and the period note,
  create/edit dialogs for the budget and its lines, D11 confirms)
  replaces the Task 005 placeholder; the seed-once policy makes the
  e2e volume's accumulated runs harmless (the seeded budget keeps its
  identity). BUD-001 reaches L3; plan **versioning** (Money's
  multi-version model) stays out of scope — one budget, one plan.

## ADR-023 — Investments: quantities are real, quotes never invented, cost allocated by quantity (Task 012)

- **Status**: accepted (2026-12-26, after Task 012)
- **Context**: the P0 investment scope (Matrix B: INV-001, PFM-001,
  SEC-001, INV-002, PRC-001, VAL-001, PER-001/002) needed positions,
  prices and a valuation, over a source that is thin by design:
  `SOQ` holds **4 positions — all with quantity 0.0** — `SP` 12 price
  observations (2001–2003), `TRN_INV` 2 rows and `CRNC_EXCHG` 11
  fixed pre-euro rates. Money's lot model (`LOT`, `SEC_SPLIT`,
  `IVTY`) is empty, and the acceptance tests T05–T12 demand exact
  behaviours (last-valid-quote, no future prices, missing ≠ zero,
  historic FX) the data can only *demonstrate*.
- **Decision**:
  - **Migration `0008_investments`** (schema version 8): the
    securities registry gains `watchlist`/`maturity_date`/
    `coupon_rate` via plain ALTER (the 0004 pattern — no rebuild);
    `positions`, `price_observations`, `investment_details` and
    `fx_rates` are new tables. **Quantities are REAL, prices and
    commissions are ×10000 minor integers**: Money's share quantity
    is fractional (`TRN_INV.fFract` exists for it), not a currency
    amount — one column type per *kind* of number, never per table.
  - **`as_of` is a required parameter** of
    `GET /owned/portfolio`: the valuation is a function of a date,
    not of "now" — the page defaults the date control to today, the
    API never guesses.
  - **Quote rule (T05/T06)**: the newest observation with
    `date <= as_of` (a correlated `MAX(date)` subquery — a future
    price can never be picked); `fresh` within `STALE_QUOTE_DAYS`
    (30) of `as_of`, else `stale`, else `missing`. The quote's date
    and provider travel with the figure so the UI can show them.
  - **Missing ≠ zero (T10)**: a security without a usable quote has
    `value: null` and flips the valuation's `complete` flag; the
    group subtotal/total sum the *convertible* items only (the
    Task 009 best-effort policy, now flagged). A zero quantity is
    honestly zero — the flag is about the missing quote, not the
    quantity.
  - **Cost = Σ(buy) − Σ(sell), allocated proportionally by
    quantity**: the security's acquisition cost comes from its
    investment transactions (sign from the transaction amount); it
    is split across the security's positions by quantity share. No
    lot model (PER-001's FIFO/specific-id question) — `LOT` is empty
    in the source, the proportional split is the only rule the data
    supports, and a zero total quantity (today's real data)
    allocates nothing rather than inventing a basis.
  - **FX (T11)**: the newest `fx_rates` row with
    `effective_date <= as_of` per pair (ascending scan, last write
    wins — the same last-valid rule as quotes); direct rate divides,
    reversed rate multiplies (`fReversed` carried verbatim although
    all source rows are 0 — the port is honest about the source);
    no rate → `converted_value: null` + `fx_missing` (a warning
    icon, never an invented rate). Post-euro history remains a
    source **gap**: the 2001-01-10 ITL→EUR rate is what exists.
  - **ETL re-run policy** (extends ADR-016/022): the five families
    (securities incl. the new columns, positions, price
    observations, investment details, fx rates) re-sync **wholesale**
    per source handle; user-created rows (`source_id IS NULL` —
    positions and manual price entries) are never touched. The
    reconcile gained `rows/*` checks for the five families.
  - **Deferred, deliberately**: lots and the FIFO/specific-id cost
    basis (T07/T08's lot semantics), realised gain / XIRR / TWR
    (PER-002 — with 2 investment transactions the metric would be
    demonstration-only), a `MarketDataProvider` port (PRC-001's
    provider contract — manual entries + the source's `SP` suffice
    until a provider exists), and the benchmark series (REP-008 —
    indices live in `SEC` as watch-list rows, not as a series).
- **Consequences**: the `/investments` page (portfolio groups with
  as-of control and quote badges, price history with manual entries
  and D11 deletes, read-only watchlist/registry/ledger sections,
  position dialog with the security/account/quantity form) replaces
  the placeholder; the e2e volume's accumulated user rows stay
  harmless. INV-001/PFM-001/SEC-001/PRC-001/VAL-001 reach L2–L3;
  PER-001/002 stay L1 (cost basis without lots) pending the
  deferrals above.

## ADR-024 — Auth: single-user password gate, stateless signed tokens, open by default (Task 013)

- **Status**: accepted (2026-12-26, after Task 013)
- **Context**: the stack is published on the LAN (`XMONEY_BIND` =
  192.168.1.65) and the owned database holds personal financial
  data; the roadmap asked for "session/JWT auth, secrets handling".
  A multi-user app would need a users table, hashing and a session
  store — but the source database has no users, the deployment is
  single-user, and the frontend already owns a persisted-preferences
  port (ADR-017) that can hold a session.
- **Decision**:
  - **Enablement is environmental**: `XMONEY_AUTH_PASSWORD` (trimmed)
    non-blank → the gate is on; unset or blank → the pre-013 open
    behaviour. The password never touches SQLite — no migration, no
    users table, no secrets file; it lives in `.env`/compose.
  - **Stateless token, no session store**:
    `<expires_at_epoch>.<hex HMAC-SHA256(password, expires_at_string)>`
    (`hmac`/`sha2`/`hex` in `xmoney-api`, `SESSION_TTL_SECONDS` =
    7 days). Verification is an expiry check plus a constant-time
    signature compare — anything tampered with or expired fails.
    Logout is client-side (the session signal drops); server-side
    revocation is deferred (a stateless token cannot be unissued
    without a store, and the TTL bounds the exposure).
  - **Two open endpoints, one guard**: `GET /auth/status` (always
    open — the frontend probes it to decide whether the login page
    is even reachable) and `POST /auth/login` (wrong password →
    401 `unauthenticated`; gate off → 409 `auth_disabled`). Every
    other route sits behind the `require_auth` middleware (401
    `unauthenticated` without/with a bad bearer). `/health` stays
    open for the compose healthcheck.
  - **Axum `nest` strips the prefix**: the middleware layered inside
    `nest("/api/v1", …)` sees `/health` and `/auth/…`, **not** the
    full URIs — the open-path check is written against the stripped
    path (the first bug of the task).
  - **Frontend**: the session persists through the ADR-017 port
    (`persistedSignal<Session | null>('xmoney.session', …)` with an
    `isSession` validator — a corrupt entry falls back to null);
    `authInterceptor` attaches the bearer when the session is live;
    `authGuard` covers every route except `/login` (a failed status
    probe assumes the gate is on — a dead backend must not open the
    app); the login page is the only unguarded route and renders
    bare (no sidenav/topbar); the shell's settings menu gains
    «Esci» (it/en).
  - **Tests carry the token**: the e2e suite logs in once
    (`beforeAll`) and seeds the persisted session via
    `addInitScript` before every page boot; raw `page.request`
    calls carry the bearer through a helper. `smoke.sh` overrides
    `curl` as a shell function attaching the bearer, so every
    existing probe keeps working in both modes. With a blank
    password the auth e2e test skips itself.
- **Consequences**: the LAN deployment is password-protected with a
  7-day remember-me; a fresh browser lands on the login page. The
  open mode keeps every pre-013 script, test and deployment working
  unchanged. Deferred deliberately: server-side revocation/logout
  invalidation, password change, rate limiting and a users table
  (single-user scope), and per-route roles.

## ADR-025 — Backup: SQLite online backup of the owned database, named volume, prune-on-backup (Task 014)

- **Status**: accepted (2026-12-26, after Task 014)
- **Context**: the owned database (`/owned/xmoney.sqlite`, the
  `xmoney-owned` named volume) is the only writable state of the
  stack — the Money source export stays immutable, and everything
  the app writes (accounts, the register, the schedule, budgets,
  investments, user rows) lives in that one file. The roadmap asked
  for a backup strategy; a lost volume would otherwise lose every
  user edit since the last ETL.
- **Decision**:
  - **Mechanism**: rusqlite's online backup API
    (`Connection::backup`/`Connection::restore`, the `backup` cargo
    feature), exposed as `OwnedDatabase::backup_to`/`restore_from`
    in `xmoney-persistence`. The copy is page-by-page and safe
    against the live connection; no VACUUM, no SQL dump, no stop.
  - **Naming & retention**: backups are timestamped files
    `xmoney-YYYYMMDD-HHMMSS.sqlite` (the stamp comes from SQLite's
    own clock, `strftime('now')`, UTC) inside `XMONEY_BACKUP_DIR`
    (default `/backups` — a second named volume, `xmoney-backups`,
    pre-created and chowned like `/owned`). Each successful backup
    prunes everything beyond the newest `XMONEY_BACKUP_KEEP` files
    (default 10), so the directory can never grow unbounded.
  - **API**: three endpoints under the owned tag —
    `GET /owned/backups` (list, newest first; a missing directory
    yields an empty list, not an error), `POST /owned/backups`
    (create), `POST /owned/backups/{name}/restore` (replace in
    place). The restore name is validated against the filename
    pattern (no path separators, no traversal): anything else is
    400 `invalid_parameter`, a valid-but-unknown name 404
    `not_found`.
  - **Frontend**: the Settings page gains a «Backup» card — the
    list (humanised stamp + size), «Esegui backup», and per-row
    «Ripristina» through the D11 confirm (the current database is
    replaced, so the question names the backup file).
- **Consequences**: recovery from the UI or by hand (`docker run
  --rm -v xmoney-backups:/b … cp`); the backup volume survives
  `compose down` (only `-v` removes it). Deliberately deferred:
  scheduled/automatic backups (the task is user-triggered),
  off-host replication, per-backup notes and compression — the
  owned database is a few megabytes, so a plain file copy is the
  honest tool. Two backups inside the same second share one name
  (the second overwrites the first): accepted, the API is
  human-driven.


## ADR-026 — Money import: packaged Jackcess helper + private JRE + Rust conversion; optional source (issue #1)

- **Status**: accepted (2026-12-28, issue #1); the **reader**
  decision (packaged Jackcess helper) is superseded by ADR-033
  (issue #36 — native Rust reader); the conversion, optional-source
  and currency-write decisions stand.
- **Context**: issue #1 must import legacy Microsoft Money `.mny`
  files (Jet/MSISAM, optionally password-protected) starting from an
  empty ledger, on the Docker stack (linux/arm64) and later on
  Windows without manual Java/Python installs. The existing pipeline
  is developer-only: `tools/DumpMoney.java` (Jackcess) +
  `tools/load_sqlite.py`. Two pure-Rust readers were probed
  empirically against `papa.mny` (Jet-4 geometry with the MSISAM
  product string): `jetdb` 0.4.0 rejects the signature
  (`Format(InvalidSignature)`) and `datacraft-jet` 0.2.6 rejects the
  product string (`Corrupt { unknown product signature … }`); a
  dedicated MSISAM reader (~2000 lines) would re-prove a correctness
  matrix the Jackcess pipeline already demonstrates. The issue
  sanctions the fallback: *"a packaged helper with a private minimal
  Java runtime and Rust conversion replacing Python."*
- **Decision**:
  - **Reader**: `tools/mny-helper/MnyHelper.java` — a precompiled
    helper jar built by `scripts/build-helper.sh` in an
    `eclipse-temurin:17-jdk` Docker stage; `tools/DumpMoney.java`
    stays the developer-only original. Modes: `inspect` (format,
    password-needed, per-table counts, warnings), `export`
    (`DumpMoney`-identical `schema.json` + JSONL) and `make`
    (generates + self-verifies the synthetic fixtures). The
    password arrives on **stdin** (never argv/env/logs/disk). The
    runtime layers carry only a headless JRE (backend image; the
    same JRE + jar bundled as Tauri resources on Windows).
    Verified 2026-12-28: Jackcess 5.0.4 + jackcess-encrypt 5.0.2 +
    the repo's existing bcprov-jdk18on-1.78 (compatibility probed —
    no second BC jar needed); `eclipse-temurin:17-jre` publishes
    linux amd64/arm64 **and** windows amd64, so one toolchain
    covers every target edition of issues #1–#2.
  - **Spike evidence (2026-12-28)**: the helper classifies
    `wrong_password` (Jackcess does *not* verify Jet/MSISAM-legacy
    passwords at open — the stored password read from the header is
    compared, case-insensitively: the reference file stores `GDIF`
    while the user's working password is lowercase `gdif` and MSISAM
    legacy opens with anything), `corrupt_file` (truncation,
    garbage) and `unsupported_format` (known engine string, unknown
    codec). Synthetic fixtures `tests/fixtures/money_test.mny` /
    `money_test_pw.mny` (Jet 4/V2000, 18 tables carrying the **real**
    column lists of `papa.mny`'s schema, the dataset of
    `scripts/make_test_db.py`, password `money-test`) plus their
    golden export `tests/fixtures/money_test_export/` let the Rust
    tests run without Java; `papa.mny` (MSISAM, 60 tables / 19,954
    rows) validates the real-file path. Jet4 creation must **not**
    set a charset: the empty template's system catalog is UTF-16LE
    (the Jet4 default) and forcing UTF-8 fails `create()`.
  - **Conversion**: `tools/load_sqlite.py` is replaced by a Rust
    source builder in a new transport-neutral `xmoney-import` crate
    (JSONL → source-format SQLite), so Python disappears from every
    shipped edition; `tools/` stays the developer-only original.
  - **Optional source (empty first run)**: the source SQLite becomes
    `Option` end-to-end — `AppState` carries the source-bound
    services as `Option`, a missing source no longer exits(1), and
    source-bound views answer `409 source_missing` (new
    `Error::SourceMissing`) while `/health` stays `ok` with an
    explicit `source: absent` check. Source resolution order:
    `XMONEY_GENERATED_DB_PATH` (default `/source/money.sqlite` — the
    new `xmoney-source` named volume, written only by the import)
    wins, then the legacy `XMONEY_DB_PATH` (the read-only `./data`
    bind), then absent.
  - **Currency write path (migration `0009_currencies_write`)**:
    `currencies` rebuilds with nullable `source_id`; the read model
    exposes both the source handle (`currency_id`, the Task 006
    identity) and the owned id (`currency_owned_id` — the writable
    vocabulary that reaches XMoney-created currencies).
    `AccountInput.currency_id` resolves an owned id **or** a handle
    (the handle wins a tie); `GET/POST /owned/currencies` ship the
    setup half.
  - **Manual entry**: `POST /owned/transactions` and
    `PATCH /owned/transactions/{id}` — `source_id` stays `NULL`,
    status seeds `uncleared` and the update never touches it
    (ADR-016/018 policy), so user rows survive ETL re-runs.
- **Consequences**: a fresh install is usable with zero records
  (manual entry + currency setup) and stays usable after importing;
  the helper/JRE ship inside the images (no host Java, no network at
  runtime); `rust:1-bookworm` cargo runs stay green because the
  Java-dependent tests gate on a JRE probe. The Windows edition
  (issue #2) reuses the same jar + JRE via Tauri resources.

## ADR-027 — Import lineage: numeric namespacing per `.mny` import, replay by fingerprint (issue #1)

- **Status**: accepted (2026-12-28, issue #1)
- **Context**: issue #1 requires *safe repeat imports*: importing a
  second `.mny` file (or re-importing the same one) must never
  silently replace what an earlier import wrote, and two files whose
  handles overlap (every Money export starts its handles low, so
  overlap is the norm) must coexist. The owned tables key provenance
  on `source_id` = the source handle, which is exactly the column a
  second import would collide on. ADR-016/018/019/022 policies
  (re-sync, monotonic flags, seed-once) all assume **one** source per
  table; they must keep working per import instead.
- **Decision**:
  - **Numeric namespacing**: the ETL gains `run_with_offset(source,
    owned, index)` — every source handle is written as
    `handle + index * LINEAGE_STEP` (`LINEAGE_STEP = 1_000_000`,
    `xmoney-core::etl`; one million comfortably exceeds any
    Money-era handle — the reference file peaks around 13k). Index
    `0` is reserved for the legacy/first source (`data/money.sqlite`
    and the generated-source volume) and is never recorded in
    `import_lineage`; each recorded import claims the next index
    (`MAX(lineage_index) + 1`, starting at 1). Overlapping handles
    across files land in disjoint ranges — a re-import is an upsert
    inside its own namespace, never a silent replace.
  - **Migration `0010_import_lineage`** (schema version 10): the
    `import_lineage` bookkeeping table — `lineage_index` (UNIQUE),
    `tag`, `fingerprint` (SHA-256 of the `.mny` bytes, indexed: a
    replay of the same file is detected before re-running),
    `filename`, `source_path` (the per-job generated source SQLite,
    server-side detail), `counts_json` (per-table upserted rows) and
    `imported_at` (SQLite's clock, the Task 014 backup pattern). No
    existing table changes.
  - **Uniformly range-filtered reconcile**: the ETL reconcile stops
    special-casing `WHERE source_id IS NOT NULL` and range-filters
    every owned-side count/aggregate to the run's namespace
    (`source_id >= lo AND source_id < hi`, `lo = index * STEP`); a
    NULL `source_id` fails both bounds, so the provenance-aware
    checks (Tasks 006–012) keep their exact semantics at index 0.
    Tables without a handle column derive the namespace through
    their FKs (`investment_details` via its transaction, `fx_rates`
    via its currency, `sic_codes` via its category — the last import
    still wins a shared SIC code, because the upserts run with the
    same offset immediately before the reconcile, so a shared code
    points at this run's categories at check time; unfiltered it
    would count the whole union and fail the second namespace's
    check on a multi-import stack). The
    shared annual-aggregation SQL splits into
    `ANNUAL_AGGREGATES_HEAD`/`TAIL` consts (the endpoint variant
    stays `ANNUAL_AGGREGATES_SQL`); the reconcile builds its
    namespace variant between the two pieces. Per-account balances
    rebase by `- lo` so the check keys stay the raw source handles.
  - **Replay**: the fingerprint (`sha256_file` of the uploaded
    bytes) makes a re-upload of the same file detectable — the
    service skips the export or re-runs into the recorded namespace
    (the upsert converges either way); local edits are reconciled
    explicitly by the same per-namespace reconcile the issue asks
    for, and the backup-before-modify rule (Task 014) covers the
    owned volume before any import writes.
- **Consequences**: the ETL is namespace-parameterised end to end
  (all 15 families offset every handle bind, FK-subquery parameter
  included; the recurrence group keys stay raw handles — the offset
  is applied at the owned-side binds). Re-running index 0 still
  converges exactly as before (pinned by the pre-existing ETL
  tests); two namespaces coexist and each reconciles its own rows
  (pinned by `lineages_coexist_and_reconcile_their_own_namespace`
  against the committed golden export). The Windows edition
  (issue #2) reuses the same mechanism: every import claims its own
  namespace on the same owned database.

## ADR-028 — Import service: preview/confirm job lifecycle, private per-job staging, runtime source promotion (issue #1)

- **Status**: accepted (2026-12-28, issue #1)
- **Context**: issue #1 turns the `.mny` upload into a long-running,
  user-visible service: bounded uploads, a password that must never
  reach disk/argv/logs, preview before confirmation, progress,
  cancellation, crash/expiry cleanup, and a source that must become
  live **without restarting** the backend. The existing resolution
  (`XMONEY_GENERATED_DB_PATH` wins, else `XMONEY_DB_PATH`, else
  absent — issue #1 commit B) is start-time only, and the ETL/lineage
  machinery (ADR-027) needs a per-import namespace.
- **Decision** (`xmoney-api/src/import.rs`):
  - **Job lifecycle**: `POST /owned/import` (multipart `file` +
    optional `password` part) stages the bytes in a private per-job
    directory (`<staging>/<job-id>/money.mny` + an export subdir),
    computes the SHA-256 fingerprint, probes the header
    (`format::probe` → corrupt/unsupported 422s), runs the packaged
    helper (`inspect` then `export`), builds the source SQLite with
    `source_builder`, and answers with a `JobView` preview: format
    family, table/row counts, per-currency balances (TRN×CRNC join,
    rounded), skipped/invalid rows, warnings and conflicts (an
    existing lineage with the same fingerprint). `POST
    .../owned/import/{id}/confirm` claims the next lineage index,
    runs `run_etl_with_offset`, and only on a reconciled ETL records
    the lineage, **promotes** the generated source and deletes the
    export dir; a failed reconcile leaves the job `failed` (no
    lineage, no promotion — the previous source stays live).
    `.../cancel` removes the staging dir. Job ids are opaque
    (`job-<sha256 prefix>-<counter>`); the job store is
    **ephemeral** (`Mutex<HashMap>` in `AppState`) — a restart 404s
    unknown jobs and the TTL sweep reclaims their staging.
  - **Config & budgets**: `XMONEY_IMPORT_DIR` (default `/imports`,
    the `xmoney-imports` named volume), `XMONEY_IMPORT_MAX_UPLOAD_MB`
    (default 64; enforced twice — a `DefaultBodyLimit` layer plus an
    explicit check inside the multipart reader → 413
    `upload_too_large`), `XMONEY_GENERATED_DB_PATH` (default
    `/source/money.sqlite`). Preview/confirm run inside
    `tokio::time::timeout` (300 s / 600 s) around blocking helper
    calls → 504 `import_timeout`. Staging entries older than 24 h are
    swept at startup and before every preview.
  - **Runtime promotion (`SourceSlot`)**: `AppState.source` becomes a
    swappable slot — `Arc<RwLock<Option<Arc<SourcePair>>>>` with
    `from_optional`/`publish`/`database`/`service`/`domain`. Confirm
    copies the staged generated DB to the generated path
    (tmp + rename, atomic; `-wal`/`-shm` dropped), reopens it
    read-only and `publish`es it — every endpoint and the health
    check serve the new source immediately, with no restart. The
    service stays absent (the empty first run) until a promotion
    happens.
  - **Privacy**: the password lives only inside the in-memory job
    record and reaches the helper as its first stdin line; it never
    appears in argv, logs, env or the staging tree. The originals are
    never modified — the upload is copied into staging and the
    helper opens it read-only.
- **Consequences**: the backend Docker image ships the JRE + helper
  jar (ADR-026), so imports work with no host Java; the live stack
  verified the full path over HTTP (preview → confirm →
  `promoted: true`, `lineage_index: 1`, ETL reconciled, one lineage
  row, health `ok`, accounts served). Failed confirms leave their
  staging dirs behind by design (retryable within the TTL); the
  in-memory store means a crash costs the job, not the data. The
  Windows edition (issue #2) reuses the same service through the
  IPC transport — the job lifecycle is transport-agnostic.

## ADR-029 — Desktop packaging: one Angular app, DI-swapped transports, a Tauri 2 host without Axum (issue #2)

- **Status**: accepted (2026-12-28, issue #2)
- **Context**: the issue asks for the same XMoney revision as two
  Linux images **and** one Windows x64 download — a single offline
  `XMoney-<version>-x64-setup.exe` with no server listener, no
  Docker, no loopback REST and no Axum on Windows, while Compose,
  nginx, Axum and OpenAPI stay the web edition. Duplicating the UI
  (an Electron-style second frontend) or proxying HTTP on Windows
  were the alternatives; both pay the duplication tax forever.
- **Decision** (commits `1d9fe3c` + `046c59f` + the desktop host):
  - **Transport-neutral application layer** (`xmoney-application`,
    extracted from `xmoney-api`): `AppState`/`SourceSlot`, the auth
    tokens, the backup orchestration and the whole import service —
    everything the Tauri host needs minus Axum. `xmoney-api` keeps
    the routes, the status map and the OpenAPI document and re-uses
    the layer; the desktop host calls the **same** functions with the
    **same** `ApiError` codes.
  - **One frontend, DI-swapped transport**: `TauriApiService
    extends ApiService` overrides all 75 API methods with typed
    `invoke()` calls; `app.config.ts` swaps the `ApiService` provider
    when the esbuild `define`d `__XMY_DESKTOP__` flag is true (the
    production web build folds the flag `false`, so the swap vanishes
    from the bundle — the class body itself rides along as ~8 kB of
    Angular decorator metadata esbuild cannot shake). The desktop
    auth is the local OS user: `AuthService.status()` answers
    `{enabled: false}` without any HTTP probe.
  - **Error parity by construction**: the Rust commands answer
    `Result<T, ApiError>` with the identical `{code, message}`
    envelope the REST adapter serialises; a TS `wrapError` rebuilds
    an `HttpErrorResponse` whose status mirrors the REST status map
    (`source_missing` 409, `in_use` 409, `not_found` 404,
    `invalid_parameter` 400, `wrong_password` 422, …), so every
    existing frontend branch (`isSourceMissing`, the 409 snackbars)
    works unchanged. The vitest DTO-parity suite pins the command
    names, argument shapes and error codes against the REST shapes.
  - **Desktop host** (`desktop/src-tauri`, a **separate** Cargo
    workspace with path dependencies on the four backend crates):
    75 typed `#[tauri::command]`s over the same `OwnedAccess` trait,
    `DomainService`/`DatabaseService` and the import/backup
    services; every blocking call runs on Tauri's blocking pool
    (the IPC twin of `xmoney-api`'s `blocking` helper). One managed
    `AppState`; restrictive CSP (`default-src 'self'` +
    `ipc:`); the capability grants **`core:default` only** — no
    shell, filesystem, SQL or dialog bridge beyond the frontend's
    own `<input type="file">`. The backend workspace never sees a
    Tauri/WebKit dependency.
  - **Data lifecycle** (item 4): everything writable lives in the
    per-user app-local directory (Tauri `app_data_dir` —
    `%APPDATA%\it.xmoney` on Windows): the owned database, the
    generated source, the per-job staging root and the backups.
    The install folder is never written to; NSIS removes the program
    folder, not `%APPDATA%` — data survives uninstall/upgrade. A
    fresh install opens an **empty, migrated** owned database
    (schema version 10) with no source and no wizard; the import
    page is the way in. The helper transport resolves the bundled
    `mny-helper.jar` + Jackcess jars + Temurin JRE from the Tauri
    resource directory when present (the Windows CI stages them),
    and falls back to PATH `java` otherwise.
  - **Windows release**: NSIS with
    `bundle.windows.webviewInstallMode.type = offlineInstaller`
    (the WebView2 runtime ships inside the installer — one download,
    no first-launch fetch). The Windows CI compiles the helper jar
    (same recipe as the backend Dockerfile) and downloads the
    Temurin 17 JRE x64 into the bundled resources; packaging fails
    when either is missing.
  - **CI/release**: `ci.yml` (version single-source check, cargo
    tests, vitest, both production builds, clean-install e2e +
    smoke) on every push; `docker.yml` builds both images for
    linux/amd64 + linux/arm64 (validated on push, published to GHCR
    only on manual dispatch — no `latest`, no tag moves without
    authorization); `windows.yml` (manual dispatch) produces
    `XMoney-<version>-x64-setup.exe` + `SHA256SUMS.txt` as workflow
    artefacts. `compose.release.yaml` is the image-based release
    path (version + commit-sha tags, the rollback vocabulary);
    `compose.yaml` stays the dev build path; the e2e image is never
    published. The version has four manifests (backend workspace,
    desktop host, tauri.conf, `version.ts`) pinned together by
    `scripts/check-version.sh`.
- **Consequences**: the Windows edition inherits every backend
  behaviour (ETL, lineage, backups, import privacy) for free and the
  web edition loses nothing; the trade is the ~8 kB of dead Angular
  metadata in the web bundle and a second Cargo workspace whose
  compile time CI pays once (cached). Desktop users get no HTTP
  surface — the OpenAPI document describes the web edition only.


## ADR-030 — Cost basis: FIFO lots replayed from the ledger; transfers preserve lot cost; fees in basis (EPIC #3, issue #6)

- **Status**: accepted (2026-12-29, audit approval — issue #4)
- **Context**: Task 012's portfolio valuation (`PORTFOLIO_SELECT` in
  `xmoney-persistence/src/owned.rs`) allocates cost **proportionally**
  across a position's lots — an average-cost simplification that
  cannot answer EPIC #3's questions: per-lot acquisition detail,
  realised vs unrealised gains, and what a partial sale actually
  consumed. The real database's `SOQ` rows are all zero-quantity, so
  the ledger (`investment_details`, TRN-shaped transactions) is the
  only honest source of holdings.
- **Decision**:
  - **FIFO lots**: `xmoney-core/src/portfolio.rs` gains a pure,
    deterministic engine — `Lot { security_id, account_id, opened_on,
    quantity, cost_minor, source_transaction }` and `replay_lots()`
    consuming the oldest lot first on every sell. No SQL, no Axum, no
    clock: the persistence layer feeds it ordered inputs and it
    returns the lot state as of a date.
  - **Transfers preserve lot cost**: a transfer between accounts
    *moves* the lot (same `opened_on`, same cost) instead of closing
    and reopening it — the cost basis of a lot never depends on which
    account holds it.
  - **Fees in basis**: a buy's `commission_minor` is folded into the
    lot's cost (the documented convention — realised/unrealised gains
    are net of acquisition costs).
  - **Proportional split demoted to fallback**: securities whose
    ledger cannot be replayed (missing `investment_details`) keep the
    Task 012 proportional allocation, **flagged** (`complete: false`),
    never silently mixed with replayed lots.
  - **Pinned example** (T02 acceptance): buy A 10 @ 20, price 25 →
    +50 (+25%); buy B 20 @ 40, price 36 → −80 (−10%); portfolio
    total −30 = **−3% cost-weighted** (never the +7.5% simple mean).
- **Consequences**: `PORTFOLIO_SELECT` keeps its contract (regression
  pinned in smoke/e2e); the holdings endpoints (`GET /owned/holdings`,
  `/owned/holdings/{id}/lots`) replace its cost CTE for the new
  dashboard. Realised gains surface in the lot history (T02) and the
  historical valuation (T06) reuses the same replay as-of any date.
  Partial-sale correctness lives in one pure module — testable without
  a database.


## ADR-031 — Market data: Milano Finanza keyless endpoints + bundled listings registry; Frankfurter for FX (EPIC #3, issue #5)

- **Status**: accepted (2026-12-29, user approval of the §5 evaluation
  in `docs/plans/issue-3-plan.md`)
- **Context**: EPIC #3 needs fresh quotes, historical series,
  ISIN/ticker/MIC identification, multicalurrency support and
  configurable refresh — preferably free, with Borsa Italiana first
  among markets, behind a provider-independent abstraction and usable
  offline. Candidates PoC'd from this machine: Twelve Data (official
  API, key, 800 req/day free), Stooq (JS challenge), Alpha Vantage
  (25/day), EODHD (paid), Yahoo (unlicensed), Frankfurter (ECB FX).
  The user directed a Milano Finanza evaluation; probes ran through
  2026-12-29 (Playwright for the challenged HTML, plain curl for the
  chart JSON).
- **Decision**:
  - **Primary provider: Milano Finanza** (Class Editori). Its chart
    endpoints answer **plain HTTP, no key, no cookies**:
    `GET /Grafici/GraficoIntraday?stockCodeRT={rt}&codiceStrumento={cs}`
    → `[[name],[prev_close],[epoch_ms,price],…]` (current quote,
    previous close, session series) and
    `GET /Grafici/GraficoStorico?…&datadal={dd/mm/yyyy|empty}` →
    `[[name],[epoch_ms,open,high,low,close,volume],…]` — **1300 daily
    bars (~5 years)** verified for stocks (A2A, Apple) and indices.
    Cloudflare guards only the HTML pages; the `/Grafici/*` JSON is
    open (the `*WS` variants also answer but their `datadal` format
    stayed unresolved — the non-WS endpoints are the contract).
  - **Instrument identity**: the detail-page slug suffix is
    `codiceStrumento(3) + stockCodeRT(4)` (e.g. `a2a-2ae00c0` →
    `2ae`/`00c0`), verified against both endpoints for stocks *and*
    indices. Coverage verified: the 399-stock Borsa Italiana listino
    (MTA, Milano MTF After Hours, Euronext Growth Milan), the
    `/mercati/indici` index set (FTSE MIB, Dow Jones IA, NASDAQ
    Composite, S&P 500, DAX, CAC 40, AEX, BEL 20, IBEX 35, SMI,
    Nikkei, Hang Seng, NASDAQ 100, BTP–Bund spread, DJES sectors) and
    US/CH large caps (Apple, Microsoft, Tesla, Nestlé, Dow Inc,
    Nasdaq Inc) with full histories.
  - **Resolution**: MF search is browser-only HTML (name/ISIN, never
    ticker) → the app ships a **bundled listings registry**
    (`market-listings.json`, `include_str!`: the scraped 399-stock
    listino + the 22 indices + the verified international stocks;
    provenance copy under `docs/reference/` — the bank-icon registry
    pattern). Anything the registry misses (the real DB's MIBTEL/
    MIB30 positions are old Money names absent from MF) maps through
    the manual `security_listings` CRUD.
  - **FX**: MF has none (Dollaro/USD/cambio searches → no results) →
    **Frankfurter** (ECB daily rates, keyless) implements the port's
    `fx()`.
  - **Currency**: the quote JSON carries no currency → `Quote.currency`
    comes from the listing configuration
    (`security_listings.currency_iso`, defaulting to the security's
    `currency_iso`).
  - **Alternative documented**: **Twelve Data** (official REST API,
    key, 800 credits/day, global coverage, server-side ISIN search,
    FX) stays the swap-in second adapter should MF's internal
    endpoints ever break.
- **Consequences**: MF's endpoints are internal and unversioned → the
  `MarketDataProvider` port + `FakeProvider` pin the contract in tests
  (the adapter parses two JSON shapes and nothing else). No documented
  rate limit → the `QuoteRefreshService` TTL cache (15 min default,
  `XMONEY_QUOTE_TTL_MINUTES`), per-listing dedupe, exponential backoff
  (2 s/4 s/8 s, max 2 retries) and stale passthrough apply anyway;
  quotes are cached in `price_observations` with `observed_at`/
  `retrieved_at`, so the dashboard works offline showing the last
  quote's date and validity. **No credentials** are needed in either
  edition (the key mechanism stays for the Twelve Data alternative).
  The registry is a point-in-time scrape (2026-12-29): new listings
  arrive via the manual mapping until the next regeneration.


## ADR-032 — History charts: reconstructed point grid, honest gaps, buy/sell markers (EPIC #3, issue #9)

- **Status**: accepted (2026-12-29, T06 implementation)
- **Context**: EPIC #3's dashboard answers "where is the portfolio
  *going*" — the T05 page shows today's holdings only. The issue asks
  for a trend chart over a user-chosen period, an investments price
  chart over the observation history, and both editions (REST +
  Tauri) serving the same shapes. Two honesty traps shape every
  decision below: a chart must not invent data where the ledger has
  none (the real DB's zero-quantity SOQ rows and missing quotes), and
  it must not plot today's quantities against old prices.
- **Decision**:
  - **One reconstruction endpoint**: `GET
    /owned/portfolio/history?to=&from=&account=` (desktop:
    `owned_portfolio_history`) replays the ADR-030 FIFO lots **at
    every grid date** — the same `holdings()` the dashboard reads,
    struck per date. `from` is optional: omitted, it resolves to the
    earliest date the ledger covers (the maximum period — see the
    scoping bullet below), never an invented older date. `PortfolioHistoryPoint { date,
    market_value: number|null, invested_cost: number|null, positions,
    comparable, complete }`: `null` means *unvaluable* (no quote, no
    FX rate — never an invented zero), an **empty** portfolio at the
    date is the honest `Some(0)`, and `complete` (`comparable ==
    positions`) feeds the chart's coverage label ("n/m posizioni
    valutabili"). The sums follow `PortfolioTotals`' comparable rule
    (valued + costed + converted), keeping the series currency-safe.
  - **The grid is event-driven**: range endpoints ∪ every
    transaction date (they move the holdings) ∪ observation dates
    (they move the values), thinned evenly — deterministic, the
    newest observation kept — when the total exceeds `MAX_POINTS`
    (240). Every plotted date is a date *something happened* or a
    price was observed; non-trading days simply do not appear, so the
    line never implies a valuation the ledger cannot support.
  - **One generic chart component**: `xm-line-chart` (the UI kit)
    owns the SVG rendering — tokens-only colours (`--xmoney-chart-1/
    2`, `-grid`, `-baseline` in both themes, validated on the real
    surfaces), 2 px round-join lines, ≥8 px markers with a 2 px
    surface ring, hairline gridlines, crosshair + tooltip (mouse and
    keyboard), a legend for ≥2 series with direct end-labels, and a
    **table-view twin** (the accessible/non-canvas escape hatch). The
    pages feed it series; it knows nothing of portfolios.
  - **Gaps break the line**: a `null` value ends a path run and a new
    `M` starts after it — never a straight interpolation across
    unknown coverage. The investments price chart carries the standing
    note («Le interruzioni della linea indicano date senza
    osservazione di prezzo.») because its gaps are the common case.
  - **Buy/sell markers ride the ledger**: the per-security
    `investment_transactions` kinds (pair → `transfer`, else
    amount > 0 → `sell` / `buy`) mark the price chart — triangles up
    (buy) / down (sell) at the last valid value at or before the
    marker date. Transfers moved a lot between accounts; they never
    mark. A marker with no prior valid value is skipped.
  - **Chart scoping is the page's, not the endpoint's**: the portfolio
    chart period — the issue's full window set **1W/1M/3M/6M/YTD/
    1Y/5Y/MAX** (`persistedSignal` with a membership validator) — and
    its **own** account select live in the frontend: the range maths
    (`periodRange`, day-clamped month shifts, YTD = January 1st) is
    pure and spec-pinned, and the **maximum** period omits `from`
    entirely — the persistence layer resolves it to the earliest date
    the ledger covers (the minimum of the security transaction and
    observation dates, falling back to `to` on an uncovered ledger),
    so "maximum" never invents an older date. The endpoint expresses
    "no account" as *omitted*, so the page keeps the `all` sentinel
    and drops the param. The range is anchored to the page's **as-of**
    date (the chart never runs ahead of the valuation date) and the
    portfolio series carries `currency: null` (unconverted comparable
    sums — the summary cards' precedent), the investments series the
    security's quotation currency. The investments price chart stays
    coverage-driven (the full observation history — the issue's period
    set belongs to the portfolio trend; its axis ticks and the gaps
    note expose the range).
- **Consequences**: up to 240 lot replays per request (the grid cap
  bounds the worst case; the endpoint stays synchronous in the
  blocking pool like every other owned read). `PortfolioHistory`/
  `PortfolioHistoryPoint` live in `xmoney_core::portfolio` (the
  transport-neutral layer) and mirror by hand in `models.ts` — the
  vitest/e2e pins hold both editions. The chart component is
  dependency-free (no chart library): the bundle grows by ~6 kB raw,
  and the same component serves the desktop edition through the DI
  swap. Deferred: intraday granularity, benchmark overlays and
  dual-currency comparison charts (the issue's stretch goals).


## ADR-033 — Native Money reader: jetdb for Jet3/Jet4/ACE, a custom MSISAM engine, one shared contract layer (issue #36)

- **Status**: accepted (2026-12-29, issue #36, wave 1)
- **Context**: issue #36 replaces the packaged Jackcess helper
  (ADR-026's reader decision) with a native Rust implementation for
  both editions: the Windows installer's 328 MiB NSIS setup carries a
  bundled Temurin 17 JRE + the helper jar, and the Docker backend
  image ships Java too. `tools/mny-helper/MnyHelper.java` (845 lines,
  tracked in-repo — the reference revision is whatever HEAD is at
  cutover) is the porting source of truth and stays the executable
  parity reference. Stage-1 probes (2026-12-29, the `tools/jetprobe`
  scratch crate against `rust:1-bookworm`):
  - **jetdb 0.4.0** (crates.io, MIT OR Apache-2.0, dominion525/jetdb,
    updated 2026-10-27) reads the synthetic Jet-4 fixtures perfectly:
    catalog (36 entries, `is_system`/hidden flags), all 18 user tables
    with typed values, `IndexDef` primary keys and foreign keys, and
    rich `ColumnDef` metadata (types, scale/precision, fixed offset,
    flags, text encoding). Its gate is an **exact** signature match on
    bytes 4..20 (`Standard Jet DB\0` / `Standard ACE DB\0`) plus the
    version byte.
  - **`papa.mny`** (the real file, MSISAM, gitignored) is
    *structurally* identical to the fixture in its header (same magic,
    version byte 0x01, page size 4096) — only the engine string
    differs. A string-patched copy **opens** in jetdb but its catalog
    read fails (`first page is not a TableDefinition page`), with and
    without the password: the MSISAM table-definition/page layout is
    genuinely different, so a **custom MSISAM engine is unavoidable**
    (ADR-026's ~2000-line estimate stands). ADR-026's "jetdb rejects
    the signature" finding was about this file — the fixture family
    was never probed against jetdb until now.
  - **Library alternatives**: datacraft-jet (rejected by ADR-026's
    probe — unknown product string); mdbsql 0.1.8 (an FFI wrapper over
    libmdb-sys — C linkage, not pure Rust); mdbtools-pure-rs 0.1.0
    (single release, LGPL-2.0-or-later, 19k lines, no Jet/MSISAM
    claims). None covers the fixture family with jetdb's metadata
    richness while staying pure Rust.
  - **Contract map**: the helper's behaviours to port once into a
    shared layer — the `jsonValue` vocabulary per Jackcess type
    (BOOLEAN→"1"/"0"; BYTE/INT/LONG→long string; MONEY/NUMERIC→
    plain decimal string; FLOAT/DOUBLE→integral-string-when-integral;
    SHORT_DATE_TIME→`yyyy-MM-dd`; EXT_DATE_TIME→`yyyy-MM-dd HH:mm:ss`;
    GUID→upper hex; BINARY/OLE→`{"$hex":…}`), the manual `jstr`
    escaping (byte-for-byte golden match), `sanitize` (file names),
    `schema.json`/JSONL/stdout shapes, the warnings policy (metadata
    row count vs iterated count), the password rule (first stdin
    line, never argv/env/logs/disk), and the `openVerified` error
    ladder (wrong_password/corrupt_file/unsupported_format/
    helper_failed). `format.rs` (header probe + demasked password) is
    already ported and stays.
  - **Known jetdb gaps** the adapter must fill: per-table
    created/updated dates (located empirically in the fixture as Jet-4
    date doubles — resolved at stage 2 by a parity run), `sqlType`
    derivation from `ColumnType`, and the flags decoding
    (autoNumber/appendOnly/hyperlink).
- **Decision**:
  - **Hybrid architecture in `xmoney-import`**: one shared contract
    layer (everything above ported once) behind a unified
    `MnyDatabase` trait; a `JetDbAdapter` over jetdb 0.4.0 for
    Jet-3/Jet-4/ACE files; a custom `MsisamReader` for the MSISAM
    family. `helper.rs`'s process invocation is replaced; the service
    in `xmoney-application` stays transport-neutral (same shapes:
    `InspectFacts`/`ExportFacts`, same error codes, same exit
    semantics).
  - **The golden export is the contract**:
    `tests/fixtures/money_test_export/` stays the committed, ungated
    parity artefact; the Java helper stays reproducible behind the
    Docker JRE gate until cutover, then dev-only (parity reference +
    `make` fixture generation — ADR-026 precedent). `papa.mny`
    validates the MSISAM engine locally (gitignored, never in CI).
  - **License/attribution**: jetdb is MIT OR Apache-2.0 — attribution
    lands in `xmoney-import/Cargo.toml` (dependency comment) and this
    ADR; no code is copied verbatim (the adapter consumes jetdb's
    public API).
- **Consequences**: the backend image loses the JRE + helper jars and
  the Windows edition loses the bundled JRE/resources (stage 4);
  `windows.yml`'s packaged-import regression step is rewritten as a
  Rust probe against the fixtures. Size deltas (setup EXE, installed
  footprint, backend image, before/after in MiB and %) are measured
  in issue #12, which distinguishes its own changes from this port's.
  If the created/updated-dates and flags gaps prove deep during the
  stage-2 parity run, the fallback is the fully custom single engine
  family (drop jetdb, keep the same trait + contract layer) — the
  contract layer is shared either way, so the fallback costs only the
  adapter. Supersedes ADR-026's *reader* decision; ADR-026's other
  decisions (import lineage ADR-027, job lifecycle ADR-028, optional
  source) are untouched.

**Completion note (issue #36, stages 2–4, 2026-12-29)**: the port
landed as `eec5dab` (contract layer) → `6a17caf` (JetDbAdapter +
golden byte-parity) → `baa0a91` (inspect parity gate) → `9ebab85`
(MSISAM engine, papa parity) → `620b2f8` (service swap) → `57b24a0`
(retirement). The Java reference is `tools/mny-helper/MnyHelper.java`
at revision `77ed02e` (845 lines, unchanged since the issue #1
spike) with Jackcess 5.0.4 / jackcess-encrypt 5.0.2 /
bcprov-jdk18on-1.78 (tools/lib) and jetdb 0.4.0 (MIT OR Apache-2.0).
Two contract deviations are documented in the code: relocated rows
(traversal order — the papa gate compares sorted-line multisets;
`schema.json` is byte-identical) and Jackcess-exact timestamp
truncation / signed TDEF `col_size`. The backend image lost the
JRE + jars at retirement (387 MB → 179 MB, −53.7%); `windows.yml`'s
packaged-import regression is now `cargo test -p xmoney-import --lib`
from the desktop workspace. `helper.rs`, `tools/mny-helper/` and
`scripts/build-helper.sh` (incl. its `make` fixture target) stay as
the dev-only parity reference. The size acceptance (setup EXE,
application binary, installed footprint, backend image, before/after
in MiB and %) is measured in issue #12.

## ADR-034 — Category groups: CT becomes a user-manageable vocabulary; assignments are seed-once (issue #28)

- **Status**: accepted (2026-12-29, issue #28, wave 2)
- **Context**: issue #28 asks for Money's «Raggruppamento» as a
  first-class, user-manageable dimension of the category tree —
  distinct from hierarchy, payees, SIC and tax — with a column and a
  filter on the `/categories` page, group management (create/rename/
  delete), assignment/clearing of one group per category, and
  preservation through import and repeat import. The source probe
  (2026-12-29) established the converter-coverage facts:
  - the real export's `CT` table carries **one degenerate row**
    (`hct = 0`, «Categoria») and `CAT.hct` is **constant 0** over all
    346 categories — real Money data classifies everything into a
    single group; the dimension is real but unused.
  - the synthetic fixture's `CT` (Spese/Redditi) proves the ETL
    mapping end-to-end; `tests/fixtures/money_test_export/CT.jsonl`
    is the ungated contract for the native reader (issue #36).
  - the issue explicitly allows documenting missing source
    information and forbids inferring a group from name, parent, SIC
    code or tax flag.
- **Decision**:
  - **Migration `0013_category_groups`** (schema version **13**):
    `category_groups (id INTEGER PRIMARY KEY, source_id INTEGER
    UNIQUE, name TEXT NOT NULL)` — `source_id` = `CT.hct`, NULL =
    created in XMoney (the 0005/0009/0012 provenance pattern) — plus
    `categories.group_id INTEGER REFERENCES category_groups(id)`
    (nullable; NULL = unassigned). No index on `group_id` (the
    `parent_id` precedent carries none; the page loads the whole
    hierarchy anyway).
  - **ETL**: `upsert_category_groups` runs immediately before the
    categories upsert, guarded on `sqlite_master` for the `CT` table —
    a source without CT leaves the table empty and every assignment
    NULL (Ok(0), not an error). `source_id = CT.hct + offset` (the
    lineage namespace, ADR-027). Group **names re-sync wholesale**
    (the family policy — same axis as `categories.name`), but the
    **assignment is seed-once**: the categories upsert's ON CONFLICT
    clause never touches `group_id` (the ADR-018 `status` family), so
    a user's regrouping or clearing survives every re-run. A NULL
    `hct` resolves `group_id` to NULL through the subquery — the
    «never infer» rule has no name/parent/SIC/tax fallback. The
    reconcile gains a guarded `rows/category_groups` check (range-
    filtered like every other family).
  - **Owned write path** (`xmoney-persistence/src/owned.rs`):
    `owned_groups` / `create_group` / `update_group` / `delete_group`.
    Duplicate names (trim + `COLLATE NOCASE`) → `Error::Conflict` →
    **409 `in_use`** naming the existing canonical form (the #37
    pattern); an unknown group on a category input →
    `require_category_group` → `Error::InvalidParameter` → **400, not
    404** (the T04 `require_ref` precedent). `delete_group`
    **unassigns first** (`UPDATE categories SET group_id = NULL`)
    then deletes — no in-use 409: a group is a vocabulary entry, not
    a referenced spine (contrast categories' delete-in-use 409).
  - **Read model** (`GROUPS_SELECT`): `category_count` = assigned
    categories; `transaction_count` = transactions whose category is
    a **direct** member of the group — **no subtree roll-up** (the
    grouped-totals question belongs to #19/#22, which consume this
    field). Order: `name COLLATE NOCASE, id`.
  - **Transport**: REST `GET/POST /owned/groups` +
    `PATCH/DELETE /owned/groups/{id}`; the desktop commands
    `owned_groups` / `create_owned_group` / `update_owned_group` /
    `delete_owned_group` (the lockstep count 87 → **91**); the shared
    service layer keeps REST and Tauri behaviour identical (the
    transport-neutral contract).
  - **UI** (`/categories`, it/en, both themes): a **Raggruppamento
    column** in the tree (the group name or «—»); a toolbar **group
    filter** (`all` / unassigned / per group — filtering keeps tree
    context: an unassigned child of an assigned parent is promoted to
    a root by `buildCategoryTree`'s orphan rule, never dropped, so
    there is no double counting when parents also carry
    transactions); a **«Raggruppamenti» management section** (list
    with the two counts, create/edit through a dedicated dialog,
    delete through D11, the #40 origin badge on
    `source_id !== null` rows); and a **group picker in the category
    dialog** (null = «senza raggruppamento»). The counts make the
    acceptance's sibling/unrelated-category/no-double-count cases
    visible without any inference.
- **Consequences**: the real database's single «Categoria» group
  (source_id 0, zero counts until users assign) is the honest
  import of a degenerate source — documented, not padded. Users get
  a vocabulary that survives repeat imports in both directions
  (names follow the source, assignments follow the user). #19 and
  #22 (grouped totals / reports) consume `categories.group_id` and
  `OwnedGroup` as the real field. The schema-version probes bump
  12 → 13 at the usual sites (persistence, api, smoke, e2e, the
  desktop bootstrap test).

## ADR-035 — Classification dimensions: CT `hct ≠ 0` rows are the dimensions, items live inside CAT, assignments are seed-once (issue #30)

- **Status**: accepted (2026-12-29, issue #30, wave 2)
- **Context**: issue #30 asks to verify and support Money's two
  classification dimensions as first-class, user-manageable
  vocabularies — separate from the category hierarchy, the ADR-034
  groups, payees, SIC and tax — with independent management views,
  per-dimension item trees, transaction assignment/filtering, and
  preservation through repeat imports. The source probe (2026-12-29)
  established the semantics:
  - Money keeps the classification vocabulary in `CT` — one row per
    dimension — but the **real source's single CT row** (`hct = 0`,
    «Categoria») **is the category tree itself and is NOT a
    dimension**: only `hct ≠ 0` rows are dimensions. Over the real
    12,988 transactions `TRN.hcls1`/`hcls2` are all NULL, so the
    live stack is **honest-empty on both axes** (zero dimensions,
    zero items, zero assignments).
  - The per-transaction assignment lives on `TRN.hcls1`/`hcls2`
    (older schemas: `lHcls1`/`lHcls2`) — handles into the `CAT` rows
    whose `hct` names a dimension: **classification items live in the
    SAME `CAT` table as categories**, told apart by `hct ≠ 0`. Both
    the `-1` sentinel and NULL mean "none"; a dangling handle
    resolves to NULL.
  - The synthetic fixture (`CT` Spese/Redditi; five `hct ≠ 0` CAT
    rows) proves the mapping end-to-end, including the cross-slot
    assignment (an `hcls1` handle into dimension 2's tree) and the
    dangling-handle row.
- **Decision**:
  - **Migration `0014_classifications`** (schema version **14**):
    `classifications (id, source_id UNIQUE, slot, name NOT NULL)` and
    `classification_items (id, source_id UNIQUE, classification_id
    NOT NULL REFERENCES classifications(id), name, parent_id FK,
    level)`; `transactions` gains `classification_1_id`/
    `classification_2_id` via **plain ALTERs** (the 0004 precedent —
    no table rebuild). No indexes on the two FK columns (the 0013
    no-index rationale: low-cardinality filters on fixture-sized
    tables).
  - **`slot` is the coupling to the assignment columns**: `CT.ctid`
    when it is 1 or 2 (the slots `hcls1`/`hcls2` reference), else the
    1-based rank of the dimension among the `hct ≠ 0` rows (ordered
    by `hct`); a dimension created in XMoney carries `slot = NULL`.
    **Unresolved mapping gap (recorded for the acceptance)**: the
    register's two filter selects and the transaction dialog's two
    assignment selects are keyed by slot 1|2 — a user-created
    dimension (slot NULL) is fully manageable on `/categories` but
    **offers no register filter/dialog option** until a schema with
    more assignment columns exists.
  - **Item `level` is recomputed**, never imported: the source
    `nLevel` measures the **full** category tree, not the `hct ≠ 0`
    subset — a child whose parent's `hct` is NULL would carry a wrong
    imported level. `recompute_item_levels` (a recursive CTE, root
    seed 0) runs after every item create/update/delete and after the
    ETL upsert. A `CAT` row whose `hct` names no dimension (dangling)
    is skipped at import.
  - **ETL**: the family list grows 16 → **18** — `classifications`
    (index 2) and `classification_items` (index 3) sit between
    `category_groups` and `categories` (FK order: dimensions are the
    parents of the item tree). Dimension names and item names
    **re-sync wholesale** (the family policy); the **assignment is
    seed-once** — the transactions upsert's ON CONFLICT list never
    touches the two columns (the ADR-018 `status` family), so user
    assignments survive every re-run; the `-1` sentinel never takes
    the lineage offset; the dangling `hct` is filtered at import.
    `upsert_classifications` guards on `sqlite_master` for `CT` and
    probes the `ctid` column (a schema without it falls back to the
    rank rule). The reconcile gains `rows/classifications` +
    `rows/classification_items` (check count 28 → **30**).
  - **Owned write path** (`xmoney-persistence/src/owned.rs`):
    `owned_classifications` / `create|update|delete_classification`
    and the four item counterparts. Dimension duplicate names (trim
    + `COLLATE NOCASE`) → `Error::Conflict` → **409 `in_use`** naming
    the existing canonical form (the #37 pattern). Item duplicates
    are scoped to the **same dimension** (two dimensions may share a
    name) → 409; an unknown dimension on an item input →
    `require_ref` → **400**; an unknown parent → **404**; a
    cross-dimension parent → 400; a cycle on update → 400 (the
    categories guard, mirrored). **Deleting a dimension with items is
    a 409** (the items' NOT NULL FK — contrast groups'
    unassign-then-delete: an item without its dimension has nothing
    left to name it); **deleting an item** unassigns the transactions
    through **both** columns and **promotes its children to roots**
    (the ADR-034 group precedent — vocabulary entries never block a
    delete), then recomputes levels.
  - **Read model**: `CLASSIFICATIONS_SELECT` orders
    `(slot IS NULL), slot, name COLLATE NOCASE, id` — slotted (source
    imported) dimensions first, user-created ones last by name;
    `item_count` counts direct items. `CLASSIFICATION_ITEMS_SELECT`
    orders `name COLLATE NOCASE, id`; its assignment count goes
    through **either** transaction column.
  - **Transport**: REST `GET/POST /owned/classifications[/{id}]` +
    `PATCH/DELETE /owned/classification-items[/{id}]`; the register
    query keys are `classification_1`/`classification_2`; the desktop
    commands `owned_classifications`, `create|update|delete_owned_
    classification`, `owned_classification_items`,
    `create|update|delete_owned_classification_item` (the lockstep
    count 91 → **99**; the TS params `classification1`/`classification2`
    ride the camel↔snake round trip like `orderBy`→`order_by`). The
    shared service layer keeps REST and Tauri behaviour identical.
  - **UI** (`/categories` + `/transactions`, it/en, both themes): a
    **«Classificazioni» section with one management panel per
    dimension** (the dimension name, its `slot` badge «Colonna 1/2»,
    the item and assignment counts, the #40 origin badge on
    `source_id !== null` rows, create/edit through a dedicated
    dialog, delete through D11); an **item tree** inside each panel
    (create/edit with a dimension picker and a «primo livello» parent
    picker, delete through D11). The register gains **two toolbar
    filter selects** (`Classificazione 1/2`, scoped to each
    dimension's items via `dimensionItems(slot)`) and the transaction
    dialog gains the **two assignment selects** (null = «— nessuna
    —»); `clearFilters` resets both. The honest-empty live stack
    renders the empty-state panel, never a padded vocabulary.
- **Consequences**: classification is provably distinct from every
  neighbouring axis (hierarchy, groups, payees, SIC, tax) — a
  transaction carries up to two item assignments through dedicated
  columns, and the counts on both read models make the independence
  visible. The real source's degenerate CT row («Categoria» = the
  tree itself) is documented as **not** a dimension, so the live
  stack starts empty and only grows through user creation (or a
  future source whose CT carries `hct ≠ 0` rows). The slot coupling
  above is the recorded mapping gap: more than two dimensions import
  and manage fine, but only slots 1|2 surface in the register.
  Assignments survive repeat imports in both directions (names follow
  the source, assignments follow the user). The schema-version probes
  bump 13 → 14 at the **five** sites (persistence, api, smoke, e2e,
  the desktop bootstrap test); the ETL `migrated` list pins 18
  families with the two new indices.

## ADR-036 — Tax category surface: a review view over the existing `fTax` flag; Money's other tax columns are dormant (issue #31)

- **Status**: accepted (2026-12-30, issue #31, wave 2)
- **Context**: issue #31 asks for a dedicated tax-category setup view
  (Money's «Imposta categorie di imposta»). XMoney already imports
  `CAT.fTax` (`categories.tax` since migration 0001:
  `tax INTEGER NOT NULL DEFAULT 0 CHECK (tax IN (0,1))`, re-synced by
  the ETL), exposes the flag in the edit dialog (`dialog-tax`) and as
  a badge in the tree. The acceptance adds: a view/filter to review
  tax categories, find unmarked entries and change the status
  **without opening each edit form**; a verification of whether Money
  stores additional tax mappings beyond the flag; separation from
  Raggruppamento/Classificazione; persistence after restart; visible
  in both views; no silent propagation to children or balance
  changes; imported **and** locally created categories tested; it/en
  in both themes; the source immutable; synthetic data only. The
  source probes (2026-12-29, `data/money.sqlite` +
  `tools/build/schema.json`) established the semantics:
  - `CAT.fTax` is **the only live tax column**: 56 of the 346 real
    categories are flagged true.
  - `TAXLINE` (Money's per-transaction tax lines) is **empty — 0
    rows**: honest-empty, nothing to import or document beyond that.
  - `Tax Rate Custom Pool` holds **5 rows** (TRSingle/TRJoint/
    TRSeparate/TRHHouse/TRCustom — Money's standard 26-column US
    tax tables: standard deduction 4250, marginal rates
    15/28/31/36/39, cap-gains 20, …) but is **dormant and
    unreferenced**: TAXLINE is empty and no `CAT` column points at
    the pool.
  - `CAT.dVat` is dead (345 NULLs + 1 zero) and `CAT.fBusiness` is
    constant 0 over the whole tree.
- **Decision**:
  - **No new storage, no migration**: the flag is the contract. The
    custom pool is **deferred** (a 26-column table with zero
    consumers does not justify a migration; the wave-3 reports do not
    read it) and the four dormant/dead columns are documented here
    and in the schema doc as the verification result. The plan doc's
    escape hatch («no new storage unless Money carries more than the
    flag — verify») is honoured by the probes above.
  - **The surface**: a **«Categorie di imposta» section on
    `/categories`** between the tree and the groups — a flat review
    list of **every** category (the API's `CATEGORIES_SELECT` order
    `name COLLATE NOCASE, id`: no client-side sort), the marked-count
    badge, a **tri-state ephemeral filter** (all/marked/unmarked —
    a signal, never persisted, like the group filter), the page
    search intersected with it, a `parentNameFor` **breadcrumb** on
    child rows (the hierarchy context a flat 346-row list needs to
    «find unmarked entries»), the per-row transaction count (the
    balances-unchanged check made visible) and the #40 origin badge.
    The filter is independent of the group filter — the tax axis
    stays separate from Raggruppamento/Classificazione.
  - **The toggle is a direct row action → D11 confirm** (mark: tone
    positive; unmark: tone neutral; icon `receipt_long`). D11's
    scope reading: dialog-edited fields do **not** confirm (the
    dialog is the affordance — the existing `dialog-tax` checkbox
    proves it); direct row-level state actions **do** (close/reopen,
    clearing status, delete, record/skip). A bare mat-checkbox on the
    row would also desync under zoneless change detection (a
    cancelled confirm would leave it visually toggled).
  - **The write path is reused, not extended**: `PATCH
    /owned/categories/{id}` + the desktop `update_owned_category`
    (the lockstep count stays **99**). The toggle **echoes**
    `name`/`parent_id`/`group_id` with the new flag: the backend
    UPDATE rewrites every column of the input and
    `CategoryInput.group_id` is `#[serde(default)]` — omitting it
    would silently clear the group assignment (the echo trap; pinned
    by a vitest PATCH-body assertion).
  - **No propagation, no balance change**: the flag lives on its own
    row — children keep theirs (pinned by the e2e); the toggle
    touches only `tax`, so transaction counts and balances are
    untouched.
  - **Persistence**: the owned-DB write survives restarts; the ETL
    policy re-syncs `tax` **wholesale** on re-runs (the family
    policy — `upsert_categories`' conflict clause includes `tax`),
    so an imported category's toggle is re-synced from the source at
    the next ETL, while locally created rows (`source_id IS NULL`)
    never conflict. The section subtitle documents this. `group_id`
    stays seed-once (ADR-034) — the echo above is what keeps it.
  - **Transport/UI**: it/en (14 new keys × 2 dictionaries), both
    themes through the existing tokens, the source immutable (read
    probes only), synthetic data only (the e2e creates uniquely
    named rows on the accumulating volume).
- **Consequences**: the acceptance's «additional tax mappings»
  clause is resolved by **verification, not storage**: TAXLINE
  honest-empty, the custom pool dormant/unreferenced (deferred),
  dVat/fBusiness dead — a future tax view (wave-3 reports) can pick
  the pool up without re-probing. The tax surface is **frontend-
  only**: cargo 255, desktop 6, schema version 14 and the 99-command
  lockstep are untouched; the baselines move only on the frontend
  (vitest 365 → 371, e2e 63 → 64). The review list makes the flag
  auditable at a glance (marked count + unmarked filter) and the
  breadcrumb keeps the hierarchy legible on a flat list.

## ADR-037 — Reporting cores: the flow report folds the ledger in Rust, the position report replays per account; dated FX with the never-future rule (issue #19)

- **Status**: accepted (2026-12-30, issue #19, wave 3 — the EPIC
  Reports #27 calculation keystone)
- **Context**: issue #19 is wave 3's foundation: #20–#26 and Home
  #16 all consume its contracts. `ReportsComponent` summed the
  investment-account balances **unconverted** and the annual report
  was the only period view. The acceptance requires: flow reports
  (period activity) kept **distinct** from position reports (as-of
  values); shared Rust services with matching REST/Tauri contracts;
  a documented classification of transfers, opening balances, split
  allocations, refunds, investment principal, fees, voided and
  undated entries; split parents never double-counted with their
  lines; scheduled projections separated from posted activity;
  precise monetary arithmetic; conversion to a selected base
  currency with **dated rates appropriate to each flow or
  valuation**; flagged incomplete totals and separate currency
  subtotals; a synthetic fixture with expected totals; months
  reconciling with annual figures under matching filters; identical
  REST and IPC results including date boundaries; it/en in both
  themes; synthetic data only.
- **Decision**:
  - **Two endpoints, one contract module**: `GET
    /api/v1/owned/reports/activity` (flow) and `GET
    /api/v1/owned/reports/balances?as_of=` (position — `as_of` is
    **required**, an empty one 400s). The types live in
    `xmoney-core::reports` (`ReportActivityQuery`/`ReportActivity`,
    `ReportBalancesQuery`/`ReportBalances`, `ReportGroupBy`); the
    queries in `xmoney-persistence::reports` — a **second** `impl
    OwnedAccess for OwnedDatabase` block, never a duplicated trait.
    The two desktop commands (`owned_report_activity`,
    `owned_report_balances`; lockstep 99 → **101**) call the **same**
    service functions as the handlers, so REST ≡ IPC by construction
    (the tauri parity loop pins the contract).
  - **The flow report folds in Rust** (one fetch of the filtered
    ledger — `ACTIVITY_SELECT` — then a fold), not in SQL: the
    transfer classification needs the pair table **and** the `Trasf.%`
    name rule together, the undated sentinel rows must be counted
    but never grouped, and the per-flow FX needs each row's own
    date — fold-time decisions, not SQL predicates. Grouping axes:
    **month/category/payee/account/group** (the group axis consumes
    #28's `categories.group_id`; the `group`/`classification_1`/
    `classification_2` filters consume #30). Filters: inclusive
    `from`/`to` (reversed → 400), the id filters above,
    `include_transfers` (default **false** — the annual report's
    exclusions) and `include_investments` (default **true** — the
    annual parity; `false` is the operations-only view).
  - **The classification rules** (the acceptance's list, one by
    one): **transfers** = a `transfers` pair leg **or** a category
    name starting `Trasf.` — the same disjunction
    `v_RENDCONTO_ANNUALE` applies, so Σ months reconciles with
    `annual_reports()` under matching filters; excluded legs never
    enter rows/totals but the `transfer_operations` counter counts
    them (it increments **before** the include check). **Opening
    balances**: `ACCT.amtOpen` is **never imported** by the ETL —
    the ledger replay is the only balance XMoney knows (the legacy
    difference, documented; the fixture's closed account carries an
    `amtOpen` deliberately). **Split allocations**: the fold reads
    `transactions` only — split lines are details of the parent's
    amount and are never double-counted. **Refunds** and **fees**:
    ordinary signed flows (Money's sign convention carries them; no
    special rule). **Investment principal**: the security-linked
    rows are kept by default (annual parity); `include_investments=
    false` drops them. **Voided**: the ledger has no voided status
    (`TransactionStatus` = uncleared/cleared/reconciled) — nothing
    to exclude, documented as honest-empty. **Undated**: counted in
    `undated_operations`, skipped **entirely** from rows/totals/
    operations whatever the window (the real database carries
    exactly one). **Scheduled projections vs posted activity**: the
    reports read `transactions` only — the occurrence grid and the
    projection endpoints stay the schedule page's concern.
  - **FX — dated rates, never future**: the `fx_rates` timelines
    `(from, to) → [(effective_date, rate)]` ascending; a **flow**
    resolves the newest rate effective on **its own date** (binary
    search), a **valuation** the newest ≤ `as_of` (the holdings'
    last-valid-rate rule of Task 012, per-date instead of
    per-as-of). Pair semantics as in `fx_rates`: a rate row `(X, Y,
    r)` converts a Y value to X by **dividing**; the reversed pair
    converts by **multiplying**. Future rates are never used (the
    fixture's guard: EUR→USD 4.0 effective 2026-06-01 must not leak
    into a Q1 flow). An unresolvable flow stays in the counters and
    the currency subtotals, is omitted from the base totals and
    flips `complete` to `false`.
  - **Totals view**: without `base_currency` the totals are the
    **unconverted** sums — exactly the annual report's view (the
    reconciliation contract); with one, the converted totals. The
    `currency_subtotals` are **always unconverted** (one per
    currency present, ordered by handle): the view that stays
    complete even when the base totals do not.
  - **Position report**: the per-account replay `date IS NULL OR
    date <= as_of` — the undated sentinel rows ride along because
    `v_SALDI_CONTO` and the accounts page sum every row (keeping
    them reconcilable); **closed accounts included** (their ledger
    keeps accruing until the close date; the row carries `closed`).
    The securities side of the position axis reuses the portfolio
    core (`PortfolioHistoryQuery`) — no second valuation engine.
  - **Precise arithmetic**: the fold runs on `amount_minor` (i64
    ×10000 minor units — the crate-wide `Amount` convention); each
    conversion is a single f64 step at the dated rate; Money's sign
    convention everywhere (`income` ≥ 0, `expenses` ≤ 0, `net` the
    raw sum).
  - **Synthetic fixture**: `tests/fixtures/money_reports.sqlite`,
    generated by `scripts/make_reports_db.py` (regenerable; every
    expected total derived in its comments): a monthly fold that
    reconciles with the annual report, dated FX (a superseded rate,
    the future guard, the fixed pre-euro ITL rate), a closed
    account with the never-imported `amtOpen`, a transfer pair, an
    undated sentinel, a security transaction with a commission and
    a TEST currency with **no rate at all** (the completeness
    flag). Consumers: 7 unit tests (`reports.rs`), 5 integration
    tests (`tests/reports.rs`: migrate+reconcile, monthly↔annual,
    base conversion+subtotals, the include flags, the position
    replay), 2 api endpoint tests, the tauri parity loop, the e2e
    («Folds the ledger into the flow report and converts to a base
    currency») and 4 smoke probes.
  - **UI**: `/reports` gains the **flow section** (from/to dates,
    the grouping select with it/en labels, the totals row, the
    undated/transfer exclusion counters, the incomplete warning and
    the subtotals block) and the **position section** (the as-of
    date, the per-account balances with kind and the closed badge —
    reusing `accounts.status.closed` — and the base column when a
    base is set), driven by a **shared base-currency selector**;
    the annual/balances/portfolio sections stay verbatim and the
    `portfolioValue`/`latestReport` exports are untouched (#20/#16
    keep consuming them).
- **Consequences**: cargo workspace 255 → **269** (14 new tests),
  vitest 371 → **376** (the reports spec 6 → 11), e2e 64 → **65**,
  smoke 113 → **117**, desktop commands 99 → **101**; schema
  version stays **14** (no migration — both reports read tables the
  earlier tasks populated). #20–#26 and Home #16 consume the two
  contracts; the monthly↔annual reconciliation is **proven** by the
  integration test under matching filters; REST ≡ IPC by construction
  plus the parity loop. The legacy differences are documented, not
  hidden: `amtOpen` (never imported) and the single undated row
  (counter only) — both pinned by the fixture. The fold's Rust-side
  decisions (transfer disjunction, undated counting, per-flow FX)
  are the reason the report is not a SQL view: a future SQL rewrite
  must reproduce all three.

## ADR-038 — Report catalog: one grouped menu, one active view, named favorites that roll their presets forward (issue #18)

- **Status**: accepted (2026-12-30, issue #18, wave 3 — the EPIC
  Reports #27 presentation keystone)
- **Context**: #19 shipped the two report contracts behind a single
  `/reports` page that rendered **every** section at once (annual +
  flow + position + balances). The acceptance requires a catalog:
  the views grouped under «Spese personali / Disponibilità /
  Rendiconti mensili / Preferiti» with concise descriptions and
  **direct links** (Home #13/#16 open a specific report), per-report
  controls (as-of or inclusive range, last 12 months, custom dates,
  accounts, categories/payees), the reporting currency and the
  active filters shown, **named favorite reports** saved/reopened/
  removed across restarts with relative dates rolling forward,
  missing accounts handled on a ledger switch, chart/table switching
  and keyboard navigation where applicable, return to the same
  selection, and **no empty menu sections**. Frontend-only: no new
  endpoints, no migration, no desktop commands.
- **Decision**:
  - **A pure registry module + one active view**: `core/
    report-catalog.ts` holds the `CATALOG` (five entries mapped onto
    the **three existing views** — annual / activity / position —
    each with its group, preset and grouping axis), the
    `GROUP_HEADINGS`, the favorite snapshot type and every pure
    resolver (`entryOf`, `resolveViewState`, `resolvePresetWindow`,
    `favoriteViewState`, `monthChartPoints`, `buildCatalogGroups`,
    the validators). `ReportsComponent` renders the menu and a
    `@switch (activeView())` pane — **one view at a time**; empty
    groups are dropped by `buildCatalogGroups` (the acceptance's
    «do not expose empty menu sections»). The module is pure and
    unit-tested directly (31 tests) — the page only wires it.
  - **Deep links win at construction**: `?report=<id>` (the schedule
    page's `route.snapshot.queryParamMap` pattern) becomes the
    selection when `isKnownId`; the selection itself persists
    through `persistedSignal('reports.lastEntry')` — «return to the
    same selection» across restarts; an unknown id falls back to the
    default `annual` entry (never a blank page). Home #13/#16 link
    `?report=spending-category` & co. and land on the right view.
  - **Favorites are control snapshots, and the preset is saved —
    never the resolved dates**: `FavoriteReport {id, name, entryId,
    preset?, from?, to?, groupBy?, account?, category?, payee?,
    asOf?, baseCurrency?}` persisted through the ADR-017 port with
    `validate: isFavoriteList` (a stale shape is harmless). On
    reopen a **relative** preset re-resolves over today via
    `resolvePresetWindow` → `periodRange('1y' | 'ytd')` (the
    roll-forward acceptance; period.ts's tested day-clamping
    included), while `custom` keeps the saved absolute dates. A
    manual date edit flips the preset to `custom` (the window is
    now the user's own). Duplicate names are rejected
    case-insensitively (the #37 currency pattern — the error names
    the existing one), removal goes through D11, and removing the
    **active** favorite falls back to the default entry.
  - **Missing filters on a ledger switch**: entity filters reach the
    request only when their row exists in the loaded lists
    (`buildActivityParams`), the chip renders `#id` with the dashed
    `chip--missing` style, and one banner explains the ignored
    filter («un filtro non esiste più nel database»). Per-chip
    clear + «Azzera filtri». The base-currency bar is the one
    page-level control: it re-runs the **active** view's report.
  - **Chart/table switching comes from `xm-line-chart`** (the
    component owns the toggle and the keyboard crosshair — the
    acceptance's keyboard clause needs no new machinery), and the
    chart is **month-axis only**: a category/payee axis would be a
    bar chart in disguise. Money's sign convention holds inside the
    chart (expenses stay negative, plotted as returned).
  - **i18n**: ~36 new keys × 2 dictionaries (group headings, entry
    titles/descriptions, presets, filters, favorites); the six
    per-section heading keys (`reports.annual.title` & co.) are
    **deleted** — the typed union proves no template still
    references them. The `{name}` interpolation convention
    (`reports.favorites.removeMessage`/`entryHint`) applies.
- **Consequences**: vitest 376 → **418** (32 files: +31 catalog
  module tests, the reports spec 11 → 22 — every previous view test
  re-homed onto its deep-linked entry plus the new menu/favorites/
  chips/chart tests), e2e 65 → **67** (+2: the favorites
  save/reopen/remove-across-restart flow and the deep link; the two
  existing reports tests re-pointed at the catalog entries), smoke
  **117** and cargo workspace **269** unchanged (frontend-only),
  desktop commands **101**, schema version **14** (no migration).
  Initial bundle 729.33 → **731.72 kB** (warn-only against the 600 kB
  line — the ~36×2 new i18n keys; the 1 MB error budget holds, the
  reports chunk stays lazy); `reports.component.scss` 6.38 kB
  against the 4 kB warn / 8 kB error budget (warning-only, accepted
  — the gallery/portfolio precedent). #20–#26 add catalog entries
  (registry rows + view mapping), never page structure; #13/#16
  consume the deep links.

## ADR-039 — Net worth: one merge of two valuation worlds per account, a month-end grid that never backfills (issue #20)

- **Status**: accepted (2026-12-30, issue #20, wave 3 — EPIC
  Reports #27)
- **Context**: #20's acceptance requires two reports under the same
  «Disponibilità» group: **«Patrimonio netto»** — a snapshot at any
  supported date (default today) displaying assets, liabilities and
  net worth in a bar chart **and** table, with a link to the
  contributing account balances — and **«Patrimonio netto nel
  tempo»**: one vertical bar per month over a selectable multi-year
  range, labelling period and base currency, exposing exact dates and
  values on focus/hover and **opening the snapshot for a selected
  bar**. Month-end balances are capped at the selected end date;
  historical positions, cash and debt are included **once**; missing
  prices or rates are flagged; past dates are **never backfilled**
  from current balances. The acceptance matrix: partial months,
  negative values, closed accounts, internal transfers, historical
  price changes; the last bar, the snapshot and Home match for the
  same scope (the batch plan's coupling 4 — #20 implements the
  valuation first, Home #16 reuses it).
- **Decision**:
  - **One merge, two legs, per account**: the cash leg is #19's
    `BALANCES_SELECT` ledger replay **verbatim** (the same SQL
    constant — the undated-sentinel rule and the ordering come along
    for free; a valuation at a date, not a flow; Money's sign
    convention holds: a negative cash balance — a credit card's — is
    a liability). The securities leg is the T02
    `OwnedAccess::holdings` valuation at the same date, folded per
    account (`securities_legs`); `split_legs` divides each account's
    two legs into assets/liabilities. **No second valuation engine**:
    the securities side of the position axis already reused the
    portfolio core (#19) and Home #16 reuses the same contract.
  - **The account-less bucket is never dropped**: positions without
    an account form their own row (`account_id: None`, ordered last),
    so "include historical positions, cash and debt once" holds even
    for ledger rows whose account vanished; `account_name: null`
    renders as «Senza conto» on the page (the named-bucket labels —
    the backend never invents names).
  - **Missing flags travel with the value**: a position without a
    valid quote contributes **zero** and raises `price_missing`
    (never silently zero — the T10 family); the raw `value` stands in
    for `converted_value` when the FX rate does not resolve, and
    `fx_missing` travels. Both surface as warning badges on the row
    and feed the report-level `complete` flag (trivially true
    without a base currency).
  - **Base totals exclude unconvertible rows**: with `base_currency`
    set, each row's legs convert at the same dated rate as its
    `value_base` (the as-of date — a valuation, not a flow); a row
    that cannot convert (no currency, or no rate) keeps its legs
    **out** of the base totals rather than mixing currencies
    silently (`accumulate_totals`), and `complete` goes false.
    Without a base currency the raw legs sum (the annual report's
    unconverted convention — the headline figures plot with a null
    currency).
  - **The history is a month-end grid that replays its own date**:
    `net_worth_history` walks `month_index` from `from` (omitted →
    the ledger's coverage start: the earliest dated transaction, else
    the month of `to` — an empty ledger is one honest bar) to `to`;
    each month end is **capped at `to`** (the partial month IS the
    capped last bar — ISO dates compare lexicographically) and every
    point calls `net_worth_at` at its own date: **no backfill**, and
    a moved price history moves the bars (pinned by
    `net_worth_history_tracks_price_changes`). The "last bar,
    snapshot and Home match for the same scope" clause holds **by
    construction** — a history point IS the snapshot at its capped
    date. Calendar arithmetic (`days_in_month`/`month_end`/
    `month_index`) is a pure copy inside the fold (the no-crate-
    calendar rule — `xmoney-core`'s `days_in_month` is private).
  - **The 240-point clamp**: `MAX_NW_POINTS = 240` (20 years — the
    portfolio grid's `MAX_POINTS` precedent) pulls the start forward
    on a longer request; the echo says the **resolved** month, never
    the request (`from_echo`).
  - **Query validation is core-side**: `ReportNetWorthQuery::new`
    requires `as_of` (empty/missing → 400 — the Task 010
    empty-string trap family); `ReportNetWorthHistoryQuery::new`
    requires `to` and rejects `from > to` (400). Both handlers are
    Query-param routes with an empty body (the `quote_fx`
    precedent): `GET /owned/reports/net-worth` + `GET
    /owned/reports/net-worth/history`, utoipa's `__path_*` pattern.
  - **The frontend consumes the same contracts**: two catalog
    entries (`net-worth`/`net-worth-history` — #18's registry, the
    `ReportView` union extended with `'networth' | 'nwhistory'`);
    the snapshot view reuses #19's as-of control pattern, the history
    view reuses the page's period inputs (an empty `to` falls back to
    today, an empty `from` omits the param — the backend resolves the
    coverage start). The new **`xm-bar-chart`** UI-kit component
    (single currency series; a y-domain that always contains zero so
    the baseline never hides the polarity; 4 px rounded data ends, 2
    px surface gaps; per-mark hover **and** keyboard tooltip; the
    table-view twin; the honest empty note) plots both charts. The
    snapshot's headline chart is **categorical** — three bars (assets,
    liabilities, net worth) carrying the same figures as the totals
    row — via `BarPoint.label`, which replaces the formatted date in
    the ticks, tooltip, bar titles and table view (`date` stays the
    track key and the `select` payload). The history chart's `select`
    output is the acceptance's deep link: `openSnapshotAt(date)` sets
    the snapshot's as-of **then** selects the `net-worth` entry (the
    order matters — `select`'s keep-values carry the new as-of into
    the request), and the selection persists through `lastEntry` like
    any menu pick. The snapshot's controls row carries the «Vedi i
    saldi dei conti» link to the position report of the same date
    (#19's view — the contributing account balances).
- **Consequences**: cargo workspace 269 → **277** (the fold's six
  unit tests — `net_worth_calendar_and_split_helpers`,
  `net_worth_snapshot_rows_flags_and_bucket`,
  `net_worth_snapshot_base_conversion`,
  `net_worth_history_grid_and_partial_month`,
  `net_worth_history_tracks_price_changes`,
  `net_worth_history_clamps_at_240_points` — plus the two api
  integration tests pinning REST ≡ service by construction and the
  400s), desktop commands 101 → **103**
  (`owned_report_net_worth`, `owned_report_net_worth_history` — the
  same service functions, REST ≡ IPC), vitest 418 → **435** (33
  files: the new bar-chart spec 12, the reports spec +5), e2e 67 →
  **69** (+2 net-worth tests on the real source — shape-based, the
  volume accumulates), smoke 117 → **121** (+4 probes: the snapshot's
  as-of echo and headline figure, the history's window echo and the
  month grid), schema version **14** (no migration — both reports
  read tables the earlier tasks populated), version 0.1.0. Initial
  bundle 731.72 → **734.37 kB** (warn-only against the 600 kB line —
  the ~37×2 new i18n keys; the 1 MB error budget holds, the reports
  chunk stays lazy); `reports.component.scss` 6.38 kB (warn-only,
  accepted — the gallery/portfolio precedent). Home #16 (#17's wave)
  consumes `report_net_worth` for the financial-position card; #21
  (account reports) consumes the same per-account legs.

## ADR-040 — Account reports: one partitioned snapshot, a per-account grid replay, and detail fields that keep missing distinct from zero (issue #21)

- **Status**: accepted (2026-12-30, issue #21, wave 3 — EPIC
  Reports #27)
- **Context**: #21's acceptance requires three more reports under the
  same «Disponibilità» group: **«Saldo conti»** — balances as of the
  selected date, grouped by bank/cash, investment and applicable
  liability or other groups, with signed account rows, group
  subtotals, total assets, debts and net worth, and the investment
  cash/securities legs separate **without duplication**;
  **«Andamento storico del conto»** — one series per selected account
  over time with an equivalent dated table, and a period selection
  that opens the corresponding register; **«Dettagli conto»** — a
  sortable table (account, institution, customer reference, account
  limit, opening balance, current balance) after checking which
  fields survive the import, **distinguishing missing fields from
  zero**, with closed and zero-balance filters. The batch plan's
  coupling: the account reports consume #20's per-account valuation
  legs (the same axis #16's Home card reuses).
- **Decision**:
  - **Saldo conti is ONE snapshot, partitioned** —
    `account_balances` calls `net_worth_at` once and partitions its
    rows through `AccountBalanceGroup::of` (the single classification
    rule: `Bank`+`Cash` → BankCash, `Investment` → Investment,
    `Credit` → Credit, `Other` **and the account-less bucket** →
    Other) in the fixed `BALANCE_GROUP_ORDER`; empty groups are
    dropped (the catalog's "no empty sections" rule). The rows are
    the snapshot's rows **verbatim**, so the two reports reconcile
    per row and an investment account's cash and securities legs
    stay separate inside its row — never duplicated across groups.
    Group subtotals sum the rows' own-currency figures (a
    mixed-currency group is the best-effort unconverted sum — the
    annual report's convention) plus the converted `value_base` sum,
    which skips the rows that cannot convert (they are flagged and
    the report goes `complete: false` — never mixed silently). The
    report totals (assets/liabilities/net worth) are the snapshot's,
    verbatim. `GET /owned/reports/account-balances` reuses the
    snapshot's query shape: `as_of` required (empty/missing → 400,
    the Task 010 family), `base_currency` optional.
  - **Andamento storico replays the shared grid per account** —
    `GET /owned/reports/account-history` walks the **same**
    `month_grid` as #20 (same coverage-start resolution, same
    month-end cap at `to`, same 240-point clamp) and calls
    `net_worth_at` once per month-end; each point is the account's
    `row.value` — the cash+securities figure (a bank account's
    series **is** its ledger balance; an investment account's
    includes its positions valued at the month-end). The
    account-less bucket carries no series (it is not an account).
    `price_missing` stays a snapshot-level honesty flag: the history
    points carry figures only. The selection is a **single
    comma-separated `accounts` parameter** (`accounts=1,2`):
    serde_urlencoded rejects a repeated key at the field level
    **before** any custom deserializer runs, so the wire format is
    the comma list — request order is the series order, duplicates
    collapse keeping the first occurrence (`ReportAccountHistoryQuery
    ::new`), an empty selection yields every account in the
    snapshot's name order, an unknown id is a 400 (the `require_ref`
    precedent). Each table row deep-links to the register for its
    month (`{account, from: <period>-01, to: <as_of>}`) — the
    transactions page seeds its `?from=`/`?to=` filters from query
    params (the schedule page's deep-link precedent).
  - **Dettagli conto: three nullable columns, source-only** —
    migration `0015_account_details` (schema version **15**) adds
    `customer_ref` (ACCT.mNum, verbatim), `credit_limit_minor` and
    `opening_balance_minor` (ACCT.amtLimit/amtOpen, ×10000 minor
    units — the `*_minor` suffix lives on the SQL column only; the
    core model exposes `Option<Amount>`). The acceptance's
    "check which fields survive import" verdict, from the real
    export: mNum fills **4/67** rows, amtLimit **none**, amtOpen
    **all (zero)** — so missing ≠ zero travels end to end (`null`
    renders «—», zero renders `0,00`). ETL policy: all three
    re-sync wholesale (the family policy); user-created rows
    (`source_id IS NULL`) never conflict. The account dialog does
    **not** edit them (absent from `AccountInput` and the update's
    column list — an edit round trip keeps the imported values; the
    0004 icon columns are user-only, these are source-only — the
    two exceptions run in opposite directions). **No new endpoint**:
    the extended `GET /owned/accounts` feeds the table and the sort
    is an exported pure function (`sortAccounts`: nulls last in
    **both** directions, case-insensitive strings, id tie-breaker)
    over the typed `DETAIL_COLUMNS` — the `aria-sort` header
    contract, the closed/zero filters as ephemeral plain signals
    (the #31 family) and the «—»/zero distinction are all
    client-side over the whole loaded list (no index needed).
  - **The frontend consumes the same contracts**: three catalog
    entries in the `availability` group (#18's registry; the
    `ReportView` union extended with
    `'acctbalances' | 'acchistory' | 'accdetails'`). Group labels
    route through the typed const `BALANCE_GROUP_LABELS` (the
    TS2345 concatenation trap), the incomplete notes reuse #19/#20's
    keys. **Dataviz deviation, deliberate**: the history chart's
    per-account hues **cycle** `CHART_COLOR_CYCLE` by index instead
    of the fixed-order-never-cycled rule — with N selectable
    accounts the palette would run out, and identity never rests on
    hue alone (the legend, the direct end-labels and the dated
    table twin all name the account).
- **Consequences**: cargo workspace 277 → **283** (four fold unit
  tests — `account_balances_groups_and_subtotals`,
  `account_balances_base_currency_subtotals`,
  `account_history_series_grid_and_selection`,
  `account_history_validation` — plus the two api integration tests
  pinning REST ≡ service), desktop commands 103 → **105**
  (`owned_report_account_balances`, `owned_report_account_history` —
  the same service functions, REST ≡ IPC; the desktop's
  `accounts` arg is a plain `Option<Vec<i64>>`, Tauri deserialises
  the frontend's number array), vitest 435 → **447** (33 files:
  the reports spec 22 → 38, the `sortAccounts` pure suite included),
  e2e 69 → **72** (+3 shape-based tests on the real source — the
  volume accumulates), smoke 121 → **128** (+7 probes: the
  balances' as-of echo, group keys and net worth; the history's
  window echo and month grid; the owned accounts' `customer_ref`),
  schema version 14 → **15** at the five probe sites, version
  0.1.0. Initial bundle 734.37 → **738.22 kB** (warn-only against
  the 600 kB line — the ~30×2 new i18n keys; the 1 MB error budget
  holds); `reports.component.scss` 6.38 → **7.62 kB** compiled
  (warn-only against the 4 kB line, and close to the 8 kB **error**
  line — further scss must move to `styles.scss`). Home #16 (#17's
  wave) keeps consuming `report_net_worth`; the account reports and
  the net-worth snapshot reconcile per row by construction.

## ADR-041 — Monthly statement: a pure archive over ONE open-range fold, client-side month navigation and guarded percentages (issue #24)

- **Status**: accepted (2026-12-30, issue #24, wave 3 — EPIC
  Reports #27)
- **Context**: #24 («Rendiconti mensili», T07) requires a reverse-
  chronological archive across years with the current month marked
  «in corso»; opening a month directly or navigating previous/next
  **without losing the account scope**; «Redditi e spese» with
  adjacent columns for the previous and the selected calendar month
  (Reddito totale, Spese totali, Risparmi potenziali = income minus
  expenses) with absolute and meaningful percentage changes; T02
  actuals; partial periods and comparison dates clearly marked;
  unavailable history distinguished from zero activity; no misleading
  percentages for zero or negative baselines; summary amounts linked
  to T09; the comparison section (T08) included; recompute after
  ledger changes. The acceptance matrix: January vs December, leap
  February, a partial month, negative savings, the first available
  month — on Web and installed Windows (Tauri), Italian and English,
  both themes, synthetic data only.
- **Decision**:
  - **Frontend-only, ONE open-range request**: the catalog's
    `monthly` entry keeps its id (the #18 deep-link contract) but
    switches to a dedicated `statement` view (`ReportView` extended
    with `'statement'`; the entry's `groupBy` is dropped — the view
    forces the month axis). No new endpoint, no migration: the
    archive is built from a single
    `ownedReportActivity({ groupBy: 'month', …validated filters })`
    over the ledger's whole coverage ("T02 actuals" — ADR-037's
    fold). **The pure `core/statement.ts` module owns every piece
    of maths** (month indices so the year boundary never parses
    strings, leap/century-aware month ends through `Date.UTC`, the
    window cap, gap filling, the reverse-chronological order, the
    percentage guard, the comparison deltas) — pinned by 22 unit
    tests over a deterministic `currentMonth`, so the acceptance
    matrix (January vs December, leap February, partial month,
    negative savings, first available month) is verified without a
    browser.
  - **Archive semantics**: oldest = the oldest dated row, newest =
    `max(last dated row, current month)` — the future-dated giroconto
    rows (2027/2028 in the real export) are part of the ledger; the
    current month is ALWAYS an archive boundary (zero activity
    included, flagged); months between the boundaries the fold
    produced no row for are filled as zero activity (the «Nessun
    movimento» badge — the acceptance's "distinguish unavailable
    history and zero activity"); undated fold rows are the fold's
    counter, never a month; an empty ledger yields an empty archive
    and the empty state. `partial` (the window stops at today) and
    `zeroActivity` never collide.
  - **Navigation is client-side**: prev/next/open move the
    `statementMonth` signal within the archive's bounds (a membership
    check clamps a stale selection); NO re-request fires — the
    account scope survives by construction (the acceptance's
    clause). The statement's account select reuses the shared
    `accountFilter` signal and re-runs the fold (the chip and the
    scope are shared with the flow report); `clearChip`/
    `clearFilters` dispatch through `refreshActive()` so the active
    view owns its reload (the annual view's no-op is a deliberate,
    documented change).
  - **Sign convention**: the fold keeps Money's signs (income ≥ 0,
    expenses ≤ 0, net the raw sum — ADR-020's parity with
    `v_RENDCONTO_ANNUALE`); the view and the comparison read
    **expenses as a positive magnitude** (`−expenses`, «speso X»)
    and savings = the fold's raw net (income − expenses). The flip
    lives in `statement.ts` only, documented there.
  - **Percentage guard**: `pctChange(current, baseline)` is `null`
    for a non-positive baseline (the "misleading percentages"
    clause — a percentage of zero or a negative is undefined); the
    absolute change stays meaningful whenever a previous month
    exists. `prev = null` (the archive's oldest month) renders
    «Storia non disponibile» with both deltas null — unavailable
    history is distinct from a zero-activity month (whose previous
    month EXISTS, with zeros).
  - **The comparison section (T08 lives inside #24)**: three metric
    rows (Reddito totale / Spese totali / Risparmi potenziali) ×
    adjacent columns — the previous month (with its comparison
    window printed in the column header), the selected month (same),
    the absolute change and the % change (`xm-delta`, unit percent,
    its own tone/arrow). #25 extends the same section.
  - **The register deep link (T09 provisional)**: the month head
    links to `/transactions` with
    `{ from: <period>-01, to: window.to, account? }` — the
    transactions page seeds its filters from query params (the
    #21 account-history precedent); #26's «Elenco operazioni»
    panel will consume the same query.
  - **Localization**: `monthLabel` is the page's ONE `Intl` date
    usage (it-IT / en-GB by the language signal — the xm-delta
    LOCALES precedent; `Date.UTC` pins it timezone-free), justified
    by the acceptance's readable-month requirement; every other
    figure stays ISO (house style). 15×2 new `reports.statement.*`
    keys (both dictionaries; the typed union enforces it) and the
    monthly entry's description rewritten.
- **Consequences**: vitest 447 → **472** (34 files: the new
  `statement.spec.ts` 22 tests + the reports spec 38 → 41; four
  flow-report tests and the chart test repoint from `monthly` to
  `spending-category` — the only activity entry); e2e 72 → **73**
  (+1 shape-based test, real source and fixture alike — the archive
  spans the coverage start in both; two existing e2e tests repointed
  off the monthly entry); cargo workspace 283, desktop 6, commands
  105, schema version 15 and smoke 128 all **unchanged**
  (frontend-only; the desktop reuses `owned_report_activity` —
  Tauri verified by the shared bundle). Initial bundle 738.22 →
  **739.89 kB** (warn-only against the 600 kB line — the 15×2 new
  i18n keys; the 1 MB error budget holds, the reports chunk stays
  lazy); `reports.component.scss` 7.62 → **7.93 kB** compiled
  (warn-only against the 4 kB line and ~70 bytes below the 8 kB
  **error** line — the next scss addition MUST move to
  `styles.scss`). Synthetic data only per the acceptance (the unit
  and component fixtures; the e2e stack keeps the real-source
  baseline with shape assertions, the #21 pattern).

## ADR-042 — Spending comparison: two windowed category folds, a stable union colour map, the Altre budget and deterministic observations (issue #25)

- **Status**: accepted (2026-12-30, issue #25, wave 3 — EPIC
  Reports #27)
- **Context**: #25 («Spese mensili a confronto», T08) extends the
  #24 statement: **two side-by-side pie charts** for the previous
  and selected months (stacking on narrow screens) with category
  colours **stable between months**; legends with amounts and
  shares; an **accessible comparison table** as the pies' twin;
  small categories grouped under **«Altre» with inspectable
  membership**; refunds/negative-net categories shown separately
  (a pie cannot represent them); the breakdown **reconciled** with
  the expense totals; **localized, deterministic observations**
  about income, savings, spending categories and subcategories
  (absolute changes and percentages where valid, no division by
  zero, new/discontinued spending identified); selecting a slice,
  legend item or linked observation **opens T09 for the exact
  month and category set**; changed rankings, an empty month and
  different category sets tested; synthetic data only.
- **Decision**:
  - **Frontend-only, three requests per month**: #24's open-range
    month fold stays the archive's single source; the breakdown
    adds TWO window-scoped `ownedReportActivity` calls
    (`groupBy: 'category'`, the month's own window from
    `statementWindow`) — the selected month's fold and, only when
    `previousStatement() !== null`, the previous month's. The
    unavailable-history case keeps the forkJoin's shape with an
    `of(null)` placeholder (the archive's oldest month fires ONE
    request). No new endpoint, no migration, no schema bump.
  - **The refresh is IMPERATIVE, not an effect** (ADR-017's
    component-`effect()` browser trap): `refreshBreakdown()` is
    called from the month fold's `next` callback (after
    `statement.set`) and from `openStatementMonth` (after
    `statementMonth.set`); the account filter flows through
    `applyStatement` → the same callback. A bare `effect()` in a
    lazy-route component never flushed under zoneless change
    detection in the browser.
  - **The pure `core/statement-breakdown.ts` module owns every
    piece of maths** (22 unit tests): the fold reads (expenses
    rows → slices with magnitude and share; the `expenses === 0 ∧
    net > 0` **refund bucket**; the reconciliation anchor is
    `|expenses|` — slices sum to it exactly under the fold
    convention); **`groupAltre`** budgets `OTHER_SHARE_CAP`
    (10%) of the month's total, walks the ascending tail and
    promotes the taken set back when it holds fewer than two
    members (a lone «Altre» carries no information) — the
    returned order is magnitude-descending for display while the
    membership list keeps the fold's names; **`buildStableColorMap`**
    unions BOTH months' slices and others, sorts the names
    ascending (case-insensitive; a null category id sorts last),
    and cycles the four-hue palette by index — a category keeps
    its hue between the two pies even when the other month's
    membership differs; **`buildCategoryComparison`** is the
    accessible twin (union of kept and Altre members individually,
    current magnitude descending → previous descending → name
    ascending → id ascending; `prev = null` renders the honest
    «Storia non disponibile»); **`buildObservations`** is
    deterministic: no-history (the oldest month), the income and
    savings metric notes (`pctChange`'s guard keeps percentages
    out of zero/negative baselines — the absolute change always
    shows), an empty month's «no spending» note, then changed
    (|Δ| descending, name tie-break), new and discontinued
    categories — the tie-break and the order are pinned by tests.
  - **The pie chart is a UI-kit component** (`ui/pie-chart`):
    SVG arcs from the slice inputs (two half-arcs for a full
    circle), a legend of buttons carrying amount and share (the
    identity never rests on the hue alone — the #21 deviation),
    hover/tooltip, and the «Altre» slice's **inspectable
    membership** (`aria-expanded` toggle listing its members with
    values). `select` emits the slice; the page's `openSlice`
    decodes the id (`<period>:<categoryId|null>` / `<period>:other`)
    and opens the detail dialog for the exact month and category
    set («Altre» selects its whole membership).
  - **The detail dialog seeds T09** (`statement-detail-dialog`):
    scope-titled («Dettaglio: <scope>»), the month's window
    printed, one `ownedTransactions` fold per selected category
    (the month window, the account filter when set, a 500-row
    cap with a truncation note), rows date-descending with nulls
    last, a **full-result subtotal independent of paging** and the
    sign/currency note so it reconciles with the clicked measure.
    #26 generalises it (sorting, paging, splits, focus/scroll
    restoration). Comparison rows and category observations open
    the same dialog (keyboard-operable rows: `tabindex="0"`,
    click/Enter).
  - **Localization**: `Intl` percentages/amounts stay behind the
    existing `fmtAmount`/`fmtPctText` helpers (the xm-amount
    idiom — the apostrophe regrouping, the RangeError fallback
    for non-ISO currency codes); ~18×2 new `reports.breakdown.*`/
    `reports.detail.*` keys in both dictionaries (the typed union
    enforces it). New styles live in the **global `styles.scss`**
    (the component scss is frozen at 7.93 kB compiled — ~70 B
    below its 8 kB error line): the pies grid stacks below
    719.98 px (the acceptance's narrow-screen clause, pinned by
    an e2e bounding-box probe).
- **Consequences**: vitest 472 → **519** (37 files: the new
  `statement-breakdown.spec.ts` 22 tests — Altre budget maths,
  promotion guards, the colour map's union order, the comparison
  sort, the observation order and ties — plus `pie-chart.
  component.spec.ts` 11 and `statement-detail-dialog.
  component.spec.ts` 9; the reports spec 41 → 46 — five #25 tests
  over a synthetic two-month fixture, and every existing
  `render('monthly')` site drains the breakdown pair the wiring
  leaves pending); e2e 73 → **74** (+1 shape-based test — both
  sources start at 2001-01 with data in its first months, so the
  oldest-month no-history branch and the second month's two-pie
  branch are reachable in fixture AND real mode); cargo workspace
  283, desktop 6, commands 105, schema version 15 and smoke 128
  all **unchanged** (frontend-only; the desktop reuses
  `owned_report_activity` and `owned_transactions` — Tauri
  verified by the shared bundle). Initial bundle 739.89 →
  **749.50 kB** (warn-only against the 600 kB line — the new i18n
  keys and the pie/dialog code; the 1 MB error budget holds, the
  reports chunk stays lazy); `reports.component.scss` stays
  **7.93 kB** (the freeze held — the new rules went to
  `styles.scss`). Synthetic data only per the acceptance (the
  unit/component fixtures; the e2e keeps the real-source baseline
  with shape assertions, the #21 pattern).

## ADR-043 — Elenco operazioni: the statement-detail dialog generalised into T09's reusable detail view (issue #26)

- **Status**: accepted (2026-12-30, issue #26, wave 3 — EPIC
  Reports #27)
- **Context**: #26 («Elenco operazioni», T09) makes the #25 seed
  dialog reusable: from a monthly expense total or a specific
  category in either comparison chart a user must see how the
  amount was calculated — reference number, date, account, payee,
  category and signed amount; **sorting, paging and opening the
  original register entry**; all filters preserved (the correct
  comparison month, subcategories and «Altre» membership); splits
  identified as contributing portions separate from the whole
  entry; a **full-result subtotal independent of paging** with the
  sign/currency explanation so it reconciles with the clicked
  measure; closing restores the report, scroll position and
  keyboard focus; both months, duplicate payee names, splits and a
  multi-page result tested; Web + installed Windows, it/en, light/
  dark; synthetic data only.
- **Decision**:
  - **Frontend-only** (the #18/#31 precedent): no new endpoint, no
    migration, no schema bump — the dialog composes the existing
    `ownedTransactions` (filters + pagination), `transactionSplits`
    and the register deep link. Desktop commands stay **105**,
    schema version **15**, cargo workspace **283** (the Tauri host
    reuses the same services; verified by the shared bundle).
  - **The month total is the new consumer**: each pie figure
    carries a total button (`pie-total-prev`/`pie-total-curr`)
    opening `openMonthTotal(period)` over the **whole category
    set** — `[...month.slices, ...month.others]` (kept slices +
    «Altre» members + the null bucket), titled
    «<mese> · Totale spese». The slice/observation/row consumers
    of #25 keep working unchanged; the oldest month has no
    previous figure, so its total button simply does not render
    (pinned by an e2e count-0 probe).
  - **Sorting is pure and exported** (`detailSortToggle`,
    `sortDetailRows` — 5 unit tests, no TestBed): six sortable
    keys (ref/date/account/payee/category/amount); a same-key
    click flips direction, a new key takes its natural first
    direction (numeric/date descending, name ascending); nulls
    sort **last in both directions** (the date column's null
    sentinel early-returns; name columns compare case-insensitively
    then apply the direction); every column tie-breaks by row id
    descending. The header's `aria-sort` is the accessible twin
    (the transactions register's pattern).
  - **Paging is client-side** over the merged rows
    (`DETAIL_PAGE_SIZE = 25`, the pager reusing the register's
    footer idiom: page N of M, prev/next disabled at the ends);
    the cap is `DETAIL_ROW_LIMIT = 500` per category with the
    truncation note when a page reports more. The **subtotal
    covers ALL merged rows — page-independent** (the acceptance's
    reconcile clause), rendered with the single-currency it-IT
    formatting when the rows share one `currency_iso` and the
    plain-decimal fallback otherwise; the sign note (the ledger's
    convention) and the currency note sit under it.
  - **Splits identify portions separately**: a split marker on a
    row with splits (`call_split`, `aria-expanded`, the
    `{count}` label) expands the row's contributing portions in a
    colspan sub-row (category or «nessuna categoria», memo,
    amount) — the whole entry's amount stays visible beside it.
    The per-page splits load through a `forkJoin` over the
    **current page's rows only** (never the 500-row merge), with
    an honest-empty map on error; sort/page changes reset the
    expansion and reload the splits.
  - **Opening the register entry** closes the dialog and navigates
    to `/transactions` with `{account, from: row.date, to:
    row.date}` (an undated row falls back to the month window) —
    the #24 deep-link precedent, now the real T09 consumer.
  - **Close restores the report**: `openDetail` captures
    `document.activeElement` and `window.scrollY` before opening
    and restores both in `afterClosed` (focus only while the
    trigger is still connected); pinned by a vitest test.
  - **`forkJoin([])` emits ASYNCHRONOUSLY in this rxjs** (the
    design assumption was disproven by a probe): the zero-category
    scope is guarded in the constructor (rows/truncated/loading set
    synchronously) so the honest empty state renders without a
    tick — the alternative (`vi.waitFor` in the spec) would have
    hidden a browser-visible loading flash.
- **Consequences**: dialog spec 9 → **20** (15 component tests —
  title/window, the ref column, the account param, the null
  bucket, the merge+sort contract, duplicate payees, truncation,
  empty state, API error, close, sorting, paging with the
  unchanged subtotal, splits expand/collapse, the register deep
  link, the undated fallback — plus 5 pure-helper tests); reports
  spec 46 → **50** (the month-total consumer, the previous-month
  window, the empty-month honesty and the focus restoration);
  vitest 519 → **534** (37 files). e2e stays **74**: the #25 test
  is extended (the oldest month's missing prev-total button, the
  month-total dialog open, the date-header sort flip, the close
  restore) rather than adding a test. Smoke **128**, commands
  **105**, schema **15**, version 0.1.0 unchanged. Initial bundle
  749.50 → **750.31 kB** (warn-only against the 600 kB line — the
  7×2 new i18n keys and the dialog code; the 1 MB error budget
  holds, the reports chunk stays lazy); the dialog's inline styles
  stay under the 4 kB component-style warn budget; the one new
  global rule (`styles.scss .statement-pie-total`) honours the
  `reports.component.scss` freeze at 7.93 kB. Synthetic data only
  per the acceptance (the unit/component fixtures; the e2e keeps
  the real-source baseline with shape assertions, the #21
  pattern).

## ADR-044 — Personal spending: five catalogue entries over ONE fold module, a client-side direction filter and an axis-generalised detail dialog (issue #22)

- **Status**: accepted (2026-12-30, issue #22, wave 3 — EPIC
  Reports #27)
- **Context**: #22 («Personal spending by category, payee and
  account», T05) provides five entry points under «Spese
  personali» with shared filters and the #19/T02 calculations:
  **Destinazioni di spesa** (a category overview with amount and
  share, linked from the home dashboard #13), **Suddivisione
  spese** (period totals compared by payee), **Spese suddivise per
  categoria** and **Spese suddivise per beneficiario** (grouped
  transaction lists with subtotals, category hierarchy and payee
  filters, payments to and receipts from a counterparty with clear
  direction), and **Operazioni conto** (activity for one or more
  accounts with date, category, payee and direction filters;
  transfers in register views identified separately from spending).
  Uncategorised entries, missing payees, refunds and splits must be
  visible; each overview opens its exact contributing detail via
  T09 (#26); percentages have a defined denominator and an empty
  state for no spending; Web + installed Windows, it/en, light/dark;
  synthetic data only.
- **Decision**:
  - **Frontend-only** (the #18/#24–#26 precedent): no new
    endpoint, no migration, no schema bump, no desktop command —
    the two overview entries reuse `ownedReportActivity` (#19's
    fold, `group_by=category|payee`) and the three list entries
    compose `ownedTransactions` (#26's fold contract) +
    `transactionSplits`. Desktop commands stay **105**, schema
    version **15**, cargo workspace **283**.
  - **The catalogue grows from one spending entry to five**:
    `spending-category` («Destinazioni di spesa», view `activity`,
    `groupBy: category`) and `spending-payee` («Suddivisione
    spese», `groupBy: payee`) replace the old single entry;
    `spend-by-category`/`spend-by-payee` (view `spendlist`,
    grouped) and `account-operations` (view `spendlist`, flat) are
    new. The title keys follow the issue's own naming
    (`reports.catalog.destinations.*`/`breakdown.*`/
    `spendByCategory.*`/`spendByPayee.*`/`accountOperations.*`,
    both dictionaries); the `spending` group id is unchanged, so
    #13's deep link keeps working.
  - **One pure module carries the list maths**
    (`core/spending-list.ts`, unit-tested without TestBed — the
    #26 `sortDetailRows` precedent): `filterByDirection`,
    `sumTotals`, `transferCount`, `buildSpendingGroups` (category
    hierarchy: a child row keeps its parent's group; the null
    bucket is «Senza categoria»/«Senza controparte»),
    `interleaveGroups` (a group heading renders before the FIRST
    row of each contiguous run — heading order follows the
    LEDGER's date-descending order, never tree order) and
    `sharePercent` (null denominator → null → «—»; a zero
    numerator is normalised to **+0** because V8's
    `Intl.NumberFormat` renders `-0` as «-0,0 %»).
  - **The shared controls are one control row**: the preset
    window (from/to, shared with the activity entries), the
    direction select — **client-side only** (a computed over the
    page rows; changing it never refetches) — the category/payee
    filters, and a multi-account checkbox picker (empty selection
    = every account, the hint says so). `applySpendList()` merges
    **one register request per selected account** (selection order
    = series order), then pages the merged list client-side
    (`DETAIL_PAGE_SIZE`, the #26 contract) under the
    `DETAIL_ROW_LIMIT` cap with the truncation note; per-row
    splits load per page (`loadSpendPageSplits`, honest-empty map
    on error). Transfers are identified separately: a row badge
    plus the «di cui N trasferimenti» note; the total footer
    carries the sign and currency notes (the ledger's convention,
    Money's sign).
  - **The share column has a defined denominator**: each activity
    row's share is its magnitude over the report's expense total
    (`shareText`), the total row renders 100 %, and a zero
    denominator renders the em dash (`fmtShare(null)` → «—») —
    the acceptance's «defined denominator + empty state» clause.
  - **The detail dialog is axis-generalised**: `openActivityDetail`
    scopes the #26 dialog with the clicked group's label, the
    shared window, the account and the axis (`category` | `payee`,
    `data.axis ?? 'category'` keeps every pre-#22 consumer); the
    null-bucket filter keys on `category_id` or `payee_id`
    accordingly. Focus/scroll restoration is the #26 clause,
    reused as-is.
  - **Honesty rules**: refunds keep the ledger's sign (the sign
    note explains the convention); uncategorised rows group under
    the null bucket, never a guessed category; the empty state
    («Nessun movimento con questi filtri») replaces the table, and
    the zero-row scope issues NO splits requests (the
    `forkJoin([])`-async guard, the #26 lesson).
- **Consequences**: new pure module spec (**20** tests); reports
  spec 50 → **63** (+13: the grouped list with ledger-order
  headings and subtotals, the flat account-operations view, the
  payee axis with its null bucket, the client-side direction
  filter with zero extra requests, the per-account merge (params
  in selection order), the transfers identification, the honest
  empty state, client-side paging, the share denominator, the
  em-dash, both dialog opens and the splits reveal); the dialog
  spec 20 → **22** (the payee fold and the payee null-bucket
  filter); the catalog spec repinned (13 entries; the five
  spending entries' active-state table; the favourites hint key
  follows the title rename). Vitest 534 → **569** (38 files).
  e2e 74 → **76** (the catalogue listing + the spend-list fold
  with direction, the flat view and the detail dialog). Smoke
  **128**, cargo workspace **283**, desktop **6**, commands
  **105**, schema **15**, version 0.1.0 unchanged. Initial bundle
  750.31 → **754.19 kB** (warn-only against the 600 kB line — the
  new i18n keys and the list code; the 1 MB error budget holds);
  `reports.component.scss` stays **frozen at 7.93 kB** (the new
  rules went to `styles.scss`). Synthetic data only per the
  acceptance (the unit/component fixtures; the e2e keeps the
  real-source baseline with shape assertions, the #21 pattern).

## ADR-045 — Cash flow and budget reports: a pure grid module, the annual-parity guards and the shared variance table (issue #23)

- **Status**: accepted (2026-12-30, issue #23, wave 3 — EPIC
  Reports #27)
- **Context**: #23 («Monthly cash flow, income versus expenses
  and budget reports», T06) completes the «Spese personali»
  group with four entries: **Flusso di cassa mensile** (actual
  inflows, outflows and net flow by month in a chart and table,
  actuals distinguished from the existing scheduled projection,
  inactive months shown and incomplete periods labelled),
  **Incassi e spese** (period income vs expenses with surplus or
  deficit, linked to the contributing entries, reconciled to T02
  and the annual report for matching scope), **Budget personale**
  (the selected budget, limits and available savings goals) and
  **Scostamenti dal budget** (planned, actual and variance by
  line and total — reusing the budget page's variance service
  with its positive-within-budget convention and its plan-only
  behaviour when no bounded period exists). Acceptance: test an
  overrun, a missing budget, zero activity and a year boundary;
  verify all four catalog links open the intended view; Web +
  installed Windows, it/en, light/dark; synthetic data only.
- **Decision**:
  - **Frontend-only** (the #18/#24–#26 precedent): no new
    endpoint, no migration, no schema bump, no desktop command —
    the cash-flow fold reuses `ownedReportActivity`
    (`group_by=month`, the same request the statement uses), the
    projection reuses `ownedProjection` (the schedule's), and
    the budget entries reuse `ownedBudgets` +
    `ownedBudgetVariance`. Desktop commands stay **105**, schema
    version **15**, cargo workspace **283**.
  - **The catalogue grows from five to nine spending entries**
    (17 total): `cash-flow` («Flusso di cassa mensile», view
    `cashflow`, preset `last12m`), `income-expense` («Incassi e
    spese», view `incomeexpense`, preset `last12m`),
    `budget-personal` («Budget personale», view `budget`) and
    `budget-variance` («Scostamenti dal budget», view
    `budgetvariance`). The `ReportView` union grows with the
    four view ids; the spending group id is unchanged.
  - **One pure module carries the grid maths**
    (`core/cash-flow.ts`, unit-tested without TestBed — the
    #22/#26 precedent): `buildCashFlowGrid` gap-fills every
    month between the fold's RESOLVED `from`/`to` (inactive
    months carry `active: false` → the «Nessun movimento»
    badge) and flags `partial` for clipped edges (a `from` not
    on the 1st, a `to` past the month end) and the current month
    (→ the «In corso» badge); `surplusState` classifies the net
    (surplus/deficit/balanced); `findFullYear` accepts ONLY a
    literal `YYYY-01-01`/`YYYY-12-31` window;
    `reconcileAnnual` compares the fold's totals with the
    annual report's at a 0.005 tolerance (the unconverted-sums
    convention); `projectMonthly` folds the projection's items
    by month and EXCLUDES the null-due-date aggregate row.
  - **The cash-flow view** renders the three-series line chart
    (inflows/outflows/net — typed `TranslationKey` labels, the
    chart-1/2/3 colours) over the month grid, the month table
    with the two badges, the fold's undated/transfers/incomplete
    notes, and the **projection panel only when an account
    filter is set** (the panel calls `ownedProjection` with the
    fold's resolved window; a failed projection is a silent
    null and the hint renders). Actuals vs projection is the
    acceptance's distinction clause: the badge «Proiezione»
    marks the panel, the aggregate row never reaches the grid.
  - **The income/expense view** renders the totals table, the
    surplus/deficit/balanced badge and — ONLY when the window
    is a literal full year AND no entity filter is set AND no
    base currency is selected (the annual report is an
    unconverted sum) — the reconciliation note against the
    annual report (matched: the year; mismatched: the three
    deltas). The register deep link carries the fold's resolved
    window; the annual button switches the view.
  - **The budget entries share ONE extracted table component**
    (`xm-budget-variance-table`, lifted verbatim from
    `BudgetComponent` — testids preserved: `budget-items-table`,
    `budget-item-row`, `budget-total-row`, `budget-period-note`;
    the new `interactive` input gates the actions column, true
    on the budget page, false on the reports views).
    `Budget personale` renders the summary (the fallback name
    for the nameless seeded budget, the period chip or the
    plan-only note, the planned/actual/available figures ONLY
    when `variance.months !== null`) over the read-only table
    with the convention note and the «Gestisci budget» link;
    `Scostamenti dal budget` renders a budget selector over the
    same table. **Parity with the budget page**: the variance
    endpoint is ALWAYS called (a period-less budget answers
    `months: null` — the plan-only behaviour is the service's,
    the shared table's period note falls back to
    `budget.noPeriod`), `budgetRows` merges by `line.item_id`
    (the budget page's key), variance stays
    `actual + planned` (positive = within budget).
  - **Honesty rules**: inactive months are gap-filled rows, not
    dropped; the projection hint replaces the panel when no
    account is selected; the reconciliation note hides itself
    rather than comparing mismatched scopes; the empty budget
    state («Nessun budget») replaces the summary; the overrun
    line (a negative variance) renders with the shared table's
    tone rules unchanged.
- **Consequences**: new pure module spec (**19** tests);
  reports spec 63 → **72** (+9: the gap month with its badges
  and chart, the projection hint → account chain → dated-months
  projection, the surplus + reconciled year with its register
  query, the mismatch deltas, the budget summary with the
  figures, the plan-only fallback, the empty budget state, the
  variance-view selection reload); the catalog spec repinned
  (17 entries; the nine spending entries' active-state table).
  Vitest 569 → **597** (39 files). e2e 76 → **80** (the cash
  flow fold + the projection chain, the income/expense totals +
  the annual link, the budget summary + the manage link, the
  variance table; the catalogue listing test renamed five →
  nine). Smoke **128**, cargo workspace **283**, desktop **6**,
  commands **105**, schema **15**, version 0.1.0 unchanged.
  Initial bundle 754.19 → **758.15 kB** (warn-only against the
  600 kB line — the 25×2 new i18n keys and the grid code; the
  1 MB error budget holds); `reports.component.scss` stays
  **frozen at 7.93 kB** (the new rules went to `styles.scss`);
  `budget-variance-table.component.scss` stays under the 4 kB
  line. Synthetic data only per the acceptance (the unit/
  component fixtures; the e2e keeps the real-source baseline
  with shape assertions and the REAL_SOURCE period gating, the
  #21/#22 pattern).

## ADR-046 — Favorite accounts: one persisted root service, the star as a display preference and computed-only staleness (issue #14)

- **Status**: accepted (2026-12-30, issue #14, wave 4 — EPIC
  Home #17)
- **Context**: #14 (**Conti preferiti**, Home T02) adds a
  dashboard card with one row per selected account, its name and
  its formatted balance in the account currency. The selection is
  marked/unmarked from Accounts, persists by stable account ID
  across restarts without touching the imported source, opens the
  account register from its row, links to all accounts and offers
  a clear way to choose when none are selected. The balance uses
  the same definition as Accounts; zero and negative amounts must
  render; the list refreshes after transactions; removed accounts
  and ledger replacement must leave no stale favourites; the
  favorites control the displayed list only, never the overall
  financial totals.
- **Decision**:
  - **Frontend-only**: no endpoint, no migration, no schema bump,
    no desktop command (commands stay **105**, schema **15**).
    The balance is `OwnedAccount.balance` — the API-computed sum
    of the account's owned transactions, the same field the
    Accounts page renders through `xm-amount` with the account's
    `currency_iso` (a null currency degrades to the plain decimal,
    the established behaviour).
  - **One shared root service**
    (`core/favorite-accounts.service.ts`,
    `FavoriteAccountsService`): a single
    `persistedSignal<number[]>('home.favoriteAccounts', [])` with
    a runtime `isNumberArray` validator (a corrupt or wrong-typed
    entry falls back to the empty list) and
    `isFavorite`/`toggle`. Accounts (write) and the dashboard
    (read) inject the same root service — one signal, one storage
    key, stable IDs; the ADR-017 write-back stays anchored to the
    UiPreferencesService injector.
  - **The Accounts row gets a star** icon button (first action,
    `aria-pressed`, filled through the Material Symbols **FILL**
    axis — the global rule pins `FILL 0`, the component
    overrides it on `.is-favorite`) plus the mirrored row-menu
    item («Aggiungi/Rimuovi dai preferiti»). **No confirmation
    dialog and no snackbar**: favouriting is a display preference
    (the `hideClosed` family), not a data mutation — the D11
    scope reading that separates it from the tax toggle (#31, a
    row-level data state action); the filled star is the feedback.
  - **The dashboard card** (`favorite-accounts-card`) renders one
    `routerLink ['/transactions'] [queryParams] { account: id }`
    row per favorite (the Accounts page's own deep link), the
    name and the `xm-amount` balance, plus a «Tutti i conti»
    link; the empty branch is the pick prompt («Scegli i conti» →
    `/accounts`) — the acceptance's clear way to choose.
  - **Staleness is computed, never pruned**: `favoriteAccounts`
    filters the loaded accounts by the persisted IDs, so a removed
    account (or a ledger replacement) simply stops matching — no
    stale row, and the persisted selection recovers if the
    account returns. The financial summary card renders
    independently of the favorites (the acceptance's
    list-not-totals clause).
  - **Refresh after transactions** comes free: the dashboard is a
    lazy route — every navigation remounts the component and
    re-runs its `forkJoin`, so the balances are always the
    ledger's current ones.
- **Consequences**: vitest 597 → **604** (39 files — accounts
  spec 25 → **27**: the star mark/unmark with its storage
  assertions and the restored selection; overview spec 7 →
  **12**: the favorites rows with the register href, the pick
  prompt with the independent totals, the stale-id drop, the
  corrupt-entry fallback, the zero/negative balances). e2e 80 →
  **81** (the mark → dashboard row → register deep link →
  unmark → pick-prompt flow, storage polled through the
  write-back lag). Smoke **128**, cargo workspace **283**,
  desktop **6**, commands **105**, schema **15**, version 0.1.0
  unchanged. Initial bundle 758.15 → **758.69 kB** (warn-only
  against the 600 kB line — the 6×2 new i18n keys and the card
  code; the 1 MB error budget holds);
  `accounts.component.scss` and `overview.component.scss` stay
  under the 4 kB warn line. Synthetic data only per the
  acceptance (the component fixtures; the e2e acts on the first
  accumulated row and reads its name from the same row, shape
  assertions only).

## ADR-047 — Frequent operations: a pure shortcut registry, a persisted partial selection and the `?new=1` register auto-open (issue #13)

- **Status**: accepted (2026-12-30, issue #13, wave 4 — EPIC
  Home #17)
- **Context**: #13 (**Operazioni frequenti**, Home T03) adds a
  dashboard card whose shortcuts open the flows a daily user
  repeats: record a transaction (including a deposit or cheque),
  reconcile an account, view or process a scheduled payment, open
  the spending-by-category report. A shortcut opens the relevant
  form or filtered view preserving the normal confirmation and
  validation steps — it never posts a transaction by itself. The
  user adds or removes shortcuts from the supported actions and
  the choice persists; missing destination flows are identified
  explicitly (no dead links); the empty-ledger case is verified
  and the Home totals refresh after saving. Web + Windows, it/en,
  light/dark, synthetic data only.
- **Decision**:
  - **Frontend-only**: no endpoint, no migration, no schema bump,
    no desktop command (commands stay **105**, schema **15**).
  - **Pure registry** (`core/quick-actions.ts`, the
    report-catalog precedent): the `QuickActionId` union of the
    four supported actions, `QUICK_ACTIONS` carrying typed i18n
    label/description keys and route + query-param destinations,
    `DEFAULT_QUICK_ACTION_IDS` (the default selection is the full
    registry, in order) and `isQuickActionList` — shape +
    membership + uniqueness, so a hand-edited or stale entry
    falls back to the default; a **partial** selection and the
    empty list are valid.
  - **Destinations are flows, never actions**: record →
    `/transactions?new=1`; reconcile → `/transactions` (the
    register — the documented mapping gap: the guided
    reconciliation sessions are deferred, REC-001, and the row's
    description says so explicitly — the acceptance's "identify
    missing destination flows" clause); scheduled payments →
    `/schedule`; spending report →
    `/reports?report=spending-category` (the #18/#22 catalogue
    entry — wave 4 deliberately follows wave 3 so the deep link
    is real). A deposit or a cheque is Money's sign convention
    (`TransactionInput` has no cheque field) and the record
    description states it. «Refresh Home totals after saving»
    comes free: the dashboard is a lazy route, every navigation
    remounts it and re-runs its forkJoin (the #14 clause).
  - **Persistence**: the dashboard component calls
    `persistedSignal<QuickActionId[]>('home.quickActions', ALL,
    { validate: isQuickActionList })` directly — safe because the
    write-back effect anchors to the UiPreferencesService
    injector (the ADR-017 trap was a **bare** component
    `effect()`). No shared root service is needed here: unlike
    #14's favorites (two pages, one selection), only the
    dashboard reads and writes this one.
  - **The card** (`quick-actions-card`) renders one
    `routerLink` row per selected action in registry order, label
    + description, plus the «Personalizza» button; an empty
    selection shows the empty state with the customize button
    still visible. The customize dialog (MatDialog +
    mat-checkbox over a working copy) **commits on save and
    leaves the storage untouched on cancel** — the D11 scope
    reading: a dialog-edited preference, not a direct row-level
    action (contrast #31's tax toggle).
  - **The `?new=1` auto-open** follows the schedule prefill
    pattern exactly: read once at field init
    (`route.snapshot.queryParamMap.get('new') === '1'`), open
    `openEntryDialog(null)` inside the dropdown forkJoin's
    `next` callback (the dialog's account/category/payee lists
    are populated by then), guarded by a flag so later reloads
    never re-open it.
- **Consequences**: vitest 604 → **616** (40 files — new
  quick-actions spec **6**, overview spec 12 → **17**: the
  default four rows with the deep-link hrefs and the reconcile
  disclosure, the empty state keeping the customize button, the
  corrupt-entry fallback, the dialog toggle persisted through the
  write-back lag, the cancel-untouched contract; transactions
  spec 32 → **33**: the `?new=1` auto-open). e2e 81 → **82** (the
  card with four rows, the record deep link opening the register
  with its dialog, the spending-report href, customize → three
  rows → storage poll → reload persistence). Smoke **128**, cargo
  workspace **283**, desktop **6**, commands **105**, schema
  **15**, version 0.1.0 unchanged. Initial bundle 758.69 →
  **760.79 kB** (warn-only against the 600 kB line — the 13×2
  new i18n keys and the card code; the 1 MB error budget holds);
  `overview.component.scss` stays under the 4 kB warn line.
  Synthetic data only per the acceptance (the component fixtures;
  the e2e asserts shapes, never figures).

## ADR-048 — Reminders: the scheduler's own occurrences grouped locally, a local-date boundary and the `?occurrence=` deep link (issue #15)

- **Status**: accepted (2026-12-30, wave 4)
- **Context**: the Home epic (#17) asks for «Promemoria» on
  /dashboard using the same occurrences and payment status as the
  existing scheduler: overdue items first (explicit text + count),
  then due-today and upcoming payments and deposits ordered by due
  date within each group; settled/cancelled excluded; refreshed
  after payment, rescheduling or dismissal; a compact preview, a
  link to the full schedule and direct access to the selected
  occurrence; the local date boundary and recurring-without-
  duplicates tested.
- **Decision** (frontend-only — no migration, no endpoint, no
  desktop command):
  - **The scheduler's vocabulary, verbatim**: the card reads
    `GET /owned/occurrences` (Task 010) and renders **pending,
    non-paused** occurrences — «settled or cancelled» maps to
    `recorded`/`skipped`, and a paused rule leaves the schedule
    (its occurrences carry `paused`).
  - **Pure module `core/reminders.ts`**: `buildReminders(occurrences,
    today)` filters, dedups on `(recurrence_id, due_date)` (a
    recurring payment never nags twice for the same date; the
    different due dates of one rule stay separate reminders),
    groups against the local today (overdue/today/upcoming, empty
    groups drop — the card's no-reminders state is
    `groups.length === 0`), sorts each group by due date with the
    id tie-breaker and reports the preview overflow
    (`REMINDER_PREVIEW_LIMIT` = 3 rows per group).
  - **The local-date boundary**: the module's `localTodayIso()`
    composes the LOCAL calendar date (`getFullYear`/`getMonth`/
    `getDate`, zero-padded) — deliberately NOT the schedule
    page's `todayIso()` (a UTC `toISOString()` slice). The
    acceptance asks the local boundary to be tested, and a due
    date is a local calendar day in Money's world; the
    divergence (the schedule's overdue badge stays UTC-based)
    is recorded here, not hidden.
  - **Independent states**: the card owns its request — a
    separate `loadReminders()` with its own loading/error
    signals and retry button, so a schedule failure never hides
    the rest of the dashboard (the #17 clause; the overview's
    main forkJoin is untouched). «Refresh after payment,
    rescheduling or dismissal» is the lazy-route remount: the
    dashboard refetches on navigation, the same clause as
    #13/#14.
  - **Direct access**: every preview row deep-links
    `/schedule?occurrence=<id>`; the schedule page reads the
    param once at field init and, after its load, scrolls the
    row into view and adds `.occurrence-row--linked` — the
    lookup RETRIES on a short timeout chain: a single queued
    microtask is NOT ordered after the browser's
    change-detection tick (the first e2e run found the row
    class-less after 15 s; vitest's `vi.waitFor` had masked
    it). The «Vai allo scadenzario» link is
    always present on the card (also in the empty state).
  - **Typed i18n**: the group heading keys route through the
    `REMINDER_GROUP_LABELS` const (the TS2345 concatenation
    trap); the count is a plain `({{ n }})` span and the
    overflow note uses the repo's `{n}` interpolation.
- **Consequences**: vitest 616 → **631** (41 files — new
  reminders spec **10**, overview spec 17 → **21**, schedule
  spec +1: the deep-link highlight). e2e 82 → **83** (shape-
  based: the card waits its own request out, then either the
  no-reminders state or groups with counts; the row click lands
  on `/schedule?occurrence=…` with the highlighted row). Smoke
  **128**, cargo workspace **283**, desktop **6**, commands
  **105**, schema **15**, version 0.1.0 unchanged. Initial
  bundle 760.79 → **761.65 kB** (warn-only against the 600 kB
  line — the 7×2 new i18n keys; the 1 MB error budget holds);
  `overview.component.scss` and `schedule.component.scss` stay
  under the 4 kB warn line. Synthetic data only per the
  acceptance (the e2e asserts shapes, never figures).

## ADR-049 — Current financial position: the #20 net-worth engine on the dashboard, a card-owned request pair, sparse chart dots and the always-present report deep link (issue #16)

- **Status**: accepted (2026-12-30, wave 4)
- **Context**: the Home epic (#17) asks for «Situazione
  finanziaria corrente» on /dashboard next to the existing annual
  summary: assets, liabilities, net worth and valuation date over
  ALL accounts (favorites never scope it), a net-worth line over
  time with dates and formatted amounts plus an accessible text or
  table equivalent, historical points reconstructed from balances
  and valuations available at each date, incomplete prices/rates
  flagged (never silently summed or fabricated), the empty-ledger
  and single-observation cases handled, the most recent chart point
  reconciling with the displayed total for the same date and scope,
  and access to the detailed reports. Verified on Web and Windows
  (Tauri), it/en, both themes, synthetic data only.
- **Decision** (frontend-only — no migration, no endpoint, no
  desktop command: the two `ownedReportNetWorth*` commands have
  existed since #20 and the command count stays 105):
  - **The #20 engine, consumed verbatim**: the card reads
    `GET /owned/reports/net-worth?as_of=<local today>` (the
    snapshot: assets/liabilities/net worth + per-account rows with
    `price_missing`/`fx_missing`) and
    `GET /owned/reports/net-worth/history?to=<local today>` (the
    month-end points). No base currency anywhere → **unconverted
    sums** (`xm-amount [currency]="null"` — the annual/portfolio
    precedent); the engine's row IS the per-account value (the cash
    leg = the balances replay, the securities leg = the holdings
    replay — ADR-039's no-double-counting clause holds by
    construction, and transfers never enter a snapshot).
  - **Reconciliation by construction**: `month_grid` caps its last
    bar AT `to` (`grid_as_of`), so the history's most recent point
    has `as_of === the snapshot's as_of` and both call
    `net_worth_at(today)` — the same engine, the same date, the
    same figures. Pinned twice: vitest asserts the chart TABLE
    TWIN's last row equals the headline (both go through the same
    null-currency formatting idiom → identical strings), and the
    e2e asserts the same string equality on the live stack.
  - **The accessible twin is the chart's own table view**: the
    single-series `xm-line-chart` (`[currency]="null"`,
    `chart-1`) ships the `chart-view-toggle` → `chart-table`
    switch (EPIC #3 / issue #9 machinery) — the acceptance's
    «accessible text or table equivalent» is that toggle, not a
    second rendering. Keyboard nav and the crosshair come with it.
  - **Sparse dots (new line-chart feature)**: a series with at
    most `SPARSE_DOT_MAX` = 12 dates renders one
    `circle.xm-chart__dot` per non-null observation; a dense
    series stays a pure line. A SINGLE point previously drew a
    zero-length path — invisible — which is exactly the
    acceptance's single-observation case; a handful of month-ends
    now reads as dots. Null gaps never dot.
  - **Incomplete flags, never silence**: a computed over
    (any row `price_missing` ∨ `fx_missing`) ∨ `!snapshot.complete`
    ∨ `!history.complete` renders the «best-effort» note; the
    unconverted totals are the deliberate no-conversion decision
    (the annual precedent), so a gap is FLAGGED, never papered
    over with a fabricated currency or an invented history.
  - **Independent states + the always-present link**: the card
    owns its `forkJoin` (`loadPosition()` with its own
    loading/error/retry signals — the #17 clause, the #15
    `loadReminders()` pattern). An empty ledger
    (`rows.length === 0`) renders the empty state; the
    «Vedi il report completo» deep link
    (`/reports?report=net-worth`, the #18 catalog entry) is
    OUTSIDE the state chain — visible in loading, error and empty
    alike.
- **Consequences**: vitest 631 → **637** (41 files — overview
  spec 21 → **26**: the headline + reconciliation via the table
  twin, the incomplete flag (price gap AND incomplete history),
  the empty ledger with the surviving deep link, the card-local
  error + retry with the page untouched, the single-observation
  dot; line-chart spec +1: sparse dots). e2e 83 → **84**
  (shape-based on both sources; the reconciliation string equality;
  the 900×600 no-horizontal-scroll probe — the #17 minimum
  window). Smoke **128**, cargo workspace **283**, desktop **6**,
  commands **105**, schema **15**, version 0.1.0 unchanged.
  Initial bundle 761.65 → **762.45 kB** (warn-only against the
  600 kB line — the 4×2 new i18n keys; the 1 MB error budget
  holds); `line-chart.component.scss` **4.50 kB** compiled (the
  dot rule — warn-only vs 4 kB, the gallery/portfolio precedent
  accepts); `overview.component.scss` stays under the 4 kB warn
  line. Tauri: the same component over the same two commands
  (the desktop overrides exist since #20); both themes ride the
  `--xmoney-chart-*` tokens (ADR-032). Synthetic data only per
  the acceptance (the e2e asserts shapes, never figures).

## ADR-050 — Category activity deep link and the safe subtree move: one recursive-CTE opt-in behind a stable query flag (issue #29)

- **Status**: accepted (2026-12-30, wave 5)
- **Context**: the Categories page shows a per-category transaction
  count as plain text and the edit dialog already changes the parent;
  the acceptance asks for «Vai alla categoria» through the count and
  an accessible row action (opening the register filtered by STABLE
  category ids), count-matched by default with an explicit
  include-descendants option, tree expansion/filters/focus preserved
  on return, «Sposta» reusing the parent-picker logic (subtree to
  another parent or back to root, cycles prevented, levels and
  displayed paths maintained, transaction and budget references
  retained), and protected deletion for referenced categories.
  Verified on Web and Windows (Tauri), it/en, light/dark, source
  immutable, synthetic data only.
- **Decision**:
  - **One Rust flag, two transports** (shared logic per the
    acceptance): `OwnedTransactionQuery.category_subtree` (default
    `false` = direct-only) set through a `with_category_subtree`
    setter — the eleven-argument `new` stays stable for every call
    site. Persistence expands the category predicate through a
    `WITH RECURSIVE subtree(id)` walk of `categories.parent_id`
    (the same vocabulary as the create/update cycle guard and the
    frontend's `collectDescendantIds`). REST gains the wire param
    `subtree` on `OwnedTransactionsParams`; the Tauri command gains
    the matching `subtree: Option<bool>` argument — the lockstep
    contract keeps both transports byte-identical (the command count
    stays 105: no new command, one wider argument).
  - **Direct-only is the default** because the categories page's
    displayed count is the direct count: the deep link
    `/transactions?category=<id>` therefore MATCHES the count out of
    the box, and the register's «incl. sottoalberi» checkbox (shown
    only while a category filter is active — `filter-subtree`) is
    the explicit opt-in that re-queries with `subtree=true`. The
    checkbox resets on category change and on «Azzera filtri» (the
    param is never sent as `false` — absence IS direct-only).
  - **The deep link rides the stable id, never the name**: the
    count cell is a real button (`category-activity` testid,
    `aria-label` «Vai alla categoria {name}») and the row actions
    carry `category-go` (open_in_new) beside `category-move`
    (open_with) — duplicate leaf names stay separate because the
    query keys on `categories.id` (the accounts→register deep-link
    pattern; no name matching anywhere).
  - **Return preservation**: tree expansion (`categories.expanded`,
    a persisted `number[]` rehydrated into a computed `Set`) and the
    group filter (`categories.groupFilter`) survive the register
    visit across navigations; the FOCUS restoration is one-shot —
    the navigation writes `categories.activityTarget` (the id) and
    the re-created categories component runs a bounded retry chain
    (25 ms × 80 = 2 s, widened for the e2e stack's slower first
    paint) that re-focuses the matching count button once and clears
    the target to null. The tax filter and the search box stay
    ephemeral (the #31 family) — only what «preserve on return»
    names is persisted.
  - **«Sposta» is a full-echo dialog**: `CategoryMoveDialogComponent`
    reuses the edit dialog's parent-picker vocabulary but (a) echoes
    the WHOLE `CategoryInput` (name/tax/group — the #31 trap: a
    PATCH of only `parent_id` would silently clear the group
    assignment) and (b) excludes the editing category's own id AND
    its descendants from the picker (`collectDescendantIds`), so a
    cycle cannot be selected in the first place — the server's level
    recompute (recursive CTE after every write) and the cycle guard
    remain the authority. Moving back to root is the picker's
    «— livello principale —» entry. Transaction and budget
    references survive because they key on the category id, which
    the move never touches (only `parent_id`/`level` change); the
    subtree follows by FK. Protected deletion for referenced
    categories (the delete-in-use 409) is untouched.
- **Consequences**: cargo workspace 283 → **285** (the api
  `owned_transactions_category_subtree` test and the persistence
  `register_category_subtree_expansion` test — direct-only default,
  expanded subtree, leaf-is-itself, no-category no-op all pinned).
  Vitest 637 → **653** (41 files — the transactions spec +5: the
  `?category=` seed, the subtree opt-in round trip, both reset
  paths, the zero-results state; the categories spec +11: the count
  navigation, the row action, the focus restoration, the expansion
  and group-filter persistence across re-creation, the move flow
  end to end, the duplicate-leaf separation, and the dialog's
  4-unit spec incl. cycle exclusion). E2e 84 → **87** (the count
  deep link with exact-count match and the preserved return; the
  Sposta flow with the subtree following under the new parent; the
  zero-transaction category and the duplicate leaf names). Smoke
  128 → **129** (the `?category=<id>&subtree=true` value-regex
  probe). Desktop **6**, commands **105**, schema **15** — all
  unchanged (no migration: the subtree is a query-time walk).
  Initial bundle 762.45 → **763.35 kB** (warn-only against the
  600 kB line — the new i18n keys; the 1 MB error budget holds).
  The source stays immutable; synthetic data only per the
  acceptance (the e2e asserts shapes, never figures).

## ADR-051 — Schedule fidelity: paired `TRN.htrnSrc` identities first, family fallback otherwise (issue #35)

**Context.** The ETL's `upsert_recurrences` fallback (Task 010 /
ADR-021) grouped every dated `TRN` row with `frq IN (3,4,5)` by
`(hacct, hcat, hpay, frq)` — one rule per family, anchored on the
**last** transaction (ORDER BY `dt, htrn`, the BTreeMap insert
overwrites). Two facts break that model on the real source:

- **Distinct obligations collapse**: family `(100, 172, 168, 3)`
  holds htrn 12462 (*«mese di gennaio 2019»*, −5.99) and 14942
  (*«carta maria»*, −6.99) on the **same day** (2026-06-06) — two
  obligations with matching grouping fields, which one anchor rule
  silently merges into one. The BTP families `(98, 312, 11, 4)` (n=3)
  and `(98, 312, 11, 5)` (n=2) merge distinct bonds the same way.
- **The source carries an authoritative schedule link**: `TRN.htrnSrc`
  is non-null on exactly 58 rows (re-probed 2026-12-30), all 58
  resolve inside TRN, the relation is **bidirectional 1:1**, and every
  partner is an `frq = −1` copy row. The scheduled row and its linked
  copy are two identities of the same Money record — the link is the
  recorded schedule identifier the fallback never consulted.

**Audit (real `data/money.sqlite`, read-only).** TRN: 12,988 rows /
46 columns. `frq` distribution: −1×12959, 3×10, 4×4, 5×15 → **29
scheduled rows** (24 fallback families after grouping). `szId` is
non-null on 12,514 rows (628 distinct) but **NULL on all 29 scheduled
rows** — no explicit per-schedule identifier beyond `htrnSrc`. `cFrqInst`
is non-null on **exactly the 29 scheduled rows** (1.0×19, 0.5×6,
2.0×4; it splits only family `(98, 312, 11, 5)`) — an amount-split
factor with no counterpart in the rule vocabulary: **flagged for
review, not modelled** (the acceptance's "flag ambiguous inferences
instead of inventing certainty"). Rule fields are constant across the
scheduled rows (`fDefPmt = 0`, `cpmtsRemaining = −1`, `fDebtPlan = 0`,
`fCCPmt = 0`, `fDefBillAmt = 0`, `fDefBillDate = 0`) → **no next
dates, no estimates, no end conditions, no exceptions** exist in the
source; `end_date` stays NULL. `PMT`/`AUTO`/`TAXLINE`/`PORT_REC`/
`TRN_INVOICE`/`TRN_OL`/`TRN_SPLIT` are **0 rows** (honest-empty);
`XPAY` carries 203 payment rows (outside the schedule family). No
scheduled row appears in `TRN_XFER` (0 via `htrnFrom`, 0 via
`htrnLink`). `instt`: −1×11268 / 3×1691 / 0×29 (the 29 `instt = 0`
rows are the copies).

**Decision — paired identities first, family fallback otherwise.**

- `upsert_recurrences` **probes the source** with
  `table_has_column(src, "TRN", "htrnSrc")`. When the column exists it
  loads the partner set (`SELECT htrn FROM TRN` into a `HashSet`) and
  **partitions before grouping** (the two passes are disjoint ⇒ no
  `source_id` collision):
  - a scheduled row whose `htrnSrc` is `Some` **and in the partner
    set** becomes **its own rule** — `source_id` = its own `htrn` +
    lineage offset, with its own `dt`/amount/vat/memo. Distinct
    identities survive matching grouping fields (the acceptance
    scenario above); the anchor is the row itself, never a sibling.
  - unpaired scheduled rows (`htrnSrc` NULL **or dangling**) fall to
    the family `BTreeMap` grouping exactly as before (last row by
    `(dt, htrn)` = anchor).
- A source **without** the column (the fixture — its TRN has 15
  columns, no `htrnSrc`) takes the pure fallback: byte-identical
  behaviour to ADR-021. The golden export's TRN.jsonl *does* carry
  `htrnSrc` (all NULL) so `built_source` exercises the has_link path
  with zero pairs.
- Both passes share one helper `upsert_recurrence_rule` (account
  resolution → UPSERT → previous-anchor check): the conflict clause
  **never touches** `paused`/`end_date`/`materialized_until` (the
  ADR-018 `status` family), and a moved/skipped due date only drops
  **pending** occurrences (`drop_pending_for`) + resets the cursor —
  recorded and skipped occurrences survive every re-run.
- The reconcile's `rows/recurrences` check **mirrors the policy**:
  when the column exists it counts paired rules (link in the partner
  set ∧ resolvable account) + unpaired family groups against the
  source's own partition; without the column it keeps the plain family
  formula. The check name is unchanged → the `checks.len() == 30`
  pins hold.
- **No migration, no new column**: `htrnSrc` is an ETL-time fact
  probed per source (ADR-014's "lands with migration 0002" is
  corrected here — it never landed, and does not need to). Schema
  stays at **15**.

**Consequences.** The live stack's schedule goes from **24 family
rules to 29 per-row rules**; the old anchor-keyed rules are a subset
of the new set, so re-import updates them **in place** (ON CONFLICT —
paused/end_date/materialized_until untouched, no orphans). Cargo
workspace 285 → **287** (two tests:
`paired_identities_and_the_family_fallback` — the acceptance scenario
with two independent same-day deposits of varying amounts plus a
missing source rule, a recorded occurrence, a skipped occurrence and
a moved due date all surviving a repeat import;
`pairing_column_without_pairs_falls_back` — the column present with
zero pairs degrades to the family anchors). ETL tests 14 → **16**.
The ETL is transport-neutral shared Rust (REST + Tauri call the same
`run_etl`), so Web and installed Windows stay aligned by
construction; the schedule page's pins are shape-only (backend-only
issue — no frontend change, no IT/EN or theme surface). Desktop **6**,
commands **105**, schema **15** unchanged. Coordination with #11:
schedule fidelity is tested **separately** from Windows file opening
(the #36 native reader is the file path; this ADR is the ETL policy).
The source stays read-only; synthetic data only (the fixture +
copy-and-ALTER mutations).

## ADR-052 — The schedule agenda: a pure grouping module over #15's rules, horizon-bounded except overdue (issue #32)

**Context.** `/schedule` listed occurrences in one flat
due-dates table; older unpaid items buried under the current month,
no incoming/outgoing distinction, no per-item context. The acceptance
asks for a chronological agenda with a selectable horizon
(including «entro 1 mese»), a clearly marked overdue group for old
arrears **even when they predate today**, the today/upcoming/
recorded/skipped distinction, #15's pending/status rules, direct
access from #13, and a selection panel showing the account's current
balance with links to forecast, payee details and the ledger entry
when recorded — the forecast kept separate from the balance.

**Decision — pure module + view wiring, no backend change.**

- **`core/agenda.ts` is a pure module** (the reminders #15 /
  statement #24-#26 precedent): `buildAgenda(occurrences, options)`
  groups the page's visible occurrences into
  `overdue | today | upcoming | recorded | skipped` (`AGENDA_GROUP_
  ORDER`), sorts each group due-ascending with the id tie-breaker
  (distinct same-day occurrences survive) and drops empty groups.
  The pending rules are **inherited from #15, not reimplemented**:
  status `pending` ∧ ¬paused, dedup on `(recurrence_id, due_date)`,
  and the local-date boundary via `localTodayIso()` (settled groups
  also filter paused defensively).
- **The horizon bounds, overdue does not.** `horizonEnd(today,
  horizon)` is month arithmetic with last-day clamping (2026-01-31
  +1m → 2026-02-28; leap-aware: 2028-01-31 → 2028-02-29; `'all'` →
  null = unbounded). `upcoming/recorded/skipped` filter
  `due_date <= horizonEnd`; **`overdue` is unbounded** — old arrears
  always surface (the acceptance's explicit clause). The horizon is a
  `persistedSignal<HorizonKey>('schedule.agendaHorizon', '1m',
  { validate: isHorizonKey })` (the ADR-017 family; membership
  validator, storage is hand-editable).
- **`?horizon=` deep links WIN over storage**: the constructor reads
  the param once (the schedule-prefill/`?new=1` family) and always
  sets the signal — an unknown key falls back to `'1m'`, never to a
  storage value written by an earlier session. #13's
  scheduled-payments quick action carries `queryParams: { horizon:
  '1m' }` (direct access).
- **The context panel reuses loaded data**: the current balance reads
  `account.balance`/`currency_iso` from the page's already-loaded
  accounts (**no new request**); «Previsione di cassa» sets the
  projection account and runs the EXISTING shared projection card
  (the forecast stays a separate surface, never merged into the
  balance); «Dettagli controparte» deep-links `/categories?payee=
  <name>` (the categories page seeds its shared search once and
  scrolls to the payee section through a bounded retry chain — the
  #15/#29 pattern); «Movimento nel registro» deep-links
  `/transactions?account=&from=<due>&to=<due>` **only when
  recorded** — `record_occurrence` dates the transaction at the due
  date, so the one-day window finds it exactly.
- **Direction rides the amount**: `isIncoming = amount >= 0` renders
  a material-symbols arrow + visible text (Incasso/Pagamento,
  Incoming/Outgoing) — never colour alone.
- **The agenda REPLACES the flat table keeping every testid**
  (`schedule-occurrences-table`, `schedule-occurrence-row`,
  `data-status`, record/skip/restore, the account filter and the
  recorded toggle): group headings are `<tr class="agenda-group">`
  rows interleaved before each group's rows; rows gain selection
  (`tabindex`, click/Enter/Space, `data-selected`). All existing
  e2e/vitest pins survive unmodified.

**Consequences.** Frontend-only: no Rust, no migration (schema
**15**), desktop commands **105** unchanged — the occurrence query
filters are reused as-is (the acceptance's "where possible"; the
backend already filters paused rules and orders by due_date/id).
Baselines: vitest 653 → **673** (42 files — new `agenda.spec`,
schedule spec +6, quick-actions +1, categories +1) · e2e 87 →
**89** · smoke **129** · initial bundle **764.92 kB** (warn-only vs
600 kB — the 17×2 new i18n keys; the 1 MB error budget holds) ·
`schedule.component.scss` **4.46 kB** compiled (warn-only vs 4 kB —
the line-chart 4.50 / gallery 4.77 precedent accepts). Money data
read-only; synthetic data only (the vitest fixtures); verified Web +
installed Windows by construction (same bundle, no transport split)
and IT/EN + both themes (typed i18n, tokens). #33 (calendar) and
#34 (one-off + occurrence edits) build on the same module.

## ADR-053 — The schedule calendar: a pure month-grid module, the day panel inline, the list's own actions (issue #33)

**Context.** `/schedule` listed occurrences in one agenda; the
acceptance asks for a List/Calendar switch over the SAME occurrence
ids, account filter and actions (as the list and Home #15), a
localized seven-day month grid (Monday first for Italian) with
previous/next/today, adjacent days and distinct selection/today
markers, the full visible range fetched (never bounded by the rolling
agenda horizon), payees and payment/deposit distinction with exposed
overflow, a day panel («Operazioni programmate per …») listing every
distinct entry — date, payee, account, signed amount, currency,
estimated marker, status — with record/edit-details/skip/restore, a
new payment/deposit prefilled with the chosen date, creation on an
empty day, list/calendar/forecast/reminders refreshed after changes
and month/focus/filters restored on close; leap February, year
boundaries, crowded days, keyboard navigation and 900×600 verified;
Web and installed Windows, IT/EN, both themes; shared Rust logic with
aligned REST/IPC; the Money data read-only.

**Decision — pure module + view wiring, no backend change.**

- **`core/calendar.ts` is a pure module** (the agenda #32 /
  statement #24–#26 precedent): `currentAnchor`/`shiftMonth` do
  zero-based month arithmetic with year carry (Dec +1 → Jan next
  year, pinned for 10-month spans); `daysInMonth` is
  `Date.UTC(year, month, 0)`; `monthGrid(anchor, lang, todayIso)`
  pads the lead with `(first.getUTCDay() - weekStart + 7) % 7` and
  emits `ceil((lead + daysInMonth) / 7)` whole weeks (42 cells for
  March 2026 it: first `2026-02-23`, last `2026-04-05`; leap February
  2024 carries 29 in-month cells and `2024-02-29`); `rovingIso`
  picks today's cell else the first in-month cell; `groupByDay`
  buckets by due date with the per-bucket id tie-break (the
  distinct-same-payee clause); `dayOverflow` caps a cell at
  `MAX_DAY_CHIPS = 3` chips + «+N altri»; `adjacentIso` shifts an ISO
  date by ±n days (month/year/leap boundaries pinned);
  `weekdayLabels`/`monthLabel`/`formatDayTitle` format through
  `Intl.DateTimeFormat` against fixed UTC epoch anchors.
- **`CAL_LOCALES = { it: 'it-IT', en: 'en-US' }` — en-US (Sunday
  first) is deliberate**: en-GB (the repo's formatting precedent) is
  also Monday-first and would kill the acceptance's Italian-vs-English
  contrast. `weekStartFor('it') = 1`, `weekStartFor('en') = 0`; the
  labels come out localized («lun»…«dom» / sun…sat) and the module
  spec pins both orders.
- **The switch is persisted**:
  `persistedSignal<ViewMode>('schedule.viewMode', 'list', { validate:
  isViewMode })` (the ADR-017 family; the storage is hand-editable, so
  the membership validator is mandatory — an older build's value falls
  back to the list, never to garbage). Only one view renders at a
  time, which is what makes the day panel's action testid reuse safe.
- **The calendar covers the WHOLE materialised grid, not the agenda
  horizon** (the acceptance's explicit clause): `calendarOccurrences`
  filters only the SHARED `accountFilter` signal (the same one the
  list toolbar binds — one filter, two views) and keeps ALL statuses
  (the `showRecorded` toggle stays list-only). No per-month request
  ever fires: the single `load()` already fetched the Task 010
  −60 d/+365 d grid, and month navigation is pure client-side
  arithmetic over it.
- **The day panel is INLINE, never a dialog**: its rows are computeds
  over `groupByDay`, so a record/skip/restore re-render updates the
  panel live (the #25 imperative-refresh family — a dialog would
  snapshot the selection and desync under zoneless CD).
- **Same actions as the list**: the panel's pending rows reuse
  `schedule-record`/`schedule-skip` and the skipped rows
  `schedule-restore`, calling the SAME `record/skip/restore` methods
  (testids are unique per rendered view); a recorded entry's
  «Modifica» opens the register's OWN `TransactionDialogComponent` —
  extended with an optional `prefillDate` (the date control seeds from
  it only when editing null) — after fetching the transaction through
  the proven ledger window `{account, from: due, to: due, limit: 50}`
  (#32's ledger deep-link window) and matching `transaction_id`; the
  snackbars reuse `transactions.dialog.created/updated`. «Nuovo
  pagamento o incasso» is always rendered (creation on an empty day)
  and posts itself with the chosen date.
- **The estimated marker is pending-derived** («Prevista»/
  «Estimated» on pending rows and chips): #34 owns the explicit
  estimated/actual overrides; the chip carries `data-estimated`.
- **Keyboard**: roving tabindex (exactly one tab stop — today's cell
  else the first in-month cell; the rest −1) plus ArrowLeft/Right ±1
  day and ArrowUp/Down ±7 days through `adjacentIso` (clamped at the
  grid edges); today carries `aria-current="date"`; every cell's
  `aria-label` is «N scadenze»/«N due dates» (the `{n}` interpolation
  with `.toString()` — the TS2322 family).
- **The `load()` forkJoin grew 5 → 7** (+`classifications`,
  +`classificationItems`): the reused transaction dialog needs the
  full classification vocabulary; empty arrays are a valid (honest)
  vocabulary (the #30 dimension family).
- **Refresh and restore after changes**: record/skip/restore and the
  dialog save all flow through the shared `load()` — list, calendar,
  forecast and reminders refresh at once (the ADR-017
  imperative-refresh family; #15's reminders card re-fetches on
  navigation); `closeDay()` clears the selection and refocuses the
  selected day's cell synchronously, while the month anchor and the
  account filter are never mutated by selection (restore by
  construction).

**Consequences.** Frontend-only: no Rust, no migration (schema
**15**), desktop commands **105** unchanged, no new endpoints (the
occurrence query is reused as-is — REST and IPC stay aligned by
construction). Baselines: vitest 673 → **707** (43 files — new
`calendar.spec.ts` 20 tests, the schedule spec +12, the
transaction-dialog spec +2) · e2e 89 → **91** (+2: the calendar flow
over the real source with the shape-based month walk, and the 900×600
acceptance) · smoke **129** · initial bundle **765.93 kB** (warn-only
vs 600 kB — the 26×2 new i18n keys; the 1 MB error budget holds) ·
`schedule.component.scss` **7.43 kB** compiled (warn-only vs 4 kB,
under the 8 kB error line — the portfolio 7.63 / reports 7.93
precedent accepts). Money data read-only; synthetic data only (the
vitest fixtures); verified Web (e2e on the real source) and installed
Windows Tauri by construction (frontend-only, zero command/count
change); IT/EN (26×2 keys — the English grid is Sunday-first by
design) and both themes (existing tokens). #34 (one-off + occurrence
edits) builds on the same module and the same dialog.

## ADR-054 — One-off items, occurrence reviews and the two-tier drop policy (issue #34)

**Context.** The schedule edited recurrence RULES and recorded by
occurrence id; the acceptance asks to review an individual payment or
deposit BEFORE posting it: a standalone scheduled item without future
repeats (the monthly/quarterly/yearly rules keep working), a clear
split between «only this occurrence» and editing the rule, review and
adjustment of date/amount/account/payee/category/memo on a pending
item with the estimate marked explicitly and the actual amount and
posting date confirmed before recording, cancelling leaving the ledger
unchanged, overrides persisting across regeneration and restart while
other occurrences stay unchanged, skip/restore of one item without
deleting the series, and recording creating exactly ONE linked
transaction even on retry or double click — reflected in forecasts,
calendar and #15, local records only, synthetic data, Web + installed
Windows, IT/EN, both themes, shared Rust logic with aligned REST/IPC,
Money read-only.

**Decision — a fourth frequency, override columns, and a drop policy
with two tiers.**

- **`RecurrenceFrequency::Once`** («Una tantum»/«One-off»): `months()`
  returns 0, so `materialize_rule` takes a dedicated once-branch — a
  ONE-ROW grid (`NOT EXISTS` guard on the occurrence), gated on the
  horizon only (the −60 d lookback would resurrect a past-dated
  one-off). The frequency CHECK accepts 'once' through the migration's
  rebuild (the 0006 lesson: the copy list carries ALL thirteen
  recurrences columns verbatim; the two occurrence indexes are
  recreated — the 0002/0005 index lesson).
- **Migration `0016_one_off_overrides`** (schema **16**):
  `recurrence_occurrences` gains `account_id`/`category_id`/`payee_id`
  /`amount_minor`/`memo`/`estimated` (the review columns, nullable
  except `estimated NOT NULL DEFAULT 1 CHECK (estimated IN (0, 1))`).
  `OCCURRENCES_SELECT` COALESCEs every reviewable column over the
  rule's value — the read model always answers RESOLVED values, so
  the frontend never learns whether a value is inherited or set. VAT
  is deliberately NOT overridable (the rule's VAT is a rate, not a
  per-occurrence fact — documented, not modelled).
- **`OccurrenceInput`'s null semantics**: `Some(x)` WRITES the
  override; `None` LEAVES the column unchanged (no clearing of an
  inherited value) — the exception is memo, where the review dialog
  sends the trimmed string and an empty string writes NULL (= inherit
  the rule's memo). `update_occurrence` validates the override
  references BEFORE any write (an unknown category 400s with the
  ledger untouched — the `require_ref` precedent), rejects a Recorded
  occurrence with `Conflict` (409), and `confirmed: true` clears
  `estimated`.
- **The two-tier drop policy** (`drop_pending_for`): editing a rule
  recomputes the grid; a rule whose ANCHOR moved (`update_recurrence`
  compares the old and new start_date/frequency) drops ALL its pending
  occurrences (a moved rule re-derives everything, estimates included
  — the api test pins the re-anchored row coming back fresh/estimated
  under the new date), while a non-anchor edit (memo, amount, …)
  drops only the UNTOUCHED ESTIMATED rows — a reviewed (confirmed) or
  user-adjusted occurrence survives the rule edit, and other
  occurrences of the rule are untouched by definition (per-row
  overrides). The ETL backfill and the read endpoints share the same
  `materialize_occurrences`, so regeneration and restart cannot lose
  an override.
- **Recording is idempotent by transaction**: `record_occurrence`
  runs an Immediate transaction — an already-Recorded occurrence
  answers the SAME transaction (retry/double click), a Pending one
  inserts the COALESCE-resolved row and clears `estimated` in the same
  statement. The frontend adds the UI half: a `recordingIds` signal
  guards the click (the record button carries `[disabled]` while the
  POST is in flight) — the acceptance's "exactly one linked
  transaction even on retry or double click" is pinned on BOTH sides.
- **The projection follows the review**: `cash_flow_projection`'s
  items COALESCE amount and filter by `COALESCE(o.account_id,
  r.account_id)` — but ONLY pending occurrences project; a recorded
  one leaves the projection for the ledger (the api test's ordering
  proves it: project BEFORE record).
- **Frontend**: the recurrence dialog grows the `once` option behind a
  `toSignal` mirror of the frequency control (the #38
  computed-vs-plain family — a computed never tracks
  `FormControl.value`): once-mode hides the end-date field, shows the
  hint and forces `end_date = ''` on save (a leftover end never rides
  along); `periodOf` shows a one-off's single date. The NEW
  `OccurrenceReviewDialogComponent` pre-fills the RESOLVED values,
  shows the estimate hint only while `estimated`, always shows the
  scope hint («the rule stays as it is»), and its save PATCHes the
  whole review with `confirmed: true` — cancel changes nothing.
  `isEstimated` now reads `occurrence.estimated` (ADR-053's
  pending-derived marker is SUPERSEDED: the review confirmation, not
  the status, is what clears «Prevista»). The register verification
  path is unchanged (the recorded transaction's deep link).

**Consequences.** Migration bumps schema **15 → 16** at the SIX
probe sites (the recurring trap, extended: `owned.rs` tests —
including `seed_data_round_trips_through_info`'s
`count("schema_migrations")`, a row-count pin the "five sites" note
missed — `api.rs` `owned_info_endpoint`, `smoke.sh` (+ the 0016 name
probe), `tests/e2e/app.spec.ts` and the desktop `setup.rs` bootstrap
test). Desktop commands stay **105** (`OccurrenceInput` grows in
place; the services are pass-through — REST and IPC stay aligned by
construction). Baselines: cargo workspace 287 → **289** (plain AND
JRE-augmented — the api `owned_one_off_and_review_flow` and the
persistence `one_off_rebuild_preserves_rows_and_pins_the_check`) ·
desktop **6** · vitest 707 → **721** (44 files — the new
`occurrence-review-dialog` spec 7, the schedule spec +7: review flow,
record guard, once period, four once-dialog tests) · e2e 91 → **92**
(+1: the one-off review→confirm→record→retry flow on clean volumes,
shape-based) · smoke 129 → **130** · initial bundle **767.66 kB**
(warn-only vs 600 kB — the 17×2 new i18n keys; the 1 MB error budget
holds) · `schedule.component.scss` **7.43 kB** (unchanged — the
review dialog's styles are inline). Money data read-only; synthetic
data only; IT/EN (17×2 keys) and both themes (existing tokens).
