//! # portfolio — the FIFO lot engine and the holdings read models
//!
//! EPIC #3 / issue #6 (ADR-030): the cost basis of the portfolio
//! dashboard is **replayed from the ledger** — every `TRN_INV`-shaped
//! transaction becomes a [`LotEvent`] that [`replay_lots`] consumes in
//! chronological order, oldest lot first on every sale. The module is
//! pure: no SQL, no Axum, no clock — the persistence layer feeds it
//! ordered inputs (its SQL defines the order) and gets the lot state
//! as of a date back. The DTOs are transport-neutral (the `xmoney-
//! application` contract of issue #2): the REST handlers and the
//! Tauri commands serialise the very same types.
//!
//! Conventions (the ADR-030 record):
//! - **Buy** = `amount_minor < 0` (the ledger's sign); the lot's cost
//!   is `quantity × price_minor` rounded to minor units **plus the
//!   commission** (fees fold into the basis). `amount_minor == 0`
//!   defaults to buy — the real export's zero-amount rows are
//!   placeholders, and zero-quantity events are no-ops anyway.
//! - **Sell** = `amount_minor > 0`: FIFO consumption; the commission
//!   nets against the proceeds. A sale that exceeds the held quantity
//!   realises the remainder at zero cost and is counted
//!   ([`LotReplay::short_sells`]) — the ledger is incomplete somewhere
//!   upstream, and the figure says so.
//! - **Transfer**: a pair whose legs both carry the security's details
//!   *moves* the lots (same `opened_on`, same cost, same
//!   `source_transaction`) instead of closing and reopening them —
//!   the cost basis never depends on which account holds it.
//! - Monetary results snap to minor units ([`Amount`]); quantities are
//!   fractional REALs (the source's `SOQ`/`TRN_INV` shapes) compared
//!   with a tolerance ([`QTY_EPS`]), never exactly.
//! - Events dated after `as_of` never appear (the last-valid-quote
//!   rule's ledger twin, counted in [`LotReplay::future_events`]);
//!   undated events always replay (they cannot be placed, and hiding
//!   them would drop data silently).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::domain::Amount;
use crate::owned::{QuoteStatus, SecurityQuote};

/// Quantity slack below which a lot counts as exhausted (quantities
/// are fractional REALs — the comparison is a tolerance, never an
/// exact zero). Public: the persistence layer's fallback rule uses
/// the same tolerance.
pub const QTY_EPS: f64 = 1e-9;

// -- The engine -------------------------------------------------------------

/// One ledger transaction feeding the replay: a `TRN` row with its
/// `TRN_INV` details, **resolved** by the persistence layer (sign and
/// transfer pair) into a [`LotEvent::Buy`], [`LotEvent::Sell`] or
/// [`LotEvent::Transfer`].
#[derive(Clone, Debug, PartialEq)]
pub struct LotTxn {
    /// The ledger transaction (owned `transactions.id`).
    pub transaction_id: i64,
    /// ISO transaction date; `None` when the source row carries none
    /// (it always replays — it cannot be placed on the timeline).
    pub date: Option<String>,
    /// The holding account (owned `accounts.id`); `None` when the
    /// source row carries none (the ledger's own `transactions` rows
    /// always do — the `Option` keeps the engine total).
    pub account_id: Option<i64>,
    /// The security (owned `securities.id`).
    pub security_id: i64,
    /// Units moved (fractional; the storage CHECK is `>= 0`).
    pub quantity: f64,
    /// Per-unit price, minor units (`>= 0`).
    pub price_minor: i64,
    /// Commission, minor units, **as stored** (`TRN_INV.amtCmn`): a
    /// buy's commission folds into the lot's cost, a sale's nets
    /// against the proceeds; a negative commission reverses either.
    pub commission_minor: Option<i64>,
}

/// A resolved ledger event (the persistence layer's SQL decides the
/// kind: transfer pairs win over the amount sign, the sign wins over
/// the default).
#[derive(Clone, Debug, PartialEq)]
pub enum LotEvent {
    /// `amount_minor <= 0`: the lot opens, the commission folds into
    /// its cost.
    Buy(LotTxn),
    /// `amount_minor > 0`: FIFO consumption, the commission nets
    /// against the proceeds.
    Sell(LotTxn),
    /// A transfer pair whose legs both carry the security's details:
    /// the lots *move* to `to_account_id` keeping `opened_on` and
    /// cost (ADR-030) — never a close-and-reopen. The `to` leg's own
    /// event is skipped by the caller (this event covers it), so no
    /// transaction is ever counted twice.
    Transfer {
        /// The `from` leg (the lots leave its account).
        txn: LotTxn,
        /// The `to` leg's account; `None` when the source carries
        /// none (the lot detaches).
        to_account_id: Option<i64>,
    },
}

impl LotEvent {
    /// The transaction behind the event (all three kinds carry one).
    fn txn(&self) -> &LotTxn {
        match self {
            LotEvent::Buy(t) | LotEvent::Sell(t) => t,
            LotEvent::Transfer { txn, .. } => txn,
        }
    }
}

