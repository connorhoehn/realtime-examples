// frontend/src/hooks/useAgentRunStatus.ts
//
// Where each /doc command's pipeline run is, for the cards in the thread.
// Live from the gateway's `pipeline:event` frames (subscribed per run), and
// once from platform-api on mount so a reader who opens the conversation
// after the fact still sees "Updated" rather than a card stuck on "Received".

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentRunStatus } from '@connorhoehn/ui-components/social';
import { useWebSocketContextOptional } from '../contexts/WebSocketContext';
import type { GatewayMessage } from '../types/gateway';
import { PLATFORM_API_URL } from '../utils/platformApi';

const STEP_LABELS: Record<string, string> = {
  // document-agent-edit — the narration people see while it runs
  read: 'Reading the document…',
  plan: 'Deciding what to change (Haiku)…',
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
  publish: 'Publishing the transcript',
};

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
      if (!runId || !runs.some((r) => r.runId === runId)) return;
      setStatuses((prev) => {
        const cur = prev[runId];
        switch (m.eventType) {
          case 'pipeline.run.started': return { ...prev, [runId]: { phase: 'running' } };
          case 'pipeline.step.started': return { ...prev, [runId]: { phase: 'running', stepLabel: STEP_LABELS[String(p.stepId)] ?? String(p.stepId) } };
          case 'pipeline.step.completed':
            if (p.stepId === 'apply' || p.stepId === 'publish' || p.stepId === 'announce') return { ...prev, [runId]: { phase: 'running', stepLabel: 'Finishing', detail: detailFor({ [String(p.stepId)]: p.output }) } };
            return prev;
          case 'pipeline.run.completed': return { ...prev, [runId]: { phase: 'completed', detail: cur?.detail ?? detailFor(outputsOfContext(p.output)) ?? 'Done' } };
          case 'pipeline.run.failed':
          case 'pipeline.step.failed': return { ...prev, [runId]: { phase: 'failed', detail: typeof p.error === 'string' ? p.error : 'The run failed' } };
          default: return prev;
        }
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
          type Step = { stepId?: string; nodeId?: string; status?: string; output?: unknown };
          const snap = (await res.json()) as { status?: string; currentStepIds?: string[]; steps?: Step[] | Record<string, Step>; error?: { message?: string } | string };
          const status = String(snap.status ?? '');
          // The snapshot keys steps by node id; older shapes carried an array.
          const stepList: Step[] = Array.isArray(snap.steps) ? snap.steps : Object.entries(snap.steps ?? {}).map(([id, st]) => ({ stepId: id, ...st }));
          const outputs = Object.fromEntries(stepList.map((s) => [s.stepId ?? s.nodeId ?? '', s.output]));
          setStatuses((prev) => {
            if (prev[r.runId]?.phase === 'completed' || prev[r.runId]?.phase === 'failed') return prev;
            if (status === 'completed') return { ...prev, [r.runId]: { phase: 'completed', detail: detailFor(outputs) ?? 'Done' } };
            if (status === 'failed' || status === 'cancelled') return { ...prev, [r.runId]: { phase: 'failed', detail: typeof snap.error === 'string' ? snap.error : snap.error?.message ?? 'The run failed' } };
            if (status === 'running') {
              // The run store knows which step is in flight — narrate it.
              const current = snap.currentStepIds?.[0] ?? stepList.find((s) => s.status === 'running')?.stepId;
              return { ...prev, [r.runId]: { phase: 'running', stepLabel: current ? (STEP_LABELS[current] ?? current) : prev[r.runId]?.stepLabel } };
            }
            return prev;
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
    const pending = runs.filter((r) => { const p = statuses[r.runId]?.phase; return p !== 'completed' && p !== 'failed'; });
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
