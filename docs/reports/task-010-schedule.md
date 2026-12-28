# Task 010 — Scheduled & recurring transactions («Scadenzario») — final report

**Scope.** The recurrence model the source never had (`PMT`/`AUTO`
empty, Money's rule fields off): rules, due dates and recorded
transactions as three tiers (migration `0006_recurrences`, ADR-021),
a lazily materialised occurrence grid with a per-rule cursor, the
ETL backfill of the 24 TRN families, 10 `/owned` endpoints and the
`/schedule` page (rules grid, record/skip/move, pause/resume,
cash-flow projection) — plus the register's «Rendi ricorrente» deep
link. Coverage rows BIL-001/BIL-002 reach L3 and TRX-002's
"recurring actions" gap closes.

Related: [xmoney-schema.md §10](../database/xmoney-schema.md),
[ADR-021](../architecture/decisions.md),
[functional-coverage.md](../functional-coverage.md),
[ROADMAP](../ROADMAP.md).

## 1. Activities performed

1. **Migration `0006_recurrences`** (schema version 6): rebuilds
   `transactions` to relax `source_id` to nullable (the first
   user-created transactions come from recording) — the standard
   create-copy-drop-rename pattern, `foreign_keys` toggled around
   it, the four 0001 indexes recreated verbatim and `status` (0003)
   carried through the copy; adds `recurrences` (frequency
   `monthly`/`quarterly`/`yearly`, `start_date`/`end_date`,
   `paused`, the `materialized_until` grid cursor) and
   `recurrence_occurrences` (`UNIQUE(recurrence_id, due_date)`,
   `pending`/`recorded`/`skipped`, `transaction_id` when recorded).
   Occurrences store **no amount/memo**: the read model joins the
   rule, so a rule edit propagates to pending occurrences and
   recording one occurrence touches only its row.
2. **Domain & persistence** (`xmoney-core::owned`,
   `xmoney-persistence::owned`): `RecurrenceFrequency` /
   `OccurrenceStatus` enums, the read models (`OwnedRecurrence`,
   `OwnedOccurrence`, `CashFlowProjection`), the write path
   (create/update/pause/resume/delete, record/skip/move/restore)
   and `materialize_occurrences()` — the −60 d / +365 d window
   (`MATERIALIZE_LOOKBACK`/`HORIZON`), the cursor-based
   `INSERT OR IGNORE` grid walk and `MAX_GRID_STEPS` (2000). The
   projection: opening balance (transactions strictly before `from`,
   NULL dates excluded) + pending occurrences in the range, every
   other in-window transaction folded into one aggregate row (no
   double counting — BIL-002).
3. **ETL** (`xmoney-persistence::etl`): the backfill groups
   `TRN` rows with `frq IN (3,4,5) AND dt IS NOT NULL` by
   (account, category, payee, frequency) in Rust — the family's
   **last** transaction (max `(dt, htrn)`) is the best-effort
   anchor (its date seeds the grid, its `htrn` the rule's
   `source_id`); `frq` 3/4/5 → monthly/quarterly/yearly. Re-run
   policy: source fields re-sync, `paused`/`end_date`/
   `materialized_until` untouched, a changed anchor drops the
   rule's *pending* occurrences and resets the cursor
   (recorded/skipped survive). The reconcile learned about
   user-created transactions: `rows/transactions` counts
   `WHERE source_id IS NOT NULL`, the balance join carries the same
   filter, and the annual aggregation gained the
   `ANNUAL_AGGREGATES_SQL_MIGRATED` variant (the shared SQL is now
   head/tail `concat!` macros — `concat!` takes literals only; the
   ADR-020 one-definition invariant survives).
4. **API** (`xmoney-api`): 10 endpoints under tag `owned` —
   `GET/POST /owned/recurrences`, `PATCH …/{id}`,
   `POST …/{id}/pause|resume`, `DELETE …/{id}` (204),
   `GET /owned/occurrences`, `PATCH /owned/occurrences/{id}`,
   `POST /owned/occurrences/{id}/record` (201, twice → 409
   `in_use`), `GET /owned/projection`. OpenAPI schemas/paths
   extended; the integration test `owned_recurrence_flow` covers
   the whole flow (backfill → occurrences → record/skip/move →
   pause/resume → user rule → projection errors).
5. **Frontend**:
   - `core/models.ts` mirrors the Rust read models; `api.service.ts`
     gains the 10 methods; `i18n.ts` the full `schedule.*` block
     (it/en) + `transactions.action.recurring`.
   - The lazy `/schedule` page (the sidebar item existed since
     Task 005; `PlaceholderSection`'s `'schedule'` member and its
     keys kept — the accounts/transactions precedent): rules table
     (frequency badges, amounts, period, pause/resume/edit/delete
     through the D11 confirm), occurrences table (due date +
     overdue badge, record/skip/restore, account filter, the
     persisted `schedule.showRecorded` toggle — ADR-017 pattern)
     and the projection card (account/from/to + opening/closing +
     item rows).
   - The **recurrence dialog** (create/edit, prefill hint for the
     deep link) and the register's row-menu deep link
     «Rendi ricorrente» (the row's fields travel as query params —
     no per-id GET exists; the schedule page prefills the dialog
     after its load).
6. **Tests & probes**: cargo **96** (api 26 incl.
   `owned_recurrence_flow`; the reconcile/annual changes covered by
   the etl tests), vitest **187** (the schedule spec adds 14:
   rendering, persisted toggle, record/skip/restore, pause,
   account filter, projection, deep link, empty states, dialog
   save/edit/validation), e2e **39** (4 new Schedule tests; the
   Task 003/004 snapshot + ETL assertions moved to version 6 /
   11 families), smoke **51** (+2 endpoints, schema version 6,
   the `0006_recurrences` migration name, the Schedule integrity
   section: frequencies, provenance, anchor, occurrence names,
   projection figures).

## 2. Decisions

See **ADR-021** (rule vs occurrence vs transaction, cursor
materialisation, TRN-family backfill, the reconcile's
provenance-aware queries, the projection's no-double-counting
folding).

## 3. Pitfalls found on the way

- **The 0006 rebuild dropped `status`**: the copy listed 12 columns
  — 6 persistence tests + 3 api tests failed with "table
  transactions has no column named status". The rebuild must carry
  every column of the rebuilt table, not just the 0001 ones.
- **The reconcile counted user-created transactions**: recording an
  occurrence in one e2e run made the *next* run's `report.ok` false
  (`rows/transactions` 12988 vs 12989, plus balance/annual drift) —
  the volume accumulates, so every reconcile query had to become
  provenance-aware (`source_id IS NOT NULL` everywhere, including
  the shared annual SQL's `_MIGRATED` variant).
- **`concat!` takes literals only**: the shared annual SQL's
  head/tail split had to be macros, not consts ("expected a
  literal").
- **The e2e `.first()` was not a pending row**: the volume keeps
  every run's rows — after one run the first occurrence is
  `recorded` (hidden) and the second `skipped`, so the record test
  filters for the record button instead (`filter({ has: … })`, the
  accounts-page lesson again).
- **`?account=` (empty string) 400s**: `Option<i64>` query
  deserialisation — the same trap as the other filter endpoints;
  the test passes a real id.

## 4. Verification

| Suite | Result |
|---|---|
| `cargo test --workspace` | **96 passed, 0 failed** (the pre-existing unused_mut warning untouched) |
| `ng test` (vitest) | **187 passed** (17 files) |
| `scripts/smoke.sh` | **51 passed, 0 failed** (incl. the source checksum `ec0e54ce…` unchanged) |
| e2e (Playwright) | **39 passed, 0 failed** |