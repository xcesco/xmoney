# syntax=docker/dockerfile:1
# XMoney e2e tests — Playwright + Chromium against the running frontend
# container. Run with:
#   docker compose --profile e2e run --rm xmoney-e2e

FROM node:22-bookworm-slim
WORKDIR /e2e

COPY tests/e2e/package.json tests/e2e/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tests/e2e/ ./
# Issue #1: the import e2e uploads the two generated fixtures (plain +
# password-protected) — they live outside tests/e2e/, so COPY them in.
COPY tests/fixtures/money_test.mny tests/fixtures/money_test_pw.mny /fixtures/
RUN npx playwright install --with-deps chromium

ENV BASE_URL=http://xmoney-frontend:8080

CMD ["npx", "playwright", "test"]