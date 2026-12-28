//! Re-export shim: the application state lives in `xmoney-application`
//! (issue #2 — the Tauri host shares it). The `crate::state` paths of
//! the handlers, the router and the tests keep resolving here.

pub use xmoney_application::state::{AppState, SourceSlot};