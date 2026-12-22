#!/bin/bash
# Initialize DynamoDB Local with all tables required by crdt-service and platform-api.
# Usage: ./k8s/scripts/init-dynamodb.sh [endpoint] [region]

ENDPOINT="${1:-http://localhost:8000}"
REGION="${2:-us-east-1}"

AWS="aws dynamodb --endpoint-url $ENDPOINT --region $REGION"

# EKS finding #5: the old `2>/dev/null || echo "(already exists)"` masked
# EVERY failure as "already exists" — including the port-forward warm-up
# race that silently dropped the first two creates on sfu-dev. Capture
# stderr, treat ResourceInUseException as the only benign case, surface
# everything else and exit nonzero at the end so the initContainer restarts
# instead of letting the gateway boot against missing tables.
FAILURES=0

create_table() {
  local name="$1"
  shift
  local err
  if err=$($AWS create-table --table-name "$name" --billing-mode PAY_PER_REQUEST "$@" 2>&1 >/dev/null); then
    echo "✅  $name"
  elif printf '%s' "$err" | grep -q "ResourceInUseException"; then
    echo "ℹ️   $name (already exists)"
  else
    FAILURES=$((FAILURES + 1))
    echo "❌  $name — create-table FAILED:" >&2
    printf '%s\n' "$err" | sed 's/^/      /' >&2
  fi
}


# Add one GSI to a table that already exists. create-table is a no-op on an
# existing table, so a store seeded before an index was declared silently keeps
# the old shape. Idempotent, and a missing table is not an error here (the
# create above owns that case).
#   add_gsi <table> <hashAttr> <indexName> [rangeAttr]
add_gsi() {
  local table="$1" hash_attr="$2" index="$3" range_attr="${4:-}"
  local described
  described=$($AWS describe-table --table-name "$table" 2>/dev/null) || return 0
  if printf '%s' "$described" | grep -q "\"$index\""; then
    echo "ℹ️   $table.$index (already present)"
    return 0
  fi
  local attrs="AttributeName=${hash_attr},AttributeType=S"
  local keys="{\"AttributeName\":\"${hash_attr}\",\"KeyType\":\"HASH\"}"
  if [ -n "$range_attr" ]; then
    attrs="${attrs} AttributeName=${range_attr},AttributeType=S"
    keys="${keys},{\"AttributeName\":\"${range_attr}\",\"KeyType\":\"RANGE\"}"
  fi
  local err
  if err=$($AWS update-table --table-name "$table" \
             --attribute-definitions ${attrs} \
             --global-secondary-index-updates "[{\"Create\":{\"IndexName\":\"${index}\",\"KeySchema\":[${keys}],\"Projection\":{\"ProjectionType\":\"ALL\"}}}]" \
             2>&1 >/dev/null); then
    echo "✅  $table.$index (added)"
  else
    FAILURES=$((FAILURES + 1))
    echo "❌  $table.$index — update-table FAILED:" >&2
    printf '%s\n' "$err" | sed 's/^/      /' >&2
  fi
}

# Turn on native TTL for a table whose writers stamp an expiry attribute.
# create-table cannot set TTL, so without this a new environment keeps every
# row forever (AWS never reaps a table with TTL off; the local sweep, NFR
# #227, only covers tables whose own TTL is ENABLED). Idempotent; a missing
# table is skipped. Safe on a populated table — unlike adding a GSI.
#   enable_ttl <table> <attribute>
enable_ttl() {
  local table="$1" attr="$2" current err
  current=$($AWS describe-time-to-live --table-name "$table" --query 'TimeToLiveDescription.TimeToLiveStatus' --output text 2>/dev/null) || return 0
  if [ "$current" = "ENABLED" ] || [ "$current" = "ENABLING" ]; then
    echo "ℹ️   $table TTL ($current)"
    return 0
  fi
  if err=$($AWS update-time-to-live --table-name "$table" \
             --time-to-live-specification "Enabled=true,AttributeName=${attr}" 2>&1 >/dev/null); then
    echo "✅  $table TTL on $attr"
  else
    FAILURES=$((FAILURES + 1))
    echo "❌  $table TTL — update-time-to-live FAILED:" >&2
    printf '%s\n' "$err" | sed 's/^/      /' >&2
  fi
}

echo "Initializing DynamoDB tables at $ENDPOINT..."
echo ""

# ── crdt-service ────────────────────────────────────────────────────────────

