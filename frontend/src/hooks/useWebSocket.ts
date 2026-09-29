// frontend/src/hooks/useWebSocket.ts
//
// Thin wrapper around @connorhoehn/realtime-modules/client's useWebSocket
// (v2, shipped 2026-05-18 / Phase 50 Wave 3). Translates the gateway's
// existing `{ config, onMessage }` call surface onto the library's
// `{ url, authToken, ... }` options, and preserves the existing
// `UseWebSocketReturn` shape so the 19+ context consumers don't change.
//
// Behaviour-preservation notes (gateway-specific drifts vs library defaults):
//
//   1. Auth: gateway always sends `bearer-token-v1` + `cognitoToken` as
//      subprotocols. We pass `authToken: config.cognitoToken` so the
//      library adds both — matches the existing test that asserts
//      `protocols === ['bearer-token-v1', token]`.
//
//   2. Reconnect cap: gateway hook used a hard MAX_RETRIES = 5 (vs the
//      library default of Infinity). We pass `maxRetries: 5` so the
//      RECONNECT_EXHAUSTED transition + "after 5 retries" copy match.
//
//   3. URL session-token: gateway hook appended `?sessionToken=...` to the
//      URL on every reconnect so the server can resume the session. The
//      library v2 hook takes a static `url`. We rebuild the URL whenever
//      sessionToken changes (and pass it into the library hook); the
//      library's effect re-runs on url change and reconnects with the
//      new query string.
//
//   4. Session persistence: gateway always persisted session_token /
//      client_id in sessionStorage, and only cleared them on an
//      intentional `disconnect()`. The library v2 treats every effect
//      cleanup as intentional — including url-change-triggered
//      reconnects (and our session-token-in-url rebuild is one of
//      those). So we DO NOT pass `persist` to the library, and instead
//      manage sessionStorage ourselves in the wrapper: seed from
//      sessionStorage on init, write on session frame, clear on the
//      wrapper's `disconnect()`.
//
//   5. Error-frame shape: gateway emits `{ type: 'error', error: { code,
//      message, timestamp } }` (nested), library expects the fields at
//      the top level. We intercept these frames in our own onMessage
//      callback and override `lastError` so consumers keep seeing the
//      server's real code/message instead of the library's fallback
//      ('UNKNOWN' / 'Gateway error').
//
//   6. Connection-intent state machine (Wave 8 Phase 2, fixes 2026-05-20
//      stale-token-on-reconnect bug): the library's connect effect re-runs
//      on every `url` value change. Naively clearing the session token
//      in `disconnect()` would change `url` and re-open a socket even
//      though the user just intentionally closed. Conversely, NOT
//      clearing it meant a later `reconnect()` reused the stale token
//      and the server silently re-auth'd as a new session, orphaning
//      prior subscriptions. We resolve both by gating which url is
//      handed to the library on an explicit intent:
//        - 'active'        — fresh mount / post-session-frame. url
//                            includes the current session token (if any).
//        - 'disconnected'  — user called `disconnect()`. url is FROZEN
//                            to the last 'active' url so the lib effect
//                            does NOT re-run (no spurious reopen).
//        - 'reconnecting'  — user called `reconnect()`. url is rebuilt
//                            WITHOUT the token so the lib effect re-runs
//                            with a token-less url, the server issues a
//                            fresh session, and the prior token is
//                            never sent again.
//      The intent flips back to 'active' when a session frame arrives.
//
// Anything NOT translated above (subscribe / unsubscribe / publish on
// the library return) is silently dropped from our return — gateway
// feature hooks build their own subscribe frames via `sendMessage`.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWebSocket as useLibraryWebSocket } from '@connorhoehn/realtime-modules/client';
import type {
  ConnectionState,
  GatewayConfig,
  GatewayError,
  GatewayMessage,
} from '../types/gateway';

// ---------------------------------------------------------------------------
// Public types — preserved verbatim from the previous in-tree hook so the
// WebSocketContext + 19+ consumer hooks/components do NOT need to change.
// ---------------------------------------------------------------------------

export interface UseWebSocketOptions {
  config: GatewayConfig;
  onMessage?: (msg: GatewayMessage) => void;
}

