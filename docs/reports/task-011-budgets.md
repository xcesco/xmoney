# Task 011 — Budgets («Piano di spesa») — final report

**Scope.** The budget over `BGT`/`BGT_ITM` (sparse in the source: one
budget row without name or period, five plan lines) becomes a first-class
owned feature (migration `0007_budgets_write`, ADR-022): the owned
write path for budgets and plan lines, the plan-vs-actual variance
endpoint, the seed-once ETL policy, and the `/budget` page (budget
selector, plan-vs-actual table with totals and period note,
create/edit dialogs for the budget and its lines). Coverage row
BUD-001 reaches L3. Plan **versioning** (Money's multi-version model)
stays out of scope — one budget, one plan.

Related: [xmoney-schema.md §11](../database/xmoney-schema.md),
[ADR-022](../architecture/decisions.md),
[functional-coverage.md](../functional-coverage.md),
[ROADMAP](../ROADMAP.md).

## 1. Activities performed

1. **Migration `0007_budgets_write`** (schema version 7): rebuilds
   `budgets` and `budget_items` with the standard create-copy-drop-
   rename pattern (`foreign_keys` toggled around each migration by
   `migrate()`): `source_id` becomes nullable on both tables (its
   `UNIQUE` constraint is re-declared in the DDL — SQLite admits
   multiple NULLs, so user-created budgets need no sentinel), and
   both amount columns gain `CHECK (… >= 0)`. Amounts stay INTEGER
   minor units (×10000, the `transactions.amount_minor` convention);
   the read models convert through `Amount`. `idx_budget_items_budget`
   is recreated verbatim.
2. **Domain & persistence** (`xmoney-core::owned`,
   `xmoney-persistence::owned`): the write-input validators (`BudgetInput`
   — ISO dates, `end >= start` when both present → 400;
   `BudgetItemInput` — non-negative amounts → 400), the guard split
   (own-table id missing → **404** via `require_budget`; dangling
   input source handles → **400** via `require_ref`, the ADR-016/019
   convention) and `budget_variance`:
   - `months_spanned(start, end)` is **inclusive**
     (`((y2·12+m2) − (y1·12+m1)).max(0) + 1`); a half-defined or
     dateless period leaves `months` `None` and every figure `null`
     — the plan stands alone, there is no window to compare against.
   - `planned = monthly × months + occasional`; `actual` is **one
     grouped query** over the register (`SUM(amount_minor)`, NULL
     dates excluded, both legs of a transfer pair excluded,
     categorised transactions only) — **no category roll-up**: a
     child's spend belongs to the child, never a recursive walk.
   - `variance = actual + planned` (Money's sign convention:
     **positive = within budget**); the totals row sums the lines.
3. **ETL** (`xmoney-persistence::etl`): `upsert_budgets` is
   **seed-once** (`ON CONFLICT(source_id) DO NOTHING`) — the single
   source `BGT` row keeps its identity across runs even as the
   volume accumulates; control-char names (`'\x01\x02\x03'`) →
   `NULL`. `upsert_budget_items` is a **wholesale re-sync**
   (`DO UPDATE SET budget_id/category_id/monthly_minor/
   occasional_minor`) — lines mirror the source on every run. The
   reconcile is untouched (budgets sit outside the balance/annual
   checks).
4. **API** (`xmoney-api`): 8 endpoints under tag `owned` —
   `GET/POST /owned/budgets`, `PATCH/DELETE /owned/budgets/{id}`
   (204), `GET /owned/budgets/{id}/variance`,
   `POST /owned/budget-items`, `PATCH/DELETE /owned/budget-items/
   {id}`. OpenAPI schemas/paths extended; the integration test
   `owned_budget_flow` pins the migration list (7), the budget and
   line shapes and the exact fixture variance (Alimentari 2026:
   planned 3600 / actual −60.25 / variance 3539.75; the
   uncategorised line plan-only with null actual/variance).
5. **Frontend**:
   - `core/models.ts` mirrors the Rust read models; `api.service.ts`
     gains the 8 methods; `i18n.ts` the full `budget.*` block
     (it/en). The lazy `/budget` route replaces the Task 005
     placeholder (the sidebar item existed since Task 008;
     `PlaceholderSection`'s `'budget'` member and its keys kept —
     the accounts/transactions precedent).
   - The **budget page**: budget selector over `GET /owned/budgets`,
     the period chip (only when both dates exist) with the
     "no defined period" note, the plan-vs-actual table per line
     (category name or «Senza categoria», monthly/occasional plan,
     months, actual, variance through `xm-amount` with null
     currency) plus the totals row, and the comparison note
     («Confronto con il registro su {months} mesi di periodo»).
   - The **budget dialog** (name/start/end, cross-field `end >=
     start` validation) and the **plan-line dialog** (category
     selector from `GET /owned/categories`, monthly/occasional
     amounts) — both through `HttpTestingController`-friendly
     reactive forms; deletes confirm through the D11
     `ConfirmService`.
6. **Tests & probes**: cargo **98** (api 27 incl.
   `owned_budget_flow`; the persistence unit tests gain
   `budgets_rebuild_preserves_rows_and_pins_the_check` — the
   create-copy-drop-rename keeps every row and the ≥ 0 CHECKs bite),
   vitest **202** (18 files; the budget spec adds 15: seeded rendering,
   plan-vs-actual figures, add/edit/delete lines, dialog
   validation — the end-date cross-field error, the monthly
   rejection), e2e **41** (2 new Budgets tests — the seeded budget
   renders nameless/dateless with plan lines and totals; the
   create → select → add-line → delete flow with the period note —
   plus the Task 003 snapshot moved to schema version 7 with the
   `0007_budgets_write` migration name), smoke **57** (+ the budgets
   endpoint, schema version 7, the migration name, the plan/variance
   data probes).

## 2. Decisions

See **ADR-022** (seed-once budget row vs wholesale line re-sync, the
variance semantics, the no-roll-up rule, the guard split). Plan
versioning deliberately deferred: the source has one budget, and
XMoney's one-budget-one-plan keeps the editor honest.

## 3. Pitfalls found on the way

- **The mat-error projection mystery**: Material 21 projects
  `<ng-content select="mat-error">` only in the `@case ('error')`
  branch of `_getSubscriptMessageType()`, which requires
  `_control.errorState` — and that comes from `_ErrorStateTracker` +
  `ErrorStateMatcher` (`invalid && (touched || submitted)`). A
  validator-less control can *never* reach `errorState`, so the
  budget dialog's `end` form-field never showed its error while the
  item dialog's identical shape did: **Angular 21 converts the
  native `min="0"` attribute into a `min` validator** (proved by
  `errors: {min: {min: 0, actual: -5}}`). The fix is the real
  cross-field `ValidatorFn` (`endNotBeforeStart`) plus
  `updateValueAndValidity({emitEvent: false})` + `markAsTouched()`
  in `save()` — the control's own validator only reruns on *its*
  edits, so a later `start` edit would leave a stale `end`.
- **`xm-amount` pads its interpolation with whitespace**:
  `textContent === '—'` fails; `.trim()` first.
- **The dialog POST/PATCH scheduling trap** (the D11 family): the
  save click only *schedules* the API call (afterClosed →
  subscribe) — the `http.expectOne(...).flush(...)` must be wrapped
  in `await vi.waitFor`, the test `async`.
- **smoke.sh probe quoting**: numeric values break the
  string-value grep idiom — the pattern must end at the colon
  (`\"monthly\":"'"` → sh sees `"monthly":`); a stray extra `"`
  opens an unterminated quote that swallows following lines
  ("DATA: unbound variable").
- **The e2e period-note ordering**: `budget-period-note` renders
  only inside the rows-exist branch — the «mesi» assertion belongs
  *after* adding a plan line, not after selecting an empty budget.

## 4. Verification

| Suite | Result |
|---|---|
| `cargo test --workspace` | **98 passed, 0 failed** |
| `ng test` (vitest) | **202 passed** |
| `scripts/smoke.sh` | **57 passed, 0 failed** (incl. the source checksum `ec0e54ce…` unchanged) |
| e2e (Playwright) | **41 passed, 0 failed** |