// config/constants.ts
/**
 * Centralized configuration constants for the WebSocket Gateway.
 *
 * All magic numbers that were previously scattered across services, middleware,
 * and core modules live here so they can be tuned in one place.
 *
 * CRDT-specific constants (snapshot debounce, batch windows, DynamoDB tables, etc.)
 * remain in src/services/crdt/config.js to keep that subsystem self-contained.
 */

// ---------------------------------------------------------------------------
// Timing / keepalive
// ---------------------------------------------------------------------------

/** WebSocket ping/pong keepalive interval (ms). */
export const KEEPALIVE_INTERVAL_MS = 30000;

/** Node heartbeat interval — how often each node pings Redis (ms). */
export const HEARTBEAT_INTERVAL_MS = 30000;

/** Node heartbeat key expiry in Redis (seconds). Stale nodes expire after this. */
export const HEARTBEAT_EXPIRE_SEC = 90;

/** Metrics flush interval (ms). CloudWatch metrics are emitted this often. */
export const METRICS_FLUSH_INTERVAL_MS = 60000;

/** Redis reconnect retry delay (ms). */
export const REDIS_RETRY_DELAY_MS = 2000;

/** Redis reconnect strategy — base multiplier per retry (ms). */
export const REDIS_RECONNECT_BASE_MS = 50;

/** Redis reconnect strategy — max backoff cap (ms). */
export const REDIS_RECONNECT_MAX_MS = 1000;

// ---------------------------------------------------------------------------
// Rate limits (messages per second per client)
// ---------------------------------------------------------------------------

export const RATE_LIMITS: Record<string, number> = {
    cursor: 40,
    crdt: 500,
    awareness: 60,
    general: 100,
    // P5 (H1) — call signaling has very low legitimate frequency
    // (one invite per call, one accepted, one ended). A burst above
    // 5/sec is a runaway script or a harassment campaign. Cap hard.
    call: 5,
    // Call QUERIES and live state (`status`, `meta`, `participant-state`,
    // `user-status`) get their own bucket so a burst of them can never starve
    // a signalling edge. Before, all call frames shared the 5/sec above; a
    // client re-asking `status` in a loop used the budget and the gateway
    // refused that person's `accepted` — "Frank never joined" (document calls
    // lane C, 2026-09-25: every 02 scene hit the limit around the accept).
    'call-query': 30,
    // `status` alone stays tight (5/sec), in a bucket of its own: RM's
    // useDocumentCall can echo `active-call` → `status` without converging
    // (lane B request in the document-calls C.md); refusing the excess is
    // what breaks that loop, and it must not cost the person their accept.
    'call-status': 5,
    // Package 17: every inbound frame, counted BEFORE it is parsed — valid,
    // malformed or refused later. Above the largest per-type budget (crdt 500)
    // so it only bites a client flooding frames the type buckets never saw.
    frame: 600,
    // Frames over MAX_PAYLOAD_SIZE_BYTES (only crdt seedDocument may be one,
    // up to 8 MiB). A document is seeded once; two a second is generous and
    // bounds how much JSON a client can make the gateway parse.
    'large-frame': 2,
};

/**
 * Phase 53 — per-user (cross-connection) rate limits. Applied as a second
 * dimension in addition to the existing per-client limits above. A single
 * userId opening N WebSocket connections cannot exceed these limits in
 * aggregate — preventing fan-out bypass of the per-client cap.
 *
 * Defaults sized so legitimate clients are unaffected: ~60 reads/sec/user
 * across all read-shaped frames is well above normal interactive usage but
 * still slams the brakes on a runaway script holding many sessions open.
 * Tune via the env-config layer once operator telemetry is in.
 */
export const PER_USER_RATE_LIMITS: Record<string, number> = {
    cursor: 60,    // 60/sec/user across all their connections
    crdt: 800,     // CRDT updates can legitimately burst
    awareness: 80,
    general: 60,   // ~60 read-shaped actions/sec/user
    call: 10,      // 10/sec/user across all their tabs — accommodates
                   // multi-tab accept-then-end flows without enabling
                   // mass-invite abuse from one account.
    'call-query': 60, // meta / participant-state / user-status
    'call-status': 10,
    frame: 1200,
    'large-frame': 4,
};

/** Rate limiter cleanup interval — remove stale buckets (ms). */
export const RATE_LIMIT_CLEANUP_INTERVAL_MS = 60000;

/** Rate limiter — buckets older than this are garbage-collected (ms). */
export const RATE_LIMIT_STALE_WINDOW_MS = 5000;

