// frontend/src/components/doc-editor/useDocumentTask.ts
//
// ONE task model for a document's agent work, read by both places that show
// it: the task strip above the editor's composer and the workbench's "Current
// task" card (WS1's `DocumentWorkbench` takes the `DocumentTask` this returns).
// Two surfaces fed from one hook cannot disagree about whether the agent is
// working.
//
// ## Where it comes from — real sources only
//
//   - This tab's deck request (`useDeckAgent`), when the caller has one: it
//     knows what was asked ("Adding a slide") before the first event arrives,
//     and its HTTP answer is the outcome.
//   - Every deck revise on this document from ANY tab
//     (`useDeckReviseStatus` over `pipeline:run:deck-revise:<documentId>`):
//     the phase words the platform publishes, and nothing else — the events
//     carry ids and phases, never the instruction.
//   - An attached agent loop (`useAgentLoopRun(runId)`): its step, steps done
//     out of total as the only percentage anywhere, and Stop.
//
// ## Pause
//
// Not offered, because the platform cannot do it: `POST …/pause` answers 501
// and the loop view says why (`controls.pauseUnsupportedReason`). The task
// carries that sentence so the workbench can show Pause DISABLED with the
// server's reason. The strip, which has no room for a reason, shows no Pause.
//
// ## Degrading
//
// The live events ride the Redis relay only and can be lost across a gateway
// reconnect or replica switch. An activity with no terminal event goes stale
// (60 s, `useDeckReviseStatus`) and reads "No update for a minute" rather
// than running forever. No polling is added here beyond `useAgentLoopRun`'s
// own safety net while a loop is running.

import { useMemo } from 'react';
import type { AgentTaskStatus } from '@connorhoehn/ui-components/shared';
import {
  useAgentLoopRun,
  useDeckReviseStatus,
  type AgentLoopRunPhase,
  type DeckReviseActivity,
  type DeckReviseTargetRef,
  type UseAgentLoopRunResult,
  type UseDeckReviseStatusResult,
} from '@connorhoehn/realtime-modules/client';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import { deckRunHref, type UseDeckAgentResult, type DeckAgentScope } from './useDeckAgent';
import type { DocumentTaskReport } from './editorShellBinding';

export type DocumentTaskSource = 'deck-request' | 'deck-revise' | 'agent-loop';

/** What the strip and the workbench card both render. */
export interface DocumentTask {
  /** requestId or runId. */
  id: string;
  source: DocumentTaskSource;
  /** "Revising slide 2 · bullet 3". */
  title: string;
  status: AgentTaskStatus;
  /** What it is doing now, in the platform's words. */
  phase?: string;
  /** A REAL percentage (loop steps done / total). Absent for a deck revise, which reports none. */
  percent?: number;
  /** ms since epoch. */
  startedAt?: number;
  /** "Started 2m ago". */
  startedLabel?: string;
  /** Why it failed, in the server's words. */
  reason?: string;
  /** Slides it is (or was) working on. */
  slideIds: string[];
  /** Started from this tab. */
  mine: boolean;
  /** Present only when Stop will do something. */
  onStop?: () => void;
  stopping?: boolean;
  /** Present when a Pause control should be shown disabled — the server's reason it cannot. */
  pauseUnavailableReason?: string;
  /** The run — a deck-revise pipeline run or an agent loop. */
  runId?: string;
  /** Where "Open run" goes, when the app has a page for it. */
  runHref?: string;
}

export interface UseDocumentTaskOptions {
  documentId: string;
  idToken: string | null;
  /** An agent loop attached to this document, if any. */
  runId?: string | null;
  /** This tab's deck agent. Without it the hook subscribes to the revise events itself. */
  agent?: UseDeckAgentResult | null;
  /** Slide id → 1-based number, for titles. */
  slideNumberOf?: (slideId: string) => number | undefined;
  apiBaseUrl?: string;
  /** How long a finished deck revise stays the current task. Default 10 minutes. */
  settledForMs?: number;
  now?: () => number;
}

export interface UseDocumentTaskResult {
  /** The one task to show, or null when there is nothing to say. */
  task: DocumentTask | null;
  /** The attached loop when it is running — where a Terminal line goes. */
  instructableRunId?: string;
  loop: UseAgentLoopRunResult;
  deck: UseDeckReviseStatusResult;
}

export const DOCUMENT_TASK_SETTLED_MS = 10 * 60_000;

/** "bullet 3", "column 2", "speaker notes". */
export function targetLabel(target: DeckReviseTargetRef): string {
  if (target.field === 'bullets') return target.index !== undefined ? `bullet ${target.index + 1}` : 'bullets';
  if (target.field === 'columns') return target.index !== undefined ? `column ${target.index + 1}` : 'columns';
  if (target.field === 'notes') return 'speaker notes';
  return target.field;
}

