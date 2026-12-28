-- 0007 — budgets write path (Task 011).
--
-- Two rebuilds (the standard create-copy-drop-rename pattern of
-- 0002/0005/0006, `foreign_keys` toggled around them by
-- `OwnedDatabase::migrate`):
--
--   * `budgets.source_id` becomes nullable — `NULL` marks a budget
--     created inside XMoney (the ETL seeds the source's one budget
--     once; after that the row is XMoney-managed, ADR-022).
--     SQLite cannot relax `NOT NULL` in place.
--   * `budget_items.source_id` becomes nullable (user-created
--     lines) and the two amount columns gain `CHECK (... >= 0)` —
--     a plan never holds a negative line; the ETL re-syncs source
--     amounts wholesale (the source's are real data), user rows are
--     untouched.
--
-- `budget_items`' index dies with the table and is recreated here
-- (the UNIQUE on `source_id` is re-declared in the DDL; SQLite's
-- UNIQUE admits multiple NULLs, so user-created rows coexist).

CREATE TABLE budgets_v2 (
    id         INTEGER PRIMARY KEY,
    source_id  INTEGER UNIQUE,              -- BGT.hbgt; NULL = created in XMoney
    name       TEXT,                        -- BGT.szFull (NULL when uninterpretable)
    start_date TEXT CHECK (
                   start_date IS NULL
                   OR start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
               ),
    end_date   TEXT CHECK (
                   end_date IS NULL
                   OR end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
               )
);

INSERT INTO budgets_v2 (id, source_id, name, start_date, end_date)
    SELECT id, source_id, name, start_date, end_date FROM budgets;

DROP TABLE budgets;
ALTER TABLE budgets_v2 RENAME TO budgets;

CREATE TABLE budget_items_v2 (
    id               INTEGER PRIMARY KEY,
    source_id        INTEGER UNIQUE,        -- BGT_ITM.hbgtitm; NULL = created in XMoney
    budget_id        INTEGER NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
    category_id      INTEGER REFERENCES categories(id),  -- BGT_ITM.hcat
    monthly_minor    INTEGER NOT NULL DEFAULT 0 CHECK (monthly_minor >= 0),
    occasional_minor INTEGER NOT NULL DEFAULT 0 CHECK (occasional_minor >= 0)
);

INSERT INTO budget_items_v2 (id, source_id, budget_id, category_id,
                             monthly_minor, occasional_minor)
    SELECT id, source_id, budget_id, category_id,
           monthly_minor, occasional_minor
    FROM budget_items;

DROP TABLE budget_items;
ALTER TABLE budget_items_v2 RENAME TO budget_items;

CREATE INDEX idx_budget_items_budget ON budget_items(budget_id);