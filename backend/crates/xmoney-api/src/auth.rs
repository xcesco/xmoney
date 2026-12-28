//! Session authentication (Task 013 — ADR-024).
//!
//! A single-user password gate for the LAN-exposed stack: when
//! `XMONEY_AUTH_PASSWORD` is set (non-empty) the whole `/api/v1`
//! surface — except `/health` and `/auth/*` — requires a session
//! token.
//!
//! The token is **stateless**: `<expires_at>.<hex HMAC-SHA256>` where
//! the payload is the expiry epoch-seconds and the key is the
//! password itself. The backend keeps no session table, a restart
//! never invalidates an open browser tab, and "log out" is simply
//! discarding the token client-side (server-side revocation is
//! deferred — see ADR-024).

use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Request, State};
use axum::http::header::AUTHORIZATION;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use axum::middleware::Next;

use crate::errors::{ApiError, ErrorResponse};
use crate::state::AppState;

/// Session lifetime: 7 days (the e2e/smoke flows re-login freely).
pub const SESSION_TTL_SECONDS: i64 = 7 * 24 * 60 * 60;

/// The configured password gate. Presence in [`AppState::auth`]
/// enables it; absence means the stack stays open (loopback-only
/// deployments).
#[derive(Clone)]
pub struct AuthConfig {
    /// The single-user password (compared and used as the HMAC key).
    pub password: String,
}

/// Current Unix time in epoch seconds (0 on a clock before 1970).
pub fn now_epoch() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

impl AuthConfig {
    /// Builds the config from the environment: `Some` when
    /// `XMONEY_AUTH_PASSWORD` is set and non-blank, `None` otherwise.
    pub fn from_env() -> Option<Self> {
        std::env::var("XMONEY_AUTH_PASSWORD")
            .ok()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .map(|password| Self { password })
    }

    fn sign(&self, payload: &str) -> String {
        use hmac::{Hmac, Mac};
        use sha2::Sha256;
        let mut mac =
            Hmac::<Sha256>::new_from_slice(self.password.as_bytes()).expect("HMAC accepts any key");
        mac.update(payload.as_bytes());
        hex::encode(mac.finalize().into_bytes())
    }

    /// Issues a `<expires_at>.<signature>` token valid for
    /// [`SESSION_TTL_SECONDS`]; returns `(token, expires_at)`.
    pub fn issue(&self) -> (String, i64) {
        let expires = now_epoch() + SESSION_TTL_SECONDS;
        let payload = expires.to_string();
        (format!("{payload}.{}", self.sign(&payload)), expires)
    }

    /// Verifies a token issued by [`issue`]: the expiry must still be
    /// ahead of `now` and the signature must match. String comparison
    /// is constant-time (the signature is secret-derived).
    pub fn verify(&self, token: &str, now: i64) -> bool {
        let Some((payload, signature)) = token.split_once('.') else {
            return false;
        };
        let Ok(expires) = payload.parse::<i64>() else {
            return false;
        };
        if expires < now {
            return false;
        }
        constant_time_eq(signature, &self.sign(payload))
    }
}

/// Length-independent constant-time string equality.
pub(crate) fn constant_time_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b) {
        diff |= x ^ y;
    }
    diff == 0
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_roundtrips_and_detects_tampering() {
        let config = AuthConfig {
            password: "s3cret".to_string(),
        };
        let (token, expires) = config.issue();
        let (payload, signature) = token.split_once('.').expect("token has a payload");
        assert_eq!(payload, expires.to_string());
        assert_eq!(signature.len(), 64); // SHA-256 hex digest.
        assert!(expires > now_epoch());
        assert!(config.verify(&token, now_epoch()));
        // A different password cannot forge the signature.
        let other = AuthConfig {
            password: "other".to_string(),
        };
        assert!(!other.verify(&token, now_epoch()));
        // A tampered payload fails the signature.
        let tampered = format!("{}.deadbeef", token.split_once('.').unwrap().1);
        assert!(!config.verify(&tampered, now_epoch()));
        // Garbage tokens fail the parse.
        assert!(!config.verify("", now_epoch()));
        assert!(!config.verify("no-dot", now_epoch()));
    }

    #[test]
    fn expired_tokens_are_rejected() {
        let config = AuthConfig {
            password: "s3cret".to_string(),
        };
        let (token, expires) = config.issue();
        // The expiry instant itself is still valid; one second past
        // it is not.
        assert!(config.verify(&token, expires));
        assert!(!config.verify(&token, expires + 1));
    }

    #[test]
    fn constant_time_eq_matches_only_equal_strings() {
        assert!(constant_time_eq("abc", "abc"));
        assert!(!constant_time_eq("abc", "abd"));
        assert!(!constant_time_eq("abc", "abcd"));
    }
}