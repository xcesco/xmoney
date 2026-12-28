//! Safe handling of SQL identifiers (table and column names).
//!
//! Clients never send raw SQL: only table/column *names*, which are
//! validated here and then quoted. This is the first line of defence
//! against SQL injection through identifiers.

/// Maximum identifier length accepted from clients.
pub const MAX_IDENTIFIER_LEN: usize = 128;

/// Returns `true` when `name` is a plausible SQLite identifier.
///
/// Allowed characters: ASCII letters, digits, `_`, `-`, single spaces and
/// double quotes (Microsoft Money custom pools are named e.g.
/// `Report Custom Pool`; a fixture table is named `Odd"Name` and quoting
/// doubles inner quotes, so quotes are safe to accept).
/// The name must not be empty and must not exceed [`MAX_IDENTIFIER_LEN`].
pub fn is_valid_identifier(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_IDENTIFIER_LEN
        && name.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || c == '_'
                || c == '-'
                || c == ' '
                || c == '"'
        })
        && !name.trim().is_empty()
        && !name.contains("  ")
}

/// Quotes an identifier for safe interpolation into SQL.
///
/// Double quotes inside the identifier are doubled (SQLite escaping rule),
/// so a name like `Odd"Name` cannot break out of the quoting.
pub fn quote_identifier(name: &str) -> String {
    let mut out = String::with_capacity(name.len() + 2);
    out.push('"');
    for c in name.chars() {
        if c == '"' {
            out.push('"');
        }
        out.push(c);
    }
    out.push('"');
    out
}

/// Candidate target table names implied by a Money `h…` handle column.
///
/// Money names handle columns `h<Table>` (e.g. `hacct` → table `ACCT`).
/// For camel-case handles such as `htrnFrom` or `hcatParent`, both the
/// full upper-cased remainder (`TRNFROM`) and the prefix before the first
/// internal upper-case letter (`TRN`) are proposed. Pure function so it
/// can be unit-tested without a database.
pub fn handle_candidates(column: &str) -> Vec<String> {
    let Some(rest) = column.strip_prefix('h') else {
        return Vec::new();
    };
    if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Vec::new();
    }
    let upper = rest.to_ascii_uppercase();
    let mut candidates = vec![upper.clone()];
    // Prefix before the first internal upper-case letter, e.g.
    // "trnFrom" -> "TRN", "catParent" -> "CAT".
    if let Some(pos) = rest.char_indices().skip(1).find(|(_, c)| c.is_ascii_uppercase()) {
        let prefix: String = rest[..pos.0].to_ascii_uppercase().chars().collect();
        if !prefix.is_empty() && !candidates.contains(&prefix) {
            candidates.push(prefix);
        }
    }
    candidates
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_identifiers() {
        assert!(is_valid_identifier("TRN"));
        assert!(is_valid_identifier("Report Custom Pool"));
        assert!(is_valid_identifier("v_TRN"));
        assert!(is_valid_identifier("odd-name"));
        assert!(is_valid_identifier("Odd\"Name"));
        assert!(is_valid_identifier(&"a".repeat(MAX_IDENTIFIER_LEN)));
    }

    #[test]
    fn invalid_identifiers() {
        assert!(!is_valid_identifier(""));
        assert!(!is_valid_identifier("   "));
        assert!(!is_valid_identifier(&"a".repeat(MAX_IDENTIFIER_LEN + 1)));
        assert!(!is_valid_identifier("TRN; DROP TABLE ACCT;--"));
        assert!(!is_valid_identifier("a  b"));
        assert!(!is_valid_identifier("tbl\nname"));
        assert!(!is_valid_identifier("ünïcode")); // non-ASCII rejected
    }

    #[test]
    fn quoting_escapes_inner_quotes() {
        assert_eq!(quote_identifier("TRN"), "\"TRN\"");
        assert_eq!(quote_identifier("Odd\"Name"), "\"Odd\"\"Name\"");
    }

    #[test]
    fn handle_candidates_for_simple_handles() {
        assert_eq!(handle_candidates("hacct"), vec!["ACCT"]);
        assert_eq!(handle_candidates("htrn"), vec!["TRN"]);
        assert_eq!(handle_candidates("hcat"), vec!["CAT"]);
    }

    #[test]
    fn handle_candidates_for_camel_case_handles() {
        assert_eq!(handle_candidates("htrnFrom"), vec!["TRNFROM", "TRN"]);
        assert_eq!(handle_candidates("hcatParent"), vec!["CATPARENT", "CAT"]);
        assert_eq!(handle_candidates("hcrncUser"), vec!["CRNCUSER", "CRNC"]);
    }

    #[test]
    fn handle_candidates_rejects_non_handles() {
        assert!(handle_candidates("szFull").is_empty());
        assert!(handle_candidates("h").is_empty());
        assert!(handle_candidates("amt").is_empty());
    }
}