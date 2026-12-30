# Overall plan — issues #11–#40 (the post-EPIC #3 batch)

Written 2026-12-29 after triaging the 30 open issues. It is the single
plan this batch is executed against; the wave checklists below grow
from it, one issue at a time, following the `ai:*` workflow protocol
(`ai:planned` → `ai:ready` → `ai:in-progress` → `ai:completed` →
`ai:verified`, no auto-close — the protocol #2's evidence comment
established).

## 1. Baseline (verified 2026-12-29)

- Roadmap Tasks 001–016 **and** EPIC #3 (issues #3–#10) are complete
  and `ai:verified`; issues #1–#10 were **closed** on 2026-12-29
  (user decision below) — the registry lives in git history.
- Owned schema **version 11** (`0011_market_data`); the append-only
  migration catalogue is the only schema surface — every wave that
  touches the owned DB adds `0012_*` and up.
- Desktop command table: **86** commands in lockstep
  (`commands.rs` ↔ `tauri-api.service.ts`); version pinned across
  four manifests (`scripts/check-version.sh`).
- Test pyramid at batch start (per `docs/reports/issue-3-portfolio.md`):
  Rust workspace green, vitest **319**, e2e **57/57** on clean volumes,
  smoke **97/97**, web + desktop production builds green.
- Source DB facts probed for this plan: `CAT` has 20 columns
  (`hcat`, `hct`, `nLevel`, `hcatParent`, `szFull`, `fTax`,
  `lConcept`, `lType`, …); `CT` holds **1 row** (`hct = 0`);
  `PMT`/`AUTO`/`TAXLINE` are **empty**; `CAT.hct` is constant `0`;
  `CAT.lConcept` has 35 distinct values, `CAT.lType` 5.

## 2. Label scheme

New labels created for this batch (the `ai:*` workflow labels are
unchanged):

| Label | Colour | Meaning |
| --- | --- | --- |
| `p0` | red | Reported bug or blocker — fix first. |
| `p1` | light orange | Next wave — epic tasks and platform work. |
| `p2` | light blue | Later wave — polish, verification, evaluations. |
| `epic` | purple | Epic umbrella issue with child tasks (#3 retro-registry, #17, #27). |
| `windows` | blue | Windows/Tauri-desktop specific (#11, #12, #39, #36). |

Assignments:

| Issue | Extra labels | Rationale |
| --- | --- | --- |
| #11 | `p0` `windows` | Reported bug: import fails in the installed EXE. |
| #12 | `p1` `windows` | Installer size — measured, partly subsumed by #36. |
| #13–#16 | `p1` | EPIC Home #17 tasks. |
| #17 | `epic` `p1` | Home epic. |
| #18–#26 | `p1` | EPIC Reports #27 tasks. |
| #27 | `epic` `p1` | Reports epic. |
| #28 | `p1` | Feeds #19/#22 grouped totals — do before Reports. |
| #29–#31 | `p2` | Categories polish; #29 reuses #26, so it lands late anyway. |
| #32 | `p1` | Schedule agenda — reuses #15's status rules. |
| #33, #34 | `p2` | Calendar and one-off edits build on #32. |
| #35 | `p1` | Import-fidelity verification, coordinates with #36. |
| #36 | `p1` `windows` | Native Rust reader — retires Java, drives #12. |
| #37 | `p0` | Reported bug: currency create/assign in the account dialog. |
| #38 | `p0` | Reported gap: no way to create the first security on a clean ledger. |
| #39 | `p2` `windows` | Evaluation-first (context menu). |
| #40 | `p2` | Badge UX polish. |

## 3. Dependency analysis (the couplings that set the order)

1. **#19 (Reports T02) is the calculation foundation** — #20–#26 and
   Home #16 all consume it. It must land before any report view.
2. **#28 (category groups) and #30 (classification dimensions) feed
   #19/#22** ("expose the group to #19 and #22"). Doing them before
   the Reports epic avoids building grouped totals twice.
3. **#18 (report catalog) provides the deep-link targets** #13
   (quick action «spending-by-category») and #16 (link to detailed
   reports) need. #13 may ship earlier with an explicit "missing
   destination" per its own acceptance, but the catalog first is cleaner.
4. **#16 and #20 share the net-worth valuation** (#20: "the same
   valuations as #16"). Implement #20 (Reports) first; #16 reuses the
   service and adds the dashboard surface — one calculation core,
   two consumers (the `ANNUAL_AGGREGATES_SQL` precedent).
5. **#15 (Home reminders) defines the pending/status rules** #32
   ("same pending items and status rules as #15") and #33 reuse, and
   #34's edits reflect in #15. Schedule tasks land after Home.
6. **#26 (Elenco operazioni detail panel) is reused** by #22, #24,
   #25 and #29 («Vai alla categoria»). #29 therefore lands after the
   Reports epic even though it is a Categories issue.
7. **#11's diagnosis feeds #36**: the Windows import failure is
   "unconfirmed" and #36 says explicitly "do not close #11 merely
   because the implementation changed". Diagnose first, port second,
   re-verify the #11 scenario inside #36's acceptance.
8. **#36 largely subsumes #12**: removing the JRE + helper + JARs is
   the biggest installer lever; #12 keeps the residual work
   (WebView2 measurement, stripping, NSIS compression) and the
   before/after reporting contract. #36 → #12.
9. **#35 coordinates with #36** (schedule fidelity runs through the
   same converter), and **#32 needs #15**. The Schedule epic is last.
10. **#37, #38, #40 are independent** of everything above — small,
    user-reported friction, ideal first session.

## 4. Wave plan

Six waves, in order. Within a wave, issues are independent unless a
coupling above says otherwise. The waves are sized so each ends on a
green pyramid (section 6) and a shippable `master`.

### Wave 0 — quick wins (reported friction)

**#37 → #38 → #40 → #11** (diagnosis only; the fix may be here or in
#36 — the issue decides).

Rationale: three small user-reported gaps plus the one Windows bug.
All are frontend/persistence-local, none blocks a wave. #11's
reproduction (installed EXE on a clean Windows VM, `windows.yml` is
dispatch-only) doubles as the evidence base for #36.

### Wave 1 — Windows platform track

**#36 → #12 → #39.**

#36 is the batch's biggest item: port `tools/mny-helper/MnyHelper.java`
to a shared Rust reader (the `xmoney-import` crate already owns the
JSON export contract and the golden-export fixture — the Rust reader
replaces the *process invocation*, not the ETL), then retire the JRE
from the Windows bundle and the backend image (ADR-026 superseded).
#12 then measures the residual (WebView2 offline installer dominates;
document the online-installer option separately). #39 is evaluation-
first: a documented recommendation before any rollout, starting with
Accounts and Transactions per its scope.

This track touches desktop/packaging only — it can interleave with
Waves 2–5 in separate sessions without conflicts (single-agent
default stays sequential).

### Wave 2 — Categories foundation

**#28 → #30 → #31.**

#28 (Raggruppamento) needs a schema change (groups + assignment on
`categories`, migration `0012_*`) and converter coverage — do it
first so #19/#22 consume the real field. #30 (Classificazione 1/2) is
semantics-establishment first (candidates in the source: `CAT.lConcept`
35 distinct / `CAT.lType` 5 distinct — unconfirmed; `CAT.hct` is dead,
constant 0). #31 (tax view) is the smallest: a filter/review surface
over the existing `fTax` flag.

### Wave 3 — EPIC Reports #27

**#18 ∥ #19 → #20 → #21 → #24 → #25 → #26 → #22 → #23**
(the epic's own suggested order: catalog + calculations in parallel,
then the position reports, then the monthly journey with its detail
panel, then the spending reports last — they reuse #26).

#19 is the keystone: shared Rust services + REST/Tauri contracts for
filtered aggregates, classification of transfers/opening balances/
splits/refunds, dated FX conversion (the `fx_rates` table from
`0008` exists), synthetic fixtures reconciled against the annual
figures. Everything downstream is presentation over it.

### Wave 4 — EPIC Home #17

**#14 → #13 → #15 → #16.**

#14 (favorite accounts) is independent and smallest. #13 (quick
actions) after #18/#22 exist so its deep links are real (its own
acceptance allows explicit "missing destination" flags if not). #15
(reminders) reuses the scheduler occurrences — defines the status
rules #32/#33 inherit. #16 (financial position + chart) reuses #20's
valuation core (coupling 4) and the EPIC #3 history-grid machinery.

### Wave 5 — Categories finish + EPIC Schedule

**#29 → #35 → #32 → #33 → #34.**

#29 lands here because it reuses #26's detail view. #35 (schedule
import fidelity) audits the `upsert_recurrences` grouping fallback
(`etl.rs`: groups `TRN` by `(hacct, hcat, hpay, frq)`, last row as
anchor — `PMT`/`AUTO` are empty, the fallback is the only source);
it coordinates with #36's converter work. Then #32 (agenda, after
#15's rules), #33 (calendar), #34 (one-off payments and occurrence
edits) in the issues' own order.

## 5. Per-issue implementation notes

Grounded facts probed on 2026-12-29; traps are the CLAUDE.md/AGENTS.md
families.

- **#37 (currency in the account dialog).** The dialog already uses
  the owned-id vocabulary (`account-dialog.component.ts`:
  `currency_owned_id`, `createCurrency` → `created.id`), and the
  desktop commands exist (`commands.rs:276/282`). Resolution SQL is
  `WHERE source_id = ? OR id = ? ORDER BY (source_id = ?) DESC`
  (`owned.rs:529/555`) — **handle wins ties**: a user-created
  currency whose owned id numerically equals a source handle would
  resolve to the handle's currency. On the real DB the ETL makes
  owned id == handle (1..N) and user-created ids exceed N, so the
  tie should be unreachable — reproduce first (Windows EXE, then
  Web) and check `CurrencyInput`/`OwnedCurrency` DTO parity across
  transports before theorising. Acceptance wants the cause documented.
- **#38 (create a security manually).** `GET /owned/securities`
  exists but there is **no POST** — a new write endpoint (shared Rust
  + REST + Tauri, command-count bump), a «Nuovo titolo» dialog in
  Investments and in `PositionDialogComponent`'s empty state, and a
  check that the ETL's wholesale re-sync (`upsert_securities`,
  `ON CONFLICT(source_id) DO UPDATE`) never clobbers user-created
  rows (`source_id IS NULL` — the accounts/categories precedent).
  Offline-capable: no quote provider required.
- **#40 (origin badges).** Pure frontend: `source_id !== null` →
  «Importato da Money», `null` → no badge (not «Creato in XMoney»).
  Three templates: `categories.component.html`,
  `accounts.component.html`, `budget.component.html`. Keep tax/status
  indicators; update vitest + e2e assertions and both dictionaries.
- **#11 (Windows import fails).** Reproduce the dispatch-built EXE
  on a clean Windows x64 (no system Java): file selection → Tauri IPC
  → bundled JRE → helper JAR → preview → commit. Known trap family:
  resource paths with spaces/non-ASCII, case-insensitive password
  comparison, stale `Table.getRowCount()`, `/tmp` loss on container
  recreation. Whatever the cause, #36 must re-verify this scenario —
  do not close #11 on implementation change alone.
- **#12 (installer size).** Measure component contributions first
  (WebView2 offline installer vs Temurin JRE vs helper JARs vs the
  app itself) with controlled comparison builds; record the size in
  CI. After #36 removes Java, the residual levers are stripping,
  NSIS compression and the documented online-installer option.