/** "Revising slide 2 · bullet 3" / "Revising the deck". */
export function scopeTitle(
  scope: { kind: DeckAgentScope['kind']; slideId?: string; target?: DeckReviseTargetRef },
  slideNumberOf?: (slideId: string) => number | undefined,
): string {
  if (scope.kind === 'deck' || !scope.slideId) {
    return scope.target?.field === 'subtitle' ? 'Revising the deck subtitle' : 'Revising the deck';
  }
  const n = slideNumberOf?.(scope.slideId);
  const slide = n ? `slide ${n}` : 'a slide';
  return scope.target ? `Revising ${slide} · ${targetLabel(scope.target)}` : `Revising ${slide}`;
}

/** "Started just now" / "Started 4m ago" / "Started 2h ago". */
export function startedAgo(startedAt: number | undefined, now: number): string | undefined {
  if (startedAt === undefined || !Number.isFinite(startedAt)) return undefined;
  const s = Math.max(0, Math.round((now - startedAt) / 1000));
  if (s < 45) return 'Started just now';
  const m = Math.round(s / 60);
  if (m < 60) return `Started ${m}m ago`;
  return `Started ${Math.round(m / 60)}h ago`;
}

/** A deck revise activity's phase, as a task status. */
export function deckActivityStatus(activity: DeckReviseActivity): AgentTaskStatus {
  if (activity.stale) return 'stopped';
  switch (activity.phase) {
    case 'started': return 'queued';
    case 'completed': return 'done';
    case 'failed': return 'failed';
    default: return 'running';
  }
}

/** An agent loop's phase, as a task status. */
export function loopTaskStatus(phase: AgentLoopRunPhase): AgentTaskStatus {
  switch (phase) {
    case 'planning': return 'queued';
    case 'running': return 'running';
    case 'completed': return 'done';
    case 'failed': return 'failed';
    case 'cancelled':
    case 'budget': return 'stopped';
    default: return 'queued';
  }
}

/** One deck revise event stream entry → a task. */
export function taskOfDeckActivity(
  activity: DeckReviseActivity,
  now: number,
  slideNumberOf?: (slideId: string) => number | undefined,
): DocumentTask {
  return {
    id: activity.requestId,
    source: 'deck-revise',
    title: scopeTitle({ kind: activity.target && activity.slideId ? 'element' : activity.scope, ...(activity.slideId ? { slideId: activity.slideId } : {}), ...(activity.target ? { target: activity.target } : {}) }, slideNumberOf),
    status: deckActivityStatus(activity),
    phase: activity.stale ? 'No update for a minute' : activity.label,
    startedAt: activity.startedAt,
    ...(startedAgo(activity.startedAt, now) ? { startedLabel: startedAgo(activity.startedAt, now)! } : {}),
    ...(activity.reason ? { reason: activity.reason } : {}),
    slideIds: activity.changedSlideIds ?? (activity.slideId ? [activity.slideId] : []),
    mine: false,
    ...(activity.pipelineRunId ? { runId: activity.pipelineRunId, runHref: deckRunHref(activity.pipelineRunId) } : {}),
  };
}

/** This tab's deck request (pending, refused, or answered) → a task, or null when it has none. */
export function taskOfDeckAgent(
  agent: UseDeckAgentResult,
  now: number,
  slideNumberOf?: (slideId: string) => number | undefined,
): DocumentTask | null {
  const { pending } = agent;
  if (pending) {
    const title = pending.kind === 'create-slide' ? 'Adding a slide'
      : pending.kind === 'generate-deck' ? `Drafting a deck from ${pending.sourceTitle ?? 'a file'}`
        : scopeTitle(pending.scope, slideNumberOf);
    const slideIds = pending.scope.kind === 'deck' ? (pending.placeholderSlideId ? [pending.placeholderSlideId] : []) : [pending.scope.slideId];
    return {
      id: pending.requestId,
      source: 'deck-request',
      title,
      status: agent.live ? deckActivityStatus(agent.live) : 'queued',
      ...(agent.phaseLabel ? { phase: agent.phaseLabel } : {}),
      startedAt: pending.startedAt,
      ...(startedAgo(pending.startedAt, now) ? { startedLabel: startedAgo(pending.startedAt, now)! } : {}),
      slideIds,
      mine: true,
      // No Stop: a started run has no cancel route, and "stop waiting" is not
      // stopping. Open run is the control that is true.
      ...(pending.runId ? { runId: pending.runId, runHref: deckRunHref(pending.runId) } : {}),
    };
  }
  if (agent.error) {
    return {
      id: agent.error.requestId ?? 'deck-error',
      source: 'deck-request',
      title: 'The agent could not change the deck',
      status: 'failed',
      phase: 'Failed',
      reason: agent.error.message,
      slideIds: [],
      mine: true,
      ...(agent.error.runId ? { runId: agent.error.runId, runHref: deckRunHref(agent.error.runId) } : {}),
    };
  }
  if (agent.lastResult) {
    const r = agent.lastResult;
    return {
      id: r.requestId,
      source: 'deck-request',
      title: r.kind === 'create-slide' ? 'Added a slide'
        : r.kind === 'generate-deck' ? 'Drafted a deck'
          : scopeTitle(r.scope, slideNumberOf).replace(/^Revising/, 'Revised'),
      status: 'done',
      phase: r.revisionId ? (r.summary || 'Done') : 'Nothing to change',
      slideIds: r.changedSlideIds,
      mine: true,
      runId: r.runId,
      runHref: deckRunHref(r.runId),
    };
  }
  return null;
}

