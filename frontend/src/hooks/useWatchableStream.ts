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
  /**
   * Did the SFU actually confirm this broadcast, or is it the roster's word?
   *
   * platform-api asks LVS whether the channel is publishing. When LVS cannot
   * be reached it does not call the room dead — that would hide a running
   * broadcast — it falls back to the session's participant list. But that list
   * leaks: a room call joins twice and hangs up once, so the count never
   * reaches zero, and while LVS is down EVERY room that ever hosted a call
   * answers "live".
   *
   * Observed 2026-09-07: LVS had been up five hours with a closed Redis client
   * and was 500ing everything, and a room with nothing running showed a "Live
   * now" banner whose Watch button opened a black stage.
   *
   * `false` means "probably, but nobody could check". Offer it, but do not
   * promise it.
   */
  verified: boolean;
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
  const [verified, setVerified] = useState(false);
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

  // Another conversation's stream must never linger under this one — and
  // neither must its broadcaster, nor the verdict that confirmed it. A stale
  // name over a different room's stream is a more confident lie than no name
  // at all.
  //
  // Keyed on the LOBBY ALONE, and that is the whole point of it being its own
  // effect. The clear used to sit at the top of the fetch below, so every
  // re-ask — `refresh()`, the broadcaster's 5s publish poll, the two follow-up
  // timers MessagesPage fires 3s and 8s after a liveness flip — blanked a
  // perfectly good answer for one round trip and then restored it. Three
  // things broke on that flicker, all of them silent:
  //
  //   * A viewer mid-watch: StreamStage takes `channelArn`, so null tore the
  //     HLS player down and re-created it — a re-buffer and a lost position,
  //     triggered by a refresh whose whole job was to CONFIRM the stream.
  //   * The live-now banner swapped "X is broadcasting" and its Watch button
  //     for "there is nothing to watch yet", moving the control out from
  //     under the pointer.
  //   * Dismissal is keyed on the arn (`channelArn ?? 'starting'`), so the
  //     key changed and a banner someone had just waved off came back.
  //
  // Nothing is lost by holding the previous answer: a broadcast that has
  // really ended clears it a round trip later on the server's word, which is
  // the same reason `useLiveLobbies` keeps its last answer through a failed
  // poll rather than blinking every badge off. Nor does the stage's own "Try
  // again" lose its teeth — it calls `useHlsSource`'s internal retry AND the
  // host's `onRetry`, so the player is rebuilt by the component that owns it
  // rather than as a side effect of a prop being blanked.
  //
  // `hasToken` belongs here too, for its falling edge only: signing out leaves
  // the fetch below with nothing to ask with, and an answer that outlived the
  // credential it was obtained under is exactly the stale offer this clears.
  useEffect(() => {
    setChannelArn(null);
    setStartedBy(null);
    setVerified(false);
  }, [lobby, hasToken]);

  useEffect(() => {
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
        if (!res.ok) { setChannelArn(null); setStartedBy(null); setVerified(false); return; }
        const body = (await res.json()) as {
          live?: boolean;
          verified?: boolean;
          channelArn?: string | null;
          startedBy?: string | null;
        };
        if (cancelled) return;
        const live = body.live !== false;
        setChannelArn(live ? (body.channelArn ?? null) : null);
        // Absent means an older platform-api that does not report this. Read
        // that as unverified rather than verified: the whole point of the flag
        // is not to promise more than was checked, and a deployment that
        // predates it checked no more than the ones that do.
        setVerified(live && body.verified === true);
        // Tied to the same liveness verdict as the channel: a `startedBy` from
        // a session the route has just disbelieved names the person who
        // started something that is over.
        setStartedBy(live ? (body.startedBy ?? null) : null);
      } catch {
        // Offline or the service is down — "cannot watch" is the safe answer,
        // and the caller shows no affordance rather than a broken one.
        if (!cancelled) { setChannelArn(null); setStartedBy(null); setVerified(false); }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [lobby, nonce, hasToken]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  return { channelArn, startedBy, verified, loading, refresh };
}
