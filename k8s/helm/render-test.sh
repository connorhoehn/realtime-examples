#!/usr/bin/env bash
# Renders the chart with every values-eks-*.yaml overlay and asserts the output
# is production (NODE_ENV: production) and never carries INSECURE_DEV_MODE.
# Skips with a notice when helm is not installed.
set -euo pipefail
cd "$(dirname "$0")/realtime-examples"
if ! command -v helm >/dev/null 2>&1; then
  echo "helm not found; skipping the chart render test"
  exit 0
fi
fail=0
for f in values-eks-*.yaml; do
  out="$(helm template r . -f "$f")"
  if ! grep -Eq 'NODE_ENV: "?production"?' <<<"$out"; then
    echo "FAIL $f: no NODE_ENV production in the render"; fail=1
  fi
  if grep -q 'INSECURE_DEV_MODE' <<<"$out"; then
    echo "FAIL $f: render contains INSECURE_DEV_MODE"; fail=1
  fi
  echo "ok   $f"
done
exit $fail
