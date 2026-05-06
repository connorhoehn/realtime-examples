// Source adapter types

export interface FileDescriptor {
  path: string;
  name: string;
  hash: string;           // content hash for change detection
  size: number;
  mimeType: string;
  lastModified: string;   // ISO8601
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export interface FileContent {
  data: Buffer;
  encoding: 'utf-8' | 'binary';
  parsed?: unknown;       // pre-parsed content (JSON, CSV rows, etc.)
}

export interface SourceConfig {
  [key: string]: unknown; // adapter-specific config
}

export interface SyncCursor {
  lastSyncAt: string | null;
  checkpoint?: string;    // adapter-specific continuation token
}

// Mapping types

export interface MappingRule {
  ruleId: string;
  condition: {
    field: 'extension' | 'path' | 'mimeType' | 'tag' | 'name';
    op: 'eq' | 'contains' | 'regex' | 'startsWith';
    value: string;
  };
  targetTypeId: string;
  fieldMapping: Record<string, string>;  // sourceField → docTypeField
  priority: number;
}

export interface MappingResult {
  targetTypeId: string;
  fieldMapping: Record<string, string>;
  method: 'rule' | 'llm-match' | 'llm-generate';
  confidence: number;     // 1.0 for rule-based, 0-1 for LLM
  ruleId?: string;        // which rule matched (if rule-based)
}

// Mapping engine v2 — audit + review-queue + proposal-queue types

/**
 * Per-item audit row written for every mapping attempt. Persists alongside
 * the item so operators can trace why a given DocType was chosen.
 */
export interface MappingDecision {
  decisionId: string;     // PK
  ingestId: string;       // GSI HASH (so we can list all decisions for an item)
  sourceId: string;       // GSI HASH (so we can list decisions per source)
  method: 'rule' | 'llm-match' | 'llm-generate';
  targetTypeId: string | null;
  confidence: number;
  latencyMs: number;
  model: string | null;   // LLM model id (null for rule-based)
  ruleId: string | null;  // for rule-based decisions
  routedTo: 'accepted' | 'needs-review' | 'doctype-proposal' | 'failed';
  fieldMapping: Record<string, string>;
  reason: string | null;  // free-text rationale (LLM may produce this)
  createdAt: string;      // GSI RANGE — sorted-by-time per ingestId/sourceId
}

/**
 * A "needs review" queue entry. Created when an LLM mapping comes back with
 * confidence below the per-source threshold. Operators triage these in the
 * UI; clearing one promotes the suggested mapping or rejects it.
 */
export interface ReviewQueueEntry {
  ingestId: string;       // PK — one entry per item (most recent decision wins)
  sourceId: string;       // GSI HASH (list per-source review queue)
  decisionId: string;     // pointer back to the MappingDecision row
  suggestedTypeId: string | null;
  suggestedFieldMapping: Record<string, string>;
  confidence: number;
  threshold: number;      // the threshold at decision time (for context)
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected';  // GSI RANGE
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
}

/**
 * Auto-discovered DocType proposal. The generative tier produces these when
 * N similar low-confidence items pile up; a human promotes them into a
 * concrete document type.
 */
export interface DocTypeProposalEntry {
  proposalId: string;     // PK
  sourceId: string;       // GSI HASH (proposals per source)
  // Cluster key — the system groups similar low-confidence items by this
  // signature (currently mimeType|extension; can grow into embeddings).
  signature: string;
  sampleIngestIds: string[];        // up to N item ids that triggered this
  proposedName: string;
  proposedDescription: string;
  proposedFields: Array<{ name: string; sectionType: string; required: boolean }>;
  reasoning: string;
  status: 'pending' | 'promoted' | 'rejected';  // GSI RANGE
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
}

/**
 * Per-source mapping configuration. Lives on `IngestSource.config` under
 * adapter-agnostic keys; documented here so the engine and UI agree on
 * the shape.
 *
 * Config keys:
 *   - mapping.confidenceThreshold:  number (default 0.7) — below this, LLM
 *     match results are routed to the needs-review queue instead of being
 *     auto-accepted.
 *   - mapping.llmModel:             string (default 'claude-haiku-4-5') —
 *     the LLM model used for both match and generate tiers. Operators may
 *     override per-source (e.g. Sonnet for high-stakes docs).
 *   - mapping.llmProvider:          string (default 'claude-code') — the
 *     LLM provider plumbing key (matches LLMClientFactory).
 *   - mapping.proposalClusterSize:  number (default 3) — how many similar
 *     low-confidence items must accumulate before the generative tier
 *     emits a DocType proposal.
 */
export interface MappingSourceConfig {
  'mapping.confidenceThreshold'?: number;
  'mapping.llmModel'?: string;
  'mapping.llmProvider'?: string;
  'mapping.proposalClusterSize'?: number;
}

// Core entity types

export interface IngestSource {
  sourceId: string;
  name: string;
  type: 'local' | 's3' | 'google-drive' | 'sharepoint' | 'webhook';
  config: SourceConfig;
  syncSchedule: string | null;    // cron expression or null for manual-only
  mappingRules: MappingRule[];
  defaultPipelineId: string | null;
  status: 'active' | 'paused' | 'error';
  lastSyncAt: string | null;
  lastSyncStats: SyncStats | null;
  createdAt: string;
  updatedAt: string;
}

export type IngestItemStatus = 'queued' | 'mapping' | 'materializing' | 'triggering' | 'done' | 'failed';

export interface IngestItem {
  ingestId: string;
  sourceId: string;
  filePath: string;
  fileHash: string;
  mimeType: string;
  fileSize: number;
  status: IngestItemStatus;
  mappedTypeId: string | null;
  mappingConfidence: number | null;
  mappingMethod: 'rule' | 'llm-match' | 'llm-generate' | null;
  documentId: string | null;
  pipelineRunId: string | null;
  error: string | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface SyncCursorEntry {
  sourceId: string;       // PK
  filePath: string;       // SK
  fileHash: string;
  lastModified: string;
  lastIngestId: string;
  documentId: string | null;
}

// Queue task types

export interface SyncTask {
  sourceId: string;
  triggeredBy: 'schedule' | 'webhook' | 'manual';
  requestedAt: string;
}

// Stats

export interface SyncStats {
  filesFound: number;
  filesNew: number;
  filesUpdated: number;
  filesSkipped: number;
  errors: number;
  durationMs: number;
}

// Progress events (published to EventBus, bridged to WebSocket)

export type IngestEvent =
  | { type: 'sync.started'; sourceId: string; sourceName: string; fileCount: number; timestamp: string }
  | { type: 'sync.file.fetched'; sourceId: string; filePath: string; index: number; total: number; timestamp: string }
  | { type: 'item.status'; ingestId: string; status: IngestItemStatus; detail?: string; timestamp: string }
  | { type: 'item.mapped'; ingestId: string; typeId: string; typeName: string; method: string; confidence: number; timestamp: string }
  | { type: 'item.materialized'; ingestId: string; documentId: string; timestamp: string }
  | { type: 'item.pipeline.spawned'; ingestId: string; runId: string; pipelineName: string; timestamp: string }
  | { type: 'item.failed'; ingestId: string; error: string; retriable: boolean; timestamp: string }
  | { type: 'item.review.triggered'; ingestId: string; documentId: string; pipelineRunId: string; timestamp: string }
  | { type: 'sync.completed'; sourceId: string; stats: SyncStats; timestamp: string }
  | { type: 'source.status'; sourceId: string; status: IngestSource['status']; timestamp: string };

// Adapter interface

export interface SourceAdapter {
  list(config: SourceConfig, cursor: SyncCursor): AsyncGenerator<FileDescriptor>;
  fetch(config: SourceConfig, file: FileDescriptor): Promise<FileContent>;
  push?(config: SourceConfig, documentId: string, content: FileContent): Promise<void>;
}
