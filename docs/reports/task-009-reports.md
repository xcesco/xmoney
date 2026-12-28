# Task 009 — Reports & Financial Dashboard — final report

**Scope.** The annual income/expense/net result, the per-account
balances and a best-effort portfolio figure, over the owned database
(no migration): `GET /api/v1/owned/reports/annual` serves the
aggregation through **one shared SQL constant** (`ANNUAL_AGGREGATES_SQL`
in `xmoney-persistence/src/owned.rs`) that the ETL reconcile also
uses — so the endpoint is validated against Money's own
`v_RENDCONTO_ANNUALE` by construction (ADR-020). The `/reports` lazy
page renders the annual table, the account balances (over
`GET /owned/accounts`) and the best-effort portfolio total; the
overview page gains the **financial summary card** (latest year,
portfolio, deep link to `/reports`). Coverage matrix rows REP-001/002/003
move to their UI/best-effort levels; the stale "→ 009" pointers on
ACC/TRX/ALERTS/EXPORT/HOME are re-pointed.

Related: [xmoney-schema.md §9](../database/xmoney-schema.md),
[ADR-020](../architecture/decisions.md),
[functional-coverage.md](../functional-coverage.md),
[ROADMAP](../ROADMAP.md).

## 1. Activities performed

1. **Domain** (`xmoney-core::owned`): the `AnnualReport` read model
   (`year`, `operations`, `income`, `expenses`, `net` — `f64`
   currency-unit reals, Money's sign convention documented on the
   struct) and `OwnedAccess::annual_reports()`.
2. **Persistence** (`xmoney-persistence::owned`): the shared
   `pub(crate) const ANNUAL_AGGREGATES_SQL` — grouped by
   `strftime('%Y', t.date)`, `ORDER BY anno DESC`, with the
   `v_RENDCONTO_ANNUALE`-parity exclusions: NULL dates, both legs of
   a `transfers` pair (from the pair table, not the category name
   alone), and categories whose name starts `Trasf.` (the real DB's
   transfer categories) or are NULL. `income` sums positive amounts,
   `expenses` negative ones (≤ 0), `net` the raw sum — all rounded
   to 2 decimals. A non-numeric year is `Error::Database`, never a
   silent drop.
3. **ETL reconcile** (`xmoney-persistence::etl`): step 3's inline
   annual SQL replaced by the shared constant — the reconcile now
   exercises the exact query the endpoint serves; `annual_map`
   (BTreeMap keyed by year) is unchanged.
4. **API** (`xmoney-api`): `GET /owned/reports/annual` (tag
   `owned`, utoipa `__path_owned_annual_reports` + `AnnualReport`
   schema); OpenAPI paths/components extended.
5. **Frontend** — the `/reports` lazy-route page (the sidebar item
   existed since Task 005; the placeholder `data.section` removed,
   `placeholder.reports` keys deliberately kept — same precedent as
   accounts/transactions):
   - **Annual section**: one row per year (newest first) with the
     operation count and the three figures through `<xm-amount>`
     (`currency = null` → plain decimals with apostrophe regrouping,
     e.g. `46'350,24`); empty state when the ETL has not run.
   - **Balances section**: always-shown **portfolio card** — the
     best-effort total (sum of `investment`-kind balances, labelled
     «Valore indicativo» with the Task 012 note) — plus the per-
     account balances table (name, kind via the typed
     `accounts.kind.*` i18n route, balance in the account's
     currency).
   - **Pure helpers** exported from the component module and
     unit-tested directly: `portfolioValue(accounts)` and
     `latestReport(reports)` — the **overview imports them**
     (single source of truth, no duplicated aggregation).
   - i18n: 20 `reports.*` keys + 4 `overview.financial*`/
     `overview.openReports` keys in both languages; typed
     `TranslationKey` throughout (`{year}` interpolation via
     `t(key, params)`).
6. **Overview dashboard**: the existing four-request `forkJoin`
   (health, info, annual, accounts) gains the two new requests — one
   subscription, one error card; the **financial card is the first
   card** of the grid (latest year's income/expenses/net + portfolio,
     `routerLink="/reports"` button). Empty hint when no reports.
7. **Docs** — ADR-020, schema doc §9 (new) + Verification renumbered
   to §10 with four rows, coverage matrix (REP-001/002/003, HOME,
   ALERTS, EXPORT, ACC-001/002, TRX-001, the "Why L3 is scarce"
   paragraph, finding 5 marked done, §11 summary/verdict), ROADMAP,
   CLAUDE.md pitfalls, this report.

## 2. Design decisions

- **One SQL, two consumers** (ADR-020): the endpoint and the ETL
  reconcile share `ANNUAL_AGGREGATES_SQL` — the coverage matrix's
  "reports validated against the same views" requirement is met by
  construction, and the three copies of the aggregation can never
  drift.
- **Money's sign convention is kept**: `expenses` stays ≤ 0 and the
  UI renders negatives as-is (the register already does) — re-signing
  in the backend would break parity with `v_RENDCONTO_ANNUALE`.
