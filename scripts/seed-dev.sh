#!/usr/bin/env bash
# seed-dev.sh — Populate a fresh local dev environment with demo data.
#
# Run once after `docker compose up` (or after `./scripts/seed-all.sh`).
# Idempotent: every write uses PutItem / conditional-check so re-running is safe.
#
# What gets created:
#   • 1 ChatRoom       — channel: chat:demo-room, 3 seed messages in DDB
#   • 1 PresenceGroup  — same channel (ephemeral note; presence is in-memory)
#   • 1 CollabDoc      — metadata row in crdt-documents, channel: docs:demo-doc
#   • 1 Pipeline       — hello-pipeline (Trigger → log → log) in pipeline-definitions
#   • 1 VideoHangout   — ready config row in document-video-sessions
#
# Environment variables (all optional — defaults match Tilt local-dev):
#   DYNAMODB_ENDPOINT   DDB-local URL          (default: http://localhost:18000)
#   DDB_TABLE_PREFIX    Table name prefix       (default: "")
#   SEED_USER_ID        Owner/creator user id   (default: demo-user)
#   PIPELINE_OWNER_USER_ID  Pipeline owner user id (overrides SEED_USER_ID for pipelines)
#
# Usage:
#   ./scripts/seed-dev.sh
#   DYNAMODB_ENDPOINT=http://localhost:8000 ./scripts/seed-dev.sh
#   DDB_TABLE_PREFIX=wsg- ./scripts/seed-dev.sh
#   ./scripts/seed-dev.sh --help

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── --help ────────────────────────────────────────────────────────────────────
if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  # Print the header block (lines 2..N that start with '#', stop at first blank or non-comment)
  awk 'NR==1{next} /^#/{print substr($0,3)} /^[^#]/{exit}' "$0"
  exit 0
fi

# ── Configuration ─────────────────────────────────────────────────────────────
DDB_ENDPOINT="${DYNAMODB_ENDPOINT:-http://localhost:18000}"
EP="--endpoint-url ${DDB_ENDPOINT} --region us-east-1"
PREFIX="${DDB_TABLE_PREFIX:-}"
USER_ID="${SEED_USER_ID:-demo-user}"
PIPELINE_OWNER="${PIPELINE_OWNER_USER_ID:-${USER_ID}}"

NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
# TTL: 90 days from now (epoch seconds)
TTL_90D="$(( $(date +%s) + 90 * 24 * 3600 ))"

echo "=========================================="
echo "  seed-dev.sh — local dev demo data"
echo "=========================================="
echo "  DDB endpoint : ${DDB_ENDPOINT}"
echo "  Table prefix : \"${PREFIX}\""
echo "  User id      : ${USER_ID}"
echo "  Pipeline owner: ${PIPELINE_OWNER}"
echo "  Timestamp    : ${NOW}"
echo

# ── Helpers ───────────────────────────────────────────────────────────────────

# Recursive JSON → DynamoDB AttributeValue marshaller.
# Identical to the marshaller in seed-pipelines.sh / seed-doctypes.sh.
marshal() {
  printf '%s' "$1" | jq -c '
    def marshal:
      if type == "string" then {S: .}
      elif type == "number" then {N: (tostring)}
      elif type == "boolean" then {BOOL: .}
      elif type == "null" then {NULL: true}
      elif type == "array" then {L: (map(marshal))}
      elif type == "object" then {M: (with_entries(.value |= marshal))}
      else {S: (tostring)} end;
    with_entries(.value |= marshal)
  '
}

ddb_put() {
  local table="$1"
  local item_json="$2"
  aws dynamodb put-item $EP \
    --table-name "${PREFIX}${table}" \
    --item "$(marshal "$item_json")" \
    >/dev/null
}

# ── Step 1: ChatRoom — seed messages into chat-messages ───────────────────────
echo "==> [1/5] ChatRoom: chat:demo-room"

CHAT_CHANNEL="chat:demo-room"

MESSAGES=(
  "Welcome to the demo room! This channel is pre-seeded for local development."
  "You can send messages from the chat panel, or via REST: POST /api/channels/chat:demo-room/messages"
  "The collab doc at docs:demo-doc is also ready — open it in two tabs to see real-time CRDT sync."
)
MSG_IDS=("seed-msg-0001" "seed-msg-0002" "seed-msg-0003")

