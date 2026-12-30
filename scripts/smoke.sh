#!/usr/bin/env bash
# XMoney smoke test: bring the stack up, probe every endpoint through the
# frontend reverse proxy, verify the UI shell, and confirm the source
# database checksum is unchanged.
#
# Usage: scripts/smoke.sh   (from the repository root or anywhere)
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO"

# Honour .env (XMONEY_BIND / XMONEY_PORT) so the probes hit the published
# address — the stack may be bound to a LAN IP instead of loopback.
if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi
PORT="${XMONEY_PORT:-8080}"
BIND="${XMONEY_BIND:-127.0.0.1}"
BASE="http://${BIND}:${PORT}"
DB="${XMONEY_DB_PATH_HOST:-data/money.sqlite}"

pass=0
fail=0
check() { # check <name> <command...>
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then
    echo "  ok   $name"; pass=$((pass+1))
  else
    echo "  FAIL $name"; fail=$((fail+1))
  fi
}

echo "== checksum before =="
sha_before="$(sha256sum "$DB" | cut -d' ' -f1)"
echo "  $sha_before  $DB"

echo "== docker compose up -d --build =="
docker compose up -d --build

echo "== waiting for backend health =="
for _ in $(seq 1 45); do
  if curl -fsS "${BASE}/api/v1/health" >/dev/null 2>&1; then break; fi
  sleep 2
done