/// One acquisition lot: the FIFO unit of the cost basis. `id` is a
/// synthetic handle assigned by the replay in creation order (1-based;
/// stable across replays of the same ledger up to `as_of` — a lot
/// bought before the cut-off keeps its id). `source_transaction` is
/// the **originating buy's** transaction, preserved across partial
/// sales and transfers (the lineage issue #6 demands).
#[derive(Clone, Debug, PartialEq)]
pub struct Lot {
    /// Synthetic lot handle (creation order).
    pub id: i64,
    /// The security (owned `securities.id`).
    pub security_id: i64,
    /// The holding account (owned `accounts.id`), when tied.
    pub account_id: Option<i64>,
    /// ISO date of the originating buy; `None` when the source row
    /// carries none.
    pub opened_on: Option<String>,
    /// Units still held (fractional).
    pub quantity: f64,
    /// Units at opening.
    pub original_quantity: f64,
    /// Remaining cost, minor units — fees included, shrunk
    /// proportionally by partial sales.
    pub cost_minor: i64,
    /// Cost at opening (fees included).
    pub original_cost_minor: i64,
    /// The originating buy's transaction id.
    pub source_transaction: i64,
}

impl Lot {
    /// Open / partially consumed / closed. A **partial transfer**
    /// splits a lot: the origin then reads as partially consumed (the
    /// moved part is retained in the lot history under its own handle,
    /// with the origin's `opened_on` and a proportional cost).
    pub fn status(&self) -> LotStatus {
        if self.quantity <= QTY_EPS {
            LotStatus::Closed
        } else if self.quantity < self.original_quantity - QTY_EPS {
            LotStatus::PartiallyConsumed
        } else {
            LotStatus::Open
        }
    }
}

/// The lifecycle of a lot (the lot history's wire enum).
#[derive(Serialize, Deserialize, ToSchema, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum LotStatus {
    /// Fully held (or transferred in as a whole lot).
    Open,
    /// Partly sold (or partly transferred out).
    PartiallyConsumed,
    /// Fully sold — excluded from the holdings view, retained in the
    /// lot history (the issue #6 scope).
    Closed,
}

/// The output of [`replay_lots`]: every lot the ledger touched (open,
/// partially consumed **and** closed — closed positions are excluded
/// from the *holdings* view but retained in the lot *history*), the
/// cumulative realised gains per `(security, account)` key and two
/// honesty counters.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LotReplay {
    /// Lots in creation order (FIFO).
    pub lots: Vec<Lot>,
    /// Cumulative realised gains (minor units) keyed by
    /// `(security_id, account_id)` — sales only; the key exists once
    /// a sale replayed for it, negative on a loss. A position with
    /// no sale key realises a **known zero**, not an unknown.
    pub realised_minor: BTreeMap<(i64, Option<i64>), i64>,
    /// Events dated after `as_of` — excluded, never silently dropped.
    pub future_events: usize,
    /// Sales that exceeded the available lots (the remainder realised
    /// at zero cost): the ledger is incomplete somewhere upstream.
    pub short_sells: usize,
    /// Transfers that exceeded the available lots (the remainder stays
    /// put): same honesty rule.
    pub short_transfers: usize,
}

/// Replays the ledger into its [`LotReplay`] state as of `as_of`
/// (ISO `YYYY-MM-DD`, validated upstream).
///
/// **Input order is the timeline**: events must arrive in chronological
/// order (the persistence layer's SQL guarantees it — `(date IS NULL)`
/// last, then `date`, then `id`); the engine replays them as given and
/// never re-sorts. Dated events after `as_of` are cut off (counted);
/// undated events always replay. Zero/negative-quantity events are
/// placeholder rows (the real export's zero-quantity `TRN_INV` rows):
/// no-ops — the positions table still carries them.
pub fn replay_lots(events: &[LotEvent], as_of: &str) -> LotReplay {
    let mut replay = LotReplay::default();
    let mut next_id: i64 = 1;
    for event in events {
        let txn = event.txn();
        if let Some(date) = &txn.date {
            if date.as_str() > as_of {
                replay.future_events += 1;
                continue;
            }
        }
        if !(txn.quantity.is_finite() && txn.quantity > QTY_EPS) {
            continue;
        }
        match event {
            LotEvent::Buy(_) => {
                let cost = buy_cost(txn);
                replay.lots.push(Lot {
                    id: next_id,
                    security_id: txn.security_id,
                    account_id: txn.account_id,
                    opened_on: txn.date.clone(),
                    quantity: txn.quantity,
                    original_quantity: txn.quantity,
                    cost_minor: cost,
                    original_cost_minor: cost,
                    source_transaction: txn.transaction_id,
                });
                next_id += 1;
            }
            LotEvent::Sell(_) => apply_sell(&mut replay, txn),
            LotEvent::Transfer { to_account_id, .. } => {
                apply_transfer(&mut replay, txn, *to_account_id, &mut next_id);
            }
        }
    }
    replay
}