- **#36 (native Rust reader).** Source of truth
  `tools/mny-helper/MnyHelper.java` (modes `inspect`/`export`/`make`;
  password = first stdin line; JSON facts on stdout). The Rust side
  already consumes the export contract (`xmoney-import` +
  `tests/fixtures/money_test_export/` golden). Port stage by stage
  against the Java reference on the synthetic fixtures, keep the
  Java path reproducible until parity, then remove: the JRE from the
  Windows resources, the `eclipse-temurin:17-jdk` build stage and the
  jars under `/opt/xmoney` in the backend image. Document licenses;
  supersede ADR-026. MSISAM **and** Jet 4 variants, wrong/missing
  password, corrupt files, repeat import, Unicode paths.
- **#35 (schedule import fidelity).** `etl.rs:727-807`: the fallback
  groups dated `TRN` rows by `(hacct, hcat, hpay, frq)` with the last
  transaction as anchor. `PMT`/`AUTO` are empty in the real source —
  verify whether any supported variant carries explicit schedule
  identifiers/next dates/estimates; flag ambiguous inferences for
  review instead of inventing certainty.
- **#28 (category groups).** The ETL reads `hcat, szFull,
  hcatParent, nLevel, fTax` (`etl.rs:193`). No dedicated group table
  exists in the source (`CT` = 1 row, `CAT.hct` constant 0) — the
  mapping must be identified from the Money variants or documented as
  absent (the issue allows "document missing source information").
  Owned side: migration `0012_*` (groups table + `categories.group_id`
  nullable), write path, tree UI column, group filter, ETL
  re-import preservation. Never infer a group from name/parent/SIC/tax.
- **#30 (classification 1/2).** Establish semantics from the source
  schema + synthetic fixtures first (candidates: `CAT.lConcept`
  35 distinct, `CAT.lType` 5 distinct — values include `-1` sentinels;
  unconfirmed). Two dimensions, distinct from hierarchy/groups/payees/
  SIC; owned persistence + repeat-import preservation; expose to
  #19/#22 filters once confirmed.
- **#31 (tax view).** Reuses the existing `fTax` flag and edit path —
  a review/filter surface, no new storage unless Money carries more
  than the flag (verify). Changes must not propagate to children.
- **#29 (activity + move).** «Vai alla categoria» = the register
  filtered by stable category id (the accounts→register deep link
  pattern), count-matched by default with an explicit
  include-descendants option; «Sposta» reuses the parent-picker logic
  (cycle guard + level recompute already exist); reuses #26's panel
  where appropriate.
- **#18 (catalog).** Extends `ReportsComponent`: groups under
  Spese personali / Disponibilità / Rendiconti mensili / Preferiti;
  period controls per report; named favorites with filters persisted
  (the ADR-017 `persistedSignal` port — validate on load, the
  register-columns pattern); relative dates roll forward; missing
  accounts on ledger switch handled.
- **#19 (shared calculations).** Transport-neutral Rust services +
  REST/Tauri contracts; flow reports vs position reports kept
  distinct; reuse EPIC #3's portfolio history and `fx_rates`
  (dated rates, never future quotes); classification doc for
  transfers/opening balances/splits/refunds/voided/undated; reconcile
  months against the annual figures under matching filters; identical
  REST and IPC results.
- **#20 (net worth).** Two reports (as-of snapshot; monthly history
  bars) over #19 + the same valuations #16 reuses; month-end balances
  capped at the selected end date; no backfill from current balances;
  flag missing prices/rates.
- **#21 (account reports).** Saldo conti (grouped, subtotals, net
  worth), andamento storico (per-account series + dated table,
  register deep link), dettagli conto (owned-model extension for
  institution/customer reference/limit/opening balance — check which
  fields survive import; missing ≠ zero).
- **#22 (spending reports).** Five entries over #19 with shared
  filters; percentages with a defined denominator; direction-aware
  payee views; transfers identified separately; each overview opens
  its exact detail via #26.
- **#23 (cash flow + budget reports).** Monthly actuals (chart +
  table, inactive months, incomplete periods); income vs expenses
  reconciled to #19 and the annual report; the two budget entries
  reuse `BudgetComponent` + the variance service (positive =
  within budget, plan-only when unbounded).
- **#24–#26 (monthly journey).** Reverse-chronological archive with
  «in corso» marking; adjacent-month comparison with meaningful
  percentages (zero/negative baselines guarded); two side-by-side
  pies with stable category colours, «Altre» grouping with
  inspectable membership, deterministic localized observations;
  #26's reusable detail panel (scope-titled, sorted/paged, subtotal
  independent of paging, focus/scroll restoration) is the shared
  component #22/#24/#25/#29 consume.
- **#13 (quick actions).** Shortcuts to record a transaction,
  reconcile, scheduled payment, spending-by-category report; user-
  addable/removable from a supported-action list, persisted
  (`persistedSignal`); a shortcut never posts by itself; explicit
  missing-destination flags until #18/#22 land.
- **#14 (favorite accounts).** Mark/unmark from Accounts, persisted
  by stable account id (owned ledger, survives ledger replacement);
  same balance definition as the accounts page; row → register deep
  link; favorites never affect totals.
- **#15 (reminders).** Overdue group first (explicit text + count),
  then today, then upcoming; excludes settled/cancelled occurrences;
  same status rules the Schedule epic inherits; local-date boundary
  tested.
- **#16 (financial position).** Assets/liabilities/net worth +
  valuation date over **all** accounts; historical net-worth line
  with an accessible table equivalent; reuse #20's valuations and the
  EPIC #3 history grid; reconcile the latest chart point with the
  displayed total; no double counting of securities/cash/transfers.
- **#32 (agenda).** Chronological agenda with selectable horizon
  («entro 1 mese»), overdue group for older unpaid items, today/
  upcoming/recorded/skipped distinction; per-item account balance +
  links (forecast, payee, ledger entry when recorded); reuses the
  occurrence query filters and #15's status rules.
- **#33 (calendar).** List/Calendar switch over the same occurrence
  ids, account filter and actions; localized 7-day grid (Monday
  first for Italian); fetch the full visible range; day panel with
  all distinct entries, prefill actions, overflow exposure; not
  restricted to the agenda horizon; 900×600 verified.
- **#34 (one-off + edits).** Standalone scheduled items (no repeats);
  review/adjust a pending occurrence (date/amount/account/payee/
  category/memo) with explicit estimated markers and a confirm-
  before-recording step; overrides persist across regeneration;
  record creates exactly one linked transaction even on double
  click (idempotency pin).
- **#39 (context menu).** Evaluation-first: document what WebView2
  presents on rows/empty space/text/fields in release builds, then a
  recommendation + trade-offs; implementation (if approved) reuses
  the existing Angular action handlers, gated on `__XMY_DESKTOP__`,
  CDK/Material shared accessible menu, Shift+F10/Menu-key/arrow/
  Escape with focus restoration; Web keeps the browser menu.

## 6. Definition of done (every issue, every wave)

The repo's existing contract, unchanged:

1. Rust workspace `cargo test --workspace` green **and** the desktop
   workspace tests green (both in Docker — AGENTS.md toolchain).
2. Vitest green (currently 319), `ng build` **and**
   `ng build --configuration desktop` green.
3. Clean-install e2e (`bash scripts/e2e.sh`) + `bash scripts/smoke.sh`
   green; new specs follow the `workers: 1` and volume-accumulation
   rules (shape assertions, `.last()`/`.first()` filters).
4. Every new endpoint: REST **and** Tauri IPC in lockstep — the
   command count (86) and the `commands.rs`/`lib.rs` doc comments
   bump together with `tauri-api.service.ts`.
5. Every migration: append-only `00XX_*`, the four schema-version
   probes bumped together (`owned.rs` tests, `api.rs`
   `owned_info_endpoint`, `smoke.sh`, `tests/e2e/app.spec.ts`), and
   the ETL policy stated (seed-once / wholesale re-sync /
   untouched-user-rows) per the ADR-016/018/022 precedents.
6. IT/EN in both dictionaries (no template key concatenation — the
   TS2345 family), light/dark themes, synthetic data only, no
   personal financial data in git.
7. Docker image rebuilds after Rust changes; frontend image rebuilds
   after `frontend/` changes (the stale-image trap).
8. `scripts/check-version.sh` green; wave end = a report appended to
   the issue + `ai:completed` → `ai:verified` per protocol.

## 7. Risks and open questions

**Risks**

- **#36 is the batch's largest item** (~2000-line MSISAM reader was
  the spike's estimate when `jetdb`/`datacraft-jet` were rejected —
  ADR-026's fallback; the port re-proves format edge cases the
  Jackcess pipeline already proved). Mitigation: stage-by-stage port
  against the Java reference on the golden fixtures, Java kept
  reproducible until parity.
- **Windows reproduction needs a dispatch build** (`windows.yml` is
  dispatch-only) and a clean VM for the release gates — #11 and #12
  both depend on that evidence loop.
- **Migration pressure**: waves 2–3 add `0012_*` (categories groups)
  and possibly more; every one bumps the four probes and the ETL
  policy matrix.
- **Command-count drift**: the Reports/Home waves add endpoints
  steadily; the lockstep contract has caught drift twice already.

**Decisions (user, 2026-12-29)**

1. **Wave order approved** as written (Categories #28/#30 before
   Reports; Schedule last).
2. **#36 approved as a full port** (complete Java retirement), not
   gated behind a #12 measurement first.
3. **Push to `origin/master` authorized** for this batch.
4. **Issues #1–#10 closed** (all `ai:verified`); the registry lives
   in git history and in this plan's baseline section.

Wave 0 (#37, #38, #40, #11) moves to `ai:ready`; the remaining
issues stay `ai:planned` until their wave is started.
## 8. Wave log

### Wave 0 — complete (2026-12-29)

All four issues `ai:verified` (open — no auto-close in this batch):

- **#37** (currency create/assign) — `8ce9786`: duplicate-name
  rejection (409 `in_use`, the message names the existing canonical
  form), `apiErrorMessage` on both transports (REST envelope + Tauri
  `wrapError`), e2e minimum-window + duplicate-rejection probes. The
  web reproduction had shown both paths working; the acceptance gaps
  were the error-handling ones.
- **#38** (securities write path) — `aadaac9`: migration
  `0012_securities_write` (schema version 12; the rebuild carries all
  nine columns), `POST /owned/securities` (duplicate 409, currency
  handle-wins resolution, unknown currency 400), the ETL NULL-
  source_id re-run policy, manual creation from the registry and the
  position dialog's nested «Nuovo titolo», smoke + e2e probes.
- **#40** (origin badge) — `7629d9d`: the badge is reserved for Money
  imports (`source_id !== null`); `accounts.source.xmoney` /
  `categories.source.xmoney` deleted from both dictionaries (the
  typed union enforces that no template still references them); the
  budget page reuses `accounts.source.money`; the e2e pins the
  absence on the freshly created row.
- **#11** (Windows import) — `f9bc1a1` + `f1e41f8`: the packaged-
  import regression step in `windows.yml` (bundled `java.exe` + the
  compiled helper jar against the fixtures: plain inspect, pw inspect,
  wrong password → exit 3, export → schema.json) runs on every
  Windows build, before the rust toolchain. The first dispatch
  (52571799685) failed the desktop bootstrap schema probe — issue
  #38's five-site miss (the backend `cargo test --workspace` never
  compiles Tauri; only the Windows runner executes that test); fixed
  and re-dispatched: run **52572715866 success** (20/20 steps),
  artefact `xmoney-windows-0.1.0` (343,644,424 B). #11 stays open —
  #36 re-verifies the installed-app scenario.

**Post-wave-0 baseline**: vitest 325 (30 files) · e2e 59 · smoke 102 ·
cargo workspace green · desktop 87 commands · schema version 12 ·
version 0.1.0.

Wave 1 (#36 → #12 → #39) moves to `ai:ready` at its start; #36's
stage-1 evidence (the jetdb re-probe, the MSISAM layout verdict, the
MnyHelper contract map) folds into its ADR.

### Wave 1 — complete (2026-12-29)

All three issues `ai:verified` (open — no auto-close):

- **#36** (native Money reader) — `4511d98` (ADR-033) → `eec5dab`
  (contract layer) → `6a17caf` (jetdb + golden byte-parity) →
  `baa0a91` (parity gate) → `9ebab85` (MSISAM engine, papa parity)
  → `620b2f8` (service swap) → `57b24a0` (retirement: the Docker
  image loses the JRE + jars, 387 → 179 MB) → `e1168a2` (docs) →
  `c668c38` (golden export line-endings fix). The Java helper stays
  as the dev-only parity reference; `windows.yml`'s packaged-import
  regression is now `cargo test -p xmoney-import --lib` from the
  desktop workspace.
- **#12** (installer size) — `d551e83` (the release profile) →
  `8556bf5`/`9335018`/`e783598`/`67b23a4`/`5846179` (the Windows CI
  measurement chain: exe name + installed size, WebView2 runtime
  probe, installed-app path, clean-VM install simulation) →
  `32aa3fa` (the report `docs/reports/issue-12-installer-size.md`:
  `offlineInstaller` kept, 294.3 MiB, installed footprint −86%).
- **#39** (row context menus, D14) — `ecf49a4`: the row anchors +
  the shell's document-level contextmenu rule (selection wins over
  the browser menu; editables and links keep their defaults), the
  accounts/transactions row menus, vitest 342 / e2e 61.

**Post-wave-1 baseline**: vitest 342 · e2e 61 · smoke 102 · cargo
workspace 246 green · desktop 87 commands · schema version 12 ·
version 0.1.0.

### Wave 2 — #28 complete (2026-12-29); #30 → #31 next

- **#28** (category groups) — migration `0013_category_groups`
  (schema version **13**, **ADR-034**): `category_groups` +
  `categories.group_id` (nullable, never inferred — the real
  export's CT is a single degenerate «Categoria» row with
  `CAT.hct` constant 0, imported as-is). ETL: guarded CT import
  with the lineage offset, names re-sync wholesale while the
  **assignment is seed-once** (the categories upsert's ON CONFLICT
  never touches `group_id` — the ADR-018 family); the reconcile
  gains `rows/category_groups`. Write path: duplicate-name 409
  `in_use` (the #37 pattern), unknown group on a category input →
  400, delete **unassigns then deletes**. `GROUPS_SELECT` counts
  direct members only (no subtree roll-up — #19/#22 consume the
  field). REST `GET/POST /owned/groups` + `PATCH/DELETE
  /owned/groups/{id}`; desktop commands 87 → **91**. The
  `/categories` page: the Raggruppamento column, the toolbar group
  filter (tree context kept — an unassigned child is promoted to a
  root, never dropped), the «Raggruppamenti» management section
  (D11 deletes, the #40 origin badge) and the category dialog's
  group picker; it/en, both themes. Tests: vitest **353**, e2e
  **62**, smoke **110**, cargo workspace **250** green (the JRE-
  augmented run; the four new tests: `category_group_write_path`,
  `owned_group_endpoints`, `rerun_policy_for_category_groups`,
  `etl_without_a_ct_table`).

**Post-wave-2 (#28) baseline**: vitest 353 (31 files) · e2e 62 ·
smoke 110 · cargo workspace 250 · desktop 91 commands · schema
version 13 · initial bundle 714.10 kB (warn, pre-existing family) ·
version 0.1.0.

#30 (classification) and #31 (tax view) move to `ai:ready`; the
remaining waves stay `ai:planned` until started.

### Wave 2 — #30 complete (2026-12-29); #31 next

- **#30** (classification dimensions) — migration
  `0014_classifications` (schema version **14**, **ADR-035**):
  `classifications` + `classification_items` +
  `transactions.classification_1_id`/`classification_2_id` (plain
  ALTERs, the 0004 precedent). Source semantics: dimensions are the
  `CT` rows with `hct ≠ 0` (the real source's single «Categoria» row
  **is the category tree, not a dimension** — the live stack is
  honest-empty on both axes); items are the `CAT` rows with
  `hct ≠ 0` (the same table as categories); assignments are
  `TRN.hcls1`/`hcls2` (`-1`/NULL/dangling → none). `slot` = `CT.ctid`
  when 1|2 else the 1-based rank — the register's two filters and the
  dialog's two selects are keyed by slot 1|2, so a user-created
  (slotless) dimension is manageable but offers no register option
  (the recorded mapping gap). Item `level` is **recomputed** (the
  source `nLevel` measures the full tree). ETL families 16 → **18**
  (indices 2/3, between groups and categories); names re-sync while
  **assignments are seed-once** (the ADR-018 family); reconcile
  checks 28 → 30. Write path: dimension duplicate 409 `in_use`,
  item duplicates scoped per dimension, delete-in-items 409 vs item
  delete unassign-both-columns + promote-children. REST
  `/owned/classifications` + `/owned/classification-items`; desktop
  commands 91 → **99**. The `/categories` page: one management panel
  per dimension (slot badge, item/assignment counts, item tree, D11
  deletes); the register: two toolbar filters + two dialog selects;
  it/en, both themes. Tests: vitest **365** (31 files), e2e
  **63**, smoke **113**, cargo workspace **255** green (plain and
  JRE-augmented runs; the five new tests: `classification_write_path`,
  `owned_classification_endpoints`, `migrates_classifications`,
  `etl_classifications_without_ctid`, `rerun_policy_for_classifications`),
  desktop **6** green (the setup.rs schema-14 bootstrap probe).

**Post-wave-2 (#30) baseline**: vitest 365 (31 files) · e2e 63 ·
smoke 113 · cargo workspace 255 · desktop 99 commands · schema
version 14 · version 0.1.0.

#31 (tax view) moves to `ai:ready`→`ai:in-progress` when started;
the remaining waves stay `ai:planned` until started.

### Wave 2 — #31 complete (2026-12-30); wave 2 closed

- **#31** (tax category review surface) — **frontend-only, no
  migration** (**ADR-036**): a «Categorie di imposta» section on
  `/categories` between the tree and the groups — a flat review list
  of **every** category (the API's `CATEGORIES_SELECT` order `name
  COLLATE NOCASE, id`, no client sort), the marked-count badge, a
  tri-state **ephemeral** filter (all/marked/unmarked), the
  `parentNameFor` breadcrumb on child rows (the hierarchy context a
  flat list needs to «find unmarked entries»), the per-row
  transaction count (balances-unchanged made visible) and the #40
  origin badge. The per-row toggle is a direct action → **D11
  confirm** (mark: positive tone; unmark: neutral) reusing `PATCH
  /owned/categories/{id}` and the existing desktop command (the
  lockstep stays **99**): the toggle **echoes** `name`/`parent_id`/
  `group_id` — the backend UPDATE rewrites every column of the input
  and `CategoryInput.group_id` is `#[serde(default)]`, so omitting
  it would silently clear the group assignment (pinned by a vitest
  PATCH-body assertion). Source verification: `CAT.fTax` is the only
  live tax column (56 of 346 in the real database); `TAXLINE` is
  **empty**; `Tax Rate Custom Pool` (5 rows — Money's standard
  26-column US tax tables) is **dormant and unreferenced** →
  deferred, **no new storage**; `CAT.dVat`/`CAT.fBusiness` are dead.
  ETL policy unchanged: `tax` re-syncs **wholesale** (the family
  policy) — an imported toggle re-syncs from the source at the next
  ETL run, user-created rows never touched; no child propagation, no
  balance change. it/en (14 keys × 2 dictionaries), both themes,
  source immutable, synthetic data only. Tests: vitest **371** (31
  files, +6 tax tests — the render/filters/search/mark-body-echo/
  cancel flows + the empty-state count 5→6), e2e **64** (+1
  «Tax category review» test: D11 mark/unmark, no child propagation,
  the imported-row round trip, persistence across reload in both
  views), smoke **113** and cargo workspace **255** unchanged (the
  backend is untouched — no new endpoints, no schema bump).

