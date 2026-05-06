// frontend/src/types/ingest.ts
//
// Data model for the ingest subsystem — source configurations, mapping rules,
// sync stats, and ingest items flowing through the pipeline.

// ---------------------------------------------------------------------------
// Mapping rules
// ---------------------------------------------------------------------------

export interface MappingRule {
  /** Glob or regex pattern matching source file paths. */
  pattern: string;
  /** Document type to assign when pattern matches. */
  documentTypeId: string;
  /** Optional pipeline to trigger on ingest. Overrides source-level default. */
  pipelineId?: string;
  /** Priority when multiple rules match — higher wins. */
  priority: number;
}

// ---------------------------------------------------------------------------
// Sync stats
// ---------------------------------------------------------------------------

export interface SyncStats {
  filesDiscovered: number;
  filesIngested: number;
  filesSkipped: number;
  filesFailed: number;
  durationMs: number;
}

// ---------------------------------------------------------------------------
// Source configuration
// ---------------------------------------------------------------------------

export type IngestSourceType = 'local' | 's3' | 'google-drive' | 'sharepoint' | 'webhook';
export type IngestSourceStatus = 'active' | 'paused' | 'error';

export interface IngestSource {
  sourceId: string;
  name: string;
  type: IngestSourceType;
  config: Record<string, unknown>;
  syncSchedule: string | null;
  mappingRules: MappingRule[];
  defaultPipelineId: string | null;
  status: IngestSourceStatus;
  lastSyncAt: string | null;
  lastSyncStats: SyncStats | null;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Ingest items
// ---------------------------------------------------------------------------

export type IngestItemStatus = 'queued' | 'mapping' | 'materializing' | 'triggering' | 'done' | 'failed';

export type IngestMappingMethod = 'rule' | 'llm-match' | 'llm-generate';

export interface IngestItem {
  itemId: string;
  sourceId: string;
  sourcePath: string;
  status: IngestItemStatus;
  documentTypeId: string | null;
  documentId: string | null;
  pipelineRunId: string | null;
  mappingMethod: IngestMappingMethod | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}
