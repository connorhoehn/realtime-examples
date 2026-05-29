// useRecordingState — polls platform-api's recording-state proxy every
// 5s while a hangout session is active so the in-call REC pill and the
// debug panel reflect what LVS's RecordingManager is actually doing on
// the channel-owning pod.
//
// platform-api proxies LVS GET /api/channels/:arn/recording (added in
// the layer-1 commit of this slice); LVS returns { isRecording,
// recordingId?, startedAt? } from RecordingManager.activeRecordings.
//
// 5s cadence matches the cadence the LVS plan recommended — frequent
// enough to feel live, infrequent enough that N participants × N
// sessions doesn't hammer the proxy. A follow-up turn can replace the
// poll with a WS-pushed `recording-state` envelope routed through
// CallService (LVS plan W2 #17 — gateway fan-out from lvsWebhooks).

import { useEffect, useRef, useState } from 'react';
import { PLATFORM_API_URL } from '../utils/platformApi';

export interface RecordingState {
  isRecording: boolean;
  recordingId?: string | null;
  startedAt?: string | null;
}

export interface UseRecordingStateOptions {
  /** platform-api session id. When null, the hook is idle. */
  sessionId: string | null;
  /** Partition key for the DDB record — same lobbyName the FE uses to
   *  drive useVideoCall. When null, the hook is idle. */
  lobbyName: string | null;
  /** Auth header value — Cognito IdToken / dev token. When null, idle. */
  idToken: string | null;
  /** Poll interval ms. Default 5000. */
  intervalMs?: number;
  /** Set false to pause polling (e.g. when overlay is minimized). Default true. */
  enabled?: boolean;
}

const DEFAULT_INTERVAL_MS = 5000;

export function useRecordingState(opts: UseRecordingStateOptions): RecordingState {
  const { sessionId, lobbyName, idToken, intervalMs = DEFAULT_INTERVAL_MS, enabled = true } = opts;
  const [state, setState] = useState<RecordingState>({ isRecording: false });
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!enabled || !sessionId || !lobbyName || !idToken) {
      // Reset to false when going idle so a stale "recording" pill
      // doesn't linger after the call ends.
      setState({ isRecording: false });
      return;
    }

    let cancelled = false;
    const url = `${PLATFORM_API_URL}/api/video/sessions/${encodeURIComponent(sessionId)}/recording?lobbyName=${encodeURIComponent(lobbyName)}`;

    async function tick(): Promise<void> {
      try {
        const res = await fetch(url, { headers: { Authorization: `Bearer ${idToken}` } });
        if (cancelled || !mountedRef.current) return;
        if (!res.ok) {
          // Any non-2xx → treat as unknown (no pill). 404 happens when
          // platform-api can't find the session record (race during
          // /end); upstream 5xx happens when LVS is down.
          setState({ isRecording: false });
          return;
        }
        const body = await res.json() as RecordingState;
        if (cancelled || !mountedRef.current) return;
        setState({
          isRecording: !!body.isRecording,
          recordingId: body.recordingId ?? null,
          startedAt: body.startedAt ?? null,
        });
      } catch {
        if (cancelled || !mountedRef.current) return;
        // Network error — leave previous state alone so a transient
        // blip doesn't drop the pill mid-recording.
      }
    }

    void tick();
    const timer = window.setInterval(tick, intervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [enabled, sessionId, lobbyName, idToken, intervalMs]);

  return state;
}
