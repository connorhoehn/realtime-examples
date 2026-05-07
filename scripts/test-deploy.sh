#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "==> Building Docker images..."

echo "  Building platform-api:latest..."
docker build -t platform-api:latest "$PROJECT_ROOT/../platform-api"

echo "  Building websocket-gateway:latest..."
docker build -t websocket-gateway:latest "$PROJECT_ROOT"

echo ""
echo "==> Applying Kubernetes manifests to namespace wsg-test..."
kubectl apply -k "$PROJECT_ROOT/k8s/test/"

echo ""
echo "==> Waiting for rollouts..."

echo "  Waiting for redis..."
kubectl -n wsg-test rollout status deployment/redis --timeout=60s

echo "  Waiting for dynamodb-local..."
kubectl -n wsg-test rollout status deployment/dynamodb-local --timeout=60s

echo "  Waiting for platform-api..."
kubectl -n wsg-test rollout status deployment/platform-api --timeout=60s

echo "  Waiting for gateway..."
kubectl -n wsg-test rollout status deployment/gateway --timeout=60s

echo ""
echo "==> Pod status:"
kubectl -n wsg-test get pods

echo ""
echo "==> Starting port-forwards (background)..."
kubectl -n wsg-test port-forward svc/platform-api 3001:3001 &
PF_PLATFORM_PID=$!
kubectl -n wsg-test port-forward svc/gateway 8080:8080 &
PF_GATEWAY_PID=$!

# Give port-forwards a moment to establish
sleep 2

echo ""
echo "============================================"
echo "  SUCCESS - wsg-test namespace is running"
echo "============================================"
echo ""
echo "  Platform API:  http://localhost:3001"
echo "  Gateway:       http://localhost:8080"
echo ""
echo "  Port-forward PIDs: platform-api=$PF_PLATFORM_PID, gateway=$PF_GATEWAY_PID"
echo "  To stop: kill $PF_PLATFORM_PID $PF_GATEWAY_PID"
echo "  To teardown: ./scripts/test-teardown.sh"
echo ""
