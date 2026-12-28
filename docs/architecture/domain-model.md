# XMoney domain model (Task 002)

Typed domain entities over the **immutable** Money source database, mapped
read-only onto `ACCT`/`TRN`/`CAT`/`PAY`/`CRNC`/`SEC`/`BGT`/`BGT_ITM`/
`TRN_XFER`. The model lives in `xmoney-core` (entities + application
service), is implemented by `xmoney-persistence` (SQL), and is served by
`xmoney-api` under `/api/v1/domain/...` (additive — the Task 001
endpoints are untouched).

```
xmoney-core/src/domain.rs       entities, Amount, DomainService, quirk docs
xmoney-core/src/repository.rs   DomainAccess + TransactionQuery/PageQuery ports
xmoney-persistence/src/domain.rs  SQL mapping (read-only connections)
xmoney-api/src/handlers.rs      8 handlers + query-parameter structs
frontend/src/app/core/models.ts   typed mirrors (keep in sync)
```

## 1. Invariants (the Money quirks, encoded)

Every quirk discovered during Task 001 is now an invariant of the model,
not a comment:

1. **`Amount` is an integer of minor units at ×10000 scale** (the Jet
   `MONEY` scale). The source stores *currency-unit reals* — the
   Jackcess-based export already divided by 10,000 — so
   `Amount::from_currency_units` performs the **single** rounding step
   `(v * 10000).round()`. Serde serialises `Amount` as a currency-unit
   `f64` (and the OpenAPI schema declares `value_type = f64`), so no
   consumer ever sees the integer scale. `checked_add` keeps future
   aggregation overflow-safe.
2. **Balances are computed from `TRN`, never from `XACCT.amtBalance`**
   (Jet null-sentinel). `Account.balance` is a correlated
   `SELECT SUM(t.amt) … WHERE t.hacct = a.hacct` with `COALESCE(…, 0)`,
   in the account currency.
3. **Transfers are pairs.** `TRN_XFER` carries one row per pair
   (`htrnFrom` → `htrnLink`); verified against the real database:
   726 rows, 726 distinct pairs, 0 mirrored duplicates, 0 orphan legs —
   so `INNER JOIN` is safe and no de-duplication pass is needed. The
   domain exposes `TransferPair { from, to }` with both legs resolved
   (`TransferLeg`: transaction id, account name, date, amount); legs of
   the same pair are never listed twice.
4. **Names are denormalised server-side.** Transactions and transfer legs
   carry `account_name` / `category_name` / `payee_name` resolved via
   `LEFT JOIN` — clients never resolve handles, and a dangling handle
   yields `null`, not a missing row.
5. **Control-character names become `None`.** `BGT.szFull` in the source
   holds only Jet placeholder control characters (`'\x01\x02\x03'`);
   `clean_name` strips control characters and maps trim-empty results to
   `Option::None` (`Budget.name`, and every other name). The fixture
   reproduces this quirk (`scripts/make_test_db.py`).
6. **Foreign-currency entries survive.** `TRN.lHcrncUser`/`amtUser` are
   never null in the source (12,988 rows; exactly 5 rows where the
   entered currency differs from the account currency, e.g. EUR −2562.49
   entered vs ITL −4,961,672.5123 posted). `Transaction.original_currency`
   / `original_amount` expose them; `null` when they equal the account
   currency.
7. **NULL dates are preserved.** Exactly one `TRN` row has `dt IS NULL`;
   `Transaction.date` is `Option<String>`. The listing orders by
   `dt DESC, htrn DESC` — SQLite sorts NULLs last under `DESC`, so the
   NULL-date row lands at the end of the page (pinned by the persistence
   test) and date-range filters exclude it. Transfer pairs order by
   `COALESCE(f.dt, l.dt) DESC` so a leg without a date still sorts
   sensibly.
8. **Query bounds are validated in core, not in SQL.** `PageQuery`:
   `limit` 1..=500 (default 50), `offset` ≥ 0. `TransactionQuery` adds:
   dates must be `YYYY-MM-DD` (length 10, dashes at 4/7, digits, month
   1..=12, day 1..=31 — calendar exactness is deliberately not enforced)
   and `from <= to`. Violations are `Error::InvalidParameter` → HTTP 400.