/** The attached loop → a task, or null without one. */
export function taskOfLoop(loop: UseAgentLoopRunResult, runId: string, now: number): DocumentTask | null {
  if (!loop.loop) return null;
  const started = loop.startedAt ? Date.parse(loop.startedAt) : undefined;
  const status = loopTaskStatus(loop.phase);
  const live = status === 'running' || status === 'queued';
  return {
    id: runId,
    source: 'agent-loop',
    title: loop.loop.label || 'Agent loop',
    status,
    ...(loop.currentStep ? { phase: loop.currentStep.title } : { phase: loop.phase === 'budget' ? 'Budget spent' : undefined }),
    ...(loop.percent !== undefined ? { percent: loop.percent } : {}),
    ...(started !== undefined && Number.isFinite(started) ? { startedAt: started } : {}),
    ...(startedAgo(started, now) ? { startedLabel: startedAgo(started, now)! } : {}),
    ...(loop.loop.error ? { reason: loop.loop.error } : {}),
    slideIds: [],
    mine: false,
    ...(loop.canStop ? { onStop: () => { void loop.stop(); } } : {}),
    stopping: loop.stopping,
    ...(live ? { pauseUnavailableReason: loop.pauseUnsupportedReason } : {}),
    runId,
  };
}

const isLive = (task: DocumentTask | null): task is DocumentTask => !!task && (task.status === 'running' || task.status === 'queued' || task.status === 'paused' || task.status === 'awaiting');

/**
 * Which task is THE task. Live beats settled; this tab's request beats
 * another tab's; a deck request beats a loop because it is what the person
 * just asked for in this editor.
 */
export function pickDocumentTask(input: {
  mine: DocumentTask | null;
  others: readonly DocumentTask[];
  loop: DocumentTask | null;
  latestSettled: DocumentTask | null;
}): DocumentTask | null {
  if (isLive(input.mine)) return input.mine;
  const otherLive = input.others.find((task) => isLive(task));
  if (otherLive) return otherLive;
  if (isLive(input.loop)) return input.loop;
  return input.mine ?? input.latestSettled ?? input.loop;
}

/**
 * The task as WS1's workbench store takes it (`binding.reportTask`).
 *
 * The workbench card has no Pause control, so the server's reason there is
 * none travels in `description` — the card then says why, rather than
 * drawing a Pause that answers 501. A failure's reason goes there too.
 */
export function documentTaskReportOf(task: DocumentTask | null, runHrefOf?: (runId: string) => string | undefined): DocumentTaskReport | null {
  if (!task) return null;
  const runHref = task.runHref ?? (task.runId ? runHrefOf?.(task.runId) : undefined);
  const description = [task.reason, task.pauseUnavailableReason].filter(Boolean).join(' ');
  return {
    title: task.title,
    status: task.status,
    ...(task.phase ? { phase: task.phase } : {}),
    ...(task.percent !== undefined ? { percent: task.percent } : {}),
    ...(task.startedAt !== undefined ? { startedAt: task.startedAt } : {}),
    ...(description ? { description } : {}),
    ...(task.onStop ? { onStop: task.onStop } : {}),
    ...(runHref ? { runHref } : {}),
  };
}

export function useDocumentTask(opts: UseDocumentTaskOptions): UseDocumentTaskResult {
  const { documentId, idToken, agent, slideNumberOf } = opts;
  const runId = opts.runId ?? null;
  const apiBaseUrl = opts.apiBaseUrl ?? PLATFORM_API_URL;
  const settledForMs = opts.settledForMs ?? DOCUMENT_TASK_SETTLED_MS;

  // One subscription per document: when the caller already holds the deck
  // agent (which subscribes), reuse its status instead of opening a second.
  const ownDeck = useDeckReviseStatus(agent ? null : documentId);
  const deck = agent?.status ?? ownDeck;
  const loop = useAgentLoopRun(runId, { apiBaseUrl, idToken });

  const now = (opts.now ?? Date.now)();
  const mineId = agent?.pending?.requestId ?? agent?.lastResult?.requestId;

  const task = useMemo(() => {
    const mine = agent ? taskOfDeckAgent(agent, now, slideNumberOf) : null;
    const others = deck.active
      .filter((activity) => activity.requestId !== mineId)
      .map((activity) => taskOfDeckActivity(activity, now, slideNumberOf));
    const settled = deck.recent.find((activity) => activity.requestId !== mineId && now - activity.updatedAt < settledForMs);
    const loopTask = runId ? taskOfLoop(loop, runId, now) : null;
    return pickDocumentTask({
      mine,
      others,
      loop: loopTask,
      latestSettled: settled ? taskOfDeckActivity(settled, now, slideNumberOf) : null,
    });
    // `now` is read per render on purpose; the inputs below are what change the answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent, deck, loop, runId, mineId, slideNumberOf, settledForMs]);

  const instructableRunId = runId && loop.phase === 'running' ? runId : undefined;
  return { task, ...(instructableRunId ? { instructableRunId } : {}), loop, deck };
}

export default useDocumentTask;
