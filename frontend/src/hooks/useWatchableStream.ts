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
  /**
   * The userId of whoever started this broadcast, or null when unknown.
   *
   * A RAW ID, deliberately: this hook talks to the session repository, which
   * keys people by subject and has no idea what to call them. Resolving it to
   * a person is the caller's job, because the caller is the one holding the
   * people directory — and printing `dev-bob` where a name belongs is the same
   * leak this page already refuses everywhere else.
   *
   * It matters because an audio-only broadcast has no picture to identify it
   * by. Without a name the stage shows a generic mic glyph, which is the
   * "black rectangle" failure wearing a friendlier icon: a viewer cannot tell
   * whose broadcast they have arrived at, or that they arrived at one at all.
   */
  startedBy: string | null;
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
  const [startedBy, setStartedBy] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);
  const idTokenRef = useRef(idToken);
  useEffect(() => { idTokenRef.current = idToken; }, [idToken]);

  const lobby = lobbyForChannel(channel);
  // Whether there is a token at all — NOT the token itself.
  //
  // The ref keeps a routine token ROTATION from re-asking (the answer cannot
  // change because your credential was reissued), but it also swallowed the
  // one transition that matters: sign-in. A conversation opened while auth was
  // still resolving asked with no bearer, gave up, and — with only
  // `[lobby, nonce]` to watch — never asked again, so the Watch button stayed
  // missing until you left the conversation and came back. This re-asks on
  // absent→present and stays quiet on every refresh after it.
  const hasToken = !!idToken;

  useEffect(() => {
    // Another conversation's stream must never linger under this one — and
    // neither must its broadcaster. A stale name over a different room's
    // stream is a more confident lie than no name at all.
    setChannelArn(null);
    setStartedBy(null);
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
        if (!res.ok) { setChannelArn(null); setStartedBy(null); return; }
        const body = (await res.json()) as {
          live?: boolean;
          channelArn?: string | null;
          startedBy?: string | null;
        };
        if (cancelled) return;
        const live = body.live !== false;
        setChannelArn(live ? (body.channelArn ?? null) : null);
        // Tied to the same liveness verdict as the channel: a `startedBy` from
        // a session the route has just disbelieved names the person who
        // started something that is over.
        setStartedBy(live ? (body.startedBy ?? null) : null);
      } catch {
        // Offline or the service is down — "cannot watch" is the safe answer,
        // and the caller shows no affordance rather than a broken one.
        if (!cancelled) { setChannelArn(null); setStartedBy(null); }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [lobby, nonce, hasToken]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  return { channelArn, startedBy, loading, refresh };
}
