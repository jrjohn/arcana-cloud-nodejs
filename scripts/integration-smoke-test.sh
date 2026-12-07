#!/bin/bash
# Integration smoke test for arcana-cloud-nodejs
# Usage: bash scripts/integration-smoke-test.sh <BASE_URL> <LABEL> [TIMEOUT_SECONDS]
set -euo pipefail

BASE_URL="${1:-http://localhost:3000}"
LABEL="${2:-test}"
TIMEOUT="${3:-180}"
TS=$(date +%s%3N)
SAFE_LABEL=$(echo "${LABEL}" | tr '-' '_' | tr '[:upper:]' '[:lower:]')
USERNAME="ci_${SAFE_LABEL}_${TS}"
EMAIL="${USERNAME}@ci.test"
PASSWORD="CiPassword1!"

echo "=== Integration Smoke Test [${LABEL}] → ${BASE_URL} ==="

# ── 1. Health check ──────────────────────────────────────────
echo "▶ [1/4] Health check ..."
DEADLINE=$(($(date +%s) + TIMEOUT))
while true; do
  if curl -sf "${BASE_URL}/health" > /dev/null 2>&1; then
    echo "  ✓ Health OK"
    break
  fi
  [[ $(date +%s) -ge $DEADLINE ]] && echo "  ✗ Health timeout after ${TIMEOUT}s" && exit 1
  sleep 5
done

# ── 2. Register ──────────────────────────────────────────────
echo ""
echo "▶ [2/4] Register (POST /api/v1/auth/register) ..."
REG_HTTP_CODE=$(curl -s -o /tmp/smoke-reg-${LABEL}.json -w "%{http_code}" \
    -X POST "${BASE_URL}/api/v1/auth/register" \
    -H "Content-Type: application/json" \
    -d "{\"username\":\"${USERNAME}\",\"email\":\"${EMAIL}\",\"password\":\"${PASSWORD}\"}" \
    2>/dev/null || echo "000")

if [ "${REG_HTTP_CODE}" -lt 200 ] || [ "${REG_HTTP_CODE}" -gt 201 ]; then
  echo "  ✗ Register failed — HTTP ${REG_HTTP_CODE}"
  cat /tmp/smoke-reg-${LABEL}.json 2>/dev/null || true
  exit 1
fi
echo "  ✓ Register OK — HTTP ${REG_HTTP_CODE}"

# ── 3. Login ─────────────────────────────────────────────────
echo ""
echo "▶ [3/4] Login (POST /api/v1/auth/login) ..."
LOGIN_HTTP_CODE=$(curl -s -o /tmp/smoke-login-${LABEL}.json -w "%{http_code}" \
    -X POST "${BASE_URL}/api/v1/auth/login" \
    -H "Content-Type: application/json" \
    -d "{\"usernameOrEmail\":\"${USERNAME}\",\"password\":\"${PASSWORD}\"}" \
    2>/dev/null || echo "000")

if [ "${LOGIN_HTTP_CODE}" != "200" ]; then
  echo "  ✗ Login failed — HTTP ${LOGIN_HTTP_CODE}"
  cat /tmp/smoke-login-${LABEL}.json 2>/dev/null || true
  exit 1
fi

# Node response: {data: {user:{...}, tokens:{accessToken:"..."}}}
TOKEN=$(node -e "
const d=JSON.parse(require('fs').readFileSync('/tmp/smoke-login-${LABEL}.json','utf8'));
const dd=d.data||{};
const tokens=dd.tokens||dd;
process.stdout.write(tokens.accessToken||'');
" 2>/dev/null || echo "")
if [ -z "${TOKEN}" ]; then
  echo "  ✗ No accessToken in login response"
  cat /tmp/smoke-login-${LABEL}.json 2>/dev/null || true
  exit 1
fi
echo "  ✓ Login OK — token=${TOKEN:0:20}..."

# ── 4. Authenticated call (GET /api/v1/auth/me) ──────────────
echo ""
echo "▶ [4/4] Authenticated call (GET /api/v1/auth/me) ..."
ME_HTTP_CODE=$(curl -s -o /tmp/smoke-me-${LABEL}.json -w "%{http_code}" \
    "${BASE_URL}/api/v1/auth/me" \
    -H "Authorization: Bearer ${TOKEN}" \
    2>/dev/null || echo "000")

if [ "${ME_HTTP_CODE}" != "200" ]; then
  echo "  ✗ Authenticated call failed — HTTP ${ME_HTTP_CODE}"
  cat /tmp/smoke-me-${LABEL}.json 2>/dev/null || true
  exit 1
fi

ME_USER=$(node -e "
const d=JSON.parse(require('fs').readFileSync('/tmp/smoke-me-${LABEL}.json','utf8'));
process.stdout.write((d.data||{}).username||'?');
" 2>/dev/null || echo "?")
echo "  ✓ Auth call OK — user: ${ME_USER}"

echo ""
# ── 5. User routes through every layer (GET/PUT /api/v1/users/:id) ──
# In layered mode these cross controller → service over the network; the service layer
# re-authorizes the caller, so they only work if the caller identity is forwarded.
ME_ID=$(node -e "
const d=JSON.parse(require('fs').readFileSync('/tmp/smoke-me-${LABEL}.json','utf8'));
process.stdout.write(String((d.data||{}).id||''));
" 2>/dev/null || echo "")
[ -z "${ME_ID}" ] && echo "  ✗ No user id in /auth/me response" && exit 1

expect_code() { # <expected> <label> <curl args...>
  local want="$1" what="$2"; shift 2
  local got
  got=$(curl -s -o /tmp/smoke-step-${LABEL}.json -w "%{http_code}" "$@" 2>/dev/null || echo "000")
  if [ "${got}" != "${want}" ]; then
    echo "  ✗ ${what} — HTTP ${got} (want ${want})"
    cat /tmp/smoke-step-${LABEL}.json 2>/dev/null || true
    exit 1
  fi
  echo "  ✓ ${what} — HTTP ${got}"
}
echo ""
echo "▶ [5/5] User routes (GET/PUT /api/v1/users/${ME_ID}) ..."
AUTH=(-H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json")
expect_code 200 "GET own user" "${AUTH[@]}" "${BASE_URL}/api/v1/users/${ME_ID}"
expect_code 200 "PUT own firstName" -X PUT "${AUTH[@]}" -d '{"firstName":"Smoke"}' "${BASE_URL}/api/v1/users/${ME_ID}"
expect_code 400 "PUT own role=ADMIN rejected (mass assignment)" -X PUT "${AUTH[@]}" -d '{"role":"ADMIN"}' "${BASE_URL}/api/v1/users/${ME_ID}"
expect_code 400 "PUT own isVerified rejected (mass assignment)" -X PUT "${AUTH[@]}" -d '{"isVerified":true}' "${BASE_URL}/api/v1/users/${ME_ID}"
expect_code 401 "GET user without token" "${BASE_URL}/api/v1/users/${ME_ID}"

echo ""
echo "=== ✅ All 5 smoke tests PASSED [${LABEL}] ==="
