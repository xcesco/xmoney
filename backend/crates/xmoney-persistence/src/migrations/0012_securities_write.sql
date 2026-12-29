-- 0012 — securities write path (issue #38).
--
--   * `securities.source_id` becomes nullable: `NULL` marks a row
--     created inside XMoney (the accounts/categories/currencies
--     precedent). The ETL's wholesale re-sync conflicts on
--     `source_id`, so user-created rows are never touched by an
--     import, and the reconcile's range filter (`source_id >= lo
--     AND source_id < hi`) skips NULLs exactly as before.
--   * No other column changes: the 0008 additions (watchlist,
--     maturity_date, coupon_rate) are carried verbatim by the copy
--     — the 0006 trap (a rebuild must copy EVERY column) applies.
--
-- Rebuild pattern (0002/0006/0007/0009): create-copy-drop-rename;
-- `migrate()` toggles `foreign_keys` around the migration, and the
-- referencing tables (transactions, positions, price_observations,
-- security_listings) resolve the FK by name, so the rename re-points
-- them at the new table. `UNIQUE(source_id)` is re-declared in the
-- DDL — SQLite admits multiple NULLs, so several user-created
-- securities coexist.

CREATE TABLE securities_v2 (
    id            INTEGER PRIMARY KEY,
    source_id     INTEGER UNIQUE,             -- SEC.hsec; NULL = created in XMoney
    name          TEXT NOT NULL,              -- SEC.szFull
    symbol        TEXT,                       -- SEC.szSymbol
    currency_id   INTEGER REFERENCES currencies(id),  -- SEC.hcrnc
    country       INTEGER,                    -- SEC.hcntry
    watchlist     INTEGER NOT NULL DEFAULT 0
                  CHECK (watchlist IN (0, 1)),         -- SEC.fWatch (0008)
    maturity_date TEXT
                  CHECK (maturity_date IS NULL
                         OR maturity_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    coupon_rate   REAL                        -- SEC.dIntRate (0008)
);

INSERT INTO securities_v2 (id, source_id, name, symbol, currency_id, country,
                           watchlist, maturity_date, coupon_rate)
    SELECT id, source_id, name, symbol, currency_id, country,
           watchlist, maturity_date, coupon_rate
      FROM securities;

DROP TABLE securities;
ALTER TABLE securities_v2 RENAME TO securities;