# Task 013: when the stack carries a password, log in once and let every
# probe below carry the bearer token — `curl` is overridden as a shell
# function (`command curl` inside it stays the real binary, so the
# token-less probes can still be written). Blank/unset = open stack.
AUTH_TOKEN=""
if [ -n "${XMONEY_AUTH_PASSWORD:-}" ]; then
  AUTH_TOKEN="$(curl -fsS -X POST -H 'Content-Type: application/json' \
    -d "{\"password\":\"${XMONEY_AUTH_PASSWORD}\"}" \
    "${BASE}/api/v1/auth/login" \
    | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
fi
if [ -n "$AUTH_TOKEN" ]; then
  curl() { command curl -H "Authorization: Bearer ${AUTH_TOKEN}" "$@"; }
fi

echo "== endpoint probes (through the frontend proxy) =="
check "GET /api/v1/health"                curl -fsS "${BASE}/api/v1/health"
check "GET /api/v1/database/info"         curl -fsS "${BASE}/api/v1/database/info"
check "GET /api/v1/database/schema"       curl -fsS "${BASE}/api/v1/database/schema"
check "GET /api/v1/database/tables"       curl -fsS "${BASE}/api/v1/database/tables"
check "GET /api/v1/database/tables/TRN/schema" \
  curl -fsS "${BASE}/api/v1/database/tables/TRN/schema"
check "GET /api/v1/database/tables/TRN/records?limit=2" \
  curl -fsS "${BASE}/api/v1/database/tables/TRN/records?limit=2"
check "GET /api/v1/database/relationships" \
  curl -fsS "${BASE}/api/v1/database/relationships"
check "GET /api/v1/domain/accounts" \
  curl -fsS "${BASE}/api/v1/domain/accounts"
check "GET /api/v1/domain/transactions?limit=2" \
  curl -fsS "${BASE}/api/v1/domain/transactions?limit=2"
check "GET /api/v1/domain/transfers?limit=2" \
  curl -fsS "${BASE}/api/v1/domain/transfers?limit=2"
check "GET /api/v1/domain/budgets"        curl -fsS "${BASE}/api/v1/domain/budgets"
check "GET /api/v1/owned/info"            curl -fsS "${BASE}/api/v1/owned/info"
check "POST /api/v1/owned/etl"            curl -fsS -X POST "${BASE}/api/v1/owned/etl"
check "GET /api/v1/owned/transactions?limit=2" \
  curl -fsS "${BASE}/api/v1/owned/transactions?limit=2"
check "GET /api/v1/owned/categories"      curl -fsS "${BASE}/api/v1/owned/categories"
check "GET /api/v1/owned/payees"          curl -fsS "${BASE}/api/v1/owned/payees"
check "GET /api/v1/owned/reports/annual"  curl -fsS "${BASE}/api/v1/owned/reports/annual"
check "GET /api/v1/owned/recurrences"     curl -fsS "${BASE}/api/v1/owned/recurrences"
check "GET /api/v1/owned/occurrences"     curl -fsS "${BASE}/api/v1/owned/occurrences"
check "GET /api/v1/owned/budgets"         curl -fsS "${BASE}/api/v1/owned/budgets"
check "GET /api/v1/owned/securities"      curl -fsS "${BASE}/api/v1/owned/securities"
check "GET /api/v1/owned/positions"       curl -fsS "${BASE}/api/v1/owned/positions"
check "GET /api/v1/owned/portfolio?as_of=$(date +%F)" \
  curl -fsS "${BASE}/api/v1/owned/portfolio?as_of=$(date +%F)"
check "GET /api/v1/owned/price-observations" \
  curl -fsS "${BASE}/api/v1/owned/price-observations"
check "GET /api/v1/owned/investment-transactions" \
  curl -fsS "${BASE}/api/v1/owned/investment-transactions"
check "GET /api/v1/openapi.json"          curl -fsS "${BASE}/api/v1/openapi.json"
check "GET /swagger-ui/"                  curl -fsS "${BASE}/swagger-ui/"
check "GET / (Angular shell)"             curl -fsS "${BASE}/"
check "GET /api/v1/health (direct, backend container only)" \
  docker compose exec -T xmoney-backend curl -fsS http://127.0.0.1:8080/api/v1/health

echo "== integrity of served data =="
health_json="$(curl -fsS "${BASE}/api/v1/health")"
check "health status == ok" sh -c "echo '$health_json' | grep -q '\"status\":\"ok\"'"
info_json="$(curl -fsS "${BASE}/api/v1/database/info")"
check "info integrity == ok" sh -c "echo '$info_json' | grep -q '\"integrity\":\"ok\"'"
check "info read_only == true" sh -c "echo '$info_json' | grep -q '\"read_only\":true'"
accounts_json="$(curl -fsS "${BASE}/api/v1/domain/accounts")"
check "domain accounts carry computed balances" \
  sh -c "echo '$accounts_json' | grep -q '\"balance\":'"
owned_json="$(curl -fsS "${BASE}/api/v1/owned/info")"
check "owned database migrated to schema version 16 (one-off overrides)" \
  sh -c "echo '$owned_json' | grep -q '\"schema_version\":16'"
check "owned database records the 0002_accounts_write migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0002_accounts_write\"'"
check "owned database records the 0003_transaction_status migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0003_transaction_status\"'"
check "owned database records the 0004_account_icons migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0004_account_icons\"'"
check "owned database records the 0005_categories_payees migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0005_categories_payees\"'"
check "owned database records the 0006_recurrences migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0006_recurrences\"'"
check "owned database records the 0007_budgets_write migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0007_budgets_write\"'"
check "owned database records the 0008_investments migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0008_investments\"'"
check "owned database records the 0009_currencies_write migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0009_currencies_write\"'"
check "owned database records the 0010_import_lineage migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0010_import_lineage\"'"
check "owned database records the 0011_market_data migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0011_market_data\"'"
check "owned database records the 0012_securities_write migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0012_securities_write\"'"
check "owned database records the 0013_category_groups migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0013_category_groups\"'"
check "owned database records the 0014_classifications migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0014_classifications\"'"
check "owned database records the 0015_account_details migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0015_account_details\"'"
check "owned database records the 0016_one_off_overrides migration" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"0016_one_off_overrides\"'"
# Market data (issue #7): the listings and the freshness report answer
# without a provider round-trip — the offline reading the dashboard
# relies on (`configured` reflects the wired provider).
check "owned listings list answers (issue #7)" \
  curl -fsS "${BASE}/api/v1/owned/listings"
check "owned quotes status answers (issue #7)" \
  curl -fsS "${BASE}/api/v1/owned/quotes/status"
check "owned currencies list answers (issue #1)" \
  curl -fsS "${BASE}/api/v1/owned/currencies"
# Classifications (issue #30): the two read endpoints answer without
# a source round-trip (the real source carries zero dimension rows —
# an empty list is the honest answer).
check "owned classifications list answers (issue #30)" \
  curl -fsS "${BASE}/api/v1/owned/classifications"
check "owned classification items list answers (issue #30)" \
  curl -fsS "${BASE}/api/v1/owned/classification-items"
# Currency duplicates (issue #37): the manual vocabulary rejects a
# second currency with the same name (case-insensitive) — 409 in_use.
# The name is PID-unique so repeated smoke runs never collide.
smoke_currency_name="Smoke Valuta $$"
check "owned currency creates (issue #37)" \
  curl -fsS -X POST -H 'Content-Type: application/json' \
    -d "{\"name\":\"${smoke_currency_name}\"}" \
    "${BASE}/api/v1/owned/currencies"
smoke_currency_code="$(curl -s -o /dev/null -w '%{http_code}' \
  -X POST -H 'Content-Type: application/json' \
  -d "{\"name\":\"${smoke_currency_name^^}\"}" \
  "${BASE}/api/v1/owned/currencies")"
check "owned currency duplicate is rejected 409 (issue #37)" \
  test "$smoke_currency_code" = "409"
check "owned database exposes the domain tables" \
  sh -c "echo '$owned_json' | grep -q '\"name\":\"transactions\"'"
# Accounts write path (Task 006): the read model serves computed
# balances (never a stored column) and the kind/institution fields.
owned_accounts_json="$(curl -fsS "${BASE}/api/v1/owned/accounts")"
check "owned accounts carry computed balances" \
  sh -c "echo '$owned_accounts_json' | grep -q '\"balance\":'"
check "owned accounts carry the kind classification" \
  sh -c "echo '$owned_accounts_json' | grep -q '\"account_kind\":\"'"
# Transaction register (Task 007): the register pages with a total and
# carries the XMoney clearing status; the dropdowns serve owned handles.
transactions_json="$(curl -fsS "${BASE}/api/v1/owned/transactions?limit=2")"
check "owned register pages with a total" \
  sh -c "echo '$transactions_json' | grep -q '\"total\":'"
check "owned register carries the clearing status" \
  sh -c "echo '$transactions_json' | grep -q '\"status\":\"'"
# Categories & payees (Task 008): the owned endpoints serve the
# migrated hierarchy with provenance and transaction counts, the
# payees with the hidden flag, and the SIC mappings with resolved
# category names.
categories_json="$(curl -fsS "${BASE}/api/v1/owned/categories")"
check "owned categories carry provenance handles" \
  env DATA="$categories_json" sh -c 'printf "%s" "$DATA" | grep -q "\"source_id\":"'
check "owned categories carry transaction counts" \
  env DATA="$categories_json" sh -c 'printf "%s" "$DATA" | grep -q "\"transaction_count\":"'
# Issue #29: the register accepts a category subtree filter — the
# subtree=true param over a real category id still pages with a total
# (a value regex: the count drifts with every accumulated volume).
smoke_cat_id="$(printf '%s' "$categories_json" | grep -o '"id":[0-9]*' | head -1 | cut -d: -f2)"
subtree_json="$(curl -fsS "${BASE}/api/v1/owned/transactions?category=${smoke_cat_id}&subtree=true")"
check "the register accepts a category subtree filter" \
  env DATA="$subtree_json" sh -c 'printf "%s" "$DATA" | grep -q "\"total\":[0-9]"'
payees_json="$(curl -fsS "${BASE}/api/v1/owned/payees")"
check "owned payees carry the hidden flag" \
  env DATA="$payees_json" sh -c 'printf "%s" "$DATA" | grep -q "\"hidden\":"'
sic_json="$(curl -fsS "${BASE}/api/v1/owned/sic-mappings")"
check "owned SIC mappings resolve category names" \
  env DATA="$sic_json" sh -c 'printf "%s" "$DATA" | grep -q "\"category_name\":\""'
# Reports (Task 009): the annual aggregates carry the year and the
# figures (the ETL reconcile below re-verifies them against the source
# view, year by year).
annual_json="$(curl -fsS "${BASE}/api/v1/owned/reports/annual")"
check "annual reports carry year and figures" \
  env DATA="$annual_json" sh -c 'printf "%s" "$DATA" | grep -q "\"year\":20[0-9][0-9]"'
check "annual reports carry the net figure" \
  env DATA="$annual_json" sh -c 'printf "%s" "$DATA" | grep -q "\"net\":-\?"'
# Reports (issue #19): the flow report folds the ledger server-side
# (the grouping axis is echoed, the operation counter and the
# completeness flag travel with it); the position report replays the
# balances at the requested date (as_of is required — an empty one
# 400s).
activity_json="$(curl -fsS "${BASE}/api/v1/owned/reports/activity")"
check "report activity echoes the grouping axis" \
  env DATA="$activity_json" sh -c 'printf "%s" "$DATA" | grep -q "\"group_by\":\"month\""'
check "report activity carries the operation counter" \
  env DATA="$activity_json" sh -c 'printf "%s" "$DATA" | grep -q "\"operations\":[0-9]"'
check "report activity flags completeness" \
  env DATA="$activity_json" sh -c 'printf "%s" "$DATA" | grep -q "\"complete\":true"'
balances_json="$(curl -fsS "${BASE}/api/v1/owned/reports/balances?as_of=2026-01-15")"
check "report balances replay at the as-of date" \
  env DATA="$balances_json" sh -c 'printf "%s" "$DATA" | grep -q "\"as_of\":\"2026-01-15\""'
# Reports (issue #20): the net-worth snapshot values each account's
# cash and securities at a date (as_of required — an empty one 400s);
# the month-end history echoes the window and carries one period per
# month of the grid.
networth_json="$(curl -fsS "${BASE}/api/v1/owned/reports/net-worth?as_of=2026-06-30")"
check "report net-worth values at the as-of date" \
  env DATA="$networth_json" sh -c 'printf "%s" "$DATA" | grep -q "\"as_of\":\"2026-06-30\""'
check "report net-worth carries the headline figure" \
  env DATA="$networth_json" sh -c 'printf "%s" "$DATA" | grep -q "\"net_worth\":-\?"'
nwhistory_json="$(curl -fsS "${BASE}/api/v1/owned/reports/net-worth/history?from=2026-01-01&to=2026-06-30")"
check "report net-worth history echoes the window" \
  env DATA="$nwhistory_json" sh -c 'printf "%s" "$DATA" | grep -q "\"to\":\"2026-06-30\""'
check "report net-worth history carries one period per month" \
  env DATA="$nwhistory_json" sh -c 'printf "%s" "$DATA" | grep -q "\"period\":\"20[0-9][0-9]-[0-9][0-9]\""'
# Reports (issue #21): the account-balances report groups the snapshot
# per family (as_of required); the account history replays one series
# per account over the month-end grid; the details table reads the
# owned accounts, which carry the issue #21 fields (missing stays
# null — the probe matches the key, not a value).
acctbal_json="$(curl -fsS "${BASE}/api/v1/owned/reports/account-balances?as_of=2026-06-30")"
check "report account-balances echoes the as-of date" \
  env DATA="$acctbal_json" sh -c 'printf "%s" "$DATA" | grep -q "\"as_of\":\"2026-06-30\""'
check "report account-balances groups the accounts" \
  env DATA="$acctbal_json" sh -c 'printf "%s" "$DATA" | grep -q "\"group\":\""'
check "report account-balances carries the headline figure" \
  env DATA="$acctbal_json" sh -c 'printf "%s" "$DATA" | grep -q "\"net_worth\":-\?"'
acchist_json="$(curl -fsS "${BASE}/api/v1/owned/reports/account-history?from=2026-01-01&to=2026-06-30")"
check "report account-history echoes the window" \
  env DATA="$acchist_json" sh -c 'printf "%s" "$DATA" | grep -q "\"to\":\"2026-06-30\""'
check "report account-history carries one balance per period" \
  env DATA="$acchist_json" sh -c 'printf "%s" "$DATA" | grep -q "\"period\":\"20[0-9][0-9]-[0-9][0-9]\""'
check "owned accounts carry the issue #21 detail fields" \
  env DATA="$owned_accounts_json" sh -c 'printf "%s" "$DATA" | grep -q "\"customer_ref\":"'
# Schedule (Task 010): the recurrence rules carry provenance and the
# occurrence grid resolves the rule's fields; the projection opens and
# closes around the scheduled flows.
recurrences_json="$(curl -fsS "${BASE}/api/v1/owned/recurrences")"
check "owned recurrences carry frequency and provenance" \
  env DATA="$recurrences_json" sh -c 'printf "%s" "$DATA" | grep -q "\"frequency\":"'
check "owned recurrences carry the source anchor" \
  env DATA="$recurrences_json" sh -c 'printf "%s" "$DATA" | grep -q "\"source_id\":"'
occurrences_json="$(curl -fsS "${BASE}/api/v1/owned/occurrences")"
check "owned occurrences resolve the rule's account" \
  env DATA="$occurrences_json" sh -c 'printf "%s" "$DATA" | grep -q "\"account_name\":"'
# Budgets (Task 011): the seeded budget carries its plan lines with
# provenance and amounts; the variance report resolves the comparison
# window (null figures without a period — the keys stay).
budgets_json="$(curl -fsS "${BASE}/api/v1/owned/budgets")"
check "owned budgets carry plan lines with amounts" \
  env DATA="$budgets_json" sh -c 'printf "%s" "$DATA" | grep -q "\"monthly\":"'
check "owned budgets carry the occasional amount" \
  env DATA="$budgets_json" sh -c 'printf "%s" "$DATA" | grep -q "\"occasional\":"'
budget_id="$(printf '%s' "$budgets_json" | grep -o '"id":[0-9]*' | head -1 | cut -d: -f2)"
variance_json="$(curl -fsS "${BASE}/api/v1/owned/budgets/${budget_id}/variance")"
check "budget variance carries the comparison figures" \
  env DATA="$variance_json" sh -c 'printf "%s" "$DATA" | grep -q "\"planned\":"'
check "budget variance carries the totals" \
  env DATA="$variance_json" sh -c 'printf "%s" "$DATA" | grep -q "\"variance_total\":"'
acct_id="$(printf '%s' "$owned_accounts_json" | grep -o '"id":[0-9]*' | head -1 | cut -d: -f2)"
projection_json="$(curl -fsS "${BASE}/api/v1/owned/projection?account=${acct_id}&from=2026-01-01&to=2026-12-31")"
check "cash projection carries opening and closing" \
  env DATA="$projection_json" sh -c 'printf "%s" "$DATA" | grep -q "\"opening\":-\?"'
# Investments (Task 012): the registry carries the migrated securities
# with the Money quirks (watchlist flag, bond fields); positions carry
# quantities and resolved names; the portfolio valuation resolves quote
# status, cost and the converted figures; observations and the
# investment ledger serve the history sections.
securities_json="$(curl -fsS "${BASE}/api/v1/owned/securities")"
check "owned securities carry provenance and the watchlist flag" \
  env DATA="$securities_json" sh -c 'printf "%s" "$DATA" | grep -q "\"watchlist\":"'
positions_json="$(curl -fsS "${BASE}/api/v1/owned/positions")"
check "owned positions carry quantities and resolved security names" \
  env DATA="$positions_json" sh -c 'printf "%s" "$DATA" | grep -q "\"security_name\":"'
portfolio_json="$(curl -fsS "${BASE}/api/v1/owned/portfolio?as_of=$(date +%F)")"
check "portfolio valuation carries the quote status and the totals" \
  env DATA="$portfolio_json" sh -c 'printf "%s" "$DATA" | grep -q "\"quote_status\":"'
check "portfolio valuation carries the completeness flag" \
  env DATA="$portfolio_json" sh -c 'printf "%s" "$DATA" | grep -q "\"complete\":"'
observations_json="$(curl -fsS "${BASE}/api/v1/owned/price-observations")"
check "price observations carry the source and the price" \
  env DATA="$observations_json" sh -c 'printf "%s" "$DATA" | grep -q "\"price\":"'
inv_txs_json="$(curl -fsS "${BASE}/api/v1/owned/investment-transactions")"
check "investment transactions carry the ledger amount" \
  env DATA="$inv_txs_json" sh -c 'printf "%s" "$DATA" | grep -q "\"amount\":"'
# Portfolio history (issue #9 / T06): the point grid answers with the
# valuation shape — null market values are honest (never invented zero),
# so the probes pin the keys, not the figures.
history_json="$(curl -fsS "${BASE}/api/v1/owned/portfolio/history?from=$(date -d '6 months ago' +%F)&to=$(date +%F)")"
check "portfolio history serves a point grid (issue #9)" \
  env DATA="$history_json" sh -c 'printf "%s" "$DATA" | grep -q "\"points\":"'
check "portfolio history points carry the valuation shape" \
  env DATA="$history_json" sh -c 'printf "%s" "$DATA" | grep -q "\"comparable\":"'
# The maximum period (issue #9): `from` omitted resolves to the
# earliest covered date — the response echoes a resolved ISO date
# (never null, never an invented older one).
history_max_json="$(curl -fsS "${BASE}/api/v1/owned/portfolio/history?to=$(date +%F)")"
check "portfolio history max period resolves the coverage start" \
  env DATA="$history_max_json" sh -c 'printf "%s" "$DATA" | grep -q "\"from\":\"2"'
# ETL (Task 004): the report is idempotent — run it and verify the
# reconciliation verdict and the migrated transaction count. The verdict
# is anchored to `],"ok":true` — the top-level field is the LAST one
# (EtlReport serialises ran_at/migrated/checks/ok in order), so a bare
# `"ok":true` would also match an individual check.
etl_json="$(curl -fsS -X POST "${BASE}/api/v1/owned/etl")"
check "ETL report ok == true" \
  sh -c "echo '$etl_json' | grep -q '],\"ok\":true'"
# The count pins the served source: the real database (personal ./data
# bind, sha pinned in CLAUDE.md) carries 12,988 transactions; a CI
# checkout without that bind runs e2e.sh's fixture substitute — the
# same ETL, 7 rows (scripts/make_test_db.py).
src_rows=12988
real_sha="ec0e54ce58ccea4f5579e759b4408dac9624dcfde707b2b104cb202f4ee167c9"
if [ "$(sha256sum data/money.sqlite 2>/dev/null | cut -d' ' -f1)" != "$real_sha" ]; then
  src_rows=7
fi
check "ETL migrated every source transaction" \
  sh -c "echo '$etl_json' | grep -q '\"table\":\"transactions\",\"rows\":$src_rows'"

echo "== authentication (Task 013) =="
auth_status_json="$(curl -fsS "${BASE}/api/v1/auth/status")"
check "auth status answers" \
  env DATA="$auth_status_json" sh -c 'printf "%s" "$DATA" | grep -q "\"enabled\":"'
if [ -n "$AUTH_TOKEN" ]; then
  code="$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/api/v1/owned/info")"
  check "guarded endpoint serves with the bearer token" test "$code" = "200"
  code="$(command curl -s -o /dev/null -w '%{http_code}' "${BASE}/api/v1/owned/info")"
  check "guarded endpoint 401s without the token" test "$code" = "401"
  code="$(command curl -s -o /dev/null -w '%{http_code}' \
    -X POST -H 'Content-Type: application/json' \
    -d '{"password":"sbagliata"}' "${BASE}/api/v1/auth/login")"
  check "wrong password 401s" test "$code" = "401"