// ---------------------------------------------------------------------------
// Presence
// ---------------------------------------------------------------------------

/** Presence heartbeat check interval (ms). */
export const PRESENCE_HEARTBEAT_INTERVAL_MS = 30000;

/** Mark a client as offline after this period of inactivity (ms). */
export const PRESENCE_TIMEOUT_MS = 60000;

/** Stale-client cleanup threshold (ms). */
export const PRESENCE_STALE_THRESHOLD_MS = 90000;

/** Stale-client cleanup sweep interval (ms). */
export const PRESENCE_CLEANUP_INTERVAL_MS = 30000;

/** Delay before fully removing a disconnected client's presence data (ms). */
export const PRESENCE_DISCONNECT_DELAY_MS = 5000;

// ---------------------------------------------------------------------------
// Metadata validation (shared by chat + presence services)
// ---------------------------------------------------------------------------

/** Maximum number of keys allowed in a metadata object. */
export const MAX_METADATA_KEYS = 20;

/** Maximum serialized size of a metadata object (bytes). */
export const MAX_METADATA_SIZE = 4096;

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

/** Max messages kept in per-channel LRU cache. */
export const CHAT_MAX_MESSAGES_PER_CHANNEL = 100;

/** Interval for cleaning up empty channel caches (ms). */
export const CHAT_CACHE_CLEANUP_INTERVAL_MS = 300000;

/** Default number of history messages returned on join. */
export const CHAT_DEFAULT_HISTORY_LIMIT = 50;

/** Number of history messages sent when a client first joins a channel. */
export const CHAT_JOIN_HISTORY_LIMIT = 20;

/** Maximum length of a single chat message (characters). */
export const CHAT_MAX_MESSAGE_LENGTH = 1000;

// ---------------------------------------------------------------------------
// Cursor
// ---------------------------------------------------------------------------

/** Throttle interval for cursor updates (ms). */
export const CURSOR_THROTTLE_INTERVAL_MS = 250;

/** TTL for cursor data before it's considered stale (ms). */
export const CURSOR_TTL_MS = 30000;

/** Stale-cursor cleanup sweep interval (ms). */
export const CURSOR_CLEANUP_INTERVAL_MS = 10000;

// ---------------------------------------------------------------------------
// Reactions
// ---------------------------------------------------------------------------

/** Maximum recent reactions kept in memory per channel. */
export const REACTION_MAX_HISTORY = 50;

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

/** Session TTL (seconds). Sessions expire after 24 hours. */
export const SESSION_TTL_SEC = 86400;

/** Max sessions held in the local LRU cache. */
export const SESSION_LRU_MAX = 10000;

/**
 * Max queued degraded-mode session writes that retry once Redis recovers.
 * Bounded to cap memory under a long Redis outage. Audit #17.
 */
export const SESSION_DEGRADED_WRITE_QUEUE_MAX = 1000;

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Maximum WebSocket message payload size (bytes). */
export const MAX_PAYLOAD_SIZE_BYTES = 65536;

/**
 * The one admitted exception to MAX_PAYLOAD_SIZE_BYTES: a `crdt seedDocument`
 * (the initial binary migration of a document) may carry up to 8 MiB of
 * update plus 2 KiB of envelope. Authorization still requires the narrow
 * seed grant; this only sizes the frame.
 */
export const MAX_SEED_PAYLOAD_SIZE_BYTES = 8 * 1024 * 1024 + 2048;

/**
 * `maxPayload` handed to the `ws` server: the largest frame any validator
 * will admit. Anything bigger is refused at the socket (close 1009) before
 * it is buffered or parsed (NFR §5 #20) — without this, a 9 MB frame was
 * fully read and JSON-parsed before the 64 KB check rejected it.
 */
export const MAX_WS_FRAME_BYTES = MAX_SEED_PAYLOAD_SIZE_BYTES;

/**
 * Maximum channel name length (characters).
 *
 * Sized for GAP B.2 org-prefixed names: `org:<orgId>:<uuid>` is 41 chars plus
 * the orgId — the old cap of 50 left only 9 chars of org headroom. 100 gives
 * ~59, which covers Cognito group / tenant-slug-sized org ids while staying a
 * meaningful DoS bound on the per-channel keyspace.
 */
export const MAX_CHANNEL_NAME_LENGTH = 100;

// ---------------------------------------------------------------------------
// Broadcast batching
// ---------------------------------------------------------------------------

/** Number of recipients before switching to batched (setImmediate) broadcast. */
export const BROADCAST_BATCH_SIZE = 50;

