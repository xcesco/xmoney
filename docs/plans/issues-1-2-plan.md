# Overall technical plan — issues #1 (Money import) and #2 (Windows packaging)

Written during the preliminary analysis at `a28d71e`, before starting
issue #1. It is the single plan both issues are executed against; the
issue checklists are updated progressively from it.

## 1. Baseline (verified 2026-12-28)

| Suite | Command | Result |
| --- | --- | --- |
| Rust workspace | `docker run … rust:1-bookworm cargo test --workspace` (repo root mounted at `/src`, workdir `/src/backend`) | **112 passed / 0 failed** (api 33, persistence 17, etl 7, unit 28+6, misc) |
| Angular unit | `node:22-bookworm-slim` + `npm ci && npx ng test` | **246 passed / 0 failed** (23 spec files) |
| Smoke + e2e | `docker compose up -d --build`, `scripts/smoke.sh`, `docker compose --profile e2e run --rm xmoney-e2e` | **smoke 78 passed / 0 failed; Playwright e2e 46 passed / 0 failed** |

Note: the synthetic fixture `tests/fixtures/money_test.sqlite` is
**generated, not committed** (`python3 -I scripts/make_test_db.py`);
without it every cargo integration test panics on the ancestor walk.

## 2. The .mny reader question (spike result)

`papa.mny` is **Jet-4 geometry with the MSISAM engine name**: header
magic `00 01 00 00`, product string `"MSISAM Database\0"` at offset 4,
format version `0x00000001` at 0x14. Jackcess classifies it
`VERSION_MSISAM` (`MSISAMFormat extends Jet4Format`, 4096-byte pages,
`CodecType.MSISAM`; password encryption via
`MSISAMCryptCodecHandler`).

Both pure-Rust candidates were probed empirically in Docker
(`/tmp/jetprobe`, `rust:1-bookworm`, against `papa.mny` with the real
password from `.mny-pw`):

| Crate | Verdict | Reason |
| --- | --- | --- |
| `jetdb` 0.4.0 | **rejected** | signature gate: only `Standard Jet DB` / `Standard ACE DB` at offset 4 → `Format(InvalidSignature)` for every password |
| `datacraft-jet` 0.2.6 | **rejected** | `header.rs` product gate is strict equality against the same two strings → `Corrupt { "unknown product signature at offset 4: \"MSISAM Database\"" }`; no MSISAM handling anywhere in the crate |

A third option (dedicated Rust MSISAM reader, ~2000 lines: catalog,
TDEF, data pages, long values, per-page RC4, old/new password crypto)
was costed and rejected for issue #1: correctness across the whole
Money-era matrix (Jet3/Jet4, old and new encryption, memo/GUID/date
edge cases) is already *proven* by the existing Jackcess pipeline that
produced the verified `data/money.sqlite` (19,954 rows, checksummed).
The issue explicitly sanctions the fallback: *"Evaluate a packaged
helper with a private minimal Java runtime and Rust conversion
replacing Python."*

**Decision (→ ADR-026): packaged Jackcess helper + private headless
JRE + Rust conversion replacing Python.**

- `tools/DumpMoney.java` grows into a small precompiled helper jar
  (`xmoney-mny-helper`): inspect mode (header facts, table/row counts,
  password-needed flag), full-export mode (the existing JSONL dump),
  password read from **stdin** (never argv/env/disk/logs).
- The jar is compiled at image-build time in a `eclipse-temurin:17-jdk`
  stage; the runtime layers copy **only** a headless JRE stage
  (`eclipse-temurin:17-jre` in the backend image; the same JRE + jar
  bundled as Tauri resources on Windows). No user-visible Java, no
  manual installs, no network at runtime.
- `tools/load_sqlite.py` is replaced by a **Rust source builder** in
  the new `xmoney-import` crate (JSONL → source-format SQLite), so the
  Python dependency disappears from every shipped edition. `tools/`
  stays as the developer-only original pipeline.
- Verification gates required by the issue (redistributability,
  footprint, execution on linux/arm64, linux/amd64, windows/x64) are
  part of the issue-#2 CI work; the JRE stage is arch-neutral
  (`eclipse-temurin` publishes all three).

## 3. Issue #1 — import design

### 3.1 New crate `xmoney-import` (transport-neutral)

Layer rule preserved: no axum, no Angular. Everything the REST
endpoints and the future Tauri commands call lives here.

- `format.rs` — pure-Rust header probe of a `.mny`: magic, product
  string, format version, page size, encrypted flag. Classifies
  `MSISAM/Jet4`, plain `Jet4`, `Jet3`, `ACE`, and rejects
  non-Access/truncated files **before** spawning the helper.
- `helper.rs` — spawn the bundled `java -cp xmoney-mny-helper.jar …`
  with the staged file path as argument and the password on stdin;
  parse JSONL; map `StorageError`-style failures to
  `xmoney_core::Error` codes (`wrong_password`, `corrupt_file`,
  `unsupported_format`, `helper_failed`).
- `source_builder.rs` — JSONL → source-format SQLite (the Rust
  replacement of `load_sqlite.py`: same TYPE_MAP, 11 indexes, 6
  views; cross-validated against the committed golden dump and
  `data/money.sqlite` facts).
