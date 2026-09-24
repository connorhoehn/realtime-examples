// frontend/src/components/pipelines/hooks/usePendingApprovals.ts
//
// Real-time pending-approvals list driven by the pipeline event stream.
// See PIPELINES_PLAN.md §5.8 (Approval node), §14.1 (`pipeline:approvals`
// channel), §18.2 (badge in sub-nav), §18.20 (panel UX).
//
// Sources, in priority order:
//   1. `GET /api/pipelines/approvals` — authoritative source. Fetched once on
//      mount; the WS event stream keeps it fresh thereafter.
//   2. Event stream — `pipeline:approval:requested` adds rows;
//      `pipeline:approval:recorded` removes them when the recorded count
//      meets the request's `requiredCount`.
//
// The hook keeps backward compatibility with existing call sites that read
// the array directly (e.g. `AppLayout` reads `.length` for the sub-nav
// badge). Callers that need loading/error state should use the companion
// `usePendingApprovalsState()` hook.

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useEventStreamContextOptional } from '../context/EventStreamContext';
import { PipelineRunsContext, type PipelineRunsValue } from '../context/PipelineRunsContext';
import { loadPipeline } from '../persistence/pipelineStorage';
import { platformAuthHeaders } from '../../../api/platformAuth';
import type {
  ApprovalNodeData,
  Approver,
  PipelineEventMap,
} from '../../../types/pipeline';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** What the run store looks like when there is none: no runs. */
const NO_RUNS = { runs: {} } as unknown as PipelineRunsValue;

export interface PendingApproval {
  runId: string;
  pipelineId: string;
  stepId: string;
  approvers: Approver[];
  /** ISO timestamp when the approval was first requested. */
  requestedAt: string;
  /** Optional approver-facing message captured on the node config. */
  message?: string;
  /** n-of-m threshold from the node config. Defaults to 1. */
  requiredCount?: number;
  /** How many `pipeline:approval:recorded` events we've seen so far. */
  recordedCount?: number;
  /**
   * Run-side context map at queue read time. Threaded by GET
   * /api/pipelines/approvals so the approval card can render upstream LLM
   * responses without a per-row N+1 fetch. Optional — older bridges and
   * event-stream-derived rows omit it; the page falls back to its own
   * `getPipelineRun` per-row hydration in that case.
   */
  runContext?: Record<string, unknown>;
  /**
   * Per-step output projection from the run snapshot. Same source as
   * `runContext`; consumed by the approval card's review-context extraction.
   */
  runSteps?: Record<string, { output?: unknown }>;
  /**
   * Human-readable pipeline name, from the run's definition snapshot. Without
   * it the queue can only show a truncated uuid, which is not enough to
   * decide anything.
   */
  pipelineName?: string;
  /** Label of the approval node itself. */
  stepName?: string;
  /** Who triggered the run that is waiting on this decision. */
  requestedBy?: string;
  /** How the run was triggered (`manual`, `schedule`, `webhook`, …). */
  triggerType?: string;
  /**
   * Output of the steps feeding directly into this approval gate — the thing
   * the approver is being asked to judge, resolved to node NAMES rather than
   * step uuids.
   */
  upstream?: UpstreamStepSummary[];
}

/** One step feeding into an approval gate, as served by the queue endpoint. */
export interface UpstreamStepSummary {
  stepId: string;
  /** Node label, or a humanised node type when the node has no label. */
  name: string;
  /** Node type (`llm`, `action`, `transform`, `trigger`, …). */
  type: string;
  status?: string;
  output?: unknown;
}

export interface PendingApprovalsState {
  approvals: PendingApproval[];
  isLoading: boolean;
  error: string | null;
  retry: () => void;
}

// Pending approvals as a plain array for legacy consumers (badge count).
type PendingApprovalsArrayLike = PendingApproval[] & { length: number };

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Compose the per-step key used in our internal map. `(runId, stepId)` is
 * the natural unique identifier — the same step can re-enter pending state
 * after a retry, but never concurrently for the same run.
 */
function approvalKey(runId: string, stepId: string): string {
  return `${runId}::${stepId}`;
}

/**
 * Hydrate a pending approval entry with config from the persisted pipeline
 * definition (message, requiredCount). Returns null when the pipeline isn't
 * locally known and the event payload alone isn't enough.
 */
function hydrateFromDefinition(
  pipelineId: string,
  stepId: string,
): { message?: string; requiredCount: number } {
  const def = loadPipeline(pipelineId);
  if (!def) return { requiredCount: 1 };
  const node = def.nodes.find((n) => n.id === stepId);
  if (!node || node.data.type !== 'approval') return { requiredCount: 1 };
  const data = node.data as ApprovalNodeData;
  return {
    message: data.message,
    requiredCount: Math.max(1, data.requiredCount ?? 1),
  };
}

/**
 * The dashboard endpoint returns a flexible envelope; we only require the
 * `pendingApprovals` slot. Anything else is ignored so additive changes from
 * Agent 2 don't break this hook.
 */
