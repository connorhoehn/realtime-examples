// frontend/src/components/pipelines/PipelineRunReplayPage.tsx
//
// Route: /pipelines/:pipelineId/runs/:runId — historical run replay per
// PIPELINES_PLAN.md §18.5.
//
// Same overall frame as the editor, but:
//   - Palette is hidden (read-only mode) — canvas takes its space.
//   - Canvas is passed a readOnly flag (sibling agent may not wire it yet —
//     see TODO below).
//   - Top bar shows breadcrumb + "Run from <date> by <user>" + Re-run + ⋯.
//   - Bottom is a scrubber strip placeholder (Phase 1 stubs, wired in Phase 5).

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { CSSProperties } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';

import {
  PipelineEditorProvider,
  usePipelineEditor,
} from './context/PipelineEditorContext';
import {
  PipelineRunsProvider,
  usePipelineRuns,
} from './context/PipelineRunsContext';
import { EventStreamProvider } from './context/EventStreamContext';
import { usePipelineRunChannelSubscription } from './context/WebSocketEventAdapter';
import { duplicatePipeline } from './persistence/pipelineStorage';
import { useRunCost } from './cost/useRunCost';
import { formatUsd } from './cost/llmPricing';
import { getPipelineSource } from './hooks/usePipelineSource';
import { colors } from '../../constants/styles';
import type { NodeType, PipelineEdge, PipelineRun, RunStatus, StepExecution } from '../../types/pipeline';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(iso: string | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const opts: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  };
  return new Intl.DateTimeFormat(undefined, opts).format(d);
}

function downloadJSON(filename: string, json: string): void {
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function statusChipVariant(
  status: RunStatus,
): { label: string; bg: string; fg: string } {
  switch (status) {
    case 'completed':
      return { label: 'Completed', bg: '#f0fdf4', fg: '#16a34a' };
    case 'failed':
      return { label: 'Failed', bg: '#fef2f2', fg: '#dc2626' };
    case 'cancelled':
      return { label: 'Cancelled', bg: '#f1f5f9', fg: '#475569' };
    case 'awaiting_approval':
      return { label: 'Awaiting approval', bg: '#fffbeb', fg: '#d97706' };
    case 'running':
      return { label: 'Running', bg: '#eff6ff', fg: '#2563eb' };
    case 'pending':
      return { label: 'Pending', bg: '#f1f5f9', fg: '#475569' };
    default:
      return { label: status, bg: '#f1f5f9', fg: '#475569' };
  }
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const pageStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  height: 0,
  overflow: 'hidden',
  background: colors.surfaceInset,
  fontFamily: 'inherit',
  color: colors.textPrimary,
  borderRadius: 8,
  border: `1px solid ${colors.border}`,
};

const topBarStyle: CSSProperties = {
  height: 44,
  flexShrink: 0,
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  padding: '0 12px',
  borderBottom: `1px solid ${colors.border}`,
  background: colors.surface,
  position: 'relative',
  zIndex: 5,
};


const iconBtnStyle: CSSProperties = {
  width: 28,
  height: 28,
  padding: 0,
  background: 'transparent',
  color: colors.textSecondary,
  border: 'none',
  borderRadius: 6,
  cursor: 'pointer',
  fontSize: 16,
  lineHeight: 1,
  fontFamily: 'inherit',
};

const chipStyle = (bg: string, fg: string): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '2px 8px',
  borderRadius: 4,
  fontSize: 11,
  fontWeight: 600,
  fontFamily: 'inherit',
  lineHeight: 1.4,
  whiteSpace: 'nowrap',
  background: bg,
  color: fg,
});

const popoverStyle: CSSProperties = {
  position: 'absolute',
  top: '100%',
  right: 0,
  marginTop: 6,
  background: colors.surface,
  border: `1px solid ${colors.border}`,
  borderRadius: 8,
  boxShadow: '0 12px 28px rgba(15,23,42,0.14)',
  minWidth: 200,
  zIndex: 20,
  overflow: 'hidden',
};

