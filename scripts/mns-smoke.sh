#!/usr/bin/env bash
# MNS (managed-nosql-store) smoke check against a running Tilt stack.
#
# Verifies the in-cluster MNS deployment is healthy and reachable via the
# Tiltfile's host-port-forward at localhost:18001.
#
# Usage:
#   ./scripts/mns-smoke.sh             # full check
#   ./scripts/mns-smoke.sh --pod-only  # skip the network probe
#
# Exit codes:
#   0  — pod Running + port-forward reachable + listTables succeeded
#   1  — pod not Running or wrong replica count
#   2  — port-forward unreachable (Tilt likely not up, or MNS service down)
#   3  — listTables HTTP request failed (DDB wire compat broken)

set -uo pipefail

NAMESPACE="${NAMESPACE:-default}"
MNS_HOST_PORT="${MNS_HOST_PORT:-18001}"
POD_ONLY=false

for arg in "${@:-}"; do
  case "$arg" in
    --pod-only) POD_ONLY=true ;;
    --help|-h)
      echo "Usage: $0 [--pod-only]"
      echo "  --pod-only   skip the localhost:${MNS_HOST_PORT} network probe"
      exit 0
      ;;
  esac
done

red()    { printf "\033[31m%s\033[0m\n" "$*"; }
green()  { printf "\033[32m%s\033[0m\n" "$*"; }
yellow() { printf "\033[33m%s\033[0m\n" "$*"; }

echo "=== MNS pod status (namespace=${NAMESPACE}) ==="
POD_LINE=$(kubectl get pods -n "$NAMESPACE" -l app=managed-nosql-store --no-headers 2>/dev/null | head -1)
if [[ -z "$POD_LINE" ]]; then
  red "FAIL: no managed-nosql-store pod found in namespace ${NAMESPACE}."
  yellow "Hint: is Tilt up? Run 'tilt up' from the wsg repo root."
  exit 1
fi

POD_NAME=$(echo "$POD_LINE" | awk '{print $1}')
POD_READY=$(echo "$POD_LINE" | awk '{print $2}')
POD_STATUS=$(echo "$POD_LINE" | awk '{print $3}')

if [[ "$POD_STATUS" != "Running" ]]; then
  red "FAIL: pod ${POD_NAME} is ${POD_STATUS} (expected Running)."
  echo "Recent events:"
  kubectl describe pod "$POD_NAME" -n "$NAMESPACE" 2>/dev/null | sed -n '/Events:/,$p' | head -20
  exit 1
fi

if [[ "$POD_READY" != "1/1" ]]; then
  red "FAIL: pod ${POD_NAME} readiness ${POD_READY} (expected 1/1)."
  yellow "Hint: readinessProbe (tcpSocket on 8000) may be failing — check container logs."
  exit 1
fi

green "OK: pod ${POD_NAME} Running 1/1."

if $POD_ONLY; then
  exit 0
fi

echo "=== Port-forward probe (localhost:${MNS_HOST_PORT}) ==="
if ! curl -sf -m 2 -o /dev/null "http://localhost:${MNS_HOST_PORT}/"; then
  # MNS may not serve '/'; try a HEAD on the DynamoDB endpoint path instead.
  if ! curl -sf -m 2 -o /dev/null -X POST "http://localhost:${MNS_HOST_PORT}/" \
      -H "X-Amz-Target: DynamoDB_20120810.ListTables" \
      -H "Content-Type: application/x-amz-json-1.0" \
      -d '{}'; then
    red "FAIL: localhost:${MNS_HOST_PORT} not reachable."
    yellow "Hint: Tilt host-port-forward (k8s_resource port_forwards in Tiltfile)."
    exit 2
  fi
fi
green "OK: localhost:${MNS_HOST_PORT} reachable."

echo "=== DDB wire: ListTables ==="
RESPONSE=$(curl -s -m 5 -X POST "http://localhost:${MNS_HOST_PORT}/" \
  -H "X-Amz-Target: DynamoDB_20120810.ListTables" \
  -H "Content-Type: application/x-amz-json-1.0" \
  -d '{}')
HTTP_STATUS=$?

if [[ $HTTP_STATUS -ne 0 ]]; then
  red "FAIL: ListTables curl exit ${HTTP_STATUS}."
  exit 3
fi

if ! echo "$RESPONSE" | grep -q "TableNames"; then
  red "FAIL: ListTables response missing TableNames field."
  echo "Body: $RESPONSE"
  exit 3
fi

TABLE_COUNT=$(echo "$RESPONSE" | grep -o '"[^"]*"' | wc -l | tr -d ' ')
green "OK: ListTables responded ($((TABLE_COUNT - 1)) table name(s) listed)."

echo
green "All MNS smoke checks passed."
