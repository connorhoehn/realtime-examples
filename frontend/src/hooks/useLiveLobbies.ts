// frontend/src/hooks/useLiveLobbies.ts
//
// Which conversations have something on the air, right now.
//
// The conversation list badges every row, and it had no way to know. The
// existing signal — `inCallUserCalls` — is built from gateway broadcasts that
// arrive WHILE you are connected, so someone who opens the app after a
// broadcast has already started receives none of them and sees no Live badge
// anywhere. Meanwhile the Watch button inside the conversation appears,
// because it asks over REST. The badge and the button disagreed about the
// same fact, and the badge is the one people read first.
//
// This is the REST half for every row at once:
// `GET /api/video/sessions/live`, which probes each candidate channel against
// the SFU before reporting it. That probe is not optional — session rows leak
// (`status: 'active'` outlives the call), so the unprobed list marks every
// room that has ever hosted a call as live, permanently.
//
// ## Why this does not feed the watch-refresh loop
//
// MessagesPage re-asks `useWatchableStream` whenever a conversation's live
// flag FLIPS. Folding the watch answer back into that flag closes a cycle —
// channelArn → live → refresh → channelArn — which is a request per render;
// measured at 6,637 on one page before it was backed out. This hook is an
// independent source: it polls the server on its own clock and never reads
// the watch state, so the flag can drive the refresh without driving itself.

import { useEffect, useRef, useState } from 'react';
import { PLATFORM_API_URL } from '../utils/platformApi';
import { channelForLobby } from '@connorhoehn/realtime-modules/call';

/**
 * How often to re-ask.
 *
 * Slow on purpose. A badge is ambient information, the server caches the
 * answer for 5s and coalesces concurrent callers, and the live SIGNAL already
 * covers everything that starts while you are watching — this poll only has
 * to cover what was already running when you arrived, plus anything the
 * signal misses.
 */
const POLL_MS = 20_000;

/**
 * The set carries whether platform-api has answered at least once. Until it
 * has, "not in the set" means "not asked yet", not "no call there" — and a
 * reader deciding that a live card is stale must be able to tell the two
 * apart. (A test that mocks this hook with a plain Set reads as never
 * ready, which disables that judgement rather than making it wrongly.)
 */
export type LiveChannels = ReadonlySet<string> & { readonly ready?: boolean };

const EMPTY: LiveChannels = new Set();

/** A gateway frame, as far as this hook reads one. */
interface CallFrame { type?: string; action?: string; data?: { lobbyName?: unknown } }
type OnGatewayMessage = (handler: (msg: CallFrame) => void) => () => void;

/**
 * How long a call the gateway said ended stays off the list while
 * platform-api still reports it. Long enough to outlast the server's cache
 * and a `/end` that could not reach the SFU (platform-api then leaves the
 * record for its sweep to settle), short enough that a new call started in
 * the same conversation is not hidden for long if no frame announces it.
 */
const ENDED_HOLD_MS = 60_000;

export function useLiveLobbies(
  idToken: string | null,
  onMessage?: OnGatewayMessage,
  /**
   * The call this browser is on. Its end takes the lobby off the list the
   * same way a gateway `ended` does — the gateway does not echo your own
   * `ended` back to the socket that sent it, so leaving a call you were in
   * is only visible here.
   */
  ownCall?: { lobbyName: string | null; live: boolean },
): LiveChannels {
  const [channels, setChannels] = useState<LiveChannels>(EMPTY);
  // A new Set on every poll would give `items` a new identity every 20s even
  // when nothing changed, re-rendering the whole conversation list for no
  // reason. Compare contents and keep the old one.
  const currentRef = useRef<LiveChannels>(EMPTY);
  // The server's own answer, before the gateway's `ended` frames are applied.
  const serverRef = useRef<LiveChannels>(EMPTY);
  // Channels whose call the gateway said ended, and when (A15). The poll is
  // 20 s and the server caches 5 s, so without this a hung-up call kept its
  // Live badge for up to half a minute — and for as long as platform-api
  // could not end the session, when the SFU was down during the hang-up.
  const endedRef = useRef<Map<string, number>>(new Map());
  const publish = useRef<() => void>(() => {});
  publish.current = () => {
    const now = Date.now();
    const server = serverRef.current;
    for (const [channel, at] of endedRef.current) {
      // Held until the server stops reporting it, or the hold runs out.
      if (!server.has(channel) || now - at > ENDED_HOLD_MS) endedRef.current.delete(channel);
    }
    const next = new Set<string>();
    for (const c of server) if (!endedRef.current.has(c)) next.add(c);
    const prev = currentRef.current;
    if (prev.ready === server.ready && prev.size === next.size && [...next].every((c) => prev.has(c))) return;
    const answered: LiveChannels = Object.assign(next, server.ready ? { ready: true as const } : {});
    currentRef.current = answered;
    setChannels(answered);
  };

  const ownLobby = ownCall?.live ? ownCall.lobbyName : null;
  const prevOwnLobbyRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevOwnLobbyRef.current;
    prevOwnLobbyRef.current = ownLobby;
    if (!prev || prev === ownLobby) return;
    const channel = channelForLobby(prev);
    if (!channel) return;
    endedRef.current.set(channel, Date.now());
    publish.current();
  }, [ownLobby]);

  useEffect(() => {
    if (!onMessage) return undefined;
    return onMessage((msg) => {
      if (msg?.type !== 'call' || msg.action !== 'ended') return;
      const channel = channelForLobby(typeof msg.data?.lobbyName === 'string' ? msg.data.lobbyName : null);
      if (!channel) return;
      endedRef.current.set(channel, Date.now());
      publish.current();
    });
  }, [onMessage]);

  useEffect(() => {
    if (!idToken) {
      currentRef.current = EMPTY;
      serverRef.current = EMPTY;
      setChannels(EMPTY);
      return;
    }
    let cancelled = false;

    const ask = async () => {
      try {
        const res = await fetch(`${PLATFORM_API_URL}/api/video/sessions/live`, {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (!res.ok || cancelled) return;
        const body = (await res.json()) as { lobbies?: { lobbyName?: string }[] };
        if (cancelled) return;
        const next = new Set<string>();
        for (const lobby of body.lobbies ?? []) {
          const channel = channelForLobby(lobby.lobbyName ?? null);
          if (channel) next.add(channel);
        }
        serverRef.current = Object.assign(next, { ready: true as const });
        publish.current();
      } catch {
        // Offline, or the service is down. The previous answer stands rather
        // than every badge blinking off — a stale badge for one poll is a
        // smaller lie than telling everyone the broadcast ended.
      }
    };

    void ask();
    const timer = setInterval(() => void ask(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [idToken]);

  return channels;
}

export default useLiveLobbies;
