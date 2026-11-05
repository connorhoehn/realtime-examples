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
// Bulk actions — including Compare — all operate on the one visible `selected`
// set. There is no second, hidden selection any more; see the note on
// `compareIds` below for what that cost.

import { useEffect, useMemo, useState, useCallback } from 'react';
import type { MouseEvent } from 'react';
import { useParams, Navigate, useSearchParams } from 'react-router';
import { useNavigateWithIdentity } from '../../utils/devIdentityLink';
import {
  Banner,
  Button,
  Checkbox,
  Chip,
  ConfirmDialog,
  EmptyState,
  Inline,
  PageHeader,
  SectionLabel,
  SkeletonCard,
  Stack,
} from '@connorhoehn/ui-components/shared';
import { loadPipeline } from './persistence/pipelineStorageRemote';
import { loadPipeline as loadPipelineLocal } from './persistence/pipelineStorage';
import { listRuns } from './persistence/runHistory';
import { listPipelineRuns } from '../../api/pipelineRuns';
import { aggregateCost, formatCostUsd, formatUsd } from './cost/llmPricing';
import RunsFilterBar from './RunsFilterBar';
import RunsBulkActionBar from './RunsBulkActionBar';
import RunsTable from './RunsTable';
import type { PipelineDefinition, PipelineRun } from '../../types/pipeline';
import { retryFromNode } from '../../api/pipelineRetry';
import {
  filterRuns,
  parseFilterParams,
  type StatusKey,
  type TriggerKindKey,
  type DateRangeKey,
} from './runsUtils';

// Re-export domain utilities so existing tests importing from this module still work.
export type { StatusKey, TriggerKindKey, DateRangeKey, RunFilterCriteria } from './runsUtils';
export {
  STATUS_KEYS,
  TRIGGER_KIND_KEYS,
  DATE_RANGE_KEYS,
  triggerTypeToKind,
  countTotalRetries,
  filterRuns,
  parseFilterParams,
} from './runsUtils';

/** Matches PipelineRunsContext's page size so both views ask for the same window. */
const MAX_RUNS_PER_PIPELINE = Number(import.meta.env.VITE_MAX_RUNS_PER_PIPELINE) || 20;

/**
 * What the *server* told us about this pipeline. `missing` means platform-api
 * answered 404 — never "my localStorage happens to be cold", which is what the
 * old localStorage-only load could not distinguish.
 */
type LoadState = 'loading' | 'ready' | 'missing' | 'error';

// Statuses that settle on their own. `awaiting_approval` / `paused_at_breakpoint`
// are deliberately excluded — they only move when a human acts, so polling them
// would just burn the read budget.
//
// `stuck` IS polled: nothing is waiting on a human there, and because the run
// has stopped emitting events, a poll is the only way the page ever learns it
// recovered or finally failed.
const NON_TERMINAL_STATUSES = new Set<PipelineRun['status']>(['pending', 'running', 'stuck']);
const SETTLE_POLL_MS = 1_500;
const MAX_SETTLE_POLLS = 4;

