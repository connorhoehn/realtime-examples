// frontend/src/hooks/useAgentRunStatus.ts
//
// Where each /doc command's pipeline run is, for the cards in the thread.
// Live from the gateway's `pipeline:event` frames (subscribed per run), and
// once from platform-api on mount so a reader who opens the conversation
// after the fact still sees "Updated" rather than a card stuck on "Received".
// A run that paused for approval says so, names the step a decision goes to,
// and a step that is retrying is narrated as one.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentRunStatus as UicAgentRunStatus } from '@connorhoehn/ui-components/social';
import { useWebSocketContextOptional } from '../contexts/WebSocketContext';
import type { GatewayMessage } from '../types/gateway';
import { PLATFORM_API_URL } from '../utils/platformApi';

/**
 * The card's status, with the two phases and the approval step that landed
 * in ui-components after 2.231.0. Structurally the library's type once the
 * repin lands; until then the call sites cast.
 * TODO(uic ≥ 2.232): replace with the library's `AgentRunStatus`.
 */
export interface AgentRunStatus extends Omit<UicAgentRunStatus, 'phase'> {
  phase: UicAgentRunStatus['phase'] | 'awaiting_approval' | 'rejected';
  approvalStepId?: string;
}

export type AgentRunDecision = 'approve' | 'reject';

const STEP_LABELS: Record<string, string> = {
  // document-agent-edit / document-transform — the narration people see while it runs
  read: 'Reading the document…',
  plan: 'Deciding what to change (Haiku)…',
  review: 'Checking the plan',
  approve: 'Waiting for approval',
  apply: 'Applying the edit as a collaborator…',
  // recording-finalize
  resolve: 'Finding the call',
  persist: 'Saving the recording',
  'await-compose': 'Waiting for the composed file',
  announce: 'Posting to the conversation',
  'start-transcription': 'Starting transcription',
  // call-transcription
  transcribe: 'Transcribing the audio',
  'merge-reactions': 'Merging reactions',
  store: 'Storing the transcript',
  summarize: 'Summarising the call (Haiku)…',
  'store-summary': 'Storing the summary',
  publish: 'Publishing the transcript',
  // conversation-summarize
  'read-history': 'Reading the conversation',
};

/** Steps whose ids collide across pipelines read differently per pipeline. */
const PIPELINE_STEP_LABELS: Record<string, Record<string, string>> = {
  'conversation-summarize': { plan: 'Writing the summary (Haiku)…', apply: 'Writing the page as a collaborator…', publish: 'Posting to the conversation' },
  'diagram-generate': { plan: 'Sketching the diagram (Haiku)…', apply: 'Drawing the board', publish: 'Posting to the conversation' },
};

export function stepLabelFor(stepId: string, pipelineId?: string): string {
  return (pipelineId ? PIPELINE_STEP_LABELS[pipelineId]?.[stepId] : undefined) ?? STEP_LABELS[stepId] ?? stepId;
}

/** "Retrying — attempt 2 of 3", or without the "of 3" when the budget is not known. */
export function retryLabel(attemptNumber: number, maxAttempts?: number): string {
  return `Retrying — attempt ${attemptNumber}${typeof maxAttempts === 'number' && maxAttempts > 0 ? ` of ${maxAttempts}` : ''}`;
}

export interface AgentRunRef { runId: string; pipelineId: string }

