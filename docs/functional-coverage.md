# Functional coverage matrix — Microsoft Money ↔ XMoney

**Phase:** analysis only — no new functionality implemented in this pass.
**Date:** 2026-12-25.
**Reference inputs:** `docs/reference/xmoney-money-reference/` — the
functional guide (v2.0), the functional addendum, the visual catalog
(49 figures) and the image manifest (`image-sources.tsv`, 49 images with
provenance and SHA-256). All four documents were read in full; all 49
screens were analysed in three batches (20 + 20 + 9) and cross-checked
against the catalog observations (§8).
**Implementation baseline:** Tasks 001–003 (commits `6f0f97b`, `41352fb`,
`24362cf`, `7c2e814`): read-only source API, typed domain model +
`/api/v1/domain/...`, the XMoney-owned writable schema +
`/api/v1/owned/info`, and the three-page Angular app (Overview, Database
Explorer, Settings).

Feature IDs (`ACC-…`, `TRX-…`, `REC-…`, `INV-…`, `PFM-…`, `SEC-…`,
`PRC-…`, `VAL-…`, `PER-…`, `REP-…`, `BIL-…`, `BUD-…`) and evidence
grades (A/B/C/X) follow the reference guide. Figure numbers refer to the
guide and the visual catalog.

## 1. Method

For every functional area of the reference:

1. the documented Money behaviour (with evidence grade and figures);
2. the **source data** that actually backs it in `data/money.sqlite`
   (table, row count, populated-or-empty verdict verified during
   Tasks 001–003);
3. what **XMoney has today** — typed domain API, owned-schema table,
   dedicated UI page;
4. the resulting **coverage level** and the gap, mapped to a roadmap
   task.

The 49 screens were used as behavioural evidence only (the reference
README forbids treating them as assets to copy); the Angular interface
stays modern, simple and original.

## 2. Coverage levels

| Level | Meaning |
|---|---|
| **L3 — full** | typed API + owned-schema table + dedicated UI page |
| **L2 — API+schema** | typed domain API **and** owned-schema table; UI still generic (Explorer only) |
| **L1 — API** | typed domain API only (no owned-schema table yet) |
| **L0 — data** | present in the source DB (browsable in the Explorer, possibly via a shipped view); no domain API |
| **L– — none** | not implemented; source data empty or too thin |

**Why L3 is scarce:** the shell (Task 005 — sidebar, breadcrumbs,
themes, design system) ships, and four *financial* pages have arrived:
Task 006 (accounts: owned write path + dedicated `/accounts` page —
ACC-001/002 reach L3), Task 007 (the transaction register: owned
status + splits write path + filters/pagination + the transfer
counterpart link — TRX-001…004 reach L3), Task 008 (categories, payees
& SIC mappings — TRX-003) and Task 009 (the `/reports` page + the
overview financial card — REP-001/002/003 partially, see Matrix C).
Task 010 shipped the **Scadenzario** (`/schedule`: recurrence rules,
occurrences and the cash-flow projection — BIL-001/002 reach L3) and
Task 011 the **Budget** page (plan-vs-actual over the owned budget
write path — BUD-001 reaches L3) and Task 012 the **Investimenti**
page (as-of portfolio valuation, watchlist, price history —
INV-001/PFM-001 reach L3). With Task 012 **every nav section is a real
page** (the placeholder component is kept only as a fallback, per the
accounts/transactions precedent). Task 013 adds the password gate
(ADR-024: env-enabled single-user auth, stateless HMAC sessions, the
login page and the shell logout) — no nav section, no schema change;
Task 014 (backup & restore — the Settings «Backup» card: list, run,
D11 restore) likewise adds no nav section and no schema change.
The financial pages arrive with Tasks 006–012, which is exactly the
scope this matrix sizes — on the shell and design system Task 005
delivered ([docs/ui-ux/](ui-ux/README.md)).

## 3. Source-data availability (the coverage constraint)

Verified facts about `data/money.sqlite` (SHA-256 `ec0e54ce…4ee167c9`):

