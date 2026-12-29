//! The Milano Finanza adapter (ADR-031, the approved primary
//! provider): keyless chart-JSON endpoints behind a Cloudflare-
//! challenged site.
//!
//! - quote → `GET /Grafici/GraficoIntraday?stockCodeRT={rt}&codiceStrumento={cs}`
//!   → `[[name],[prev_close],[epoch_ms,price],…]` (the previous
//!   session close included);
//! - history → `GET /Grafici/GraficoStorico?…&datadal=` →
//!   `[[name],[epoch_ms,open,high,low,close,volume],…]` (~1300 daily
//!   bars ≈ 5 years, newest first — the adapter reverses);
//! - search → the **bundled registry** (offline);
//! - FX → none (the Frankfurter adapter covers it).
//!
//! The HTTP client is `reqwest::blocking` (the port is synchronous;
//! the application wraps the calls in its blocking pool). The parse
//! functions are pure and tested against the captured payloads.

use serde_json::Value;
use xmoney_core::domain::Amount;
use xmoney_core::market_data::{
    epoch_ms_to_rfc3339, now_rfc3339, HistoryPoint, ListingRef, MarketDataError,
    MarketDataProvider, ProviderInstrument, Quote,
};

use crate::registry::{ListingsRegistry, RegistryEntry};

/// The provider handle.
pub const PROVIDER: &str = "milano-finanza";

/// The intraday chart endpoint.
const INTRADAY_URL: &str = "https://www.milanofinanza.it/Grafici/GraficoIntraday";
/// The daily-history chart endpoint.
const HISTORY_URL: &str = "https://www.milanofinanza.it/Grafici/GraficoStorico";

/// A parsed intraday payload: the latest price point plus the
/// previous session close.
#[derive(Debug, Clone, PartialEq)]
pub struct IntradaySeries {
    /// The instrument name as the provider spells it.
    pub name: String,
    /// The latest session point's epoch milliseconds.
    pub last_epoch_ms: i64,
    /// The latest price (currency units).
    pub last_price: Amount,
    /// The previous session's close, when the payload carries one
    /// (`"-"`/empty = absent).
    pub previous_close: Option<Amount>,
}

/// The adapter: a blocking HTTP client + the bundled registry.
#[derive(Debug, Clone)]
pub struct MilanFinanzaAdapter {
    client: reqwest::blocking::Client,
    registry: ListingsRegistry,
}

