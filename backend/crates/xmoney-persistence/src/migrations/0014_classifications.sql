-- 0014_classifications.sql — issue #30: Money classification dimensions 1/2.
--
-- Source facts (probed against the real data/money.sqlite export and the
-- synthetic fixtures, ADR-035): Money keeps its classification vocabulary in
-- the CT table — one row per dimension. The real source's single CT row
-- (hct 0, «Categoria») IS the category tree itself and is NOT a dimension;
-- only rows with hct <> 0 are dimensions. The per-transaction assignment
-- lives on TRN.hcls1 / TRN.hcls2 (older schemas: lHcls1 / lHcls2) — handles
-- into the CAT rows whose hct names a dimension, i.e. classification items
-- live in the SAME CAT table as categories, told apart by CAT.hct <> 0.
-- Both -1 and NULL mean "none". The real source is honest-empty on both
-- axes (zero CT dimensions, TRN.hcls1 all NULL over 12,988 rows).
--
-- Design decisions (ADR-035):
--  * classifications is a user-manageable vocabulary (the ADR-034 family —
--    required because the real source exposes zero dimensions, so a
--    CT-read-only design would leave the feature dead on the live stack):
--    source_id = CT.hct of the dimension rows; slot = CT.ctid when it is
--    1|2 (the slot the assignment columns reference), else the 1-based rank
--    of the dimension among the hct <> 0 rows (ordered by hct). Names
--    re-sync wholesale on re-runs (family policy); a source without CT
--    dimensions imports nothing and the table stays empty.
--  * classification_items mirrors categories: nullable source_id
--    (= CAT.hcat of the hct <> 0 rows), parent_id FK, and a level column
--    RECOMPUTED by a recursive CTE on every write — never the source
--    nLevel, which measures the full category tree, not this subset tree
--    (a child row whose parent's hct is NULL would carry a wrong imported
--    level). A CAT row whose hct names no dimension (dangling) is skipped
--    at import.
--  * transactions.classification_1_id / classification_2_id are plain
--    ALTERs (the 0004 precedent — no table rebuild). The ETL seeds them
--    from the probed hcls columns (subquery-resolved; -1/NULL/dangling →
--    NULL) but the transactions upsert's ON CONFLICT list NEVER touches
--    them (the ADR-018 status family): user assignments survive re-runs.
--  * Deleting a classification with items is a 409 (the items' NOT NULL
--    FK — contrast groups' unassign-then-delete); deleting an item
--    unassigns transactions through both columns and promotes its children
--    to roots (the ADR-034 group precedent — vocabulary entries never
--    block a delete).
--  * No index on the two FK columns: the register filters by classification
--    alongside the existing low-cardinality filters, and the fixture-sized
--    tables never needed one (the 0013 no-index rationale).

CREATE TABLE classifications (
    id        INTEGER PRIMARY KEY,
    source_id INTEGER UNIQUE,
    slot      INTEGER,
    name      TEXT NOT NULL
);

CREATE TABLE classification_items (
    id                INTEGER PRIMARY KEY,
    source_id         INTEGER UNIQUE,
    classification_id INTEGER NOT NULL REFERENCES classifications(id),
    name              TEXT NOT NULL,
    parent_id         INTEGER REFERENCES classification_items(id),
    level             INTEGER
);

ALTER TABLE transactions ADD COLUMN classification_1_id INTEGER REFERENCES classification_items(id);
ALTER TABLE transactions ADD COLUMN classification_2_id INTEGER REFERENCES classification_items(id);