// frontend/src/hooks/useAgentRunStatus.ts
//
// Where each agent command's pipeline run is, for the cards in the thread.
//
// A thin adapter over realtime-modules' `usePipelineRunStatus`: the app owns
// its own gateway socket (WebSocketContext), so it hands the hook that socket
// as the transport and platform-api's origin as the snapshot source. The step
// narration, the frame/snapshot merge and the polling all live in the library
// now — the app adds nothing to them.
//
// What stays here is the one translation the library cannot make: rm reports a
// run's `result` as `unknown`, and the card wants a typed `AgentRunResult`.
// The suggestion review (a run that SUGGESTED its edit and waits on a person)
// rides through untouched: `suggestion` / `review` are the library's shapes.

import { useCallback, useMemo } from 'react';
import {
  usePipelineRunStatus,
  requestPipelineRun,
  approvePipelineRun,
  type PipelineReviewDecision,
  type PipelineRunDecision,
  type PipelineRunRef,
  type PipelineRunReview,
  type PipelineRunStatus,
  type PipelineRunSuggestion,
  type PipelineRunTransport,
  type ReviewPipelineRunInput,
  type ReviewPipelineRunResponse,
} from '@connorhoehn/realtime-modules/client/pipelines';
import { agentRunResultFromMetadata, type AgentRunStatus as UicAgentRunStatus } from '@connorhoehn/ui-components/social';
import { useWebSocketContextOptional } from '../contexts/WebSocketContext';
import { PLATFORM_API_URL } from '../utils/platformApi';

/**
 * The card's status: ui-components' shape plus the suggestion review the
 * library reports (a completed run whose edit is pending as suggestions, and
 * the decision on it once made). Structurally the library's `AgentRunStatus`,
 * so ChatPanel takes it as-is.
 */
/**
 * Step narration for pipelines the library's default table does not know yet.
 * Keyed by pipeline id, then step id — merged over realtime-modules' defaults.
 */
export const APP_PIPELINE_STEP_LABELS: Record<string, Record<string, string>> = {
  'live-captions': {
    arm: 'Turning captions on…',
    stream: 'Captioning the call…',
    disarm: 'Turning captions off…',
    publish: 'Posting to the conversation…',
  },
  'people-search': {
    search: 'Searching people…',
    publish: 'Posting to the conversation…',
  },
  'conversation-summarize': {
    'read-history': 'Reading the conversation…',
    plan: 'Writing the summary (Haiku)…',
    apply: 'Writing the page as a collaborator…',
    publish: 'Posting to the conversation…',
  },
  'diagram-generate': {
    plan: 'Sketching the diagram (Haiku)…',
    apply: 'Drawing the board…',
    publish: 'Posting to the conversation…',
  },
};

export type AgentRunStatus = UicAgentRunStatus & {
  suggestion?: PipelineRunSuggestion;
  review?: PipelineRunReview;
};
export type AgentRunDecision = PipelineRunDecision;
export type AgentRunReviewDecision = PipelineReviewDecision;
export type AgentRunSuggestion = PipelineRunSuggestion;
export type AgentRunRef = PipelineRunRef;

/**
 * What a failed run says when the pipeline reported no reason of its own.
 *
 * A failed card with a blank second line reads as though nothing happened; the
 * badge alone ("Failed") does not tell the reader where to look. This names
 * the state and points at the one place the actual reason lives — the run —
 * and it is a fallback ONLY: a real `detail` or `details.error` always wins,
 * because a specific failure beats a generic sentence every time.
 */
export const GENERATED_DOCUMENT_PIPELINES = new Set(['document-agent-edit', 'document-agent-review']);

export function failedRunDetail(pipelineId: string | undefined): string {
  return GENERATED_DOCUMENT_PIPELINES.has(pipelineId ?? '')
    ? 'Generation failed · inspect run'
    : 'Run failed · inspect run';
}

/** The card's shape from the library's: same phases, the result typed, the review kept. */
export function toAgentRunStatus(
  status: PipelineRunStatus | undefined,
  pipelineId?: string,
): AgentRunStatus | undefined {
  if (!status) return undefined;
  const { result, ...rest } = status;
  const typed = agentRunResultFromMetadata(result);
  const card = typed ? { ...rest, result: typed } : rest;
  return card.phase === 'failed' && !card.detail && !card.details?.error
    ? { ...card, detail: failedRunDetail(pipelineId) }
    : card;
}

/** Ask platform-api to run the document-agent-edit pipeline for `documentId`. */
export function requestAgentEdit(
  idToken: string,
  input: {
    documentId: string;
    instruction: string;
    chatChannel?: string;
    requestedByName?: string;
    /** WS-J lane B: the margin comment this run answers — it gets the run's reply (and resolve). */
    commentId?: string;
    /** Resolve that comment when the edit lands. Default true server-side. */
    resolveOnApply?: boolean;
  },
): Promise<{ runId: string; pipelineId: string; documentId: string; agent: { userId: string; displayName: string } }> {
  return requestPipelineRun(PLATFORM_API_URL, idToken, `/api/documents/${encodeURIComponent(input.documentId)}/agent-edit`, {
    instruction: input.instruction,
    chatChannel: input.chatChannel,
    requestedByName: input.requestedByName,
    ...(input.commentId ? { commentId: input.commentId, resolveOnApply: input.resolveOnApply !== false } : {}),
  });
}

