#!/usr/bin/env bash
set -euo pipefail
# Tilt and seed-all share the same schema-checked bootstrap as Compose.
# DYNAMODB_ENDPOINTS accepts comma-separated local stores; DDB_TABLE_PREFIX
# isolates table names. No errors are suppressed and existing data is retained.
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec node "${SCRIPT_DIR}/init-dynamodb.cjs" "$@"