export interface UseWebSocketReturn {
  connectionState: ConnectionState;
  lastError: GatewayError | null;
  sessionToken: string | null;
  clientId: string | null;
  currentChannel: string;
  switchChannel: (channel: string) => void;
  sendMessage: (msg: Record<string, unknown>) => void;
  disconnect: () => void;
  reconnect: () => void;
  /**
   * Timestamp (Date.now()) of the most recent inbound frame of ANY kind
   * — including pongs. Exposed for diagnostics (e.g. "WS quiet for Xs")
   * and for consumer code that wants to drive its own staleness checks.
   * Null until the first inbound frame.
   */
  lastInboundAt: number | null;
  /**
   * The library socket's session epoch: 0 until the first gateway session,
   * then bumped on every session (first connect and every reconnect). Hooks
   * that subscribe on mount key off it — a frame sent at epoch 0 is dropped
   * by the not-yet-open socket, and without the bump nothing re-sends it.
   */
  sessionEpoch?: number;
}

// ---------------------------------------------------------------------------
// Gateway-specific constants (kept here so the wrapper alone owns them).
// ---------------------------------------------------------------------------

/** Reconnect cap; preserves prior MAX_RETRIES = 5 behaviour. */
const MAX_RETRIES = 5;

/**
 * JSON-level heartbeat (separate from the WS-level ping/pong the lib speaks).
 * The transport's frame-level pings are processed by the browser's WebSocket
 * implementation and are invisible to JS, so we cannot use them to detect
 * "half-open" sockets where the OS thinks the TCP connection is alive but
 * the server has actually disappeared. Instead we send an app-layer ping
 * every HEARTBEAT_INTERVAL_MS and assume the socket is dead if no frame of
 * ANY kind arrives within HEARTBEAT_TIMEOUT_MS — at which point we close
 * and let the library's reconnect ladder take over.
 *
 * 30 s, not 15 s: a docked, idle client's whole wire budget is 10 frames a
 * minute (shelf audit C2), and ping + pong at 15 s spent 8 of them. The
 * gateway's own liveness is the protocol ping every 10 s
 * (WS_LIVENESS_PING_INTERVAL_MS), so this one only has to catch a server
 * that vanished without closing. The timeout rides out one lost pong (a
 * 60 s gap) and trips at the next 5 s check after 65 s.
 */
const HEARTBEAT_INTERVAL_MS = 30_000;
const HEARTBEAT_TIMEOUT_MS = 65_000;

/**
 * After a death-triggered reconnect, if the prior connection had been
 * "live" recently enough (we observed at least one inbound frame in the
 * last RESYNC_AGE_THRESHOLD_MS) we assume short interruption and skip
 * the resync event; otherwise we dispatch `websocket:resync` so consumers
 * (CallService incoming invites, etc.) can replay in-flight state.
 *
 * The gateway's session-welcome path already calls
 * `replayActiveInvitesForUser` when a fresh session is issued, so the
 * resync event is primarily a hook for app-side caches that want to
 * trigger their own state refresh on top of the server-side replay.
 */
const RESYNC_AGE_THRESHOLD_MS = 30_000;

/**
 * Build the WebSocket URL.
 *
 * The JWT travels via Sec-WebSocket-Protocol (passed into the library as
 * `authToken`), not the query string. Only the (non-sensitive)
 * sessionToken stays in the URL for reconnect resume.
 */
function buildUrl(wsUrl: string, sessionToken: string | null): string {
  const url = new URL(wsUrl);
  if (sessionToken) {
    url.searchParams.set('sessionToken', sessionToken);
  }
  return url.toString();
}

/**
 * Resolve a Storage instance for session persistence. Returns undefined
 * in environments where sessionStorage is unavailable (SSR, sandboxed
 * iframes) so the library skips persistence rather than throwing.
 */
