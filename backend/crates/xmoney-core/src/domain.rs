//! XMoney domain model (Task 002).
//!
//! Typed, read-only views of the populated Microsoft Money entities. The
//! models here encode the *quirks discovered in the real database* as
//! invariants rather than raw column mirrors:
//!
//! - [`Amount`] keeps Money's native scale (1/10000 of a currency unit, the
//!   Jet `MONEY` convention) as an exact `i64`; the export pipeline
//!   (Jackcess) already divided by 10000, so stored values are currency-unit
//!   reals and are converted here with a single rounding step.
//! - Account **balances are computed from `TRN`** (sum of `TRN.amt`), never
//!   from `XACCT.amtBalance` (a Jet null-sentinel in this file).
//! - **Transfers are pairs**: `TRN_XFER.htrnFrom` → `htrnLink`; each pair is
//!   reported once ([`TransferPair`]), with both legs resolved.
//! - Money names that survived the export as control-character-only text
//!   (e.g. the real `BGT.szFull`) are mapped to `None`, never invented.
//!
//! Pure data + orchestration: no Axum, no SQLite, no HTTP.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::error::Result;
use crate::repository::{DomainAccess, PageQuery, TransactionQuery};

/// Money's native amount scale: Jet `MONEY` columns store integers as
/// 1/10000 of a currency unit.
pub const AMOUNT_SCALE: i64 = 10_000;

/// A monetary amount in Money's native scale (1/10000 of a currency unit).
///
/// Invariant: the minor-unit value is always an exact integer, so sums of
/// transaction amounts never drift. Serialization uses currency units
/// (the scale the export already applies), e.g. `-194.36`.
#[derive(ToSchema, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[schema(value_type = f64)]
pub struct Amount(pub i64);

impl Amount {
    /// The zero amount.
    pub fn zero() -> Self {
        Self(0)
    }

    /// Builds an amount from currency units (e.g. `-194.36`), rounding to
    /// the nearest 1/10000 — the only place where the exported reals are
    /// re-scaled.
    pub fn from_currency_units(value: f64) -> Self {
        Self((value * AMOUNT_SCALE as f64).round() as i64)
    }

    /// The amount in currency units (lossy beyond 1/10000, exact at it).
    pub fn to_currency_units(&self) -> f64 {
        self.0 as f64 / AMOUNT_SCALE as f64
    }

    /// The exact minor-unit value (1/10000 of a currency unit).
    pub fn minor_units(&self) -> i64 {
        self.0
    }

    /// Adds two amounts (exact, no rounding).
    pub fn checked_add(&self, other: &Self) -> Option<Self> {
        self.0.checked_add(other.0).map(Self)
    }
}

impl Serialize for Amount {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_f64(self.to_currency_units())
    }
}

impl<'de> Deserialize<'de> for Amount {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        let value = f64::deserialize(deserializer)?;
        Ok(Self::from_currency_units(value))
    }
}

macro_rules! money_id {
    ($(#[$attr:meta])* $name:ident) => {
        $(#[$attr])*
        #[derive(Serialize, Deserialize, ToSchema, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
        #[serde(transparent)]
        #[schema(value_type = i64)]
        pub struct $name(pub i64);
    };
}

money_id!(
    /// Account handle (`ACCT.hacct`).
    AccountId
);
money_id!(
    /// Transaction handle (`TRN.htrn`).
    TransactionId
);
money_id!(
    /// Category handle (`CAT.hcat`).
    CategoryId
);
money_id!(
    /// Payee/counter handle (`PAY.hpay`).
    PayeeId
);
money_id!(
    /// Currency handle (`CRNC.hcrnc`).
    CurrencyId
);
money_id!(
    /// Security handle (`SEC.hsec`).
    SecurityId
);
money_id!(
    /// Budget handle (`BGT.hbgt`).
    BudgetId
);
money_id!(
    /// Budget-item handle (`BGT_ITM.hbgtitm`).
    BudgetItemId
);

/// An account (`ACCT`).
///
/// `balance` is the sum of the account's `TRN.amt` values — computed, never
/// read from `XACCT.amtBalance`.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct Account {
    /// Account handle.
    pub id: AccountId,
    /// Display name (`ACCT.szFull`).
    pub name: String,
    /// Account currency (`ACCT.hcrnc`), when set.
    pub currency: Option<CurrencyId>,
    /// Whether the account is closed (`ACCT.fClosed`).
    pub closed: bool,
    /// Balance computed as `SUM(TRN.amt)` over the account's transactions.
    pub balance: Amount,
}

/// A transaction (`TRN`) with its account/category/payee names resolved.
///
/// Names are denormalised here (single joined query) so clients never have
/// to stitch handles together; a dangling handle yields `None`/empty, never
/// an invented name.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct Transaction {
    /// Transaction handle.
    pub id: TransactionId,
    /// Account the transaction belongs to.
    pub account: AccountId,
    /// Resolved account name (`ACCT.szFull`).
    pub account_name: String,
    /// ISO date `YYYY-MM-DD` (`TRN.dt`); `None` when the source date is the
    /// Money null-sentinel (exactly one row in the real file).
    pub date: Option<String>,
    /// Category handle (`TRN.hcat`), when set.
    pub category: Option<CategoryId>,
    /// Resolved category name (`CAT.szFull`).
    pub category_name: Option<String>,
    /// Payee handle (`TRN.hpay`), when set.
    pub payee: Option<PayeeId>,
    /// Resolved payee name (`PAY.szFull`).
    pub payee_name: Option<String>,
    /// Amount in the account currency (`TRN.amt`).
    pub amount: Amount,
    /// VAT portion (`TRN.amtVat`), when present.
    pub vat: Option<Amount>,
    /// Free-text memo (`TRN.mMemo`).
    pub memo: Option<String>,
    /// Security handle (`TRN.hsec`), when the transaction touches one.
    pub security: Option<SecurityId>,
    /// Currency the amount was *entered* in (`TRN.lHcrncUser`); differs from
    /// the account currency on foreign-currency transactions.
    pub original_currency: Option<CurrencyId>,
    /// Amount in [`Self::original_currency`] (`TRN.amtUser`).
    pub original_amount: Option<Amount>,
}

