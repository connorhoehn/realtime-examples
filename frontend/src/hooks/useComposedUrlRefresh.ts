// frontend/src/hooks/useComposedUrlRefresh.ts
//
// Auto-refreshes the composed playback URL for a recording when the
// presigned / cluster-scoped URL ages out.
//
// Strategy
// ─────────
// platform-api's `POST /api/recordings/:id/playback-token` re-derives a
// fresh `composedUrl` from `VIDEO_PUBLIC_URL` on every call (it does NOT
// serve a cached value from DDB for the URL — it always rebuilds it from
// the live cluster config, exactly like the LVS `composed-url-current`
// endpoint does). Re-posting to `playback-token` is therefore equivalent
// to calling the LVS re-resolution endpoint, and avoids adding a new
// platform-api proxy route for what is effectively the same operation.
//
// Refresh triggers (in priority order):
//   1. `onVideoError` — called immediately when the <video> element fires
//      an `error` event (typically a 403 from an expired presigned URL or
//      a hostname-rotated cluster URL). Re-fetches within ~0ms of the error.
//   2. Periodic timer — every REFRESH_INTERVAL_MS (30 minutes by default).
//      Keeps the URL fresh for users who leave the page open. Fires
//      proactively so the <video> never has to error in the happy path.
//   3. Mount — fires immediately on first render so the page always holds
//      a freshly derived URL rather than relying on the list-response's
//      stored `composedUrl` (which may carry a stale cluster hostname).
//
// Usage
// ─────
//   const { resolvedUrl, refresh, isRefreshing, refreshError } =
//     useComposedUrlRefresh({ recordingId, idToken });
//
//   // Pass resolvedUrl as the <video src>, and refresh as <video onError>.

import { useCallback, useEffect, useRef, useState } from 'react';
import { PLATFORM_API_URL } from '../utils/platformApi';

/** How often to proactively re-fetch the URL (30 minutes). */
export const REFRESH_INTERVAL_MS = 30 * 60 * 1000;

/**
 * While compose is still running there IS no URL yet, so the 30-minute
 * timer is the wrong cadence — someone watching a "still putting this
 * together" panel wants it to turn into a video without reloading. Poll
 * faster, but for a bounded number of tries: an unbounded fast poll is how
 * the transcript endpoint ended up serving six identical requests for a
 * file that was never coming.
 */
export const PROCESSING_POLL_MS = 20_000;
export const MAX_PROCESSING_POLLS = 15; // ≈5 minutes, then stop and say so.

/**
 * A 404 on the composed file is no longer proof that it will never exist.
 *
 * LVS now composes solo calls too, and it re-drives stranded jobs on boot,
 * which means there is a real few-second window between a recording card
 * appearing and `composed.mp4` landing on disk. Before that change every
 * 404 was permanent and hard-failing was defensible; now some 404s are just
 * early. Retry on a doubling backoff — 1s, 2s, 4s, 8s, 16s — and only after
 * the budget is spent conclude that the file is not coming.
 */
export const MAX_PLAYBACK_RETRIES = 5;
const playbackRetryDelayMs = (attempt: number): number => 1000 * 2 ** attempt;

export type ComposeStatus = 'queued' | 'running' | 'ok' | 'degraded' | 'failed' | 'skipped';
export type RecordingMediaState = 'playable' | 'processing' | 'unavailable';

export interface ComposedUrlResponse {
  composedUrl: string | null;
  playlistUrl: string | null;
  /**
   * What the API could establish about this recording's media. Absent when
   * talking to an older platform-api — treated as 'playable' in that case,
   * which is the pre-existing behaviour and no worse than it was.
   */
  mediaState: RecordingMediaState;
  composeStatus?: ComposeStatus;
  expiresAt: string | null;
}

export interface UseComposedUrlRefreshOptions {
  /** The recording ID to resolve a URL for. When null/undefined the hook is idle. */
  recordingId: string | null | undefined;
  /** Cognito IdToken / dev auth token. When null/undefined the hook is idle. */
  idToken: string | null | undefined;
  /** Override the periodic refresh interval in ms. Default 30 minutes. */
  refreshIntervalMs?: number;
}

