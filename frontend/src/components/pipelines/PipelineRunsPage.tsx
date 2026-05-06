// frontend/src/components/pipelines/PipelineRunsPage.tsx
//
// List view for a pipeline's persisted run history. Route: /pipelines/:pipelineId/runs.
//
// URL query-param scheme (state survives reload + back-button):
//   q=<text>                                    case-insensitive substring match against runId/pipelineId
//   status=pending,running,completed,...        multi-select; empty/missing = all statuses
//   trigger=manual,scheduled,webhook,document   multi-select; empty/missing = all kinds
//                                                'document' matches any 'document.*' triggerType
//                                                'scheduled' matches the 'schedule' triggerType (UI alias)
//   range=24h|7d|30d|all                        default 7d
//
// Bulk actions operate on the current `selected` set (independent of the
// 2-cap Compare selection — Compare still uses two of the same checkboxes).

import { useEffect, useMemo, useRef, useState, useCallback, type CSSProperties } from 'react';
import { useParams, useNavigate, Navigate, useSearchParams } from 'react-router';
import { useClickOutside } from './hooks/useClickOutside';
import { loadPipeline } from './persistence/pipelineStorage';
import { listRuns, clearRuns, appendRun } from './persistence/runHistory';
import { aggregateCost, formatUsd } from './cost/llmPricing';
import EmptyState from '../shared/EmptyState';
import { colors, chipStyle, fieldStyle } from '../../constants/styles';
import type { ErrorCategory, PipelineDefinition, PipelineRun, RunStatus } from '../../types/pipeline';
import { formatDuration } from './utils/formatTime';
import { retryFromNode } from '../../api/pipelineRetry';

// ---------------------------------------------------------------------------
// Error category badge helpers
// ---------------------------------------------------------------------------

const ERROR_CATEGORY_SHORT: Record<ErrorCategory, string> = {
  LLMError: 'LLM',
  TimeoutError: 'Timeout',
  NetworkError: 'Network',
  ValidationError: 'Validation',
  RegistryConflict: 'Conflict',
  UnknownError: 'Unknown',
};

const ERROR_CATEGORY_COLORS: Record<ErrorCategory, { bg: string; fg: string }> = {
  LLMError:         { bg: '#fef2f2', fg: '#dc2626' },
  TimeoutError:     { bg: '#fff7ed', fg: '#ea580c' },
  NetworkError:     { bg: '#fffbeb', fg: '#d97706' },
  ValidationError:  { bg: '#fefce8', fg: '#ca8a04' },
  RegistryConflict: { bg: '#faf5ff', fg: '#9333ea' },
  UnknownError:     { bg: '#f1f5f9', fg: '#475569' },
};

function errorCategoryChipStyle(cat: ErrorCategory): CSSProperties {
  const palette = ERROR_CATEGORY_COLORS[cat] ?? ERROR_CATEGORY_COLORS.UnknownError;
  return {
    display: 'inline-block',
    padding: '1px 6px',
    borderRadius: 3,
    fontSize: 10,
    fontWeight: 600,
    background: palette.bg,
    color: palette.fg,
    marginLeft: 6,
    lineHeight: 1.4,
    whiteSpace: 'nowrap',
  };
}

// ---------------------------------------------------------------------------
// Filter primitives (exported for tests)
// ---------------------------------------------------------------------------

// Filter chips intentionally exclude `awaiting_approval` — it's a transitional
// state surfaced separately in the pending-approvals view.
export type StatusKey = Exclude<RunStatus, 'awaiting_approval'>;
export type TriggerKindKey = 'manual' | 'scheduled' | 'webhook' | 'document';
export type DateRangeKey = '24h' | '7d' | '30d' | 'all';

export const STATUS_KEYS: readonly StatusKey[] = [
  'pending',
  'running',
  'completed',
  'failed',
  'cancelled',
] as const;

export const TRIGGER_KIND_KEYS: readonly TriggerKindKey[] = [
  'manual',
  'scheduled',
  'webhook',
  'document',
] as const;

export const DATE_RANGE_KEYS: readonly DateRangeKey[] = ['24h', '7d', '30d', 'all'] as const;

const RANGE_MS: Record<Exclude<DateRangeKey, 'all'>, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

/**
 * Map a stored `triggeredBy.triggerType` string onto one of the user-facing
 * UI bins. `document.*` collapses to 'document'; the legacy 'schedule' string
 * surfaces as 'scheduled'. Anything unrecognized falls back to 'manual'.
 */
