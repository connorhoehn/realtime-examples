// frontend/src/hooks/useAgentLoop.ts
//
// One agent loop, as `ChatLabShell` needs it.
//
// TWO SOURCES, ONE PICTURE. The loop answers two different questions from two
// different places and neither is sufficient alone:
//
//   * `GET /api/agent-loops/:runId` — the SUMMARY. Which steps the planner
//     produced, which one is running, how much context each has spent, what
//     the run status is. Polled, because a pipeline run's step statuses move
//     through the executor and there is no push for them here.
//   * `GET /api/agent-loops/:runId/tail` — the STREAM. What the agent is
//     actually saying and doing inside the box, replayed from the start and
//     then live.
//
// The summary drives the status line, the meter and the step rail; the stream
// drives the log. They are merged, never reconciled — a frame is never used to
// correct a number the summary reported, because the summary is the one that
// can see every step and the stream only ever sees one box.
//
// WHY `fetch` AND NOT `EventSource`. The tail is authorized like every other
// platform route: a bearer on the request. `EventSource` cannot set headers,
// and platform-api has no token-in-query fallback — so an EventSource tail
// arrives unauthenticated, resolves to a different principal, and 404s on a
// run the reader can plainly see. `fetch` with a streaming body reader carries
// the bearer and parses the same `data: {json}\n\n` framing. The parsing is
// exported and pure so it is tested without a network at all.
//
// HONESTY. Every state this can be in that is not the real thing says so, in
// the `notice` the shell renders above the log: a planner that produced one
// fallback step, a run with no workspace yet, a tail that will not open, mock
// frames from `MOCK_AGENTCORE`. None of that is swallowed and none of it is
// dressed up as success.

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { LabEvent, LabStatus, LabStep } from '@connorhoehn/ui-components/social';
import { useRunChannelSignal } from '../work-graph/runChannelSignal';

/** The summary, exactly as `src/routes/agentLoops.ts::viewOf` shapes it. */
export interface AgentLoopStepView {
  id: string;
  nodeId: string;
  title: string;
  kind: string;
  status: string;
  iterations: number;
  contextTokens: number;
  tokensIn: number;
  tokensOut: number;
  stopReason?: string;
  /** What the executor recorded when the step failed. Never a stack. */
  error?: string;
  /** The step never ran — an earlier one failed, or the plan skipped it. */
  skipped?: boolean;
}

export interface AgentLoopArtifact { id: string; name: string; sizeBytes?: number; updatedAt?: string }
export interface AgentLoopWorkItem { key: string; title: string; status: string; tags: string[] }

export interface AgentLoopView {
  runId: string;
  pipelineId: string;
  /** Adds `'planning'` to the run's own words: the plan has not landed yet. */
  status: string;
  /** The box, named. */
  label?: string;
  /** The initiative the box is charged to, when the run recorded one. */
  project?: string;
  startedAt?: string;
  elapsedMs?: number;
  costUsd?: number;
  /** `'devbox:task'` once a session exists, `'local:agent'` otherwise. */
  environment?: string;
  artifacts?: AgentLoopArtifact[];
  /** Why `artifacts` is empty, when the reason is not "there are none". */
  artifactsNotice?: string;
  workItem?: AgentLoopWorkItem;
  model: string;
  contextBudgetTokens: number;
  contextTokens: number;
  iterations: number;
  lab: { sessionId?: string; boxId?: string; runtime: string };
  steps: AgentLoopStepView[];
  plan: { source: string; steps: Array<{ id: string; title: string; kind: string }>; notice?: string };
}

/** A frame off the tail. Middleware re-frames stream-json into these. */
export interface TailFrame extends Record<string, unknown> {
  type?: string;
  ts?: string;
  mock?: boolean;
}

/**
 * The summary's safety-net re-read while the run is live. The run's own
 * `pipeline:run:<runId>` frames re-read it the moment a step moves (NFR #10);
 * this catches a frame lost across a reconnect. It was a blind 2 s poll.
 */
export const POLL_INTERVAL_MS = 5_000;
/** A burst of frames (step started + tool calls) collapses into one re-read. */
const NUDGE_DEBOUNCE_MS = 250;

/** Run statuses after which nothing else will happen, so polling stops. */
const TERMINAL_RUN_STATUS = new Set(['completed', 'complete', 'succeeded', 'success', 'failed', 'error', 'cancelled', 'canceled', 'stopped']);

export function isTerminalRunStatus(status: string): boolean {
  return TERMINAL_RUN_STATUS.has(status.toLowerCase());
}