/// One page of [`Transaction`]s.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct TransactionPage {
    /// Transactions for this page.
    pub transactions: Vec<Transaction>,
    /// Total rows matching the filter (ignores pagination).
    pub total: u64,
    /// Page size applied.
    pub limit: u32,
    /// Offset applied.
    pub offset: u64,
}

/// One leg of a transfer between two accounts.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct TransferLeg {
    /// Transaction handle of the leg.
    pub transaction: TransactionId,
    /// Account of the leg.
    pub account: AccountId,
    /// Resolved account name.
    pub account_name: String,
    /// ISO date of the leg (usually equal on both legs; `None` for the
    /// sentinel-date row).
    pub date: Option<String>,
    /// Amount posted on this leg (signs are opposite across the pair).
    pub amount: Amount,
}

/// A transfer pair (`TRN_XFER.htrnFrom` → `htrnLink`), reported once.
///
/// Invariant: `TRN_XFER` stores each pair exactly once (verified: 726 rows,
/// 726 distinct pairs, no mirrored duplicates), so no de-duplication is
/// needed beyond selecting one row per pair.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct TransferPair {
    /// The outgoing leg (`htrnFrom`).
    pub from: TransferLeg,
    /// The incoming leg (`htrnLink`).
    pub to: TransferLeg,
}

/// One page of [`TransferPair`]s.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct TransferPage {
    /// Transfer pairs for this page.
    pub transfers: Vec<TransferPair>,
    /// Total pairs (ignores pagination).
    pub total: u64,
    /// Page size applied.
    pub limit: u32,
    /// Offset applied.
    pub offset: u64,
}

/// A spending/income category (`CAT`), hierarchical.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct Category {
    /// Category handle.
    pub id: CategoryId,
    /// Display name (`CAT.szFull`).
    pub name: String,
    /// Parent category (`CAT.hcatParent`), when set.
    pub parent: Option<CategoryId>,
    /// Hierarchy level (`CAT.nLevel`), when set.
    pub level: Option<i64>,
    /// Tax-relevant category (`CAT.fTax`).
    pub tax: bool,
}

/// A payee/counter (`PAY`).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct Payee {
    /// Payee handle.
    pub id: PayeeId,
    /// Display name (`PAY.szFull`).
    pub name: String,
}

/// A currency (`CRNC`).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct Currency {
    /// Currency handle.
    pub id: CurrencyId,
    /// Display name (`CRNC.szName`).
    pub name: String,
    /// ISO 4217 code (`CRNC.szIsoCode`), when set.
    pub iso_code: Option<String>,
    /// Currency symbol (`CRNC.szSymbol`), when set.
    pub symbol: Option<String>,
}