else
  code="$(command curl -s -o /dev/null -w '%{http_code}' "${BASE}/api/v1/owned/info")"
  check "open stack serves without a token" test "$code" = "200"
fi

echo "== backups (Task 014) =="
backups_json="$(curl -fsS "${BASE}/api/v1/owned/backups")"
check "GET /api/v1/owned/backups answers a list" \
  env DATA="$backups_json" sh -c 'printf "%s" "$DATA" | grep -q "^\["'
created_json="$(curl -fsS -X POST "${BASE}/api/v1/owned/backups")"
check "POST /api/v1/owned/backups creates a timestamped file" \
  env DATA="$created_json" sh -c 'printf "%s" "$DATA" | grep -q "xmoney-[0-9]\{8\}-[0-9]\{6\}\.sqlite"'
backup_name="$(env DATA="$created_json" sh -c 'printf "%s" "$DATA" | grep -o "xmoney-[0-9]*-[0-9]*\.sqlite" | head -1')"
list_after="$(curl -fsS "${BASE}/api/v1/owned/backups")"
check "the new backup is listed" \
  env DATA="$list_after" NAME="$backup_name" sh -c 'printf "%s" "$DATA" | grep -q "$NAME"'
code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "${BASE}/api/v1/owned/backups/${backup_name}/restore")"
check "POST restore answers 200" test "$code" = "200"
# The overridden curl (bearer when auth is on): the probe must reach
# the handler's name validation, not the auth guard.
code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "${BASE}/api/v1/owned/backups/nope.sqlite/restore")"
check "restore of a bad name 400s" test "$code" = "400"