/** Approve or reject the step a run is waiting on. Resolves when platform-api has recorded it. */
export function approveRun(idToken: string, input: { runId: string; stepId: string; decision: AgentRunDecision; comment?: string }): Promise<void> {
  return approvePipelineRun(PLATFORM_API_URL, idToken, input);
}

/**
 * Accept or reject the suggestions a completed run left in a document. With
 * `applyServerSide` platform-api applies the decision to the document itself
 * (as a second run) rather than this client doing it through the CRDT.
 * Rejects with the server's reason; a 409 means someone already reviewed it.
 */
export async function reviewRun(idToken: string, input: ReviewPipelineRunInput): Promise<ReviewPipelineRunResponse> {
  // NFR #214: the same request as realtime-modules' `reviewPipelineRun`, sent
  // with `keepalive` so a verdict clicked just before the tab closes still
  // reaches the server (the browser finishes the request after unload).
  const { pipelineId, runId, ...body } = input;
  const res = await fetch(
    `${PLATFORM_API_URL}/api/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}/review`,
    {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify(Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined))),
    },
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw Object.assign(new Error(err.error || err.message || `Could not ${input.decision} the suggestions (${res.status})`), { status: res.status });
  }
  return (await res.json()) as ReviewPipelineRunResponse;
}

/**
 * Start a failed run again from the step that failed. platform-api's retry is
 * "retry from node": it starts a NEW run of the same pipeline with the same
 * trigger payload, skipping the steps before `nodeId`. Resolves with the new
 * run's id; rejects with the server's reason (a refused run cannot be retried).
 */
export async function retryRunFromStep(idToken: string, input: { pipelineId: string; runId: string; nodeId: string }): Promise<{ newRunId: string }> {
  const res = await fetch(
    `${PLATFORM_API_URL}/api/pipelines/${encodeURIComponent(input.pipelineId)}/runs/${encodeURIComponent(input.runId)}/retry/${encodeURIComponent(input.nodeId)}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` }, body: '{}' },
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw Object.assign(new Error(err.error || err.message || `Could not retry the run (${res.status})`), { status: res.status });
  }
  return (await res.json()) as { newRunId: string };
}

/**
 * The card's Retry. A retried run is a new run, but the card in the thread is
 * the ORIGINAL message and carries the original run id — so the page tracks
 * the new run under the old id: `aliases` maps a card's run id to the run it
 * now follows, the page adds the aliased refs to the list it subscribes to,
 * and reads the card's status through the alias. Nothing is posted to the
 * conversation; the same card moves from "Failed" back to "Processing".
 *
 * The step to retry from is the one the card's status says failed (the step
 * list realtime-modules builds); with no failed step known, the run is
 * started again from its first step.
 */
export function useAgentRunRetry(
  runs: readonly AgentRunRef[],
  idToken: string | null,
  statusFor: (runId: string) => AgentRunStatus | undefined,
  aliases: Record<string, string>,
  setAliases: (update: (prev: Record<string, string>) => Record<string, string>) => void,
  notify: (message: string, type: 'error' | 'info') => void,
): (runId: string) => void {
  return useCallback((runId: string) => {
    if (!idToken) { notify('Not signed in.', 'error'); return; }
    const run = runs.find((r) => r.runId === runId);
    if (!run) { notify('Could not find the run to retry.', 'error'); return; }
    const steps = statusFor(runId)?.details?.steps ?? [];
    const nodeId = steps.find((s) => s.status === 'failed')?.id ?? steps[0]?.id;
    if (!nodeId) { notify('Could not tell which step to retry — open the run.', 'error'); return; }
    notify('Retrying…', 'info');
    void retryRunFromStep(idToken, { pipelineId: run.pipelineId, runId: aliases[runId] ?? runId, nodeId })
      .then(({ newRunId }) => setAliases((prev) => ({ ...prev, [runId]: newRunId })))
      .catch((err: unknown) => notify(err instanceof Error ? err.message : 'Could not retry the run', 'error'));
  }, [aliases, idToken, notify, runs, setAliases, statusFor]);
}

export function useAgentRunStatus(runs: readonly AgentRunRef[], idToken: string | null): (runId: string) => AgentRunStatus | undefined {
  const socket = useWebSocketContextOptional();
  // `null`, not `undefined`, when the app has no socket: undefined would make
  // the library reach for rm's own GatewaySocketProvider, which this app does
  // not mount, and the frames would be silently dropped either way.
  const transport: PipelineRunTransport | null = socket
    ? { send: socket.sendMessage as PipelineRunTransport['send'], onMessage: socket.onMessage as PipelineRunTransport['onMessage'] }
    : null;
  const statusFor = usePipelineRunStatus(runs, { apiBaseUrl: PLATFORM_API_URL, idToken, transport, pipelineStepLabels: APP_PIPELINE_STEP_LABELS });
  const pipelineOf = useMemo(
    () => new Map(runs.map((run) => [run.runId, run.pipelineId])),
    [runs],
  );
  return useCallback(
    (runId: string) => toAgentRunStatus(statusFor(runId), pipelineOf.get(runId)),
    [pipelineOf, statusFor],
  );
}

export default useAgentRunStatus;
