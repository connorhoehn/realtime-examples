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

# Check dc-k8s-operator is built. The compiled entry point lives at
# dist/controlplane/operator/cmd/operator.js (the build mirrors the src/ tree;
# there is no flat dist/operator.js).
OPERATOR_ENTRY="$DC_OPERATOR_ROOT/dist/controlplane/operator/cmd/operator.js"
if [[ ! -f "$OPERATOR_ENTRY" ]]; then
  echo "Building dc-k8s-operator..." >&2
  (cd "$DC_OPERATOR_ROOT" && npm run build)
fi
if [[ ! -f "$OPERATOR_ENTRY" ]]; then
  echo "ERROR: operator entry not found after build: $OPERATOR_ENTRY" >&2
  exit 1
fi

# Ensure the gateway is compiled. `npm run build` (tsc --project
# tsconfig.server.json, outDir=dist) emits dist/server.js, which the Jest layer
# spawns as `node dist/server.js`. Always rebuild so the binary matches HEAD.
echo "Building websocket-gateway (tsc → dist/)..." >&2
(cd "$PROJECT_ROOT" && npm run build)
if [[ ! -f "$PROJECT_ROOT/dist/server.js" ]]; then
  echo "ERROR: gateway entry not found after build: $PROJECT_ROOT/dist/server.js" >&2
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
  [[ -n "${KUBECONFIG_FILE:-}" ]] && rm -f "$KUBECONFIG_FILE" 2>/dev/null || true
}
trap teardown EXIT

echo "Creating kind cluster '$CLUSTER' (skipping if already exists)..."
kind create cluster --name "$CLUSTER" 2>/dev/null || true

# Materialise the kubeconfig to a real FILE and point KUBECONFIG at its path.
# `kind get kubeconfig` writes the config YAML to STDOUT — it does NOT create a
# file. Assigning that YAML directly to KUBECONFIG makes kubectl treat the
# embedded base64 cert data as a filename ("file name too long"). Write it out
# instead. The temp file is cleaned up by the teardown trap.
KUBECONFIG_FILE="$(mktemp -t m3-kubeconfig.XXXXXX)"
kind get kubeconfig --name "$CLUSTER" > "$KUBECONFIG_FILE"
export KUBECONFIG="$KUBECONFIG_FILE"

# Apply EVERY CRD the operator watches — not just RealtimeChannel.
# The operator wires informers for all feature + workload CRDs at startup
# (see createControllers() in operator.ts). A missing CRD makes its LIST/WATCH
# return HTTP 404, which surfaces as an unhandled HttpError that crashes the
# operator process before it can reconcile anything. Applying all of them keeps
# every informer healthy.
#
# NB: crds/<kind>/schema.yaml files are *fragments* (no apiVersion/kind) except
# realtimechannel — they're meant to be assembled by Helm. So render the full
# set from the platform-feature-crds chart, which emits all 7 as complete CRDs.
echo "Applying all operator CRDs..."

# Feature CRDs (platform.connorhoehn.dev) via the Helm chart (all 7 enabled by
# default). Requires `helm` in PATH.
if command -v helm &>/dev/null && [[ -d "$DC_OPERATOR_ROOT/helm/platform-feature-crds" ]]; then
  helm template pf "$DC_OPERATOR_ROOT/helm/platform-feature-crds" | kubectl apply -f -
else
  # Fallback: only RealtimeChannel is a standalone CRD. The other informers will
  # 404 and may crash the operator — install helm to exercise the full set.
  echo "WARN: helm not found — applying only the RealtimeChannel CRD." >&2
  kubectl apply -f "$CRD_SCHEMA"
fi

# Workload CRDs (distributed-core.dev) — plain CRD manifests under kustomize base.
for f in "$DC_OPERATOR_ROOT"/deploy/kustomize/base/crds/*.yaml; do
  [[ -f "$f" ]] || continue
  # Only apply files that are actually CustomResourceDefinitions.
  grep -q '^kind: CustomResourceDefinition' "$f" && kubectl apply -f "$f"
done

# Wait for the RealtimeChannel CRD to be Established before the operator's
# informer tries to list it (avoids a startup race on a fresh cluster).
kubectl wait --for=condition=Established \
  crd/realtimechannels.platform.connorhoehn.dev --timeout=60s

# Create the operator's own namespace. The workload/application/scalingpolicy/
# resourceclaim informers are scoped to OPERATOR_NAMESPACE (default
# "distributed-core"). Listing CRs in a namespace that does not exist makes the
# apiserver reject the burst of watch requests (404 → retry storm → HTTP 429),
# and the unhandled rejection crashes the operator. Creating the namespace gives
# those informers a valid target so they stay idle instead of erroring.
kubectl create namespace distributed-core 2>/dev/null \
  || echo "namespace distributed-core already exists"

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