- `service.rs` — `ImportService` with an opaque job lifecycle:
  `stage(bytes) → job_id`, `inspect(job, pw?) → Preview`,
  `commit(job, pw?) → ImportReport`, `progress(job)`,
  `cancel(job)`. Bounded uploads (size cap), per-job private staging
  directory under the staging root, TTL cleanup, serialized against
  writes/restore (a staging mutex + backup-before-commit), crash and
  expiry handled by cleanup-on-open. The originals stay read-only;
  their SHA-256 is recorded.
- `lineage.rs` — owned-DB migration `0009_import_lineage`:
  `import_lineage(tag, fingerprint, filename, imported_at, counts_json,
  source_path)`. `source_id` values are **namespaced by tag**
  (`<tag>:<handle>`) for imports; the legacy bare-handle rows keep
  working (default empty tag). Same fingerprint → replay (idempotent,
  established ETL re-run policies); different fingerprint → explicit
  preview conflict (merge-with-replacement into the existing lineage,
  or a new namespaced lineage — never a silent replace).

### 3.2 Backend wiring

- `main.rs`: source becomes `Option<SqliteDatabase>` — a missing
  `data/money.sqlite` no longer exits(1). `AppState` carries
  `Option<Arc<…>>` for the source-bound services; the generated
  source lives in a **new named volume** (`xmoney-source` at
  `/source`, never inside the read-only `./data` mount) with explicit
  lifecycle: written only by the import, atomically swapped, read by
  the source views.
- Source-only endpoints (`/database/*`, `/domain/*`, `owned/etl`)
  answer with a structured `source_missing` error when no source is
  present; `/health` reports `source: "present" | "absent"`.
- New REST endpoints (openapi-derived): import stage/inspect/commit/
  progress/cancel + lineage list, under the existing auth policy.

### 3.3 Frontend

- Transport boundary (shared with issue #2): an `API` InjectionToken
  (the `UI_STORAGE` pattern) with the REST implementation first; the
  Tauri implementation arrives in issue #2.
- `/import` page (IT/EN) + a permanent «Importa Microsoft Money»
  action (nav item) + a first-run shortcut on the overview empty
  states. Flow: pick file (upload; native dialog on desktop) →
  inspect → password prompt only when the file is protected (retry /
  cancel) → preview (format, counts, balances by currency, warnings,
  lineage conflicts) → confirm (D11) → progress → results + view
  refresh.
- Empty states everywhere the source is absent (no demo data, manual
  entry usable immediately).

### 3.4 Tests

- Synthetic fixtures committed: `tests/fixtures/money_test.mny`
  (plain) and `money_test_pw.mny` (protected), generated once with
  the helper's writer path (Jackcess) — small, no personal data.
- Rust: format probe unit tests; source builder against a golden
  JSONL; import service lifecycle (staging, cancel, wrong password,
  truncation, replay) against the synthetic fixtures; ETL/lineage
  parity (balances from TRN, ×10000 semantics, transfers, splits).
  Java-dependent tests are gated (skip when no JRE) so
  `rust:1-bookworm` test runs stay green.
- Angular: import page specs (vitest) incl. password retry and
  preview states.
- Playwright/smoke: fresh Compose startup with **empty volumes and no
  source**, manual entry, restart, later import preserved; protected
  and plain imports; repeat import.

## 4. Issue #2 — packaging design (depends on #1)

- **Shared application layer**: extract transport-neutral
  orchestration from `xmoney-api` handlers/`state`/`backup` so the
  Tauri host reuses it without Axum; the import service from #1 is
  the first citizen of that layer.
- **Angular transport boundary**: `XMoneyApi` interface + `API`
  token; `RestApiService` (current `ApiService`/auth HTTP calls) and
  `TauriApiService` (typed `invoke` commands, structured
  `{code,message}` error parity). Desktop build-time provider
  registration; desktop auth under the local OS user.
- **Tauri 2 host**: `desktop/src-tauri` with path dependencies on
  the backend crates, bundling `frontend/dist/frontend/browser`;
  typed commands, restrictive CSP, capabilities, native file dialog;
  no Tauri deps leak into the web backend build.
- **Windows app**: single `XMoney-<version>-x64-setup.exe` (NSIS),
  bundled offline WebView2 installer, app-local data + backups
  directories (never the install dir), data preserved across
  updates, fresh start without DBs, Unicode/space path handling.
- **Docker**: keep `xmoney-backend`/`xmoney-frontend` images for
  linux/amd64 + linux/arm64 (buildx), Compose stays the dev path;
  `.dockerignore` excludes personal data; versioned prebuilt images
  documented for offline `docker load`.
- **CI (`.github/`)**: `ci.yml` (tests + quality on changes),
  `docker.yml` (multi-arch images, `workflow_dispatch` from Thor via
  `gh`, artifacts without publishing), `windows.yml` (Windows x64
  runner, Tauri build, `SHA256SUMS`). One version per commit across
  images + installer; no publish/tag without explicit authorization.

## 5. Execution order

1. Issue #1: `ai:in-progress` → empty first run → spike/ADR-026 →
   `xmoney-import` crate + fixtures → backend wiring → frontend →
   tests/docs → issue checklist + report → `ai:completed` →
   acceptance verification → `ai:verified`.
2. Issue #2: same label protocol; implementation sequence follows
   §4 (application layer → transport boundary → Tauri host →
   Windows pipeline → Docker/CI → release gates).