impl MilanFinanzaAdapter {
    /// The production adapter: the bundled registry and a 10 s
    /// timeout client.
    pub fn new() -> Self {
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .user_agent(concat!("xmoney/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("the reqwest client builds");
        Self::with_client(client, ListingsRegistry::bundled())
    }

    /// The adapter over an explicit client + registry (tests).
    pub fn with_client(client: reqwest::blocking::Client, registry: ListingsRegistry) -> Self {
        Self { client, registry }
    }

    /// The bundled registry (the offline search universe).
    pub fn registry(&self) -> &ListingsRegistry {
        &self.registry
    }

    /// The `ListingRef` of a registry entry (the currency override
    /// rides the listing).
    pub fn listing_of(&self, entry: &RegistryEntry, currency_iso: Option<&str>) -> ListingRef {
        ListingRef {
            provider: PROVIDER.to_string(),
            provider_key: entry.cs.clone(),
            provider_key2: Some(entry.rt.clone()),
            currency_iso: currency_iso.map(str::to_string).or_else(|| entry.currency_iso.clone()),
        }
    }

    /// GET one chart endpoint and map the transport failure to the
    /// typed error.
    fn fetch(&self, url: &str) -> Result<String, MarketDataError> {
        let resp = self
            .client
            .get(url)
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
        resp.text()
            .map_err(|e| MarketDataError::BadResponse(e.to_string()))
    }

    /// Parse the intraday payload (pure — tested against the
    /// captured A2A/FTSE MIB shapes).
    pub fn parse_intraday(raw: &str) -> Result<IntradaySeries, MarketDataError> {
        let value: Value = serde_json::from_str(raw)
            .map_err(|e| MarketDataError::BadResponse(format!("intraday: {e}")))?;
        // The provider's error marker: the bare JSON string "error".
        if value.as_str() == Some("error") {
            return Err(MarketDataError::NotFound("the provider answered \"error\"".into()));
        }
        let rows = value
            .as_array()
            .ok_or_else(|| MarketDataError::BadResponse("intraday: not an array".into()))?;
        if rows.len() < 3 {
            return Err(MarketDataError::BadResponse(
                "intraday: no session points".into(),
            ));
        }
        let name = rows[0]
            .as_array()
            .and_then(|a| a.first())
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let previous_close = parse_amount(rows[1].as_array().and_then(|a| a.first()))
            .filter(|a| a.minor_units() != 0);
        // rows[2..] = [epoch_ms, price] — the last one is the latest.
        let (epoch_ms, price) = rows
            .last()
            .and_then(|row| {
                let pair = row.as_array()?;
                Some((cell_i64(pair.first())?, parse_amount(pair.get(1))?.minor_units()))
            })
            .ok_or_else(|| MarketDataError::BadResponse("intraday: bad last point".into()))?;
        Ok(IntradaySeries {
            name,
            last_epoch_ms: epoch_ms,
            last_price: Amount(price),
            previous_close,
        })
    }

    /// Parse the daily-history payload (pure). The provider orders
    /// newest first; the port's contract is oldest first.
    pub fn parse_history(raw: &str) -> Result<Vec<HistoryPoint>, MarketDataError> {
        let value: Value = serde_json::from_str(raw)
            .map_err(|e| MarketDataError::BadResponse(format!("history: {e}")))?;
        if value.as_str() == Some("error") {
            return Err(MarketDataError::BadResponse(
                "the provider answered \"error\" (bad datadal format?)".into(),
            ));
        }
        let rows = value
            .as_array()
            .ok_or_else(|| MarketDataError::BadResponse("history: not an array".into()))?;
        let mut points = Vec::new();
        for row in rows.iter().skip(1) {
            let Some(cells) = row.as_array() else { continue };
            let Some(epoch_ms) = cell_i64(cells.first()) else {
                continue;
            };
            let (Some(open), Some(high), Some(low), Some(close)) = (
                parse_amount(cells.get(1)),
                parse_amount(cells.get(2)),
                parse_amount(cells.get(3)),
                parse_amount(cells.get(4)),
            ) else {
                continue;
            };
            let volume = cell_i64(cells.get(5));
            points.push(HistoryPoint {
                date: xmoney_core::market_data::epoch_ms_to_iso_date(epoch_ms),
                open,
                high,
                low,
                close,
                volume,
            });
        }
        points.reverse(); // newest first → oldest first
        Ok(points)
    }
}

impl Default for MilanFinanzaAdapter {
    fn default() -> Self {
        Self::new()
    }
}

impl MarketDataProvider for MilanFinanzaAdapter {
    fn provider(&self) -> &'static str {
        PROVIDER
    }

    fn quote(&self, listing: &ListingRef) -> Result<Quote, MarketDataError> {
        let (cs, rt) = mf_keys(listing)?;
        let url = format!("{INTRADAY_URL}?stockCodeRT={rt}&codiceStrumento={cs}");
        let raw = self.fetch(&url)?;
        let series = Self::parse_intraday(&raw)?;
        let currency = listing
            .currency_iso
            .clone()
            .unwrap_or_else(|| "EUR".to_string());
        Ok(Quote {
            price: series.last_price,
            currency,
            market_ts: epoch_ms_to_rfc3339(series.last_epoch_ms),
            retrieved_ts: now_rfc3339(),
            previous_close: series.previous_close,
            // The probe saw ~1-minute granularity on the session
            // series; the provider declares no formal delay.
            delay_minutes: None,
        })
    }

    fn search(&self, query: &str) -> Result<Vec<ProviderInstrument>, MarketDataError> {
        self.registry.search(query)
    }

    fn history(
        &self,
        listing: &ListingRef,
        from: Option<&str>,
        to: Option<&str>,
    ) -> Result<Vec<HistoryPoint>, MarketDataError> {
        let (cs, rt) = mf_keys(listing)?;
        // `datadal` empty = the full ~5-year series; the port's
        // [from, to] filter is applied client-side (ISO dates
        // compare lexicographically).
        let url = format!("{HISTORY_URL}?stockCodeRT={rt}&codiceStrumento={cs}&datadal=");
        let raw = self.fetch(&url)?;
        let points = Self::parse_history(&raw)?;
        Ok(points
            .into_iter()
            .filter(|p| from.is_none_or(|f| p.date.as_str() >= f))
            .filter(|p| to.is_none_or(|t| p.date.as_str() <= t))
            .collect())
    }

    fn fx(&self, _from: &str, _to: &str, _on: Option<&str>) -> Result<Option<f64>, MarketDataError> {
        Err(MarketDataError::Unsupported(
            "FX — Milano Finanza carries none; the Frankfurter adapter covers it".into(),
        ))
    }
}

/// Destructure a listing's MF keys (the provider mismatch is a
/// typed error, never a panic).
fn mf_keys(listing: &ListingRef) -> Result<(&str, &str), MarketDataError> {
    if listing.provider != PROVIDER {
        return Err(MarketDataError::Unsupported(format!(
            "listing provider {} (the Milano Finanza adapter serves {PROVIDER})",
            listing.provider
        )));
    }
    let rt = listing
        .provider_key2
        .as_deref()
        .ok_or_else(|| MarketDataError::BadResponse("listing without stockCodeRT".into()))?;
    Ok((&listing.provider_key, rt))
}

/// A provider integer cell: the captures encode epoch milliseconds
/// and volumes as **strings** (`"1798416000000"`), but accept a
/// JSON number too (shape tolerance, never a panic).
fn cell_i64(cell: Option<&Value>) -> Option<i64> {
    let value = cell?;
    value.as_i64().or_else(|| value.as_str()?.trim().parse::<i64>().ok())
}

/// A provider price cell → `Amount`: dot-decimal strings
/// (`"2.219"`), the `"-"` placeholder and empties are absent.
fn parse_amount(cell: Option<&Value>) -> Option<Amount> {
    let text = cell.and_then(Value::as_str)?;
    let text = text.trim();
    if text.is_empty() || text == "-" {
        return None;
    }
    let value: f64 = text.parse().ok()?;
    if !value.is_finite() {
        return None;
    }
    Some(Amount::from_currency_units(value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::registry::ListingsRegistry;
    use xmoney_core::market_data::ListingRef;

    /// The captured A2A intraday payload (probe 2026-12-29):
    /// name, previous close 2.195, session points.
    const INTRADAY: &str = r#"[["A2A"],["2.195"],["1798448411000","2.206"],["1798448426000","2.203"],["1798460000000","2.219"]]"#;

    /// The captured A2A daily-history payload (probe 2026-12-29,
    /// trimmed): newest first, `[epoch, open, high, low, close, volume]`.
    const HISTORY: &str = r#"[["A2a"],["1798416000000","2.217","2.219","2.203","2.219","4475989"],["1797984000000","2.179","2.207","2.177","2.195","5887682"],["1636675200000","1.86","1.875","1.824","1.8535","10873623"]]"#;

    #[test]
    fn the_intraday_payload_yields_the_latest_price_and_previous_close() {
        let series = MilanFinanzaAdapter::parse_intraday(INTRADAY).unwrap();
        assert_eq!(series.name, "A2A");
        assert_eq!(series.last_epoch_ms, 1_798_460_000_000);
        assert_eq!(series.last_price.minor_units(), 22_190); // 2.219
        assert_eq!(series.previous_close.unwrap().minor_units(), 21_950); // 2.195
    }

    #[test]
    fn the_history_payload_reverses_to_oldest_first() {
        let points = MilanFinanzaAdapter::parse_history(HISTORY).unwrap();
        assert_eq!(points.len(), 3);
        assert_eq!(points[0].date, "2021-11-12"); // 1636675200000
        assert_eq!(points[0].close.minor_units(), 18_535); // 1.8535
        assert_eq!(points[0].volume, Some(10_873_623));
        assert_eq!(points[2].date, "2026-12-28");
        assert_eq!(points[2].close.minor_units(), 22_190);
        // The high/low/open ride the same bar.
        assert_eq!(points[2].open.minor_units(), 22_170);
        assert_eq!(points[2].high.minor_units(), 22_190);
        assert_eq!(points[2].low.minor_units(), 22_030);
    }

    #[test]
    fn the_provider_error_marker_is_typed() {
        assert!(matches!(
            MilanFinanzaAdapter::parse_intraday("\"error\""),
            Err(MarketDataError::NotFound(_))
        ));
        assert!(matches!(
            MilanFinanzaAdapter::parse_history("\"error\""),
            Err(MarketDataError::BadResponse(_))
        ));
    }

    #[test]
    fn an_absent_previous_close_stays_absent() {
        let raw = r#"[["X"],["-"],["1798448411000","2.2"]]"#;
        let series = MilanFinanzaAdapter::parse_intraday(raw).unwrap();
        assert_eq!(series.previous_close, None);
    }

    #[test]
    fn a_foreign_provider_is_unsupported() {
        let adapter = MilanFinanzaAdapter::with_client(
            reqwest::blocking::Client::new(),
            ListingsRegistry::bundled(),
        );
        let foreign = ListingRef {
            provider: "frankfurter".to_string(),
            provider_key: "x".to_string(),
            provider_key2: None,
            currency_iso: None,
        };
        assert!(matches!(
            adapter.quote(&foreign),
            Err(MarketDataError::Unsupported(_))
        ));
    }

    #[test]
    fn search_runs_offline_over_the_bundled_registry() {
        let adapter = MilanFinanzaAdapter::with_client(
            reqwest::blocking::Client::new(),
            ListingsRegistry::bundled(),
        );
        let hits = adapter.search("IT0003128367").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].name, "ENEL");
        assert_eq!(hits[0].listing.provider_key, "2ae");
        assert_eq!(hits[0].listing.provider_key2.as_deref(), Some("008b"));
    }
}