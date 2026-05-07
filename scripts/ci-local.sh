#!/usr/bin/env bash
set -euo pipefail

echo "=== Frontend: typecheck ==="
(cd frontend && npm ci && npx tsc --noEmit)

echo "=== Gateway: syntax check ==="
npm ci && node --check src/server.js

echo "=== Docker: gateway build ==="
docker build -t gateway:test .

echo "✅ All CI checks passed"
