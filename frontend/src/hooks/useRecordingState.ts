// useRecordingState — subscribes to LVS stage-WS `recording.state.changed`
// events so the in-call REC pill and debug panel reflect recording state
// pushed by LVS's RecordingManager with zero polling overhead.
//
// Primary path (WSG-1, 2026-06-13):
//   When stageToken + lvsEndpoint are provided, opens a lightweight
//   StageDiscovery WS connection (no WHIP/WHEP, no media) on the same
//   stage-WS bus that the full LvsClient uses. Recording state updates
//   arrive server-push via `recording.state.changed` frames.
//
// Disconnect / reconnect safety:
//   StageDiscovery reconnects automatically. On each reconnect we fire a
//   single one-shot poll against platform-api to resync any state change
//   that arrived while the WS was down. This closes the missed-event window
//   without reintroducing a continuous timer.
//
// Idle / backward-compat:
//   When stageToken / lvsEndpoint are absent (e.g. sessionId arrives before
//   stageToken during call setup), the hook stays idle (isRecording: false)
//   and performs a single one-shot poll when sessionId first becomes
//   available, matching the previous "first render" sync behaviour without
//   the 5-second repeat.

import { useEffect, useRef, useState } from 'react';
import { StageDiscovery } from '@connorhoehn/lvs-client';
import { decodeArn } from '@connorhoehn/lvs-react';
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
  /** Auth header value — Cognito IdToken / dev token. Used for the one-shot
   *  reconnect-sync poll. When null, idle. */
  idToken: string | null;
  /** LVS participant JWT (stage token). When provided alongside lvsEndpoint,
   *  enables the WS-push path. When null, the hook stays idle after the
   *  initial one-shot poll. */
  stageToken?: string | null;
  /** LVS cluster HTTP origin, e.g. `https://my-sfu.example`. Defaults to
   *  `import.meta.env.VITE_VIDEO_ENDPOINT`. Only consumed when stageToken
   *  is also provided. */
  lvsEndpoint?: string;
  /** LVS participant id — forwarded to StageDiscovery as the local identity
   *  hint. Not required for recording event delivery; falls back to a
   *  sentinel when absent. */
  participantId?: string | null;
  /** Set false to pause the subscription (e.g. when overlay is minimized).
   *  Default true. */
  enabled?: boolean;
}

/** @internal — exported for unit tests. */
export interface RecordingStateChangedPayload {
  /** Canonical wire field per the sfu.recording.state.changed contract
   *  (LVS event-declarations.js): boolean recording-active flag. */
  isRecording?: boolean;
  /** Legacy pre-contract shape — some early emitters sent a string state. */
  state?: string;
  recordingId?: string;
  channelArn?: string;
  startedAt?: string | null;
  [extra: string]: unknown;
}

/**
 * Derive a RecordingState snapshot from a `recording.state.changed` payload.
 *
 * The wire contract (sfu.recording.state.changed, required
 * `{channelArn, isRecording}`) carries a BOOLEAN `isRecording` — LVS
 * RecordingManager._emitStateChange sends `{isRecording, recordingId,
 * startedAt}`. This parser previously read a nonexistent `state` string,
 * so every push parsed as "not recording" and the REC pill never lit
 * (and a push actively cleared the correct poll-seeded state).
 * Accept the contract field first; keep the legacy string as fallback.
 */
export function recordingStateFromPayload(
  payload: RecordingStateChangedPayload,
): RecordingState {
  const active =
    typeof payload.isRecording === 'boolean'
      ? payload.isRecording
      : payload.state === 'recording';
  return {
    isRecording: active,
    recordingId: active ? (payload.recordingId ?? null) : null,
    startedAt: active ? (payload.startedAt ?? null) : null,
  };
}

