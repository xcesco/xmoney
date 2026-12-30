# CLAUDE.md — Claude Code session notes

Read [AGENTS.md](AGENTS.md) first: it holds the project rules, the
Docker-only commands and the conventions. This file only adds the
machine/session specifics learned while building Tasks 001–003.

## This machine (Jetson)

- aarch64, Ubuntu Noble, 14 cores. **No** local `cargo`, `node`, `npm`,
  `sqlite3` CLI — everything runs in Docker.
- `python3` is 3.12 (stdlib only, no pip packages); run helper scripts with
  `python3 -I` and keep scratch scripts in `/tmp`.
- Docker images used: `rust:1-bookworm` (rustc 1.100.1),
  `node:22-bookworm-slim` (v22.24.0), `nginxinc/nginx-unprivileged:stable`
  (nginx 1.30.6), Playwright e2e image built from `docker/tests/Dockerfile`.
- Cargo cache volume `xmone-cargo-cache` keeps rebuilds fast; mount the repo
  at `/src` and run from `/src/backend` so integration tests find
  `tests/fixtures/money_test.sqlite` by ancestor walk.

## Frontend pitfalls (all hit once, all fixed)

- Angular Material 21 has **no** `$blue-pink-palette`; available palettes
  include azure/blue/violet/… — `styles.scss` uses `mat.$azure-palette` +
  `mat.$blue-palette`.
- `provideAnimationsAsync` needs the explicit `@angular/animations`
  dependency.
- `takeUntilDestroyed` lives in `@angular/core/rxjs-interop`, not `rxjs`.
- vitest 4 + `@angular/build:unit-test`: use `TestBed.flushEffects()` for
  signal effects; with `forkJoin`, grab **both** request handles before
  flushing (a cancelled sibling can never be flushed); trim interpolated
  text before comparing.
- npm 10.9.9 arborist bug (`Cannot read properties of null (reading
  'edgesOut')`) on vitest 4 → `npm install -g npm@11` inside the container,
  `rm -rf node_modules package-lock.json && npm install`, then
  `docker run --rm -v "$PWD:/w" node:22-bookworm-slim chown -R 1000:1000
  /w/frontend` (and `/w/tests/e2e`).

## Docker/compose pitfalls

- The frontend image has `curl` but **no `wget`** — healthchecks use curl.
- Compose service DNS names are `xmoney-backend` / `xmoney-frontend` (the
  `xmone-…` spelling in old notes/docs is a typo that caused a 502).
- nginx resolves the backend via Docker DNS (`resolver 127.0.0.11`) at
  request time, so it starts even if the backend is booting.
- Backend healthcheck: `curl -fsS http://127.0.0.1:8080/api/v1/health`;
  frontend: `curl -fsS http://127.0.0.1:8080/`.
- The e2e image **COPYs `tests/e2e/`**: after changing the spec run
  `docker compose --profile e2e build xmoney-e2e` — `run` alone silently
  reuses the stale image (hit once: a new test "disappeared").
- `scripts/smoke.sh` sources `.env` and probes `${XMONEY_BIND:-127.0.0.1}`;
  probing loopback while `.env` binds `192.168.1.65` fails every check.

## Backend pitfalls (Task 002)

- utoipa 6: `paths(fn)` derives a `__path_<fn>` struct from the last path
  segment — `openapi.rs` must import `__path_domain_*` **and** list the
  bare `domain_*` names in `paths(...)`.
- rusqlite 0.44: `row.get_ref(i)` returns `ValueRef`, not `Value`; use
  owned `row.get::<_, Value>(i)` for blob/text inspection (as
  `records.rs` does).
- Amount scale: the Jackcess export already divided by 10,000 —
  `data/money.sqlite` stores **currency-unit reals**. `Amount`
  (`xmoney-core/src/domain.rs`) re-encodes ×10000 minor units with a
  single rounding step and serialises as currency-unit `f64`. Docs that
  said "stored ×10000" were corrected in Task 002.
- `frontend/src/app/core/models.ts` mirrors the Rust domain models by
  hand — keep them in sync (vitest + e2e pin the shapes).

## Backend pitfalls (Task 003 — owned database)

- A fresh **named volume inherits the ownership of the image's directory**:
  `/owned` is pre-created and `chown 10001:10001`-ed in
  `docker/backend/Dockerfile` (runtime user `xmoney`), so the backend can
  create `xmoney.sqlite` without sudo (the Jetson has none).
- `include_str!` paths are relative to the **source file**, not the crate
  root: `xmoney-persistence/src/owned.rs` uses
  `include_str!("migrations/0001_init.sql")`.
- rusqlite `conn.transaction()` needs `&mut Connection` — `OwnedDatabase`
  holds only the path and opens connections itself.
- `PRAGMA foreign_keys` (like `query_only`) is **per connection**: set it
  in `OwnedDatabase::connect()`, not once at open.
- The api integration tests share one owned DB: open it once via
  `OnceLock` (tests run in parallel threads and would race on migration).
- `docker compose down -v` **wipes** the `xmoney-owned` volume; migrations
  re-run automatically at the next `up` (that is the point — but data in
  it is disposable until the Task 004 ETL writes real content).

## Database facts (verified 2026-12-25)

- `data/money.sqlite` SHA-256:
  `ec0e54ce58ccea4f5579e759b4408dac9624dcfde707b2b104cb202f4ee167c9`.
- 60 tables / 6 views / 11 indexes / 0 triggers / 19,954 rows / 973 columns
  / **0 declared FKs**; engine reports SQLite 3.55.0 (rusqlite bundled).
- Relationships: 79 (74 verified, 5 hypothesized self-references) via
  `GET /api/v1/database/relationships`.
- `PRAGMA query_only` must be set explicitly per connection —
  `SQLITE_OPEN_READ_ONLY` alone does not enable it.
- `TRN_XFER` is pair-clean: 726 rows / 726 distinct pairs / 0 mirrored
  duplicates / 0 orphan legs → transfer queries can `INNER JOIN` with no
  de-dup pass. `BGT.szFull` holds only control chars `'\x01\x02\x03'`
  (→ `None` in the domain). `TRN.lHcrncUser`/`amtUser` are never null;
  exactly 5 rows are foreign-currency entries; exactly 1 `TRN` row has
  `dt IS NULL`.

## Backend pitfalls (Task 004 — ETL)

- Package names are `xmoney-*` but the cargo **cache volume** is
  `xmone-cargo-cache` (historic spelling) — `cargo test -p
  xmone-persistence` fails; it is `xmoney-persistence`.
- `transfers.source_id` = `TRN_XFER.htrnFrom` (the pair table's PK);
  the source SELECT has only 2 columns (`htrnFrom`, `htrnLink`) —
  destructure 2, not 3.
- Categories migrate in **two passes** (upsert with `parent_id = NULL`,
  then resolve `parent_id` through a `source_id` subquery) because
  handle order is not guaranteed; a single pass with a forward FK
  subquery would silently NULL out children whose parent comes later.
- The api integration tests share **one** owned DB via `OnceLock` and
  `owned_info_endpoint` asserts it has 0 transaction rows → the ETL API
  test builds the router with a **dedicated** owned database
  (`test_app_with(owned)` in `xmoney-api/tests/api.rs`).
- The fixture's `BGT_ITM` has an `szFull` name column at position 4 —
  always select **named** columns (the real table has 21 columns).
- rusqlite `query_map` results need the `r(...)`/`map_err` wrapper like
  `prepare` does — `?` alone does not convert `rusqlite::Error`.

## Backend pitfalls (Task 006 — accounts write path)

- **Currency identity is the source handle** (`CRNC.hcrnc`) end-to-end:
  `AccountInput.currency_id` is the handle, resolved to the owned
  `currencies.id` on write via `(SELECT id … WHERE source_id = ?)` and
  exposed back as `c.source_id` in the read model. Passing an owned-table
  id (autoincrement) is the classic mistake — it fails the handle lookup
  and 400s.
- The api tests build owned DBs at `process::id()` paths — two tests with
  the same path race ("disk I/O error"); `fresh_app(tag)` takes a tag.
- Migration 0002 **rebuilds** `accounts` (create-copy-drop-rename); the
  `transactions` FK re-resolves by name. The CHECK constraints survive
  (pinned by a raw-connection insert of an invalid kind).
- ETL re-run policy (ADR-016): source fields re-sync,
  `closed = MAX(closed, excluded.closed)` (monotonic), user-created rows
  (`source_id IS NULL`) untouched; the reconcile balance query needs
  `WHERE a.source_id IS NOT NULL` or it hits "Invalid column type Null
  at index 0, name: source_id".
- The fixture is **generated** (`scripts/make_test_db.py`): adding
  `FI`/`at`/`hfi`/account 4 meant editing the script and regenerating,
  not touching the sqlite; then every row-count assertion moved
  (etl EXPECTED_ROWS/checks, persistence, api counts).
- Trait methods (`accounts()`, `create_account`, …) need
  `use xmoney_core::OwnedAccess;` in test files (E0599 otherwise).

## Frontend pitfalls (Task 006 — accounts page)

- Typed i18n: `'accounts.kind.' + k` in a template is a **compile
  error** (TS2345 — concatenation leaves the literal union); route
  through a `kindLabel(kind)` method with `as TranslationKey`. Same
  for `String(...)` (TS2339 — not a template global): use
  `group.count.toString()`.
- vitest: `fixture.nativeElement` is `any` — cast
  `as HTMLElement` first or `querySelector<T>()` fails TS2347; after
  `markAsTouched` from a click, call `fixture.detectChanges()` before
  asserting the error renders.
- `MatDialog`/`MatSnackBar` are root-injectable — the accounts spec
  needs no module imports; the dialog spec provides `MAT_DIALOG_DATA`
  and a `MatDialogRef` fake instead of opening through the overlay.
- The e2e accounts test waits the snackbar out (`toBeHidden`,
  8 s timeout) before clicking row actions — the container intercepts.
- `takeUntilDestroyed()` with **no argument** needs an injection
  context: `load()` re-invoked from a subscribe callback (post-create
  reload) threw NG0203 in the browser only — vitest/e2e happy path
  passed. Inject `DestroyRef` once and pass it.
- Migration 0002 on a **populated** volume: with `foreign_keys = ON`
  the rebuild's implicit `DELETE FROM accounts` failed (live backend
  crash-looped). `migrate()` now toggles the pragma around each
  migration; pinned by `migration_rebuild_survives_a_populated_v1_database`.

## Frontend pitfalls (UI preferences — ADR-017)

- A **component-scoped `effect()`** (created in a lazy route
  component's field initialiser) **never flushed in the browser** under
  zoneless change detection: the write-back never reached
  `localStorage` (the e2e reload test caught it; vitest stayed green
  because `TestBed.flushEffects()` forces the flush).
  `UiPreferencesService.persistedSignal()` therefore anchors the effect
  to the **service's own** `EnvironmentInjector` via
  `runInContext` — copy that pattern, never a bare `effect()` in a
  component, when persistence matters.
- The e2e stack serves the **frontend image**: after editing anything
  under `frontend/` run `docker compose up -d --build xmoney-frontend`
  — rebuilding only `xmoney-e2e` (which COPYs `tests/e2e/`) silently
  tests the stale bundle. Same trap twice in one session.
- Signal → template updates are synchronous with the event, but
  write-back effects and list re-renders lag a frame: e2e must poll
  (`expect.poll(...)`) the storage/row count, never read them
  immediately after a click.
- `UiStorage` port + `UI_STORAGE` token (default `LocalUiStorage`):
  desktop-readiness is a provider swap. Legacy keys
  (`xmoney.language`/`xmoney.theme`/`xmoney.sidebar`) and the sidebar
  `'1'`/`'0'` encoding are deliberately preserved.
- **`routerLinkActive` goes stale under zoneless change detection**
  after a programmatic `router.navigate()` (the accounts→transactions
  deep link: fresh loads and sidebar clicks highlighted, the deep
  link left the sidebar with no active item). The shell highlights via
  a signal instead — `App.activeSegment`, written by the existing
  `NavigationEnd` subscription, bound as `[class.active]` in the
  template. Same family as the component-`effect()` trap above.
- **it-IT does not group 4-digit integers** (`7392,68 €` vs
  `7.392,68 €` — CLDR pattern; `minimumGroupingDigits` does not help).
  `AmountComponent`/`DeltaComponent` pass `useGrouping: true` (the
  `'always'` enum is not in the TS lib target — a TS2769 overload
  error — but the boolean groups in V8/Node too).
- **Thousands separator is the apostrophe** (user decision, Swiss
  style): `ui/format.ts` → `regroup(formatted, locale)` swaps the
  locale's grouping char (`.` it-IT / `,` en-GB) for `'` **after**
  formatting. Do not switch to `it-CH` for it: it also flips the
  decimal to `.`. it-IT separates € with a narrow no-break space: pin
  grouped digits with `toContain("7'392,68")`, never a literal with
  the space.

## Frontend pitfalls (confirmation dialog — D11)

- In vitest/happy-dom a **closed `MatDialog` stays in the DOM** (the
  overlay exit animation never completes): assert its removal with
  `await vi.waitFor(() => expect(document.querySelector(...)).toBeNull())`
  and mark the test `async`.
- Dialog flows through `HttpTestingController`: the confirm-accept
  click only *schedules* the API call (afterClosed → subscribe), so
  wrap `http.expectOne(...).flush(...)` in `vi.waitFor` too.
- The confirm dialog's labels default to `common.confirm`/`common.cancel`
  (component injects `SettingsService`); per-call overrides go through
  `ConfirmDialogData.confirmLabel/cancelLabel`. The generic dialog
  lives in the UI kit (`ui/confirm-dialog.component.ts` +
  `ui/confirm.service.ts`) — pages never build their own confirm.

## Frontend pitfalls (Task 005 — shell & design system)

- `MatSidenav` has **no width input**: the rail width is the
  `--mat-sidenav-container-width` custom property on the container
  (inherits into `.mat-drawer`), swapped by the `.is-collapsed` class;
  and `updateContentMargins()` only fires on drawer toggle/mode
  change → the shell nudges it from an effect on the width signals
  (inside a microtask, once the DOM has the new width).
- Desktop "collapse" keeps the drawer **open** at 72 px (icons-only
  rail); binding `opened` to `!collapsed` closed the whole drawer —
  caught by the first screenshot batch, now pinned by an e2e
  width assertion.
- `mat-radio-button` host has a dead zone between circle and label →
  e2e clicks `.locator('input')`.
- Material typography tokens name `Roboto` with **no fallback** and
  the nginx image ships none → serif text. Self-host the faces in
  `frontend/public/fonts/` (Roboto variable 400–700 + Material
  Symbols) with `@font-face` + a `preload` in `index.html`.
- `angular.json` initial budget is **600 kB warn / 1 MB error** (the
  shell + Material exceed the old 500 kB warn line); the component
  -style budget measures **compiled CSS**, so moving rules into
  `styles.scss` fixes it — comment trimming does not.
- Screenshots for `docs/ui-ux/`: `tests/e2e/capture.mjs`, run via
  `docker compose --profile e2e run --rm -v
  "$PWD/docs/ui-ux/screenshots:/out" xmoney-e2e node capture.mjs`
  (the e2e image COPYs `tests/e2e/` — rebuild it after editing the
  capture script or the spec).
- The top bar's global-search provision is **gone** (phone
  feedback: a dead text box, then its icon toggle — removed
  outright). The shell keeps only nav, crumbs, theme and settings;
  `shell.search*` i18n keys were deleted with it.

## Frontend pitfalls (Task 007 — transactions register)

- Angular Material 21 has **no `MatMenuDivider` export**: a menu
  divider is `MatDivider` from `@angular/material/divider` rendered as
  `<mat-divider />` **inside** `<mat-menu>` (its styles target
  `.mat-mdc-menu-panel .mat-divider`).
- happy-dom does **not** fire implicit form submission on a submit
  button click: a dialog add-button must be
  `type="button" (click)="add()"`, never `(ngSubmit)` — vitest stayed
  green while the browser would not have posted.
- After a page reload/re-render, captured button element refs go
  **stale** (pagination test): re-query through closures
  (`const prev = () => …`), never hold the `MatIcon` element.
- Typed i18n again: `'transactions.status.' + status` is a compile
  error — route through `statusLabel(status)` with
  `as TranslationKey`; same trap as the accounts page.
- ETL re-run policy (ADR-018): the transaction upsert's conflict
  clause **never touches `status`** — the DEFAULT `'uncleared'` seeds
  inserts and user markings survive re-runs.
- The register's ordering is pinned in SQL:
  `(t.date IS NULL), t.date DESC, t.id DESC` — the single NULL-date
  row sorts last; the 2028-dated giroconto rows are **not** TRN_XFER
  pairs (their `transfer` null is correct, verified against the real
  DB).

## Frontend pitfalls (register responsiveness — follow-up)

- CDK 21's `cdkDropListOrientation` is an **input alias on
  `CdkDropList`**, not a separate directive: importing
  `CdkDropListOrientation` into the component `imports` array is
  NG1010 ("imports must be an array…") — the template attribute
  `cdkDropListOrientation="horizontal"` alone is correct.
- Playwright's `locator.dragTo()` is a **single mouse jump** and CDK
  never crosses its drag threshold: the e2e column-reorder test
  drives `page.mouse.move/down/move(steps)/up` manually instead.
- Narrow viewports: the register table needs a scroll wrapper
  (`.table-scroll` + table `min-width: 760px`) — without it the
  columns squash and dates wrap one character per line on a phone.
- Column order persists via
  `persistedSignal<RegisterColumn[]>('transactions.columns', …,
  { validate: isColumnOrder })`; the validator requires **all six**
  canonical columns (length + membership ⇒ permutation), so a
  hand-built "permutation" with a duplicate and a missing column
  fails — build it with `reorderColumns(...)` in tests.
- The register toolbar has **no «Filtri» label and no search
  toggle**: the memo search is a plain always-visible filter and
  the toolbar's buttons (column reset / clear) live in
  `.toolbar__actions` (`flex-basis: 100%` — their own row, pinned
  by an e2e bounding-box probe). An earlier hide-while-unused
  toggle for the memo box was removed on user request.
- Full-width toolbar filter = `flex: 1 1 100%` on the
  `mat-form-field` **plus** `width: 100%` on `.mat-mdc-form-field-flex`
  / `.mat-mdc-text-field-wrapper` — the host alone leaves the MDC
  wrapper at content width.
- The memo sub-line's gutter cell needs `td.memo-row__gutter`
  (two classes) to override `.memo-row td`'s padding: a bare
  `.memo-row__gutter` loses on specificity.

## Frontend pitfalls (Task 015 — institution icons)

- `[style.--custom-prop]` bindings work, but build the `url('…')`
  **string in a TS computed** (`maskUrl`): nested quotes inside an
  inline template are an NG5002 parser error.
- The mask tint is `[style.background-color]` on the inner `.inst-mask`
  span; the chip host keeps `--xmoney-surface` + border so both themes
  stay legible. happy-dom keeps hex colours verbatim (no `rgb()`
  normalisation) — vitest asserts hex literals.
- A **bare attribute** on a signal boolean input (`decorative`) is a
  TS2322 string→boolean error: always `[decorative]="true"`.
- JSON registry import needs `"resolveJsonModule": true` in
  `frontend/tsconfig.json`.
- Playwright: `expect(locator.evaluate(...))` does **not** auto-await
  the promise for `toContain` ("received is not iterable") — `await`
  the evaluate result first, then assert.
- The e2e gallery grid expects **24 cells** (23 registry institutions
  + 1 fallback): a registry edit shifts that count.
- Two registry copies on purpose: `docs/reference/xmoney-bank-icons/
  registry.json` (provenance, frozen) and
  `frontend/src/app/core/bank-registry.json` (the live one — the
  PosteClik aliases were added **here**). Extend the package, re-copy.

## Frontend pitfalls (Task 016 — entity icons)

- **`HTMLSelectElement.valueAsNumber` does not exist** in the e2e
  image's Chromium: a gallery size select driven by it set the
  signal to `undefined` (the controlled `[value]` binding then
  emptied the select). Parse `value` through a typed component
  method (`setEntitySize`) instead.
- A **backtick inside an HTML comment** of an inline component
  template ends the template literal (badge comment) — keep
  commented prose out of `template:` strings.
- happy-dom **lowercases colour keywords**: `currentColor` comes
  back as `currentcolor` (hex stays verbatim) — assert
  `.toLowerCase()` for keyword colours.
- `$icon-sizes` in `_tokens.scss` is a **unitless** map (16/20/…):
  the component writes `[attr.data-size]="size()"` (unitless), and
  the mixin appends `px` — a `16px` map value would never match the
  attribute.
- The entity/pictogram vs ligature vs logo split (D13): `xm-icon`
  = semantic entity ids (`navigation:accounts`, never file paths);
  Material ligatures stay for UI actions/empty states/brand mark;
  `xm-institution-icon` = logos. `nav-items.ts` icons are now
  entity ids; the `.nav-icon` class on `<xm-icon>` keeps the shell
  e2e assertion alive.
- Two registry copies again (bank pattern):
  `docs/reference/xmoney-entity-icons/registry.json` (provenance,
  frozen) and `core/entity-registry.json` (live). The e2e gallery
  grid expects **136 cells** — a registry edit shifts that count.

## Frontend/backend pitfalls (per-account icons — Task 016 follow-up)

- The e2e volume keeps **every run's accounts**: a name-filtered row
  lookup must take `.last()` (or the icon condition), or an older
  same-named row from a previous run wins.
- happy-dom normalises `type="color"` input values to **lower case**
  (`#009EDC` → `#009edc`); assert case-insensitively.
- A **closed `mat-select` renders its panel lazily**: `mat-optgroup`
  elements are not in the DOM until the select opens — assert the
  sections through the component instance and the option through the
  opened overlay.
- The backend Docker image must be **rebuilt** after Rust changes
  (`docker compose build xmoney-backend`): a restart alone serves the
  stale binary and the new columns silently disappear from the JSON
  (the e2e then reads `undefined` for `icon_color`).
- The account icon picker offers **bank logos** (user feedback: the
  entity catalogue was "generiche tutti"); `icon_id` stores a
  bank-registry id, and rows render `<xm-institution-icon>` for bank
  ids while falling back to `<xm-icon>` for the kind default and for
  entity ids stored before the feedback round.
- The **white glyph chip** (user feedback «sfondo bianco ai glifi»):
  the mode-independent token `--xmoney-glyph-chip` (`#ffffff` in both
  themes) is the badge surface behind the glyphs — `xm-icon`'s `chip`
  input and the institution `.inst-chip`/`.inst-logo` backgrounds.
  The chip class lands on the `<xm-icon>` **host**
  (`xm-icon.xm-icon--chip`) while `.xm-icon` is the inner span:
  selectors must be tag+class, `.xm-icon.xm-icon--chip` matches
  nothing (vitest caught it).
- The accounts table has **no `thead`**: each currency `<tbody>`
  opens with the subtotal row then `tr.head-row` (user decision:
  subtotal first). The register's column-drag e2e queries
  `thead th.draggable-col` on the **transactions** table — don't
  "fix" it against the accounts page. The 14 px institution chip
  next to a name renders only while `icon_id === null`.
- Migration `0004_account_icons` adds `accounts.icon_id`/`icon_color`
  (both nullable, stored verbatim — the catalogues are frontend-only);
  the ETL upsert's explicit column list leaves them untouched on
  re-runs (same policy as `status`, ADR-018). `AccountInput`'s new
  fields are `#[serde(default)]` so pre-feature clients keep working.

## Frontend/backend pitfalls (Task 008 — categories & payees)

- **The e2e stack serves the real `data/money.sqlite`**, not the
  integration-test fixture: the owned DB carries 346 categories
  (roots `REDDITO`/`SPESA`, `Alimentari` two levels down) and 203
  payees. The fixture's tidy names (`Alimentari` root,
  `Supermercato`, `Stipendio`, SIC 5411) exist only in
  `tests/fixtures/money_test.sqlite` (cargo tests). Write e2e
  assertions against the real tree.
