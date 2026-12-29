//! The quote refresh service (EPIC #3 / issue #7, ADR-031).
//!
//! Transport-neutral orchestration over the [`MarketDataProvider`]
//! port and the owned database: the same service backs the REST
//! endpoints (`xmoney-api`) and the Tauri commands (`desktop`).
//!
//! The refresh contract, in order — every step is observable through
//! the [`QuoteRefreshOutcome`] kind:
//!
//! 1. **dedupe** — a listing already in flight in another thread is
//!    not fetched twice (`deduped`);
//! 2. **cache** — a quote fetched within the TTL is served without
//!    a provider call (`cached`);
//! 3. **rate limit** — per-listing call window: at most one provider
//!    call per listing per `rate_limit` (`rate_limited`, the last
//!    valid quote is carried);
//! 4. **provider** — the quote is fetched, recorded through the
//!    refresh upsert (`refreshed`) and cached;
//! 5. **failure** — the provider error carries the last valid quote
//!    (`stale`), or nothing to carry (`failed`);
//! 6. **unconfigured** — no provider wired (fresh installs, the
//!    offline mode): every listing answers `unconfigured` with its
//!    last recorded quote. The status endpoint keeps working — the
//!    acceptance criterion "usable offline with the last quotes and
//!    their dates" never depends on the network.
//!
//! The cache/rate-limit windows live in-process (`Mutex` maps): a
//! restart empties them and the first refresh re-fetches — the
//! recorded observations are the durable store, the cache is only a
//! call-spending optimisation.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError, RwLock};
use std::time::{Duration, Instant};

use xmoney_core::domain::Amount;
use xmoney_core::market_data::{
    epoch_ms_to_rfc3339, now_epoch_ms, now_rfc3339, ListingRef, MarketDataError,
    MarketDataProvider, Quote,
};
use xmoney_core::owned::{
    FxQuote, OwnedAccess, OwnedListing, ProviderSummary, QuoteHistoryInput, QuoteHistoryReport,
    QuoteRefreshOutcome, QuoteStatusReport, RecordedQuote, RefreshReport,
};
use xmoney_core::Error;
use xmoney_persistence::OwnedDatabase;

use crate::errors::ApiError;

/// The refresh configuration (issue #7): every window is settable —
/// the acceptance criterion "configurable refresh frequency" is the
/// `XMONEY_QUOTE_*_SECS` env family (see [`QuoteConfig::from_env`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct QuoteConfig {
    /// How long a fetched quote is served from the in-process cache
    /// without a provider call.
    pub ttl: Duration,
    /// The per-listing minimum spacing between provider calls.
    pub rate_limit: Duration,
    /// A quote whose `retrieved_at` is older than this is flagged
    /// `stale` by the status reading.
    pub stale_after: Duration,
}

impl QuoteConfig {
    /// The defaults (ADR-031): a 5-minute cache, 60 seconds between
    /// provider calls per listing, 24 hours of validity.
    pub fn defaults() -> Self {
        Self {
            ttl: Duration::from_secs(300),
            rate_limit: Duration::from_secs(60),
            stale_after: Duration::from_secs(86_400),
        }
    }

    /// Reads `XMONEY_QUOTE_TTL_SECS`, `XMONEY_QUOTE_RATE_LIMIT_SECS`
    /// and `XMONEY_QUOTE_STALE_SECS`; an absent/malformed value
    /// falls back to the default of that window (never an error —
    /// the service must boot on a fresh install).
    pub fn from_env() -> Self {
        let defaults = Self::defaults();
        Self {
            ttl: env_secs("XMONEY_QUOTE_TTL_SECS").unwrap_or(defaults.ttl),
            rate_limit: env_secs("XMONEY_QUOTE_RATE_LIMIT_SECS").unwrap_or(defaults.rate_limit),
            stale_after: env_secs("XMONEY_QUOTE_STALE_SECS").unwrap_or(defaults.stale_after),
        }
    }
}

fn env_secs(name: &str) -> Option<Duration> {
    std::env::var(name)
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map(Duration::from_secs)
}

/// A cached quote with its fetch instant.
struct CacheEntry {
    quote: Quote,
    at: Instant,
}

