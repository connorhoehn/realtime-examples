// frontend/src/components/pipelines/context/PipelineRunsContext.tsx
//
// Per-pipeline active + recent runs. Subscribes to `EventStreamContext`
// via the wildcard channel and folds every event into a `runs` map. In
// Phase 1 the source is a `MockExecutor` created on `triggerRun`; Phase
// 4+ the same events arrive from the gateway WS bridge and the folding
// logic here is unchanged. See PIPELINES_PLAN.md §13.1 / §14.4.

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
  useEventStreamContext,
  type WildcardEvent,
} from './EventStreamContext';
import { ProxyLLMClient } from '../llm/ProxyLLMClient';
import { retryFromNode } from '../../../api/pipelineRetry';
import { loadPipeline } from '../persistence/pipelineStorage';
import { appendRun, listRuns } from '../persistence/runHistory';
import { listPipelineRuns } from '../../../api/pipelineRuns';
import { PipelineEditorContext } from './PipelineEditorContext';
import { getPipelineSource } from '../hooks/usePipelineSource';
import { useTriggerRun } from '../hooks/useTriggerRun';
import { usePipelineWsCommands } from './WebSocketEventAdapter';
import { useWebSocketContext } from '../../../contexts/WebSocketContext';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_RUNS_PER_PIPELINE = 20;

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
  resolveBreakpoint: (
    runId: string,
    stepId: string,
    action?: 'continue' | 'resume_all',
  ) => void;
  /**
   * Retry the most recent failed run from a specific step (per §18.4.4 / §17.6).
   * Finds the newest run that contained `nodeId` AND ended in `failed` AND had
   * `nodeId` itself fail; spawns a new run with the failed run's context plus
   * the `_resumeFromStep` marker that MockExecutor uses to seed traversal at
   * `nodeId` and emit `pipeline.step.skipped` for the upstream nodes. No-op +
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

const PipelineRunsContext = createContext<PipelineRunsValue | null>(null);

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
  const active = entries.filter((r) =>
    r.status === 'running' ||
    r.status === 'pending' ||
    r.status === 'awaiting_approval' ||
    r.status === 'paused_at_breakpoint',
  );
  const finished = entries
    .filter(
      (r) =>
        r.status !== 'running' &&
        r.status !== 'pending' &&
        r.status !== 'awaiting_approval' &&
        r.status !== 'paused_at_breakpoint',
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
  const eventStream = useEventStreamContext();

  // The editor provider mounts above us in the tree for /pipelines/:id —
  // but this provider is also usable standalone (e.g. observability views
  // that trigger ad-hoc runs). Read the editor context directly so a
  // missing provider is a null (not a throw).
  const editor = useContext(PipelineEditorContext);

  // Phase 4: WebSocket-sourced triggers when VITE_PIPELINE_SOURCE=websocket.
  const { triggerRun: triggerViaHttp } = useTriggerRun();
  const wsCommands = usePipelineWsCommands();
  const { onMessage } = useWebSocketContext();
  const pipelineSource = getPipelineSource();

  // Seed the in-memory runs map with historical runs for the pipeline in
  // scope so reload doesn't wipe the list view. The seed only runs once on
  // mount to avoid clobbering live state; new runs are folded via events.
  const [runs, setRuns] = useState<Record<string, PipelineRun>>({});
  const [loadingHistory, setLoadingHistory] = useState(false);

  const executorsRef = useRef<Map<string, any>>(new Map());
  // Track which runs have already been persisted so we don't re-write the
  // same terminal state every time the reducer returns a new reference.
  const persistedRef = useRef<Set<string>>(new Set());

  // Seed from API instead of localStorage. Falls back to localStorage on error.
  const historyFetchedRef = useRef<string | null>(null);
  useEffect(() => {
    const pipelineId = editor?.definition?.id;
    if (!pipelineId || historyFetchedRef.current === pipelineId) return;

    historyFetchedRef.current = pipelineId;
    setLoadingHistory(true);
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
      })
      .finally(() => setLoadingHistory(false));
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
      const isTerminal =
        run.status === 'completed' ||
        run.status === 'failed' ||
        run.status === 'cancelled';
      if (!isTerminal) continue;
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

  // Drop executor refs for runs that have terminated so we don't leak.
  useEffect(() => {
    for (const [runId, exec] of executorsRef.current) {
      const run = runs[runId];
      if (
        run &&
        (run.status === 'completed' ||
          run.status === 'failed' ||
          run.status === 'cancelled')
      ) {
        executorsRef.current.delete(runId);
        // MockExecutor has no dispose hook; dropping the reference is enough.
        void exec;
      }
    }
  }, [runs]);

  const triggerRun = useCallback(
    async (
      pipelineId: string,
      payload?: Record<string, unknown>,
    ): Promise<string> => {
      // Phase 4: when source is 'websocket', trigger via WS to the gateway's
      // PipelineModule which executes the run and emits events on pipeline:all.
      if (pipelineSource === 'websocket') {
        const definition =
          (editor?.definition && editor.definition.id === pipelineId
            ? editor.definition
            : null) ?? loadPipeline(pipelineId);
        const correlationId = wsCommands.triggerRun(pipelineId, {
          definition: definition ?? undefined,
          triggerPayload: payload,
        });
        // Wait for the gateway's pipeline:ack with the runId.
        const runId = await new Promise<string>((resolve, reject) => {
          const timeout = setTimeout(() => {
            unregister();
            reject(new Error('Trigger timed out waiting for gateway ack'));
          }, 10000);
          const unregister = onMessage((msg: Record<string, unknown>) => {
            if (
              msg.type === 'pipeline:ack' &&
              msg.action === 'trigger' &&
              msg.correlationId === correlationId
            ) {
              clearTimeout(timeout);
              unregister();
              resolve(msg.runId as string);
            } else if (
              msg.type === 'pipeline:error' &&
              msg.correlationId === correlationId
            ) {
              clearTimeout(timeout);
              unregister();
              reject(new Error((msg.error as string) ?? 'Trigger failed'));
            }
          });
        });
        return runId;
      }

      // Phase 1-3: in-browser MockExecutor path (dev-only fallback).
      // Lazy-import to avoid bundling in production where websocket is default.
      const { MockExecutor } = await import('../mock/MockExecutor');

      // Prefer the in-memory definition from the editor so unsaved edits
      // are reflected in the run; fall back to localStorage otherwise.
      const definition =
        (editor?.definition && editor.definition.id === pipelineId
          ? editor.definition
          : null) ?? loadPipeline(pipelineId);
      if (!definition) {
        throw new Error(`Pipeline ${pipelineId} not found`);
      }

      // Wire ProxyLLMClient when VITE_USE_REAL_LLM is set (backend proxy available).
      // Falls back to fixture mode when unset.
      const llmClient = import.meta.env.VITE_USE_REAL_LLM === 'true'
        ? new ProxyLLMClient()
        : undefined;

      const executor = new MockExecutor({
        definition,
        triggerPayload: payload,
        llmClient,
        onEvent: (type, evtPayload) => {
          eventStream.dispatch(type, evtPayload);
        },
      });
      executorsRef.current.set(executor.runId, executor);
      // Fire-and-forget; the event stream drives all state.
      void executor.run().catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[PipelineRuns] executor.run() threw', err);
      });
      return executor.runId;
    },
    [editor, eventStream, pipelineSource, triggerViaHttp, wsCommands, onMessage],
  );

  const cancelRun = useCallback(
    (runId: string): void => {
      const exec = executorsRef.current.get(runId);
      if (exec) {
        exec.cancel();
        return;
      }
      // Phase 4: when source is 'websocket' and no local executor exists,
      // send cancel command via WebSocket.
      if (pipelineSource === 'websocket') {
        wsCommands.cancelRun(runId);
        return;
      }
      // No local executor and not in websocket mode.
      // eslint-disable-next-line no-console
      console.debug('[PipelineRuns] cancelRun — no local executor', runId);
    },
    [pipelineSource, wsCommands],
  );

  const resolveApproval = useCallback(
    (
      runId: string,
      stepId: string,
      decision: 'approve' | 'reject',
      comment?: string,
    ): void => {
      const exec = executorsRef.current.get(runId);
      if (exec) {
        // MockExecutor doesn't accept comments in Phase 1; dispatch a
        // `recorded` event tail with the comment so the UI can render it.
        exec.resolveApproval(runId, stepId, 'local-user', decision);
        if (comment) {
          setRuns((prev) => {
            const run = prev[runId];
            if (!run) return prev;
            const step = ensureStep(run, stepId);
            const approvals: ApprovalRecord[] = [
              ...(step.approvals ?? []),
            ];
            const last = approvals[approvals.length - 1];
            if (last && !last.comment) {
              approvals[approvals.length - 1] = { ...last, comment };
            }
            return {
              ...prev,
              [runId]: withStep(run, stepId, { approvals }),
            };
          });
        }
        return;
      }
      // Phase 4: when source is 'websocket' and no local executor exists,
      // send resolveApproval command via WebSocket.
      if (pipelineSource === 'websocket') {
        wsCommands.resolveApproval(runId, stepId, decision, { comment });
        return;
      }
      // eslint-disable-next-line no-console
      console.debug(
        '[PipelineRuns] resolveApproval — no local executor',
        runId,
        stepId,
        decision,
        comment,
      );
    },
    [pipelineSource, wsCommands],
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

      // Phase 4+: when source is 'websocket', call the retry API endpoint
      if (pipelineSource === 'websocket') {
        try {
          await retryFromNode(lastFailed.pipelineId, lastFailed.id, nodeId);
          // New run will appear via WebSocket events
        } catch (err) {
          // eslint-disable-next-line no-console
          console.error('[PipelineRuns] retryFromNode API failed', err);
        }
        return;
      }

      // Phase 1-3: in-browser MockExecutor path
      const ctx = lastFailed.context ?? {};
      void triggerRun(lastFailed.pipelineId, {
        ...ctx,
        _resumeFromStep: nodeId,
      });
    },
    [triggerRun, pipelineSource],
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
    (runId: string, stepId: string, action: 'continue' | 'resume_all' = 'continue'): void => {
      // Phase 4: when source is 'websocket', POST to the resolve endpoint.
      if (pipelineSource === 'websocket') {
        const baseUrl = (import.meta.env as Record<string, string>).VITE_SOCIAL_API_URL ?? '';
        // Find the pipelineId from the run record if available.
        const run = runsRef.current[runId];
        const pipelineId = run?.pipelineId ?? 'unknown';
        void fetch(
          `${baseUrl}/api/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}/breakpoint/${encodeURIComponent(stepId)}/resolve`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action }),
          },
        ).catch((err) => {
          // eslint-disable-next-line no-console
          console.error('[PipelineRuns] resolveBreakpoint API failed', err);
        });
        return;
      }
      // Phase 1-3: local MockExecutor has no breakpoint support; no-op.
      // eslint-disable-next-line no-console
      console.debug('[PipelineRuns] resolveBreakpoint — no local executor support', runId, stepId);
    },
    [pipelineSource],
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
      return { ...prev, [run.id]: run };
    });
  }, []);

  const activeRunIds = useMemo(
    () =>
      Object.values(runs)
        .filter(
          (r) =>
            r.status === 'running' ||
            r.status === 'pending' ||
            r.status === 'awaiting_approval' ||
            r.status === 'paused_at_breakpoint',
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
      retryFromStep,
      ingestRun,
    }),
    [runs, activeRunIds, triggerRun, triggerDebugRun, cancelRun, resolveApproval, resolveBreakpoint, retryFromStep, ingestRun],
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

function reduceEvent(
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
      return {
        ...state,
        [ev.runId]: {
          ...run,
          status: 'completed',
          completedAt: ev.at,
          durationMs: ev.durationMs,
          currentStepIds: [],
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
      const run = state[ev.runId];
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
            new Set([...next.currentStepIds, ev.stepId]),
          ),
        },
      };
    }
    case 'pipeline.step.completed': {
      const ev = payload as PipelineEventMap['pipeline.step.completed'];
      const run = state[ev.runId];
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
          currentStepIds: next.currentStepIds.filter((id) => id !== ev.stepId),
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
          currentStepIds: next.currentStepIds.filter((id) => id !== ev.stepId),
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
          currentStepIds: next.currentStepIds.filter((id) => id !== ev.stepId),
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
          currentStepIds: next.currentStepIds.filter((id) => id !== ev.stepId),
        },
      };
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
  return useMemo(() => {
    if (!ctx) return null;
    let latest: StepExecution | null = null;
    let latestStartedAt = '';
    for (const run of Object.values(ctx.runs)) {
      const step = run.steps[nodeId];
      if (!step) continue;
      if (run.startedAt > latestStartedAt) {
        latest = step;
        latestStartedAt = run.startedAt;
      }
    }
    return latest;
  }, [ctx, nodeId]);
}
