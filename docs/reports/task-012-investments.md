# Task 012 — Investments & portfolios («Investimenti») — final report

**Scope.** The P0 investment scope over `SEC`/`SOQ`/`SP`/`TRN_INV`/
`CRNC_EXCHG` (thin in the source: 4 positions all with quantity 0.0,
12 price observations from 2001–2003, 2 investment transactions, 11
fixed pre-euro FX rates) becomes a first-class owned feature
(migration `0008_investments`, ADR-023): the securities registry with
the watchlist/bond fields, the positions write path, the as-of
portfolio valuation (last-valid quote, proportional cost allocation,
best-effort FX), the price observations with manual entries, the
investment-transaction ledger, the five ETL families and the
`/investments` page. Matrix B (INV-001, PFM-001, SEC-001, INV-002,
PRC-001, VAL-001) reaches L2/L3; REP-004/REP-005 ship. Lots, the
FIFO/specific-id cost basis, XIRR/TWR, the `MarketDataProvider` port
and the benchmark series are **deferred deliberately** (the source
has no lot data and two investment transactions).

Related: [xmoney-schema.md §12](../database/xmoney-schema.md),
[ADR-023](../architecture/decisions.md),
[functional-coverage.md](../functional-coverage.md),
[ROADMAP](../ROADMAP.md).

## 1. Activities performed

1. **Migration `0008_investments`** (schema version 8): `securities`
   gains `watchlist`/`maturity_date`/`coupon_rate` via plain ALTER
   (the 0004 pattern — no rebuild, no FK re-resolution); new tables
   `positions` (quantity **REAL** — Money's share quantity is
   fractional, `TRN_INV.fFract` exists for it; nullable `account_id`;
   `CHECK (quantity >= 0)`), `price_observations` (`price_minor`
   ×10000 with the provider `source` verbatim; NULL source = manual
   entry), `investment_details` (keyed on the transaction it
   describes — `TRN_INV.htrn` = `transactions.source_id`) and
   `fx_rates` (the (from, to, effective date) triple is the upsert
   key — `CRNC_EXCHG` has no handle; `reversed` carried verbatim).