/// A security (`SEC`) — thin in this file: prices/lots were barely used.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct Security {
    /// Security handle.
    pub id: SecurityId,
    /// Display name (`SEC.szFull`).
    pub name: String,
    /// Ticker/symbol (`SEC.szSymbol`), when set.
    pub symbol: Option<String>,
    /// Quotation currency (`SEC.hcrnc`), when set.
    pub currency: Option<CurrencyId>,
    /// Country handle (`SEC.hcntry`), when set.
    pub country: Option<i64>,
}

/// One budget line (`BGT_ITM`).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct BudgetItem {
    /// Budget-item handle.
    pub id: BudgetItemId,
    /// Owning budget.
    pub budget: BudgetId,
    /// Category the line belongs to, when set.
    pub category: Option<CategoryId>,
    /// Resolved category name.
    pub category_name: Option<String>,
    /// Monthly amount (`BGT_ITM.amtMonthly`).
    pub monthly: Amount,
    /// Occasional amount (`BGT_ITM.amtOccasional`).
    pub occasional: Amount,
}

/// A budget (`BGT`) with its items.
///
/// `name` is `None` when the source name is uninterpretable (the real
/// `BGT.szFull` holds control characters only — see the module docs).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct Budget {
    /// Budget handle.
    pub id: BudgetId,
    /// Budget name (`BGT.szFull`), when interpretable.
    pub name: Option<String>,
    /// Start date (`BGT.dtStart`), ISO text, when set.
    pub start: Option<String>,
    /// End date (`BGT.dtEnd`), ISO text, when set.
    pub end: Option<String>,
    /// Budget lines.
    pub items: Vec<BudgetItem>,
}

/// Application service for the domain model: the single entry point used by
/// the API adapter, mirroring [`crate::DatabaseService`].
///
/// Responsibilities: build/validate [`TransactionQuery`] and [`PageQuery`]
/// (pagination bounds, ISO dates) and delegate the actual SQL to the
/// [`DomainAccess`] repository. Pure orchestration — testable with fakes.
#[derive(Clone)]
pub struct DomainService<D: DomainAccess> {
    domain: D,
}

impl<D: DomainAccess> DomainService<D> {
    /// Creates the service from a repository implementation.
    pub fn new(domain: D) -> Self {
        Self { domain }
    }

    /// The underlying repository (escape hatch for advanced callers/tests).
    pub fn domain(&self) -> &D {
        &self.domain
    }

    /// Accounts with balances computed from `TRN`.
    pub fn accounts(&self) -> Result<Vec<Account>> {
        self.domain.accounts()
    }

    /// One page of transactions matching a validated query.
    pub fn transactions(&self, query: &TransactionQuery) -> Result<TransactionPage> {
        self.domain.transactions(query)
    }

    /// Builds a [`TransactionQuery`] from raw client parameters and returns
    /// one page of transactions.
    #[allow(clippy::too_many_arguments)]
    pub fn query_transactions(
        &self,
        account: Option<i64>,
        category: Option<i64>,
        payee: Option<i64>,
        from: Option<String>,
        to: Option<String>,
        limit: Option<u32>,
        offset: Option<u64>,
    ) -> Result<TransactionPage> {
        let query = TransactionQuery::new(account, category, payee, from, to, limit, offset)?;
        self.domain.transactions(&query)
    }

    /// One page of transfer pairs.
    pub fn transfers(&self, query: &PageQuery) -> Result<TransferPage> {
        self.domain.transfers(query)
    }

    /// Builds a [`PageQuery`] from raw client parameters and returns one
    /// page of transfer pairs.
    pub fn query_transfers(&self, limit: Option<u32>, offset: Option<u64>) -> Result<TransferPage> {
        let query = PageQuery::new(limit, offset)?;
        self.domain.transfers(&query)
    }

    /// Categories (hierarchical).
    pub fn categories(&self) -> Result<Vec<Category>> {
        self.domain.categories()
    }

    /// Payees/counters.
    pub fn payees(&self) -> Result<Vec<Payee>> {
        self.domain.payees()
    }

    /// Currencies.
    pub fn currencies(&self) -> Result<Vec<Currency>> {
        self.domain.currencies()
    }

    /// Securities.
    pub fn securities(&self) -> Result<Vec<Security>> {
        self.domain.securities()
    }

