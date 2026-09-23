// The mockup's twelve pipelines as `usePipelineCatalog` would return them:
// three work-type groups (5 / 2 / 5), one row with "1 of 5 failed · 29m ago",
// one with "Failed · 10h ago", one user draft, the rest published system
// pipelines with no runs. `NOW` is fixed so the relative times are stable.

import type { PipelineCatalogEntry, PipelineRunRollup, RunItemStatus } from '@connorhoehn/realtime-modules/client';

export const NOW = Date.parse('2026-09-23T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function rollup(id: string, lastRunStatus: RunItemStatus, lastRunAt: string, failedOfRecent = 0, recentCount = 5): PipelineRunRollup {
  return {
    pipelineId: id,
    lastRunId: `${id}-run-1`,
    lastRunAt,
    lastRunStatus,
    recent: Array.from({ length: recentCount }, (_, i) => ({
      runId: `${id}-run-${i + 1}`,
      status: i === 0 ? lastRunStatus : i <= failedOfRecent && lastRunStatus !== 'failed' ? 'failed' : 'completed',
      startedAt: lastRunAt,
    })),
    failedOfRecent,
    runningCount: lastRunStatus === 'running' ? 1 : 0,
    updatedAt: lastRunAt,
  };
}

function entry(partial: Partial<PipelineCatalogEntry> & Pick<PipelineCatalogEntry, 'id' | 'name' | 'kind' | 'status'>): PipelineCatalogEntry {
  return {
    version: 1,
    createdAt: ago(30 * 86_400_000),
    updatedAt: ago(86_400_000),
    createdBy: 'system',
    rollup: null,
    readOnly: true,
    ...partial,
  };
}

export const CATALOG_ENTRIES: PipelineCatalogEntry[] = [
  entry({ id: 'document-agent-edit', name: 'Document agent edit', description: 'Edit a document from an instruction', route: ['/doc', 'Read', 'Plan', 'Approval', 'Suggestions'], kind: 'document', status: 'published', rollup: rollup('document-agent-edit', 'completed', ago(5 * 60_000)) }),
  entry({ id: 'document-transform', name: 'Document transform', description: 'Transform a document into a new format', kind: 'document', status: 'published' }),
  entry({ id: 'document-suggestion-review', name: 'Document suggestion review', description: 'Review proposed changes before applying them', kind: 'document', status: 'published' }),
  entry({ id: 'presentation-edit', name: 'Presentation edit', description: 'Edit a presentation from a request', route: ['/deck', 'Read', 'Plan', 'Approval', 'Apply'], kind: 'presentation', status: 'published', rollup: rollup('presentation-edit', 'completed', ago(29 * 60_000), 1) }),
  entry({ id: 'diagram-from-description', name: 'Diagram from a description', description: 'Turn a description into a diagram', kind: 'diagram', status: 'published' }),
  entry({ id: 'agent-loop', name: 'Agent loop', description: 'Run an agent on a work item', route: ['/agent', 'Plan', 'Devbox', 'Review'], kind: 'agent', status: 'published', rollup: rollup('agent-loop', 'failed', ago(10 * 3_600_000), 1, 3) }),
  entry({ id: 'zz-scratch', name: 'ZZ scratch live output test', description: 'Test live output', kind: 'experiment', status: 'draft', readOnly: false, createdBy: 'test-user', origin: { kind: 'blank' } }),
  entry({ id: 'recording-finalize', name: 'Recording finalize', description: 'Prepare a completed recording', kind: 'recording', status: 'published' }),
  entry({ id: 'call-transcription', name: 'Call transcription', description: 'Transcribe a recorded call', kind: 'call', status: 'published' }),
  entry({ id: 'thread-summary', name: 'Thread summary', description: 'Summarise a conversation', kind: 'conversation', status: 'published' }),
  entry({ id: 'image-variants', name: 'Image variants', description: 'Generate variants of an image', kind: 'media', status: 'published' }),
  entry({ id: 'live-captions', name: 'Live captions', description: 'Caption a call as it happens', kind: 'recording', status: 'published' }),
];