- **The e2e volume accumulates every run's rows**: the categories
  e2e creates uniquely-named rows and takes `.last()`; the ETL
  reconcile row-count checks count `accounts`/`categories`/`payees`
  with `WHERE source_id IS NOT NULL` (etl.rs) or the user-created
  rows break the verdict — this was the failing-then-passing e2e run.
- **HttpTestingController traps** (categories spec): `forkJoin`
  cancels the pending siblings when one request errors — flush the
  SIC request **before** the failing payees request; a custom status
  needs `statusText` too
  (`flush(null, {status: 204, statusText: 'No Content'})`); a
  throwing flush **removes** the request, so a later `vi.waitFor`
  reports "found none" and masks the real error; the 409 error path
  only notifies (no reload) — do **not** `flushAll` there.
- **The confirm dialog's content needs a change-detection tick**:
  `fixture.detectChanges()` after the delete click, before querying
  the overlay (vitest); in the browser the overlay is fine.
- **`ng test` has no `-t`**: use `--filter='<regex>'` (and `--include`
  for file globs).
- **mat-checkbox hosts have the same dead zone as radio buttons**:
  e2e clicks `page.locator('[data-testid="X"] input')` and uses
  `.check()`/`.uncheck()`.
- **The e2e sidebar nav count is 10** (9 main sections + database
  explorer + UI gallery; Task 008 added the categories item) — and
  `app.spec.ts`'s vitest nav count is 11 (the gallery link too).
- **smoke.sh JSON probes with apostrophes**: a category name with
  `'` breaks `sh -c "echo '$var' | grep …"` (unterminated quoted
  string) — pass the payload through `env DATA="$var" sh -c
  'printf "%s" "$DATA" | grep …'` instead.
- Migration `0005_categories_payees` rebuilds `categories`/`payees`
  (nullable `source_id`, `payees.hidden`) and adds `sic_codes`;
  `schema_version` is 5. The ETL: `hidden = MAX(hidden,
  excluded.hidden)` monotonic, `sic_codes` wholesale re-sync,
  user-created rows untouched. Delete-in-use is `Error::Conflict` →
  code `in_use` → HTTP **409**; the conflict message names the
  references. `categories.level` is recomputed by a recursive CTE
  after every create/parent-move; a subtree parent is rejected (400).
- The `/categories` page patterns: search switches the table to a
  **flat filtered list** (expand buttons hide while searching);
  show-hidden is `persistedSignal<boolean>('categories.showHiddenPayees',
  false)` (localStorage JSON `'true'`/`'false'`); the SIC table is
  read-only; deletes confirm through D11 and render the 409 as a
  named snackbar (it/en).

## Frontend/backend pitfalls (Task 009 — reports & dashboard)

- **One SQL, two consumers**: `ANNUAL_AGGREGATES_SQL`
  (`xmoney-persistence/src/owned.rs`, `pub(crate)`) backs both
  `GET /owned/reports/annual` and the etl.rs reconcile step 3 —
  edit the constant once, never inline a copy (the reconcile would
  drift from the endpoint silently).
- **Money's sign convention**: `expenses` sums negative amounts and
  stays ≤ 0; `income` positive; `net` the raw sum. Do not re-sign
  in the backend — parity with `v_RENDCONTO_ANNUALE` matters.
- **TestBed + `routerLink` needs `providers: [provideRouter([])]`**
  (NG0201 "No provider found for `ActivatedRoute`") — hit in the
  overview spec once the financial card got its deep link.
- The overview's `forkJoin` now has **four** requests (health, info,
  annual, accounts): grab **all four** handles before flushing any
  (the cancelled-sibling trap again), and flush the failing one
  last.
- `xm-amount` with `[currency]="null"` renders a plain decimal with
  the apostrophe regrouping ("46'350,24") — the annual/portfolio
  figures are unconverted sums, so null currency is correct, not a
  missing binding.
- The e2e stack serves the **real** `data/money.sqlite` and the
  volume accumulates rows: assert annual/balance **shapes**
  (`/20\d\d/`, digit counts), never the exact figures. The 2027/
  2028 giroconto rows are not `TRN_XFER` pairs, so they count in
  the annual aggregation (verified against the real DB).
- The `placeholder.reports`/`placeholder.reportsNote` i18n keys and
  the `'reports'` member of `PlaceholderSection` are **kept** after
  the page shipped (precedent: accounts/transactions keys).
- `String(...)` is not a template global (TS2339) — the year
  interpolation goes through `t('overview.financialYear', { year:
  report.year.toString() })`; template i18n-key concatenation is
  the TS2345 trap again (kind route through `kindLabel`).

## Backend pitfalls (Task 010 — schedule)

- A migration rebuild must copy **every** column of the rebuilt
  table: `0006_recurrences` initially dropped `transactions.status`
  (the 0003 column) from the copy list and broke 9 tests at once.
  The four 0001 `transactions` indexes die with the table and must
  be recreated verbatim (0002/0005 rebuilt tables without indexes).
- **The ETL reconcile is provenance-aware for `transactions`** (like
  accounts/categories/payees): `rows/transactions` counts
  `WHERE source_id IS NOT NULL`, the balance check's join carries
  `AND t.source_id IS NOT NULL`, and the annual parity uses
  `ANNUAL_AGGREGATES_SQL_MIGRATED` — a recorded occurrence (the
  first user transaction) otherwise flips `report.ok` false on the
  next run (the e2e volume accumulates). The shared SQL's head/tail
  split is **macros**, not consts: `concat!` takes literals only.
- The occurrence grid: `materialize_occurrences()` is called by the
  read endpoints **and** the ETL backfill; the per-rule cursor
  `materialized_until` advances over every considered date, so a
  moved/skipped due date is never resurrected. Window: −60 d /
  +365 d (`MATERIALIZE_LOOKBACK`/`HORIZON`), `MAX_GRID_STEPS` 2000.
- `Option<i64>` query params 400 on an **empty string**
  (`?account=`) — same as every other filter endpoint; probes and
  tests must pass a real id or omit the param.

## Frontend pitfalls (Task 010 — schedule page)

- The register's «Rendi ricorrente» deep link passes the row's
  fields as **query params** (no per-id GET exists); the schedule
  page reads `route.snapshot.queryParamMap` at field-init and opens
  the prefilled dialog after its 5-request `forkJoin` load (guarded
  by a `prefillOpen` flag).
- vitest: `TestBed.overrideProvider` fails after instantiation —
  drive query params through a module-level mutable `routeParams`
  object read by the ActivatedRoute provider's `useValue`. The
  persisted `schedule.showRecorded` toggle needs
  `fixture.detectChanges()` + `TestBed.flushEffects()` before the
  localStorage write-back assertion (the ADR-017 pattern — the
  categories spec got away without it, this one did not).
- `MatDialog` overlay content renders into `document.body`: query
  the dialog through `document.querySelector`, never the fixture
  root; mat-select panels are lazy in happy-dom (set controls via
  a component-instance cast).
- e2e: the volume keeps every run's recorded/skipped occurrences —
  a `.first()` row lookup must filter for the action button
  (`filter({ has: page.getByTestId('schedule-record') })`), or an
  earlier run's `recorded` (hidden) / `skipped` row wins.

## Frontend/backend pitfalls (Task 011 — budgets)

- **Material 21's `<mat-error>` only projects when the control is
  in its error state**: the form-field switches on
  `_getSubscriptMessageType()`, which returns `'error'` only when
  `_control.errorState` — and `errorState` comes from
  `_ErrorStateTracker` + the default `ErrorStateMatcher`
  (`invalid && (touched || submitted)`). A **validator-less control
  never reaches errorState**, so its `mat-error` never renders (the
  budget dialog's `end` field stayed silent while the item dialog's
  identical shape worked — Angular 21 converts the **native `min`
  attribute into a `min` validator**, proving the mechanism). A
  cross-field rule needs a real `ValidatorFn`, and `save()` must
  re-run it (`updateValueAndValidity({emitEvent: false})` +
  `markAsTouched()`) because a control's validators only rerun on
  *its own* edits — a later `start` edit would leave a stale `end`.
- `xm-amount` wraps its interpolation in whitespace: assert
  `textContent?.trim() === '—'`, never the raw text.
- The dialog save click only *schedules* the API call (afterClosed →
  subscribe): wrap the POST/PATCH `expectOne(...).flush(...)` in
  `await vi.waitFor` (the D11 family again).
- **smoke.sh probes numeric values** with the pattern ending at the
  colon — `env DATA="$json" sh -c 'printf "%s" "$DATA" | grep -q
  "\"monthly\":"'"` (the string-value idiom `"key\":\"` never
  matches a number; a stray extra `"` opens an unterminated quote
  that swallows following lines → "DATA: unbound variable").
- The budget page's period note (`budget-period-note`) renders
  **only inside the rows-exist branch** — the e2e «mesi» assertion
  belongs after adding a plan line, not after selecting an empty
  budget.
- ETL policy (ADR-022): the budget row is **seed-once**
  (`ON CONFLICT(source_id) DO NOTHING`) while `budget_items`
  re-sync wholesale; the variance query is per-`category_id` (no
  roll-up) and `variance = actual + planned` — positive means
  within budget (Money's sign convention).

## Frontend/backend pitfalls (Task 012 — investments)

- **`HttpTestingController.expectOne` CONSUMES** (Angular 21):
  `match()` splices each matched request out of `open` — grabbing
  the same pending request twice throws "found none", and the
  throwing `afterEach(http.verify())` skips the TestBed reset,
  cascading "Cannot configure the test module when the test module
  has already been instantiated" into every later test. Grab each
  request **once** (a load helper that returns the handle the test
  asserts on beats a second body-level grab).
- **`getComponent` is not a named export** of `@angular/core` 21.2
  (only in the `ng` namespace): drive dialogs through the DOM —
  click the `mat-select` trigger, click the `mat-option` in the
  overlay; plain inputs via `.value` + `input` events; protected
  forms via `fixture.componentInstance` casts.
- **A Playwright locator's `.locator()` matches descendants, not
  the element itself**: when `data-id` sits on the row `<tr>`,
  `rows().locator('[data-id="…"]')` never matches — use
  `page.locator('[data-testid="observation-row"][data-id="…"]')`.
- **smoke.sh's probe pattern must END with a bare closing `"`**:
  `sh -c 'printf "%s" "$DATA" | grep -q "\"key":"'` — an escaped
  `\"` before the closing `'` leaves the dash double-quote
  unterminated ("Syntax error: Unterminated quoted string").
- The real DB's `SOQ` quantities are **all 0.0**: the portfolio's
  cost column is null on the live stack (proportional allocation
  needs a non-zero total) — e2e asserts shapes, never figures.
- Migration `0008_investments` (schema version 8): `securities`
  gains `watchlist`/`maturity_date`/`coupon_rate` via ALTER; new
  `positions`/`price_observations`/`investment_details`/`fx_rates`.
  **Quantities are REAL, prices/commissions ×10000 minor integers**
  (ADR-023). `GET /owned/portfolio?as_of=` requires the param. The
  five ETL families re-sync wholesale; the reconcile's `rows/*`
  checks cover them.

## Frontend/backend pitfalls (Task 013 — auth)

- **Axum `nest` strips the prefix**: the `require_auth` middleware
  inside `nest("/api/v1", …)` sees `/health` and `/auth/…`, not the
  full URIs — the open-path check is written against the stripped
  path (the first 401 of the task).
- **OnPush + a plain field never dirty the view**: setting
  `componentInstance.password` in a spec left the `[disabled]`
  binding stale (the click landed on a disabled button, "found
  none"). The login password is **signal-backed behind a
  getter/setter facade** for ngModel — same family as the ADR-017
  component-effect trap.
- happy-dom's **no implicit form submission** (Task 007 trap,
  again): the login button is `type="button"` + `(click)`, never a
  submit button with `(ngSubmit)`.
- `persistedSignal` write-back needs `TestBed.flushEffects()`
  before storage assertions (ADR-017 family); seeding a fake
  `UiStorage` must happen **inside** the spec's `setup()` (a seed
  parameter), before the first injection — seeding an already-
  assigned storage writes the previous test's instance.
- `provideRouter([])` + `router.navigate(['/login'])` rejects
  (NG04002 unhandled): register a login stub route in the spec's
  router (and stub `navigate` itself in the login spec).
- ngModel's **model→view sync lands a tick later**: the
  "field cleared" assertion needs `vi.waitFor`.
- e2e: the auth test registers a **second** `addInitScript` (after
  the session seed — scripts run in registration order) guarded by
  a sessionStorage flag, so the post-login navigation does not wipe
  the session the login persisted; the 24 raw `page.request` calls
  carry the bearer via an `authHeaders()` helper.
- `smoke.sh`: the token is fetched once and `curl` is overridden as
  a **shell function** attaching the bearer (`command curl` inside
  stays the real binary) — every existing probe works unchanged in
  both auth modes.
- Material 21: the flat button is `<button mat-flat-button>` (the
  `MatButton` directive) — a `<mat-flat-button>` element is
  NG8001/NG8113. utoipa 6: `__path_auth_*` imports **and** the bare
  names in `paths()` (known pattern).

## Backend/frontend pitfalls (Task 014 — backup & restore)

- **`split_once` yields the part AFTER the delimiter**: the first
  `is_backup_name` matched `(stamp, ".sqlite")` against
  `rest.split_once(".sqlite")` — the second element is the empty
  tail, never the suffix, so every name was rejected (the list
  stayed empty while the file existed). Use `strip_suffix`. The
  unit tests in `backup.rs` caught it; keep them when touching the
  name pattern.
- **The backup stamp comes from SQLite's clock**
  (`strftime('now')`, UTC): two backups inside the same second
  share one name (the second overwrites). The prune test writes
  its "existing" files directly instead of racing the clock.
- **smoke probes that must reach the handler carry the bearer**:
  with the Task 013 gate on, `command curl` (no token) 401s at the
  auth guard before the backup name validation runs — the bad-name
  probe uses the overridden `curl` function.
- **Two snackbars in flight (e2e)**: the «Backup creato.» container
  is still exiting when «Database ripristinato.» appears — a bare
  `locator('mat-snack-bar-container')` is a strict mode violation;
  `.filter({ hasText: … })` instead (the accounts e2e waits the
  snackbar out; here the filter is cheaper).
- **`takeUntilDestroyed(this.destroyRef)` everywhere in the
  settings component**: `loadBackups()` is re-invoked from
  subscribe callbacks (post-backup reload) — the no-argument form
  throws NG0203 there (Task 006 lesson, again).
- The `/backups` volume follows the `/owned` pattern exactly:
  pre-created + `chown 10001:10001` in `docker/backend/Dockerfile`,
  named volume `xmoney-backups` in compose, `XMONEY_BACKUP_DIR` /
  `XMONEY_BACKUP_KEEP` passthrough. A fresh named volume inherits
  the image's directory ownership — no sudo on the Jetson.

## Backend pitfalls (issue #1 — empty first run)