struct Inner {
    owned: OwnedDatabase,
    /// The quotes provider (`None` = the offline/unwired mode).
    quotes: Option<Arc<dyn MarketDataProvider>>,
    /// The FX provider (may be the same adapter; `None` = no FX).
    fx: Option<Arc<dyn MarketDataProvider>>,
    config: QuoteConfig,
    /// The TTL cache: listing key → quote.
    cache: Mutex<HashMap<String, CacheEntry>>,
    /// The per-listing rate windows: listing key → last call.
    call_windows: Mutex<HashMap<String, Instant>>,
    /// The in-flight dedupe set (listing keys being fetched now).
    inflight: Mutex<HashSet<String>>,
    /// The last refresh report (the status endpoint exposes it).
    last_report: RwLock<Option<RefreshReport>>,
}

/// The cloneable quote refresh service ([`Inner`] behind an `Arc`).
#[derive(Clone)]
pub struct QuoteRefreshService {
    inner: Arc<Inner>,
}

impl QuoteRefreshService {
    /// Builds the service. `quotes`/`fx` are `None` in the
    /// offline/unwired mode (every listing answers `unconfigured`).
    pub fn new(
        owned: OwnedDatabase,
        quotes: Option<Arc<dyn MarketDataProvider>>,
        fx: Option<Arc<dyn MarketDataProvider>>,
        config: QuoteConfig,
    ) -> Self {
        Self {
            inner: Arc::new(Inner {
                owned,
                quotes,
                fx,
                config,
                cache: Mutex::new(HashMap::new()),
                call_windows: Mutex::new(HashMap::new()),
                inflight: Mutex::new(HashSet::new()),
                last_report: RwLock::new(None),
            }),
        }
    }

    /// The unwired variant (fresh installs, test harnesses):
    /// defaults + no providers.
    pub fn unconfigured(owned: OwnedDatabase) -> Self {
        Self::new(owned, None, None, QuoteConfig::defaults())
    }

    /// The effective configuration.
    pub fn config(&self) -> QuoteConfig {
        self.inner.config
    }

    /// The provider summary (the status endpoint's header): whether
    /// a provider is wired and the three windows.
    pub fn summary(&self) -> ProviderSummary {
        ProviderSummary {
            configured: self.inner.quotes.is_some(),
            name: self
                .inner
                .quotes
                .as_ref()
                .map(|p| p.provider().to_string()),
            ttl_secs: self.inner.config.ttl.as_secs(),
            rate_limit_secs: self.inner.config.rate_limit.as_secs(),
            stale_after_secs: self.inner.config.stale_after.as_secs(),
        }
    }

