//! The Axum half of session authentication (Task 013 — ADR-024).
//!
//! The config, the stateless token logic and its tests live in
//! `xmoney-application` (issue #2: the Tauri host reuses them without
//! the HTTP gate). This module keeps the middleware that guards the
//! REST surface and the 401 envelope.

use axum::extract::{Request, State};
use axum::http::header::AUTHORIZATION;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use axum::middleware::Next;

use crate::errors::{ApiError, ErrorResponse};
use crate::state::AppState;

pub use xmoney_application::auth::{
    constant_time_eq, now_epoch, AuthConfig, SESSION_TTL_SECONDS,
};

/// The 401 envelope of the gate (no financial data).
fn unauthorized() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(ErrorResponse {
            error: ApiError {
                code: "unauthenticated".to_string(),
                message: "a valid session token is required".to_string(),
            },
        }),
    )
        .into_response()
}

/// Axum middleware guarding `/api/v1` when a password is configured.
///
/// `/health` (container healthchecks) and the `/auth/*` endpoints
/// (login + status) stay open; every other route requires
/// `Authorization: Bearer <token>` with a live signature.
///
/// The middleware layers **inside** the `/api/v1` nest, so `nest`
/// has already stripped the prefix: the paths seen here are
/// `/health` and `/auth/…`, not the full URIs.
pub async fn require_auth(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let path = req.uri().path();
    if path == "/health" || path.starts_with("/auth/") {
        return next.run(req).await;
    }
    let authorized = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .is_some_and(|token| {
            state
                .auth
                .as_ref()
                .is_some_and(|config| config.verify(token, now_epoch()))
        });
    if authorized {
        next.run(req).await
    } else {
        unauthorized()
    }
}