/**
 * B1 (WAVE-PLAN-2026-06-10) — default flush window for the flag-gated
 * presence/cursor fan-out coalescer (src/core/fanout-coalescer.ts).
 * Only active when WSG_COALESCE_FANOUT=true; override the window via
 * WSG_COALESCE_FANOUT_WINDOW_MS.
 */
export const FANOUT_COALESCE_WINDOW_MS = 75;

/**
 * B2 (WAVE-PLAN-2026-06-10) — defaults for the flag-gated owner-routed
 * peer-send hinted-handoff queue (src/core/owner-send-handoff.ts). Only
 * active when WSG_HINTED_HANDOFF=true; override per-knob via
 * WSG_HINTED_HANDOFF_MAX_PER_PEER / WSG_HINTED_HANDOFF_MAX_AGE_MS /
 * WSG_HINTED_HANDOFF_RETRY_MS.
 */
/** Max queued frames per unreachable peer; the oldest overflows to broadcast. */
export const HINTED_HANDOFF_MAX_PER_PEER = 500;
/** Max age of a queued frame before it expires to broadcast (ms). */
export const HINTED_HANDOFF_MAX_AGE_MS = 10_000;
/** Replay-probe interval — how often peers with queued frames are retried (ms). */
export const HINTED_HANDOFF_RETRY_INTERVAL_MS = 1_000;

// ---------------------------------------------------------------------------
// Egress load shedding (EKS finding #12)
// ---------------------------------------------------------------------------

/**
 * Flag-gated latest-wins frame shedding at the per-client socket egress
 * funnel (src/core/message-router.ts → sendToLocalClient). Only active when
 * WSG_EGRESS_SHEDDING=true; resolved at MessageRouter construction.
 *
 * Rationale (EKS-DISCOVERY-2026-06-11 finding #12): at 200 clients / ~4k
 * frames/s the gateway pinned at the 500m CPU limit and queued egress
 * UNBOUNDEDLY in per-socket send buffers — delivery collapsed to p50 6.4s /
 * p95 39s with ZERO rejections. The B1 coalescer (WSG_COALESCE_FANOUT) bounds
 * SOURCE rate per (channel,sender) but per-CLIENT egress still multiplies by
 * group size and piles into ws.bufferedAmount. For latest-wins frame types a
 * 39s-late frame is strictly worse than a dropped one.
 *
 * When a sheddable frame is about to be written to a client whose
 * ws.bufferedAmount already exceeds WSG_EGRESS_SHED_WATERMARK_BYTES, we DROP
 * it instead of writing. SHEDDABLE = presence/cursor ONLY — both are
 * self-healing latest-wins streams (the next frame fully supersedes the
 * dropped one), so no replay is needed by design. Chat / crdt / call /
 * session / error frames are NEVER shed.
 */

/** Per-client socket send-buffer watermark (bytes). Above this, sheddable
 *  (presence/cursor) frames are dropped instead of written. Override via
 *  WSG_EGRESS_SHED_WATERMARK_BYTES. 256 KiB — a backed-up socket well past
 *  any single coalesced frame, indicating the consumer cannot keep up. */
export const EGRESS_SHED_WATERMARK_BYTES = 262144;

/** Frame types eligible for egress shedding — latest-wins, self-healing
 *  streams only. Mirrors the coalescer's COALESCIBLE_FRAME_TYPES by design:
 *  if a frame can be coalesced (next supersedes prev), it can be shed. */
export const EGRESS_SHEDDABLE_FRAME_TYPES: ReadonlySet<string> = new Set([
    'presence',
    'cursor',
]);

// ---------------------------------------------------------------------------
// Aggregate send-admission for lossless classes (EKS finding #15)
// ---------------------------------------------------------------------------

