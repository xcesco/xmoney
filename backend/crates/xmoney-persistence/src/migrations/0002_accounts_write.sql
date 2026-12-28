-- 0002 — the account write path (Task 006).
--
-- The 0001 `accounts` table mirrors the immutable source only:
-- `source_id NOT NULL` (so a XMoney-created account could not exist) and
-- no classification columns. This migration rebuilds it:
--
--   * `source_id` becomes nullable — `NULL` marks an account created
--     inside XMoney (never touched by the ETL);
--   * `account_kind` (CHECK-constrained) models the classification the
--     source's degenerate `ACCT.at` enum cannot express; the ETL seeds
--     it from `at` best-effort, the user may change it;
--   * `institution` carries the `FI.szFull` name (denormalised, editable);
--   * `closed_on` records the date of a **non-destructive** close: the
--     row and its transactions always stay.
--
-- SQLite cannot relax `NOT NULL` in place, hence the rebuild (the
-- standard create-copy-drop-rename pattern). `transactions.account_id`
-- references `accounts` by name, so it re-resolves after the rename.
-- No balance column: balances stay computed (SUM of transactions).

CREATE TABLE accounts_v2 (
    id           INTEGER PRIMARY KEY,
    source_id    INTEGER UNIQUE,                -- ACCT.hacct; NULL = created in XMoney
    name         TEXT NOT NULL,                 -- ACCT.szFull (XMoney name afterwards)
    currency_id  INTEGER REFERENCES currencies(id),  -- ACCT.hcrnc (nullable)
    account_kind TEXT NOT NULL DEFAULT 'bank'
                 CHECK (account_kind IN ('bank', 'cash', 'credit', 'investment', 'other')),
    institution  TEXT,                          -- FI.szFull (seeded, editable)
    closed       INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1)),  -- ACCT.fClosed
    closed_on    TEXT CHECK (
                     closed_on IS NULL
                     OR closed_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                 )
);

INSERT INTO accounts_v2 (id, source_id, name, currency_id, closed)
    SELECT id, source_id, name, currency_id, closed FROM accounts;

DROP TABLE accounts;
ALTER TABLE accounts_v2 RENAME TO accounts;