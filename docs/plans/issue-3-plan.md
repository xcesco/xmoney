# Overall technical plan — EPIC #3 (portfolio dashboard, market quotes, investment history)

Written during the T01 (#4) preliminary analysis, before starting T02/T03.
It is the single plan the epic is executed against; the issue checklists
and the final report (`docs/reports/issue-3-portfolio.md`) grow from it.

## 1. Baseline (verified 2026-12-29)

| Suite | Command | Result |
| --- | --- | --- |
| Rust workspace | `docker run … rust:1-bookworm cargo test --workspace` | **145 passed / 0 failed** (api 40, application 11, core 28, import 18, persistence unit 23 + etl 8 + persistence 17) |
| Angular unit | `node:22-bookworm-slim` + `npm ci && npx ng test` | **274 passed / 0 failed** (26 spec files) |
| Schema | owned database | **version 10** (catalogue `0001…0010_import_lineage`) |
| Source DB | `data/money.sqlite` (read-only) | SHA-256 `ec0e54ce…4ee167c9` unchanged; investment tables: `SEC` 64, `SOQ` 4 (all `dQty = 0.0`), `SP` 12 (2001–2025), `TRN_INV` 2 (price/qty 0.0), `CRNC_EXCHG` 11 fixed pre-euro rates, `LOT`/`IVTY`/`SEC_SPLIT` **empty** |

The synthetic fixture `tests/fixtures/money_test.sqlite` carries the thin
investment slice too (`SEC` 5, `SOQ` 4, `SP` 5, `TRN_INV` 1, `CRNC_EXCHG` 1).

## 2. Gap / reuse matrix

EPIC #3 requirements vs what Task 012 (ADR-023) already ships.
**Reuse** = keep and extend; **new** = built by this epic.

| # | EPIC #3 requirement | Existing (Task 012) | Verdict |
| --- | --- | --- | --- |
| G1 | Holdings **derived from recorded/imported investment transactions**, not a separately maintained watchlist | `positions` mirrors `SOQ` (a separate table); cost comes from `investment_details` (`TRN_INV`); the two are *not* reconciled — a `SOQ` row and the ledger can disagree | **new** (T02): transaction-driven lot replay; `positions`/`SOQ` become a *snapshot cache*, the ledger is the truth |
| G2 | Lots, partial/full disposals, transfers preserving lot cost | proportional cost allocation only (`PORTFOLIO_SELECT` CTE `cost`); ADR-023 deferred lots | **new** (T02): FIFO lot engine |
| G3 | Realised gains (distinct from unrealised) | none | **new** (T02) |
| G4 | Daily price change vs previous close | `price_observations` has one price per security+date, no previous-close field | **new** (T03/T04): provider quotes carry `previous_close` |
| G5 | Quote provider (ISIN/ticker+MIC, history, FX, freshness, rate limits) | none — manual entries + `SP.src` verbatim; ADR-023 deferred the `MarketDataProvider` port | **new** (T03/T04) |
| G6 | Portfolio valuation at a date | `GET /owned/portfolio?as_of=` — last-valid quote, FX, `complete` flag | **reuse** (T02 extends it with lots; the endpoint stays) |
| G7 | Historical portfolio value vs invested capital | `as_of` valuation exists but replays *today's* quantities, not historical holdings | **new** (T06/#9): as-of lot replay per date |
| G8 | Charts (price history, portfolio evolution) | **none** — no chart component anywhere in the app | **new** (T06/#9): dependency-free SVG chart in the UI kit |
| G9 | Portfolio dashboard page (sortable/filterable positions, refresh, detail/lots) | `/investments` page: per-account group tables, as-of control, quote badges | **new** (T05/#8): dedicated dashboard; the investments page keeps registry/history/watchlist/ledger and links to it |
| G10 | Offline operation with cached quotes | fully offline today (no network at all) | **reuse + new** (T04): cache = `price_observations`; provider failure keeps last valid |
| G11 | Refresh dedupe / TTL / rate limits / manual quotes | manual price entries exist (`source NULL`) | **new** (T04) |
| G12 | Empty-ledger honesty | `complete` flag, null-not-zero policy, empty states on the page | **reuse** |
| G13 | Both transports (REST + Tauri IPC) | 10 investment endpoints × 10 Tauri commands in lockstep | **reuse** the pattern; every new endpoint gets both |
| G14 | Fixed-precision money | `Amount(i64)` ×10000 minor units; quantities fractional `f64` (Money's `fFract`) | **reuse + document** (T02): money math stays integer; `i128` intermediates; `f64` only for quantities and display percentages |

### Cost-basis convention (current → proposed)

- **Current (ADR-023)**: security cost = Σ(buy) − Σ(sell) over
  `investment_details` (sign from the transaction amount), allocated across
  the security's positions **proportionally by quantity**.
- **Proposed (T02, → ADR-030)**: **FIFO lots** derived by replaying the
  investment transactions chronologically (`investment_details` +
  `transactions`): each buy opens a lot (cost = price × qty + commission);
  each sell/close consumes the oldest lots first; a transfer between
  accounts moves the lot unchanged (cost preserved). Remaining cost of a
  security = Σ open-lot costs; realised gain = Σ net proceeds − consumed
  cost. The proportional split remains as the *fallback* for ledger rows
  without enough information (e.g. `SOQ` rows with no matching
  `TRN_INV` history) and is flagged, never silently mixed.
- Portfolio gain % = **Σ comparable gains / Σ comparable remaining cost**
  (cost-weighted), never a mean of percentages — the T02 example pins it.

## 3. Proposed contracts

### 3.1 Migration `0011_market_data` (schema version 10 → 11)

Append-only; the Money source is untouched. Two mechanisms (the 0004/0008
plain-`ALTER` pattern + one new table):

```sql
-- provider/market mapping for a security (explicit, user-editable)
CREATE TABLE security_listings (
  id            INTEGER PRIMARY KEY,
  security_id   INTEGER NOT NULL REFERENCES securities(id) ON DELETE CASCADE,
  provider_key  TEXT    NOT NULL,            -- e.g. 'twelvedata'
  symbol        TEXT    NOT NULL,            -- provider symbol ('ENI.MI')
  mic           TEXT,                        -- market MIC ('XMIL')
  currency_iso  TEXT,                        -- trading currency
  manual        INTEGER NOT NULL DEFAULT 0 CHECK (manual IN (0,1)),
  UNIQUE (security_id, provider_key, symbol)
);
CREATE INDEX idx_listings_security ON security_listings(security_id);

-- price_observations gains provider-timestamp columns (plain ALTER ADD)
ALTER TABLE price_observations ADD COLUMN observed_at        TEXT;    -- provider/market timestamp (ISO 8601)
ALTER TABLE price_observations ADD COLUMN retrieved_at       TEXT;    -- retrieval timestamp (UTC)
ALTER TABLE price_observations ADD COLUMN previous_close_minor INTEGER; -- ×10000, NULL = unknown
ALTER TABLE price_observations ADD COLUMN provider_key       TEXT;    -- 'twelvedata' | NULL (SP.src numeric ids stay verbatim in `source`)
```

`price_observations` **remains the single quote store** (daily history +
manual entries + `SP` provenance); "latest quote" stays a derived query
(the existing `MAX(date) <= as_of` rule) — no second table to drift.
The T04 refresh writes provider quotes as observations with
`source IS NULL`, `provider_key` set, `observed_at`/`retrieved_at` filled;
`previous_close_minor` feeds the daily-change column.

**Refresh state** (cache metadata, not accounting): a small
`market_refresh_state` table or in-memory `OnceCell`-style cache in the
application layer — decided in T04 (in-memory preferred: a restart just
re-reads `retrieved_at` from the observations).

### 3.2 Core (transport- and DB-neutral)

- `xmoney-core/src/portfolio.rs` (new module):
  - `Lot { id, security_id, account_id, opened_on, quantity, cost_minor, source_transaction }`
  - `replay_lots(details: &[LotInput]) -> Vec<Lot>` — pure FIFO engine,
    deterministic, no SQL/Axum.
  - `HoldingPosition`, `HoldingsReport` (per-instrument consolidated +
    per-account, lots, cost basis, unrealised/realised gains, daily
    change, `complete`/partial flags), `PortfolioTotals` (cost-weighted
    gain %).
  - `PortfolioHistoryPoint { date, market_value, invested_cost }` +
    the as-of replay service inputs (T06).
- `xmoney-core/src/market_data.rs` (new module): the
  **`MarketDataProvider` port**:
  - `fn quote(&self, listing: &ListingRef) -> Result<Quote, MarketDataError>`
  - `fn search(&self, query: &InstrumentQuery) -> Result<Vec<ProviderInstrument>, MarketDataError>`
  - `fn history(&self, listing: &ListingRef, from: &str, to: &str) -> Result<Vec<HistoryPoint>, MarketDataError>`
  - `fn fx(&self, from: &str, to: &str, on: Option<&str>) -> Result<Option<f64>, MarketDataError>`
  - typed `MarketDataError::{NotFound, RateLimited, Timeout, Unavailable, Unsupported, BadResponse}` —
    mapped to stable `Error::code()` strings (`market_data_*`) → HTTP 502/429/404.
  - `Quote { price: Amount, currency: String, market_ts: String, retrieved_ts: String, previous_close: Option<Amount>, delay_minutes: Option<u32> }`.
  - Only provider symbols/market metadata leave the process — never
    quantities, costs, account ids or balances.

### 3.3 New crate `xmoney-marketdata` (provider adapters)

Workspace member + desktop path-dep (the `xmoney-import` pattern):
- `FakeProvider` (deterministic, network-free) for all tests.
- `MilanFinanzaAdapter` (primary, pending approval — §5) over
  **reqwest (rustls, no OpenSSL on Windows)**, behind a `milano-finanza`
  feature so the fake-only builds stay dependency-light. It parses the
  two `/Grafici/*` JSON shapes (intraday quote + daily history) and
  resolves instruments through the **bundled listings registry**
  (`market-listings.json`, `include_str!` — the 399-stock listino +
  22 indices + the verified international stocks captured by the
  probes; provenance copy under `docs/reference/`, the bank-icon
  pattern). `FrankfurterAdapter` (keyless ECB daily FX) implements the
  port's `fx()`.
- **No credentials needed** for the primary pair (MF + Frankfurter are
  keyless); the config mechanism stays for the Twelve Data alternative
  (web `XMONEY_MARKET_DATA_KEY` env; desktop a `market-data.json`
  under the app-data dir — never in Git, never in DTOs/logs).

### 3.4 Application/persistence

- `xmoney-persistence/src/owned.rs`: `OwnedAccess` gains
  `holdings(as_of)`, `lot_history(security_id, as_of)`,
  `portfolio_history(query)`, `listings()`, `upsert_listing()`,
  `record_quotes()` (refresh writer), `quote_status(security_id)`.
  `PORTFOLIO_SELECT` keeps working (regression-pinned) — the holdings
  engine replaces its cost CTE with the FIFO replay result.
- `xmoney-application`: `QuoteRefreshService` — shared cache
  (`Instant`-keyed TTL per listing), concurrent-request dedupe
  (`tokio::sync::Mutex` + in-flight futures join), retry/backoff,
  per-provider rate limiter, offline → `Stale` status passthrough.
  REST and Tauri call the *same* functions (the `xmoney-application`
  contract of issue #2).

### 3.5 REST + Tauri IPC (lockstep)

New endpoints (tag `owned`) — each with the matching `#[tauri::command]`
and `invoke()` string:

| REST | Tauri | Purpose |
| --- | --- | --- |
| `GET /owned/holdings?as_of=` | `owned_holdings` | derived positions + lots + gains + daily change (T02) |
| `GET /owned/holdings/{security_id}/lots?as_of=` | `owned_holdings_lots` | lot detail for the dashboard's row expansion |
| `GET /owned/portfolio/history?from=&to=&account=` | `owned_portfolio_history` | historical market value vs invested capital (T06) |
| `GET /owned/listings` · `POST/PATCH/DELETE /owned/listings/{id}` | `owned_listings` etc. | instrument↔provider mapping |
| `POST /owned/quotes/refresh` (`{security?}`) | `refresh_quotes` | manual refresh (rate-limited, deduped) |
| `GET /owned/quotes/status` | `quote_status` | provider config/freshness/last-refresh summary |

Existing endpoints (`/owned/portfolio`, `/owned/price-observations`, …)
keep their contracts — the dashboard *adds*, the investments page keeps
working (no regressions to pin in smoke/e2e).

### 3.6 Frontend

- **New dashboard** `pages/portfolio/` (lazy route, breadcrumb
  «Investimenti › Portafoglio»): summary cards (market value, remaining
  cost, unrealised gain ±/%, daily movement, quote freshness), the
  sortable/searchable positions table (all T05 columns), totals row
  (cost-weighted %), filters (account/market/type/currency),
  «mostra tutti i campi» + auto-refresh (60 s when the provider allows)
  toggles through the ADR-017 `persistedSignal` port, manual refresh with
  progress + last-updated, row detail (metadata, mapping, lots, original
  transactions, link to history), empty/loading/error/missing-quote
  states. IT/EN keys in `core/i18n.ts` (both dictionaries — compile-pinned).
- **Chart** `ui/chart.component.ts` (new UI-kit member): dependency-free
  inline **SVG** line/area chart driven by `--xmoney-*` tokens (the
  initial-budget is 600 kB warn — a chart library would eat it); periods
  1W/1M/3M/6M/YTD/1Y/5Y/MAX; gap-aware (no interpolation across missing
  coverage — segments break); buy/sell markers with quantities; light/
  dark themes via tokens.
- `models.ts` mirrors the new Rust DTOs by hand (the standing rule);
  `api.service.ts` + `tauri-api.service.ts` grow in lockstep.
- The investments page gains a prominent «Plancia portafoglio» link and
  keeps its five existing sections untouched.

## 4. Execution plan per issue

| Issue | Work | Tests |
| --- | --- | --- |
| **#4 T01** | this document + gap matrix | — (audit only, no code) |
| **#6 T02** | `portfolio.rs` FIFO engine + holdings DTOs; persistence `holdings()`; `/owned/holdings` + Tauri | core unit tests (the T02 example: A 10×20→25 = +50, B 20×40→36 = −80, portfolio −3% not +7.5%; partial sales, transfers, fees, multi-currency, missing data); api integration; no `PORTFOLIO_SELECT` regression |
| **#5 T03** | provider comparison + PoC; `market_data.rs` port; `xmoney-marketdata` crate (fake + primary adapter); mapping DTOs | fake-provider unit tests (network-free); PoC script logged in the decision record |
| **#7 T04** | migration `0011_market_data`; `QuoteRefreshService` (cache/dedupe/TTL/rate-limit/offline); listings CRUD; refresh endpoints; REST+IPC lockstep; Angular `models.ts`/services mirror | migration idempotency + populated-volume test; fake-provider refresh tests (concurrent, rate-limit, timeout, failure→stale, manual); schema-version probes bumped (smoke.sh, e2e snapshot) |
| **#8 T05** | the dashboard page + dialogs; i18n; responsive; themes | vitest spec (synthetic fixtures, HttpTestingController pattern); e2e (fresh volume, `.last()` lookups) |
| **#9 T06** | `ui/chart` component; `portfolio_history()` as-of replay; price-history chart with buy/sell markers; period selector | deterministic fixtures (bought-later/partially-sold portfolios); chart renders in vitest (SVG assertions) + e2e |
| **#10 T07** | full verification matrix, docs (ADR-030/031, schema doc §13, ROADMAP, functional-coverage), report + screenshots (synthetic data only) | cargo (all), vitest, e2e, smoke, desktop workspace tests, production builds, version check |

Approval gates (workflow): **T01 audit approval** before T02/T03 start;
**provider selection approval** before the production source is
integrated (T04). Both are requested from the user in one round (the PoC
evidence is already collected — §5).

## 5. Provider evaluation (PoC evidence, 2026-12-29)

### 5.1 First-round candidates (curl PoC, unauthenticated demo keys)

| Provider | Euronext Milan | ISIN lookup | History | FX | Cost / limits | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| Twelve Data | ✅ `ENI.MI` / MIC `XMIL` in `symbol_search` | ✅ `symbol_search?symbol=<ISIN>` returns symbol+MIC+currency+type (verified live) | ✅ `time_series` (1d–5min, adjustable) | ✅ currency pairs | free tier **800 req/day, 8 req/min**; key required (free signup); delayed quotes on Italian market | documented alternative |
| Stooq | ✅ (`eni.mi` CSV) | ❌ | ✅ daily CSV | ❌ | free, no key — but the CSV endpoint now sits behind a JS proof-of-work challenge (verified: HTML challenge page, not CSV) | fallback only |
| Alpha Vantage | partial (`ENI.MIL` via `GLOBAL_QUOTE`) | ❌ (symbol search weak) | ✅ | ✅ | free **25 req/day** — too tight for a refresh loop | rejected |
| EODHD | ✅ | ✅ | ✅ | ✅ | paid (~$20/mo) — not "free when compatible" | rejected (cost) |
| Yahoo Finance (unofficial) | ✅ | ⚠️ | ✅ | ✅ | free but undocumented/unlicensed; rate-limited (429 seen live) | rejected (no verified entitlement) |
| Frankfurter (ECB) | — | — | — | ✅ | free, keyless, daily ECB rates | **FX complement** |

### 5.2 Milano Finanza (user-requested evaluation, Playwright + curl probes)

`www.milanofinanza.it` (Class Editori) is behind a Cloudflare
challenge for its HTML pages — but the **chart JSON endpoints bypass it
for plain HTTP clients** (verified with curl, no cookies, no key):

| Capability | Endpoint (verified live 2026-12-29) | Evidence |
| --- | --- | --- |
| Current quote + previous close + session series | `GET /Grafici/GraficoIntraday?stockCodeRT={rt}&codiceStrumento={cs}` → `[[name],[prev_close],[epoch_ms,price],…]` | A2A (prev 2.195 = previous session close, 250 session points), Enel, A.B.P. Nocivelli; indices FTSE MIB / Dow Jones / NASDAQ / S&P 500; US stocks Apple/Microsoft/Tesla |
| Daily historical series | `GET /Grafici/GraficoStorico?…&datadal={dd\|mm\|yyyy\|empty}` → `[[name],[epoch_ms,open,high,low,close,volume],…]` | **1300 daily bars ≈ 5 years** for A2A *and* Apple; `datadal` empty = full series, `dd/mm/yyyy` = subset (other formats → `"error"`); dot-decimal numbers, plain integer volumes |
| ISIN/name search | `/mercati/ricerca?keyword={nome\|isin}&sezid=1` — **HTML, browser-only** (challenge) | ISIN `IT0003128367` → `ENEL \| MTA \| IT0003128367 → /quotazioni/dettaglio/enel-2ae008b`; name search works ("Apple", "Dow Jones"), **ticker search does not** ("AAPL"/"TSLA"/"NESN" → no results) |
| Borsa Italiana universe | `/quotazioni/ricerca/listino-completo-2ae?…&pag={0..19}` — HTML, browser-only | **399 stocks / 20 pages** scraped 2026-12-29: Nome \| Codice ISIN \| Ultimo prezzo \| Var. % \| Ora ultimo prezzo \| … \| MF Risk; per-stock quote timestamps (e.g. `28/12/26 17.35.20`) |
| Indices | `/mercati/indici` — HTML, browser-only | FTSE MIB, NASDAQ Composite, Dow Jones IA, S&P 500, DAX, CAC 40, AEX, BEL 20, IBEX 35, SMI, Nikkei, Hang Seng, NASDAQ 100, BTP–Bund spread, DJES sector indices (**MIBTEL/MIB30 absent** — old Money names need a manual mapping) |
| FX | — | **none** (Dollaro/USD/cambio searches → no results) → Frankfurter (ECB, keyless) covers it |

Instrument identity: the detail slug suffix is
`codiceStrumento(3) + stockCodeRT(4)` (e.g. `a2a-2ae00c0` →
`2ae`/`00c0`); the split was verified against the chart endpoints for
stocks *and* indices. The `/Grafici/*WS` variants also answer but their
`datadal` format stayed unresolved — the non-WS endpoints are the
contract.

Coverage verdict against the real database: the owned DB's securities
are **indices** (SEC sct=6: MIBTEL/MIB30 positions, DJIA/NASDAQ
watchlist) plus user-added instruments — MF covers FTSE MIB, Dow Jones,
NASDAQ Composite directly; MIBTEL/MIB30 need a manual listing
(`security_listings.manual`). US/CH large caps (Apple, Microsoft,
Tesla, Nestlé, Dow Inc, Nasdaq Inc) are present with full 5-year
histories. Quote currency is **not** in the JSON → it comes from the
listing configuration (`security_listings.currency_iso`, defaulting to
the security's `currency_iso`).

MF weaknesses (accepted): no server-side search (challenged HTML) → a
**bundled listings registry** (399 stocks + 22 indices + the verified
international stocks, generated by the probe runs and committed like
the bank-icon registry) provides ISIN/name resolution offline; no
official API/versioning (internal endpoints — mitigated by the
provider port + FakeProvider tests); no documented rate limit (the TTL
cache + backoff below apply anyway); terms of use = the public site
(free tier explicitly covers "l'andamento dettagliato di tutti i titoli
della Borsa italiana e di quelle internazionali").

### 5.3 Proposal (→ ADR-031, pending approval): **Milano Finanza**

**Milano Finanza** as the primary provider — free, keyless, native
Borsa Italiana universe (399 stocks with ISINs), 5-year daily
histories, near-real-time intraday quotes with previous close, US/CH
large caps and the world index set the portfolio actually uses.
Resolution via the **bundled listings registry** + manual mappings;
**Frankfurter** (ECB, keyless) for FX. **Twelve Data** stays documented
as the alternative (official API, global coverage, ISIN search, FX —
but a key, an 800 req/day free tier and shallower free history) should
MF's endpoints ever break.

Rate-limit strategy: TTL cache (default 15 min, configurable
`XMONEY_QUOTE_TTL_MINUTES`), per-listing dedupe, provider error →
exponential backoff (2 s/4 s/8 s, max 2 retries) → stale passthrough;
60-second auto-refresh only while the dashboard is visible and the
provider tier allows it.

## 6. Synthetic coverage examples (T01 acceptance)

Where each holding shape comes from in tests (no real data in Git):

| Shape | Source in tests |
| --- | --- |
| Imported holding (buy lot) | fixture `TRN_INV`/`TRN` (seeded rows) or test-seeded `OwnedDatabase` — `investment_details` + negative-amount transaction |
| User-entered holding | `POST /owned/positions` (source_id NULL) + a manual `TRN`-shaped transaction — same engine, `source_transaction = NULL` flagged |
| Partial sale | two buys + one sell consuming the older lot (FIFO) — seeded in the persistence test DB |
| Transfer between accounts | buy in account A, transfer transaction moving the lot to account B (cost preserved) |
| Fees | `commission_minor` on the buy lot (cost basis includes it — documented convention) |
| Missing quote/cost/FX | security without observations / without `investment_details` / unknown currency pair → `null` + `complete: false` |
| Multi-currency | EUR-reported account holding a USD-quoted security → `fx_missing` or converted at the last-valid rate |
| Empty ledger | fresh owned DB, zero rows → honest empty dashboard (e2e clean-install path) |

## 7. Dependencies, risks, MVP scope

**Dependency order** (epic execution order): #4 → (#6 ∥ #5) → #7 → #8 →
#9 → #10. #6 and #5 share only `xmoney-core` (separate new modules — no
merge conflict by construction).

**Risks**:

1. *MF internal endpoints / no rate limit docs* — the provider port +
   FakeProvider pin the contract; the TTL cache + dedupe + backoff keep
   the app fully usable offline (quotes cached). Twelve Data stays the
   documented swap-in alternative.
2. *Unknown quote delay* (MF publishes none; Italian stocks look
   near-real-time, US names likely delayed) — every quote carries
   `observed_at`; the UI shows the timestamp, never claims "real-time".
3. *`SOQ` vs ledger disagreement* (the real export's 4 zero-quantity
   rows) — the ledger wins; `positions` rows without ledger history are
   flagged (fallback allocation), never silently dropped.
4. *Migration on a populated volume* — `0011` is ADD-only (no rebuild),
   the 0004 pattern; pinned by the existing populated-volume migration
   test family.
5. *Schema-version probes go stale* (the recurring trap): bump
   `smoke.sh`, `tests/e2e/app.spec.ts`, `owned.rs` tests and `api.rs`
   `owned_info_endpoint` together with the migration.
6. *Desktop Windows*: reqwest with rustls (no OpenSSL); the
   `xmoney-marketdata` crate must stay in the desktop workspace's path
   deps; the 75-command lockstep grows by the new commands (both sides).
7. *Bundle budget* (600 kB warn): the SVG chart is hand-rolled, no
   chart library.

**MVP scope** (gate #4–#8): derived holdings with FIFO lots, cost
basis, unrealised/realised gains, cost-weighted portfolio %, provider
port + Milano Finanza adapter (bundled listings registry + Frankfurter
FX), persistence/refresh/REST/IPC, the dashboard page. **Full gate**
(#9, #10): historical valuation + charts, verification, docs.

**Out of scope** (epic): TWR/MWR, XIRR, dividend forecasting,
allocation analytics, benchmarks, price alerts, separate watchlists.
Unsupported instruments (bonds with accrued-interest valuation, etc.)
are **marked, not misvalued**: a security whose type has no share-formula
valuation gets `value: null` + an `unsupported` note (the epic's
"do not silently misvalue" rule).