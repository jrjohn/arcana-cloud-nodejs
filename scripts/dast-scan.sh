#!/usr/bin/env bash
# ============================================================
# DAST (observe mode) — OWASP ZAP API scan + safe-qube cross-account authz checks
# against the already-running CI layered HTTP stack.
#
# Usage: scripts/dast-scan.sh <docker-network> <base-url> [report-dir]
#   e.g. scripts/dast-scan.sh arcana-ci-node-net http://arcana-ci-node-controller:3000
#
# DinD-safe: no workspace bind mounts; files move with `docker cp` only.
# Writes <report-dir>/exit-code (safe-qube rc: 0 pass, 3 below threshold, 1 critical/could not run)
# and ALWAYS exits 0 — the caller decides how to mark the build (observe mode).
# GITHUB_TOKEN (env name only) + CHANGE_ID/CHANGE_URL → PR comment, same as the Safe Qube stage.
# ZAP's active scan WRITES data: only ever point this at the throwaway CI/local stack.
# ============================================================
set -uo pipefail

NET="${1:?docker network}"
BASE_URL="${2:?base url}"
OUT="${3:-safe-qube-dast-reports}"
ZAP_IMG="zaproxy/zap-stable:2.16.1"
SQ_IMG="arcana.boo/arcana/safe-qube:$(tr -d '[:space:]' < tools/safe-qube-dast.version)"
SUFFIX="$(printf '%s' "${BRANCH_NAME:-local}-${BUILD_NUMBER:-0}" | tr -c 'A-Za-z0-9_.-' '-')"
ZAP="arcana-dast-zap-${SUFFIX}"
SQ="arcana-dast-sq-${SUFFIX}"
WORK="$(mktemp -d)"

cleanup() { docker rm -fv "$ZAP" "$SQ" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
mkdir -p "$OUT"
finish() { echo "$1" > "$OUT/exit-code"; echo "DAST: safe-qube exit $1"; exit 0; }

docker rm -fv "$ZAP" "$SQ" >/dev/null 2>&1 || true
for img in "$ZAP_IMG" "$SQ_IMG"; do
    docker image inspect "$img" >/dev/null 2>&1 || docker pull -q "$img" >/dev/null \
        || { echo "DAST: $img not pullable — NOT a pass"; finish 1; }
done

# 1. ZAP API scan from the OpenAPI document (GET /api-docs/openapi.json, unauthenticated; src/docs/openapi.document.ts).
#    -I: warnings do not fail ZAP; safe-qube owns the verdict.
docker create --name "$ZAP" --network "$NET" -v /zap/wrk "$ZAP_IMG" \
    zap-api-scan.py -t "${BASE_URL}/api-docs/openapi.json" -f openapi -J zap.json -I -T 10 \
    -z "-config scanner.maxScanDurationInMins=8" >/dev/null
# the anonymous /zap/wrk volume is root-owned; ZAP runs as user zap and could not write zap.json
# (arcana-cloud-springboot PR #508: "Permission denied: '/zap/wrk/zap.json'") — hand it to zap first.
docker run --rm -u 0 --volumes-from "$ZAP" --entrypoint chown "$ZAP_IMG" zap:zap /zap/wrk
docker start -a "$ZAP"
echo "DAST: zap exit $?"
docker cp "$ZAP":/zap/wrk/zap.json "$WORK/zap.json" 2>/dev/null \
    || echo "DAST: ZAP produced no zap.json — safe-qube will report dast as not evaluated"

# 2. safe-qube dast: ZAP report (category dast) + .safe-qube-authz.yaml live (category authz).
docker create --name "$SQ" --network "$NET" -v /src -v /output "$SQ_IMG" \
    dast --target "$BASE_URL" --src /src --zap-report /src/zap.json --ci \
    --format json,markdown,sarif,pr-comment -o /output >/dev/null
docker cp .safe-qube-authz.yaml "$SQ":/src/.safe-qube-authz.yaml
[ -f "$WORK/zap.json" ] && docker cp "$WORK/zap.json" "$SQ":/src/zap.json
docker start -a "$SQ"
RC=$?
docker cp "$SQ":/output/. "$OUT"/ 2>/dev/null || true
[ -f "$WORK/zap.json" ] && cp "$WORK/zap.json" "$OUT"/zap.json

if [ -n "${CHANGE_ID:-}" ] && [ -n "${GITHUB_TOKEN:-}" ]; then
    SQ_REPO=$(printf '%s' "${CHANGE_URL:-}" | sed -E 's#https://github.com/([^/]+/[^/]+)/pull/.*#\1#')
    docker run --rm -e GITHUB_TOKEN --volumes-from "$SQ" "$SQ_IMG" \
        pr-comment /output/safe-qube-pr-comment.md --repo "$SQ_REPO" --pr "$CHANGE_ID" || true
fi
finish "$RC"
