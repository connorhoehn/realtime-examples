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

export interface ComposedUrlResponse {
  composedUrl: string | null;
  playlistUrl: string | null;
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
  if (!res.ok) throw new Error(`playback-token: HTTP ${res.status}`);
  const body = (await res.json()) as Record<string, unknown>;
  return {
    composedUrl: typeof body.composedUrl === 'string' ? body.composedUrl : null,
    playlistUrl: typeof body.playlistUrl === 'string' ? body.playlistUrl : null,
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

  // pulse increments to trigger a re-fetch. Starts at 0 so the initial
  // mount fires on the first useEffect run.
  const [pulse, setPulse] = useState(0);

  // Stable reference so the interval callback doesn't need to re-register.
  const pulseRef = useRef(pulse);
  pulseRef.current = pulse;

  const refresh = useCallback(() => setPulse((n) => n + 1), []);

  useEffect(() => {
    if (!recordingId || !idToken) {
      setResolvedUrl(null);
      setRefreshError(null);
      return;
    }

    let cancelled = false;
    setIsRefreshing(true);

    fetchPlaybackToken(recordingId, idToken)
      .then((data) => {
        if (cancelled) return;
        setResolvedUrl(data.composedUrl ?? data.playlistUrl ?? null);
        setRefreshError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setRefreshError(err instanceof Error ? err.message : String(err));
        // Do not clear resolvedUrl on error — keep the last known-good URL
        // in place so the <video> element continues to try its last src
        // rather than switching to null (which causes a blank screen).
      })
      .finally(() => {
        if (!cancelled) setIsRefreshing(false);
      });

    return () => { cancelled = true; };
  // `pulse` is intentionally included: each increment triggers a re-fetch.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordingId, idToken, pulse]);

  // Periodic refresh timer. Resets whenever recordingId/idToken/interval changes.
  useEffect(() => {
    if (!recordingId || !idToken) return;
    const timer = window.setInterval(() => setPulse((n) => n + 1), refreshIntervalMs);
    return () => window.clearInterval(timer);
  }, [recordingId, idToken, refreshIntervalMs]);

  return { resolvedUrl, isRefreshing, refreshError, refresh };
}
