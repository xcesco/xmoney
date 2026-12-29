//! The bundled instrument registry (ADR-031): Milano Finanza has no
//! server-side search (its HTML search is Cloudflare-challenged), so
//! the instrument universe ships **inside the binary** — generated
//! from the 2026-12-29 probe captures
//! (`docs/reference/xmoney-market-data/`), embedded with
//! `include_str!`. Resolution is offline and deterministic.

use std::collections::BTreeMap;

use serde::Deserialize;
use xmoney_core::market_data::{InstrumentKind, ListingRef, MarketDataError, ProviderInstrument};

/// The provider handle of the bundled listings.
pub const PROVIDER: &str = "milano-finanza";

/// One registry entry: the frozen provenance of a listing.
#[derive(Debug, Clone, PartialEq)]
pub struct RegistryEntry {
    /// Display name (the scrape's own spelling).
    pub name: String,
    /// ISIN, when the capture carries one.
    pub isin: Option<String>,
    /// Ticker/symbol, when known.
    pub symbol: Option<String>,
    /// MIC, when known (the listino is the MTA universe).
    pub mic: Option<String>,
    /// Quotation-currency ISO override, when the entry needs one
    /// (the US/CH stocks; the listino is all-EUR).
    pub currency_iso: Option<String>,
    /// Stock / index / ETF / other.
    pub kind: InstrumentKind,
    /// Which capture produced the entry (`listino` / `indices` /
    /// `international`).
    pub source: String,
    /// `codiceStrumento` (3 chars).
    pub cs: String,
    /// `stockCodeRT` (4 chars).
    pub rt: String,
}

/// A raw registry file row (the JSON shape of `market-listings.json`).
#[derive(Debug, Deserialize)]
struct RawEntry {
    name: String,
    #[serde(default)]
    isin: Option<String>,
    #[serde(default)]
    symbol: Option<String>,
    #[serde(default)]
    mic: Option<String>,
    #[serde(default)]
    currency_iso: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    source: Option<String>,
    cs: String,
    rt: String,
}

/// The parsed registry: every entry plus case-folded name/ISIN
/// indexes for the search.
#[derive(Debug, Clone)]
pub struct ListingsRegistry {
    entries: Vec<RegistryEntry>,
    by_name: BTreeMap<String, Vec<usize>>,
    by_isin: BTreeMap<String, usize>,
}

/// The largest result set a search returns (a prefix of «A» would
/// otherwise answer with half the listino).
pub const SEARCH_LIMIT: usize = 25;

impl ListingsRegistry {
    /// Parse the bundled registry (embedded at compile time).
    pub fn bundled() -> Self {
        Self::from_json(include_str!("market-listings.json"))
            .expect("the bundled market-listings.json parses")
    }

    /// Parse a registry file's JSON.
    pub fn from_json(raw: &str) -> Result<Self, MarketDataError> {
        #[derive(Deserialize)]
        struct Raw {
            listings: Vec<RawEntry>,
        }
        let raw: Raw =
            serde_json::from_str(raw).map_err(|e| MarketDataError::BadResponse(e.to_string()))?;
        let mut reg = Self {
            entries: Vec::with_capacity(raw.listings.len()),
            by_name: BTreeMap::new(),
            by_isin: BTreeMap::new(),
        };
        for (idx, row) in raw.listings.into_iter().enumerate() {
            let kind = match row.kind.as_deref() {
                Some("index") => InstrumentKind::Index,
                Some("etf") => InstrumentKind::Etf,
                Some("stock") | None => InstrumentKind::Stock,
                Some(_) => InstrumentKind::Other,
            };
            let entry = RegistryEntry {
                name: row.name.trim().to_string(),
                isin: row.isin.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                symbol: row.symbol.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                mic: row.mic.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                currency_iso: row
                    .currency_iso
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                kind,
                source: row.source.unwrap_or_else(|| "unknown".to_string()),
                cs: row.cs,
                rt: row.rt,
            };
            reg.by_name
                .entry(fold(&entry.name))
                .or_insert_with(Vec::new)
                .push(idx);
            if let Some(isin) = &entry.isin {
                reg.by_isin.entry(fold(isin)).or_insert(idx);
            }
            reg.entries.push(entry);
        }
        Ok(reg)
    }

    /// How many entries the registry carries.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// True when the registry is empty.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Every entry, in file order.
    pub fn all(&self) -> &[RegistryEntry] {
        &self.entries
    }

    /// The entry of one ISIN (case-insensitive), when present.
    pub fn by_isin(&self, isin: &str) -> Option<&RegistryEntry> {
        self.by_isin.get(&fold(isin)).map(|i| &self.entries[*i])
    }

    /// Resolve a query to provider instruments: an ISIN-shaped query
    /// (12 alphanumeric chars) goes to the ISIN index, everything
    /// else to the name index — exact match first, then prefix, then
    /// substring (all case-insensitive), capped at [`SEARCH_LIMIT`].
    pub fn search(&self, query: &str) -> Result<Vec<ProviderInstrument>, MarketDataError> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let folded = fold(query);
        let mut hits: Vec<usize> = Vec::new();
        if query.len() == 12 && query.chars().all(|c| c.is_ascii_alphanumeric()) {
            if let Some(idx) = self.by_isin.get(&folded) {
                hits.push(*idx);
            }
        }
        if hits.is_empty() {
            // Exact names first…
            if let Some(exact) = self.by_name.get(&folded) {
                hits.extend(exact.iter().copied());
            }
            // …then prefix…
            if hits.is_empty() {
                for (name, idxs) in &self.by_name {
                    if name.starts_with(&folded) {
                        hits.extend(idxs.iter().copied());
                    }
                }
            }
            // …then substring (the Italian «A2A» vs «a2a» family).
            if hits.is_empty() {
                for (name, idxs) in &self.by_name {
                    if name.contains(&folded) {
                        hits.extend(idxs.iter().copied());
                    }
                }
            }
        }
        hits.truncate(SEARCH_LIMIT);
        hits.sort();
        hits.dedup();
        Ok(hits
            .into_iter()
            .map(|i| self.entries[i].to_instrument())
            .collect())
    }
}