/// A buy's lot cost: `quantity × price` snapped to minor units, **plus
/// the commission** (ADR-030: fees fold into the basis).
fn buy_cost(txn: &LotTxn) -> i64 {
    let gross = (txn.quantity * txn.price_minor as f64).round() as i64;
    gross + txn.commission_minor.unwrap_or(0)
}

/// A sale's proceeds: `quantity × price` snapped to minor units,
/// **minus the commission**.
fn sell_proceeds(txn: &LotTxn) -> i64 {
    let gross = (txn.quantity * txn.price_minor as f64).round() as i64;
    gross - txn.commission_minor.unwrap_or(0)
}

/// Applies one sale: FIFO consumption of the same `(security,
/// account)`'s lots, the consumed cost shrinking each lot
/// proportionally, and the realised gain (proceeds − consumed cost,
/// one rounding step) keyed per `(security, account)`.
fn apply_sell(replay: &mut LotReplay, txn: &LotTxn) {
    let proceeds = sell_proceeds(txn);
    let mut remaining = txn.quantity;
    let mut consumed: i64 = 0;
    for lot in replay.lots.iter_mut() {
        if remaining <= QTY_EPS {
            break;
        }
        if lot.security_id != txn.security_id || lot.account_id != txn.account_id {
            continue;
        }
        if lot.quantity <= QTY_EPS {
            continue;
        }
        let take = lot.quantity.min(remaining);
        let share = (lot.cost_minor as f64 * take / lot.quantity).round() as i64;
        lot.cost_minor -= share;
        lot.quantity -= take;
        consumed += share;
        remaining -= take;
    }
    if remaining > QTY_EPS {
        // Sold what the ledger never bought: the remainder realises at
        // zero cost, and the counter discloses the gap.
        replay.short_sells += 1;
    }
    let realised = proceeds - consumed;
    *replay
        .realised_minor
        .entry((txn.security_id, txn.account_id))
        .or_insert(0) += realised;
}

/// Applies one transfer: the same `(security, from_account)`'s lots
/// **move** (whole lot: same id, `opened_on`, cost and
/// `source_transaction`; partial: the lot splits and the moved part
/// keeps the origin's `opened_on` with a proportional cost). No
/// proceeds, no realised gain — a move is not a disposal.
fn apply_transfer(
    replay: &mut LotReplay,
    txn: &LotTxn,
    to_account_id: Option<i64>,
    next_id: &mut i64,
) {
    let mut remaining = txn.quantity;
    let mut idx = 0usize;
    while idx < replay.lots.len() && remaining > QTY_EPS {
        let lot = &mut replay.lots[idx];
        if lot.security_id != txn.security_id
            || lot.account_id != txn.account_id
            || lot.quantity <= QTY_EPS
        {
            idx += 1;
            continue;
        }
        let take = lot.quantity.min(remaining);
        if take >= lot.quantity - QTY_EPS {
            // The whole lot moves: only the account changes.
            lot.account_id = to_account_id;
        } else {
            // A partial transfer splits the lot (the documented edge —
            // no source row exercises it yet).
            let share = (lot.cost_minor as f64 * take / lot.quantity).round() as i64;
            lot.quantity -= take;
            lot.cost_minor -= share;
            let moved = Lot {
                id: *next_id,
                security_id: lot.security_id,
                account_id: to_account_id,
                opened_on: lot.opened_on.clone(),
                quantity: take,
                original_quantity: take,
                cost_minor: share,
                original_cost_minor: share,
                source_transaction: lot.source_transaction,
            };
            *next_id += 1;
            replay.lots.splice(idx + 1..idx + 1, std::iter::once(moved));
            idx += 2; // step past the freshly inserted lot
            continue;
        }
        remaining -= take;
        idx += 1;
    }
    if remaining > QTY_EPS {
        replay.short_transfers += 1;
    }
}

// -- The wire read models (issue #6 / T02) -----------------------------------

/// One lot of the lot history (`GET /owned/holdings/{id}/lots`): the
/// FIFO detail behind a holding — open **and** closed lots (the
/// issue #6 scope retains closed positions in history), creation
/// order, with the account resolved.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct HoldingLot {
    /// Synthetic lot handle (creation order; stable per replay).
    pub id: i64,
    /// The holding account, when tied.
    pub account_id: Option<i64>,
    /// Account name (denormalised for the UI), when tied.
    pub account_name: Option<String>,
    /// ISO date of the originating buy; `None` when the source row
    /// carries none.
    pub opened_on: Option<String>,
    /// Units still held (fractional).
    pub quantity: f64,
    /// Units at opening.
    pub original_quantity: f64,
    /// Remaining cost (currency units) — fees included.
    pub cost: Amount,
    /// Cost at opening (currency units).
    pub original_cost: Amount,
    /// Open / partially consumed / closed.
    pub status: LotStatus,
    /// The originating buy's transaction id (lineage).
    pub source_transaction: i64,
}

