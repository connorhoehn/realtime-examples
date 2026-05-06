#!/usr/bin/env bash
# Seed the ingest subsystem with mock sources and items so the UI has
# realistic data to render (instead of "No recent activity" everywhere).
#
# Idempotent: each PutItem either creates or replaces the row by PK.
# Run it as many times as you want; rows reset to the canned state.
#
# Usage:
#   ./scripts/seed-ingest-mocks.sh
#   DYNAMODB_ENDPOINT=http://localhost:18000 ./scripts/seed-ingest-mocks.sh
set -euo pipefail

DDB_ENDPOINT="${DYNAMODB_ENDPOINT:-http://localhost:18000}"
EP="--endpoint-url ${DDB_ENDPOINT} --region us-east-1"
PREFIX="${DDB_TABLE_PREFIX:-}"

NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
ONE_HOUR_AGO="$(date -u -v-1H +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '1 hour ago' +%Y-%m-%dT%H:%M:%SZ)"
ONE_DAY_AGO="$(date -u -v-1d +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '1 day ago' +%Y-%m-%dT%H:%M:%SZ)"
THREE_DAYS_AGO="$(date -u -v-3d +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '3 days ago' +%Y-%m-%dT%H:%M:%SZ)"
SEVEN_DAYS_AGO="$(date -u -v-7d +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '7 days ago' +%Y-%m-%dT%H:%M:%SZ)"

echo "Seeding mock ingest sources + items into ${DDB_ENDPOINT}"
echo "  prefix=\"${PREFIX}\"  now=${NOW}"
echo

# ─── Sources ──────────────────────────────────────────────────────────
put_source() {
  local item="$1"
  aws dynamodb put-item $EP --table-name "${PREFIX}ingest-sources" --item "$item" >/dev/null
  echo "  ✓ source: $(jq -r '.sourceId.S + " (" + .name.S + ", " + .type.S + ", " + .status.S + ")"' <<<"$item")"
}

put_item() {
  local item="$1"
  aws dynamodb put-item $EP --table-name "${PREFIX}ingest-items" --item "$item" >/dev/null
  echo "  ✓ item:   $(jq -r '.ingestId.S[0:8] + "… " + .status.S + " " + .filePath.S' <<<"$item")"
}

# 1. Local filesystem source — active, scheduled, healthy stats
put_source "$(cat <<JSON
{
  "sourceId": {"S": "src-local-research"},
  "name": {"S": "Research Notes (local)"},
  "type": {"S": "local"},
  "config": {"M": {"path": {"S": "/Users/demo/research"}, "extensions": {"L": [{"S": "md"}, {"S": "txt"}]}}},
  "syncSchedule": {"S": "0 */15 * * * *"},
  "mappingRules": {"L": []},
  "defaultPipelineId": {"NULL": true},
  "status": {"S": "active"},
  "lastSyncAt": {"S": "${ONE_HOUR_AGO}"},
  "lastSyncStats": {"M": {"filesFound": {"N": "127"}, "filesNew": {"N": "8"}, "filesUpdated": {"N": "3"}, "filesSkipped": {"N": "116"}, "errors": {"N": "0"}, "durationMs": {"N": "1842"}}},
  "createdAt": {"S": "${SEVEN_DAYS_AGO}"},
  "updatedAt": {"S": "${ONE_HOUR_AGO}"}
}
JSON
)"

# 2. S3 source — active, scheduled, large dataset
put_source "$(cat <<JSON
{
  "sourceId": {"S": "src-s3-reports"},
  "name": {"S": "Quarterly Reports (S3)"},
  "type": {"S": "s3"},
  "config": {"M": {"bucket": {"S": "acme-quarterly-reports"}, "prefix": {"S": "2026/"}, "region": {"S": "us-east-1"}}},
  "syncSchedule": {"S": "0 0 */6 * * *"},
  "mappingRules": {"L": []},
  "defaultPipelineId": {"S": "pipeline-doc-summary"},
  "status": {"S": "active"},
  "lastSyncAt": {"S": "${ONE_HOUR_AGO}"},
  "lastSyncStats": {"M": {"filesFound": {"N": "843"}, "filesNew": {"N": "12"}, "filesUpdated": {"N": "0"}, "filesSkipped": {"N": "831"}, "errors": {"N": "0"}, "durationMs": {"N": "8421"}}},
  "createdAt": {"S": "${THREE_DAYS_AGO}"},
  "updatedAt": {"S": "${ONE_HOUR_AGO}"}
}
JSON
)"

