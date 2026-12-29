-- 0013_category_groups — category groups (issue #28). Money's CT
-- table becomes an owned, user-manageable vocabulary: the real
-- export's CT carries a single degenerate «Categoria» row with
-- CAT.hct constant 0 over all 346 categories; XMoney lets users
-- create groups, assign/clear one on a category and filter by it.
--
-- `category_groups.source_id` = CT.hct (NULL = created in XMoney,
-- the 0005/0009 pattern). `categories.group_id` is the assignment
-- (NULL = unassigned — the "never infer" rule: no group comes from
-- a name, a parent, a SIC code or the tax flag).
--
-- ETL policy: group NAMES re-sync on re-runs (the family policy —
-- same axis as categories.name), but the ASSIGNMENT is seed-once:
-- the categories upsert's ON CONFLICT clause never touches
-- group_id (the ADR-018 `status` family), so a user's regrouping
-- survives a repeat import. A source without CT leaves the table
-- empty and every assignment NULL.
--
-- No index on group_id: the parent_id precedent carries none, and
-- the page loads the whole hierarchy anyway.

CREATE TABLE category_groups (
    id        INTEGER PRIMARY KEY,
    source_id INTEGER UNIQUE,             -- CT.hct; NULL = created in XMoney
    name      TEXT NOT NULL               -- CT.szFull
);

ALTER TABLE categories ADD COLUMN group_id INTEGER REFERENCES category_groups(id);