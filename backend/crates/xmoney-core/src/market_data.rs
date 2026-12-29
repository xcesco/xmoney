//! The `MarketDataProvider` port (EPIC #3 / issue #5, ADR-031).
//!
//! Provider-independent contract of the quote/history/FX layer:
//! the application talks to this port, the adapters live in
//! `xmoney-marketdata` (Milano Finanza + Frankfurter) and the tests
//! run against a deterministic `FakeProvider`. Only provider symbols
//! and market metadata leave the process — never quantities, costs,
//! account ids or balances.
//!
//! Transport- and DB-neutral like the rest of the core: serde +
//! utoipa only, no HTTP client here.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::domain::Amount;

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/// The provider handle of one instrument: enough for an adapter to
/// fetch its quote without the ledger. `provider` names the adapter
/// (`milano-finanza`, `fake`, …); the remaining fields are that
/// provider's own addressing scheme (for Milano Finanza: the
/// `codiceStrumento`/`stockCodeRT` pair of the chart endpoints).
///
/// `currency_iso` overrides the quote currency when the provider's
/// payload carries none (MF's JSON does): `None` = fall back to the
/// security's own currency.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
pub struct ListingRef {
    /// The provider handle (stable, lowercase).
    pub provider: String,
    /// Provider-specific addressing payload (MF: `codiceStrumento`).
    pub provider_key: String,
    /// Secondary addressing field (MF: `stockCodeRT`); unused by
    /// providers that address instruments by a single key.
    pub provider_key2: Option<String>,
    /// Quote-currency override, ISO code, when set.
    pub currency_iso: Option<String>,
}

/// The kind of instrument a listing resolves to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum InstrumentKind {
    /// An ordinary share (the Borsa Italiana universe).
    Stock,
    /// A market index (FTSE MIB, NASDAQ Composite, …).
    Index,
    /// An exchange-traded fund.
    Etf,
    /// Anything the provider serves but no narrower kind fits.
    Other,
}

/// One instrument as the provider (or the bundled registry) knows it:
/// the resolution result of a search/mapping, carrying the `ListingRef`
/// an adapter can fetch with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ProviderInstrument {
    /// The provider handle.
    pub provider: String,
    /// Display name (the registry's own spelling).
    pub name: String,
    /// ISIN, when the registry carries one.
    pub isin: Option<String>,
    /// Ticker/symbol, when known.
    pub symbol: Option<String>,
    /// MIC (meeting identifier code), when known.
    pub mic: Option<String>,
    /// Quotation-currency ISO, when known.
    pub currency_iso: Option<String>,
    /// Stock / index / ETF / other.
    pub kind: InstrumentKind,
    /// The ready-to-use provider reference.
    pub listing: ListingRef,
}

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

/// A current (or latest-available) quote. `market_ts` is the provider's
/// own timestamp of the price — the UI shows it next to the price, so
/// a delayed quote is never passed off as live.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Quote {
    /// The price, in `currency` (currency units).
    pub price: Amount,
    /// ISO code of the quote currency.
    pub currency: String,
    /// RFC 3339 UTC timestamp of the price on the provider side.
    pub market_ts: String,
    /// RFC 3339 UTC timestamp of the retrieval (when the adapter
    /// fetched it — the cache age is derived from this).
    pub retrieved_ts: String,
    /// The previous session's close, when the provider carries it
    /// (MF's intraday payload does) — the daily-change denominator.
    pub previous_close: Option<Amount>,
    /// The provider's delay, in minutes, when it declares one
    /// (None = unknown; the UI labels accordingly).
    pub delay_minutes: Option<u32>,
}

/// One bar of the daily historical series (the T06 chart input).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct HistoryPoint {
    /// ISO date (`YYYY-MM-DD`, UTC — the provider's bar date).
    pub date: String,
    /// Opening price (currency units).
    pub open: Amount,
    /// Highest price.
    pub high: Amount,
    /// Lowest price.
    pub low: Amount,
    /// Closing price — the chart's series.
    pub close: Amount,
    /// Traded volume, when the provider carries it.
    pub volume: Option<i64>,
}

// ---------------------------------------------------------------------------
// The port
// ---------------------------------------------------------------------------

/// The provider contract. Synchronous by design: the adapters' HTTP
/// clients are blocking, and the application wraps the calls in its
/// own blocking pool (the `xmoney-import` pattern). `Send + Sync`
/// because the service shares it behind an `Arc` inside the clonable
/// [`crate`]-level application state.
pub trait MarketDataProvider: Send + Sync {
    /// The stable provider handle (`&'static str` — the registry key).
    fn provider(&self) -> &'static str;

    /// The latest quote of one listing.
    fn quote(&self, listing: &ListingRef) -> Result<Quote, MarketDataError>;

    /// Resolve instruments by name/ISIN/ticker. The bundled registry
    /// answers offline; a provider with its own search may extend it.
    fn search(&self, query: &str) -> Result<Vec<ProviderInstrument>, MarketDataError>;

