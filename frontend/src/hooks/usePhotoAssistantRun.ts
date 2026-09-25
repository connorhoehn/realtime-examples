// usePhotoAssistantRun — the photo editor's assistant as a PIPELINE RUN
// (docs/design/media-photo-editor/PLAN.md, lane E3). "When I use the command
// input, pipelines drive the actual changes": Send starts a `photo-adjust`
// run on platform-api, and the run — not this page — asks the model. What it
// returns is a PROPOSAL (ops the editor previews until Keep); the run writes
// nothing and this hook applies nothing but the preview.
//
//   start()  POST /api/pipelines/photo-adjust/runs  { triggerPayload }
//            with an Idempotency-Key minted once per Send, so a retried POST
//            answers the run it already started instead of starting another.
//   follow   the gateway's per-run channel `pipeline:run:<runId>` (authorized
//            per socket, NFR #142) as a nudge to read the run ONCE:
//            GET /api/pipelines/photo-adjust/runs/:runId → steps.propose.
//            Frames can be lost across a reconnect, so the run is also read
//            at a few fixed deadlines; nothing polls on an interval.
//   settle   completed → `result` (proposedOps, changedKinds, summary);
//            failed → `error`, the step's own words ("Model unavailable: …",
//            "refused the model's answer — …").

import { useCallback, useEffect, useRef, useState } from 'react';
import { useIdentityContext } from '../contexts/IdentityContext';
import { PLATFORM_API_URL } from '../utils/platformApi';
import { useRunChannelSignal } from '../work-graph/runChannelSignal';
import type { PhotoEditOp, PhotoMask } from '@connorhoehn/ui-components/photo-editor';

export const PHOTO_ADJUST_PIPELINE_ID = 'photo-adjust';
/** The step whose output is the proposal (platform-api photoAdjustPipeline.ts). */
const PROPOSE_STEP = 'propose';
/** Reads that settle a run whose frames never arrived (ms after start). */
const SETTLE_READS_MS = [1500, 8000, 20_000, 45_000, 90_000];

export interface PhotoAssistantRequest {
  fileId: string;
  instruction: string;
  command: string;
  masks: readonly PhotoMask[];
  referencedMaskIds: readonly string[];
  currentOps: readonly PhotoEditOp[];
}

export interface PhotoAssistantResult {
  runId: string;
  proposedOps: PhotoEditOp[];
  changes: PhotoEditOp[];
  changedKinds: string[];
  summary: string;
}

export type PhotoAssistantPhase = 'idle' | 'starting' | 'running' | 'done' | 'failed';

export interface UsePhotoAssistantRunReturn {
  phase: PhotoAssistantPhase;
  runId: string | null;
  result: PhotoAssistantResult | null;
  error: string | null;
  /** Starts a run; resolves with its id, or null (the reason is in `error`). */
  start: (request: PhotoAssistantRequest) => Promise<string | null>;
  reset: () => void;
}

function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

interface RunSnapshot {
  status?: string;
  error?: { message?: string } | string;
  steps?: Record<string, { status?: string; output?: unknown; error?: string }>;
}

/** The run's outcome from one snapshot: a result, a failure, or still going (null). */
export function settleRun(runId: string, snap: RunSnapshot): { result: PhotoAssistantResult } | { error: string } | null {
  const step = snap.steps?.[PROPOSE_STEP];
  if (step?.status === 'failed' || snap.status === 'failed' || snap.status === 'cancelled') {
    const runError = typeof snap.error === 'string' ? snap.error : snap.error?.message;
    return { error: step?.error ?? runError ?? `The run ${snap.status ?? 'failed'}.` };
  }
  if (step?.status === 'completed' && step.output && typeof step.output === 'object') {
    const o = step.output as Partial<PhotoAssistantResult>;
    if (!Array.isArray(o.proposedOps)) return { error: 'The run finished without a proposal.' };
    return {
      result: {
        runId,
        proposedOps: o.proposedOps,
        changes: Array.isArray(o.changes) ? o.changes : [],
        changedKinds: Array.isArray(o.changedKinds) ? o.changedKinds : [],
        summary: typeof o.summary === 'string' ? o.summary : '',
      },
    };
  }
  return null;
}

