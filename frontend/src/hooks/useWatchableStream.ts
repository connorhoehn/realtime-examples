// useWatchableStream — can this conversation be WATCHED, and on which channel?
//
// Watching and joining are different capacity decisions, not preferences.
// Joining is realtime (WHEP) and costs one peer connection per head; watching
// is near-realtime HLS that a CDN carries to an audience of any size. A room
// that many more people watch than speak in needs the second one.
//
// Resolving the channel is deliberately READ-ONLY. The only way to learn a
// lobby's channelArn used to be POST /sessions with findOrCreate, which
// CREATES a session and enrols the caller as a participant — so a viewer had
// to join before they could watch, which throws away the reason to watch at
// all. `GET /api/video/sessions/by-lobby/:lobbyName` answers without joining,
// and 404s when nothing is live, which is the honest answer before anyone
// has started.

import { useCallback, useEffect, useRef, useState } from 'react';
import { PLATFORM_API_URL } from '../utils/platformApi';
import { lobbyForChannel } from '@connorhoehn/realtime-modules/call';

export interface WatchableStream {
  /** LVS channel to watch, or null when nothing is live. */
  channelArn: string | null;
  /** True while resolving — distinct from "nothing is live". */
  loading: boolean;
  /** Re-ask. A broadcast that starts after the page loaded is the normal case. */
  refresh: () => void;
}

export function useWatchableStream(
  channel: string | null,
  idToken: string | null,
): WatchableStream {
  const [channelArn, setChannelArn] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);
  const idTokenRef = useRef(idToken);
  useEffect(() => { idTokenRef.current = idToken; }, [idToken]);

  const lobby = lobbyForChannel(channel);

  useEffect(() => {
    // Another conversation's stream must never linger under this one.
    setChannelArn(null);
    if (!lobby || !idTokenRef.current) return;

    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(
          `${PLATFORM_API_URL}/api/video/sessions/by-lobby/${encodeURIComponent(lobby)}`,
          { headers: { Authorization: `Bearer ${idTokenRef.current}` } },
        );
        if (cancelled) return;
        // Still tolerant of a non-2xx: an older platform-api answers 404 here,
        // and either way "cannot watch" is the safe reading.
        if (!res.ok) { setChannelArn(null); return; }
        const body = (await res.json()) as { live?: boolean; channelArn?: string | null };
        if (!cancelled) setChannelArn(body.live === false ? null : (body.channelArn ?? null));
      } catch {
        // Offline or the service is down — "cannot watch" is the safe answer,
        // and the caller shows no affordance rather than a broken one.
        if (!cancelled) setChannelArn(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [lobby, nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  return { channelArn, loading, refresh };
}
