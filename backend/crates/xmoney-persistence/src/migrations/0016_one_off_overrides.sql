-- 0016 — one-off payments and occurrence reviews (issue #34, ADR-054).
--
--   * `recurrences` rebuild: the frequency CHECK gains **'once'** — a
--     standalone scheduled item whose grid is the single due date at
--     `start_date` (no repeats, `end_date` ignored). The ETL never
--     writes 'once' (the source families are frq 3/4/5); user-created
--     rows keep `source_id IS NULL` and survive every re-run (the
--     usual policy). The copy list carries **every** column of the
--     table (the 0006 trap); `recurrences` has no indexes, so none
--     are recreated — but `recurrence_occurrences`' FK re-resolves
--     by name after the rename (the 0002/0005 pattern).
--
--   * `recurrence_occurrences` gains the review overrides (issue
--     #34): `account_id` / `category_id` / `payee_id` /
--     `amount_minor` / `memo` are NULL = inherit the rule (the read
--     model COALESCEs them); `estimated` marks the row as still
--     carrying the rule's unconfirmed estimate — `1` until the
--     review dialog confirms (`confirmed`) or `record` runs (the
--     recording itself IS the final confirmation, so the transaction
--     posts the reviewed amount). ADD COLUMN only: the table keeps
--     its two indexes and its UNIQUE(recurrence_id, due_date).
--
--   * `drop_pending_for` (the rule-edit / ETL regeneration idiom)
--     now drops only UNTOUCHED pending rows: a reviewed occurrence
--     (any override set, or `estimated = 0`) keeps its edits across
--     regeneration, while the untouched estimates re-sync from the
--     rule — ADR-021's propagation stays true for them. A bare
--     due-date move through the API (no overrides, still estimated)
--     is still dropped by a rule edit: the review dialog is now the
--     UI path for dates, and it confirms.

CREATE TABLE recurrences_v2 (
    id                 INTEGER PRIMARY KEY,
    source_id          INTEGER UNIQUE,              -- family anchor htrn; NULL = created in XMoney
    account_id         INTEGER NOT NULL REFERENCES accounts(id),
    category_id        INTEGER REFERENCES categories(id),
    payee_id           INTEGER REFERENCES payees(id),
    amount_minor       INTEGER NOT NULL,
    vat_minor          INTEGER,
    memo               TEXT,
    frequency          TEXT NOT NULL CHECK (
                           frequency IN ('monthly', 'quarterly', 'yearly', 'once')
                       ),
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

INSERT INTO recurrences_v2 (id, source_id, account_id, category_id, payee_id,
                             amount_minor, vat_minor, memo, frequency, start_date,
                             end_date, paused, materialized_until)
    SELECT id, source_id, account_id, category_id, payee_id,
           amount_minor, vat_minor, memo, frequency, start_date,
           end_date, paused, materialized_until
    FROM recurrences;

DROP TABLE recurrences;
ALTER TABLE recurrences_v2 RENAME TO recurrences;

ALTER TABLE recurrence_occurrences ADD COLUMN account_id   INTEGER REFERENCES accounts(id);
ALTER TABLE recurrence_occurrences ADD COLUMN category_id  INTEGER REFERENCES categories(id);
ALTER TABLE recurrence_occurrences ADD COLUMN payee_id     INTEGER REFERENCES payees(id);
ALTER TABLE recurrence_occurrences ADD COLUMN amount_minor INTEGER;
ALTER TABLE recurrence_occurrences ADD COLUMN memo         TEXT;
ALTER TABLE recurrence_occurrences ADD COLUMN estimated    INTEGER NOT NULL DEFAULT 1
                                                          CHECK (estimated IN (0, 1));