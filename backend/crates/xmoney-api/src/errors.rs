//! Structured HTTP error responses.
//!
//! `xmoney_core::Error` is foreign to this crate (orphan rule), so it is
//! converted into the local [`ErrorResponse`] which implements
//! `IntoResponse` and carries the HTTP status mapping.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use utoipa::ToSchema;
use xmoney_core::Error;

/// Machine-readable error payload.
#[derive(Serialize, ToSchema)]
pub struct ApiError {
    /// Stable code, e.g. `table_not_found`.
    pub code: String,
    /// Human-readable message (no financial data).
    pub message: String,
}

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
            error: ApiError {
                code: e.code().to_string(),
                message: e.to_string(),
            },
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
            error: ApiError {
                code: code.to_string(),
                message: message.into(),
            },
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