/// One holding: a `(security, account)` pair with its ledger-derived
/// quantity, cost basis, valuation and gains — or the flagged
/// positions-table fallback (ADR-030: a security whose ledger cannot
/// be replayed keeps the Task 012 proportional allocation, `complete:
/// false`, never silently mixed with replayed lots).
///
/// The share formula (issue #6): market value = held quantity × quote
/// price; unrealised gain = value − remaining cost; gain % = gain /
/// remaining cost × 100; daily price change = (latest − previous) /
/// previous × 100. `nonlinear` marks the securities the formula is
/// only indicative for (bond fields present — face multiplier and
/// accrued interest are not modelled).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct HoldingPosition {
    /// Security handle (owned `securities.id`).
    pub security_id: i64,
    /// Security name (denormalised for the UI).
    pub security_name: String,
    /// Security symbol, when set.
    pub symbol: Option<String>,
    /// ISO code of the security's quotation currency, when set.
    pub currency_iso: Option<String>,
    /// Account handle, when tied.
    pub account_id: Option<i64>,
    /// Account name, when tied.
    pub account_name: Option<String>,
    /// ISO code of the account's currency, when tied (the reporting
    /// currency the conversion targets).
    pub account_currency_iso: Option<String>,
    /// Units held (fractional).
    pub quantity: f64,
    /// Remaining cost (Σ lots, currency units); `None` unknown — the
    /// fallback's proportional allocation, or a ledger without
    /// details. Never invented.
    pub cost: Option<Amount>,
    /// The last-valid quote of the security at `as_of` (the Task 012
    /// rule, unchanged); `None` when missing.
    pub quote: Option<SecurityQuote>,
    /// Fresh / stale / missing.
    pub quote_status: QuoteStatus,
    /// `quantity × quote price` in the security's currency; `None` on
    /// a missing quote (never silently zero — T10).
    pub value: Option<Amount>,
    /// `value − cost`; `None` whenever either side is.
    pub unrealised: Option<Amount>,
    /// `unrealised / cost × 100`; `None` without a value or a
    /// non-zero cost.
    pub unrealised_pct: Option<f64>,
    /// `(latest − previous) / previous × 100`; `None` without a
    /// previous observation (or a zero previous price).
    pub daily_change_pct: Option<f64>,
    /// Cumulative realised gains up to `as_of` (ledger positions —
    /// `Some(0)` without sales, a known zero; `None` on the fallback,
    /// whose sale history the positions table does not carry).
    pub realised: Option<Amount>,
    /// Dividends/coupons: the security's transactions *without*
    /// investment details, summed (Money's sign convention — income
    /// positive). `None` when the position is account-less (the
    /// income query attributes per account).
    pub income: Option<Amount>,
    /// `value` converted into the account currency (the Task 012 FX
    /// rule: newest rate ≤ `as_of`, direct or reversed).
    pub converted_value: Option<Amount>,
    /// `cost` converted at the same rate — the reporting-currency
    /// historical cost issue #6 asks for.
    pub converted_cost: Option<Amount>,
    /// A value existed and both currencies were known, but no rate
    /// dated on or before `as_of` was found.
    pub fx_missing: bool,
    /// True = derived from the ledger replay; false = the
    /// positions-table fallback (flagged per ADR-030).
    pub from_ledger: bool,
    /// True = the security carries bond fields (maturity/coupon): the
    /// share formula is indicative, the non-linear valuation is not
    /// modelled (the issue #6 "do not apply blindly" rule).
    pub nonlinear: bool,
    /// True = replayed, valued, costed **and** converted — the figure
    /// the dashboard may treat as exact.
    pub complete: bool,
}

/// The same holdings consolidated per security (the scope's
/// consolidated view): same-security rows share the quote currency, so
/// the sums are currency-safe. A figure missing on **any** feeding row
/// stays `None` on the row (never invented — the partial coverage is
/// disclosed by `complete` and `accounts`).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct ConsolidatedHolding {
    /// Security handle (owned `securities.id`).
    pub security_id: i64,
    /// Security name.
    pub security_name: String,
    /// Security symbol, when set.
    pub symbol: Option<String>,
    /// ISO code of the security's quotation currency, when set.
    pub currency_iso: Option<String>,
    /// Units held across every account (fractional).
    pub quantity: f64,
    /// Remaining cost (Σ, currency units); `None` when any feeding row
    /// lacks it.
    pub cost: Option<Amount>,
    /// Market value (Σ, currency units); `None` without a quote.
    pub value: Option<Amount>,
    /// `value − cost`; `None` while either side is.
    pub unrealised: Option<Amount>,
    /// `unrealised / cost × 100` (cost-weighted within the security).
    pub unrealised_pct: Option<f64>,
    /// The security's daily price change (same quote on every row).
    pub daily_change_pct: Option<f64>,
    /// Realised gains (Σ); `None` when any feeding row lacks it.
    pub realised: Option<Amount>,
    /// Dividends/coupons (Σ); `None` when any feeding row lacks it.
    pub income: Option<Amount>,
    /// How many account rows feed the consolidation.
    pub accounts: usize,
    /// True = every feeding row is ledger-derived.
    pub from_ledger: bool,
    /// True = any feeding row carries bond fields.
    pub nonlinear: bool,
    /// True = every feeding row is complete.
    pub complete: bool,
}