- The source SQLite is now **optional**: `AppState.service/domain` are
  `Option`, the `require_service()`/`require_domain()` helpers answer
  `Error::SourceMissing` → code `source_missing` → **409**; `/health`
  stays `ok` with a `source: absent` check. Source resolution in
  `main.rs`: `XMONEY_GENERATED_DB_PATH` (`/source/money.sqlite`, the
  `xmoney-source` named volume — import output) wins, then the legacy
  `XMONEY_DB_PATH` (`./data` bind), then absent (no exit(1)).
- Migration `0009_currencies_write` (schema version **9**): `currencies`
  rebuilds with nullable `source_id`. `OwnedAccount` exposes **two**
  currency identities — `currency_id` (the source handle, Task 006
  round trip) and `currency_owned_id` (owned `currencies.id`, the
  writable vocabulary for XMoney-created currencies).
  `AccountInput.currency_id` resolves owned id **or** handle (handle
  wins ties); the ETL assigns autoincrement ids, so in the real DB
  owned id == `hcrnc` (handles 1..N) but not in the fixture.
- `TransactionInput`/`CurrencyInput` Option fields are
  `#[serde(default)]` — without them a partial body 422s (axum Json
  rejection) instead of reaching the handler's 400.
- The api tests build a sourceless router with `sourceless_app(tag)`
  (fresh owned DB at a `process::id()` path, `service/domain: None`);
  `fresh_app(tag)` keeps its own tag — same race family as Task 006.

## Frontend pitfalls (issue #1 — empty first run UI)

- `OwnedAccount.currency_owned_id` is a **required** field in
  `models.ts`: every spec that hand-builds an `OwnedAccount` fixture
  (accounts, overview, transactions, investments, reports, schedule,
  api.service) must carry it or vitest fails TS2322 (the helper's
  `...overrides` spread does not hide the missing default).
- `FormControl<string>(…).value` is `string | null` — `(x.value ?? '')
  .trim()` before any string op (TS2531 "Object is possibly 'null'" in
  the transaction dialog's save()).
- **The e2e backup test cannot count rows**: the backups volume hits
  the `XMONEY_BACKUP_KEEP` (10) cap and prunes on every new backup —
  `rows.count()` stays flat. Poll the **newest row's name**
  (`rows.first().getAttribute('data-name')`, `.not.toBe(prev)`) —
  timestamp names sort newest-first, cap-independent.
- **Schema-version probes go stale with every migration**: commit A
  (0009_currencies_write) broke `smoke.sh` ("schema version 8") and
  the e2e owned-snapshot test (`toHaveLength(8)`). Bump both together
  with the migration.
- The register's memo filter applies on **Enter** (`applyFilters()`),
  not per keystroke; the memo renders in the sibling `tr.memo-row`,
  never inside `tr.transaction-row` — an e2e row lookup that filters
  by memo text must filter the rows then take `.first()`, and the
  unique-memo timestamp keeps accumulated-volume runs apart.
- `docker run -v "$PWD/frontend:/w"` in the **main session** follows a
  drifted cwd (the tool's cwd survives `cd`s between calls): a wrong
  `$PWD` silently mounts an empty dir and `npx ng test` dies with
  "could not determine executable to run". Mount absolute paths.
- `scripts/smoke.sh` has no execute bit on this box — run it as
  `bash scripts/smoke.sh`.

## Tooling pitfalls (issue #1 — mny-helper spike)

- `tools/mny-helper/MnyHelper.java` is the **source of truth** — the
  jar (`tools/mny-helper/build/`) is gitignored and rebuilt by
  `scripts/build-helper.sh` (temurin:17-jdk Docker stage). Runtime
  classpath: helper jar + `tools/lib/jackcess-5.0.4.jar` +
  `tools/lib/jackcess-encrypt-5.0.2.jar` + the repo's existing
  `bcprov-jdk18on-1.78.jar` (probed compatible with encrypt 5.0.2 —
  no second BC jar). The old jackcess 4.x jars stay for DumpMoney.
- **temurin images have no `sh`** → every run needs
  `--entrypoint /usr/bin/bash`; the JRE image has **no python3**
  (host-side `python3 -I` for JSON checks). Container-written files
  are root-owned → chown `$(id -u):$(id -g)`.
- **Jet4 create() charset trap**: the Jackcess `empty.mdb` template's
  system catalog (MSysObjects) is **UTF-16LE** (the Jet4 default) —
  `.setCharset(UTF_8)` makes `DatabaseBuilder.create()` fail with
  "Did not find required parent table id". Do NOT set a charset.
- **Jackcess 5 read-back types shrink/differ from the write types**:
  LONG→`Integer` when it fits, MONEY→`BigDecimal` scale 4,
  SHORT_DATE_TIME→`LocalDateTime`, BINARY→`byte[]` (reference
  compare fails), BOOLEAN→`Boolean`, DOUBLE→`Double`. Comparisons in
  tests must go through BigDecimal.compareTo / Arrays.equals /
  Number doubleValue.
- **Passwords**: Jackcess does not verify Jet/MSISAM-legacy passwords
  at open — the stored password (`getDatabasePassword()`) is
  compared **case-insensitively** (papa.mny stores `GDIF`, the user's
  working `.mny-pw` is lowercase `gdif`). Empty-provided vs
  stored-non-empty stays strict ("password richiesta"). The password
  is the **first stdin line**, never argv/env/logs/disk.
- **`Table.getRowCount()` can be stale** on real files (papa TRN:
  metadata 12,983 vs 12,988 iterated; XPAY 201 vs 203) — export
  records both `rowCount` and the iterated `exported` count plus a
  warning; count rows by iteration, never trust the metadata.
- Fixtures: `tests/fixtures/money_test.mny` (plain) +
  `money_test_pw.mny` (password `money-test`), V2000 Jet4, 475,136 B
  each, 18 tables / 51 rows, generated by `make` (self-verifying)
  with the REAL column lists of `tools/build/schema.json` and the
  dataset of `scripts/make_test_db.py`. The golden export
  `tests/fixtures/money_test_export/` is the ungated contract for
  the Rust source builder. `papa.mny` (gitignored) is the real-file
  reference: MSISAM, 60 tables / 19,954 rows.
- `eclipse-temurin:17-jre` publishes linux amd64/arm/arm64/ppc64le/
  s390x **and windows amd64** — one toolchain covers every target
  edition of issues #1–#2 (verified with `docker manifest inspect`).

## Backend pitfalls (issue #1 — import service, commit E)

- **Gated tests need a JRE in the container**: the helper tests
  (`xmoney-import` lib, `xmoney-api` tests/api.rs import suite)
  check `helper_available()` — jar exists (gitignored, built by
  `scripts/build-helper.sh`) **and** `java -version` succeeds — else
  `eprintln!("skipping: …")` + return. Plain `rust:1-bookworm` runs
  skip them; the JRE-augmented run
  (`apt-get install -y -qq openjdk-17-jre-headless` inside the
  container) executes them. Both runs must stay green (145 tests
  each once commit E lands).
- **The helper's format vocabulary is UPPERCASE** (`MnyHelper.family()`
  → "JET4"/"MSISAM"/"JET3"/"ACE"), while `format::DatabaseFamily`'s
  serde/Display is lowercase — `as_str()` bridges them. Comparing
  `serde_json::to_string(&DatabaseFamily::Jet4)` to "jet4" fails (the
  JSON string keeps its quotes).
- **Container recreation loses `/tmp`** (and the in-memory job
  store): `docker compose up -d` after a backend rebuild wiped the
  fixture copied with `docker compose cp` — re-copy before probing.
  The named volume `/imports` **does** persist: stale staging dirs
  outlive the jobs that created them (404 on the job, dir swept by
  the 24 h TTL).
- **`sic_codes` reconcile is namespaced through its category FK**
  (ADR-027 updated): the upserts run with the same offset
  immediately before the reconcile, so a shared SIC code points at
  this run's categories at check time. Unfiltered it counted the
  whole union — the live stack's real import failed the fixture
  import's check exactly there (`rows/sic_codes` source 3 vs owned
  128).
- **utoipa 6 `request_body` keys**: `item_schema`, `example`,
  `examples`, `encoding(...)`, `extensions(...)` — there is **no**
  `content_description` (and a failing macro silently swallows the
  fn, producing spurious unused-import warnings elsewhere).
- **`File::options().write(true).open(dir)` is EISDIR**: a
  read-only `File::open(dir)` suffices for `set_modified` (the
  sweep unit test).
- **Multi-arch runtime needs the JRE copied in**: the backend
  image's helper stage is `eclipse-temurin:17-jdk` (javac +
  `jar cf`), the runtime adds `COPY --from=eclipse-temurin:17-jre
  /opt/java/openjdk` + the jars under `/opt/xmoney(/lib)` and
  pre-creates/chowns `/imports` 10001:10001 (the `/owned` pattern).
  The dep-cache layer's COPY list must name **every** workspace
  crate manifest — `xmoney-import` was missing and `|| true` hid it.
- **`SourceSlot` is the runtime swap**: `AppState.source` is
  `Arc<RwLock<Option<Arc<SourcePair>>>>`; confirm promotes the
  generated DB (tmp copy + rename, atomic) and publishes it — no
  restart. Tests build routers with `SourceSlot::from_optional(…)` /
  `SourceSlot::empty()`; the api import tests use
  `test_import_config(tag)` (staging/generated paths under
  `temp_dir` keyed by tag + `process::id()` — the Task 006 race
  family).

## Frontend pitfalls (issue #1 — import page, commit F)

- **A nav item moves three counts together**: the e2e sidebar count
  (`app.spec.ts` `toHaveCount(11)`), the vitest shell count
  (`app.spec.ts` — dev-only gallery link included, 12) and
  `nav-items.ts`. Adding «Importa dati» had to touch all three.
- `xm-icon` has **`entity:import`** (entity catalogue); there is no
  `navigation:import` — the nav entry uses the entity id.
- **The live stack's source is a verification artefact**: promoting the
  fixture during commit E's live check made `XMONEY_GENERATED_DB_PATH`
  win over the `./data` bind, and the e2e `POST /owned/etl` (always
  **offset 0**) then re-synced namespace 0 *from the fixture* — six
  e2e tests failed on fixture data (the 'TEST' 4-character currency,
  74 securities, a 5th watchlist row). `docker compose down` +
  `docker volume rm xmoney_xmoney-{source,owned,backups,imports}` +
  `up -d` restored the real-source baseline (the `./data` bind is a
  bind mount, never wiped).
- **`Intl.NumberFormat` throws a RangeError on non-ISO currency codes**
  (the fixture's 'TEST'): `AmountComponent` now falls back to the plain
  decimal (same branch as a null currency) — a computed that throws
  breaks the whole page's change detection (the accounts dialog never
  closed in e2e because of it).
- The backup e2e test reads the newest row's name **before** clicking:
  on a fresh volume the list is empty — guard with `rows.count() > 0`
  and let `prevNewest` be null.
- The import page's vitest spec follows the settings-spec pattern:
  `render()` flushes `GET /owned/imports` + `detectChanges()`, every
  click/flush is followed by `detectChanges()`, and the
  afterClosed-scheduled POST/PATCH flushes go inside `vi.waitFor`
  (the D11 family). `chooseFile()` defines `input.files` and dispatches
  a change event (happy-dom has no file dialog).

## Test-pipeline pitfalls (issue #2 — first CI run)

- **A GH Actions checkout has no `data/money.sqlite`** (the personal
  source database is gitignored — "never in git"): the compose stack
  came up sourceless and 33/50 e2e tests failed. `scripts/e2e.sh`
  now substitutes `tests/fixtures/money_test.sqlite` when the bind is
  missing and exports `XMY_E2E_SOURCE=fixture` (compose passes it to
  the e2e service); `app.spec.ts` gates the real-data pins behind
  `REAL_SOURCE` (tree roots SPESA/REDDITO vs Alimentari/Stipendio,
  SIC 4011 vs 5411, watchlist 4 vs 1, registry 64 vs 5, the seeded
  budget's period, pagination — the fixture's 7 rows have no second
  page, dynamic `test.skip`). Fixture mode: 49 + 1 skip; real mode:
  50/50. `smoke.sh`'s transaction-count pin is sha-conditional
  (12988 real vs 7 fixture).
- **Swapping the source file under a running stack is not enough**:
  the backend resolved the source at boot — after restoring the real
  `data/money.sqlite` the smoke ETL still failed until `e2e.sh`
  re-ran (volume wipe + restart).
- **The Windows GH runner caught a platform-named test artefact**:
  the bundled-JRE helper test staged `jre/bin/java` on every platform
  but `HelperLocations::resolve` looks for `java.exe` under
  `cfg!(windows)` — the test must stage the platform binary
  (7/8 on windows-latest until fixed).

## Test-pipeline pitfalls (issue #1 — commit G: e2e & smoke determinism)

- **`playwright.config.ts` needs `workers: 1`**: Playwright's default
  workers parallelise **across spec files** (`fullyParallel: false`
  only serialises within a file). Two files in parallel race on the
  stack's stateful volumes — app.spec's backup/restore test rolls the
  owned DB back in place (wiping a concurrent import lineage or the ETL
  rows) and import.spec's confirm promotes the source under the running
  file. First run after adding import.spec: 42/8.
- **The e2e image COPYs `tests/fixtures/*.mny` to `/fixtures/`**
  (`docker/tests/Dockerfile`) — the import spec uploads
  `/fixtures/money_test{,_pw}.mny` via `setInputFiles`. After editing
  the fixtures, the spec or the capture script:
  `docker compose --profile e2e build xmoney-e2e` (the stale-image trap
  again).
- **`list_lineages` is `ORDER BY lineage_index DESC`** — newest first:
  the e2e lookup of the latest import takes `.first()`, not `.last()`
  (49/50 until fixed).
- **`scripts/e2e.sh` is the clean-install runner** (the acceptance
  asks for isolated runs): wipes the four stateful volumes, `up -d
  --wait`, rebuilds the e2e image, runs the suite — then **restores the
  real-source baseline** (`rm /source/money.sqlite` inside the backend +
  `restart`), because the import confirm promotes the fixture source
  and smoke's ETL probes pin the real database's 12,988 transactions.
  It sources `.env` for the final health probe (the loopback-vs-
  192.168.1.65 trap). Run as `bash scripts/e2e.sh` (no execute bit).
- **smoke.sh's `"ok":true` grep was loose**: `EtlReport` serialises the
  top-level `ok` **last** (`…}],"ok":true}`), so a bare `"ok":true`
  matches an individual check — the verdict probe now anchors on
  `],"ok":true`.
- **A manual `POST /owned/etl` (always offset 0) re-syncs namespace 0
  from whichever source is promoted** — run while the fixture source is
  live it mixes fixture-only rows into ns0 (the reconcile then fails
  against the real counts). The volume wipe inside e2e.sh is the reset.

## Backend pitfalls (EPIC #3 — T03 market data)

- **The `xmone-marketdata` crate's package name is
  `xmoney-marketdata`**: `cargo test -p xmone-marketdata` says
  "cannot specify features for packages outside of workspace" — run
  `--manifest-path crates/xmoney-marketdata/Cargo.toml --all-features`
  (or the right spelling).
- **Do not add a `workspace.dependencies` entry before a consumer
  exists**: `cargo::unused_workspace_dependencies` warns on the
  manifest of every workspace command until then (desktop's
  `unused_dependencies` warning too — T04 re-adds it with the
  commands).
- **reqwest 0.12's `blocking` module is feature-gated**:
  `default-features = false, features = ["rustls-tls"]` does NOT
  include it — add `"blocking"` to the optional dep's features.
- **serde_json `Value` has no `is_str()`** (only `as_str()`); the
  MF error marker is the bare JSON string `"error"` — compare with
  `value.as_str() == Some("error")`.
- **The MF captures encode epoch-ms and volume as STRINGS**
  (`["1798416000000","2.217",…]`) — `Value::as_i64()` alone drops
  every row; the adapter's `cell_i64` accepts string or number.
- **`Amount` minor units are ×10000 in the marketdata tests too**:
  2.219 → 22_190, not 22_190_000 (the CLAUDE.md Task 002 note
  applies crate-wide).
- The desktop `Cargo.lock` is regenerated by any `cargo check` run:
  after dropping an unused path dep, re-run the check once so the
  lock normalises before committing.

## Backend pitfalls (EPIC #3 — T04, issue #7)

- **The refresh service answers `Result<T, ApiError>` directly**
  (transport-neutral): `xmoney-api`'s `blocking_app` and the desktop
  `run_app` are its blocking-pool twins (`blocking`/`run` unwrap a
  **core** `Result` — do not mix them). The join-failure code stays
  `database_error` (api) / `join_failed` (desktop).
- **AppState struct-literal field order is evaluation order**: the
  `quotes: QuoteRefreshService::unconfigured(owned.clone())` field
  must be written **before** the `owned,` shorthand move — every
  literal (4 api test sites, `main.rs`, desktop `setup.rs`) otherwise
  hits E0382 (borrow of moved value).
- **utoipa 6 derives `__path_<fn>` from the function name**: fn
  `quote_fx` → `__path_quote_fx`; `openapi.rs` needs the `__path_*`
  import **and** the bare fn name in `paths(...)` **and** the body
  types in `components(schemas(...))` (known pattern, new instances).
- **persistence `require_ref` answers `Error::InvalidParameter` →
  400**, not 404 ("unknown security 9"); only `require_listing` /
  `listing_for` are NotFound → 404. The create handler's utoipa docs
  and the api test pin the 400.
- **`FakeProvider::quote_calls()` is shared across clones** (the
  counter is an `Arc<AtomicUsize>`): a second service built from a
  cloned provider bumps the **same** counter — the TTL test asserts
  the cumulative count, not the per-service one.
- `Amount::from_currency_units(f64)` returns `Amount` (**not**
  `Result` — no `.expect`); `xmoney_persistence::Connection` is
  private (a `rusqlite::Connection` is the public type — rusqlite is
  a direct dep of `xmoney-application`); the market-data models
  (`RefreshReport`, `QuoteStatusReport`, …) live in
  **`xmoney_core::owned`** — `quotes.rs` imports them, it does not
  re-export them.
- `POST /owned/quotes/refresh` filters through **`Query`** (empty
  body): the frontend posts `{}` with the `security` param. The
  desktop command's `security` arg is a plain `Option<i64>`.
- Schema-version probes bumped 10 → 11 with migration
  `0011_market_data` (the recurring trap): `owned.rs` tests,
  `api.rs` `owned_info_endpoint` (+ `migrations[10]["name"]`),
  `smoke.sh` (+ the 0011 name probe and the two no-network endpoint
  probes), `tests/e2e/app.spec.ts`.
- The desktop command count is **85** now (issue #7 added the eight
  market-data commands; `generate_handler!` lives in `lib.rs`, whose
  doc comment said a stale 75 — bumped together with commands.rs).

## Frontend pitfalls (EPIC #3 — T05 portfolio dashboard, issue #8)

- **Angular 21 `expectOne('/url')` does NOT match a URL with query
  params**: a request `GET …/holdings/1/lots?as_of=…` is "found
  none" against the bare string. Use a predicate matcher —
  `http.expectOne((r) => r.url === '…')` (`TestRequest.url` excludes
  the params; the string form compares url + serialised params).
- **forkJoin error-state tests**: grab every handle before flushing
  and flush the **error last** — a cancelled sibling can never be
  flushed ("Cannot flush a cancelled request").
