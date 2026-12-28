-- 0006 — scheduled & recurring transactions (Task 010).
--
-- Two changes:
--
--   * `transactions.source_id` becomes nullable — `NULL` marks a row
--     created inside XMoney (recording an occurrence is the first
--     user-transaction creation; the ETL never touches those rows,
--     same policy as accounts/categories/payees, ADR-016/018/019).
--     SQLite cannot relax `NOT NULL` in place, hence the rebuild
--     (the standard create-copy-drop-rename pattern of 0002/0005).
--     `transfers` and `transaction_splits` reference `transactions`
--     by name, so they re-resolve after the rename; the four 0001
--     indexes are dropped with the table and **recreated** here
--     (0002/0005 had nothing to recreate — `transactions` did).
--
--   * the recurrence family (BIL-001/BIL-002, ADR-021):
--       - `recurrences` — one rule per source TRN family
--         (`frq IN (3,4,5)`, grouped by account/category/payee/
--         frequency; the group's last transaction is the best-effort
--         anchor because Money's own `fDefPmt*` fields are all off).
--         `source_id` is the family anchor's `htrn` (stable across
--         ETL re-runs); `NULL` = created inside XMoney.
--         `materialized_until` is the occurrence-grid cursor: the
--         last grid date already materialised, so re-runs never
--         resurrect a due date the user moved or skipped.
--       - `recurrence_occurrences` — lazily materialised due dates
--         (`pending` / `recorded` / `skipped`); `UNIQUE` per rule +
--         date, so `INSERT OR IGNORE` keeps a user-edited row.
--         Amounts/memos are **not** stored: the read model joins the
--         rule, so editing a rule propagates to its pending
--         occurrences for free.

CREATE TABLE transactions_v2 (
    id                    INTEGER PRIMARY KEY,
    source_id             INTEGER UNIQUE,               -- TRN.htrn; NULL = created in XMoney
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
    original_amount_minor INTEGER,                                     -- TRN.amtUser
    status                TEXT NOT NULL DEFAULT 'uncleared'     -- 0003's column
                          CHECK (status IN ('uncleared', 'cleared', 'reconciled'))
);

INSERT INTO transactions_v2 (id, source_id, account_id, category_id, payee_id,
                             date, amount_minor, vat_minor, memo, security_id,
                             original_currency_id, original_amount_minor,
                             status)
    SELECT id, source_id, account_id, category_id, payee_id,
           date, amount_minor, vat_minor, memo, security_id,
           original_currency_id, original_amount_minor,
           status
    FROM transactions;

DROP TABLE transactions;
ALTER TABLE transactions_v2 RENAME TO transactions;

-- The 0001 indexes died with the table — recreate them verbatim.
CREATE INDEX idx_transactions_account_date ON transactions(account_id, date);
CREATE INDEX idx_transactions_date         ON transactions(date);
CREATE INDEX idx_transactions_category     ON transactions(category_id);
CREATE INDEX idx_transactions_payee        ON transactions(payee_id);

CREATE TABLE recurrences (
    id                 INTEGER PRIMARY KEY,
    source_id          INTEGER UNIQUE,              -- family anchor htrn; NULL = created in XMoney
    account_id         INTEGER NOT NULL REFERENCES accounts(id),
    category_id        INTEGER REFERENCES categories(id),
    payee_id           INTEGER REFERENCES payees(id),
    amount_minor       INTEGER NOT NULL,
    vat_minor          INTEGER,
    memo               TEXT,
    frequency          TEXT NOT NULL CHECK (frequency IN ('monthly', 'quarterly', 'yearly')),
    start_date         TEXT NOT NULL CHECK (
                           start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                       ),
    end_date           TEXT CHECK (
                           end_date IS NULL
                           OR end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                       ),
    paused             INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
    materialized_until TEXT CHECK (
                           materialized_until IS NULL
                           OR materialized_until GLOB
                              '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                       )
);

CREATE TABLE recurrence_occurrences (
    id             INTEGER PRIMARY KEY,
    recurrence_id  INTEGER NOT NULL REFERENCES recurrences(id) ON DELETE CASCADE,
    due_date       TEXT NOT NULL CHECK (
                       due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                   ),
    status         TEXT NOT NULL DEFAULT 'pending' CHECK (
                       status IN ('pending', 'recorded', 'skipped')
                   ),
    transaction_id INTEGER REFERENCES transactions(id),
    UNIQUE (recurrence_id, due_date)
);

CREATE INDEX idx_occurrences_recurrence ON recurrence_occurrences(recurrence_id, status);
CREATE INDEX idx_occurrences_due        ON recurrence_occurrences(due_date);