/// Cost-weighted totals (the issue #6 pinned example's **−3%**, never
/// the +7.5% simple mean): only *comparable* positions — valued,
/// costed and converted — feed `market_value` / `invested_cost` /
/// `unrealised`, and `unrealised_pct` = `unrealised / invested_cost ×
/// 100`. `realised`/`income` sum **every** ledger key (a closed
/// position's gains are retained, the scope's history rule), converting
/// each where the rate resolves and falling back to the raw figure
/// otherwise (the Task 009 unconverted-mix policy). `complete` says
/// whether every position was comparable.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct PortfolioTotals {
    /// Σ comparable converted market values; `None` when no position
    /// is comparable (or there are none).
    pub market_value: Option<Amount>,
    /// Σ comparable converted remaining costs (same rule).
    pub invested_cost: Option<Amount>,
    /// `market_value − invested_cost`; `None` while either side is.
    pub unrealised: Option<Amount>,
    /// `unrealised / invested_cost × 100` — cost-weighted; `None`
    /// without the chain or a zero cost.
    pub unrealised_pct: Option<f64>,
    /// Σ realised gains (every ledger key; converted where possible).
    pub realised: Option<Amount>,
    /// Σ dividends/coupons (same rule).
    pub income: Option<Amount>,
    /// How many position rows the report carries.
    pub positions: usize,
    /// How many of them are comparable (feed the gain chain).
    pub comparable: usize,
    /// True = `comparable == positions` (nothing left out) — vacuously
    /// true on an empty report, the Task 012 spelling.
    pub complete: bool,
}

/// The holdings report at one date (issue #6 / T02): the dashboard's
/// payload — per-`(security, account)` positions, the consolidated
/// per-security view and the cost-weighted totals.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct HoldingsReport {
    /// ISO date the report is struck at (the query's `as_of`).
    pub as_of: String,
    /// One row per **held** `(security, account)` — closed positions
    /// (zero remaining quantity) excluded, retained in the lot
    /// history. Ordered by security name, then account.
    pub positions: Vec<HoldingPosition>,
    /// The same holdings consolidated per security, ordered by name.
    pub consolidated: Vec<ConsolidatedHolding>,
    /// The cost-weighted totals.
    pub totals: PortfolioTotals,
}

// -- The portfolio history series (issue #9 / T06) ----------------------------

/// One date of the portfolio history (issue #9): the cost-weighted
/// totals of the holdings **replayed at that date** — never today's
/// quantities multiplied by old prices (the issue's reconstruction
/// rule). `market_value` / `invested_cost` sum the *comparable* rows
/// (valued, costed and converted — the [`PortfolioTotals`] rule), so
/// they stay currency-safe within one reporting currency. An **empty**
/// portfolio at the date is the honest `Some(0)`; a figure the replay
/// could not value (no quote, no rate) stays `None` — the chart breaks
/// the line there instead of interpolating across unknown coverage.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct PortfolioHistoryPoint {
    /// ISO date the holdings were replayed at (a grid date).
    pub date: String,
    /// Σ comparable converted market values; `Some(0)` on an empty
    /// portfolio, `None` when nothing was comparable.
    pub market_value: Option<Amount>,
    /// Σ comparable converted remaining costs (same rule).
    pub invested_cost: Option<Amount>,
    /// How many position rows the replay held at the date (after the
    /// account filter, when the query scoped one).
    pub positions: usize,
    /// How many of them are comparable (feed the two sums).
    pub comparable: usize,
    /// `comparable == positions` — the partial-coverage label the
    /// chart renders next to the series (the `complete` spelling).
    pub complete: bool,
}

/// The portfolio history series (issue #9 / T06): one point per grid
/// date over `[from, to]` (optionally scoped to one account), the
/// chart's payload. The grid is built by the persistence layer —
/// transaction dates ∪ observation dates ∪ the endpoints, capped —
/// so every plotted date is a date something happened or a date a
/// price was observed; the endpoints anchor the requested range.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct PortfolioHistory {
    /// Inclusive start of the series (ISO) — the requested `from`,
    /// or the earliest date the ledger covers when the request
    /// omitted it (the maximum period, issue #9).
    pub from: String,
    /// Inclusive end of the requested range (ISO).
    pub to: String,
    /// The account the series is scoped to, when filtered.
    pub account_id: Option<i64>,
    /// One point per grid date, chronologically ordered.
    pub points: Vec<PortfolioHistoryPoint>,
}