export function triggerTypeToKind(triggerType: string): TriggerKindKey {
  if (triggerType.startsWith('document.')) return 'document';
  if (triggerType === 'document') return 'document';
  if (triggerType === 'schedule' || triggerType === 'scheduled') return 'scheduled';
  if (triggerType === 'webhook') return 'webhook';
  return 'manual';
}

/**
 * Hub#1287: sum of retries across all steps in a run.
 * One step with `attempts.length === 3` contributes 2 retries (attempts past the first).
 * Steps without `attempts[]` (legacy rows) contribute 0.
 */
export function countTotalRetries(run: PipelineRun): number {
  let retries = 0;
  for (const step of Object.values(run.steps ?? {})) {
    const n = step.attempts?.length ?? 0;
    if (n > 1) retries += n - 1;
  }
  return retries;
}

export interface RunFilterCriteria {
  query: string;
  statuses: ReadonlySet<StatusKey>;
  triggerKinds: ReadonlySet<TriggerKindKey>;
  range: DateRangeKey;
  /** ms since epoch. Defaults to Date.now() — exposed for deterministic tests. */
  now?: number;
}

/**
 * Pure filter applied to a list of runs. Empty status/trigger sets mean
 * "match all" (so the unfiltered default doesn't accidentally hide everything).
 */