function resolveSessionStorage(): Storage | undefined {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Privacy mode / cross-origin throws on access
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useWebSocket(options: UseWebSocketOptions): UseWebSocketReturn {
  const { config, onMessage } = options;

  // ---- Persistence (wrapper-owned, see note 4 above) --------------------
  // We do NOT pass `persist` to the library — we manage sessionStorage
  // here so the gateway's "clear-on-intentional-disconnect-only" semantic
  // is preserved (library would clear on every url-change cleanup).
  const storage = useMemo(() => resolveSessionStorage(), []);
  const writeSession = useCallback(
    (token: string, cid: string) => {
      if (!storage) return;
      try {
        storage.setItem('ws_session_token', token);
        storage.setItem('ws_client_id', cid);
      } catch {
        // swallow (privacy mode, quota)
      }
    },
    [storage],
  );
  const clearSession = useCallback(() => {
    if (!storage) return;
    try {
      storage.removeItem('ws_session_token');
      storage.removeItem('ws_client_id');
    } catch {
      // swallow
    }
  }, [storage]);

  // ---- Connection-intent state machine ---------------------------------
  // See header note 6. `intent` gates which url is handed to the library
  // so user-initiated disconnect / reconnect don't pollute the next
  // session with the prior session's token.
  type ConnectionIntent = 'active' | 'disconnected' | 'reconnecting';
  const [intent, setIntent] = useState<ConnectionIntent>('active');

  // ---- Session-token-bearing URL ----------------------------------------
  // Library takes a static `url`; gateway needs `?sessionToken=...` to be
  // injected on reconnect. We track sessionToken in wrapper state and
  // rebuild the URL whenever it changes — the library effect re-runs on
  // url-change and reconnects with the new query string. Seeded from
  // sessionStorage on init for page-refresh resume.
  const [persistedSessionToken, setPersistedSessionToken] = useState<string | null>(() => {
    if (!storage) return null;
    try {
      return storage.getItem('ws_session_token');
    } catch {
      return null;
    }
  });

  // Frozen url snapshot for 'disconnected' state. While intent is
  // 'disconnected' the memo returns this referentially-stable value so
  // the library effect does NOT re-run (and does not spuriously reopen
  // a socket the user just intentionally closed). Updated on every
  // 'active'-intent render.
  const lastActiveUrlRef = useRef<string>(buildUrl(config.wsUrl, persistedSessionToken));

  const url = useMemo(() => {
    if (intent === 'active') {
      const built = buildUrl(config.wsUrl, persistedSessionToken);
      lastActiveUrlRef.current = built;
      return built;
    }
    if (intent === 'reconnecting') {
      // Token-less url so the lib effect re-runs and the server issues
      // a fresh session (no stale-token leak).
      return buildUrl(config.wsUrl, null);
    }
    // 'disconnected' — return the frozen last-active url so the lib
    // effect does not see a dep change (intentional-close is preserved).
    return lastActiveUrlRef.current;
  }, [config.wsUrl, persistedSessionToken, intent]);

  // ---- Error-frame override ---------------------------------------------
  // Gateway emits `{ type: 'error', error: { code, message, timestamp } }`
  // (nested). The library reads the fields at the top level and falls
  // back to 'UNKNOWN' / 'Gateway error'. We capture the real values from
  // the nested envelope so consumers see the server's actual error code.
  const [errorOverride, setErrorOverride] = useState<GatewayError | null>(null);

  // ---- onMessage interceptor --------------------------------------------
  // Wrap the caller's onMessage so we can (a) sniff session frames to
  // update our local sessionToken (and trigger url rebuild), and (b)
  // capture gateway-shape error frames. Keep the caller in a ref so the
  // wrapper identity stays stable across renders — avoids re-running the
  // library effect just because the caller passed a new closure.
  const onMessageRef = useRef(onMessage);
  useEffect(() => {
    onMessageRef.current = onMessage;
  }, [onMessage]);

  // ---- Heartbeat + staleness tracking ----------------------------------
  // `lastInboundAtRef` is bumped on every inbound frame (incl. pongs); used
  // by the staleness watchdog to detect half-open sockets where TCP keeps
  // the WS open but the peer has stopped responding. We track in a ref so
  // the bump on every frame doesn't trigger renders, and mirror to React
  // state only on a coarser cadence for diagnostics.
  const lastInboundAtRef = useRef<number | null>(null);
  const [lastInboundAt, setLastInboundAt] = useState<number | null>(null);

  // Subscribe-envelope registry. Wrapped sendMessage adds/removes
  // `{ service:'<x>', action:'subscribe', channel|channelId }` and
  // `unsubscribe` frames here; on a reconnect-open we replay them so the
  // server reattaches the per-channel routing state lost when the prior
  // socket died.
  type SubscribeKey = string;
  const subscribedRef = useRef<Map<SubscribeKey, Record<string, unknown>>>(new Map());
  const subscribeKey = useCallback((msg: Record<string, unknown>): SubscribeKey | null => {
    const service = typeof msg.service === 'string' ? msg.service : null;
    if (!service) return null;
    const channel =
      (typeof msg.channel === 'string' && msg.channel) ||
      (typeof msg.channelId === 'string' && msg.channelId) ||
      '';
    return `${service}::${channel}`;
  }, []);

  // Track if the prior connection ever opened. We only fire a reconnect-
  // resync if a death (i.e. an actual silent-drop / unclean close) just
  // happened — not on a brand-new mount or on a clean disconnect/reconnect
  // pair where the user explicitly tore the socket down.
  const deathDetectedRef = useRef(false);

  const wrappedOnMessage = useCallback((msg: GatewayMessage) => {
    // Any inbound frame (incl. pongs) proves the peer is alive.
    const now = Date.now();
    lastInboundAtRef.current = now;
    setLastInboundAt(now);

    // Pong frame — internal-only, never surface to consumers. The fact
    // that *any* frame arrived is what counts as "alive"; we don't need
    // to match `pong.ts` to a prior `ping.ts` because the inbound timer
    // bump above covers the staleness check.
    if (msg && msg.type === 'pong') {
      return;
    }

    // Mirror the library's session-handshake capture into our own state
    // so we can rebuild the URL with `?sessionToken=` on the next
    // reconnect, and write through to sessionStorage for page-refresh
    // resume. Also flips intent → 'active' so any prior 'reconnecting'
    // state machine returns to the steady state (the next render's url
    // memo will then include the new token).
    if (msg && msg.type === 'session') {
      const raw = msg as Record<string, unknown>;
      const tok = typeof raw.sessionToken === 'string' ? raw.sessionToken : null;
      const cid = typeof raw.clientId === 'string' ? raw.clientId : null;
      if (tok) {
        // Loop-safety: React already noops `setState(sameValue)` for
        // primitives, so the gateway re-sending the URL's token (i.e.
        // a successful `restored=true` reconnect) does NOT re-render or
        // reopen the socket. The reconnect-storm seen 2026-06-01 was
        // driven by Redis session misses during SFU pod churn (each
        // miss = fresh token = url change), not by an unconditional
        // setState here. Surface unexpected churn early in dev so the
        // next loop is easy to spot — use the setter-callback form to
        // sidestep the stale-closure capture of `persistedSessionToken`.
        setPersistedSessionToken((prev) => {
          if (import.meta.env?.DEV && prev && prev !== tok) {
            // eslint-disable-next-line no-console
            console.warn(
              '[useWebSocket] session token rotated by gateway — if you see this fire repeatedly the loop is real',
              { prev: prev.slice(0, 8), next: tok.slice(0, 8) },
            );
          }
          return tok;
        });
        setIntent('active');
      }
      if (tok && cid) {
        writeSession(tok, cid);
      }
    }

    // Capture gateway-shape error frames. Library only reads top-level
    // code/message; we read the nested `msg.error` envelope so consumers
    // see the real error code (e.g. AUTH_TOKEN_EXPIRED) and not 'UNKNOWN'.
    if (msg && msg.type === 'error' && msg.error) {
      const err = msg.error as GatewayError;
      setErrorOverride(err);
      // Auth-failure pathway: the gateway closes the upgrade with HTTP 401
      // when the JWT is expired/invalid; the library treats the resulting
      // 1006 close as transient and silently retries up to maxRetries with
      // the SAME stale token, then surfaces RECONNECT_EXHAUSTED. The user
      // sees a "Disconnected" badge with no explanation and no auto-
      // recovery — fatal during an active hangout. Dispatch a window event
      // so the auth layer (useAuth) can force a Cognito refresh; the
      // resulting token change triggers the App-level reconnect-on-token-
      // change effect, which restarts the WS with the live JWT.
      if (
        err &&
        (err.code === 'AUTH_TOKEN_EXPIRED' || err.code === 'AUTH_FAILED')
      ) {
        try {
          window.dispatchEvent(new CustomEvent('websocket:auth-expired', { detail: err }));
        } catch { /* swallow — SSR / no-window */ }
      }
    }

    try {
      onMessageRef.current?.(msg);
    } catch (err) {
      // Surface to console but never break the socket lifecycle.
      // eslint-disable-next-line no-console
      console.error('[useWebSocket] onMessage handler threw:', err);
    }
  }, [writeSession]);

  // ---- Delegate to the library hook -------------------------------------
  // reconnectMs: 1000 + maxReconnectMs: 15000 implements the spec's
  // 1s, 2s, 4s, 8s, 15s-cap ladder (the library doubles on each attempt
  // up to maxReconnectMs).
  const lib = useLibraryWebSocket({
    url,
    authToken: config.cognitoToken,
    maxRetries: MAX_RETRIES,
    reconnectMs: 1_000,
    maxReconnectMs: 15_000,
    defaultChannel: config.defaultChannel,
    // persist intentionally omitted — wrapper owns sessionStorage (see
    // note 4 in the header comment).
    onMessage: wrappedOnMessage,
  });

  // ---- disconnect wrapper -----------------------------------------------
  // Gateway hook clears sessionStorage on intentional disconnect. Library
  // doesn't (because we didn't pass `persist`), so we shim it here.
  //
  // Connection-intent: flip to 'disconnected' BEFORE clearing the
  // persisted token so the url memo, on the resulting re-render, returns
  // the frozen lastActiveUrlRef value instead of a (token-less) rebuild.
  // That preserves referential equality of `url` and prevents the
  // library's connect effect from re-running and spuriously reopening
  // the socket we just intentionally closed.
  //
  // Depend on lib.disconnect (stable via library's `useCallback([])`)
  // not `lib` (object identity changes every render).
  const libDisconnect = lib.disconnect;
  const disconnect = useCallback(() => {
    setIntent('disconnected');
    libDisconnect();
    clearSession();
    setPersistedSessionToken(null);
  }, [clearSession, libDisconnect]);

  // ---- reconnect wrapper ------------------------------------------------
  // Connection-intent: flip to 'reconnecting' so the url memo recomputes
  // to a token-less url. That re-runs the library's connect effect with
  // the fresh url, which (a) closes any existing socket via cleanup, and
  // (b) opens a new socket without the (now-cleared) session token. The
  // server then issues a fresh session frame, which our message
  // interceptor catches and uses to flip intent back to 'active'.
  //
  // Note: we deliberately do NOT call `lib.reconnect()` here. lib's
  // `reconnect` would reuse its closure-captured `url`, which (at the
  // moment of the call) is still the stale token-bearing url — exactly
  // the bug this wrapper exists to prevent. Driving the reconnect via
  // the url-dep effect guarantees the new url is in flight.
  //
  // Edge case — caller invokes reconnect() with no prior session frame
  // (urlSessionToken already null). The url memo returns the same
  // token-less url under both 'active' and 'reconnecting' intent, so
  // the lib effect would NOT re-run. In that case we kick the library
  // explicitly via lib.reconnect() — its closure-captured url is
  // already correct (token-less) so no stale-token risk.
  const libReconnect = lib.reconnect;
  const reconnect = useCallback(() => {
    const hadToken = persistedSessionToken !== null;
    setIntent('reconnecting');
    if (!hadToken) {
      // url won't change on the next render; nudge the lib directly.
      libReconnect();
    }
    // If we had a token, the next render's url memo returns a
    // token-less url; lib effect re-runs and opens a fresh socket.
  }, [libReconnect, persistedSessionToken]);

  // ---- sendMessage wrapper: track subscribe/unsubscribe envelopes -------
  // We keep a registry of `{service, action:'subscribe', channel|channelId}`
  // frames so we can replay them on a reconnect-open (the server forgets
  // the per-channel routing state when the prior socket dies). This is a
  // pure pass-through for all non-subscribe frames.
  //
  // PIPELINE channels are reference-counted. The gateway keeps ONE
  // subscription per (connection, channel) and a single `unsubscribe` drops
  // it (realtime-modules `PipelineWsRouter.handleUnsubscribe`), so two hooks
  // listening to the same run channel on one socket — the deck editor's
  // composer and the workbench both follow `pipeline:run:deck-revise:<id>` —
  // lost the survivor's frames the moment the other unmounted. An
  // `unsubscribe` is forwarded only when the last listener leaves. Scoped to
  // `pipeline` on purpose: those subscriptions are listen-only, whereas a
  // presence or CRDT `subscribe` has side effects a counted leak would keep.
  const pipelineRefsRef = useRef<Map<SubscribeKey, number>>(new Map());
  const libSendMessage = lib.sendMessage;
  const sendMessage = useCallback((msg: Record<string, unknown>) => {
    if (msg && typeof msg === 'object' && typeof msg.action === 'string') {
      const key = subscribeKey(msg);
      if (key) {
        const counted = msg.service === 'pipeline';
        if (msg.action === 'subscribe') {
          subscribedRef.current.set(key, msg);
          if (counted) pipelineRefsRef.current.set(key, (pipelineRefsRef.current.get(key) ?? 0) + 1);
        } else if (msg.action === 'unsubscribe') {
          if (counted) {
            const left = (pipelineRefsRef.current.get(key) ?? 1) - 1;
            if (left > 0) {
              pipelineRefsRef.current.set(key, left);
              return; // someone on this socket still listens
            }
            pipelineRefsRef.current.delete(key);
          }
          subscribedRef.current.delete(key);
        }
      }
    }
    libSendMessage(msg);
  }, [libSendMessage, subscribeKey]);

  // ---- Heartbeat: every 30s send `{type:'ping', ts}`. If no inbound
  // frame of ANY kind in HEARTBEAT_TIMEOUT_MS, treat the socket as dead
  // and force a reconnect. The library's onclose-driven reconnect ladder
  // (1s, 2s, 4s, 8s, capped via maxReconnectMs) then takes over.
  //
  // The library hook already exposes `reconnect()` which closes the
  // current socket (resetting its onclose stale guard) and immediately
  // re-attempts. Using it here means we don't double-schedule and we get
  // a fresh socket attempt right away instead of waiting for OS-level
  // TCP timeouts.
  const libConnectionState = lib.connectionState;
  useEffect(() => {
    if (libConnectionState !== 'connected') {
      // Only run the heartbeat while we believe the socket is healthy.
      // While 'reconnecting' / 'disconnected' the library is already
      // driving its own ladder, so the watchdog would just stomp on it.
      return;
    }

    // Seed `lastInboundAtRef` so the first interval doesn't immediately
    // fire a stale-timeout off the back of a previous connection's
    // value (or a null value at first open).
    lastInboundAtRef.current = Date.now();
    setLastInboundAt(lastInboundAtRef.current);

    const pingTimer = setInterval(() => {
      try {
        libSendMessage({ type: 'ping', ts: Date.now() });
      } catch {
        // sendMessage already no-ops when the socket isn't OPEN; swallow
        // any other transient send failure.
      }
    }, HEARTBEAT_INTERVAL_MS);

    const staleTimer = setInterval(() => {
      const last = lastInboundAtRef.current;
      if (last === null) return;
      if (Date.now() - last > HEARTBEAT_TIMEOUT_MS) {
        // Half-open: TCP says "alive" but no frames are landing. Mark a
        // death so the reconnect-open effect knows to fire `resync`, then
        // ask the lib to force a fresh socket.
        deathDetectedRef.current = true;
        try {
          window.dispatchEvent(new CustomEvent('websocket:stale'));
        } catch { /* swallow */ }
        try {
          libReconnect();
        } catch { /* swallow */ }
      }
    }, 5_000);

    return () => {
      clearInterval(pingTimer);
      clearInterval(staleTimer);
    };
  }, [libConnectionState, libSendMessage, libReconnect]);

  // ---- Reconnect-open: replay subscribes + dispatch `websocket:resync` --
  // When the connection transitions BACK to 'connected' after a non-clean
  // drop, re-issue every subscribe-style envelope the consumer registered
  // and fire a window-level `websocket:resync` event. CallService etc.
  // already replay in-flight state on the server's session-welcome frame;
  // the event is the client-side hook for caches that want to refresh on
  // top of that.
  //
  // We use a sticky `wasDisruptedRef` flag rather than a previous-state
  // ref because the lib's reconnect path transitions through
  // reconnecting → connecting → connected, so a naive `prev === 'reconnecting'`
  // check would miss the replay (prev would be 'connecting'). We also flip
  // the flag on the `connecting` → `disconnected` / `reconnecting` direction
  // — and on the `connected` → `connecting` direction (which is how the
  // library's own `reconnect()` re-enters from a forced close) — so the
  // resync path is reached regardless of which transition raised the dead
  // socket alarm.
  const wasDisruptedRef = useRef(false);
  const everConnectedRef = useRef(false);
  useEffect(() => {
    if (
      libConnectionState === 'reconnecting' ||
      libConnectionState === 'disconnected'
    ) {
      wasDisruptedRef.current = true;
      return;
    }
    if (libConnectionState === 'connecting') {
      // Only treat 'connecting' as a disruption signal if we had already
      // been connected once — otherwise this would fire on first mount.
      if (everConnectedRef.current) {
        wasDisruptedRef.current = true;
      }
      return;
    }
    if (libConnectionState !== 'connected') return;
    if (!wasDisruptedRef.current) {
      everConnectedRef.current = true;
      return;
    }
    everConnectedRef.current = true;

    // Just reconnected after a disruption.
    wasDisruptedRef.current = false;

    // Replay tracked subscribes. Use the raw lib sendMessage so we don't
    // re-mutate the registry while iterating it.
    for (const frame of subscribedRef.current.values()) {
      try {
        libSendMessage(frame);
      } catch { /* swallow */ }
    }

    // Fire `websocket:resync` on every disruption-triggered reconnect.
    // Consumers (CallService, presence cache, etc.) MAY use this to
    // request a full state refresh from the server — the gateway's
    // session-welcome path already replays in-flight invites, so this is
    // primarily a hook for app-side caches that want to invalidate.
    //
    // `detail.wasStale` distinguishes a long silence (probably lost a
    // lot of state) from a brief blip so consumers can decide whether
    // to do a full refresh or just patch up. `RESYNC_AGE_THRESHOLD_MS`
    // is the classifier threshold.
    const last = lastInboundAtRef.current;
    const wasStale =
      deathDetectedRef.current ||
      last === null ||
      (Date.now() - last) > RESYNC_AGE_THRESHOLD_MS;
    deathDetectedRef.current = false;
    try {
      window.dispatchEvent(new CustomEvent('websocket:resync', {
        detail: { lastInboundAt: last, wasStale },
      }));
    } catch { /* swallow */ }
  }, [libConnectionState, libSendMessage]);

  // ---- Project the library superset back onto our preserved surface ----
  // `lib` is a superset of UseWebSocketReturn — we strip subscribe/
  // unsubscribe/publish/send (feature hooks build their own subscribe
  // frames via sendMessage) and overlay the error-frame fix + disconnect
  // + reconnect shims.
  const lastError = errorOverride ?? lib.lastError;

  // Belt-and-suspenders: the wrappedOnMessage path dispatches the auth-
  // expired event when the gateway sends a structured error frame. If the
  // library surfaces the auth failure via lib.lastError instead (e.g. the
  // gateway closed the upgrade with HTTP 401 and no error frame ever
  // arrived), we still want to trigger a token refresh. Watch the merged
  // lastError and re-dispatch on auth codes. Guard against re-dispatching
  // for the same error object across re-renders.
  const lastDispatchedAuthErrorRef = useRef<unknown>(null);
  useEffect(() => {
    if (!lastError) return;
    if (lastDispatchedAuthErrorRef.current === lastError) return;
    if (lastError.code === 'AUTH_TOKEN_EXPIRED' || lastError.code === 'AUTH_FAILED') {
      lastDispatchedAuthErrorRef.current = lastError;
      try {
        window.dispatchEvent(new CustomEvent('websocket:auth-expired', { detail: lastError }));
      } catch { /* swallow */ }
    }
  }, [lastError]);

  // ---- DEV-only test shim ----------------------------------------------
  // Tests (Playwright e2e/tests/calls/ws-reconnect-mid-invite) need a way
  // to force-close the underlying WS to simulate a transient drop. The
  // library doesn't expose the raw socket, so we wrap `disconnect()` +
  // `reconnect()` into a single `close(code?)` helper hung off `window`.
  // Wrapped in DEV gate so production bundles never see the hook.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isDev =
      (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;
    if (!isDev) return;
    (window as unknown as { __wsForTest?: unknown }).__wsForTest = {
      close: (_code?: number) => {
        // Use disconnect()+reconnect() — the disconnect drops the socket
        // synchronously (intent='disconnected', lib effect cleanup runs
        // and closes the socket) and the reconnect schedules a fresh
        // open with a token-less url so the gateway issues a new session.
        try {
          disconnect();
          setTimeout(() => {
            try { reconnect(); } catch { /* noop */ }
          }, 50);
        } catch { /* noop */ }
      },
      connectionState: lib.connectionState,
      clientId: lib.clientId,
    };
    return () => {
      try {
        delete (window as unknown as { __wsForTest?: unknown }).__wsForTest;
      } catch { /* noop */ }
    };
  }, [disconnect, reconnect, lib.connectionState, lib.clientId]);

  return {
    connectionState: lib.connectionState,
    lastError,
    sessionToken: lib.sessionToken,
    clientId: lib.clientId,
    currentChannel: lib.currentChannel,
    switchChannel: lib.switchChannel,
    sendMessage,
    disconnect,
    reconnect,
    lastInboundAt,
    sessionEpoch: lib.sessionEpoch,
  };
}
