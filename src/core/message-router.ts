// core/message-router.ts

import { ValidationError, MessageValidator } from '../validators/message-validator';
import RateLimiter from '../middleware/rate-limiter';
import { MAX_PAYLOAD_SIZE_BYTES, MAX_WS_FRAME_BYTES } from '../config/constants';
import { isOwnershipRoutingEnabled } from '../cluster/cluster-bootstrap';
import {
  BROADCAST_BATCH_SIZE,
  EGRESS_SHED_WATERMARK_BYTES,
  EGRESS_SHEDDABLE_FRAME_TYPES,
} from '../config/constants';
import { FanoutCoalescer } from './fanout-coalescer';
import { routerChannelDenial } from '../middleware/router-channel-access';
import { OwnerSendHandoff, HandoffFrame } from './owner-send-handoff';
import {
  SendAdmissionController,
  classifyAdmissionFrame,
} from './send-admission';
import {
  createInboundMessageValidator,
  resolveInboundValidationMode,
} from '../observability/inbound-message-validator';
import {
  buildChannelMessageEnvelope,
  channelMessageRedisChannel,
  channelMessageEnvelopeSchema,
  buildDirectMessageEnvelope,
  directMessageRedisChannel,
  buildBroadcastEnvelope,
  broadcastRedisChannel,
  decodeDirectMessageEnvelope,
  decodeBroadcastEnvelope,
  decodeChannelMessageEnvelope,
} from '@connorhoehn/event-catalog';
// wave20-d1: operation timeout wrapper for critical async paths (Redis publish).
// Uses require() so CommonJS module resolution path in tsconfig.server.json
// can find it without needing full NodeNext exports-map support.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { withOperationTimeout, PeriodicSweep, withSpan } = require('distributed-core') as {
  withOperationTimeout: <T>(fn: (signal: AbortSignal) => Promise<T>, timeoutMs: number) => Promise<T>;
  PeriodicSweep: new (opts: {
    intervalMs: number;
    fn: () => void | Promise<void>;
    runOnStart?: boolean;
    onError?: (err: unknown) => void;
  }) => { start(): void; stop(): Promise<void> };
  withSpan: <T>(
    name: string,
    attrs: Record<string, string | number | boolean>,
    fn: (span: { setAttribute: (k: string, v: string | number | boolean) => void }) => T | Promise<T>,
    opts?: { tracerName?: string },
  ) => Promise<T>;
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { wsSend } = require('distributed-core/transport') as {
  wsSend: (ws: import('ws'), data: string) => void;
};
// Timeout constants for Redis publish operations (wave20-d1).
const REDIS_PUBLISH_TIMEOUT_MS = 5_000;
const REDIS_SUBSCRIBE_TIMEOUT_MS = 5_000;
// wave19-b2: JSON schema validator for inbound frame warn-mode validation.
// JsonSchemaValidator is a lightweight validator (ajv when available, hand-rolled
// fallback otherwise) that does NOT add a mandatory ajv peer-dep.
// Use require() so the CommonJS module resolution path in tsconfig.server.json
// can find it without needing full NodeNext exports-map support.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { JsonSchemaValidator } = require('distributed-core/messaging-queue') as { JsonSchemaValidator: new () => { validate(schema: unknown, payload: unknown): { ok: boolean; errors?: readonly { path: string; message: string }[] } } };

/**
 * Handles intelligent message routing in a distributed WebSocket system
 * Routes messages only to nodes that have clients subscribed to specific channels
 */
// ---- channelSequences eviction tunables (E2 follow-up) -------------------
// A node that ONLY publishes to a channel (never subscribes locally) calls
// getNextSequence(channel) on every broadcast but never reaches the
// subscriber-side cleanup path in unsubscribeFromChannel /
// unsubscribeFromRedisChannel. Without a sweeper the Map would grow
// unbounded across the lifetime of an ephemeral-channel-heavy workload.
//
// We sweep on a fixed interval and evict any entry whose last-touch
// timestamp is older than CHANNEL_SEQUENCES_TTL_MS *and* is NOT currently
// in `subscribedChannels`. The locally-subscribed guard means the sweeper
// is a no-op for the subscriber-side flow (which already cleans up
// proactively) and only fires on the send-only leak vector. Sequence
// numbers reset to 1 after eviction; this is acceptable because the
// receiving side performs gap detection per (channel, fromNode) pair and
// already tolerates publisher restarts (which also reset to 1).
const CHANNEL_SEQUENCES_TTL_MS = 5 * 60 * 1000; // 5 min idle TTL
const CHANNEL_SEQUENCES_SWEEP_INTERVAL_MS = 60 * 1000; // sweep every 60s

// ---- audit #15 (sev-3): cluster-wide monotonic channel sequences ---------
// At N>1 each node had its own in-memory `channelSequences` Map, so two
// nodes broadcasting on the same channel emitted overlapping sequence
// numbers — clients with reordering buffers saw duplicates. The fix is
// `INCR channel:seq:<channel>` against Redis (atomic, cluster-wide).
//
// REDIS_SEQ_INCR_TIMEOUT_MS: bounded so a Redis spike (or transient
// unavailability not yet caught by the health-monitor) can't stall the
// publish path. INCR is ~sub-millisecond in steady-state; this timeout
// is the spike circuit-breaker. On expiry we degrade to the in-memory
// counter for this process and warn-log once.
//
// REDIS_SEQ_TTL_SECONDS: idle TTL for the Redis key so channels that
// go quiet eventually evict from Redis as well as from the per-node
// write-through cache (which the periodic sweeper handles separately).
const REDIS_SEQ_INCR_TIMEOUT_MS = 50;
const REDIS_SEQ_TTL_SECONDS = 60 * 60; // 1h
const REDIS_SEQ_DEGRADED_RETRY_MS = 30_000;
const REDIS_SEQ_KEY_PREFIX = 'channel:seq:';
// NFR #110: when a node finds the Redis counter at or below its own
// high-water mark (the key was lost), the heal must be ONE atomic step
// cluster-wide: raise the key to the floor only if it is still below it,
// then INCR. Two nodes healing at once each get a distinct number above the
// floor; the plain `SET key floor+1` both would otherwise write handed
// them the same sequence. EVAL, not EVALSHA: tolerant to SCRIPT FLUSH.
const REDIS_SEQ_FLOOR_INCR_LUA = [
  "local cur = tonumber(redis.call('GET', KEYS[1]) or '0')",
  'local floor = tonumber(ARGV[1])',
  "if cur < floor then redis.call('SET', KEYS[1], floor) end",
  "local v = redis.call('INCR', KEYS[1])",
  "redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))",
  'return v',
].join('\n');

// ---- Lane 2: cross-node clientId↔userId mirror topic ---------------------
// Single dedicated Redis pub/sub channel for every node to learn about
// authenticated client connects/disconnects on peer nodes. Keeps the sync
// `getUserIdForClient(clientId)` lookup cross-node-aware without forcing
// callers (CallService.handleCallEvent for `accepted` sibling-tab fan-out)
// to switch to an async-aware contract.
const USER_CLIENT_TOPIC = 'websocket:user-client:mirror';

// ---- PR-W1.4: per-channel-class owner-routing predicate ------------------
// Channel-class allowlist for owner-aware routing. Only channels whose name
// starts with one of these prefixes get routed through
// RoomOwnershipService.getOwner — chat/doc/call rooms benefit from
// owner-pinned fan-out because the owner node holds the canonical state
// (chat history cursor, CRDT snapshot anchor, call session metadata).
//
// Channel classes NOT in this list — notably presence:*, cursor:*, and
// reactions:* — are inherently broadcast-shaped: there is no canonical
// "owner of presence" to pin reads to; every interested subscriber gets
// the same fan-out either way. Routing them through the owner-aware path
// would just add a hash-lookup hop for zero benefit. They stay on the
// Redis pub/sub path even when WSG_ENABLE_OWNERSHIP_ROUTING is on.
//
// At N=1 every match still resolves locally (no peer-send), so this flip
// is observable only when N>1 ships. See .agent/MULTI-NODE-DESIGN.md §3
// for the full rationale.
//
// IMPORTANT — scope of this gate (PR-W2.9 + PR-W2.10 follow-up, 2026-05-28):
// OWNER_ROUTED_PREFIXES only governs the OUTBOUND fan-out (`sendToChannel`).
// It does NOT route inbound WS service actions through the owner — e.g. a
// `chat send` frame still triggers `ChatService.handleSendMessage` on the
// receiving node, which calls `chatStore.putMessage` BEFORE the broadcast
// hits this owner gate. Similarly, `crdt update` applies the Y.js update
// to the receiver's local `state.ydoc` and writes the post-apply state to
// the Redis hot cache, both BEFORE the broadcast.
//
// Persistence leaks from those WS handlers are closed at the adapter layer:
//   - ChatStore writes  → OwnershipGatedChatStore  (PR-W2.9, 2026-05-28)
//   - CRDT snapshots    → OwnershipGatedSnapshotStore (PR-W2.2)
//   - CRDT hot cache    → OwnershipGatedHotCache    (PR-W2.10, 2026-05-28)
//
// In-memory `state.ydoc` apply on the receiving node is intentional — every
// node mirrors the doc as a local read cache; the durable + hot writes are
// gated so the source-of-truth replica is the owner.
const OWNER_ROUTED_PREFIXES: readonly string[] = ['chat:', 'doc:', 'call:'];

