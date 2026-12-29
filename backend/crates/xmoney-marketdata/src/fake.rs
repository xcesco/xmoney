//! The deterministic, network-free [`MarketDataProvider`] for every
//! test layer (ADR-031: the fake-provider tests never touch the
//! network). Values are seeded explicitly; an unseeded key answers
//! [`MarketDataError::NotFound`] — a fake never invents a price
//! either.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use xmoney_core::market_data::{
    HistoryPoint, ListingRef, MarketDataError, MarketDataProvider, ProviderInstrument, Quote,
};
use xmoney_core::domain::Amount;

/// The fake's provider handle.
pub const FAKE_PROVIDER: &str = "fake";

/// A seeded provider: quotes, histories, instruments and FX rates
/// under explicit keys. The failure/concurrency knobs (error
/// injection, artificial delay, the **shared** call counter) exist
/// for the refresh-service tests (issue #7): the counter rides an
/// `Arc<AtomicUsize>`, so it survives the clones the service and the
/// test hold of the same fake.
#[derive(Debug, Clone, Default)]
pub struct FakeProvider {
    quotes: BTreeMap<String, Quote>,
    histories: BTreeMap<String, Vec<HistoryPoint>>,
    instruments: Vec<ProviderInstrument>,
    fx_rates: BTreeMap<(String, String), f64>,
    quote_errors: BTreeMap<String, MarketDataError>,
    quote_delay: Duration,
    calls: Arc<AtomicUsize>,
}

impl FakeProvider {
    /// An empty fake (every lookup 404s / `None`s).
    pub fn new() -> Self {
        Self::default()
    }

    /// Seed a quote under a provider key.
    pub fn with_quote(mut self, key: &str, quote: Quote) -> Self {
        self.quotes.insert(key.to_string(), quote);
        self
    }

    /// Seed a history under a provider key (stored oldest-first).
    pub fn with_history(mut self, key: &str, points: Vec<HistoryPoint>) -> Self {
        self.histories.insert(key.to_string(), points);
        self
    }

    /// Seed a resolvable instrument.
    pub fn with_instrument(mut self, instrument: ProviderInstrument) -> Self {
        self.instruments.push(instrument);
        self
    }

    /// Seed an FX rate (`1 from = rate to`).
    pub fn with_fx(mut self, from: &str, to: &str, rate: f64) -> Self {
        self.fx_rates.insert((from.to_string(), to.to_string()), rate);
        self
    }

    /// Inject a failure for one key's `quote()` (the refresh
    /// service's stale/failed paths).
    pub fn with_quote_error(mut self, key: &str, error: MarketDataError) -> Self {
        self.quote_errors.insert(key.to_string(), error);
        self
    }

    /// Make every `quote()` call sleep `delay` first — the
    /// concurrent/dedupe tests need a provably slow provider.
    pub fn with_quote_delay(mut self, delay: Duration) -> Self {
        self.quote_delay = delay;
        self
    }

    /// The total `quote()` calls so far (shared across clones of
    /// this fake — read it through any copy).
    pub fn quote_calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    /// A canonical deterministic quote (the test-suite fixture):
    /// 100.00 EUR, previous close 95.00, fixed timestamps.
    pub fn canonical_quote(currency: &str) -> Quote {
        Quote {
            price: Amount::from_currency_units(100.0),
            currency: currency.to_string(),
            market_ts: "2026-06-30T12:00:00Z".to_string(),
            retrieved_ts: "2026-06-30T12:00:05Z".to_string(),
            previous_close: Some(Amount::from_currency_units(95.0)),
            delay_minutes: None,
        }
    }

    /// A canonical deterministic daily history: five points around a
    /// fixed seed, oldest first. The bars carry no currency of their
    /// own — the currency rides the quote.
    pub fn canonical_history() -> Vec<HistoryPoint> {
        [
            ("2026-06-26", 96.0),
            ("2026-06-27", 97.5),
            ("2026-06-29", 98.0),
            ("2026-06-30", 99.0),
            ("2026-07-01", 100.0),
        ]
        .into_iter()
        .map(|(date, close)| HistoryPoint {
            date: date.to_string(),
            open: Amount::from_currency_units(close - 1.0),
            high: Amount::from_currency_units(close + 1.0),
            low: Amount::from_currency_units(close - 2.0),
            close: Amount::from_currency_units(close),
            volume: Some(1000),
        })
        .collect()
    }
}

