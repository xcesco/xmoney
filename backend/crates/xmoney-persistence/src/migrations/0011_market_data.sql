-- 0011 — market data: provider listings & quote refresh (EPIC #3 /
-- issue #7, ADR-031).
--
--   * `security_listings` maps a security to a provider listing
--     (the port's `ListingRef`: provider + provider_key + optional
--     secondary key, MIC and quotation currency). The unique index
--     (security, provider, provider_key) is the refresh service's
--     idempotency key: re-creating a listing updates the mapping.
--     `manual = 1` marks a user-created mapping (every API write
--     sets it; the column distinguishes future auto-derived ones).
--   * `price_observations` gains the provider-quote columns via
--     ALTER (the 0004/0008 pattern — no rebuild, no FK
--     re-resolution): `observed_at`/`retrieved_at` (RFC 3339),
--     `previous_close_minor` (the same x10000 scale as every money
--     column) and `provider_key` — the provider NAME of the row,
--     NULL on ETL (source_id NOT NULL) and manual rows.
--   * The partial unique index (security, date, provider_key) WHERE
--     provider_key IS NOT NULL is the refresh upsert's conflict
--     target: one provider row per security and date, while the
--     ETL's wholesale re-sync (ON CONFLICT(source_id)) and the
--     manual entries (provider_key NULL) never collide with it.
--
-- SQLite allows multiple NULLs in a UNIQUE index, so the ETL rows
-- (provider_key NULL) coexist with the refreshed ones freely.

CREATE TABLE security_listings (
    id            INTEGER PRIMARY KEY,
    security_id   INTEGER NOT NULL REFERENCES securities(id) ON DELETE CASCADE,
    provider      TEXT NOT NULL,              -- e.g. 'milano-finanza'
    provider_key  TEXT NOT NULL,              -- e.g. the MF codiceStrumento
    provider_key2 TEXT,                       -- e.g. the MF stockCodeRT
    mic           TEXT,                       -- market identifier centre
    currency_iso  TEXT,                       -- quotation currency override
    manual        INTEGER NOT NULL DEFAULT 0
                  CHECK (manual IN (0, 1)),
    updated_at    TEXT NOT NULL               -- RFC 3339 (UTC)
);

CREATE UNIQUE INDEX uniq_listings_identity
    ON security_listings(security_id, provider, provider_key);
CREATE INDEX idx_listings_security ON security_listings(security_id);

ALTER TABLE price_observations ADD COLUMN observed_at TEXT;
ALTER TABLE price_observations ADD COLUMN retrieved_at TEXT;
ALTER TABLE price_observations ADD COLUMN previous_close_minor INTEGER
    CHECK (previous_close_minor IS NULL OR previous_close_minor >= 0);
ALTER TABLE price_observations ADD COLUMN provider_key TEXT;

CREATE UNIQUE INDEX uniq_price_obs_provider_date
    ON price_observations(security_id, date, provider_key)
    WHERE provider_key IS NOT NULL;