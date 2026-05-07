#!/usr/bin/env bash
set -euo pipefail

echo "==> Deleting namespace wsg-test..."
kubectl delete namespace wsg-test

echo "==> Done. Namespace wsg-test removed."
