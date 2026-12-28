//! Functional descriptions of the Microsoft Money tables and views.
//!
//! Source: analysis of `papa.mny` (Microsoft Money family file, Jet 4)
//! exported to SQLite — see `docs/database/` and the Italian analysis
//! preserved in `docs/database/papa-mny-analysis.md`. Pure data, no
//! infrastructure dependencies.

use std::collections::HashMap;
use std::sync::OnceLock;

/// Returns the English functional description of a table or view, when known.
pub fn table_description(name: &str) -> Option<&'static str> {
    catalogue().get(name).copied()
}

fn catalogue() -> &'static HashMap<&'static str, &'static str> {
    static CAT: OnceLock<HashMap<&'static str, &'static str>> = OnceLock::new();
    CAT.get_or_init(|| {
        let mut m = HashMap::new();
        // Anagrafiche / master data
        m.insert("ACCT", "Accounts (bank, cash, credit-card, investment): name, currency, institution, open/close dates, balances and interest rates. 104 columns.");
        m.insert("XACCT", "Account extensions (1:1 with ACCT): transaction counters and last-transaction handle. NOTE: amtBalance is mostly a Jet null-sentinel; compute balances from TRN instead.");
        m.insert("CAT", "Categories: hierarchical spend/income categories (346 rows, 344 with a parent). Fields: szFull/szAls names, hcatParent hierarchy, nLevel, fTax.");
        m.insert("PAY", "Payees / counters: merchants and persons a transaction is paid to. hpay is the payee handle used by TRN.");
        m.insert("XPAY", "Payee extensions (1:1 with PAY): per-payee balances (near zero in this file).");
        m.insert("FI", "Financial institutions (banks, post office, ...): szFull name and institution type.");
        m.insert("ADDR", "Addresses (mostly stored as blobs).");
        m.insert("CNTRY", "Countries: ISO code, default currency, euro-convertibility flags.");
        m.insert("CRNC", "Currencies: name, ISO code, symbol, display format (blob). ITL and EUR are the currencies used by this file.");
        m.insert("CRNC_EXCHG", "Fixed exchange rates effective 2001-01-10 (EUR against the pre-euro European currencies, incl. ITL 1936.27).");
        m.insert("SIC", "Standard Industrial Classification codes mapped to categories (sic -> hcat).");
        // Transactions
        m.insert("TRN", "Transactions (the heart of the file, ~13k rows): account (hacct), category (hcat), payee (hpay — NOT lHpay), date (dt), amount (amt, in the account currency), VAT (amtVat), memo, security (hsec), recurrence fields, original-currency amount (lHcrncUser/amtUser).");
        m.insert("TRN_XFER", "Transfer pairs between accounts: htrnFrom -> htrnLink (each transfer is two TRN rows linked here).");
        m.insert("TRN_INV", "Investment detail per transaction (price, quantity, lot).");
        m.insert("TRN_SPLIT", "Transaction splits (unused).");
        m.insert("TRN_INVOICE", "Transaction invoices (unused).");
        m.insert("TRN_OL", "Online-transaction tracking (unused).");
        m.insert("STMT", "Account statements (unused).");
        m.insert("PMT", "Recurring payments (unused).");
        m.insert("AUTO", "Automatic transactions (unused).");
        // Investments
        m.insert("SEC", "Securities: stocks, bonds, funds, indices (64 rows). Symbol, type, currency, country, maturity, coupon rate, rating, watch-list and quote-download flags.");
        m.insert("SOQ", "Security quantity per account (stock positions).");
        m.insert("SP", "Security price history downloaded by Money (date, price, volume, source).");
        m.insert("SEC_SPLIT", "Security splits (unused).");
        m.insert("LOT", "Purchase lots (unused).");
        m.insert("IVTY", "Investment transactions (unused).");
        m.insert("PORT_REC", "Portfolio records (unused).");
        m.insert("POS_STMT", "Position statements (unused).");
        m.insert("PRODUCT", "Insurance/products (unused).");
        m.insert("LSTEP", "Lot steps (unused).");
        // Budget
        m.insert("BGT", "Budgets (1 row, no amounts filled in).");
        m.insert("BGT_ITM", "Budget items (5 rows, zero amounts).");
        // Money internals
        m.insert("VIEW", "Saved report/view definitions created inside Money.");
        m.insert("CRIT", "Criteria/filters of the saved views (hview, operator, value blob).");
        m.insert("ITM", "Field definitions of the custom pools.");
        m.insert("CLI", "Custom lists (contains the 'Money98' lineage record).");
        m.insert("CLI_DAT", "Custom-list data (blobs).");
        m.insert("DHD", "File header: file GUID, locale (1040 = it-IT), default currency (hcrnc), report/tax categories.");
        m.insert("CT", "Single metadata row ('Categoria', fldTrn handle column).");
        m.insert("TXSRC", "Import sources/origins of transactions.");
        m.insert("ADV_SUM", "Money 'Advisor' online-service summaries.");
        m.insert("PROV", "Online-service providers.");
        m.insert("PROV_FI", "Provider <-> financial-institution links with capabilities.");
        m.insert("PROV_FI_PAY", "Provider bill-pay links (unused).");
        m.insert("MCSRC", "Money-centre sources (unused).");
        m.insert("CESRC", "Central online sources (unused).");
        m.insert("ADV", "Advisor items (unused).");
        m.insert("XMAPACCT", "Account mapping (unused).");
        m.insert("TAXLINE", "Tax lines (unused).");
        m.insert("TMI", "Tax mapping items (unused).");
        m.insert("TRIP", "Trip/vehicle tracking (unused).");
        m.insert("MAIL", "E-mail integration (unused).");
        m.insert("PROJ", "Projections (unused).");
        m.insert("SVC", "Services (unused).");
        // Custom pools (user-defined columns)
        m.insert("Report Custom Pool", "Custom pool: user-defined report columns (14 rows).");
        m.insert("Tax Rate Custom Pool", "Custom pool: tax-rate related user columns (5 rows).");
        m.insert("Advisor Important Dates Custom Pool", "Custom pool: advisor important dates (8 rows).");
        m.insert("Portfolio View Custom Pool", "Custom pool: portfolio view columns (5 rows).");
        m.insert("Inventory Custom Pool", "Custom pool: inventory columns (empty).");
        m.insert("Worksheet Custom Pool", "Custom pool: worksheet columns (empty).");
        // Views
        m.insert("v_TRN", "View: transactions with resolved names (account, alias, category, payee, currencies) and a computed year column.");
        m.insert("v_TRN_XFER", "View: transfers between accounts with data from both sides.");
        m.insert("v_SALDI_CONTO", "View: per-account balances computed by summing TRN (authoritative balances; XACCT.amtBalance is a sentinel).");
        m.insert("v_RENDCONTO_ANNUALE", "View: annual income/expense/net per year, excluding transfer legs and 'Trasf.%' rollover categories.");
        m.insert("v_TITOLI", "View: securities with resolved currency and country.");
        m.insert("v_PREZZI_TITOLI", "View: downloaded security price history joined with SEC.");
        m
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_tables_have_descriptions() {
        assert!(table_description("TRN").is_some());
        assert!(table_description("ACCT").is_some());
        assert!(table_description("v_TRN").is_some());
        assert!(table_description("Report Custom Pool").is_some());
    }

    #[test]
    fn unknown_tables_have_none() {
        assert!(table_description("NOPE").is_none());
        assert!(table_description("").is_none());
    }
}