export function useRecordingState(opts: UseRecordingStateOptions): RecordingState {
  const {
    sessionId,
    lobbyName,
    idToken,
    stageToken = null,
    lvsEndpoint,
    participantId = null,
    enabled = true,
  } = opts;

  const [state, setState] = useState<RecordingState>({ isRecording: false });
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // ── one-shot poll helper ─────────────────────────────────────────────────
  // Fires a single platform-api request to resync recording state. Used on:
  //   (a) initial mount when stageToken is not yet available
  //   (b) each StageDiscovery reconnect to close the missed-event window
  //
  // Returns a cancel thunk (sets `cancelled` so a stale in-flight response
  // is discarded after a dependency change or unmount).
  const oneShotPollRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!enabled || !sessionId || !lobbyName || !idToken) {
      setState({ isRecording: false });
      return;
    }

    const url = `${PLATFORM_API_URL}/api/video/sessions/${encodeURIComponent(sessionId)}/recording?lobbyName=${encodeURIComponent(lobbyName)}`;

    let cancelled = false;
    const poll = async (): Promise<void> => {
      try {
        const res = await fetch(url, { headers: { Authorization: `Bearer ${idToken}` } });
        if (cancelled || !mountedRef.current) return;
        if (!res.ok) {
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
        // Network error — leave previous state so a transient blip
        // doesn't drop the pill mid-recording.
      }
    };

    // Expose the poll function so the StageDiscovery effect below can invoke
    // it on each reconnect without knowing about the URL / auth header.
    oneShotPollRef.current = () => { void poll(); };

    // Fire once immediately to seed state before the first WS event arrives.
    // When stageToken is missing, this is the only sync mechanism.
    void poll();

    return () => {
      cancelled = true;
      oneShotPollRef.current = null;
    };
  }, [enabled, sessionId, lobbyName, idToken]);

  // ── StageDiscovery WS subscription ──────────────────────────────────────
  // Only active when stageToken + lvsEndpoint are provided.
  useEffect(() => {
    if (!enabled || !stageToken || !sessionId) return;

    const endpoint =
      lvsEndpoint ??
      (typeof import.meta !== 'undefined'
        ? (import.meta.env as Record<string, string | undefined>).VITE_VIDEO_ENDPOINT ?? ''
        : '');

    if (!endpoint) {
      // No LVS endpoint configured — fall through to one-shot poll only.
      return;
    }

    const channelArn = decodeArn(stageToken);
    if (!channelArn) return;

    const pid = participantId ?? `rec-observer-${Math.random().toString(36).slice(2, 10)}`;

    let cancelled = false;
    let reconnectCount = 0;

    const discovery = new StageDiscovery({
      httpOrigin: endpoint,
      channelArn,
      token: stageToken,
      participantId: pid,
      getAuthToken: () => stageToken,
    });

    // Push events from the stage-WS bus into React state. lvs-client types
    // listener args as unknown[]; narrow to the payload shape here.
    discovery.on('recording.state.changed', (...args: unknown[]) => {
      if (cancelled || !mountedRef.current) return;
      setState(recordingStateFromPayload(args[0] as RecordingStateChangedPayload));
    });

    // On each successful channel subscription (WS connected + subscribe-channel
    // handshake ACKed), StageDiscovery emits 'subscribed'. Fire a one-shot poll
    // on every reconnect after the first to close any missed-event window that
    // accumulated while the WS was down. The first subscribe is the initial
    // mount — the one-shot poll effect above already fires on mount, so we
    // skip the duplicate there.
    discovery.on('subscribed', () => {
      if (cancelled) return;
      reconnectCount += 1;
      if (reconnectCount > 1 && oneShotPollRef.current) {
        oneShotPollRef.current();
      }
    });

    // A failed first connect is retried by the discovery client itself.
    discovery.start().catch(() => {});

    return () => {
      cancelled = true;
      try { discovery.stop(); } catch { /* */ }
    };
  }, [enabled, stageToken, sessionId, lvsEndpoint, participantId]);

  return state;
}