| Area | Source | Rows | Populated? |
|---|---|---|---|
| Accounts | `ACCT` (+`XACCT` sentinel, `FI`) | 67 | **Yes** — type enum `at`: 63×0, 1×2, 3×5 (uninterpreted in the dictionary); balances must come from `TRN` |
| Transactions | `TRN` | 12,988 | **Yes** — the heart of the file; `dtCleared` empty on every row; `frq` set (≠ −1) on 29 rows; `htrnSrc` non-null on 59 |
| Transfers | `TRN_XFER` | 726 | **Yes** — pair-clean (726/726/0 duplicates/0 orphans) |
| Categories | `CAT` | 346 | **Yes** — 344 with a parent (`hcatParent`, `nLevel`, `fTax`) |
| Payees | `PAY` | 203 | **Yes** — `fHidden` seeds `payees.hidden` (ETL re-run monotonic) |
| SIC mappings | `SIC` | 127 | **Yes** — sic → `hcat`; every `hcat` resolvable in `CAT` (owned `sic_codes` since migration 0005) |
| Currencies | `CRNC` (+`CNTRY` 43) | 44 | **Yes** — ITL/EUR are the currencies used |
| Budgets | `BGT` / `BGT_ITM` | 1 / 5 | **Sparse** — no budget amounts; items: monthly 0, occasional 310.0 |
| Securities | `SEC` (+`v_TITOLI`) | 64 | **Yes** — 65 columns incl. watch-list (`fWatch`), CUSIP (`mCusip`), maturity, coupon (`dIntRate`), rating |
| Positions | `SOQ` | 4 | **Thin** — quantity per account |
| Price history | `SP` (+`v_PREZZI_TITOLI`) | 12 | **Thin** — date/price/OHLC/volume/source per observation |
| Investment detail | `TRN_INV` | 2 | **Thin** — price/qty/lot/commission per investment transaction |
| FX history | `CRNC_EXCHG` | 11 | **Thin** — fixed rates effective 2001-01-10 (pre-euro window incl. ITL 1936.27) |
| Lots / splits / investment events | `LOT`, `LSTEP`, `SEC_SPLIT`, `IVTY`, `TRN_SPLIT` | 0 | **Empty** |
| Bills / recurring | `PMT`, `AUTO` | 0 | **Empty** (recurrence metadata lives partially in `TRN.frq`/`fDefPmt`/`fDefBillAmt`/`fDefBillDate`/`cpmtsRemaining`) |
| Statements / invoices / online | `STMT`, `TRN_INVOICE`, `TRN_OL`, online-service tables | 0 | **Empty** |
| Shipped views | `v_SALDI_CONTO`, `v_RENDCONTO_ANNUALE`, `v_TRN`, `v_TRN_XFER`, `v_TITOLI`, `v_PREZZI_TITOLI` | — | Money's own report layer; balances/annuals are authoritative |

**Consequence.** The P0 banking spine (accounts, transactions,
transfers, categories, payees, currencies) has **rich** source data.
The P0 investment/valuation scope (portfolio value at a date, XIRR,
price history, lots) is **best-effort** over 64 securities / 4 positions
/ 12 price observations / 2 investment transactions — the reference
addendum §5 and the ROADMAP already flag this. Bills and planning have
essentially **no** source data: XMoney must define the model itself
(Task 010).

## 4. Matrix A — checking accounts & transactions (P0)

| ID | Money behaviour (evidence) | Source data | XMoney today | Level | Gap → task |
|---|---|---|---|---|---|
| ACC-001 | Account creation & classification: bank/credit/investment distinction, institution, currency, open/close, non-destructive close (figs 2, 10; X-spec in guide) | `ACCT` 67 rows, 104 columns; type enum uninterpreted | **Owned write path (Task 006)**: `account_kind`/`institution`/`closed_on` (migration 0002, `ACCT.at`/`FI` seeded); `GET/POST /owned/accounts`, `PATCH …/{id}`, `POST …/{id}/close\|reopen`; `/accounts` page (create/edit dialog, non-destructive close, search, hide-closed) | **L3** (full stack) | Remaining: statement/as-of-date bank balance → 012 |
| ACC-002 | Account list with grouped subtotals, bank vs reconciled balance, update state, items to review (figs 3, 9, 16) | `ACCT` + `v_SALDI_CONTO` (authoritative balances) | `/accounts` page groups by kind with **per-currency subtotals** computed from the owned ledger (balances never stored); provenance badge (migrated vs XMoney-created) | **L3** (grouped subtotals) | As-of-date balances, statement-vs-registered distinction → 012 |
| TRX-001 | Essential register: chronological list, date/reference/payee/category/amount, sorting, period range, statement summary (fig 4) | `TRN` 12,988 | `GET /domain/transactions` (Explorer); **`/transactions` page (Task 007)**: `GET /owned/transactions` with account/category/payee/status/date-range/memo filters, pagination (50/page), stable ordering incl. NULL dates last | **L3** (essential register) | Running balance column, statement summary → 012; configurable columns shipped (drag-reorder, persisted — Task 007 follow-up) |
| TRX-002 | Advanced register: grid with status, payments/deposits/saldo, contextual actions (split, recurring, find, move/copy) (fig 5) | `TRN` (+`dtCleared` empty, `frq` on 29 rows) | **Owned `transactions.status`** (migration 0003: uncleared/cleared/reconciled, `PATCH …/{id}/status` with confirm dialog); row actions menu (status + splits + **«Rendi ricorrente» deep link** to the schedule, Task 010); memo search | **L3** (status + contextual actions) | Edit-without-duplicates → later |
| TRX-003 | Splits (one total, N category shares), category hierarchy, payee directory (fig 5 action; M06 ch. 6) | `CAT` 346 hierarchical; `PAY` 203; `SIC` 127; `TRN_SPLIT` **0 rows** | **`transaction_splits` table + splits dialog** (Task 007, XMoney-native — source empty); **`/categories` page (Task 008)**: owned category tree (expand/collapse, name search, create/edit, delete-in-use 409), payee directory (`hidden` flag, persisted show-hidden toggle), read-only SIC mapping (`sic_codes`); `GET/POST/PATCH/DELETE /owned/categories|payees` + `GET /owned/sic-mappings` | **L3** (full stack) | Split editing of an existing transaction's main category → later |
| TRX-004 | One logical transfer, two atomic legs; FX/fees explicit (KB80453) | `TRN_XFER` 726 pair-clean; 5 foreign-currency `TRN` rows (`amtUser`/`lHcrncUser`) | `TransferPair`/`TransferLeg` + `GET /domain/transfers`; owned `transfers` table; **register shows the counterpart link** (`transfer: {transaction_id, account_name}` per leg — de-duplicated view of the pair) | **L3** (pair view) | Transfer-level FX/fee fields → later |
| REC-001 | Reconciliation session: opening/closing balance, select statement items, residual difference, explicit corrections (KB76422; fig 11 background) | `dtCleared` **empty on all 12,988 rows**; `STMT` 0 rows | **Status column shipped (migration 0003)** — the per-item cleared/reconciled marking a session needs; no session table yet | **L1** (status; no session) | `reconciliation_sessions` table + session UI (statement selection, residual difference) → a dedicated task |
| ACC-003 | Import with preview, account matching, dedupe, explicit confirmation (figs 11–16; addendum §1, tests I01–I06) | `papa.mny`→`money.sqlite` ETL already done (Task 001, Jackcess); `htrnSrc` non-null on 59 rows (original import source) | source DB complete; **owned DB populated** by the Task 004 ETL (idempotent upserts = dedupe, `EtlReport.ok` = explicit confirmation, reconciliation vs `v_SALDI_CONTO`/`v_RENDCONTO_ANNUALE`) | **L1** (data layer; no import preview UI) | QIF/OFX import + preview UI → later; `htrnSrc` provenance → not yet modelled |