# 3. Google Drive — paused (operator turned off)
put_source "$(cat <<JSON
{
  "sourceId": {"S": "src-gdrive-team"},
  "name": {"S": "Team Drive — Engineering"},
  "type": {"S": "google-drive"},
  "config": {"M": {"folderId": {"S": "1A2bC3dEfGhIjKlMnOpQ"}, "recursive": {"BOOL": true}}},
  "syncSchedule": {"S": "0 */30 * * * *"},
  "mappingRules": {"L": []},
  "defaultPipelineId": {"NULL": true},
  "status": {"S": "paused"},
  "lastSyncAt": {"S": "${ONE_DAY_AGO}"},
  "lastSyncStats": {"M": {"filesFound": {"N": "412"}, "filesNew": {"N": "0"}, "filesUpdated": {"N": "0"}, "filesSkipped": {"N": "412"}, "errors": {"N": "0"}, "durationMs": {"N": "5240"}}},
  "createdAt": {"S": "${SEVEN_DAYS_AGO}"},
  "updatedAt": {"S": "${ONE_DAY_AGO}"}
}
JSON
)"

# 4. SharePoint — errored on last sync
put_source "$(cat <<JSON
{
  "sourceId": {"S": "src-sharepoint-policy"},
  "name": {"S": "Policy Documents (SharePoint)"},
  "type": {"S": "sharepoint"},
  "config": {"M": {"siteUrl": {"S": "https://acme.sharepoint.com/sites/policy"}, "library": {"S": "Documents"}}},
  "syncSchedule": {"S": "0 0 */12 * * *"},
  "mappingRules": {"L": []},
  "defaultPipelineId": {"NULL": true},
  "status": {"S": "error"},
  "lastSyncAt": {"S": "${ONE_DAY_AGO}"},
  "lastSyncStats": {"M": {"filesFound": {"N": "0"}, "filesNew": {"N": "0"}, "filesUpdated": {"N": "0"}, "filesSkipped": {"N": "0"}, "errors": {"N": "1"}, "durationMs": {"N": "12000"}}},
  "createdAt": {"S": "${SEVEN_DAYS_AGO}"},
  "updatedAt": {"S": "${ONE_DAY_AGO}"}
}
JSON
)"

# 5. Webhook — manual-only, push-based
put_source "$(cat <<JSON
{
  "sourceId": {"S": "src-webhook-uploads"},
  "name": {"S": "User Uploads (Webhook)"},
  "type": {"S": "webhook"},
  "config": {"M": {"endpoint": {"S": "/api/ingest/webhook/uploads"}, "secret": {"S": "redacted-***"}}},
  "syncSchedule": {"NULL": true},
  "mappingRules": {"L": []},
  "defaultPipelineId": {"S": "pipeline-doc-summary"},
  "status": {"S": "active"},
  "lastSyncAt": {"S": "${NOW}"},
  "lastSyncStats": {"M": {"filesFound": {"N": "3"}, "filesNew": {"N": "3"}, "filesUpdated": {"N": "0"}, "filesSkipped": {"N": "0"}, "errors": {"N": "0"}, "durationMs": {"N": "412"}}},
  "createdAt": {"S": "${THREE_DAYS_AGO}"},
  "updatedAt": {"S": "${NOW}"}
}
JSON
)"

echo
echo "Seeding mock items..."

# ─── Ingest items ──────────────────────────────────────────────────────
# Mix of statuses, sources, and ages so the dashboard's "in queue",
# "completed (24h)", "errors" cards all show non-zero numbers.

# Done items (counted in completed-24h)
for i in 1 2 3 4 5 6 7 8; do
  put_item "$(cat <<JSON
{
  "ingestId": {"S": "ing-done-$(printf '%02d' $i)"},
  "sourceId": {"S": "src-local-research"},
  "filePath": {"S": "/Users/demo/research/notes-2026-w$(printf '%02d' $i).md"},
  "fileHash": {"S": "sha256:$(printf '%064d' $i)"},
  "mimeType": {"S": "text/markdown"},
  "fileSize": {"N": "$((1024 * (i + 5)))"},
  "status": {"S": "done"},
  "mappedTypeId": {"S": "doctype-research-note"},
  "mappingConfidence": {"N": "0.95"},
  "mappingMethod": {"S": "rule"},
  "documentId": {"S": "doc-$(printf '%08d' $i)"},
  "pipelineRunId": {"NULL": true},
  "error": {"NULL": true},
  "attempts": {"N": "1"},
  "createdAt": {"S": "${ONE_HOUR_AGO}"},
  "updatedAt": {"S": "${ONE_HOUR_AGO}"}
}
JSON
)"
done