function isOwnerRoutedChannel(channel: string): boolean {
  if (typeof channel !== 'string' || channel.length === 0) return false;
  for (const prefix of OWNER_ROUTED_PREFIXES) {
    if (channel.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * Observability gap (SLO2) — extract the sender send-timestamp (ms epoch)
 * from an outbound presence/cursor frame, or null when absent.
 *
 * The swarm stamps metadata.t at send time; on the delivered frame it lives at
 *   presence:  message.presence.metadata.t
 *   cursor:    message.cursor.metadata.t
 * We deliberately ONLY look at these two latest-wins frame families (the same
 * closed set the egress shedder/coalescer touch) so the read is bounded and
 * the lossless hot path (chat/crdt/call/session/error) does zero extra work.
 * Returns null for any non-numeric / missing timestamp so the caller skips the
 * observe entirely — no allocation, no histogram churn on frames without it.
 */
function _extractSenderTimestamp(message: any): number | null {
  if (message === null || typeof message !== 'object') return null;
  let meta: any;
  const type = (message as any).type;
  if (type === 'presence') {
    const p = (message as any).presence;
    meta = p && typeof p === 'object' ? p.metadata : undefined;
  } else if (type === 'cursor') {
    const c = (message as any).cursor;
    meta = c && typeof c === 'object' ? c.metadata : undefined;
  } else {
    return null;
  }
  if (!meta || typeof meta !== 'object') return null;
  const t = meta.t;
  return typeof t === 'number' && Number.isFinite(t) ? t : null;
}

const DEFAULT_MAX_CHANNELS_PER_CLIENT = 200;

/** The explicit option, else WS_MAX_CHANNELS_PER_SOCKET, else 200. */
function resolveMaxChannelsPerClient(explicit?: number, env: Record<string, string | undefined> = process.env): number {
  if (Number.isInteger(explicit) && (explicit as number) > 0) return explicit as number;
  const n = Number(env.WS_MAX_CHANNELS_PER_SOCKET);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_CHANNELS_PER_CLIENT;
}

class MessageRouter {
  nodeManager: any;
  redisPublisher: any;
  redisSubscriber: any;
  logger: any;
  sessionService: any;
  validator: MessageValidator;
  rateLimiter: any;
  localClients: Map<string, any>;
  /** Cap on channels one socket may hold (WS_MAX_CHANNELS_PER_SOCKET, default 200). */
  _maxChannelsPerClient: number;
  subscribedChannels: Set<string>;
  // Channels for which a subscribe was attempted but did NOT succeed
  // (Redis was unavailable, or the subscribe call itself failed/timed
  // out). Kept distinct from subscribedChannels so `has(channel)` never
  // reports a false "already subscribed". Re-driven by
  // _redrivePendingChannelSubscriptions() when redisSubscriber emits
  // 'ready'. See subscribeToRedisChannel().
  pendingChannels: Set<string>;
  channelSequences: Map<string, number>;
  channelSequenceLastTouch: Map<string, number>;
  _channelSequencesTtlMs: number;
  _channelSequencesSweepIntervalMs: number;
  // audit #15 (sev-3): cluster-wide INCR knobs. `_clusterSize` defaults
  // to 1 so single-node deployments + every existing test (which never
  // passes the new option) bypass the Redis path entirely. Flips to >=2
  // wire on the Redis `INCR channel:seq:<channel>` cross-node monotonic
  // path; see getNextSequenceAsync().
  _clusterSize: number;
  // Sticky for the process lifetime once the Redis INCR path fails for
  // any reason — subsequent calls skip the Redis attempt and use the
  // in-memory counter. Reset on the publisher's `ready` event.
  _seqRedisDegraded: boolean;
  _seqRedisRetryAt: number;
  // Wave 8 Phase 1: was `ReturnType<typeof setInterval> | null`; swapped to DC's
  // PeriodicSweep primitive which provides overlap protection + unref + try/catch
  // internally. The field name + null sentinel are preserved so existing tests
  // that assert `not.toBeNull()` / `toBeNull()` / ref-identity continue to work.
  _channelSequencesSweepTimer: { start(): void; stop(): Promise<void> } | null;
  redisAvailable: boolean;
  messageTypes: {
    DIRECT_MESSAGE: string;
    BROADCAST: string;
    CHANNEL_MESSAGE: string;
    PRESENCE_UPDATE: string;
    CURSOR_UPDATE: string;
  };
  channelMessageInterceptors: Map<string, (channel: string, message: any, fromNode: any) => void>;
  peerMessaging: any;
  _peerMessageUnsubs: Map<string, any>;
  _roomOwnershipService: any;
  _roomOwnershipServiceCached: any;
  _pendingUnregisters: Map<string, Promise<void>>;
  _eventCatalog: any;
  _catalogDeclaredEvents: Set<string> | null;
  _catalogValidationMode: 'off' | 'warn' | 'strict' | null;
  _catalogValidationMetrics: {
    checks: number;
    misses: number;
    ok: number;
    warned: number;
    thrown: number;
  };
  _inboundValidator: any;
  // ---- E4: inbound WS message type validation against event-catalog -------
  // Predicate built once in attachEventCatalog() from the catalog registry
  // snapshot. Checks message.service (the inbound "type") against declared
  // events. Mode controlled by EVENT_CATALOG_INBOUND_VALIDATION env var.
  _inboundTypeValidator: ((messageType: string) => boolean) | null;
  // ---- wave20-c1: outbound signal payload validation ----------------------
  // Pre-loaded schemas from all registered EventDeclarations that carry a
  // non-empty `schema` field. Populated at attachEventCatalog() time.
  // Key: declaration.name  Value: declaration.schema
  _declarationSchemas: Map<string, Record<string, unknown>>;
  // Dedicated JsonSchemaValidator for outbound payload validation. Uses
  // schema-direct API (validate(schema, payload)) so no separate "register by
  // name" step is needed; schemas are stored in _declarationSchemas above.
  _payloadValidator: any;
  // Metrics for the payload validation path (separate from the catalog frame
  // validation counters already tracked in _catalogValidationMetrics).
  _payloadValidationMetrics: {
    checks: number;
    schemaNotFound: number;
    ok: number;
    warned: number;
    thrown: number;
  };
  // DC v0.34.0: RedisPubSubManager abstraction for node-to-node pub/sub.
  // When present, publish() and subscribe() are routed through the manager
  // instead of raw redis clients. Falls back to raw redis if null (standalone
  // mode or tests that don't wire it).
  pubSub: any;
  // subscription IDs returned by pubSub.subscribe(); used for unsubscribe.
  _pubSubSubscriptionIds: Map<string, string>;
  // DC v0.36.0 ControlPlaneChannel: dynamic per-channel config pushed by the
  // operator via RealtimeChannel CRDs. Keyed by channel name.
  // Supplements (never replaces) static channel handling — unknown channels
  // always get null and fall through to existing defaults.
  _channelConfigs: Map<string, import('../control-plane/types').RealtimeChannelConfig>;
  // Lane 2: cross-node clientId → userId mirror. Populated from local
  // registrations + a cluster-wide pub/sub fan-out so any node can
  // resolve any client's authed userId synchronously. See constructor
  // for the why; see _publishUserClientChange + handleUserClientEvent
  // for the wiring.
  _userIdMirror: Map<string, string>;
  // B1 (WSG_COALESCE_FANOUT): flag-gated presence/cursor outbound
  // coalescer. Always constructed; offer() returns false (passthrough)
  // when the flag is off or the frame type is not coalescible.
  _fanoutCoalescer: FanoutCoalescer;
  // B2 (WSG_HINTED_HANDOFF): flag-gated queue-and-replay for owner-routed
  // peer-send failures. Always constructed; with the flag off every
  // method short-circuits and the failure path stays immediate broadcast.
  _ownerSendHandoff: OwnerSendHandoff;
  // EKS finding #12 (WSG_EGRESS_SHEDDING): flag-gated latest-wins frame
  // shedding at the per-client socket egress funnel. Resolved ONCE at
  // construction (like B1/B2) so the hot send path reads a plain boolean,
  // never process.env. When false, sendToLocalClient is byte-identical to
  // its pre-flag behaviour.
  _egressSheddingEnabled: boolean;
  // Per-client socket send-buffer watermark (bytes). A sheddable frame whose
  // target socket already has more than this queued in ws.bufferedAmount is
  // dropped instead of written. Resolved at construction from
  // WSG_EGRESS_SHED_WATERMARK_BYTES, default EGRESS_SHED_WATERMARK_BYTES.
  _egressShedWatermarkBytes: number;
  // EKS finding #15 (WSG_SEND_ADMISSION): node-wide aggregate send-admission
  // for LOSSLESS inbound publishes (chat send + crdt update). Always
  // constructed; resolves the flag ONCE at construction (like B1/B2/egress).
  // When the flag is off, shouldAdmit() returns an admit verdict with zero
  // state mutation so validateAndRateLimit is byte-identical to pre-flag.
  _sendAdmission: SendAdmissionController;

  constructor(
    nodeManager: any,
    redisPublisher: any,
    redisSubscriber: any,
    logger: any,
    sessionService: any = null,
    pubSub: any = null,
    options: { clusterSize?: number; maxChannelsPerClient?: number } = {},
  ) {
    this.nodeManager = nodeManager;
    this.redisPublisher = redisPublisher;
    this.redisSubscriber = redisSubscriber;
    this.logger = logger;
    this.sessionService = sessionService; // Optional session service for subscription tracking
    this.pubSub = pubSub; // DC v0.34.0 RedisPubSubManager (optional)
    this._pubSubSubscriptionIds = new Map(); // topic -> subscriptionId for pubSub.unsubscribe()
    this._channelConfigs = new Map(); // DC v0.36.0: channel name -> operator-pushed RealtimeChannelConfig
    this.validator = new MessageValidator();
    // audit #15 (sev-3): cluster-wide INCR config. clusterSize<=1 OR no
    // redisPublisher → in-memory fast path verbatim. Mirrors the gate
    // RateLimiter.isRedisBacked() uses (PR-W2.5). Computed here (rather than
    // below, where it previously lived) so it exists before the RateLimiter
    // below is constructed — F18(a): the limiter needs this same value to
    // enable its own cross-node Redis path.
    this._clusterSize = Number.isFinite(options.clusterSize as number)
        && (options.clusterSize as number) >= 1
            ? Math.floor(options.clusterSize as number)
            : 1;
    // F18(a): previously `new RateLimiter(logger)` — the Redis client and
    // cluster size were never passed, so the per-user cap was enforced only
    // per-node (effectively 60×N across N nodes) instead of cluster-wide.
    this.rateLimiter = new RateLimiter(logger, {
      redisClient: redisPublisher,
      clusterSize: () => this._fleetSize(),
    });
    this.localClients = new Map(); // clientId -> WebSocket connection
    this._maxChannelsPerClient = resolveMaxChannelsPerClient(options.maxChannelsPerClient);
    this.subscribedChannels = new Set();
    this.pendingChannels = new Set(); // channel -> deferred/failed subscribe attempt, awaiting redrive
    this.channelSequences = new Map(); // channel -> monotonic sequence counter
    // Last touch timestamp (ms) per channel for the send-only eviction
    // sweeper. Written on every getNextSequence() call; read by
    // _sweepIdleChannelSequences().
    this.channelSequenceLastTouch = new Map(); // channel -> epoch ms
    this._channelSequencesTtlMs = CHANNEL_SEQUENCES_TTL_MS;
    this._channelSequencesSweepIntervalMs = CHANNEL_SEQUENCES_SWEEP_INTERVAL_MS;
    this._channelSequencesSweepTimer = null;
    this._seqRedisDegraded = false;
    this._seqRedisRetryAt = 0;

    // Redis health tracking
    this.redisAvailable = true; // Assume Redis is available initially

    // Message types for node-to-node communication
    this.messageTypes = {
      DIRECT_MESSAGE: 'direct_message',
      BROADCAST: 'broadcast',
      CHANNEL_MESSAGE: 'channel_message',
      PRESENCE_UPDATE: 'presence_update',
      CURSOR_UPDATE: 'cursor_update',
    };

    // Interceptors called when a remote channel message is received via Redis pub/sub.
    // Map of callback functions keyed by a label: (channel, message, fromNode) => void
    this.channelMessageInterceptors = new Map();

    // ---- DC-PIPELINE-7 receive side ----------------------------------
    // PeerMessaging instance (attached post-bootstrap via attachPeerMessaging).
    // When wired, every locally-subscribed channel also gets an exact-match
    // `wsg.channel.<channel>` handler so peer-addressed envelopes from
    // other nodes fan out locally instead of being silently auto-acked.
    // PeerMessaging.onPeerMessage is exact-match only (no wildcards), so
    // handlers are registered per-channel as channels are subscribed.
    this.peerMessaging = null;
    // channel -> Unsubscribe fn returned by peerMessaging.onPeerMessage
    this._peerMessageUnsubs = new Map();

    // ---- R5 #3: DI seam for RoomOwnershipService --------------------
    // Preferred path: server/cluster bootstrap calls
    // attachRoomOwnership(svc) once the gateway cluster is up. The
    // hot path in sendToChannel() then reads `this._roomOwnershipService`
    // directly (no `require()` and no transitive cluster bootstrap).
    //
    // Backward-compat: if attachRoomOwnership() was never called (older
    // bootstrap paths, tests that flip WSG_ENABLE_OWNERSHIP_ROUTING
    // without wiring DI), the lazy-require fallback at the bottom of
    // sendToChannel() still kicks in and memoizes the singleton on
    // `_roomOwnershipServiceCached` exactly as before.
    this._roomOwnershipService = null;

    // ---- R2 bug #6: deferred dead-socket cleanups -------------------
    // Tracks in-flight `unregisterLocalClient` promises that were
    // scheduled via setImmediate from `sendToLocalClient`'s catch
    // branch. Coalesces concurrent failures for the same clientId onto
    // a single pending cleanup so K dead-socket failures during one
    // broadcast produce K cleanups, not K^2. Drained on shutdown via
    // `drainPendingUnregisters()`.
    this._pendingUnregisters = new Map(); // clientId -> Promise<void>

    // ---- wave4-gw-6: EventCatalog wiring ----------------------------
    this._eventCatalog = null;
    this._catalogDeclaredEvents = null; // Set<string> of declared event names
    this._catalogValidationMode = null; // 'off' | 'warn' | 'strict' — resolved on attach
    this._catalogValidationMetrics = {
      checks: 0,
      misses: 0, // undeclared event-name lookups
      ok: 0,
      warned: 0,
      thrown: 0,
    };

    // ---- wave19-b2: inbound frame warn-mode validation --------------
    // Initialized once; validates frames that carry type:'channel_message'
    // (the Redis pub/sub envelope shape) against the canonical JSON schema.
    // Warn-only — never rejects; purpose is drift detection.
    this._inboundValidator = new JsonSchemaValidator();

    // ---- E4: inbound WS message type validation against event-catalog ------
    // Wired in attachEventCatalog(); null until the catalog is ready.
    this._inboundTypeValidator = null;

    // ---- wave20-c1: outbound signal payload validation --------------
    // Pre-loaded at attachEventCatalog() time from declaration.schema fields.
    // Zero-cost when the catalog is not attached.
    this._declarationSchemas = new Map();
    this._payloadValidator = new JsonSchemaValidator();
    this._payloadValidationMetrics = {
      checks: 0,
      schemaNotFound: 0, // event had no schema or was not declared
      ok: 0,
      warned: 0,
      thrown: 0,
    };

    // ---- Lane 2: cross-node clientId → userId mirror -----------------
    // CallService needs a synchronous `getUserIdForClient(clientId)` for
    // sibling-tab `accepted` fan-out (so OTHER tabs of the accepter stop
    // ringing). Local lookups hit `localClients.get(clientId)?.metadata`
    // and were the original implementation. That broke across nodes —
    // when the accepter was on node A and their other tabs on node B,
    // node A's lookup returned null and node B's tabs never got the
    // dismiss. This mirror is populated by a small pub/sub fan-out
    // (`USER_CLIENT_TOPIC`) so every node has a fast in-memory view of
    // every authenticated {clientId → userId} in the cluster.
    this._userIdMirror = new Map();

    // ---- B1: presence/cursor fan-out coalescer (WSG_COALESCE_FANOUT) -
    // Dispatch re-enters sendToChannel with skipCoalesce so the flushed
    // frame takes the normal authz/owner-routing/Redis path exactly once.
    this._fanoutCoalescer = new FanoutCoalescer({
      dispatch: (channel: string, message: any, excludeClientId: string | null) =>
        this.sendToChannel(channel, message, excludeClientId, { skipCoalesce: true }),
      logger,
    });

    // ---- B2: owner-send hinted handoff (WSG_HINTED_HANDOFF) ----------
    // Failed owner-routed peer-sends queue here instead of degrading to
    // full-cluster broadcast. Callbacks resolve the ownership service /
    // PeerMessaging at replay time (not construction) because both are
    // attached post-bootstrap.
    this._ownerSendHandoff = new OwnerSendHandoff({
      resolveOwner: (channel: string) => {
        const svc: any = this._roomOwnershipService || this._roomOwnershipServiceCached;
        if (!svc || !svc.isEnabled || !svc.isEnabled()) return null;
        const ownership = svc.getOwner(channel);
        return ownership && ownership.ownerId ? ownership.ownerId : null;
      },
      replaySend: async (peerId: string, frame: HandoffFrame) => {
        const svc: any = this._roomOwnershipService || this._roomOwnershipServiceCached;
        const pm = svc && svc.getPeerMessaging && svc.getPeerMessaging();
        if (!pm || typeof pm.sendToPeer !== 'function') {
          throw new Error('peer messaging unavailable');
        }
        // Rebuild the envelope with the ORIGINAL seq so the receiver's
        // per-(channel, fromNode) gap detection sees publish order.
        const peerPayload = buildChannelMessageEnvelope({
          channel: frame.channel,
          message: frame.message,
          fromNode: this.nodeManager.nodeId,
          seq: frame.seq,
          excludeClientId: frame.excludeClientId,
        });
        await pm.sendToPeer(
          peerId,
          `wsg.channel.${frame.channel}`,
          peerPayload,
          { deliverySemantics: 'at-least-once' },
        );
      },
      broadcastFallback: (frame: HandoffFrame, reason: string) =>
        this._broadcastHandoffFrame(frame, reason),
      logger,
    });

    // ---- EKS finding #12: egress load shedding (WSG_EGRESS_SHEDDING) ----
    // Resolve-at-construction like B1/B2: read env ONCE so the hot send path
    // (sendToLocalClient, called once per recipient per frame) never touches
    // process.env. Default OFF — flag off ⇒ byte-identical send behaviour.
    this._egressSheddingEnabled = process.env.WSG_EGRESS_SHEDDING === 'true';
    const _watermarkRaw = Number(process.env.WSG_EGRESS_SHED_WATERMARK_BYTES);
    this._egressShedWatermarkBytes =
      Number.isFinite(_watermarkRaw) && _watermarkRaw > 0
        ? Math.floor(_watermarkRaw)
        : EGRESS_SHED_WATERMARK_BYTES;
    if (this._egressSheddingEnabled && logger && typeof logger.info === 'function') {
      logger.info('Egress load shedding ENABLED', {
        watermarkBytes: this._egressShedWatermarkBytes,
        sheddableTypes: Array.from(EGRESS_SHEDDABLE_FRAME_TYPES),
      });
    }

    // ---- EKS finding #15: aggregate send-admission (WSG_SEND_ADMISSION) ----
    // Node-wide token bucket over LOSSLESS inbound publishes (chat send +
    // crdt update). Always constructed; resolves the flag + rate + burst ONCE
    // at construction. When the flag is off the controller's shouldAdmit() is
    // a zero-mutation admit, so validateAndRateLimit is byte-identical.
    this._sendAdmission = new SendAdmissionController({ logger });

    this.setupRedisHealthMonitoring();
    this.setupNodeMessageHandlers();
    this._startChannelSequencesSweeper();
  }

  /**
   * Start the periodic sweeper that purges idle channelSequences entries
   * for send-only channels (E2 follow-up). Idempotent — calling twice is
   * a no-op. The timer is unref()'d so it never blocks process exit.
   *
   * Wave 8 Phase 1: backed by DC's `PeriodicSweep` primitive which provides
   * overlap protection (a tick that starts while the previous is in flight
   * is skipped), unref'd timer, and an onError callback. The wrapping
   * instance is stored on `_channelSequencesSweepTimer` to preserve the
   * idempotence + ref-identity contract observed by existing unit tests.
   */
  _startChannelSequencesSweeper(): void {
    if (this._channelSequencesSweepTimer) return;
    const sweep = new PeriodicSweep({
      intervalMs: this._channelSequencesSweepIntervalMs,
      fn: () => { this._sweepIdleChannelSequences(); },
      // Match prior `setInterval` semantics — first tick fires after one
      // interval, not on construction.
      runOnStart: false,
      onError: (err: unknown) => {
        const msg = err && (err as any).message;
        this.logger.warn && this.logger.warn(
          'channelSequences sweeper error',
          { error: msg },
        );
      },
    });
    sweep.start();
    this._channelSequencesSweepTimer = sweep;
  }

  /**
   * Evict channelSequences entries that have been idle longer than the
   * configured TTL AND are not currently in subscribedChannels (so we
   * never drop counters for channels we're actively serving — those are
   * already cleaned up proactively by unsubscribeFromChannel).
   *
   * Exposed (underscore-prefixed) so tests can drive it deterministically
   * without waiting for the interval timer.
   *
   * @returns number of entries evicted
   */
  _sweepIdleChannelSequences(now = Date.now()): number {
    const ttl = this._channelSequencesTtlMs;
    let evicted = 0;
    for (const [channel, lastTouch] of this.channelSequenceLastTouch) {
      if (this.subscribedChannels.has(channel)) continue;
      if ((now - lastTouch) < ttl) continue;
      this.channelSequences.delete(channel);
      this.channelSequenceLastTouch.delete(channel);
      evicted++;
    }
    if (evicted > 0) {
      this.logger.debug && this.logger.debug(
        `channelSequences sweeper evicted ${evicted} send-only entries`,
      );
    }
    return evicted;
  }

  /**
   * Register a callback to be invoked when a remote channel message arrives via Redis pub/sub.
   * Useful for services that need to apply remote updates to local state (e.g. CRDT Y.Doc sync).
   * @param label - Unique label for the interceptor
   * @param callback - (channel, message, fromNode) => void
   */
  onRemoteChannelMessage(label: string, callback: (channel: string, message: any, fromNode: any) => void): void {
    this.channelMessageInterceptors.set(label, callback);
  }

  /**
   * Register a local WebSocket connection
   */
  registerLocalClient(clientId: string, ws: any, metadata: any = {}): void {
    this.localClients.set(clientId, {
      ws,
      metadata,
      channels: new Set(),
      joinedAt: new Date(),
    });

    // Register with node manager
    this.nodeManager.registerClient(clientId, metadata);

    // Cross-node userId → clientId index. Authenticated connections carry
    // `metadata.userContext.userId`; anonymous connections skip the index
    // entirely (they cannot be targeted by userId routing anyway). Best-effort
    // — failures are swallowed inside addUserClient so a Redis blip cannot
    // break a connect.
    const userId = metadata && metadata.userContext && metadata.userContext.userId;
    if (typeof userId === 'string' && userId.length > 0
        && typeof this.nodeManager.addUserClient === 'function') {
      // Fire-and-forget — the call is best-effort and we don't want to make
      // registerLocalClient async (it would cascade into server.ts boot path).
      void this.nodeManager.addUserClient(userId, clientId);
      // Lane 2: populate the local-side mirror immediately + publish to
      // peers so their mirrors see this client too. Keeps the sync
      // `getUserIdForClient(clientId)` lookup cross-node-aware.
      this._userIdMirror.set(clientId, userId);
      void this._publishUserClientChange('add', clientId, userId);
    }

    this.logger.debug('Registered local client', { clientId });
  }

  /**
   * Get client data including userContext
   */
  getClientData(clientId: string): any {
    const client = this.localClients.get(clientId);
    if (!client) {
      return null;
    }
    return {
      clientId,
      metadata: client.metadata,
      userContext: client.metadata.userContext,
      channels: Array.from(client.channels),
      joinedAt: client.joinedAt,
    };
  }

  /**
   * realtime-modules ChannelAccessRouter: may this socket subscribe to (read)
   * or publish to (write) `channel`? Rooms, documents, chat sends, presence,
   * reactions, cursors and activity history ask before acting. `presence:*`
   * is open to any authenticated socket; every other channel goes through
   * the JWT channel claim / existing authority (router-channel-access.ts).
   * A refusal sends AUTHZ_CHANNEL_DENIED unless `silent`.
   */
  checkChannel(
    kind: 'subscribe' | 'publish',
    clientId: string,
    channel: string,
    opts: { service?: string; clientChannel?: string; silent?: boolean } = {},
  ): boolean {
    const userContext = this.localClients.get(clientId)?.metadata?.userContext ?? null;
    const denial = routerChannelDenial(userContext, channel, this.logger);
    if (denial === null) return true;
    if (!opts.silent && this.localClients.has(clientId)) {
      this.sendError(clientId, 'AUTHZ_CHANNEL_DENIED', denial, {
        kind,
        channel: opts.clientChannel ?? channel,
        ...(opts.service ? { service: opts.service } : {}),
      });
    }
    return false;
  }

  /** The router always has a channel rule (see checkChannel). */
  hasChannelAuthorize(): boolean {
    return true;
  }

  /** Whether another node holds this clientId now (it resumed there). */
  async isClientHeldElsewhere(clientId: string): Promise<boolean> {
    if (typeof this.nodeManager.isClientHeldElsewhere !== 'function') return false;
    return (await this.nodeManager.isClientHeldElsewhere(clientId)) === true;
  }

  /**
   * Mark a client this node still tracks as resumed on another node, so that
   * dropping its channels here leaves its shared channel set and session alone.
   */
  markClientMovedAway(clientId: string): void {
    const client = this.localClients.get(clientId);
    if (client) client.movedAway = true;
  }

  /**
   * Unregister a local WebSocket connection
   */
  async unregisterLocalClient(clientId: string, expectedWs?: any): Promise<void> {
    const client = this.localClients.get(clientId);
    if (client) {
      // OWNERSHIP CHECK, taken at the moment of destruction.
      //
      // A reconnect with a session token RESTORES the clientId, so this key
      // can be re-pointed at a NEW socket at any time. The caller's takeover
      // guard is evaluated once, synchronously, at close — but the teardown
      // that follows awaits every service's disconnect handler first, and the
      // reconnect lands inside that window. By the time we get here the entry
      // may already belong to a live socket, and tearing it down leaves a
      // client that is connected and authenticated while the router has no
      // record of it: subscribes answer "unknown client" and presence cannot
      // resolve it to a person.
      //
      // Callers that know which socket closed pass it; the check is skipped
      // for those that do not, which is the pre-existing behaviour.
      if (expectedWs !== undefined && client.ws !== expectedWs) {
        this.logger.info('Unregister skipped — clientId taken over by a newer socket', { clientId });
        return;
      }
      // The clientId may have resumed on another node while this one still
      // held the old socket. Then only this node's own state goes: the shared
      // records, the session and the peers' mirrors belong to the new holder.
      if (!client.movedAway && await this.isClientHeldElsewhere(clientId)) client.movedAway = true;

      // Collect channels before deletion to ensure cleanup
      const channels = Array.from(client.channels) as string[];

      // Unsubscribe from all channels with error isolation
      const failures: { channel: string; error: string }[] = [];
      for (const channel of channels) {
        try {
          await this.unsubscribeFromChannel(clientId, channel);
        } catch (error: any) {
          failures.push({ channel, error: error.message });
          // Force-remove from local tracking even if Redis unsubscribe fails
          client.channels.delete(channel);
          // Also clean the reverse index for this channel. We must
          // mutate the LIVE Set on `nodeManager.channelToClients` —
          // `getClientsForChannel` now returns a defensive copy
          // (R2 bug #6 fix), so going through it would update only
          // the snapshot and leak the dead clientId in the live
          // index.
          const reverseSet = this.nodeManager.channelToClients.get(channel);
          if (reverseSet && reverseSet.size > 0) {
            reverseSet.delete(clientId);
            if (reverseSet.size === 0) {
              this.nodeManager.channelToClients.delete(channel);
              // Last subscriber gone via the error path — drop the
              // sequence counter too. Otherwise unsubscribeFromChannel's
              // throw skipped both unsubscribeFromRedisChannel (which
              // deletes channelSequences on success) and the inline
              // delete() at the end of the same function, leaving
              // an orphaned entry that grows the Map unbounded over
              // weeks of churning ephemeral channels.
              this.channelSequences.delete(channel);
              this.channelSequenceLastTouch.delete(channel);
            }
          }
        }
      }

      if (failures.length > 0) {
        this.logger.warn('Cleanup failures for client', { clientId, failures });
      }

      // Pull userId BEFORE we delete the local entry — needed for the
      // cross-node userId index cleanup below.
      const userId = client.metadata && client.metadata.userContext && client.metadata.userContext.userId;

      // Second window: the unsubscribes above are themselves awaited, so a
      // reconnect can arrive between the ownership check and here. Identity,
      // not key — only delete the entry we started on.
      if (this.localClients.get(clientId) !== client) {
        this.logger.info('Unregister superseded by a reconnect — keeping the live client', { clientId });
        return;
      }

      this.localClients.delete(clientId);
      this.rateLimiter.removeClient(clientId);

      let movedAway = client.movedAway === true;
      try {
        // The guarded delete has the last word: false means another node took
        // the client after the check above.
        if (await this.nodeManager.unregisterClient(clientId) === false) movedAway = true;
      } catch (error: any) {
        this.logger.warn('Failed to unregister client from node manager', { clientId, errorMessage: error && error.message });
      }

      // Drop the cross-node userId → clientId entry. Best-effort; failures
      // are logged inside removeUserClient and do not abort the disconnect.
      if (typeof userId === 'string' && userId.length > 0
          && typeof this.nodeManager.removeUserClient === 'function') {
        try {
          await this.nodeManager.removeUserClient(userId, clientId);
        } catch (error: any) {
          this.logger.warn('Failed to drop user→client mapping on disconnect', {
            clientId,
            userId,
            errorMessage: error && error.message,
          });
        }
      }

      // Lane 2: drop the local mirror entry + publish removal to peers.
      // Always attempted (even when userId is missing, the local cache
      // may still hold a stale entry from a previous register attempt).
      if (!movedAway) this._userIdMirror.delete(clientId);
      if (!movedAway && typeof userId === 'string' && userId.length > 0) {
        void this._publishUserClientChange('remove', clientId, userId);
      }

      this.logger.debug('Unregistered local client', { clientId });
    }
  }

  /**
   * Return the role array for a connected client.
   * Pulls from `client.metadata.userContext.roles` when available;
   * falls back to `['anonymous']` so downstream guards always have
   * a non-empty list to test against.
   */
  _getClientRoles(clientId: string): string[] {
    const client = this.localClients.get(clientId);
    if (!client) return ['anonymous'];
    const roles = client.metadata?.userContext?.roles;
    if (Array.isArray(roles) && roles.length > 0) return roles;
    return ['anonymous'];
  }

  /**
   * Return true when `clientRoles` satisfies `allowed`.
   * - `null` / empty array → allow all (legacy open behaviour).
   * - `['*']` → allow all.
   * - Otherwise intersection with clientRoles must be non-empty.
   */
  _rolesPermitted(clientRoles: string[], allowed: string[] | undefined | null): boolean {
    if (!allowed || allowed.length === 0) return true;
    if (allowed.includes('*')) return true;
    return clientRoles.some((r) => allowed.includes(r));
  }

  private _subscriptionPermitted(clientId: string, channel: string): boolean {
    const channelCfg = this.getChannelConfig(channel);
    if (channelCfg !== null) {
      if (channelCfg.enabled === false) {
        this.logger.warn('[message-router] subscribeToChannel rejected — channel disabled', { clientId, channel });
        this.sendError(clientId, 'AUTHZ_CHANNEL_DENIED', `Channel '${channel}' is currently disabled`);
        return false;
      }
      const roles = this._getClientRoles(clientId);
      if (!this._rolesPermitted(roles, channelCfg.permissions?.subscribers)) {
        this.logger.warn('[message-router] subscribeToChannel rejected — role not permitted', { clientId, channel, roles });
        this.sendError(clientId, 'AUTHZ_CHANNEL_DENIED', `Not permitted to subscribe to channel '${channel}'`);
        return false;
      }
    }
    return true;
  }

  /**
   * A socket holds at most `_maxChannelsPerClient` channels; one more is
   * refused with CHANNEL_LIMIT (re-subscribing a held channel is not "more").
   */
  private _refuseOverChannelLimit(clientId: string, client: any, channel: string): boolean {
    if (client.channels.has(channel) || client.channels.size < this._maxChannelsPerClient) return false;
    this.logger.warn('[message-router] subscribeToChannel rejected — channel limit', {
      clientId, channel, limit: this._maxChannelsPerClient,
    });
    this.sendError(clientId, 'CHANNEL_LIMIT', `A connection may hold at most ${this._maxChannelsPerClient} channels`, {
      channel, limit: this._maxChannelsPerClient,
    });
    return true;
  }

  /**
   * Subscribe a client to a channel
   */
  async subscribeToChannel(clientId: string, channel: string): Promise<boolean> {
    const client = this.localClients.get(clientId);
    if (!client) {
      this.logger.warn('Attempted to subscribe unknown client', { clientId, channel });
      return false;
    }

    if (!this._subscriptionPermitted(clientId, channel)) return false;
    if (this._refuseOverChannelLimit(clientId, client, channel)) return false;

    if (channel.startsWith('doc:') && isOwnershipRoutingEnabled()) {
      const svc = this._roomOwnershipService || this._roomOwnershipServiceCached;
      if (!svc?.isEnabled?.() || typeof svc.ensureLocalDocumentOwner !== 'function') {
        throw new Error('Document ownership is not ready; retry the subscription');
      }
      await svc.ensureLocalDocumentOwner(channel);
      // A disconnect/reconnect while claiming must not register the old client.
      if (this.localClients.get(clientId) !== client || !this._subscriptionPermitted(clientId, channel)) return false;
    }

    // Re-checked after the awaits above: concurrent subscribes may have filled it.
    if (this._refuseOverChannelLimit(clientId, client, channel)) return false;
    client.channels.add(channel);
    await this.nodeManager.subscribeClientToChannel(clientId, channel);

    // Subscribe to Redis channel if not already subscribed
    if (!this.subscribedChannels.has(channel)) {
      await this.subscribeToRedisChannel(channel);
    }

    // Update session subscriptions if session service is available
    await this.updateSessionSubscriptions(clientId);

    this.logger.debug('Client subscribed to channel', { clientId, channel });
    return true;
  }

  /**
   * Unsubscribe a client from a channel
   */
  async unsubscribeFromChannel(clientId: string, channel: string): Promise<void> {
    const client = this.localClients.get(clientId);
    if (client) {
      client.channels.delete(channel);
      if (client.movedAway) {
        await this.nodeManager.unsubscribeClientFromChannel(clientId, channel, { keepClientRecord: true });
      } else {
        await this.nodeManager.unsubscribeClientFromChannel(clientId, channel);
      }

      // Check if we still need to listen to this channel
      const stillNeeded = Array.from(this.localClients.values())
        .some((c: any) => c.channels.has(channel));

      if (!stillNeeded) {
        await this.unsubscribeFromRedisChannel(channel);
        // Also clean up channelSequences even if Redis unsubscribe was skipped
        // (e.g. when redisSubscriber is null). unsubscribeFromRedisChannel
        // handles its own delete, so this is a no-op when it already ran.
        this.channelSequences.delete(channel);
        this.channelSequenceLastTouch.delete(channel);
      }

      // Update session subscriptions if session service is available
      if (!client.movedAway) await this.updateSessionSubscriptions(clientId);

      this.logger.debug('Client unsubscribed from channel', { clientId, channel });
    }
  }

  /**
   * Update session subscriptions for a client
   * Called after channel join/leave to keep session state in sync
   */
  async updateSessionSubscriptions(clientId: string): Promise<void> {
    if (!this.sessionService) {
      return; // Session tracking not enabled
    }

    const client = this.localClients.get(clientId);
    if (!client) {
      return;
    }

    // Get session token from client metadata
    const sessionToken = client.metadata?.sessionToken;
    if (!sessionToken) {
      this.logger.debug('No session token for client, skipping subscription update', { clientId });
      return;
    }

    // Update session with current channels
    const channels = Array.from(client.channels);
    await this.sessionService.updateSubscriptions(sessionToken, channels);
    this.logger.debug('Updated session subscriptions for client', { clientId, channelCount: channels.length });
  }

  /**
   * Get next monotonic sequence number for a channel — in-memory only.
   *
   * Also stamps the last-touch timestamp so the periodic sweeper
   * (`_sweepIdleChannelSequences`) can evict entries on send-only
   * channels — i.e. channels this node publishes to but never subscribes
   * to locally, which previously had no cleanup path.
   *
   * NOTE: this is the N=1 path. For N>1 the dispatch path calls
   * `getNextSequenceAsync` instead so the counter is the atomic Redis
   * `INCR channel:seq:<channel>` (audit #15 sev-3). The in-memory map
   * remains as the per-node write-through cache + fallback for the
   * degraded / standalone case, and the sweeper continues to keep it
   * bounded for send-only publishers.
   */
  getNextSequence(channel: string): number {
    const current = this.channelSequences.get(channel) || 0;
    const next = current + 1;
    this.channelSequences.set(channel, next);
    this.channelSequenceLastTouch.set(channel, Date.now());
    return next;
  }

  /**
   * NFR #110: a sequence this node SAW on `channel` (a peer's fan-out) is
   * part of its high-water mark, so a later heal of a lost Redis key
   * starts above every number any node has handed out here — not only
   * above this node's own publishes.
   */
  noteChannelSequence(channel: string, seq: unknown): void {
    if (typeof seq !== 'number' || !Number.isFinite(seq) || seq < 1) return;
    const local = this.channelSequences.get(channel) ?? 0;
    if (seq > local) {
      this.channelSequences.set(channel, seq);
      this.channelSequenceLastTouch.set(channel, Date.now());
    }
  }

  /**
   * How many gateway processes share this Redis: the configured size or the
   * peers seen alive through their heartbeats, whichever is larger. The
   * in-process node count (WSG_CLUSTER_SIZE) is 1 on every pod of a fleet, so
   * it cannot answer this alone.
   */
  private _fleetSize(): number {
    const seen = typeof this.nodeManager?.liveNodeCount === 'function' ? Number(this.nodeManager.liveNodeCount()) : 1;
    return Math.max(this._clusterSize, Number.isFinite(seen) ? seen : 1);
  }

  /**
   * Whether the cluster-wide Redis INCR path is currently active.
   *
   * Requires:
   *  - fleet size >= 2 (N=1 stays on the in-memory fast path),
   *  - a redisPublisher with INCR + EXPIRE support,
   *  - Redis currently healthy (per setupRedisHealthMonitoring), and
   *  - the degrade flag NOT set (a failed INCR falls back to in-memory for
   *    REDIS_SEQ_DEGRADED_RETRY_MS or until the next `ready` event).
   *
   * Exposed for tests and operator dashboards (mirror of
   * RateLimiter.isRedisBacked() from PR-W2.5).
   */
  isSeqRedisBacked(): boolean {
    if (this._seqRedisDegraded && Date.now() >= this._seqRedisRetryAt) this._seqRedisDegraded = false;
    return this._fleetSize() >= 2
        && this.redisPublisher != null
        && this.redisAvailable === true
        && this._seqRedisDegraded === false
        && typeof this.redisPublisher.incr === 'function';
  }

  /**
   * audit #15 (sev-3): cluster-wide monotonic sequence number for a
   * channel via Redis `INCR channel:seq:<channel>`.
   *
   * Behavior:
   *  - N=1 OR no Redis OR degraded: returns getNextSequence(channel)
   *    verbatim — same per-node monotonic counter as before the fix.
   *  - N>1 + Redis healthy: issues an atomic INCR with a tight timeout
   *    (REDIS_SEQ_INCR_TIMEOUT_MS) so a Redis spike can't stall the
   *    publish path. On success the value is also written through to
   *    the local channelSequences map (cache for observability + so the
   *    sweeper can still evict idle send-only entries on this node),
   *    and a 1h EXPIRE is set on the key so quiet channels eventually
   *    evict cluster-wide too.
   *  - On any Redis error / timeout: sets _seqRedisDegraded (cleared by the
   *    next `ready` event or after a short wait), warn-logs, and
   *    falls back to the in-memory getNextSequence.
   *
   * Always stamps channelSequenceLastTouch so the per-node sweeper
   * works identically in both paths.
   */
  async getNextSequenceAsync(channel: string): Promise<number> {
    if (!this.isSeqRedisBacked()) {
      return this.getNextSequence(channel);
    }

    const key = REDIS_SEQ_KEY_PREFIX + channel;
    try {
      let value: number = await withOperationTimeout(
        async () => {
          const raw = await this.redisPublisher.incr(key);
          // Fire-and-forget EXPIRE — refreshes the idle TTL on every
          // hit so an active channel keeps its sequence, and a quiet
          // channel evicts after REDIS_SEQ_TTL_SECONDS of silence.
          // Failure here is non-fatal: the key would just live until
          // its prior TTL ran out.
          if (typeof this.redisPublisher.expire === 'function') {
            try { await this.redisPublisher.expire(key, REDIS_SEQ_TTL_SECONDS); }
            catch (_expireErr) { /* non-fatal */ }
          }
          return Number(raw);
        },
        REDIS_SEQ_INCR_TIMEOUT_MS,
      );

      if (!Number.isFinite(value) || value < 1) {
        // Defensive — INCR should always return a positive integer.
        throw new Error(`INCR returned non-numeric: ${String(value)}`);
      }

      // NFR #97: the counter lives in a Redis with no persistence, so a
      // restart (or the idle TTL) starts it at 1 again while clients on
      // this channel have already seen `local`. A value at or below what
      // this node handed out last is a lost key, not progress: move the
      // key past it so no reader of this node sees a sequence go
      // backwards. Per node — a peer that never served the channel has no
      // high-water mark and would still restart at 1 until one of its
      // messages lands here (documented residual).
      const local = this.channelSequences.get(channel) ?? 0;
      if (value <= local) {
        // NFR #110: the floor is raised and the next number taken in one
        // Lua step, so two nodes healing the same lost key get distinct
        // numbers (the second sees the first's floor and INCRs past it).
        // The mark itself is cluster-wide as far as this node has seen
        // the channel: peer fan-out stamps it too (`noteChannelSequence`),
        // so a node that only ever RECEIVED the channel heals from the
        // right place. A node that never saw the channel has no mark and
        // takes whatever the key says (residual, documented).
        const healed: number = typeof this.redisPublisher.eval === 'function'
          ? Number(await withOperationTimeout(
            async () => this.redisPublisher.eval(REDIS_SEQ_FLOOR_INCR_LUA, {
              keys: [key],
              arguments: [String(local), String(REDIS_SEQ_TTL_SECONDS)],
            }),
            REDIS_SEQ_INCR_TIMEOUT_MS,
          ))
          : await withOperationTimeout(
            async () => {
              await this.redisPublisher.set(key, String(local + 1), { EX: REDIS_SEQ_TTL_SECONDS });
              return local + 1;
            },
            REDIS_SEQ_INCR_TIMEOUT_MS,
          );
        if (!Number.isFinite(healed) || healed <= local) {
          throw new Error(`sequence heal returned ${String(healed)} for floor ${local}`);
        }
        this.logger.warn && this.logger.warn('channelSequences Redis counter went backwards (key lost); healed from local high-water mark', { channel, redisValue: value, healed });
        value = healed;
      }

      // Write-through to the per-node cache so:
      //  (a) the sweeper can evict idle send-only entries on this node,
      //  (b) the in-memory counter doesn't trail Redis if we later
      //      degrade (next fallback call resumes near the cluster-wide
      //      high-water mark, not from 1).
      this.channelSequences.set(channel, value);
      this.channelSequenceLastTouch.set(channel, Date.now());
      return value;
    } catch (err: any) {
      // Spike or transient error — use the in-memory counter for a while.
      // A single slow command brings no `ready` event, so this also ends on
      // its own (isSeqRedisBacked).
      this._seqRedisDegraded = true;
      this._seqRedisRetryAt = Date.now() + REDIS_SEQ_DEGRADED_RETRY_MS;
      this.logger.warn && this.logger.warn(
        'channelSequences Redis INCR failed, falling back to in-memory',
        { channel, error: err && err.message },
      );
      return this.getNextSequence(channel);
    }
  }

  /**
   * Validate and rate-limit a message before processing
   * @param clientId - Client identifier
   * @param rawMessage - Raw message string from client
   * @returns Parsed and validated message, or null if rejected
   */
  /**
   * Package 17 (security review 2026-11-07): size and rate-check a frame
   * BEFORE anything parses it. Every inbound frame — valid, malformed, a ping,
   * later refused — spends one token from the per-client (and per-user)
   * `frame` bucket; a frame over the 64 KiB message cap (only a crdt
   * seedDocument may legitimately be one) spends from the tight `large-frame`
   * bucket instead, and one over the socket cap is refused outright. Before
   * this an 8 MiB frame was JSON-parsed first, and frames refused for bad JSON
   * or a bad shape never touched the limiter at all.
   *
   * Returns false when refused (the client has been told).
   */
  async admitRawFrame(clientId: string, rawMessage: any): Promise<boolean> {
    const size = typeof rawMessage === 'string'
      ? Buffer.byteLength(rawMessage, 'utf8')
      : (rawMessage && typeof rawMessage.length === 'number' ? rawMessage.length : 0);
    if (size > MAX_WS_FRAME_BYTES) {
      this.sendError(clientId, 'PAYLOAD_TOO_LARGE', `Frame exceeds ${MAX_WS_FRAME_BYTES} byte limit`);
      return false;
    }
    const bucket = size > MAX_PAYLOAD_SIZE_BYTES ? 'large-frame' : 'frame';
    const clientEntry: any = this.localClients.get(clientId);
    const userId: string | null = clientEntry?.metadata?.userContext?.userId ?? null;
    const result = await this.rateLimiter.checkLimit(clientId, bucket, userId ? { userId } : undefined);
    if (!result.allowed) {
      const dim = result.deniedBy === 'user' ? 'per-user' : 'per-client';
      this.sendError(clientId, 'RATE_LIMIT_EXCEEDED',
        `Rate limit exceeded (${dim}): ${result.current}/${result.limit} frames/sec`,
        { bucket });
      return false;
    }
    return true;
  }

  async validateAndRateLimit(clientId: string, rawMessage: string, opts: { rawAdmitted?: boolean } = {}): Promise<object | null> {
    // Package 17: length and frame budget first, parse after.
    if (!opts.rawAdmitted && !(await this.admitRawFrame(clientId, rawMessage))) return null;
    try {
      // Parse JSON
      const message = JSON.parse(rawMessage);

      // ---- wave19-b2: inbound frame validation (warn-mode) ----------
      // Validate channel_message envelopes against the canonical schema.
      // Only frames with type:'channel_message' are validated here — client
      // frames (service/action shape) are covered by validateStructure below.
      // Warn-only: log schema violations but never reject the message.
      if (message && typeof message === 'object' && message.type === 'channel_message') {
        const schemaResult = this._inboundValidator.validate(channelMessageEnvelopeSchema, message);
        if (!schemaResult.ok) {
          this.logger.warn && this.logger.warn(
            'Inbound frame failed schema validation',
            { errors: schemaResult.errors, clientId, frameType: message.type },
          );
          // do NOT throw — warn-mode only
        }
      }
      // ---------------------------------------------------------------

      // ---- E4: inbound WS message type validation (event-catalog) ----------
      // Check the message.service field (the inbound "type") against the
      // declared event catalog. Only runs when the catalog is attached and
      // EVENT_CATALOG_INBOUND_VALIDATION != 'off'. In warn mode: logs unknown
      // types, proceeds. In enforce mode: rejects with UNKNOWN_EVENT_TYPE error.
      if (this._inboundTypeValidator && message && typeof message === 'object') {
        const inboundService = message.service;
        if (typeof inboundService === 'string' && inboundService.length > 0) {
          const allowed = this._inboundTypeValidator(inboundService);
          if (!allowed) {
            this.sendError(clientId, 'UNKNOWN_EVENT_TYPE',
              `Unknown event type: '${inboundService}' is not registered in the event catalog`);
            return null;
          }
        }
      }
      // -----------------------------------------------------------------------

      // Validate structure (service + action required, service whitelist)
      this.validator.validateStructure(message);

      // Validate payload size (64KB limit)
      this.validator.validatePayloadSize(message);

      // Validate channel name if present
      if (message.channelId) {
        this.validator.validateChannelName(message.channelId);
      }

      // Detect message type for rate limiting
      const messageType = this.rateLimiter.detectMessageType(message);

      // Phase 53 — pull userId from the registered local-client metadata so
      // the rate limiter can apply per-user (cross-connection) admission in
      // addition to per-client. Falls back to legacy per-client-only behavior
      // when the client isn't registered yet or has no userContext.
      const clientEntry: any = this.localClients.get(clientId);
      const userId: string | null = clientEntry
        && clientEntry.metadata
        && clientEntry.metadata.userContext
        && clientEntry.metadata.userContext.userId
          ? clientEntry.metadata.userContext.userId
          : null;

      // Check rate limit (per-client + per-user when userId present)
      const rateLimitResult = await this.rateLimiter.checkLimit(
        clientId,
        messageType,
        userId ? { userId } : undefined,
      );
      if (!rateLimitResult.allowed) {
        const dim = rateLimitResult.deniedBy === 'user' ? 'per-user' : 'per-client';
        // Say WHICH frame was refused: a client that lost an `accepted` can
        // only recover if it can tell that apart from a dropped query.
        this.sendError(clientId, 'RATE_LIMIT_EXCEEDED',
          `Rate limit exceeded (${dim}): ${rateLimitResult.current}/${rateLimitResult.limit} msgs/sec`,
          { service: message?.service, action: message?.action, bucket: messageType });
        this.logger.warn('[rate-limit] refused frame', {
          clientId, userId: userId ?? null, service: message?.service, action: message?.action, bucket: messageType,
          callId: message?.callId ?? message?.data?.callId ?? null,
        });
        // Wave 8 Phase 6: rate-limit denials count as a publish outcome — the
        // client's intent was to publish a frame (often into a channel via
        // sendToChannel) and we suppressed it before sendToChannel ran.
        try {
          // eslint-disable-next-line global-require
          const m = require('../observability/metrics');
          if (m && typeof m.recordChannelPublish === 'function') {
            m.recordChannelPublish('rate_limited');
          }
        } catch (_metricsErr) { /* metrics optional */ }
        return null;
      }

      // ---- EKS finding #15: aggregate send-admission (WSG_SEND_ADMISSION) ----
      // LAST gate before the frame is returned to handleMessage for
      // service.handleAction dispatch. Bounds the NODE-WIDE aggregate rate of
      // LOSSLESS publishes (chat send + crdt update) — the wall the per-client
      // rate limiter above could not see (each client passed at 8/s; the pod
      // still drowned at ~480/s aggregate). Subscribes/history/presence/cursor/
      // awareness/call are NOT admission frames (classifyAdmissionFrame → null)
      // and pass through untouched. Flag off ⇒ shouldAdmit() is a zero-mutation
      // admit, so this whole block is a no-op and the path is byte-identical.
      const admissionClass = classifyAdmissionFrame(message.service, message.action);
      if (admissionClass !== null) {
        const verdict = this._sendAdmission.shouldAdmit(admissionClass);
        try {
          // eslint-disable-next-line global-require
          const m = require('../observability/metrics');
          if (m && typeof m.recordSendAdmission === 'function') {
            m.recordSendAdmission(verdict.admitted ? 'admitted' : 'rejected', admissionClass);
          }
        } catch (_metricsErr) { /* metrics optional */ }
        if (!verdict.admitted) {
          // Structured overload-rejection frame. Must NOT be persisted or
          // fanned out — returning null here short-circuits handleMessage
          // before any service.handleAction dispatch (chat putMessage /
          // crdt apply + broadcast). The retryAfterMs is the bounded
          // back-off hint clients use to reduce send pressure.
          this.sendError(
            clientId,
            'SEND_REJECTED_OVERLOAD',
            'Send rejected: node is over aggregate capacity for lossless frames. Retry after backoff.',
            { retryAfterMs: verdict.retryAfterMs, frameClass: admissionClass },
          );
          return null;
        }
      }
      // -----------------------------------------------------------------------

      return message;
    } catch (error: any) {
      if (error instanceof ValidationError) {
        // Log sanitized payload summary for debugging malformed clients
        let message: any = null;
        try { message = JSON.parse(rawMessage); } catch (e) { /* ignore parse errors */ }
        this.logger.warn('Message validation failed', {
          clientId,
          code: error.code,
          message: error.message,
          context: error.context,
          payloadPreview: {
            service: message?.service,
            action: message?.action,
            size: typeof rawMessage === 'string' ? rawMessage.length : Buffer.byteLength(rawMessage),
          },
        });
        // hub#1491 — contract-aware service-rejection counter. The validator
        // splits whitelist misses into SERVICE_NOT_ENABLED (declared in the
        // event-catalog contract, not implemented on this gateway) vs
        // UNKNOWN_SERVICE (not in the contract at all). Same lazy-require
        // pattern as recordChannelPublish above — metrics are optional.
        if (error.code === 'SERVICE_NOT_ENABLED' || error.code === 'UNKNOWN_SERVICE') {
          try {
            // eslint-disable-next-line global-require
            const m = require('../observability/metrics');
            if (m && typeof m.recordServiceRejection === 'function') {
              m.recordServiceRejection(error.code === 'SERVICE_NOT_ENABLED' ? 'not_enabled' : 'unknown');
            }
          } catch (_metricsErr) { /* metrics optional */ }
        }
        this.sendError(clientId, error.code, error.message, error.context || undefined);
      } else if (error instanceof SyntaxError) {
        this.logger.warn('Message validation failed', {
          clientId,
          code: 'INVALID_JSON',
          message: error.message,
          payloadPreview: {
            size: typeof rawMessage === 'string' ? rawMessage.length : Buffer.byteLength(rawMessage),
          },
        });
        this.sendError(clientId, 'INVALID_JSON', 'Message must be valid JSON');
      } else {
        this.logger.error('Message validation error', { clientId, errorMessage: error.message, stack: error.stack, rawPreview: typeof rawMessage === 'string' ? rawMessage.slice(0, 200) : 'binary' });
        this.sendError(clientId, 'INTERNAL_ERROR', 'Failed to process message');
      }
      return null;
    }
  }

  /**
   * Send an error message to a client
   * @param clientId - Client identifier
   * @param code - Error code
   * @param message - Error message
   * @param details - Optional structured context (e.g. ValidationError.context:
   *                  { service, reason, availableServices } for hub#1491
   *                  contract-aware rejections). Omitted from the frame when
   *                  undefined to keep legacy error frames byte-identical.
   */
  sendError(clientId: string, code: string, message: string, details?: any): void {
    this.sendToClient(clientId, {
      type: 'error',
      code,
      message,
      ...(details !== undefined && details !== null ? { details } : {}),
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Send a message to a specific channel with intelligent routing
   *
   * Wave 8 Phase 6: wrapped in withSpan('channel.sendToChannel') — RPC-boundary
   * tracing. Hot enough to be useful but coarse enough not to explode span
   * volume (called once per publish, not per local-frame fanout).
   */
  async sendToChannel(
    channel: string,
    message: any,
    excludeClientId: string | null = null,
    opts: { skipCoalesce?: boolean; publisherClientId?: string | null } = {},
  ): Promise<void> {
    // ---- M3 gap #9: decouple publisher AUTHZ from ECHO semantics ----------
    // The publisher-authz gate further down (control-plane CRD publisher role
    // restrictions → AUTHZ_CHANNEL_DENIED) historically keyed off
    // `excludeClientId`, conflating two unrelated concerns:
    //   - excludeClientId = ECHO control ("don't deliver back to this socket")
    //   - publisher identity = AUTHZ subject ("is this client allowed to publish?")
    // ChatService.handleSendMessage deliberately calls sendToChannel WITHOUT
    // excludeClientId so the sender receives their own message (sender-echo —
    // the swarm chat verification depends on it; see scripts/ws-swarm-lossless.js).
    // That meant ChatRoom CRD publisher restrictions were NOT enforced for chat
    // at all. The fix: an explicit `publisherClientId` option that names the
    // authz subject independently of echo. When present it drives the publish-
    // path role check AND any AUTHZ_CHANNEL_DENIED error frame; echo behaviour
    // (excludeClientId) is untouched. Falls back to excludeClientId so legacy
    // WS-handler callers (which pass the publisher as excludeClientId, also the
    // exclude target) keep enforcing authz exactly as before.
    const publisherClientId: string | null =
      opts.publisherClientId != null ? opts.publisherClientId : excludeClientId;
    // -----------------------------------------------------------------------

    // ---- B1: presence/cursor coalescing (WSG_COALESCE_FANOUT) ------------
    // Sits BEFORE every fan-out path (local broadcast + Redis publish +
    // owner routing) so one flushed frame replaces N. offer() is a no-op
    // passthrough when the flag is off or the frame isn't presence/cursor.
    // skipCoalesce marks the coalescer's own flush dispatch (re-entry guard).
    if (opts.skipCoalesce !== true
        && this._fanoutCoalescer.offer(channel, message, excludeClientId)) {
      return;
    }
    // -----------------------------------------------------------------------

    // Snapshot local subscriber count + payload size BEFORE span body runs so
    // the attributes reflect the inputs that drove this call, not whatever the
    // method mutated mid-flight.
    let _localSubscriberCount = 0;
    try {
      const localSubs: any = this.nodeManager.getClientsForChannel(channel);
      if (localSubs && typeof localSubs.size === 'number') {
        _localSubscriberCount = localSubs.size;
      } else if (Array.isArray(localSubs)) {
        _localSubscriberCount = localSubs.length;
      } else if (localSubs && typeof localSubs[Symbol.iterator] === 'function') {
        _localSubscriberCount = Array.from(localSubs).length;
      }
    } catch (_e) { /* never break sendToChannel on metric collection */ }
    let _messageSizeBytes = 0;
    try {
      _messageSizeBytes = Buffer.byteLength(JSON.stringify(message ?? null));
    } catch (_e) { /* unserializable payload — leave as 0 */ }

    return withSpan(
      'channel.sendToChannel',
      {
        'rpc.method': 'sendToChannel',
        'channel.id': channel || '',
        'channel.subscriber.local_count': _localSubscriberCount,
        'message.size_bytes': _messageSizeBytes,
      },
      async (span) => {
        let _peerRouted = false;

        // ---- DC v0.36.0: enforce operator-pushed channel config (publish path)
        // `publisherClientId` (resolved above) is the AUTHZ subject — the client
        // attempting to publish. For WS-handler callers that pass the publisher
        // as excludeClientId it equals excludeClientId; for chat (which omits
        // excludeClientId to keep sender-echo) it comes from opts.publisherClientId.
        // When null (server-to-server REST path) we skip the per-client role
        // check — that path has its own auth gate.
        {
          const channelCfg = this.getChannelConfig(channel);
          if (channelCfg !== null) {
            if (channelCfg.enabled === false) {
              this.logger.warn('[message-router] sendToChannel rejected — channel disabled', { channel });
              if (publisherClientId) {
                this.sendError(publisherClientId, 'AUTHZ_CHANNEL_DENIED', `Channel '${channel}' is currently disabled`);
              }
              return;
            }
            if (publisherClientId) {
              const roles = this._getClientRoles(publisherClientId);
              if (!this._rolesPermitted(roles, channelCfg.permissions?.publishers)) {
                this.logger.warn('[message-router] sendToChannel rejected — role not permitted to publish', { channel, clientId: publisherClientId, roles });
                this.sendError(publisherClientId, 'AUTHZ_CHANNEL_DENIED', `Not permitted to publish to channel '${channel}'`);
                return;
              }
            }
          }
        }
        // -----------------------------------------------------------------------

        // Wave 8 Phase 6: validation throws → client_error outcome.
        try {
          // ---- wave4-gw-6: catalog validation (zero cost when off) -----------
          if (this._eventCatalog && this._catalogValidationMode !== 'off') {
            this._validateFrameAgainstCatalog(channel, message);
            // wave20-c1: payload validation against pre-loaded declaration schemas.
            // Only runs when a catalog is attached and validation is not off.
            // Handles both ws.* per-action declarations and frame-level declarations.
            const eventType = message && typeof message === 'object'
              ? (message as any).type : undefined;
            if (typeof eventType === 'string' && eventType.length > 0) {
              this._validatePayloadAgainstDeclaration(eventType, message);
            }
          }
        } catch (validationErr) {
          try {
            // eslint-disable-next-line global-require
            const m = require('../observability/metrics');
            if (m && typeof m.recordChannelPublish === 'function') {
              m.recordChannelPublish('client_error');
            }
          } catch (_metricsErr) { /* metrics optional */ }
          throw validationErr;
        }
        // ---------------------------------------------------------------------

        // ---- Wave 4c step 2: owner-aware routing -----------------------------
        // Two gates:
        //  (1) WSG_ENABLE_OWNERSHIP_ROUTING (default ON since PR-W1.2,
        //      2026-05-25). Unset env → on. Explicit "false" → off.
        //  (2) PR-W1.4 per-channel-class predicate: only chat:/doc:/call:
        //      channels take the owner path; presence:/cursor:/reactions:
        //      stay on Redis fan-out. See OWNER_ROUTED_PREFIXES above.
        //
        // At N=1 every owner-routed channel's `isLocal` still resolves to
        // true; the cross-node branch (L889) is dormant until N>1.
        const ownershipFlagRaw = process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        const ownershipEnabled = ownershipFlagRaw == null
            ? true
            : String(ownershipFlagRaw).trim().toLowerCase() !== 'false';
        const channelIsOwnerRouted = isOwnerRoutedChannel(channel);
        if (ownershipEnabled && channelIsOwnerRouted) {
          try {
            // R5 #3: prefer DI'd service from attachRoomOwnership(); fall
            // through to the lazy-require cache if no one wired it.
            const svc = this._roomOwnershipService || this._roomOwnershipServiceCached;
            if (svc && svc.isEnabled && svc.isEnabled()) {
              const ownership = svc.getOwner(channel);
              if (ownership && ownership.isLocal === false) {
                const peerMessaging = svc.getPeerMessaging && svc.getPeerMessaging();
                if (peerMessaging && typeof peerMessaging.sendToPeer === 'function') {
                  // audit #15: cluster-wide INCR (Redis-backed at N>1,
                  // in-memory fast path at N=1 / Redis-degraded).
                  const ownerRoutedSeq = await this.getNextSequenceAsync(channel);
                  // ---- B2 (WSG_HINTED_HANDOFF): FIFO discipline ----------
                  // While frames are already queued for this owner, new
                  // frames go straight to the back of the queue — a direct
                  // send here could overtake them on a just-recovered link
                  // and break per-channel ordering on the owner. No-op when
                  // the flag is off (hasPending short-circuits to false).
                  if (this._ownerSendHandoff.hasPending(ownership.ownerId)
                      && await this._ownerSendHandoff.enqueue(ownership.ownerId, {
                        channel, message, excludeClientId, seq: ownerRoutedSeq,
                      })) {
                    // Local subscribers still get the frame immediately —
                    // same as the successful peer-send path below.
                    this.broadcastToLocalChannel(channel, message, excludeClientId);
                    span.setAttribute('channel.peer.handoff_queued', true);
                    return;
                  }
                  const peerPayload = buildChannelMessageEnvelope({
                    channel,
                    message,
                    fromNode: this.nodeManager.nodeId,
                    seq: ownerRoutedSeq,
                    excludeClientId,
                  });
                  try {
                    await peerMessaging.sendToPeer(
                      ownership.ownerId,
                      `wsg.channel.${channel}`,
                      peerPayload,
                      { deliverySemantics: 'at-least-once' },
                    );
                    // Best-effort metrics.
                    try {
                      // eslint-disable-next-line global-require
                      const m = require('../observability/metrics');
                      if (m && typeof m.recordPeerRoutedOk === 'function') {
                        m.recordPeerRoutedOk();
                      }
                    } catch (_metricsErr) { /* metrics optional */ }
                    this.logger.debug && this.logger.debug(
                      `owner-aware route: delivered to ${ownership.ownerId}`,
                      { channelId: channel },
                    );
                    // Locally also deliver to any subscribers on
                    // THIS node — the owner is responsible for
                    // its own local fan-out, but the sender's
                    // locally-subscribed clients (if any) still
                    // need the message.
                    this.broadcastToLocalChannel(channel, message, excludeClientId);
                    _peerRouted = true;
                    span.setAttribute('channel.peer.routed', true);
                    return;
                  } catch (peerErr: any) {
                    this.logger.warn(
                      `peer-send to ${ownership.ownerId} failed; falling back to Redis fan-out`,
                      { channelId: channel, error: peerErr && peerErr.message },
                    );
                    try {
                      // eslint-disable-next-line global-require
                      const m = require('../observability/metrics');
                      if (m && typeof m.recordPeerRoutedFallback === 'function') {
                        m.recordPeerRoutedFallback();
                      }
                      // PR-W2.7 — also bump the bounded peer-publish-
                      // failures counter so operators can alert on
                      // sustained cross-node fan-out failure rate
                      // without grepping the warn log.
                      if (m && typeof m.recordPeerPublishFailure === 'function') {
                        const reason = typeof m.classifyPeerPublishError === 'function'
                          ? m.classifyPeerPublishError(peerErr)
                          : 'unknown';
                        m.recordPeerPublishFailure('wsg_channel', reason);
                      }
                    } catch (_metricsErr) { /* metrics optional */ }
                    // ---- B2 (WSG_HINTED_HANDOFF): queue-and-replay -------
                    // Flag on → the frame waits in a bounded per-peer queue
                    // for the replay probe instead of degrading to full-
                    // cluster broadcast. Flag off (default) OR enqueue
                    // failure → fall through to Redis fan-out, byte-for-
                    // byte today's behavior.
                    if (await this._ownerSendHandoff.enqueue(ownership.ownerId, {
                      channel, message, excludeClientId, seq: ownerRoutedSeq,
                    })) {
                      this.broadcastToLocalChannel(channel, message, excludeClientId);
                      span.setAttribute('channel.peer.handoff_queued', true);
                      return;
                    }
                    // Fall through to Redis fan-out below.
                  }
                } else {
                  this.logger.info(
                    `owner-aware route: would forward to ${ownership.ownerId} (peer-send unavailable)`,
                    { channelId: channel },
                  );
                }
              }
            } else if (svc === undefined && !this._roomOwnershipService) {
              this._roomOwnershipServiceCached = null; // pending sentinel
              // eslint-disable-next-line global-require
              const { getRoomOwnershipService } = require('../services/room-ownership-service');
              Promise.resolve()
                // Shape-2 race fix: this lazy sentinel can WIN the singleton
                // bootstrap against server.ts's redis-bearing call sites. A
                // bootstrap without redisClient silently disables the
                // RedisPeerRegister (no seeds -> no gossip -> split-brain on
                // every pod, observed on-cluster 2026-06-11). Always carry the
                // router's own redis client so whichever caller wins, the
                // peer register can form.
                .then(() => getRoomOwnershipService({
                  logger: this.logger,
                  bootstrapOptions: { redisClient: this.redisPublisher },
                }))
                .then((resolved: any) => { this._roomOwnershipServiceCached = resolved; })
                .catch(() => { this._roomOwnershipServiceCached = null; });
            }
          } catch (_e) {
            // Never let scaffolding break the broadcast path.
          }
        }
        // ---------------------------------------------------------------------

        if (!this.redisPublisher || !this.redisAvailable) {
          // Fallback to local broadcast when Redis is unavailable
          this.logger.debug(`Redis unavailable, broadcasting to local channel ${channel} only`);
          try {
            // eslint-disable-next-line global-require
            const m = require('../observability/metrics');
            if (m && typeof m.recordChannelPublish === 'function') {
              m.recordChannelPublish('success');
            }
          } catch (_metricsErr) { /* metrics optional */ }
          span.setAttribute('channel.peer.routed', _peerRouted);
          this.broadcastToLocalChannel(channel, message, excludeClientId);
          return;
        }

        try {
          // Get nodes that have clients subscribed to this channel
          let targetNodes = await this.nodeManager.getNodesForChannel(channel);
          // This node's own frame comes back over Redis and is delivered only
          // if the list names it, whatever the cached set says.
          if (!targetNodes.includes(this.nodeManager.nodeId) && this._hasLocalSubscriber(channel)) {
            targetNodes = [...targetNodes, this.nodeManager.nodeId];
          }

          if (targetNodes.length === 0) {
            this.logger.debug('No nodes found for channel', { channel });
            try {
              // eslint-disable-next-line global-require
              const m = require('../observability/metrics');
              if (m && typeof m.recordChannelPublish === 'function') {
                m.recordChannelPublish('success');
              }
            } catch (_metricsErr) { /* metrics optional */ }
            span.setAttribute('channel.peer.routed', _peerRouted);
            return;
          }

          // audit #15: cluster-wide INCR (Redis-backed at N>1,
          // in-memory fast path at N=1 / Redis-degraded).
          const fanoutSeq = await this.getNextSequenceAsync(channel);
          const routedMessage = buildChannelMessageEnvelope({
            channel,
            message,
            fromNode: this.nodeManager.nodeId,
            seq: fanoutSeq,
            excludeClientId,
            targetNodes,
          });

          // Publish to Redis with node targeting (wave20-d1: timeout guard)
          // DC v0.34.0: use RedisPubSubManager when wired; fall back to raw client.
          const _channelPayload = JSON.stringify(routedMessage);
          const _channelTopic = channelMessageRedisChannel(channel);
          await withOperationTimeout(
            this.pubSub
              ? () => this.pubSub.publish(_channelTopic, _channelPayload)
              : () => this.redisPublisher.publish(_channelTopic, _channelPayload),
            REDIS_PUBLISH_TIMEOUT_MS,
          );

          this.logger.debug('Message routed to nodes', { channel, targetNodeCount: targetNodes.length });
          try {
            // eslint-disable-next-line global-require
            const m = require('../observability/metrics');
            if (m && typeof m.recordChannelPublish === 'function') {
              m.recordChannelPublish('success');
            }
          } catch (_metricsErr) { /* metrics optional */ }
        } catch (error: any) {
          this.logger.error('Failed to route message to channel', { channel, errorMessage: error && error.message });
          try {
            // eslint-disable-next-line global-require
            const m = require('../observability/metrics');
            if (m && typeof m.recordChannelPublish === 'function') {
              m.recordChannelPublish('server_error');
            }
            // PR-W2.7 — the channel Redis publish is itself a peer-fan-out
            // mechanism (the topic is broadcast to all gateway pods'
            // subscribers). A failure here means cross-node delivery is at
            // risk — surface it via the bounded peer-publish counter so
            // alerting doesn't have to parse the .error log.
            if (m && typeof m.recordPeerPublishFailure === 'function') {
              const reason = typeof m.classifyPeerPublishError === 'function'
                ? m.classifyPeerPublishError(error)
                : 'unknown';
              m.recordPeerPublishFailure('wsg_channel', reason);
            }
          } catch (_metricsErr) { /* metrics optional */ }
          // Fallback to local broadcast
          this.broadcastToLocalChannel(channel, message, excludeClientId);
        }
        span.setAttribute('channel.peer.routed', _peerRouted);
      },
      { tracerName: 'gateway' },
    );
  }

  /**
   * B2 (WSG_HINTED_HANDOFF) — worst-case flush for a queued owner-routed
   * frame (entry expired, per-peer queue overflowed, or room ownership
   * moved while queued). Publishes the frame to the standard channel
   * fan-out topic with the ORIGINAL seq, targeting every node with
   * subscribers EXCEPT this one: local subscribers were already served
   * at enqueue time (parity with the successful peer-send path), and
   * handleChannelMessage delivers locally whenever this node is in
   * targetNodes — excluding self prevents the double delivery.
   */
  private async _broadcastHandoffFrame(frame: HandoffFrame, reason: string): Promise<void> {
    if (!this.redisPublisher || !this.redisAvailable) {
      // No remote leg available. Local delivery already happened at
      // enqueue time, so this is a warn (not a silent drop) — same
      // local-only degradation today's path has when Redis is down.
      this.logger.warn(
        '[owner-send-handoff] flush-to-broadcast has no Redis; remote leg skipped (local delivery already done)',
        { channel: frame.channel, reason },
      );
      return;
    }
    const targetNodes = (await this.nodeManager.getNodesForChannel(frame.channel))
      .filter((nodeId: string) => nodeId !== this.nodeManager.nodeId);
    if (targetNodes.length === 0) return;
    const routedMessage = buildChannelMessageEnvelope({
      channel: frame.channel,
      message: frame.message,
      fromNode: this.nodeManager.nodeId,
      seq: frame.seq,
      excludeClientId: frame.excludeClientId,
      targetNodes,
    });
    const payload = JSON.stringify(routedMessage);
    const topic = channelMessageRedisChannel(frame.channel);
    await withOperationTimeout(
      this.pubSub
        ? () => this.pubSub.publish(topic, payload)
        : () => this.redisPublisher.publish(topic, payload),
      REDIS_PUBLISH_TIMEOUT_MS,
    );
    this.logger.debug && this.logger.debug(
      '[owner-send-handoff] queued frame flushed to broadcast',
      { channel: frame.channel, reason, targetNodeCount: targetNodes.length },
    );
  }

  /**
   * Send a direct message to a specific client
   */
  async sendToClient(clientId: string, message: any): Promise<boolean> {
    // Check if client is connected locally
    if (this.localClients.has(clientId)) {
      return this.sendToLocalClient(clientId, message);
    }

    if (!this.redisPublisher) {
      this.logger.warn('Client not found locally and Redis not available', { clientId });
      return false;
    }

    try {
      // Find which node the client is connected to
      const targetNode = await this.nodeManager.getClientNode(clientId);

      if (!targetNode) {
        this.logger.warn('Client not found in any node', { clientId });
        return false;
      }

      // wave18-c — use the shared builder + Redis channel helper. The
      // shape is identical to the prior hand-rolled object; the import
      // anchors a single source of truth in @connorhoehn/event-catalog
      // so producers in other repos can't drift.
      const routedMessage = buildDirectMessageEnvelope({
        clientId,
        message,
        fromNode: this.nodeManager.nodeId,
        targetNode,
      });
      // wave20-d1: timeout guard for direct-message publish
      // DC v0.34.0: use RedisPubSubManager when wired; fall back to raw client.
      const _directPayload = JSON.stringify(routedMessage);
      const _directTopic = directMessageRedisChannel(targetNode);
      await withOperationTimeout(
        this.pubSub
          ? () => this.pubSub.publish(_directTopic, _directPayload)
          : () => this.redisPublisher.publish(_directTopic, _directPayload),
        REDIS_PUBLISH_TIMEOUT_MS,
      );

      this.logger.debug('Direct message sent to client', { clientId, targetNode });
      return true;
    } catch (error: any) {
      this.logger.error('Failed to send message to client', { clientId, errorMessage: error && error.message });
      // PR-W2.7 — direct-message Redis publish is a peer-fan-out path
      // (target node's gateway pod subscribes to the wsg.direct.<node>
      // topic). Failures here are observable for multi-node soak alerts.
      try {
        // eslint-disable-next-line global-require
        const m = require('../observability/metrics');
        if (m && typeof m.recordPeerPublishFailure === 'function') {
          const reason = typeof m.classifyPeerPublishError === 'function'
            ? m.classifyPeerPublishError(error)
            : 'unknown';
          m.recordPeerPublishFailure('wsg_direct', reason);
        }
      } catch (_metricsErr) { /* metrics optional */ }
      return false;
    }
  }

  /**
   * Broadcast a message to all connected clients
   */
  async broadcastToAll(message: any, excludeClientId: string | null = null): Promise<void> {
    // Always deliver to local clients first
    this.broadcastToLocalClients(message, excludeClientId);

    if (!this.redisPublisher) {
      return;
    }

    try {
      // wave18-c — shared broadcast builder + fixed Redis channel
      // constant from @connorhoehn/event-catalog.
      const routedMessage = buildBroadcastEnvelope({
        message,
        excludeClientId,
        fromNode: this.nodeManager.nodeId,
      });
      // Broadcast to all nodes (remote nodes only — local already handled above)
      // wave20-d1: timeout guard for broadcast publish
      // DC v0.34.0: use RedisPubSubManager when wired; fall back to raw client.
      const _broadcastPayload = JSON.stringify(routedMessage);
      await withOperationTimeout(
        this.pubSub
          ? () => this.pubSub.publish(broadcastRedisChannel, _broadcastPayload)
          : () => this.redisPublisher.publish(broadcastRedisChannel, _broadcastPayload),
        REDIS_PUBLISH_TIMEOUT_MS,
      );

      this.logger.debug('Message broadcasted to all nodes');
    } catch (error: any) {
      this.logger.error('Failed to broadcast message to remote nodes:', error);
      // PR-W2.7 — broadcast Redis publish is a peer-fan-out path; surface
      // failures via the bounded counter so multi-node soak alerts fire.
      try {
        // eslint-disable-next-line global-require
        const m = require('../observability/metrics');
        if (m && typeof m.recordPeerPublishFailure === 'function') {
          const reason = typeof m.classifyPeerPublishError === 'function'
            ? m.classifyPeerPublishError(error)
            : 'unknown';
          m.recordPeerPublishFailure('wsg_broadcast', reason);
        }
      } catch (_metricsErr) { /* metrics optional */ }
      // Local clients already received the message above
    }
  }

  /**
   * Setup Redis connection health monitoring
   * Monitors error and ready events to track Redis availability
   */
  setupRedisHealthMonitoring(): void {
    if (!this.redisPublisher || !this.redisSubscriber) {
      this.redisAvailable = false;
      return;
    }

    // Monitor redisPublisher errors
    this.redisPublisher.on('error', (err: any) => {
      const connectionErrors = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'];
      if (connectionErrors.includes(err.code)) {
        this.redisAvailable = false;
        this.logger.warn('Redis unavailable, using local cache');
      }
    });

    // Monitor redisPublisher ready state
    this.redisPublisher.on('ready', () => {
      this.redisAvailable = true;
      // audit #15: clear the sticky degrade so the next getNextSequenceAsync
      // call attempts the Redis INCR path again instead of remaining
      // permanently on the in-memory fallback after a transient outage.
      this._seqRedisDegraded = false;
      this.logger.info('Redis connection restored');
    });

    // Monitor redisSubscriber errors
    this.redisSubscriber.on('error', (err: any) => {
      const connectionErrors = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'];
      if (connectionErrors.includes(err.code)) {
        this.redisAvailable = false;
        this.logger.warn('Redis unavailable, using local cache');
      }
    });

    // Monitor redisSubscriber ready state
    this.redisSubscriber.on('ready', () => {
      this.redisAvailable = true;
      this.logger.info('Redis connection restored');
      // Bug fix: channels deferred (or failed) while Redis was
      // unavailable were previously marked "subscribed" and never
      // retried, silently dropping messages on those channels forever.
      // Re-drive them now that the subscriber is confirmed ready.
      this._redrivePendingChannelSubscriptions();
    });

    this.logger.debug('Redis health monitoring initialized');
  }

  /**
   * Setup Redis message handlers for node-to-node communication
   */
  async setupNodeMessageHandlers(): Promise<void> {
    if (!this.redisSubscriber) return;

    try {
      // Subscribe to direct messages for this node (wave20-d1: timeout guard)
      // DC v0.34.0: use RedisPubSubManager when wired; fall back to raw client.
      const directChannel = `websocket:direct:${this.nodeManager.nodeId}`;
      if (this.pubSub) {
        const subId = this.pubSub.subscribe(directChannel, (topic: string, payload: unknown) => {
          this.handleDirectMessage(payload as string, topic);
        });
        this._pubSubSubscriptionIds.set(directChannel, subId);
      } else {
        await withOperationTimeout(
          () => this.redisSubscriber.subscribe(directChannel, this.handleDirectMessage.bind(this)),
          REDIS_SUBSCRIBE_TIMEOUT_MS,
        );
      }

      // Subscribe to broadcast messages (wave20-d1: timeout guard)
      // DC v0.34.0: use RedisPubSubManager when wired; fall back to raw client.
      const broadcastChannel = 'websocket:broadcast:all';
      if (this.pubSub) {
        const subId = this.pubSub.subscribe(broadcastChannel, (topic: string, payload: unknown) => {
          this.handleBroadcastMessage(payload as string, topic);
        });
        this._pubSubSubscriptionIds.set(broadcastChannel, subId);
      } else {
        await withOperationTimeout(
          () => this.redisSubscriber.subscribe(broadcastChannel, this.handleBroadcastMessage.bind(this)),
          REDIS_SUBSCRIBE_TIMEOUT_MS,
        );
      }

      // Lane 2: subscribe to the cross-node clientId↔userId mirror feed.
      // Used by CallService.handleCallEvent's sibling-tab accepted fan-out
      // (`getUserIdForClient(clientId)` must work for clients on peer
      // nodes too). Best-effort: a Redis subscribe failure here only
      // degrades cross-node mirror freshness — local lookups still work
      // via `localClients`. Only wired when pubSub is available; the
      // raw-redis path skipped because this topic is multiplexed across
      // all nodes and pubSub already handles the message-router fan-out
      // contract.
      if (this.pubSub) {
        try {
          const subId = this.pubSub.subscribe(USER_CLIENT_TOPIC, (_topic: string, payload: unknown) => {
            this.handleUserClientEvent(payload as string);
          });
          this._pubSubSubscriptionIds.set(USER_CLIENT_TOPIC, subId);
        } catch (e: any) {
          this.logger.warn('user-client mirror subscribe failed', { errorMessage: e && e.message });
        }
      }

      this.logger.info('Node message handlers setup', { nodeId: this.nodeManager.nodeId });
    } catch (error: any) {
      this.logger.error('Failed to setup node message handlers:', error);
    }
  }

  /**
   * Lane 2: publish a user-client membership change to peer nodes so
   * their `_userIdMirror` stays current. Best-effort — Redis hiccup
   * shouldn't block a connect/disconnect. The local mirror is updated
   * by the caller before this fires, so the publishing node always
   * sees its own changes immediately even if the publish times out.
   */
  async _publishUserClientChange(
    op: 'add' | 'remove',
    clientId: string,
    userId: string,
  ): Promise<void> {
    if (!this.pubSub && !this.redisPublisher) return;
    try {
      const payload = JSON.stringify({
        op,
        clientId,
        userId,
        fromNode: this.nodeManager && this.nodeManager.nodeId,
      });
      await withOperationTimeout(
        this.pubSub
          ? () => this.pubSub.publish(USER_CLIENT_TOPIC, payload)
          : () => this.redisPublisher.publish(USER_CLIENT_TOPIC, payload),
        REDIS_PUBLISH_TIMEOUT_MS,
      );
    } catch (e: any) {
      // Mirror staleness is a degradation, not a hard failure.
      this.logger.debug && this.logger.debug('user-client mirror publish failed', {
        op,
        clientId,
        errorMessage: e && e.message,
      });
    }
  }

  /**
   * Lane 2: apply a remote user-client membership change to the local
   * mirror. Skips events we originated (we already updated the mirror
   * locally before publishing) so we never thrash an entry that a
   * concurrent local register may have re-set. Malformed payloads are
   * dropped silently — the mirror is best-effort.
   */
  handleUserClientEvent(payload: string): void {
    let evt: { op?: string; clientId?: string; userId?: string; fromNode?: string };
    try {
      evt = JSON.parse(payload);
    } catch {
      return;
    }
    if (!evt || typeof evt.clientId !== 'string' || evt.clientId.length === 0) return;
    if (typeof evt.fromNode === 'string' && evt.fromNode === (this.nodeManager && this.nodeManager.nodeId)) {
      return; // own event — already mirrored locally
    }
    if (evt.op === 'add' && typeof evt.userId === 'string' && evt.userId.length > 0) {
      this._userIdMirror.set(evt.clientId, evt.userId);
    } else if (evt.op === 'remove') {
      this._userIdMirror.delete(evt.clientId);
    }
  }

  /**
   * Lane 2: resolve the authenticated userId for any connected client
   * in the cluster. Synchronous on purpose — CallService's sibling-tab
   * fan-out (`accepted` handler) calls this without awaiting and the
   * signature is contractually `string | null`.
   *
   * Lookup order:
   *   1. Local `localClients` — authoritative for clients on this node.
   *   2. `_userIdMirror` — populated by the pub/sub fan-out, gives
   *      cross-node visibility without a Redis round-trip.
   *
   * Returns null when the clientId is unknown OR the connection is
   * anonymous (no userContext.userId — never written to the mirror).
   */
  getUserIdForClient(clientId: string): string | null {
    const local: any = this.localClients.get(clientId);
    const localUserId = local && local.metadata && local.metadata.userContext
      && local.metadata.userContext.userId;
    if (typeof localUserId === 'string' && localUserId.length > 0) {
      return localUserId;
    }
    const mirrored = this._userIdMirror.get(clientId);
    return typeof mirrored === 'string' && mirrored.length > 0 ? mirrored : null;
  }

  /**
   * Sync liveness probe for a clientId. See CallMessageRouter.isClientLive
   * in src/realtime-fanout/call/types.ts for the contract — three-state
   * return so callers can distinguish "definitely dead locally" (false)
   * from "not local; could be a peer-node client or a stale Redis index
   * entry from a crashed process" (null).
   *
   * CallService consults this before fan-out so ghost local sessions are
   * skipped without bumping the failure counter on sendToClient.
   */
  isClientLive(clientId: string): boolean | null {
    const local: any = this.localClients.get(clientId);
    if (!local) {
      // Not local. On a MULTI-node deployment we can't tell synchronously
      // — return null so callers trust the index. On a SINGLE-node
      // deployment (no alive peers) an unknown clientId is definitively
      // dead — most commonly a pre-restart registration living out its
      // 4h TTL. Without this, restart ghosts pass every liveness filter
      // (e.g. the call status query advertised joinable ghost calls).
      //
      // The peer count is only evidence once it has actually been
      // measured. NodeManager seeds the snapshot with
      // `{gossipPeers: 0, redisPeers: 0}` and fills in real values only
      // after attachClusterManager()/attachPeerRegister() and the first
      // `_refreshClusterHealthSnapshot()`. Reading the seed as "I am
      // alone" declared every peer-node client DEAD — so on a real
      // two-node cluster CallService dropped the invite before sending
      // it (`dropped 1 non-OPEN local client`, `planned: 0`) and the
      // callee never rang, with no error anywhere the caller could see.
      // `_clusterHealthLastRefreshAt` is what separates a measured zero
      // from an unmeasured one.
      try {
        const nm: any = this.nodeManager as any;
        const measuredAt = Number(nm?._clusterHealthLastRefreshAt) || 0;
        if (measuredAt > 0) {
          const snap: any = nm._clusterHealthSnapshot;
          // Heartbeat peers count too. Gossip and the Redis peer register
          // are both off on a pod without POD_IP (Tilt's chart), so they
          // measured 0 on a real two-replica deployment and every client on
          // the other replica was declared dead: invites were dropped
          // (`dropped N non-OPEN local client(s)`) and nobody rang. The
          // heartbeat set is written by every gateway regardless.
          // `null` (not yet counted) is not evidence of being alone.
          const hb = nm?._liveHeartbeatPeers;
          if (hb === null || hb === undefined) return null;
          // A peer proved alive within the last 90 s (3 heartbeat ticks) by
          // any lookup: the tick count may just be stale after a scale-up.
          const seen = Number(nm?._lastRemoteNodeAliveAt) || 0;
          if (seen > 0 && Date.now() - seen < 90_000) return null;
          const peers = Math.max(
            Number(snap?.gossipPeers) || 0,
            Number(snap?.redisPeers) || 0,
            Number(hb) || 0,
          );
          if (peers === 0) return false;
        }
      } catch { /* fall through to unknown */ }
      return null;
    }
    // WebSocket.OPEN === 1. Treat anything else (CONNECTING / CLOSING /
    // CLOSED) as not-live so callers don't try to push frames into a
    // socket the kernel has already torn down. When readyState is
    // missing entirely (test fakes / non-ws transports) treat the
    // local entry as live — we have nothing better to go on.
    const rs = local.ws && local.ws.readyState;
    if (typeof rs !== 'number') return true;
    return rs === 1;
  }

  /**
   * Asynchronous liveness probe for the socket that currently holds a local
   * clientId. Used before a sessionToken restore re-points the clientId at a
   * new socket: a restore over a socket that is still in use silently moves
   * the client's identity (authorize results, error replies, call frames) to
   * the newcomer, so the reconnection path must know whether the holder is
   * really gone.
   *
   *   'absent'       — no local entry for this clientId.
   *   'closed'       — the holder's readyState is not OPEN, or it closed
   *                    while we waited (a refresh / url-change reconnect:
   *                    the browser's close frame is already in).
   *   'live'         — the holder answered a protocol ping within timeoutMs
   *                    (another tab or a second client using the same token).
   *                    Also returned for a holder that cannot be probed (no
   *                    ping on a test fake), matching isClientLive's trust.
   *   'unresponsive' — OPEN but silent for timeoutMs: a half-open socket
   *                    after a network blip that the liveness sweep has not
   *                    reaped yet.
   *
   * Protocol pings, not JSON: browsers answer them from the network stack
   * even in a throttled background tab (see the liveness sweep in server.ts).
   */
  probeLocalSocket(
    clientId: string,
    timeoutMs: number = 1500,
  ): Promise<'absent' | 'closed' | 'live' | 'unresponsive'> {
    const local: any = this.localClients.get(clientId);
    if (!local || !local.ws) return Promise.resolve('absent');
    const ws: any = local.ws;
    const rs = ws.readyState;
    if (typeof rs === 'number' && rs !== 1) return Promise.resolve('closed');
    if (typeof ws.ping !== 'function' || typeof ws.once !== 'function') {
      return Promise.resolve('live');
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (result: 'closed' | 'live' | 'unresponsive') => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { ws.removeListener?.('pong', onPong); } catch { /* ignore */ }
        try { ws.removeListener?.('close', onClose); } catch { /* ignore */ }
        resolve(result);
      };
      const onPong = () => finish('live');
      const onClose = () => finish('closed');
      const timer = setTimeout(() => {
        const now = ws.readyState;
        finish(typeof now === 'number' && now !== 1 ? 'closed' : 'unresponsive');
      }, Math.max(0, timeoutMs));
      ws.once('pong', onPong);
      ws.once('close', onClose);
      try { ws.ping(); } catch { finish('closed'); }
    });
  }

  /**
   * Subscribe to a Redis channel for routing messages
   */
  async subscribeToRedisChannel(channel: string): Promise<void> {
    // DC-PIPELINE-7: register the peer-receive handler regardless of
    // Redis state — peer delivery operates over the cluster transport
    // and is independent of Redis availability.
    this._registerPeerChannelHandler(channel);

    if (!this.redisSubscriber || this.subscribedChannels.has(channel)) return;

    // Track subscription attempt even if Redis is unavailable
    if (!this.redisAvailable) {
      this.logger.debug(`Redis unavailable, deferring subscription to channel: ${channel}`);
      // Record as PENDING, not subscribed — subscribedChannels must only
      // ever mean "actually subscribed at Redis". Deferred channels are
      // re-driven from _redrivePendingChannelSubscriptions() once the
      // redisSubscriber's 'ready' event fires (see
      // setupRedisHealthMonitoring). Without this distinction the guard
      // above (`subscribedChannels.has(channel)`) would short-circuit
      // forever and the channel would never actually be subscribed.
      this.pendingChannels.add(channel);
      return;
    }

    try {
      const redisChannel = `websocket:route:${channel}`;
      // wave20-d1: timeout guard for per-channel subscribe
      // DC v0.34.0: use RedisPubSubManager when wired; fall back to raw client.
      if (this.pubSub) {
        const subId = this.pubSub.subscribe(redisChannel, (topic: string, payload: unknown) => {
          this.handleChannelMessage(payload as string, topic);
        });
        this._pubSubSubscriptionIds.set(redisChannel, subId);
      } else {
        await withOperationTimeout(
          () => this.redisSubscriber.subscribe(redisChannel, this.handleChannelMessage.bind(this)),
          REDIS_SUBSCRIBE_TIMEOUT_MS,
        );
      }
      this.subscribedChannels.add(channel);
      this.pendingChannels.delete(channel);

      this.logger.debug('Subscribed to Redis channel', { redisChannel });
    } catch (error: any) {
      this.logger.error('Failed to subscribe to Redis channel', { channel, errorMessage: error && error.message });
      // Same reasoning as the deferred-subscribe branch above: a failed
      // attempt (timeout or Redis error) is NOT a subscription. Mark it
      // pending so the next 'ready' transition retries it instead of
      // silently dropping the channel forever.
      this.pendingChannels.add(channel);
    }
  }

  /**
   * Re-drive channel subscriptions that were deferred (Redis was
   * unavailable) or that failed outright, once Redis is confirmed ready
   * again. Hooked from the redisSubscriber 'ready' handler in
   * setupRedisHealthMonitoring(). Snapshots + clears pendingChannels
   * first so a subscribe that fails again just re-adds itself, rather
   * than mutating the set while iterating it.
   */
  _redrivePendingChannelSubscriptions(): void {
    if (this.pendingChannels.size === 0) return;
    const channels = Array.from(this.pendingChannels);
    this.pendingChannels.clear();
    for (const channel of channels) {
      this.subscribeToRedisChannel(channel).catch((error: any) => {
        this.logger.error('Failed to re-drive deferred Redis channel subscription', {
          channel,
          errorMessage: error && error.message,
        });
      });
    }
  }

  /**
   * Unsubscribe from a Redis channel
   */
  async unsubscribeFromRedisChannel(channel: string): Promise<void> {
    // DC-PIPELINE-7: drop the peer-receive handler regardless of Redis
    // state so we don't accumulate stale registrations.
    this._unregisterPeerChannelHandler(channel);

    // A channel that was only ever deferred (never actually subscribed)
    // should not be resurrected by a later redrive once the caller has
    // asked to unsubscribe.
    this.pendingChannels.delete(channel);

    if (!this.redisSubscriber || !this.subscribedChannels.has(channel)) return;

    try {
      const redisChannel = `websocket:route:${channel}`;
      // DC v0.34.0: use RedisPubSubManager when wired; fall back to raw client.
      if (this.pubSub) {
        const subId = this._pubSubSubscriptionIds.get(redisChannel);
        if (subId) {
          this.pubSub.unsubscribe(subId);
          this._pubSubSubscriptionIds.delete(redisChannel);
        }
      } else {
        await this.redisSubscriber.unsubscribe(redisChannel);
      }
      this.subscribedChannels.delete(channel);
      this.channelSequences.delete(channel);
      this.channelSequenceLastTouch.delete(channel);

      this.logger.debug('Unsubscribed from Redis channel', { redisChannel });
    } catch (error: any) {
      this.logger.error('Failed to unsubscribe from Redis channel', { channel, errorMessage: error && error.message });
    }
  }

  // -------------------------------------------------------------------------
  // DC-PIPELINE-7: peer-addressed receive-side fan-out.
  // -------------------------------------------------------------------------

  /**
   * Wire the RoomOwnershipService instance into this router (R5 #3).
   */
  attachRoomOwnership(svc: any): void {
    if (!svc) {
      this.logger.debug && this.logger.debug(
        'attachRoomOwnership: instance missing; skipping',
      );
      return;
    }
    if (this._roomOwnershipService === svc) return; // idempotent
    this._roomOwnershipService = svc;
    this.logger.info && this.logger.info(
      'RoomOwnershipService attached for owner-aware routing',
    );
  }

  /**
   * Wire an EventCatalog instance into this router (wave4-gw-6).
   */
  attachEventCatalog(catalog: any): void {
    if (!catalog) {
      this.logger.debug && this.logger.debug(
        'attachEventCatalog: instance missing; skipping',
      );
      return;
    }
    if (this._eventCatalog === catalog) return; // idempotent
    if (typeof catalog.getRegistry !== 'function') {
      this.logger.warn && this.logger.warn(
        'attachEventCatalog: instance does not expose getRegistry(); skipping',
      );
      return;
    }
    this._eventCatalog = catalog;
    this._catalogValidationMode = this._resolveCatalogValidationMode();

    // Snapshot the declared event names AND pre-load payload schemas in a
    // single registry.getRegistry() call (wave20-c1 merged the two formerly
    // separate walks to avoid double-calling getRegistry()).
    try {
      const registry = catalog.getRegistry();
      const names = new Set<string>();

      // Determine the iteration strategy (list > all > entries).
      const getDecls: (() => Iterable<any>) | null =
        typeof registry.list === 'function' ? () => registry.list()
        : typeof registry.all === 'function' ? () => registry.all()
        : typeof registry.entries === 'function'
          ? () => { const pairs: any[] = []; for (const [n] of registry.entries()) pairs.push({ name: n }); return pairs; }
          : null;

      if (getDecls) {
        // Phase E7 (EC v0.3.12): scope _declarationSchemas preload to the
        // 'ws' namespace only. Outbound payload validation fires on frames
        // the gateway sends to clients — pipeline inner events live in the
        // 'pipeline' namespace and are never emitted bare as top-level WS
        // frames. Scoping keeps the schema map lean and avoids false-positive
        // validation warnings when the broad declared-events set is walked.
        //
        // When registry.list supports namespace filtering (v0.3.12+), we
        // make two passes: one for all event names (broad declared-events
        // snapshot) and one for ws-only schemas. For older registries that
        // don't support namespace filtering, fall back to the old broad walk.
        const supportsNamespaceFilter =
          typeof registry.list === 'function' &&
          (() => {
            try {
              registry.list({ namespace: '_probe_' });
              return true;
            } catch {
              return false;
            }
          })();

        for (const decl of getDecls()) {
          if (!decl || typeof decl.name !== 'string') continue;
          names.add(decl.name);
          if (!supportsNamespaceFilter) {
            // Legacy path: pre-load all schemas as before (wave20-c1 behaviour).
            if (
              decl.schema &&
              typeof decl.schema === 'object' &&
              Object.keys(decl.schema).length > 0
            ) {
              this._declarationSchemas.set(decl.name, decl.schema as Record<string, unknown>);
            }
          }
        }

        if (supportsNamespaceFilter) {
          // Namespace-scoped schema preload: only 'ws' frames need outbound validation.
          for (const decl of registry.list({ namespace: 'ws' }) as any[]) {
            if (!decl || typeof decl.name !== 'string') continue;
            if (
              decl.schema &&
              typeof decl.schema === 'object' &&
              Object.keys(decl.schema).length > 0
            ) {
              this._declarationSchemas.set(decl.name, decl.schema as Record<string, unknown>);
            }
          }
        }
      } else {
        // Fallback for entries-only registries that can't easily yield decls.
        for (const [name] of registry.entries()) names.add(name);
      }

      this._catalogDeclaredEvents = names;
    } catch (err: any) {
      this._catalogDeclaredEvents = null; // fall through to per-call lookup
      this.logger.debug && this.logger.debug(
        'attachEventCatalog: declared-events snapshot/schema pre-load failed',
        { error: err && err.message },
      );
    }

    // ---- E4: build inbound type validator from catalog snapshot ------------
    // Reuse the already-built _catalogDeclaredEvents snapshot so we don't call
    // getRegistry() a second time (preserves the idempotence contract in tests).
    const inboundMode = resolveInboundValidationMode();
    this._inboundTypeValidator = createInboundMessageValidator(this._catalogDeclaredEvents, inboundMode);

    this.logger.info && this.logger.info(
      'EventCatalog attached for outgoing frame validation',
      {
        mode: this._catalogValidationMode,
        inboundValidationMode: inboundMode,
        declaredEventCount: this._catalogDeclaredEvents
          ? this._catalogDeclaredEvents.size : 'unknown',
        payloadSchemaCount: this._declarationSchemas.size,
      },
    );
  }

  /**
   * Resolve catalog validation mode from env var.
   */
  private _resolveCatalogValidationMode(): 'off' | 'warn' | 'strict' {
    const raw = process.env.WSG_CATALOG_VALIDATION;
    if (!raw) return 'warn';
    const v = String(raw).trim().toLowerCase();
    if (v === 'off' || v === 'false' || v === '0') return 'off';
    if (v === 'strict') return 'strict';
    return 'warn';
  }

  /**
   * Hot-path validation against the attached EventCatalog.
   */
  private _validateFrameAgainstCatalog(channel: string, message: any): void {
    const catalog = this._eventCatalog;
    const mode = this._catalogValidationMode;
    if (!catalog || mode === 'off') return;

    const eventName = message && typeof message === 'object' ? message.type : undefined;
    if (typeof eventName !== 'string' || eventName.length === 0) return;

    this._catalogValidationMetrics.checks++;

    // Fast-reject path: snapshotted declared-events Set lookup.
    if (this._catalogDeclaredEvents) {
      if (!this._catalogDeclaredEvents.has(eventName)) {
        let registry: any;
        try { registry = catalog.getRegistry(); } catch (_e) { /* noop */ }
        if (!registry || typeof registry.get !== 'function' || !registry.get(eventName)) {
          this._catalogValidationMetrics.misses++;
          return;
        }
        // Backfill the snapshot so the next hit is fast.
        this._catalogDeclaredEvents.add(eventName);
      }
    }

    // Validate.
    let result: any;
    try {
      const registry = catalog.getRegistry();
      result = registry.validate(eventName, message);
    } catch (err: any) {
      this.logger.warn && this.logger.warn(
        'catalog validation infrastructure error',
        { channel, eventName, error: err && err.message },
      );
      return;
    }

    if (!result || result.valid) {
      this._catalogValidationMetrics.ok++;
      return;
    }

    const errorMsgs = (result.errors || []).map((e: any) => e.message).join('; ') || 'unknown error';
    if (mode === 'strict') {
      this._catalogValidationMetrics.thrown++;
      throw new Error(
        `[message-router] catalog validation failed for "${eventName}" on ${channel}: ${errorMsgs}`,
      );
    }
    this._catalogValidationMetrics.warned++;
    this.logger.warn && this.logger.warn(
      'catalog validation failed (warn mode)',
      { channel, eventName, errors: errorMsgs },
    );
  }

  /**
   * wave20-c1: validate an outbound signal frame payload against the
   * pre-loaded EventDeclaration schema for the given event type.
   *
   * Called from sendToChannel() immediately after _validateFrameAgainstCatalog
   * when a catalog is attached. Zero-cost when no schema is registered for
   * the event type (unknown events, type-level umbrella declarations without
   * a per-action schema, etc.).
   *
   * Mode is controlled by WSG_CATALOG_VALIDATION (same env as frame check):
   *   - warn (default): log warning on failure, do not throw
   *   - strict:         throw to reject the outbound frame
   *   - off:            skip entirely (guarded by caller)
   *
   * @param eventType - Value of message.type (declaration name)
   * @param message   - The full outbound frame
   */
  private _validatePayloadAgainstDeclaration(eventType: string, message: unknown): void {
    const schema = this._declarationSchemas.get(eventType);
    if (!schema) {
      this._payloadValidationMetrics.schemaNotFound++;
      return;
    }

    this._payloadValidationMetrics.checks++;

    let result: { ok: boolean; errors?: ReadonlyArray<{ path: string; message: string }> };
    try {
      result = this._payloadValidator.validate(schema, message);
    } catch (err: any) {
      // Validator infrastructure error — absorb silently to never break sendToChannel.
      this.logger.debug && this.logger.debug(
        'outbound payload validator infrastructure error',
        { eventType, error: err && err.message },
      );
      return;
    }

    if (result.ok) {
      this._payloadValidationMetrics.ok++;
      return;
    }

    const errorMsgs = (result.errors ?? []).map((e: any) => e.message).join('; ') || 'unknown error';
    const mode = this._catalogValidationMode;

    if (mode === 'strict') {
      this._payloadValidationMetrics.thrown++;
      throw new Error(
        `[message-router] outbound payload validation failed for "${eventType}": ${errorMsgs}`,
      );
    }

    this._payloadValidationMetrics.warned++;
    this.logger.warn && this.logger.warn(
      'Outbound signal payload failed schema validation',
      { eventType, errors: errorMsgs },
    );
  }

  /**
   * Wire a distributed-core PeerMessaging instance into this router.
   */
  attachPeerMessaging(peerMessaging: any): void {
    if (!peerMessaging || typeof peerMessaging.onPeerMessage !== 'function') {
      this.logger.debug && this.logger.debug(
        'attachPeerMessaging: instance missing or onPeerMessage unavailable; skipping',
      );
      return;
    }
    if (this.peerMessaging === peerMessaging) {
      // Already attached to this same instance — nothing to do.
      return;
    }
    if (this.peerMessaging) {
      // Replace: detach old handlers cleanly first.
      this.detachPeerMessaging();
    }
    this.peerMessaging = peerMessaging;

    // Backfill: for any channels already locally subscribed, register
    // their peer handler now.
    for (const channel of this.subscribedChannels) {
      this._registerPeerChannelHandler(channel);
    }

    this.logger.info && this.logger.info(
      'PeerMessaging attached for channel receive-side fan-out',
      { backfilled: this.subscribedChannels.size },
    );
  }

  /**
   * Drop all per-channel peer handlers and forget the PeerMessaging instance.
   */
  detachPeerMessaging(): void {
    for (const [, unsub] of this._peerMessageUnsubs) {
      try { if (typeof unsub === 'function') unsub(); } catch (_e) { /* noop */ }
    }
    this._peerMessageUnsubs.clear();
    this.peerMessaging = null;
  }

  /**
   * Register a `wsg.channel.<channel>` handler with the attached PeerMessaging.
   */
  _registerPeerChannelHandler(channel: string): void {
    if (!this.peerMessaging || typeof this.peerMessaging.onPeerMessage !== 'function') return;
    if (this._peerMessageUnsubs.has(channel)) return; // already registered

    const topic = `wsg.channel.${channel}`;
    try {
      const unsub = this.peerMessaging.onPeerMessage(topic, (ctx: any) => {
        this._handlePeerChannelMessage(channel, ctx);
      });
      this._peerMessageUnsubs.set(channel, unsub);
      this.logger.debug && this.logger.debug(
        `peer-receive: registered handler for topic ${topic}`,
      );
    } catch (err: any) {
      this.logger.warn && this.logger.warn(
        `peer-receive: onPeerMessage(${topic}) failed`,
        { error: err && err.message },
      );
    }
  }

  /**
   * Drop the handler for a channel.
   */
  _unregisterPeerChannelHandler(channel: string): void {
    const unsub = this._peerMessageUnsubs.get(channel);
    if (!unsub) return;
    try {
      if (typeof unsub === 'function') unsub();
    } catch (_e) { /* noop */ }
    this._peerMessageUnsubs.delete(channel);
  }

  /**
   * Inbound `wsg.channel.<channel>` envelope dispatcher.
   */
  _handlePeerChannelMessage(channel: string, ctx: any): void {
    try {
      const payload = (ctx && ctx.payload) || {};
      const fromNode = payload.fromNode || (ctx && ctx.from) || null;

      // Skip self-loops
      if (fromNode && fromNode === this.nodeManager.nodeId) {
        return;
      }

      this.noteChannelSequence(channel, payload.seq);
      const inner = (payload.message !== undefined) ? payload.message : payload;
      const messageWithMeta = (typeof inner === 'object' && inner !== null)
        ? { ...inner, _meta: { seq: payload.seq, nodeId: fromNode, timestamp: payload.timestamp } }
        : { data: inner, _meta: { seq: payload.seq, nodeId: fromNode, timestamp: payload.timestamp } };

      this.broadcastToLocalChannel(channel, messageWithMeta, payload.excludeClientId || null);

      // Notify interceptors
      for (const [, callback] of this.channelMessageInterceptors) {
        try {
          callback(channel, payload.message, fromNode);
        } catch (interceptorErr: any) {
          this.logger.error('Channel message interceptor error (peer path):', interceptorErr);
        }
      }

      this.logger.debug && this.logger.debug(
        `peer-receive: fanned out channel ${channel} from ${fromNode}`,
        { seq: payload.seq },
      );

      try {
        // eslint-disable-next-line global-require
        const m = require('../observability/metrics');
        if (m && typeof m.recordPeerReceivedOk === 'function') {
          m.recordPeerReceivedOk();
        }
      } catch (_metricsErr) { /* metrics optional */ }
    } catch (err: any) {
      this.logger.error && this.logger.error(
        `peer-receive: handler error on channel ${channel}`,
        { error: err && err.message, stack: err && err.stack },
      );
      try {
        // eslint-disable-next-line global-require
        const m = require('../observability/metrics');
        if (m && typeof m.recordPeerReceivedHandlerError === 'function') {
          m.recordPeerReceivedHandlerError();
        }
      } catch (_metricsErr) { /* metrics optional */ }
    }
  }

  /**
   * Handle direct messages from other nodes
   */
  handleDirectMessage(message: string, channel: string): void {
    const result = decodeDirectMessageEnvelope(message);
    if (!result.ok) {
      this.logger.warn('malformed direct message envelope', { error: result.error });
      return;
    }
    const data = result.value;
    this.sendToLocalClient(data.clientId, data.message);
  }

  /**
   * Handle broadcast messages from other nodes
   */
  handleBroadcastMessage(message: string, channel: string): void {
    const result = decodeBroadcastEnvelope(message);
    if (!result.ok) {
      this.logger.warn('malformed broadcast envelope', { error: result.error });
      return;
    }
    const data = result.value;
    if (data.fromNode !== this.nodeManager.nodeId) {
      this.broadcastToLocalClients(data.message, data.excludeClientId);
    }
  }

  private _hasLocalSubscriber(channel: string): boolean {
    return (this.nodeManager.getClientsForChannel?.(channel)?.size ?? 0) > 0;
  }

  /**
   * Handle channel messages from other nodes
   */
  handleChannelMessage(message: string, redisChannel: string): void {
    const result = decodeChannelMessageEnvelope(message);
    if (!result.ok) {
      this.logger.warn('malformed channel message envelope', { error: result.error });
      return;
    }
    const data = result.value;

    // The publisher's target list comes from a cache another node's subscribe
    // cannot invalidate, so for a peer's frame the local subscribers decide.
    // For this node's own frame the list does: a handoff flush leaves this
    // node out because its subscribers were already served.
    if (!data.targetNodes) return;
    if (!data.targetNodes.includes(this.nodeManager.nodeId)
        && (data.fromNode === this.nodeManager.nodeId || !this._hasLocalSubscriber(data.channel))) {
      return;
    }

    if (data.fromNode !== this.nodeManager.nodeId) this.noteChannelSequence(data.channel, data.seq);
    // Attach _meta with ordering info for client-side gap detection
    const messageWithMeta = typeof data.message === 'object' && data.message !== null
      ? { ...data.message as object, _meta: { seq: data.seq, nodeId: data.fromNode, timestamp: data.timestamp } }
      : { data: data.message, _meta: { seq: data.seq, nodeId: data.fromNode, timestamp: data.timestamp } };
    this.broadcastToLocalChannel(data.channel, messageWithMeta, data.excludeClientId);

    // Notify interceptors
    if (data.fromNode !== this.nodeManager.nodeId) {
      for (const [, callback] of this.channelMessageInterceptors) {
        try {
          callback(data.channel, data.message, data.fromNode);
        } catch (interceptorErr: any) {
          this.logger.error('Channel message interceptor error:', interceptorErr);
        }
      }
    }
  }

  /**
   * Send message to a local client.
   *
   * Audit #14 (sev-4) — delivery-confirmation semantics. Three distinct
   * drop classes are surfaced through `messages_dropped_total{reason}`:
   *
   *   - client_gone     : no entry in `localClients` for `clientId`. Most
   *                       commonly a cross-node peer-fanout that lost the
   *                       race against the client's local unregister.
   *   - socket_state    : entry exists but `ws.readyState !== OPEN`
   *                       (CONNECTING/CLOSING/CLOSED). The frame would be
   *                       silently swallowed by `wsSend` upstream; we
   *                       record the drop ourselves before that happens.
   *   - serialize_error : `JSON.stringify` threw, or `ws.send` threw
   *                       (typically EPIPE for a socket that died
   *                       between the readyState check and the send).
   *
   * Returns `true` only when the frame was handed to the underlying socket
   * without throwing. Note: this still does NOT confirm the frame was
   * flushed to the network — a follow-up PR will wire `ws.send`'s optional
   * callback parameter for that ack and (separately) a "delivery-failed"
   * notification back to the publishing peer so the peer can release call-
   * state without waiting for a sweeper. This PR's scope is bounded to
   * drop detection + the bounded-reason counter.
   */
  sendToLocalClient(clientId: string, message: any): boolean {
    const client = this.localClients.get(clientId);
    if (!client) {
      // Audit #14: cross-node peer-fanout most often lands here when the
      // target client just disconnected. Silent-drop today; now counted.
      this._recordSendDrop('client_gone');
      return false;
    }
    // Audit #14: readyState gate moved out of the if-branch so we can
    // record `socket_state` drops separately from `client_gone`. WebSocket
    // constants: 0 CONNECTING, 1 OPEN, 2 CLOSING, 3 CLOSED.
    if (client.ws.readyState !== 1) {
      this._recordSendDrop('socket_state');
      if (this.logger && typeof this.logger.debug === 'function') {
        this.logger.debug('sendToLocalClient skipped — socket not OPEN', {
          clientId, readyState: client.ws.readyState,
        });
      }
      return false;
    }
    // ---- EKS finding #12: latest-wins egress shedding (WSG_EGRESS_SHEDDING) -
    // Single funnel: every broadcast/direct/peer-fanout path lands here once
    // per recipient. For SHEDDABLE frame types ONLY (presence/cursor — never
    // chat/crdt/call/session/error), if this client's socket send buffer is
    // already backed up past the watermark, DROP rather than pile on. A
    // backed-up bufferedAmount means the consumer can't drain at line rate;
    // queuing a presence/cursor frame behind 256 KiB of already-stale frames
    // makes delivery arbitrarily late (EKS scenario H: p95 39s) which is
    // strictly worse than dropping for a latest-wins stream.
    //
    // SELF-HEALING BY DESIGN — no replay path needed: presence and cursor are
    // latest-wins streams. The very next frame for the same (client, sender)
    // fully supersedes the dropped one, so the client converges to correct
    // state on the next update with no gap-fill, ack, or resend. This is the
    // same self-healing property the B1 coalescer relies on (it drops absorbed
    // frames within a window); shedding just applies it under egress pressure
    // instead of under a coalesce window. Sheddable ⊇ nothing durable.
    //
    // Resolve-at-construction (_egressSheddingEnabled) keeps the flag-off path
    // byte-identical: the short-circuit below is the FIRST condition, so with
    // the flag off we never read .type, .bufferedAmount, or touch metrics.
    if (
      this._egressSheddingEnabled &&
      message !== null &&
      typeof message === 'object' &&
      EGRESS_SHEDDABLE_FRAME_TYPES.has((message as any).type)
    ) {
      const buffered = (client.ws as any).bufferedAmount;
      if (typeof buffered === 'number' && buffered > this._egressShedWatermarkBytes) {
        try {
          // eslint-disable-next-line global-require
          const m = require('../observability/metrics');
          if (m && typeof m.recordFrameShed === 'function') {
            m.recordFrameShed((message as any).type);
          }
        } catch (_metricsErr) { /* metrics optional */ }
        if (this.logger && typeof this.logger.debug === 'function') {
          this.logger.debug('sendToLocalClient shed latest-wins frame — socket over watermark', {
            clientId, frameType: (message as any).type, buffered,
            watermark: this._egressShedWatermarkBytes,
          });
        }
        return false;
      }
    }
    // ---- Observability gap (SLO2): fan-out delivery latency ------------------
    // This funnel is the single point every broadcast/direct/peer-fanout frame
    // passes through once per recipient. The swarm embeds metadata.t (sender
    // send timestamp, ms epoch) in presence/cursor frames; on the delivered
    // frame that lives at message.presence.metadata.t / message.cursor.metadata.t.
    // When present, observe (now - t)/1000 into the histogram — the in-Prometheus
    // version of the p95 the external swarm measures (previously unmeasurable
    // server-side). Cheap by construction: only a couple of property reads on the
    // already-validated object, no allocation, and only when a numeric timestamp
    // is actually present (absent → skipped, hot path untouched).
    const _senderTs = _extractSenderTimestamp(message);
    if (_senderTs !== null) {
      try {
        // eslint-disable-next-line global-require
        const m = require('../observability/metrics');
        if (m && typeof m.observeFanoutDeliveryLatency === 'function') {
          m.observeFanoutDeliveryLatency((Date.now() - _senderTs) / 1000);
        }
      } catch (_metricsErr) { /* metrics optional — never break delivery */ }
    }
    let messageStr: string;
    try {
      messageStr = typeof message === 'string' ? message : JSON.stringify(message);
    } catch (serializeErr: any) {
      // Audit #14: serialization throw is observable separately from
      // socket-side failures. A circular ref or BigInt in the payload
      // would land here.
      this._recordSendDrop('serialize_error');
      this.logger.error('Failed to serialize message for local client', {
        clientId, errorMessage: serializeErr && serializeErr.message,
      });
      return false;
    }
    try {
      // wsSend re-checks readyState internally (defense in depth against
      // a CLOSING transition that fired between our gate above and this
      // call); on any throw from the underlying ws.send we record a
      // serialize_error drop. ws.send throws EPIPE / "not open" on a
      // socket that died between the readyState check and the send.
      wsSend(client.ws, messageStr);
      return true;
    } catch (error: any) {
      // Audit #14: bucketed as `serialize_error` because the boundary
      // between "socket died mid-send" and "frame too big / encoding
      // error" can't be distinguished from ws.send's error shape alone.
      // The reason-set is deliberately small to keep label cardinality
      // bounded; adding a 4th `send_throw` bucket is a future call if
      // operational data shows it's worth the surface area.
      this._recordSendDrop('serialize_error');
      this.logger.error('Failed to send to local client', { clientId, errorMessage: error && error.message });
      this._scheduleDeferredUnregister(clientId);
      return false;
    }
  }

  /**
   * Internal hook for audit #14 telemetry. Wrapped in a try/catch so a
   * misconfigured/uninstalled metrics module never breaks the send path.
   * The metrics module is required lazily (same pattern used for the
   * recordPeerPublishFailure call sites above) so test files that stub
   * out the registry keep working.
   */
  private _recordSendDrop(reason: 'client_gone' | 'socket_state' | 'serialize_error'): void {
    try {
      // eslint-disable-next-line global-require
      const m = require('../observability/metrics');
      if (m && typeof m.recordMessageDrop === 'function') {
        m.recordMessageDrop(reason);
      }
    } catch (_metricsErr) { /* metrics optional */ }
  }

  /**
   * Schedule a deferred unregister of a client that was just observed dead.
   */
  private _scheduleDeferredUnregister(clientId: string): Promise<void> {
    const existing = this._pendingUnregisters.get(clientId);
    if (existing) return existing;

    const p = new Promise<void>((resolve) => {
      setImmediate(() => {
        Promise.resolve()
          .then(() => this.unregisterLocalClient(clientId))
          .catch((err: any) => {
            this.logger.error &&
              this.logger.error(
                `Deferred unregister failed for ${clientId}`,
                { error: err && err.message },
              );
          })
          .finally(() => {
            this._pendingUnregisters.delete(clientId);
            resolve();
          });
      });
    });
    this._pendingUnregisters.set(clientId, p);
    return p;
  }

  /**
   * Await all in-flight deferred unregisters.
   */
  async drainPendingUnregisters(): Promise<void> {
    if (!this._pendingUnregisters || this._pendingUnregisters.size === 0) {
      return;
    }
    await Promise.all(Array.from(this._pendingUnregisters.values()));
  }

  /**
   * Broadcast to local clients on a specific channel.
   * Uses batched sends with setImmediate for large recipient lists (>50).
   */
  broadcastToLocalChannel(channel: string, message: any, excludeClientId: string | null = null): number {
    const channelClients = this.nodeManager.getClientsForChannel(channel);
    const recipients: string[] = [];

    for (const clientId of channelClients) {
      if (clientId === excludeClientId) continue;
      recipients.push(clientId);
    }

    if (recipients.length === 0) return 0;

    // For small recipient lists, send synchronously (no overhead)
    if (recipients.length <= BROADCAST_BATCH_SIZE) {
      let sentCount = 0;
      for (const clientId of recipients) {
        if (this.sendToLocalClient(clientId, message)) {
          sentCount++;
        }
      }
      this.logger.debug('Broadcasted to local clients on channel', { sentCount, channel });
      return sentCount;
    }

    // For large recipient lists, batch with setImmediate to yield event loop
    let sentCount = 0;
    let index = 0;

    const sendBatch = () => {
      const end = Math.min(index + BROADCAST_BATCH_SIZE, recipients.length);
      for (; index < end; index++) {
        // `end` is bounded by recipients.length so recipients[index] is defined.
        if (this.sendToLocalClient(recipients[index]!, message)) {
          sentCount++;
        }
      }

      if (index < recipients.length) {
        setImmediate(sendBatch);
      } else {
        this.logger.debug('Broadcasted to local clients on channel (batched)', { sentCount, recipientCount: recipients.length, channel });
      }
    };

    sendBatch();
    return recipients.length; // Return expected count (actual may differ due to closed connections)
  }

  /**
   * Broadcast to all local clients.
   * Uses batched sends with setImmediate for large recipient lists (>50).
   */
  broadcastToLocalClients(message: any, excludeClientId: string | null = null): number {
    const recipients: string[] = [];

    for (const [clientId] of this.localClients) {
      if (clientId === excludeClientId) continue;
      recipients.push(clientId);
    }

    if (recipients.length === 0) return 0;

    // For small recipient lists, send synchronously (no overhead)
    if (recipients.length <= BROADCAST_BATCH_SIZE) {
      let sentCount = 0;
      for (const clientId of recipients) {
        if (this.sendToLocalClient(clientId, message)) {
          sentCount++;
        }
      }
      this.logger.debug('Broadcasted to local clients', { sentCount });
      return sentCount;
    }

    // For large recipient lists, batch with setImmediate to yield event loop
    let sentCount = 0;
    let index = 0;

    const sendBatch = () => {
      const end = Math.min(index + BROADCAST_BATCH_SIZE, recipients.length);
      for (; index < end; index++) {
        // `end` is bounded by recipients.length so recipients[index] is defined.
        if (this.sendToLocalClient(recipients[index]!, message)) {
          sentCount++;
        }
      }

      if (index < recipients.length) {
        setImmediate(sendBatch);
      } else {
        this.logger.debug('Broadcasted to local clients (batched)', { sentCount, recipientCount: recipients.length });
      }
    };

    sendBatch();
    return recipients.length; // Return expected count (actual may differ due to closed connections)
  }

  /**
   * Resolve clientIds for a set of authenticated userIds.
   *
   * Cross-node aware: returns every connected client (local or on a peer
   * node) authenticated as any of `userIds`, excluding `excludeClientId`.
   * Each match carries the owning `nodeId` so callers know whether the
   * downstream `sendToClient(clientId, ...)` will short-circuit locally
   * or fan out through the per-node direct-message Redis pub/sub channel
   * (`websocket:direct:<nodeId>`) — see `sendToClient` for that routing.
   *
   * Returns:
   *   { clientId, userId, nodeId }[]
   *
   * BREAKING: was previously synchronous and lacked `nodeId`. All call
   * sites must `await` and tolerate the extra field (additive — old
   * { clientId, userId } consumers keep working).
   *
   * Behaviour by mode:
   *   - Redis attached (multi-pod): reads the `websocket:user:<u>:clients`
   *     hash and merges with the local in-memory scan (so unauthenticated
   *     anonymous local clients are still seen — they never write to the
   *     index — and the local fastpath stays fast for the common case).
   *   - Standalone (no Redis): returns only the local in-memory scan.
   */
  async getClientsByUserId(
    userIds: string[],
    excludeClientId: string | null = null,
  ): Promise<Array<{ clientId: string; userId: string; nodeId: string }>> {
    if (!Array.isArray(userIds) || userIds.length === 0) return [];
    const wanted = new Set<string>();
    for (const id of userIds) {
      if (typeof id === 'string' && id.length) wanted.add(id);
    }
    if (wanted.size === 0) return [];

    // Dedupe by clientId so the same client cannot appear twice when a
    // local entry also shows up in the Redis hash (which is the normal
    // case — every local client also writes to the index).
    const byClient = new Map<string, { clientId: string; userId: string; nodeId: string }>();
    const localNodeId = this.nodeManager && this.nodeManager.nodeId;

    // Local in-memory pass — authoritative for this node's clients and a
    // catch-all for connections that never wrote to the index (e.g. tests
    // that mock nodeManager without addUserClient). Also filters out
    // sockets whose readyState is not OPEN — those are ghosts mid-close
    // whose unregister handler hasn't run yet.
    this.localClients.forEach((client: any, clientId: string) => {
      if (clientId === excludeClientId) return;
      const ctx = client && client.metadata && client.metadata.userContext;
      if (ctx && wanted.has(ctx.userId)) {
        // Liveness gate: skip sockets whose readyState is defined AND
        // not OPEN (1). When readyState is undefined we trust the
        // client — tests + non-ws transports register with bare
        // metadata objects and that's a valid local entry.
        const rs = client && client.ws && client.ws.readyState;
        if (typeof rs === 'number' && rs !== 1) {
          // Dead local socket — kernel/peer has closed but the close
          // handler hasn't completed yet. Skip and let the deferred
          // unregister path reap it; returning it as a target would
          // just bump the delivery-failure counter.
          return;
        }
        byClient.set(clientId, { clientId, userId: ctx.userId, nodeId: localNodeId });
      }
    });

    // Cross-node pass via the Redis-backed userId index. Missing helper
    // (standalone mode or a test that mocks nodeManager) → skip; the local
    // pass above is the correct answer for single-pod.
    if (typeof this.nodeManager.getClientsForUsers === 'function') {
      try {
        const remote = await this.nodeManager.getClientsForUsers(Array.from(wanted));
        for (const entry of remote as Array<{ userId: string; clientId: string; nodeId: string }>) {
          if (!entry || !entry.clientId) continue;
          if (entry.clientId === excludeClientId) continue;
          // Prefer the local view (already includes the authoritative
          // ws+metadata) over the Redis snapshot for the same clientId.
          if (byClient.has(entry.clientId)) continue;
          // Ghost-eviction: an entry claiming to be owned by THIS node
          // that we have NO localClients record of is a leftover from a
          // crashed/SIGKILL'd previous incarnation. Drop it from the
          // Redis hash so it stops showing up as a fan-out target. We
          // skip adding it to byClient too so this call doesn't try
          // (and fail) to deliver to it. Best-effort; failures are
          // already swallowed inside removeUserClient.
          if (entry.nodeId === localNodeId && !this.localClients.has(entry.clientId)) {
            if (typeof this.nodeManager.removeUserClient === 'function') {
              void this.nodeManager.removeUserClient(entry.userId, entry.clientId);
            }
            this.logger.warn('getClientsByUserId: evicted ghost userId-index entry', {
              userId: entry.userId,
              clientId: entry.clientId,
              nodeId: entry.nodeId,
            });
            continue;
          }
          byClient.set(entry.clientId, {
            clientId: entry.clientId,
            userId: entry.userId,
            nodeId: entry.nodeId,
          });
        }
      } catch (error: any) {
        this.logger.warn('getClientsByUserId: cross-node lookup failed', {
          errorMessage: error && error.message,
        });
      }
    }

    return Array.from(byClient.values());
  }

  /**
   * Get statistics about this node's routing
   */
  getStats(): object {
    return {
      nodeId: this.nodeManager.nodeId,
      localClients: this.localClients.size,
      subscribedChannels: this.subscribedChannels.size,
      channelDistribution: this.getChannelDistribution(),
    };
  }

  /**
   * Get the set of local client IDs subscribed to a given channel
   */
  getChannelClients(channel: string): string[] {
    return Array.from(this.nodeManager.getClientsForChannel(channel));
  }

  /**
   * Get distribution of clients across channels
   */
  getChannelDistribution(): Record<string, number> {
    const distribution: Record<string, number> = {};

    for (const client of this.localClients.values()) {
      for (const channel of client.channels) {
        distribution[channel] = (distribution[channel] || 0) + 1;
      }
    }

    return distribution;
  }

  /**
   * Cleanup when shutting down
   */
  async cleanup(): Promise<void> {
    this.logger.info('Cleaning up message router...');

    // Unregister all local clients
    const clientIds = Array.from(this.localClients.keys());
    for (const clientId of clientIds) {
      try {
        await this.unregisterLocalClient(clientId);
      } catch (error: any) {
        if (error.name !== 'ClientClosedError') {
          this.logger.warn('Error unregistering client during cleanup', { clientId, errorMessage: error && error.message });
        }
      }
    }

    // Unsubscribe from all Redis channels
    for (const channel of this.subscribedChannels) {
      try {
        await this.unsubscribeFromRedisChannel(channel);
      } catch (error: any) {
        if (error.name !== 'ClientClosedError') {
          this.logger.warn('Error unsubscribing from channel during cleanup', { channel, errorMessage: error && error.message });
        }
      }
    }

    // DC-PIPELINE-7: drop peer-receive handlers so we don't leak
    // listeners or fire callbacks against a torn-down router.
    this.detachPeerMessaging();

    // Stop the channelSequences sweeper so cleanup() never leaves a
    // stray timer keeping the event loop (or test runner) alive.
    // Wave 8 Phase 1: the field now holds a PeriodicSweep instance whose
    // stop() returns a Promise that resolves after any in-flight tick
    // settles; await it so cleanup is truly complete on return.
    if (this._channelSequencesSweepTimer) {
      await this._channelSequencesSweepTimer.stop();
      this._channelSequencesSweepTimer = null;
    }

    // B1: drop any pending coalesced presence/cursor frames without
    // dispatching — they're ephemeral, and flushing through a torn-down
    // Redis client would only error. Also cancels the unref'd timers.
    this._fanoutCoalescer.shutdown();

    // B2: stop the hinted-handoff replay probe + expiration sweep. Queued
    // frames are dropped for the same reason the coalescer drops — the
    // Redis client backing the broadcast worst case is going away too.
    this._ownerSendHandoff.shutdown();

    // Lane 2: unsubscribe from the user-client mirror feed + drop the
    // local mirror so a hot-reloaded router doesn't accumulate stale
    // entries from the previous incarnation.
    if (this.pubSub) {
      const subId = this._pubSubSubscriptionIds.get(USER_CLIENT_TOPIC);
      if (subId) {
        try { this.pubSub.unsubscribe(subId); } catch { /* */ }
        this._pubSubSubscriptionIds.delete(USER_CLIENT_TOPIC);
      }
    }
    this._userIdMirror.clear();

    this.localClients.clear();
    this.subscribedChannels.clear();
    this.pendingChannels.clear();
    this.channelSequences.clear();
    this.channelSequenceLastTouch.clear();

    this.logger.info('Message router cleanup completed');
  }

  // ---------------------------------------------------------------------------
  // DC v0.36.0: dynamic channel config (operator → RealtimeChannel CRD)
  // ---------------------------------------------------------------------------

  /**
   * Store a RealtimeChannelConfig pushed by the operator.
   * Called by GatewayControlPlane when the ControlPlaneChannel delivers a
   * new config payload. Idempotent — repeated calls overwrite the previous
   * config for the same channel name.
   *
   * The config supplements existing static channel handling: channels that
   * have no stored config continue to work exactly as before (no-op lookup).
   */
  registerChannelConfig(config: import('../control-plane/types').RealtimeChannelConfig): void {
    if (!config || typeof config.name !== 'string') {
      this.logger.warn('[message-router] registerChannelConfig: invalid config (missing name)', { config });
      return;
    }
    this._channelConfigs.set(config.name, config);
    this.logger.info('[message-router] registered dynamic channel config', {
      channel: config.name,
      enabled: config.enabled,
      persistence: config.persistence,
    });
  }

  /**
   * Return the operator-pushed config for `channel`, or `null` if none has
   * been registered. Callers should treat `null` as "no dynamic config —
   * use static defaults".
   */
  getChannelConfig(channel: string): import('../control-plane/types').RealtimeChannelConfig | null {
    return this._channelConfigs.get(channel) ?? null;
  }
}

// PR-W1.4: surface the per-channel-class predicate + the prefix list for
// tests and other consumers that need to mirror the routing decision.
// Attached after the class declaration so the namespace merges cleanly
// with the CommonJS `export = MessageRouter` default.
(MessageRouter as any).OWNER_ROUTED_PREFIXES = OWNER_ROUTED_PREFIXES;
(MessageRouter as any).isOwnerRoutedChannel = isOwnerRoutedChannel;
(MessageRouter as any).DEFAULT_MAX_CHANNELS_PER_CLIENT = DEFAULT_MAX_CHANNELS_PER_CLIENT;
(MessageRouter as any).resolveMaxChannelsPerClient = resolveMaxChannelsPerClient;

export = MessageRouter;
