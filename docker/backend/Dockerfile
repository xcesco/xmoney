# syntax=docker/dockerfile:1
# XMoney backend — multi-stage Rust build (axum + rusqlite bundled).

FROM rust:1-bookworm AS build
WORKDIR /src

# Dependency-caching layer: manifests + stub sources first, so the (slow)
# dependency tree — rusqlite's bundled SQLite in particular — is compiled
# once and reused across source-only changes.
COPY backend/Cargo.toml backend/Cargo.lock ./
RUN mkdir -p crates/xmoney-core/src \
             crates/xmoney-persistence/src \
             crates/xmoney-api/src
COPY backend/crates/xmoney-core/Cargo.toml crates/xmoney-core/
COPY backend/crates/xmoney-persistence/Cargo.toml crates/xmoney-persistence/
COPY backend/crates/xmoney-api/Cargo.toml crates/xmoney-api/
RUN touch crates/xmoney-core/src/lib.rs \
          crates/xmoney-persistence/src/lib.rs \
          crates/xmoney-api/src/lib.rs \
          crates/xmoney-api/src/main.rs \
    && cargo build --release 2>/dev/null || true

# Real sources.
COPY backend/crates ./crates
RUN touch crates/xmoney-core/src/lib.rs \
          crates/xmoney-persistence/src/lib.rs \
          crates/xmoney-api/src/lib.rs \
          crates/xmoney-api/src/main.rs \
    && cargo build --release -p xmoney-api

FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --create-home xmoney

# Pre-created, user-owned mount points: /owned holds the XMoney-owned
# database (Task 003), /backups its timestamped snapshots (Task 014).
# A fresh named volume inherits this ownership, so the runtime user can
# write both without any host setup.
RUN mkdir -p /owned /backups && chown 10001:10001 /owned /backups

COPY --from=build /src/target/release/xmoney-api /usr/local/bin/xmoney-api

USER xmoney
WORKDIR /home/xmoney

ENV XMONEY_DB_PATH=/data/money.sqlite \
    XMONEY_OWN_DB_PATH=/owned/xmoney.sqlite \
    XMONEY_BACKUP_DIR=/backups \
    XMONEY_BACKUP_KEEP=10 \
    XMONEY_PORT=8080 \
    RUST_LOG=info

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${XMONEY_PORT}/api/v1/health" || exit 1

ENTRYPOINT ["xmoney-api"]