    /// The daily historical series of one listing, oldest first,
    /// optionally restricted to `[from, to]` (ISO dates, inclusive).
    fn history(
        &self,
        listing: &ListingRef,
        from: Option<&str>,
        to: Option<&str>,
    ) -> Result<Vec<HistoryPoint>, MarketDataError>;

    /// The FX rate `1 from = rate to` on `on` (None = latest); `None`
    /// = the pair is unknown, `Err(Unsupported)` = the provider does
    /// not carry FX at all (MF → Frankfurter covers it).
    fn fx(&self, from: &str, to: &str, on: Option<&str>) -> Result<Option<f64>, MarketDataError>;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/// The typed provider failure: the application maps it to the same
/// verdict on both editions (HTTP status / IPC error code).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MarketDataError {
    /// The provider does not know the instrument.
    NotFound(String),
    /// The provider's rate limit fired (the retry/backoff layer
    /// consumes it; a bare call surfaces it).
    RateLimited,
    /// The request timed out.
    Timeout,
    /// The provider answered with an error or an unusable status.
    Unavailable(String),
    /// The provider does not implement the capability (e.g. MF has
    /// no FX).
    Unsupported(String),
    /// The payload arrived but did not parse.
    BadResponse(String),
}

impl MarketDataError {
    /// The stable code string (the `Error::code()` family: HTTP
    /// adapters map it, the desktop surface re-serialises it).
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound(_) => "market_data_not_found",
            Self::RateLimited => "market_data_rate_limited",
            Self::Timeout => "market_data_timeout",
            Self::Unavailable(_) => "market_data_unavailable",
            Self::Unsupported(_) => "market_data_unsupported",
            Self::BadResponse(_) => "market_data_bad_response",
        }
    }
}

impl std::fmt::Display for MarketDataError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound(what) => write!(f, "instrument not found: {what}"),
            Self::RateLimited => write!(f, "provider rate limit reached"),
            Self::Timeout => write!(f, "provider timed out"),
            Self::Unavailable(why) => write!(f, "provider unavailable: {why}"),
            Self::Unsupported(what) => write!(f, "unsupported by the provider: {what}"),
            Self::BadResponse(why) => write!(f, "bad provider response: {why}"),
        }
    }
}

impl std::error::Error for MarketDataError {}

// ---------------------------------------------------------------------------
// Time helpers (pure — the adapters and the tests share them)
// ---------------------------------------------------------------------------

/// Civil-from-days (Howard Hinnant's algorithm): the epoch-day →
/// `(y, m, d)` conversion, pure integer arithmetic.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Format an epoch-millisecond UTC instant as `YYYY-MM-DD`.
pub fn epoch_ms_to_iso_date(ms: i64) -> String {
    let (y, m, d) = civil_from_days(ms.div_euclid(86_400_000));
    format!("{y:04}-{m:02}-{d:02}")
}

/// Format an epoch-millisecond UTC instant as RFC 3339
/// (`YYYY-MM-DDTHH:MM:SSZ`).
pub fn epoch_ms_to_rfc3339(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let secs = ms.rem_euclid(86_400_000) / 1000;
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        secs / 3600,
        (secs % 3600) / 60,
        secs % 60
    )
}

/// The current UTC instant as RFC 3339 — the `retrieved_ts` of a
/// freshly fetched quote.
pub fn now_rfc3339() -> String {
    epoch_ms_to_rfc3339(now_epoch_ms())
}

/// The current UTC instant in epoch milliseconds — the clock the
/// staleness comparisons run against (issue #7: a quote is stale once
/// `retrieved_at` is older than the configured window).
pub fn now_epoch_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn epoch_helpers_format_utc_instants() {
        // The probe's A2A timestamp: 2026-12-28T09:00:11Z.
        assert_eq!(epoch_ms_to_iso_date(1_798_448_411_000), "2026-12-28");
        assert_eq!(epoch_ms_to_rfc3339(1_798_448_411_000), "2026-12-28T09:00:11Z");
        // The epoch itself and the pre-1970 side (div_euclid/rem_euclid).
        assert_eq!(epoch_ms_to_rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(epoch_ms_to_rfc3339(-86_400_000), "1969-12-31T00:00:00Z");
        // The day after a leap day.
        assert_eq!(epoch_ms_to_iso_date(1_709_251_200_000), "2024-03-01");
    }

    #[test]
    fn now_epoch_ms_is_recent_and_rfc3339_matches_the_format() {
        // Past 2025-01-01T00:00:00Z — the clock really is SystemTime.
        assert!(now_epoch_ms() > 1_735_689_600_000);
        let rfc = now_rfc3339();
        assert_eq!(rfc.len(), 20);
        assert!(rfc.starts_with("20"));
        assert!(rfc.ends_with('Z'));
    }

    #[test]
    fn error_codes_are_stable() {
        assert_eq!(MarketDataError::RateLimited.code(), "market_data_rate_limited");
        assert_eq!(
            MarketDataError::NotFound("X".into()).code(),
            "market_data_not_found"
        );
        assert_eq!(
            MarketDataError::BadResponse("y".into()).code(),
            "market_data_bad_response"
        );
    }
}