/** Ask platform-api to run the document-agent-edit pipeline for `documentId`. */
export async function requestAgentEdit(idToken: string, input: { documentId: string; instruction: string; chatChannel?: string; requestedByName?: string }): Promise<{ runId: string; pipelineId: string; documentId: string; agent: { userId: string; displayName: string } }> {
  const res = await fetch(`${PLATFORM_API_URL}/api/documents/${encodeURIComponent(input.documentId)}/agent-edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ instruction: input.instruction, chatChannel: input.chatChannel, requestedByName: input.requestedByName }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(body.error || body.message || `Could not start the edit (${res.status})`);
  }
  return (await res.json()) as { runId: string; pipelineId: string; documentId: string; agent: { userId: string; displayName: string } };
}

/** Approve or reject the step a run is waiting on. Resolves when platform-api has recorded it. */
export async function approveRun(idToken: string, input: { runId: string; stepId: string; decision: AgentRunDecision; comment?: string }): Promise<void> {
  const res = await fetch(`${PLATFORM_API_URL}/api/pipelines/${encodeURIComponent(input.runId)}/approvals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ stepId: input.stepId, decision: input.decision, ...(input.comment ? { comment: input.comment } : {}) }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(body.error || body.message || `Could not ${input.decision} the run (${res.status})`);
  }
}

/**
 * The one line a finished card shows. `outputs` is keyed by node id (the run's
 * final context carries them under `steps`; the snapshot path builds the same
 * map). Recording and transcription runs finish on their publish step; the
 * document runs on their apply step.
 */
function detailFor(outputs: Record<string, unknown> | undefined): string | undefined {
  const o = outputs ?? {};
  const step = (id: string) => (o[id] ?? {}) as Record<string, unknown>;
  const publish = step('publish');
  if (typeof publish.words === 'number') return publish.words > 0 ? `Transcript ready — ${publish.words} word${publish.words === 1 ? '' : 's'}${publish.appended ? ', added to the document' : ''}` : 'No speech was found';
  const announce = step('announce');
  if (typeof announce.posted === 'boolean') return 'Recording ready';
  const apply = step('apply');
  if (typeof apply.title === 'string') return `Renamed to “${apply.title}”`;
  if (typeof apply.applied === 'number') return apply.applied > 0 ? `${apply.applied} change${apply.applied === 1 ? '' : 's'} applied` : (typeof apply.reason === 'string' ? apply.reason : 'No changes were needed');
  return undefined;
}

function outputsOfContext(output: unknown): Record<string, unknown> | undefined {
  const o = (output ?? {}) as Record<string, unknown>;
  return (o.steps as Record<string, unknown> | undefined) ?? o;
}

/** Why the run paused, as the review step said it. */
function approvalReason(context: Record<string, unknown> | undefined, outputs: Record<string, unknown> | undefined): string | undefined {
  const review = ((outputs?.review ?? {}) as Record<string, unknown>);
  if (typeof review.reason === 'string' && review.reason) return review.reason;
  return typeof context?.reason === 'string' && context.reason ? context.reason : undefined;
}

/** "Rejected by Grace" when the decision names someone; a timeout or a nameless record is just "Rejected". */
function rejectedDetail(rejection: unknown): string {
  const r = (rejection ?? {}) as { userId?: unknown; displayName?: unknown; comment?: unknown };
  const who = typeof r.displayName === 'string' && r.displayName ? r.displayName : (typeof r.userId === 'string' && r.userId && r.userId !== 'system:timeout' ? r.userId : undefined);
  const base = who ? `Rejected by ${who}` : (r.userId === 'system:timeout' ? 'Rejected — nobody approved in time' : 'Rejected');
  return typeof r.comment === 'string' && r.comment ? `${base} — ${r.comment}` : base;
}

const TERMINAL = new Set<AgentRunStatus['phase']>(['completed', 'failed', 'rejected']);

type Step = { stepId?: string; nodeId?: string; status?: string; output?: unknown; attempts?: Array<{ attemptNumber?: number; error?: string }> };
type Snapshot = {
  status?: string;
  currentStepIds?: string[];
  steps?: Step[] | Record<string, Step>;
  error?: { message?: string } | string;
  context?: Record<string, unknown>;
  rejection?: unknown;
  pipelineDefinitionSnapshot?: { nodes?: Array<{ id: string; data?: { retryPolicy?: { maxAttempts?: number } } }> };
};