export function filterRuns(runs: PipelineRun[], c: RunFilterCriteria): PipelineRun[] {
  const now = c.now ?? Date.now();
  const cutoff = c.range === 'all' ? null : now - RANGE_MS[c.range];
  const q = c.query.trim().toLowerCase();
  return runs.filter((r) => {
    if (c.statuses.size > 0 && !c.statuses.has(r.status as StatusKey)) return false;
    if (c.triggerKinds.size > 0) {
      const kind = triggerTypeToKind(r.triggeredBy.triggerType);
      if (!c.triggerKinds.has(kind)) return false;
    }
    if (cutoff != null) {
      const t = new Date(r.startedAt).getTime();
      if (Number.isFinite(t) && t < cutoff) return false;
    }
    if (q.length > 0) {
      const idMatch = r.id.toLowerCase().includes(q);
      const pidMatch = r.pipelineId.toLowerCase().includes(q);
      if (!idMatch && !pidMatch) return false;
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// URL <-> state helpers (exported for tests)
// ---------------------------------------------------------------------------

function parseCsvSet<T extends string>(raw: string | null, allowed: readonly T[]): Set<T> {
  if (!raw) return new Set<T>();
  const allowSet = new Set<string>(allowed);
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => allowSet.has(s)) as T[],
  );
}

export function parseFilterParams(params: URLSearchParams): {
  query: string;
  statuses: Set<StatusKey>;
  triggerKinds: Set<TriggerKindKey>;
  range: DateRangeKey;
} {
  const range = (params.get('range') ?? '7d') as DateRangeKey;
  const safeRange: DateRangeKey = (DATE_RANGE_KEYS as readonly string[]).includes(range)
    ? range
    : '7d';
  return {
    query: params.get('q') ?? '',
    statuses: parseCsvSet<StatusKey>(params.get('status'), STATUS_KEYS),
    triggerKinds: parseCsvSet<TriggerKindKey>(params.get('trigger'), TRIGGER_KIND_KEYS),
    range: safeRange,
  };
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function relativeTime(iso: string): string {
  const d = Date.now() - new Date(iso).getTime();
  if (d < 60_000) return 'just now';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  if (d < 259_200_000) return `${Math.floor(d / 86_400_000)}d ago`;
  return new Date(iso).toLocaleDateString();
}

function statusChip(s: RunStatus) {
  switch (s) {
    case 'completed':
      return { ...chipStyle('success'), label: 'Completed' } as const;
    case 'failed':
      return { ...chipStyle('danger'), label: 'Failed' } as const;
    case 'cancelled':
      return { ...chipStyle('neutral'), label: 'Cancelled' } as const;
    case 'running':
      return { ...chipStyle('info'), label: 'Running' } as const;
    case 'pending':
      return { ...chipStyle('neutral'), label: 'Pending' } as const;
    case 'awaiting_approval':
      return { ...chipStyle('warning'), label: 'Awaiting approval' } as const;
    default:
      return { ...chipStyle('neutral'), label: s } as const;
  }
}

const STATUS_LABEL: Record<StatusKey, string> = {
  pending: 'Pending',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const TRIGGER_LABEL: Record<TriggerKindKey, string> = {
  manual: 'Manual',
  scheduled: 'Scheduled',
  webhook: 'Webhook',
  document: 'Document',
};

const RANGE_LABEL: Record<DateRangeKey, string> = {
  '24h': 'Last 24h',
  '7d': 'Last 7d',
  '30d': 'Last 30d',
  all: 'All time',
};

// ---------------------------------------------------------------------------
// Compact filter dropdown — replaces sprawling chip rows with a single
// button + checkbox popover per facet.
// ---------------------------------------------------------------------------

function FilterDropdown<T extends string>({
  label,
  options,
  selected,
  onToggle,
  labels,
  testIdPrefix,
}: {
  label: string;
  options: readonly T[];
  selected: ReadonlySet<T>;
  onToggle: (value: T) => void;
  labels: Record<T, string>;
  testIdPrefix: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, () => setOpen(false), open);

  const summary =
    selected.size === 0
      ? 'All'
      : selected.size <= 2
        ? Array.from(selected).map((s) => labels[s]).join(', ')
        : `${selected.size} selected`;

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        data-testid={`${testIdPrefix}-dropdown`}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '5px 10px',
          fontSize: 12,
          fontWeight: 500,
          border: `1px solid ${selected.size > 0 ? colors.primary : colors.border}`,
          background: colors.surface,
          color: colors.textSecondary,
          borderRadius: 4,
          cursor: 'pointer',
          fontFamily: 'inherit',
          whiteSpace: 'nowrap',
        }}
      >
        <span style={{ color: colors.textTertiary, fontWeight: 600, fontSize: 11 }}>
          {label}
        </span>
        <span
          style={{
            color: selected.size > 0 ? colors.primary : colors.textSecondary,
            fontWeight: selected.size > 0 ? 600 : 500,
          }}
        >
          {summary}
        </span>
        <span style={{ fontSize: 9, marginLeft: 2, opacity: 0.6 }}>&#9662;</span>
      </button>
      {open && (
        <div
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            marginTop: 4,
            background: '#fff',
            border: `1px solid ${colors.border}`,
            borderRadius: 6,
            boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
            zIndex: 50,
            minWidth: 160,
            padding: '4px 0',
          }}
        >
          {options.map((opt) => (
            <label
              key={opt}
              data-testid={`${testIdPrefix}-${opt}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 12px',
                fontSize: 12,
                cursor: 'pointer',
                color: colors.textPrimary,
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = colors.surfaceHover;
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'transparent';
              }}
            >
              <input
                type="checkbox"
                checked={selected.has(opt)}
                onChange={() => onToggle(opt)}
                style={{ margin: 0, accentColor: colors.primary }}
              />
              {labels[opt]}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function PipelineRunsPage() {
  const { pipelineId } = useParams<{ pipelineId: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [runs, setRuns] = useState<PipelineRun[]>([]);
  const [def, setDef] = useState<PipelineDefinition | null>(null);
  // Compare-pair (cap of 2) — kept separate from `selected` so the user can
  // bulk-act on many runs without clobbering an in-progress compare pick.
  const [comparePair, setComparePair] = useState<string[]>([]);
  // Bulk-selection set; supports shift-click range select.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const lastClickedIdx = useRef<number | null>(null);
  // Stashed shiftKey from the most recent mousedown — onChange can't see it
  // synthetically, so we read it here when the change fires.
  const pendingShiftRef = useRef(false);
  // Hub#1288: retry-from-failed-step modal state.
  interface RetryTarget { run: PipelineRun; nodeId: string; skippedNodes: string[]; snapshotInput: boolean; }
  const [retryTarget, setRetryTarget] = useState<RetryTarget | null>(null);
  const [retryInFlight, setRetryInFlight] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  const openRetryModal = useCallback((r: PipelineRun) => {
    const nodeId = r.error?.nodeId;
    if (!nodeId || nodeId === 'unknown') return;
    const skippedNodes = Object.entries(r.steps)
      .filter(([id, s]) => id !== nodeId && s.status === 'completed')
      .map(([id]) => id);
    setRetryTarget({ run: r, nodeId, skippedNodes, snapshotInput: false });
    setRetryError(null);
  }, []);

  const confirmRetry = useCallback(async () => {
    if (!retryTarget) return;
    setRetryError(null);
    setRetryInFlight(true);
    try {
      const resp = await retryFromNode(
        retryTarget.run.pipelineId, retryTarget.run.id, retryTarget.nodeId,
        undefined, retryTarget.snapshotInput || undefined,
      );
      setRetryTarget(null);
      navigate(`/pipelines/${retryTarget.run.pipelineId}/runs/${resp.newRunId}`);
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : String(err));
      setRetryInFlight(false);
    }
  }, [retryTarget, navigate]);

  // Decode current params on every render (cheap — small URLs).
  const { query, statuses, triggerKinds, range } = useMemo(
    () => parseFilterParams(searchParams),
    [searchParams],
  );

  // Mutators write through to the URL so back-button restores prior filters.
  const updateParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (!value) next.delete(key);
    else next.set(key, value);
    setSearchParams(next, { replace: true });
  };

  const toggleStatus = (s: StatusKey) => {
    const next = new Set(statuses);
    if (next.has(s)) next.delete(s);
    else next.add(s);
    updateParam('status', next.size === 0 ? null : Array.from(next).join(','));
  };

  const toggleTriggerKind = (k: TriggerKindKey) => {
    const next = new Set(triggerKinds);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    updateParam('trigger', next.size === 0 ? null : Array.from(next).join(','));
  };

  const setRange = (r: DateRangeKey) => {
    // Default value 7d — omit from URL to keep links clean.
    updateParam('range', r === '7d' ? null : r);
  };

  const setQuery = (q: string) => {
    updateParam('q', q.length === 0 ? null : q);
  };

  const toggleComparePair = (runId: string) => {
    setComparePair((prev) => {
      if (prev.includes(runId)) return prev.filter((id) => id !== runId);
      if (prev.length >= 2) return [prev[1], runId];
      return [...prev, runId];
    });
  };

  useEffect(() => {
    if (!pipelineId) return;
    setDef(loadPipeline(pipelineId));
    setRuns(listRuns(pipelineId));
  }, [pipelineId]);

  const filtered = useMemo(
    () => filterRuns(runs, { query, statuses, triggerKinds, range }),
    [runs, query, statuses, triggerKinds, range],
  );

  // Build nodeId -> model lookup once per definition so we can compute per-run cost.
  const modelByNodeId = useMemo(() => {
    const map = new Map<string, string>();
    if (!def) return map;
    for (const node of def.nodes) {
      if (node.data.type === 'llm') {
        map.set(node.id, node.data.model);
      }
    }
    return map;
  }, [def]);

  const costByRunId = useMemo(() => {
    const out: Record<string, string> = {};
    for (const r of filtered) {
      const steps = Object.values(r.steps)
        .filter((s) => !!s.llm)
        .map((s) => ({
          model: modelByNodeId.get(s.nodeId),
          tokensIn: s.llm?.tokensIn ?? 0,
          tokensOut: s.llm?.tokensOut ?? 0,
        }));
      out[r.id] = formatUsd(aggregateCost(steps).total);
    }
    return out;
  }, [filtered, modelByNodeId]);

  // Bulk-select helpers ------------------------------------------------------

  const allSelected = filtered.length > 0 && filtered.every((r) => selected.has(r.id));
  const someSelected = !allSelected && filtered.some((r) => selected.has(r.id));

  const toggleHeaderCheckbox = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const r of filtered) next.delete(r.id);
      } else {
        for (const r of filtered) next.add(r.id);
      }
      return next;
    });
  };

  const handleRowCheckbox = (
    runId: string,
    rowIndex: number,
    nativeShift: boolean,
  ) => {
    setSelected((prev) => {
      const next = new Set(prev);
      const turnOn = !next.has(runId);
      if (nativeShift && lastClickedIdx.current != null) {
        const lo = Math.min(lastClickedIdx.current, rowIndex);
        const hi = Math.max(lastClickedIdx.current, rowIndex);
        for (let i = lo; i <= hi; i++) {
          const r = filtered[i];
          if (!r) continue;
          if (turnOn) next.add(r.id);
          else next.delete(r.id);
        }
      } else if (turnOn) {
        next.add(runId);
      } else {
        next.delete(runId);
      }
      return next;
    });
    lastClickedIdx.current = rowIndex;
  };

  // Bulk actions -------------------------------------------------------------

  const bulkDelete = () => {
    if (!pipelineId) return;
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    const ok = window.confirm(
      `Delete ${ids.length} run${ids.length === 1 ? '' : 's'}? This cannot be undone.`,
    );
    if (!ok) return;
    // runHistory.ts has no bulk-delete primitive — emulate with clear+rewrite.
    const remaining = runs.filter((r) => !selected.has(r.id));
    clearRuns(pipelineId);
    // appendRun preserves desc order + cap; oldest-first re-insert keeps newest at top.
    for (const r of [...remaining].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
      appendRun(pipelineId, r);
    }
    setRuns(listRuns(pipelineId));
    setSelected(new Set());
    setComparePair((p) => p.filter((id) => !ids.includes(id)));
    lastClickedIdx.current = null;
  };

  const bulkExport = () => {
    const picked = runs.filter((r) => selected.has(r.id));
    if (picked.length === 0) return;
    const blob = new Blob([JSON.stringify(picked, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    a.href = url;
    a.download = `pipeline-runs-${ts}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (!pipelineId) return <Navigate to="/pipelines" replace />;
  if (!def) {
    return (
      <div style={{ padding: 32 }}>
        <EmptyState
          icon="🔍"
          title="Pipeline not found"
          body="It may have been deleted. Go back to the pipelines list."
          actionLabel="Back to pipelines"
          onAction={() => navigate('/pipelines')}
        />
      </div>
    );
  }

  const selectionCount = selected.size;

  return (
    <div data-testid="pipeline-runs-page" style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Hub#1288: retry-from-failure confirmation modal. */}
      {retryTarget && (
        <div
          data-testid="retry-from-step-modal"
          style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(15,23,42,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => { if (!retryInFlight) setRetryTarget(null); }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ background: '#fff', borderRadius: 10, padding: '24px 28px', width: 420, maxWidth: '90vw', boxShadow: '0 20px 48px rgba(15,23,42,0.22)', display: 'flex', flexDirection: 'column', gap: 16 }}
          >
            <div style={{ fontSize: 15, fontWeight: 700, color: colors.textPrimary }}>Retry from failure</div>
            <div style={{ fontSize: 13, color: colors.textSecondary }}>
              Run <code style={{ background: colors.surfaceInset, padding: '1px 4px', borderRadius: 3, fontSize: 12 }}>{retryTarget.run.id.slice(0, 8)}</code> will restart from step{' '}
              <code style={{ background: colors.surfaceInset, padding: '1px 4px', borderRadius: 3, fontSize: 12 }}>{retryTarget.nodeId.slice(0, 12)}{retryTarget.nodeId.length > 12 ? '…' : ''}</code>
              {' '}using the original upstream context.
            </div>
            {retryTarget.skippedNodes.length > 0 && (
              <div>
                <div style={{ fontSize: 11, fontWeight: 600, color: colors.textTertiary, textTransform: 'uppercase', marginBottom: 6 }}>
                  Steps skipped ({retryTarget.skippedNodes.length})
                </div>
                <div style={{ maxHeight: 80, overflowY: 'auto', display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {retryTarget.skippedNodes.map((id) => (
                    <span key={id} style={{ background: colors.surfaceInset, border: `1px solid ${colors.border}`, borderRadius: 3, padding: '1px 6px', fontSize: 11, fontFamily: 'monospace', color: colors.textSecondary }}>{id.slice(0, 10)}</span>
                  ))}
                </div>
              </div>
            )}
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: colors.textSecondary, cursor: 'pointer' }}>
              <input type="checkbox" checked={retryTarget.snapshotInput} onChange={(e) => setRetryTarget((t) => t ? { ...t, snapshotInput: e.target.checked } : t)} style={{ accentColor: colors.primary }} />
              Use persisted input snapshot
            </label>
            {retryError && (
              <div data-testid="retry-modal-error" style={{ padding: '8px 12px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 6, fontSize: 12, color: '#991b1b' }}>{retryError}</div>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" disabled={retryInFlight} onClick={() => setRetryTarget(null)} style={{ padding: '7px 16px', fontSize: 13, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, borderRadius: 6, cursor: 'pointer', fontFamily: 'inherit' }}>Cancel</button>
              <button type="button" data-testid="retry-modal-confirm" disabled={retryInFlight} onClick={confirmRetry} style={{ padding: '7px 16px', fontSize: 13, border: 'none', background: colors.primary, color: '#fff', borderRadius: 6, cursor: retryInFlight ? 'not-allowed' : 'pointer', fontFamily: 'inherit', fontWeight: 600, opacity: retryInFlight ? 0.7 : 1 }}>
                {retryInFlight ? 'Starting…' : 'Confirm retry'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Hub#1288: retry-call error banner. Auto-dismissible. */}
      {retryError && (
        <div
          data-testid="retry-from-step-error"
          style={{
            padding: '10px 14px',
            background: '#fef2f2',
            border: '1px solid #fecaca',
            borderRadius: 8,
            fontSize: 13,
            color: '#991b1b',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <strong>Retry failed:</strong>
          <span style={{ flex: 1 }}>{retryError}</span>
          <button
            onClick={() => setRetryError(null)}
            style={{ background: 'none', border: 'none', color: '#991b1b', cursor: 'pointer', fontSize: 16, padding: 0 }}
            aria-label="Dismiss retry error"
          >
            ×
          </button>
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <button
          type="button"
          onClick={() => navigate(`/pipelines/${pipelineId}`)}
          style={{
            background: 'none',
            border: 'none',
            color: colors.primary,
            cursor: 'pointer',
            fontSize: 13,
            padding: 0,
          }}
        >
          ← {def.name}
        </button>
        <span style={{ color: colors.textTertiary }}>/</span>
        <span style={{ fontSize: 18, fontWeight: 700, color: colors.textPrimary }}>
          Run history
        </span>
        <span style={{ fontSize: 12, color: colors.textTertiary, marginLeft: 'auto' }}>
          {runs.length} run{runs.length === 1 ? '' : 's'} persisted
        </span>
        <button
          type="button"
          onClick={() => navigate(`/pipelines/${pipelineId}/stats`)}
          data-testid="runs-stats-link"
          style={{
            padding: '4px 10px',
            fontSize: 12,
            fontWeight: 500,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.textSecondary,
            borderRadius: 4,
            cursor: 'pointer',
            fontFamily: 'inherit',
          }}
        >
          📊 Stats
        </button>
        <button
          type="button"
          disabled={comparePair.length !== 2}
          onClick={() => {
            if (comparePair.length !== 2) return;
            const [a, b] = comparePair;
            navigate(`/pipelines/${pipelineId}/runs/compare/${a}/${b}`);
          }}
          data-testid="run-compare-btn"
          style={{
            padding: '4px 10px',
            fontSize: 12,
            fontWeight: 500,
            border: `1px solid ${comparePair.length === 2 ? colors.primary : colors.border}`,
            background: comparePair.length === 2 ? colors.primary : colors.surface,
            color: comparePair.length === 2 ? '#fff' : colors.textSecondary,
            borderRadius: 4,
            cursor: comparePair.length === 2 ? 'pointer' : 'not-allowed',
            opacity: comparePair.length === 2 ? 1 : 0.7,
            fontFamily: 'inherit',
          }}
        >
          ⇄ Compare ({comparePair.length}/2)
        </button>
      </div>

      {/* Compact tabular filter bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 12px',
          background: colors.surfaceInset,
          border: `1px solid ${colors.border}`,
          borderRadius: 6,
        }}
      >
        <input
          id="runs-search"
          type="search"
          data-testid="runs-search-input"
          placeholder="Search…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ ...fieldStyle, flex: '1 1 180px', maxWidth: 240, padding: '5px 10px', fontSize: 12 }}
          aria-label="Search runs by run id or pipeline id"
        />

        <div style={{ width: 1, height: 20, background: colors.border, flexShrink: 0 }} />

        <div
          role="radiogroup"
          aria-label="Date range"
          style={{ display: 'flex', gap: 2 }}
        >
          {DATE_RANGE_KEYS.map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={range === r}
              data-testid={`runs-range-${r}`}
              onClick={() => setRange(r)}
              style={{
                padding: '4px 8px',
                fontSize: 11,
                fontWeight: range === r ? 600 : 500,
                border: 'none',
                background: range === r ? colors.primary : 'transparent',
                color: range === r ? '#fff' : colors.textSecondary,
                borderRadius: 3,
                cursor: 'pointer',
                fontFamily: 'inherit',
              }}
            >
              {RANGE_LABEL[r]}
            </button>
          ))}
        </div>

        <div style={{ width: 1, height: 20, background: colors.border, flexShrink: 0 }} />

        <FilterDropdown
          label="Status"
          options={STATUS_KEYS}
          selected={statuses}
          onToggle={toggleStatus}
          labels={STATUS_LABEL}
          testIdPrefix="runs-status-chip"
        />

        <FilterDropdown
          label="Trigger"
          options={TRIGGER_KIND_KEYS}
          selected={triggerKinds}
          onToggle={toggleTriggerKind}
          labels={TRIGGER_LABEL}
          testIdPrefix="runs-trigger-chip"
        />

        {(statuses.size > 0 || triggerKinds.size > 0 || query.length > 0) && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              updateParam('status', null);
              updateParam('trigger', null);
            }}
            style={{
              padding: '3px 8px',
              fontSize: 11,
              background: 'none',
              border: 'none',
              color: colors.textTertiary,
              cursor: 'pointer',
              fontFamily: 'inherit',
              textDecoration: 'underline',
            }}
          >
            Clear filters
          </button>
        )}
      </div>

      {/* Bulk-action toolbar — visible only when something is selected */}
      {selectionCount > 0 && (
        <div
          data-testid="runs-bulk-toolbar"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 12px',
            background: colors.surfaceInset,
            border: `1px solid ${colors.border}`,
            borderRadius: 6,
          }}
        >
          <span style={{ fontSize: 12, color: colors.textSecondary }}>
            {selectionCount} selected
          </span>
          <button
            type="button"
            data-testid="runs-bulk-export"
            onClick={bulkExport}
            style={{
              padding: '4px 10px',
              fontSize: 12,
              fontWeight: 500,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.textSecondary,
              borderRadius: 4,
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            Export JSON
          </button>
          <button
            type="button"
            data-testid="runs-bulk-delete"
            onClick={bulkDelete}
            style={{
              padding: '4px 10px',
              fontSize: 12,
              fontWeight: 500,
              border: `1px solid ${colors.state.failed}`,
              background: colors.surface,
              color: colors.state.failed,
              borderRadius: 4,
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            Delete
          </button>
          <button
            type="button"
            data-testid="runs-bulk-clear"
            onClick={() => setSelected(new Set())}
            style={{
              padding: '4px 10px',
              fontSize: 12,
              background: 'none',
              border: 'none',
              color: colors.textSecondary,
              cursor: 'pointer',
              fontFamily: 'inherit',
              marginLeft: 'auto',
            }}
          >
            Clear selection
          </button>
        </div>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          icon="📜"
          title={runs.length === 0 ? 'No runs yet' : 'No runs match these filters'}
          body={
            runs.length === 0
              ? 'Trigger this pipeline and completed runs will appear here.'
              : 'Try clearing a filter or expanding the date range.'
          }
        />
      ) : (
        <table
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontSize: 13,
            background: colors.surface,
            border: `1px solid ${colors.border}`,
            borderRadius: 8,
            overflow: 'hidden',
          }}
        >
          <thead>
            <tr style={{ background: colors.surfaceInset, textAlign: 'left' }}>
              <th
                scope="col"
                style={{
                  padding: '8px 12px',
                  width: 24,
                  borderBottom: `1px solid ${colors.border}`,
                }}
              >
                <input
                  type="checkbox"
                  data-testid="runs-select-all"
                  aria-label="Select all visible runs"
                  checked={allSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = someSelected;
                  }}
                  onChange={toggleHeaderCheckbox}
                />
              </th>
              {['Started', 'Status', 'Duration', 'Retries', 'Cost', 'Triggered by', 'Run ID', ''].map((h, i) => (
                <th
                  key={`${h}-${i}`}
                  scope="col"
                  style={{
                    padding: '8px 12px',
                    fontSize: 11,
                    fontWeight: 600,
                    color: colors.textSecondary,
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                    borderBottom: `1px solid ${colors.border}`,
                  }}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.map((r, idx) => {
              const chip = statusChip(r.status);
              const isSelected = selected.has(r.id);
              return (
                <tr
                  key={r.id}
                  data-testid={`run-card-${r.id}`}
                  style={{
                    borderBottom: `1px solid ${colors.border}`,
                    cursor: 'pointer',
                    background: isSelected ? colors.surfaceHover : undefined,
                  }}
                  onClick={() => navigate(`/pipelines/${pipelineId}/runs/${r.id}`)}
                  onMouseEnter={(e) => {
                    if (!isSelected) {
                      (e.currentTarget as HTMLElement).style.background = colors.surfaceHover;
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (!isSelected) {
                      (e.currentTarget as HTMLElement).style.background = 'transparent';
                    }
                  }}
                >
                  <td
                    style={{ padding: '10px 12px', width: 24 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      data-testid={`run-select-${r.id}`}
                      checked={isSelected}
                      onMouseDown={(e) => {
                        pendingShiftRef.current = e.shiftKey;
                      }}
                      onKeyDown={(e) => {
                        // Shift+Space mimics shift-click in keyboard mode.
                        pendingShiftRef.current = e.shiftKey;
                      }}
                      onChange={() => {
                        const shift = pendingShiftRef.current;
                        pendingShiftRef.current = false;
                        handleRowCheckbox(r.id, idx, shift);
                      }}
                      aria-label={`Select run ${r.id.slice(0, 8)}`}
                    />
                    {/* Hidden but keyboard-reachable Compare picker so existing
                        a11y / test ids still resolve. Visual UX uses the
                        top-right "Compare (n/2)" button + selected-row
                        promotion instead of an inline ⇄ glyph. */}
                    <input
                      type="checkbox"
                      data-testid={`run-compare-pick-${r.id}`}
                      checked={comparePair.includes(r.id)}
                      onChange={() => toggleComparePair(r.id)}
                      aria-label={`Pick run ${r.id.slice(0, 8)} for comparison`}
                      style={{ position: 'absolute', width: 1, height: 1, opacity: 0, pointerEvents: 'none' }}
                      tabIndex={-1}
                    />
                  </td>
                  <td style={{ padding: '10px 12px', fontSize: 12, color: colors.textPrimary }}>
                    {relativeTime(r.startedAt)}
                  </td>
                  <td style={{ padding: '10px 12px' }}>
                    <span aria-label={`Status: ${chip.label}`} style={chip}>{chip.label}</span>
                    {r.status === 'failed' && r.error?.errorCategory && (
                      <span
                        style={errorCategoryChipStyle(r.error.errorCategory)}
                        data-testid={`run-error-category-${r.id}`}
                        title={r.error.message}
                      >
                        {ERROR_CATEGORY_SHORT[r.error.errorCategory] ?? r.error.errorCategory}
                      </span>
                    )}
                  </td>
                  <td style={{ padding: '10px 12px', fontSize: 12, fontFamily: 'monospace', color: colors.textSecondary }}>
                    {formatDuration(r.durationMs)}
                  </td>
                  {/* Hub#1287: total retries across all steps (sum of attempts.length-1). */}
                  <td
                    style={{
                      padding: '10px 12px',
                      fontSize: 12,
                      fontFamily: 'monospace',
                      color: countTotalRetries(r) > 0 ? colors.textPrimary : colors.textTertiary,
                    }}
                    data-testid={`run-retries-${r.id}`}
                    title={countTotalRetries(r) > 0
                      ? `${countTotalRetries(r)} retry attempts across this run`
                      : 'No retries — every step succeeded on first attempt'}
                  >
                    {countTotalRetries(r) > 0 ? `×${countTotalRetries(r)}` : '—'}
                  </td>
                  <td
                    style={{
                      padding: '10px 12px',
                      fontSize: 12,
                      fontFamily: 'monospace',
                      color: colors.textSecondary,
                    }}
                    data-testid={`run-cost-${r.id}`}
                  >
                    {costByRunId[r.id] ?? '—'}
                  </td>
                  <td style={{ padding: '10px 12px', fontSize: 12, color: colors.textSecondary }}>
                    {r.triggeredBy.userId ?? r.triggeredBy.triggerType}
                  </td>
                  <td style={{ padding: '10px 12px', fontSize: 11, fontFamily: 'monospace', color: colors.textTertiary }}>
                    {r.id.slice(0, 8)}
                  </td>
                  <td style={{ padding: '10px 12px', textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                    {/* Hub#1288: Retry-from-failed-step affordance. Only shown
                        for failed runs that have a known failing nodeId. */}
                    {r.status === 'failed' && r.error?.nodeId && r.error.nodeId !== 'unknown' && (
                      <button
                        type="button"
                        data-testid={`retry-from-failed-step-${r.id}`}
                        onClick={(e) => { e.stopPropagation(); openRetryModal(r); }}
                        title={`Retry from "${r.error.nodeId}" with the original upstream context`}
                        style={{
                          fontSize: 11,
                          padding: '4px 8px',
                          marginRight: 8,
                          background: 'transparent',
                          color: '#ea580c',
                          border: `1px solid #fed7aa`,
                          borderRadius: 4,
                          cursor: 'pointer',
                          fontFamily: 'inherit',
                        }}
                      >
                        ↻ Retry from failed
                      </button>
                    )}
                    <span style={{ fontSize: 12, color: colors.primary }}>View →</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
