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

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ComputeClient, Computer, ComputeStatus } from '@connorhoehn/ui-components/compute';
import { PLATFORM_API_URL } from '../utils/platformApi';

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

/** How often the lab re-reads the person's loops while it is open. */
export const FLEET_POLL_MS = 5_000;

export function useAgentLoopFleet({
  idToken, personId, day, timezone, enabled,
}: UseAgentLoopFleetOptions): AgentLoopFleet {
  const [loops, setLoops] = useState<AgentLoopSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const refresh = useCallback(() => setGeneration((n) => n + 1), []);

  useEffect(() => {
    if (!enabled || !idToken) { setLoops([]); return undefined; }
    let cancelled = false;
    let timer: number | undefined;
    setLoading(true);

    const tick = async (): Promise<void> => {
      try {
        const query = new URLSearchParams({ person: personId, day, timezone });
        const res = await fetch(`${PLATFORM_API_URL}/api/agent-loops?${query.toString()}`, {
          headers: { authorization: `Bearer ${idToken}` },
        });
        if (!res.ok) throw new Error(`the loops could not be read (${res.status})`);
        const body = await res.json() as AgentLoopListResponse;
        if (cancelled) return;
        setLoops(Array.isArray(body.loops) ? body.loops : []);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'The loops could not be read');
      } finally {
        if (!cancelled) setLoading(false);
      }
      if (!cancelled) timer = window.setTimeout(() => { void tick(); }, FLEET_POLL_MS);
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [enabled, idToken, personId, day, timezone, generation]);

  const computers = useMemo(() => loops.map(computerOfLoop), [loops]);
  return { loops, computers, loading, error, refresh };
}
