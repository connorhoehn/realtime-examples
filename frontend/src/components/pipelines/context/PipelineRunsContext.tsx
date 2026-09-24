// frontend/src/components/pipelines/context/PipelineRunsContext.tsx
//
// Per-pipeline active + recent runs. Subscribes to `EventStreamContext`
// via the wildcard channel and folds every event into a `runs` map.
// Events arrive from the gateway WS bridge — the only source. Folding
// logic is source-agnostic. See PIPELINES_PLAN.md §13.1 / §14.4.

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  ApprovalRecord,
  PipelineEventMap,
  PipelineRun,
  StepExecution,
} from '../../../types/pipeline';
import {
  useEventStream,
  useEventStreamContextOptional,
  type WildcardEvent,
} from './EventStreamContext';
import { retryFromNode } from '../../../api/pipelineRetry';
import { appendRun, listRuns } from '../persistence/runHistory';
import { getPipelineRun, listPipelineRuns } from '../../../api/pipelineRuns';
import { isTerminalRunStatus } from '../runsUtils';
import { PipelineEditorContext } from './PipelineEditorContext';
import { useTriggerRun } from '../hooks/useTriggerRun';
import { usePipelineWsCommands } from './WebSocketEventAdapter';
import { platformAuthHeaders } from '../../../api/platformAuth';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_RUNS_PER_PIPELINE = Number(import.meta.env.VITE_MAX_RUNS_PER_PIPELINE) || 20;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PipelineRunsValue {
  runs: Record<string, PipelineRun>;
  activeRunIds: string[];
  triggerRun: (
    pipelineId: string,
    payload?: Record<string, unknown>,
  ) => Promise<string>;
  /**
   * Trigger a run with debug breakpoints. Passes `breakpoints` as node IDs
   * where execution should pause for inspection before proceeding.
   */
  triggerDebugRun: (
    pipelineId: string,
    breakpoints: string[],
    payload?: Record<string, unknown>,
  ) => Promise<string>;
  cancelRun: (runId: string) => void;
  resolveApproval: (
    runId: string,
    stepId: string,
    decision: 'approve' | 'reject',
    comment?: string,
  ) => void;
  /**
   * Resolve a debug breakpoint, resuming execution from the paused node.
   * @param action  — 'continue' resumes to the next breakpoint;
   *                  'resume_all' ignores all remaining breakpoints
   */
  /**
   * Resolves a paused breakpoint. Never throws: the result says what happened.
   *
   * This used to be `void fetch(...).catch(console.error)`, which only catches
   * a NETWORK failure — a 4xx or 5xx resolves the promise, so the response was
   * never looked at. A refused resume was indistinguishable from a successful
   * one: the run stayed paused while the editor carried on as though it had
   * continued. Returning an outcome rather than throwing keeps the existing
   * fire-and-forget call sites safe.
   */
  resolveBreakpoint: (
    runId: string,
    stepId: string,
    action?: 'continue' | 'resume_all' | 'step_over',
  ) => Promise<{ ok: boolean; error?: string }>;
  /**
   * hub#2226 — edit-and-continue: apply a paused-context patch via
   * platform-api. Resolves the executor's `PatchResult` (`{ patchId, before,
   * after, validation }`); on a 422 the resolved value's
   * `validation.ok === false` and the caller can show the rejection reason.
   * Throws on non-2xx/422 transport / 404 / 409 errors.
   */
  applyContextPatch: (
    runId: string,
    stepId: string,
    patch: { mode: 'merge'; values: Record<string, unknown> },
    appliedBy?: string,
  ) => Promise<{
    patchId: string;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    validation: { ok: true } | { ok: false; reason: string };
  }>;
  /**
   * hub#2226 — revert a paused-context patch by id. Throws if the run has
   * already resumed past `pausedAtNodeId` (server returns 409).
   */
  revertContextPatch: (
    runId: string,
    stepId: string,
    patchId: string,
  ) => Promise<void>;
  /**
   * Retry the most recent failed run from a specific step (per §18.4.4 / §17.6).
   * Finds the newest run that contained `nodeId` AND ended in `failed` AND had
   * `nodeId` itself fail; calls the backend retry-from-node API to spawn a new
   * run that resumes traversal at `nodeId` and skips upstream nodes. No-op +
   * console.warn when no eligible run is found.
   */
  retryFromStep: (nodeId: string) => Promise<void>;
  /**
   * Merge a polled PipelineRun into the in-memory runs map. Used by the
   * poll-based live status visualizer to inject fresh run data fetched from
   * the API. Safe to call repeatedly — newer step data wins.
   */
  ingestRun: (run: PipelineRun) => void;
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

// Exported so consumers (e.g. ConfigPanel's Runs tab) can read context
// without throwing when the provider is absent — graceful degradation
// keeps the panel usable in storybook / isolated unit-test mounts.
export const PipelineRunsContext = createContext<PipelineRunsValue | null>(null);

// ---------------------------------------------------------------------------
// Helpers — immutable updates against the runs map
// ---------------------------------------------------------------------------

function ensureStep(run: PipelineRun, stepId: string): StepExecution {
  return (
    run.steps[stepId] ?? {
      nodeId: stepId,
      status: 'pending',
    }
  );
}

function withStep(
  run: PipelineRun,
  stepId: string,
  patch: Partial<StepExecution> | ((prev: StepExecution) => StepExecution),
): PipelineRun {
  const prev = ensureStep(run, stepId);
  const next =
    typeof patch === 'function'
      ? (patch as (p: StepExecution) => StepExecution)(prev)
      : { ...prev, ...patch };
  return { ...run, steps: { ...run.steps, [stepId]: next } };
}

function trimRuns(runs: Record<string, PipelineRun>): Record<string, PipelineRun> {
  const entries = Object.values(runs);
  if (entries.length <= MAX_RUNS_PER_PIPELINE) return runs;
  // Keep active runs and the newest completed runs. Oldest completed go first.
  // `stuck` counts as ACTIVE on both sides. It is not a terminal state — the
  // run is still open, it has just gone quiet — so evicting it as if it were
  // old history would drop the one run an operator is looking for.
  const active = entries.filter((r) =>
    r.status === 'running' ||
    r.status === 'pending' ||
    r.status === 'awaiting_approval' ||
    r.status === 'paused_at_breakpoint' ||
    r.status === 'stuck',
  );
  const finished = entries
    .filter(
      (r) =>
        r.status !== 'running' &&
        r.status !== 'pending' &&
        r.status !== 'awaiting_approval' &&
        r.status !== 'paused_at_breakpoint' &&
        r.status !== 'stuck',
    )
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const keepFinished = finished.slice(
    0,
    Math.max(0, MAX_RUNS_PER_PIPELINE - active.length),
  );
  const keep = [...active, ...keepFinished];
  const next: Record<string, PipelineRun> = {};
  for (const r of keep) next[r.id] = r;
  return next;
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export interface PipelineRunsProviderProps {
  children: React.ReactNode;
}

export function PipelineRunsProvider({ children }: PipelineRunsProviderProps) {
  // The editor provider mounts above us in the tree for /pipelines/:id —
  // but this provider is also usable standalone (e.g. observability views
  // that trigger ad-hoc runs). Read the editor context directly so a
  // missing provider is a null (not a throw).
  const editor = useContext(PipelineEditorContext);

  // WebSocket-sourced triggers (the only path).
  const { triggerRun: triggerViaHttp } = useTriggerRun();
  const wsCommands = usePipelineWsCommands();

  // Seed the in-memory runs map with historical runs for the pipeline in
  // scope so reload doesn't wipe the list view. The seed only runs once on
  // mount to avoid clobbering live state; new runs are folded via events.
  const [runs, setRuns] = useState<Record<string, PipelineRun>>({});

  // Track which runs have already been persisted so we don't re-write the
  // same terminal state every time the reducer returns a new reference.
  const persistedRef = useRef<Set<string>>(new Set());

  // Seed from API instead of localStorage. Falls back to localStorage on error.
  const historyFetchedRef = useRef<string | null>(null);
  useEffect(() => {
    const pipelineId = editor?.definition?.id;
    if (!pipelineId || historyFetchedRef.current === pipelineId) return;

    historyFetchedRef.current = pipelineId;
    listPipelineRuns(pipelineId, { limit: MAX_RUNS_PER_PIPELINE })
      .then((response) => {
        setRuns((prev) => {
          const next = { ...prev };
          for (const run of response.runs) {
            if (!next[run.id]) next[run.id] = run;
          }
          return next;
        });
      })
      .catch((err) => {
        console.error('[PipelineRuns] Failed to load history from API', err);
        setRuns((prev) => {
          const next = { ...prev };
          for (const r of listRuns(pipelineId)) {
            if (!next[r.id]) next[r.id] = r;
          }
          return next;
        });
      });
  }, [editor?.definition?.id]);

  // Fold every event into the runs state. Using the wildcard channel keeps
  // this a single subscription rather than 15 typed ones.
  useEventStream('*', (env) => {
    const { eventType, payload } = env as WildcardEvent;
    setRuns((prev) => reduceEvent(prev, eventType, payload));
  });

  // Persist terminal runs to localStorage so history survives reload.
  useEffect(() => {
    for (const run of Object.values(runs)) {
      // `stuck` is intentionally absent: the run has gone quiet, not ended.
      // Archiving it here would freeze a half-finished run into history and
      // skip the real terminal write when the run eventually settles.
      const isTerminal =
        run.status === 'completed' ||
        run.status === 'failed' ||
        run.status === 'cancelled';
      if (!isTerminal) continue;
      if (!run.pipelineId) continue; // opened by a step frame, start never heard
      if (persistedRef.current.has(run.id)) continue;
      persistedRef.current.add(run.id);
      try {
        appendRun(run.pipelineId, run);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn('[PipelineRuns] appendRun failed', err);
      }
    }
  }, [runs]);

  const triggerRun = useCallback(
    async (
      pipelineId: string,
      payload?: Record<string, unknown>,
    ): Promise<string> => {
      // Trigger via REST so platform-api's PipelineModule runs the pipeline AND
      // registerTrigger pre-populates the runs cache for DDB persistence.
      const runId = await triggerViaHttp(pipelineId, payload);
      if (!runId) {
        throw new Error('Trigger failed (REST POST did not return a runId)');
      }
      return runId;
    },
    [triggerViaHttp],
  );

  const cancelRun = useCallback(
    (runId: string): void => {
      wsCommands.cancelRun(runId);
    },
    [wsCommands],
  );

  const resolveApproval = useCallback(
    (
      runId: string,
      stepId: string,
      decision: 'approve' | 'reject',
      comment?: string,
    ): void => {
      wsCommands.resolveApproval(runId, stepId, decision, { comment });
    },
    [wsCommands],
  );

  // Snapshot the latest runs map for `retryFromStep` so the callback isn't
  // re-created on every fold-induced state change. The runs map is updated
  // by the wildcard subscription above; reading the ref keeps the public
  // callback identity stable across renders.
  const runsRef = useRef<Record<string, PipelineRun>>(runs);
  useEffect(() => {
    runsRef.current = runs;
  }, [runs]);

  const retryFromStep = useCallback(
    async (nodeId: string): Promise<void> => {
      // Find the most recent run that:
      //   - actually executed `nodeId` (steps[nodeId] exists)
      //   - has step status 'failed' (the node itself failed)
      //   - has run status 'failed' (so we don't double-retry a healthy run)
      // Newest startedAt wins.
      const candidates = Object.values(runsRef.current)
        .filter((r) => r.status === 'failed')
        .filter((r) => r.steps[nodeId]?.status === 'failed')
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      const lastFailed = candidates[0];
      if (!lastFailed) {
        // eslint-disable-next-line no-console
        console.warn(
          '[PipelineRuns] retryFromStep — no failed run found for node',
          nodeId,
        );
        return;
      }

      try {
        await retryFromNode(lastFailed.pipelineId, lastFailed.id, nodeId);
        // New run will appear via WebSocket events
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('[PipelineRuns] retryFromNode API failed', err);
      }
    },
    [],
  );

  const triggerDebugRun = useCallback(
    async (
      pipelineId: string,
      breakpoints: string[],
      payload?: Record<string, unknown>,
    ): Promise<string> => {
      // Inject breakpoints into the payload so useTriggerRun extracts them
      // and passes them in the request body.
      const merged = { ...(payload ?? {}), __breakpoints: breakpoints };
      return triggerRun(pipelineId, merged);
    },
    [triggerRun],
  );

  const resolveBreakpoint = useCallback(
    async (
      runId: string,
      stepId: string,
      action: 'continue' | 'resume_all' | 'step_over' = 'continue',
    ): Promise<{ ok: boolean; error?: string }> => {
      const baseUrl = (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';
      // Find the pipelineId from the run record if available.
      const run = runsRef.current[runId];
      const pipelineId = run?.pipelineId ?? 'unknown';
      try {
        const res = await fetch(
          `${baseUrl}/api/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}/breakpoint/${encodeURIComponent(stepId)}/resolve`,
          {
            method: 'POST',
            headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ action }),
          },
        );
        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).slice(0, 200);
          return { ok: false, error: detail || `the server returned ${res.status}` };
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
    [],
  );

  // hub#2226 edit-and-continue. The server returns the executor's
  // `PatchResult`; for a 422 (validator rejected) we surface the body so the
  // caller can render the reason and keep the editor open. Anything else
  // throws.
  const applyContextPatch = useCallback(
    async (
      runId: string,
      stepId: string,
      patch: { mode: 'merge'; values: Record<string, unknown> },
      appliedBy?: string,
    ) => {
      const baseUrl = (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';
      const run = runsRef.current[runId];
      const pipelineId = run?.pipelineId ?? 'unknown';
      const url = `${baseUrl}/api/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}/breakpoint/${encodeURIComponent(stepId)}/patch`;
      const res = await fetch(url, {
        method: 'POST',
        headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ patch, ...(appliedBy ? { appliedBy } : {}) }),
      });
      // 422 carries the executor's PatchResult under `result` (validator
      // rejected). 200 carries the PatchResult directly. Anything else throws.
      if (res.status === 200) {
        return (await res.json()) as Awaited<ReturnType<PipelineRunsValue['applyContextPatch']>>;
      }
      if (res.status === 422) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
          result?: Awaited<ReturnType<PipelineRunsValue['applyContextPatch']>>;
        };
        if (body.result) return body.result;
        return {
          patchId: '',
          before: {},
          after: {},
          validation: { ok: false, reason: body.error ?? 'patch rejected' },
        };
      }
      const text = await res.text().catch(() => '');
      throw new Error(`applyContextPatch HTTP ${res.status}: ${text}`);
    },
    [],
  );

  const revertContextPatchFn = useCallback(
    async (runId: string, stepId: string, patchId: string): Promise<void> => {
      const baseUrl = (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';
      const run = runsRef.current[runId];
      const pipelineId = run?.pipelineId ?? 'unknown';
      const url = `${baseUrl}/api/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}/breakpoint/${encodeURIComponent(stepId)}/patch/${encodeURIComponent(patchId)}`;
      const res = await fetch(url, { method: 'DELETE', headers: platformAuthHeaders() });
      if (res.status !== 204) {
        const text = await res.text().catch(() => '');
        throw new Error(`revertContextPatch HTTP ${res.status}: ${text}`);
      }
    },
    [],
  );

  const ingestRun = useCallback((run: PipelineRun): void => {
    setRuns((prev) => {
      const existing = prev[run.id];
      // If the polled run is identical or older than what we already have
      // (e.g. events already moved it to a terminal state), skip the update
      // to avoid unnecessary re-renders.
      if (existing && existing.status === run.status) {
        // Quick structural compare on steps count + current frontier
        const prevStepCount = Object.keys(existing.steps).length;
        const nextStepCount = Object.keys(run.steps).length;
        if (prevStepCount >= nextStepCount) return prev;
      }
      // Polled snapshots don't carry the WS-only streamed slots — preserve
      // the live agent tool-call trace on steps that haven't produced their
      // persisted output yet, so a poll can't blank a growing trace.
      let merged = run;
      if (existing) {
        let touched = false;
        const steps = { ...run.steps };
        for (const [sid, prevStep] of Object.entries(existing.steps)) {
          if (prevStep.agentLive && steps[sid] && !steps[sid].agentLive && !steps[sid].output) {
            steps[sid] = { ...steps[sid], agentLive: prevStep.agentLive };
            touched = true;
          }
        }
        if (touched) merged = { ...run, steps };
      }
      return { ...prev, [run.id]: merged };
    });
  }, []);

  // Loop 30 (#184): a gap the sequencer gave up on means this run's frames
  // skipped something (a step heard by another replica's socket, a frame lost
  // in a reconnect) — read the run's durable state instead of waiting longer.
  const eventStream = useEventStreamContextOptional();
  useEffect(() => {
    if (!eventStream?.onRunGap) return undefined;
    return eventStream.onRunGap((gap) => {
      if (!gap.pipelineId) return;
      void getPipelineRun(gap.pipelineId, gap.runId)
        .then((run) => { if (run) ingestRun(run); })
        .catch(() => { /* the live frames still tell the story */ });
    });
  }, [eventStream, ingestRun]);

  const activeRunIds = useMemo(
    () =>
      Object.values(runs)
        .filter(
          (r) =>
            r.status === 'running' ||
            r.status === 'pending' ||
            r.status === 'awaiting_approval' ||
            r.status === 'paused_at_breakpoint' ||
            // Non-terminal: keep watching, a stuck run can still recover.
            r.status === 'stuck',
        )
        .map((r) => r.id),
    [runs],
  );

  const value = useMemo<PipelineRunsValue>(
    () => ({
      runs,
      activeRunIds,
      triggerRun,
      triggerDebugRun,
      cancelRun,
      resolveApproval,
      resolveBreakpoint,
      applyContextPatch,
      revertContextPatch: revertContextPatchFn,
      retryFromStep,
      ingestRun,
    }),
    [
      runs,
      activeRunIds,
      triggerRun,
      triggerDebugRun,
      cancelRun,
      resolveApproval,
      resolveBreakpoint,
      applyContextPatch,
      revertContextPatchFn,
      retryFromStep,
      ingestRun,
    ],
  );

  return (
    <PipelineRunsContext.Provider value={value}>
      {children}
    </PipelineRunsContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Event reducer — pure, so it can be unit-tested in isolation
// ---------------------------------------------------------------------------

/**
 * A running run opened by a step frame that beat the run's start (NFR #170).
 * Only for the run's opening frames as the platform numbered them (`runSeq`,
 * the start is 1): the start is known to exist and is a frame or two behind.
 * An unnumbered frame, or a later one for a run this client never heard start
 * (it joined mid-run), is ignored as before — the runs list's API seed has it.
 */
const OPEN_FROM_STEP_MAX_SEQ = 4;
function openRunFromStep(runId: string, payload: unknown, at: string): PipelineRun | undefined {
  const runSeq = (payload as { runSeq?: unknown }).runSeq;
  if (typeof runSeq !== 'number' || runSeq > OPEN_FROM_STEP_MAX_SEQ) return undefined;
  const pipelineId = (payload as { pipelineId?: unknown }).pipelineId;
  return {
    id: runId,
    pipelineId: typeof pipelineId === 'string' ? pipelineId : '',
    pipelineVersion: 0,
    status: 'running',
    triggeredBy: { triggerType: 'unknown', payload: {} },
    ownerNodeId: 'local',
    startedAt: at,
    currentStepIds: [],
    steps: {},
    context: {},
  };
}

/**
 * Pure event reducer — folds a single wire event onto the runs map.
 * Exported for unit testing (see __tests__/visionReducer.test.ts).
 * Not part of the public hook API; consumers go through PipelineRunsContext.
 */
export function reduceEvent(
  state: Record<string, PipelineRun>,
  type: string,
  payload: unknown,
): Record<string, PipelineRun> {
  if (!payload || typeof payload !== 'object') return state;
  const p = payload as { runId?: string } & Record<string, unknown>;
  const runId = p.runId;
  if (typeof runId !== 'string') return state;

  switch (type) {
    case 'pipeline.run.started': {
      const ev = payload as PipelineEventMap['pipeline.run.started'];
      // A started event replayed after the run finished (a channel replay on
      // subscribe, an at-least-once redelivery) must not wipe a finished run
      // back to an empty running one. A later start (resume) still applies.
      const existing = state[ev.runId];
      if (existing && isTerminalRunStatus(existing.status) && existing.completedAt && ev.at <= existing.completedAt) {
        return state;
      }
      // NFR #170: a start that arrives after the run's first step frames (two
      // gateway replicas sharing the MQ queue, or a gap the sequencer gave up
      // on) fills in the run those frames opened instead of wiping it.
      if (existing && !isTerminalRunStatus(existing.status)) {
        return {
          ...state,
          [ev.runId]: {
            ...existing,
            pipelineId: existing.pipelineId || ev.pipelineId,
            triggeredBy: ev.triggeredBy ?? existing.triggeredBy,
            startedAt: existing.startedAt && existing.startedAt < ev.at ? existing.startedAt : ev.at,
            status: 'running',
          },
        };
      }
      const run: PipelineRun = {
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
      return trimRuns({ ...state, [ev.runId]: run });
    }
    case 'pipeline.run.completed': {
      const ev = payload as PipelineEventMap['pipeline.run.completed'];
      const run = state[ev.runId];
      if (!run) return state;
      // A rejected approval also arrives on `run.completed` (the traversal
      // finished without throwing) — honour the terminal status the executor
      // reports rather than hardcoding success, or the Runs list calls a
      // rejected run "Completed" until the next refetch.
      return {
        ...state,
        [ev.runId]: {
          ...run,
          status: ev.status === 'rejected' ? 'rejected' : 'completed',
          completedAt: ev.at,
          durationMs: ev.durationMs,
          currentStepIds: [],
          ...(ev.rejection ? { rejection: ev.rejection } : {}),
        },
      };
    }
    case 'pipeline.run.failed': {
      const ev = payload as PipelineEventMap['pipeline.run.failed'];
      const run = state[ev.runId];
      if (!run) return state;
      return {
        ...state,
        [ev.runId]: {
          ...run,
          status: 'failed',
          completedAt: ev.at,
          error: ev.error,
          currentStepIds: [],
        },
      };
    }
    case 'pipeline.run.cancelled': {
      const ev = payload as PipelineEventMap['pipeline.run.cancelled'];
      const run = state[ev.runId];
      if (!run) return state;
      return {
        ...state,
        [ev.runId]: {
          ...run,
          status: 'cancelled',
          completedAt: ev.at,
          currentStepIds: [],
        },
      };
    }
    case 'pipeline.step.started': {
      const ev = payload as PipelineEventMap['pipeline.step.started'];
      // NFR #170: a step heard before its run's start opens the run; the
      // start fills in the rest when it lands.
      const run = state[ev.runId] ?? openRunFromStep(ev.runId, payload, ev.at);
      if (!run) return state;
      const next = withStep(run, ev.stepId, (prev) => ({
        ...prev,
        nodeId: ev.stepId,
        status: 'running',
        startedAt: ev.at,
      }));
      return {
        ...state,
        [ev.runId]: {
          ...next,
          currentStepIds: Array.from(
            new Set([...(next.currentStepIds ?? []), ev.stepId]),
          ),
        },
      };
    }
    case 'pipeline.step.completed': {
      const ev = payload as PipelineEventMap['pipeline.step.completed'];
      const run = state[ev.runId] ?? openRunFromStep(ev.runId, payload, ev.at);
      if (!run) return state;
      const next = withStep(run, ev.stepId, (prev) => ({
        ...prev,
        status: 'completed',
        completedAt: ev.at,
        durationMs: ev.durationMs,
        output: ev.output,
      }));
      return {
        ...state,
        [ev.runId]: {
          ...next,
          currentStepIds: (next.currentStepIds ?? []).filter((id) => id !== ev.stepId),
        },
      };
    }
    case 'pipeline.step.failed': {
      const ev = payload as PipelineEventMap['pipeline.step.failed'];
      const run = state[ev.runId];
      if (!run) return state;
      const next = withStep(run, ev.stepId, (prev) => ({
        ...prev,
        status: 'failed',
        completedAt: ev.at,
        error: ev.error,
      }));
      return {
        ...state,
        [ev.runId]: {
          ...next,
          currentStepIds: (next.currentStepIds ?? []).filter((id) => id !== ev.stepId),
        },
      };
    }
    case 'pipeline.step.skipped': {
      const ev = payload as PipelineEventMap['pipeline.step.skipped'];
      const run = state[ev.runId];
      if (!run) return state;
      const next = withStep(run, ev.stepId, (prev) => ({
        ...prev,
        status: 'skipped',
        completedAt: ev.at,
        error: prev.error,
      }));
      return {
        ...state,
        [ev.runId]: {
          ...next,
          currentStepIds: (next.currentStepIds ?? []).filter((id) => id !== ev.stepId),
        },
      };
    }
    case 'pipeline.step.cancelled': {
      const ev = payload as PipelineEventMap['pipeline.step.cancelled'];
      const run = state[ev.runId];
      if (!run) return state;
      const next = withStep(run, ev.stepId, (prev) => ({
        ...prev,
        // `StepStatus` has no 'cancelled' — track as failed with marker.
        status: 'failed',
        completedAt: ev.at,
        error: prev.error ?? 'cancelled',
      }));
      return {
        ...state,
        [ev.runId]: {
          ...next,
          currentStepIds: (next.currentStepIds ?? []).filter((id) => id !== ev.stepId),
        },
      };
    }
    case 'pipeline.step.image.produced': {
      // Per-step image artifact event (DC d0639fe5+). Crop / adjust / save
      // handlers emit this BEFORE the terminal step.completed so the
      // CropNode body can render a thumbnail inline during the run rather
      // than waiting on the full completion event. The reducer appends one
      // ImagePreview per event — node bodies render `images[0]` as the
      // primary preview, but the array preserves order so multi-output
      // handlers (e.g. future image:multi-crop) can render all of them.
      const ev = payload as PipelineEventMap['pipeline.step.image.produced'];
      const run = state[ev.runId];
      if (!run) return state;
      const preview = {
        imageId: ev.imageId,
        width: ev.width,
        height: ev.height,
        mimeType: ev.mimeType,
        ...(ev.bbox ? { bbox: ev.bbox } : {}),
      };
      // Guard against re-delivery on gateway reconnect: if this imageId is
      // already in the step's images array, skip the append to avoid
      // duplicate thumbnail rows in the node body.
      const existingStep = ensureStep(run, ev.stepId);
      if ((existingStep.images ?? []).some((p) => p.imageId === ev.imageId)) {
        return state;
      }
      const next = withStep(run, ev.stepId, (prev) => ({
        ...prev,
        images: [...(prev.images ?? []), preview],
      }));
      return { ...state, [ev.runId]: next };
    }
    case 'pipeline.step.fanout': {
      // Currently no fold state — the per-arm step.started/completed events
      // already carry the synthesized stepIds the canvas / virtual children
      // need. Pass through to confirm the typed event is recognized;
      // emit a structured marker on the scatter source's step record so
      // the run timeline can show "dispatched N arms" UI without scanning
      // the wire log.
      const ev = payload as PipelineEventMap['pipeline.step.fanout'];
      const run = state[ev.runId];
      if (!run) return state;
      const next = withStep(run, ev.stepId, (prev) => ({
        ...prev,
        output: { ...(typeof prev.output === 'object' && prev.output ? prev.output : {}), fanoutCount: ev.count },
      }));
      return { ...state, [ev.runId]: next };
    }
    case 'pipeline.llm.prompt': {
      const ev = payload as PipelineEventMap['pipeline.llm.prompt'];
      const run = state[ev.runId];
      if (!run) return state;
      return {
        ...state,
        [ev.runId]: withStep(run, ev.stepId, (prev) => ({
          ...prev,
          llm: {
            prompt: ev.prompt,
            response: prev.llm?.response ?? '',
            tokensIn: prev.llm?.tokensIn ?? 0,
            tokensOut: prev.llm?.tokensOut ?? 0,
            ...(prev.llm?.streamOpened !== undefined
              ? { streamOpened: prev.llm.streamOpened }
              : {}),
            ...(prev.llm?.firstTokenLatencyMs !== undefined
              ? { firstTokenLatencyMs: prev.llm.firstTokenLatencyMs }
              : {}),
          },
        })),
      };
    }
    case 'pipeline.llm.stream.opened': {
      const ev = payload as PipelineEventMap['pipeline.llm.stream.opened'];
      const run = state[ev.runId];
      if (!run) return state;
      return {
        ...state,
        [ev.runId]: withStep(run, ev.stepId, (prev) => {
          const openedAtMs = Date.parse(ev.openedAt);
          // Internal sentinel for computing firstTokenLatencyMs on first token.
          const next = {
            ...prev,
            llm: {
              prompt: prev.llm?.prompt ?? '',
              response: prev.llm?.response ?? '',
              tokensIn: prev.llm?.tokensIn ?? 0,
              tokensOut: prev.llm?.tokensOut ?? 0,
              streamOpened: true,
              ...(prev.llm?.firstTokenLatencyMs !== undefined
                ? { firstTokenLatencyMs: prev.llm.firstTokenLatencyMs }
                : {}),
            },
          };
          (next.llm as unknown as { _streamOpenedAtMs: number })._streamOpenedAtMs =
            Number.isFinite(openedAtMs) ? openedAtMs : Date.now();
          return next;
        }),
      };
    }
    case 'pipeline.llm.token': {
      const ev = payload as PipelineEventMap['pipeline.llm.token'];
      const run = state[ev.runId];
      if (!run) return state;
      return {
        ...state,
        [ev.runId]: withStep(run, ev.stepId, (prev) => {
          const prevTokensOut = prev.llm?.tokensOut ?? 0;
          const isFirstToken = prevTokensOut === 0;
          const openedAtMs = (
            prev.llm as unknown as { _streamOpenedAtMs?: number } | undefined
          )?._streamOpenedAtMs;
          const tokenAtMs = Date.parse(ev.at);
          const computedLatency =
            isFirstToken && typeof openedAtMs === 'number' && Number.isFinite(tokenAtMs)
              ? Math.max(0, tokenAtMs - openedAtMs)
              : prev.llm?.firstTokenLatencyMs;
          return {
            ...prev,
            llm: {
              prompt: prev.llm?.prompt ?? '',
              response: (prev.llm?.response ?? '') + ev.token,
              tokensIn: prev.llm?.tokensIn ?? 0,
              tokensOut: prevTokensOut + 1,
              streamOpened: false,
              ...(computedLatency !== undefined
                ? { firstTokenLatencyMs: computedLatency }
                : {}),
            },
          };
        }),
      };
    }
    case 'pipeline.llm.response': {
      const ev = payload as PipelineEventMap['pipeline.llm.response'];
      const run = state[ev.runId];
      if (!run) return state;
      return {
        ...state,
        [ev.runId]: withStep(run, ev.stepId, (prev) => ({
          ...prev,
          llm: {
            prompt: prev.llm?.prompt ?? '',
            response: ev.response,
            tokensIn: ev.tokensIn,
            tokensOut: ev.tokensOut,
          },
        })),
      };
    }
    case 'pipeline.step.breakpoint': {
      const ev = payload as PipelineEventMap['pipeline.step.breakpoint'];
      const run = state[ev.runId];
      if (!run) return state;
      const next = withStep(run, ev.stepId, (prev) => ({
        ...prev,
        status: 'awaiting',
      }));
      return {
        ...state,
        [ev.runId]: { ...next, status: 'paused_at_breakpoint' },
      };
    }
    // hub#2226: edit-and-continue. The patched / patched-unvalidated events
    // append a new entry to `step.patches`; the patch-reverted event marks
    // the matching entry's `revertedAt`. We deliberately don't mirror
    // executor context state into `run.context` here — the run will receive
    // a fresh `pipeline.run.checkpoint` when execution resumes past the
    // pausedAtNodeId, and ContextInspector subscribes to checkpoints
    // directly.
    case 'pipeline.step.context.patched':
    case 'pipeline.step.context.patched-unvalidated': {
      const ev = payload as PipelineEventMap['pipeline.step.context.patched'];
      const run = state[ev.runId];
      if (!run) return state;
      const unvalidated = type === 'pipeline.step.context.patched-unvalidated';
      const entry = {
        patchId: ev.patchId,
        appliedAt: ev.at,
        mode: ev.mode,
        ...(unvalidated ? { unvalidated: true } : {}),
      };
      return {
        ...state,
        [ev.runId]: withStep(run, ev.stepId, (prev) => ({
          ...prev,
          patches: [...(prev.patches ?? []), entry],
        })),
      };
    }
    case 'pipeline.step.context.patch-reverted': {
      const ev = payload as PipelineEventMap['pipeline.step.context.patch-reverted'];
      const run = state[ev.runId];
      if (!run) return state;
      return {
        ...state,
        [ev.runId]: withStep(run, ev.stepId, (prev) => ({
          ...prev,
          patches: (prev.patches ?? []).map((p) =>
            p.patchId === ev.patchId ? { ...p, revertedAt: ev.at } : p,
          ),
        })),
      };
    }
    case 'pipeline.approval.requested': {
      const ev = payload as PipelineEventMap['pipeline.approval.requested'];
      const run = state[ev.runId];
      if (!run) return state;
      const withStepUpdate = withStep(run, ev.stepId, (prev) => ({
        ...prev,
        status: 'awaiting',
        approvals: prev.approvals ?? [],
      }));
      return {
        ...state,
        [ev.runId]: { ...withStepUpdate, status: 'awaiting_approval' },
      };
    }
    case 'pipeline.run.resumed-from-step': {
      // hub#2223: a previously-failed run was restarted from `fromNodeId`.
      // Bump replayAttempts and append to the resume history so the run
      // detail page can render the live banner without manual refresh. The
      // executor will follow up with `pipeline.run.started` (or step events
      // if it skips re-emitting started) once dispatch enters fromNodeId,
      // which puts status back to `running` via the existing reducer.
      const ev = payload as PipelineEventMap['pipeline.run.resumed-from-step'];
      const run = state[ev.runId];
      if (!run) return state;
      const entry = {
        fromNodeId: ev.fromNodeId,
        ...(ev.originalFailedStepId
          ? { originalFailedStepId: ev.originalFailedStepId }
          : {}),
        at: ev.at,
      };
      return {
        ...state,
        [ev.runId]: {
          ...run,
          status: 'running',
          replayAttempts: (run.replayAttempts ?? 0) + 1,
          resumeHistory: [...(run.resumeHistory ?? []), entry],
        },
      };
    }
    case 'pipeline.approval.recorded': {
      const ev = payload as PipelineEventMap['pipeline.approval.recorded'];
      const run = state[ev.runId];
      if (!run) return state;
      const record: ApprovalRecord = {
        userId: ev.userId,
        decision: ev.decision,
        at: ev.at,
      };
      return {
        ...state,
        [ev.runId]: withStep(run, ev.stepId, (prev) => ({
          ...prev,
          approvals: [...(prev.approvals ?? []), record],
        })),
      };
    }
    // ─── image:vision-analyze step events ────────────────────────────────
    // These are signal-transport events emitted by platform-api's
    // VisionStepHandler. We fold them into `step.vision` so the
    // VisionNode footer renders live progress the same way LLMNode does.
    //
    // The underlying step.* lifecycle events (pipeline.step.started/
    // completed/failed) still fire from DC for the executor's outer
    // bookkeeping — these vision events carry the domain payload.
    case 'pipeline.step.agent.tool': {
      // Live agent tool-loop progress (platform-api AgentStepHandler).
      // phase 'start' opens an in-flight call at `callIndex`; phase 'end'
      // closes it with `ok`. The events carry NO tool input/output by
      // design — those live only in the persisted AgentStepOutput. The
      // fold is idempotent under gateway re-delivery: re-applying a
      // 'start' over an existing entry preserves it, and an 'end' merge
      // is a plain overwrite of endedAt/ok.
      const ev = p as {
        stepId: string;
        callIndex: number;
        name: string;
        phase: 'start' | 'end';
        ok?: boolean;
        at: string;
      };
      if (
        typeof ev.stepId !== 'string' ||
        typeof ev.callIndex !== 'number' ||
        !Number.isInteger(ev.callIndex) ||
        ev.callIndex < 0 ||
        // Sanity ceiling: a corrupt callIndex must not allocate a huge array.
        ev.callIndex > 10_000 ||
        typeof ev.name !== 'string' ||
        (ev.phase !== 'start' && ev.phase !== 'end')
      ) {
        return state;
      }
      const run = state[runId];
      if (!run) return state;
      const next = withStep(run, ev.stepId, (prev) => {
        const calls = [...(prev.agentLive?.toolCalls ?? [])];
        const existing = calls[ev.callIndex];
        if (ev.phase === 'start') {
          calls[ev.callIndex] = existing ?? {
            name: ev.name,
            ok: false,
            startedAt: ev.at,
          };
        } else {
          calls[ev.callIndex] = {
            // An 'end' can beat its 'start' on a reconnect replay —
            // synthesize the start bound from the end timestamp so the
            // bar still renders instead of being dropped.
            name: existing?.name ?? ev.name,
            startedAt: existing?.startedAt ?? ev.at,
            endedAt: ev.at,
            ok: ev.ok === true,
          };
        }
        // Normalise sparse holes (missed events) into zero-length markers
        // so downstream `.map` renders don't trip on `undefined` entries.
        for (let i = 0; i < calls.length; i++) {
          if (!calls[i]) {
            calls[i] = { name: '(missed)', ok: false, startedAt: ev.at, endedAt: ev.at };
          }
        }
        return { ...prev, nodeId: ev.stepId, agentLive: { toolCalls: calls } };
      });
      return { ...state, [runId]: next };
    }
    case 'pipeline.image.vision.started': {
      const ev = p as { stepId: string; imageId: string; visionModel: string; hasSchema: boolean };
      if (typeof ev.stepId !== 'string') return state;
      const run = state[runId];
      if (!run) return state;
      const next = withStep(run, ev.stepId, (prev) => {
        // Preserve any tokens/response a late-arriving started would
        // otherwise wipe (audit wave 9, finding #4 — started can land
        // after the first token in the reconnect / replay paths).
        // On a clean re-run, prev.vision is undefined and we start fresh.
        const preservedResponse = prev.vision?.response ?? '';
        const preservedTokens = prev.vision?.tokensSeen ?? 0;
        return {
          ...prev,
          nodeId: ev.stepId,
          vision: {
            imageId: ev.imageId,
            visionModel: ev.visionModel,
            hasSchema: !!ev.hasSchema,
            response: preservedResponse,
            tokensSeen: preservedTokens,
            // Critically: do NOT carry over a stale `failure` or
            // `analyzed: true` from a prior attempt. A new started
            // means a new attempt — those terminal flags reset.
          },
        };
      });
      return { ...state, [runId]: next };
    }
    case 'pipeline.image.vision.token': {
      // Wave 13b: server now sends only `delta` (drops `accumulated`).
      // Client accumulates: nextResponse = prev + delta. Eliminates the
      // O(n²) total allocation from echoing the full accumulated string
      // on every token (n tokens × n chars each = n² alloc).
      // `accumulated` is kept for backward-compat but delta wins.
      const ev = p as { stepId: string; delta: string; accumulated?: string; seq: number };
      if (typeof ev.stepId !== 'string' || typeof ev.delta !== 'string') return state;
      const run = state[runId];
      if (!run) return state;
      const next = withStep(run, ev.stepId, (prev) => {
        const nextResponse = (prev.vision?.response ?? '') + ev.delta;
        return {
          ...prev,
          nodeId: ev.stepId,
          vision: prev.vision
            ? {
                ...prev.vision,
                response: nextResponse,
                tokensSeen: Math.max(prev.vision.tokensSeen ?? 0, ev.seq ?? 0),
              }
            : {
                // Token arrived before started — synthesize a minimal slot
                // so we don't drop the chunks.
                imageId: '',
                visionModel: '',
                hasSchema: false,
                response: ev.delta,
                tokensSeen: ev.seq ?? 1,
              },
        };
      });
      return { ...state, [runId]: next };
    }
    case 'pipeline.image.vision.analyzed': {
      const ev = p as {
        stepId: string;
        imageId: string;
        visionModel: string;
        result: unknown;
        usage?: { inputTokens?: number; outputTokens?: number };
        costUsd?: number;
      };
      if (typeof ev.stepId !== 'string') return state;
      const run = state[runId];
      if (!run) return state;
      const next = withStep(run, ev.stepId, (prev) => ({
        ...prev,
        nodeId: ev.stepId,
        vision: {
          ...(prev.vision ?? {
            imageId: ev.imageId,
            visionModel: ev.visionModel,
            hasSchema: !!(ev.result && typeof ev.result === 'object' && 'extracted' in (ev.result as Record<string, unknown>)),
            response: '',
            tokensSeen: 0,
          }),
          analyzed: true,
          result: ev.result,
          tokensIn: ev.usage?.inputTokens,
          tokensOut: ev.usage?.outputTokens,
          ...(typeof ev.costUsd === 'number' ? { costUsd: ev.costUsd } : {}),
        },
      }));
      return { ...state, [runId]: next };
    }
    case 'pipeline.image.vision.failed': {
      const ev = p as { stepId: string; reason: string; error: string };
      if (typeof ev.stepId !== 'string') return state;
      const run = state[runId];
      if (!run) return state;
      const next = withStep(run, ev.stepId, (prev) => ({
        ...prev,
        nodeId: ev.stepId,
        vision: prev.vision
          ? { ...prev.vision, failure: { reason: ev.reason, error: ev.error } }
          : {
              imageId: '',
              visionModel: '',
              hasSchema: false,
              response: '',
              tokensSeen: 0,
              failure: { reason: ev.reason, error: ev.error },
            },
      }));
      return { ...state, [runId]: next };
    }
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function usePipelineRuns(): PipelineRunsValue {
  const ctx = useContext(PipelineRunsContext);
  if (!ctx) {
    throw new Error(
      'usePipelineRuns must be used within a PipelineRunsProvider',
    );
  }
  return ctx;
}

/**
 * Ergonomic shortcut: returns just the `retryFromStep` callback so per-node
 * components don't have to destructure the whole runs value. See §17.6.
 *
 * Graceful when no `PipelineRunsProvider` is in scope — returns a no-op so
 * standalone visual renders (storybook, isolated unit tests) don't throw just
 * for asking for the retry handler.
 */
export function useRetryFromStep(): (nodeId: string) => Promise<void> {
  const ctx = useContext(PipelineRunsContext);
  return ctx?.retryFromStep ?? (async () => {});
}

/**
 * Lookup the most recent run that contains a step matching `nodeId`, and
 * return that step. Used by per-node visuals (LLMNode etc.) to surface live
 * runtime state on the canvas without each node having to fold over all
 * runs itself.
 *
 * "Most recent" is defined as max(run.startedAt). Active runs are NOT
 * preferred over completed — the visual is the *latest observed* state of
 * this node, regardless of whether the run is still running. The streaming
 * indicators rely on freshness anyway: streamOpened is cleared on the
 * first token and never re-set, so a stale streamOpened from a completed
 * run would imply the run never received its first token (which is
 * accurate state to render).
 *
 * Returns null when no run has executed this node yet (the common case
 * for nodes that haven't run, or for the editor view when no run has been
 * triggered).
 */
export function useLatestStepForNode(nodeId: string): StepExecution | null {
  const ctx = useContext(PipelineRunsContext);
  return useMemo(
    () => (ctx ? latestStepForNode(ctx.runs, nodeId) : null),
    [ctx, nodeId],
  );
}

/**
 * Pure fold behind `useLatestStepForNode` — exported so the ui-components
 * host-injection seam (NodeRuntimeBridge) can reuse the exact same lookup
 * without going through the hook. See the hook's doc comment for the
 * "most recent" semantics.
 */
export function latestStepForNode(
  runs: Record<string, PipelineRun>,
  nodeId: string,
): StepExecution | null {
  let latest: StepExecution | null = null;
  let latestStartedAt = '';
  for (const run of Object.values(runs)) {
    const step = run.steps[nodeId];
    if (!step) continue;
    if (run.startedAt > latestStartedAt) {
      latest = step;
      latestStartedAt = run.startedAt;
    }
  }
  return latest;
}
