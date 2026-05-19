// realtime-modules/src/client/useWebSocket.ts
//
// Wave 3 — useWebSocket hook.
//
// Lifts transport / reconnect / session handling out of the host app so
// consumers no longer need to reimplement the gateway WS protocol.
// Closes the ADOPTION-GUIDE §4 gap: "There is no useWebSocket hook
// exported from ./client" (Wave 3 TODO).
//
// What it does:
//   - Opens a WebSocket to `opts.url` with optional `bearer-token-v1`
//     subprotocol carrying `opts.authToken`.
//   - Tracks `connectionState` (idle | connecting | connected | reconnecting
//     | disconnected) and `lastError`.
//   - Captures `sessionToken` + `clientId` from the gateway's
//     `{ type: 'session', ... }` handshake frame.
//   - Reconnects with exponential backoff (capped at `maxReconnectMs`).
//   - Auto-resubscribes to all channels tracked via `subscribe()` after
//     a reconnect.
//   - Exposes `send(message)` for arbitrary frames, plus convenience
//     `subscribe(channel)`, `unsubscribe(channel)`, and
//     `publish(channel, frame)` helpers.
//
// Wire protocol (mirrors GatewayProvider expectations):
//   outbound: { service, action, channel?, ...data }
//   inbound : { type, action?, channel?, ... }
//
// Returns a superset of UseWebSocketReturn — so it drops into existing
// hook plumbing (useYjsDoc / useCRDT / etc.) unchanged.

import { useState, useEffect, useRef, useCallback } from 'react';
import type {
  ConnectionState,
  GatewayError,
  GatewayMessage,
  UseWebSocketReturn,
} from './types';

// -----------------------------------------------------------------------
// Public API
// -----------------------------------------------------------------------

export interface UseWebSocketOptions {
  url: string;
  authToken?: string;
  /** Initial reconnect delay in ms. Default 1000. */
  reconnectMs?: number;
  /** Cap for exponential backoff in ms. Default 30000. */
  maxReconnectMs?: number;
  onMessage?: (message: GatewayMessage) => void;
  onConnect?: () => void;
  onDisconnect?: () => void;
}

/**
 * Return shape — superset of UseWebSocketReturn.
 *
 * The contract type adds `subscribe` / `unsubscribe` / `publish` /
 * convenience `send` so consumers don't have to assemble subscribe
 * frames manually.
 */
export interface UseWebSocketHookReturn extends UseWebSocketReturn {
  /** Send an arbitrary message frame. */
  send: (message: Record<string, unknown>) => void;
  /**
   * Subscribe to a channel. Tracked locally so reconnects re-issue
   * the subscribe automatically. Idempotent.
   */
  subscribe: (channel: string) => void;
  /** Unsubscribe from a channel and stop tracking it. Idempotent. */
  unsubscribe: (channel: string) => void;
  /**
   * Publish a frame onto a channel. Merges `{ channel }` into the
   * payload — caller supplies `service` / `action` / data.
   */
  publish: (channel: string, frame: Record<string, unknown>) => void;
}

// -----------------------------------------------------------------------
// Implementation
// -----------------------------------------------------------------------

const DEFAULT_RECONNECT_MS = 1000;
const DEFAULT_MAX_RECONNECT_MS = 30_000;
const AUTH_SUBPROTOCOL_PREFIX = 'bearer-token-v1';

type WSCtor = typeof WebSocket;

/**
 * Resolve a WebSocket constructor. Falls back to `globalThis.WebSocket`
 * but allows tests to inject one via an attached property.
 */
function getWebSocketCtor(): WSCtor | null {
  const g = globalThis as unknown as { WebSocket?: WSCtor };
  return g.WebSocket ?? null;
}

