# Issue #1 — Import legacy Microsoft Money `.mny` files

> **Status**: complete (2026-12-28). **Work order**: issues #1–#2
> (sequential). **Commits**: `3ab4d60` + `0a94dac` (empty first run),
> `77ed02e` (helper spike), `6cd3e45` (import crate + lineage),
> `7f65304` (import service), `ea1c12c` (import page), and the
> verification commit (e2e fixtures, clean-install runner, smoke
> probes, this report). **ADRs**: [026](../architecture/decisions.md),
> 027, 028.

Issue #1 is the first deliverable of the Windows work order: on a fresh
installation XMoney must be usable with **zero financial records**, and a
legacy Microsoft Money `.mny` file — plain or password-protected — must be
importable **now or later**, without ever erasing existing data on
restart, upgrade or reopen.

---

## 1. What shipped

### 1.1 Empty first run (optional source)

The source SQLite became optional end-to-end:

- `AppState.service`/`domain` are `Option`; a missing source no longer
  `exit(1)`s at startup. Source-bound views answer
  `Error::SourceMissing` → code `source_missing` → **HTTP 409**, while
  `GET /api/v1/health` stays `ok` with an explicit `source: absent`
  check.
- Source resolution order (unchanged by the import): the generated-source
  volume `XMONEY_GENERATED_DB_PATH` (default `/source/money.sqlite`, the
  `xmoney-source` named volume — written **only** by the import) wins,
  then the legacy read-only bind `XMONEY_DB_PATH` (`./data`), then
  absent.
- **Migration `0009_currencies_write`** (schema version 9): `currencies`
  rebuilds with a nullable `source_id`; `OwnedAccount` exposes both
  currency identities (`currency_id` = the source handle, the Task 006
  round-trip identity; `currency_owned_id` = the owned id — the writable
  vocabulary that reaches XMoney-created currencies).
  `AccountInput.currency_id` resolves an owned id **or** a handle
  (the handle wins ties). `GET/POST /owned/currencies` ship the setup
  half.
- **Manual entry**: `POST /owned/transactions` and
  `PATCH /owned/transactions/{id}` — `source_id` stays `NULL`, status
  seeds `uncleared` and the update never touches it (ADR-016/018
  policy), so user rows survive ETL re-runs.
- Frontend: the overview shows a **first-run card** when the source is
  absent (currency setup + manual entry + the import shortcut), the
  accounts dialog accepts owned-currency ids, and every source-bound
  page renders its empty/unavailable state without demo records.

### 1.2 The reader: a packaged Jackcess helper (spike result)

Two pure-Rust readers were probed empirically against `papa.mny`
(Jet-4 geometry with the MSISAM product string): `jetdb` 0.4.0 rejects
the signature and `datacraft-jet` 0.2.6 rejects the product string; a
dedicated MSISAM reader (~2000 lines) would re-prove a correctness
matrix the Jackcess pipeline already demonstrates. The issue sanctions
the fallback — *"a packaged helper with a private minimal Java runtime
and Rust conversion replacing Python"*:

- **`tools/mny-helper/MnyHelper.java`** — the source of truth. Modes:
  `inspect` (format family, password-needed, per-table row counts,
  warnings), `export` (the `DumpMoney`-identical `schema.json` + JSONL
  the Rust source builder consumes) and `make` (generates and
  self-verifies the synthetic fixtures). The jar is built by
  `scripts/build-helper.sh` in an `eclipse-temurin:17-jdk` Docker stage
  (gitignored artefact). Classpath: the helper jar +
  `tools/lib/jackcess-5.0.4.jar` + `tools/lib/jackcess-encrypt-5.0.2.jar`
  + the repo's existing `bcprov-jdk18on-1.78.jar` (compatibility probed
  — no second BC jar).
- **Privacy**: the password is the **first stdin line** — never argv,
  env, logs or disk. Jackcess does not verify Jet/MSISAM-legacy
  passwords at open, so the helper compares the stored password
  (read from the header) **case-insensitively** and classifies
  `wrong_password` / `corrupt_file` / `unsupported_format` explicitly.
