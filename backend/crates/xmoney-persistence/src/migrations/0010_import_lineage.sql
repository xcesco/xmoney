-- 0010 — the import lineage (issue #1).
--
-- A fresh installation can import several `.mny` files over time, and a
-- re-import must never silently replace what an earlier import wrote.
-- Each import claims a numeric namespace: the ETL run of lineage
-- `lineage_index` stores every row it upserts with
-- `source_id = source_handle + lineage_index * 1_000_000` (offset 0 is
-- reserved for the legacy/first source, never recorded here), so
-- overlapping handles across files coexist instead of colliding.
--
-- This migration adds the bookkeeping table only — no existing table
-- changes. The fingerprint (SHA-256 of the `.mny` bytes) detects a
-- replay of the same file; the per-job generated source path is
-- server-side detail and is never exposed through the API.
--
-- `imported_at` is written by SQLite's clock (`strftime('now')`) at
-- record time — the same pattern as the backup stamps (Task 014).

CREATE TABLE import_lineage (
    id            INTEGER PRIMARY KEY,          -- autoincrement; also the API id
    lineage_index INTEGER NOT NULL UNIQUE,      -- namespace offset (0 = legacy source)
    tag           TEXT NOT NULL,                -- user-visible label (file name by default)
    fingerprint   TEXT NOT NULL,                -- SHA-256 of the .mny bytes
    filename      TEXT,                         -- original upload name, when known
    source_path   TEXT NOT NULL,                -- per-job generated source SQLite (private)
    counts_json   TEXT NOT NULL,                -- per-table upserted row counts (JSON object)
    imported_at   TEXT NOT NULL                 -- UTC timestamp at recording time
);

CREATE INDEX idx_import_lineage_fingerprint ON import_lineage (fingerprint);