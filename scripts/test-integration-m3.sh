#!/usr/bin/env bash
# scripts/test-integration-m3.sh
#
# M3 end-to-end integration test runner (kind-based, opt-in).
#
# Requirements:
#   - kind (https://kind.sigs.k8s.io)
#   - kubectl
#   - Node.js / npm (for npx jest)
#
# What it does:
#   1. Creates (or reuses) a kind cluster named "gateway-m3-test".
#   2. Applies the RealtimeChannel CRD from the sibling dc-k8s-operator repo.
#   3. Exports KUBECONFIG so the Jest test can call kubectl.
#   4. Runs the m3-end-to-end-kind test file in opt-in (kind-enabled) mode.
#   5. Deletes the cluster on EXIT (even on failure).
#
# Usage:
#   ./scripts/test-integration-m3.sh
#
# Environment overrides:
#   CLUSTER_NAME   — kind cluster name (default: gateway-m3-test)
#   KEEP_CLUSTER=1 — skip cluster deletion on exit (useful for debug)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DC_OPERATOR_ROOT="$(cd "$PROJECT_ROOT/../dc-k8s-operator" && pwd)"
CRD_SCHEMA="$DC_OPERATOR_ROOT/crds/realtimechannel/schema.yaml"

CLUSTER="${CLUSTER_NAME:-gateway-m3-test}"
KEEP_CLUSTER="${KEEP_CLUSTER:-0}"

# ── Sanity checks ─────────────────────────────────────────────────────────────

if ! command -v kind &>/dev/null; then
  echo "ERROR: 'kind' not found. Install from https://kind.sigs.k8s.io" >&2
  exit 1
fi

if ! command -v kubectl &>/dev/null; then
  echo "ERROR: 'kubectl' not found." >&2
  exit 1
fi

if [[ ! -f "$CRD_SCHEMA" ]]; then
  echo "ERROR: RealtimeChannel CRD schema not found at: $CRD_SCHEMA" >&2
  echo "  Clone dc-k8s-operator as a sibling of this repo." >&2
  exit 1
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
echo "Running M3 end-to-end integration test..."
echo ""

cd "$PROJECT_ROOT"

NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=2048}" \
CI_HAS_KIND=true \
KUBECONFIG="$KUBECONFIG" \
  npx jest \
    test/integration/m3-end-to-end-kind \
    --maxWorkers=1 \
    --bail=1 \
    --verbose \
    2>&1

echo ""
echo "M3 integration test complete."