2. **Domain & persistence** (`xmoney-core::owned`,
   `xmoney-persistence::owned`): `OwnedSecurity` gains the three
   fields; `PositionInput` validation; `PortfolioValuation` with
   groups/items/subtotals/total/`complete`. `PORTFOLIO_SELECT` is
   one SQL statement over three CTEs:
   - `latest_quote` — the newest observation with `date <= as_of`
     (correlated `MAX(date)` subquery: **a future price can never be
     picked**, T05's rule) with a `fresh` flag against
     `STALE_QUOTE_DAYS` (30);
   - `cost` — Σ(buy) − Σ(sell) over the security's investment
     transactions (sign from the transaction amount);
   - `qty` — the per-security quantity total; the cost is allocated
     across positions **proportionally by quantity** (a zero total
     allocates nothing — the real `SOQ` is all 0.0).
   `build_portfolio_item` assembles value/cost/gain (null when a
   side is missing — **never silently zero**, T10), the FX
   conversion (newest rate ≤ `as_of` per pair, ascending scan last
   write wins; direct rate divides, reversed multiplies; no rate →
   `converted_value` null + `fx_missing`) and the group/total
   best-effort sums (convertible items only) with the `complete`
   flag.
3. **ETL** (`xmoney-persistence::etl`): the securities upsert is
   extended (watchlist flag, empty-filtered maturity date, verbatim
   coupon rate); four new families — `positions` (`SOQ`; NULL
   account for the source's account-less rows), `price_observations`
   (`SP`), `investment_details` (`TRN_INV` JOIN `TRN` — a dangling
   `htrn` is skipped, not an FK failure) and `fx_rates`
   (`CRNC_EXCHG`) — all **wholesale re-syncs** per source handle;
   user-created rows (positions, manual observations) untouched.
   The reconcile gained `rows/*` checks for the five families (the
   check count grows accordingly).
4. **API** (`xmoney-api`): 10 endpoints under tag `owned` —
   `GET /owned/securities`, `GET/POST /owned/positions`,
   `PATCH/DELETE /owned/positions/{id}`,
   `GET /owned/portfolio?as_of=` (**required** param; empty string
   and non-ISO shapes → 400), `GET/POST /owned/price-observations`
   (+ `DELETE /{id}`), `GET /owned/investment-transactions?security=`.
   OpenAPI schemas/paths extended; the integration test
   `owned_investment_flow` pins the whole surface over the fixture
   (watchlist/bond fields, the account-less position, the as-of
   valuation with fresh/stale/missing quotes, the ITL→EUR conversion
   at the last rate ≤ `as_of`, the future-price edge, the
   `complete` flag, manual entries with their guards).
5. **Frontend**:
   - `core/models.ts` mirrors the Rust read models; `api.service.ts`
     gains the 10 methods; `i18n.ts` the full `investments.*` block
     (~62 keys, it/en). The lazy `/investments` route replaces the
     Task 005 placeholder (the sidebar item existed since the start;
     `PlaceholderSection`'s `'investments'` member and its keys kept
     — the accounts/transactions precedent).
   - The **investments page** (five sections): the portfolio with an
     as-of date control (default today), per-account group tables
     with quote badges (fresh/stale/missing with the quote's date),
     value/cost/gain in the security's currency, the converted
     column with the `fx_missing` warning icon, subtotal rows and
     the portfolio total with the incompleteness note; the price
     history with the security selector, manual entries (badge) and
     D11 deletes; the read-only watchlist; the read-only registry
     with a search filter; the investment-transaction ledger.
   - The **position dialog** (security/account/quantity with real
     `ValidatorFn`s — the mat-error projection lesson) and the
     **price dialog** (security prefilled from the history
     selection, date, price).
6. **Tests & probes**: cargo **101** (api 28 incl.
   `owned_investment_flow`; the persistence unit tests gain
   `investments_schema_pins_the_checks`), vitest **223** (19 files;
   the investments spec adds 21: default as-of, group rendering,
   quote badges, as-of re-valuation, create/edit/delete position,
   history switch, manual price, observation delete, watchlist,
   registry search, ledger, empty states, error + retry, and the two
   dialogs), e2e **44** (3 new Investments tests — registry/
   watchlist/portfolio rendering with the real DB's 64 securities
   and 4 flagged rows; the create-position → delete flow; the manual
   price → delete flow — plus the Task 003 snapshot moved to schema
   version 8 with the `0008_investments` migration name and the 15
   ETL families), smoke **69** (+ the 6 investment endpoints, schema
   version 8, the migration name and the data probes).

## 2. Decisions

See **ADR-023** (quantities REAL vs prices minor-int; required
`as_of`; the quote rule; missing ≠ zero; proportional cost
allocation; the FX policy; the wholesale ETL re-sync) and the
deferrals: lots/FIFO (T07/T08), XIRR/TWR (PER-002), the
`MarketDataProvider` port (P01–P10) and the benchmark series
(REP-008).

## 3. Pitfalls found on the way

- **`HttpTestingController.expectOne` CONSUMES** (Angular 21):
  `match()` splices each matched request out of `open` — grabbing
  the same pending request twice throws "found none", and the
  throwing `afterEach(http.verify())` skips the TestBed reset,
  cascading "Cannot configure the test module when the test module
  has already been instantiated" into every later test. Fix: grab
  each request **once** (the load helper returns the handle the
  test asserts on).
- **`getComponent` is not a named export** of `@angular/core`
  (21.2) — only in the `ng` namespace. DOM-driven patterns instead:
  open a `mat-select` by clicking its trigger, click the `mat-option`
  in the overlay; plain inputs via `.value` + `input` events;
  dialog-internal forms through `fixture.componentInstance` casts.
- **A Playwright locator's `.locator()` matches descendants, not
  the element itself**: `rows().locator('[data-id="…"]')` never
  matches when `data-id` sits on the `observation-row` `<tr>` —
  use `page.locator('[data-testid="observation-row"][data-id="…"]')`.
- **smoke.sh's probe idiom ends with a bare closing quote**:
  `sh -c 'printf "%s" "$DATA" | grep -q "\"key":"'` — the dash
  double-quoted pattern must be *closed* by the final `"` (an
  escaped `\"` before the closing `'` leaves it unterminated:
  "Syntax error: Unterminated quoted string").
- **The e2e image COPYs `tests/e2e/`** (again): after editing the
  spec, `docker compose --profile e2e build xmoney-e2e` — `run`
  alone silently reuses the stale image.
- **The real DB's portfolio is all-zero quantities**: the cost
  column is null on the live stack (the proportional allocation
  needs a non-zero total) — the e2e asserts shapes, never figures.

## 4. Verification

| Suite | Result |
|---|---|
| `cargo test --workspace` | **101 passed, 0 failed** |
| `ng test` (vitest) | **223 passed** |
| `scripts/smoke.sh` | **69 passed, 0 failed** (incl. the source checksum `ec0e54ce…` unchanged) |
| e2e (Playwright) | **44 passed, 0 failed** |