impl RegistryEntry {
    /// The ready-to-use provider reference (the currency override
    /// rides the listing when the entry carries one).
    pub fn to_listing(&self) -> ListingRef {
        ListingRef {
            provider: PROVIDER.to_string(),
            provider_key: self.cs.clone(),
            provider_key2: Some(self.rt.clone()),
            currency_iso: self.currency_iso.clone(),
        }
    }

    /// The instrument view of the entry.
    pub fn to_instrument(&self) -> ProviderInstrument {
        ProviderInstrument {
            provider: PROVIDER.to_string(),
            name: self.name.clone(),
            isin: self.isin.clone(),
            symbol: self.symbol.clone(),
            mic: self.mic.clone(),
            currency_iso: self.currency_iso.clone(),
            kind: self.kind,
            listing: self.to_listing(),
        }
    }
}

/// Case-fold a search key (ASCII lowercase — the captures and the
/// queries are Latin script; no ICU in the dependency budget).
fn fold(s: &str) -> String {
    s.trim().to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bundled_registry_carries_the_probed_universe() {
        let reg = ListingsRegistry::bundled();
        // 399 listino stocks + 22 indices + 6 international stocks
        // (the ENEL/A2A/ABN trio is already in the listino).
        assert_eq!(reg.len(), 427);
        assert!(!reg.is_empty());
        // Every listino entry is an MTA stock with an ISIN.
        let listino: Vec<&RegistryEntry> = reg
            .all()
            .iter()
            .filter(|e| e.source == "listino")
            .collect();
        assert_eq!(listino.len(), 399);
        assert!(listino.iter().all(|e| e.isin.is_some() && e.kind == InstrumentKind::Stock));
        // The indices the portfolio's securities actually name.
        let ftse = reg.search("FTSE MIB").unwrap();
        assert_eq!(ftse.len(), 1);
        assert_eq!(ftse[0].kind, InstrumentKind::Index);
        assert_eq!(ftse[0].listing.provider_key, "2ad");
        assert_eq!(ftse[0].listing.provider_key2.as_deref(), Some("0007"));
        let nasdaq = reg.search("NASDAQ Composite").unwrap();
        assert!(!nasdaq.is_empty());
        // The international stocks carry their currency override.
        let apple = reg.search("APPLE").unwrap();
        assert_eq!(apple.len(), 1);
        assert_eq!(apple[0].currency_iso.as_deref(), Some("USD"));
    }

    #[test]
    fn search_resolves_isin_name_prefix_and_case() {
        let reg = ListingsRegistry::bundled();
        // ISIN lookup (the probe's ENEL ISIN).
        let by_isin = reg.search("IT0003128367").unwrap();
        assert_eq!(by_isin.len(), 1);
        assert_eq!(by_isin[0].name, "ENEL");
        assert_eq!(by_isin[0].mic.as_deref(), Some("MTA"));
        // by_isin directly.
        assert_eq!(reg.by_isin("it0003128367").unwrap().name, "ENEL");
        // Name search is case-insensitive.
        assert_eq!(reg.search("a2a").unwrap()[0].name, "A2A");
        // Prefix search.
        let eni = reg.search("ENI").unwrap();
        assert!(!eni.is_empty());
        assert!(eni.iter().all(|e| fold(&e.name).starts_with("eni")));
        // Empty query → empty result, never everything.
        assert!(reg.search("   ").unwrap().is_empty());
        // An unknown name answers empty (the provider's own search
        // would 404; the registry simply has no hit).
        assert!(reg.search("ZZZNOTAREALTICKER").unwrap().is_empty());
    }

    #[test]
    fn search_caps_and_dedups() {
        let reg = ListingsRegistry::bundled();
        // «a» prefixes a large family of names.
        let hits = reg.search("a").unwrap();
        assert!(hits.len() <= SEARCH_LIMIT);
        // No duplicate indices.
        let ids: Vec<&str> = hits.iter().map(|h| h.name.as_str()).collect();
        let mut sorted = ids.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(ids.len(), sorted.len());
    }

    #[test]
    fn malformed_json_is_a_bad_response() {
        let err = ListingsRegistry::from_json("{\"listings\": [").unwrap_err();
        assert_eq!(err.code(), "market_data_bad_response");
    }

    #[test]
    fn a_custom_registry_parses_minimal_rows() {
        let reg = ListingsRegistry::from_json(
            r#"{"listings": [
              {"name": " Test ", "cs": "abc", "rt": "0001"},
              {"name": "Idx", "kind": "index", "cs": "999", "rt": "0007"}
            ]}"#,
        )
        .unwrap();
        assert_eq!(reg.len(), 2);
        // The name is trimmed; a missing kind defaults to stock; a
        // missing ISIN/currency stay None.
        let hit = reg.search("test").unwrap();
        assert_eq!(hit[0].name, "Test");
        assert_eq!(hit[0].kind, InstrumentKind::Stock);
        assert_eq!(hit[0].listing.provider_key, "abc");
        assert_eq!(hit[0].listing.provider_key2.as_deref(), Some("0001"));
        assert_eq!(reg.search("Idx").unwrap()[0].kind, InstrumentKind::Index);
    }
}