- **Runtime packaging**: the backend image layers
  `eclipse-temurin:17-jre` + the jar under `/opt/xmoney(/lib)` — no
  host Java, no network at runtime. `eclipse-temurin:17-jre` publishes
  linux amd64/arm64 **and** windows amd64, so one toolchain covers
  every target edition of issues #1–#2 (issue #2 bundles the same jar +
  JRE as Tauri resources).
- **Jet4 creation trap**: the Jackcess `empty.mdb` template's system
  catalog is UTF-16LE (the Jet4 default) — the fixture generator must
  **not** set a charset.

### 1.3 The `xmoney-import` crate (transport-neutral)

A new workspace member + workspace dependency (`xmoney-import` — the
`xmone-` spelling trap applies):

- `format.rs` — reads the `.mny` header: engine string →
  `DatabaseFamily` (JET4/MSISAM/JET3/ACE), product version,
  password-needed; `probe()` answers corrupt/unsupported **before**
  any conversion runs.
- `helper.rs` — runs the packaged helper (`inspect` then `export`)
  with the password on stdin; parses the JSONL facts (row counts vs
  iterated counts — `Table.getRowCount()` metadata can be stale).
- `source_builder.rs` — converts the export to a **source-format
  SQLite** (the replacement for `tools/load_sqlite.py` — Python
  disappears from every shipped edition).
- `sha256_file()` — the fingerprint of the uploaded bytes.

### 1.4 The import service (job lifecycle)

`backend/crates/xmoney-api/src/import.rs`, behind the existing auth
policy:

| Endpoint | Behaviour |
|---|---|
| `POST /api/v1/owned/import` | multipart `file` + optional `password` part → stages the bytes in a **private per-job directory** (`<staging>/<job-id>/money.mny`), fingerprints, probes, runs the helper, builds the source SQLite → answers the `JobView` **preview** |
| `GET /api/v1/owned/imports` | the recorded lineage history (newest first) |
| `GET /api/v1/owned/import/{id}` | job status/progress (`previewed`/`imported`/`failed`/`cancelled`) |
| `POST /api/v1/owned/import/{id}/confirm` | claims the next lineage index, runs the namespaced ETL, records the lineage **only on a reconciled report**, promotes the generated source, deletes the export dir |
| `POST /api/v1/owned/import/{id}/cancel` | removes the staging dir |

- **Budgets & timeouts**: `XMONEY_IMPORT_DIR` (default `/imports`, the
  `xmoney-imports` named volume), `XMONEY_IMPORT_MAX_UPLOAD_MB`
  (default 64; a `DefaultBodyLimit` layer **plus** an explicit check in
  the multipart reader → **413** `upload_too_large`); preview/confirm
  run inside `tokio::time::timeout` (300 s / 600 s) around the blocking
  helper calls → **504** `import_timeout`. Job ids are opaque
  (`job-<sha256 prefix>-<counter>`); the job store is **ephemeral**
  (in-memory) — a restart 404s unknown jobs and the **24 h TTL sweep**
  reclaims their staging (at startup and before every preview).
- **Runtime promotion (`SourceSlot`)**: confirm copies the staged
  generated DB to the generated path (tmp + rename, atomic; `-wal`/
  `-shm` dropped), reopens it read-only and publishes it into
  `AppState.source` (`Arc<RwLock<Option<Arc<SourcePair>>>>`) — every
  endpoint and the health check serve the new source **immediately,
  with no restart**.
- **Errors preserve everything**: wrong password / corrupt /
  unsupported → **422** with the classification; a failed reconcile
  leaves the job `failed` with **no lineage and no promotion** (the
  previous source stays live); originals are never modified (the
  upload is copied into staging, the helper opens read-only, the
  SHA-256 is recorded in the lineage).

### 1.5 Lineage: numeric namespacing per import (ADR-027)

