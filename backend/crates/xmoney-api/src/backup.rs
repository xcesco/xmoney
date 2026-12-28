//! Re-export shim: backup & restore orchestration (Task 014 —
//! ADR-025) lives in `xmoney-application` (issue #2 — the Tauri host
//! shares it).

pub use xmoney_application::backup::*;