# S3 reports — done
for i in 1 2 3 4; do
  put_item "$(cat <<JSON
{
  "ingestId": {"S": "ing-s3-$(printf '%02d' $i)"},
  "sourceId": {"S": "src-s3-reports"},
  "filePath": {"S": "s3://acme-quarterly-reports/2026/Q$(((i-1)%4+1))/financial-overview.pdf"},
  "fileHash": {"S": "sha256:s3$(printf '%062d' $i)"},
  "mimeType": {"S": "application/pdf"},
  "fileSize": {"N": "$((104857 + i * 10000))"},
  "status": {"S": "done"},
  "mappedTypeId": {"S": "doctype-financial-report"},
  "mappingConfidence": {"N": "0.88"},
  "mappingMethod": {"S": "llm-match"},
  "documentId": {"S": "doc-fin-$(printf '%04d' $i)"},
  "pipelineRunId": {"S": "run-fin-$(printf '%04d' $i)"},
  "error": {"NULL": true},
  "attempts": {"N": "1"},
  "createdAt": {"S": "${ONE_HOUR_AGO}"},
  "updatedAt": {"S": "${ONE_HOUR_AGO}"}
}
JSON
)"
done

# In-progress items (counted in "in queue")
for i in 1 2 3; do
  STATUS_LIST=("queued" "mapping" "materializing")
  STATUS="${STATUS_LIST[$((i-1))]}"
  put_item "$(cat <<JSON
{
  "ingestId": {"S": "ing-inflight-$(printf '%02d' $i)"},
  "sourceId": {"S": "src-webhook-uploads"},
  "filePath": {"S": "/uploads/incoming-$(printf '%03d' $i).docx"},
  "fileHash": {"S": "sha256:wh$(printf '%062d' $i)"},
  "mimeType": {"S": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"},
  "fileSize": {"N": "$((20480 + i * 1000))"},
  "status": {"S": "${STATUS}"},
  "mappedTypeId": {"NULL": true},
  "mappingConfidence": {"NULL": true},
  "mappingMethod": {"NULL": true},
  "documentId": {"NULL": true},
  "pipelineRunId": {"NULL": true},
  "error": {"NULL": true},
  "attempts": {"N": "1"},
  "createdAt": {"S": "${NOW}"},
  "updatedAt": {"S": "${NOW}"}
}
JSON
)"
done

# Failed items (counted in "errors")
for i in 1 2; do
  ERR_LIST=("Mapping failed: no rule matched and LLM returned low confidence (0.31)" "Source unreachable: SharePoint returned 401 Unauthorized")
  SRC_LIST=("src-local-research" "src-sharepoint-policy")
  put_item "$(cat <<JSON
{
  "ingestId": {"S": "ing-failed-$(printf '%02d' $i)"},
  "sourceId": {"S": "${SRC_LIST[$((i-1))]}"},
  "filePath": {"S": "/path/to/problem-file-$(printf '%02d' $i).bin"},
  "fileHash": {"S": "sha256:fail$(printf '%060d' $i)"},
  "mimeType": {"S": "application/octet-stream"},
  "fileSize": {"N": "$((1024 * 100))"},
  "status": {"S": "failed"},
  "mappedTypeId": {"NULL": true},
  "mappingConfidence": {"NULL": true},
  "mappingMethod": {"NULL": true},
  "documentId": {"NULL": true},
  "pipelineRunId": {"NULL": true},
  "error": {"S": "${ERR_LIST[$((i-1))]}"},
  "attempts": {"N": "3"},
  "createdAt": {"S": "${ONE_DAY_AGO}"},
  "updatedAt": {"S": "${ONE_HOUR_AGO}"}
}
JSON
)"
done

echo
echo "Done. Refresh /ingest to see the data."