create_table crdt-snapshots \
  --attribute-definitions \
    AttributeName=documentId,AttributeType=S \
    AttributeName=timestamp,AttributeType=N \
  --key-schema \
    AttributeName=documentId,KeyType=HASH \
    AttributeName=timestamp,KeyType=RANGE

# Chat: without chat-messages the gateway refuses every message ("could not be
# stored"). Shapes match infra/dynamodb-schemas.json.
create_table chat-messages \
  --attribute-definitions \
    AttributeName=channelId,AttributeType=S \
    AttributeName=messageId,AttributeType=S \
  --key-schema \
    AttributeName=channelId,KeyType=HASH \
    AttributeName=messageId,KeyType=RANGE

create_table chat-members \
  --attribute-definitions \
    AttributeName=channel,AttributeType=S \
    AttributeName=userId,AttributeType=S \
  --key-schema \
    AttributeName=channel,KeyType=HASH \
    AttributeName=userId,KeyType=RANGE

create_table chat-reads \
  --attribute-definitions \
    AttributeName=channel,AttributeType=S \
    AttributeName=userId,AttributeType=S \
  --key-schema \
    AttributeName=channel,KeyType=HASH \
    AttributeName=userId,KeyType=RANGE

create_table chat-conversations \
  --attribute-definitions \
    AttributeName=userId,AttributeType=S \
    AttributeName=channel,AttributeType=S \
  --key-schema \
    AttributeName=userId,KeyType=HASH \
    AttributeName=channel,KeyType=RANGE \
  --global-secondary-indexes '[
    {
      "IndexName":"channel-index",
      "KeySchema":[{"AttributeName":"channel","KeyType":"HASH"}],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

create_table chat-reactions \
  --attribute-definitions \
    AttributeName=channelId,AttributeType=S \
    AttributeName=reactionKey,AttributeType=S \
  --key-schema \
    AttributeName=channelId,KeyType=HASH \
    AttributeName=reactionKey,KeyType=RANGE

create_table chat-pins \
  --attribute-definitions \
    AttributeName=channelId,AttributeType=S \
    AttributeName=messageId,AttributeType=S \
  --key-schema \
    AttributeName=channelId,KeyType=HASH \
    AttributeName=messageId,KeyType=RANGE

create_table crdt-documents \
  --attribute-definitions \
    AttributeName=documentId,AttributeType=S \
  --key-schema \
    AttributeName=documentId,KeyType=HASH

# Folders for documents (documents-folders R1): folder records and each
# document's placement, one org partition. No GSI.
create_table crdt-document-folders \
  --attribute-definitions \
    AttributeName=orgId,AttributeType=S \
    AttributeName=itemId,AttributeType=S \
  --key-schema \
    AttributeName=orgId,KeyType=HASH \
    AttributeName=itemId,KeyType=RANGE

# ── platform-api: document features ───────────────────────────────────────────

create_table document-sections \
  --attribute-definitions \
    AttributeName=documentId,AttributeType=S \
    AttributeName=sectionId,AttributeType=S \
  --key-schema \
    AttributeName=documentId,KeyType=HASH \
    AttributeName=sectionId,KeyType=RANGE

# `assignee` is the HUMAN LABEL ("Alice Chen"), `assigneeId` the auth subject
# ("dev-alice"). GET /api/items/mine is keyed on assigneeId-status-index; keying
# it on the label index is what left the cross-document task lane structurally
# empty. The label index stays because voice work items and the summary
# projector wrote a real userId into `assignee` before the split.
create_table section-items \
  --attribute-definitions \
    AttributeName=sectionKey,AttributeType=S \
    AttributeName=itemId,AttributeType=S \
    AttributeName=assignee,AttributeType=S \
    AttributeName=assigneeId,AttributeType=S \
    AttributeName=status,AttributeType=S \
    AttributeName=documentId,AttributeType=S \
  --key-schema \
    AttributeName=sectionKey,KeyType=HASH \
    AttributeName=itemId,KeyType=RANGE \
  --global-secondary-indexes '[
    {
      "IndexName":"assignee-status-index",
      "KeySchema":[
        {"AttributeName":"assignee","KeyType":"HASH"},
        {"AttributeName":"status","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    },
    {
      "IndexName":"assigneeId-status-index",
      "KeySchema":[
        {"AttributeName":"assigneeId","KeyType":"HASH"},
        {"AttributeName":"status","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    },
    {
      "IndexName":"documentId-index",
      "KeySchema":[
        {"AttributeName":"documentId","KeyType":"HASH"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

# create_table is create-only: a store seeded before assigneeId-status-index
# existed keeps the old table shape, and every /api/items/mine query against
# the missing index 500s. Adding it to a live table is a separate UpdateTable.
add_gsi section-items assigneeId assigneeId-status-index status

create_table document-comments \
  --attribute-definitions \
    AttributeName=documentId,AttributeType=S \
    AttributeName=commentId,AttributeType=S \
    AttributeName=sectionId,AttributeType=S \
    AttributeName=timestamp,AttributeType=S \
  --key-schema \
    AttributeName=documentId,KeyType=HASH \
    AttributeName=commentId,KeyType=RANGE \
  --global-secondary-indexes '[
    {
      "IndexName":"sectionId-timestamp-index",
      "KeySchema":[
        {"AttributeName":"sectionId","KeyType":"HASH"},
        {"AttributeName":"timestamp","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

create_table section-reviews \
  --attribute-definitions \
    AttributeName=documentId,AttributeType=S \
    AttributeName=reviewKey,AttributeType=S \
    AttributeName=userId,AttributeType=S \
  --key-schema \
    AttributeName=documentId,KeyType=HASH \
    AttributeName=reviewKey,KeyType=RANGE \
  --global-secondary-indexes '[
    {
      "IndexName":"userId-documentId-index",
      "KeySchema":[
        {"AttributeName":"userId","KeyType":"HASH"},
        {"AttributeName":"documentId","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

create_table approval-workflows \
  --attribute-definitions \
    AttributeName=documentId,AttributeType=S \
    AttributeName=workflowId,AttributeType=S \
    AttributeName=workflowStatus,AttributeType=S \
  --key-schema \
    AttributeName=documentId,KeyType=HASH \
    AttributeName=workflowId,KeyType=RANGE \
  --global-secondary-indexes '[
    {
      "IndexName":"status-index",
      "KeySchema":[
        {"AttributeName":"workflowStatus","KeyType":"HASH"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

create_table document-video-sessions \
  --attribute-definitions \
    AttributeName=documentId,AttributeType=S \
    AttributeName=sessionId,AttributeType=S \
  --key-schema \
    AttributeName=documentId,KeyType=HASH \
    AttributeName=sessionId,KeyType=RANGE

# ── platform-api: Phase 51 typed documents ────────────────────────────────────

create_table document-types \
  --attribute-definitions \
    AttributeName=typeId,AttributeType=S \
  --key-schema \
    AttributeName=typeId,KeyType=HASH

create_table typed-documents \
  --attribute-definitions \
    AttributeName=documentId,AttributeType=S \
  --key-schema \
    AttributeName=documentId,KeyType=HASH

# ── gateway: file-upload metadata ─────────────────────────────────────────────
# Gateway-native file-upload service (src/realtime-fanout/fileupload/). One
# row per upload keyed by client-generated uploadId; the bytes live on a
# filesystem blob dir (FILEUPLOAD_BLOB_DIR), NOT in DDB (no-cloud rule).

create_table file-uploads \
  --attribute-definitions \
    AttributeName=uploadId,AttributeType=S \
  --key-schema \
    AttributeName=uploadId,KeyType=HASH

# ── platform-api: social graph & profiles ─────────────────────────────────────

create_table social-profiles \
  --attribute-definitions \
    AttributeName=userId,AttributeType=S \
  --key-schema \
    AttributeName=userId,KeyType=HASH

create_table social-relationships \
  --attribute-definitions \
    AttributeName=followerId,AttributeType=S \
    AttributeName=followeeId,AttributeType=S \
  --key-schema \
    AttributeName=followerId,KeyType=HASH \
    AttributeName=followeeId,KeyType=RANGE \
  --global-secondary-indexes '[
    {
      "IndexName":"followeeId-followerId-index",
      "KeySchema":[
        {"AttributeName":"followeeId","KeyType":"HASH"},
        {"AttributeName":"followerId","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

# ── platform-api: rooms ────────────────────────────────────────────────────────

create_table social-rooms \
  --attribute-definitions \
    AttributeName=roomId,AttributeType=S \
  --key-schema \
    AttributeName=roomId,KeyType=HASH

create_table social-room-members \
  --attribute-definitions \
    AttributeName=roomId,AttributeType=S \
    AttributeName=userId,AttributeType=S \
  --key-schema \
    AttributeName=roomId,KeyType=HASH \
    AttributeName=userId,KeyType=RANGE \
  --global-secondary-indexes '[
    {
      "IndexName":"userId-roomId-index",
      "KeySchema":[
        {"AttributeName":"userId","KeyType":"HASH"},
        {"AttributeName":"roomId","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

# ── platform-api: groups ───────────────────────────────────────────────────────

create_table social-groups \
  --attribute-definitions \
    AttributeName=groupId,AttributeType=S \
  --key-schema \
    AttributeName=groupId,KeyType=HASH

create_table social-group-members \
  --attribute-definitions \
    AttributeName=groupId,AttributeType=S \
    AttributeName=userId,AttributeType=S \
  --key-schema \
    AttributeName=groupId,KeyType=HASH \
    AttributeName=userId,KeyType=RANGE

# ── platform-api: posts, comments, likes ──────────────────────────────────────

create_table social-posts \
  --attribute-definitions \
    AttributeName=roomId,AttributeType=S \
    AttributeName=postId,AttributeType=S \
    AttributeName=authorId,AttributeType=S \
  --key-schema \
    AttributeName=roomId,KeyType=HASH \
    AttributeName=postId,KeyType=RANGE \
  --global-secondary-indexes '[
    {
      "IndexName":"authorId-postId-index",
      "KeySchema":[
        {"AttributeName":"authorId","KeyType":"HASH"},
        {"AttributeName":"postId","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

create_table social-comments \
  --attribute-definitions \
    AttributeName=postId,AttributeType=S \
    AttributeName=commentId,AttributeType=S \
  --key-schema \
    AttributeName=postId,KeyType=HASH \
    AttributeName=commentId,KeyType=RANGE

create_table social-likes \
  --attribute-definitions \
    AttributeName=targetId,AttributeType=S \
    AttributeName=userId,AttributeType=S \
  --key-schema \
    AttributeName=targetId,KeyType=HASH \
    AttributeName=userId,KeyType=RANGE

# ── platform-api: activity log & outbox ───────────────────────────────────────

create_table user-activity \
  --attribute-definitions \
    AttributeName=userId,AttributeType=S \
    AttributeName=timestamp,AttributeType=S \
  --key-schema \
    AttributeName=userId,KeyType=HASH \
    AttributeName=timestamp,KeyType=RANGE

create_table social-outbox \
  --attribute-definitions \
    AttributeName=outboxId,AttributeType=S \
    AttributeName=status,AttributeType=S \
    AttributeName=createdAt,AttributeType=S \
    AttributeName=pendingShard,AttributeType=S \
  --key-schema \
    AttributeName=outboxId,KeyType=HASH \
  --global-secondary-indexes '[
    {
      "IndexName":"status-index",
      "KeySchema":[
        {"AttributeName":"status","KeyType":"HASH"},
        {"AttributeName":"createdAt","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    },
    {
      "IndexName":"pending-index",
      "KeySchema":[
        {"AttributeName":"pendingShard","KeyType":"HASH"},
        {"AttributeName":"outboxId","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'
# pending-index is sparse: only UNPROCESSED rows carry pendingShard (P0..P3).
# The outbox drainer Queries it (platform-api lib/outbox-pending.ts, NFR #34c);
# platform-api adds it to an existing table at boot with UpdateTable.

# ── platform-api: pipelines (cell phase-2 GATE #2 — cell-local pipelines) ─────
# Without these the per-cell platform-api degrades: pipeline runs/audit/judge/
# vision persistence fail. Added when cell overlays flipped platformApi.enabled
# ON so pipelines are cell-isolated (own DDB per cell). Schemas mirror the
# repository headers in ../platform-api/src/pipeline/* and src/repositories/.

create_table pipeline-definitions \
  --attribute-definitions \
    AttributeName=userId,AttributeType=S \
    AttributeName=pipelineId,AttributeType=S \
  --key-schema \
    AttributeName=userId,KeyType=HASH \
    AttributeName=pipelineId,KeyType=RANGE

create_table pipeline-runs \
  --attribute-definitions \
    AttributeName=pipelineId,AttributeType=S \
    AttributeName=runId,AttributeType=S \
    AttributeName=status,AttributeType=S \
    AttributeName=triggeredBy,AttributeType=S \
    AttributeName=startedAt,AttributeType=S \
  --key-schema \
    AttributeName=pipelineId,KeyType=HASH \
    AttributeName=runId,KeyType=RANGE \
  --global-secondary-indexes '[
    {
      "IndexName":"status-startedAt-index",
      "KeySchema":[
        {"AttributeName":"status","KeyType":"HASH"},
        {"AttributeName":"startedAt","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    },
    {
      "IndexName":"triggeredBy-startedAt-index",
      "KeySchema":[
        {"AttributeName":"triggeredBy","KeyType":"HASH"},
        {"AttributeName":"startedAt","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    },
    {
      "IndexName":"runId-index",
      "KeySchema":[
        {"AttributeName":"runId","KeyType":"HASH"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'
# The work graph names a run by id alone (platform-api runRowLocator.ts);
# without this index every lookup is a filtered Scan. Added to live tables.
add_gsi pipeline-runs runId runId-index

create_table pipeline-audit \
  --attribute-definitions \
    AttributeName=auditId,AttributeType=S \
    AttributeName=pipelineId,AttributeType=S \
    AttributeName=runId,AttributeType=S \
    AttributeName=timestamp,AttributeType=S \
  --key-schema \
    AttributeName=auditId,KeyType=HASH \
  --global-secondary-indexes '[
    {
      "IndexName":"pipeline-time-index",
      "KeySchema":[
        {"AttributeName":"pipelineId","KeyType":"HASH"},
        {"AttributeName":"timestamp","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    },
    {
      "IndexName":"runId-time-index",
      "KeySchema":[
        {"AttributeName":"runId","KeyType":"HASH"},
        {"AttributeName":"timestamp","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

create_table pipeline-dlq \
  --attribute-definitions \
    AttributeName=messageId,AttributeType=S \
    AttributeName=status,AttributeType=S \
    AttributeName=failedAt,AttributeType=S \
  --key-schema \
    AttributeName=messageId,KeyType=HASH \
  --global-secondary-indexes '[
    {
      "IndexName":"failedAt-index",
      "KeySchema":[
        {"AttributeName":"status","KeyType":"HASH"},
        {"AttributeName":"failedAt","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

create_table pipeline-images \
  --attribute-definitions \
    AttributeName=imageId,AttributeType=S \
  --key-schema \
    AttributeName=imageId,KeyType=HASH

create_table pipeline-vision-results \
  --attribute-definitions \
    AttributeName=visionId,AttributeType=S \
    AttributeName=pipelineId,AttributeType=S \
    AttributeName=runId,AttributeType=S \
    AttributeName=analyzedAt,AttributeType=S \
  --key-schema \
    AttributeName=visionId,KeyType=HASH \
  --global-secondary-indexes '[
    {
      "IndexName":"pipeline-time-index",
      "KeySchema":[
        {"AttributeName":"pipelineId","KeyType":"HASH"},
        {"AttributeName":"analyzedAt","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    },
    {
      "IndexName":"run-time-index",
      "KeySchema":[
        {"AttributeName":"runId","KeyType":"HASH"},
        {"AttributeName":"analyzedAt","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

create_table pipeline-judgments \
  --attribute-definitions \
    AttributeName=judgmentId,AttributeType=S \
    AttributeName=pipelineId,AttributeType=S \
    AttributeName=runId,AttributeType=S \
    AttributeName=rubricId,AttributeType=S \
    AttributeName=judgedAt,AttributeType=S \
  --key-schema \
    AttributeName=judgmentId,KeyType=HASH \
  --global-secondary-indexes '[
    {
      "IndexName":"pipeline-time-index",
      "KeySchema":[
        {"AttributeName":"pipelineId","KeyType":"HASH"},
        {"AttributeName":"judgedAt","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    },
    {
      "IndexName":"run-time-index",
      "KeySchema":[
        {"AttributeName":"runId","KeyType":"HASH"},
        {"AttributeName":"judgedAt","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    },
    {
      "IndexName":"rubric-time-index",
      "KeySchema":[
        {"AttributeName":"rubricId","KeyType":"HASH"},
        {"AttributeName":"judgedAt","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

create_table pipeline-judgment-aggregates \
  --attribute-definitions \
    AttributeName=aggregateKey,AttributeType=S \
    AttributeName=pipelineId,AttributeType=S \
    AttributeName=rubricId,AttributeType=S \
    AttributeName=dayBucket,AttributeType=S \
  --key-schema \
    AttributeName=aggregateKey,KeyType=HASH \
  --global-secondary-indexes '[
    {
      "IndexName":"pipeline-day-index",
      "KeySchema":[
        {"AttributeName":"pipelineId","KeyType":"HASH"},
        {"AttributeName":"dayBucket","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    },
    {
      "IndexName":"rubric-day-index",
      "KeySchema":[
        {"AttributeName":"rubricId","KeyType":"HASH"},
        {"AttributeName":"dayBucket","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

create_table pipeline-judgment-rawtext \
  --attribute-definitions \
    AttributeName=judgmentId,AttributeType=S \
  --key-schema \
    AttributeName=judgmentId,KeyType=HASH

# ── platform-api: hangout rooms + video calls/recordings ──────────────────────

create_table hangout-rooms \
  --attribute-definitions \
    AttributeName=orgId,AttributeType=S \
    AttributeName=roomId,AttributeType=S \
    AttributeName=slug,AttributeType=S \
    AttributeName=lastActiveAt,AttributeType=S \
  --key-schema \
    AttributeName=orgId,KeyType=HASH \
    AttributeName=roomId,KeyType=RANGE \
  --global-secondary-indexes '[
    {
      "IndexName":"orgId-slug-index",
      "KeySchema":[
        {"AttributeName":"orgId","KeyType":"HASH"},
        {"AttributeName":"slug","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    },
    {
      "IndexName":"orgId-lastActiveAt-index",
      "KeySchema":[
        {"AttributeName":"orgId","KeyType":"HASH"},
        {"AttributeName":"lastActiveAt","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

create_table hangout-room-members \
  --attribute-definitions \
    AttributeName=roomId,AttributeType=S \
    AttributeName=userId,AttributeType=S \
  --key-schema \
    AttributeName=roomId,KeyType=HASH \
    AttributeName=userId,KeyType=RANGE \
  --global-secondary-indexes '[
    {
      "IndexName":"userId-roomId-index",
      "KeySchema":[
        {"AttributeName":"userId","KeyType":"HASH"},
        {"AttributeName":"roomId","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

create_table video-call-recordings \
  --attribute-definitions \
    AttributeName=callId,AttributeType=S \
    AttributeName=recordingId,AttributeType=S \
  --key-schema \
    AttributeName=callId,KeyType=HASH \
    AttributeName=recordingId,KeyType=RANGE

create_table video-call-recording-participants \
  --attribute-definitions \
    AttributeName=userId,AttributeType=S \
    AttributeName=startedAtRecordingId,AttributeType=S \
  --key-schema \
    AttributeName=userId,KeyType=HASH \
    AttributeName=startedAtRecordingId,KeyType=RANGE

create_table video-recording-share-links \
  --attribute-definitions \
    AttributeName=shareToken,AttributeType=S \
  --key-schema \
    AttributeName=shareToken,KeyType=HASH

# ── gateway + platform-api: call ↔ session bindings ───────────────────────────
# Owned by the gateway (src/realtime-fanout/call/CallSessionBindingRepository.ts),
# also read by platform-api lvsWebhooks/lvsAdmin to resolve callId↔lobbyName.

create_table call-session-bindings \
  --attribute-definitions \
    AttributeName=callId,AttributeType=S \
    AttributeName=sessionId,AttributeType=S \
    AttributeName=lobbyName,AttributeType=S \
    AttributeName=createdAt,AttributeType=S \
  --key-schema \
    AttributeName=callId,KeyType=HASH \
    AttributeName=sessionId,KeyType=RANGE \
  --global-secondary-indexes '[
    {
      "IndexName":"sessionId-index",
      "KeySchema":[
        {"AttributeName":"sessionId","KeyType":"HASH"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    },
    {
      "IndexName":"lobbyName-index",
      "KeySchema":[
        {"AttributeName":"lobbyName","KeyType":"HASH"},
        {"AttributeName":"createdAt","KeyType":"RANGE"}
      ],
      "Projection":{"ProjectionType":"ALL"}
    }
  ]'

# ── TTL ──────────────────────────────────────────────────────────────────────
# Only tables whose rows carry a real expiry (NFR #226). NOT crdt-snapshots
# (its 30 d `ttl` would delete the snapshot an idle document loads from) and
# NOT chat-* (the 90 d `ttl` would delete chat history and conversations).

enable_ttl social-outbox ttl
enable_ttl document-video-sessions ttl
enable_ttl pipeline-runs ttl
enable_ttl pipeline-audit ttlEpoch
enable_ttl pipeline-dlq ttl

# ── summary ──────────────────────────────────────────────────────────────────

echo ""
echo "Tables in DynamoDB Local:"
$AWS list-tables --output text
echo ""
if [ "$FAILURES" -gt 0 ]; then
  echo "❌ DynamoDB initialization FAILED: $FAILURES create-table error(s) — see stderr above" >&2
  exit 1
fi
echo "✅ DynamoDB initialization complete"
