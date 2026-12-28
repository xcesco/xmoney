-- 0009 — the currency write path (issue #1, empty first run).
--
-- On a fresh installation with **no** Microsoft Money source the ETL
-- never runs, so `currencies` would stay empty and no account could
-- be given a currency (the account write path resolves
-- `AccountInput.currency_id` through `currencies`). This migration
-- rebuilds `currencies` following the 0002/0005 pattern:
--
--   * `source_id` becomes nullable — `NULL` marks a row created
--     inside XMoney (the user's currency setup before any import);
--   * the ETL's `CRNC` family keeps re-syncing sourced rows by
--     `source_id` upsert, so an import after manual setup fills the
--     same table without touching user-created rows.
--
-- SQLite cannot relax `NOT NULL` in place, hence the rebuild. Nothing
-- references `currencies` by declared FK except `accounts.currency_id`
-- and `transactions.original_currency_id`, which re-resolve by name
-- after the rename; `migrate()` toggles `foreign_keys` around each
-- migration, so the rebuild's implicit delete succeeds on a populated
-- database (pinned by the migration test).

CREATE TABLE currencies_v2 (
    id        INTEGER PRIMARY KEY,
    source_id INTEGER UNIQUE,               -- CRNC.hcrnc; NULL = created in XMoney
    name      TEXT NOT NULL,                -- CRNC.szName
    iso_code  TEXT,                         -- CRNC.szIsoCode
    symbol    TEXT                          -- CRNC.szSymbol
);

INSERT INTO currencies_v2 (id, source_id, name, iso_code, symbol)
    SELECT id, source_id, name, iso_code, symbol FROM currencies;

DROP TABLE currencies;
ALTER TABLE currencies_v2 RENAME TO currencies;