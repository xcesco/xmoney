# Market data reference — Milano Finanza probe captures

Provenance copies of the 2026-12-29 probe runs behind ADR-031
(EPIC #3 / issue #5). Same pattern as `xmoney-bank-icons/` and
`xmoney-entity-icons/`: **frozen** provenance next to the live
registry — the live copy is
`backend/crates/xmoney-marketdata/src/market-listings.json`
(extend the package there, re-copy here).

| File | Content |
| --- | --- |
| `listino.json` | the raw scrape of `/quotazioni/ricerca/listino-completo-2ae` — **399 Borsa Italiana stocks** across 20 pages (name, ISIN, last price, day range, quote timestamp, MF Risk), each with its detail slug (`/quotazioni/dettaglio/<slug>`). |
| `instruments.json` | the probe notes: the **22 index** entries (`/mercati/indici`), the **9 verified international stocks** (Apple, Microsoft, Tesla, Nestlé, Dow, Nasdaq Inc + the EUR trio), the MIBTEL/MIB30 manual-mapping suggestions and the endpoint contract (`/Grafici/GraficoIntraday`, `/Grafici/GraficoStorico`). |

Facts pinned by the probes (also in ADR-031):

- the slug suffix splits into `codiceStrumento` (3 chars) +
  `stockCodeRT` (4 chars), verified against both chart endpoints for
  stocks *and* indices;
- `GraficoIntraday` → `[[name],[prev_close],[epoch_ms,price],…]`
  (the previous session close included);
- `GraficoStorico` → `[[name],[epoch_ms,open,high,low,close,volume],…]`,
  ~1300 daily bars ≈ 5 years, `datadal` empty = full series;
- MF carries **no FX** (Frankfurter covers it) and **no server-side
  search** (Cloudflare-challenged HTML — hence the bundled registry).