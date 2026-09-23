// frontend/src/work-graph/runChannelSignal.ts
//
// "Something happened to this run" — from the gateway's per-run pipeline
// channel, not from a poll.
//
// The gateway fans every pipeline event out on `pipeline:run:<runId>` (MQ-fed
// and republished over dc pub/sub so every gateway replica hears it, NFR #63).
// An agent loop IS a pipeline run, so a step starting, finishing or the run
// settling arrives here within the relay's latency. The frame is used only as
// a nudge to re-read the platform's own summary: the summary sees every step,
// a frame sees one, so the frame never becomes state (NFR #10).
//
// Subscribes are counted per socket by the host (`useWebSocket.ts`, #28), so
// the lab and the fleet following the same run do not drop each other's
// frames when one unmounts.

import { useEffect, useRef } from 'react';
import { useWebSocketContextOptional } from '../contexts/WebSocketContext';
import type { PipelineEventFrame } from '../types/gateway';

/** The run a pipeline frame is about, from its channel or its payload. */
export function runIdOfFrame(frame: Pick<PipelineEventFrame, 'channel' | 'payload'>): string | null {
  if (typeof frame.channel === 'string' && frame.channel.startsWith('pipeline:run:')) {
    return frame.channel.slice('pipeline:run:'.length);
  }
  const payload = frame.payload as { runId?: unknown } | null | undefined;
  return payload && typeof payload.runId === 'string' ? payload.runId : null;
}

/**
 * Calls `onSignal(runId)` for every pipeline frame about one of `runIds`,
 * while each of their channels is subscribed. A no-op outside a WebSocket
 * provider, or with no runs.
 */
export function useRunChannelSignal(runIds: readonly string[], onSignal: (runId: string) => void): void {
  const ws = useWebSocketContextOptional();
  const signalRef = useRef(onSignal);
  signalRef.current = onSignal;
  // A stable key, so a re-render with the same runs does not resubscribe.
  const key = [...new Set(runIds)].sort().join('\n');
  const connected = ws?.connectionState === 'connected';
  const sendMessage = ws?.sendMessage;
  const onMessage = ws?.onMessage;

  useEffect(() => {
    if (!key || !connected || !sendMessage || !onMessage) return undefined;
    const ids = new Set(key.split('\n'));
    for (const id of ids) sendMessage({ service: 'pipeline', action: 'subscribe', channel: `pipeline:run:${id}` });
    const unregister = onMessage((msg) => {
      if (msg.type !== 'pipeline:event') return;
      const runId = runIdOfFrame(msg as PipelineEventFrame);
      if (runId && ids.has(runId)) signalRef.current(runId);
    });
    return () => {
      unregister();
      for (const id of ids) sendMessage({ service: 'pipeline', action: 'unsubscribe', channel: `pipeline:run:${id}` });
    };
  }, [key, connected, sendMessage, onMessage]);
}