export function useWebSocket(opts: UseWebSocketOptions): UseWebSocketHookReturn {
  const {
    url,
    authToken,
    reconnectMs = DEFAULT_RECONNECT_MS,
    maxReconnectMs = DEFAULT_MAX_RECONNECT_MS,
    onMessage,
    onConnect,
    onDisconnect,
  } = opts;

  const [connectionState, setConnectionState] = useState<ConnectionState>('idle');
  const [lastError, setLastError] = useState<GatewayError | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  const [currentChannel, setCurrentChannel] = useState<string>('');

  // Stable refs for handlers + retry state — keeps the connect()
  // closure from going stale across reconnects.
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const intentionalCloseRef = useRef(false);
  const channelsRef = useRef<Set<string>>(new Set());
  const onMessageRef = useRef(onMessage);
  const onConnectRef = useRef(onConnect);
  const onDisconnectRef = useRef(onDisconnect);

  // Keep callback refs current without re-triggering connect.
  useEffect(() => {
    onMessageRef.current = onMessage;
  }, [onMessage]);
  useEffect(() => {
    onConnectRef.current = onConnect;
  }, [onConnect]);
  useEffect(() => {
    onDisconnectRef.current = onDisconnect;
  }, [onDisconnect]);

  // --- Send helpers (stable across renders) -----------------------------
  const send = useCallback((message: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== 1 /* OPEN */) {
      // Silent no-op; reconnect logic will catch up.
      return;
    }
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // swallow — connection likely closing
    }
  }, []);

  const sendMessage = useCallback(
    (msg: Record<string, unknown>) => send(msg),
    [send],
  );

  const subscribe = useCallback(
    (channel: string) => {
      channelsRef.current.add(channel);
      send({ service: 'subscribe', action: 'subscribe', channel });
    },
    [send],
  );

  const unsubscribe = useCallback(
    (channel: string) => {
      channelsRef.current.delete(channel);
      send({ service: 'subscribe', action: 'unsubscribe', channel });
    },
    [send],
  );

  const publish = useCallback(
    (channel: string, frame: Record<string, unknown>) => {
      send({ ...frame, channel });
    },
    [send],
  );

  const switchChannel = useCallback((channel: string) => {
    setCurrentChannel(channel);
  }, []);

  // --- Connection lifecycle --------------------------------------------
  // `connect` is defined inside an effect so it captures the latest
  // url/token, but exposed via a ref for `reconnect()` / `disconnect()`.
  const connectFnRef = useRef<() => void>(() => {});
  const disconnectFnRef = useRef<() => void>(() => {});

  useEffect(() => {
    const Ctor = getWebSocketCtor();
    if (!Ctor) {
      setLastError({
        code: 'NO_WEBSOCKET',
        message: 'WebSocket constructor unavailable in this environment',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const clearReconnectTimer = () => {
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };

    const scheduleReconnect = () => {
      const attempt = reconnectAttemptRef.current;
      // Exponential backoff: 1000, 2000, 4000, ... capped at max.
      const delay = Math.min(reconnectMs * Math.pow(2, attempt), maxReconnectMs);
      reconnectAttemptRef.current = attempt + 1;
      setConnectionState('reconnecting');
      clearReconnectTimer();
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        connect();
      }, delay);
    };

    const connect = () => {
      intentionalCloseRef.current = false;
      setConnectionState('connecting');

      let ws: WebSocket;
      try {
        const protocols = authToken
          ? [AUTH_SUBPROTOCOL_PREFIX, authToken]
          : undefined;
        ws = protocols ? new Ctor(url, protocols) : new Ctor(url);
      } catch (err) {
        setLastError({
          code: 'CONSTRUCT_FAILED',
          message: err instanceof Error ? err.message : String(err),
          timestamp: new Date().toISOString(),
        });
        scheduleReconnect();
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        reconnectAttemptRef.current = 0;
        setConnectionState('connected');
        setLastError(null);

        // Auto-resubscribe to tracked channels.
        for (const channel of channelsRef.current) {
          try {
            ws.send(JSON.stringify({
              service: 'subscribe',
              action: 'subscribe',
              channel,
            }));
          } catch {
            // swallow — close handler will pick it up
          }
        }

        try {
          onConnectRef.current?.();
        } catch {
          // user handler errors must not break socket lifecycle
        }
      };

      ws.onmessage = (ev: MessageEvent) => {
        let parsed: GatewayMessage;
        try {
          parsed = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
        } catch {
          return; // ignore unparseable frames
        }

        // Capture session handshake fields.
        if (parsed && parsed.type === 'session') {
          const raw = parsed as Record<string, unknown>;
          if (typeof raw.sessionToken === 'string') {
            setSessionToken(raw.sessionToken);
          }
          if (typeof raw.clientId === 'string') {
            setClientId(raw.clientId);
          }
        }

        // Capture gateway error frames for visibility.
        if (parsed && parsed.type === 'error') {
          const raw = parsed as Record<string, unknown>;
          setLastError({
            code: typeof raw.code === 'string' ? raw.code : 'UNKNOWN',
            message: typeof raw.message === 'string' ? raw.message : 'Gateway error',
            timestamp:
              typeof raw.timestamp === 'string'
                ? raw.timestamp
                : new Date().toISOString(),
          });
        }

        try {
          onMessageRef.current?.(parsed);
        } catch {
          // user handler errors must not break socket lifecycle
        }
      };

      ws.onerror = () => {
        // The 'error' event predates 'close' and carries no useful
        // detail in the browser. Record a generic error and let
        // onclose drive the reconnect.
        setLastError({
          code: 'SOCKET_ERROR',
          message: 'WebSocket error',
          timestamp: new Date().toISOString(),
        });
      };

      ws.onclose = () => {
        wsRef.current = null;
        try {
          onDisconnectRef.current?.();
        } catch {
          // user handler errors must not break socket lifecycle
        }
        if (intentionalCloseRef.current) {
          setConnectionState('disconnected');
          return;
        }
        scheduleReconnect();
      };
    };

    const disconnect = () => {
      intentionalCloseRef.current = true;
      clearReconnectTimer();
      const ws = wsRef.current;
      if (ws) {
        try {
          ws.close();
        } catch {
          // swallow
        }
      }
      wsRef.current = null;
      setConnectionState('disconnected');
    };

    connectFnRef.current = connect;
    disconnectFnRef.current = disconnect;

    connect();

    return () => {
      disconnect();
    };
    // Reconnect when url or auth changes.
  }, [url, authToken, reconnectMs, maxReconnectMs]);

  const disconnect = useCallback(() => {
    disconnectFnRef.current();
  }, []);

  const reconnect = useCallback(() => {
    // Force a fresh attempt — close existing socket, reset backoff.
    reconnectAttemptRef.current = 0;
    const ws = wsRef.current;
    if (ws) {
      try {
        ws.close();
      } catch {
        // swallow
      }
    }
    // If we were intentionally disconnected, kick a new connect.
    intentionalCloseRef.current = false;
    connectFnRef.current();
  }, []);

  return {
    connectionState,
    lastError,
    sessionToken,
    clientId,
    currentChannel,
    switchChannel,
    sendMessage,
    disconnect,
    reconnect,
    send,
    subscribe,
    unsubscribe,
    publish,
  };
}
