-- 0005 — categories & payees write path (Task 008).
--
-- The 0001 `categories`/`payees` tables mirror the immutable source
-- only: `source_id NOT NULL` (so an XMoney-created category or payee
-- could not exist). This migration rebuilds both, following the 0002
-- pattern:
--
--   * `source_id` becomes nullable — `NULL` marks a row created
--     inside XMoney (never touched by the ETL);
--   * `payees.hidden` carries `PAY.fHidden` (source-seeded, then user
--     togglable; the ETL re-run is monotonic — see ADR-019);
--   * `sic_codes` stores the source's SIC → category mapping (127
--     rows, every `hcat` resolvable in `CAT`).
--
-- SQLite cannot relax `NOT NULL` in place, hence the rebuild (the
-- standard create-copy-drop-rename pattern). `transactions.category_id`,
-- `transaction_splits.category_id` and `budget_items.category_id`
-- reference `categories` by name, so they re-resolve after the rename;
-- `migrate()` toggles `foreign_keys` around each migration, so the
-- rebuild's implicit deletes succeed on a populated database.

CREATE TABLE categories_v2 (
    id        INTEGER PRIMARY KEY,
    source_id INTEGER UNIQUE,               -- CAT.hcat; NULL = created in XMoney
    name      TEXT NOT NULL,                -- CAT.szFull (XMoney name afterwards)
    parent_id INTEGER REFERENCES categories(id),  -- CAT.hcatParent
    level     INTEGER,                      -- CAT.nLevel (NULL = unknown)
    tax       INTEGER NOT NULL DEFAULT 0 CHECK (tax IN (0, 1))  -- CAT.fTax
);

INSERT INTO categories_v2 (id, source_id, name, parent_id, level, tax)
    SELECT id, source_id, name, parent_id, level, tax FROM categories;

DROP TABLE categories;
ALTER TABLE categories_v2 RENAME TO categories;

CREATE TABLE payees_v2 (
    id        INTEGER PRIMARY KEY,
    source_id INTEGER UNIQUE,               -- PAY.hpay; NULL = created in XMoney
    name      TEXT NOT NULL,                -- PAY.szFull
    hidden    INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1))  -- PAY.fHidden
);

INSERT INTO payees_v2 (id, source_id, name, hidden)
    SELECT id, source_id, name, 0 FROM payees;

DROP TABLE payees;
ALTER TABLE payees_v2 RENAME TO payees;

CREATE TABLE sic_codes (
    sic         INTEGER PRIMARY KEY,                   -- SIC.sic
    category_id INTEGER NOT NULL REFERENCES categories(id)  -- SIC.hcat → categories.id
);

CREATE INDEX idx_sic_codes_category ON sic_codes(category_id);