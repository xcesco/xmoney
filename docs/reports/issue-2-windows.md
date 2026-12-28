# Issue #2 report — Windows packaging: Tauri 2 IPC, offline EXE, multi-arch images

**Status**: implemented and verified on the Jetson (Docker-only box);
the Windows-VM and GHCR-publishing gate items wait for authorization /
a machine with Windows.
**Date**: 2026-12-28. **Decision**: [ADR-029](../architecture/decisions.md).

## 1. What the issue asked for

Ship the same XMoney revision as:

1. the two Linux images (`xmoney-backend`, `xmoney-frontend`), each
   for linux/amd64 **and** linux/arm64, via Buildx;
2. one Windows x64 download — a single `XMoney-<version>-x64-setup.exe`
   with the **offline** WebView2 installer, no server listener, no
   loopback REST, no Docker, no Axum on Windows;
3. CI on changes; manual previews that publish nothing and move no
   stable tags without authorization.

Strategy B (the issue's own suggestion, adopted): **one Angular
frontend**, transport abstracted behind DI — REST on the web, typed
Tauri IPC on the desktop — and a transport-neutral Rust application
layer reused by both editions. No duplicated logic.

## 2. The shared application layer (commit `1d9fe3c`)

`backend/crates/xmoney-application` was extracted from `xmoney-api`:

- `state.rs` — `AppState` (source slot, owned database, auth config,
  backup config, import config, job store), `SourceSlot` (the runtime
  source swap, ADR-028) and the `require_service`/`require_domain`
  helpers that answer `source_missing`;
- `auth.rs` — the stateless session tokens (Task 013);
- `backup.rs` — the online-backup orchestration (Task 014);
- `import.rs` — the whole preview/confirm/cancel/lineage service
  (issue #1);
- `errors.rs` — `ApiError { code, message }`, the stable error
  vocabulary both adapters serialise identically.

`xmoney-api` keeps the Axum concerns (routes, the status map, the
OpenAPI document) and re-exports shims for the moved items, so the
backend workspace's 145 tests were untouched by the move. The
`docker/backend/Dockerfile` manifest-cache stage lists every workspace
crate manifest (the historic `|| true` trap — `xmoney-application`
was added there in this commit).

## 3. The Angular transport boundary (commit `046c59f`)

- `core/platform.ts` — `IS_DESKTOP`, read from the esbuild `define`d
  `__XMY_DESKTOP__` flag. The `production` configuration defines it
  `false` (the provider-swap ternary folds away in the web bundle);
  the new `desktop` Angular configuration defines it `true`.
- `core/tauri-api.service.ts` — `TauriApiService extends ApiService`
  overriding **all 75** API methods with typed `invoke()` calls;
  `TauriIpc` is the injectable seam the vitest suite fakes. Module
  helpers: `pick()` (omit unset filters), `fileToBase64()` (the
  multipart `File` becomes a base64 payload — the desktop host stages
  it exactly like the multipart part), `wrapError()` (rebuilds an
  `HttpErrorResponse` whose status mirrors the REST status map from
  the `ApiError` code, with the `{error: {code, message}}` envelope —
  `isSourceMissing` and the 409/404/422 branches work unchanged), and
  the `CODE_STATUS` mirror of `xmoney-api`'s map.
- `core/auth.service.ts` — desktop branches: `status()` answers
  `{enabled: false}` without any HTTP probe; `login()`/`logout()` are
  no-ops. Desktop access is the **local OS user** (the issue's
  requirement); no hardcoded credentials anywhere.
- `app.config.ts` — `{ provide: ApiService, useClass: TauriApiService }`
  only when `IS_DESKTOP`.
- **DTO parity tests** (`tauri-api.service.spec.ts`, 8 tests):
  prototype parity against `ApiService` (≥70 methods, every own
  property), the code→status map cases, the `source_missing` 409
  branch, an `OwnedAccount` DTO round trip (nulls included), filter
  omission, the base64 upload payload, the password-omission rule and
  a `{id}`-shaped command argument.
- **Trade documented**: the desktop class body (~8 kB) rides along in
  the web bundle even folded — Angular's decorator metadata
  (`ɵprov`) is a module side effect esbuild cannot shake. The initial
  bundle is 690.66 kB against the 600 kB warn / 1 MB error budgets.

## 4. The Tauri 2 host (this commit)

`desktop/src-tauri` is a **separate Cargo workspace** (`[workspace]`
in its own `Cargo.toml`) with path dependencies on `xmoney-core`,
`xmoney-import`, `xmoney-persistence` and `xmoney-application` — the
backend workspace never sees a Tauri/WebKit dependency, and the Tauri
compile is cached by CI independently.

- **`src/commands.rs`** — 75 `#[tauri::command]`s, one per frontend
  API method, calling the same `OwnedAccess` trait methods, the same
  `DomainService`/`DatabaseService` and the same import/backup
  services as the REST handlers. Every blocking call runs on Tauri's
  blocking pool (`async fn` + `tauri::async_runtime::spawn_blocking`,
  the IPC twin of the Axum `blocking` helper). Shared helpers:
  `run()` (join + `ApiError::from_core`), `parse_order` (the records
  sort-direction validation, unit-tested against the handler's rule)
  and `decode_upload` (base64 → bytes, `invalid_parameter` on junk).
  Three unit tests pin those helpers and the error-code passthrough.
- **`src/lib.rs`** — the builder: `setup()` resolves the app-data and
  resource directories, bootstraps one managed `AppState`, and the
  handler list is exactly the 75 `invoke()` names in
  `core/tauri-api.service.ts`.
- **`src/setup.rs`** — the data lifecycle (issue item 4):
  `DataPaths` (owned DB, generated source, staging root, backup dir —
  all under the per-user app-data directory; **the install folder is
  never written to** and NSIS leaves app-data alone on uninstall),
  `HelperLocations` (bundled `mny-helper.jar` + Jackcess jars +
  Temurin JRE from the resource directory when present; PATH `java`
  otherwise) and `bootstrap()` (create dirs, open + migrate the owned
  DB, optional source exactly like the backend's `main.rs`, sweep
  stale staging). Five unit tests pin the layout, Unicode paths, the
  helper fallback and — on a temp directory — an **empty, migrated**
  first-run database (schema version 10, zero accounts, no source)
  plus re-bootstrap idempotence (the upgrade story).
- **`tauri.conf.json`** — identifier `it.xmoney`, version 0.1.0,
  `frontendDist` = the Angular desktop build, NSIS with
  `webviewInstallMode.type = offlineInstaller` (the WebView2 runtime
  ships inside the installer), resources = the helper jar + the three
  Jackcess/BC jars + the `jre/` directory, restrictive CSP
  (`default-src 'self'`, `style-src 'unsafe-inline'`, `connect-src
  ipc:`).
- **`capabilities/default.json`** — `core:default` only: no shell,
  filesystem, SQL or dialog plugin. File selection is the frontend's
  own `<input type="file">` (native dialog, zero permissions).
- **Icons** — `icons/*.png` + `icon.ico` generated by a pure-stdlib
  Python script (zlib/struct PNG writer; the ICO carries PNG-compressed
  16–256 px entries).
- **Frontend plumbing** — `npm run build:desktop`
  (`ng build --configuration desktop`) and `@tauri-apps/cli` as a
  frontend devDependency; the Tauri CLI runs the desktop build through
  `beforeBuildCommand` with an explicit `cwd`.

### Verification (Jetson, Docker-only)

`cargo test` in the desktop workspace (rust:1-bookworm + the
webkit/gtk system libs): **8/8 tests pass** (5 setup + 3 commands),
and the backend workspace stays at **145/145** after the change it
shares with the host (below). `ng build --configuration desktop`
succeeds (690.38 kB initial, warnings only — the pre-existing 600 kB
warn line). The full tauri dependency tree (~450 crates) compiles
clean. The failures found on the way, all fixed before the green run:

- an unknown `bundle.windows.installerTarget` field in
  `tauri.conf.json` (removed — tauri-build 2.8's vocabulary has no
  such key, and the default is right for x64 hosts);
- a missing `]` in the `health` command's empty-source branch;
- **E0255 name collisions**: three command functions
  (`create_backup` / `restore_backup` / `confirm_import`) shared
  their name with same-named imports from `xmoney-application` —
  `generate_handler!` silently picked the private imports, cascading
  into a wall of E0061/E0277/E0599 errors. Fixed with `use … as
  run_*` bindings;
- `ApiError` (xmoney-application) now derives `Debug`/`PartialEq` —
  test-facing only, but the change touches the shared crate, hence
  the 145/145 re-verification;
- the setup closure needed `use tauri::Manager as _;` in scope for
  `app.path()` / `app.manage()`.

## 5. CI and the release pipeline (this commit)

- **`.github/workflows/ci.yml`** — on every push to master / PR:
  `scripts/check-version.sh` (the four version manifests — backend
  workspace, desktop host, tauri.conf, `version.ts` — must agree);
  `cargo test --workspace` (backend); vitest + the production web
  build + the desktop build (frontend); the clean-install compose
  stack (`scripts/e2e.sh` + `scripts/smoke.sh`).
- **`.github/workflows/docker.yml`** — Buildx, linux/amd64 +
  linux/arm64 for both images. On push: **validated, not pushed**
  (the GHA cache keeps rebuilds cheap). On manual dispatch: published
  to GHCR as `<version>` and `<version>-<sha>` tags — no `latest`, no
  tag moves, no release, until authorized. The version tag is derived
  from `version.ts` (the single source).
- **`.github/workflows/windows.yml`** — manual dispatch on a Windows
  x64 (MSVC) runner: npm ci, the Jackcess helper jar compiled with
  Temurin 17 (the Dockerfile's recipe), the Temurin 17 **JRE x64**
  downloaded from the Adoptium API and bundled into the Tauri
  resources (packaging **fails** when the jar or `java.exe` is
  missing — the importer must not be dead weight), `cargo test` for
  the desktop workspace, `tauri build`, then
  `XMoney-<version>-x64-setup.exe` + `SHA256SUMS.txt` uploaded as
  workflow artefacts. Nothing is published.
- **`.dockerignore`** — the repo-root build context loses the
  reference database, the `.mny` files, both build trees, `node_modules`,
  docs and scripts; the images keep exactly what their Dockerfiles
  COPY.
- **`compose.release.yaml`** — the release path: the published
  versioned images (`XMONEY_IMAGE_TAG=0.1.0`, or `0.1.0-<sha>` for
  rollback) with the same env, volumes, healthchecks and named
  volumes as the dev `compose.yaml`; the e2e image is never published.
  **Rollback** = re-pin both tags to an older `<version>-<sha>` and
  `up -d` — the stateful volumes are untouched by the swap.

## 6. Release gates — status

| Gate | Status |
|---|---|
| Clean offline Windows 11 x64 VM install + sanitized evidence | **pending** — needs a Windows machine; `windows.yml` produces the artefact (the workflow has run clean once the version check passed — see the issue comment) |
| Cross-platform functional parity (empty start, import, backup/restore, upgrade) | web + desktop **code** parity is pinned by the DTO-parity suite and the shared application layer; the VM walk-through shares the gate above |
| Web regression + Windows IPC contract + installed-app smoke | ci.yml runs the full web regression on every push; the IPC contract is the vitest parity suite (274/274) + the 8 desktop tests; the installed-app smoke test runs on the VM |

Publishing (GHCR tags, the release artefacts) and the `latest` tag
wait for the owner's authorization, per the issue's release rule.

## 7. What a reviewer should look at first

1. `desktop/src-tauri/src/commands.rs` — the command table against
   `core/tauri-api.service.ts` (the 75 names must stay in lockstep);
2. `desktop/src-tauri/src/setup.rs` — the data-lifecycle tests;
3. `.github/workflows/windows.yml` — the bundling recipe (jar + JRE)
   and the artefact naming;
4. `compose.release.yaml` — the rollback vocabulary.