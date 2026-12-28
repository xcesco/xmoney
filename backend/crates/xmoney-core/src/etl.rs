//! ETL report models (Task 004).
//!
//! The one-way migration from the immutable source into the
//! XMoney-owned database is orchestrated by `xmoney-persistence` (the
//! only crate that sees both adapters); core holds only the *report*
//! shapes so the API can serve them and OpenAPI can describe them.
//!
//! A report carries **counts and aggregates only** — never names or
//! per-transaction data — so it is safe for logs as well as responses.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// The width of one import-lineage namespace (issue #1): the ETL run
/// of lineage `k` writes owned `source_id = source_handle + k *
/// LINEAGE_STEP`, so a second file whose handles overlap the first's
/// (or the legacy source's) lands in its own range instead of
/// silently replacing rows. Offset `0` is reserved for the
/// legacy/first source (the `data/money.sqlite` bind and the
/// generated-source volume), which is never recorded in
/// `import_lineage`. One million comfortably exceeds any Money-era
/// handle (the reference file peaks around 13k).
pub const LINEAGE_STEP: i64 = 1_000_000;

/// Rows upserted into one owned table by an ETL run.
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct EtlTableMigration {
    /// Owned table name (e.g. `transactions`).
    pub table: String,
    /// Source rows processed (inserted or updated) into the table.
    pub rows: i64,
}

/// One reconciliation check: a source aggregate compared with the same
/// aggregate recomputed from the owned database.
///
/// `ok` is true when `|source - owned|` is within the ETL tolerance
/// (half a cent of currency units — the views round to 2 decimals, the
/// owned side stores exact 1/10000 minor units).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct EtlCheck {
    /// Stable check name: `rows/<table>`, `balance/<source account id>`
    /// or `annual/<year>/<metric>`.
    pub name: String,
    /// Value computed from the source (Money view or table count).
    pub source: f64,
    /// Value computed from the owned database.
    pub owned: f64,
    /// Whether the two agree within tolerance.
    pub ok: bool,
}

/// The result of one ETL run (Task 004).
#[derive(Serialize, Deserialize, ToSchema, Clone, Debug, PartialEq)]
pub struct EtlReport {
    /// UTC timestamp of the run (`YYYY-MM-DDTHH:MM:SS.sssZ`).
    pub ran_at: String,
    /// Rows upserted per owned table, in foreign-key order.
    pub migrated: Vec<EtlTableMigration>,
    /// Reconciliation checks: per-table row counts, per-account balances
    /// vs `v_SALDI_CONTO`, per-year income/expense/net vs
    /// `v_RENDCONTO_ANNUALE`.
    pub checks: Vec<EtlCheck>,
    /// True when every check is within tolerance.
    pub ok: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_serialises_with_stable_field_names() {
        let report = EtlReport {
            ran_at: "2026-12-25T00:00:00.000Z".to_string(),
            migrated: vec![EtlTableMigration {
                table: "transactions".to_string(),
                rows: 7,
            }],
            checks: vec![EtlCheck {
                name: "rows/transactions".to_string(),
                source: 7.0,
                owned: 7.0,
                ok: true,
            }],
            ok: true,
        };
        let json = serde_json::to_value(&report).unwrap();
        assert_eq!(json["ran_at"], "2026-12-25T00:00:00.000Z");
        assert_eq!(json["migrated"][0]["table"], "transactions");
        assert_eq!(json["migrated"][0]["rows"], 7);
        assert_eq!(json["checks"][0]["name"], "rows/transactions");
        assert_eq!(json["checks"][0]["source"], 7.0);
        assert_eq!(json["ok"], true);
        // Round-trips:
        let back: EtlReport = serde_json::from_value(json).unwrap();
        assert_eq!(back, report);
    }
}