const menuBtnStyle: CSSProperties = {
  display: 'block',
  width: '100%',
  textAlign: 'left',
  padding: '8px 14px',
  fontSize: 13,
  border: 'none',
  background: 'transparent',
  cursor: 'pointer',
  fontFamily: 'inherit',
  color: colors.textPrimary,
};

const rerunBtnStyle: CSSProperties = {
  padding: '6px 14px',
  fontSize: 13,
  fontWeight: 600,
  background: colors.primary,
  color: '#ffffff',
  border: 'none',
  borderRadius: 6,
  cursor: 'pointer',
  fontFamily: 'inherit',
  flexShrink: 0,
};

// Scrubber styles live in `replay/Scrubber.tsx` — extracted to keep this page
// under the 700-line guideline in PIPELINES_PLAN.md §18.5.

// ---------------------------------------------------------------------------
// Outer page — route param validation + providers
// ---------------------------------------------------------------------------

export default function PipelineRunReplayPage() {
  const { pipelineId, runId } = useParams<{
    pipelineId: string;
    runId: string;
  }>();

  if (!pipelineId || !runId) {
    return <Navigate to="/pipelines" replace />;
  }

  return (
    <EventStreamProvider source={getPipelineSource()}>
      <PipelineEditorProvider pipelineId={pipelineId}>
        <PipelineRunsProvider>
          <ReplayFrame pipelineId={pipelineId} runId={runId} />
        </PipelineRunsProvider>
      </PipelineEditorProvider>
    </EventStreamProvider>
  );
}

// ---------------------------------------------------------------------------
// Inner frame — consumes editor + runs context
// ---------------------------------------------------------------------------

interface ReplayFrameProps {
  pipelineId: string;
  runId: string;
}

