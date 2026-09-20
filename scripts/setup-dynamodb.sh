#!/usr/bin/env bash
set -euo pipefail

# DynamoDB table setup for local development.
# Called by Tilt's dynamodb-setup resource after DynamoDB-local is ready.

sleep 3

# There are TWO DynamoDB-compatible stores in local dev, and tables must
# exist in BOTH: DynamoDB-local (Tiltfile HOST_PORT_DYNAMODB, :18000) and
# managed-nosql-store (HOST_PORT_MNS, :18001). platform-api reads MNS —
# LOCAL_DDB_ENDPOINT wins over DYNAMODB_ENDPOINT in lib/aws-clients.ts —
# so seeding only :18000 leaves platform-api pointed at a store with no
# tables. That has bitten this project repeatedly, most recently by
# dropping a recordings GSI on a fresh `tilt up` while the hand-created
# one made it look fixed.
#
# DYNAMODB_ENDPOINTS (plural) takes a comma-separated list and seeds each
# in turn. DYNAMODB_ENDPOINT (singular) still works for a caller that
# genuinely wants one store.
DDB_ENDPOINTS="${DYNAMODB_ENDPOINTS:-${DYNAMODB_ENDPOINT:-http://localhost:8000}}"

if [[ "${DDB_ENDPOINTS}" == *,* ]]; then
  IFS=',' read -ra _ddb_eps <<< "${DDB_ENDPOINTS}"
  for _ddb_ep in "${_ddb_eps[@]}"; do
    _ddb_ep="$(echo "${_ddb_ep}" | tr -d '[:space:]')"
    [ -n "${_ddb_ep}" ] || continue
    echo "=== seeding ${_ddb_ep} ==="
    # Re-enter with a single endpoint so the table definitions below stay
    # written once. Unset the plural to avoid recursing forever.
    DYNAMODB_ENDPOINTS='' DYNAMODB_ENDPOINT="${_ddb_ep}" "$0" "$@"
  done
  exit 0
fi

DDB_ENDPOINT="${DDB_ENDPOINTS}"
EP="--endpoint-url ${DDB_ENDPOINT} --region us-east-1"
PREFIX="${DDB_TABLE_PREFIX:-}"

ct() {
  aws dynamodb create-table --billing-mode PAY_PER_REQUEST $EP "$@" 2>/dev/null || true
}

# Add one GSI to an EXISTING table. create-table never runs twice, so a table
# seeded before an index was declared would silently keep the old shape and
# every query against the new index would 500. Idempotent: already-present and
# table-absent are both fine.
#   add_gsi <table> <hashAttr> <indexName> [rangeAttr]
add_gsi() {
  local table="$1" hash_attr="$2" index="$3" range_attr="${4:-}"
  aws dynamodb describe-table --table-name "$table" $EP >/dev/null 2>&1 || return 0
  if aws dynamodb describe-table --table-name "$table" $EP 2>/dev/null \
       | grep -q "\"$index\""; then
    return 0
  fi
  local attrs="AttributeName=${hash_attr},AttributeType=S"
  local keys="{\"AttributeName\":\"${hash_attr}\",\"KeyType\":\"HASH\"}"
  if [ -n "$range_attr" ]; then
    attrs="${attrs} AttributeName=${range_attr},AttributeType=S"
    keys="${keys},{\"AttributeName\":\"${range_attr}\",\"KeyType\":\"RANGE\"}"
  fi
  echo "  + ${table}.${index}"
  aws dynamodb update-table --table-name "$table" $EP \
    --attribute-definitions ${attrs} \
    --global-secondary-index-updates "[{\"Create\":{\"IndexName\":\"${index}\",\"KeySchema\":[${keys}],\"Projection\":{\"ProjectionType\":\"ALL\"}}}]" \
    >/dev/null 2>&1 || true
}

# Gateway CRDT table
ct --table-name "${PREFIX}crdt-snapshots" \
   --attribute-definitions AttributeName=documentId,AttributeType=S AttributeName=timestamp,AttributeType=N \
   --key-schema AttributeName=documentId,KeyType=HASH AttributeName=timestamp,KeyType=RANGE

# Social API tables
ct --table-name "${PREFIX}social-profiles" \
   --attribute-definitions AttributeName=userId,AttributeType=S \
   --key-schema AttributeName=userId,KeyType=HASH

