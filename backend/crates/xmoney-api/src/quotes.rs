//! Re-export shim: the quote refresh service (EPIC #3 / issue #7 —
//! ADR-031) lives in `xmoney-application` (the Tauri host shares it).

pub use xmoney_application::quotes::*;