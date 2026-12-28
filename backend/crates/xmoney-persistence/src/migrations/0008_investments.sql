-- 0008 — investments & portfolios (Task 012).
--
--   * `securities` gains three source-backed columns via ALTER (the
--     0004 pattern — no rebuild, no FK re-resolution): Money's
--     watchlist flag (`SEC.fWatch`), the bond maturity
--     (`SEC.dtMaturity`) and the coupon rate (`SEC.dIntRate`). The
--     ETL's securities upsert re-syncs them wholesale (they are
--     source fields, unlike 0004's user columns).
--   * `positions` mirrors `SOQ`: a quantity per security, with a
--     nullable `account_id` (the real export's rows 2/4 hold no
--     account — a position not tied to one). `source_id` NULL marks a
--     position created inside XMoney.
--   * `price_observations` mirrors `SP`: one price per security and
--     date, with the provider (`SP.src`) carried verbatim; NULL
--     `source_id`/`source` mark a manual entry.
--   * `investment_details` mirrors `TRN_INV`, keyed on the
--     transaction it describes (`TRN_INV.htrn` = `TRN.htrn` =
--     `transactions.source_id`): the per-transaction price, quantity,
--     commission and lot.
--   * `fx_rates` mirrors `CRNC_EXCHG` — `CRNC_EXCHG` has no handle,
--     so the (from, to, effective date) triple is the key. Read-only
--     (ETL-only family, no user rows).
--
-- Prices and commissions are `*_minor` INTEGER at the x10000 scale
-- (the same `Amount` discipline as every money column); **quantities
-- are REAL** — Money's share quantity is fractional (`TRN_INV.fFract`
-- exists for it), not a currency amount.

ALTER TABLE securities ADD COLUMN watchlist     INTEGER NOT NULL DEFAULT 0
    CHECK (watchlist IN (0, 1));                        -- SEC.fWatch
ALTER TABLE securities ADD COLUMN maturity_date TEXT
    CHECK (maturity_date IS NULL
           OR maturity_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]');
ALTER TABLE securities ADD COLUMN coupon_rate   REAL;    -- SEC.dIntRate

CREATE TABLE positions (
    id          INTEGER PRIMARY KEY,
    source_id   INTEGER UNIQUE,              -- SOQ.hsoq; NULL = created in XMoney
    security_id INTEGER NOT NULL REFERENCES securities(id) ON DELETE CASCADE,
    account_id  INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
                                             -- SOQ.hacct (nullable in the source)
    quantity    REAL NOT NULL CHECK (quantity >= 0)
);

CREATE INDEX idx_positions_security ON positions(security_id);
CREATE INDEX idx_positions_account  ON positions(account_id);

CREATE TABLE price_observations (
    id          INTEGER PRIMARY KEY,
    source_id   INTEGER UNIQUE,              -- SP.hsp; NULL = manual entry
    security_id INTEGER NOT NULL REFERENCES securities(id) ON DELETE CASCADE,
    date        TEXT NOT NULL CHECK (
                    date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                ),
    price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
    source      INTEGER                      -- SP.src (provider id); NULL = manual
);

CREATE INDEX idx_price_obs_security_date ON price_observations(security_id, date);

CREATE TABLE investment_details (
    transaction_id   INTEGER PRIMARY KEY
                     REFERENCES transactions(id) ON DELETE CASCADE,
                                            -- TRN_INV.htrn (= transactions.source_id)
    price_minor      INTEGER NOT NULL CHECK (price_minor >= 0),  -- TRN_INV.dPrice
    quantity         REAL NOT NULL CHECK (quantity >= 0),        -- TRN_INV.qty
    commission_minor INTEGER,                                    -- TRN_INV.amtCmn
    lot              INTEGER                                     -- TRN_INV.lott
);

CREATE TABLE fx_rates (
    id             INTEGER PRIMARY KEY,
    from_currency_id INTEGER NOT NULL REFERENCES currencies(id),
    to_currency_id   INTEGER NOT NULL REFERENCES currencies(id),
    rate           REAL NOT NULL CHECK (rate > 0),
    effective_date TEXT NOT NULL CHECK (
                       effective_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                   ),
    reversed       INTEGER NOT NULL DEFAULT 0 CHECK (reversed IN (0, 1))
                                            -- CRNC_EXCHG.fReversed (all 0 in
                                            -- the source; carried verbatim)
    -- No source_id: CRNC_EXCHG has no handle column. The UNIQUE
    -- triple is the ETL's upsert key (read-only family).
);

CREATE UNIQUE INDEX idx_fx_rates_pair_date
    ON fx_rates(from_currency_id, to_currency_id, effective_date);