for i in "${!MESSAGES[@]}"; do
  MSG_ID="${MSG_IDS[$i]}"
  MSG_TEXT="${MESSAGES[$i]}"
  MSG_ITEM="$(jq -nc \
    --arg channel  "$CHAT_CHANNEL" \
    --arg msgId    "$MSG_ID" \
    --arg clientId "seed-bot" \
    --arg message  "$MSG_TEXT" \
    --arg ts       "$NOW" \
    --argjson ttl  "$TTL_90D" \
    '{
      channelId: $channel,
      messageId: $msgId,
      clientId:  $clientId,
      message:   $message,
      timestamp: $ts,
      metadata:  "{\"bot\":true}",
      ttl:       $ttl
    }')"
  ddb_put "chat-messages" "$MSG_ITEM"
  echo "  ✓ message ${MSG_ID}"
done

echo

# ── Step 2: PresenceGroup — ephemeral notice ───────────────────────────────────
echo "==> [2/5] PresenceGroup: chat:demo-room"
echo "  (Presence state is in-memory on the gateway — nothing persisted.)"
echo "  When a user connects to WS channel \"${CHAT_CHANNEL}\", they'll appear"
echo "  in the presence list automatically. No DDB row needed."
echo

# ── Step 3: CollaborativeDocument — metadata row in crdt-documents ────────────
echo "==> [3/5] CollaborativeDocument: docs:demo-doc"

DOC_ID="demo-doc"
DOC_ITEM="$(jq -nc \
  --arg docId   "$DOC_ID" \
  --arg title   "Demo Collaborative Document" \
  --arg type    "meeting" \
  --arg status  "published" \
  --arg desc    "Seeded demo document — open in two browser tabs to see real-time CRDT sync." \
  --arg owner   "$USER_ID" \
  --arg now     "$NOW" \
  '{
    documentId:  $docId,
    title:       $title,
    type:        $type,
    status:      $status,
    description: $desc,
    createdBy:   $owner,
    createdAt:   $now,
    updatedAt:   $now
  }')"
ddb_put "crdt-documents" "$DOC_ITEM"
echo "  ✓ crdt-documents: ${DOC_ID} (title=\"Demo Collaborative Document\")"
echo

# ── Step 4: AgenticPipeline — hello-pipeline in pipeline-definitions ──────────
echo "==> [4/5] AgenticPipeline: hello-pipeline"

HELLO_PIPELINE_DEF="$(cat "${SCRIPT_DIR}/seed/hello-pipeline.json")"
# Stamp createdAt/updatedAt/createdBy at seed time so the UI shows a real date.
HELLO_PIPELINE_DEF="$(printf '%s' "$HELLO_PIPELINE_DEF" | jq \
  --arg now  "$NOW" \
  --arg user "$PIPELINE_OWNER" \
  '. + {createdAt: $now, updatedAt: $now, createdBy: $user}')"

PIPELINE_ITEM="$(jq -nc \
  --arg userId     "$PIPELINE_OWNER" \
  --arg pipelineId "hello-pipeline" \
  --arg now        "$NOW" \
  --argjson def    "$HELLO_PIPELINE_DEF" \
  '{userId: $userId, pipelineId: $pipelineId, definition: $def, updatedAt: $now}')"
ddb_put "pipeline-definitions" "$PIPELINE_ITEM"
echo "  ✓ pipeline-definitions: hello-pipeline (userId=${PIPELINE_OWNER})"
echo

# ── Step 5: VideoHangout config — document-video-sessions ────────────────────
echo "==> [5/5] VideoHangout config: demo-doc / hangout-demo-0001"

HANGOUT_ITEM="$(jq -nc \
  --arg docId     "$DOC_ID" \
  --arg sessionId "hangout-demo-0001" \
  --arg lobby     "Demo Hangout Room" \
  --arg status    "ready" \
  --arg creator   "seed-bot" \
  --arg now       "$NOW" \
  '{
    documentId: $docId,
    sessionId:  $sessionId,
    lobbyName:  $lobby,
    status:     $status,
    createdBy:  $creator,
    createdAt:  $now,
    updatedAt:  $now
  }')"
ddb_put "document-video-sessions" "$HANGOUT_ITEM"
echo "  ✓ document-video-sessions: hangout-demo-0001 (status=ready)"
echo

# ── Done ──────────────────────────────────────────────────────────────────────
echo "=========================================="
echo "  All demo data seeded successfully."
echo "=========================================="
echo
echo "  Chat room      : ${CHAT_CHANNEL}  (3 seed messages)"
echo "  Collab doc     : docs:demo-doc    (crdt-documents row)"
echo "  Pipeline       : hello-pipeline   (pipeline-definitions)"
echo "  Hangout config : hangout-demo-0001 (document-video-sessions)"
echo
echo "  Open http://localhost:15174 and explore."
echo "  Run this script again at any time to reset to the initial seed state."