/** The card's status from a run snapshot; `undefined` when the snapshot says nothing new (pending). */
export function statusFromSnapshot(snap: Snapshot, prev?: AgentRunStatus, pipelineId?: string): AgentRunStatus | undefined {
  const status = String(snap.status ?? '');
  // The snapshot keys steps by node id; older shapes carried an array.
  const stepList: Step[] = Array.isArray(snap.steps) ? snap.steps : Object.entries(snap.steps ?? {}).map(([id, st]) => ({ stepId: id, ...st }));
  const outputs = Object.fromEntries(stepList.map((s) => [s.stepId ?? s.nodeId ?? '', s.output]));
  if (status === 'completed') return { phase: 'completed', detail: detailFor(outputs) ?? 'Done' };
  if (status === 'rejected') return { phase: 'rejected', detail: rejectedDetail(snap.rejection) };
  if (status === 'failed' || status === 'cancelled') return { phase: 'failed', detail: typeof snap.error === 'string' ? snap.error : snap.error?.message ?? 'The run failed' };
  if (status === 'awaiting_approval') {
    const step = stepList.find((s) => s.status === 'awaiting') ?? stepList.find((s) => (s.stepId ?? s.nodeId) === 'approve');
    return { phase: 'awaiting_approval', approvalStepId: step?.stepId ?? step?.nodeId ?? 'approve', detail: approvalReason(snap.context, outputs) };
  }
  if (status === 'running') {
    // The run store knows which step is in flight — narrate it, and a retry as a retry.
    const currentId = snap.currentStepIds?.[0] ?? stepList.find((s) => s.status === 'running')?.stepId;
    const current = currentId ? stepList.find((s) => (s.stepId ?? s.nodeId) === currentId) : undefined;
    const attempts = current?.attempts ?? [];
    const latest = attempts.length > 0 ? attempts[attempts.length - 1]?.attemptNumber ?? attempts.length : 0;
    if (currentId && latest > 1) {
      const max = snap.pipelineDefinitionSnapshot?.nodes?.find((n) => n.id === currentId)?.data?.retryPolicy?.maxAttempts;
      return { phase: 'running', stepLabel: `${stepLabelFor(currentId, pipelineId)} · ${retryLabel(latest, max)}` };
    }
    return { phase: 'running', stepLabel: currentId ? stepLabelFor(currentId, pipelineId) : prev?.stepLabel };
  }
  return undefined;
}

/** The card's status after one live frame; `undefined` when the frame is not about the card. */
export function statusFromEvent(eventType: string | undefined, p: Record<string, unknown>, prev: AgentRunStatus | undefined, pipelineId?: string): AgentRunStatus | undefined {
  const stepId = typeof p.stepId === 'string' ? p.stepId : '';
  switch (eventType) {
    case 'pipeline.run.started': return { phase: 'running' };
    case 'pipeline.step.started': return { phase: 'running', stepLabel: stepLabelFor(stepId, pipelineId) };
    case 'pipeline.step.attempt.started': {
      const n = typeof p.attemptNumber === 'number' ? p.attemptNumber : 1;
      if (n <= 1) return undefined;
      return { phase: 'running', stepLabel: `${stepLabelFor(stepId, pipelineId)} · ${retryLabel(n, typeof p.maxAttempts === 'number' ? p.maxAttempts : undefined)}` };
    }
    case 'pipeline.approval.requested':
      return { phase: 'awaiting_approval', approvalStepId: stepId || 'approve', detail: prev?.detail };
    case 'pipeline.step.completed': {
      if (stepId === 'review') {
        const out = (p.output ?? {}) as Record<string, unknown>;
        // The review's reason is what the approval card will say; keep it around for the request frame.
        return out.needsApproval === true ? { phase: 'running', stepLabel: stepLabelFor('approve', pipelineId), detail: typeof out.reason === 'string' ? out.reason : undefined } : undefined;
      }
      if (stepId === 'apply' || stepId === 'publish' || stepId === 'announce') return { phase: 'running', stepLabel: 'Finishing', detail: detailFor({ [stepId]: p.output }) };
      return undefined;
    }
    case 'pipeline.run.completed':
      if (p.status === 'rejected') return { phase: 'rejected', detail: rejectedDetail(p.rejection) };
      return { phase: 'completed', detail: (prev?.phase === 'running' ? prev.detail : undefined) ?? detailFor(outputsOfContext(p.output)) ?? 'Done' };
    case 'pipeline.run.failed':
    case 'pipeline.step.failed': return { phase: 'failed', detail: typeof p.error === 'string' ? p.error : 'The run failed' };
    default: return undefined;
  }
}

