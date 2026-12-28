# Task 014 — Backup & restore — final report

**Scope.** The owned database (`/owned/xmoney.sqlite`, the
`xmoney-owned` named volume) is the stack's only writable state: a
lost volume would lose every user edit since the last ETL. The task
adds timestamped online backups of that file — rusqlite's backup
API, a `xmoney-backups` named volume, retention pruning, three API
endpoints and a «Backup» card on the Settings page (run + restore
through the D11 confirm). The Money source export stays immutable
and untouched; the checksum probe confirms it.

Related: [ADR-025](../architecture/decisions.md),
[functional-coverage.md](../functional-coverage.md),
[ROADMAP.md](../ROADMAP.md).

## 1. Activities performed

### Backend (`xmoney-persistence`, `xmoney-api`)

- **`xmoney-persistence/Cargo.toml`**: the `backup` feature joins
  `bundled` on rusqlite 0.44.
- **`src/owned.rs`**: `OwnedDatabase::backup_to(dest)` /
  `restore_from(src)` — `Connection::backup(MAIN_DB, dest,
  NO_PROGRESS)` / `Connection::restore(...)`; the destination is
  opened (and created) by rusqlite, so the parent directory must
  exist.
- **`xmoney-api/src/backup.rs`** (new): `BackupConfig`
  (`XMONEY_BACKUP_DIR` default `/backups`, `XMONEY_BACKUP_KEEP`
  default 10 — blank/unparsable/zero fall back), `BackupInfo`
  (name/size/RFC 3339 stamp decoded from the filename), the strict
  name pattern `xmoney-<8 digits>-<6 digits>.sqlite`,
  `list_backups` (newest first; a missing directory is an empty
  list, not an error), `create_backup` (the stamp comes from
  SQLite's own clock — `strftime('now')`, UTC — then backup +
  prune-oldest) and `restore_backup` (bad name → 400
  `invalid_parameter`, unknown valid name → 404 `not_found`).
  Three unit tests (name pattern, list over written files, missing
  directory).
- **`src/state.rs` / `src/lib.rs` / `src/main.rs`**:
  `AppState.backup: BackupConfig`, built from the environment at
  boot; the two env vars are documented in the binary header.
- **`src/handlers.rs` / `src/router.rs` / `src/openapi.rs`**:
  `GET /owned/backups`, `POST /owned/backups`,
  `POST /owned/backups/{name}/restore` (utoipa 6 pattern: the
  `__path_owned_backup*` imports + the bare names in `paths()`,
  the `BackupInfo` schema).
- **`tests/api.rs`**: two integration tests — the round trip
  (ETL-seeded database → empty list → create → listed → user
  account → restore → the account is gone → 400/404 name
  validation) and the prune (`keep = 2`, three pre-written files,
  the oldest deleted, newest first); `test_app_with_backup` gives
  the tests a controlled directory and retention count.

### Frontend

- **`core/models.ts` / `core/api.service.ts`**: the `BackupInfo`
  mirror and `backups()` / `createBackup()` /
  `restoreBackup(name)` (the name goes through
  `encodeURIComponent`).
- **`pages/settings/settings.component.ts`**: the «Backup» card —
  the list on construction, «Esegui backup» (busy signal →
  disabled button + «Backup in corso…»), per-row «Ripristina»
  through `ConfirmService` (the question names the backup file),
  snackbars for created/restored/failed. Every `takeUntilDestroyed`
  carries the injected `DestroyRef` (the no-argument form throws
  NG0203 when `loadBackups()` is re-invoked from a subscribe
  callback — the Task 006 lesson).
- **`core/i18n.ts`**: the eleven `settings.backup.*` keys, it + en.

### Stack, tests, scripts

- **`docker/backend/Dockerfile`**: `/backups` pre-created and
  chowned 10001 next to `/owned` (a fresh named volume inherits
  the ownership); `XMONEY_BACKUP_DIR`/`XMONEY_BACKUP_KEEP` ENV
  defaults.
- **`compose.yaml`**: the `xmoney-backups` named volume mounted at
  `/backups` + the env passthrough; **`.env.example`** documents
  both variables.
- **`tests/e2e/app.spec.ts`**: the Settings backup test — run a
  backup (the row count grows, polled), restore the newest through
  the D11 confirm (the snackbar, filtered by text: the «Backup
  creato.» container may still be exiting), the list survives.
- **`scripts/smoke.sh`**: five probes — list answers, create
  matches the timestamped pattern, the new backup is listed,
  restore 200s, bad name 400s.

## 2. Decisions

- **ADR-025** (accepted): the online backup API over a file dump or
  VACUUM; the volume + prune-on-backup retention; the validated
  filename as the only restore identifier; the user-triggered
  backup (no scheduler) — see the ADR for the consequences and the
  deferrals (automatic backups, off-host replication, compression).

## 3. Pitfalls found on the way

- **`split_once` yields the part *after* the delimiter**: the first
  version of `is_backup_name` matched `(stamp, ".sqlite")` against
  `rest.split_once(".sqlite")` — the second element is the empty
  tail, never the suffix, so *every* name was rejected (the list
  stayed empty while the file existed). `strip_suffix` is the
  tool. The unit tests caught it before the integration tests ran.
- **The smoke probe must carry the bearer**: with the Task 013 gate
  on, `command curl` (the real binary, no token) reaches the auth
  guard first — the bad-name probe 401-ed instead of 400-ing. The
  overridden `curl` (bearer when auth is on) is the right tool for
  handler-level probes.
- **Two snackbars in flight**: the e2e restore test saw a strict
  mode violation — the «Backup creado.» container was still
  exiting when «Database ripristinato.» appeared. Filter
  `mat-snack-bar-container` by text instead of asserting the bare
  locator (the accounts e2e waits the snackbar out; here the filter
  is cheaper).
- **The timestamp comes from SQLite's clock**: two backups inside
  the same second share one name (the second overwrites the
  first — accepted in ADR-025). The prune test therefore writes
  its three "existing" files directly instead of racing the clock.
- **Known patterns reused, not re-hit**: utoipa 6 (`__path_*`
  imports + bare names), the D11 confirm's vitest traps (the
  dialog stays in the DOM; the accept click only schedules the
  POST → `vi.waitFor` around the flush), the e2e volume
  accumulation (row counts are relative, never absolute) and the
  `DestroyRef` injection.

## 4. Verification

| Gate | Result |
| --- | --- |
| `cargo test --workspace` | **112 passed** (107 + 3 unit + 2 integration) |
| vitest (`npm test`) | **246 passed** (240 + 6 settings-spec) |
| Playwright e2e | **46 passed** (45 + 1 backup test, password-enabled stack) |
| `scripts/smoke.sh` | **78 passed** (73 + 5 backup probes) |
| `data/money.sqlite` SHA-256 | unchanged (`ec0e54ce…4ee167c9`) |