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
}

// ---------------------------------------------------------------------------
// Gateway-specific constants (kept here so the wrapper alone owns them).
// ---------------------------------------------------------------------------

/** Reconnect cap; preserves prior MAX_RETRIES = 5 behaviour. */
const MAX_RETRIES = 5;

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

  const wrappedOnMessage = useCallback((msg: GatewayMessage) => {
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
        setPersistedSessionToken(tok);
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
  const lib = useLibraryWebSocket({
    url,
    authToken: config.cognitoToken,
    maxRetries: MAX_RETRIES,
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

  return {
    connectionState: lib.connectionState,
    lastError,
    sessionToken: lib.sessionToken,
    clientId: lib.clientId,
    currentChannel: lib.currentChannel,
    switchChannel: lib.switchChannel,
    sendMessage: lib.sendMessage,
    disconnect,
    reconnect,
  };
}