ct --table-name "${PREFIX}social-relationships" \
   --attribute-definitions AttributeName=followerId,AttributeType=S AttributeName=followeeId,AttributeType=S \
   --key-schema AttributeName=followerId,KeyType=HASH AttributeName=followeeId,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"followeeId-followerId-index","KeySchema":[{"AttributeName":"followeeId","KeyType":"HASH"},{"AttributeName":"followerId","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

ct --table-name "${PREFIX}social-outbox" \
   --attribute-definitions AttributeName=outboxId,AttributeType=S AttributeName=status,AttributeType=S AttributeName=createdAt,AttributeType=S \
   --key-schema AttributeName=outboxId,KeyType=HASH \
   --global-secondary-indexes '[{"IndexName":"status-index","KeySchema":[{"AttributeName":"status","KeyType":"HASH"},{"AttributeName":"createdAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

ct --table-name "${PREFIX}social-rooms" \
   --attribute-definitions AttributeName=roomId,AttributeType=S \
   --key-schema AttributeName=roomId,KeyType=HASH

ct --table-name "${PREFIX}social-room-members" \
   --attribute-definitions AttributeName=roomId,AttributeType=S AttributeName=userId,AttributeType=S \
   --key-schema AttributeName=roomId,KeyType=HASH AttributeName=userId,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"userId-roomId-index","KeySchema":[{"AttributeName":"userId","KeyType":"HASH"},{"AttributeName":"roomId","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

ct --table-name "${PREFIX}social-groups" \
   --attribute-definitions AttributeName=groupId,AttributeType=S \
   --key-schema AttributeName=groupId,KeyType=HASH

ct --table-name "${PREFIX}social-group-members" \
   --attribute-definitions AttributeName=groupId,AttributeType=S AttributeName=userId,AttributeType=S \
   --key-schema AttributeName=groupId,KeyType=HASH AttributeName=userId,KeyType=RANGE

ct --table-name "${PREFIX}social-posts" \
   --attribute-definitions AttributeName=roomId,AttributeType=S AttributeName=postId,AttributeType=S AttributeName=authorId,AttributeType=S \
   --key-schema AttributeName=roomId,KeyType=HASH AttributeName=postId,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"authorId-postId-index","KeySchema":[{"AttributeName":"authorId","KeyType":"HASH"},{"AttributeName":"postId","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

ct --table-name "${PREFIX}social-comments" \
   --attribute-definitions AttributeName=postId,AttributeType=S AttributeName=commentId,AttributeType=S \
   --key-schema AttributeName=postId,KeyType=HASH AttributeName=commentId,KeyType=RANGE

ct --table-name "${PREFIX}social-likes" \
   --attribute-definitions AttributeName=targetId,AttributeType=S AttributeName=userId,AttributeType=S \
   --key-schema AttributeName=targetId,KeyType=HASH AttributeName=userId,KeyType=RANGE

ct --table-name "${PREFIX}user-activity" \
   --attribute-definitions AttributeName=userId,AttributeType=S AttributeName=timestamp,AttributeType=S \
   --key-schema AttributeName=userId,KeyType=HASH AttributeName=timestamp,KeyType=RANGE

ct --table-name "${PREFIX}crdt-documents" \
   --attribute-definitions AttributeName=documentId,AttributeType=S \
   --key-schema AttributeName=documentId,KeyType=HASH

ct --table-name "${PREFIX}chat-messages" \
   --attribute-definitions AttributeName=channelId,AttributeType=S AttributeName=messageId,AttributeType=S \
   --key-schema AttributeName=channelId,KeyType=HASH AttributeName=messageId,KeyType=RANGE

# Chat channel membership — who is in a channel and from when they may read
# it (realtime-modules ChatMembershipStore; gateway DdbChatMembershipStore).
# One row per (channel, userId): role owner|member, addedBy, addedAt,
# historyFrom (ISO floor on readable history; absent = all), removedAt
# (absent while active). A channel with no rows is open. No TTL.
ct --table-name "${PREFIX}chat-members" \
   --attribute-definitions AttributeName=channel,AttributeType=S AttributeName=userId,AttributeType=S \
   --key-schema AttributeName=channel,KeyType=HASH AttributeName=userId,KeyType=RANGE

# Chat read receipts — how far each person has read each channel
# (realtime-modules ChatReadReceiptStore; gateway DdbChatReadReceiptsStore).
# One row per (channel, userId): readAt (ISO, the timestamp of the newest
# message they have seen), updatedAt, displayName. A CURSOR, not a row per
# message — see the adapter header for why it is not two more attributes on
# chat-members. 90d rolling TTL matching chat-messages.
ct --table-name "${PREFIX}chat-reads" \
   --attribute-definitions AttributeName=channel,AttributeType=S AttributeName=userId,AttributeType=S \
   --key-schema AttributeName=channel,KeyType=HASH AttributeName=userId,KeyType=RANGE

# Per-user DM conversations index — written on every chat:dm:* send, read
# by GET /api/chat/conversations. PK userId / SK channel; lastMessage*
# attrs; 90d rolling TTL matching chat-messages.
ct --table-name "${PREFIX}chat-conversations" \
   --attribute-definitions AttributeName=userId,AttributeType=S AttributeName=channel,AttributeType=S \
   --key-schema AttributeName=userId,KeyType=HASH AttributeName=channel,KeyType=RANGE
# Reverse lookup — who has a row for a channel (joined it, or was sent a
# message in it). The gateway reads it as an OPEN channel's audience when a
# message lands, so a person on another page still gets the unread.
add_gsi "${PREFIX}chat-conversations" channel channel-index

# Durable reactions on messages — written by ReactionService through
# DdbMessageReactionsStore, replayed to every client that subscribes to the
# channel. PK channelId / SK "<targetId>|<emoji>|<userId>", which makes
# reacting twice one row and un-reacting a delete by key.
ct --table-name "${PREFIX}chat-reactions" \
   --attribute-definitions AttributeName=channelId,AttributeType=S AttributeName=reactionKey,AttributeType=S \
   --key-schema AttributeName=channelId,KeyType=HASH AttributeName=reactionKey,KeyType=RANGE

# Pinned messages per channel — set by one person, seen by everyone. Read by
# GET /api/chat/pins, written by POST/DELETE on the same path.
ct --table-name "${PREFIX}chat-pins" \
   --attribute-definitions AttributeName=channelId,AttributeType=S AttributeName=messageId,AttributeType=S \
   --key-schema AttributeName=channelId,KeyType=HASH AttributeName=messageId,KeyType=RANGE

ct --table-name "${PREFIX}document-video-sessions" \
   --attribute-definitions AttributeName=documentId,AttributeType=S AttributeName=sessionId,AttributeType=S \
   --key-schema AttributeName=documentId,KeyType=HASH AttributeName=sessionId,KeyType=RANGE

# Call→session bindings — written by gateway CallService on invite/accepted.
# Read by platform-api's recording.completed webhook to resolve channelArn → callId.
# GSIs: sessionId-index for arn→callId lookup; lobbyName-index for fallback path.
ct --table-name "${PREFIX}call-session-bindings" \
   --attribute-definitions \
     AttributeName=callId,AttributeType=S \
     AttributeName=sessionId,AttributeType=S \
     AttributeName=lobbyName,AttributeType=S \
     AttributeName=createdAt,AttributeType=S \
   --key-schema AttributeName=callId,KeyType=HASH AttributeName=sessionId,KeyType=RANGE \
   --global-secondary-indexes '[
     {"IndexName":"sessionId-index","KeySchema":[{"AttributeName":"sessionId","KeyType":"HASH"}],"Projection":{"ProjectionType":"ALL"}},
     {"IndexName":"lobbyName-index","KeySchema":[{"AttributeName":"lobbyName","KeyType":"HASH"},{"AttributeName":"createdAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}
   ]'

# Call recordings — primary table, keyed by callId+recordingId. Written by
# platform-api's webhook handler when LVS fires recording.completed.
#
# Non-key attributes (sparse, no schema change required for new ones):
#   channelArn, lobbyName, sessionId, startedAt, endedAt, durationMs,
#   totalBytes, segments[], destination, participants[], startedBy,
#   thumbnailUrl, ttl,
#   composedUrl (R2 2026-05-23 — xstack grid mp4 of all per-peer tracks),
#   composedKey, composedSize,
#   tracks[] (R2 — per-peer raw track URLs, present when >=2 producers).
# Legacy rows without composedUrl/tracks remain valid — FE falls through
# to the LVS DVR playlist for playback when composedUrl is missing.
#
# GSI `recordingId-index` (PK recordingId) exists because every recording
# URL in the app carries only a recordingId, and the primary key cannot
# point-get on that. Without it the id-only routes listed the caller's
# first 100 fan-out rows and scanned them, so anyone past 100 recordings
# got a 404 on a recording that exists. See
# platform-api/src/repositories/CallRecordingRepository.ts.
ct --table-name "${PREFIX}video-call-recordings" \
   --attribute-definitions AttributeName=callId,AttributeType=S AttributeName=recordingId,AttributeType=S \
   --key-schema AttributeName=callId,KeyType=HASH AttributeName=recordingId,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"recordingId-index","KeySchema":[{"AttributeName":"recordingId","KeyType":"HASH"}],"Projection":{"ProjectionType":"ALL"}}]'

# `ct` swallows the "table already exists" error, which means a table
# created before the index existed would never gain it. Add it explicitly;
# this is a no-op (and a swallowed error) once the index is present.
aws dynamodb update-table $EP \
  --table-name "${PREFIX}video-call-recordings" \
  --attribute-definitions AttributeName=recordingId,AttributeType=S \
  --global-secondary-index-updates '[{"Create":{"IndexName":"recordingId-index","KeySchema":[{"AttributeName":"recordingId","KeyType":"HASH"}],"Projection":{"ProjectionType":"ALL"}}}]' \
  >/dev/null 2>&1 || true

# Call recording participants — reverse-index for "list my recordings" view.
# Fan-out write: one row per participant per recording.
#
# Non-key attributes (sparse): callId, recordingId, channelArn, lobbyName,
# startedAt, endedAt, durationMs, thumbnailUrl, ttl,
# composedUrl (R2 — denormalized from primary so list view doesn't join),
# participantCount (R2 — denormalized for chip render).
ct --table-name "${PREFIX}video-call-recording-participants" \
   --attribute-definitions AttributeName=userId,AttributeType=S AttributeName=startedAtRecordingId,AttributeType=S \
   --key-schema AttributeName=userId,KeyType=HASH AttributeName=startedAtRecordingId,KeyType=RANGE

# In-call emoji reactions — drained by platform-api's call-reaction-consumer
# from the durable `call:reaction.recorded` event (producer: websocket-gateway).
# SK `sk` = `${at}#${reactionId}` (ISO timestamp prefix → time-ordered,
# reactionId suffix → idempotent redelivery overwrite). Non-key attributes:
# reactionId, channel, userId, displayName, emoji, effect, at, ttl (90d).
# PK is TENANT-SCOPED: lobbyKey = "${tenant}|${lobbyName}" (see
# platform-api/src/lib/tenant.ts). The tenant lives in the partition key,
# not an attribute, so one tenant's query physically cannot return
# another's rows. Queried over a recording's [startedAt, endedAt] window
# for playback + transcript injection ("Connor reacted with 👍").
ct --table-name "${PREFIX}call-reactions" \
   --attribute-definitions AttributeName=lobbyKey,AttributeType=S AttributeName=sk,AttributeType=S \
   --key-schema AttributeName=lobbyKey,KeyType=HASH AttributeName=sk,KeyType=RANGE

# W13 — Recording share-links. shareToken (24-byte base64url) is the
# key — public access via /recordings/share/:shareToken so consumers
# don't need a Cognito JWT. TTL on `ttl` field (epoch s).
ct --table-name "${PREFIX}video-recording-share-links" \
   --attribute-definitions AttributeName=shareToken,AttributeType=S \
   --key-schema AttributeName=shareToken,KeyType=HASH

# Expiry — the `ttl` attribute (epoch seconds) is when DynamoDB drops the row,
# which is when the recording expires ("Set to expire" on the chat card). Set
# once per recording by platform-api's putRecording (RECORDING_RETENTION_DAYS),
# changed by PATCH /api/recordings/:id/expiry. Enabling TTL is idempotent;
# already-enabled and table-absent both print an error that is swallowed.
for t in video-call-recordings video-call-recording-participants video-recording-share-links; do
  aws dynamodb update-time-to-live $EP \
    --table-name "${PREFIX}${t}" \
    --time-to-live-specification "Enabled=true,AttributeName=ttl" >/dev/null 2>&1 || true
done

# `assignee` holds the HUMAN LABEL ("Alice Chen"); `assigneeId` holds the auth
# subject ("dev-alice"). GET /api/items/mine is keyed on the id index — keying
# it on the label index is what left the cross-document task lane structurally
# empty. The label index is kept because voice work items and the summary
# projector wrote a real userId into `assignee` before the split.
ct --table-name "${PREFIX}section-items" \
   --attribute-definitions AttributeName=sectionKey,AttributeType=S AttributeName=itemId,AttributeType=S AttributeName=assignee,AttributeType=S AttributeName=assigneeId,AttributeType=S AttributeName=status,AttributeType=S AttributeName=documentId,AttributeType=S \
   --key-schema AttributeName=sectionKey,KeyType=HASH AttributeName=itemId,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"assignee-status-index","KeySchema":[{"AttributeName":"assignee","KeyType":"HASH"},{"AttributeName":"status","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"assigneeId-status-index","KeySchema":[{"AttributeName":"assigneeId","KeyType":"HASH"},{"AttributeName":"status","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"documentId-index","KeySchema":[{"AttributeName":"documentId","KeyType":"HASH"}],"Projection":{"ProjectionType":"ALL"}}]'

# `ct` is create-only, and a store seeded before assigneeId-status-index existed
# keeps its old table for as long as the pod lives. Adding a GSI to a live table
# is a separate UpdateTable call; it is a no-op ("index already exists") once the
# create above has done the job on a fresh store.
add_gsi "${PREFIX}section-items" assigneeId assigneeId-status-index status

ct --table-name "${PREFIX}document-sections" \
   --attribute-definitions AttributeName=documentId,AttributeType=S AttributeName=sectionId,AttributeType=S \
   --key-schema AttributeName=documentId,KeyType=HASH AttributeName=sectionId,KeyType=RANGE

ct --table-name "${PREFIX}approval-workflows" \
   --attribute-definitions AttributeName=documentId,AttributeType=S AttributeName=workflowId,AttributeType=S AttributeName=workflowStatus,AttributeType=S AttributeName=createdAt,AttributeType=S \
   --key-schema AttributeName=documentId,KeyType=HASH AttributeName=workflowId,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"status-index","KeySchema":[{"AttributeName":"workflowStatus","KeyType":"HASH"},{"AttributeName":"createdAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

ct --table-name "${PREFIX}document-comments" \
   --attribute-definitions AttributeName=documentId,AttributeType=S AttributeName=commentId,AttributeType=S AttributeName=sectionId,AttributeType=S AttributeName=timestamp,AttributeType=S \
   --key-schema AttributeName=documentId,KeyType=HASH AttributeName=commentId,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"sectionId-timestamp-index","KeySchema":[{"AttributeName":"sectionId","KeyType":"HASH"},{"AttributeName":"timestamp","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

ct --table-name "${PREFIX}section-reviews" \
   --attribute-definitions AttributeName=documentId,AttributeType=S AttributeName=reviewKey,AttributeType=S AttributeName=userId,AttributeType=S AttributeName=sectionId,AttributeType=S AttributeName=timestamp,AttributeType=S \
   --key-schema AttributeName=documentId,KeyType=HASH AttributeName=reviewKey,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"userId-documentId-index","KeySchema":[{"AttributeName":"userId","KeyType":"HASH"},{"AttributeName":"documentId","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"sectionId-timestamp-index","KeySchema":[{"AttributeName":"sectionId","KeyType":"HASH"},{"AttributeName":"timestamp","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

# Document review lifecycle (draft / in_review / changes_requested / approved).
# One row per document; the status GSI backs a "what is waiting for review"
# queue. Legacy rows may still carry status 'final' — platform-api normalizes
# that to 'approved' on read and rewrites it on the next transition.
ct --table-name "${PREFIX}document-lifecycle" \
   --attribute-definitions AttributeName=documentId,AttributeType=S AttributeName=status,AttributeType=S AttributeName=updatedAt,AttributeType=S \
   --key-schema AttributeName=documentId,KeyType=HASH \
   --global-secondary-indexes '[{"IndexName":"status-updatedAt-index","KeySchema":[{"AttributeName":"status","KeyType":"HASH"},{"AttributeName":"updatedAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

# Named review requests with due dates ("Alice, review section 3 by Friday").
# Key design mirrors section-reviews: documentId + `${sectionId|_doc}:${reviewerId}`.
# The reviewer GSI ranges on createdAt, NOT dueDate — dueDate is optional and
# DDB drops items missing a GSI key attribute, which would hide undated
# requests from GET /api/reviews/mine.
ct --table-name "${PREFIX}document-review-requests" \
   --attribute-definitions AttributeName=documentId,AttributeType=S AttributeName=requestKey,AttributeType=S AttributeName=reviewerId,AttributeType=S AttributeName=createdAt,AttributeType=S \
   --key-schema AttributeName=documentId,KeyType=HASH AttributeName=requestKey,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"reviewerId-createdAt-index","KeySchema":[{"AttributeName":"reviewerId","KeyType":"HASH"},{"AttributeName":"createdAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

# Only WITHDRAWN review requests carry `ttl` (30d) — pending/approved/
# changes_requested rows are the audit trail and are never expired.
aws dynamodb update-time-to-live \
   --table-name "${PREFIX}document-review-requests" \
   --time-to-live-specification "Enabled=true, AttributeName=ttl" \
   $EP 2>/dev/null || true

# Document types + typed documents
ct --table-name "${PREFIX}document-types" \
   --attribute-definitions AttributeName=typeId,AttributeType=S \
   --key-schema AttributeName=typeId,KeyType=HASH

ct --table-name "${PREFIX}typed-documents" \
   --attribute-definitions AttributeName=documentId,AttributeType=S \
   --key-schema AttributeName=documentId,KeyType=HASH

# Pipeline definitions (Phase 4)
ct --table-name "${PREFIX}pipeline-definitions" \
   --attribute-definitions AttributeName=userId,AttributeType=S AttributeName=pipelineId,AttributeType=S \
   --key-schema AttributeName=userId,KeyType=HASH AttributeName=pipelineId,KeyType=RANGE

# Pipeline run history (Phase 4 — run persistence). The status-startedAt
# GSI matches PipelineRunRepository.listByStatus() and scanOrphanedRuns —
# orphan recovery wants oldest-running-first, sorted by startedAt.
ct --table-name "${PREFIX}pipeline-runs" \
   --attribute-definitions AttributeName=pipelineId,AttributeType=S AttributeName=runId,AttributeType=S AttributeName=status,AttributeType=S AttributeName=startedAt,AttributeType=S \
   --key-schema AttributeName=pipelineId,KeyType=HASH AttributeName=runId,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"status-startedAt-index","KeySchema":[{"AttributeName":"status","KeyType":"HASH"},{"AttributeName":"startedAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

# Pipeline audit log — actor / pipeline / runId timeline GSIs (hub#2224).
# DDB-local does NOT honor the TTL attribute; the audit-repository's
# sweepExpired() method handles that case via a periodic Scan. AWS-prod
# enables timeToLiveAttribute=ttlEpoch via CDK so rows drop natively.
ct --table-name "${PREFIX}pipeline-audit" \
   --attribute-definitions AttributeName=auditId,AttributeType=S AttributeName=actorUserId,AttributeType=S AttributeName=pipelineId,AttributeType=S AttributeName=runId,AttributeType=S AttributeName=timestamp,AttributeType=S \
   --key-schema AttributeName=auditId,KeyType=HASH \
   --global-secondary-indexes '[{"IndexName":"actor-time-index","KeySchema":[{"AttributeName":"actorUserId","KeyType":"HASH"},{"AttributeName":"timestamp","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"pipeline-time-index","KeySchema":[{"AttributeName":"pipelineId","KeyType":"HASH"},{"AttributeName":"timestamp","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"runId-time-index","KeySchema":[{"AttributeName":"runId","KeyType":"HASH"},{"AttributeName":"timestamp","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

# Pipeline DLQ — failed-event durable store. GSI keyed by partitionKey/failedAt
# so DLQRepository.list() can scan the whole DLQ in reverse-chronological order.
ct --table-name "${PREFIX}pipeline-dlq" \
   --attribute-definitions AttributeName=messageId,AttributeType=S AttributeName=partitionKey,AttributeType=S AttributeName=failedAt,AttributeType=S \
   --key-schema AttributeName=messageId,KeyType=HASH \
   --global-secondary-indexes '[{"IndexName":"failedAt-index","KeySchema":[{"AttributeName":"partitionKey","KeyType":"HASH"},{"AttributeName":"failedAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

# Pipeline image blobs — DdbImageBlobStore (no-cloud-code rule: blob
# storage is a second DDB table, not S3). TTL handled app-side locally.
ct --table-name "${PREFIX}pipeline-images" \
   --attribute-definitions AttributeName=imageId,AttributeType=S \
   --key-schema AttributeName=imageId,KeyType=HASH

# Vision step results — VisionResultRepository.
ct --table-name "${PREFIX}pipeline-vision-results" \
   --attribute-definitions AttributeName=visionId,AttributeType=S AttributeName=pipelineId,AttributeType=S AttributeName=runId,AttributeType=S AttributeName=analyzedAt,AttributeType=S \
   --key-schema AttributeName=visionId,KeyType=HASH \
   --global-secondary-indexes '[{"IndexName":"pipeline-time-index","KeySchema":[{"AttributeName":"pipelineId","KeyType":"HASH"},{"AttributeName":"analyzedAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"run-time-index","KeySchema":[{"AttributeName":"runId","KeyType":"HASH"},{"AttributeName":"analyzedAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

# Media catalog — MediaCatalogRepository (platform-api). One row per file the
# host walker has seen, keyed by CONTENT hash; `time-index` browses newest
# first (every row shares the 'all' bucket), `burst-index` lists one burst.
ct --table-name "${PREFIX}media-catalog" \
   --attribute-definitions AttributeName=fileId,AttributeType=S AttributeName=bucket,AttributeType=S AttributeName=shotAt,AttributeType=S AttributeName=burstId,AttributeType=S \
   --key-schema AttributeName=fileId,KeyType=HASH \
   --global-secondary-indexes '[{"IndexName":"time-index","KeySchema":[{"AttributeName":"bucket","KeyType":"HASH"},{"AttributeName":"shotAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"burst-index","KeySchema":[{"AttributeName":"burstId","KeyType":"HASH"},{"AttributeName":"shotAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

# LLM-as-judge results — JudgmentRepository (+ rawtext spillover + day
# aggregates). Mirrors the vision tables' shape.
ct --table-name "${PREFIX}pipeline-judgments" \
   --attribute-definitions AttributeName=judgmentId,AttributeType=S AttributeName=pipelineId,AttributeType=S AttributeName=runId,AttributeType=S AttributeName=rubricId,AttributeType=S AttributeName=judgedAt,AttributeType=S \
   --key-schema AttributeName=judgmentId,KeyType=HASH \
   --global-secondary-indexes '[{"IndexName":"pipeline-time-index","KeySchema":[{"AttributeName":"pipelineId","KeyType":"HASH"},{"AttributeName":"judgedAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"run-time-index","KeySchema":[{"AttributeName":"runId","KeyType":"HASH"},{"AttributeName":"judgedAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"rubric-time-index","KeySchema":[{"AttributeName":"rubricId","KeyType":"HASH"},{"AttributeName":"judgedAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

ct --table-name "${PREFIX}pipeline-judgment-rawtext" \
   --attribute-definitions AttributeName=judgmentId,AttributeType=S \
   --key-schema AttributeName=judgmentId,KeyType=HASH

ct --table-name "${PREFIX}pipeline-judgment-aggregates" \
   --attribute-definitions AttributeName=aggregateKey,AttributeType=S AttributeName=pipelineId,AttributeType=S AttributeName=dayBucket,AttributeType=S \
   --key-schema AttributeName=aggregateKey,KeyType=HASH \
   --global-secondary-indexes '[{"IndexName":"pipeline-day-index","KeySchema":[{"AttributeName":"pipelineId","KeyType":"HASH"},{"AttributeName":"dayBucket","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

# Bidirectional sync — write-back event log (Agent F).
# PK: eventId. status-index supports list-pending / list-failed (oldest first
# for FIFO retry); documentId-index supports the operator's per-document
# Conflicts page + activity timeline.
ct --table-name "${PREFIX}pipeline-writeback-events" \
   --attribute-definitions AttributeName=eventId,AttributeType=S AttributeName=status,AttributeType=S AttributeName=statusUpdatedAt,AttributeType=S AttributeName=documentId,AttributeType=S AttributeName=at,AttributeType=S \
   --key-schema AttributeName=eventId,KeyType=HASH \
   --global-secondary-indexes '[{"IndexName":"status-index","KeySchema":[{"AttributeName":"status","KeyType":"HASH"},{"AttributeName":"statusUpdatedAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"documentId-index","KeySchema":[{"AttributeName":"documentId","KeyType":"HASH"},{"AttributeName":"at","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

# Bidirectional sync — operator conflict queue (Agent F).
# Drivers that detect a version mismatch return a `conflict` push result;
# the dispatcher writes a row here for operator resolution.
ct --table-name "${PREFIX}pipeline-writeback-conflicts" \
   --attribute-definitions AttributeName=conflictId,AttributeType=S AttributeName=status,AttributeType=S AttributeName=detectedAt,AttributeType=S AttributeName=documentId,AttributeType=S \
   --key-schema AttributeName=conflictId,KeyType=HASH \
   --global-secondary-indexes '[{"IndexName":"status-index","KeySchema":[{"AttributeName":"status","KeyType":"HASH"},{"AttributeName":"detectedAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"documentId-index","KeySchema":[{"AttributeName":"documentId","KeyType":"HASH"},{"AttributeName":"detectedAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'
# ── Persistent hangout rooms ──────────────────────────────────────────
# hangout-rooms — persistent room metadata, partitioned by orgId so a
# single tenant's room list is one Query. orgId-slug-index resolves the
# human-friendly slug at join time; orgId-lastActiveAt-index powers the
# "recently active rooms" tile in the directory UI. `ttl` (epoch s)
# expires ephemeral / abandoned rooms — DDB-local does not honor the TTL
# attribute but AWS-prod sweeps automatically once the update-ttl call
# below runs.
ct --table-name "${PREFIX}hangout-rooms" \
   --attribute-definitions AttributeName=orgId,AttributeType=S AttributeName=roomId,AttributeType=S AttributeName=slug,AttributeType=S AttributeName=lastActiveAt,AttributeType=S \
   --key-schema AttributeName=orgId,KeyType=HASH AttributeName=roomId,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"orgId-slug-index","KeySchema":[{"AttributeName":"orgId","KeyType":"HASH"},{"AttributeName":"slug","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"orgId-lastActiveAt-index","KeySchema":[{"AttributeName":"orgId","KeyType":"HASH"},{"AttributeName":"lastActiveAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

aws dynamodb update-time-to-live \
   --table-name "${PREFIX}hangout-rooms" \
   --time-to-live-specification "Enabled=true, AttributeName=ttl" \
   $EP 2>/dev/null || true

# hangout-room-members — membership for private rooms. PK roomId so a
# room's roster is one Query; userId-roomId-index supports "rooms I
# belong to" lookups for the directory sidebar.
ct --table-name "${PREFIX}hangout-room-members" \
   --attribute-definitions AttributeName=roomId,AttributeType=S AttributeName=userId,AttributeType=S \
   --key-schema AttributeName=roomId,KeyType=HASH AttributeName=userId,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"userId-roomId-index","KeySchema":[{"AttributeName":"userId","KeyType":"HASH"},{"AttributeName":"roomId","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

# ── Teams and their channels ──────────────────────────────────────────
# A team is a named group of people; a channel is a conversation inside
# it, and a channel IS a hangout room (chat channel `room:<slug>`), so
# channels inherit the room's chat, membership mirroring, calls and
# recordings rather than re-implementing any of it.
#
# teams — PK orgId so one tenant's teams are one Query; orgId-slug-index
# resolves the human-friendly slug and enforces per-org slug uniqueness.
ct --table-name "${PREFIX}teams" \
   --attribute-definitions AttributeName=orgId,AttributeType=S AttributeName=teamId,AttributeType=S AttributeName=slug,AttributeType=S \
   --key-schema AttributeName=orgId,KeyType=HASH AttributeName=teamId,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"orgId-slug-index","KeySchema":[{"AttributeName":"orgId","KeyType":"HASH"},{"AttributeName":"slug","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

# team-members — PK teamId so a team's roster is one Query; userId-index
# makes "my teams" (which feeds the whole rail) a single Query rather
# than a scan across every team in the org.
ct --table-name "${PREFIX}team-members" \
   --attribute-definitions AttributeName=teamId,AttributeType=S AttributeName=userId,AttributeType=S \
   --key-schema AttributeName=teamId,KeyType=HASH AttributeName=userId,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"userId-index","KeySchema":[{"AttributeName":"userId","KeyType":"HASH"}],"Projection":{"ProjectionType":"ALL"}}]'

# A team's channels are the hangout rooms carrying its teamId. Added to
# the EXISTING table via add_gsi so a store seeded before teams existed
# gains the index instead of silently 500ing every channel list.
add_gsi "${PREFIX}hangout-rooms" teamId teamId-index

# Active now's private projection, sharing grants, collaboration requests, and
# outbox share one table. Keep these indexes aligned with platform-api's
# ensureWorkGraphTable so a fresh managed-nosql-store can serve the graph.
ct --table-name "${PREFIX}work-graph" \
   --attribute-definitions AttributeName=PK,AttributeType=S AttributeName=SK,AttributeType=S \
     AttributeName=grantLookupPk,AttributeType=S AttributeName=grantLookupSk,AttributeType=S \
     AttributeName=collaborationLookupPk,AttributeType=S AttributeName=collaborationLookupSk,AttributeType=S \
     AttributeName=targetLookupPk,AttributeType=S AttributeName=targetLookupSk,AttributeType=S \
   --key-schema AttributeName=PK,KeyType=HASH AttributeName=SK,KeyType=RANGE \
   --global-secondary-indexes '[{"IndexName":"work-graph-grant-lookup","KeySchema":[{"AttributeName":"grantLookupPk","KeyType":"HASH"},{"AttributeName":"grantLookupSk","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"work-graph-collaboration-lookup","KeySchema":[{"AttributeName":"collaborationLookupPk","KeyType":"HASH"},{"AttributeName":"collaborationLookupSk","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"work-graph-target-lookup","KeySchema":[{"AttributeName":"targetLookupPk","KeyType":"HASH"},{"AttributeName":"targetLookupSk","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]'

echo "All tables ready"
