#!/usr/bin/env bash
# scripts/test-integration-m3-full-stack.sh
#
# M3 FULL-STACK integration test runner.
#
# Unlike test-integration-m3.sh (which uses an in-process stub operator),
# this script runs the REAL operator binary + REAL gateway process against
# a real kind cluster.
#
# Requirements:
#   - kind (https://kind.sigs.k8s.io)
#   - kubectl
#   - Docker (for ephemeral Redis)
#   - Node.js / npm
#   - dc-k8s-operator cloned as a sibling of this repo (../dc-k8s-operator)
#   - Both repos must be npm-installed (npm ci already run)
#
# What it does:
#   1. Creates (or reuses) a kind cluster named "gateway-m3-fullstack".
#   2. Applies the RealtimeChannel CRD from dc-k8s-operator.
#   3. Sets KUBECONFIG + CI_HAS_KIND so the Jest test activates.
#   4. Runs m3-full-stack-kind.test.js — Jest handles process lifecycle
#      (Redis docker, gateway, operator) within beforeAll/afterAll.
#   5. Deletes the cluster on EXIT (unless KEEP_CLUSTER=1).
#
# Usage:
#   ./scripts/test-integration-m3-full-stack.sh
#
# Environment overrides:
#   CLUSTER_NAME   — kind cluster name (default: gateway-m3-fullstack)
#   KEEP_CLUSTER=1 — skip cluster deletion on exit (useful for debug)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DC_OPERATOR_ROOT="$(cd "$PROJECT_ROOT/../dc-k8s-operator" 2>/dev/null || true && pwd)"
CRD_SCHEMA="$DC_OPERATOR_ROOT/crds/realtimechannel/schema.yaml"

CLUSTER="${CLUSTER_NAME:-gateway-m3-fullstack}"
KEEP_CLUSTER="${KEEP_CLUSTER:-0}"

# ── Dependency guards ─────────────────────────────────────────────────────────

missing=()
command -v kind    &>/dev/null || missing+=("kind (https://kind.sigs.k8s.io)")
command -v kubectl &>/dev/null || missing+=("kubectl")
command -v docker  &>/dev/null || missing+=("docker")
command -v node    &>/dev/null || missing+=("node")

if [[ ${#missing[@]} -gt 0 ]]; then
  echo "ERROR: Missing required tools:" >&2
  for t in "${missing[@]}"; do echo "  - $t" >&2; done
  exit 1
fi

if [[ ! -d "$DC_OPERATOR_ROOT" ]]; then
  echo "ERROR: dc-k8s-operator not found at: $DC_OPERATOR_ROOT" >&2
  echo "  Clone it as a sibling of websocket-gateway." >&2
  exit 1
fi

if [[ ! -f "$CRD_SCHEMA" ]]; then
  echo "ERROR: RealtimeChannel CRD schema not found at: $CRD_SCHEMA" >&2
  exit 1
fi

# Check dc-k8s-operator is built (dist/operator.js must exist).
if [[ ! -f "$DC_OPERATOR_ROOT/dist/operator.js" ]]; then
  echo "Building dc-k8s-operator..." >&2
  (cd "$DC_OPERATOR_ROOT" && npm run build)
fi

# ── Cluster lifecycle ─────────────────────────────────────────────────────────

teardown() {
  if [[ "$KEEP_CLUSTER" == "1" ]]; then
    echo ""
    echo "KEEP_CLUSTER=1 — leaving cluster '$CLUSTER' running."
    echo "  Delete manually: kind delete cluster --name $CLUSTER"
  else
    echo ""
    echo "Deleting kind cluster '$CLUSTER'..."
    kind delete cluster --name "$CLUSTER" 2>/dev/null || true
  fi
}
trap teardown EXIT

echo "Creating kind cluster '$CLUSTER' (skipping if already exists)..."
kind create cluster --name "$CLUSTER" 2>/dev/null || true

export KUBECONFIG
KUBECONFIG="$(kind get kubeconfig --name "$CLUSTER")"

echo "Applying RealtimeChannel CRD..."
kubectl apply -f "$CRD_SCHEMA"

# ── Run the test ──────────────────────────────────────────────────────────────

echo ""
echo "Running M3 full-stack integration test (operator binary + gateway binary)..."
echo ""

cd "$PROJECT_ROOT"

NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=2048}" \
CI_HAS_KIND=true \
KUBECONFIG="$KUBECONFIG" \
DC_OPERATOR_ROOT="$DC_OPERATOR_ROOT" \
  npx jest \
    test/integration/m3-full-stack-kind \
    --maxWorkers=1 \
    --bail=1 \
    --verbose \
    2>&1

echo ""
echo "M3 full-stack integration test complete."