impl MarketDataProvider for FakeProvider {
    fn provider(&self) -> &'static str {
        FAKE_PROVIDER
    }

    fn quote(&self, listing: &ListingRef) -> Result<Quote, MarketDataError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        if !self.quote_delay.is_zero() {
            std::thread::sleep(self.quote_delay);
        }
        if let Some(error) = self.quote_errors.get(&listing.provider_key) {
            return Err(error.clone());
        }
        self.quotes
            .get(&listing.provider_key)
            .cloned()
            .ok_or_else(|| MarketDataError::NotFound(listing.provider_key.clone()))
    }

    fn search(&self, query: &str) -> Result<Vec<ProviderInstrument>, MarketDataError> {
        let folded = query.trim().to_ascii_lowercase();
        Ok(self
            .instruments
            .iter()
            .filter(|i| i.name.to_ascii_lowercase().contains(&folded))
            .cloned()
            .collect())
    }

    fn history(
        &self,
        listing: &ListingRef,
        from: Option<&str>,
        to: Option<&str>,
    ) -> Result<Vec<HistoryPoint>, MarketDataError> {
        let points = self
            .histories
            .get(&listing.provider_key)
            .ok_or_else(|| MarketDataError::NotFound(listing.provider_key.clone()))?;
        Ok(points
            .iter()
            .filter(|p| from.is_none_or(|f| p.date.as_str() >= f))
            .filter(|p| to.is_none_or(|t| p.date.as_str() <= t))
            .cloned()
            .collect())
    }

    fn fx(&self, from: &str, to: &str, _on: Option<&str>) -> Result<Option<f64>, MarketDataError> {
        Ok(self.fx_rates.get(&(from.to_string(), to.to_string())).copied())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use xmoney_core::market_data::{InstrumentKind, ListingRef};

    fn listing(key: &str) -> ListingRef {
        ListingRef {
            provider: FAKE_PROVIDER.to_string(),
            provider_key: key.to_string(),
            provider_key2: None,
            currency_iso: None,
        }
    }

    #[test]
    fn an_empty_fake_never_invents() {
        let fake = FakeProvider::new();
        assert_eq!(fake.provider(), "fake");
        assert!(matches!(
            fake.quote(&listing("nope")),
            Err(MarketDataError::NotFound(_))
        ));
        assert!(matches!(
            fake.history(&listing("nope"), None, None),
            Err(MarketDataError::NotFound(_))
        ));
        assert!(fake.search("anything").unwrap().is_empty());
        assert_eq!(fake.fx("EUR", "USD", None).unwrap(), None);
    }

    #[test]
    fn seeded_values_answer_deterministically() {
        let fake = FakeProvider::new()
            .with_quote("k1", FakeProvider::canonical_quote("EUR"))
            .with_history("k1", FakeProvider::canonical_history())
            .with_fx("EUR", "USD", 1.0677);
        // Same input twice → identical output (determinism).
        let q1 = fake.quote(&listing("k1")).unwrap();
        let q2 = fake.quote(&listing("k1")).unwrap();
        assert_eq!(q1, q2);
        assert_eq!(q1.price.minor_units(), 1_000_000);
        assert_eq!(q1.previous_close.unwrap().minor_units(), 950_000);
        // The history filters inclusively on ISO dates.
        let h = fake.history(&listing("k1"), Some("2026-06-27"), Some("2026-06-30")).unwrap();
        assert_eq!(h.len(), 3);
        assert_eq!(h[0].date, "2026-06-27");
        assert_eq!(h.last().unwrap().date, "2026-06-30");
        assert_eq!(fake.fx("EUR", "USD", None).unwrap(), Some(1.0677));
        assert_eq!(fake.fx("EUR", "CHF", None).unwrap(), None);
    }

    /// The refresh-service knobs (issue #7): injected failures, the
    /// artificial delay and the call counter — **shared across
    /// clones** (the service and the test hold copies of the same
    /// fake behind an `Arc`).
    #[test]
    fn the_knobs_count_calls_and_inject_failures() {
        let fake = FakeProvider::new()
            .with_quote("k1", FakeProvider::canonical_quote("EUR"))
            .with_quote_error("k2", MarketDataError::Timeout)
            .with_quote_delay(Duration::from_millis(1));
        let clone = fake.clone();

        let q = fake.quote(&listing("k1")).expect("seeded quote");
        assert_eq!(q.price.minor_units(), 1_000_000);
        assert!(matches!(fake.quote(&listing("k2")), Err(MarketDataError::Timeout)));
        // Every call counted, and the counter is shared with the
        // clone (the delay knobs ran inside both calls).
        assert_eq!(fake.quote_calls(), 2);
        assert_eq!(clone.quote_calls(), 2);
        // An unseeded key still 404s (the fake never invents).
        assert!(matches!(
            fake.quote(&listing("nope")),
            Err(MarketDataError::NotFound(_))
        ));
        assert_eq!(fake.quote_calls(), 3);
    }

    #[test]
    fn search_matches_case_insensitively() {
        let instrument = ProviderInstrument {
            provider: FAKE_PROVIDER.to_string(),
            name: "Test Index".to_string(),
            isin: None,
            symbol: None,
            mic: None,
            currency_iso: Some("EUR".to_string()),
            kind: InstrumentKind::Index,
            listing: listing("idx"),
        };
        let fake = FakeProvider::new().with_instrument(instrument);
        assert_eq!(fake.search("test").unwrap().len(), 1);
        assert_eq!(fake.search("INDEX").unwrap().len(), 1);
        assert!(fake.search("bond").unwrap().is_empty());
    }
}