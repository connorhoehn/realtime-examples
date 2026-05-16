#!/usr/bin/env bash
# scripts/contract-test.sh
#
# Verifies contracts/produced.snapshot.json is in sync with current declarations.
# Exits 0 if in sync, 1 if drift detected.
#
# Usage:
#   bash scripts/contract-test.sh            # check mode
#   bash scripts/contract-test.sh --update   # regenerate and commit the snapshot

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SNAPSHOT="${REPO_ROOT}/contracts/produced.snapshot.json"
GENERATOR="${REPO_ROOT}/scripts/generate-produced-snapshot.mjs"

if [[ "${1:-}" == "--update" ]]; then
  node "${GENERATOR}"
  echo "✓ contracts/produced.snapshot.json updated — stage and commit the result."
  exit 0
fi

if [[ ! -f "${SNAPSHOT}" ]]; then
  echo "✗ contracts/produced.snapshot.json not found." >&2
  echo "  Run: bash scripts/contract-test.sh --update" >&2
  exit 1
fi

# Save a copy of the committed snapshot before regenerating.
SAVED="$(mktemp /tmp/produced.snapshot.saved.XXXXXX.json)"
cp "${SNAPSHOT}" "${SAVED}"

# Regenerate in place.
node "${GENERATOR}" > /dev/null

# Compare.
if diff -q "${SAVED}" "${SNAPSHOT}" > /dev/null 2>&1; then
  echo "✓ contracts/produced.snapshot.json is in sync ($(node -e "console.log(JSON.parse(require('fs').readFileSync('${SNAPSHOT}','utf8'))._meta.count)") produced events)."
  rm -f "${SAVED}"
  exit 0
else
  echo "✗ contracts/produced.snapshot.json is out of sync with current declarations." >&2
  echo "" >&2
  diff "${SAVED}" "${SNAPSHOT}" >&2 || true
  echo "" >&2
  echo "  Run: bash scripts/contract-test.sh --update  to regenerate." >&2
  # Restore committed state.
  cp "${SAVED}" "${SNAPSHOT}"
  rm -f "${SAVED}"
  exit 1
fi