export interface UseComposedUrlRefreshResult {
  /** The freshly resolved composed URL (or playlistUrl fallback), or null while loading. */
  resolvedUrl: string | null;
  /** True while a fetch is in flight. */
  isRefreshing: boolean;
  /** Last error message from the refresh attempt, or null if the last fetch succeeded. */
  refreshError: string | null;
  /** Call this to trigger an immediate refresh (e.g. from <video onError>). */
  refresh: () => void;
  /** Whether there is anything to play, and if not, whether that's temporary. */
  mediaState: RecordingMediaState;
  /** LVS's own word for what its compose job did. */
  composeStatus?: ComposeStatus;
  /** Playback-token expiry, when one was minted. */
  expiresAt: string | null;
  /**
   * True once we've watched a compose job for MAX_PROCESSING_POLLS without
   * it finishing. Auto-polling has stopped; `refresh` still works, so the
   * UI can offer a manual check rather than silently going quiet.
   */
  gaveUpWaiting: boolean;
  /** Tell the hook the <video> element failed on the URL it was given. */
  notePlaybackFailure: () => void;
  /** A retry is scheduled — the file may simply not have landed yet. */
  isRetryingPlayback: boolean;
  /**
   * The retry budget is spent. NOW it is a real playback failure: we named
   * a file, handed over its URL, retried, and it still would not play.
   */
  playbackFailed: boolean;
  /**
   * The server answered 404/403: this recording is not ours to play.
   *
   * Distinct from `refreshError`, which is "we could not get an answer".
   * This IS the answer, it is final, and a Retry button under it would be
   * a button that cannot work. Reachable in normal use: the room-scoped
   * list (`?room=<slug>`) is authorized by room MEMBERSHIP, while every
   * id-addressed route below it is authorized by PARTICIPATION — so a room
   * member who missed the call can list the recording and cannot open it.
   */
  accessDenied: boolean;
}

/**
 * A playback-token request the server answered — and refused.
 *
 * The status matters, because 404/403 is not the same news as "the request
 * blew up". platform-api answers 404 for BOTH "no such recording" and "you
 * were not in that call" (deliberately — see `recording:read` in
 * lib/authorize.ts, which uses 404 so the response cannot confirm that a
 * recording between two named people exists). Either way the answer will
 * not change by asking again, and reporting it as "couldn't reach the
 * recording service" is a lie about a service that answered immediately
 * and correctly.
 */
export class PlaybackTokenHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`playback-token: HTTP ${status}`);
    this.name = 'PlaybackTokenHttpError';
    this.status = status;
  }
}

async function fetchPlaybackToken(
  recordingId: string,
  token: string,
): Promise<ComposedUrlResponse> {
  const res = await fetch(
    `${PLATFORM_API_URL}/api/recordings/${encodeURIComponent(recordingId)}/playback-token`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    },
  );
  if (!res.ok) throw new PlaybackTokenHttpError(res.status);
  const body = (await res.json()) as Record<string, unknown>;
  const composedUrl = typeof body.composedUrl === 'string' ? body.composedUrl : null;
  const playlistUrl = typeof body.playlistUrl === 'string' ? body.playlistUrl : null;
  const mediaState =
    body.mediaState === 'processing' || body.mediaState === 'unavailable'
      ? body.mediaState
      // No mediaState on the response means an older platform-api, which
      // always returned a URL. Trust the URL if there is one; if there
      // isn't, there is by definition nothing to play.
      : (composedUrl ?? playlistUrl) ? 'playable' : 'unavailable';
  return {
    composedUrl,
    playlistUrl,
    mediaState,
    composeStatus: typeof body.composeStatus === 'string'
      ? (body.composeStatus as ComposeStatus)
      : undefined,
    expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : null,
  };
}

