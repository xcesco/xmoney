//! XMoney market-data providers (EPIC #3 / issue #5, ADR-031).
//!
//! The `MarketDataProvider` port lives in `xmoney-core`; this crate
//! holds its implementations:
//!
//! - [`ListingsRegistry`] — the **bundled** instrument registry
//!   (427 entries: the 399-stock Borsa Italiana listino with ISINs,
//!   22 indices, 6 verified international stocks), embedded with
//!   `include_str!` so resolution works **offline** (MF has no
//!   server-side search);
//! - [`FakeProvider`] — deterministic, network-free, for all tests;
//! - [`MilanFinanzaAdapter`] (feature `milano-finanza`) — the
//!   primary provider: keyless chart-JSON endpoints, intraday quote
//!   with previous close + ~5-year daily histories;
//! - [`FrankfurterAdapter`] (feature `frankfurter`) — the ECB daily
//!   FX rates (keyless), covering the port's `fx()`.
//!
//! Only provider symbols/market metadata leave the process — never
//! quantities, costs, account ids or balances.

pub mod registry;
pub mod fake;

#[cfg(feature = "milano-finanza")]
pub mod milano_finanza;

#[cfg(feature = "frankfurter")]
pub mod frankfurter;

pub use registry::{ListingsRegistry, RegistryEntry};
pub use fake::FakeProvider;

#[cfg(feature = "milano-finanza")]
pub use milano_finanza::MilanFinanzaAdapter;

#[cfg(feature = "frankfurter")]
pub use frankfurter::FrankfurterAdapter;