9. **Ids are newtypes.** `AccountId`, `TransactionId`, `CategoryId`,
   `PayeeId`, `CurrencyId`, `SecurityId`, `BudgetId`, `BudgetItemId` are
   `i64` newtypes (`serde(transparent)`, OpenAPI `value_type = i64`) so a
   currency id can never be passed where an account id is expected.

## 2. Entities and their sources

| Entity | Source | Notes |
|---|---|---|
| `Account` | `ACCT` | `id`, `name`, `currency`, `closed` (`fClosed`), `balance` (computed, invariant 2). Ordered by `hacct`. |
| `Transaction` | `TRN` + `LEFT JOIN ACCT/CAT/PAY` | Filterable by account, category, payee, date range; paginated (`TransactionPage { transactions, total, limit, offset }`). |
| `TransferPair` / `TransferLeg` | `TRN_XFER` + `TRN`×2 + `ACCT`×2 | One pair per `TRN_XFER` row; both legs resolved; paginated (`TransferPage`). |
| `Category` | `CAT` | `parent` (`hcatParent`), `level` (`nLevel`), `tax` (`fTax`) — the hierarchy is exposed, not flattened. |
| `Payee` | `PAY` | `id`, `name`. |
| `Currency` | `CRNC` | `name` (`szName`), `iso_code` (`szIsoCode`), `symbol` (`szSymbol` — all three populated in the source). |
| `Security` | `SEC` | `name`, `symbol`, `currency`, `country` (`hcntry`). Positions/lots/price history are **not** modelled (Task 012). |
| `Budget` / `BudgetItem` | `BGT` + `BGT_ITM` + `CAT` | Items grouped under budgets (sequential-grouping query); `category_name` resolved; `monthly`/`occasional` amounts. Source is sparse (1 budget, 5 items). |

## 3. Ports and layering

`DomainService<D: DomainAccess>` (in core) owns the quirk-facing logic:
delegation, defaults and validation. `DomainAccess` is a port with eight
methods (`accounts`, `transactions`, `transfers`, `categories`, `payees`,
`currencies`, `securities`, `budgets`), implemented by
`SqliteDatabase` in the persistence crate — each method opens a fresh
read-only connection (the Task 001 connection policy) and delegates to the
SQL in `xmoney-persistence/src/domain.rs`. Core knows nothing about SQL;
the service is unit-tested against a fake (`DomainAccess` is
`Send + Sync`, `DomainService` is `Clone`).

## 4. API surface (additive)

`GET /api/v1/domain/...`, OpenAPI tag **domain**:

| Route | Query parameters |
|---|---|
| `/domain/accounts` | — |
| `/domain/transactions` | `account`, `category`, `payee`, `from`, `to`, `limit` (1..=500), `offset` |
| `/domain/transfers` | `limit`, `offset` |
| `/domain/categories` · `/domain/payees` · `/domain/currencies` · `/domain/securities` | — |
| `/domain/budgets` | — |

Errors follow the Task 001 convention: `invalid_parameter` → 400,
everything else → 500 (`{ "code", "message" }`).

## 5. Frontend mirrors

`frontend/src/app/core/models.ts` mirrors every entity 1:1 (amounts as
plain `number` in currency units — the `f64` serde form), and
`ApiService` exposes `accounts()`, `transactions(params)`,
`transfers(params)`, `categories()`, `payees()`, `currencies()`,
`securities()`, `budgets()`. Query parameters are appended only when set
(tested). The mirrors are covered by vitest; e2e asserts the proxy serves
the typed shapes.

## 6. Not modelled yet (deliberate)

Splits (`TRN_SPLIT`), recurring/scheduled transactions (`PMT`/`AUTO`),
positions/lots (`SOQ`/`LOT`) and price history (`SP`) stay unmodelled —
they arrive with Tasks 007, 010 and 012. The source data for them is thin;
the model does not invent meanings for empty tables.