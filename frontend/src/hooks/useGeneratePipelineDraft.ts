// frontend/src/hooks/useGeneratePipelineDraft.ts
//
// One planner call from the pipelines page's docked composer: the instruction
// typed into "✦ Agent" becomes a DRAFT definition the caller owns
// (`POST /api/pipelines/defs/generate`, realtime-modules' `generatePipelineDraft`),
// or, with "Create and run", a published one whose first run has started.
//
// ## Idempotent per submission
//
// Every submission draws one `requestId` (`newPipelineDraftRequestId`) and the
// library carries it as the Idempotency-Key, so a retry of the SAME
// submission — same instruction, same action, after a failure — reuses the key
// and replays the first answer instead of planning twice. A new instruction is
// a new key. While a call is in flight a second submit is refused here, before
// any request: the planner is 5–20 s and one strip can only say one thing.
//
// ## What the status line says
//
// The task is a small state machine the dock renders verbatim:
//   planning → created (with `runId` for a run, or `runError` when the draft
//   saved but the run did not start) | failed (the server's reason, including
//   409 "still planning" and 422 "the planner could not read that").

import { useCallback, useMemo, useRef, useState } from 'react';
import {
  generatePipelineDraft,
  newPipelineDraftRequestId,
  type GeneratePipelineDraftInput,
  type GeneratePipelineDraftResponse,
  type GeneratePipelineMode,
} from '@connorhoehn/realtime-modules/client/pipelines';
import { PLATFORM_API_URL } from '../utils/platformApi';

export type PipelineDraftAction = GeneratePipelineMode;

interface TaskBase {
  requestId: string;
  instruction: string;
  action: PipelineDraftAction;
  startedAt: number;
}

export type PipelineDraftTask =
  | (TaskBase & { phase: 'planning' })
  | (TaskBase & { phase: 'created'; result: GeneratePipelineDraftResponse; finishedAt: number })
  | (TaskBase & { phase: 'failed'; error: PipelineDraftError; finishedAt: number });

export interface PipelineDraftError {
  /** The sentence the status line shows. */
  message: string;
  status?: number;
  code?: string;
  /** 409 `idempotency_in_progress`: the same request is still being planned. */
  inProgress: boolean;
}

/** What the library throws: an Error with the HTTP status and the server's code. */
type RequestError = Error & { status?: number; code?: string; detail?: unknown };

/**
 * The server's failure as one honest sentence. Pure, so every branch is
 * testable without a fetch.
 */
export function describePipelineDraftError(err: unknown): PipelineDraftError {
  const e = (err ?? {}) as Partial<RequestError>;
  const status = typeof e.status === 'number' ? e.status : undefined;
  const code = typeof e.code === 'string' ? e.code : undefined;
  const detail = typeof e.detail === 'string' && e.detail.trim() ? e.detail.trim() : undefined;
  const message = e instanceof Error && e.message ? e.message : undefined;
  const base = { ...(status !== undefined ? { status } : {}), ...(code ? { code } : {}) };
  // fetch() rejects with a TypeError and no status when the platform is down,
  // restarting, or the preflight failed — none of which is the person's fault.
  if (status === undefined && err instanceof TypeError) {
    return { ...base, inProgress: false, message: 'The platform could not be reached — try again in a moment.' };
  }
  if (status === 409 || code === 'idempotency_in_progress') {
    return { ...base, inProgress: true, message: 'Still planning your last request — wait for it to finish.' };
  }
  if (status === 422 || code === 'invalid_instruction' || code === 'planner_failed') {
    return {
      ...base,
      inProgress: false,
      message: code === 'planner_failed'
        ? `The planner failed: ${detail ?? message ?? 'no reason given'}`
        : `The planner could not read that instruction${detail ? `: ${detail}` : message && message !== code ? `: ${message}` : '.'}`,
    };
  }
  if (status === 401 || status === 403) {
    return { ...base, inProgress: false, message: 'Sign in again to plan a pipeline.' };
  }
  if (status === 429) {
    return { ...base, inProgress: false, message: 'Too many plans in a row — try again in a minute.' };
  }
  return {
    ...base,
    inProgress: false,
    message: message && message !== code ? message : 'Could not plan the pipeline.',
  };
}

