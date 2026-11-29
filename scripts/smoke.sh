#!/usr/bin/env bash
# Post-deployment smoke test (read-only; does NOT create business data).
#   BASE_URL=https://sms.raumpol.com SMOKE_EMAIL=... SMOKE_PASSWORD=... ./scripts/smoke.sh
# SMOKE_EMAIL should be a dedicated read-only account (e.g. Executive role) — optional; without it only public checks run.
set -uo pipefail
BASE="${BASE_URL:?BASE_URL is required}"
JAR="$(mktemp)"
trap 'rm -f "$JAR"' EXIT
fail=0
check() { # name expected actual
  if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (expected $2, got $3)"; fail=1; fi
}
# SMOKE_INSECURE_TLS=1 only for local rehearsal (self-signed/internal CA)
K=""; [ "${SMOKE_INSECURE_TLS:-}" = "1" ] && K="-k" && echo "WARN  TLS verification disabled (local rehearsal only)"
code() { curl -s $K -o /dev/null -w '%{http_code}' "$@"; }

check "GET /api/health" 200 "$(code "$BASE/api/health")"
check "GET /api/ready (db+migrations+storage)" 200 "$(code "$BASE/api/ready")"
check "SPA index served" 200 "$(code "$BASE/")"
check "SPA deep link served" 200 "$(code "$BASE/incidents")"
check "API requires auth" 401 "$(code "$BASE/api/clients")"
check "Unknown API without session -> 401" 401 "$(code "$BASE/api/does-not-exist")"

HDR="$(curl -sI $K "$BASE/api/health")"
echo "$HDR" | grep -qi 'content-security-policy' && echo "PASS  CSP header" || { echo "FAIL  CSP header"; fail=1; }
echo "$HDR" | grep -qi 'x-content-type-options: nosniff' && echo "PASS  nosniff header" || { echo "FAIL  nosniff header"; fail=1; }
case "$BASE" in https://*) echo "$HDR" | grep -qi 'strict-transport-security' && echo "PASS  HSTS" || { echo "FAIL  HSTS"; fail=1; } ;; esac

if [ -n "${SMOKE_EMAIL:-}" ]; then
  LOGIN=$(curl -s $K -c "$JAR" -H 'content-type: application/json' -d "{\"email\":\"$SMOKE_EMAIL\",\"password\":\"${SMOKE_PASSWORD:-}\"}" "$BASE/api/auth/login")
  echo "$LOGIN" | grep -q '"csrfToken"' && echo "PASS  login" || { echo "FAIL  login"; fail=1; }
  check "GET /api/auth/me" 200 "$(code -b "$JAR" "$BASE/api/auth/me")"
  check "GET /api/dashboard" 200 "$(code -b "$JAR" "$BASE/api/dashboard")"
  check "GET /api/notifications" 200 "$(code -b "$JAR" "$BASE/api/notifications")"
  CSRF=$(echo "$LOGIN" | sed -E 's/.*"csrfToken":"([^"]+)".*/\1/')
  check "POST without CSRF rejected" 403 "$(code -b "$JAR" -X POST -H 'content-type: application/json' -d '{}' "$BASE/api/auth/logout" -H 'x-csrf-token: wrong')"
  curl -s $K -o /dev/null -b "$JAR" -X POST -H 'content-type: application/json' -H "x-csrf-token: $CSRF" -d '{}' "$BASE/api/auth/logout"
fi

[ $fail -eq 0 ] && echo "SMOKE: ALL PASSED" || echo "SMOKE: FAILURES"
exit $fail