export function usePhotoAssistantRun(apiBaseUrl: string = PLATFORM_API_URL): UsePhotoAssistantRunReturn {
  const { idToken } = useIdentityContext();
  const [phase, setPhase] = useState<PhotoAssistantPhase>('idle');
  const [runId, setRunId] = useState<string | null>(null);
  const [result, setResult] = useState<PhotoAssistantResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settled = useRef(false);
  const tokenRef = useRef(idToken);
  tokenRef.current = idToken;

  const headers = useCallback((extra: Record<string, string> = {}) => ({
    ...(tokenRef.current ? { Authorization: `Bearer ${tokenRef.current}` } : {}),
    ...extra,
  }), []);

  // One read at a time: a burst of frames (step started, step finished, run
  // settled) is one read, plus one more if a frame landed while it was out.
  const reading = useRef(false);
  const again = useRef(false);
  const read = useCallback(async (id: string): Promise<void> => {
    if (settled.current) return;
    if (reading.current) { again.current = true; return; }
    reading.current = true;
    try {
      const res = await fetch(`${apiBaseUrl}/api/pipelines/${PHOTO_ADJUST_PIPELINE_ID}/runs/${encodeURIComponent(id)}`, { headers: headers() });
      if (!res.ok) return; // not visible yet — a later frame or deadline reads again
      const outcome = settleRun(id, await res.json() as RunSnapshot);
      if (!outcome || settled.current) return;
      settled.current = true;
      if ('result' in outcome) { setResult(outcome.result); setPhase('done'); } else { setError(outcome.error); setPhase('failed'); }
    } catch { /* network blip: the next frame or deadline reads again */ } finally {
      reading.current = false;
    }
    if (again.current) { again.current = false; await read(id); }
  }, [apiBaseUrl, headers]);

  useRunChannelSignal(runId && phase === 'running' ? [runId] : [], (id) => { void read(id); });

  useEffect(() => {
    if (!runId || phase !== 'running') return undefined;
    const timers = SETTLE_READS_MS.map((ms) => setTimeout(() => { void read(runId); }, ms));
    const giveUp = setTimeout(() => {
      if (settled.current) return;
      settled.current = true;
      setError('The run did not finish in 2 minutes — open it on the Runs page to see where it is.');
      setPhase('failed');
    }, 120_000);
    return () => { timers.forEach(clearTimeout); clearTimeout(giveUp); };
  }, [runId, phase, read]);

  const start = useCallback(async (request: PhotoAssistantRequest): Promise<string | null> => {
    settled.current = false;
    setResult(null); setError(null); setRunId(null); setPhase('starting');
    const key = newKey();
    const body = JSON.stringify({ triggerPayload: { ...request } });
    // One retry on a network failure, under the SAME key: the server answers
    // the run it already started rather than a second one.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await fetch(`${apiBaseUrl}/api/pipelines/${PHOTO_ADJUST_PIPELINE_ID}/runs`, {
          method: 'POST',
          headers: headers({ 'Content-Type': 'application/json', 'Idempotency-Key': key }),
          body,
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          let message = text;
          try { const j = JSON.parse(text) as { message?: string; error?: string }; message = j.message ?? j.error ?? text; } catch { /* plain text */ }
          setError(`The assistant could not start (${res.status})${message ? `: ${message}` : ''}`);
          setPhase('failed');
          return null;
        }
        const { runId: id } = await res.json() as { runId: string };
        setRunId(id);
        setPhase('running');
        return id;
      } catch (err) {
        if (attempt === 1) {
          setError(`The assistant could not start: ${err instanceof Error ? err.message : String(err)}`);
          setPhase('failed');
        }
      }
    }
    return null;
  }, [apiBaseUrl, headers]);

  const reset = useCallback(() => {
    settled.current = true;
    setPhase('idle'); setRunId(null); setResult(null); setError(null);
  }, []);

  return { phase, runId, result, error, start, reset };
}