- **Unconverted sums, stated as such**: 5 foreign-currency rows
  exist and there is no FX policy until 012; the figures are one set
  of `f64` per year and the UI says so («Valore indicativo», the
  Task 012 note) rather than inventing a rate.
- **The portfolio figure is a labelled bridge**, not the net-worth
  engine: sum of investment-kind balances over the owned accounts;
  Task 012 replaces the computation, the note documents the limit.
- **The dashboard reuses, never duplicates**: `latestReport`/
  `portfolioValue` are pure exported functions imported by the
  overview; the financial card extends the existing `forkJoin`
  instead of opening a second data path.
- **No migration**: schema version stays 5 — the reports read
  tables the Tasks 004–008 ETL already populated.

## 3. Tests executed and results

| Suite | Command | Result |
|---|---|---|
| Rust workspace | `cargo test --workspace --no-fail-fast` (Docker) | **89 passed** — incl. `annual_reports_aggregate_per_year` (transfer legs, `Trasf.%` category and NULL date excluded; sign convention; year DESC) and `owned_annual_reports_endpoint` (`[]` pre-ETL, then 2026 `{operations: 2, income: 0.0, expenses: -60.25, net: -60.25}` and 2001 `{operations: 1, expenses: -97000.0, net: -97000.0}`, newest first; OpenAPI path + schema) |
| Angular unit | `npx ng test` (Docker) | **173 passed / 16 files** — incl. the reports spec (pure `portfolioValue`/`latestReport` helpers; annual rows with grouped apostrophe digits `46'350,24`; portfolio card; balances rows; empty states; error card) and 2 new overview tests (financial card figures + deep link; empty hint) |
| Playwright e2e | `docker compose --profile e2e run --rm xmoney-e2e` | **35 passed** — 2 new Reports tests (the `/reports` page against the **real** DB: annual table with >1 row and a `20\d\d` first year, balances table, portfolio digits; the overview financial card + `financial-open` navigation to `/reports`) |
| Smoke | `scripts/smoke.sh` | **44 passed, 0 failed** — the endpoint probe + two payload probes (year shape, net figure), apostrophe-safe via `env DATA=… sh -c` |
| Source checksum | smoke before/after | `ec0e54ce…4ee167c9` unchanged |

Real-DB reference figures (pinned by the smoke/e2e shape checks, not
by exact values — the e2e volume accumulates rows): 2026 → 432
operations, income `46'350,24`, expenses `-15'571,33`, net
`30'778,91`; the 2027/2028 giroconto rows are **not** `TRN_XFER`
pairs, so they legitimately count.

## 4. Acceptance verification

- Annual result: per-year operations/income/expenses/net, newest
  first, exclusions pinned by the persistence unit test and the
  fixture-driven endpoint test; the reconcile's annual checks run
  the same query against `v_RENDCONTO_ANNUALE`.
- Per-account balances: the `/reports` table over
  `GET /owned/accounts` (computed balances, never stored); vitest +
  e2e pin the rendering including the currency of each row.
- Portfolio value: best-effort investment-kind sum, labelled as
  indicative; empty accounts render `0,00` (vitest).
- Dashboard: the overview financial card shows the latest year and
  the portfolio, deep-links to `/reports` (e2e), and degrades to the
  shared error card when any of the four requests fails (vitest).
- No migration, no fixture change: `schema_version` stays 5; the
  integration-test fixture already carried the shaped rows.

## 5. Residual issues & known quirks

- **Unconverted multi-currency sums**: the five foreign-currency
  rows are summed as-is; a real FX policy (and the historical
  `CRNC_EXCHG` gap) belongs to 012.
- The portfolio total ignores prices/positions (the `SOQ`/`SP`
  scope of 012) — it is the *investment-account balance* sum, hence
  «Valore indicativo».
- No period selection (year picker / date range) and no charts: the
  annual table lists every year; filters and the spending chart are
  010+/012 material.
- `placeholder.reports`/`placeholder.reportsNote` i18n keys and the
  `'reports'` member of `PlaceholderSection` are kept (precedent:
  accounts/transactions keys were kept after their pages shipped).
- The overview card and `/reports` duplicate nothing, but the card
  deliberately shows only the latest year — a multi-year mini-chart
  on the dashboard is a later refinement.

## 6. How to verify

```sh
# Rust workspace
docker run --rm -v "$PWD:/src" -v xmone-cargo-cache:/cargo \
  -w /src/backend -e CARGO_TARGET_DIR=/target rust:1-bookworm \
  sh -c 'cargo test --workspace --no-fail-fast'

# Angular unit tests
cd frontend && docker run --rm -v "$PWD:/w" -w /w \
  node:22-bookworm-slim sh -c "npx ng test"

# e2e (rebuild first: the e2e image COPYs tests/e2e/; the stack
# serves the frontend image)
docker compose --profile e2e build xmoney-backend xmoney-frontend xmoney-e2e
docker compose up -d xmoney-backend xmoney-frontend
docker compose --profile e2e run --rm xmoney-e2e

# Smoke (probes every endpoint through the proxy)
scripts/smoke.sh
```