export function useAgentRunStatus(runs: readonly AgentRunRef[], idToken: string | null): (runId: string) => AgentRunStatus | undefined {
  const socket = useWebSocketContextOptional();
  const sendMessage = socket?.sendMessage;
  const onMessage = socket?.onMessage;
  const [statuses, setStatuses] = useState<Record<string, AgentRunStatus>>({});
  const fetched = useRef(new Set<string>());
  const [tick, setTick] = useState(0);
  const key = runs.map((r) => r.runId).sort().join(',');

  // Live: one subscription per run in view.
  useEffect(() => {
    if (runs.length === 0 || !sendMessage || !onMessage) return;
    // Per-run channels can miss the first events (the subscription lands after
    // the run has started), so the firehose is subscribed as well and filtered
    // by runId below.
    sendMessage({ service: 'pipeline', action: 'subscribe', channel: 'pipeline:all' });
    for (const r of runs) sendMessage({ service: 'pipeline', action: 'subscribe', channel: `pipeline:run:${r.runId}` });
    const unregister = onMessage((msg: GatewayMessage) => {
      if (msg.type !== 'pipeline:event') return;
      const m = msg as GatewayMessage & { eventType?: string; payload?: Record<string, unknown> };
      const p = m.payload ?? {};
      const runId = typeof p.runId === 'string' ? p.runId : null;
      const run = runId ? runs.find((r) => r.runId === runId) : undefined;
      if (!runId || !run) return;
      setStatuses((prev) => {
        const next = statusFromEvent(m.eventType, p, prev[runId], run.pipelineId);
        return next ? { ...prev, [runId]: next } : prev;
      });
    });
    return () => {
      unregister();
      for (const r of runs) sendMessage({ service: 'pipeline', action: 'unsubscribe', channel: `pipeline:run:${r.runId}` });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, sendMessage, onMessage]);

  // Once: the durable answer, for anyone arriving late.
  useEffect(() => {
    if (!idToken) return;
    for (const r of runs) {
      if (fetched.current.has(r.runId)) continue;
      fetched.current.add(r.runId);
      void (async () => {
        try {
          const res = await fetch(`${PLATFORM_API_URL}/api/pipelines/${encodeURIComponent(r.pipelineId)}/runs/${encodeURIComponent(r.runId)}`, { headers: { Authorization: `Bearer ${idToken}` } });
          if (!res.ok) return;
          const snap = (await res.json()) as Snapshot;
          setStatuses((prev) => {
            if (TERMINAL.has(prev[r.runId]?.phase as AgentRunStatus['phase'])) return prev;
            const next = statusFromSnapshot(snap, prev[r.runId], r.pipelineId);
            return next ? { ...prev, [r.runId]: next } : prev;
          });
        } catch { /* the live frames still tell the story */ }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, idToken, tick]);

  // Belt and braces: while a run is not terminal, re-read the snapshot every
  // few seconds. Frames can be missed (the subscription lands after the run
  // has started, a reconnect drops one), and the run store is the truth.
  useEffect(() => {
    if (!idToken) return;
    const pending = runs.filter((r) => !TERMINAL.has(statuses[r.runId]?.phase as AgentRunStatus['phase']));
    if (pending.length === 0) return;
    const timer = setInterval(() => {
      for (const r of pending) fetched.current.delete(r.runId);
      setTick((t) => t + 1);
    }, 1500);
    return () => clearInterval(timer);
  }, [runs, statuses, idToken]);

  return useCallback((runId: string) => statuses[runId], [statuses]);
}

export default useAgentRunStatus;