export default function PipelineRunsPage() {
  const { pipelineId } = useParams<{ pipelineId: string }>();
  const navigate = useNavigateWithIdentity();
  const [searchParams, setSearchParams] = useSearchParams();

  const [runs, setRuns] = useState<PipelineRun[]>([]);
  const [def, setDef] = useState<PipelineDefinition | null>(null);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshAttempt, setRefreshAttempt] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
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
    updateParam('range', r === '7d' ? null : r);
  };

  const setQuery = (q: string) => {
    updateParam('q', q.length === 0 ? null : q);
  };

  // The API is the source of truth for BOTH the definition and the run
  // history. localStorage is only an offline/optimistic fallback: a fresh
  // browser (cold cache) must still render everything the server has.
  useEffect(() => {
    if (!pipelineId) return;
    let cancelled = false;
    setLoadState('loading');
    setLoadError(null);
    setRefreshAttempt(0);

    void (async () => {
      try {
        // Remote-first with a local fallback already baked in
        // (pipelineStorageRemote.loadPipeline). null here means the server
        // returned 404 *and* nothing is cached — a genuine "not found".
        const remoteDef = await loadPipeline(pipelineId);
        if (cancelled) return;
        if (!remoteDef) {
          setDef(null);
          setRuns([]);
          setLoadState('missing');
          return;
        }
        setDef(remoteDef);

        // listPipelineRuns swallows transport errors and yields []; treat an
        // empty server answer as "maybe offline" and fall back to whatever the
        // editor optimistically cached, never the other way round.
        const { runs: remoteRuns } = await listPipelineRuns(pipelineId, {
          limit: MAX_RUNS_PER_PIPELINE,
        });
        if (cancelled) return;
        setRuns(remoteRuns.length > 0 ? remoteRuns : listRuns(pipelineId));
        setLoadState('ready');
      } catch (err) {
        if (cancelled) return;
        // The definitions endpoint was reachable and refused (429/4xx), or the
        // network died with no cache. Show the cached copy if there is one,
        // otherwise say "couldn't load" — do NOT claim the pipeline is gone.
        const cached = loadPipelineLocal(pipelineId);
        if (cached) {
          setDef(cached);
          setRuns(listRuns(pipelineId));
          setLoadState('ready');
          return;
        }
        setLoadError(err instanceof Error ? err.message : String(err));
        setLoadState('error');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pipelineId]);

  // The stored run row settles a beat after the WS "run completed" signal, so a
  // navigation straight off a finishing run can land on a still-"Running" list.
  // Re-poll a bounded number of times while anything is non-terminal, then stop.
  // (Bounded on purpose — this page has no live subscription and must not turn
  // into an open-ended poller.)
  useEffect(() => {
    if (!pipelineId || loadState !== 'ready') return;
    if (!runs.some((r) => NON_TERMINAL_STATUSES.has(r.status))) return;
    if (refreshAttempt >= MAX_SETTLE_POLLS) return;

    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        const { runs: fresh } = await listPipelineRuns(pipelineId, {
          limit: MAX_RUNS_PER_PIPELINE,
        });
        if (cancelled) return;
        if (fresh.length > 0) setRuns(fresh);
        setRefreshAttempt((n) => n + 1);
      })();
    }, SETTLE_POLL_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pipelineId, loadState, runs, refreshAttempt]);

  const filtered = useMemo(
    () => filterRuns(runs, { query, statuses, triggerKinds, range }),
    [runs, query, statuses, triggerKinds, range],
  );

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

  // COMPARE RUNS OFF THE VISIBLE SELECTION.
  //
  // It used to run off a separate `comparePair` state armed by a second,
  // invisible checkbox per row (`opacity: 0; pointer-events: none;
  // tabIndex={-1}` — RunsTable.tsx). Nothing a human can do ever set it, so
  // this button was permanently stuck at "0/2" and Compare was unreachable.
  // Sorted by the order the runs appear so A is always the older of the two.
  const compareIds = useMemo(
    () => filtered.filter((r) => selected.has(r.id)).map((r) => r.id),
    [filtered, selected],
  );
  const canCompare = compareIds.length === 2;
  const openCompare = useCallback(() => {
    if (compareIds.length !== 2 || !pipelineId) return;
    const [a, b] = compareIds;
    navigate(`/pipelines/${pipelineId}/runs/compare/${a}/${b}`);
  }, [compareIds, pipelineId, navigate]);

  // Prefer the server's own figure — runPersistence priced the run against the
  // models it actually used. The client-side derivation stays as a fallback for
  // runs persisted before `estimatedCostUsd` was projected onto the wire; it
  // only works when the definition is loaded, since a step records tokens but
  // not which model produced them.
  const costByRunId = useMemo(() => {
    const out: Record<string, string> = {};
    for (const r of filtered) {
      if (typeof r.estimatedCostUsd === 'number' && r.estimatedCostUsd > 0) {
        out[r.id] = formatCostUsd(r.estimatedCostUsd);
        continue;
      }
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

  // BULK DELETE WAS REMOVED (2026-09-08). There is no server-side run-delete
  // endpoint; the old handler pruned the localStorage cache and spliced the
  // rows out of React state behind a dialog reading "This cannot be undone."
  // It could be, and was, undone by a reload — `listPipelineRuns()` hands the
  // rows straight back. Verified in the browser: 3 runs, delete 1, table shows
  // 2, ZERO DELETE requests on the wire, reload shows 3 again. Restore this
  // when `DELETE /api/pipelines/:pipelineId/runs/:runId` exists.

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

  if (loadState === 'loading') {
    return (
      <div data-testid="pipeline-runs-loading" className="flex flex-col gap-4 overflow-auto p-6">
        <SkeletonCard height={32} />
        <SkeletonCard height={48} />
        <SkeletonCard height={220} />
      </div>
    );
  }

  if (loadState === 'error') {
    return (
      <div className="flex flex-col gap-4 overflow-auto p-6">
        <EmptyState
          testId="pipeline-runs-error"
          icon="⚠️"
          title="Couldn’t load run history"
          body={loadError ?? 'The server did not answer. Try again in a moment.'}
          actionLabel="Back to pipelines"
          onAction={() => navigate('/pipelines')}
        />
      </div>
    );
  }

  // `missing` only ever comes from a 404 on GET /api/pipelines/defs/:id.
  if (loadState === 'missing' || !def) {
    return (
      <div className="flex flex-col gap-4 overflow-auto p-6">
        <EmptyState
          testId="pipeline-runs-not-found"
          icon="🔍"
          title="Pipeline not found"
          body="It may have been deleted. Go back to the pipelines list."
          actionLabel="Back to pipelines"
          onAction={() => navigate('/pipelines')}
        />
      </div>
    );
  }

  const back = {
    label: def.name,
    to: `/pipelines/${pipelineId}`,
    onClick: (e: MouseEvent<HTMLAnchorElement>) => {
      e.preventDefault();
      navigate(`/pipelines/${pipelineId}`);
    },
  };

  return (
    <div data-testid="pipeline-runs-page" className="flex flex-col gap-4 overflow-auto p-6">
      {/* Hub#1288: retry-from-failure confirmation modal. */}
      <ConfirmDialog
        open={retryTarget !== null}
        onConfirm={confirmRetry}
        onCancel={() => { if (!retryInFlight) setRetryTarget(null); }}
        title="Retry from failure"
        confirmLabel={retryInFlight ? 'Starting…' : 'Confirm retry'}
        confirmDisabled={retryInFlight}
      >
        {retryTarget && (
          <Stack gap="sm">
            <div className="text-[13px] text-text-secondary">
              Run <code className="rounded-[3px] bg-surface-inset px-1 py-px text-xs">{retryTarget.run.id.slice(0, 8)}</code> will restart from step{' '}
              <code className="rounded-[3px] bg-surface-inset px-1 py-px text-xs">{retryTarget.nodeId.slice(0, 12)}{retryTarget.nodeId.length > 12 ? '…' : ''}</code>
              {' '}using the original upstream context.
            </div>
            {retryTarget.skippedNodes.length > 0 && (
              <div>
                <SectionLabel as="div" className="mb-1.5">
                  Steps skipped ({retryTarget.skippedNodes.length})
                </SectionLabel>
                <Inline gap="xs" className="max-h-20 overflow-y-auto">
                  {retryTarget.skippedNodes.map((id) => (
                    <Chip key={id} mono size="xs">
                      {id.slice(0, 10)}
                    </Chip>
                  ))}
                </Inline>
              </div>
            )}
            <label className="flex cursor-pointer items-center gap-2 text-[13px] text-text-secondary">
              <Checkbox
                checked={retryTarget.snapshotInput}
                onChange={(checked) => setRetryTarget((t) => t ? { ...t, snapshotInput: checked } : t)}
              />
              Use persisted input snapshot
            </label>
            {retryError && (
              <div
                data-testid="retry-modal-error"
                className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger-fg"
              >
                {retryError}
              </div>
            )}
          </Stack>
        )}
      </ConfirmDialog>
      {retryError && (
        <Banner title="Retry failed:" onDismiss={() => setRetryError(null)}>
          {retryError}
        </Banner>
      )}

      <PageHeader
        title="Run history"
        back={back}
        actions={
          <Inline gap="sm" align="center">
            <span className="text-xs text-text-tertiary">
              {runs.length} run{runs.length === 1 ? '' : 's'} persisted
            </span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/pipelines/${pipelineId}/stats`)}
              data-testid="runs-stats-link"
            >
              📊 Stats
            </Button>
            <Button
              variant={canCompare ? 'primary' : 'secondary'}
              size="sm"
              disabled={!canCompare}
              onClick={openCompare}
              data-testid="run-compare-btn"
              title={canCompare ? 'Compare the two selected runs' : 'Tick exactly two runs to compare them'}
            >
              ⇄ Compare ({Math.min(selected.size, 2)}/2)
            </Button>
          </Inline>
        }
      />

      <RunsFilterBar
        query={query}
        statuses={statuses}
        triggerKinds={triggerKinds}
        range={range}
        onQueryChange={setQuery}
        onStatusToggle={toggleStatus}
        onTriggerToggle={toggleTriggerKind}
        onRangeChange={setRange}
        onClearFilters={() => {
          setQuery('');
          updateParam('status', null);
          updateParam('trigger', null);
        }}
      />

      {selected.size > 0 && (
        <RunsBulkActionBar
          selectionCount={selected.size}
          onExport={bulkExport}
          onCompare={openCompare}
          onClear={() => setSelected(new Set())}
        />
      )}

      {filtered.length === 0 ? (
        <EmptyState
          testId={runs.length === 0 ? 'pipeline-runs-empty' : 'pipeline-runs-no-match'}
          icon="📜"
          title={runs.length === 0 ? 'No runs yet' : 'No runs match these filters'}
          body={
            runs.length === 0
              ? 'Trigger this pipeline and completed runs will appear here.'
              : 'Try clearing a filter or expanding the date range.'
          }
        />
      ) : (
        <RunsTable
          filtered={filtered}
          selected={selected}
          onSelectionChange={setSelected}
          costByRunId={costByRunId}
          pipelineId={pipelineId}
          onNavigate={navigate}
          onOpenRetryModal={openRetryModal}
        />
      )}
    </div>
  );
}
