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
pub mod models;
pub mod owned;
pub mod portfolio;
pub mod repository;
pub mod service;

pub use domain::{Amount, DomainService};
pub use error::{Error, Result};
pub use etl::EtlReport;
pub use portfolio::{
    ConsolidatedHolding, HoldingLot, HoldingPosition, HoldingsReport, Lot, LotEvent, LotReplay,
    LotStatus, LotTxn, PortfolioTotals, QTY_EPS, replay_lots,
};
pub use owned::{
    AccountInput, AccountKind, add_months, BudgetInput, BudgetItemInput, BudgetVariance,
    BudgetVarianceItem, CashFlowProjection, CategoryInput, OccurrenceInput, OccurrenceQuery,
    OccurrenceStatus, OwnedAccess, OwnedAccount, OwnedBudget, OwnedBudgetItem, OwnedCategory,
    OwnedCurrency, OwnedInfo, OwnedInvestmentTransaction, OwnedOccurrence, OwnedPayee,
    OwnedPosition, OwnedPriceObservation, OwnedRecurrence, OwnedSecurity, PortfolioGroup,
    PortfolioItem, PortfolioQuery, PortfolioValuation, PositionInput, PriceObservationInput,
    PriceObservationQuery, QuoteStatus, RecurrenceFrequency, RecurrenceInput, SecurityQuote,
    SicMapping, SplitInput, STALE_QUOTE_DAYS, TransactionInput, TransactionSplit,
    TransactionStatus,
};
pub use service::DatabaseService;