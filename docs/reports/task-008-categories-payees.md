# Task 008 — Categories & Payees — final report

**Scope.** The category hierarchy, the payee directory and the SIC →
category mapping as first-class owned data: migration `0005` rebuilds
`categories`/`payees` (nullable `source_id` — the "created inside
XMoney" marker, same convention as `accounts`, ADR-016), adds
`payees.hidden` (`PAY.fHidden`) and the new `sic_codes` table (127
rows, every `hcat` resolvable in `CAT`); the owned API grows the
category/payee write path and the SIC read endpoint; the `/categories`
page renders the lazy tree, the payee directory with the persisted
show-hidden toggle and the read-only SIC table. Coverage matrix row
TRX-003 moves from L3 (dropdowns only) to **L3 (full stack)**; the
source-data table gains the `SIC` row.

Related: [xmoney-schema.md §8](../database/xmoney-schema.md),
[ADR-019](../architecture/decisions.md),
[functional-coverage.md](../functional-coverage.md),
[ROADMAP](../ROADMAP.md).

## 1. Activities performed

1. **Migration `0005_categories_payees.sql`** — rebuilds
   `categories` and `payees` with the 0002 pattern (create-copy-drop-
   rename; `migrate()` toggles `foreign_keys` around it, so the
   rebuild's implicit deletes succeed on a populated volume;
   `transactions.category_id`, `transaction_splits.category_id` and
   `budget_items.category_id` re-resolve by name) and creates
   `sic_codes` (`sic` PK, `category_id` FK NOT NULL, index on
   `category_id`). `schema_version` is 5.
2. **Domain + persistence** (`xmoney-core::owned`,
   `xmoney-persistence::owned`): `OwnedCategory`/`OwnedPayee`/
   `SicMapping` read models (with computed `transaction_count` —
   transactions **and** splits for categories), `CategoryInput`/
   `PayeeInput`, and the `OwnedAccess` write methods:
   `owned_categories`/`owned_payees`/`sic_mappings`,
   `create/update/delete_category`, `create/update/delete_payee`.
   `Error::Conflict` (code `in_use` → HTTP **409**) is the new
   delete-in-use verdict; the conflict message names the references
   ("2 transaction(s), 1 child category, 3 SIC mapping(s)").
3. **Level recompute + cycle guard** — every create/parent-move
   recomputes `categories.level` through a recursive CTE (roots
   `COALESCE(level, 0)`, descendants one deeper), so the stored level
   always matches the real chain; a parent inside the edited
   category's subtree is rejected (`400`, the walk is depth-bounded).
4. **Delete-in-use policy** — a category is deletable only when
   nothing references it (transactions, splits, budget items,
   children, SIC mappings); children are **not** cascaded (the user
   detaches first). A payee only when no transaction references it.
5. **ETL** (`xmoney-persistence::etl`): payees upsert with
   `hidden = MAX(hidden, excluded.hidden)` (monotonic, ADR-016
   family); `sic_codes` re-syncs wholesale (source-owned mapping);
   user-created rows (`source_id IS NULL`) untouched. The reconcile
   row-count checks now count `accounts`/`categories`/`payees` with
   `WHERE source_id IS NOT NULL` — e2e-created rows never break the
   verdict. `MIGRATION_ORDER` grows to ten families.
6. **Fixture** (`scripts/make_test_db.py`, regenerated
   `tests/fixtures/money_test.sqlite`): `PAY` gained `fHidden`
   (100 visible / 101 hidden) and a `SIC` table (5411→10, 5812→11,
   6012→12) — the generated-fixture rule (edit the script, not the
   sqlite); every row-count assertion moved with it.
7. **API** (`xmoney-api`): `GET/POST /owned/categories`,
   `PATCH/DELETE /owned/categories/{id}`, `GET/POST /owned/payees`,
   `PATCH/DELETE /owned/payees/{id}`, `GET /owned/sic-mappings`;
   OpenAPI paths + `__path_*` imports; `in_use` → 409 in the error
   mapper.
8. **Frontend** — the `/categories` lazy-route page (nav item added,
   `app.spec.ts` nav count 10→11):
   - **Category tree**: expand/collapse per row (chevron toggle,
     `aria-expanded`, tooltip), expand-all/collapse-all, depth
     indent, 24 px `entity:category` chip, tax badge, provenance
     badge («Creato in XMoney» when `source_id IS NULL`), child-count
     badge, computed transaction count; **name search switches the
     table to a flat filtered list** (expand buttons hide while
     searching); empty states for both cases.
   - **Payee directory**: hidden badge, provenance badge, count,
     edit/delete; the **show-hidden toggle is a persisted preference**
     (`persistedSignal<boolean>('categories.showHiddenPayees',
     false)`, ADR-017 — localStorage JSON, validator-free).
   - **SIC section**: read-only table (code → category name) with a
     count badge; scroll wrapper with sticky header.
   - **Dialogs**: category (name required, parent select that never
     offers the edited category or its subtree, tax checkbox) and
     payee (name required, hidden checkbox); deletes confirm through
     the D11 `ConfirmService` and render the **409 `in_use` conflict
     as a named snackbar** (it/en).
   - i18n: ~60 `categories.*` keys in both languages; typed
     `TranslationKey` routing (no concatenation traps).
9. **Docs** — ADR-019, schema doc §4/§8/§10 (Verification), coverage matrix (TRX-003
   + the `SIC` source row), ROADMAP, CLAUDE.md pitfalls, this report.

## 2. Design decisions

- **Nullable `source_id` is the provenance marker** (ADR-019): the
  ETL never touches `NULL`-handle rows, the UI badges them, and the
  reconcile counts filter them out. Same convention as `accounts` —
  one pattern, three tables.
- **`level` is derived, not source data**: Money's `nLevel` seeds the
  ETL but every write recomputes it, so a user-created subtree is
  consistent even though inserts seed `NULL`.
- **No cascade on category delete**: a cascade would silently re-home
  a whole branch; the 409 names the references instead, and the UI
  tells the user what to detach.
- **Monotonic `hidden`**: a source row that hides a payee the user
  revealed stays hidden until the user hides it again — never the
  reverse (the ADR-016 `closed` policy applied to `PAY.fHidden`).
- **Search-as-flat-list**: the tree stays the default; typing a
  filter renders the matching rows flat (depth ignored) rather than
  auto-expanding paths — cheaper and predictable with 346 rows.
- **The SIC table is read-only**: the mapping is source-owned;
  editing it would be editing fiction until a task needs it.

## 3. Tests executed and results

| Suite | Command | Result |
|---|---|---|
| Rust workspace | `cargo test --workspace --no-fail-fast` (Docker) | **87 passed** — incl. `category_write_path`, `payee_write_path_and_sic`, `migrates_payee_hidden_and_sic_mappings`, `owned_category_payee_endpoints` (400/404/409 mappings, cycle guard, level recompute, delete-in-use) |
| Angular unit | `npx ng test` (Docker) | **165 passed / 15 files** — incl. 20 categories-spec tests (tree build/flatten/expand pure functions, toggle, search, persisted show-hidden across re-creation, 409 snackbar, dialog specs) |
| Playwright e2e | `docker compose --profile e2e run --rm xmoney-e2e` | **33 passed** — 4 new Categories tests (tree/expand/search/SIC, create dialogs, hidden-payee persistence across reload, delete-in-use 409) + the updated sidebar count (10) and ETL snapshot (schema 5, ten families) |
| Smoke | `scripts/smoke.sh` | **41 passed, 0 failed** — schema version 5, `0005` migration recorded, the four new endpoint probes |
| Source checksum | smoke before/after | `ec0e54ce…4ee167c9` unchanged |

## 4. Acceptance verification

- CAT-001 hierarchy: the tree renders 346 owned categories with
  correct depth (the e2e expands `SPESA → Alimentazione →
  Alimentari`); levels recompute on every write (unit-pinned).
- CAT-002 payee management: create/edit/delete with the hidden flag;
  the persisted toggle survives a reload (e2e-pinned, localStorage
  `'true'`/`'false'`).
- CAT-003 SIC mapping: 127 mappings served with resolved category
  names (smoke asserts the endpoint shape, the e2e asserts code
  4011 → «Viaggi» is present); read-only.
- ETL idempotency: re-runs converge; `hidden` monotonic; reconcile
  `ok: true` on the live volume **with** e2e-created rows present
  (the provenance filter — verified by the failing-then-passing
  e2e run).
- The register's category/payee dropdowns (Task 007) keep working —
  they consume the same endpoints, now with provenance fields.

## 5. Residual issues & known quirks

- The e2e volume accumulates every run's rows: the categories tests
  use unique names + `.last()`, and the reconcile filter is what
  keeps the ETL verdict honest.
- `transaction_count` counts transactions **and** splits (a split
  references the category); budget items are *not* counted (they
  belong to the budget task 011).
- Category delete does not offer "move children to parent" — a
  follow-up if users ask for it (the 409 names the children).
- The SIC table has no search/filter (127 rows fit the scroll
  wrapper); a filter belongs to a later task if needed.

## 6. How to verify

```sh
# Rust workspace
docker run --rm -v "$PWD:/src" -v xmone-cargo-cache:/cargo \
  -w /src/backend -e CARGO_TARGET_DIR=/target rust:1-bookworm \
  sh -c 'cargo test --workspace --no-fail-fast'

# Angular unit tests
cd frontend && docker run --rm -v "$PWD:/w" -w /w \
  node:22-bookworm-slim sh -c "npx ng test"

# e2e (rebuild first: the image COPYs tests/e2e/; the stack serves
# the frontend image)
docker compose --profile e2e build xmoney-frontend xmoney-e2e
docker compose up -d xmoney-backend xmoney-frontend
docker compose --profile e2e run --rm xmoney-e2e

# Smoke (probes every endpoint through the proxy)
scripts/smoke.sh
```