    /// Budgets with their items.
    pub fn budgets(&self) -> Result<Vec<Budget>> {
        self.domain.budgets()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::Error;
    use crate::repository::{DEFAULT_LIMIT, MAX_LIMIT};

    #[test]
    fn amount_scale_and_rounding() {
        // The real export stores currency-unit reals (Jackcess divided by
        // 10000); re-scaling must be exact for typical values.
        let a = Amount::from_currency_units(-194.36);
        assert_eq!(a.minor_units(), -1_943_600);
        assert!((a.to_currency_units() - -194.36).abs() < 1e-9);

        let b = Amount::from_currency_units(4_961_681.0);
        assert_eq!(b.minor_units(), 49_616_810_000);

        // Rounding to the nearest 1/10000:
        assert_eq!(Amount::from_currency_units(1.00004).minor_units(), 10_000);
        assert_eq!(Amount::from_currency_units(1.00006).minor_units(), 10_001);
        assert_eq!(Amount::zero().minor_units(), 0);
    }

    #[test]
    fn amount_round_trips_through_json() {
        let a = Amount::from_currency_units(-194.36);
        let json = serde_json::to_string(&a).unwrap();
        assert_eq!(json, "-194.36");
        let back: Amount = serde_json::from_str(&json).unwrap();
        assert_eq!(back, a);
    }

    #[test]
    fn amount_addition_is_exact() {
        let a = Amount::from_currency_units(0.1);
        let b = Amount::from_currency_units(0.2);
        assert_eq!(a.checked_add(&b).unwrap(), Amount::from_currency_units(0.3));
    }

    /// Canned repository used to test query building/validation.
    #[derive(Clone, Default)]
    struct FakeDomain;

    impl DomainAccess for FakeDomain {
        fn accounts(&self) -> Result<Vec<Account>> {
            Ok(vec![Account {
                id: AccountId(1),
                name: "Fake".into(),
                currency: None,
                closed: false,
                balance: Amount::from_currency_units(10.0),
            }])
        }
        fn transactions(&self, query: &TransactionQuery) -> Result<TransactionPage> {
            Ok(TransactionPage {
                transactions: vec![],
                total: 0,
                limit: query.limit,
                offset: query.offset,
            })
        }
        fn transfers(&self, query: &PageQuery) -> Result<TransferPage> {
            Ok(TransferPage {
                transfers: vec![],
                total: 0,
                limit: query.limit,
                offset: query.offset,
            })
        }
        fn categories(&self) -> Result<Vec<Category>> {
            Ok(vec![])
        }
        fn payees(&self) -> Result<Vec<Payee>> {
            Ok(vec![])
        }
        fn currencies(&self) -> Result<Vec<Currency>> {
            Ok(vec![])
        }
        fn securities(&self) -> Result<Vec<Security>> {
            Ok(vec![])
        }
        fn budgets(&self) -> Result<Vec<Budget>> {
            Ok(vec![])
        }
    }

    fn svc() -> DomainService<FakeDomain> {
        DomainService::new(FakeDomain::default())
    }

    #[test]
    fn service_delegates_and_applies_defaults() {
        let service = svc();
        let accounts = service.accounts().unwrap();
        assert_eq!(accounts.len(), 1);
        assert_eq!(accounts[0].balance.minor_units(), 100_000);

        let page = service
            .query_transactions(None, None, None, None, None, None, None)
            .unwrap();
        assert_eq!(page.limit, DEFAULT_LIMIT);
        assert_eq!(page.offset, 0);

        let transfers = service.query_transfers(None, None).unwrap();
        assert_eq!(transfers.limit, DEFAULT_LIMIT);
    }

    #[test]
    fn service_validates_filters() {
        let service = svc();
        // Out-of-range limits:
        assert!(matches!(
            service.query_transactions(None, None, None, None, None, Some(0), None),
            Err(Error::InvalidParameter(_))
        ));
        assert!(matches!(
            service.query_transactions(None, None, None, None, None, Some(MAX_LIMIT + 1), None),
            Err(Error::InvalidParameter(_))
        ));
        // Malformed dates:
        assert!(matches!(
            service.query_transactions(None, None, None, Some("2026-13-40".into()), None, None, None),
            Err(Error::InvalidParameter(_))
        ));
        assert!(matches!(
            service.query_transactions(None, None, None, None, Some("2026-1".into()), None, None),
            Err(Error::InvalidParameter(_))
        ));
        // Reversed range:
        assert!(matches!(
            service.query_transactions(
                None, None, None,
                Some("2026-06-01".into()), Some("2026-01-01".into()),
                None, None
            ),
            Err(Error::InvalidParameter(_))
        ));
    }

    #[test]
    fn service_normalises_empty_and_whitespace_filters() {
        let service = svc();
        let page = service
            .query_transactions(
                Some(1),
                None,
                Some(2),
                Some("  2026-01-01 ".into()),
                Some("   ".into()),
                Some(10),
                Some(5),
            )
            .unwrap();
        assert_eq!(page.limit, 10);
        assert_eq!(page.offset, 5);
    }
}