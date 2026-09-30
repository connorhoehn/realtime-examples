// e2e/clients/wsClient.ts
//
// Typed WebSocket client for the e2e suite. Wraps the `ws` Node package and
// speaks the gateway's "service+action+data" envelope so scenario tests can:
//   - drive call invites / accepts / declines without a browser
//   - subscribe to presence channels and assert snapshots
//   - assert on specific gateway frames via waitFor(predicate)
//
// Auth: the gateway's auth-middleware accepts JWTs via Sec-WebSocket-Protocol
// using the contract:
//   "bearer-token-v1, <jwt>"
// where the first protocol value is the literal marker and the second is the
// token. We pass it through the standard `ws` `protocols` constructor arg
// (that's how the `ws` package puts the value on the Sec-WebSocket-Protocol
// header). Same shape the FE uses in production.
//
// No reconnection: the e2e suite wants deterministic failures — a dropped
// connection surfaces immediately so the test sees the symptom rather than
// blocking on a retry storm. Tests that need reconnect behaviour should
// instantiate a new WsClient.

import WebSocket from 'ws';
import { mintDevJwt, type DevIdentity } from '../fixtures/identity';
import type { PresenceUser } from './restClient';

// ---------------------------------------------------------------------------
// Wire shapes
// ---------------------------------------------------------------------------

/**
 * Inbound message from the gateway. The envelope is loose because the gateway
 * surfaces several legacy + current frame shapes across services (presence,
 * chat, crdt, call, room, etc). Tests should narrow via predicate.
 */
export interface GatewayMessage {
  type?: string;
  service?: string;
  action?: string;
  channel?: string;
  data?: unknown;
  payload?: unknown;
  error?: unknown;
  code?: string;
  timestamp?: string;
  [key: string]: unknown;
}

/** Payload tests pass to `client.call.invite(...)`. */
export interface CallInvitePayload {
  callId: string;
  lobbyName: string;
  targetUserIds: string[];
  callerId: string;
  callerName?: string;
  [key: string]: unknown;
}

export interface CallAcceptPayload {
  callId: string;
  callerId: string;
  lobbyName: string;
  targetUserIds: string[];
  [key: string]: unknown;
}

export interface CallDeclinePayload {
  callId: string;
  lobbyName: string;
  callerId: string;
  [key: string]: unknown;
}

export interface CallEndPayload {
  callId: string;
  lobbyName: string;
  [key: string]: unknown;
}

export interface CallParticipantStatePayload {
  callId: string;
  lobbyName: string;
  participantId: string;
  displayName: string;
  screenSharing?: boolean;
  cameraOn?: boolean;
  audioOn?: boolean;
  [key: string]: unknown;
}

export interface PresenceSetPayload {
  status: 'online' | 'offline' | 'typing';
  metadata?: Record<string, unknown>;
  channels?: string[];
}

// ---------------------------------------------------------------------------
// Options + factory
// ---------------------------------------------------------------------------

export interface WsClientConnectOptions {
  /** Full ws:// or wss:// URL — e.g. ws://localhost:18080 */
  url: string;
  /** Dev / Cognito ID token. */
  idToken: string;
  /** Caller's stable user id — used by sugar methods that need callerId. */
  userId: string;
  /** Max time to wait for the WS open event (default 10_000). */
  openTimeoutMs?: number;
}

export interface WsClientFromUserOptions {
  url?: string;
  userName: string;
  openTimeoutMs?: number;
}

const DEFAULT_GATEWAY_WS =
  process.env.GATEWAY_WS_URL ?? 'ws://localhost:18080';
