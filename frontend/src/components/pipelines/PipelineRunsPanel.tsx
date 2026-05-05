// frontend/src/components/pipelines/PipelineRunsPanel.tsx
//
// Side panel showing pipeline run history. Fetches from the backend API on mount
// and subscribes to WebSocket events for live status updates. Toggled from the
// "Runs" button in the PipelineEditorPage top bar.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { listPipelineRuns } from '../../api/pipelineRuns';
import { useEventStream } from './context/EventStreamContext';
import type { WildcardEvent } from './context/EventStreamContext';
import type { PipelineRun, RunStatus } from '../../types/pipeline';
import { colors, chipStyle } from '../../constants/styles';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface PipelineRunsPanelProps {
  pipelineId: string;
  onClose: () => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDuration(ms?: number): string {
  if (ms == null) return '--';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

function relativeTime(iso: string): string {
  const d = Date.now() - new Date(iso).getTime();
  if (d < 60_000) return 'just now';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  if (d < 259_200_000) return `${Math.floor(d / 86_400_000)}d ago`;
  return new Date(iso).toLocaleDateString();
}

function statusBadge(s: RunStatus): { style: CSSProperties; label: string } {
  switch (s) {
    case 'completed':
      return { style: chipStyle('success'), label: 'Completed' };
    case 'failed':
      return { style: chipStyle('danger'), label: 'Failed' };
    case 'cancelled':
      return { style: chipStyle('neutral'), label: 'Cancelled' };
    case 'running':
      return { style: chipStyle('info'), label: 'Running' };
    case 'pending':
      return { style: chipStyle('neutral'), label: 'Pending' };
    case 'awaiting_approval':
      return { style: chipStyle('warning'), label: 'Awaiting' };
    default:
      return { style: chipStyle('neutral'), label: s };
  }
}

function triggerLabel(run: PipelineRun): string {
  if (run.triggeredBy.userId) return run.triggeredBy.userId;
  return run.triggeredBy.triggerType || 'manual';
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const panelStyle: CSSProperties = {
  width: 360,
  flexShrink: 0,
  borderLeft: `1px solid ${colors.border}`,
  background: colors.surface,
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '12px 16px',
  borderBottom: `1px solid ${colors.border}`,
  flexShrink: 0,
};

const listStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: 0,
  margin: 0,
  listStyle: 'none',
};

const rowStyle: CSSProperties = {
  padding: '10px 16px',
  borderBottom: `1px solid ${colors.border}`,
  cursor: 'pointer',
  transition: 'background 0.1s',
};

const detailOverlayStyle: CSSProperties = {
  position: 'absolute',
  inset: 0,
  background: colors.surface,
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
  zIndex: 2,
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function PipelineRunsPanel({ pipelineId, onClose }: PipelineRunsPanelProps) {
  const [runs, setRuns] = useState<PipelineRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const fetchedRef = useRef<string | null>(null);

  // Fetch runs from API
  const fetchRuns = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await listPipelineRuns(pipelineId, { limit: 50 });
      setRuns(response.runs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load runs');
    } finally {
      setLoading(false);
    }
  }, [pipelineId]);

  // Fetch on mount and when pipelineId changes
  useEffect(() => {
    if (fetchedRef.current !== pipelineId) {
      fetchedRef.current = pipelineId;
      void fetchRuns();
    }
  }, [pipelineId, fetchRuns]);

  // Subscribe to WebSocket events for live updates
  useEventStream('*', useCallback((env: unknown) => {
    const { eventType, payload } = env as WildcardEvent;
    if (!payload || typeof payload !== 'object') return;
    const p = payload as { runId?: string; pipelineId?: string } & Record<string, unknown>;

    // Only handle events for this pipeline
    if (p.pipelineId && p.pipelineId !== pipelineId) return;

    switch (eventType) {
      case 'pipeline.run.started': {
        const ev = payload as {
          runId: string;
          pipelineId: string;
          triggeredBy: PipelineRun['triggeredBy'];
          at: string;
        };
        if (ev.pipelineId !== pipelineId) return;
        const newRun: PipelineRun = {
          id: ev.runId,
          pipelineId: ev.pipelineId,
          pipelineVersion: 0,
          status: 'running',
          triggeredBy: ev.triggeredBy,
          ownerNodeId: 'local',
          startedAt: ev.at,
          currentStepIds: [],
          steps: {},
          context: {},
        };
        setRuns((prev) => [newRun, ...prev.filter((r) => r.id !== ev.runId)]);
        break;
      }
      case 'pipeline.run.completed': {
        const ev = payload as { runId: string; at: string; durationMs: number };
        setRuns((prev) =>
          prev.map((r) =>
            r.id === ev.runId
              ? { ...r, status: 'completed' as RunStatus, completedAt: ev.at, durationMs: ev.durationMs }
              : r,
          ),
        );
        break;
      }
      case 'pipeline.run.failed': {
        const ev = payload as { runId: string; at: string; error: PipelineRun['error'] };
        setRuns((prev) =>
          prev.map((r) =>
            r.id === ev.runId
              ? { ...r, status: 'failed' as RunStatus, completedAt: ev.at, error: ev.error }
              : r,
          ),
        );
        break;
      }
      case 'pipeline.run.cancelled': {
        const ev = payload as { runId: string; at: string };
        setRuns((prev) =>
          prev.map((r) =>
            r.id === ev.runId
              ? { ...r, status: 'cancelled' as RunStatus, completedAt: ev.at }
              : r,
          ),
        );
        break;
      }
      default:
        break;
    }
  }, [pipelineId]));

  // Detail view for a selected run
  const selectedRun = useMemo(
    () => runs.find((r) => r.id === selectedRunId) ?? null,
    [runs, selectedRunId],
  );

  // ---- Render ----

  return (
    <div style={panelStyle} data-testid="pipeline-runs-panel">
      <div style={headerStyle}>
        <span style={{ fontSize: 14, fontWeight: 700, color: colors.textPrimary }}>
          Run History
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close runs panel"
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            fontSize: 16,
            color: colors.textTertiary,
            padding: '2px 6px',
            borderRadius: 4,
          }}
        >
          x
        </button>
      </div>

      <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
        {/* Run detail overlay */}
        {selectedRun && (
          <div style={detailOverlayStyle}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '10px 16px',
                borderBottom: `1px solid ${colors.border}`,
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                onClick={() => setSelectedRunId(null)}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: 13,
                  color: colors.primary,
                  padding: 0,
                  fontFamily: 'inherit',
                }}
              >
                &larr; Back
              </button>
              <span style={{ fontSize: 12, color: colors.textTertiary, fontFamily: 'monospace' }}>
                {selectedRun.id.slice(0, 12)}
              </span>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <DetailRow label="Status">
                  <span style={statusBadge(selectedRun.status).style}>
                    {statusBadge(selectedRun.status).label}
                  </span>
                </DetailRow>
                <DetailRow label="Started">
                  {new Date(selectedRun.startedAt).toLocaleString()}
                </DetailRow>
                {selectedRun.completedAt && (
                  <DetailRow label="Completed">
                    {new Date(selectedRun.completedAt).toLocaleString()}
                  </DetailRow>
                )}
                <DetailRow label="Duration">
                  {formatDuration(selectedRun.durationMs)}
                </DetailRow>
                <DetailRow label="Triggered by">
                  {triggerLabel(selectedRun)}
                </DetailRow>
                <DetailRow label="Trigger type">
                  {selectedRun.triggeredBy.triggerType}
                </DetailRow>
                {selectedRun.error && (
                  <div style={{ marginTop: 8 }}>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: colors.state.failed,
                        marginBottom: 4,
                        textTransform: 'uppercase',
                      }}
                    >
                      Error
                    </div>
                    <div
                      style={{
                        padding: '8px 10px',
                        background: '#fef2f2',
                        borderRadius: 6,
                        fontSize: 12,
                        color: '#991b1b',
                        fontFamily: 'monospace',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                      }}
                    >
                      {selectedRun.error.message}
                      {selectedRun.error.nodeId && (
                        <div style={{ marginTop: 4, fontSize: 11, color: '#b91c1c' }}>
                          at node: {selectedRun.error.nodeId}
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {/* Steps summary */}
                {Object.keys(selectedRun.steps).length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: colors.textSecondary,
                        marginBottom: 6,
                        textTransform: 'uppercase',
                      }}
                    >
                      Steps ({Object.keys(selectedRun.steps).length})
                    </div>
                    {Object.entries(selectedRun.steps).map(([stepId, step]) => {
                      const badge = statusBadge(step.status as RunStatus);
                      return (
                        <div
                          key={stepId}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '4px 0',
                            fontSize: 12,
                          }}
                        >
                          <span style={badge.style}>{badge.label}</span>
                          <span
                            style={{
                              fontFamily: 'monospace',
                              color: colors.textSecondary,
                              fontSize: 11,
                            }}
                          >
                            {stepId.slice(0, 10)}
                          </span>
                          {step.durationMs != null && (
                            <span style={{ color: colors.textTertiary, fontSize: 11, marginLeft: 'auto' }}>
                              {formatDuration(step.durationMs)}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {/* Raw JSON for debugging */}
                <div style={{ marginTop: 12 }}>
                  <details>
                    <summary
                      style={{
                        fontSize: 11,
                        color: colors.textTertiary,
                        cursor: 'pointer',
                        userSelect: 'none',
                      }}
                    >
                      Raw snapshot JSON
                    </summary>
                    <pre
                      style={{
                        marginTop: 6,
                        padding: 10,
                        background: colors.surfaceInset,
                        border: `1px solid ${colors.border}`,
                        borderRadius: 6,
                        fontSize: 10,
                        overflow: 'auto',
                        maxHeight: 300,
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-all',
                      }}
                    >
                      {JSON.stringify(selectedRun, null, 2)}
                    </pre>
                  </details>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Run list */}
        {loading && runs.length === 0 && (
          <div
            style={{
              padding: 24,
              textAlign: 'center',
              color: colors.textTertiary,
              fontSize: 13,
            }}
          >
            Loading runs...
          </div>
        )}

        {error && (
          <div
            style={{
              padding: 16,
              textAlign: 'center',
              color: colors.state.failed,
              fontSize: 12,
            }}
          >
            {error}
            <button
              type="button"
              onClick={() => void fetchRuns()}
              style={{
                display: 'block',
                margin: '8px auto 0',
                fontSize: 12,
                color: colors.primary,
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                fontFamily: 'inherit',
                textDecoration: 'underline',
              }}
            >
              Retry
            </button>
          </div>
        )}

        {!loading && !error && runs.length === 0 && (
          <div
            style={{
              padding: 24,
              textAlign: 'center',
              color: colors.textTertiary,
              fontSize: 13,
            }}
          >
            No runs yet. Trigger this pipeline to see history here.
          </div>
        )}

        {runs.length > 0 && (
          <ul style={listStyle}>
            {runs.map((run) => {
              const badge = statusBadge(run.status);
              return (
                <li
                  key={run.id}
                  data-testid={`runs-panel-row-${run.id}`}
                  onClick={() => setSelectedRunId(run.id)}
                  onMouseEnter={(e) => {
                    (e.currentTarget as HTMLElement).style.background = colors.surfaceHover;
                  }}
                  onMouseLeave={(e) => {
                    (e.currentTarget as HTMLElement).style.background = 'transparent';
                  }}
                  style={rowStyle}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={badge.style}>{badge.label}</span>
                    <span
                      style={{
                        fontSize: 12,
                        color: colors.textSecondary,
                        fontFamily: 'monospace',
                      }}
                    >
                      {run.id.slice(0, 8)}
                    </span>
                    <span
                      style={{
                        marginLeft: 'auto',
                        fontSize: 11,
                        color: colors.textTertiary,
                      }}
                    >
                      {relativeTime(run.startedAt)}
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      marginTop: 4,
                      fontSize: 11,
                      color: colors.textTertiary,
                    }}
                  >
                    <span>{formatDuration(run.durationMs)}</span>
                    <span style={{ marginLeft: 'auto' }}>{triggerLabel(run)}</span>
                  </div>
                  {run.error && (
                    <div
                      style={{
                        marginTop: 4,
                        fontSize: 11,
                        color: colors.state.failed,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {run.error.message}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detail row helper
// ---------------------------------------------------------------------------

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
      <span
        style={{
          fontSize: 11,
          fontWeight: 600,
          color: colors.textTertiary,
          minWidth: 80,
          textTransform: 'uppercase',
        }}
      >
        {label}
      </span>
      <span style={{ fontSize: 13, color: colors.textPrimary }}>{children}</span>
    </div>
  );
}
