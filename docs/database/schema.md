# Database schema


Structural overview of the SQLite database served by XMoney (`data/money.sqlite`, exported from the Microsoft Money family file `papa.mny`). The database is an **immutable, read-only source**: XMoney never writes to it, never migrates it, and verifies its SHA-256 checksum before and after serving.

For the full column-by-column dictionary see [data-dictionary.md](data-dictionary.md); for relationships see [entity-relationships.md](entity-relationships.md); for the original Italian analysis of the `.mny` export pipeline see [papa-mny-analysis.md](papa-mny-analysis.md) *(local-only — gitignored, it quotes the family file's real names and balances)*.

## Summary

| Metric | Value |
|---|---|
| Tables | 60 |
| Views | 6 |
| Indexes | 11 |
| Total rows | 19954 |
| Total columns | 973 |
| Declared foreign keys | 0 (Money uses *handle* columns instead — see entity-relationships.md) |
| SQLite integrity | ok |

## Naming conventions

Microsoft Money column names encode their meaning in prefixes:

| Prefix | Meaning | Example |
|---|---|---|
| `h…` | *handle*: surrogate key referencing another table | `hacct` → `ACCT` |
| `sz…` | string (usually a display name) | `szFull` |
| `m…` | memo / free text | `mData`, `mMemo` |
| `f…` | boolean flag | `fTax` |
| `amt…` | amount — a currency-unit real in this export (Jet `MONEY` scale is ×10000; the export already divided) | `amt`, `amtVat` |
| `n…` | small integer | `nLevel` |
| `l…` | long integer / long handle | `lHcrncUser` |
| `dt…` | date stored as text | `dt` |

## Tables

| Table | Rows | Cols | Primary key | Description |
|---|---|---|---|---|
| `ACCT` | 67 | 104 | hacct | Accounts (bank, cash, credit-card, investment): name, currency, institution, open/close dates, balances and interest rates. 104 columns. |
| `ADDR` | 44 | 20 | haddr | Addresses (mostly stored as blobs). |
| `ADV` | 0 | 7 | hadv | Advisor items (unused). |
| `ADV_SUM` | 17 | 3 | lAdvId | Money 'Advisor' online-service summaries. |
| `AUTO` | 0 | 7 | hauto | Automatic transactions (unused). |
| `Advisor Important Dates Custom Pool` | 8 | 8 | hAdvisor Important Dates Custom Pool | Custom pool: advisor important dates (8 rows). |
| `BGT` | 1 | 6 | hbgt | Budgets (1 row, no amounts filled in). |
| `BGT_ITM` | 5 | 21 | hbgtitm | Budget items (5 rows, zero amounts). |
| `CAT` | 346 | 20 | hcat | Categories: hierarchical spend/income categories (346 rows, 344 with a parent). Fields: szFull/szAls names, hcatParent hierarchy, nLevel, fTax. |
| `CESRC` | 0 | 3 | ceobjt, lHobj | Central online sources (unused). |
| `CLI` | 2 | 2 | hcli | Custom lists (contains the 'Money98' lineage record). |
| `CLI_DAT` | 98 | 5 | hclidat | Custom-list data (blobs). |
| `CNTRY` | 43 | 8 | hcntry | Countries: ISO code, default currency, euro-convertibility flags. |
| `CRIT` | 3655 | 10 | hcrit | Criteria/filters of the saved views (hview, operator, value blob). |
| `CRNC` | 44 | 8 | hcrnc | Currencies: name, ISO code, symbol, display format (blob). ITL and EUR are the currencies used by this file. |
| `CRNC_EXCHG` | 11 | 5 | hcrncFrom, hcrncTo | Fixed exchange rates effective 2001-01-10 (EUR against the pre-euro European currencies, incl. ITL 1936.27). |
| `CT` | 1 | 6 | hct | Single metadata row ('Categoria', fldTrn handle column). |
| `DHD` | 1 | 25 | dhd | File header: file GUID, locale (1040 = it-IT), default currency (hcrnc), report/tax categories. |
| `FI` | 42 | 33 | hfi | Financial institutions (banks, post office, ...): szFull name and institution type. |
| `ITM` | 101 | 16 | hitm | Field definitions of the custom pools. |
| `IVTY` | 0 | 8 | hivty | Investment transactions (unused). |
| `Inventory Custom Pool` | 0 | 14 | hInventory Custom Pool | Custom pool: inventory columns (empty). |
| `LOT` | 0 | 16 | hlot | Purchase lots (unused). |
| `LSTEP` | 0 | 10 | hstep | Lot steps (unused). |
| `MAIL` | 0 | 12 | hmail | E-mail integration (unused). |
| `MCSRC` | 0 | 8 | hmcsrc | Money-centre sources (unused). |
| `PAY` | 203 | 33 | hpay | Payees / counters: merchants and persons a transaction is paid to. hpay is the payee handle used by TRN. |
| `PMT` | 0 | 8 | hpmt | Recurring payments (unused). |
| `PORT_REC` | 0 | 14 | hportrec | Portfolio records (unused). |
| `POS_STMT` | 0 | 14 | hposstmt | Position statements (unused). |
| `PRODUCT` | 0 | 12 | hproduct | Insurance/products (unused). |
| `PROJ` | 0 | 6 | hproj | Projections (unused). |
| `PROV` | 43 | 38 | hprov | Online-service providers. |
| `PROV_FI` | 43 | 49 | hprovfi | Provider <-> financial-institution links with capabilities. |
| `PROV_FI_PAY` | 0 | 14 | hprovpayfi | Provider bill-pay links (unused). |
| `Portfolio View Custom Pool` | 5 | 14 | hPortfolio View Custom Pool | Custom pool: portfolio view columns (5 rows). |
| `Report Custom Pool` | 14 | 10 | hReport Custom Pool | Custom pool: user-defined report columns (14 rows). |
| `SEC` | 64 | 65 | hsec | Securities: stocks, bonds, funds, indices (64 rows). Symbol, type, currency, country, maturity, coupon rate, rating, watch-list and quote-download flags. |
| `SEC_SPLIT` | 0 | 6 | hss | Security splits (unused). |
| `SIC` | 127 | 2 | sic | Standard Industrial Classification codes mapped to categories (sic -> hcat). |
| `SOQ` | 4 | 7 | hsoq | Security quantity per account (stock positions). |
| `SP` | 12 | 23 | hsp | Security price history downloaded by Money (date, price, volume, source). |
| `STMT` | 0 | 56 | hstmt | Account statements (unused). |
| `SVC` | 0 | 23 | hsvc | Services (unused). |
| `TAXLINE` | 0 | 7 | htaxline | Tax lines (unused). |
| `TMI` | 0 | 9 | htmi | Tax mapping items (unused). |
| `TRIP` | 0 | 13 | htrip | Trip/vehicle tracking (unused). |
| `TRN` | 12988 | 47 | htrn | Transactions (the heart of the file, ~13k rows): account (hacct), category (hcat), payee (hpay — NOT lHpay), date (dt), amount (amt, in the account currency), VAT (amtVat), memo, security (hsec), recurrence fields, original-currency amount (lHcrncUser/amtUser). |
| `TRN_INV` | 2 | 8 | htrn | Investment detail per transaction (price, quantity, lot). |
| `TRN_INVOICE` | 0 | 23 | htrn | Transaction invoices (unused). |
| `TRN_OL` | 0 | 14 | htrn | Online-transaction tracking (unused). |
| `TRN_SPLIT` | 0 | 3 | htrn | Transaction splits (unused). |
| `TRN_XFER` | 726 | 2 | htrnFrom | Transfer pairs between accounts: htrnFrom -> htrnLink (each transfer is two TRN rows linked here). |
| `TXSRC` | 51 | 7 | htxsrc | Import sources/origins of transactions. |
| `Tax Rate Custom Pool` | 5 | 28 | hTax Rate Custom Pool | Custom pool: tax-rate related user columns (5 rows). |
| `VIEW` | 911 | 11 | hview | Saved report/view definitions created inside Money. |
| `Worksheet Custom Pool` | 0 | 6 | hWorksheet Custom Pool | Custom pool: worksheet columns (empty). |
| `XACCT` | 67 | 7 | hacct | Account extensions (1:1 with ACCT): transaction counters and last-transaction handle. NOTE: amtBalance is mostly a Jet null-sentinel; compute balances from TRN instead. |
| `XMAPACCT` | 0 | 7 | hxmapacct | Account mapping (unused). |
| `XPAY` | 203 | 2 | hpay | Payee extensions (1:1 with PAY): per-payee balances (near zero in this file). |

## Views

| View | Description |
|---|---|
| `v_PREZZI_TITOLI` | View: downloaded security price history joined with SEC. |
| `v_RENDCONTO_ANNUALE` | View: annual income/expense/net per year, excluding transfer legs and 'Trasf.%' rollover categories. |
| `v_SALDI_CONTO` | View: per-account balances computed by summing TRN (authoritative balances; XACCT.amtBalance is a sentinel). |
| `v_TITOLI` | View: securities with resolved currency and country. |
| `v_TRN` | View: transactions with resolved names (account, alias, category, payee, currencies) and a computed year column. |
| `v_TRN_XFER` | View: transfers between accounts with data from both sides. |

## Indexes

| Index | Table |
|---|---|
| `idx_CAT_parent` | `CAT` |
| `idx_PAY_parent` | `PAY` |
| `idx_SIC_hcat` | `SIC` |
| `idx_SOQ_hsec` | `SOQ` |
| `idx_SP_hsec` | `SP` |
| `idx_TRN_dt` | `TRN` |
| `idx_TRN_hacct` | `TRN` |
| `idx_TRN_hcat` | `TRN` |
| `idx_TRN_hpay` | `TRN` |
| `idx_TRN_XFER_from` | `TRN_XFER` |
| `idx_TRN_XFER_to` | `TRN_XFER` |

Indexes exist on the hot access paths (transaction date, account, payee, transfer links); they are part of the source schema and are never modified by XMoney.