# Issue #1: the import endpoints through the proxy. The probes preview
# and cancel only — no confirm, so the smoke run never promotes the
# fixture-generated source over the real one.
echo "== import (issue #1) =="
lineages_json="$(curl -fsS "${BASE}/api/v1/owned/imports")"
check "GET /api/v1/owned/imports answers a list" \
  env DATA="$lineages_json" sh -c 'printf "%s" "$DATA" | grep -q "^\["'
preview_json="$(curl -fsS -X POST -F "file=@tests/fixtures/money_test.mny" "${BASE}/api/v1/owned/import")"
check "POST /api/v1/owned/import previews the plain fixture" \
  env DATA="$preview_json" sh -c 'printf "%s" "$DATA" | grep -q "\"job_id\":\"job-"'
check "the preview reports the fixture's 19 tables" \
  env DATA="$preview_json" sh -c 'printf "%s" "$DATA" | grep -q "\"table_count\":19"'
check "the preview reports the fixture's EUR balance" \
  env DATA="$preview_json" sh -c 'printf "%s" "$DATA" | grep -q -- "-95434.75"'
job_id="$(env DATA="$preview_json" sh -c 'printf "%s" "$DATA" | grep -o "job-[0-9a-f]*-[0-9]*" | head -1')"
job_json="$(curl -fsS "${BASE}/api/v1/owned/import/${job_id}")"
check "GET /api/v1/owned/import/{id} reports previewed" \
  env DATA="$job_json" sh -c 'printf "%s" "$DATA" | grep -q "\"status\":\"previewed\""'