function ReplayFrame({ pipelineId, runId }: ReplayFrameProps) {
  const navigate = useNavigate();
  const editor = usePipelineEditor();
  const runs = usePipelineRuns();
  const { definition } = editor;

  // Fetch run from API if not in WebSocket context (historical runs)
  const [fetchedRun, setFetchedRun] = useState<PipelineRun | null>(null);
  useEffect(() => {
    if (runs.runs[runId]) return;
    let cancelled = false;
    import('../../api/pipelineRuns').then(({ getPipelineRun }) => {
      getPipelineRun(pipelineId, runId).then((r) => {
        if (!cancelled && r) setFetchedRun(r);
      });
    });
    return () => { cancelled = true; };
  }, [pipelineId, runId, runs.runs]);

  const run: PipelineRun | undefined = runs.runs[runId] ?? fetchedRun ?? undefined;

  usePipelineRunChannelSubscription(runId, {
    enabled: getPipelineSource() === 'websocket',
  });

  const runCost = useRunCost(run ?? null);

  // ── Node data map — carries full config for each node ────────────────
  const nodeDataMap = useMemo<Record<string, { type: NodeType; data: Record<string, unknown> }>>(() => {
    const map: Record<string, { type: NodeType; data: Record<string, unknown> }> = {};
    if (!definition) return map;
    for (const node of definition.nodes) {
      map[node.id] = { type: node.data.type as NodeType, data: node.data as unknown as Record<string, unknown> };
    }
    return map;
  }, [definition]);


  // ── Overflow menu ────────────────────────────────────────────────────
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current && !menuRef.current.contains(t)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  // ── Re-run ───────────────────────────────────────────────────────────
  const handleReRun = useCallback(async () => {
    if (!run) {
      // No known run — still allow a fresh run with an empty payload.
      try {
        const newRunId = await runs.triggerRun(pipelineId);
        navigate(`/pipelines/${pipelineId}/runs/${newRunId}`);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('[PipelineRunReplay] re-run failed', err);
      }
      return;
    }
    try {
      const newRunId = await runs.triggerRun(
        pipelineId,
        run.triggeredBy.payload,
      );
      navigate(`/pipelines/${pipelineId}/runs/${newRunId}`);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[PipelineRunReplay] re-run failed', err);
    }
  }, [run, runs, pipelineId, navigate]);

  // ── Menu handlers ────────────────────────────────────────────────────
  const handleCopyRunId = async () => {
    setMenuOpen(false);
    try {
      await navigator.clipboard?.writeText(runId);
    } catch {
      // ignore — clipboard may not be available
    }
  };

  const handleExportRun = () => {
    setMenuOpen(false);
    if (!run) return;
    const json = JSON.stringify(run, null, 2);
    downloadJSON(`run-${runId}.json`, json);
  };

  const handleOpenAsNewDraft = () => {
    setMenuOpen(false);
    if (!definition) return;
    const clone = duplicatePipeline(
      definition.id,
      `${definition.name} (from run)`,
    );
    if (clone) navigate(`/pipelines/${clone.id}`);
  };

  // ── Missing-run fallback ─────────────────────────────────────────────
  if (!run) {
    return (
      <div style={pageStyle} data-testid="pipeline-replay-missing">
        <div style={topBarStyle}>
          <button
            type="button"
            onClick={() => navigate(`/pipelines/${pipelineId}`)}
            style={iconBtnStyle}
            aria-label="Back to pipeline"
            title="Back to pipeline"
          >
            ←
          </button>
          <div
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: colors.textPrimary,
            }}
          >
            {definition?.name ?? 'Pipeline'}
          </div>
        </div>
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 14,
            padding: 32,
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: 14, color: colors.textSecondary }}>
            Run not available — it may have been trimmed from history.
          </div>
          <button
            type="button"
            onClick={() => navigate(`/pipelines/${pipelineId}`)}
            style={{
              padding: '7px 16px',
              fontSize: 13,
              fontWeight: 600,
              background: colors.primary,
              color: '#fff',
              border: 'none',
              borderRadius: 7,
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            Back to pipeline
          </button>
        </div>
      </div>
    );
  }

  const statusChip = statusChipVariant(run.status);
  const triggeredByLabel = run.triggeredBy.userId ?? run.triggeredBy.triggerType;
  const costLabel = formatUsd(runCost);

  return (
    <div style={pageStyle} data-testid="pipeline-replay">
      {/* ── Top bar ───────────────────────────────────────────────── */}
      <div style={topBarStyle}>
        <button
          type="button"
          onClick={() => navigate(`/pipelines/${pipelineId}`)}
          style={iconBtnStyle}
          aria-label="Back to pipeline"
          title="Back to pipeline"
        >
          ←
        </button>

        <div
          style={{
            fontSize: 13,
            fontWeight: 700,
            color: colors.textPrimary,
            maxWidth: 220,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={definition?.name ?? pipelineId}
        >
          {definition?.name ?? pipelineId}
        </div>

        <span style={{ color: colors.textTertiary, fontSize: 12 }}>·</span>

        <div
          style={{
            fontSize: 12,
            color: colors.textSecondary,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          data-testid="replay-subtitle"
        >
          Run from {formatDate(run.startedAt)} by {triggeredByLabel}
        </div>

        <span
          style={{ color: colors.textTertiary, fontSize: 12 }}
          data-testid="replay-cost"
        >
          · {costLabel}
        </span>

        <span style={chipStyle(statusChip.bg, statusChip.fg)}>
          {statusChip.label}
        </span>

        {run.status === 'failed' && run.error?.errorCategory ? (
          <span
            style={{
              padding: '4px 8px',
              fontSize: 11,
              fontWeight: 600,
              borderRadius: 4,
              background: '#fef2f2',
              color: '#991b1b',
              whiteSpace: 'nowrap',
            }}
            title={run.error.message || 'Error details unavailable'}
          >
            {run.error.errorCategory}
          </span>
        ) : null}

        <div style={{ flex: 1 }} />

        <button
          type="button"
          onClick={handleReRun}
          style={rerunBtnStyle}
          data-testid="rerun-button"
          title="Re-run with the original trigger payload"
        >
          ↻ Re-run
        </button>

        <div style={{ position: 'relative' }} ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((x) => !x)}
            aria-label="More actions"
            style={iconBtnStyle}
            data-testid="replay-overflow-btn"
          >
            ⋯
          </button>
          {menuOpen ? (
            <div style={popoverStyle}>
              <button style={menuBtnStyle} onClick={handleCopyRunId}>
                Copy runId
              </button>
              <button style={menuBtnStyle} onClick={handleExportRun}>
                Export run JSON
              </button>
              <button style={menuBtnStyle} onClick={handleOpenAsNewDraft}>
                Open as new draft
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* ── Threaded step detail — fills workspace ─────────────────── */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <div style={{ flex: 1, overflow: 'auto', padding: '20px 28px', background: colors.surface }}>
          {/* Run summary header */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: colors.textPrimary }}>
              Steps ({Object.keys(run.steps).length})
            </h3>
            <span style={{ fontSize: 12, color: colors.textTertiary }}>
              {run.startedAt ? new Date(run.startedAt).toLocaleTimeString() : ''} — {run.completedAt ? new Date(run.completedAt).toLocaleTimeString() : 'in progress'}
            </span>
            {run.durationMs != null && (
              <span style={{ fontSize: 12, color: colors.textSecondary, marginLeft: 'auto' }}>
                Total: {run.durationMs < 1000 ? `${run.durationMs}ms` : `${(run.durationMs / 1000).toFixed(1)}s`}
              </span>
            )}
          </div>

          {/* Run-level error (top) */}
          {run.error && (
            <div style={{
              marginBottom: 16,
              padding: '12px 16px',
              background: '#fef2f2',
              border: '1px solid #fecaca',
              borderRadius: 8,
              fontSize: 13,
              color: '#991b1b',
            }}>
              <strong>Run failed:</strong> {run.error.message}
              {run.error.nodeId && run.error.nodeId !== 'unknown' && (
                <span style={{ marginLeft: 8, fontSize: 11, color: '#b91c1c' }}>
                  at node {run.error.nodeId.slice(0, 8)}
                </span>
              )}
            </div>
          )}

          {/* Threaded step list with fork nesting */}
          <StepTree
            steps={run.steps}
            nodeDataMap={nodeDataMap}
            edges={definition?.edges}
          />
        </div>
      </div>

    </div>
  );
}

// ---------------------------------------------------------------------------
// StepTree — builds a nested tree from steps + edges, fork children indented
// ---------------------------------------------------------------------------

interface StepTreeProps {
  steps: Record<string, StepExecution>;
  nodeDataMap: Record<string, { type: NodeType; data: Record<string, unknown> }>;
  edges?: PipelineEdge[];
}

interface StepTreeNode {
  stepId: string;
  step: StepExecution;
  branch?: string;
  children: StepTreeNode[];
}

function StepTree({ steps, nodeDataMap, edges }: StepTreeProps) {
  const tree = useMemo(() => {
    const sorted = Object.entries(steps).sort(([, a], [, b]) => {
      const aT = a.completedAt ? Date.parse(a.completedAt) - (a.durationMs ?? 0) : 0;
      const bT = b.completedAt ? Date.parse(b.completedAt) - (b.durationMs ?? 0) : 0;
      return aT - bT;
    });

    if (!edges || edges.length === 0) {
      return sorted.map(([stepId, step]) => ({
        stepId,
        step,
        children: [],
      }));
    }

    // Resolve composite step keys like "llm-1:2" back to base nodeId "llm-1"
    const baseNodeId = (key: string) => {
      const colonIdx = key.lastIndexOf(':');
      if (colonIdx > 0) {
        const suffix = key.slice(colonIdx + 1);
        if (/^\d+$/.test(suffix)) return key.slice(0, colonIdx);
      }
      return key;
    };

    // Find fork nodes present in this run
    const forkNodes = new Set<string>();
    for (const [id] of sorted) {
      const base = baseNodeId(id);
      if (nodeDataMap[base]?.type === 'fork') forkNodes.add(base);
    }

    // Build per-branch edges: forkId → [{branch, targetNodeId}]
    // Each branch edge claims exactly ONE step execution from that target nodeId
    const branchEdges: { forkId: string; branch: string; targetNodeId: string }[] = [];
    for (const edge of edges) {
      if (forkNodes.has(edge.source) && edge.sourceHandle.startsWith('branch-')) {
        branchEdges.push({ forkId: edge.source, branch: edge.sourceHandle, targetNodeId: edge.target });
      }
    }

    // Each branch edge claims exactly one step execution. When the same node
    // executes multiple times (composite keys), each branch gets one; extras
    // stay top-level. Steps are sorted by start time so earlier executions
    // are claimed first.
    const claimed = new Set<string>();
    const forkChildren = new Map<string, StepTreeNode[]>();

    for (const { forkId, branch, targetNodeId } of branchEdges) {
      const forkKey = sorted.find(([id]) => baseNodeId(id) === forkId)?.[0] ?? forkId;
      if (!forkChildren.has(forkKey)) forkChildren.set(forkKey, []);

      // Find first unclaimed step whose baseNodeId matches this branch target
      const match = sorted.find(([id]) => baseNodeId(id) === targetNodeId && !claimed.has(id));
      if (!match) continue;

      const [stepId, step] = match;
      claimed.add(stepId);
      forkChildren.get(forkKey)!.push({ stepId, step, branch, children: [] });
    }

    // Build tree: unclaimed steps are top-level roots
    const rootNodes: StepTreeNode[] = [];
    for (const [stepId, step] of sorted) {
      if (claimed.has(stepId)) continue;
      rootNodes.push({ stepId, step, children: [] });
    }

    // Attach children to their fork nodes
    for (const node of rootNodes) {
      const children = forkChildren.get(node.stepId);
      if (children) node.children = children;
    }

    return rootNodes;
  }, [steps, nodeDataMap, edges]);

  // Resolve composite key to base nodeId for lookups
  const resolveNode = (stepId: string) => {
    if (nodeDataMap[stepId]) return nodeDataMap[stepId];
    const colonIdx = stepId.lastIndexOf(':');
    if (colonIdx > 0 && /^\d+$/.test(stepId.slice(colonIdx + 1))) {
      return nodeDataMap[stepId.slice(0, colonIdx)];
    }
    return undefined;
  };

  return (
    <div style={{ position: 'relative' }}>
      {/* Thread line */}
      <div style={{
        position: 'absolute',
        left: 15,
        top: 24,
        bottom: 24,
        width: 2,
        background: colors.border,
        borderRadius: 1,
      }} />

      {tree.map((node, idx) => (
        <React.Fragment key={node.stepId}>
          <StepThread
            stepId={node.stepId}
            step={node.step}
            index={idx}
            nodeType={resolveNode(node.stepId)?.type ?? 'unknown'}
            nodeConfig={resolveNode(node.stepId)?.data}
          />
          {/* Nested branch children — grouped by branch */}
          {node.children.length > 0 && (() => {
            const branches = new Map<string, StepTreeNode[]>();
            for (const child of node.children) {
              const key = child.branch ?? 'default';
              if (!branches.has(key)) branches.set(key, []);
              branches.get(key)!.push(child);
            }
            let childCounter = idx + 1;
            return (
              <div style={{ marginLeft: 36, paddingLeft: 20, borderLeft: `2px dashed ${colors.border}`, marginBottom: 4 }}>
                {Array.from(branches.entries()).map(([branch, children], branchIdx) => (
                  <div key={branch}>
                    <div style={{
                      fontSize: 10,
                      fontWeight: 600,
                      color: colors.textTertiary,
                      textTransform: 'uppercase',
                      padding: '4px 0 2px',
                      marginTop: branchIdx === 0 ? 4 : 8,
                    }}>
                      {branch.replace('-', ' ')}
                    </div>
                    {children.map((child) => {
                      const thisIdx = childCounter++;
                      return (
                        <StepThread
                          key={child.stepId}
                          stepId={child.stepId}
                          step={child.step}
                          index={thisIdx}
                          nodeType={resolveNode(child.stepId)?.type ?? 'unknown'}
                          nodeConfig={resolveNode(child.stepId)?.data}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            );
          })()}
        </React.Fragment>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// StepThread — expandable threaded step card
// ---------------------------------------------------------------------------

interface StepThreadProps {
  stepId: string;
  step: StepExecution;
  index: number;
  nodeType: string;
  nodeConfig?: Record<string, unknown>;
}

function StepThread({ stepId, step, index, nodeType, nodeConfig }: StepThreadProps) {
  const [expanded, setExpanded] = useState(false);

  const output = step.output as Record<string, unknown> | undefined;
  const llmResponse = output?.response as string | undefined;
  const llmData = step.llm;
  const input = step.input as Record<string, unknown> | undefined;
  const statusColor = step.status === 'completed' ? '#16a34a'
    : step.status === 'failed' ? '#dc2626'
    : step.status === 'running' ? '#2563eb' : '#94a3b8';

  return (
    <div style={{ position: 'relative', paddingLeft: 36, marginBottom: 4 }}>
      {/* Thread node dot */}
      <div style={{
        position: 'absolute',
        left: 10,
        top: 14,
        width: 12,
        height: 12,
        borderRadius: '50%',
        background: statusColor,
        border: '2px solid #fff',
        boxShadow: '0 0 0 1px ' + colors.border,
        zIndex: 1,
      }} />

      {/* Collapsed row — always clickable */}
      <div
        onClick={() => setExpanded(!expanded)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '10px 14px',
          background: expanded ? colors.surfaceInset : colors.surface,
          border: `1px solid ${expanded ? statusColor + '40' : colors.border}`,
          borderRadius: expanded ? '8px 8px 0 0' : 8,
          cursor: 'pointer',
          transition: 'background 0.1s',
        }}
      >
        <span style={{
          fontSize: 10,
          color: colors.textTertiary,
          transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)',
          transition: 'transform 0.15s',
          flexShrink: 0,
        }}>
          ▶
        </span>
        <span style={{
          fontSize: 10, fontWeight: 700, color: '#fff', background: statusColor,
          padding: '2px 6px', borderRadius: 3, textTransform: 'uppercase', flexShrink: 0,
        }}>
          {step.status}
        </span>
        <span style={{ fontSize: 13, fontWeight: 600, color: colors.textPrimary }}>
          {index + 1}. {nodeType}
        </span>
        <span style={{ fontSize: 11, fontFamily: 'monospace', color: colors.textTertiary }}>
          {stepId.slice(0, 8)}
        </span>
        {step.durationMs != null && (
          <span style={{ fontSize: 11, color: colors.textTertiary, marginLeft: 'auto' }}>
            {step.durationMs < 1000 ? `${step.durationMs}ms` : `${(step.durationMs / 1000).toFixed(1)}s`}
          </span>
        )}
        {llmData && (
          <span style={{ fontSize: 10, color: colors.textTertiary, fontFamily: 'monospace' }}>
            {llmData.tokensIn + llmData.tokensOut} tok
          </span>
        )}
        {output?.tokensIn != null && !llmData && (
          <span style={{ fontSize: 10, color: colors.textTertiary, fontFamily: 'monospace' }}>
            {Number(output.tokensIn) + Number(output.tokensOut)} tok
          </span>
        )}
      </div>

      {/* Expanded detail panel — always available */}
      {expanded && (
        <div style={{
          border: `1px solid ${statusColor}40`,
          borderTop: 'none',
          borderRadius: '0 0 8px 8px',
          background: colors.surface,
          overflow: 'hidden',
        }}>
          {/* Event timeline table */}
          <StepSection title="Execution Timeline">
            <table style={{ width: '100%', fontSize: 11, borderCollapse: 'collapse', fontFamily: 'monospace' }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${colors.border}` }}>
                  <th style={thStyle}>Event</th>
                  <th style={thStyle}>Time</th>
                  <th style={thStyle}>Detail</th>
                </tr>
              </thead>
              <tbody>
                {step.startedAt && (
                  <tr style={{ borderBottom: `1px solid ${colors.border}` }}>
                    <td style={tdStyle}><span style={eventChipStyle('#2563eb')}>started</span></td>
                    <td style={tdStyle}>{new Date(step.startedAt).toLocaleTimeString()}</td>
                    <td style={tdStyle}>Node {stepId.slice(0, 8)} ({nodeType}) began execution</td>
                  </tr>
                )}
                {llmData?.streamOpened && (
                  <tr style={{ borderBottom: `1px solid ${colors.border}` }}>
                    <td style={tdStyle}><span style={eventChipStyle('#7c3aed')}>stream.opened</span></td>
                    <td style={tdStyle}>—</td>
                    <td style={tdStyle}>LLM stream connection established</td>
                  </tr>
                )}
                {llmData?.firstTokenLatencyMs != null && (
                  <tr style={{ borderBottom: `1px solid ${colors.border}` }}>
                    <td style={tdStyle}><span style={eventChipStyle('#7c3aed')}>first.token</span></td>
                    <td style={tdStyle}>+{llmData.firstTokenLatencyMs}ms</td>
                    <td style={tdStyle}>First token received from LLM</td>
                  </tr>
                )}
                {step.completedAt && step.status === 'completed' && (
                  <tr style={{ borderBottom: `1px solid ${colors.border}` }}>
                    <td style={tdStyle}><span style={eventChipStyle('#16a34a')}>completed</span></td>
                    <td style={tdStyle}>{new Date(step.completedAt).toLocaleTimeString()}</td>
                    <td style={tdStyle}>
                      Finished in {step.durationMs != null ? (step.durationMs < 1000 ? `${step.durationMs}ms` : `${(step.durationMs / 1000).toFixed(1)}s`) : '—'}
                    </td>
                  </tr>
                )}
                {step.status === 'failed' && (
                  <tr style={{ borderBottom: `1px solid ${colors.border}` }}>
                    <td style={tdStyle}><span style={eventChipStyle('#dc2626')}>failed</span></td>
                    <td style={tdStyle}>{step.completedAt ? new Date(step.completedAt).toLocaleTimeString() : '—'}</td>
                    <td style={tdStyle}>{step.error ?? 'Unknown error'}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </StepSection>

          {/* Node configuration — the actual inputs defined on the node */}
          <StepSection title="Node Configuration">
            {nodeConfig && Object.keys(nodeConfig).length > 1 ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 16px', fontSize: 12 }}>
                {Object.entries(nodeConfig)
                  .filter(([k]) => k !== 'type')
                  .map(([key, value]) => (
                    <React.Fragment key={key}>
                      <span style={{ color: colors.textTertiary, fontWeight: 500 }}>{key}</span>
                      <span style={{
                        fontFamily: typeof value === 'string' && value.length > 60 ? 'inherit' : 'monospace',
                        color: colors.textSecondary,
                        whiteSpace: typeof value === 'string' && value.length > 60 ? 'pre-wrap' : 'nowrap',
                        wordBreak: 'break-word',
                      }}>
                        {typeof value === 'string' ? value : JSON.stringify(value)}
                      </span>
                    </React.Fragment>
                  ))}
              </div>
            ) : (
              <span style={{ fontSize: 12, color: colors.textTertiary, fontStyle: 'italic' }}>No configuration</span>
            )}
          </StepSection>

          {/* Runtime input context passed to this step */}
          {input && Object.keys(input).length > 0 && (
            <StepSection title="Runtime Input">
              <pre style={codeBlockStyle}>
                {JSON.stringify(input, null, 2)}
              </pre>
            </StepSection>
          )}

          {/* LLM Prompt (actual resolved prompt sent) */}
          {llmData?.prompt && (
            <StepSection title="Resolved Prompt">
              <div style={proseBlockStyle}>
                {llmData.prompt}
              </div>
            </StepSection>
          )}

          {/* LLM Response / Output */}
          {(llmResponse || llmData?.response) ? (
            <StepSection title="Response">
              <div style={proseBlockStyle}>
                {llmResponse ?? llmData?.response}
              </div>
            </StepSection>
          ) : (
            <StepSection title="Output">
              {output && Object.keys(output).length > 0 ? (
                <pre style={codeBlockStyle}>
                  {JSON.stringify(output, null, 2)}
                </pre>
              ) : (
                <span style={{ fontSize: 12, color: colors.textTertiary, fontStyle: 'italic' }}>No output data</span>
              )}
            </StepSection>
          )}

          {/* Token usage / LLM stats */}
          {(llmData || output?.tokensIn != null) && (
            <StepSection title="Token Usage">
              <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', fontSize: 12, color: colors.textSecondary }}>
                <span>Tokens in: <strong>{String(llmData?.tokensIn ?? output?.tokensIn ?? '—')}</strong></span>
                <span>Tokens out: <strong>{String(llmData?.tokensOut ?? output?.tokensOut ?? '—')}</strong></span>
                {llmData?.firstTokenLatencyMs != null && (
                  <span>First token: <strong>{llmData.firstTokenLatencyMs}ms</strong></span>
                )}
              </div>
            </StepSection>
          )}

          {/* Error */}
          {step.error && (
            <StepSection title="Error">
              <div style={{
                padding: '8px 12px',
                background: '#fef2f2',
                border: '1px solid #fecaca',
                borderRadius: 6,
                fontSize: 12,
                color: '#991b1b',
                fontFamily: 'monospace',
                whiteSpace: 'pre-wrap',
              }}>
                {step.error}
              </div>
            </StepSection>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// StepSection — labeled subsection within expanded step
// ---------------------------------------------------------------------------

function StepSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ padding: '10px 16px', borderTop: `1px solid ${colors.border}` }}>
      <div style={{
        fontSize: 10,
        fontWeight: 700,
        color: colors.textTertiary,
        textTransform: 'uppercase',
        letterSpacing: '0.5px',
        marginBottom: 6,
      }}>
        {title}
      </div>
      {children}
    </div>
  );
}

const codeBlockStyle: CSSProperties = {
  margin: 0,
  padding: '8px 12px',
  background: colors.surfaceInset,
  border: `1px solid ${colors.border}`,
  borderRadius: 6,
  fontSize: 11,
  fontFamily: 'monospace',
  color: colors.textSecondary,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  maxHeight: 300,
  overflow: 'auto',
};

const proseBlockStyle: CSSProperties = {
  padding: '10px 14px',
  background: colors.surfaceInset,
  border: `1px solid ${colors.border}`,
  borderRadius: 6,
  fontSize: 13,
  color: colors.textPrimary,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  lineHeight: 1.6,
  maxHeight: 400,
  overflow: 'auto',
};

const thStyle: CSSProperties = {
  textAlign: 'left',
  padding: '4px 8px',
  fontSize: 10,
  fontWeight: 600,
  color: colors.textTertiary,
  textTransform: 'uppercase',
};

const tdStyle: CSSProperties = {
  padding: '5px 8px',
  fontSize: 11,
  color: colors.textSecondary,
  verticalAlign: 'top',
};

function eventChipStyle(color: string): CSSProperties {
  return {
    display: 'inline-block',
    padding: '1px 6px',
    borderRadius: 3,
    fontSize: 10,
    fontWeight: 600,
    background: color + '18',
    color,
  };
}