- **`translate()` in i18n.ts substitutes single-brace `{name}`** (the
  repo-wide convention): a new key written `{{n}}` leaves the outer
  braces in the output (`{2}` instead of `2`) — the portfolio keys
  were rewritten to the `{n}` style. New page keys must land in
  **both** dictionaries anyway (the `portfolio.dialog.*` block was
  initially missing → TS2345 on the template).
- **The NG5002 missing-brace pattern**: an unclosed control-flow
  `@else` chain at EOF makes the parser report "Unexpected closing
  tag div" at the final `</div>` while an HTML tag-balance checker
  says the file is fine — the missing `}` is the bug.
  `parseTemplate(tpl, {url: 't.html'})` surfaces `ast.errors`; a
  **string** second argument (`parseTemplate(tpl, 'x.html')`)
  silently returns an empty AST (Angular 21 signature change).
- **The refresh snackbar is `count + fixed label`** (`1 aggiornate ·
  1 fallite`) — the labels are plural forms; assert the rendered
  string, never a singular guess.
- **e2e holdings are empty on the real source**: the real export's
  SOQ *and* TRN_INV quantities are all zero, and the ledger replays
  the zero-quantity keys that hide the positions fallback rows — the
  Portfolio describe seeds with `POST /owned/positions` (walking the
  securities until one sticks; `account_id` omitted is fine, serde
  treats the missing `Option` as null). Assertions are shape-based:
  the e2e volume accumulates the recorded positions.
- The nav item moved the counts together (the three-count trap):
  `nav-items.ts`, the e2e sidebar count (11 → 12) and the vitest
  shell count (12 → 13).
- `portfolio.component.scss` sits at 6.5 kB against the 4 kB
  component-style **warn** / 8 kB error budget — warning-only,
  accepted (gallery precedent); the table scaffolding deliberately
  mirrors `investments.component.scss` (component-scoped copies).
