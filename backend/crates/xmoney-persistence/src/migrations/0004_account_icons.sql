-- 0004_account_icons — per-account pictogram and colour (Task 016
-- follow-up). Both columns are user data (never ETL-seeded): the
-- ETL's accounts upsert lists its columns explicitly, so a re-run
-- leaves them untouched, exactly like `status` in 0003.
--
-- `icon_id` is a qualified entity-catalogue id (`account:bank-…`);
-- NULL means "use the kind's pictogram". `icon_color` is a hex
-- colour; NULL means "use the catalogue's suggested colour". The
-- catalogue itself lives in the frontend (presentation only).

ALTER TABLE accounts ADD COLUMN icon_id TEXT;
ALTER TABLE accounts ADD COLUMN icon_color TEXT;