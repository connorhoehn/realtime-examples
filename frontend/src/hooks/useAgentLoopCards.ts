// frontend/src/hooks/useAgentLoopCards.ts
//
// Where each agent loop in the transcript is, for its card.
//
// A loop's card in the thread shows the phase (Planning… → Running step 2 of
// 4 → Done), a clock, the steps and the budget, the way a call card shows the
// call. That needs the loop's SUMMARY (`GET /api/agent-loops/:runId`), never
// its tail — the log belongs to the lab pane, which reads it through
// `useAgentLoop`.
//
// Only the cards in view are watched: the newest few loop cards in the loaded
// transcript (`MAX_WATCHED`), not every historical run. A run is read once;
// it is re-read on its own `pipeline:run:<id>` frames and on a 5 s safety net
// only while it is live, and never again once it is terminal. A run that
// cannot be read reports nothing, and its card falls back to the plain run
// card rather than claim a phase.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentRunLoop } from '@connorhoehn/ui-components/social';
import { useRunChannelSignal } from '../work-graph/runChannelSignal';
import {
  POLL_INTERVAL_MS,
  isTerminalRunStatus,
  labStatusOf,
  labStepsOf,
  readJson,
  type AgentLoopView,
} from './useAgentLoop';

/** How many loop cards (newest first) are watched at once. */
export const MAX_WATCHED = 6;

/** A summary as the card reads it. `view` null = not read yet → the loop's opening state. */
export function agentRunLoopOf(view: AgentLoopView | null): AgentRunLoop {
  if (!view) return { phase: 'planning' };
  const failed = view.steps.find((step) => step.error);
  const phase = labStatusOf(view);
  return {
    phase,
    ...(view.startedAt ? { startedAt: view.startedAt } : {}),
    ...(typeof view.elapsedMs === 'number' ? { elapsedMs: view.elapsedMs } : {}),
    steps: labStepsOf(view),
    contextTokens: view.contextTokens,
    contextBudgetTokens: view.contextBudgetTokens,
    ...(phase === 'failed' && failed?.error ? { outcome: failed.error } : {}),
  };
}

export interface UseAgentLoopCardsOptions {
  apiBaseUrl: string;
  idToken: string | null;
  /** The loop runs the transcript carries, oldest first. The newest `MAX_WATCHED` are watched. */
  runIds: readonly string[];
}

/** Returns the card's loop for a watched run; undefined for any other run, or one that could not be read. */
export function useAgentLoopCards({ apiBaseUrl, idToken, runIds }: UseAgentLoopCardsOptions): (runId: string) => AgentRunLoop | undefined {
  const watched = useMemo(() => [...new Set(runIds)].slice(-MAX_WATCHED), [runIds]);
  const key = watched.join('\n');
  const [views, setViews] = useState<Record<string, AgentLoopView | null | 'error'>>({});
  const viewsRef = useRef(views);
  viewsRef.current = views;
  const tokenRef = useRef(idToken);
  tokenRef.current = idToken;

  const read = useCallback(async (runId: string) => {
    try {
      const view = await readJson<AgentLoopView>(await fetch(
        `${apiBaseUrl}/api/agent-loops/${encodeURIComponent(runId)}`,
        { headers: tokenRef.current ? { authorization: `Bearer ${tokenRef.current}` } : {} },
      ));
      setViews((prev) => ({ ...prev, [runId]: view }));
    } catch {
      // Keep a view already read (a blip on a live run); only a run never read is "error".
      setViews((prev) => (prev[runId] && prev[runId] !== 'error' ? prev : { ...prev, [runId]: 'error' }));
    }
  }, [apiBaseUrl]);

  const live = useCallback((runId: string) => {
    const view = viewsRef.current[runId];
    return view !== 'error' && !(view && isTerminalRunStatus(view.status));
  }, []);

  useEffect(() => {
    if (!key || !idToken) return undefined;
    const ids = key.split('\n');
    for (const id of ids) if (viewsRef.current[id] === undefined) void read(id);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      for (const id of ids) if (live(id)) void read(id);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [key, idToken, read, live]);

  const liveIds = useMemo(() => watched.filter((id) => {
    const view = views[id];
    return view !== 'error' && !(view && isTerminalRunStatus(view.status));
  }), [watched, views]);
  // A burst of frames (a step starting, its tool calls) is one re-read.
  const nudges = useRef(new Map<string, number>());
  useEffect(() => () => { for (const t of nudges.current.values()) window.clearTimeout(t); }, []);
  useRunChannelSignal(liveIds, (runId) => {
    if (nudges.current.has(runId)) return;
    nudges.current.set(runId, window.setTimeout(() => {
      nudges.current.delete(runId);
      void read(runId);
    }, 250));
  });

  return useCallback((runId: string) => {
    if (!watched.includes(runId)) return undefined;
    const view = views[runId];
    if (view === 'error') return undefined;
    return agentRunLoopOf(view ?? null);
  }, [watched, views]);
}

export default useAgentLoopCards;
