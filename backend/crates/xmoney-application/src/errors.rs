//! Structured error payloads (transport-neutral — issue #2).
//!
//! `xmoney_core::Error` is foreign to this crate (orphan rule), so it
//! is mapped onto [`ApiError`] (the stable `code` + `message` pair
//! every adapter serves). The HTTP status mapping and the response
//! envelope live in `xmoney-api`; the Tauri host rejects invokes with
//! the same [`ApiError`], so both editions keep identical codes.

use serde::Serialize;
use utoipa::ToSchema;
use xmoney_core::Error;

/// Machine-readable error payload.
///
/// `Debug`/`PartialEq` are test-facing only (the desktop workspace's
/// unit tests compare codes); nothing in either adapter reads them.
#[derive(Debug, PartialEq, Serialize, ToSchema)]
pub struct ApiError {
    /// Stable code, e.g. `table_not_found`.
    pub code: String,
    /// Human-readable message (no financial data).
    pub message: String,
}

impl ApiError {
    /// Maps a core error onto the stable code/message pair.
    pub fn from_core(e: Error) -> Self {
        Self {
            code: e.code().to_string(),
            message: e.to_string(),
        }
    }

    /// Builds an auth error (Task 013) with the given code.
    pub fn auth(code: &'static str, message: impl Into<String>) -> Self {
        Self::custom(code, message)
    }

    /// Builds an error with an arbitrary code (issue #1's import
    /// verdicts: `upload_too_large`, `import_timeout`, …).
    pub fn custom(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
}