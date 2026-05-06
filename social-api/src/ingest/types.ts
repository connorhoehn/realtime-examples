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

// Core entity types

export interface IngestSource {
  sourceId: string;
  name: string;
  type: 'local' | 's3' | 'google-drive' | 'sharepoint' | 'webhook' | 'confluence';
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
