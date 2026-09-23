// frontend/src/work-graph/agentLoopFleet.ts
//
// A person's agent loops, as a Computer Lab fleet.
//
// ## One computer per loop, and what its address is
//
// The lab's `Computer.sessionId` is described as "the real address" — the
// handle every call goes to. For THIS deployment that address is the run id:
// the browser never talks to a devbox directly (the box's router trusts a
// service signature, not a person), so every call goes to platform-api's
// `/api/agent-loops/:runId/…` routes, which mint and proxy on the viewer's
// behalf. So `sessionId` carries the run id and the client below addresses it.
//
// `label` is the box's own name where it has one — `labelOf` on the platform
// side returns the boxId first — which is what the rail shows.
//
// ## What this client will NOT do
//
// It answers `getShellUrl` and nothing else. Creating, renaming, stopping and
// running tasks on a box are operations this surface does not have routes for,
// and a client that silently no-oped them would put live buttons in front of an
// operator that do nothing. They reject with a sentence saying so, and the
// provider is mounted with `canManage` off so they are not offered at all.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComputeClient, Computer, ComputeStatus } from '@connorhoehn/ui-components/compute';
import { PLATFORM_API_URL } from '../utils/platformApi';
import { useRunChannelSignal } from './runChannelSignal';
import type { ViewerWorkNode } from './contracts';

/** One row of `GET /api/agent-loops`, exactly as `summaryOf` shapes it. */
export interface AgentLoopSummary {
  runId: string;
  pipelineId: string;
  status: string;
  label: string;
  /** The instruction the loop was started with. */
  title: string;
  model: string;
  startedAt?: string;
  completedAt?: string;
  elapsedMs?: number;
  costUsd?: number;
  environment: string;
  contextTokens: number;
  contextBudgetTokens: number;
  steps: number;
  chatChannel?: string;
}

export interface AgentLoopListResponse {
  person: string;
  day: string;
  timezone: string;
  from: string;
  to: string;
  loops: AgentLoopSummary[];
}

const IN_FLIGHT = new Set(['planning', 'pending', 'queued', 'created', 'running', 'starting']);
const FAILED = new Set(['failed', 'error']);
const HALTED = new Set(['stopped', 'cancelled', 'canceled', 'budget', 'rejected']);

/**
 * The loop's run status in the lab's five-word vocabulary.
 *
 * A finished loop is `idle`, not `stopped`: `stopped` says "the session is
 * down", which is a claim about the box, and the summary route says nothing
 * about the box after the run ends. `idle` claims only that nothing is
 * running, which is what is actually known.
 */
export function computeStatusOfLoop(status: string): ComputeStatus {
  const word = status.toLowerCase();
  if (IN_FLIGHT.has(word)) return 'running';
  if (FAILED.has(word)) return 'error';
  if (HALTED.has(word)) return 'stopped';
  return 'idle';
}

/** One loop as one box. Every field omitted where the summary reported none. */
export function computerOfLoop(loop: AgentLoopSummary): Computer {
  const fraction = loop.contextBudgetTokens > 0
    ? Math.min(1, loop.contextTokens / loop.contextBudgetTokens)
    : undefined;
  return {
    id: loop.runId,
    label: loop.label,
    // See the file header: for this deployment the session's address is the run.
    sessionId: loop.runId,
    createdAt: loop.startedAt ?? new Date(0).toISOString(),
    status: computeStatusOfLoop(loop.status),
    ...(loop.completedAt ?? loop.startedAt ? { lastActivityAt: loop.completedAt ?? loop.startedAt! } : {}),
    ...(loop.title ? { currentTask: loop.title } : {}),
    ...(loop.costUsd !== undefined ? { spendUsd: loop.costUsd } : {}),
    ...(loop.contextTokens ? { tokensUsed: loop.contextTokens } : {}),
    ...(fraction !== undefined ? { contextUsed: fraction } : {}),
    activeModel: loop.model,
  };
}

/**
 * The only client this surface needs: a shell URL, minted per run through the
 * platform's own authorized route.
 */
export function createAgentLoopComputeClient(idToken: string | null): ComputeClient {
  const refuse = (what: string) => Promise.reject(
    new Error(`${what} is not available here — a loop's box is managed by the run that started it.`),
  );
  const auth = (): Record<string, string> => (idToken ? { authorization: `Bearer ${idToken}` } : {});

  return {
    getStatus: () => Promise.resolve({
      deployed: true,
      runtimeArn: null,
      runtimeName: 'agent-loops',
      commandAllowlist: [],
      fullExecEnabled: false,
    }),
    // The fleet is supplied by the provider from the loop listing; this client
    // is never the source of it.
    listComputers: () => Promise.resolve([]),
    createComputer: () => refuse('Creating a box'),
    adoptComputer: () => refuse('Adopting a box'),
    renameComputer: () => refuse('Renaming a box'),
    removeComputer: () => refuse('Removing a box'),
    stopSession: () => refuse('Stopping a session'),
    runTask: () => refuse('Starting a task'),
    runCommand: () => refuse('Running a command'),
    getShellUrl: async (sessionId: string) => {
      const res = await fetch(
        `${PLATFORM_API_URL}/api/agent-loops/${encodeURIComponent(sessionId)}/shell-url`,
        { method: 'POST', headers: auth() },
      );
      if (!res.ok) throw new Error(`a terminal could not be opened (${res.status})`);
      return res.json() as Promise<{ url: string; expiresIn?: number }>;
    },
    // The tail is bearer-authorized and `EventSource` cannot carry a header,
    // so the headers are returned for the caller to see it must tail another
    // way — which is exactly what `useAgentLoop` does with `fetch`.
    tail: (boxId: string) => ({
      url: `${PLATFORM_API_URL}/api/agent-loops/${encodeURIComponent(boxId)}/tail`,
      withCredentials: false,
      headers: auth(),
    }),
  };
}