code="$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/api/v1/owned/import/nope")"
check "GET an unknown import 404s" test "$code" = "404"
code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "${BASE}/api/v1/owned/import/${job_id}/cancel")"
check "POST cancel answers 200" test "$code" = "200"
job_after="$(curl -fsS "${BASE}/api/v1/owned/import/${job_id}")"
check "the cancelled job reports cancelled" \
  env DATA="$job_after" sh -c 'printf "%s" "$DATA" | grep -q "\"status\":\"cancelled\""'
pw_json="$(curl -s -X POST -F "file=@tests/fixtures/money_test_pw.mny" --form-string "password=nope" "${BASE}/api/v1/owned/import")"
check "a wrong password 422s with wrong_password" \
  env DATA="$pw_json" sh -c 'printf "%s" "$DATA" | grep -q "wrong_password"'
pw_ok="$(curl -fsS -X POST -F "file=@tests/fixtures/money_test_pw.mny" --form-string "password=money-test" "${BASE}/api/v1/owned/import")"
check "the right password previews the protected fixture" \
  env DATA="$pw_ok" sh -c 'printf "%s" "$DATA" | grep -q "\"password_protected\":true"'

# Issue #38: the securities write path — a user security is created
# (201, no source id) and the duplicate name is rejected (409 in_use).
# The name is unique per run: the e2e/smoke volumes accumulate rows.
echo "== securities write (issue #38) =="
sec_name="Smoke Titolo $(date +%s)"
code="$(curl -s -o /dev/null -w '%{http_code}' -X POST \
  -H 'Content-Type: application/json' \
  -d "{\"name\":\"$sec_name\",\"symbol\":\"SMK\",\"watchlist\":false}" \
  "${BASE}/api/v1/owned/securities")"