/**
 * The run's status as one of the shell's eight words.
 *
 * `budget` outranks `done`: a loop that stopped because it spent its context
 * finished differently from one that met its acceptance, and the meter next to
 * the word is the only other place that difference shows.
 */
export function labStatusOf(view: AgentLoopView | null): LabStatus {
  if (!view) return 'planning';
  const run = view.status.toLowerCase();
  if (view.steps.some((s) => s.stopReason === 'budget')) return 'budget';
  // The POST answers in ~2s and the planner takes 20-60s after it, so this is
  // the state the lab OPENS in. Saying 'starting' there would claim work has
  // begun when nothing has been asked of a box yet.
  if (run === 'planning') return 'planning';
  if (run === 'failed' || run === 'error') return 'failed';
  if (run === 'cancelled' || run === 'canceled' || run === 'stopped') return 'stopped';
  if (TERMINAL_RUN_STATUS.has(run)) return 'done';
  if (view.steps.some((s) => s.status === 'running' || s.status === 'in_progress')) return 'running';
  if (run === 'pending' || run === 'queued' || run === 'created') return 'starting';
  // Running as a run, but no step is mid-task: between iterations, which is
  // exactly when the `›` prompt is allowed to be typed into.
  return view.lab.sessionId ? 'waiting' : 'starting';
}

const STEP_STATUS: Record<string, LabStep['status']> = {
  pending: 'pending',
  queued: 'pending',
  created: 'pending',
  running: 'running',
  in_progress: 'running',
  completed: 'done',
  complete: 'done',
  succeeded: 'done',
  success: 'done',
  done: 'done',
  failed: 'failed',
  error: 'failed',
  cancelled: 'skipped',
  canceled: 'skipped',
  skipped: 'skipped',
};