interface DashboardPendingApprovalsResponse {
  pendingApprovals?: Array<{
    runId: string;
    pipelineId: string;
    stepId: string;
    approvers?: Approver[];
    requestedAt: string;
    message?: string;
    requiredCount?: number;
    recordedCount?: number;
    runContext?: Record<string, unknown>;
    runSteps?: Record<string, { output?: unknown }>;
    pipelineName?: string;
    stepName?: string;
    requestedBy?: string;
    triggerType?: string;
    upstream?: UpstreamStepSummary[];
  }>;
}

// ---------------------------------------------------------------------------
// Core hook (state-rich)
// ---------------------------------------------------------------------------

/**
 * Maintain the live pending-approvals list. Subscribes to
 * `pipeline:approval:requested` / `pipeline:approval:recorded` and keeps an
 * internal map keyed on `(runId, stepId)`.
 */
export function usePendingApprovalsState(): PendingApprovalsState {
  // Optional: without an EventStreamProvider the list is the REST snapshot
  // and nothing more. The chat page's Activity view reads this hook from a
  // tree that has the providers in the app and not in its tests.
  const eventStream = useEventStreamContextOptional();
  // Same optionality for the run store: it seeds and cross-references, and an
  // empty store is a correct answer outside the provider.
  const pipelineRuns = useContext(PipelineRunsContext) ?? NO_RUNS;

  // Map keyed on `runId::stepId` — O(1) add/remove; sorted on read.
  const [approvalsMap, setApprovalsMap] = useState<Record<string, PendingApproval>>(
    () => {
      // Seed from PipelineRunsContext on first render so a navigation into
      // the page after the run started already shows the row. This duplicates
      // the legacy hook's runs-derived behaviour.
      const seed: Record<string, PendingApproval> = {};
      for (const runId in pipelineRuns.runs) {
        const run = pipelineRuns.runs[runId];
        if (run.status !== 'awaiting_approval') continue;
        for (const stepId in run.steps) {
          const step = run.steps[stepId];
          if (step.status !== 'awaiting') continue;
          const cfg = hydrateFromDefinition(run.pipelineId, stepId);
          const def = loadPipeline(run.pipelineId);
          const node = def?.nodes.find((n) => n.id === stepId);
          const approvers =
            node && node.data.type === 'approval'
              ? (node.data as ApprovalNodeData).approvers
              : [];
          seed[approvalKey(runId, stepId)] = {
            runId,
            pipelineId: run.pipelineId,
            stepId,
            approvers,
            requestedAt: step.startedAt ?? new Date(0).toISOString(),
            message: cfg.message,
            requiredCount: cfg.requiredCount,
            recordedCount: step.approvals?.filter((a) => a.decision === 'approve').length ?? 0,
          };
        }
      }
      return seed;
    },
  );

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState<number>(0);

  // Keep the latest pipelineRuns.runs in a ref so the recorded-event handler
  // can read it without re-subscribing every time the runs map mutates.
  const runsRef = useRef(pipelineRuns.runs);
  useEffect(() => {
    runsRef.current = pipelineRuns.runs;
  }, [pipelineRuns.runs]);

  // Local runId → pipelineId map populated synchronously from the event
  // stream. Needed because `pipeline:approval:requested` doesn't carry
  // `pipelineId` and the PipelineRunsContext-derived `runsRef` only updates
  // after a React render — too late if `run.started` and `approval.requested`
  // are dispatched in the same tick.
  const runToPipelineRef = useRef<Map<string, string>>(new Map());

  // -------------------------------------------------------------------------
  // Initial fetch — dashboard endpoint, with a mock-mode fallback.
  // -------------------------------------------------------------------------

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);

    const tryDashboard = async (): Promise<DashboardPendingApprovalsResponse | null> => {
      // Authoritative source: /api/pipelines/approvals (proxies the bridge's
      // getPendingApprovals). The observability dashboard endpoint exposes a
      // count under `pipelines.awaitingApproval` but not the list itself.
      try {
        const res = await fetch('/api/pipelines/approvals', {
          credentials: 'same-origin',
          headers: platformAuthHeaders(),
        });
        if (res.status === 404) return null;
        if (!res.ok) {
          throw new Error(`Dashboard fetch failed: ${res.status}`);
        }
        const body = (await res.json()) as { approvals?: DashboardPendingApprovalsResponse['pendingApprovals'] };
        return { pendingApprovals: body.approvals ?? [] };
      } catch (err) {
        if ((err as Error).message?.includes('Dashboard fetch failed')) {
          throw err;
        }
        return null;
      }
    };

    void (async () => {
      try {
        const dashboard = await tryDashboard();
        if (cancelled) return;

        if (dashboard?.pendingApprovals) {
          const next: Record<string, PendingApproval> = {};
          for (const row of dashboard.pendingApprovals) {
            const cfg = hydrateFromDefinition(row.pipelineId, row.stepId);
            next[approvalKey(row.runId, row.stepId)] = {
              runId: row.runId,
              pipelineId: row.pipelineId,
              stepId: row.stepId,
              approvers: row.approvers ?? [],
              requestedAt: row.requestedAt,
              message: row.message ?? cfg.message,
              requiredCount: row.requiredCount ?? cfg.requiredCount,
              recordedCount: row.recordedCount ?? 0,
              // Forward the API-supplied snapshot fields so the page can
              // skip the per-row getPipelineRun fetch when present.
              ...(row.runContext ? { runContext: row.runContext } : {}),
              ...(row.runSteps ? { runSteps: row.runSteps } : {}),
              // Decidability fields (pipeline/step names, requester, upstream
              // outputs). All optional — an older API omits them and the card
              // falls back to ids as before.
              ...(row.pipelineName ? { pipelineName: row.pipelineName } : {}),
              ...(row.stepName ? { stepName: row.stepName } : {}),
              ...(row.requestedBy ? { requestedBy: row.requestedBy } : {}),
              ...(row.triggerType ? { triggerType: row.triggerType } : {}),
              ...(row.upstream ? { upstream: row.upstream } : {}),
            };
          }
          setApprovalsMap(next);
        }
        setIsLoading(false);
      } catch (err) {
        if (cancelled) return;
        // Keep the technical detail (status code + endpoint) in the console for
        // debugging — the user-facing banner shows a sanitized message instead
        // (see PendingApprovalsPage `approvals-error` banner).
        // The fetch above is /api/pipelines/approvals — name the route that
        // failed, not the dashboard one (which never carried the list).
        // eslint-disable-next-line no-console
        console.error('[usePendingApprovals] /api/pipelines/approvals failed:', err);
        setError((err as Error).message ?? 'Failed to load pending approvals');
        setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  // -------------------------------------------------------------------------
  // Subscriptions — add on `requested`, remove on `recorded` (when the
  // recorded count meets the required threshold or the decision is `reject`).
  // -------------------------------------------------------------------------

  useEffect(() => {
    if (!eventStream) return;
    const cleanups: Array<() => void> = [];

    cleanups.push(
      eventStream.subscribe('pipeline.run.started', (raw) => {
        const payload = raw as PipelineEventMap['pipeline.run.started'];
        runToPipelineRef.current.set(payload.runId, payload.pipelineId);
      }),
    );

    cleanups.push(
      eventStream.subscribe('pipeline.approval.requested', (raw) => {
        const payload = raw as PipelineEventMap['pipeline.approval.requested'];
        // Look up the run to resolve pipelineId — required for the page's
        // pipeline-name lookup. Tries the local map populated synchronously
        // from `run.started` first, then the PipelineRunsContext-derived ref
        // (which lags by one render).
        const pipelineId =
          runToPipelineRef.current.get(payload.runId) ??
          runsRef.current[payload.runId]?.pipelineId ??
          '';
        const cfg = hydrateFromDefinition(pipelineId, payload.stepId);

        setApprovalsMap((prev) => {
          const key = approvalKey(payload.runId, payload.stepId);
          if (prev[key]) return prev;
          return {
            ...prev,
            [key]: {
              runId: payload.runId,
              pipelineId,
              stepId: payload.stepId,
              approvers: payload.approvers,
              requestedAt: payload.at,
              message: cfg.message,
              requiredCount: cfg.requiredCount,
              recordedCount: 0,
            },
          };
        });
      }),
    );

    cleanups.push(
      eventStream.subscribe('pipeline.approval.recorded', (raw) => {
        const payload = raw as PipelineEventMap['pipeline.approval.recorded'];
        const key = approvalKey(payload.runId, payload.stepId);

        setApprovalsMap((prev) => {
          const existing = prev[key];
          if (!existing) return prev;

          // Reject: drop immediately. One reject is enough to short-circuit
          // an n-of-m approval per the executor contract (§17.3).
          if (payload.decision === 'reject') {
            const next = { ...prev };
            delete next[key];
            return next;
          }

          // Approve: increment count; drop when threshold is reached.
          const recorded = (existing.recordedCount ?? 0) + 1;
          const required = existing.requiredCount ?? 1;
          if (recorded >= required) {
            const next = { ...prev };
            delete next[key];
            return next;
          }
          return {
            ...prev,
            [key]: { ...existing, recordedCount: recorded },
          };
        });
      }),
    );

    const unsubApprovals = eventStream.subscribeToApprovals();
    cleanups.push(unsubApprovals);

    return () => {
      for (const c of cleanups) c();
    };
  }, [eventStream]);

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  const approvals = useMemo<PendingApproval[]>(() => {
    return Object.values(approvalsMap).sort((a, b) =>
      b.requestedAt.localeCompare(a.requestedAt),
    );
  }, [approvalsMap]);

  const retry = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  return { approvals, isLoading, error, retry };
}

// ---------------------------------------------------------------------------
// Legacy array-returning hook
// ---------------------------------------------------------------------------

/**
 * Backwards-compatible array hook. `AppLayout` consumes this for the sub-nav
 * badge count — keep returning a plain array so `.length` continues to work.
 */
export function usePendingApprovals(): PendingApprovalsArrayLike {
  const { approvals } = usePendingApprovalsState();
  return approvals as PendingApprovalsArrayLike;
}