    /// The last refresh report, when one ran through this instance.
    pub fn last_report(&self) -> Option<RefreshReport> {
        self.inner
            .last_report
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Refreshes every listing (or just `security`'s ones): the
    /// six-step contract above, one outcome per listing, in listing
    /// order. The report is also kept for the status reading.
    pub fn refresh(&self, security: Option<i64>) -> std::result::Result<RefreshReport, ApiError> {
        let listings = self
            .inner
            .owned
            .listings()
            .map_err(ApiError::from_core)?;
        let targets: Vec<OwnedListing> = listings
            .into_iter()
            .filter(|l| security.map_or(true, |s| l.security_id == s))
            .collect();
        let mut outcomes = Vec::with_capacity(targets.len());
        for listing in &targets {
            outcomes.push(self.refresh_one(listing));
        }
        let report = RefreshReport {
            at: now_rfc3339(),
            outcomes,
        };
        *self
            .inner
            .last_report
            .write()
            .unwrap_or_else(PoisonError::into_inner) = Some(report.clone());
        Ok(report)
    }

    /// The freshness report: every recorded quote with its listing
    /// identity, `stale` computed against the configured window
    /// (lexicographic RFC 3339 comparison — the fixed `…Z` format
    /// orders chronologically), plus the provider summary and the
    /// last refresh report.
    pub fn status(&self) -> std::result::Result<QuoteStatusReport, ApiError> {
        let mut quotes = self
            .inner
            .owned
            .quote_status(None)
            .map_err(ApiError::from_core)?;
        let window_ms = self
            .inner
            .config
            .stale_after
            .as_millis()
            .min(i64::MAX as u128) as i64;
        let cutoff = epoch_ms_to_rfc3339(now_epoch_ms().saturating_sub(window_ms));
        for q in &mut quotes {
            q.stale = match &q.retrieved_at {
                // Never fetched (a listing without any observation):
                // the UI labels it — the acceptance criterion is a
                // clear date/validity, never a silent guess.
                None => true,
                Some(ts) => ts.as_str() < cutoff.as_str(),
            };
        }
        Ok(QuoteStatusReport {
            provider: self.summary(),
            quotes,
            last_refresh: self.last_report(),
        })
    }

    /// Backfills a provider history: the listing of `input.security_id`
    /// resolves (the first by id — the same rule the status reading
    /// uses), the provider serves the range and every CLOSE is
    /// recorded through the refresh route.
    pub fn backfill_history(
        &self,
        input: &QuoteHistoryInput,
    ) -> std::result::Result<QuoteHistoryReport, ApiError> {
        input.validate().map_err(ApiError::from_core)?;
        let listing = self.listing_for(input.security_id)?;
        let provider = self.provider_or_missing()?;
        let points = provider
            .history(
                &listing_ref(&listing),
                input.from.as_deref(),
                input.to.as_deref(),
            )
            .map_err(provider_error)?;
        let recorded = self
            .inner
            .owned
            .record_history(listing.security_id, &listing.provider, &points)
            .map_err(ApiError::from_core)?;
        Ok(QuoteHistoryReport {
            security_id: input.security_id,
            recorded,
            first: points.first().map(|p| p.date.clone()),
            last: points.last().map(|p| p.date.clone()),
        })
    }

    /// One FX rate through the FX provider (the Frankfurter adapter
    /// in production; the fake in tests). No provider wired →
    /// `rate: None` with `provider: None` (the offline reading);
    /// the provider answering `Ok(None)` → the same shape (the pair
    /// is unknown to it — not an error).
    pub fn fx_rate(
        &self,
        from: &str,
        to: &str,
        on: Option<&str>,
    ) -> std::result::Result<FxQuote, ApiError> {
        let from = from.trim().to_ascii_uppercase();
        let to = to.trim().to_ascii_uppercase();
        if from.is_empty() || to.is_empty() {
            return Err(ApiError::from_core(Error::InvalidParameter(
                "'from' and 'to' are required currency codes".into(),
            )));
        }
        let on = match on {
            None => None,
            Some(raw) => {
                let normalised = xmoney_core::repository::normalise_date(
                    Some(raw.to_string()),
                    "on",
                )
                .map_err(ApiError::from_core)?;
                normalised
            }
        };
        match &self.inner.fx {
            Some(provider) => {
                let rate = provider.fx(&from, &to, on.as_deref()).map_err(provider_error)?;
                Ok(FxQuote {
                    from,
                    to,
                    on,
                    rate,
                    provider: Some(provider.provider().to_string()),
                })
            }
            None => Ok(FxQuote {
                from,
                to,
                on,
                rate: None,
                provider: None,
            }),
        }
    }

    // -- internals -----------------------------------------------------------

    fn listing_for(&self, security_id: i64) -> std::result::Result<OwnedListing, ApiError> {
        let listings = self
            .inner
            .owned
            .listings()
            .map_err(ApiError::from_core)?;
        listings
            .into_iter()
            .filter(|l| l.security_id == security_id)
            .min_by_key(|l| l.id)
            .ok_or_else(|| {
                ApiError::from_core(Error::NotFound(format!(
                    "listing for security {security_id}"
                )))
            })
    }

    fn provider_or_missing(&self) -> std::result::Result<Arc<dyn MarketDataProvider>, ApiError> {
        self.inner.quotes.clone().ok_or_else(|| {
            ApiError::custom(
                "source_missing",
                "no market data provider configured",
            )
        })
    }

    /// One listing through the six-step contract (the inflight
    /// claim/release wraps it so a concurrent refresh of the same
    /// listing answers `deduped`).
    fn refresh_one(&self, listing: &OwnedListing) -> QuoteRefreshOutcome {
        let key = listing_key(listing);
        let claimed = {
            let mut inflight = self
                .inner
                .inflight
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            inflight.insert(key.clone())
        };
        if !claimed {
            let (price, observed_at, retrieved_at) = self.carried(listing, &key);
            return outcome(listing, "deduped", price, observed_at, retrieved_at, None);
        }
        let result = self.refresh_one_claimed(listing, &key);
        self.inner
            .inflight
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&key);
        result
    }

    fn refresh_one_claimed(&self, listing: &OwnedListing, key: &str) -> QuoteRefreshOutcome {
        // 2. The unwired mode: the last recorded quote, no call.
        let provider = match self.provider_or_missing() {
            Ok(provider) => provider,
            Err(_) => {
                let (price, observed_at, retrieved_at) = self.carried(listing, key);
                return outcome(listing, "unconfigured", price, observed_at, retrieved_at, None);
            }
        };
        // 3. The fresh cache window.
        {
            let cache = self
                .inner
                .cache
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if let Some(entry) = cache.get(key) {
                if entry.at.elapsed() < self.inner.config.ttl {
                    return outcome(
                        listing,
                        "cached",
                        Some(entry.quote.price),
                        Some(entry.quote.market_ts.clone()),
                        Some(entry.quote.retrieved_ts.clone()),
                        None,
                    );
                }
            }
        }
        // 4. The per-listing rate window.
        {
            let mut windows = self
                .inner
                .call_windows
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if windows
                .get(key)
                .is_some_and(|at| at.elapsed() < self.inner.config.rate_limit)
            {
                let (price, observed_at, retrieved_at) = self.carried(listing, key);
                return outcome(
                    listing,
                    "rate_limited",
                    price,
                    observed_at,
                    retrieved_at,
                    None,
                );
            }
            windows.insert(key.to_string(), Instant::now());
        }
        // 5. The provider call.
        match provider.quote(&listing_ref(listing)) {
            Ok(quote) => {
                let date = match quote.market_ts.get(..10) {
                    Some(d) => d.to_string(),
                    None => now_rfc3339()[..10].to_string(),
                };
                let recorded = RecordedQuote {
                    security_id: listing.security_id,
                    provider: listing.provider.clone(),
                    date,
                    price: quote.price,
                    previous_close: quote.previous_close,
                    observed_at: Some(quote.market_ts.clone()),
                    retrieved_at: Some(quote.retrieved_ts.clone()),
                };
                match self.inner.owned.record_quote(&recorded) {
                    Ok(stored) => {
                        if let Ok(mut cache) = self.inner.cache.lock() {
                            cache.insert(
                                key.to_string(),
                                CacheEntry {
                                    quote: quote.clone(),
                                    at: Instant::now(),
                                },
                            );
                        }
                        outcome(
                            listing,
                            "refreshed",
                            Some(stored.price),
                            stored.observed_at,
                            stored.retrieved_at,
                            None,
                        )
                    }
                    Err(e) => {
                        // The provider answered; the store did not.
                        outcome(
                            listing,
                            "failed",
                            None,
                            None,
                            None,
                            Some(e.code().to_string()),
                        )
                    }
                }
            }
            Err(e) => {
                // 6. The failure path: carry the last valid quote
                //    (stale) when there is one, else failed.
                let (price, observed_at, retrieved_at) = self.carried(listing, key);
                let kind = if price.is_some() { "stale" } else { "failed" };
                outcome(
                    listing,
                    kind,
                    price,
                    observed_at,
                    retrieved_at,
                    Some(e.code().to_string()),
                )
            }
        }
    }

    /// The last quote a listing can carry: the TTL cache first
    /// (freshest), then the recorded observations. `None` triples
    /// when there is nothing to carry.
    fn carried(
        &self,
        listing: &OwnedListing,
        key: &str,
    ) -> (Option<Amount>, Option<String>, Option<String>) {
        if let Ok(cache) = self.inner.cache.lock() {
            if let Some(entry) = cache.get(key) {
                return (
                    Some(entry.quote.price),
                    Some(entry.quote.market_ts.clone()),
                    Some(entry.quote.retrieved_ts.clone()),
                );
            }
        }
        if let Ok(rows) = self.inner.owned.quote_status(Some(listing.security_id)) {
            if let Some(row) = rows.first() {
                return (row.last_price, row.observed_at.clone(), row.retrieved_at.clone());
            }
        }
        (None, None, None)
    }
}

/// The cache/rate/dedupe key of a listing: `provider/provider_key`.
fn listing_key(listing: &OwnedListing) -> String {
    format!("{}/{}", listing.provider, listing.provider_key)
}

/// The port's listing reference, built from the owned listing
/// (currency override included — the adapter reads it).
fn listing_ref(listing: &OwnedListing) -> ListingRef {
    ListingRef {
        provider: listing.provider.clone(),
        provider_key: listing.provider_key.clone(),
        provider_key2: listing.provider_key2.clone(),
        currency_iso: listing.currency_iso.clone(),
    }
}

fn outcome(
    listing: &OwnedListing,
    kind: &str,
    price: Option<Amount>,
    observed_at: Option<String>,
    retrieved_at: Option<String>,
    error: Option<String>,
) -> QuoteRefreshOutcome {
    QuoteRefreshOutcome {
        security_id: listing.security_id,
        security_name: listing.security_name.clone(),
        provider: listing.provider.clone(),
        provider_key: listing.provider_key.clone(),
        kind: kind.to_string(),
        price,
        observed_at,
        retrieved_at,
        error,
    }
}

/// Maps a provider error onto the stable code/message pair — the
/// `market_data_*` codes ride the [`ApiError`] envelope unchanged
/// (the HTTP status mapping lives in `xmoney-api`).
fn provider_error(e: MarketDataError) -> ApiError {
    ApiError::custom(e.code(), e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use xmoney_core::owned::ListingInput;
    use xmoney_marketdata::fake::{FakeProvider, FAKE_PROVIDER};

    /// A fresh owned database with one seeded security (the ETL
    /// owns the securities family — the tests seed it raw).
    fn seeded_db(tag: &str) -> (OwnedDatabase, i64) {
        let path = std::env::temp_dir().join(format!(
            "xmoney-quotes-{}-{}-{}",
            tag,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.subsec_nanos())
                .unwrap_or(0)
        ));
        let owned = OwnedDatabase::open(&path.join("xmoney.sqlite")).expect("open");
        let conn = owned.connect().expect("connect");
        conn.execute_batch(
            "INSERT INTO currencies (id, source_id, name, iso_code)
             VALUES (1, 43, 'Euro', 'EUR');
             INSERT INTO securities (id, source_id, name, currency_id)
             VALUES (1, 10, 'Alpha', 1), (2, 11, 'Beta', 1);",
        )
        .expect("seed");
        drop(conn);
        (owned, 1)
    }

    fn listing_input(security_id: i64, provider_key: &str) -> ListingInput {
        ListingInput {
            security_id,
            provider: FAKE_PROVIDER.to_string(),
            provider_key: provider_key.to_string(),
            provider_key2: None,
            mic: None,
            currency_iso: Some("EUR".to_string()),
            manual: true,
        }
    }

    fn fake_service(
        owned: OwnedDatabase,
        fake: FakeProvider,
        config: QuoteConfig,
    ) -> (QuoteRefreshService, FakeProvider) {
        let provider: Arc<dyn MarketDataProvider> = Arc::new(fake.clone());
        let service =
            QuoteRefreshService::new(owned, Some(provider.clone()), Some(provider), config);
        (service, fake)
    }

    #[test]
    fn unconfigured_refresh_answers_unconfigured_and_records_nothing() {
        let (owned, security_id) = seeded_db("unconfigured");
        owned
            .create_listing(&listing_input(security_id, "A2A"))
            .expect("listing");
        let service = QuoteRefreshService::unconfigured(owned.clone());

        let report = service.refresh(None).expect("refresh");
        assert_eq!(report.outcomes.len(), 1);
        assert_eq!(report.outcomes[0].kind, "unconfigured");
        assert_eq!(report.outcomes[0].security_id, security_id);
        assert!(report.outcomes[0].price.is_none());
        assert!(!report.at.is_empty());
        // The report is kept for the status reading.
        assert_eq!(
            service.last_report().map(|r| r.at),
            Some(report.at.clone())
        );

        let status = service.status().expect("status");
        assert!(!status.provider.configured);
        assert!(status.provider.name.is_none());
        assert_eq!(status.quotes.len(), 1);
        assert!(status.quotes[0].stale, "never fetched → stale");
        assert_eq!(
            status.last_refresh.as_ref().map(|r| r.at.clone()),
            Some(report.at)
        );

        // The FX reading degrades the same way (no provider, no rate).
        let fx = service.fx_rate("EUR", "USD", None).expect("fx");
        assert_eq!(fx.rate, None);
        assert_eq!(fx.provider, None);
    }

    #[test]
    fn refresh_records_the_quote_through_the_refresh_route() {
        let (owned, security_id) = seeded_db("record");
        owned
            .create_listing(&listing_input(security_id, "A2A"))
            .expect("listing");
        let fake = FakeProvider::new().with_quote("A2A", FakeProvider::canonical_quote("EUR"));
        let (service, fake) = fake_service(owned.clone(), fake, QuoteConfig::defaults());

        let report = service.refresh(None).expect("refresh");
        assert_eq!(report.outcomes[0].kind, "refreshed");
        assert_eq!(fake.quote_calls(), 1);
        let outcome = &report.outcomes[0];
        assert_eq!(outcome.price, Some(FakeProvider::canonical_quote("EUR").price));
        assert_eq!(
            outcome.observed_at.as_deref(),
            Some("2026-06-30T12:00:00Z")
        );

        // The observation is stored with the provider routing.
        let q = xmoney_core::owned::PriceObservationQuery::new(None, None, None).expect("query");
        let observations = owned.price_observations(&q).expect("observations");
        assert_eq!(observations.len(), 1);
        assert_eq!(observations[0].provider_key.as_deref(), Some(FAKE_PROVIDER));
        assert_eq!(observations[0].date, "2026-06-30");
        assert!(observations[0].source_id.is_none());
        assert_eq!(
            observations[0].previous_close,
            FakeProvider::canonical_quote("EUR").previous_close
        );

        // The status reading now resolves the listing identity and
        // flags staleness against the 24 h window (the fake's fixed
        // June timestamps are older than any default run).
        let status = service.status().expect("status");
        assert!(status.provider.configured);
        assert_eq!(status.provider.name.as_deref(), Some(FAKE_PROVIDER));
        assert_eq!(status.quotes[0].provider.as_deref(), Some(FAKE_PROVIDER));
        assert_eq!(status.quotes[0].provider_key.as_deref(), Some("A2A"));
        assert_eq!(status.quotes[0].last_date.as_deref(), Some("2026-06-30"));
        assert!(status.quotes[0].stale);
    }

    #[test]
    fn the_ttl_cache_serves_without_a_provider_call() {
        let (owned, security_id) = seeded_db("cache");
        owned
            .create_listing(&listing_input(security_id, "A2A"))
            .expect("listing");
        let fake = FakeProvider::new().with_quote("A2A", FakeProvider::canonical_quote("EUR"));
        let config = QuoteConfig {
            ttl: Duration::from_secs(300),
            rate_limit: Duration::from_secs(0),
            stale_after: Duration::from_secs(86_400),
        };
        let (service, fake) = fake_service(owned.clone(), fake, config);

        let first = service.refresh(None).expect("refresh");
        assert_eq!(first.outcomes[0].kind, "refreshed");
        // Within the TTL: served from the cache, no second call.
        let second = service.refresh(None).expect("refresh");
        assert_eq!(second.outcomes[0].kind, "cached");
        assert_eq!(second.outcomes[0].price, first.outcomes[0].price);
        assert_eq!(fake.quote_calls(), 1);
        // An expired window (ttl = 0) fetches again — a second
        // service over the same database (its cache is empty and
        // ttl 0 never caches): it must call the provider.
        let expired = QuoteConfig {
            ttl: Duration::from_secs(0),
            ..config
        };
        let (service2, fake2) = fake_service(owned.clone(), fake.clone(), expired);
        // The cache belongs to the first service — a second service
        // with ttl 0 must call the provider.
        let third = service2.refresh(None).expect("refresh");
        assert_eq!(third.outcomes[0].kind, "refreshed");
        // The counter is **shared across clones**: 1 call from the
        // first service + 1 from the expired-window service.
        assert_eq!(fake2.quote_calls(), 2);
        // …and the same provider key answers from the second
        // service's own cache on the next call.
        let _ = fake;
    }

    #[test]
    fn the_rate_limit_spaces_provider_calls_per_listing() {
        let (owned, alpha) = seeded_db("rate");
        owned
            .create_listing(&listing_input(alpha, "A2A"))
            .expect("listing alpha");
        owned
            .create_listing(&listing_input(2, "BTZ"))
            .expect("listing beta");
        let fake = FakeProvider::new()
            .with_quote("A2A", FakeProvider::canonical_quote("EUR"))
            .with_quote("BTZ", FakeProvider::canonical_quote("EUR"));
        let config = QuoteConfig {
            ttl: Duration::from_secs(0),
            rate_limit: Duration::from_secs(60),
            stale_after: Duration::from_secs(86_400),
        };
        let (service, fake) = fake_service(owned, fake, config);

        // First run: both listings fetched (their own windows).
        let first = service.refresh(None).expect("refresh");
        assert!(first
            .outcomes
            .iter()
            .all(|o| o.kind == "refreshed"));
        assert_eq!(fake.quote_calls(), 2);

        // Second run inside the window: rate_limited, the last valid
        // quote carried (the observations are recorded).
        let second = service.refresh(None).expect("refresh");
        assert!(
            second.outcomes.iter().all(|o| o.kind == "rate_limited"),
            "{:?}",
            second.outcomes
        );
        assert!(second.outcomes.iter().all(|o| o.price.is_some()));
        assert_eq!(fake.quote_calls(), 2, "no provider call");

        // A single-listing refresh is rate_limited the same way.
        let one = service.refresh(Some(alpha)).expect("refresh");
        assert_eq!(one.outcomes.len(), 1);
        assert_eq!(one.outcomes[0].kind, "rate_limited");
    }

    #[test]
    fn a_provider_failure_carries_the_last_valid_quote() {
        let (owned, security_id) = seeded_db("stale");
        owned
            .create_listing(&listing_input(security_id, "A2A"))
            .expect("listing");
        // A prior observation exists (the ETL/manual family or an
        // earlier successful refresh): the failure carries it.
        owned
            .record_quote(&RecordedQuote {
                security_id,
                provider: FAKE_PROVIDER.to_string(),
                date: "2026-06-29".into(),
                price: Amount::from_currency_units(99.0),
                previous_close: None,
                observed_at: Some("2026-06-29T17:30:00Z".into()),
                retrieved_at: Some("2026-06-29T17:31:00Z".into()),
            })
            .expect("prior quote");

        let fake = FakeProvider::new()
            .with_quote_error("A2A", MarketDataError::Timeout);
        let (service, _) = fake_service(owned, fake, QuoteConfig::defaults());

        let report = service.refresh(None).expect("refresh");
        assert_eq!(report.outcomes[0].kind, "stale");
        assert_eq!(report.outcomes[0].error.as_deref(), Some("market_data_timeout"));
        assert_eq!(
            report.outcomes[0].price,
            Some(Amount::from_currency_units(99.0))
        );
        assert_eq!(
            report.outcomes[0].observed_at.as_deref(),
            Some("2026-06-29T17:30:00Z")
        );

        // With nothing to carry, the same failure is `failed`.
        let (owned2, security2) = seeded_db("failed");
        owned2
            .create_listing(&listing_input(security2, "A2A"))
            .expect("listing");
        let fake2 = FakeProvider::new()
            .with_quote_error("A2A", MarketDataError::Unavailable("down".into()));
        let (service2, _) = fake_service(owned2, fake2, QuoteConfig::defaults());
        let report2 = service2.refresh(None).expect("refresh");
        assert_eq!(report2.outcomes[0].kind, "failed");
        assert!(report2.outcomes[0].price.is_none());
        assert_eq!(
            report2.outcomes[0].error.as_deref(),
            Some("market_data_unavailable")
        );
    }

    #[test]
    fn concurrent_refreshes_dedupe_the_provider_call() {
        let (owned, security_id) = seeded_db("dedupe");
        owned
            .create_listing(&listing_input(security_id, "A2A"))
            .expect("listing");
        // A provably slow provider: both threads are in flight at
        // the same time, the loser answers `deduped`.
        let fake = FakeProvider::new()
            .with_quote("A2A", FakeProvider::canonical_quote("EUR"))
            .with_quote_delay(Duration::from_millis(150));
        let (service, fake) = fake_service(owned, fake, QuoteConfig::defaults());

        let service_a = service.clone();
        let service_b = service.clone();
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let (tx_a, rx_a) = std::sync::mpsc::channel();
        let (tx_b, rx_b) = std::sync::mpsc::channel();
        let barrier_a = Arc::clone(&barrier);
        let barrier_b = Arc::clone(&barrier);
        std::thread::spawn(move || {
            barrier_a.wait();
            tx_a.send(service_a.refresh(None)).unwrap();
        });
        std::thread::spawn(move || {
            barrier_b.wait();
            tx_b.send(service_b.refresh(None)).unwrap();
        });
        let a = rx_a.recv().expect("thread a").expect("refresh a");
        let b = rx_b.recv().expect("thread b").expect("refresh b");

        let mut kinds: Vec<&str> = vec![&a.outcomes[0].kind, &b.outcomes[0].kind];
        kinds.sort();
        assert_eq!(kinds, vec!["deduped", "refreshed"]);
        assert_eq!(fake.quote_calls(), 1, "exactly one provider call");
    }

    #[test]
    fn backfill_history_records_the_closes() {
        let (owned, security_id) = seeded_db("history");
        owned
            .create_listing(&listing_input(security_id, "A2A"))
            .expect("listing");
        let fake = FakeProvider::new().with_history("A2A", FakeProvider::canonical_history());
        let (service, _fake) = fake_service(owned.clone(), fake, QuoteConfig::defaults());

        let input = QuoteHistoryInput {
            security_id,
            from: Some("2026-06-27".into()),
            to: None,
        };
        let report = service.backfill_history(&input).expect("backfill");
        // The canonical history is 06-26/27/29/30 + 07-01; the
        // `from` filter is inclusive: 06-27, 06-29, 06-30, 07-01.
        assert_eq!(report.recorded, 4);
        assert_eq!(report.first.as_deref(), Some("2026-06-27"));
        assert_eq!(report.last.as_deref(), Some("2026-07-01"));

        let q = xmoney_core::owned::PriceObservationQuery::new(None, None, None).expect("query");
        let observations = owned.price_observations(&q).expect("observations");
        assert_eq!(observations.len(), 4);
        assert!(observations
            .iter()
            .all(|o| o.provider_key.as_deref() == Some(FAKE_PROVIDER)));

        // An unknown security is not_found; an unwired service is
        // source_missing; a reversed range is invalid_parameter.
        let err = service
            .backfill_history(&QuoteHistoryInput {
                security_id: 99,
                from: None,
                to: None,
            })
            .expect_err("unknown security");
        assert_eq!(err.code, "not_found");
        let (owned2, security2) = seeded_db("history-unconfigured");
        owned2
            .create_listing(&listing_input(security2, "A2A"))
            .expect("listing");
        let unwired = QuoteRefreshService::unconfigured(owned2);
        let err = unwired
            .backfill_history(&QuoteHistoryInput {
                security_id: security2,
                from: None,
                to: None,
            })
            .expect_err("unconfigured");
        assert_eq!(err.code, "source_missing");
        let err = service
            .backfill_history(&QuoteHistoryInput {
                security_id,
                from: Some("2026-07-01".into()),
                to: Some("2026-06-26".into()),
            })
            .expect_err("reversed");
        assert_eq!(err.code, "invalid_parameter");
    }

    #[test]
    fn fx_rate_answers_the_provider_rate() {
        let (owned, _) = seeded_db("fx");
        let fake = FakeProvider::new().with_fx("EUR", "USD", 1.0677);
        let (service, _) = fake_service(owned, fake, QuoteConfig::defaults());

        let fx = service.fx_rate("EUR", "USD", None).expect("fx");
        assert_eq!(fx.rate, Some(1.0677));
        assert_eq!(fx.provider.as_deref(), Some(FAKE_PROVIDER));
        // An unknown pair is Ok(None), never an error.
        let fx = service.fx_rate("EUR", "CHF", None).expect("fx");
        assert_eq!(fx.rate, None);
        // The codes normalise.
        let fx = service.fx_rate(" eur ", "usd", None).expect("fx");
        assert_eq!((fx.from.as_str(), fx.to.as_str()), ("EUR", "USD"));
        // A blank code is invalid.
        let err = service.fx_rate("", "USD", None).expect_err("blank");
        assert_eq!(err.code, "invalid_parameter");
    }

    #[test]
    fn quote_config_reads_the_env_family() {
        std::env::set_var("XMONEY_QUOTE_TTL_SECS", "42");
        std::env::set_var("XMONEY_QUOTE_RATE_LIMIT_SECS", "not-a-number");
        std::env::remove_var("XMONEY_QUOTE_STALE_SECS");
        let config = QuoteConfig::from_env();
        assert_eq!(config.ttl, Duration::from_secs(42));
        assert_eq!(config.rate_limit, Duration::from_secs(60), "the default");
        assert_eq!(config.stale_after, Duration::from_secs(86_400));
        std::env::remove_var("XMONEY_QUOTE_TTL_SECS");
        std::env::remove_var("XMONEY_QUOTE_RATE_LIMIT_SECS");
    }
}