check "POST /owned/securities creates a user security" test "$code" = "201"
sec_json="$(curl -s -X POST -H 'Content-Type: application/json' \
  -d "{\"name\":\"$sec_name\"}" "${BASE}/api/v1/owned/securities")"
check "the duplicate security name 409s with in_use" \
  env DATA="$sec_json" sh -c 'printf "%s" "$DATA" | grep -q "\"code\":\"in_use\""'

# Issue #28: the category-groups vocabulary — the ETL-migrated groups
# carry the assignment counts; a user group is created (201, no source
# id), the duplicate name is rejected (409 in_use), a category accepts
# the group on create and the delete unassigns it. The names are
# unique per run: the volumes accumulate rows.
echo "== category groups (issue #28) =="
groups_json="$(curl -fsS "${BASE}/api/v1/owned/groups")"
check "owned groups carry the category counts" \
  env DATA="$groups_json" sh -c 'printf "%s" "$DATA" | grep -q "\"category_count\":"'
check "owned groups carry the transaction counts" \
  env DATA="$groups_json" sh -c 'printf "%s" "$DATA" | grep -q "\"transaction_count\":"'
smoke_ts="$(date +%s)"
grp_json="$(curl -fsS -X POST -H 'Content-Type: application/json' \
  -d "{\"name\":\"Smoke Gruppo $smoke_ts\"}" \
  "${BASE}/api/v1/owned/groups")"
