//! The Frankfurter (ECB) adapter (ADR-031): the FX companion of
//! the Milano Finanza provider.
//!
//! Frankfurter carries **no** instruments or prices — only
//! reference exchange rates — so this adapter implements `fx` and
//! answers `Unsupported` for the rest. Its shapes were probed
//! live on 2026-12-29:
//!
//! - `GET https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD`
//!   → `{"amount":1.0,"base":"EUR","date":"2026-12-28","rates":{"USD":1.0677}}`
//! - `GET https://api.frankfurter.dev/v1/{YYYY-MM-DD}?base=&symbols=` —
//!   the same shape for a dated query.

use serde_json::Value;
use xmoney_core::market_data::{MarketDataError, MarketDataProvider, ProviderInstrument};

/// The provider handle.
pub const PROVIDER: &str = "frankfurter";

/// The base URL.
const BASE_URL: &str = "https://api.frankfurter.dev/v1";

/// The adapter: a blocking HTTP client.
#[derive(Debug, Clone)]
pub struct FrankfurterAdapter {
    client: reqwest::blocking::Client,
}

impl FrankfurterAdapter {
    /// The production adapter (10 s timeout).
    pub fn new() -> Self {
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .user_agent(concat!("xmoney/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("the reqwest client builds");
        Self::with_client(client)
    }

    /// The adapter over an explicit client (tests).
    pub fn with_client(client: reqwest::blocking::Client) -> Self {
        Self { client }
    }

    /// Parse a latest/dated payload (pure — tested against the
    /// captured shape).
    pub fn parse_rate(raw: &str, to: &str) -> Result<Option<f64>, MarketDataError> {
        let value: Value = serde_json::from_str(raw)
            .map_err(|e| MarketDataError::BadResponse(format!("frankfurter: {e}")))?;
        let rates = value
            .get("rates")
            .and_then(Value::as_object)
            .ok_or_else(|| MarketDataError::BadResponse("frankfurter: no rates object".into()))?;
        Ok(rates.get(to).and_then(Value::as_f64))
    }
}

impl Default for FrankfurterAdapter {
    fn default() -> Self {
        Self::new()
    }
}

impl MarketDataProvider for FrankfurterAdapter {
    fn provider(&self) -> &'static str {
        PROVIDER
    }

    fn quote(
        &self,
        _listing: &xmoney_core::market_data::ListingRef,
    ) -> Result<xmoney_core::market_data::Quote, MarketDataError> {
        Err(MarketDataError::Unsupported(
            "Frankfurter carries no prices (FX only)".into(),
        ))
    }

    fn search(&self, _query: &str) -> Result<Vec<ProviderInstrument>, MarketDataError> {
        Err(MarketDataError::Unsupported(
            "Frankfurter carries no instrument list (search lives in the bundled registry)".into(),
        ))
    }

    fn history(
        &self,
        _listing: &xmoney_core::market_data::ListingRef,
        _from: Option<&str>,
        _to: Option<&str>,
    ) -> Result<Vec<xmoney_core::market_data::HistoryPoint>, MarketDataError> {
        Err(MarketDataError::Unsupported(
            "Frankfurter carries no price history (FX only)".into(),
        ))
    }

    fn fx(&self, from: &str, to: &str, on: Option<&str>) -> Result<Option<f64>, MarketDataError> {
        if from == to {
            return Ok(Some(1.0));
        }
        let url = match on {
            Some(date) => format!("{BASE_URL}/{date}?base={from}&symbols={to}"),
            None => format!("{BASE_URL}/latest?base={from}&symbols={to}"),
        };
        let resp = self
            .client
            .get(&url)
            .send()
            .map_err(|e| {
                if e.is_timeout() {
                    MarketDataError::Timeout
                } else {
                    MarketDataError::Unavailable(e.to_string())
                }
            })?;
        let status = resp.status();
        if status.as_u16() == 429 {
            return Err(MarketDataError::RateLimited);
        }
        if !status.is_success() {
            return Err(MarketDataError::Unavailable(format!("HTTP {status}")));
        }
        let raw = resp
            .text()
            .map_err(|e| MarketDataError::BadResponse(e.to_string()))?;
        // The provider answers 404 on an unknown date before we get
        // here; a missing rate key means "no reference" → None.
        Self::parse_rate(&raw, to)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The captured live payload (probe 2026-12-29).
    const LATEST: &str = r#"{"amount":1.0,"base":"EUR","date":"2026-12-28","rates":{"CHF":0.9237,"USD":1.0677}}"#;

    #[test]
    fn the_payload_yields_the_requested_rate() {
        assert_eq!(
            FrankfurterAdapter::parse_rate(LATEST, "USD").unwrap(),
            Some(1.0677)
        );
        assert_eq!(
            FrankfurterAdapter::parse_rate(LATEST, "CHF").unwrap(),
            Some(0.9237)
        );
    }

    #[test]
    fn an_unlisted_target_is_none_not_an_error() {
        assert_eq!(FrankfurterAdapter::parse_rate(LATEST, "GBP").unwrap(), None);
    }

    #[test]
    fn a_malformed_payload_is_typed() {
        assert!(matches!(
            FrankfurterAdapter::parse_rate("not json", "USD"),
            Err(MarketDataError::BadResponse(_))
        ));
        assert!(matches!(
            FrankfurterAdapter::parse_rate("{}", "USD"),
            Err(MarketDataError::BadResponse(_))
        ));
    }

    #[test]
    fn identity_never_hits_the_network() {
        let adapter = FrankfurterAdapter::with_client(reqwest::blocking::Client::new());
        assert_eq!(adapter.fx("EUR", "EUR", None).unwrap(), Some(1.0));
    }
}