- The ETL gains `run_with_offset(source, owned, index)` — every source
  handle is written as `handle + index * LINEAGE_STEP`
  (`LINEAGE_STEP = 1_000_000`; the reference file peaks around 13k
  handles). Index `0` is reserved for the legacy/first source and is
  never recorded; each recorded import claims the next index
  (`MAX(lineage_index) + 1`, starting at 1). Overlapping handles across
  files land in **disjoint ranges** — a re-import is an upsert inside
  its own namespace, never a silent replace.
- **Migration `0010_import_lineage`** (schema version 10): the
  `import_lineage` bookkeeping table — `lineage_index` (UNIQUE),
  `tag`, `fingerprint` (SHA-256 of the `.mny` bytes, indexed: a replay
  of the same file is detected **before** re-running), `filename`,
  `source_path`, `counts_json`, `imported_at` (SQLite's clock). No
  existing table changes.
- The reconcile is **uniformly range-filtered** to the run's namespace
  (`source_id >= lo AND source_id < hi`); a NULL `source_id` fails both
  bounds, so the provenance-aware checks of Tasks 006–012 keep their
  exact semantics at index 0. Tables without a handle column derive the
  namespace through their FKs. The shared annual-aggregation SQL splits
  into `ANNUAL_AGGREGATES_HEAD`/`TAIL` consts for the namespace
  variant.

### 1.6 The import page (frontend)

- A **permanent** «Importa dati» nav item (route `/import`, the
  `entity:import` pictogram) plus an **optional first-run shortcut** on
  the overview card — IT/EN.
- The page: file picker (name + size shown), password field **only when
  needed** (protected files), «Anteprima» → the preview card with the
  detected format family, protection flag, table/row counts, per-
  currency balances, the table list (system-table chips), skipped rows
  and warnings — **no change to the active ledger during preview**.
  Conflicts (an existing lineage with the same fingerprint) render a
  «File già importato» banner before confirming.
- «Importa» goes through the D11 confirmation dialog; the job status
  (`data-status`) polls the job endpoint; the lineage history table
  lists every recorded import (filename, fingerprint prefix, counts,
  timestamp). All affected views refresh after a confirmed import.

### 1.7 Synthetic fixtures (no personal data in git)

`tests/fixtures/money_test.mny` (plain) and `money_test_pw.mny`
(password `money-test`) — Jet 4/V2000, **18 tables / 51 rows**,
475,136 bytes each, generated and self-verified by
`scripts/build-helper.sh`'s `make` mode from the **real** column lists
of `papa.mny`'s schema and the dataset of `scripts/make_test_db.py`.
The golden export `tests/fixtures/money_test_export/` is the ungated
contract for the Rust source builder (cargo tests run without Java
against it; the JRE-gated tests exercise the helper itself).
`papa.mny` (gitignored) remains the real-file reference.

---

## 2. Verification matrix

| Suite | Command | Result |
|---|---|---|
| Rust (plain) | `docker run … rust:1-bookworm cargo test --workspace --no-fail-fast` | **145 pass** (the JRE-gated helper tests skip with a notice) |
| Rust (JRE-augmented) | same + `openjdk-17-jre-headless` in the container | **145 pass** (all run, none skipped) |
| Angular unit | `docker run … node:22-bookworm-slim npx ng test --watch=false` | **266 pass** (25 files) |
| Playwright e2e | `bash scripts/e2e.sh` (clean install) | **50 pass** |
| Smoke | `bash scripts/smoke.sh` | **91 pass** |
| Live HTTP | commit E's verification: preview → confirm → `promoted: true`, `lineage_index: 1`, ETL reconciled, one lineage row, health `ok`, accounts served | pass |

The e2e suite covers the three issue-mandated flows
(`tests/e2e/import.spec.ts`): a plain fixture's preview → confirm →
lineage on a wiped volume; the **same file** re-uploaded → the conflict
banner → cancel; and the password fixture with a wrong password first
(**422**), then the right one → a second confirmed import whose
overlapping handles land in their own namespace (two lineage rows,
`lineage_index` DESC = newest first).

`scripts/e2e.sh` is the clean-install runner the acceptance asks for:
it wipes the four stateful volumes (`xmoney-source/owned/backups/imports`),
brings the stack up from a fresh install (`up -d --wait`), rebuilds the
e2e image (it COPYs `tests/e2e/` **and** `tests/fixtures/*.mny`), runs
the suite — and restores the real-source baseline afterwards (removes
the promoted `/source/money.sqlite`, restarts the backend) so the next
`smoke.sh` run sees the documented baseline. The `./data` bind and the
Playwright browser cache survive. `playwright.config.ts` pins
`workers: 1` — the spec files share the stack's stateful volumes and
two files in parallel race (app.spec's backup/restore test rolls the
owned DB back in place).

---

## 3. Acceptance mapping

| Acceptance test | Evidence |
|---|---|
| Fresh Compose startup, no source or personal files, healthy API, empty UI, manual entry, restart, later import with the entry preserved; upgrade an existing volume without resetting | The stack boots sourceless (health `ok`, `source: absent`, 409 on source-bound views); migration `0009/0010` run on populated volumes (the Task 006 pragma-toggling pattern); `scripts/e2e.sh` proves the whole path from wiped volumes — first-run card, manual entry, then the import with the entry preserved (the e2e volume accumulates every run's rows) |
| Unprotected and protected `.mny` with correct, missing and wrong passwords; unsupported format, truncation, cancellation, simulated failure; on error preserve original + owned data, no temp export or secret in logs | The helper classifies `wrong_password`/`corrupt_file`/`unsupported_format` (spike tests on truncated/garbage files); the service 422s the classifications, `cancel` → `cancelled` + staging removed; the password never leaves stdin; a failed reconcile leaves no lineage/promotion (the previous source stays live) |
| Balances from TRN, ×10000 amount semantics, transfers, splits, currencies, categories, payees, investments against fixture expected values; repeat import, local edits, two independent files with overlapping IDs | The fixture's golden export pins the source builder; the ETL families and the reconcile run per namespace (`lineages_coexist_and_reconcile_their_own_namespace`); the e2e asserts the fixture's EUR balance (−95'434,75) in the preview, the conflict banner on replay, and two coexisting namespaces after the password fixture's confirm; the ×10000/minor-unit conventions are the Task 002/012 ones, unchanged |
| Rust, Angular and Playwright coverage with synthetic data only; supported versions, limitations, backup/restore and the runtime packaging decision documented in English; never commit personal files, credentials, generated exports or live screenshots | 145 cargo + 266 vitest + 50 e2e + 91 smoke probes; ADR-026/027/028 + this report in English; `papa.mny`, the built jar, the generated SQLite exports and the screenshots stay gitignored |

---

## 4. Limitations & deferred

- **No password recovery** — the user supplies the password or the file
  is rejected (the issue's rule; Jackcess compares case-insensitively).
- **Format support**: the helper reports JET4/MSISAM/JET3/ACE; the
  conversion path is proven on Jet 4 and MSISAM (the two generations of
  the reference file). An unknown engine string or codec answers
  `unsupported_format` (422) instead of converting blindly.
- **The job store is ephemeral** by design — a crash costs the job, not
  the data; staging dirs older than 24 h are swept.
- **Windows edition**: the same jar + JRE ship as Tauri resources and
  the same service is reached through the IPC transport (issue #2).

## 5. How to run

```bash
# Build the helper jar (gitignored artefact; temurin:17-jdk stage)
bash scripts/build-helper.sh

# Full stack (real source on ./data, or empty until an import)
docker compose up -d --build

# Clean-install e2e (wipes the 4 stateful volumes, runs 50 tests,
# restores the real-source baseline)
bash scripts/e2e.sh

# Smoke (91 probes through the frontend proxy; checksum before/after)
bash scripts/smoke.sh
```

In the UI: **Importa dati** (sidebar) — choose the `.mny`, add the
password only when prompted, preview, confirm. The first-run card on
the overview offers the same shortcut while the source is absent.