#!/usr/bin/env bash
# XMoney e2e — clean-install run.
#
# Issue #1's acceptance asks for isolated clean-install tests, and the
# import e2e confirms imports (promoting the fixture-generated source),
# so the suite must never inherit the previous run's state: this script
# removes the four stateful volumes (source/owned/backups/imports),
# brings the stack up from a fresh install, waits for health, rebuilds
# the e2e image (it COPYs tests/e2e/ and tests/fixtures/) and runs the
# Playwright suite. The ./data bind (the real source database) and the
# images themselves are untouched; the Playwright browser cache volume
# survives (re-downloading Chromium on every run is wasteful).
#
# Usage: scripts/e2e.sh   (from the repository root or anywhere)
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO"

# Honour .env (XMONEY_BIND / XMONEY_PORT) so the final health probe hits
# the published address — the stack may be bound to a LAN IP, and probing
# loopback then fails every check (the smoke.sh trap).
if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

echo "== wiping the stateful volumes (clean install) =="
docker compose --profile e2e down --remove-orphans
# `docker volume rm` fails on a missing volume (the very first run) —
# the project name is pinned by compose.yaml (`name: xmoney`).
docker volume rm \
  xmoney_xmoney-source xmoney_xmoney-owned \
  xmoney_xmoney-backups xmoney_xmoney-imports \
  2>/dev/null || true

echo "== bringing the stack up (fresh migrations, real source) =="
docker compose up -d --wait xmoney-backend xmoney-frontend

echo "== building the e2e image =="
docker compose --profile e2e build xmoney-e2e

echo "== running the Playwright suite =="
docker compose --profile e2e run --rm xmoney-e2e

# The import e2e confirms its imports, which promotes the fixture-
# generated source over the real ./data bind — leave the stack serving
# the real source again so the next smoke.sh run (its ETL probes pin
# the real database's 12,988 transactions) sees the documented
# baseline. The owned volume keeps both namespaces; only the promoted
# file goes.
echo "== restoring the real-source baseline =="
docker compose exec -T xmoney-backend rm -f /source/money.sqlite
docker compose restart xmoney-backend
BASE="http://${XMONEY_BIND:-127.0.0.1}:${XMONEY_PORT:-8080}"
for _ in $(seq 1 45); do
  if curl -fsS "${BASE}/api/v1/health" >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -fsS "${BASE}/api/v1/health" >/dev/null && echo "  ok   backend healthy on the real source"