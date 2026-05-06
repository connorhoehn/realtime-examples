#!/usr/bin/env bash
# One-shot bootstrap: from a fresh DDB-local instance to a full demo dataset.
#
# Sequence (each step is idempotent — safe to re-run):
#   1. setup-dynamodb.sh           — creates every table the platform needs
#   2. seed-doctypes.sh            — 4 canonical DocTypes (research, financial, policy, feedback)
#   3. seed-pipelines.sh           — 4 pipeline definitions with real trigger nodes
#   4. seed-ingest-mocks.sh        — 5 ingest sources + ~17 ingest items (already exists)
#   5. seed-fake-content.sh        — N typed documents in the canonical store (default 20)
#
# Pointing at a non-default DDB endpoint:
#   DDB-local on host (Tilt's port-forward, default for the seeders):
#     ./scripts/seed-all.sh
#
#   DDB-local in-cluster (matches setup-dynamodb's default):
#     DYNAMODB_ENDPOINT=http://localhost:8000 ./scripts/seed-all.sh
#
#   Custom port (e.g. project-isolated cluster):
#     DYNAMODB_ENDPOINT=http://localhost:18001 ./scripts/seed-all.sh
#
#   With a table prefix (multi-project shared cluster):
#     DDB_TABLE_PREFIX=wsg- ./scripts/seed-all.sh
#
#   How much fake content to generate:
#     FAKE_CONTENT_COUNT=50 ./scripts/seed-all.sh
#
# Note: setup-dynamodb.sh defaults to http://localhost:8000 while the seeders
# default to http://localhost:18000. If you set DYNAMODB_ENDPOINT, it applies
# to every step. If you don't, each step uses its own historical default —
# which is what Tilt expects for local-dev (tables created in-cluster, seeders
# called via the port-forward).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FAKE_COUNT="${FAKE_CONTENT_COUNT:-20}"

echo "==> Step 1/5: setup-dynamodb.sh"
"${SCRIPT_DIR}/setup-dynamodb.sh"
echo

echo "==> Step 2/5: seed-doctypes.sh"
"${SCRIPT_DIR}/seed-doctypes.sh"
echo

echo "==> Step 3/5: seed-pipelines.sh"
"${SCRIPT_DIR}/seed-pipelines.sh"
echo

echo "==> Step 4/5: seed-ingest-mocks.sh"
"${SCRIPT_DIR}/seed-ingest-mocks.sh"
echo

echo "==> Step 5/5: seed-fake-content.sh ${FAKE_COUNT}"
"${SCRIPT_DIR}/seed-fake-content.sh" "${FAKE_COUNT}"
echo

echo "All seed scripts completed. Refresh the operator UI to see the demo data."