## 5. Matrix B — securities, quotes & portfolio valuation (P0)

| ID | Money behaviour (evidence) | Source data | XMoney today | Level | Gap → task |
|---|---|---|---|---|---|
| INV-001 | Investing home: portfolio/brokerage/review/allocation entries; instrument vs deposit vs transaction vs quote vs cash separation (figs 6, 17) | `SEC` 64, `SOQ` 4, investment accounts inside `ACCT` | **Task 012**: owned `securities` + `positions` + `price_observations` + `fx_rates` (migration 0008, ADR-023); `GET /owned/securities|positions`; the `/investments` page separates registry, positions, quotes, transactions and cash-like groups | **L2/L3** (registry + positions + page) | Brokerage/allocation *entries* (per-instrument drill-down reports) → later |
| PFM-001 | Portfolio Manager: per-account groups, positions expandable to transactions/lots, last price + quantity + day change + market value + income/gain, totals reconciling with detail, quote-freshness indicator, watchlist excluded (figs 7, 8, 18, 19) | `SOQ` 4 positions; `TRN_INV` 2; prices `SP` 12 | **Task 012**: `GET /owned/portfolio?as_of=` — per-account groups (NULL-account group last), quote freshness badge (fresh/stale/missing, `STALE_QUOTE_DAYS` 30), market value + allocated cost + gain, converted column + subtotal/total with the `complete` flag; the `/investments` portfolio section with an as-of control. **EPIC #3 (T05)**: the dedicated **`/portfolio` dashboard** — holdings table (expandable to lots + transaction history), summary/quote strip, account scope, search + persisted view preferences, manual/60 s refresh | **L3** (full dashboard) | Day change (no second observation per day in the source) |
| SEC-001 | Instrument registry: internal id, ISIN/ticker, market/MIC, trading currency, instrument type, quote status; same action on several markets (guide) | `SEC` 65 columns: `szSymbol`, `mCusip`, `sct`/`cbt` (type, uninterpreted), `hcrnc`, `dtMaturity`, `dIntRate` (coupon), `rating`, `fWatch`, `fOLQuotes`, 52-week high/low | **Task 012**: the owned registry carries `watchlist`/`maturity_date`/`coupon_rate` (0008 ALTER; the watchlist section renders the 4 flagged rows); the registry table filters by search. **EPIC #3**: the **listing-vs-instrument split shipped** — `security_listings` (migration 0011) maps a security to a provider listing (MIC, quotation currency, provider keys); the bundled registry ships 427 listings (405 stocks — the 399-stock Borsa Italiana listino + 6 verified international stocks — and 22 indices) | **L3** (registry + listings + provider quotes) | `sct`/`cbt` type, rating stay uninterpreted (no semantic in the data) |
| INV-002 | Investment events table: buy/sell/dividend/reinvest/coupon/commission/split/transfer/maturity with quantity & cash effects (guide; M06, AM) | `TRN_INV` 2 rows (price/qty/lot/commission); `SEC_SPLIT`, `LOT`, `IVTY` **0** | **Task 012**: `investment_details` (price/quantity/commission/lot keyed on the transaction) + `GET /owned/investment-transactions?security=`; the `/investments` ledger section. **EPIC #3 (T02)**: the **FIFO lot model shipped** (ADR-030) — `GET /owned/holdings?as_of=` replays the ledger into dated lots (partial/full sales, transfers across accounts with lineage preserved, commissions folded into the cost basis); `GET /owned/holdings/{security_id}/lots?as_of=` exposes the lot history | **L3** (event modelling + lot replay) | Split events have no source rows (`SEC_SPLIT` empty; the cost CTE keeps the Σ(buy)−Σ(sell) invariant); specific-id lots out of scope (FIFO pinned by ADR-030) |
| PRC-001 | Three distinct functions: current quote; price history; personal position evolution. Quote fields: instrument+listing, observation time, trading date, price+currency, quote kind, provider, adjustment kind, imported_at, quality (figs 20, 48, 49) | `SP` 12 observations (date, price, OHLC, volume, `src`, `fClosing`); `v_PREZZI_TITOLI`; `SEC.dtLastHistQuote`/`fGetHistQuotes`/`fOLQuotes` flags | **Task 012**: `price_observations` (provider `src` verbatim) + `GET /owned/price-observations` (security/from/to filters) + manual entries (`POST`, NULL provider) and the history section of `/investments`; the valuation reads the **current quote** function. **EPIC #3 (T03/T04)**: the **`MarketDataProvider` port shipped** — Milano Finanza quotes + Frankfurter FX (ADR-031), refresh service with TTL cache / per-listing rate limit / dedupe / staleness flag, provider provenance columns on `price_observations` (migration 0011: `observed_at`/`retrieved_at`/`previous_close_minor`/`provider_key`), `GET /owned/quotes/status` + `POST /owned/quotes/history` (backfill) + `GET /owned/quotes/fx`; offline the last quotes stay served **with their dates** | **L3** (provider + provenance + backfill) | OHLC/volume columns not carried (MF daily closes suffice for the valuation and the charts) |
| VAL-001 | Value at a date: replay events, last-valid-quote fallback, coherent historical FX, no future prices, provenance/quality, deterministic recompute (KB316904) | needs positions + prices + FX; `CRNC_EXCHG` = 11 **fixed pre-euro** rates only | **Task 012**: `PORTFOLIO_SELECT` — last observation ≤ `as_of` (never future), last-valid FX rate ≤ `as_of` (direct divide / reversed multiply), `fx_missing` flag, `complete` flag (missing quote ≠ zero); pinned by `owned_investment_flow` (T05/T06/T10/T11). **EPIC #3 (T02/T06)**: event *replay* shipped — `GET /owned/portfolio/history` rebuilds the grid by replaying the FIFO holdings **at every date** (ADR-032: transaction dates kept whole, observation dates thinned deterministically under a 240-point cap; null = unvaluable, never an invented zero; MAX anchors at the ledger's coverage start) | **L3** (deterministic as-of engine + history) | Post-euro FX history is a source **gap** (T11 best-effort, flagged; the Frankfurter provider now supplies on-demand rates) |
| PER-001 | Gain vs % gain: unrealised (value − residual cost), realised (net proceeds − cost of sold lots), income, costs, total (KB181754) | `TRN_INV` 2; `SOQ.dQty`; no lot allocations (`LOT` 0) | **Task 012**: unrealised gain = value − cost, cost = Σ(buy) − Σ(sell) allocated **proportionally by quantity** across the security's positions (zero total quantity → null cost; the real `SOQ` is all 0.0). **EPIC #3 (T02/T05)**: the lot model gives the **cost-weighted** basis per holding (`GET /owned/holdings` — residual cost after FIFO partial sales, commissions folded in; cumulative **realised** gains per (security, account); unrealised gain + gain % per position); the `/portfolio` dashboard totals cost-weighted (a sum of bases, never a mean of percentages) | **L3** (unrealised + realised, cost-weighted) | Income/dividend reports aggregate the event ledger; the dedicated report pages stay out of scope |
| PER-002 | Annualised return: daily IRR, 365-day compounding, explicit handling of no/multiple roots (KB131664); XIRR vs TWR vs simple | flows derivable from investment transactions (thin) | nothing typed — **deferred** (ADR-023: with 2 investment transactions the metric is demonstration-only) | **L–** | the lot model now exists (EPIC #3) but XIRR/TWR stay deferred (epic out-of-scope); the flows exist (`investment_details`) |

## 6. Matrix C — reports (REP-001…008)

Evidence: figs 23–26 (report catalogues), guide §6, addendum §3. Money
ships its own report layer as views; XMoney reports must reuse the same
domain services so report totals reconcile with the register/portfolio.

| ID | Report (X-spec) | Source today | XMoney today | Level | Gap → task |
|---|---|---|---|---|---|
| REP-001 | Account balance & history (account, currency, period) | `v_SALDI_CONTO` (authoritative) | computed balances in `GET /domain/accounts` + `GET /owned/accounts`; **the `/reports` page (Task 009)** lists every owned account with its kind and computed balance | L2→L3 (balances UI) | Balance-history series → later |
| REP-002 | Transactions (account, category, payee, period) | `TRN`/`v_TRN` | `GET /domain/transactions` with exactly these filters; **`GET /owned/reports/annual`** (Task 009): per-year income/expense/net with `v_RENDCONTO_ANNUALE`-parity exclusions | L2 (annual aggregation) | Per-category aggregations, period comparison, drill-down UI → later |
| REP-003 | Net worth (date, included accounts, currency) | `ACCT` + `TRN`; FX thin | **best-effort portfolio total** on `/reports` (Task 009): the sum of the investment-kind balances, unconverted; the as-of portfolio valuation (Task 012) adds the converted total with the `complete` flag | L1→L2 (as-of valuation) | Full net-worth engine over every account → later |
| REP-004 | Positions & current value (deposit, security, currency, date) | `SOQ` 4, `SP` 12 | **Task 012**: `GET /owned/portfolio?as_of=` + the `/investments` portfolio section (per-account groups, value/cost/gain in the security currency + the converted column). **EPIC #3 (T05)**: the `/portfolio` dashboard drills a position down to its **lots and transaction history** | L3 | — |
| REP-005 | Single-instrument price history (market, period, frequency) | `SP`/`v_PREZZI_TITOLI` | **Task 012**: `GET /owned/price-observations` (security/from/to) + the history section with the security selector and manual entries. **EPIC #3 (T06)**: the investments history section renders a **line chart** (gaps note + table twin); the provider backfills real closes (`POST /owned/quotes/history`) | L3 | Frequency resampling beyond the stored daily cadence |
| REP-006 | Portfolio value history (date, account, base currency) | needs positions+prices+FX | **EPIC #3 (T06)**: `GET /owned/portfolio/history?to=&from=&account=` — the reconstructed grid (replayed holdings at every date, 8 period presets incl. Max anchored at the coverage start), rendered by the `/portfolio` dashboard's line chart with a table twin | L3 | — |
| REP-007 | Income / gains (security, account, period, method) | `TRN_INV`, dividends inside `TRN` | unrealised gain per position (Task 012); `GET /owned/investment-transactions` exposes the event ledger; **EPIC #3 (T02)**: cumulative **realised** gains per (security, account) from the FIFO lot replay | L2/L3 | A dedicated income/gains report page |
| REP-008 | Performance & benchmark comparison (period, benchmark, methodology) | fig 48 semantics: normalised % change, two selectors (investment + index), three-series legend | nothing typed | L– | Benchmark series absent from source (indices live in `SEC` as watch-list rows) — deferred (ADR-023) |

Reports must expose methodology, filters, timestamp and completeness
state, and drill down to source transactions (guide §6). Task 009
shipped the first building blocks — the annual result (validated
against `v_RENDCONTO_ANNUALE`), the account-balances table and the
best-effort portfolio total; Task 012 shipped REP-004/REP-005 (the
as-of portfolio valuation and the per-instrument price history) and
advanced REP-003/REP-007. The Explorer already reaches every
underlying table and view, so no Money datum is *invisible* today.

## 7. Matrix D — bills, budgets, planning, dashboard, settings, editions

| ID | Money behaviour (evidence) | Source data | XMoney today | Level | Gap → task |
|---|---|---|---|---|---|
| BIL-001 | Recurring rule vs occurrence vs actual transaction; change one occurrence without touching others; confirm once; handle missed payments (figs 28–30; addendum §4) | `PMT`/`AUTO` **0 rows**; recurrence metadata inside `TRN` (`frq` ≠ −1 on 29 rows, `fDefBillAmt`/`fDefBillDate`/`cpmtsRemaining`) | **Recurrence model (Task 010)**: migration `0006_recurrences` (`recurrences` / `recurrence_occurrences`, ADR-021) — rule vs due date vs recorded transaction; occurrences join the rule (a rule edit propagates, one occurrence changes alone); ETL backfill of the 24 TRN families; lazily materialised grid (−60 d lookback keeps missed payments visible); `/schedule` page (rules, pause/resume, record/skip/move, register deep link) | **L3** (full stack) | Reminders/alerts on due dates → 013 era |
| BIL-002 | Cash-flow projection: balance-at-date + scheduled flows, no double counting, actual vs projected distinguished (fig 27) | same | **`GET /owned/projection` + the schedule page's projection card (Task 010)**: opening balance at the window start + pending occurrences; recorded/plain transactions fold into one aggregate row (no double counting) | **L3** (per-account projection) | Multi-account horizon projection → later |
| BUD-001 | Budget plan vs actual per category/period, versions, variances (figs 31–34, 46) | `BGT` 1 (no amounts) / `BGT_ITM` 5 (monthly 0, occasional 310.0) | **Owned budget write path (Task 011)**: migration `0007_budgets_write` (nullable `source_id`, `CHECK … >= 0` on both amounts), `GET/POST /owned/budgets`, `PATCH/DELETE …/{id}`, `GET …/{id}/variance` (planned = monthly × months + occasional; actual = the category ledger sum inside the period; no category roll-up — ADR-022), plan-line write path; ETL seeds the one source budget (`BGT`) once and re-syncs `BGT_ITM` lines wholesale; **`/budget` page**: budget selector, plan-vs-actual table with totals, period note, create/edit dialogs | **L3** (full stack) | Plan **versioning** (Money's multi-version model) out of scope — one budget, one plan |
| HOME | My Money dashboard: favourite accounts, reminders, spending chart, customizable layout (figs 1, 38–40) | all of the above | Overview page = **infrastructure** dashboard (health, database facts, checksum) **plus the financial summary card (Task 009)**: latest-year income/expenses/net, best-effort portfolio total, deep link to `/reports` | partial | Favourite accounts, reminders, spending chart, customizable layout → 012+ |
| ALERTS | Alerts centre: channels, quiet times, FYI rules, newsletters (figs 37, 41, 47) | `ADV`/online tables empty | nothing | **L–** | Rule-based internal alerts (due dates, anomalies) → 013 era |
| SETTINGS | Settings index: accounts, alerts, backup, bills, budget, categories, home page, investment (FIFO…), online services (figs 42, 43) | — | Settings page = language/theme/version + the backup card (Task 014: list, run, D11 restore of the owned database) | partial | Backup/restore implemented (ADR-025); per-scope preference stores and per-feature settings remain |
| CREDIT | Credit centre: debt-reduction planner, purchase simulator (fig 44) | debt-plan flag `fDebtPlan` on `TRN`; no dedicated tables | nothing | **L–** | Edition-specific (US); P2 — optional |
| INVOICE | Invoices & receivables (Home & Business) (fig 45) | `TRN_INVOICE` 0 | nothing | **L–** | Business edition only — out of initial scope |
| TAX | US tax tools (fig 47) | `TAXLINE`/`TMI` unused | nothing | **L–** | Italian fiscal rules to be designed separately — out of scope |
| PLANNER | Lifetime planner / projections (figs 35, 36) | `PROJ` unused | nothing | **L–** | P2 — simulation isolated from the register |
| EXPORT | Export commands from the account list (fig 9) | — | Explorer displays records (JSON); no CSV export | **L–** | Table/chart export from the report results → 012 |

## 8. Screen analysis (49 images, three batches)

All 49 screens were read individually and cross-checked against the
visual-catalog observations. Batch summaries follow; per-figure detail
lives in the catalog itself.

### Batch 1 — figures 1–20 (home, accounts, register, portfolio)

Confirms the account-list semantics (ACC-002): figs 3, 9 and 16 show
collapsible groups with **subtotals and a single grand total**, columns
*Last Updated / To Review / Bank Balance / Adj. Balance*, per-account
service state ("Provide sign-in information") and provider attribution —
"To Review" is the imported-unreviewed queue. Register semantics (TRX-001/002):
fig 4 shows the **Statement ± Adjustments = Adjusted Balance** triad with
*Cleared Transactions* grouping (the reconciliation data model, even
though `dtCleared` is empty in the source); fig 5 shows the advanced grid
with a **C (cleared) column**, dual ending balances and the contextual
menu (Split / Make Recurring / Copy-to-Account / Find-a-Transaction).
Import flow (ACC-003, REC-001): figs 11–16 evidence the 60-day match
window, download-window and update-frequency settings, overwrite-dates and
payee-name policies, the reconciled-(R) flag defaulting **off**, and the
identify/match flow with a "do not ask" decision memory. Portfolio
(PFM-001, PRC-001): figs 7, 8, 18, 19 evidence Symbol/Name/Last Price/
Quantity/Change/Market Value/Income/Gain columns, per-group *Total
Account Value* vs *Grand Total*, the bottom bar (Change / Market Value /
Return), the **As-of** control (fig 17's dated "Value on 6/21/2006"
column next to Current Value is direct VAL-001 evidence), the
*Contributions* vs market-value separation, watchlist groups carrying
indices with no quantity, and — resolving the catalog's open question —
**multi-currency cash rows (JPY/USD/GBP) inside portfolio groups** in
the Japanese edition. Quote freshness is a first-class citizen:
"Quotes delayed at least 20 minutes", *Last Updated* stamps and "unch"
vs numeric change everywhere. Catalog enrichments: exact column headers,
alphabet bank filter + "not listed" escape hatch (fig 2), per-institution
"To Do" column (fig 13), the per-account 60-day default (fig 12).

### Batch 2 — figures 21–40 (investing, reports, cash flow, budget, planner, dashboard)

Investing home and market tools (figs 21, 22): MSN-embedded web content —
indexes, intraday % chart, index futures, bond yields, exchange rates;
Stock Research with screener/wizard/SEC filings. Report families (figs
23–26): six stable groups — *income & expenses, assets & liabilities,
investment, taxes, comparison, monthly* — plus an essential-vs-advanced
mode toggle over the same data (fig 25) and a chart report with
date-range filter and hierarchical category legend plus over-budget
icons (fig 26); fig 24 adds the **loan family** (loan terms,
amortization, loan interest). Cash flow (figs 27–30): per-account
forecast bounded by a time period, composed of scheduled recurrences
**plus manually added one-time items**, with starting/ending balance
totals, occurrence-level overdue counting ("1 occurrence past due") and
*Skip* operating on occurrences; recording a payment creates exactly one
register transaction — the template/occurrence/transaction trichotomy
BIL-001 needs. Budget (figs 31–34): 4-page wizard with income-basis
choice and an explicit % heuristic; the working budget plans as **% of
income** with Unallocated rows and budget lines that are transfers into
investment accounts. Planner (figs 35, 36): current plan vs a **dated
baseline**, inflation toggle, multi-decade horizon. Dashboard
(figs 38–40): named module inventory with add/remove and positional
moves, task-picker customization, per-panel collapse, localized formats
and explicit empty states instead of silent zeros.

### Batch 3 — figures 41–49 (alerts, settings, credit/tax tools, quotes)

Alerts centre (fig 41): channels, quiet times, FYI rules. Settings
(figs 42, 43): the Money 2007 settings index and the Sunset settings +
business information. Credit centre (fig 44): debt-reduction planner
(payment, balance, interest, payoff date) plus a purchase simulator.
Fig 45: accounts-receivable columns. Budget wizard type names (fig 46):
*Savings and Spending Budget* vs *Essential Budget*. Tax tools (fig 47):
Tax Estimator, Schedule C, Deduction Finder, Withholding Estimator,
Capital Gains Estimator. **Fig 48** — the REP-008 benchmark semantics:
"Price History" over 7/22/2003–7/22/2004 with a **% change Y axis
(−40%…40%)** and three series (investment / NASDAQ Composite / 3COM) via
two selectors, "Compare with Investment" and "Compare with Index".
**Fig 49** — the quote-download menu: *Update prices now*, *Update
prices manually…*, *Pick quotes to download…*, *Update automatically
(every 5 minutes)* — the four provider interactions PRC-001's
`MarketDataProvider` port must cover.

### Cross-check verdict

The catalog's 41 observations (figs 9–49) plus the guide's 8 (figs 1–8)
are **substantially accurate**. Two observations were corrected against
the pixels: fig 34 shows **plan-entry boxes, not progress bars** (the
bars belong to fig 26), and fig 36's Japanese planner chart is a
**per-year bar snapshot, not a time-series line**. Everything else was
confirmed, with the enrichments listed per batch (exact column headers,
menu items, chart semantics, edition markers and the multi-currency-cash
finding) added to the catalog's observations.

## 9. Acceptance-test mapping (reference §6, addendum §1/§2.3)

| Ref | Scenario | Covered today by | Verdict |
|---|---|---|---|
| T01 | 1000 − 120 + 300 = 1180 | balance-from-`TRN` invariant pinned by persistence tests (synthetic fixture) | equivalent evidence exists |
| T02 | transfer 200 between accounts | `TRN_XFER` pair-clean verification (726/726/0/0) + `TransferPair` API tests | equivalent evidence exists |
| T03 | split 80+40 = 120 | — | 006 |
| T04 | statement differs by 10 → explicit difference | — | reconciliation session (status column shipped in 007; session later) |
| T05 | 10 @ 20, quote 24 → value 240, gain 40 | **Task 012**: `owned_investment_flow` — the fixture's 10-share position values at 240 with the allocated cost 10 and gain 230 (the fixture's cost basis); a future-dated quote never appears (`as_of=2026-01-01` → missing) | covered (fixture-exact) |
| T06 | stale quote on day 2 → last valid + date shown | **Task 012**: the 2020 bond quote stays `stale` at any later `as_of` — value stands, the quote's **date and provider travel with the figure** (the page renders them) | covered |
| T07 | partial lot sale | **EPIC #3 (T02)**: the FIFO lot replay models dated lots with partial/full sales, commissions folded into the cost basis — pinned by `partial_sell_consumes_oldest_lot_first` and `full_sell_closes_lot_and_realises_gain_or_loss` (`xmoney-core`); `GET /owned/holdings/{security_id}/lots?as_of=` exposes the lot history | covered (lot-level replay) |
| T08 | 2:1 split, value/cost preserved | — | deferred (`SEC_SPLIT` empty; the cost CTE keeps Σ(buy)−Σ(sell) invariant) |
| T09 | reinvested dividend, no double count | the event ledger (`investment_details`) carries the transactions; **EPIC #3 (T02)**: the lot replay counts each buy once per lot — a reinvested dividend buy opens its own lot and its cost enters the basis exactly once (`pinned_example_cost_basis`, `transfer_moves_lot_preserving_cost_and_lineage` pin the replay determinism) | covered (lot-level replay) |
| T10 | missing quote → incomplete, not zero | **Task 012**: the account-less, quote-less position has `value: null` and the valuation's `complete` flag is `false` (fixture-exact) | covered |
| T11 | USD buy, EUR report, historic FX | 5 foreign-currency `TRN` rows exist; `CRNC_EXCHG` pre-euro only | best-effort (source gap): the fixture pins the ITL→EUR conversion at the last rate ≤ `as_of` |
| T12 | deposit without market gain | the portfolio groups positions by account; a cash-only account simply has no group rows — no invented gain | covered (by construction) |
| I01–I06 | import dedupe/matching/rollback | ETL design (idempotent upserts, `source_id UNIQUE`) | 004 |
| P01–P10 | quote provider contract | **EPIC #3 (T03/T04)**: the `MarketDataProvider` port shipped with Milano Finanza (quotes) + Frankfurter (FX) adapters (ADR-031); the refresh service adds TTL cache, per-listing rate limit, dedupe, staleness flag and offline fallback (last quotes served with their dates) — contract pins in `xmoney-marketdata` (19 tests) and the refresh-service tests; manual entries + `SP` remain the no-network path | covered |

## 10. Findings & recommendations

1. **Owned schema needs migration 0002 for Task 012 (resolved for
   Task 004).** `0001_init.sql` deliberately excluded positions, lots,
   price observations, FX rates, transaction status and splits
   (documented in `xmoney-schema.md`). Task 004 shipped **without** a
   0002 — the nine ETL families fit the 0001 tables completely
   (ADR-014). The P0 investment scope still cannot land without
   adding them; the append-only catalogue makes this a clean second
   migration (also the home for `TRN.htrnSrc` provenance and the
   reconciliation status column).
2. **Domain-model gaps closed by Tasks 006/007:** account type
   (`ACCT.at` → `account_kind` in migration 0002), cleared/reconciled
   status (source `dtCleared` is empty — `transactions.status`,
   XMoney-native, migration 0003), splits (`transaction_splits`,
   XMoney-native since `TRN_SPLIT` is empty). Still open: import
   provenance (`TRN.htrnSrc` is non-null on 59 rows — not carried by
   the Task 004 ETL, which writes only 0001 columns).
3. **Reconciliation (REC-001) has no Money data to migrate** — it is a
   genuinely new feature over the owned DB (sessions, selections,
   explicit corrections), matching the guide's five-step spec.
4. **FX is a source gap:** `CRNC_EXCHG` holds only fixed pre-euro rates
   (2001-01-10). Post-euro historical conversion (test T11, REP-003,
   VAL-001) needs either a provider or an explicit "best-effort,
   flagged" policy — decide before 012, per the no-invented-data rule.
5. **Reuse Money's own report layer for reconciliation:** Task 004's
   ETL checks must compare against `v_SALDI_CONTO` and
   `v_RENDCONTO_ANNUALE` (already in the ROADMAP), and Task 009's
   reports should be validated against the same views. **Done:** the
   `/owned/reports/annual` aggregation and the ETL reconcile share one
   SQL constant (`ANNUAL_AGGREGATES_SQL`), and the annual reconcile
   checks compare against `v_RENDCONTO_ANNUALE` — see ADR-020.
6. **Set expectations for the investment scope:** 64 securities / 4
   positions / 12 price observations / 2 investment transactions make
   VAL/PER features *demonstration-grade* on real data. The reference's
   own rule applies: render emptiness and staleness, never invent data
   (quote-freshness indicators, figs 18/49).
7. **UI originality:** the 49 screens are behavioural evidence only.
   The Task 005 baseline — a token-based design system (Material 3 +
   discrete neon accents, light/dark/**system** themes) inside a
   collapsible-shell application with it/en i18n
   ([docs/ui-ux/](ui-ux/README.md)) — is the intended base; Tasks
   006–011 add financial pages on it without replicating the legacy
   layout (reference README + addendum §5 both mandate this).
8. **Edition-specific modules** (credit centre, invoices/receivables,
   US tax, lifetime planner) stay out of the initial scope — the guide
   grades them P2/edition-specific and the source data is empty.

## 11. Coverage summary

- **L3 (full stack with dedicated UI):** accounts (Task 006 — owned
  write path + `/accounts` page with kind grouping and currency
  subtotals), budgets (Task 011 — owned write path + `/budget` page
  with plan-vs-actual variance), the investments scope (Task 012 —
  owned write path + as-of valuation + `/investments` page with
  portfolio groups, price history and manual entries), the portfolio
  dashboard (EPIC #3 — `/portfolio` with the FIFO lot model, provider
  quotes and the reconstructed history chart; report
  `docs/reports/issue-3-portfolio.md`).
- **L2 (API + owned schema, UI generic):** transactions, transfers,
  categories, payees — i.e. the rest of the P0 banking spine on the
  read side; currencies ride along; the securities' extended fields
  (watchlist/maturity/coupon) are L2 with the watchlist section.
- **L0 (data visible via Explorer/views only):** the six shipped
  Money views; the lot/split tables (empty in the source).
- **Reports:** REP-001 (balances UI), REP-002 (annual aggregation) and
  REP-003 (best-effort portfolio total) ship with Task 009; REP-004
  (positions & current value) and REP-005 (price history) ship with
  Task 012; REP-006 (value history series) and REP-007 (realised
  gains) ship with EPIC #3; REP-008 (benchmark) remains deferred —
  the bundled registry carries 22 indices but no benchmark series.
- **L– (nothing yet):** reconciliation, XIRR/TWR, bills & cash-flow
  (beyond the schedule projection), alerts, export, edition modules.

**Verdict.** Against the reference's P0 priorities (conti correnti,
movimenti, titoli, quotazioni, valorizzazione storica): both halves
are covered down to dedicated UI (006–012 shipped — accounts,
register, categories, reports, schedule, budgets, investments — plus
EPIC #3's `/portfolio` dashboard, lot replay and history charts);
the investment half is bounded by thin source data rather than by
missing design (the source's lots are empty — the owned FIFO replay
supplies them — 4 zero-quantity positions, pre-euro FX). The
reference's own acceptance tests (T01–T12, I01–I06, P01–P10) map
cleanly onto Tasks 004, 007, 010 and 012, with T07/T09/P01–P10
closed by EPIC #3 (§9).

## 12. Related documents

- Reference set: [guide](reference/xmoney-money-reference/microsoft-money-guide.md) ·
  [addendum](reference/xmoney-money-reference/functional-addendum.md) ·
  [visual catalog](reference/xmoney-money-reference/visual-catalog.md) ·
  [image manifest](reference/xmoney-money-reference/image-sources.tsv)
- [Domain model](architecture/domain-model.md) ·
  [XMoney-owned schema](database/xmoney-schema.md) ·
  [UI/UX docs (Task 005)](ui-ux/README.md) ·
  [Roadmap](ROADMAP.md) ·
  [Database docs](database/schema.md)