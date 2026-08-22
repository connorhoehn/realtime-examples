#!/usr/bin/env bash
# Batch-seeds ingest subsystem tasks into agent-hub.
# Run once: bash scripts/seed-ingest-tasks.sh
set -euo pipefail

DB_PATH="${AGENT_HUB_DB:-$HOME/.agent-hub/hub.db}"
OWNER="realtime-examples"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

if [[ ! -f "$DB_PATH" ]]; then
  echo "ERROR: hub.db not found at $DB_PATH" >&2
  exit 1
fi

echo "Seeding ingest subsystem tasks into $DB_PATH ..."

sqlite3 "$DB_PATH" <<SQL
-- ═══════════════════════════════════════════════════════════════
-- PHASE 1: Core Engine (Backend) — Priority 1-2
-- ═══════════════════════════════════════════════════════════════

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Create DynamoDB tables + repositories',
  'Create three new DynamoDB tables (ingest-sources, ingest-items, ingest-sync-state) in setup-dynamodb.sh and Tiltfile. Implement IngestSourceRepository, IngestItemRepository, and SyncCursorRepository extending BaseRepository. Follow existing repository patterns in platform-api/src/repositories/. Add table prefix support via DDB_TABLE_PREFIX.',
  '${OWNER}', 1, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Define TypeScript interfaces and shared types',
  'Create platform-api/src/ingest/types.ts with all shared interfaces: IngestSource, IngestItem, SyncCursorEntry, MappingRule, SyncStats, SyncTask, FileDescriptor, FileContent, IngestEvent union type. These are the contracts everything else builds on.',
  '${OWNER}', 1, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Implement SourceAdapter interface + MockLocalAdapter',
  'Create platform-api/src/ingest/adapters/adapter.ts defining the SourceAdapter interface (list, fetch, optional push). Implement MockLocalAdapter that reads from a configurable local directory, returns FileDescriptors with hash/size/mimeType, and supports cursor-based incremental listing.',
  '${OWNER}', 1, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Implement MockWebhookAdapter',
  'Create platform-api/src/ingest/adapters/mock-webhook.ts. Accepts HTTP POST with file content payloads. Stores received files in memory buffer. Implements list() by draining buffer, fetch() returns stored content. Used to simulate push-based sources (Drive notifications, S3 events).',
  '${OWNER}', 2, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Bootstrap ingest engine with distributed-core primitives',
  'Create platform-api/src/ingest/bootstrap.ts. Wire up: BatchedQueue (sync tasks), BatchedQueue (ingest items), Subscriber workers, IdempotentProducer, DistributedSession (per-source lock), EventBus (progress), InMemoryDeadLetterQueue. Follow pattern of existing platform-api/src/pipeline/bootstrap.ts. Engine should start/stop cleanly with platform-api lifecycle.',
  '${OWNER}', 1, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Implement sync scheduler and manual trigger',
  'Create platform-api/src/ingest/engine.ts. Core orchestration: (1) evaluates source syncSchedule cron expressions on interval, (2) enqueues SyncTask to sync queue, (3) manual trigger route bypasses schedule. DistributedSession ensures one sync per source. Sync worker calls adapter.list(), compares against SyncCursorRepository, enqueues new/changed files to ingest queue.',
  '${OWNER}', 1, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Implement rule-based type mapper',
  'Create platform-api/src/ingest/mapping/rule-matcher.ts. Evaluates MappingRule[] against FileDescriptor in priority order. Supports condition operators: eq, contains, regex, startsWith on fields: extension, path, mimeType, tag, name. Returns targetTypeId + fieldMapping or null (no match). Pure function, fully unit-testable.',
  '${OWNER}', 2, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Implement document materializer',
  'Create platform-api/src/ingest/materialization/materializer.ts. Takes mapped IngestItem + FileContent + targetTypeId + fieldMapping. (1) Extracts fields from content per mapping. (2) Creates or updates TypedDocument via TypedDocumentRepository. (3) Idempotent: keyed by sourceId+filePath, updates existing doc if hash changed. (4) Updates IngestItem status and documentId.',
  '${OWNER}', 1, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Implement field extractor for structured content',
  'Create platform-api/src/ingest/materialization/field-extractor.ts. Given raw file content (JSON, CSV, markdown) and a fieldMapping, extracts values into typed document fields. JSON: direct path access. CSV: column mapping. Markdown: heading/section extraction. Returns Record<fieldId, value> ready for TypedDocument creation.',
  '${OWNER}', 2, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Implement ingest progress EventBus + WebSocket bridge',
  'Create platform-api/src/ingest/bridge/ingest-bridge.ts. Subscribes to ingest EventBus, forwards IngestEvent messages to WebSocket clients on channel ingest:progress. Follow pattern of src/pipeline-bridge/pipeline-bridge.js. Add ingest:progress channel registration in gateway message-router.',
  '${OWNER}', 2, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Implement REST routes — sources CRUD',
  'Create platform-api/src/ingest/routes/ingestSources.ts. Endpoints: POST/GET/GET:id/PUT/DELETE for /api/ingest/sources. POST :id/sync for manual trigger. GET :id/stats for sync history. Wire into platform-api express app. Input validation, error handling, standard response format.',
  '${OWNER}', 2, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Implement REST routes — items and mapping',
  'Create platform-api/src/ingest/routes/ingestItems.ts and ingestMapping.ts. Items: GET list (filter by source/status), GET :id detail, POST :id/retry, POST :id/skip. Mapping: POST /suggest (placeholder for Phase 2 LLM), POST /preview (dry-run rules). Wire into express app.',
  '${OWNER}', 2, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Integration tests — full ingest pipeline',
  'Write integration tests exercising: source creation → manual sync trigger → mock adapter returns files → items queued → rule-based mapping → document materialized in DDB → progress events emitted. Test DLQ routing for unmappable files. Test idempotent re-sync (same hash = skip). Use DynamoDB-local.',
  '${OWNER}', 2, 'open', '${NOW}'
);

