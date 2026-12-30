-- 0015_account_details — the three account-detail fields of issue
-- #21 (Reports T04). Money's ACCT carries them next to the fields
-- the 0002 rebuild already migrated; the real export fills
-- `mNum` on 4/67 rows, `amtLimit` on none and `amtOpen` on all
-- (zero) — so every column is nullable and the UI must keep
-- «missing» distinct from zero.
--
-- `customer_ref` = ACCT.mNum (TEXT, verbatim).
-- `credit_limit_minor` = ACCT.amtLimit, currency minor units
-- (×10000 — the 0007 budgets precedent: the `*_minor` suffix lives
-- on the SQL column only; the core model exposes `Amount`).
-- `opening_balance_minor` = ACCT.amtOpen, same encoding.
--
-- ETL policy: all three re-sync wholesale on re-runs (the family
-- policy — same axis as name/institution), user-created rows
-- (`source_id IS NULL`) never conflict and are never touched. The
-- account dialog does NOT edit them (absent from `AccountInput`
-- and from the update's column list, so an edit round trip keeps
-- the imported values — the 0004 icon columns' exception runs the
-- other way: those are user-only, these are source-only).
--
-- No index: the details table sorts client-side over the whole
-- account list (the page loads every account anyway).

ALTER TABLE accounts ADD COLUMN customer_ref TEXT;
ALTER TABLE accounts ADD COLUMN credit_limit_minor INTEGER;
ALTER TABLE accounts ADD COLUMN opening_balance_minor INTEGER;