/** Where a created draft opens, and where its first run is watched. */
export const pipelineEditorPath = (pipelineId: string): string => `/pipelines/${encodeURIComponent(pipelineId)}`;
export const pipelineRunPath = (pipelineId: string, runId: string): string =>
  `/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}`;

export type GenerateFn = (
  apiBaseUrl: string,
  idToken: string | null,
  input: GeneratePipelineDraftInput,
) => Promise<GeneratePipelineDraftResponse>;

export interface UseGeneratePipelineDraftOptions {
  idToken: string | null;
  /** Called once per created draft — the page refreshes its catalog and marks the row current. */
  onCreated?: (result: GeneratePipelineDraftResponse) => void;
  apiBaseUrl?: string;
  /** Stubbable for tests. */
  generate?: GenerateFn;
  /** Stubbable for tests. */
  newRequestId?: () => string;
}

export interface SubmitOptions {
  hints?: string[];
}

export type SubmitOutcome =
  | { ok: true; result: GeneratePipelineDraftResponse }
  | { ok: false; reason: 'empty' | 'busy' | 'unauthenticated' | 'failed'; error?: PipelineDraftError };

export interface UseGeneratePipelineDraftResult {
  /** The last submission, or none. */
  task: PipelineDraftTask | null;
  /** True while the planner is working — the dock refuses a second send. */
  busy: boolean;
  submit: (instruction: string, action: PipelineDraftAction, options?: SubmitOptions) => Promise<SubmitOutcome>;
  /** Clears the status line. Never cancels: there is no cancel route. */
  dismiss: () => void;
}

export function useGeneratePipelineDraft({
  idToken,
  onCreated,
  apiBaseUrl = PLATFORM_API_URL,
  generate = generatePipelineDraft,
  newRequestId = newPipelineDraftRequestId,
}: UseGeneratePipelineDraftOptions): UseGeneratePipelineDraftResult {
  const [task, setTask] = useState<PipelineDraftTask | null>(null);
  const inFlight = useRef<string | null>(null);
  // The failed submission's key, so the same words sent again replay it.
  const retryable = useRef<{ instruction: string; action: PipelineDraftAction; requestId: string } | null>(null);
  const onCreatedRef = useRef(onCreated);
  onCreatedRef.current = onCreated;

  const submit = useCallback(async (rawInstruction: string, action: PipelineDraftAction, options?: SubmitOptions): Promise<SubmitOutcome> => {
    const instruction = rawInstruction.trim();
    if (!instruction) return { ok: false, reason: 'empty' };
    if (inFlight.current) return { ok: false, reason: 'busy' };
    if (!idToken) return { ok: false, reason: 'unauthenticated' };

    const previous = retryable.current;
    const requestId = previous && previous.instruction === instruction && previous.action === action
      ? previous.requestId
      : newRequestId();
    const startedAt = Date.now();
    const base = { requestId, instruction, action, startedAt };
    inFlight.current = requestId;
    setTask({ ...base, phase: 'planning' });
    try {
      const result = await generate(apiBaseUrl, idToken, {
        instruction,
        mode: action,
        requestId,
        ...(options?.hints && options.hints.length > 0 ? { hints: options.hints } : {}),
      });
      retryable.current = null;
      setTask({ ...base, phase: 'created', result, finishedAt: Date.now() });
      onCreatedRef.current?.(result);
      return { ok: true, result };
    } catch (err) {
      const error = describePipelineDraftError(err);
      // A 409 means the first send is still being planned server-side: keep
      // the key so the next send replays that answer rather than a new plan.
      retryable.current = { instruction, action, requestId };
      setTask({ ...base, phase: 'failed', error, finishedAt: Date.now() });
      return { ok: false, reason: 'failed', error };
    } finally {
      if (inFlight.current === requestId) inFlight.current = null;
    }
  }, [idToken, apiBaseUrl, generate, newRequestId]);

  const dismiss = useCallback(() => setTask((current) => (current?.phase === 'planning' ? current : null)), []);

  return useMemo(() => ({
    task,
    busy: task?.phase === 'planning',
    submit,
    dismiss,
  }), [task, submit, dismiss]);
}

export default useGeneratePipelineDraft;