- The initial bundle warning (705 kB > 600 kB) **predates** the
  page (690 kB at issue #2) — the portfolio chunk is lazy; the
  1 MB error budget holds.

## Frontend/backend pitfalls (EPIC #3 — T06 history charts, issue #9)

- **The desktop command count is 86** (issue #9 added
  `owned_portfolio_history`): the 86 `override` methods in
  `tauri-api.service.ts` ↔ the 86 names in `commands.rs`
  (`generate_handler!` in `lib.rs`) — the doc comments in
  `commands.rs:3`/`lib.rs:27` and the T04 line above ("85") bump
  together. A naive `grep -c "invoke("` reads 0 (the service uses
  `this.call`) and a flat `generate_handler!` extraction overcounts
  (multi-line call sites put the name on its own line).
- **TS4111 (`noPropertyAccessFromIndexSignature`)**: building the
  Tauri args object — `args.account` on a `Record<string, unknown>`
  is a compile error; bracket access (`args['account'] = account;`)
  is the pattern (the `private call` helper is untouched).
- **The chart component's inputs are `readonly`**
  (`input.required<readonly ChartSeries[]>()`,
  `input<readonly ChartMarker[]>([])`) and `valueOf` must be
  **protected** (the template reads it — TS2341 on private).
- **`buildPath`'s gap rule needs the run reset**: after
  `runs.push(d)` in the null branch, `d = ''` — without it the
  pre-gap run duplicates into the post-gap run (the spec caught
  three `M` commands where two were expected).
- **The investments spec's reload sites all flush two requests**:
  `loadObservations` is a forkJoin of the observations **and** the
  per-security investment-transactions; every reload path (switch
  security, price dialog, delete) flushes both. The url-only
  predicate `(r) => r.url === '…'` matches the global **and** the
  per-security request — `flushLoad` grabs the parameterless global
  handle first, so a later predicate flush gets the per-security
  one (the `expectOne`-consumes family).
- **The period keys are i18n literals** (`period1w`…`periodmax`,
  both dictionaries): `'portfolio.chart.period.' + key` in a
  template is the TS2345 trap again. The labels are the compact
  codes the issue itself uses (1W/1M/3M/6M/YTD/1Y/5Y/Max) — eight
  word-form labels would wrap the pill row.
- **The period set is eight keys** (`1w/1m/3m/6m/ytd/1y/5y/max`,
  `PERIOD_KEYS` + `isPeriodKey` membership validator): the e2e
  pins `toHaveCount(8)` and the first pill's persisted value
  `'"1w"'`; the default `'6m'` stays valid across a storage written
  by an older build (membership, not position).
- **The maximum period omits `from` end-to-end**:
  `PortfolioHistoryQuery.from` is `Option<String>` (None = the
  coverage start, resolved in persistence as the MIN of the
  security-transaction and observation dates, falling back to
  `to`); the api handler's param and the desktop command's arg are
  `Option<String>`; the frontend's `periodRange` returns
  `from: null` for `'max'` and both services omit the key/param.
  `PortfolioHistory.from` in the response is always the **resolved**
  date.
- **smoke.sh's probe tails**: the pattern's opening `"` must be
  closed by a **bare** `"` before the closing `'` —
  `sh -c '… grep -q "\"key\":` + `"` + `'`. An escaped `\"` right
  before the `'` leaves the dash double-quote unterminated
  ("Syntax error: Unterminated quoted string" — the `check` helper
  swallows it into a FAIL). When the quoting looks right but the
  probe fails, `od -c` the line.
- **Budget state after T06**: the initial bundle warns at 707 kB
  (pre-existing, the portfolio chunk is lazy) and
  `portfolio.component.scss` at 7.63 kB compiled against the 4 kB
  warn / 8 kB error — warning-only, accepted (the gallery precedent).
  Vitest is at **319** tests (30 files).

## Capture/screenshot pitfalls (EPIC #3 — T07, issue #10)

- `capture.mjs` lives under `tests/e2e/`: the e2e image **COPYs** it —
  `docker compose --profile e2e build xmoney-e2e` before every capture
  run, or the run silently uses the stale script (the spec trap, again).
- **The portfolio chart sums comparable positions only** (value ∧ cost ∧
  converted): observations on a cost-less row (positions without a buy
  transaction — the real ledger's quantities are zero) never move the
  line. `seedSynthetic` therefore seeds every security whose holdings
  row carries `cost !== null`, and the held-walk stays the clean-volume
  fallback (the honest empty chart).
- `shot()` is a viewport screenshot: anything below the fold needs
  `scrollIntoViewIfNeeded()` on its section or `{ fullPage: true }` —
  the first investments capture was the top of the page without the
  chart.
- The per-security chart's x-domain is stretched by a single old ETL row
  (the ticks crowd at the right edge): the capture always selects the
  seeded security, whose path is purely synthetic.
- Repeated capture runs re-POST the same observation dates (manual
  entries carry no UNIQUE constraint): identical prices ⇒ identical
  chart, but the e2e volume keeps accumulating (shape-based assertions
  everywhere, as always).

## Issues #11–#40 batch (post-EPIC #3)

- Master plan: `docs/plans/issues-11-40-plan.md` — wave order,
  dependency analysis and per-issue notes. New labels: `p0`/`p1`/`p2`
  (priority), `epic`, `windows`, on top of the `ai:*` workflow states
  (no auto-close protocol: #1–#10 stay open as registry).
- Probed source facts (2026-12-29): `CT` = **1 row** (`hct = 0`),
  `PMT`/`AUTO`/`TAXLINE` **empty**, `CAT.hct` constant `0`,
  `CAT.lConcept` 35 distinct / `CAT.lType` 5 distinct values —
  candidates for #28 (groups) and #30 (classification), **confirmed**
  by both (#28 ADR-034, #30 ADR-035); `TAXLINE` empty is what #31
  (tax view) will document as honest-empty.
- `POST /owned/securities` **exists** since issue #38 (the write path
  + the ETL re-sync policy that spares `source_id IS NULL` rows —
  see the #38 pitfalls section below).
- Account currency resolution (`owned.rs` create/update):
  `WHERE source_id = ? OR id = ? ORDER BY (source_id = ?) DESC` —
  **handle wins ties**; the account dialog sends the owned id
  (#37 hypothesis territory — reproduce before theorising).
- **Issue #37 (currency create/assign) is resolved**: Web reproduced
  working (both paths); the gaps were the acceptance criteria's
  error-handling ones, now fixed:
  - `create_currency` rejects duplicate names (trim +
    `COLLATE NOCASE`) → `Error::Conflict` → 409 `in_use`; the message
    names the **existing** currency's canonical form, never the
    submitted casing (the first version echoed "EURO" and the api
    test caught it). The ETL writes source currencies through SQL and
    never hits the guard.
  - `apiErrorMessage(err)` (`core/api.service.ts`) extracts the
    envelope message on **both transports** — the REST body and the
    Tauri `wrapError` reconstruction land in the same
    `err.error.error.message` shape. The dialog's inline-form error
    and the accounts save/close/reopen snackbars use it, falling back
    to the generic i18n key.
  - The e2e currency test pins the minimum-window probe (360×740) and
    the duplicate-rejection flow; a closed `mat-select` renders its
    panel lazily, so `page.locator('mat-option')` counts only the
    open panel's options (null + N) — assert the count **while that
    panel is the only one open**.

## Backend/frontend pitfalls (issue #38 — securities write path)

- Migration `0012_securities_write` (schema version **12**) **rebuilds**
  `securities` (create-copy-drop-rename) — the copy list must carry
  **all nine** columns (the 0006 trap: it initially dropped the 0008
  watchlist/maturity/coupon columns). The schema-version probes bumped
  11 → 12 at the usual four sites (`owned.rs` tests, `api.rs`
  `owned_info_endpoint`, `smoke.sh`, `tests/e2e/app.spec.ts`) **plus a
  fifth: the desktop `setup.rs` bootstrap test** — the backend's
  `cargo test --workspace` never compiles Tauri, so that probe only
  runs on the Windows runner (the miss failed run 52571799685; fixed
  by the follow-up commit).
- ETL policy: the upsert conflicts on `source_id` — a **NULL source_id
  never conflicts**, and the reconcile's range filter
  (`source_id >= lo AND source_id < hi`) skips NULLs, so user-created
  securities survive every re-run (pinned by
  `rerun_policy_for_user_securities` in etl.rs).
- `create_security` resolution order: duplicate name (trim +
  `COLLATE NOCASE` → `Error::Conflict` naming the existing canonical
  form — the #37 pattern) → currency `WHERE source_id = ? OR id = ?`
  (**handle wins ties**, the #37/owned.rs pattern) → unknown currency
  is `Error::InvalidParameter` → **400, not 404**. Blank symbol →
  NULL; `country` stays NULL (no source column).
- The fixture's currency handles are **24 ITL / 43 EUR / 999 TEST** —
  the api test's "unknown currency" probe must use **404** (999 is the
  TEST currency, not an unknown id).
- **A `computed()` never tracks `FormControl.value`** (a plain
  property): the security dialog's duplicate warning is a **method**
  called from the template per change-detection cycle — the ADR-017
  computed-vs-plain family, new instance.
- **The security dialog POSTs itself** and the page reloads through
  `afterClosed` (a microtask later) — unlike the position dialog flow
  (POST-flush drives the reload synchronously). The vitest/e2e reload
  assertions therefore need **two `vi.waitFor` phases** (flush the
  POST, then flush the reload); one phase races the microtask and the
  retry consumes the wrong request (the `expectOne`-consumes family).
- The position dialog's nested «Nuovo titolo» path keeps its own
  working copies (`securities`/`currencies` signals) and appends the
  created security + selects it; the draft (account/quantity) survives
  the nested dialog by design.
- The e2e securities test uses a **unique name per run**
  (`Date.now()`), polls the registry count, and cleans up the
  position/observation (the security row itself has no delete — the
  volume keeps it, like every user-created row).
- **Portfolio position rows are not newest-last**: `PORTFOLIO_SELECT`
  sorts `(p.account_id IS NULL), acc.name, sec.name, p.id` — the
  account-less positions come last, alphabetised by security name. A
  fresh "E2E…" position therefore sorts **before** the ETL's
  "MIBTEL…" rows among the account-less ones, and the e2e `.last()`
  resolved to the MIBTEL row (the first failing run). Filter by the
  unique name (`positions().filter({ hasText: name })`), and delete
  the observation **before** navigating away — the history section
  renders its rows only while `historySecurityId() !== null` (the
  selection survives reloads while the security exists). The Task 012
  "creates a position" test has the same `.last()` looseness (it
  deletes an ETL row, not the created one) and stays green only
  because its count checks are symmetric.
- Smoke probes: create 201 + duplicate 409 `in_use` (the unique-name
  stamp keeps accumulated volumes apart); the 409 body is probed with
  the `env DATA=… sh -c 'printf "%s" "$DATA" | grep …'` idiom.

## Frontend pitfalls (issue #40 — origin badge)

- **The origin badge is reserved for Money imports**: it renders only
  on `source_id !== null` («Importato da Money» / "Imported from
  Money"); `null` carries **no badge** (the absence IS the
  "created in XMoney" marker). The keys
  `accounts.source.xmoney`/`categories.source.xmoney` were deleted
  from both dictionaries (the typed union enforces that no template
  still references them); the budget page reuses
  `accounts.source.money`. Tax/status badges and the investments
  manual/market quote-source badges are untouched — future pages
  showing provenance follow the same axis.

## Frontend pitfalls (issue #39 — context menu, D14)

- **Material's menu switches on `event.keyCode`, not `key`**:
  `MatMenu._handleKeydown` cases on `keyCode === ESCAPE (27)`, and a
  constructor-built `new KeyboardEvent('keydown', { key: 'Escape' })`
  leaves `keyCode` at 0 (the constructor never synthesises it) — the
  Escape branch never fires in vitest. Dispatch
  `{ key: 'Escape', keyCode: 27, bubbles: true }` (happy-dom honours
  `keyCode` in the init; Playwright's `keyboard.press` does too).
- **Angular 21.2's `HttpTestingController` has NO
  `expectOpenRequests`** (only `match`/`expectOne`/`expectNone`/
  `verify`): the "ledger untouched" assertion is
  `http.match(() => true).length === 0` — `match` filters the `open`
  list (and splices matches out, harmless when open is already empty).
- **An apostrophe inside a single-quoted `it('…')` title** silently
  breaks the spec's parsing (`row's` → TS2304/TS1128 cascade three
  tests later, far from the cause). The repo has no double-quoted-
  title precedent — rephrase the title.
- **A standalone component using `[matMenuTriggerFor]` /
  `#trigger="matMenuTrigger"` needs `MatMenuTrigger` in ITS OWN
  `imports` array** (NG8002/NG8003 otherwise); the mirror trap: the
  accounts page's row menu is opened through the anchor, never a
  page-level trigger, so `MatMenuTrigger` there is an unused import
  (NG8113 warning — the build budget line catches it).
- **`scripts/e2e.sh` runs `up -d --wait` WITHOUT `--build`** — the
  stale-frontend-image trap again: `docker compose up -d --build
  xmoney-frontend` before `bash scripts/e2e.sh` after any
  `frontend/` edit.
- **The row anchor yields to selected text** (`window.getSelection()
  ?.toString()` guard in `openAt`, before preventDefault): the issue's
  "verify copy on selected text" beats "replace the browser commands
  on actionable rows" — selection wins everywhere, consistently with
  the shell rule (D14 trade-off (c)).
- The shell's document `contextmenu` rule order is load-bearing:
  defaultPrevented (row anchors consume first) → editables →
  selection → `closest('a')` → preventDefault. Rows are
  `tabindex="0"`; the register's memo sub-line carries the handler
  without the tabindex (same `@for` view).

## Frontend pitfalls (issue #18 — report catalog)

- **`expectOne('/url')` does not match a request with query params**
  (the T05 trap, new instance): the flow report ALWAYS carries
  `group_by` — every reports-spec grab of the activity URL must be a
  predicate `(r) => r.url === '…'`, the string form reads "found
  none" and the throwing `afterEach(http.verify())` cascades the
  "already been instantiated" error into every later test.
- **A computed's `points` must be a MUTABLE array**:
  `ChartSeries.points` is `readonly points: ChartPoint[]` (the
  property readonly, the array not) — `monthChartPoints` returning
  `ReadonlyArray<…>` is a TS2345; return `Array<{date, value}>`.
- **Two snackbars in flight in one test** (save then remove): the
  «Preferito salvato.» container is still exiting when «Preferito
  rimosso.» opens — assert on ANY
  `mat-snack-bar-container` (`Array.from(...).some(...)`), never the
  first (the #14 family; in e2e the `.filter({hasText})` idiom).
- **Simulating a restart inside one spec**: a module-level
  `routeParams` stub read by the ActivatedRoute provider + a second
  `TestBed.createComponent` after `TestBed.flushEffects()` (the
  persistedSignal write-back) — the fresh component reads the stored
  favorites/selection; `localStorage.clear()` in `beforeEach`.
- **The favorites e2e name is stamped `Date.now()`**: the e2e volume
  keeps every run's favorites (the usual accumulate family), and the
  duplicate-guard probe re-submits `name.toUpperCase()` (the
  case-insensitive #37 pattern) through the inline `fav-error`.
- **`buildCatalogGroups` drops empty groups** — the favorites group
  only exists while a favorite does; the e2e removal step asserts
  `toHaveCount(0)` on it, and removing the ACTIVE favorite falls
  back to the default `annual` entry (pinned in vitest).
- Baselines after #18: vitest **418** (32 files — report-catalog
  spec 31, reports spec 11 → 22), e2e **67**, smoke **117**, cargo
  workspace **269** / desktop **6** unchanged (frontend-only),
  schema **14**, commands **101**; initial bundle **731.72 kB**
  (warn-only vs 600 kB — the ~36×2 new i18n keys; 1 MB error budget
  holds) and `reports.component.scss` **6.38 kB** (warn-only vs 4 kB
  — the gallery/portfolio precedent accepts).

## Backend/frontend pitfalls (issue #20 — net worth, ADR-039)

- **A template signal must be CALLED**: `[attr.y1]="zeroY"`
  stringifies the ComputedRef (`y1="[Computed (zeroY): 77.11]"` —
  the spec's `Number(...)` read NaN; the browser would have broken
  the same way). The house convention (the line-chart precedent):
  every computed is called with `()` in a template; only plain
  number fields (`padLeft`) bind bare.
- **Bar-chart keyboard semantics**: ArrowRight from idle lands on
  index **0** (not 1) — a select/Enter test must press ArrowRight
  twice before Enter (pinned in the bar-chart spec).
- **`BarPoint.label` (optional) is the categorical axis**: it
  replaces the formatted date in the ticks, tooltip, bar titles and
  table view; `date` stays the track key and the `select` payload.
  Without a label, `fmtDate` on a non-ISO id renders "Invalid
  Date" — the snapshot's headline chart passes three labels
  (assets/liabilities/net worth, the report totals).
- **`openSnapshotAt` order matters**: `asOf.set(date)` BEFORE
  `select('net-worth')` — `select`'s keep-values (`entryViewState`
  keeps asOf/baseCurrency) carry the new date into the request; the
  reverse order re-asks the old as-of.
- The snapshot headline chart plots `[currency]="baseIso()"` — null
  currency for the unconverted sums (the annual/portfolio
  precedent: a plain decimal with the apostrophe regrouping).
- E2e bar deep-linking drives the **keyboard**
  (`plot.press('End')` + `press('Enter')` — a thin `<path>` bar
  click is flaky) and reads the last row's as-of cell **before**
  the view switch (the nwhistory table unmounts).
- Baselines after #20: cargo workspace **277** (plain AND
  JRE-augmented) · desktop **6** · vitest **435** (33 files) · e2e
  **69** · smoke **121** · commands **103** · schema version **14**
  (no migration) · initial bundle **734.37 kB** (warn-only vs 600
  kB — the 1 MB error budget holds).

## Backend/frontend pitfalls (issue #21 — account reports, ADR-040)

- **Saldo conti is ONE snapshot partitioned, not a second engine**:
  `account_balances` calls `net_worth_at` once and groups its rows
  through `AccountBalanceGroup::of` (bank+cash merge; the
  account-less bucket → Other) in the fixed `BALANCE_GROUP_ORDER`;
  empty groups drop. Rows are verbatim, so the net-worth snapshot
  and the report reconcile per row and an investment account's
  cash/securities legs never duplicate. Subtotals: own-currency
  best-effort sums + `value_base` skipping unconvertible rows (the
  report goes `complete: false`). History reuses #20's `month_grid`
  (coverage start, cap at `to`, the 240 clamp) calling
  `net_worth_at` per month-end; a point IS the row's `value`.
- **The `accounts` selection is a SINGLE comma-separated query
  parameter**: serde_urlencoded (axum `Query`) rejects a repeated
  key at the field level **before** any custom deserializer runs —
  `deserialize_accounts` (visit_str splits, empty → empty vec) is
  the workaround. Request order = series order; duplicates collapse
  keeping the first (query `new`); unknown id → 400. The desktop
  twin takes `Option<Vec<i64>>` (Tauri deserialises the frontend's
  number array natively) + `unwrap_or_default()`.
- Migration `0015_account_details` (schema **15**): three nullable
  account columns; `*_minor` = ×10000 minor units and the suffix
  lives on the SQL column only (the core model exposes
  `Option<Amount>` — the 0007 budgets precedent). **Source-only**:
  absent from `AccountInput` and the update's column list, so an
  edit round trip keeps the imported values — the mirror of 0004's
  user-only icon columns (the two exceptions run opposite ways).
  ETL re-syncs all three wholesale. Real-export verdict: mNum
  4/67 rows, amtLimit none, amtOpen all zero → missing ≠ zero is
  pinned end-to-end (null → «—», zero → `0,00`).
- **Dettagli conto has no endpoint**: the extended
  `GET /owned/accounts` feeds a client-side sortable table — the
  exported pure `sortAccounts` (nulls last in BOTH directions,
  case-insensitive strings, id tie-breaker) over the typed
  `DETAIL_COLUMNS`; `aria-sort` on the headers; closed/zero filters
  are ephemeral plain signals (the #31 family). No index needed —
  the sort runs over the whole loaded list.
- **The history chart's hues cycle by index** (`CHART_COLOR_CYCLE`,
  `index % 4`): the deliberate dataviz deviation — the palette
  would run out at N selectable accounts, and identity never rests
  on hue alone (legend, direct end-labels and the dated table twin
  all name the account).
- The register deep link per point is
  `{account, from: <period>-01, to: <as_of>}` — the transactions
  page seeds its `?from=`/`?to=` filters from query params (the
  schedule deep-link precedent).
- Group labels route through the typed const
  `BALANCE_GROUP_LABELS` (the TS2345 concatenation trap); the three
  catalog entries sit in the `availability` group and
  `ReportView` gained `acctbalances`/`acchistory`/`accdetails`.
- Smoke probes for a **nullable** field must stay value-agnostic:
  `"customer_ref":` (not `"customer_ref":"` — a string-value
  pattern misses `"customer_ref":null`). The probe-tail quoting
  cost three attempts: the grep argument ends `\"key\":\"` + a
  bare `"` + `'` (od -c a working line; `bash -n` still passes
  when a stray quote dangles — it swallows following lines).
- **A count poll after a control-triggered reload must wait for the
  RE-RENDERED table** (`poll(async () => { const n = await count;
  return n > 0 && n < rowsBefore; })`): the spinner branch REPLACES
  the table while the request is in flight, so a bare
  `.toBeLessThan(rowsBefore)` / `.toBeLessThanOrEqual(12)` passes at
  **0 rows** and the next cell read gets an empty (or stale) set —
  the close-out run failed twice exactly there (`cells[1]` empty;
  the old table's last row read as `lastAsOf` while the re-rendered
  chart deep-linked the new one).
- The history deep link's e2e asserts the **seeded-filter contract**
  (`filter-from`/`filter-to` `toHaveValue('<period>-01'`/`'<as_of>'`
  read from the row's own cells before the click), never row
  visibility: the grid starts at the ledger's coverage start (2007-01
  on the real source) — months before the first picked account's
  first transaction — so its register window is legitimately empty.
- Baselines after #21: cargo workspace **283** (plain AND
  JRE-augmented) · desktop **6** · vitest **447** (33 files) · e2e
  **72** · smoke **128** · commands **105** · schema version **15**
  (five probe sites) · initial bundle **738.22 kB** (warn-only; the
  1 MB error budget holds) · `reports.component.scss` **7.62 kB**
  compiled (warn-only vs 4 kB, close to the 8 kB **error** line —
  further scss moves to `styles.scss`).

## Git

- Branch `master`; remote `origin` = `git@github.com:xcesco/xmoney.git`
  (history re-imported at `a28d71e` — the old per-task commits are not
  in this history). Push is authorized by the issues #1–#2 work order.
- Commit trailer: `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Task status

Task 001 (bootstrap & SQLite discovery) is **complete** — see
`docs/reports/task-001-bootstrap.md`. Task 002 (XMoney domain model) is
**complete** — see `docs/reports/task-002-domain-model.md` and
`docs/architecture/domain-model.md`. Task 003 (definitive SQLite schema,
the XMoney-owned writable database) is **complete** — see
`docs/reports/task-003-owned-schema.md` and
`docs/database/xmoney-schema.md`. Task 004 (data migration / ETL) is
**complete** — see `docs/reports/task-004-etl.md` and ADR-014; the ETL
is `POST /api/v1/owned/etl` (idempotent, reconciled against
`v_SALDI_CONTO`/`v_RENDCONTO_ANNUALE`). Task 005 (UI design system &
application shell) is **complete** — see `docs/ui-ux/README.md`,
`docs/reports/task-005-ui.md` and ADR-015. Task 006 (account
management) is **complete** — see `docs/reports/task-006-accounts.md`
and ADR-016: migration `0002_accounts_write`, `/owned/accounts` write
endpoints, the `/accounts` page. The persisted-UI-preferences feature
(ADR-017: `UiStorage` port + `UiPreferencesService.persistedSignal`,
`accounts.hideClosed` wired through it) and the confirmation-dialog
rule (D11: `ConfirmService` / `xm-confirm-dialog` on close/reopen) are
**complete**. Task 007 (transaction register & transfers) is
**complete** — see `docs/reports/task-007-transactions.md` and
ADR-018: migration `0003_transaction_status` (`transactions.status`,
`transaction_splits`), `GET /owned/transactions` (filters +
pagination + transfer counterpart links), status/splits endpoints,
`GET /owned/categories|payees`, the `/transactions` page. Post-task
follow-ups are **complete**: the accounts→register deep link and the
responsive register (scroll wrapper, drag-reorderable persisted
columns, memo sub-lines). Reconciliation
*sessions* (REC-001) are deferred. Task 015 (financial institution
icons) is **complete** — see `docs/reports/task-015-bank-icons.md`
and D12: `xm-institution-icon` + `FinancialInstitutionsService` over
`core/bank-registry.json`, assets in `frontend/public/banks/`, wired
into the accounts page, the register's account filter and the UI
Gallery. Task 016 (financial entity icons) is **complete** — see
`docs/reports/task-016-entity-icons.md` and D13: `xm-icon` +
`EntityIconsService` over `core/entity-registry.json` (136 ids, 8
groups), the typed semantic mapping in
`core/entity-icon-mapping.ts` (account kinds, transaction statuses,
health checks; unknown → `navigation:generic`), theme/semantic/custom
colouring, the 16/20/24/32/48 size tokens, wired into the shell nav,
the accounts page + dialog, the register and the dashboard health
chips, plus the gallery's «Pittogrammi delle entità» section. The
per-account icon follow-up is **complete**: migration
`0004_account_icons` (`accounts.icon_id`/`icon_color`), the dialog's
icon picker (**bank logos** from the institution catalogue + a null
"default" entry — user feedback replaced the entity-catalogue
version) and suggested/custom colour row, 32 px row and kind-header
icons — see the task-016 report §6. The white glyph chip follow-up
(«sfondo bianco ai glifi») is **complete**: the
`--xmoney-glyph-chip` token, `xm-icon`'s `chip` input and white
institution chips. The size/order follow-up (24 px icons; the
subtotal row **before** the column-header row — `tr.head-row` inside
each currency block, no `thead`; the 14 px institution chip follows
the row icon) is **complete** — report §6 follow-up 3. Task 008
(categories & payees) is **complete** — see
`docs/reports/task-008-categories-payees.md` and ADR-019: migration
`0005_categories_payees` (nullable `source_id`, `payees.hidden`,
`sic_codes`), the `/owned/categories|payees` write path (level
recompute, cycle guard, delete-in-use 409) + `GET
/owned/sic-mappings`, the `/categories` page (lazy tree with search,
payee directory with the persisted show-hidden toggle, read-only SIC
table). Task 009 (reports & financial dashboard) is **complete** —
see `docs/reports/task-009-reports.md` and ADR-020:
`GET /owned/reports/annual` over the shared `ANNUAL_AGGREGATES_SQL`
(one SQL constant used by the endpoint **and** the ETL reconcile —
`v_RENDCONTO_ANNUALE`-parity exclusions, Money's sign convention,
unconverted sums), the `/reports` page (annual table, per-account
balances, best-effort portfolio total) and the overview's financial
summary card (latest year + portfolio + deep link; the overview
imports the reports' pure `latestReport`/`portfolioValue`). No
migration — schema stays at 5. Task 010 (scheduled & recurring
transactions) is **complete** — see `docs/reports/task-010-schedule.md`
and ADR-021: migration `0006_recurrences` (`recurrences`,
`recurrence_occurrences`, nullable `transactions.source_id`, schema
version 6), the lazy materialisation grid (per-rule cursor,
−60 d/+365 d window), the ETL backfill of the 24 TRN families +
the provenance-aware reconcile, 10 `/owned/recurrences|occurrences|
projection` endpoints, the `/schedule` page (Scadenzario) and the
register's «Rendi ricorrente» deep link. Task 011 (budgets) is
**complete** — see `docs/reports/task-011-budgets.md` and ADR-022:
migration `0007_budgets_write` (rebuild of `budgets`/`budget_items`:
nullable `source_id`, `CHECK … >= 0`, schema version 7), the owned
write path + `GET /owned/budgets/{id}/variance` (planned = monthly ×
months + occasional; actual = the category ledger sum inside the
period; **no category roll-up**; `variance = actual + planned` —
positive = within budget), the seed-once ETL for the source budget
with wholesale line re-sync, and the `/budget` page (selector,
plan-vs-actual table with totals and period note, create/edit
dialogs). Task 012 (investments & portfolios) is **complete** — see
`docs/reports/task-012-investments.md` and ADR-023: migration
`0008_investments` (schema version 8: `securities` gains
watchlist/maturity/coupon; new `positions`/`price_observations`/
`investment_details`/`fx_rates` — quantities REAL, prices minor),
10 `/owned/securities|positions|portfolio|price-observations|
investment-transactions` endpoints (the as-of valuation:
last-valid quote ≤ `as_of`, proportional cost allocation, best-
effort FX, `complete` flag), the five wholesale-re-sync ETL
families + reconcile `rows/*` checks, and the `/investments` page
(portfolio groups + as-of, price history with manual entries,
watchlist, registry search, ledger). Lots/FIFO, XIRR/TWR, the
MarketDataProvider port and the benchmark are deferred (ADR-023).
Task 013 (authentication & security) is **complete** — see
`docs/reports/task-013-auth.md` and ADR-024: the single-user
password gate (`XMONEY_AUTH_PASSWORD`, trimmed — blank = the open
pre-013 behaviour), stateless session tokens
(`<expiry>.<hex HMAC-SHA256(password, expiry)>`, 7-day TTL) with
`GET /auth/status` + `POST /auth/login` open and the `require_auth`
middleware guarding the rest, the frontend session through the
ADR-017 port (`xmoney.session`) + interceptor + route guard + the
bare `/login` page + the shell logout, and the e2e/smoke token
plumbing. No migration, no users table. Task 014 (backup &
restore) is **complete** — see `docs/reports/task-014-backup.md`
and ADR-025: rusqlite online backups of the owned database
(`OwnedDatabase::backup_to`/`restore_from`), timestamped files
`xmoney-YYYYMMDD-HHMMSS.sqlite` in `XMONEY_BACKUP_DIR` (default
`/backups`, the `xmoney-backups` named volume), prune-on-backup
retention (`XMONEY_BACKUP_KEEP`, default 10), the three
`/owned/backups*` endpoints (validated name: 400/404) and the
Settings «Backup» card (list, «Esegui backup», per-row «Ripristina»
through D11). No migration. **The roadmap (Tasks 001–016) is
complete.**

**EPIC #3 (portfolio, quotes, history) progress**: T01 audit +
plan (`4fb4a97`, approved), T02 FIFO lots + holdings
(`c5bd4e3`, issue #6 ai:completed), T03 market-data port +
adapters (`113bb9e`, issue #5 ai:completed), T04 market-data
persistence + refresh service (`f3587d7`, issue #7 ai:completed —
migration `0011_market_data`, schema version 11), T05 portfolio
dashboard (issue #8 ai:completed — the `/portfolio` page:
holdings table with expandable detail rows, bundled market-registry
identity, lots + transaction history, filters and persisted view
preferences, manual/60 s refresh), T06 history charts (issue #9
ai:completed — `07905eb`: the reconstructed history grid with the
honest null shape, the 8-period portfolio chart, the investments
coverage chart, ADR-032), T07 collaudo (issue #10 ai:completed —
`39a6179`: the report `docs/reports/issue-3-portfolio.md` with the
executed verification matrix (207 + 8 Rust, 319 vitest, 57/57 e2e on
clean volumes, 97/97 smoke, builds, version lockstep), schema §13–14,
the coverage/roadmap updates and the synthetic-data screenshots
(gitignored); **the epic is complete** — XIRR/TWR and the benchmark
stay deferred).

## Backend pitfalls (issue #1 — import crate & lineage, commit D)

- `xmoney-import` is a **workspace member + workspace dependency** —
  `cargo test -p xmone-import` fails (the `xmone-` spelling trap,
  again); it is `xmoney-import`.
- rusqlite 0.44's `Value` variant is **`Value::Blob`**, not `Binary`
  (the `source_builder` conv/pk_key match arms).
- The lineage namespace shift is `index * LINEAGE_STEP` on **both**
  sides: `run_with_offset` computes `shift = offset * LINEAGE_STEP`
  for the upsert binds while `reconcile` range-filters
  `[offset*STEP, (offset+1)*STEP)`. Passing the raw index to the
  upserts collides namespace 1 with handle+1 (caught by
  `lineages_coexist_and_reconcile_their_own_namespace`).
- The reconcile row-count filter is **per table**: tables without a
  handle column derive the namespace through FKs
  (`investment_details` via its transaction, `fx_rates` via its
  currency); `sic_codes` stays unfiltered (keyed by the SIC code —
  last import wins a shared code).
- `conv()` in `source_builder.rs` receives the **SQL type**
  (post-`sqlite_type` mapping): `{"$hex"}` decodes on `"BLOB"`,
  never on the Jet type `"BINARY"`.
- `ANNUAL_AGGREGATES_SQL_MIGRATED` is **gone** (issue #1): the
  reconcile variant is built as
  `format!("{ANNUAL_AGGREGATES_HEAD} AND t.source_id >= {lo} AND
  t.source_id < {hi}{ANNUAL_AGGREGATES_TAIL}")` from the two
  pub(crate) consts; only the endpoint keeps the concat! variant.
- Schema-version probes to bump together with every migration (the
  recurring trap): `owned.rs` tests, `api.rs` `owned_info_endpoint`,
  `smoke.sh`, `tests/e2e/app.spec.ts` — commit D took 9 → 10.

## Desktop packaging pitfalls (issue #2 — commits 1d9fe3c/046c59f/desktop)

- **`xmoney-application` is transport-neutral by contract**: it holds
  `AppState`/`SourceSlot`, auth tokens, backup and the import service —
  **no Axum, no HTTP types**. `xmoney-api` re-exports shims for the
  moved items; the desktop host calls the same functions with the same
  `ApiError` codes. New orchestration goes there first, adapters later.
- **The command table is a lockstep contract**: the 85 names in
  `desktop/src-tauri/src/commands.rs` (`generate_handler!` lives in
  `lib.rs`) must match the 85 `invoke()` strings in
  `core/tauri-api.service.ts` exactly — Tauri converts camelCase JS
  args to snake_case Rust params (`orderBy`→`order_by`,
  `asOf`→`as_of`); the frontend's `q` rides the Rust `memo` parameter
  of `OwnedTransactionQuery::new`. (Issue #6 took it 75 → 77 with
  `owned_holdings` / `owned_holdings_lots`; issue #7 took it 77 → 85
  with the eight market-data commands; the doc comments in
  commands.rs/lib.rs and these lines bump together.)
- **TS4114 (`noImplicitOverride`)**: `TauriApiService` overriding the
  85 `ApiService` methods needs the `override` keyword on **every**
  method (the sed-able pattern `^  \([a-zA-Z]\+\)(` → `override` works
  because the `private call` helper doesn't match).
- **The define-folding trap**: without `"define": {"__XMY_DESKTOP__":
  …}` in **both** the production and desktop configurations,
  `typeof __XMY_DESKTOP__` cannot fold and the provider swap survives
  in the web bundle. Even folded, the class **body** (~8 kB) rides
  along: Angular's decorator metadata (`ɵprov`) is a module side
  effect esbuild cannot shake — accepted, documented in ADR-029.
- **The desktop workspace is separate**: `desktop/src-tauri/Cargo.toml`
  has its own empty `[workspace]` and path deps into
  `backend/crates/*` — the backend's `cargo test --workspace` never
  compiles Tauri. Verify it with rust:1-bookworm **plus** the webkit/gtk
  system libs (apt-install inside the container), repo at `/src`,
  `xmone-cargo-cache` volume, and a dedicated `xmone-desktop-target`
  volume for the (slow) target dir.
- **tauri-build 2.8 config vocabulary**: `bundle.windows` accepts
  `webviewInstallMode`, `nsis`, `wix`, signing/digest fields — there
  is **no** `installerTarget` there (the build script rejects it with
  the full field list; just drop it — x64 hosts get x64 installers).
- **The data lifecycle lives in `setup.rs`**: `DataPaths`/
  `HelperLocations`/`bootstrap` are pure-or-path-only so unit tests pin
  them without a Tauri runtime; app-data is `%APPDATA%\it.xmoney` /
  `~/.local/share/it.xmoney`; the install folder is never written.
- **Version single-source = four manifests** (backend workspace,
  desktop Cargo.toml, tauri.conf.json, `version.ts`) —
  `scripts/check-version.sh` pins them together and ci.yml runs it on
  every push; the Docker/GHCR tags derive from `version.ts`.
- **CI publishing rule**: `docker.yml` validates on push and pushes
  GHCR `<version>` + `<version>-<sha>` tags only on dispatch;
  `windows.yml` is dispatch-only and uploads artefacts (EXE +
  SHA256SUMS) without publishing. No `latest`, no tag moves, no
  releases until authorized.
- **`windows.yml` carries a packaged-import regression step**
  (issue #11, right after the JRE-bundle step): it probes the bundled
  `desktop/src-tauri/jre/bin/java.exe` + the compiled helper jar
  against the fixtures — plain inspect (exit 0, `"ok":true`,
  `"tableCount":18`), pw inspect (`money-test` on stdin →
  `"passwordNeeded":true`), wrong password (exit **3** +
  `"code":"wrong_password"`), export (`schema.json` in the outdir).
  It runs before the rust toolchain step, so a broken packaging path
  fails the build early. History: the failed run 52336988451 was the
  platform-named test artefact (fixed by `1aa7919`, verified by
  dispatch 52342076127); Windows build #4 = run 52526225111 on branch
  `build/windows-cb79c79a` (that branch's windows.yml briefly carried
  a push trigger — master's is dispatch-only); #11 stays open until
  #36 re-verifies the installed-app scenario.

## Backend/desktop pitfalls (issue #36 — native Money reader, ADR-033)

- **The parity gates are JRE-gated**: `native.rs`'s `java_helper()`
  returns `None` when the jar (`tools/mny-helper/build/`, gitignored)
  or `java -version` fails — the gated test prints `skipping:` and
  returns (never claim an unrun test passed). Plain `rust:1-bookworm`
  runs skip; the JRE-augmented run
  (`apt-get update -qq; apt-get install -y -qq openjdk-17-jre-headless`)
  executes them. Both must stay green (workspace = 246 tests, 250
  from issue #28 on). The
  api import suite no longer gates at all: since the 2e swap it runs
  the native path in a plain container.
- **The traversal-order deviation (papa gate)**: Jackcess emits a
  relocated row at the original slot (overflow-pointer follow, skips
  only DELETED 0x8000); jetdb emits it at the destination. The papa
  parity gate compares the JSONL as **sorted-line multisets**;
  `schema.json` is byte-identical and both fixtures byte-identical.
- **Jackcess-exact contract rules the adapter reproduces**:
  `timestamp_parts` truncates the sub-second fraction (a
  bump-to-next-second survives only at exactly 1e9 rounded nanos);
  TDEF `col_size` is a **signed** short (Access stores −1/0xFFFF for
  papa's MEMO columns) — the adapter sign-extends jetdb's u16 and
  `column_json` takes `i16`.
- **The 2e swap is transport-neutral**: `preview_upload` calls
  `native::open_mny(&mny, password.as_deref())` then the trait's
  default `inspect()`/`export()` (the Java helper's fact shapes,
  `InspectFacts`/`ExportFacts` in `helper.rs`). The desktop shares
  the same service functions — the swap needed no desktop change;
  its `HelperLocations`/resources were retirement-only dead weight.
- **Retirement (stage 4, `57b24a0`)**: `ImportConfig.helper` and
  `HelperLocations` are gone (the desktop setup tests 8 → 6);
  `tauri.conf.json` carries no `bundle.resources`; the Dockerfile
  has no helper stage/JRE/jars (image **387 MB → 179 MB**, −53.7%,
  `java` gone from PATH, `/opt` empty); `windows.yml`'s packaged-import
  regression is now `cargo test -p xmoney-import --lib` from
  `desktop/src-tauri` — the desktop workspace auto-members its path
  deps, so the probe runs the native fixture tests on the runner and
  the Java gates self-skip on a fresh checkout. `helper.rs`,
  `tools/mny-helper/` and `scripts/build-helper.sh` (incl. its `make`
  fixture target) stay dev-only. The `helper_failed` error code
  survives (the native reader maps a missing file to it; the frontend
  mapping `import.err.helperFailed` is untouched).
- **The desktop `Cargo.lock` was stale since T04**: jetdb + the
  crypto deps (aes/md-5/sha1/cipher/…) entered the lock only at
  retirement, when a desktop `cargo test` regenerated it — the
  lockfile rule (re-run the check once so the lock normalises before
  committing) is what caught it. The Windows CI had worked because
  cargo updates the lock at build time and never commits it.

## Backend/frontend pitfalls (issue #28 — category groups, ADR-034)

- **CT is a degenerate source**: the real export carries exactly
  **1 row** (`hct = 0`, «Categoria») and `CAT.hct` is **constant 0**
  over all 346 categories — the ETL imports that as a single owned
  group (source_id 0, zero counts). The fixture's CT (Spese/
  Redditi) proves the mapping; `tests/fixtures/money_test_export/
  CT.jsonl` is the ungated native-reader contract.
- **The schema-version probe sites are five**: 0012 → 0013 bumps
  `owned.rs` tests, `api.rs` `owned_info_endpoint` (+
  `migrations[12]["name"]`), `smoke.sh`, `tests/e2e/app.spec.ts`
  **and the desktop `setup.rs` bootstrap test** (the #38 fifth-site
  lesson — the backend workspace never compiles Tauri).
- **Seed-once assignment**: `upsert_category_groups` runs before
  the categories upsert, guarded on `sqlite_master` for CT (a
  source without CT → `Ok(0)`, table stays empty). Names re-sync
  wholesale (family policy) but the categories upsert's ON CONFLICT
  list **never touches `group_id`** (the ADR-018 `status` family) —
  a user's regrouping/clearing survives re-runs. A NULL `hct`
  resolves to a NULL group through the subquery (the «never infer»
  rule: no name/parent/SIC/tax fallback).
- **`delete_group` unassigns then deletes** — a group is a
  vocabulary entry, not a referenced spine: no in-use 409 (contrast
  categories' delete-in-use). Duplicate name → 409 `in_use` (the
  #37 pattern); an unknown group on `CategoryInput` →
  `require_category_group` → 400 (the `require_ref` precedent).
- **`GROUPS_SELECT` counts direct members only** — no subtree
  roll-up; the grouped-totals question belongs to #19/#22, which
  consume `categories.group_id` + `OwnedGroup`.
- **`CategoryInput`'s JSON requires `name`/`parent_id`/`tax`**
  (only `group_id` has `#[serde(default)]`) — a smoke probe body
  missing `parent_id`/`tax` gets the axum Json rejection 422 and
  `set -e` aborts the script mid-section.
- **The smoke probe-tail canonical form**: a grep inside
  `sh -c '…'` ends `\"key":` + a **bare** `"` + `'` (od -c a
  working line to compare) — ending it `\":\"'` (an escaped quote
  before the closing single-quote) leaves the inner double-quoted
  string unterminated and `check()` swallows the sh syntax error
  into a FAIL. Three probes failed twice on this.
- **The vitest fixture must pin the orphan-promotion rule**: a
  group filter that hides an unassigned **child** of an assigned
  parent must still render the tree — `buildCategoryTree`'s
  defensive orphan→root rule promotes it. The categories fixture
  carries Supermercato (id 2) with `group_id: null` under
  Alimentari (group 1) precisely for that test; the 'none'-bucket
  test fails on a fixture whose child shares its parent's group.
- **`OwnedCategory.group_id` is a required field in `models.ts`** —
  every hand-built fixture (transactions/dialog/schedule/budget
  specs, 8 sites) must carry it (TS2322); `CategoryInput.group_id`
  is optional (serde default). Angular 21's `expectOne` takes
  **no options argument** — method matching goes through a
  predicate (`(req) => req.url === … && req.method === 'POST'`).
  happy-dom keeps closed overlay panels attached (the D11 family):
  one select-open per test, or scope option queries to the newest
  panel.
- **The ETL `migrated` list grew 15 → 16**: `category_groups` is
  spliced between `currencies` and `categories` (FK order — groups
  are the parents of the tree), so every index after 0 shifts +1
  (`sic_codes` 3→4, `securities` 5→6, `budget_items` 13→14,
  `recurrences` 14→15). The e2e ETL test pins the count and the
  indices.
- **A mat-select re-click can toggle a mid-exit panel shut**: after
  selecting an option, an immediate second trigger click (the
  group filter's «restore all» step) landed while the first panel's
  exit animation was still running — the click closed it instead of
  reopening (the option locator then waited out the 30 s test
  timeout). Wait the exit out (`expect(option).toBeHidden()`) and
  assert the reopen (`toBeVisible()`) before clicking — the focused
  rerun dropped the test from 30.9 s (timeout) to 17.2 s.
- Desktop commands **87 → 91** (`owned_groups`,
  `create_owned_group`, `update_owned_group`, `delete_owned_group`):
  the `commands.rs`/`lib.rs` doc comments and the `override` count
  in `tauri-api.service.ts` bump together (the lockstep contract).
- Baselines after #28: cargo workspace **250** green (4 new tests:
  `category_group_write_path`, `owned_group_endpoints`,
  `rerun_policy_for_category_groups`, `etl_without_a_ct_table`),
  vitest **353** (31 files), e2e **62**, smoke **110**; the initial
  bundle warns at **714.10 kB** (the +7 kB over 707 is the 27×2 new
  i18n keys — warning-only, the 1 MB error budget holds).

## Backend/frontend pitfalls (issue #30 — classification dimensions, ADR-035)

- **The real source's single CT row (`hct = 0`, «Categoria») is the
  category tree itself, NOT a dimension** — only `hct ≠ 0` rows are
  dimensions, so the live stack is honest-empty on both axes (zero
  dimensions, zero items, zero assignments): the e2e ETL test's
  `m.rows > 0` loop **skips** `classifications`/`classification_items`
  and the panels render the empty state. The fixture (2 dimensions)
  proves the mapping.
- **`CLASSIFICATIONS_SELECT` orders `(slot IS NULL), slot, name
  NOCASE, id`** — slotted (source-imported) dimensions FIRST,
  user-created (slot NULL) LAST by name: the e2e `E2E Dim ${Date.now()}`
  lookup takes `.last()` (the #28 `.last()`-for-newest pattern, but
  via the NULL-last ordering, not insertion order).
- **Item `level` is recomputed** (recursive CTE, root seed 0) after
  every write and after the ETL upsert — never the source `nLevel`
  (it measures the FULL category tree, not the `hct ≠ 0` subset; a
  child whose parent's `hct` is NULL would carry a wrong level).
- **Delete semantics split**: a dimension with items → **409** (the
  items' NOT NULL FK — contrast groups' unassign-then-delete); an
  item delete unassigns the transactions through **BOTH**
  `classification_1_id`/`classification_2_id` and promotes its
  children to roots, then recomputes levels.
- **The register's filter/dialog selects are keyed by `slot` 1|2**
  (`dimensionItems(slot)` finds the dimension whose `slot === slot`):
  a user-created dimension (slot NULL) is manageable on `/categories`
  but offers **no register option** — the recorded mapping gap
  (ADR-035 consequences), not a bug.
- The ETL family list is **18** with the two new families at indices
  **2/3** (between `category_groups` and `categories` — FK order);
  every e2e index pin after them shifted +1 (#28's own shift note).
  The `-1` sentinel never takes the lineage offset; dangling `hct`
  is filtered at import; `upsert_classifications` probes the `ctid`
  column (absent → the rank fallback, pinned by
  `etl_classifications_without_ctid`).
- The transactions forkJoin grew 3 → **5** requests (accounts,
  categories, payees, classifications, classificationItems) — grab
  all five handles before flushing any (the cancelled-sibling
  family). `OwnedTransaction` serialises `classification_1_id`/
  `classification_2_id` as **required** fields: every hand-built
  fixture must carry them (TS2322, the `group_id`/`currency_owned_id`
  family) — the schedule spec already did.
- **A `FormControl` has `setValue`, NOT `.set()`** (signals only —
  TS2339 in the item dialog's `onClassificationChange`); the
  dimension switch resets the parent control with `setValue(null)`.
- **The item dialog's `parentCandidates` computed was read by the
  browser BEFORE the first `setValue`** — the template's `@for` ran
  on the initial CD cycle with a null control and cached `[]`
  forever (a computed never tracks `FormControl.value`; the e2e
  parent picker showed only «— primo livello —» while vitest passed
  because its first lazy read happened after `setValue`). Fix:
  mirror the control with `toSignal(classificationId.valueChanges,
  { initialValue })` and read the signal inside the computeds —
  the #38 computed-vs-plain family, but a signal mirror (not a
  method) because the `@for` must re-render.
- The categories page's new section adds a **5th empty state**
  (index 2 = «Nessuna classificazione») — the empty-state count test
  moved 4 → 5.
- Desktop commands **91 → 99** (the eight classification commands);
  the REST query keys are snake (`classification_1`) while the TS
  params are camel (`classification1`) — the `orderBy`→`order_by`
  round trip.
- Baselines after #30: cargo workspace **255** green (5 new tests:
  `classification_write_path`, `owned_classification_endpoints`,
  `migrates_classifications`, `etl_classifications_without_ctid`,
  `rerun_policy_for_classifications`; the plain AND JRE-augmented
  runs both green — the `skipping:` eprintln is captured by the test
  harness, so a JRE run's silence proves nothing: verify the jar
  exists (`tools/mny-helper/build/`) and trust the recipe), vitest
  **365** (31 files), e2e **63**, smoke **113**, desktop **6**;
  schema version **14** at the five probe sites.

## Frontend pitfalls (issue #31 — tax review surface, ADR-036)

- **The toggle echoes the whole input**: the owned.rs categories
  UPDATE rewrites `name`/`parent_id`/`tax`/`group_id` and
  `CategoryInput.group_id` is `#[serde(default)]` — a PATCH sending
  only `{name, parent_id, tax}` would silently **clear the group
  assignment**. `toggleTax` echoes `group_id: category.group_id`;
  the vitest PATCH-body `toEqual` assertion pins it. (The endpoint
  is a full replace — the client must carry the echo; contrast the
  ADR-018 `status` family where the ETL's conflict clause is the
  one that never touches the column.)
- **D11 scope reading** (for future direct-action toggles):
  dialog-edited fields do **not** confirm (the dialog is the
  affordance — the category dialog's `dialog-tax` checkbox); direct
  row-level state actions **do** (close/reopen, clearing status,
  delete, record/skip) — the tax toggle is the latter. A bare
  `mat-checkbox` on the row would also desync under zoneless CD (a
  cancelled confirm leaves it visually toggled).
- **The review list needs no sort**: `CATEGORIES_SELECT` already
  orders `name COLLATE NOCASE, id` — the tax section reuses it as-is.
  The breadcrumb (`parentNameFor`) is the hierarchy context a flat
  346-row list needs; child rows render `parent / child`, so the
  e2e row lookup must scope to `.name-cell__text` (a bare
  `hasText: parentName` matches the parent row AND the child's
  breadcrumb — the `.last()` would then be wrong).
- **Ephemeral filters stay plain signals**: `taxFilter` is a
  `signal()`, not a `persistedSignal` (like the group filter) — a
  reload resets it to 'all'; the e2e persistence step relies on
  that. The marked-count badge is a `computed` over `categories()`.
- **The e2e `pickTaxFilter` helper** waits the previous panel's exit
  out (`expect(option).toBeHidden()`) before the next trigger click —
  the #28 mid-exit trap returns on every re-clicked select.
- The /categories empty-state count test is **6** now (tree, tax
  noResults at index 1, groups, classifications, payees) — a new
  section shifts the indices; the tax no-results empty state renders
  even when the whole page is empty (consistent with the other
  sections' empty branches).
- **Tax-axis verification facts** (the acceptance's «additional tax
  mappings?» clause — ADR-036 documents them): `CAT.fTax` 56/346
  live; `TAXLINE` **0 rows** (honest-empty); `Tax Rate Custom Pool`
  **5 rows dormant/unreferenced** (Money's standard 26-column US tax
  tables — deferred, no new storage); `CAT.dVat` 345 NULL + 1 zero;
  `CAT.fBusiness` constant 0. No migration, no new endpoints, no
  schema bump — the five schema-version probe sites stay at 14.
- ETL policy for tax: `upsert_categories`' conflict clause includes
  `tax` (wholesale re-sync, family policy) — a user toggle on an
  imported category survives restarts but re-syncs from the source
  at the next ETL re-run; user-created rows (`source_id IS NULL`)
  never conflict. The section subtitle documents this.
- Baselines after #31: vitest **371** (31 files, +6 tax tests),
  e2e **64** (+1), smoke **113** and cargo workspace **255** /
  desktop **6** unchanged (frontend-only issue); initial bundle
  **724.56 kB** (warn-only against the 600 kB line — the 14×2 new
  i18n keys; the 1 MB error budget holds).

## Backend/frontend pitfalls (issue #19 — reporting cores, ADR-037)

- **The fold is Rust-side** (`xmoney-persistence/src/reports.rs`, a
  second `impl OwnedAccess for OwnedDatabase` block): the transfer
  disjunction (pair leg OR `Trasf.%` name), the undated rows counted
  but never grouped and the per-flow FX (each row's own date) are
  fold-time decisions — a SQL rewrite must reproduce all three
  (ADR-037).
- **The transfer counter increments BEFORE the include check** —
  excluded legs still count in `transfer_operations` whatever
  `include_transfers` says; undated rows are skipped **entirely**
  (counter only, "whatever the window"). Read the fold code before
  writing user-facing copy: the first i18n draft said undated
  operations "count in the totals" — wrong.
- **Synthetic fixture per acceptance**: `scripts/make_reports_db.py`
  → `tests/fixtures/money_reports.sqlite` (regenerable; expected
  totals derived in its comments). `tests/reports.rs` locates it by
  the ancestor walk (the `money_test.sqlite` pattern) — run cargo
  from `/src/backend` so the walk reaches `tests/fixtures/`.
- **`as_of` is required on the position endpoint**:
  `ReportBalancesQuery::new` rejects empty/missing (400) — the
  empty-string query-param trap family (Task 010) applies to the
  reports too.
- **The reports page `load()` is a 5-way forkJoin** (annual,
  accounts, currencies, activity, balances): grab **all five**
  handles before flushing any (the cancelled-siblings family). The
  balances request carries a dynamic `as_of` param → predicate
  matcher `(r) => r.url === BALANCES_URL`.
- **Protected controls in vitest go through an intersection-type
  cast**: `ReportsInternal = ReportsComponent & { activityFrom:
  WritableSignal<string>; … }` — happy-dom renders closed
  mat-select panels lazily, so set the signal and call
  `applyActivity()` instead of clicking.
- **The spinner branch replaces the table while a control-triggered
  reload is in flight** → the e2e counts after a control change use
  `expect.poll(...)` (the ADR-017 polling pattern); a one-shot
  `.count()` right after a regroup click reads 0.
- **Typed i18n options**: `GROUP_BY_OPTIONS` is a const array of
  `{ key, label: TranslationKey }` — `'reports.activity.groupBy.' +
  k` in a template is the TS2345 trap again; the `{n}` note
  interpolation uses `.toString()` (`String(...)` is not a template
  global — TS2339).
- **The smoke probe tail for a drifting counter is a value regex**
  (`\"operations\":[0-9]`), mirroring the od-verified annual line
  (`grep -q "\"year\":20[0-9][0-9]"'` — the grep argument closes
  with a bare `"` immediately before the sh -c closing `'`). The
  `'"'"'` tail was wrong twice: it leaves an unterminated `"` that
  swallows the next line — `bash -n` still passes (bash stitches
  the lines back), only `cat -A`/`od -c` shows it.
- **Desktop lockstep 99 → 101** (`owned_report_activity` /
  `owned_report_balances`): the tauri spec's parity loop covers the
  new overrides; its only count pin is `toBeGreaterThanOrEqual(70)`
  — no bump needed there (the `commands.rs`/`lib.rs` doc comments
  bump together, as always).
- Baselines after #19: cargo workspace **269** (plain AND
  JRE-augmented) · desktop **6** · vitest **376** (31 files, the
  reports spec 6 → 11) · e2e **65** · smoke **117** · schema
  version **14** (no migration) · commands **101** · version 0.1.0.

## Backend/frontend pitfalls (issue #24 — monthly statement, ADR-041)

- **TS4111 again**: `statementRegisterQuery` returns a
  `Record<string, string>` — `query.account = …` is a compile
  error (the `noPropertyAccessFromIndexSignature` family); the
  bracket access `query['account'] = account.toString();` is the
  pattern (the T06/T09 `args['account']` precedent, new instance).
- **`buildStatementArchive([], current)` early-returns `[]`**
  (the `byPeriod.size === 0` guard) — that is what makes the
  empty state reachable: an undated-only ledger renders
  `statement-empty`, while a ledger with any dated row ALWAYS
  carries the current month as an archive boundary (future-dated
  giroconto rows included; gap months filled as zero activity).
- **The scss budget drove the layout**: `reports.component.scss`
  was 7.62 kB compiled against the 8 kB **error** line — #24's
  rules were compacted to ~0.3 kB by reusing `.report-note` for
  the window line, dropping the nav wrapper (the prev/next
  buttons are direct flex children of `.statement-head`, the
  parent `gap` spaces them), relying on the global `:focus-visible`
  rule for the row focus ring and keeping the h3 default sizing.
  Result **7.93 kB** — the NEXT scss addition to this file MUST
  move to `styles.scss`.
- **The catalog repoint**: the `monthly` entry became the
  statement view (`view: 'statement'`, its `groupBy` dropped) —
  the four flow-report tests and the chart test in the reports
  spec repointed to `spending-category` (the only activity
  entry); the e2e flow + favorites tests repointed the same way.
  The statement request has the IDENTICAL url+param shape as the
  flow report (ACTIVITY_URL + `group_by=month`), so the
  favorites/chips/filter-vanish tests pass unchanged on
  'monthly'.
- **The e2e text is lowercase inside sentences**: the partial
  note renders «Periodo parziale — …» — the assertion is
  `/parziale|partial/i`, never a capitalised literal (the first
  focused run failed on `/Parziale|Partial/`).
- **`comparisonRows` carries `key: TranslationKey`** — the
  template calls `settings.t(row.key)` per row; the typed union
  is what dodges the `'reports.statement.' + k` TS2345 trap (the
  `GROUP_BY_OPTIONS`/`BALANCE_GROUP_LABELS` family).
- The e2e drives the statement account select through the
  testid-on-host click pattern (`page.getByTestId('statement-account').click()`
  then `page.locator('mat-option').nth(1)` — nth(0) is «Tutti»)
  and finds the current month with
  `.filter({ hasText: /In corso|In progress/ })`.

## Backend/frontend pitfalls (issue #25 — spending comparison, ADR-042)

- **The breakdown pair must be DRAINED at every `render('monthly')`
  site**: the wiring leaves TWO pending windowed category requests
  (`group_by=category`) after every statement flush (or ONE for the
  archive's oldest month — the `of(null)` placeholder). A later
  non-discriminating `expectOne((r) => r.url === ACTIVITY_URL)`
  over-matches ("found 3 requests") and `http.verify()` fails. The
  spec's `drainBreakdown()` helper `http.match`es the pair, sorts
  by the `from` param ascending (earlier = previous) and flushes
  `BD_PREV`/`BD_CURR` defaults — call it after EVERY flush that
  re-runs the statement (inside `render`, favorites, filters,
  chips, navigation, guards tests).
- **A drain flush needs `fixture.detectChanges()` after it** (the
  zoneless pin): without it the DOM still shows the loading branch
  (the spinner REPLACES the pies/observations/table) and the
  assertions read `undefined`/`0` — the empty-month and oldest-month
  tests failed exactly there.
- **The observations' changed-tie order is name ascending**: two
  categories with equal |Δ| (50,00) sort Affitti before Alimentari
  (the module's `|Δ| desc → name` contract) — assert the pair in
  that order.
- **`useGrouping: true` DOES group 4-digit integers in it-IT**:
  2000 renders `2'000,00` (the ADR-017-era note "it-IT does not
  group 4-digit integers" predates the boolean and was about the
  default/auto path — the refunds assertion pins `2'000,00`).
- **`monthLabel` is a component METHOD**: the Altre dialog title
  needs `this.monthLabel(period)` (a bare call is TS2663).
- **The ADR-017 imperative refresh**: `refreshBreakdown()` is
  called from the month fold's `next` callback and from
  `openStatementMonth` — never a component `effect()` (the
  browser-flush trap); `setStatementAccount` flows through
  `applyStatement` → the same callback, so the scope survives by
  construction (the navigation e2e asserts `account=1` on BOTH
  windowed folds).
- **e2e month choice**: BOTH sources (real `data/money.sqlite` and
  the fixture) start at **2001-01 with data in its first months**
  (real TRN: 16 ops in 2001-01) — the oldest archive row
  (`.last()`, reverse-chronological) is the no-history branch and
  `statement-next` lands on a month with expense data in BOTH
  modes; keep the assertions shape-based (the volume accumulates).
- **The pie/dialog stacking probe**: `.statement-pies` stacks
  below 719.98 px in the GLOBAL `styles.scss` (the component scss
  freeze at 7.93 kB held — #25's rules never touched
  `reports.component.scss`); the e2e asserts the bounding boxes
  (curr's y > prev's y + half its height) at a 360×740 viewport.
- Baselines after #25: cargo workspace **283** · desktop **6** ·
  vitest **519** (37 files — `statement-breakdown.spec` 22,
  `pie-chart.component.spec` 11, `statement-detail-dialog.spec` 9,
  the reports spec 41 → 46) · e2e **74** · smoke **128** ·
  commands **105** · schema **15** · initial bundle **749.50 kB**
  (warn-only vs the 600 kB line — the ~18×2 new i18n keys; the
  1 MB error budget holds) · `reports.component.scss` **7.93 kB**
  (frozen, warn-only vs 4 kB).

## Frontend pitfalls (issue #26 — Elenco operazioni, ADR-043)

- **`forkJoin([])` emits ASYNCHRONOUSLY in this rxjs** (probe:
  `forkJoin([]).subscribe(() => sync = true)` then read `sync`
  synchronously → false; a non-empty forkJoin whose sources are
  flushed synchronously still emits sync). The zero-category
  detail dialog stayed in its loading branch in the reports spec —
  the component **guards the empty scope in the constructor**
  (rows/truncated/loading set synchronously) instead of relying on
  the scheduler; a `vi.waitFor` in the spec would have hidden the
  browser-visible flash.
- **Material 21 has NO `MatStrokedButton` export** (verified in
  `fesm2022/button.mjs`: `MatButton`'s selector covers
  `button[mat-stroked-button]`, and `MatDialogModule` exports no
  button directives — the #25 seed's bare `mat-button` rendered
  unstyled): import `MatButton` (+ `MatIconButton` for icon
  buttons), never a stroked-button class.
- **`http.match()` returns `TestRequest[]` exposing only
  `.request`**: `req.url` is TS2339 — use `req.request.url`; the
  matcher PREDICATE receives the `HttpRequest` (which has `.url`).
- **Sorting/paging helpers are exported pure functions**
  (`detailSortToggle`, `sortDetailRows`) so the nulls-last-in-
  BOTH-directions, id-tie-break and undated-sentinel contracts get
  direct unit tests without TestBed (the `sortAccounts` #21
  precedent); the component's `ariaSort(key)` is the accessible
  twin (the register pattern).
- **Close-restore pattern** (the acceptance clause): `openDetail`
  captures `document.activeElement` + `window.scrollY` BEFORE
  `dialog.open` and restores both in `afterClosed` (focus only
  while `trigger.isConnected`) — pinned by a vitest test that
  focuses a row, clicks it, closes and asserts activeElement.
- **Splits load per PAGE, never per merge**: the `forkJoin` runs
  over `pageRows()` (25 rows) after every load/sort/page change
  (which resets the expansion); an error answer is an honest-empty
  map, not a dialog failure.
- Baselines after #26: vitest **534** (37 files — dialog spec
  9 → 20, reports spec 46 → 50) · e2e **74** (the #25 test
  extended, not added) · smoke **128** · cargo workspace **283** ·
  desktop **6** · commands **105** · schema **15** (frontend-only)
  · initial bundle **750.31 kB** (warn-only vs 600 kB — the 7×2
  new i18n keys; the 1 MB error budget holds) · dialog inline
  styles under the 4 kB component-style warn line ·
  `reports.component.scss` **7.93 kB** frozen (the one new rule,
  `.statement-pie-total`, went to `styles.scss`).

## Frontend pitfalls (issue #22 — personal spending lists, ADR-044)

- **Group headings follow LEDGER order, not tree order**:
  `interleaveGroups` emits a heading before the FIRST row of each
  contiguous run of the date-descending page rows — a spec that
  expects tree order fails on the first run's row order (the
  fixture's «Senza categoria» run heads the list because its row
  is the newest).
- **`sharePercent` normalises a zero numerator to +0**: V8's
  `Intl.NumberFormat('it-IT', {style:'percent'}).format(-0)`
  renders «-0,0 %» (the sign survives), so `part === 0 ? 0 :
  part / whole` — pinned with `Object.is` in the module spec.
- **`http.match(pred)`'s predicate receives the `HttpRequest`**
  (`.params.get(...)` works) but the RETURNED `TestRequest[]`
  elements expose `.request.params` — bare `.params` on a match
  result is TS2339 (the #26 `.request` family, new instance).
- **Merged per-account rows tie-break by id descending on equal
  dates**: a spec flushing two accounts' rows without explicit
  dates gets the wrong first row («expected '3' to be '1'») —
  give each flushed row its own date.
- **The catalogue title rename moved two pins**: the favourites
  hint expectation (`reports.catalog.spendingCategory.title` →
  `reports.catalog.destinations.title`) and the active-entry
  table (now FIVE spending entries) in `report-catalog.spec.ts`.
  A catalogue edit shifts both — grep the spec for the old key.
- **The direction filter must assert ZERO extra requests**
  (`http.match(() => true)).toHaveLength(0)` after the toggle,
  both directions): it is a computed over the page rows — a
  refetch would break the «client-side, never refetching» clause
  and the forkJoin handles.
- Baselines after #22: vitest **569** (38 files — new
  spending-list spec **20**, reports spec 50 → **63**, dialog
  spec 20 → **22**, catalog spec repinned) · e2e **76** (+2: the
  catalogue listing and the spend-list fold) · smoke **128** ·
  cargo workspace **283** · desktop **6** · commands **105** ·
  schema **15** (frontend-only) · initial bundle **754.19 kB**
  (warn-only vs 600 kB — the new i18n keys; the 1 MB error budget
  holds) · `reports.component.scss` **7.93 kB** frozen (the new
  rules went to `styles.scss`).

## Frontend pitfalls (issue #23 — cash flow & budget reports, ADR-045)

- **The reports spec's `render()` takes an ENTRY id, never a
  view id**: `render('budget')` is not a catalogue id — the
  deep-link helper silently fell back to the `annual` default
  (all four budget tests failed on undefined testids). The
  entries are `budget-personal`/`budget-variance` (the views
  are `budget`/`budgetvariance`); the bare-`budget` fallback is
  the same family as the #18 unknown-id trap.
- **`budget-period-note` is a SIBLING of the table element**:
  the shared `xm-budget-variance-table` renders the note OUTSIDE
  `.table-scroll` (the budget page's DOM, preserved) — a
  period assertion querying the table's `textContent` reads
  nothing; target `[data-testid="budget-period-note"]`.
- **A period-less budget still answers a variance object**: the
  endpoint returns `months: null` with null figures (the budget
  page's plan-only behaviour — the reports component ALWAYS
  calls it, parity) — `budget-figures` must be guarded with
  `@if (variance.months !== null)`, and an EMPTY budget list
  fires no variance request at all (the render helper's flush
  is conditional on the list length).
- **The projection chain needs BOTH the account filter AND a
  resolved window**: `loadProjection` runs only when
  `accountFilter()` is non-null and the fold's `from`/`to` are
  non-null — take the window from the RESPONSE's resolved dates,
  never the controls (an open window still projects the ledger
  coverage); a failed projection is a silent null (the hint
  renders, the panel does not).
- **The annual reconciliation is scope-guarded three ways**:
  `findFullYear` (a LITERAL `YYYY-01-01`/`YYYY-12-31` window
  only — a preset window never reconciles), no entity filters
  AND `baseCurrency === null` (the annual report is an
  unconverted sum) — otherwise the note hides itself rather
  than comparing mismatched scopes.
- **The e2e budget gating mirrors the /budget page's test**:
  the REAL_SOURCE seeded budget has NO period (plan-only
  assertions: `budget-plan-only` visible, `budget-period` and
  `budget-figures` hidden); the fixture seeds a dated budget
  the selector picks first (`budget-period` visible). The
  variance view's `budget-period-note` falls back to
  `budget.noPeriod` on the real source (`/periodo/i`).
- **A catalogue edit moves three pins together**: the vitest
  catalog spec's length (13 → **17**) AND its active-entry
  spending table (now NINE entries), and the e2e catalogue
  listing (`toHaveCount(5)` → **9** + the titles list).
- Baselines after #23: vitest **597** (39 files — new
  cash-flow spec **19**, reports spec 63 → **72**, catalog
  spec repinned) · e2e **80** (+4: the cash flow + projection
  chain, the income/expense totals + annual link, the budget
  summary + manage link, the variance table) · smoke **128** ·
  cargo workspace **283** · desktop **6** · commands **105** ·
  schema **15** (frontend-only) · initial bundle **758.15 kB**
  (warn-only vs 600 kB — the 25×2 new i18n keys; the 1 MB
  error budget holds) · `reports.component.scss` **7.93 kB**
  frozen (the new rules went to `styles.scss`) ·
  `budget-variance-table.component.scss` under the 4 kB line.

## Frontend pitfalls (issue #14 — favorite accounts, ADR-046)

- **The filled star is a `font-variation-settings` override**: the
  global `.material-symbols-outlined` rule in `styles.scss` pins
  `'FILL' 0` for every glyph — `.favorite-btn.is-favorite
  .material-symbols-outlined` must re-set the full axis triplet
  (`FILL 1, wght 400, GRAD 0, opsz 24`), and the selector must be
  tag/class-aware (the `.xm-icon.xm-icon--chip` family: a bare class
  loses to the global rule's specificity or matches nothing).
- **One signal for two pages = ONE root service**:
  `FavoriteAccountsService` owns the single
  `persistedSignal<number[]>('home.favoriteAccounts', [],
  { validate: isNumberArray })`; the write-back effect is anchored to
  the UiPreferencesService injector (the ADR-017 pattern — a bare
  component `effect()` never flushes in the browser). A runtime
  validator is mandatory because the storage JSON is hand-editable
  (the corrupt-entry vitest test pins it).
- **Staleness is computed, never pruned**: the dashboard's
  `favoriteAccounts` is a `computed` filtering the LOADED accounts by
  the persisted ids — a removed account id simply stops matching and
  the selection recovers if the account returns. Never prune inside
  the service (it would race the accounts request and lose the id).
- **The overview spec now needs `localStorage.clear()` in
  beforeEach**: the favorites card reads persisted storage on mount,
  so a previous test's seed would leak into the next one (the
  accounts-spec convention, extended to the overview).
- **D11 scope reading**: the star is a **display preference** (the
  `hideClosed` family) — no confirmation dialog, no snackbar; the
  filled star IS the feedback. Contrast the #31 tax toggle (a direct
  row-level state action → confirm). Documented in ADR-046.
- **E2e account rows carry no `data-id`**: the favorites test reads
  the name from the row's `.account-name__text` and polls the storage
  shape (`JSON.parse(raw).length === 1`) — never build the poll value
  from a row attribute that does not exist. Rows are looked up
  `.first()` anyway (the accumulated-volume family).
- **The Dashboard describe runs FIRST on a wiped volume**: the owned
  database has zero accounts until the ETL runs (every other
  describe seeds it in its own `beforeEach`) — the favorites test
  POSTs `/owned/etl` through `page.request` itself, or
  `account-row` never appears (the first full run's failure).
- **The #25 pie-stacking probe is now POLLED**: `xm-pie-chart`
  re-renders its svg on a viewport resize, so a one-shot
  `boundingBox()` right after `setViewportSize` can measure the two
  figures mid-re-layout (the second failure of the run: curr read on
  prev's row). `expect.poll` on the geometry keeps the contract and
  absorbs the transient.

## Frontend pitfalls (issue #13 — quick actions, ADR-047)

- **`persistedSignal` called directly in a component IS safe** (its
  write-back effect anchors to the UiPreferencesService injector —
  the ADR-017 trap was a BARE component `effect()`). A shared root
  service is only needed when TWO pages share the selection
  (#14's favorites); the dashboard-only quick-actions selection
  injects the signal itself.
- **The `?new=1` auto-open fires inside the dropdown forkJoin's
  `next`** (the entry dialog's account/category/payee lists are
  populated by then) and is guarded by a flag so later reloads
  never re-open it — the schedule prefill pattern verbatim. The
  transactions spec's fake `ActivatedRoute` must expose the `new`
  key or the field-init read silently gets null.
- **Dialog-toggle specs need `TestBed.flushEffects()` +
  `fixture.detectChanges()` INSIDE the `vi.waitFor` callback**:
  afterClosed schedules the write (the D11 family) and the
  write-back effect is anchored to the service's injector — a
  bare poll of localStorage can spin to the timeout.
- **mat-checkbox dead zone again**: specs and e2e click the
  checkbox's `input`; `[attr.data-action]` on the host locates it
  (`mat-checkbox[data-action="record-transaction"] input`).
- **`.click()` on a `querySelector(...)!` result is TS2339 on
  `Element`** — cast to `HTMLButtonElement`/`HTMLInputElement`
  (the happy-dom cast family; the build caught it, not vitest).
- Baselines after #13: vitest **616** (40 files — quick-actions
  spec 6, overview spec 17, transactions spec 33) · e2e **82** ·
  smoke **128** · cargo workspace **283** / desktop **6** /
  commands **105** / schema **15** unchanged (frontend-only) ·
  initial bundle **760.79 kB** (warn-only vs 600 kB — the 13×2
  new i18n keys; the 1 MB error budget holds) ·
  `overview.component.scss` under the 4 kB warn line.

## Frontend pitfalls (issue #15 — reminders, ADR-048)

- **The reminders card owns its request** (a separate
  `loadReminders()` with its own loading/error/retry signals):
  the #17 independent-states clause — a schedule failure must
  not hide the rest of the dashboard. Every overview-spec test
  now ALSO flushes `GET /owned/occurrences` (the
  `afterEach(http.verify())` family); `flushAll`/`render` grew
  a third `occurrences` parameter.
- **The local-date boundary lives in the pure module**:
  `core/reminders.ts` `localTodayIso()` composes the LOCAL
  calendar date — the schedule page's `todayIso()` stays a UTC
  `toISOString()` slice by design (both coexist; the acceptance
  tests the local one). The dedup key is
  `(recurrence_id, due_date)` — the tie-break test must use
  TWO rules, or the dedup collapses a same-rule same-date pair
  before the sort ever sees it (vitest caught it).
- **The `?occurrence=<id>` deep link** (schedule page): the row
  renders on the change-detection tick AFTER the signal writes,
  and in the browser a single `queueMicrotask` is NOT ordered
  after that tick (the first e2e run found the row class-less
  after 15 s; vitest's `vi.waitFor` masked it). The scroll +
  `.occurrence-row--linked` lookup therefore RETRIES on a
  25 ms timeout chain (20 attempts) — the component-side twin
  of the e2e `expect.poll` idiom. happy-dom has no scroll
  geometry → `row.scrollIntoView?.(...)`.
- Baselines after #15: vitest **631** (41 files — reminders
  spec 10, overview spec 21, schedule spec +1) · e2e **83** ·
  smoke **128** · cargo workspace **283** / desktop **6** /
  commands **105** / schema **15** unchanged (frontend-only) ·
  initial bundle **761.65 kB** (warn-only vs 600 kB — the 7×2
  new i18n keys; the 1 MB error budget holds) ·
  `overview.component.scss` + `schedule.component.scss` under
  the 4 kB warn line.

## Frontend pitfalls (issue #16 — position card, ADR-049)

- **The two net-worth URLs carry query params**: every spec grab
  is the predicate form `(r) => r.url === '/api/v1/owned/reports/
  net-worth'` (and `…/history`) — the T05 family; the string form
  reads "found none" and the throwing `afterEach(http.verify())`
  cascades. `flushAll`/`render` grew TWO position parameters
  (defaults: empty snapshot + empty history) and a shared
  `flushPosition()` helper — the four manual-handle tests
  (degraded, first-run, error-card, reminders-error) call it too,
  or their `http.verify()` fails on the two unflushed requests.
- **The card's forkJoin cancels its own sibling**: the
  error+retry test grabs BOTH handles first and flushes the
  HISTORY before the failing snapshot (the cancelled-sibling
  family, inside the card — the main page forkJoin is untouched).
- **A single-observation series drew a zero-length invisible
  path**: the line-chart now dots SPARSE series (≤ `SPARSE_DOT_MAX`
  = 12 dates → one `circle.xm-chart__dot` per non-null
  observation, `r=4` + a 2px surface ring); dense series stay a
  pure line. Existing specs count PATHS, never circles — the
  4-date SERIES fixture dots harmlessly.
- **The reconciliation assertion is a string equality**: the
  chart's `fmt(null currency)` and `xm-amount [currency]="null"`
  are the SAME idiom (LOCALES + `regroup` + the same decimal
  options) — trim BOTH sides (xm-amount wraps its interpolation in
  whitespace; the chart's `<td>` too) and compare. The engine
  guarantees the dates match: `month_grid` caps the last bar AT
  `to` (`grid_as_of`), and the card passes `to = as_of =
  localTodayIso()` → the last point IS the snapshot.
- **The chart table twin's rows**: `chart-table tbody tr` →
  `<th scope="row">` (formatted date) + one `<td>` per series;
  the toggle is the `chart-view-toggle` BUTTON (click +
  `fixture.detectChanges()` — zoneless).
- Baselines after #16: vitest **637** (41 files — overview
  spec 21 → 26, line-chart spec +1) · e2e **84** · smoke **128** ·
  cargo workspace **283** / desktop **6** / commands **105** /
  schema **15** unchanged (frontend-only) · initial bundle
  **762.45 kB** (warn-only vs 600 kB — the 4×2 new i18n keys; the
  1 MB error budget holds) · `line-chart.component.scss`
  **4.50 kB** compiled (the dot rule — warn-only vs 4 kB, the
  gallery/portfolio precedent accepts) · `overview.component.scss`
  under the 4 kB warn line.

## Backend/frontend pitfalls (issue #29 — category activity & move, ADR-050)

- **The subtree flag is a SETTER, not a constructor argument**:
  `OwnedTransactionQuery::with_category_subtree(bool)` — the
  eleven-argument `new` stays stable for every existing call site
  (api tests, desktop command, persistence tests); the flag is a
  no-op without `category`. Persistence expands the predicate with
  `WITH RECURSIVE subtree(id)` over `categories.parent_id` — the
  same vocabulary as the cycle guard and the frontend's
  `collectDescendantIds`.
- **The wire param is `subtree`, and the frontend never sends
  `false`**: `OwnedTransactionsParams.subtree: Option<bool>` (REST)
  / `subtree: Option<bool>` (the Tauri command — the command count
  stays 105, one argument list grows). The register builds
  `subtree: categoryFilter() !== null && subtreeFilter() ? true :
  undefined` — absence IS direct-only, so the `?category=` deep
  link matches the categories page's direct count out of the box.
- **The register's `?category=` seed is a constructor read-once**
  (the `?new=1`/schedule-prefill family, but from `queryParamMap`
  before the first query); `selectionChange` and `clearFilters()`
  reset `subtreeFilter`. The `filter-subtree` checkbox renders ONLY
  while `categoryFilter() !== null`.
- **The categories page's persisted state for #29**:
  `categories.expanded` (a persisted `number[]` rehydrated into a
  computed `Set`), `categories.groupFilter` and
  `categories.activityTarget` (the ONE-SHOT focus target: the
  navigation writes the id, the re-created component re-focuses the
  matching `category-activity` button through a bounded retry chain
  — 25 ms × 80 = 2 s, widened from 40 for the e2e stack's slower
  first paint — then clears it to null). The tax filter and search
  stay ephemeral (the #31 family).
- **The move dialog ECHOES the whole `CategoryInput`** (the #31
  trap: a PATCH of only `parent_id` would silently clear the group
  assignment — `group_id: category.group_id` rides along); the
  picker excludes the editing id AND its descendants
  (`collectDescendantIds`), so cycles are unselectable client-side
  and the server's level recompute stays the authority.
- **Vitest traps hit**: the categories page describe needs
  `provideRouter([])` (the component injects Router — NG0201
  otherwise); the transactions spec's fake `ActivatedRoute`
  `queryParamMap.get` dispatch chain needs the `category` key;
  `document.querySelectorAll` for mat-options needs the
  `<HTMLElement>` generic (TS2339 on Element.click); a
  `vi.spyOn(router, 'navigate')` helper needs NO explicit
  MockInstance annotation (inference beats a missing import).
- **E2e traps hit**: the register's count lives in `.pager__count`
  ONLY — the whole pager also carries «Pagina X di Y» digits; read
  the span and `match(/\d+/)`. Return preservation drives
  `page.goBack()` (SPA history re-creates the categories
  component, which then reads the persisted expansion and runs the
  focus chain); the count match is EXACT (`toBe(displayed)`, the
  default is direct-only by construction) while the subtree is
  `>=` (the real source's Alimentari may carry no descendants).
  'Alimentari' (exact name) exists in BOTH sources; the deep leaf
  and the move target are REAL_SOURCE ternaries.
- **Smoke probe**: `?category=<id>&subtree=true` with the
  value-regex tail (`grep -q "\"total\":[0-9]"` — bare `"` before
  the closing `'`; the id comes from `categories_json`'s first
  `"id":` — the same grep/cut idiom as the #28 group probe).
- Baselines after #29: cargo workspace **285** (api
  `owned_transactions_category_subtree` + persistence
  `register_category_subtree_expansion`) · desktop **6** · vitest
  **653** (41 files — transactions spec 33 → 38, categories spec
  +11 → 57) · e2e **87** · smoke **129** · commands **105** ·
  schema **15** (no migration) · initial bundle **763.35 kB**
  (warn-only vs 600 kB — the new i18n keys; the 1 MB error budget
  holds).

## Backend pitfalls (issue #35 — schedule fidelity, ADR-051)

- **`upsert_recurrences` probes the source per run**:
  `table_has_column(src, "TRN", "htrnSrc")` decides between the
  paired-identity pass and the family fallback — a source WITH the
  column but zero pairs (the golden export: all links NULL) still
  takes the has_link path and produces family anchors. Never assume
  the column's presence from the fixture alone.
- **Partition BEFORE grouping**: the paired pass consumes rows whose
  `htrnSrc` resolves in the partner set (`SELECT htrn FROM TRN` —
  every htrn, not just copies); the rest go to the family
  `BTreeMap` (ORDER BY `(dt, htrn)`, last row = anchor). The two
  passes are disjoint ⇒ no `source_id` collision; both share
  `upsert_recurrence_rule`. A `&String` destructured from a
  `&ScheduledRow` compares with `!=` only via `.as_str()` (E0277
  `String` vs `&String`).
- **The reconcile mirrors the policy**: check `rows/recurrences`
  branches on `has_link` (paired count + unpaired family count vs
  the source's own partition; the plain family formula otherwise).
  The check NAME is unchanged — the `checks.len() == 30` pins hold.
- **The live stack's owned DB accumulates lineage rules**: an e2e
  import run leaves fixture recurrences at offsets 1/2 (source_ids
  1001001/1001004/2001001/2001004 = the fixture anchors 1001/1004 ×
  LINEAGE_STEP). A live-stack probe of `/owned/recurrences` therefore
  reads **33** (29 real paired + 4 fixture-lineage), never 29 —
  compare source_ids against the paired set, not the raw count.
- **The real source's schedule facts** (re-probed 2026-12-30):
  `htrnSrc` non-null on **58** rows (ADR-014's "59" was a
  miscount — corrected there), all resolvable, bidirectional 1:1,
  partners all `frq = −1` copies; 29 scheduled rows (frq −1×12959 /
  3×10 / 4×4 / 5×15); `szId` NULL on all scheduled rows; `cFrqInst`
  non-null on exactly the scheduled rows (ambiguous — flagged, not
  modelled); `PMT`/`AUTO`/`TAXLINE`/`PORT_REC`/`TRN_INVOICE`/
  `TRN_OL`/`TRN_SPLIT` 0 rows; 0 scheduled rows in `TRN_XFER`
  (its columns are `htrnFrom`/`htrnLink` — there is no `htrn`).
- **The package spelling trap inverted**: the cargo **package** is
  `xmoney-persistence` (`cargo test -p xmone-persistence` fails
  "did not match any packages"); the **cache volume** keeps the
  historic `xmone-cargo-cache`.
- **Backend-only issue, but smoke still re-runs**: smoke POSTs the
  ETL itself and probes `],"ok":true` — the rebuild
  (`docker compose build xmoney-backend && up -d`) plus smoke is the
  live-stack verification (129/129, source checksum unchanged).
- Baselines after #35: cargo workspace **287** (plain AND
  JRE-augmented — the 2 new ETL tests:
  `paired_identities_and_the_family_fallback`,
  `pairing_column_without_pairs_falls_back`; etl tests 14 → 16) ·
  desktop **6** (re-verified) · vitest **653** · e2e **87** · smoke
  **129** · commands **105** · schema **15** (no migration) ·
  version 0.1.0 · initial bundle **763.35 kB** (warn-only; unchanged
  — no frontend surface).

## Frontend pitfalls (issue #32 — agenda, ADR-052)

- **Zoneless detectChanges after EVERY click/signal-write in the
  schedule spec**: the agenda tests failed five ways on the first
  run because a row click (signal write) left the DOM stale —
  `fixture.detectChanges()` after each click/KeyboardEvent before
  asserting the context panel, `data-selected` or the deep-link
  hrefs (the ADR-017 family, new instance).
- **`TestBed.overrideProvider` fails once the module is
  instantiated** (categories spec: the beforeEach's
  `TestBed.inject(HttpTestingController)` instantiates it) — the
  schedule-spec pattern is the fix: a module-level mutable
  `routeParams` object read by an ActivatedRoute provider registered
  in `configureTestingModule` (placed AFTER `provideRouter([])` so
  it wins the token; RouterLink needs a Router or NG0201).
- **`?horizon=` seed semantics**: a param present ALWAYS sets the
  signal (`isHorizonKey(param) ? param : '1m'`) — gating on
  `isHorizonKey(param)` alone left an invalid key at whatever
  persisted storage held (a previous test's write could leak). The
  deep link deterministically wins; an unknown key falls back to
  the default, never to storage.
- **The context panel needs NO new request**: `OwnedAccount.balance`
  / `currency_iso` are already loaded by the page's forkJoin — the
  balance block reads them from `accounts()`. The ledger deep link
  works because `record_occurrence` dates the transaction at the
  due date (`{account, from: due, to: due}` finds it exactly).
- **E2e horizon switch**: single mat-select open per test (the #28
  mid-exit trap); the «Tutto» option is found by
  `locator('mat-option').filter({ hasText: /Tutto|All dates/ })`;
  the row-count growth assertion is `expect.poll(...).
  toBeGreaterThan(before)` (the materialised grid carries +365 d
  rows, so lifting the bound strictly grows the list on BOTH
  sources — shape-based, the volume accumulates).
- The agenda REPLACES the flat occurrences table but keeps every
  testid — group headings are interleaved `<tr class="agenda-group"
  [attr.data-testid]="'agenda-group-' + group.key">` rows; vitest
  reads group membership by walking `nextElementSibling` from the
  heading until the next heading (`groupRows` helper).
- Baselines after #32: vitest **673** (42 files — agenda.spec new,
  schedule spec +6, quick-actions +1, categories +1) · e2e **89** ·
  smoke **129** · cargo workspace **287** / desktop **6** / commands
  **105** / schema **15** unchanged (frontend-only) · initial bundle
  **764.92 kB** (warn-only vs 600 kB — the 17×2 new i18n keys; the
  1 MB error budget holds) · `schedule.component.scss` **4.46 kB**
  compiled (warn-only vs 4 kB — the line-chart 4.50 / gallery 4.77
  precedent accepts).

## Frontend pitfalls (issue #33 — calendar, ADR-053)

- **An `@if` block opened inside a nested div must CLOSE at the same
  nesting level**: the view-mode `@if (viewMode() === 'list') {` was
  opened inside `.section__header` but its `}` sat after the header
  div closed — the Angular parser reported the NG5002 cascade
  ("Unexpected closing tag div/section") at the FILE END while an
  HTML tag-balance checker said the file was fine (the T06
  missing-brace family, new instance). Move block control-flow to
  the section level; `parseTemplate` surfaces `ast.errors` when in
  doubt.
- **`settings.t(key, params)` params are `Record<string, string>`**
  (TS2322 on numbers): the cell's «N scadenze» and «+N altri» labels
  go through `.length.toString()` / `.toString()` (the `{n}`
  interpolation family — `String(...)` is not a template global).
- **The `expectOne`-CONSUMEs family, new instance**: inside
  `vi.waitFor`, `JSON.parse(post.request.body)` threw (the TestRequest
  body is the OBJECT, not a string) — the retry then found the
  already-consumed request ("found none"). Compare the body with
  `toEqual({...})` directly (the register spec's idiom), never
  re-parse it inside a retrying callback.
- **A spec helper's fixture parameter needs the methods it calls**:
  `switchToCalendar(fixture: { componentInstance: unknown }, …)`
  calling `fixture.detectChanges()` is TS2339 — widen the signature
  (`{ componentInstance: unknown; detectChanges(): void }`).
- **The e2e month walk is shape-based**: the default anchor is the
  CURRENT month and the fixture seeds no December rows — the calendar
  e2e walks forward (≤ 6 clicks) until a cell carries a chip before
  opening the day panel (the real source has rows every month; the
  fixture needs one step). Never pin the month with entries.
- Baselines after #33: vitest **707** (43 files — calendar.spec new
  20, schedule spec +12, transaction-dialog spec +2) · e2e **91** ·
  smoke **129** · cargo workspace **287** / desktop **6** / commands
  **105** / schema **15** unchanged (frontend-only) · initial bundle
  **765.93 kB** (warn-only vs 600 kB — the 26×2 new i18n keys; the
  1 MB error budget holds) · `schedule.component.scss` **7.43 kB**
  compiled (warn-only vs 4 kB, under the 8 kB error line — the
  portfolio 7.63 / reports 7.93 precedent accepts; the NEXT scss
  addition moves to `styles.scss`).

## Backend/frontend pitfalls (issue #34 — one-off items, occurrence review, ADR-054)

- **The schema-probe sites are SIX**: the five known ones (`owned.rs`
  tests, `api.rs` `owned_info_endpoint` + the `migrations[N]["name"]`
  probe, `smoke.sh`, `tests/e2e/app.spec.ts`, the desktop `setup.rs`
  bootstrap test) **plus** the `count("schema_migrations")` row pin
  inside `seed_data_round_trips_through_info` — the old "five sites"
  note missed it; migration `0016_one_off_overrides` bumped every
  site 15 → 16 together.
- **`http.match(() => true).length` reads `open` AFTER consumption**:
  `expectOne` CONSUMEs (known family) — a consumed POST leaves `open`
  empty, so the record-idempotency pin is `.toBe(0)` with the comment
  «a stray second POST would show up here», never `.toBe(1)`.
- **`RecurrenceDialogComponent` has its OWN inline describe inside
  `schedule.component.spec.ts`** (the `setup(data)` → `{ fixture,
  root, closed[] }` pattern): a standalone
  `recurrence-dialog.component.spec.ts` was created and DELETED — the
  once-mode tests go inside the inline describe with the cast-driven
  `fillRequired(fixture: ComponentFixture<…>)` helper (and
  `ComponentFixture` joins the `@angular/core/testing` import).
- **The estimated marker reads `occurrence.estimated`** (SUPERSEDING
  #33's pending-derived «Prevista»): a spec fixture defaulting
  `estimated: false` renders no marker at all — the day-panel test
  needed explicit `estimated: true` on its pending occurrences.
- **Five occurrence fixture helpers carry their own default** (the
  TS2322 required-field family — `category_id`/`payee_id`/
  `estimated`): agenda/calendar/reminders/overview default
  `estimated: true`; the schedule page spec defaults `false`
  (neutral — the review tests override it explicitly). Keep all five
  in sync when the model grows.
- **The review save is ONE PATCH of the whole 7-key body** (every
  field + `confirmed: true`) — the D11 family: grab it inside
  `vi.waitFor` (afterClosed schedules it), compare the body with
  `toEqual` (never re-parse inside a retrying callback — the #33
  trap), then `flushLoad` the reload and assert the snackbar.
- **The two-tier drop policy is pinned through an anchor edit**: a
  memo-only rule edit (anchor unchanged) keeps the confirmed
  occurrence; a start/frequency change drops ALL pendings — the e2e
  confirms the occurrence, edits the memo and polls that the
  occurrence survives with the reviewed amount/date.
- **`once` mode hides the end date and forces `end_date` null on
  save** (the end<start period check is gated off — a one-off's
  «end» before its start no longer blocks); the rule row renders the
  bare start date as its period (`periodOf`'s once branch).
- **Record idempotency is pinned twice**: the backend Immediate-tx
  (a Recorded occurrence returns the SAME linked transaction) + the
  frontend `recordingIds` guard (the record button disables while its
  POST is in flight); the e2e replays two raw POSTs and asserts the
  same id, amount and memo.
- Baselines after #34: cargo workspace **289** (plain AND
  JRE-augmented) · desktop **6** (re-verified — the setup.rs
  bootstrap pin) · vitest **721** (44 files — the review-dialog spec
  7, schedule spec 33 → 40) · e2e **92** · smoke **130** · commands
  **105** (unchanged — `OccurrenceInput` grows in place, the services
  are pass-through) · schema **16** (six probe sites) · initial
  bundle **767.66 kB** (warn-only vs the 600 kB line — the 17×2 new
  i18n keys; the 1 MB error budget holds) ·
  `schedule.component.scss` **7.43 kB** unchanged (the review
  dialog's styles are inline `styles: [...]`).
