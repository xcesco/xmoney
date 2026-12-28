//! Re-export shim: the Money import service (issue #1 — ADR-028)
//! lives in `xmoney-application` (issue #2 — the Tauri host shares
//! it). The `crate::import` paths of the handlers, the OpenAPI schema
//! list and the tests keep resolving here.

pub use xmoney_application::import::*;