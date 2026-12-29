# EPIC #3 report — portfolio dashboard, market quotes & investment history

Issues [#4](https://github.com/xcesco/xmoney/issues/4)–[#10](https://github.com/xcesco/xmoney/issues/10)
(epic [#3](https://github.com/xcesco/xmoney/issues/3)): "portafoglio titoli,
quotazioni finanziarie e allo storico degli investimenti". Seven tasks
(T01 audit → T07 collaudo), one Rust business-logic implementation and one
Angular interface, both editions (Web/Docker and Windows/Tauri) on REST and
Tauri-IPC adapters.

| Task | Issue | Commit | Outcome |
|---|---|---|---|
| T01 audit & plan | #4 | `4fb4a97` (+ `758e719` ADR-030/031) | the source-data audit, the execution plan and the two decision records |
| T02 FIFO lots & holdings | #6 | `c5bd4e3` | the lot replay over the transaction ledger + `GET /owned/holdings[/{id}/lots]` |
| T03 market-data port & adapters | #5 | `113bb9e` | the `MarketDataProvider` port, the Milano Finanza and Frankfurter adapters, the bundled registry |
| T04 persistence & refresh service | #7 | `f3587d7` | migration `0011_market_data`, the listings CRUD, the refresh service, the shared REST/Tauri contracts |
| T05 portfolio dashboard | #8 | `2eb6b7f` | the `/portfolio` page |
| T06 history charts | #9 | `07905eb` | the reconstructed history grid, the 8-period portfolio chart, the investments coverage chart |
| T07 collaudo | #10 | this commit | the verification matrix, the docs, the screenshots |

## 1. What the epic asked for

The reference's investing half (securities, quotes, portfolio valuation,
value history) over the XMoney-owned database, with the acceptance criteria
the epic states: positions reconciling with the actual ledger (multiple
lots, partial sales, transfers, no duplicative records); fixed-precision
calculations with a **cost-weighted** gain % (never a mean of percentages);
quote timestamps, currency, source, delay, missing data and partial
valuations made explicit, refresh deduplicated and never modifying the
accounting operations; historical valuation replaying the **actual
holdings** with an appropriate FX/price convention at every date and a
market-value change never presented as performance; clean/empty ledgers,
both editions and a graceful offline/failed-provider behaviour; deterministic
tests, documentation and migration/rollback notes.

The source-data constraint from the audit (T01, issue #4) shapes everything:
the real export's `SOQ` quantities and `TRN_INV` detail are **zero/empty**,
`SP` holds 12 observations and `CRNC_EXCHG` only pre-euro fixed rates — so
the owned write path (recorded positions, manual prices, listings) is part
of the acceptance flow, and every figure over real data is shape-verified,
never figure-verified.

## 2. What shipped, per task

### T02 — FIFO lots & holdings (issue #6, ADR-030)

`xmoney-core/src/portfolio.rs` replays the investment ledger (transactions
joined with their investment details) into dated **lots**: buys open lots,
sales consume them FIFO (commissions fold into the cost basis — a negative
commission reverses it), transfers move lots across accounts preserving
lineage (a move is not a disposal), an oversell realises the remainder.
The replay is deterministic (pinned by `replay_is_deterministic`) and
exposes, per `(security, account)`, the cumulative **realised** gains and
per holding the residual cost, the unrealised gain and `unrealised_pct`
(`gain / cost × 100`). `GET /owned/holdings?as_of=` consolidates per
security; `GET /owned/holdings/{security_id}/lots?as_of=` is the lot
history. The cost convention (Σ(buy) − Σ(sell), FIFO, commissions in) is
ADR-030; the proportional-allocation cost of Task 012 remains for the
`/investments` valuation, and the two agree on the pinned example.

### T03 — the market-data port & adapters (issue #5, ADR-031)

`xmoney-marketdata`: the `MarketDataProvider` port (quotes, history,
search, FX — transport-neutral), the **Milano Finanza** adapter (the
keyless chart endpoints `GraficoIntraday`/`GraficoStorico` that bypass
Cloudflare, ~1300 daily bars ≈ 5 years of closes) and the **Frankfurter**
adapter (ECB historical FX — Milano Finanza serves no FX). The bundled
registry (`src/market-listings.json`, provenance copy in
`docs/reference/xmoney-market-data/`) ships 427 listings: the 399-stock
Borsa Italiana listino, 6 verified international stocks and 22 indices.
The adapters are pure functions of their HTTP layer — every behaviour
(parse, error markers, epoch-ms-as-string cells, offline) is pinned against
a fake provider and captured payloads.

### T04 — persistence, refresh service & contracts (issue #7)

Migration `0011_market_data` (schema version 11): `security_listings`
(the security → provider-listing mapping; the unique index
`(security, provider, provider_key)` is the refresh idempotency key, so a
re-create **updates** the mapping; `manual` marks a user-created mapping)
and the provider-provenance columns on `price_observations`
(`observed_at`/`retrieved_at` RFC 3339, `previous_close_minor` in the
shared ×10000 scale, `provider_key` NULL on ETL/manual rows — the partial
unique index makes the refresh upsert idempotent while the ETL's wholesale
re-sync and the manual entries coexist via SQLite's multiple-NULLs).
`xmoney-application/src/quotes.rs` is the transport-neutral refresh
service: TTL cache, per-listing rate limit, in-flight dedupe, staleness
flag, provider failure carrying the last valid quote, history backfill
through the same route, FX on demand. Its windows are the
`XMONEY_QUOTE_TTL_SECS` / `XMONEY_QUOTE_RATE_LIMIT_SECS` /
`XMONEY_QUOTE_STALE_SECS` env family (defaults 300 / 60 / 86400 s), read
identically by the API and the desktop host. Contracts in lockstep: the
REST routes and the Tauri commands call the same service functions (the
desktop command table stands at **86 ↔ 86**).

### T05 — the portfolio dashboard (issue #8)

The `/portfolio` page: summary cards (market value, remaining invested
cost, unrealised gain and its **cost-weighted** percentage, the daily
quote-change card), the comparable-positions chip whenever the valuation
is partial, the quote strip (provider name, freshness counts, the offline
note, the manual/60 s auto-refresh toggle and the refresh button with its
counted snackbar), the history chart (T06) with the period pills and the
account scope, and the holdings table — filters, search, sort, the
expanded row (registry identity, lots, transaction history, the provider
listing mapping with its create/edit/delete dialog), per-row quote chips
(fresh/stale/missing with the date) and the cost-weighted totals row.
View preferences persist through the ADR-017 port.

### T06 — history charts (issue #9, ADR-032)

`GET /owned/portfolio/history?to=&from=&account=` rebuilds the grid: the
range's endpoint dates ∪ every security-transaction date (kept whole — a
transaction moves the holdings) ∪ every observation date, thinned
deterministically under a 240-point cap (newest kept); each point replays
the T02 holdings **at that date**. The honest shape: null = unvaluable
(never an invented zero), an empty portfolio is `Some(0)`, `comparable` =
value ∧ cost ∧ converted value present, `complete` = comparable ==
positions. The maximum period omits `from` end-to-end: persistence resolves
the ledger's coverage start (MIN of the security-transaction and
observation dates, falling back to `to`) and the response's `from` is
always the resolved date. The frontend renders it as the dashboard's
line chart (market value vs invested cost, 8 period presets — the issue's
compact codes 1W/1M/3M/6M/YTD/1Y/5Y/Max, persisted with a membership
validator) with a table twin, and the investments page's per-security
history section gains the coverage chart over the same grid with the gaps
note. Buy/sell markers ride the series where the transactions say so.

## 3. The provider decision (ADR-031, user-approved)

The audit left the provider open; the PoC (plan §5) compared the
keyless candidates and the user chose **Milano Finanza** ("Puoi vedere
milanofinanza" → approved). Motivations, in order:

1. **No key, no registration**: the chart endpoints answer anonymously —
   a clean install gets quotes on the first refresh (the epic's
   offline-first criterion only needs the last quotes cached).
2. **Depth**: ~1300 daily bars per instrument ≈ 5 years — enough for the
   5Y/Max periods; the intraday endpoint covers the daily-change card.
3. **Coverage**: the Borsa Italiana listino (399 stocks + 22 indices)
   bundled as the registry; the MIBTEL/MIB30 indices are **not** in the
   listino and need a manual listing (documented, not hidden).
4. **FX**: Milano Finanza serves none → **Frankfurter** (ECB) for the
   historical rates; the two adapters sit behind the same port, so the
   choice is per-capability, not per-provider.

Licence/delay/rate-limit posture: the endpoints are the public chart
service (no published SLA) — the refresh service's rate limit (60 s per
listing) and TTL cache (300 s) are the politeness budget, and the status
endpoint reports the staleness rather than hiding it.

## 4. Offline, manual and failure behaviour

- Offline or failed provider: the refresh carries the last recorded quote
  **with its date and source**; the dashboard shows the staleness counts
  (`3 aggiornate · 4 vecchie · 2 senza prezzo`) and the quote chips keep
  date + provider. Nothing is invented.
- Manual entries: `POST /owned/price-observations` (NULL provider) and
  the listing dialog keep working with no network — the manual path is
  the acceptance flow on a clean install where the source ledger's
  quantities are zero.
- Refresh never touches the accounting: quotes land in
  `price_observations`; transactions/lots are read-only for the provider.

## 5. The test matrix (executed results)

Deterministic fixtures only (the synthetic `money_test` family); real-data
runs assert shapes. Executed on the Jetson (Docker-only) on 2026-12-29:

| Suite | Command | Result |
|---|---|---|
| Rust workspace (unit + integration) | `cargo test --workspace --no-fail-fast` (rust:1-bookworm) | **207 green** — api 44, application 20, core 43, import 18, marketdata 19, persistence 38 + etl 8 + integration 17 |
| Desktop workspace (Tauri host) | `cargo test` (rust:1-bookworm + webkit/gtk libs, `xmone-desktop-target` volume) | **8 green** (paths/bootstrap unit tests; the Tauri runtime itself is CI's) |
| Angular unit | `npx ng test` (node:22) | **319 green** (30 files) |
| Production build | `npx ng build` | **ok** — known warnings only (initial bundle 707.41 kB > 600 kB warn, pre-existing; `portfolio.component.scss` 7.63 kB compiled vs 4 kB warn / 8 kB error, accepted — the gallery precedent) |
| E2E (clean volumes) | `bash scripts/e2e.sh` (wipes the four stateful volumes, rebuilds the e2e image, runs the suite, restores the real-source baseline) | **57/57** (2.2 m) |
| Smoke | `bash scripts/smoke.sh` | **97/97**, source SHA-256 unchanged (`ec0e54ce…67c9`) |
| Version lockstep | `bash scripts/check-version.sh` | **ok** 0.1.0 across the four manifests |
| Windows/Tauri artifacts | `windows.yml` (dispatch-only) | **not run here** — stated as such (no false success); the command table parity (86 ↔ 86) and the desktop unit tests are the local evidence |

Acceptance-criterion mapping (each row executed, none skipped):

| Epic criterion | Pinned by | Result |
|---|---|---|
| Positions reconcile with the ledger (lots, partial/full sales, transfers, no duplicates) | core `portfolio.rs` 12 tests (`pinned_example_cost_basis`, `partial_sell_consumes_oldest_lot_first`, `full_sell_closes_lot_and_realises_gain_or_loss`, `transfer_moves_lot_preserving_cost_and_lineage`, `transfer_shortfall_is_counted`, `partial_transfer_splits_the_lot`, `fees_fold_into_basis_and_net_proceeds`, `as_of_cuts_future_events_and_undated_events_always_replay`, `zero_quantity_events_are_noops`, `oversell_flags_short_sells`, `sales_are_keyed_per_security_and_account`, `replay_is_deterministic`); persistence `holdings_*` 4; api `owned_holdings_flow` | green |
| Fixed precision; gain % cost-weighted | minor-units integers (×10000) end-to-end; `unrealised_pct = gain / cost × 100`; the dashboard totals sum bases, never percentages | green |
| Quote provenance explicit (timestamp, currency, source, delay, missing) | migration 0011 columns; `quote_status` fresh/stale/missing; the chips carry date + provider; `owned_quote_status_reads_the_latest` | green |
| Refresh deduplicated, never modifies accounting | `quotes.rs` 9 tests (TTL cache, rate limit, concurrent dedupe, failure carries last valid, backfill, FX, env config); the refresh writes only observations | green |
| Historical valuation replays actual holdings at every date; FX convention | the six `portfolio_history_*` pins (reconstruction of bought-later/partially-sold holdings, honest empty zero, account scope, historical FX, range validation, MAX anchoring at the coverage start) + api `owned_portfolio_history_endpoint` + smoke | green |
| Market-value change ≠ performance | the chart's second series is the invested cost; the gain card separates realised (ledger) from unrealised (valuation) | green (by construction + the shape tests) |
| Clean/empty ledger, graceful offline | sourceless routers (`sourceless_app`), the fake provider's empty/offline knobs, the empty-portfolio `Some(0)` history pin | green |
| Both editions | REST (api tests, smoke, e2e) and Tauri-IPC (86-command lockstep, desktop tests); the provider wiring is the same service in `main.rs` and `setup.rs` | green (Windows runtime = CI) |
| Deterministic tests + docs + migration/rollback notes | this report, [xmoney-schema.md](../database/xmoney-schema.md) §13–14, [functional-coverage.md](../functional-coverage.md), [ROADMAP.md](../ROADMAP.md), ADR-030/031/032 | this commit |

**Explicit gaps** (declared, not hidden):

- **XIRR/TWR and the benchmark** stay deferred (ADR-023's residual scope):
  the flows exist (`investment_details`) but the metrics are
  demonstration-grade on 2 investment transactions.
- **OHLC/volume** are not carried: the adapter consumes daily closes; the
  source's OHLC columns (`SP`) stay uninterpreted.
- **Post-euro historical FX** is a source gap (`CRNC_EXCHG` fixed
  pre-euro rates): the valuation flags `fx_missing`/best-effort; Frankfurter
  answers on-demand rates but the owned `fx_rates` family remains ETL-only.
- **MIBTEL/MIB30** need a manual listing (absent from the listino).
- **Windows runtime** unverified on this machine (aarch64 Linux): the
  dispatch-only CI workflow is the evidence path; nothing claims otherwise.
- **E2E volume accumulation**: the suite's rows grow across runs, so the
  assertions are shape-based; the clean-install runner (`scripts/e2e.sh`)
  is the reset.

## 6. Migration & rollback guidance

- `0011_market_data` is **additive** (one new table + four ALTERed
  columns + two indexes): no rebuild, no FK re-resolution, no data rewrite
  — the append-only migration catalogue's cheapest case. The schema probes
  (owned.rs tests, `api.rs owned_info_endpoint`, `smoke.sh`, e2e) moved
  10 → 11 together, per the recurring trap.
- **Rollback** has no down-migration (the catalogue is append-only by
  design): restore a pre-migration backup (`/backups`, Task 014) and the
  migrations re-run on the next open; or drop the volumes
  (`docker compose down -v`) for a clean re-ETL. The ETL's re-run policy
  leaves the provider columns untouched on re-runs (same policy as
  `status`, ADR-018), so a re-ETL never rewrites refresh provenance.
- Both editions migrate the **owned** database only; the Money source
  export stays immutable and gitignored (the source SHA-256 pin in the
  smoke run is the contract).

## 7. Screenshots (synthetic data only)

`docs/ui-ux/screenshots/` (gitignored — local captures, never committed
financial data): `portfolio-light.png` and `portfolio-dark.png` (the
dashboard, full page: summary cards with the comparable chip, quote
strip, the shaped 6M chart over the synthetic price path, filters,
holdings table with quote chips and the cost-weighted totals row),
`portfolio-mobile.png` (phone viewport, full page) and
`investments-chart.png` (the per-security history chart on the synthetic
observations, gaps note + table twin). The seed lives in
`tests/e2e/capture.mjs` (`seedSynthetic`: the path over the comparable
securities — a cost-less row would never move the chart's total); recapture
with the command in [ui-ux/README.md](../ui-ux/README.md).

## 8. What a reviewer should look at first

1. `xmoney-core/src/portfolio.rs` — the replay is the epic's numeric
   heart; its twelve tests are the contract.
2. The history grid's thinning and the MAX anchoring
   (`xmoney-persistence` `portfolio_history_*`) — the "honest shape" rules
   live there.
3. `xmoney-application/src/quotes.rs` — the transport-neutral refresh
   service both editions call (the same family as Task 013's
   blocking-pool twins).
4. Migration `0011_market_data.sql` — the idempotency keys (the listings
   unique index, the provider partial index) are the design.