**Post-wave-2 (#31) baseline**: vitest 371 (31 files) · e2e 64 ·
smoke 113 · cargo workspace 255 · desktop 99 commands · schema
version 14 · version 0.1.0 · initial bundle 724.56 kB (warn-only
against the 600 kB line — the 14×2 new i18n keys; the 1 MB error
budget holds, the page chunk is lazy).

Wave 2 is **closed** (#28, #30, #31 — all `ai:verified`); wave 3
(EPIC Reports #27: #18 ∥ #19 → #20 → #21 → #24 → #25 → #26 → #22 →
#23) is next under the standing «falli tutti» work order.

### Wave 3 — #19 complete (2026-12-30); reporting cores in

**#19 (reporting cores, ADR-037 — the wave-3 keystone)** — two
shared Rust services behind matching REST/Tauri contracts, the
foundation #20–#26 and Home #16 consume:

- `GET /api/v1/owned/reports/activity` — the **flow report**:
  month/category/payee/account/category-group axes (#28/#30 feed the
  group axis and the classification filters), inclusive `from`/`to`
  (reversed → 400), the account/category/payee/group/classification
  id filters, `include_transfers` (default false — the annual
  exclusions) and `include_investments` (default true — the annual
  parity), and `base_currency` converting every flow with the newest
  rate effective on **its own date**; per-currency subtotals (always
  unconverted), the undated/transfer exclusion counters and the
  `complete` flag. The fold is **Rust-side** (one fetch, then the
  fold — the transfer disjunction, the undated counting and the
  per-flow FX are fold-time decisions, ADR-037).
- `GET /api/v1/owned/reports/balances?as_of=` — the **position
  report**: the per-account ledger replay up to `as_of` (required;
  empty → 400), closed accounts included, undated sentinel rows
  included (reconcilable with `v_SALDI_CONTO`/the accounts page),
  one dated rate at `as_of` (a valuation, not a flow). `ACCT.amtOpen`
  documented as never-imported — the legacy difference. The
  securities side reuses the portfolio core: no second valuation
  engine.
- Desktop: `owned_report_activity`/`owned_report_balances` call the
  **same** service functions → REST ≡ IPC by construction (lockstep
  99 → 101; the tauri parity loop pins the contract).
- Classification rules documented one by one (the acceptance list):
  transfers = pair leg OR `Trasf.%` name (the `v_RENDCONTO_ANNUALE`
  disjunction — Σ months reconcile with the annual under matching
  filters); opening balances never imported; split parents never
  double-counted; refunds/fees ordinary signed flows; investment
  principal in by default; voided honest-empty (no such status);
  undated counter-only; scheduled projections stay the schedule
  page's concern.
- FX: dated `fx_rates` timelines, **never future** (the fixture's
  guard pins it); unresolvable → counters + subtotals with
  `complete=false`.
- Synthetic fixture `tests/fixtures/money_reports.sqlite` (via
  `scripts/make_reports_db.py`, expected totals derived in its
  comments): the monthly↔annual reconciliation, dated FX (a
  superseded rate, the future guard, the fixed pre-euro ITL rate), a
  closed account with the never-imported `amtOpen`, a transfer pair,
  an undated sentinel, a security transaction with a commission and
  a TEST currency with no rate.
- `/reports` UI: the flow section (controls, totals row, exclusion
  counters, subtotals, incomplete warning) + the position section
  (as-of, per-account balances, closed badge, base column) driven by
  a shared base-currency selector; the annual/balances/portfolio
  sections stay verbatim (`portfolioValue`/`latestReport` untouched —
  #20/#16 keep consuming them). it/en (~30 keys × 2 dictionaries),
  both themes.

Tests: cargo workspace 255 → **269** (7 unit + 5 integration + 2 api,
plain AND JRE-augmented runs green) · desktop **6** · vitest 371 →
**376** (the reports spec 6 → 11, 31 files) · e2e 64 → **65** ·
smoke 113 → **117** · schema version **14** (no migration) ·
version 0.1.0.

**Post-#19 baseline**: cargo workspace 269 · desktop 6 · vitest 376
(31 files) · e2e 65 · smoke 117 · desktop commands 101 · schema
version 14 · version 0.1.0 · initial bundle **729.33 kB** (warn-only
against the 600 kB line — +4.77 kB over #31's 724.56 kB from the
~30×2 new i18n keys; the 1 MB error budget holds, the reports chunk
is lazy).

Next: **#18** (the report catalog — the same ReportsComponent gains
the «Spese personali / Disponibilità / Rendiconti mensili /
Preferiti» grouping, per-report controls and the persisted favorites;
it deep-links from #13/#16).

### Wave 3 — #18 complete (2026-12-30); the report catalog is in

**#18 (report catalog, period controls & favorites, ADR-038)** —
`/reports` restructured from an all-sections page into a **catalog
menu + one active view**, frontend-only (no endpoint, no migration,
no desktop command):

- `core/report-catalog.ts` (new, pure): the five-entry `CATALOG`
  mapped onto the three existing views (annual/activity/position),
  the four group headings (Spese personali / Disponibilità /
  Rendiconti mensili / Preferiti — empty groups dropped), the
  favorite snapshot type and every resolver (deep-link fallback,
  preset roll-forward over `periodRange`, chart points, validators).
  31 unit tests.
- The page: `?report=<id>` deep links win at construction (the
  #13/#16 targets); the selection persists
  (`persistedSignal('reports.lastEntry')` — «return to the same
  selection»); per-view controls (presets last12m/ytd/custom,
  manual dates flipping to custom, the grouping axis, the
  account/category/payee filters, as-of, the shared base-currency
  bar re-running the **active** view); active-filter chips with
  per-chip clear and the missing-row treatment (a filter whose
  account vanished on a ledger switch is dropped from the request,
  flagged `#id` + banner); the month-axis chart through
  `xm-line-chart` (its built-in chart/table toggle and keyboard
  crosshair satisfy the acceptance's switching clause).
- Favorites: named control snapshots persisted through the ADR-017
  port; the **preset** is saved (relative windows roll forward on
  reopen), `custom` saves absolute dates; case-insensitive duplicate
  guard (#37 pattern); D11 removal with the active-favorite fallback
  to the default entry; the emptied group disappears.
- i18n: ~36 keys × 2 dictionaries; the six per-section heading keys
  deleted (the typed union proves no stale reference).

Tests: vitest 376 → **418** (32 files; the reports spec 11 → 22) ·
e2e 65 → **67** (+2: favorites across restarts, deep link; the two
existing reports tests re-pointed at the catalog entries) · smoke
**117** · cargo workspace **269** and desktop **6** unchanged ·
schema version **14** · version 0.1.0 · initial bundle **731.72 kB**
(warn-only; the ~36×2 new i18n keys — the 1 MB error budget holds).

**Post-#18 baseline**: cargo workspace 269 · desktop 6 · vitest 418
(32 files) · e2e 67 · smoke 117 · desktop commands 101 · schema
version 14 · version 0.1.0 · initial bundle 731.72 kB (warn-only).

### Wave 3 — #20 complete (2026-12-30); the net worth is in

**#20 (net worth, ADR-039)** — the as-of snapshot and the month-end
history, over #19's position core and the T02 holdings valuation
(the core Home #16 will reuse):

- `GET /api/v1/owned/reports/net-worth?as_of=` — **one merge per
  account**: the cash leg is #19's `BALANCES_SELECT` replay verbatim
  (negative balances are liabilities — Money's sign convention), the
  securities leg is `OwnedAccess::holdings` at the same date folded
  per account; the account-less positions bucket is a named row,
  never dropped. Missing quotes contribute zero + `price_missing`,
  unresolvable FX keeps the raw value + `fx_missing`; base totals
  exclude unconvertible rows rather than mixing currencies silently.
- `GET /api/v1/owned/reports/net-worth/history?from=&to=` — one
  month-end snapshot per month, capped at `to` (the partial month IS
  the capped last bar), every point replaying **its own date** (no
  backfill); `from` omitted → the ledger's coverage start; the
  240-point clamp pulls the start forward and the echo says the
  resolved month. Calendar arithmetic is a pure fold-side copy (the
  no-crate-calendar rule).
- Desktop: `owned_report_net_worth` /
  `owned_report_net_worth_history` call the **same** service
  functions (lockstep 101 → 103).
- `/reports`: two catalog entries (`net-worth` /
  `net-worth-history`, the `ReportView` union extended) + the new
  **`xm-bar-chart`** UI-kit component (zero-anchored bars, 4 px
  rounded data ends, per-mark hover/keyboard tooltip, table-view
  twin, honest empty note). The snapshot's headline chart is
  **categorical** (three bars — assets/liabilities/net worth — the
  same figures as the totals row; `BarPoint.label` replaces the
  formatted date) and its controls carry the «Vedi i saldi dei
  conti» link to #19's position report; the history chart's bar
  selection **opens the snapshot at that month-end** (the bar's date
  IS the as-of date). it/en (~37 keys × 2 dictionaries), both
  themes, synthetic data only.

Tests: cargo workspace 269 → **277** (6 fold unit tests + 2 api
integration tests, plain AND JRE-augmented runs green) · desktop
**6** · vitest 418 → **435** (33 files: the bar-chart spec 12 + the
reports spec +5) · e2e 67 → **69** (+2, shape-based on the real
source) · smoke 117 → **121** (+4) · schema version **14** (no
migration) · version 0.1.0 · initial bundle **734.37 kB** (warn-only
— the 1 MB error budget holds, the reports chunk stays lazy).

**Post-#20 baseline**: cargo workspace 277 · desktop 6 · vitest 435
(33 files) · e2e 69 · smoke 121 · desktop commands 103 · schema
version 14 · version 0.1.0 · initial bundle 734.37 kB (warn-only).

Next: **#21** (account reports — saldo conti grouped with
subtotals, per-account andamento storico with the register deep
link, the owned-model account details extension), then #24 → #25 →
#26 → #22 → #23.

### Wave 3 — #21 complete (2026-12-30); the account reports are in

**#21 (account reports, ADR-040)** — three reports under
«Disponibilità», consuming #20's per-account valuation legs:

- **Saldo conti** — ONE `net_worth_at` snapshot partitioned through
  `AccountBalanceGroup::of` (the single classification rule:
  bank+cash merge; the account-less bucket joins *other*) in the
  fixed `BALANCE_GROUP_ORDER`, empty groups dropped; rows verbatim
  (an investment account's cash and securities legs stay separate
  inside its row — never duplicated); group subtotals (own-currency
  best-effort sums + the `value_base` sum skipping unconvertible
  rows → `complete: false`); the report totals are the snapshot's.
  `GET /owned/reports/account-balances?as_of=&base_currency=`.
- **Andamento storico del conto** — the shared `month_grid` walk
  (coverage-start resolution, month-end cap at `to`, the 240-point
  clamp) with one snapshot per month-end; one series per selected
  account, each point the account's cash+securities value (a bank
  account's series IS its ledger balance); the account-less bucket
  carries no series. The selection is a single **comma-separated**
  `accounts` parameter (serde_urlencoded rejects a repeated key at
  the field level before any custom deserializer runs); request
  order = series order, duplicates collapse keeping the first,
  empty = every account in name order, unknown id → 400. Each
  table row deep-links to the register for its month
  (`{account, from: <period>-01, to: <as_of>}` — the transactions
  page seeds its `?from=`/`?to=` filters).
  `GET /owned/reports/account-history`.
- **Dettagli conto** — migration `0015_account_details` (schema
  version **15**): `customer_ref` (ACCT.mNum verbatim),
  `credit_limit_minor`/`opening_balance_minor` (ACCT.amtLimit /
  amtOpen, ×10000 — the `*_minor` suffix lives on the SQL column
  only, the core model exposes `Option<Amount>`). The acceptance's
  "check which fields survive import" verdict from the real export:
  mNum fills 4/67 rows, amtLimit none, amtOpen all (zero) — so
  **missing ≠ zero** travels end to end (`null` renders «—», zero
  renders `0,00`). ETL: wholesale re-sync; user-created rows never
  touched. The account dialog does NOT edit them (source-only —
  the mirror of 0004's user-only icon columns). **No new
  endpoint**: the extended `GET /owned/accounts` feeds a client-side
  sortable table — the exported pure `sortAccounts` (nulls last in
  both directions, case-insensitive strings, id tie-breaker) over
  the typed `DETAIL_COLUMNS`, the `aria-sort` header contract,
  closed/zero filters as ephemeral plain signals.
- Frontend: three catalog entries in the `availability` group
  (#18's registry; `ReportView` extended with `acctbalances`/
  `acchistory`/`accdetails`), typed `BALANCE_GROUP_LABELS` const
  (the TS2345 trap), the incomplete notes reuse #19/#20's keys and
  a **deliberate dataviz deviation**: the history chart's hues
  cycle `CHART_COLOR_CYCLE` by index (the palette would run out at
  N accounts; identity never rests on hue alone — legend, direct
  end-labels and the dated table twin all name the account).

Tests: cargo workspace 277 → **283** (4 fold unit tests + 2 api
integration tests; plain AND JRE-augmented runs green) · desktop
**6** · desktop commands 103 → **105** · vitest 435 → **447** (33
files — the reports spec 22 → 38, the `sortAccounts` pure suite
included) · e2e 69 → **72** (+3, shape-based on the real source) ·
smoke 121 → **128** (+7) · schema version **15** (the five probe
sites) · version 0.1.0 · initial bundle **738.22 kB** (warn-only —
the 1 MB error budget holds, the reports chunk stays lazy) ·
`reports.component.scss` **7.62 kB** (warn-only, close to the 8 kB
error line — further scss moves to `styles.scss`). Synthetic data
only per the acceptance.

**Post-#21 baseline**: cargo workspace 283 · desktop 6 · vitest 447
(33 files) · e2e 72 · smoke 128 · desktop commands 105 · schema
version 15 · version 0.1.0 · initial bundle 738.22 kB (warn-only).

Next: **#24** → #25 → #26 → #22 → #23.

### Wave 3 — #24 complete (2026-12-30); the monthly statement is in (T07)

- **Issue #24 — Rendiconti mensili (T07), frontend-only (ADR-041)**:
  the catalog's `monthly` entry keeps its id (the #18 deep-link
  contract) and switches to a dedicated `statement` view — ONE
  open-range `ownedReportActivity({groupBy:'month', …validated
  filters})` call over the ledger's whole coverage ("T02
  actuals", ADR-037's fold) feeds the pure `core/statement.ts`
  archive builder: reverse-chronological across years, gap months
  filled as «Nessun movimento», the current month always a
  boundary flagged «In corso» (window capped at today), undated
  rows never a month, empty ledger → the empty state.
  **No re-request on navigation**: prev/next/open move the
  `statementMonth` signal within the archive's bounds — the
  account scope survives by construction (the acceptance's
  clause); the account select reuses the shared `accountFilter`
  (the chip carries the scope) and re-runs the fold.
- Money's sign convention is kept in the fold (expenses ≤ 0);
  the view and the comparison read **expenses as a positive
  magnitude** (−expenses) and savings = the raw net — the flip
  lives in `statement.ts` only. `pctChange` guards zero/negative
  baselines (null → «—», the absolute change stays); the oldest
  month's comparison prints «Storia non disponibile» (unavailable
  history ≠ zero activity). The T08 comparison section (three
  metric rows × previous/selected columns with the comparison
  windows printed in the headers, % via `xm-delta`) ships inside
  #24; #25 extends it. The month head deep-links the register
  (`{from: <period>-01, to: window.to, account?}` — the seeded-
  filter contract, #21 precedent) as T09's provisional consumer.
  `monthLabel` is the page's ONE `Intl` usage (it-IT/en-GB by
  language, `Date.UTC`-pinned); 15×2 `reports.statement.*` keys.

Tests: vitest 447 → **472** (34 files — the new `statement.spec.ts`
22 tests pin the whole acceptance matrix deterministically:
January vs December, leap February (2024/2026/2000/1900), a
partial month, negative savings, the first available month, the
gap-fill and the percentage guards; the reports spec 38 → 41 —
the flow/charts tests repointed to `spending-category`) · e2e 72 →
**73** (+1 shape-based test: the archive renders, the current
month is selected and partial, the account scope survives the
prev/next navigation, the register deep link seeds its filters) ·
cargo workspace **283** · desktop **6** · smoke **128** ·
commands **105** · schema version **15** — all unchanged
(frontend-only; the desktop reuses `owned_report_activity`) ·
version 0.1.0 · initial bundle **739.89 kB** (warn-only — the
15×2 new i18n keys; the 1 MB error budget holds) ·
`reports.component.scss` **7.93 kB** compiled (warn-only vs 4 kB,
~70 B below the 8 kB **error** line — the next scss addition
moves to `styles.scss`). Synthetic data only per the acceptance
(the unit/component fixtures; the e2e keeps the real-source
baseline with shape assertions, the #21 pattern).

**Post-#24 baseline**: cargo workspace 283 · desktop 6 · vitest
472 (34 files) · e2e 73 · smoke 128 · desktop commands 105 ·
schema version 15 · version 0.1.0 · initial bundle 739.89 kB
(warn-only) · `reports.component.scss` 7.93 kB compiled
(warn-only, under the 8 kB error line).

Next: **#25** → #26 → #22 → #23.

### Wave 3 — #25 complete (2026-12-30); the spending comparison is in (T08)

- **Issue #25 — Spese mensili a confronto (T08), frontend-only
  (ADR-042)**: the statement view gains the breakdown block —
  #24's month fold stays the archive's single source and the
  breakdown adds TWO window-scoped `ownedReportActivity` calls
  (`groupBy:'category'`, the month's own window) for the selected
  month and, only when a previous month exists, the previous one
  (the oldest month keeps the forkJoin's shape with an `of(null)`
  placeholder — ONE request). **The refresh is imperative, not an
  effect** (ADR-017's component-`effect()` browser trap):
  `refreshBreakdown()` fires from the fold's `next` callback and
  from `openStatementMonth`.
- The pure `core/statement-breakdown.ts` module owns the maths
  (22 unit tests): slices from the expenses rows (magnitude +
  share), the **refund bucket** (`expenses === 0 ∧ net > 0` — a
  pie cannot represent it), the reconciliation anchor `|expenses|`
  (slices sum to it exactly); **`groupAltre`** with the 10%
  budget, the ascending-tail walk and the promote-back guard for a
  lone member; **`buildStableColorMap`** unioning BOTH months'
  categories, names ascending (null id last), four-hue cycle —
  colours stable between the two pies; **`buildCategoryComparison`**
  (the accessible twin: union rows sorted current desc → prev desc
  → name asc → id asc; null prev = «Storia non disponibile»);
  **`buildObservations`** deterministic (no-history / income /
  savings with the guarded percentages / changed by |Δ| desc with
  the name tie-break / new / discontinued; an empty month's
  «no spending» note — no division by zero anywhere).
- `ui/pie-chart` (SVG arcs, legend buttons with amount + share,
  tooltip, the «Altre» membership toggle) emits `select`; the
  page's `openSlice` decodes `<period>:<categoryId|null>` /
  `<period>:other` and opens the **statement-detail-dialog** (the
  T09 seed: scope-titled, the month window printed, one
  `ownedTransactions` fold per category with a 500-row cap +
  truncation note, date-descending rows, full-result subtotal,
  sign/currency note). Comparison rows and category observations
  open the same dialog. ~18×2 new i18n keys; the new styles live
  in the global `styles.scss` (the component scss freeze held at
  7.93 kB); the pies grid stacks below 720 px.

Tests: vitest 472 → **519** (37 files — `statement-breakdown.spec`
22, `pie-chart.component.spec` 11, `statement-detail-dialog.
component.spec` 9, the reports spec 41 → 46 incl. the drain
helper every `render('monthly')` site needs) · e2e 73 → **74**
(+1 shape-based: the oldest month's no-history branch, the second
month's two pies, the comparison table, the dialog open/close, the
narrow-viewport stacking probe, the navigation re-run) · cargo
workspace **283** · desktop **6** · smoke **128** · commands
**105** · schema version **15** — all unchanged (frontend-only;
the desktop reuses `owned_report_activity`/`owned_transactions`) ·
version 0.1.0 · initial bundle **749.50 kB** (warn-only — the new
i18n keys; the 1 MB error budget holds) · `reports.component.scss`
**7.93 kB** (frozen — the new rules went to `styles.scss`).
Synthetic data only per the acceptance.

**Post-#25 baseline**: cargo workspace 283 · desktop 6 · vitest
519 (37 files) · e2e 74 · smoke 128 · desktop commands 105 ·
schema version 15 · version 0.1.0 · initial bundle 749.50 kB
(warn-only) · `reports.component.scss` 7.93 kB compiled (warn-only,
under the 8 kB error line — the freeze held).

Next: **#26** → #22 → #23.

### Wave 3 — #26 complete (2026-12-30); the Elenco operaciones detail view is in (T09)

- **Issue #26 — Elenco operazioni (T09), frontend-only
  (ADR-043)**: the #25 seed dialog becomes the reusable T09
  detail view. New consumer: each pie figure carries a **month
  total button** (`pie-total-prev`/`pie-total-curr`) opening the
  dialog over the WHOLE category set (kept slices + «Altre»
  members + the null bucket), titled «<mese> · Totale spese»; the
  oldest month renders no previous button (e2e count-0 probe).
  Slice/observation/row consumers unchanged.
- **The dialog is generalised**: six sortable columns (ref/date/
  account/payee/category/amount) through the **exported pure
  helpers** `detailSortToggle`/`sortDetailRows` (same-key flips,
  new-key natural direction, nulls last in BOTH directions, id
  tie-break, undated sentinel) with `aria-sort` headers;
  **client-side paging** (25/page, the register's pager idiom)
  under a 500-row/category cap with the truncation note; the
  **full-result subtotal is page-independent** with the single-
  currency it-IT formatting and the sign/currency notes; **splits**
  expand per row into contributing portions (per-PAGE forkJoin,
  honest-empty on error); **«Apri la voce nel registro»** closes
  and deep-links `/transactions?account&from&to` (undated → the
  month window); **close restores focus + scroll** (captured
  before `dialog.open`, restored in `afterClosed`).
- **`forkJoin([])` emits asynchronously in this rxjs** (probed):
  the zero-category scope is guarded in the constructor so the
  honest empty state renders synchronously — a spec-side
  `vi.waitFor` would have hidden a browser-visible loading flash.
  Material 21 has **no `MatStrokedButton` export** (`MatButton`'s
  selector covers `button[mat-stroked-button]`). ~7×2 new i18n
  keys; the one new global rule (`.statement-pie-total`) honours
  the `reports.component.scss` freeze.

Tests: dialog spec 9 → **20** (15 component + 5 pure-helper
tests — sorting, paging with the unchanged subtotal, duplicate
payees, splits, the register deep link, the undated fallback, the
focus restoration) · reports spec 46 → **50** (the month-total
consumer, the previous-month window, the empty-month honesty, the
focus clause) · vitest 519 → **534** (37 files) · e2e stays
**74** (the #25 test is EXTENDED: the missing prev-total button,
the month-total dialog, the date-header sort flip, the close
restore) · smoke **128** · cargo workspace **283** · desktop
**6** · commands **105** · schema version **15** — unchanged
(frontend-only) · version 0.1.0 · initial bundle **750.31 kB**
(warn-only — the new i18n keys; the 1 MB error budget holds) ·
`reports.component.scss` **7.93 kB** (frozen). Synthetic data
only per the acceptance.

**Post-#26 baseline**: cargo workspace 283 · desktop 6 · vitest
534 (37 files) · e2e 74 · smoke 128 · desktop commands 105 ·
schema version 15 · version 0.1.0 · initial bundle 750.31 kB
(warn-only) · `reports.component.scss` 7.93 kB compiled (warn-only,
under the 8 kB error line — the freeze held).

### Wave 3 — #22 complete (2026-12-30); the personal spending entries are in (T05)

- **Issue #22 — Personal spending (T05), frontend-only
  (ADR-044)**: the catalogue's «Spese personali» group grows from
  one entry to **five** — `spending-category` («Destinazioni di
  spesa», the #19 fold `group_by=category` + the share column),
  `spending-payee` («Suddivisione spese», `group_by=payee`),
  `spend-by-category`/`spend-by-payee` (the new `spendlist` view,
  grouped transaction lists) and `account-operations` (same view,
  flat). The `spending` group id is unchanged (#13's deep link).
- **One pure module carries the list maths**
  (`core/spending-list.ts`, 20 unit tests, no TestBed): direction
  filter, totals, transfer count, group building (the category
  hierarchy; the null buckets «Senza categoria»/«Senza
  controparte»), the ledger-order group interleaving and
  `sharePercent` (null denominator → «—»; zero numerator
  normalised to +0 — V8 renders «-0,0 %»).
- **The shared controls**: the preset window, a **client-side**
  direction select (a computed over the page rows — zero extra
  requests), category/payee filters and a multi-account checkbox
  picker (empty = every account). `applySpendList()` merges ONE
  register request per selected account (selection order = series
  order), pages client-side under the 500-row cap with the
  truncation note, loads per-page splits (honest-empty on error)
  and identifies transfers separately (row badge + «di cui N
  trasferimenti»); the total footer carries the sign/currency
  notes. The detail dialog is **axis-generalised** (`data.axis ??
  'category'`): each activity row's `activity-detail` link opens
  the #26 dialog scoped to the clicked group with the shared
  window and account; focus/scroll restoration reused as-is.

Tests: vitest 534 → **569** (38 files — the new spending-list
spec 20, reports spec 50 → **63**, dialog spec 20 → **22**, the
catalog spec repinned) · e2e 74 → **76** (the catalogue listing +
the spend-list fold/direction/flat-view/detail-dialog) · smoke
**128** · cargo workspace **283** · desktop **6** · commands
**105** · schema version **15** — unchanged (frontend-only) ·
version 0.1.0 · initial bundle **754.19 kB** (warn-only — the new
i18n keys; the 1 MB error budget holds) · `reports.component.scss`
**7.93 kB** frozen (the new rules went to `styles.scss`).
Synthetic data only per the acceptance.

**Post-#22 baseline**: cargo workspace 283 · desktop 6 · vitest
569 (38 files) · e2e 76 · smoke 128 · desktop commands 105 ·
schema version 15 · version 0.1.0 · initial bundle 754.19 kB
(warn-only) · `reports.component.scss` 7.93 kB compiled (frozen).

### Wave 3 — #23 complete (2026-12-30); the cash flow and budget entries are in (T06)

- **Issue #23 — Monthly cash flow, income versus expenses and
  budget reports (T06), frontend-only (ADR-045)**: the
  «Spese personali» group grows from five to **nine** entries —
  `cash-flow` («Flusso di cassa mensile», the #19 fold
  `group_by=month` in a three-series chart + month table, the
  scheduled projection panel behind the account filter),
  `income-expense` («Incassi e spese», the totals + the
  surplus/deficit badge + the guarded annual reconciliation +
  the register/annual links), `budget-personal` («Budget
  personale», the read-only summary) and `budget-variance`
  («Scostamenti dal budget», the budget selector over the
  shared table). The catalogue stands at 17 entries.
- **One pure module carries the grid maths**
  (`core/cash-flow.ts`, 19 unit tests, no TestBed):
  `buildCashFlowGrid` (gap-fill of the resolved window —
  inactive months badged «Nessun movimento», clipped edges and
  the current month badged «In corso»), `surplusState`,
  `findFullYear` (literal calendar-year windows only),
  `reconcileAnnual` (0.005 tolerance, unconverted sums) and
  `projectMonthly` (the null-due-date aggregate row excluded).
- **The variance table is EXTRACTED into one shared component**
  (`xm-budget-variance-table`, lifted verbatim from
  `BudgetComponent` — testids preserved, the new `interactive`
  input gates the actions column): the budget page keeps its
  editable table, the two reports views render the read-only
  one. Parity with the budget page: the variance endpoint is
  always called (a period-less budget answers `months: null` —
  the plan-only behaviour is the service's), `budgetRows`
  merges by `item_id`, variance stays `actual + planned`
  (positive = within budget).

Tests: vitest 569 → **597** (39 files — the new cash-flow spec
19, reports spec 63 → **72**, the catalog spec repinned at 17
entries) · e2e 76 → **80** (the cash flow + projection chain,
the income/expense totals + annual link, the budget summary +
manage link, the variance table; the catalogue listing test
renamed five → nine) · smoke **128** · cargo workspace
**283** · desktop **6** · commands **105** · schema version
**15** — unchanged (frontend-only) · version 0.1.0 · initial
bundle **758.15 kB** (warn-only — the 25×2 new i18n keys; the
1 MB error budget holds) · `reports.component.scss` **7.93 kB**
frozen (the new rules went to `styles.scss`). Synthetic data
only per the acceptance.

**Post-#23 baseline**: cargo workspace 283 · desktop 6 · vitest
597 (39 files) · e2e 80 · smoke 128 · desktop commands 105 ·
schema version 15 · version 0.1.0 · initial bundle 758.15 kB
(warn-only) · `reports.component.scss` 7.93 kB compiled (frozen).

Wave 3 (EPIC Reports #27) is **complete**. Next: **wave 4 —
EPIC Home #17: #14 → #13 → #15 → #16**.

### Wave 4 — #14 complete (2026-12-30); Conti preferiti is in (Home T02)

- **Issue #14 — Favorite accounts and current balances (Home
  T02), frontend-only (ADR-046)**: the dashboard gains the
  «Conti preferiti» card — one row per selected account with its
  name and its `OwnedAccount.balance` formatted in the account
  currency (the Accounts page's own definition and component),
  the row deep-linking to the register pre-filtered on the
  account, a «Tutti i conti» link and the pick prompt
  («Scegli i conti») when nothing is selected. The financial
  summary card renders independently of the favorites
  (list-not-totals clause).
- **One shared root service** (`core/favorite-accounts.service.ts`):
  a single `persistedSignal<number[]>('home.favoriteAccounts')`
  with a runtime array validator (corrupt entries fall back),
  `isFavorite`/`toggle` — the Accounts page writes, the dashboard
  reads; stable account IDs, the ADR-017 write-back anchored to
  the UiPreferencesService injector.
- **The Accounts row gets a star** icon button (first action,
  `aria-pressed`, the Material Symbols FILL axis for the filled
  state) plus the mirrored row-menu item. No confirmation and no
  snackbar: a display preference (the `hideClosed` family), not a
  data mutation — the D11 scope reading that separates it from
  the tax toggle (#31).
- **Staleness is computed, never pruned**: `favoriteAccounts`
  filters the loaded accounts by the persisted IDs — a removed
  account or a ledger replacement simply stops matching; the
  persisted selection recovers if the account returns. Refresh
  after transactions comes free (the lazy route remounts and
  re-runs the forkJoin on every navigation).

Tests: vitest 597 → **604** (39 files — accounts spec 25 → 27,
overview spec 7 → 12) · e2e 80 → **81** (the mark → dashboard
row → register deep link → unmark → pick-prompt flow, storage
polled through the write-back lag) · smoke **128** · cargo
workspace **283** · desktop **6** · commands **105** · schema
version **15** — unchanged (frontend-only) · version 0.1.0 ·
initial bundle **758.69 kB** (warn-only — the 6×2 new i18n keys;
the 1 MB error budget holds) · `accounts.component.scss` and
`overview.component.scss` under the 4 kB warn line. Synthetic
data only per the acceptance.

**Post-#14 baseline**: cargo workspace 283 · desktop 6 · vitest
604 (39 files) · e2e 81 · smoke 128 · desktop commands 105 ·
schema version 15 · version 0.1.0 · initial bundle 758.69 kB
(warn-only).

Wave 4 continues: next **#13 — Quick actions on the home page**.

### Wave 4 — #13 complete (2026-12-30); Operazioni frequenti is in (Home T03)

- **Issue #13 — Quick actions on the home page, frontend-only
  (ADR-047)**: the dashboard gains the «Operazioni frequenti»
  card — four shortcuts over a PURE registry
  (`core/quick-actions.ts`, the report-catalog precedent: typed
  i18n keys + route/query-param destinations +
  `isQuickActionList` membership/uniqueness validator). A
  shortcut opens a flow, never posts by itself: record →
  `/transactions?new=1` (the entry dialog auto-opens once the
  dropdown lists are populated — the schedule prefill pattern,
  guarded); reconcile → the register (the documented mapping
  gap, REC-001 deferred, the row's description says so — the
  acceptance's missing-destination clause); scheduled payments →
  `/schedule`; spending report → `/reports?report=spending-category`
  (the #18/#22 catalogue entry — wave 4 follows wave 3 so the
  deep link is real).
- **The selection persists** (`persistedSignal` called directly
  in the component — safe, the write-back anchors to the
  UiPreferencesService injector; no root service needed, unlike
  #14's two-page favorites). Default: all four. The «Personalizza»
  dialog (mat-checkbox over a working copy) commits on save,
  leaves storage untouched on cancel (the D11 dialog-edited
  family); an empty selection shows the empty state with the
  customize button still visible.

Tests: vitest 604 → **616** (40 files — new quick-actions spec
6, overview spec 12 → 17, transactions spec 32 → 33) · e2e 81 →
**82** (clean volumes, 4.6 m: the card's four rows, the record
deep link opening the register dialog, the spending-report href,
customize → three rows → storage poll → reload persistence) ·
smoke **128** · cargo workspace **283** · desktop **6** ·
commands **105** · schema version **15** — unchanged
(frontend-only) · version 0.1.0 · initial bundle **760.79 kB**
(warn-only — the 13×2 new i18n keys; the 1 MB error budget
holds) · `overview.component.scss` under the 4 kB warn line.
Synthetic data only per the acceptance.

**Post-#13 baseline**: cargo workspace 283 · desktop 6 · vitest
616 (40 files) · e2e 82 · smoke 128 · desktop commands 105 ·
schema version 15 · version 0.1.0 · initial bundle 760.79 kB
(warn-only).

Wave 4 continues: next **#15 — Reminders**.

### Wave 4 — #15 complete (2026-12-30); Promemoria is in (Home T04)

- **Issue #15 — Reminders for overdue and upcoming payments and
  deposits, frontend-only (ADR-048)**: the dashboard gains the
  «Promemoria» card over the scheduler's OWN occurrences
  (`GET /owned/occurrences` — the same pending/recorded/skipped
  vocabulary the schedule page renders). A PURE module
  (`core/reminders.ts`) filters pending ∧ non-paused, dedups on
  `(recurrence_id, due_date)` (a recurring payment never nags
  twice for the same date), groups against the LOCAL today
  (overdue FIRST with an explicit count, then today, then
  upcoming — due-date order + id tie-breaker within each group,
  empty groups drop) and reports the preview overflow
  (`REMINDER_PREVIEW_LIMIT` = 3 rows/group, «… altri N» note).
  `localTodayIso()` composes the local calendar date — the
  schedule page's `todayIso()` stays UTC by design (the
  acceptance's local-boundary clause is the module's job).
- **The card owns its request** (separate `loadReminders()` +
  its own loading/error/retry): the #17 independent-states
  clause — a schedule failure never hides the rest of the
  dashboard. Refresh after payment/rescheduling/dismissal is
  the lazy-route remount (the #13/#14 clause). Every preview
  row deep-links `/schedule?occurrence=<id>`; the schedule
  page reads the param once at field init and, after its load,
  scrolls the row into view + `.occurrence-row--linked` via a
  RETRYING lookup (a single queued microtask is NOT ordered
  after the browser's change-detection tick — the first e2e
  run caught it). The «Vai allo scadenzario» link is always
  on the card.

Tests: vitest 616 → **631** (41 files — new reminders spec
**10**, overview spec 17 → **21**: the overdue-first grouping
with the explicit count and the occurrence deep links, the
preview cap + overflow note, the no-reminders state, the
card-local error + retry; schedule spec +1: the deep-link
highlight) · e2e 82 → **83** (clean volumes: shape-based —
the card waits its own request out, then either the empty
state or groups with counts; the row click lands on
`/schedule?occurrence=…` with the highlighted row) · smoke
**128** · cargo workspace **283** · desktop **6** · commands
**105** · schema version **15** — unchanged (frontend-only) ·
version 0.1.0 · initial bundle **761.65 kB** (warn-only — the
7×2 new i18n keys; the 1 MB error budget holds) ·
`overview.component.scss` and `schedule.component.scss` under
the 4 kB warn line. Synthetic data only per the acceptance.

**Post-#15 baseline**: cargo workspace 283 · desktop 6 · vitest
631 (41 files) · e2e 83 · smoke 128 · desktop commands 105 ·
schema version 15 · version 0.1.0 · initial bundle 761.65 kB
(warn-only).

Wave 4 continues: next **#16 — Current financial position**.

### Wave 4 — #16 complete (2026-12-30); Situazione finanziaria corrente is in (Home T05)

- **Issue #16 — Current financial position, frontend-only
  (ADR-049)**: the dashboard gains the «Situazione finanziaria
  corrente» card over the #20 net-worth engine, consumed
  verbatim: `GET /owned/reports/net-worth?as_of=<local today>`
  (assets/liabilities/net worth + the valuation date + per-account
  rows with `price_missing`/`fx_missing`) and
  `GET /owned/reports/net-worth/history?to=<local today>` (the
  month-end points). **ALL accounts** — favorites never scope it;
  no base currency → unconverted sums (`xm-amount [currency]="null"`,
  the annual/portfolio precedent). The reconciliation is by
  construction: `month_grid` caps its last bar AT `to`, so the
  history's most recent point IS the snapshot's date and figure
  (same `net_worth_at(today)` engine) — pinned in vitest through
  the chart's table twin (the accessible equivalent) and in e2e
  through string equality of the two formatted figures.
- **The card owns its request pair** (separate `loadPosition()` +
  its own loading/error/retry): the #17 independent-states clause,
  the #15 pattern. Incomplete valuations are FLAGGED (a computed
  over the row gaps ∨ `!complete` → the «best-effort» note),
  never silently summed or fabricated; an empty ledger renders
  the empty state; the «Vedi il report completo» deep link
  (`/reports?report=net-worth`) is outside the state chain —
  always visible.
- **New line-chart feature — sparse dots**: a series with at
  most 12 dates renders one dot per observation
  (`SPARSE_DOT_MAX`); a single point previously drew a
  zero-length invisible path (the acceptance's
  single-observation case). Dense series stay a pure line; null
  gaps never dot.

Tests: vitest 631 → **637** (41 files — overview spec 21 →
**26**, line-chart spec +1) · e2e 83 → **84** (clean volumes:
shape-based on both sources, the reconciliation string equality,
the 900×600 no-horizontal-scroll probe) · smoke **128** · cargo
workspace **283** · desktop **6** · commands **105** · schema
version **15** — unchanged (frontend-only) · version 0.1.0 ·
initial bundle **762.45 kB** (warn-only — the 4×2 new i18n keys;
the 1 MB error budget holds) · `line-chart.component.scss`
**4.50 kB** compiled (the dot rule — warn-only vs 4 kB, the
gallery/portfolio precedent) · `overview.component.scss` under
the 4 kB warn line. Synthetic data only per the acceptance.

**Post-#16 baseline**: cargo workspace 283 · desktop 6 · vitest
637 (41 files) · e2e 84 · smoke 128 · desktop commands 105 ·
schema version 15 · version 0.1.0 · initial bundle 762.45 kB
(warn-only).

**Wave 4 (EPIC Home #17) is COMPLETE** — #14 → #13 → #15 → #16,
all `ai:verified`. Next: **wave 5 — #29 → #35 → #32 → #33 → #34**.

### Wave 5 — #29 complete (2026-12-30); Vai alla categoria + Sposta are in

- **Issue #29 — category activity & safe move (ADR-050)**: the
  categories page's transaction count becomes a real button
  («Vai alla categoria») that deep-links `/transactions?category=<id>`
  — stable ids, never names (duplicate leaf names stay separate).
  The register seeds the category filter from `?category=` once (the
  `?new=1`/schedule-prefill family) and **matches the displayed
  count by default** (direct-only); an explicit `filter-subtree`
  checkbox (visible only while a category filter is active) opts
  into the descendants via the new `subtree=true` wire param —
  `OwnedTransactionQuery.category_subtree` expanded by a
  `WITH RECURSIVE` walk in persistence, mirrored on the Tauri
  command (same argument list +1, count stays 105). Selection
  change and «Azzera filtri» reset the opt-in.
- **Return preservation**: tree expansion and the group filter are
  persisted (`categories.expanded`/`categories.groupFilter`); the
  focus restoration is a one-shot `categories.activityTarget` read
  by the re-created component with a bounded retry chain (2 s).
  Tax filter and search stay ephemeral.
- **«Sposta»**: `CategoryMoveDialogComponent` reuses the edit
  dialog's parent picker but echoes the WHOLE `CategoryInput` (the
  #31 group-clearing trap) and excludes self + descendants
  (`collectDescendantIds`) — cycles are unselectable; the server's
  level recompute stays the authority. Move-to-root is the picker's
  «livello principale» entry. Transaction/budget references key on
  the category id, which the move never touches; the delete-in-use
  409 is untouched.
- **Acceptance matrix**: zero results (empty register for a
  0-count category), duplicate leaf names (id-keyed navigation),
  parent with direct transactions (exact-count match in e2e),
  moved subtree (the child follows under the new parent, e2e).

Tests: cargo workspace 283 → **285** (api subtree test +
persistence `register_category_subtree_expansion`) · desktop **6** ·
vitest 637 → **653** (41 files — transactions spec +5, categories
spec +11) · e2e 84 → **87** (3 new, clean volumes, shape-based) ·
smoke 128 → **129** · commands **105** · schema **15** (no
migration) · version 0.1.0 · initial bundle **763.35 kB** (warn-only
vs 600 kB; the 1 MB error budget holds). Synthetic data only.

**Post-#29 baseline**: cargo workspace 285 · desktop 6 · vitest 653
(41 files) · e2e 87 · smoke 129 · desktop commands 105 · schema
version 15 · version 0.1.0 · initial bundle 763.35 kB (warn-only).

**Wave 5 continues**: next **#35 — schedule import fidelity**
(#29 → #35 → #32 → #33 → #34).

### Wave 5 — #35 complete (2026-12-30); paired schedule identities land

- **Issue #35 — schedule import fidelity (ADR-051)**: the ETL's
  recurrence fallback grouped every dated `TRN` row with
  `frq IN (3,4,5)` by `(account, category, payee, frequency)` — one
  rule per family anchored on the last transaction. The real source
  carries an authoritative schedule link instead: `TRN.htrnSrc` is
  non-null on exactly 58 rows (29 scheduled + their 29 `frq = −1`
  copies), bidirectional 1:1, all resolvable. `upsert_recurrences`
  now **probes the source** (`table_has_column(src, "TRN",
  "htrnSrc")`): when the column exists, every scheduled row whose
  link resolves **becomes its own rule** (own `source_id` = own
  `htrn` + lineage offset, own date/amount/memo) — distinct
  obligations with matching grouping fields keep distinct identities
  (the acceptance scenario: family `(100, 172, 168, 3)` holds htrn
  12462 *mese di gennaio 2019* −5.99 and 14942 *carta maria* −6.99
  on the SAME day 2026-06-06). Unpaired rows (NULL or dangling link)
  fall to the family grouping exactly as before; a source without the
  column (the fixture) takes the pure fallback — byte-identical
  behaviour. Partition runs BEFORE grouping (disjoint ⇒ no
  `source_id` collision); both passes share
  `upsert_recurrence_rule`.
- **Audit documented (ADR-051)**: `szId` NULL on all 29 scheduled
  rows (no explicit schedule identifier beyond `htrnSrc`); `cFrqInst`
  non-null on exactly the scheduled rows (1.0×19 / 0.5×6 / 2.0×4) —
  an amount-split factor with no rule-vocabulary counterpart,
  **flagged for review, not modelled**; rule fields constant
  (`fDefPmt`/`cpmtsRemaining`/`fDebtPlan`/`fCCPmt`/`fDefBillAmt`/
  `fDefBillDate`) → no next dates, estimates, end conditions or
  exceptions exist in the source (`end_date` stays NULL);
  `PMT`/`AUTO`/`TAXLINE`/`PORT_REC`/`TRN_INVOICE`/`TRN_OL`/
  `TRN_SPLIT` honest-empty; 0 scheduled rows in `TRN_XFER`. ADR-014's
  "htrnSrc lands with migration 0002" corrected (58 not 59; it never
  landed — #35 consumes it at ETL time only, no column, no
  migration; schema stays **15**).
- **Re-import fidelity**: the reconcile's `rows/recurrences` check
  mirrors the policy (paired count + unpaired family count vs the
  source's own partition; the plain family formula without the
  column) — check name unchanged, the `checks.len() == 30` pins hold.
  The UPSERT conflict clause never touches
  `paused`/`end_date`/`materialized_until`; a moved/skipped due date
  drops only PENDING occurrences. Live-stack verified: the real
  source's 24 family rules → **29 per-row rules**, the old anchors a
  subset updated in place (no orphans), reconcile `ok:true`, source
  checksum unchanged.
- **Acceptance matrix**: two independent recurring items with
  matching grouping fields + same-day deposits + varying amounts +
  missing source rules (`paired_identities_and_the_family_fallback` —
  3 rules from the mutated fixture, distinct identities asserted via
  `assert_ne!` on amounts); recorded/skipped/manually-adjusted
  occurrences preserved across a repeat import (same test: record →
  skip → move-due-date → re-ETL → all survive, the original date not
  resurrected); the column without pairs degrades to the family
  anchors (`pairing_column_without_pairs_falls_back`); the golden
  export (has the column, all NULL links) exercises the has_link path
  through `lineages_coexist_and_reconcile_their_own_namespace`.

Tests: cargo workspace 285 → **287** (ETL tests 14 → 16) · desktop
**6** (re-verified) · smoke **129/129** (re-run on the rebuilt
backend; the live-stack rule count probed: 29 paired + 4
fixture-lineage) · vitest 653 · e2e 87 · commands **105** · schema
**15** (no migration) · version 0.1.0 — all unchanged (backend-only
issue; the schedule page's pins are shape-only, REST and Tauri share
the same transport-neutral `run_etl`). Synthetic data only (fixture
+ copy-and-ALTER mutations); the source stays read-only.

**Post-#35 baseline**: cargo workspace 287 (plain AND JRE-augmented)
· desktop 6 · vitest 653 (41 files) · e2e 87 · smoke 129 · commands
105 · schema 15 · version 0.1.0 · initial bundle 763.35 kB
(warn-only).

**Wave 5 continues**: next **#32 — agenda** (#29 → #35 → #32 →
#33 → #34).

### Wave 5 — #32 complete (2026-12-30); the schedule agenda lands

- **Issue #32 — agenda (ADR-052)**: `/schedule` gains a
  chronological agenda of payments and deposits replacing the flat
  occurrences table (every testid preserved; group headings are
  interleaved `<tr class="agenda-group">` rows). The grouping is a
  **pure module** (`core/agenda.ts`, `buildAgenda`): five groups —
  overdue (unbounded, always visible), today, upcoming, recorded and
  skipped — inheriting #15's rules verbatim (status pending ∧ ¬paused,
  dedup `(recurrence_id, due_date)`, the LOCAL-date `localTodayIso()`
  boundary), with month arithmetic clamping last-day bounds (2026-01-31
  +1m → 2026-02-28; the 2028 leap year pinned). The horizon select
  (`persistedSignal('schedule.agendaHorizon', '1m', { validate:
  isHorizonKey })`) bounds only the forward groups — overdue survives
  every horizon; «Tutto» lifts the horizon entirely.
- **Deep links**: `?horizon=` seeds the select and **wins over storage**
  (an unknown key falls back to '1m', never to persisted state); the
  #13 quick action `scheduled-payments` now navigates with
  `queryParams: { horizon: '1m' }` (the direct-access acceptance
  clause). The context panel (`agenda-context`) shows the selected
  occurrence's **current account balance** (read from the already-loaded
  accounts — no new request), the **forecast** via the shared projection
  card, the payee's categories page (`?payee=` seed on the categories
  component + bounded scroll retry) and, when recorded, the register
  window `{account, from: due, to: due}` (record_occurrence dates the
  transaction at the due date, so the link always finds it).
- **Direction & identity**: incoming/outgoing ride the signed amount
  (`isIncoming = amount >= 0`) — arrow icon + Incasso/Pagamento text,
  never colour alone; due date, payee, account, signed amount, currency
  and status all render per row; distinct occurrences on the same day
  survive (the dedup key is per-rule).
- **Acceptance matrix**: month-end boundaries + old arrears + paused
  rules + balance-after-switching-accounts (`agenda.spec.ts` — the
  pure module tests the clamping and the group split directly; the
  schedule spec drives the UI); #15's pending/status rules reused by
  construction; Web verified (e2e 89/89 on the real source), installed
  Windows Tauri by construction (frontend-only, zero command/count
  change — the 105-command lockstep untouched); IT/EN (17×2 keys) and
  both themes (existing tokens).

Tests: vitest 653 → **673** (42 files — new `agenda.spec.ts` + schedule
spec additions) · e2e 87 → **89** (the two new Schedule tests passed
first try; a duplicate-run race artifacted 2 failures, the clean re-run
is 89/89) · smoke **129/129** (occurrences probes shape-only,
unchanged) · cargo workspace **287** / desktop **6** / commands
**105** / schema **15** — all unchanged (no Rust, no migration) ·
version 0.1.0 · initial bundle **764.92 kB** (warn-only vs 600 kB —
the 17×2 new i18n keys; the 1 MB error budget holds) ·
`schedule.component.scss` **4.46 kB** compiled (warn-only vs 4 kB —
the line-chart 4.50 / gallery 4.77 precedent accepts). Synthetic data
only; the source stays read-only.

**Post-#32 baseline**: cargo workspace 287 · desktop 6 · vitest 673
(42 files) · e2e 89 · smoke 129 · commands 105 · schema 15 · version
0.1.0 · initial bundle 764.92 kB (warn-only).

**Wave 5 continues**: next **#33 — calendar** (#29 → #35 → #32 →
#33 → #34).

### Wave 5 — #33 complete (2026-12-30); the schedule calendar lands

- **Issue #33 — calendar (ADR-053)**: `/schedule` gains a persisted
  List/Calendar switch (`persistedSignal('schedule.viewMode', 'list',
  { validate: isViewMode })` — the ADR-017 family) over the SAME
  occurrence ids, the SAME shared `accountFilter` signal and the SAME
  record/skip/restore actions as the list and Home #15 (testids
  reused — safe because only one view renders at a time). The grid is
  a **pure module** (`core/calendar.ts`): Monday-first for Italian
  (`CAL_LOCALES = { it: 'it-IT', en: 'en-US' }` — en-US Sunday-first
  is deliberate, en-GB would kill the acceptance's contrast), leap
  February / year boundaries pinned, `rovingIso` single tab stop,
  `adjacentIso` arrow navigation, `dayOverflow` (3 chips + «+N
  altri»). The calendar covers the WHOLE materialised grid (no
  horizon bound — the acceptance's clause): one `load()` fetch, month
  navigation is client-side arithmetic.
- **Day panel**: inline (never a dialog — computeds live-update
  through the shared `load()`), «Operazioni programmate per {date}»
  with every distinct entry even for the same payee (groupByDay id
  tie-break), estimated marker pending-derived («Prevista» — #34
  owns the explicit overrides), per-status actions, «Nuovo pagamento
  o incasso» prefilled with the chosen date on empty days too.
  Recorded entries edit through the register's OWN
  `TransactionDialogComponent` (new optional `prefillDate`, ignored
  when editing) reached via the proven ledger window
  `{account, from: due, to: due, limit: 50}`; snackbars reuse
  `transactions.dialog.created/updated`. The `load()` forkJoin grew
  5 → 7 (+classifications, +classificationItems — the reused dialog
  needs the full vocabulary; empty is a valid honest vocabulary).
- **Acceptance matrix**: leap February + year boundaries + crowded
  days + keyboard navigation + single tab stop (`calendar.spec.ts`
  20 tests + the schedule spec's 12); 900×600 (the e2e viewport test
  — headers readable, grid ≥ 300 px, day panel opens); same ids/
  filter/actions as the list and #15 (the reused testids and the one
  shared filter signal); full visible range (no horizon bound);
  refresh of list/calendar/forecast/reminders after changes (the
  shared `load()` — #15's card re-fetches on navigation); month/
  focus/filters restored on close (`closeDay()` refocuses the cell;
  the anchor/filter are never mutated by selection). Web verified
  (e2e 91/91 on the real source), installed Windows Tauri by
  construction (frontend-only, 105 commands untouched); IT/EN (26×2
  keys) and both themes (existing tokens).

Tests: vitest 673 → **707** (43 files — new `calendar.spec.ts` 20,
schedule spec +12, transaction-dialog spec +2) · e2e 89 → **91**
(the two new Schedule tests passed first try) · smoke **129/129**
(unchanged — no endpoint moved) · cargo workspace **287** / desktop
**6** / commands **105** / schema **15** — all unchanged (no Rust, no
migration) · version 0.1.0 · initial bundle **765.93 kB** (warn-only
vs 600 kB — the 26×2 new i18n keys; the 1 MB error budget holds) ·
`schedule.component.scss` **7.43 kB** compiled (warn-only vs 4 kB,
under the 8 kB error line — the portfolio/reports precedent accepts).
Synthetic data only; the source stays read-only.

**Post-#33 baseline**: cargo workspace 287 · desktop 6 · vitest 707
(43 files) · e2e 91 · smoke 129 · commands 105 · schema 15 · version
0.1.0 · initial bundle 765.93 kB (warn-only) ·
`schedule.component.scss` 7.43 kB (warn-only).

- **Issue #34 — one-off items, occurrence review, estimated amounts
  (ADR-054)**: the schedule gains a **`once` frequency** (migration
  `0016_one_off_overrides`, schema 16: the recurrences rebuild adds
  `'once'` to the frequency CHECK — all 13 columns copied verbatim —
  and `recurrence_occurrences` gains the review override columns
  `account_id`/`category_id`/`payee_id`/`amount_minor`/`memo`/
  `estimated`, NOT NULL DEFAULT 1/`estimated` CHECK (0,1)).
  `RecurrenceFrequency::Once` has `months() = 0`; the materialiser's
  once-branch is a one-row NOT EXISTS guard (horizon-only — the
  −60 d lookback never resurrects a past one-off). A **review
  override** is a per-occurrence COALESCE: `OCCURRENCES_SELECT`
  resolves every reviewable column over the rule's (VAT has no
  override — documented); `occurrences()`' account filter COALESCEs
  the same way; the cash-flow projection COALESCEs the amount but
  stays **pending-only** (a recorded occurrence leaves the projection
  for the ledger).
- **Two-tier drop policy** (the acceptance's «keep other occurrences
  unchanged»): editing a rule recomputes `anchor_changed` from the
  old start date/frequency — an anchor change drops ALL pendings,
  any other edit drops only the untouched estimated rows. A
  confirmed (reviewed) occurrence survives a memo-only edit and is
  pinned end-to-end by the e2e.
- **Review before posting**: «Revisiona» on every pending row (both
  agenda and calendar day panel) opens `OccurrenceReviewDialog` —
  pre-filled with the RESOLVED values, the «Prevista» estimate hint
  while `estimated`, a scope hint separating «only this occurrence»
  from the rule, and a save that PATCHes the whole review body with
  `confirmed: true` (→ `estimated = 0`, «confermata»). Validation
  runs before any write; a Recorded occurrence 409s; cancel writes
  nothing. The estimated marker now reads the column (SUPERSEDING
  #33's pending-derived «Prevista»).
- **Record exactly once**: `record_occurrence` is an Immediate-
  transaction idempotent (a Recorded occurrence returns the SAME
  linked transaction) plus a frontend `recordingIds` guard — the
  record button disables while its POST is in flight, so a double
  click yields one transaction (pinned in vitest AND in the e2e,
  which replays two raw POSTs and asserts the same id). The register
  verification deep link is unchanged (#32's ledger window).
- **Acceptance matrix**: standalone items without repeats (once mode
  drops any leftover end date; the rule shows the bare date as its
  period); separate «only this occurrence» vs rule editing (review
  dialog vs rule dialog); review/adjust date, amount, account, payee,
  category and memo with an explicit estimated marker and confirm-
  before-recording; cancel leaves the ledger unchanged; overrides
  persist across regeneration and restart (the occurrence columns +
  COALESCE reads; the two-tier drop); skip/restore one item without
  touching the series (the existing actions); estimated vs actual
  amounts, a date change across months, one-off deposits and
  repeated submissions (the new vitest/e2e tests); forecasts,
  calendar and #15 reflect the changes (the shared `load()`/
  occurrences query and the projection COALESCE). Web verified (e2e
  on the real source), installed Windows Tauri by construction
  (commands stay **105** — `OccurrenceInput` grows in place, the
  services are pass-through; no new IPC), IT/EN (17×2 keys) and both
  themes (existing tokens).

Tests: vitest 707 → **721** (44 files — new
`occurrence-review-dialog.component.spec.ts` 7, schedule spec +7
(three page tests + the recurrence dialog's four once-mode tests
inside its inline describe)) · e2e 91 → **92** (the one-off review /
record-exactly-once test) · smoke 129 → **130** (the 0016 migration
probe) · cargo workspace 287 → **289** (plain AND JRE-augmented —
`owned_one_off_and_review_flow` in the api suite,
`one_off_rebuild_preserves_rows_and_pins_the_check` in persistence) ·
desktop **6** (re-verified — `setup.rs`'s two bootstrap schema pins
moved 15 → 16) · commands **105** unchanged · schema **16** (the SIX
probe sites, including `seed_data_round_trips_through_info`'s
`count("schema_migrations")` row pin the old "five sites" note
missed) · version 0.1.0 · initial bundle **767.66 kB** (warn-only vs
600 kB — the 17×2 new i18n keys; the 1 MB error budget holds) ·
`schedule.component.scss` **7.43 kB** unchanged (the review dialog's
styles are inline). Synthetic data only; the source stays read-only.

**Post-#34 baseline**: cargo workspace 289 (plain AND JRE) · desktop
6 · vitest 721 (44 files) · e2e 92 · smoke 130 · commands 105 ·
schema 16 · version 0.1.0 · initial bundle 767.66 kB (warn-only) ·
`schedule.component.scss` 7.43 kB (warn-only).

**Wave 5 CHIUSA — the issues #11–#40 batch is COMPLETE** (#29 →
#35 → #32 → #33 → #34; waves 0–4 closed earlier). Every issue of the
batch is `ai:verified` (issues stay open as registry — the no-auto-
close protocol); the remaining open items are the deferred registries
(REC-001 reconciliation sessions, XIRR/TWR + benchmark, the #34-era
VAT override gap) documented in ADR-054 and the earlier ADRs.