-- ═══════════════════════════════════════════════════════════════
-- PHASE 2: Intelligence & UI — Priority 2-3
-- ═══════════════════════════════════════════════════════════════

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: LLM-assisted type mapping (match existing types)',
  'Create platform-api/src/ingest/mapping/llm-mapper.ts. When rule-matcher returns null, invoke LLM with file content sample + list of existing document type schemas. LLM returns best-match typeId + confidence + suggested fieldMapping. Use existing AnthropicLLMClient. Configurable confidence threshold (default 0.7) — below threshold routes to DLQ for human review.',
  '${OWNER}', 2, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: LLM document type generation',
  'Create platform-api/src/ingest/mapping/type-generator.ts. When no existing type matches and source config allows generation: invoke LLM with file content, ask it to propose a DocumentType definition (name, fields, sectionTypes). Return proposal for human approval. Store pending proposals in ingest-items with status=pending-approval.',
  '${OWNER}', 3, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Auto-pipeline triggering via document events',
  'Wire ingest materializer to emit document.created / document.updated events that existing pipelineTriggers.ts already listens for. When IngestSource.defaultPipelineId is set, ensure the trigger fires after materialization. Update IngestItem with resulting pipelineRunId. Verify via existing pipeline-bridge that run progress flows to frontend.',
  '${OWNER}', 2, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: MockDriveAdapter with folder structure + tagging',
  'Create platform-api/src/ingest/adapters/mock-drive.ts. Simulates a Google Drive-like source: nested folder structure, file metadata (tags, owners, lastModified), supports tag-based filtering in list(). Simulates change notifications by modifying files between sync cycles. Useful for testing tag-triggered agentic review flows.',
  '${OWNER}', 3, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Frontend — IngestDashboard + SourcesPage',
  'Create frontend/src/components/ingest/IngestDashboard.tsx and SourcesPage.tsx. Dashboard: summary cards (active sources, items in queue, recent completions, errors). SourcesPage: table of sources with status badges, sync-now button, link to detail. Use existing UI patterns (shadcn/tailwind). Add /ingest route to App.tsx.',
  '${OWNER}', 3, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Frontend — SourceDetailPage + MappingRuleEditor',
  'Create SourceDetailPage.tsx: source config form, mapping rules list with add/edit/delete/reorder, sync history timeline, stats. MappingRuleEditor.tsx: condition builder (field selector, operator, value input), target type dropdown, field mapping grid. Preview button (calls /mapping/preview).',
  '${OWNER}', 3, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Frontend — IngestItemsPage with real-time status',
  'Create IngestItemsPage.tsx: filterable table (by source, status, type), status badges with color coding, retry/skip action buttons, link to resulting document. Subscribe to ingest:progress WebSocket channel for live status updates. Create useIngestItems and useIngestProgress hooks.',
  '${OWNER}', 3, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Frontend — SyncMonitorPage (real-time progress)',
  'Create SyncMonitorPage.tsx: live visualization of active syncs. Progress bars per source showing files fetched/mapped/materialized/triggered. Event log stream (auto-scrolling). Subscribe to ingest:progress channel. Show pipeline run links for triggered workflows.',
  '${OWNER}', 3, 'open', '${NOW}'
);

