-- Task 007: the transaction register's write path.
--
-- Both additions are XMoney's own features — the source has no status
-- column and TRN_SPLIT is empty (0 rows), so nothing is migrated into
-- them: the ETL seeds every transaction `uncleared` and splits start
-- empty. Append-only (the catalogue never edits applied migrations).

ALTER TABLE transactions
    ADD COLUMN status TEXT NOT NULL DEFAULT 'uncleared'
    CHECK (status IN ('uncleared', 'cleared', 'reconciled'));

CREATE TABLE transaction_splits (
    id             INTEGER PRIMARY KEY,
    transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    category_id    INTEGER REFERENCES categories(id),
    amount_minor   INTEGER NOT NULL,
    memo           TEXT
);

CREATE INDEX idx_transaction_splits_transaction ON transaction_splits(transaction_id);