/** "auth-migration-3 · $0.09" — only the parts the summary actually reported. */
export function loopCardMeta(loop: AgentLoopSummary): string {
  return [
    loop.label,
    loop.costUsd !== undefined ? `$${loop.costUsd.toFixed(4)}` : undefined,
    `${loop.steps} ${loop.steps === 1 ? 'step' : 'steps'}`,
  ].filter((part): part is string => !!part).join(' · ');
}

/** "1 working · 4 loops today", for the header's quiet clause beside the switch. */
export function labViewNote(loops: readonly AgentLoopSummary[]): string {
  const working = loops.filter((loop) => computeStatusOfLoop(loop.status) === 'running').length;
  if (loops.length === 0) return 'No loops today';
  const total = `${loops.length} ${loops.length === 1 ? 'loop' : 'loops'} today`;
  return working > 0 ? `${working} working · ${total}` : total;
}

export interface UseAgentLoopFleetOptions {
  idToken: string | null;
  personId: string;
  day: string;
  timezone: string;
  /** Off unless the lab is actually on screen; this polls. */
  enabled: boolean;
}

export interface AgentLoopFleet {
  loops: AgentLoopSummary[];
  computers: Computer[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/**
 * The safety-net re-read. Loop state arrives as nudges on each running loop's
 * `pipeline:run:<id>` channel (`useRunChannelSignal`); this poll only catches
 * what no channel can announce — a loop started from another tab or window —
 * and a frame lost across a reconnect. NFR #10: an idle Active Now tab makes
 * at most one `/api/agent-loops` request per 30 s (it made 12 per 30 s from
 * three 5 s pollers).
 */
export const FLEET_POLL_MS = 30_000;
/** A burst of step frames collapses into one re-read. */
export const FLEET_NUDGE_DEBOUNCE_MS = 400;

interface FleetSnapshot { loops: AgentLoopSummary[]; loading: boolean; error: string | null }
interface FleetEntry {
  url: string;
  idToken: string;
  snapshot: FleetSnapshot;
  listeners: Set<() => void>;
  timer?: ReturnType<typeof setTimeout>;
  nudgeTimer?: ReturnType<typeof setTimeout>;
  inflight: boolean;
  /** A nudge landed while a read was in flight: read once more after it. */
  again: boolean;
  lastReadAt: number;
}

/**
 * ONE poller per (person, day, timezone, viewer), however many components ask.
 * The Activity panel's header clause, the chat composer's process list and the
 * lab's rail all read the same listing; before this each ran its own 5 s loop.
 */
const fleets = new Map<string, FleetEntry>();

function hidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function emit(entry: FleetEntry, patch: Partial<FleetSnapshot>): void {
  entry.snapshot = { ...entry.snapshot, ...patch };
  for (const listener of entry.listeners) listener();
}

function schedule(entry: FleetEntry, delay: number): void {
  if (entry.timer !== undefined) clearTimeout(entry.timer);
  entry.timer = undefined;
  // Nothing is scheduled while the tab is hidden; `visibilitychange` re-reads.
  if (entry.listeners.size === 0 || hidden()) return;
  entry.timer = setTimeout(() => { void read(entry); }, delay);
}

async function read(entry: FleetEntry): Promise<void> {
  if (entry.listeners.size === 0) return;
  if (entry.inflight) { entry.again = true; return; }
  entry.inflight = true;
  entry.again = false;
  if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
  try {
    const res = await fetch(entry.url, { headers: { authorization: `Bearer ${entry.idToken}` } });
    if (!res.ok) throw new Error(`the loops could not be read (${res.status})`);
    const body = await res.json() as AgentLoopListResponse;
    emit(entry, { loops: Array.isArray(body.loops) ? body.loops : [], error: null, loading: false });
  } catch (err) {
    emit(entry, { error: err instanceof Error ? err.message : 'The loops could not be read', loading: false });
  } finally {
    entry.inflight = false;
    entry.lastReadAt = Date.now();
  }
  if (entry.again) { void read(entry); return; }
  schedule(entry, FLEET_POLL_MS);
}

function nudge(entry: FleetEntry): void {
  if (entry.nudgeTimer !== undefined) return;
  entry.nudgeTimer = setTimeout(() => {
    entry.nudgeTimer = undefined;
    if (!hidden()) void read(entry);
  }, FLEET_NUDGE_DEBOUNCE_MS);
}

function onVisibility(): void {
  if (hidden()) {
    for (const entry of fleets.values()) {
      if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
    }
    return;
  }
  // Back on screen: re-read whatever is older than a debounce, then resume.
  for (const entry of fleets.values()) {
    if (Date.now() - entry.lastReadAt > FLEET_NUDGE_DEBOUNCE_MS) void read(entry);
    else schedule(entry, FLEET_POLL_MS);
  }
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);

/** Re-read every open fleet now — after this tab started a loop, say. */
export function refreshAgentLoopFleets(): void {
  for (const entry of fleets.values()) nudge(entry);
}

const EMPTY: FleetSnapshot = { loops: [], loading: false, error: null };

export function useAgentLoopFleet({
  idToken, personId, day, timezone, enabled,
}: UseAgentLoopFleetOptions): AgentLoopFleet {
  const query = new URLSearchParams({ person: personId, day, timezone }).toString();
  const key = enabled && idToken ? `${idToken}\n${query}` : null;
  const [snapshot, setSnapshot] = useState<FleetSnapshot>(() => (key ? fleets.get(key)?.snapshot : undefined) ?? EMPTY);

  useEffect(() => {
    if (!key || !idToken) { setSnapshot(EMPTY); return undefined; }
    let entry = fleets.get(key);
    const fresh = !entry;
    if (!entry) {
      entry = {
        url: `${PLATFORM_API_URL}/api/agent-loops?${query}`,
        idToken,
        snapshot: { loops: [], loading: true, error: null },
        listeners: new Set(),
        inflight: false,
        again: false,
        lastReadAt: 0,
      };
      fleets.set(key, entry);
    }
    const current = entry;
    const listener = () => setSnapshot(current.snapshot);
    current.listeners.add(listener);
    setSnapshot(current.snapshot);
    if (fresh) void read(current);
    return () => {
      current.listeners.delete(listener);
      if (current.listeners.size === 0) {
        if (current.timer !== undefined) clearTimeout(current.timer);
        if (current.nudgeTimer !== undefined) clearTimeout(current.nudgeTimer);
        fleets.delete(key);
      }
    };
  }, [key, idToken, query]);

  const refresh = useCallback(() => {
    const entry = key ? fleets.get(key) : undefined;
    if (entry) void read(entry);
  }, [key]);

  // Loop state rides the run's own channel: any frame about a loop still in
  // flight re-reads the listing (debounced), so the header clause and the chat
  // processes move with the run instead of with the 30 s safety poll.
  const running = useMemo(
    () => snapshot.loops.filter((loop) => IN_FLIGHT.has(loop.status)).map((loop) => loop.runId),
    [snapshot.loops],
  );
  useRunChannelSignal(key ? running : [], () => {
    const entry = key ? fleets.get(key) : undefined;
    if (entry) nudge(entry);
  });

  const computers = useMemo(() => snapshot.loops.map(computerOfLoop), [snapshot.loops]);
  return { loops: snapshot.loops, computers, loading: snapshot.loading, error: snapshot.error, refresh };
}

const PROCESS_NODE_KINDS: ReadonlySet<ViewerWorkNode['kind']> = new Set(['agent', 'run']);

/**
 * Process nodes (runs, agents) in `nodes` that are not in `seen`, adding them
 * to it. Pure apart from `seen`, so the "new run" rule is testable.
 */
export function newProcessNodeIds(seen: Set<string>, nodes: readonly Pick<ViewerWorkNode, 'id' | 'kind'>[]): string[] {
  const fresh: string[] = [];
  for (const node of nodes) {
    if (!PROCESS_NODE_KINDS.has(node.kind) || seen.has(node.id)) continue;
    seen.add(node.id);
    fresh.push(node.id);
  }
  return fresh;
}

/**
 * NFR #133: a loop started in ANOTHER tab or window reaches this one on the
 * person's work-graph push, which is already open on the page — platform run
 * persistence projects the run → the projection signal reaches every gateway
 * replica over Redis pub/sub → each replays the viewer streams it holds. A run
 * or agent node this graph has not shown before nudges the shared fleets once
 * (debounced), so the header clause and the chat's process list move with the
 * push, not the 30 s safety poll. No new server event, no extra poll: the
 * first ready graph only records what is there (the fleet read on mount).
 */
export function useNudgeFleetOnNewProcesses(
  nodes: readonly Pick<ViewerWorkNode, 'id' | 'kind'>[],
  ready: boolean,
): void {
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!ready) return;
    if (seen.current === null) {
      seen.current = new Set();
      newProcessNodeIds(seen.current, nodes);
      return;
    }
    if (newProcessNodeIds(seen.current, nodes).length > 0) refreshAgentLoopFleets();
  }, [nodes, ready]);
}
