//! Dev-only probe for issue #36 / ADR-033: what does `jetdb` 0.4.0
//! actually read from a `.mny`? Opens the file (optional password as
//! argv[2]), prints the catalog entry count, the user table names,
//! the first user table's column types and a row-sample size. Run it
//! (the repo has no local cargo):
//!
//! ```sh
//! docker run --rm -v xmone-cargo-cache:/usr/local/cargo \
//!   -v "$PWD:/src" -w /src/tools/jetprobe rust:1-bookworm \
//!   ./target/debug/jetprobe <file.mny> [password]
//! ```
//!
//! Verdicts it produced (2026-12-29): the Jet-4 fixtures read
//! perfectly; `papa.mny` (MSISAM) opens only after string-patching
//! the engine signature and its catalog read still fails — see
//! ADR-033.

use jetdb::PageReader;

fn main() {
    let path = std::env::args().nth(1).expect("usage: jetprobe <file.mny> [password]");
    let pw = std::env::args().nth(2);
    let mut reader = match &pw {
        Some(p) => PageReader::open_with_password(&path, Some(p)),
        None => PageReader::open(&path),
    };
    match reader {
        Ok(mut r) => {
            let catalog = jetdb::read_catalog(&mut r).expect("catalog");
            println!("catalog entries: {}", catalog.len());
            let names = jetdb::table_names(&mut r).expect("table_names");
            println!("user tables: {}", names.len());
            for n in names.iter().take(8) {
                println!("  {n}");
            }
            // Try reading one table's definition + rows.
            if let Some(entry) = catalog.iter().find(|e| names.contains(&e.name)) {
                let def = jetdb::read_table_def(&mut r, &entry.name, entry.table_page);
                match def {
                    Ok(d) => {
                        println!("table {} columns: {}", entry.name, d.columns.len());
                        for c in d.columns.iter().take(5) {
                            println!("  col {:?} {:?}", c.name, c.col_type);
                        }
                        let calc = jetdb::calculated_column_types_in(&catalog, &d);
                        let mut rows = jetdb::TableRows::new(&d, &calc);
                        let mut n = 0u64;
                        while let Some(row) = rows.next_row(&mut r).expect("next_row") {
                            if n == 0 {
                                println!("  first row values: {:?}", row.values.iter().take(5).collect::<Vec<_>>());
                            }
                            n += 1;
                        }
                        println!("table {} rows: {} (skipped {})", entry.name, n, rows.skipped_rows());
                    }
                    Err(e) => println!("read_table_def({}) failed: {e:?}", entry.name),
                }
            }
        }
        Err(e) => println!("OPEN FAILED: {e:?}"),
    }
}