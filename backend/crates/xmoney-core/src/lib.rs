//! # xmoney-core
//!
//! Domain layer of XMoney: models, repository contracts and the
//! application service. Depends only on `serde`, `serde_json` and
//! `utoipa` (serialization/OpenAPI concerns) — never on Axum, SQLite or
//! Angular. See `docs/architecture/decisions.md`.

pub mod descriptions;
pub mod domain;
pub mod error;
pub mod etl;
pub mod identifiers;
pub mod market_data;
pub mod models;
pub mod owned;
pub mod portfolio;
pub mod reports;
pub mod repository;
pub mod service;

pub use domain::{Amount, DomainService};
pub use error::{Error, Result};
pub use etl::EtlReport;
pub use market_data::{
    epoch_ms_to_iso_date, epoch_ms_to_rfc3339, now_epoch_ms, now_rfc3339, HistoryPoint,
    InstrumentKind, ListingRef, MarketDataError, MarketDataProvider, ProviderInstrument, Quote,
};
pub use portfolio::{
    ConsolidatedHolding, HoldingLot, HoldingPosition, HoldingsReport, Lot, LotEvent, LotReplay,
    LotStatus, LotTxn, PortfolioHistory, PortfolioHistoryPoint, PortfolioTotals, QTY_EPS,
    replay_lots,
};
pub use owned::{
    AccountInput, AccountKind, add_months, BudgetInput, BudgetItemInput, BudgetVariance,
    BudgetVarianceItem, CashFlowProjection, CategoryInput, FxQuote, ListingInput,
    OccurrenceInput, OccurrenceQuery, OccurrenceStatus, OwnedAccess, OwnedAccount, OwnedBudget,
    OwnedBudgetItem, OwnedCategory, OwnedCurrency, OwnedInfo, OwnedInvestmentTransaction,
    OwnedOccurrence, OwnedPayee, OwnedPosition, OwnedPriceObservation, OwnedQuoteStatus,
    OwnedRecurrence, OwnedSecurity, PortfolioGroup, PortfolioHistoryQuery, PortfolioItem,
    PortfolioQuery, PortfolioValuation, PositionInput, PriceObservationInput,
    PriceObservationQuery,
    ProviderSummary, QuoteHistoryInput, QuoteHistoryReport, QuoteRefreshOutcome,
    QuoteStatus, QuoteStatusReport, RecordedQuote, RecurrenceFrequency, RecurrenceInput,
    RefreshReport, SecurityQuote, SicMapping, SplitInput, STALE_QUOTE_DAYS, TransactionInput,
    TransactionSplit, TransactionStatus,
};
pub use reports::{
    ReportAccountBalance, ReportActivity, ReportActivityQuery, ReportActivityRow,
    ReportBalances, ReportBalancesQuery, ReportCurrencySubtotal, ReportGroupBy, ReportNetWorth,
    ReportNetWorthHistory, ReportNetWorthHistoryPoint, ReportNetWorthHistoryQuery,
    ReportNetWorthQuery, ReportNetWorthRow,
};
pub use service::DatabaseService;