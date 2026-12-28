-- 0001_init — initial XMoney-owned schema (Task 003).
--
-- Mirrors the xmoney-core domain model over the immutable Money source:
--   * surrogate `id` (owned) + `source_id UNIQUE` (provenance: the Money
--     handle the row was migrated from — re-runs of the ETL upsert on it);
--   * declared foreign keys (the source has none) — enforced per
--     connection with `PRAGMA foreign_keys = ON`;
--   * amounts as `*_minor` INTEGER at the Jet MONEY x10000 scale (the
--     single rounding step lives in `xmoney_core::domain::Amount`);
--   * balances are NOT stored (computed from `transactions`, invariant);
--   * names are plain TEXT; the control-char placeholder quirk is
--     resolved to NULL at migration time, never stored as junk;
--   * `transactions.date` is TEXT 'YYYY-MM-DD' or NULL (shape-checked;
--     calendar exactness is validated in core, not here).
--
-- Applied idempotently by `xmoney_persistence::owned` and recorded in
-- `schema_migrations`.

CREATE TABLE currencies (
    id        INTEGER PRIMARY KEY,
    source_id INTEGER NOT NULL UNIQUE,   -- CRNC.hcrnc
    name      TEXT NOT NULL,             -- CRNC.szName
    iso_code  TEXT,                      -- CRNC.szIsoCode
    symbol    TEXT                       -- CRNC.szSymbol
);

CREATE TABLE categories (
    id        INTEGER PRIMARY KEY,
    source_id INTEGER NOT NULL UNIQUE,   -- CAT.hcat
    name      TEXT NOT NULL,             -- CAT.szFull
    parent_id INTEGER REFERENCES categories(id),  -- CAT.hcatParent
    level     INTEGER,                   -- CAT.nLevel (NULL for top level)
    tax       INTEGER NOT NULL DEFAULT 0 CHECK (tax IN (0, 1))  -- CAT.fTax
);

CREATE TABLE payees (
    id        INTEGER PRIMARY KEY,
    source_id INTEGER NOT NULL UNIQUE,   -- PAY.hpay
    name      TEXT NOT NULL              -- PAY.szFull
);

CREATE TABLE accounts (
    id          INTEGER PRIMARY KEY,
    source_id   INTEGER NOT NULL UNIQUE, -- ACCT.hacct
    name        TEXT NOT NULL,           -- ACCT.szFull
    currency_id INTEGER REFERENCES currencies(id),  -- ACCT.hcrnc (nullable)
    closed      INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1))  -- ACCT.fClosed
    -- balance: NOT stored — computed as SUM(transactions.amount_minor)
);

CREATE TABLE securities (
    id          INTEGER PRIMARY KEY,
    source_id   INTEGER NOT NULL UNIQUE, -- SEC.hsec
    name        TEXT NOT NULL,           -- SEC.szFull
    symbol      TEXT,                    -- SEC.szSymbol
    currency_id INTEGER REFERENCES currencies(id),  -- SEC.hcrnc
    country     INTEGER                  -- SEC.hcntry
);

CREATE TABLE transactions (
    id                    INTEGER PRIMARY KEY,
    source_id             INTEGER NOT NULL UNIQUE,  -- TRN.htrn
    account_id            INTEGER NOT NULL REFERENCES accounts(id),
    category_id           INTEGER REFERENCES categories(id),
    payee_id              INTEGER REFERENCES payees(id),
    date                  TEXT CHECK (
                              date IS NULL
                              OR date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                          ),
    amount_minor          INTEGER NOT NULL,
    vat_minor             INTEGER,
    memo                  TEXT,
    security_id           INTEGER REFERENCES securities(id),
    original_currency_id  INTEGER REFERENCES currencies(id),  -- TRN.lHcrncUser
    original_amount_minor INTEGER                                      -- TRN.amtUser
);

CREATE INDEX idx_transactions_account_date ON transactions(account_id, date);
CREATE INDEX idx_transactions_date         ON transactions(date);
CREATE INDEX idx_transactions_category     ON transactions(category_id);
CREATE INDEX idx_transactions_payee        ON transactions(payee_id);

CREATE TABLE transfers (
    id                  INTEGER PRIMARY KEY,
    source_id           INTEGER NOT NULL UNIQUE,  -- TRN_XFER.htrnFrom (PK of the pair table)
    from_transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
    to_transaction_id   INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
    CHECK (from_transaction_id <> to_transaction_id)
);

CREATE TABLE budgets (
    id         INTEGER PRIMARY KEY,
    source_id  INTEGER NOT NULL UNIQUE,  -- BGT.hbgt
    name       TEXT,                     -- BGT.szFull (NULL when uninterpretable)
    start_date TEXT,                     -- BGT.dtStart
    end_date   TEXT                      -- BGT.dtEnd
);

CREATE TABLE budget_items (
    id               INTEGER PRIMARY KEY,
    source_id        INTEGER NOT NULL UNIQUE,  -- BGT_ITM.hbgtitm
    budget_id        INTEGER NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
    category_id      INTEGER REFERENCES categories(id),  -- BGT_ITM.hcat
    monthly_minor    INTEGER NOT NULL DEFAULT 0,         -- BGT_ITM.amtMonthly
    occasional_minor INTEGER NOT NULL DEFAULT 0          -- BGT_ITM.amtOccasional
);

CREATE INDEX idx_budget_items_budget ON budget_items(budget_id);