/**
 * Flag-gated node-wide aggregate send-admission for LOSSLESS inbound publish
 * frames (src/core/send-admission.ts → MessageRouter.validateAndRateLimit).
 * Only active when WSG_SEND_ADMISSION=true; resolved at MessageRouter
 * construction.
 *
 * Rationale (EKS-DISCOVERY-2026-06-11 finding #15): chat is lossless — it
 * CANNOT shed (every message must arrive) and CANNOT coalesce (merging two
 * sends is data loss), so neither the B1 coalescer (WSG_COALESCE_FANOUT) nor
 * the EKS#12 egress shedder (WSG_EGRESS_SHEDDING) can protect it. Under
 * aggregate overload (60 clients × 8/s ≈ 480 msgs/s in, ×10 fanout ≈ 4.8k
 * deliveries/s on a 1.5 vCPU share) chat queued into p50 9.1s / p95 29s with
 * 58% effective loss and ZERO client-visible pushback. The per-CLIENT rate
 * limits all passed (8/s each); the wall was the AGGREGATE node-wide inbound
 * publish rate, which nothing bounded.
 *
 * A node-wide token bucket admits lossless publishes (chat send + crdt
 * update — NOT subscribes/history/presence/cursor) at WSG_SEND_ADMISSION_RATE
 * frames/s with a WSG_SEND_ADMISSION_BURST ceiling. Over-rate sends are
 * rejected with a structured SEND_REJECTED_OVERLOAD error frame carrying a
 * bounded retryAfterMs, BEFORE the frame is persisted or fanned out — so the
 * client backs off instead of piling into the overload.
 */

/** Node-wide refill rate (frames/s) for lossless send-admission. Override via
 *  WSG_SEND_ADMISSION_RATE.
 *
 *  EKS finding #18 (measured 2026-06-12): 300/s/node (900/s cluster) still
 *  OVER-admitted into a liveness-starvation collapse — even after rejecting
 *  ~22% of sends, the admitted ~900/s × fanout + the cost of emitting rejection
 *  frames saturated the event loop and cascaded the fleet. Lowered to 200/s/node
 *  (600/s cluster) so admitted work stays below the threshold where the loop can
 *  no longer answer /livez. Pairs with the connection-saturation readiness tier
 *  (the cascade-breaker) — admission throttles per-frame work, readiness sheds
 *  whole NEW connections. */
export const SEND_ADMISSION_RATE_FRAMES_PER_SEC = 200;

/** Burst ceiling (frames) for the node-wide lossless send-admission bucket.
 *  Override via WSG_SEND_ADMISSION_BURST. 600 == 2s of rate, absorbing a
 *  short legitimate burst before steady-state admission kicks in. */
export const SEND_ADMISSION_BURST_FRAMES = 600;

// ---------------------------------------------------------------------------
// Node Manager — Redis cache
// ---------------------------------------------------------------------------

/** Local cache TTL for channel-to-nodes mapping (ms). */
export const CHANNEL_NODES_CACHE_TTL_MS = 5000;

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

/** JWKS client cache max age (ms). */
export const JWKS_CACHE_MAX_AGE_MS = 3600000;

/** JWKS rate limit — max requests per minute. */
export const JWKS_REQUESTS_PER_MINUTE = 10;

/** IVS Chat token session duration (minutes). */
export const IVS_SESSION_DURATION_MINUTES = 60;

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------

/** Max activity history items kept in Redis per channel. */
export const ACTIVITY_MAX_HISTORY_ITEMS = 200;

/** TTL for activity history lists in Redis (seconds). */
export const ACTIVITY_HISTORY_TTL_SEC = 86400;

/**
 * Max attempts to publish `activity.recorded` to the message-queue via the
 * event-catalog before giving up. After this many failures we increment the
 * `activity_publish_failures_total` counter and drop the durable copy. The
 * live WS broadcast is unaffected — only the durable analytics/replay copy is
 * at risk, which the operator can backfill from logs if necessary.
 *
 * Phase Wave 2 / GW-5 introduced this when the inline-DDB fallback was
 * removed; message-queue is now the sole durable path (MQ Phase 1 added
 * `MESSAGE_QUEUE_STORE=ddb` durable persistence).
 */
export const ACTIVITY_PUBLISH_MAX_ATTEMPTS = 3;

/** Exponential-backoff base delay (ms) between activity-publish retries. */
export const ACTIVITY_PUBLISH_BACKOFF_BASE_MS = 50;

// ---------------------------------------------------------------------------
// Redis key prefixes
// ---------------------------------------------------------------------------

export const REDIS_KEY_PREFIXES: Record<string, string> = {
    session: 'session:',
    presence: 'presence:',
    cursor: 'cursor:',
    crdtSnapshot: 'crdt:snapshot:',
    docMeta: 'doc:meta:',
    docList: 'doc:list',
    activityHistory: 'activity:history:',
    websocketNodes: 'websocket:nodes',
    websocketNode: 'websocket:node:',
    websocketClient: 'websocket:client:',
    websocketChannel: 'websocket:channel:',
    websocketRoute: 'websocket:route:',
    websocketDirect: 'websocket:direct:',
    websocketBroadcast: 'websocket:broadcast:all',
};