export function labStepsOf(view: AgentLoopView | null): LabStep[] {
  if (!view) return [];
  return view.steps.map((s) => ({
    id: s.id,
    title: s.title,
    kind: s.kind,
    status: STEP_STATUS[s.status.toLowerCase()] ?? 'pending',
    iterations: s.iterations,
    contextTokens: s.contextTokens,
  }));
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function pretty(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value.trim() || undefined;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * One tail frame → one log line, or nothing.
 *
 * Frames the lab has no use for (`heartbeat`, fleet bookkeeping) return null
 * rather than a line reading "status" with no words in it — a log that prints
 * something for every frame stops being readable long before it stops being
 * complete.
 */
export function labEventFromFrame(frame: TailFrame, id: string): LabEvent | null {
  const at = str(frame.ts) || new Date().toISOString();
  const mock = frame.mock === true ? { mock: true } : {};
  const base = { id, at, ...mock };
  switch (frame.type) {
    case 'task_started': {
      const prompt = str(frame.prompt);
      return {
        ...base,
        kind: 'command',
        text: prompt ? prompt.split('\n')[0]!.slice(0, 200) : 'Task started',
        ...(str(frame.model) ? { detail: `model: ${str(frame.model)}` } : {}),
      };
    }
    case 'assistant': {
      const text = str(frame.text) || str(frame.content);
      if (!text.trim()) return null;
      return { ...base, kind: 'text', text };
    }
    case 'tool_use': {
      const name = str(frame.name) || 'tool';
      const detail = pretty(frame.input);
      return { ...base, kind: 'tool', text: name, ...(detail ? { detail } : {}) };
    }
    case 'tool_result': {
      const detail = pretty(frame.output ?? frame.content ?? frame.result);
      return { ...base, kind: 'tool', text: 'tool result', ...(detail ? { detail } : {}) };
    }
    case 'result': {
      const text = str(frame.result) || str(frame.text) || 'Task finished';
      const detail = pretty(frame.usage);
      return { ...base, kind: 'result', text, ...(detail ? { detail } : {}) };
    }
    case 'devbox_error':
      return { ...base, kind: 'error', text: str(frame.error) || 'The cloud workspace reported an error' };
    case 'status': {
      const text = str(frame.message) || str(frame.status) || str(frame.state);
      if (!text.trim()) return null;
      return { ...base, kind: 'status', text };
    }
    default:
      return null;
  }
}

/**
 * Split a chunk of SSE text into whole frames, handing back whatever tail is
 * still incomplete. Called with the carry from the previous chunk, because a
 * `data:` line can and does arrive split across two network reads.
 */
export function parseSseChunk(carry: string, chunk: string): { frames: TailFrame[]; carry: string } {
  const buffer = carry + chunk;
  const blocks = buffer.split(/\n\n/);
  const rest = blocks.pop() ?? '';
  const frames: TailFrame[] = [];
  for (const block of blocks) {
    // Named events are the transport's own (`heartbeat`); the lab wants the
    // default-typed frames only.
    if (/^event:\s*(?!message\b)/m.test(block)) continue;
    const data = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('\n');
    if (!data) continue;
    try {
      const parsed = JSON.parse(data) as TailFrame;
      if (parsed && typeof parsed === 'object') frames.push(parsed);
    } catch {
      // A frame that is not JSON is the proxy talking, not the box. Dropped
      // rather than printed as a log line of garbage.
    }
  }
  return { frames, carry: rest };
}

interface LoopState {
  events: LabEvent[];
  /** Highest iteration count already announced, so the same one is not logged twice. */
  announcedIterations: number;
  seq: number;
}

export type LoopAction =
  | { kind: 'frames'; frames: TailFrame[] }
  | { kind: 'note'; event: Omit<LabEvent, 'id'> }
  | { kind: 'iterations'; iterations: number; at?: string }
  | { kind: 'reset' };

/** When a finished loop ended — its start plus its elapsed time — or nothing while it runs. */
export function settledAt(view: Pick<AgentLoopView, 'status' | 'startedAt' | 'elapsedMs'>): { at?: string } {
  if (!isTerminalRunStatus(view.status) || !view.startedAt || typeof view.elapsedMs !== 'number') return {};
  const start = Date.parse(view.startedAt);
  return Number.isFinite(start) ? { at: new Date(start + view.elapsedMs).toISOString() } : {};
}

const EMPTY_STATE: LoopState = { events: [], announcedIterations: 0, seq: 0 };

/** How many lines the log keeps. A loop on a big budget produces thousands. */
export const MAX_EVENTS = 600;

const trim = (events: LabEvent[]): LabEvent[] =>
  events.length > MAX_EVENTS ? events.slice(events.length - MAX_EVENTS) : events;

export function agentLoopReducer(state: LoopState, action: LoopAction): LoopState {
  switch (action.kind) {
    case 'reset':
      return EMPTY_STATE;
    case 'frames': {
      let seq = state.seq;
      const added: LabEvent[] = [];
      for (const frame of action.frames) {
        const event = labEventFromFrame(frame, `f${seq}`);
        seq += 1;
        if (event) added.push(event);
      }
      if (added.length === 0) return state.seq === seq ? state : { ...state, seq };
      return { ...state, seq, events: trim([...state.events, ...added]) };
    }
    case 'note': {
      const event: LabEvent = { ...action.event, id: `n${state.seq}` };
      return { ...state, seq: state.seq + 1, events: trim([...state.events, event]) };
    }
    case 'iterations': {
      if (action.iterations <= state.announcedIterations) return state;
      const event: LabEvent = {
        id: `i${state.seq}`,
        at: action.at ?? new Date().toISOString(),
        kind: 'iteration',
        text: `Iteration ${action.iterations}`,
      };
      return { ...state, seq: state.seq + 1, announcedIterations: action.iterations, events: trim([...state.events, event]) };
    }
    default:
      return state;
  }
}

export interface UseAgentLoopOptions {
  apiBaseUrl: string;
  idToken: string | null;
  /** Null closes the lab: polling stops and the tail is torn down. */
  runId: string | null;
}

export interface UseAgentLoopResult {
  loop: AgentLoopView | null;
  status: LabStatus;
  steps: LabStep[];
  events: LabEvent[];
  /** The honest states, joined: fallback plan, no workspace, mock runtime, dead tail. */
  notice?: string;
  /** Why the summary could not be read at all. The lab shows nothing else in that case. */
  error: string | null;
  loading: boolean;
  instruct: (text: string) => Promise<void>;
  stop: () => Promise<void>;
  requestShell: () => void;
  shellUrl?: string;
  /**
   * One workspace file, saved to disk through the platform's own authorized
   * route. The bytes are `private, no-store` and the route wants a bearer, so
   * there is no URL that could be put in an `href` — they are fetched here and
   * handed to the browser as an object URL that is revoked immediately after.
   */
  downloadFile: (fileId: string, name?: string) => void;
}

export async function readJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    let message = body;
    try {
      const parsed = JSON.parse(body) as { error?: string; message?: string };
      message = parsed.error ?? parsed.message ?? body;
    } catch { /* a non-JSON body is its own message */ }
    throw new Error(message || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export function useAgentLoop({ apiBaseUrl, idToken, runId }: UseAgentLoopOptions): UseAgentLoopResult {
  const [loop, setLoop] = useState<AgentLoopView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tailError, setTailError] = useState<string | null>(null);
  const [shellUrl, setShellUrl] = useState<string | undefined>(undefined);
  const [state, dispatch] = useReducer(agentLoopReducer, EMPTY_STATE);

  const tokenRef = useRef(idToken);
  tokenRef.current = idToken;
  const headers = useCallback(
    (extra?: Record<string, string>) => ({
      ...(tokenRef.current ? { authorization: `Bearer ${tokenRef.current}` } : {}),
      ...(extra ?? {}),
    }),
    [],
  );

  // Every run starts a fresh log; a previous loop's lines under a new run's
  // status line would be somebody else's work.
  useEffect(() => {
    dispatch({ kind: 'reset' });
    setLoop(null);
    setError(null);
    setTailError(null);
    setShellUrl(undefined);
  }, [runId]);

  // The summary: re-read on every frame of the run's channel, and every 5 s as
  // a safety net, until the run is terminal. Paused while the tab is hidden.
  const nudgeRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!runId || !idToken) return undefined;
    let cancelled = false;
    let timer: number | undefined;
    let nudgeTimer: number | undefined;
    let inflight = false;
    let again = false;
    let terminal = false;
    setLoading(true);

    const schedule = (): void => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      if (cancelled || terminal || document.visibilityState === 'hidden') return;
      timer = window.setTimeout(() => { void tick(); }, POLL_INTERVAL_MS);
    };
    const tick = async (): Promise<void> => {
      if (inflight) { again = true; return; }
      inflight = true;
      again = false;
      try {
        const view = await readJson<AgentLoopView>(
          await fetch(`${apiBaseUrl}/api/agent-loops/${encodeURIComponent(runId)}`, { headers: headers() }),
        );
        if (cancelled) return;
        setLoop(view);
        setError(null);
        // A settled loop's last iteration happened when it finished, not when
        // this tab read it: a morning loop opened at 18:28 read "18:28
        // Iteration 3". Only the running case is stamped with the read time.
        dispatch({ kind: 'iterations', iterations: view.iterations, ...settledAt(view) });
        if (isTerminalRunStatus(view.status)) terminal = true;
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'The loop could not be read');
      } finally {
        inflight = false;
        if (!cancelled) setLoading(false);
      }
      if (cancelled || terminal) return;
      if (again) { void tick(); return; }
      schedule();
    };
    nudgeRef.current = () => {
      if (cancelled || terminal || nudgeTimer !== undefined) return;
      nudgeTimer = window.setTimeout(() => {
        nudgeTimer = undefined;
        if (document.visibilityState !== 'hidden') void tick();
      }, NUDGE_DEBOUNCE_MS);
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') schedule();
      else void tick();
    };
    document.addEventListener('visibilitychange', onVisibility);

    void tick();
    return () => {
      cancelled = true;
      nudgeRef.current = () => {};
      document.removeEventListener('visibilitychange', onVisibility);
      if (timer !== undefined) window.clearTimeout(timer);
      if (nudgeTimer !== undefined) window.clearTimeout(nudgeTimer);
    };
  }, [apiBaseUrl, runId, idToken, headers]);
  const live = !!runId && !!idToken && !(loop && isTerminalRunStatus(loop.status));
  useRunChannelSignal(live && runId ? [runId] : [], () => nudgeRef.current());

  // The tail. Opened once a box exists, torn down when the run is terminal or
  // the lab is closed. A tail that will not open is REPORTED, not retried into
  // silence: the summary keeps the lab useful without it.
  const boxId = loop?.lab.boxId;
  const runIsTerminal = loop ? isTerminalRunStatus(loop.status) : false;
  useEffect(() => {
    if (!runId || !idToken || !boxId || runIsTerminal) return undefined;
    const controller = new AbortController();
    let cancelled = false;

    void (async () => {
      try {
        const res = await fetch(`${apiBaseUrl}/api/agent-loops/${encodeURIComponent(runId)}/tail`, {
          headers: headers({ accept: 'text/event-stream' }),
          signal: controller.signal,
        });
        if (!res.ok || !res.body) throw new Error(`the tail answered ${res.status}`);
        if (cancelled) return;
        setTailError(null);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let carry = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done || cancelled) break;
          const next = parseSseChunk(carry, decoder.decode(value, { stream: true }));
          carry = next.carry;
          if (next.frames.length > 0) dispatch({ kind: 'frames', frames: next.frames });
        }
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : 'the tail could not be opened';
        setTailError(message);
        dispatch({ kind: 'note', event: { at: new Date().toISOString(), kind: 'error', text: `Live output unavailable — ${message}. The steps and the budget below still update.` } });
      }
    })();

    return () => { cancelled = true; controller.abort(); };
  }, [apiBaseUrl, runId, idToken, boxId, runIsTerminal, headers]);

  const instruct = useCallback(async (text: string): Promise<void> => {
    if (!runId) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    dispatch({ kind: 'note', event: { at: new Date().toISOString(), kind: 'command', text: trimmed } });
    try {
      await readJson(
        await fetch(`${apiBaseUrl}/api/agent-loops/${encodeURIComponent(runId)}/instruct`, {
          method: 'POST',
          headers: headers({ 'content-type': 'application/json' }),
          body: JSON.stringify({ text: trimmed }),
        }),
      );
    } catch (err) {
      dispatch({ kind: 'note', event: { at: new Date().toISOString(), kind: 'error', text: err instanceof Error ? err.message : 'That could not be sent to the loop' } });
    }
  }, [apiBaseUrl, runId, headers]);

  const stop = useCallback(async (): Promise<void> => {
    if (!runId) return;
    try {
      await readJson(
        await fetch(`${apiBaseUrl}/api/agent-loops/${encodeURIComponent(runId)}/stop`, { method: 'POST', headers: headers() }),
      );
      dispatch({ kind: 'note', event: { at: new Date().toISOString(), kind: 'status', text: 'Stop requested.' } });
    } catch (err) {
      dispatch({ kind: 'note', event: { at: new Date().toISOString(), kind: 'error', text: err instanceof Error ? err.message : 'The loop could not be stopped' } });
    }
  }, [apiBaseUrl, runId, headers]);

  // On request only. A shell URL is a live credential into someone's box; it
  // is not minted because a tab happened to render.
  const requestShell = useCallback((): void => {
    if (!runId) return;
    void (async () => {
      try {
        const res = await readJson<{ url: string; expiresAt?: string }>(
          await fetch(`${apiBaseUrl}/api/agent-loops/${encodeURIComponent(runId)}/shell-url`, { method: 'POST', headers: headers() }),
        );
        setShellUrl(res.url);
      } catch (err) {
        dispatch({ kind: 'note', event: { at: new Date().toISOString(), kind: 'error', text: err instanceof Error ? err.message : 'A terminal could not be opened' } });
      }
    })();
  }, [apiBaseUrl, runId, headers]);

  const downloadFile = useCallback((fileId: string, name?: string): void => {
    if (!runId || !fileId) return;
    void (async () => {
      try {
        const res = await fetch(
          `${apiBaseUrl}/api/agent-loops/${encodeURIComponent(runId)}/files/${encodeURIComponent(fileId)}`,
          { headers: headers() },
        );
        if (!res.ok) throw new Error(`the file answered ${res.status}`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = name || fileId;
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
        // Revoked on the next tick: revoking synchronously races the click in
        // WebKit and the download arrives empty.
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
      } catch (err) {
        dispatch({ kind: 'note', event: { at: new Date().toISOString(), kind: 'error', text: err instanceof Error ? err.message : 'That file could not be downloaded' } });
      }
    })();
  }, [apiBaseUrl, runId, headers]);

  const sawMock = useMemo(() => state.events.some((e) => e.mock), [state.events]);
  const notice = useMemo(() => {
    const parts: string[] = [];
    const planning = loop?.plan.source === 'pending';
    if (loop?.plan.notice) parts.push(loop.plan.notice);
    else if (planning) parts.push('Planning the steps — the plan lands in under a minute');
    else if (loop?.plan.source === 'fallback') parts.push('Planner unavailable · single step');
    // Not while planning: there is no workspace yet BY DESIGN at that point,
    // and saying so reads as a fault rather than as the order of events.
    if (loop && !planning && !loop.lab.sessionId && !isTerminalRunStatus(loop.status)) parts.push('No cloud workspace yet');
    if (sawMock) parts.push('Mock runtime');
    // A `mock-shell://` URL is what MOCK_AGENTCORE mints. The terminal will sit
    // on "connecting" forever against it, and a pane that says only that reads
    // as a broken connection rather than as the absence of a real box.
    if (shellUrl && /^mock-shell:/i.test(shellUrl)) parts.push('Mock shell URL — the terminal will not connect');
    if (loop?.artifactsNotice) parts.push(loop.artifactsNotice);
    if (tailError) parts.push(`Live output unavailable (${tailError})`);
    return parts.length > 0 ? parts.join(' · ') : undefined;
  }, [loop, sawMock, tailError, shellUrl]);

  return {
    loop,
    status: labStatusOf(loop),
    steps: labStepsOf(loop),
    events: state.events,
    ...(notice ? { notice } : {}),
    error,
    loading,
    instruct,
    stop,
    requestShell,
    ...(shellUrl ? { shellUrl } : {}),
    downloadFile,
  };
}

export default useAgentLoop;