// -- Tests (the issue #6 acceptance fixtures) --------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// 20.00 in minor units.
    const P20: i64 = 200_000;
    /// 25.00 in minor units.
    const P25: i64 = 250_000;
    /// 30.00 in minor units.
    const P30: i64 = 300_000;
    /// 40.00 in minor units.
    const P40: i64 = 400_000;

    fn txn(id: i64, date: Option<&str>, account: i64, security: i64, qty: f64, price: i64) -> LotTxn {
        LotTxn {
            transaction_id: id,
            date: date.map(str::to_string),
            account_id: Some(account),
            security_id: security,
            quantity: qty,
            price_minor: price,
            commission_minor: None,
        }
    }

    fn buy(id: i64, date: &str, account: i64, security: i64, qty: f64, price: i64) -> LotEvent {
        LotEvent::Buy(txn(id, Some(date), account, security, qty, price))
    }

    fn sell(id: i64, date: &str, account: i64, security: i64, qty: f64, price: i64) -> LotEvent {
        LotEvent::Sell(txn(id, Some(date), account, security, qty, price))
    }

    fn transfer(id: &str, from: i64, to: i64, security: i64, qty: f64) -> LotEvent {
        LotEvent::Transfer {
            txn: txn(
                id.parse().expect("numeric id"),
                Some(date_of(id)),
                from,
                security,
                qty,
                0,
            ),
            to_account_id: Some(to),
        }
    }

    /// The transfer's own date (the price is irrelevant to a move).
    fn date_of(id: &str) -> &'static str {
        match id {
            "10" => "2026-02-01",
            _ => "2026-03-01",
        }
    }

    /// The pinned example's ledger half (ADR-030): buy A 10 @ 20 and
    /// buy B 20 @ 40 — the cost bases are 200.00 and 800.00 (the
    /// −3% cost-weighted total is pinned end-to-end in the
    /// persistence tests, where the quotes live).
    #[test]
    fn pinned_example_cost_basis() {
        let replay = replay_lots(
            &[
                buy(1, "2026-01-01", 1, 100, 10.0, P20),
                buy(2, "2026-01-02", 1, 101, 20.0, P40),
            ],
            "2026-06-30",
        );
        assert_eq!(replay.lots.len(), 2);
        let a = &replay.lots[0];
        assert_eq!(a.id, 1);
        assert_eq!(a.security_id, 100);
        assert_eq!(a.account_id, Some(1));
        assert_eq!(a.opened_on.as_deref(), Some("2026-01-01"));
        assert_eq!(a.original_quantity, 10.0);
        assert_eq!(a.quantity, 10.0);
        assert_eq!(a.cost_minor, 2_000_000, "10 × 20.00 = 200.00");
        assert_eq!(a.original_cost_minor, 2_000_000);
        assert_eq!(a.source_transaction, 1);
        assert_eq!(a.status(), LotStatus::Open);
        let b = &replay.lots[1];
        assert_eq!(b.cost_minor, 8_000_000, "20 × 40.00 = 800.00");
        assert_eq!(b.status(), LotStatus::Open);
        assert!(replay.realised_minor.is_empty());
        assert_eq!(replay.future_events, 0);
        assert_eq!(replay.short_sells, 0);
        assert_eq!(replay.short_transfers, 0);
    }

    /// A partial sale consumes the **oldest** lot first; the consumed
    /// cost shrinks proportionally and the realised gain is
    /// proceeds − consumed cost.
    #[test]
    fn partial_sell_consumes_oldest_lot_first() {
        let replay = replay_lots(
            &[
                buy(1, "2026-01-01", 1, 100, 10.0, P20), // cost 200.00
                buy(2, "2026-02-01", 1, 100, 5.0, P30),  // cost 150.00
                sell(3, "2026-03-01", 1, 100, 12.0, P25), // proceeds 300.00
            ],
            "2026-06-30",
        );
        assert_eq!(replay.lots.len(), 2);
        let first = &replay.lots[0];
        assert_eq!(first.quantity, 0.0);
        assert_eq!(first.cost_minor, 0);
        assert_eq!(first.status(), LotStatus::Closed);
        let second = &replay.lots[1];
        assert_eq!(second.quantity, 3.0);
        assert_eq!(second.original_quantity, 5.0);
        // 2 of 5 units consumed: 150.00 × 2/5 = 60.00 shrunk.
        assert_eq!(second.cost_minor, 900_000, "150.00 − 60.00 = 90.00");
        assert_eq!(second.status(), LotStatus::PartiallyConsumed);
        // Lineage survives the partial sale.
        assert_eq!(second.opened_on.as_deref(), Some("2026-02-01"));
        assert_eq!(second.source_transaction, 2);
        // 300.00 − (200.00 + 60.00) = 40.00 realised.
        assert_eq!(replay.realised_minor[&(100, Some(1))], 400_000);
        assert_eq!(replay.short_sells, 0);
    }

    /// A full sale closes the lot and realises the gain; a loss is
    /// negative (the sign convention: proceeds − cost).
    #[test]
    fn full_sell_closes_lot_and_realises_gain_or_loss() {
        let gain = replay_lots(
            &[buy(1, "2026-01-01", 1, 100, 10.0, P20), sell(2, "2026-06-01", 1, 100, 10.0, P25)],
            "2026-06-30",
        );
        assert_eq!(gain.lots[0].status(), LotStatus::Closed);
        assert_eq!(gain.lots[0].quantity, 0.0);
        // 250.00 − 200.00 = +50.00.
        assert_eq!(gain.realised_minor[&(100, Some(1))], 500_000);

        let loss = replay_lots(
            &[buy(1, "2026-01-01", 1, 100, 10.0, P20), sell(2, "2026-06-01", 1, 100, 10.0, 150_000)],
            "2026-06-30",
        );
        // 150.00 − 200.00 = −50.00.
        assert_eq!(loss.realised_minor[&(100, Some(1))], -500_000);
    }

    /// A transfer **moves** the lot: same id, `opened_on`, cost and
    /// `source_transaction` — only the account changes (ADR-030). No
    /// realised gain: a move is not a disposal.
    #[test]
    fn transfer_moves_lot_preserving_cost_and_lineage() {
        let replay = replay_lots(
            &[
                buy(1, "2026-01-01", 1, 100, 10.0, P20),
                transfer("10", 1, 2, 100, 10.0),
            ],
            "2026-06-30",
        );
        assert_eq!(replay.lots.len(), 1, "the lot moved, never duplicated");
        let lot = &replay.lots[0];
        assert_eq!(lot.id, 1);
        assert_eq!(lot.account_id, Some(2));
        assert_eq!(lot.opened_on.as_deref(), Some("2026-01-01"));
        assert_eq!(lot.source_transaction, 1);
        assert_eq!(lot.quantity, 10.0);
        assert_eq!(lot.cost_minor, 2_000_000);
        assert_eq!(lot.status(), LotStatus::Open);
        assert!(replay.realised_minor.is_empty());
        assert_eq!(replay.short_transfers, 0);
    }

    /// A transfer exceeding the held quantity moves what exists and
    /// counts the shortfall (the ledger is incomplete upstream).
    #[test]
    fn transfer_shortfall_is_counted() {
        let replay = replay_lots(
            &[buy(1, "2026-01-01", 1, 100, 10.0, P20), transfer("10", 1, 2, 100, 15.0)],
            "2026-06-30",
        );
        assert_eq!(replay.lots.len(), 1);
        assert_eq!(replay.lots[0].quantity, 10.0);
        assert_eq!(replay.lots[0].account_id, Some(2));
        assert_eq!(replay.short_transfers, 1);
    }

    /// A partial transfer splits the lot: the moved part keeps the
    /// origin's `opened_on` with a proportional cost and gets the next
    /// synthetic handle; the origin shrinks.
    #[test]
    fn partial_transfer_splits_the_lot() {
        let replay = replay_lots(
            &[buy(1, "2026-01-01", 1, 100, 10.0, P20), transfer("10", 1, 2, 100, 4.0)],
            "2026-06-30",
        );
        assert_eq!(replay.lots.len(), 2);
        let origin = &replay.lots[0];
        assert_eq!(origin.id, 1);
        assert_eq!(origin.quantity, 6.0);
        assert_eq!(origin.cost_minor, 1_200_000, "200.00 × 6/10 = 120.00");
        assert_eq!(origin.account_id, Some(1));
        assert_eq!(origin.status(), LotStatus::PartiallyConsumed);
        let moved = &replay.lots[1];
        assert_eq!(moved.id, 2);
        assert_eq!(moved.account_id, Some(2));
        assert_eq!(moved.opened_on.as_deref(), Some("2026-01-01"));
        assert_eq!(moved.source_transaction, 1);
        assert_eq!(moved.quantity, 4.0);
        assert_eq!(moved.cost_minor, 800_000);
        assert_eq!(moved.status(), LotStatus::Open);
    }

    /// Fees fold into the basis on buys and net against the proceeds
    /// on sells (the ADR-030 convention).
    #[test]
    fn fees_fold_into_basis_and_net_proceeds() {
        let mut buy_txn = txn(1, Some("2026-01-01"), 1, 100, 10.0, P20);
        buy_txn.commission_minor = Some(50_000); // 5.00
        let mut sell_txn = txn(2, Some("2026-06-01"), 1, 100, 10.0, P25);
        sell_txn.commission_minor = Some(30_000); // 3.00
        let replay = replay_lots(&[LotEvent::Buy(buy_txn), LotEvent::Sell(sell_txn)], "2026-06-30");
        // Cost 200.00 + 5.00 = 205.00; proceeds 250.00 − 3.00 = 247.00.
        // The sale closes the lot, so the fee lives on in the opening
        // cost (and the shrinkage proof is the realised figure).
        assert_eq!(replay.lots[0].original_cost_minor, 2_050_000);
        assert_eq!(replay.lots[0].status(), LotStatus::Closed);
        assert_eq!(replay.realised_minor[&(100, Some(1))], 420_000, "247.00 − 205.00 = 42.00");
    }

    /// The as-of cut-off: an event dated after `as_of` never appears
    /// (counted, never silently dropped); as of a later date it
    /// replays. An undated event always replays.
    #[test]
    fn as_of_cuts_future_events_and_undated_events_always_replay() {
        let events = [
            buy(1, "2026-06-01", 1, 100, 10.0, P20),
            sell(2, "2026-07-15", 1, 100, 10.0, P25),
        ];
        let cut = replay_lots(&events, "2026-06-30");
        assert_eq!(cut.future_events, 1);
        assert_eq!(cut.lots.len(), 1);
        assert_eq!(cut.lots[0].quantity, 10.0);
        assert!(cut.realised_minor.is_empty());

        let whole = replay_lots(&events, "2026-12-31");
        assert_eq!(whole.future_events, 0);
        assert_eq!(whole.lots[0].status(), LotStatus::Closed);
        assert_eq!(whole.realised_minor[&(100, Some(1))], 500_000);

        let undated = LotTxn {
            date: None,
            ..txn(3, None, 1, 100, 5.0, P20)
        };
        let replay = replay_lots(&[LotEvent::Buy(undated)], "2020-01-01");
        assert_eq!(replay.lots.len(), 1, "an undated buy always replays");
        assert_eq!(replay.lots[0].opened_on, None);
        assert_eq!(replay.future_events, 0);
    }

    /// Zero/negative-quantity events are placeholder rows (the real
    /// export's zero-quantity `TRN_INV` rows): no-ops, not phantom
    /// lots and not short sells.
    #[test]
    fn zero_quantity_events_are_noops() {
        let replay = replay_lots(
            &[
                buy(1, "2026-01-01", 1, 100, 0.0, P20),
                sell(2, "2026-02-01", 1, 100, 0.0, P25),
                transfer("10", 1, 2, 100, 0.0),
            ],
            "2026-06-30",
        );
        assert!(replay.lots.is_empty());
        assert!(replay.realised_minor.is_empty());
        assert_eq!(replay.short_sells, 0);
        assert_eq!(replay.short_transfers, 0);
    }

    /// A sale exceeding the held lots realises the remainder at zero
    /// cost and counts the shortfall.
    #[test]
    fn oversell_flags_short_sells() {
        let replay = replay_lots(
            &[buy(1, "2026-01-01", 1, 100, 10.0, P20), sell(2, "2026-06-01", 1, 100, 15.0, P25)],
            "2026-06-30",
        );
        assert_eq!(replay.lots[0].status(), LotStatus::Closed);
        assert_eq!(replay.short_sells, 1);
        // 375.00 − 200.00 = 175.00 (the extra 5 units at zero cost).
        assert_eq!(replay.realised_minor[&(100, Some(1))], 1_750_000);
    }

    /// Sales are keyed per `(security, account)`: one security's sale
    /// never touches another's lots, and the realised maps stay apart.
    #[test]
    fn sales_are_keyed_per_security_and_account() {
        let replay = replay_lots(
            &[
                buy(1, "2026-01-01", 1, 100, 10.0, P20),
                buy(2, "2026-01-01", 1, 101, 10.0, P40),
                buy(3, "2026-01-01", 2, 100, 5.0, P20),
                sell(4, "2026-06-01", 1, 100, 10.0, P25),
            ],
            "2026-06-30",
        );
        assert_eq!(replay.lots[0].status(), LotStatus::Closed);
        assert_eq!(replay.lots[1].quantity, 10.0, "the other security is untouched");
        assert_eq!(replay.lots[2].quantity, 5.0, "the other account is untouched");
        assert_eq!(replay.realised_minor.len(), 1);
        assert_eq!(replay.realised_minor[&(100, Some(1))], 500_000);
        assert!(!replay.realised_minor.contains_key(&(101, Some(1))));
        assert!(!replay.realised_minor.contains_key(&(100, Some(2))));
    }

    /// Determinism: the same ledger replays to the same state (the
    /// engine holds no clock, no map-iteration order leaks).
    #[test]
    fn replay_is_deterministic() {
        let events = [
            buy(1, "2026-01-01", 1, 100, 10.0, P20),
            buy(2, "2026-02-01", 1, 100, 5.0, P30),
            sell(3, "2026-03-01", 1, 100, 7.0, P25),
            transfer("10", 1, 2, 100, 3.0),
        ];
        let first = replay_lots(&events, "2026-06-30");
        let second = replay_lots(&events, "2026-06-30");
        assert_eq!(first, second);
        assert_eq!(first.lots.len(), 2);
    }
}