check "POST /owned/groups creates a user group" \
  env DATA="$grp_json" sh -c 'printf "%s" "$DATA" | grep -q "\"source_id\":null"'
grp_id="$(printf '%s' "$grp_json" | grep -o '"id":[0-9]*' | head -1 | cut -d: -f2)"
code="$(curl -s -o /dev/null -w '%{http_code}' -X POST \
  -H 'Content-Type: application/json' \
  -d "{\"name\":\"SMOKE GRUPPO $smoke_ts\"}" \
  "${BASE}/api/v1/owned/groups")"
check "the duplicate group name 409s with in_use" test "$code" = "409"
cat_json="$(curl -fsS -X POST -H 'Content-Type: application/json' \
  -d "{\"name\":\"Smoke Categoria $smoke_ts\",\"parent_id\":null,\"tax\":false,\"group_id\":$grp_id}" \
  "${BASE}/api/v1/owned/categories")"
check "a category accepts the group on create" \
  env DATA="$cat_json" GID="$grp_id" sh -c \
  'printf "%s" "$DATA" | grep -q "\"group_id\":$GID,\"transaction_count\":"'
code="$(curl -s -o /dev/null -w '%{http_code}' -X DELETE \
  "${BASE}/api/v1/owned/groups/${grp_id}")"
check "DELETE /owned/groups answers 204" test "$code" = "204"
categories_json="$(curl -fsS "${BASE}/api/v1/owned/categories")"
check "deleting the group unassigns its categories" \
  env DATA="$categories_json" NAME="Smoke Categoria $smoke_ts" sh -c \
  'printf "%s" "$DATA" | grep -o "\"name\":\"$NAME\"[^}]*\"group_id\":null," | grep -q .'

echo "== checksum after =="
sha_after="$(sha256sum "$DB" | cut -d' ' -f1)"
echo "  $sha_after"
if [ "$sha_before" = "$sha_after" ]; then
  echo "  ok   database unchanged"; pass=$((pass+1))
else
  echo "  FAIL database changed!"; fail=$((fail+1))
fi

echo
echo "== smoke result: ${pass} passed, ${fail} failed =="
[ "$fail" -eq 0 ]