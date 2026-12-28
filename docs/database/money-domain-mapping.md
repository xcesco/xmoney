# Money domain mapping

Maps the personal-finance domain concepts of Microsoft Money to the tables and
views of the exported SQLite database (`papa.mny` → `papa.sqlite`). Row counts
are from the original export and are used here only to flag *populated* vs
*unused* areas — no financial values are reproduced.

## Legend

- **Populated** — the area carries data in this file.
- **Sparse** — the table exists with a few rows but no meaningful amounts.
- **Unused** — standard Money structure, zero rows here; future tasks should
  not depend on it without checking.

## Core domains

### Accounts — **populated**

| Concept | Table(s) | Notes |
|---|---|---|
| Account (bank, cash, credit card, investment) | `ACCT` | The account master record; 104 columns covering name, currency, institution, open/close dates, interest rates. |
| Account extension (1:1) | `XACCT` | Transaction counters and last-transaction handle. `amtBalance` is a Jet null-sentinel: compute balances from `TRN` instead. |
| Financial institution | `FI` | Banks, post office, etc. |
| Address | `ADDR` | Mostly stored as blobs. |

### Transactions — **populated** (the heart of the file)

| Concept | Table(s) | Notes |
|---|---|---|
| Transaction | `TRN` | Account (`hacct`), category (`hcat`), payee (`hpay`), date (`dt`), amount (`amt`, account currency), VAT (`amtVat`), memo, security (`hsec`), original-currency amount (`amtUser` via `lHcrncUser`). |
| Account transfer pair | `TRN_XFER` | `htrnFrom` → `htrnLink`: each transfer is two `TRN` rows linked here. |
| Investment detail | `TRN_INV` | Price, quantity and lot per transaction. |
| Split / invoice / online tracking / statement | `TRN_SPLIT`, `TRN_INVOICE`, `TRN_OL`, `STMT` | Unused. |
| Import source | `TXSRC` | Origins of imported transactions. |

### Categories & classification — **populated**

| Concept | Table(s) | Notes |
|---|---|---|
| Category (hierarchical) | `CAT` | Spend/income categories with `hcatParent`, `nLevel`, tax flags. |
| SIC → category mapping | `SIC` | Standard Industrial Classification codes mapped to categories. |
| Subcategory of report criteria | `CT` | Single metadata row. |

### Payees — **populated**

| Concept | Table(s) | Notes |
|---|---|---|
| Payee / counterparty | `PAY` | Merchants and persons a transaction is paid to. |
| Payee extension (1:1) | `XPAY` | Per-payee balances (near zero in this file). |

### Currencies — **populated**

| Concept | Table(s) | Notes |
|---|---|---|
| Currency | `CRNC` | Name, ISO code, symbol, display format (blob). |
| Exchange rate | `CRNC_EXCHG` | Fixed rates effective 2001-01-10 (EUR against pre-euro European currencies). |
| Country | `CNTRY` | ISO code, default currency, euro-convertibility flags. |

### Investments — **populated (securities), sparse (positions)**

| Concept | Table(s) | Notes |
|---|---|---|
| Security (stock, bond, fund, index) | `SEC` | Symbol, type, currency, country, maturity, coupon, rating, watch-list flags. |
| Position (quantity per account) | `SOQ` | Security quantity per account. |
| Price history | `SP` | Prices downloaded by Money (date, price, volume, source). |
| Lot / lot step / split / investment txn | `LOT`, `LSTEP`, `SEC_SPLIT`, `IVTY` | Unused. |
| Portfolio records / position statements | `PORT_REC`, `POS_STMT` | Unused. |

### Budgets — **sparse**

| Concept | Table(s) | Notes |
|---|---|---|
| Budget | `BGT` | One budget, no amounts filled in. |
| Budget item | `BGT_ITM` | A few items, zero amounts. |

### Recurring & automatic transactions — **unused**

| Concept | Table(s) | Notes |
|---|---|---|
| Recurring payment | `PMT` | Zero rows. |
| Automatic transaction | `AUTO` | Zero rows (the vehicle-tracking link `TRIP` is also unused). |

### Money internals (reports, customisation, online services) — mostly unused

| Concept | Table(s) | Notes |
|---|---|---|
| File header | `DHD` | File GUID, locale (it-IT), default currency, report/tax categories. |
| Saved views | `VIEW`, `CRIT`, `ITM` | Report definitions and their criteria. |
| Custom lists / pools | `CLI`, `CLI_DAT`, `Report Custom Pool`, `Tax Rate Custom Pool`, `Advisor Important Dates Custom Pool`, `Portfolio View Custom Pool`, `Inventory Custom Pool`, `Worksheet Custom Pool` | User-defined report columns; the `Money98` lineage record lives in `CLI`. |
| Online services | `PROV`, `PROV_FI`, `PROV_FI_PAY`, `MCSRC`, `CESRC`, `ADV`, `ADV_SUM`, `SVC`, `MAIL` | Money-centre / advisor integration; unused. |
| Other | `TAXLINE`, `TMI`, `XMAPACCT`, `PROJ` | Tax lines, tax mapping, account mapping, projections; unused. |

## Views (report layer shipped with the file)

| View | Purpose |
|---|---|
| `v_TRN` | Transactions with resolved names (account, category, payee, currencies) and a computed year column. |
| `v_TRN_XFER` | Transfers between accounts with data from both sides. |
| `v_SALDI_CONTO` | Per-account balances computed by summing `TRN` (authoritative; `XACCT.amtBalance` is a sentinel). |
| `v_RENDCONTO_ANNUALE` | Annual income/expense/net per year, excluding transfer legs and rollover categories. |
| `v_TITOLI` | Securities with resolved currency and country. |
| `v_PREZZI_TITOLI` | Downloaded security price history joined with `SEC`. |

## Consequences for XMoney

1. **Balances come from `TRN`, never from `XACCT.amtBalance`** — the sentinel
   caveat is documented per table in [data-dictionary.md](data-dictionary.md).
2. **Transfers are pairs** — any future report must de-duplicate
   `TRN_XFER` legs (both sides live in `TRN`).
3. **Currency handling** — `TRN.amt` stores a currency-unit real in the
   account currency (the export already applied the Jet ×10000 scale); the
   XMoney domain `Amount` re-encodes values as ×10000 minor units with a
   single rounding step (see
   [domain-model.md](../architecture/domain-model.md)). `CRNC_EXCHG` only
   covers the pre-euro conversion window; foreign-currency entries survive
   in `lHcrncUser`/`amtUser` and are exposed as
   `original_currency`/`original_amount`.
4. **Investments are thin** — securities and prices exist, but lots and
   portfolio tracking were never used; Task 002+ should treat position
   analytics as best-effort.
5. **Nothing personal is hard-coded** — all domain knowledge lives in
   `xmoney-core` descriptions and these docs; the app renders whatever the
   database contains.