const DEFAULT_WAIT_FOR_TIMEOUT_MS = 10_000;
const DEFAULT_OPEN_TIMEOUT_MS = 10_000;

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class WsClient {
  /**
   * Connect to the gateway with a pre-minted JWT.
   *
   * Throws if the WS doesn't open within openTimeoutMs.
   */
  static async connect(opts: WsClientConnectOptions): Promise<WsClient> {
    const openTimeoutMs = opts.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS;

    // The gateway expects the JWT as the SECOND value in the
    // sec-websocket-protocol header, with "bearer-token-v1" as the marker.
    // The `ws` package wires whatever we pass as `protocols` into that
    // header verbatim.
    const ws = new WebSocket(opts.url, ['bearer-token-v1', opts.idToken], {
      handshakeTimeout: openTimeoutMs,
    });

    const client = new WsClient(ws, opts.userId);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `WsClient.connect timeout after ${openTimeoutMs}ms (url=${opts.url})`
          )
        );
        try {
          ws.terminate();
        } catch {
          /* ignore */
        }
      }, openTimeoutMs);

      ws.once('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.once('error', (err: Error) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    return client;
  }

  /**
   * Convenience: mint a dev JWT for the given user name + connect. The
   * common case in tests.
   */
  static async connectAs(opts: WsClientFromUserOptions): Promise<WsClient> {
    const identity: DevIdentity = mintDevJwt(opts.userName);
    return WsClient.connect({
      url: opts.url ?? DEFAULT_GATEWAY_WS,
      idToken: identity.idToken,
      userId: identity.sub,
      openTimeoutMs: opts.openTimeoutMs,
    });
  }

  // ── Instance fields ----------------------------------------------------

  /** Captures every inbound message in order, for waitFor() to scan. */
  private readonly buffer: GatewayMessage[] = [];
  private readonly handlers = new Set<(msg: GatewayMessage) => void>();
  private closed = false;
  /** The dev user's sub (e.g. 'dev-hank'). Public so sugar methods reuse it. */
  readonly userId: string;
  private readonly ws: WebSocket;

  private constructor(ws: WebSocket, userId: string) {
    this.ws = ws;
    this.userId = userId;

    this.ws.on('message', (raw: WebSocket.RawData) => {
      const text = typeof raw === 'string' ? raw : raw.toString('utf8');
      let parsed: GatewayMessage;
      try {
        parsed = JSON.parse(text) as GatewayMessage;
      } catch {
        // Non-JSON frame — surface as a synthetic envelope so tests can
        // still match on raw text if they want.
        parsed = { type: 'raw', data: text };
      }
      this.buffer.push(parsed);
      for (const handler of this.handlers) {
        try {
          handler(parsed);
        } catch {
          // Handler errors are non-fatal to the WS pump.
        }
      }
    });

    this.ws.on('close', () => {
      this.closed = true;
    });
  }

  // ── Generic ------------------------------------------------------------

  /**
   * Send a raw envelope to the gateway.
   *
   * The gateway routes by `service` + `action`; tests can use this for any
   * surface that doesn't have a typed sugar method yet.
   */
  send(service: string, action: string, data: Record<string, unknown> = {}): void {
    if (this.closed) {
      throw new Error('WsClient.send called after close');
    }
    const envelope: Record<string, unknown> = { service, action, ...data };
    this.ws.send(JSON.stringify(envelope));
  }

  /**
   * Register an inbound handler. Returns a disposer.
   *
   * Note: handlers fire AFTER the message has been pushed to the buffer,
   * so any waitFor() racing with the handler can still scan a prior frame.
   */
  onMessage(handler: (msg: GatewayMessage) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  /**
   * Wait until a buffered or future message matches `predicate`. Scans the
   * buffer first (so a frame that arrived before waitFor() was called still
   * resolves), then subscribes to live messages.
   *
   * Throws after timeoutMs (default 10s).
   */
  waitFor(
    predicate: (msg: GatewayMessage) => boolean,
    timeoutMs: number = DEFAULT_WAIT_FOR_TIMEOUT_MS
  ): Promise<GatewayMessage> {
    // Scan the existing buffer first.
    for (const msg of this.buffer) {
      if (predicate(msg)) return Promise.resolve(msg);
    }

    return new Promise<GatewayMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        disposer();
        reject(
          new Error(
            `WsClient.waitFor timed out after ${timeoutMs}ms (no match)`
          )
        );
      }, timeoutMs);

      const disposer = this.onMessage((msg) => {
        if (predicate(msg)) {
          clearTimeout(timer);
          disposer();
          resolve(msg);
        }
      });
    });
  }

  /**
   * Drain the message buffer (e.g. between sub-scenarios). Returns the
   * frames that were buffered so tests can assert on them after-the-fact.
   */
  drain(): GatewayMessage[] {
    const copy = this.buffer.slice();
    this.buffer.length = 0;
    return copy;
  }

  /** Close the WS. Idempotent. */
  async close(): Promise<void> {
    if (this.closed) return;
    return new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      try {
        this.ws.close();
      } catch {
        resolve();
      }
    });
  }

  // ── Chat sugar ---------------------------------------------------------

  chat = {
    /**
     * Send one message and resolve with ITS `sent` ack.
     *
     * `waitFor` scans the whole buffer, so a bare "action === 'sent'"
     * predicate re-matches the FIRST ack forever: every later send resolves
     * at once and the caller races ahead of the store. The ack carries only
     * the server's `messageId`, so correlate in two steps: the sender's own
     * echo (`chat/message`, whose body is unique per call) names the id,
     * then the ack for exactly that id. A store failure comes back as an
     * error frame carrying the same id and rejects.
     */
    sendAndAwaitAck: async (
      channel: string,
      body: string,
      timeoutMs: number = DEFAULT_WAIT_FOR_TIMEOUT_MS,
    ): Promise<{ messageId: string; timestamp?: string }> => {
      const seen = new Set(this.buffer);
      const fresh = (msg: GatewayMessage) => !seen.has(msg);
      this.send('chat', 'send', { channel, message: body });
      const echo = await this.waitFor((msg) => {
        if (!fresh(msg) || msg.type !== 'chat' || msg.action !== 'message' || msg.channel !== channel) return false;
        const m = msg.message as { message?: unknown } | undefined;
        return !!m && m.message === body;
      }, timeoutMs);
      const messageId = String((echo.message as { id?: unknown }).id ?? '');
      if (!messageId) throw new Error(`chat.sendAndAwaitAck: echo for "${body}" carries no id`);
      const ack = await this.waitFor((msg) => {
        if (!fresh(msg)) return false;
        if (msg.type === 'chat' && msg.action === 'sent') return msg.messageId === messageId;
        // The error envelope nests `messageId` differently across gateway
        // versions; the id is a unique string, so a substring match is exact.
        return msg.type === 'error' && JSON.stringify(msg).includes(messageId);
      }, timeoutMs);
      if (ack.action !== 'sent') {
        throw new Error(`chat.sendAndAwaitAck: "${body}" was not stored: ${JSON.stringify(ack)}`);
      }
      return { messageId, timestamp: ack.timestamp as string | undefined };
    },
  };

  // ── Call sugar ---------------------------------------------------------

  call = {
    invite: (payload: CallInvitePayload): void => {
      this.send('call', 'invite', { data: payload });
    },
    accept: (payload: CallAcceptPayload): void => {
      this.send('call', 'accepted', { data: payload });
    },
    decline: (payload: CallDeclinePayload): void => {
      this.send('call', 'declined', { data: payload });
    },
    end: (payload: CallEndPayload): void => {
      this.send('call', 'ended', { data: payload });
    },
    participantState: (payload: CallParticipantStatePayload): void => {
      this.send('call', 'participant-state', { data: payload });
    },
  };

  // ── Presence sugar -----------------------------------------------------

  presence = {
    /**
     * Subscribe to a presence channel and resolve with the snapshot frame.
     * Returns the gateway's `presence:subscribed` reply (normalised).
     */
    subscribe: async (
      channel: string
    ): Promise<{ channel: string; presence: PresenceUser[] }> => {
      this.send('presence', 'subscribe', { channel });
      const reply = await this.waitFor((msg) => {
        const t = String(msg.type ?? '');
        const a = String(msg.action ?? '');
        // Tolerate both "presence:subscribed" and {service:'presence', action:'subscribed'}.
        const matchesType = t === 'presence:subscribed' || t === 'presence';
        const matchesAction = a === 'subscribed';
        const matchesChannel =
          msg.channel === channel ||
          (msg.data as Record<string, unknown> | undefined)?.channel === channel;
        return (matchesType || matchesAction) && (matchesChannel || !msg.channel);
      });
      const data = (reply.data ?? reply) as {
        channel?: string;
        presence?: PresenceUser[];
        users?: PresenceUser[];
      };
      return {
        channel: data.channel ?? channel,
        presence: data.presence ?? data.users ?? [],
      };
    },
    /**
     * Broadcast a presence update. Maps to the gateway's
     * `service: 'presence', action: 'set'` frame.
     */
    set: (opts: PresenceSetPayload): void => {
      this.send('presence', 'set', {
        status: opts.status,
        ...(opts.metadata !== undefined ? { metadata: opts.metadata } : {}),
        ...(opts.channels !== undefined ? { channels: opts.channels } : {}),
      });
    },
    /**
     * Heartbeat — keeps the user listed in the channel roster. Tests
     * usually don't need this directly (the FE does it on a 30s interval)
     * but it's exposed for liveness-style assertions.
     */
    heartbeat: (channel: string): void => {
      this.send('presence', 'heartbeat', {
        channels: [channel],
      });
    },
  };

  // ── Room sugar ---------------------------------------------------------

  room = {
    /**
     * Subscribe to the room-index stream. Resolves with the initial delta
     * snapshot so the caller can seed local state.
     */
    subscribeIndex: async (): Promise<{ deltas: unknown[] }> => {
      this.send('room', 'subscribeIndex', {});
      const reply = await this.waitFor((msg) => {
        const a = String(msg.action ?? '');
        const t = String(msg.type ?? '');
        return (
          a === 'indexSnapshot' ||
          t === 'room:indexSnapshot' ||
          t === 'room:index'
        );
      });
      const data = (reply.data ?? reply) as { deltas?: unknown[] };
      return { deltas: data.deltas ?? [] };
    },
    /**
     * Subscribe to per-room updates. Fire-and-forget — listen with
     * `onMessage` / `waitFor` for the snapshot + subsequent deltas.
     */
    subscribeSlug: (slug: string): void => {
      this.send('room', 'subscribe', { slug });
    },
    /**
     * Drive a room member-joined event. This is the WS path that
     * actually bumps `room_member_joined_total` (the REST /join endpoint
     * mints a token but doesn't itself record the metric).
     */
    join: (opts: { slug: string; participantId?: string; displayName?: string }): void => {
      this.send('room', 'join', {
        slug: opts.slug,
        ...(opts.participantId ? { participantId: opts.participantId } : {}),
        ...(opts.displayName ? { displayName: opts.displayName } : {}),
      });
    },
  };
}