export function useComposedUrlRefresh({
  recordingId,
  idToken,
  refreshIntervalMs = REFRESH_INTERVAL_MS,
}: UseComposedUrlRefreshOptions): UseComposedUrlRefreshResult {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [mediaState, setMediaState] = useState<RecordingMediaState>('playable');
  const [composeStatus, setComposeStatus] = useState<ComposeStatus | undefined>();
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [processingPolls, setProcessingPolls] = useState(0);
  const [playbackAttempts, setPlaybackAttempts] = useState(0);

  // pulse increments to trigger a re-fetch. Starts at 0 so the initial
  // mount fires on the first useEffect run.
  const [pulse, setPulse] = useState(0);

  // Stable reference so the interval callback doesn't need to re-register.
  const pulseRef = useRef(pulse);
  pulseRef.current = pulse;

  // A user-initiated retry buys a fresh budget on both counters — they
  // asked, so they get a real attempt rather than an instant "still no".
  const refresh = useCallback(() => {
    setProcessingPolls(0);
    setPlaybackAttempts(0);
    setPulse((n) => n + 1);
  }, []);

  /**
   * The <video> element could not play the URL. Counts against the retry
   * budget; the scheduling effect below decides whether to try again.
   * Deliberately does NOT call `refresh`, which would reset the budget and
   * turn a persistently broken file into an infinite retry loop.
   */
  const notePlaybackFailure = useCallback(() => {
    setPlaybackAttempts((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!recordingId || !idToken) {
      setResolvedUrl(null);
      setRefreshError(null);
      setAccessDenied(false);
      return;
    }

    let cancelled = false;
    setIsRefreshing(true);

    fetchPlaybackToken(recordingId, idToken)
      .then((data) => {
        if (cancelled) return;
        setResolvedUrl(data.composedUrl ?? data.playlistUrl ?? null);
        setMediaState(data.mediaState);
        setComposeStatus(data.composeStatus);
        setExpiresAt(data.expiresAt);
        setRefreshError(null);
        setAccessDenied(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // 404/403 is an ANSWER, not a failure to get one. Report it on its
        // own field so the UI can say what it means instead of blaming the
        // network for a service that replied instantly.
        const denied =
          err instanceof PlaybackTokenHttpError &&
          (err.status === 404 || err.status === 403);
        setAccessDenied(denied);
        // `refreshError` still carries the raw message — callers that only
        // know about it are no worse off than before. Anything that renders
        // must check `accessDenied` FIRST.
        setRefreshError(err instanceof Error ? err.message : String(err));
        // Do not clear resolvedUrl on error — keep the last known-good URL
        // in place so the <video> element continues to try its last src
        // rather than switching to null (which causes a blank screen).
        // (Only within ONE recording: the reset effect below drops it on a
        // selection change, so a refused recording can never inherit the
        // previous one's video.)
      })
      .finally(() => {
        if (!cancelled) setIsRefreshing(false);
      });

    return () => { cancelled = true; };
  // `pulse` is intentionally included: each increment triggers a re-fetch.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordingId, idToken, pulse]);

  // A new selection is a fresh budget. Without this reset a recording
  // selected after a broken one would inherit its exhausted retry count and
  // be declared unplayable before it was ever tried.
  //
  // `resolvedUrl` is cleared here for the opposite reason. Holding the last
  // known-good URL through a FAILED refresh is deliberate (a blank <video>
  // is worse than a stale src), but holding it across a SELECTION change was
  // not: `mediaState` resets to 'playable' on the same tick, so a recording
  // whose playback-token call failed rendered the PREVIOUS recording's video
  // under its own title, autoplaying, with nothing on screen saying so.
  useEffect(() => {
    setProcessingPolls(0);
    setPlaybackAttempts(0);
    setMediaState('playable');
    setComposeStatus(undefined);
    setResolvedUrl(null);
    setAccessDenied(false);
  }, [recordingId]);

  // Periodic refresh timer. Resets whenever recordingId/idToken/interval changes.
  useEffect(() => {
    if (!recordingId || !idToken) return;
    const timer = window.setInterval(() => setPulse((n) => n + 1), refreshIntervalMs);
    return () => window.clearInterval(timer);
  }, [recordingId, idToken, refreshIntervalMs]);

  // Fast, BOUNDED poll while compose is still running.
  //
  // Compose finishing genuinely takes a few seconds, and a panel that says
  // "still putting this together" should turn into a video by itself. But
  // "poll until it works" is the transcript endpoint's bug, so this poll
  // has a budget: MAX_PROCESSING_POLLS tries, then it stops and the UI
  // offers a manual check instead of quietly spinning forever.
  const gaveUpWaiting = processingPolls >= MAX_PROCESSING_POLLS;
  useEffect(() => {
    if (!recordingId || !idToken) return;
    if (mediaState !== 'processing' || gaveUpWaiting) return;
    const t = window.setTimeout(() => {
      setProcessingPolls((n) => n + 1);
      setPulse((n) => n + 1);
    }, PROCESSING_POLL_MS);
    return () => window.clearTimeout(t);
  }, [recordingId, idToken, mediaState, gaveUpWaiting, processingPolls]);

  // Bounded playback retry. Each failure re-resolves the URL after a
  // doubling delay, on the theory that the file may simply not have landed
  // yet; once the budget is spent we stop and let the UI say so.
  const playbackFailed = playbackAttempts > MAX_PLAYBACK_RETRIES;
  const isRetryingPlayback = playbackAttempts > 0 && !playbackFailed;
  useEffect(() => {
    if (!isRetryingPlayback) return;
    const t = window.setTimeout(
      () => setPulse((n) => n + 1),
      playbackRetryDelayMs(playbackAttempts - 1),
    );
    return () => window.clearTimeout(t);
  }, [isRetryingPlayback, playbackAttempts]);

  return {
    resolvedUrl,
    isRefreshing,
    refreshError,
    refresh,
    mediaState,
    composeStatus,
    expiresAt,
    gaveUpWaiting,
    notePlaybackFailure,
    isRetryingPlayback,
    playbackFailed,
    accessDenied,
  };
}