-- ═══════════════════════════════════════════════════════════════
-- PHASE 3: Bidirectional & Knowledge — Priority 3-4
-- ═══════════════════════════════════════════════════════════════

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Bidirectional sync — adapter push() + sync-back action node',
  'Implement SourceAdapter.push() on MockDriveAdapter. Create new pipeline action node type sync-back that writes document content back to source via adapter.push(). DistributedLock prevents concurrent push+pull on same file. Update pipeline node type definitions and canvas renderer.',
  '${OWNER}', 4, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Webhook listener for source change notifications',
  'Add POST /api/ingest/webhooks/:sourceId endpoint. Accepts source-specific payloads (simulated Drive push notifications, S3 event format). Parses changed file list, enqueues immediate sync for affected files (bypasses schedule). Validates webhook signatures (mock HMAC for now).',
  '${OWNER}', 4, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Knowledge base generation pipeline templates',
  'Create pre-built pipeline definitions for common knowledge workflows: (1) Meeting transcripts → Stakeholder Registry doc type. (2) Meeting transcripts → Center of Excellence doc type. (3) Tagged document → Agentic Review (LLM reads, suggests edits, updates). Store as importable templates in .planning/pipeline-templates/.',
  '${OWNER}', 4, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Document tagging + agentic review trigger',
  'Implement tag-based trigger: when a file in source is tagged (e.g., needs-review), ingest detects tag change via adapter, ingests/updates document, triggers review pipeline. Pipeline uses LLM to analyze document, suggest edits, optionally push updated version back via sync-back. End-to-end integration test with MockDriveAdapter.',
  '${OWNER}', 4, 'open', '${NOW}'
);

-- ═══════════════════════════════════════════════════════════════
-- PHASE 4: Production Adapters & Scale — Priority 4-5
-- ═══════════════════════════════════════════════════════════════

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Real S3 adapter (aws-sdk v3)',
  'Create platform-api/src/ingest/adapters/s3.ts. Uses @aws-sdk/client-s3 for ListObjectsV2, GetObject. Supports prefix filtering, continuation tokens for pagination, ETag-based change detection. Config: bucket, prefix, region, credentials ref. Integration test against localstack or moto.',
  '${OWNER}', 5, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Real Google Drive adapter (googleapis)',
  'Create platform-api/src/ingest/adapters/google-drive.ts. Uses googleapis drive v3 for files.list (with pageToken), files.get, files.export (Google Docs → text). Supports folder scoping, query filters, change tokens for incremental sync. OAuth2 credential management (refresh tokens).',
  '${OWNER}', 5, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: ConsumerGroup partitioned parallel ingestion',
  'Migrate from single Subscriber to ConsumerGroup for ingest queue. Partition by sourceId so all items from one source are processed in order. Enables future multi-worker scaling. Use distributed-core RaftConsumerGroup with rebalancing. Benchmark throughput improvement.',
  '${OWNER}', 5, 'open', '${NOW}'
);

INSERT INTO tasks (title, description, owner_agent, priority, status, created_at)
VALUES (
  'wsg/ingest: Observability — metrics + Grafana dashboard',
  'Add Prometheus metrics: ingest_items_total (by status), ingest_sync_duration_seconds, ingest_queue_depth, ingest_mapping_confidence_histogram, ingest_dlq_depth. Create Grafana dashboard JSON in .planning/grafana-ingest-dashboard.json. Wire metrics into existing MetricsRegistry.',
  '${OWNER}', 5, 'open', '${NOW}'
);

SQL

TASK_COUNT=$(sqlite3 "$DB_PATH" "SELECT COUNT(*) FROM tasks WHERE owner_agent='${OWNER}' AND title LIKE 'wsg/ingest:%' AND status='open';")
echo "Done. Seeded ${TASK_COUNT} ingest subsystem tasks (owner: ${OWNER})."
echo ""
echo "View with: sqlite3 $DB_PATH \"SELECT id, priority, title FROM tasks WHERE owner_agent='${OWNER}' AND title LIKE 'wsg/ingest:%' AND status='open' ORDER BY priority, id;\""
