//! Structured HTTP error responses.
//!
//! The transport-neutral payload ([`ApiError`], the stable
//! code/message pair) lives in `xmoney-application` — the Tauri host
//! rejects invokes with the same shape. This module adds the HTTP
//! concerns: the envelope and the status mapping.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use utoipa::ToSchema;
use xmoney_core::Error;

pub use xmoney_application::errors::ApiError;

/// Envelope of every error response.
#[derive(Serialize, ToSchema)]
pub struct ErrorResponse {
    /// The error details.
    pub error: ApiError,
}

impl ErrorResponse {
    /// Maps a core error onto the structured envelope.
    pub fn from_core(e: Error) -> Self {
        Self {
            error: ApiError::from_core(e),
        }
    }

    /// Maps a transport-neutral application error (issue #7's
    /// quote service answers [`ApiError`] directly) onto the
    /// envelope — the same code/message pair both editions serve.
    pub fn from_api(e: ApiError) -> Self {
        Self { error: e }
    }

    /// Builds an auth error (Task 013) with the given code.
    pub fn auth(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            error: ApiError::auth(code, message),
        }
    }

    /// Builds an error with an arbitrary code (issue #1's import
    /// verdicts: `upload_too_large`, `import_timeout`, …).
    pub fn custom(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            error: ApiError::custom(code, message),
        }
    }

    /// Maps the error code onto an HTTP status.
    fn status(&self) -> StatusCode {
        match self.error.code.as_str() {
            "database_not_found" => StatusCode::SERVICE_UNAVAILABLE,
            "table_not_found" => StatusCode::NOT_FOUND,
            "not_found" => StatusCode::NOT_FOUND,
            "in_use" => StatusCode::CONFLICT,
            "invalid_parameter" => StatusCode::BAD_REQUEST,
            "unauthenticated" => StatusCode::UNAUTHORIZED,
            "auth_disabled" => StatusCode::CONFLICT,
            // Issue #1: a source-bound view/operation without a Money
            // source — resolvable by importing a `.mny` file.
            "source_missing" => StatusCode::CONFLICT,
            // Issue #1: the `.mny` probe/import verdicts the client can
            // act on (retry with another password, pick another file).
            "wrong_password" | "corrupt_file" | "unsupported_format" => {
                StatusCode::UNPROCESSABLE_ENTITY
            }
            // Issue #1: the import service's own verdicts — an upload
            // beyond the byte budget (413) and an exceeded time budget
            // (504; the job's staging stays retryable).
            "upload_too_large" => StatusCode::PAYLOAD_TOO_LARGE,
            "import_timeout" => StatusCode::GATEWAY_TIMEOUT,
            // Issue #7 / ADR-031: the provider verdicts — an unknown
            // instrument (404), the provider's rate limit (429), a
            // timeout (504), an unusable answer (502) and a capability
            // the provider does not implement (422).
            "market_data_not_found" => StatusCode::NOT_FOUND,
            "market_data_rate_limited" => StatusCode::TOO_MANY_REQUESTS,
            "market_data_timeout" => StatusCode::GATEWAY_TIMEOUT,
            "market_data_unavailable" | "market_data_bad_response" => StatusCode::BAD_GATEWAY,
            "market_data_unsupported" => StatusCode::UNPROCESSABLE_ENTITY,
            // `helper_failed` (and anything unmapped) stays 500: an
            // infrastructure failure, not a client error.
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }
}

impl IntoResponse for ErrorResponse {
    fn into_response(self) -> Response {
        (self.status(), Json(self)).into_response()
    }
}