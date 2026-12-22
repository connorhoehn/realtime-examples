// middleware/rate-limiter.ts

import { TokenBucket, PeriodicSweep } from 'distributed-core';
import { ErrorCodes } from '../utils/error-codes';
import {
    RATE_LIMITS,
    RATE_LIMIT_CLEANUP_INTERVAL_MS,
    RATE_LIMIT_STALE_WINDOW_MS,
    PER_USER_RATE_LIMITS,
} from '../config/constants';

/** Call frames that read or report state — never an invite, answer or hang-up. */
const CALL_QUERY_ACTIONS: ReadonlySet<string> = new Set(['meta', 'participant-state', 'user-status']);

interface RateBucket {
    /** Token bucket driving allow/deny — capacity == limit, refill == limit/sec. */
    tb: TokenBucket;
    /** Count of checkLimit() calls in the current window (for visible reporting). */
    count: number;
    /** Start of the current 1-second window (for visible reporting + GC). */
    windowStart: number;
}

interface RateLimitResult {
    allowed: boolean;
    code?: string;
    current: number;
    limit: number;
    remaining: number;
    resetIn: number;
    /**
     * Phase 53 — when both per-client AND per-user buckets are checked,
     * the denying dimension is recorded here ('client' or 'user'). Undefined
     * for legacy single-dimension callers so existing behavior is unchanged.
     */
    deniedBy?: 'client' | 'user';
}

/**
 * Optional context for combined per-IP + per-user admission. When passed to
 * {@link RateLimiter.checkLimit}, the limiter consults BOTH dimensions: the
 * caller's client/IP bucket AND the per-user bucket keyed by `userId`. The
 * request is denied if EITHER bucket is exceeded — and the response's
 * `deniedBy` field tells the caller which dimension said no.
 *
 * When `userId` is omitted (or {@link RateLimitContext} itself is omitted),
 * only the per-client dimension is consulted — preserving the legacy
 * single-dimension behavior so WS frame routing keeps working unchanged.
 */
interface RateLimitContext {
    userId?: string | null;
}

/**
 * Options for the multi-node-aware {@link RateLimiter}. The `redisClient`
 * + `clusterSize` pair governs whether the limiter activates its Redis-backed
 * cross-node path (PR-W2.5 / audit #16) or stays on the legacy in-memory
 * fast path. When either is missing — or `clusterSize === 1` — the limiter
 * stays in-memory verbatim. See N=1 fast-path comment in checkLimit().
 */
interface RateLimiterOptions {
    /**
     * node-redis v4+ client (returned by `redis.createClient()`). Optional —
     * when null/undefined, the limiter stays in-memory regardless of
     * `clusterSize`. Standalone-mode boot (Redis unavailable) and tests
     * benefit from this fallback path.
     */
    redisClient?: any;
    /**
     * How many gateway processes share the Redis (the fleet size, not the
     * in-process node count). A function is asked on every check, because
     * peers come and go. At 1 the limiter stays in-memory: there is nothing
     * to aggregate. The Redis path engages at N >= 2. Defaults to 1.
     */
    clusterSize?: number | (() => number);
}

/** How long a failed Redis call keeps the limiter on its in-memory buckets. */
const REDIS_DEGRADED_RETRY_MS = 30_000;

/**
 * Atomic token-bucket Lua script. Runs inside a single Redis EVAL call so
 * the "fetch tokens, check, decrement, write back" sequence cannot race
 * across N nodes hitting the same user/client key concurrently.
 *
 * KEYS[1] = bucket hash key (e.g. "ratelimit:user:<userId>:<msgType>")
 * ARGV[1] = capacity (max tokens, == limit)
 * ARGV[2] = refill rate (tokens/sec, == limit)
 * ARGV[3] = now (ms, server-decided to avoid relying on Redis TIME for
 *           ms precision)
 * ARGV[4] = ttl seconds (key expiry)
 *
 * Returns: { allowed (0|1), remaining (int), count (window-cumulative int) }
 *
 * State stored under the bucket hash:
 *   tokens          — current token balance (float)
 *   last_refill_ms  — last time the bucket was refilled (epoch ms)
 *   count           — count of attempts in the current 1s window (for
 *                     observability parity with the legacy result shape)
 *   window_start_ms — start of the current 1s window (epoch ms)
 *
 * Refill model: capacity == 1-second limit, refillRate == limit/sec.
 * Window roll: when (now - window_start_ms) >= 1000, count resets to 1 and
 * window_start_ms = now. This preserves the historical fixed-window-of-N
 * reporting semantics that the legacy in-memory path exposes.
 */
const TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_rate = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local ttl = tonumber(ARGV[4])

local state = redis.call('HMGET', key, 'tokens', 'last_refill_ms', 'count', 'window_start_ms')
local tokens = tonumber(state[1])
local last_refill_ms = tonumber(state[2])
local count = tonumber(state[3])
local window_start_ms = tonumber(state[4])

if tokens == nil then
  tokens = capacity
  last_refill_ms = now
  count = 0
  window_start_ms = now
end

-- Refill (token-bucket math): elapsed_sec * refill_rate, capped at capacity.
local elapsed_ms = now - last_refill_ms
if elapsed_ms < 0 then elapsed_ms = 0 end
local refill = (elapsed_ms / 1000.0) * refill_rate
tokens = math.min(capacity, tokens + refill)
last_refill_ms = now

-- Reset the 1s reporting window if it has rolled. Count tracks ATTEMPTS,
-- not allowed-only, matching the legacy bucket.count++ semantics.
if (now - window_start_ms) >= 1000 then
  count = 0
  window_start_ms = now
end
count = count + 1

local allowed = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
end

redis.call('HMSET', key, 'tokens', tokens, 'last_refill_ms', last_refill_ms, 'count', count, 'window_start_ms', window_start_ms)
redis.call('EXPIRE', key, ttl)

local remaining = math.floor(tokens)
return { allowed, remaining, count }
`;

/**
 * In-memory per-(client,messageType) rate limiter with optional per-user
 * dimension overlay (Phase 53) AND optional Redis-backed cross-node
 * aggregation (PR-W2.5 — audit finding #16).
 *
 * ## Algorithm
 *
 * Admission decisions are delegated to DC's `TokenBucket`
 * (`cluster/admission/TokenBucket`) configured so that capacity == 1-second
 * limit, refillRate == limit/sec, maxBurstSeconds == 1 — which matches the
 * historical fixed-window-of-N semantics: at most `limit` calls per 1-second
 * window, fully refilled after the window elapses.
 *
 * The wrapping {@link RateBucket} tracks a per-window counter so the
 * public result fields (`current`, `remaining`, `resetIn`) and the existing
 * `_cleanup` GC contract remain bit-identical to the previous bespoke
 * implementation.
 *
 * Phase 53 adds an OPTIONAL per-user dimension: when the caller passes a
 * `RateLimitContext` with a `userId`, the limiter also consults a per-user
 * bucket sized via {@link PER_USER_RATE_LIMITS} (defaults to 60 actions/sec
 * for "general" — i.e. ~3600/min). Multiple WS connections from the same
 * userId share the per-user budget, preventing a single account from
 * fanning out across N connections to bypass the per-client cap.
 *
 * ## Multi-node aggregation (PR-W2.5)
 *
 * The legacy in-memory `Map<userId, bucket>` is per-node. Under N nodes,
 * a documented 60-rps per-user cap becomes 60×N rps — audit finding #16.
 * When the limiter is constructed with `redisClient` AND the fleet size is >= 2,
 * per-user and per-client buckets are stored in Redis under
 * `ratelimit:user:<userId>:<msgType>` / `ratelimit:client:<clientId>:<msgType>`
 * and consulted via an atomic Lua script (TOKEN_BUCKET_LUA) so the
 * "read-check-decrement-write" sequence cannot race across nodes.
 *
 * ### N=1 fast path
 *
 * When `clusterSize === 1` OR `redisClient` is null (Redis unavailable or
 * standalone-mode boot), the Redis path is bypassed entirely — no
 * round-trip, no Lua call. This preserves the legacy hot-path latency
 * (~tens of microseconds) for the common single-node deployment that
 * everyone runs in dev/staging today (see `WSG_CLUSTER_SIZE=1` default
 * in cluster-bootstrap).
 *
 * ### Redis-outage fallback
 *
 * If the Redis EVAL throws (connection drop, Lua error, etc.), the limiter
 * catches the error and falls through to the in-memory path for that
 * specific request. This means a brief Redis outage degrades to per-node
 * lossy limits — better than locking up the WS frame path. The fallback
 * is logged at warn level so the operator sees the degradation.
 *
 * ## Backwards-compatible
 *
 * Callers that don't pass a context get the original single-dimension
 * behavior verbatim, and the existing 17 unit tests continue to pass
 * unchanged. The constructor's second `options` arg is OPTIONAL so the
 * legacy `new RateLimiter(logger)` call sites still work.
 */
class RateLimiter {
    private logger: any;
    private limits: Record<string, number>;
    private perUserLimits: Record<string, number>;
    private clients: Map<string, Map<string, RateBucket>>;
    /** Phase 53 — per-user bucket store, keyed by `${userId}::${messageType}`. */
    private users: Map<string, Map<string, RateBucket>>;
    private _cleanupInterval: PeriodicSweep;

    // PR-W2.5 — Redis-backed cross-node aggregation. See class docstring.
    private redisClient: any | null;
    private clusterSize: () => number;
    private _redisDegraded: boolean = false;
    private _redisRetryAt = 0;

    constructor(logger: any, options: RateLimiterOptions = {}) {
        this.logger = logger;

        // Rate limits (messages per second)
        this.limits = { ...(RATE_LIMITS as Record<string, number>) };
        this.perUserLimits = { ...(PER_USER_RATE_LIMITS as Record<string, number>) };

        // Map<clientId, Map<messageType, RateBucket>>
        this.clients = new Map();
        // Map<userId, Map<messageType, RateBucket>>
        this.users = new Map();

        // Periodic cleanup of stale entries
        this._cleanupInterval = new PeriodicSweep({
            intervalMs: RATE_LIMIT_CLEANUP_INTERVAL_MS,
            fn: () => this._cleanup(),
        });
        this._cleanupInterval.start();

        // PR-W2.5 wiring. Both must be present to enable the cross-node
        // Redis path; either being absent activates the N=1 fast path.
        this.redisClient = options.redisClient || null;
        const size = options.clusterSize;
        const fixed = Number.isFinite(size as number) && (size as number) >= 1 ? Math.floor(size as number) : 1;
        this.clusterSize = typeof size === 'function' ? size : () => fixed;
    }

    /**
     * Whether this limiter is currently using the Redis-backed cross-node
     * path. False when N=1, when no redisClient was provided, or when the
     * limiter is in the post-failure degraded mode, which ends by itself
     * after REDIS_DEGRADED_RETRY_MS. Exposed for tests and
     * for operator-facing health dashboards.
     */
    isRedisBacked(): boolean {
        if (this._redisDegraded && Date.now() >= this._redisRetryAt) this._redisDegraded = false;
        return this.redisClient !== null && this.clusterSize() >= 2 && !this._redisDegraded;
    }

    /**
     * Check if a client is within their rate limit.
     *
     * @param clientId - Client identifier
     * @param messageType - 'cursor', 'crdt', 'awareness', or 'general'
     * @param context - Optional Phase 53 per-user overlay. When `context.userId`
     *   is set, the per-user bucket is consulted in addition to the per-client
     *   bucket. The request is denied if EITHER bucket says no.
     * @returns rate limit result object
     */
    checkLimit(
        clientId: string,
        messageType: string,
        context?: RateLimitContext,
    ): RateLimitResult | Promise<RateLimitResult> {
        const now = Date.now();

        // PR-W2.5 — Redis-backed cross-node path. When N>=2 + redis up,
        // both per-client and per-user counters live in Redis so two
        // nodes serving the same user cannot independently grant the
        // full 60-rps budget. Errors fall through to the in-memory path.
        //
        // Return type note: this branch returns a Promise; the in-memory
        // fast path below returns synchronously. Callers must `await` the
        // result either way (await on a sync value is a no-op). The dual
        // return shape preserves the legacy synchronous test contract
        // (existing 30+ unit tests construct the limiter with no Redis
        // and depend on synchronous `result.allowed` access).
        if (this.isRedisBacked()) {
            return this._checkLimitRedis(clientId, messageType, context, now)
                .catch((err: any) => {
                    // Don't lock up the request path on a Redis blip — drop
                    // to in-memory + warn. Subsequent calls skip the Redis
                    // attempt until REDIS_DEGRADED_RETRY_MS has passed. Operators
                    // can monitor the warn log + isRedisBacked() for ops
                    // alerts.
                    this._redisDegraded = true;
                    this._redisRetryAt = Date.now() + REDIS_DEGRADED_RETRY_MS;
                    if (this.logger && typeof this.logger.warn === 'function') {
                        this.logger.warn(
                            'RateLimiter Redis path failed, falling back to in-memory',
                            { error: err && err.message },
                        );
                    }
                    return this._checkLimitInMemory(clientId, messageType, context, now);
                });
        }

        return this._checkLimitInMemory(clientId, messageType, context, now);
    }

    /**
     * In-memory two-dimension check. Always synchronous so the legacy
     * test contract (`const result = rl.checkLimit(...); result.allowed`)
     * keeps working. The hot path in production calls `await` on this
     * which is a free no-op on a non-Promise.
     */
    private _checkLimitInMemory(
        clientId: string,
        messageType: string,
        context: RateLimitContext | undefined,
        now: number,
    ): RateLimitResult {
        const clientResult = this._checkBucket(
            this.clients,
            clientId,
            messageType,
            this.limits,
            now,
        );

        const userId = context && context.userId;
        if (!userId) {
            // Legacy single-dimension path — return verbatim so existing
            // unit tests and call sites see identical behavior.
            return clientResult;
        }

        const userResult = this._checkBucket(
            this.users,
            userId,
            messageType,
            this.perUserLimits,
            now,
        );

        // Combined admission: deny if either dimension denies.
        if (!clientResult.allowed) {
            this.logger.warn(
                `Rate limit exceeded (per-client): ${clientId} ${messageType} ${clientResult.current}/${clientResult.limit}`,
            );
            return { ...clientResult, deniedBy: 'client' };
        }
        if (!userResult.allowed) {
            this.logger.warn(
                `Rate limit exceeded (per-user): userId=${userId} ${messageType} ${userResult.current}/${userResult.limit}`,
            );
            return { ...userResult, deniedBy: 'user' };
        }

        // Both allowed — report the tighter remaining-budget dimension so the
        // client sees the most-relevant headroom number.
        const tighter = userResult.remaining < clientResult.remaining ? userResult : clientResult;
        return { ...tighter, deniedBy: undefined };
    }

    /**
     * Redis-backed two-dimension check. Issues two EVAL calls (one per
     * dimension when userId is set) in parallel. Each EVAL is atomic per
     * key. The two dimensions are independent so parallelism is safe.
     */
    private async _checkLimitRedis(
        clientId: string,
        messageType: string,
        context: RateLimitContext | undefined,
        now: number,
    ): Promise<RateLimitResult> {
        const clientLimit: number = this.limits[messageType] ?? this.limits['general'] ?? 1;
        const userId = context && context.userId;

        const clientKey = `ratelimit:client:${clientId}:${messageType}`;
        const clientPromise = this._evalBucket(clientKey, clientLimit, now);

        if (!userId) {
            const r = await clientPromise;
            return this._toResult(r, messageType, clientLimit, now);
        }

        const userLimit: number = this.perUserLimits[messageType] ?? this.perUserLimits['general'] ?? 1;
        const userKey = `ratelimit:user:${userId}:${messageType}`;
        const userPromise = this._evalBucket(userKey, userLimit, now);

        const [clientRaw, userRaw] = await Promise.all([clientPromise, userPromise]);
        const clientResult = this._toResult(clientRaw, messageType, clientLimit, now);
        const userResult = this._toResult(userRaw, messageType, userLimit, now);

        if (!clientResult.allowed) {
            this.logger.warn(
                `Rate limit exceeded (per-client, redis): ${clientId} ${messageType} ${clientResult.current}/${clientResult.limit}`,
            );
            return { ...clientResult, deniedBy: 'client' };
        }
        if (!userResult.allowed) {
            this.logger.warn(
                `Rate limit exceeded (per-user, redis): userId=${userId} ${messageType} ${userResult.current}/${userResult.limit}`,
            );
            return { ...userResult, deniedBy: 'user' };
        }
        const tighter = userResult.remaining < clientResult.remaining ? userResult : clientResult;
        return { ...tighter, deniedBy: undefined };
    }

    /**
     * Invoke the token-bucket Lua script for one bucket key. Uses
     * SCRIPT_LOAD + EVALSHA on the first call, EVALSHA on subsequent
     * calls — saves the 200-byte script transfer on hot paths.
     */
    private async _evalBucket(key: string, limit: number, now: number): Promise<any> {
        const ttl = Math.ceil(RATE_LIMIT_STALE_WINDOW_MS / 1000) + 1;
        const args = [String(limit), String(limit), String(now), String(ttl)];

        // node-redis v4+: client.eval(script, { keys, arguments })
        // We don't bother with EVALSHA caching here — v4 driver
        // pipelines well enough that the savings are negligible
        // for our 10-100rps hot path, and EVAL keeps the code
        // tolerant to SCRIPT FLUSH during failover.
        const raw = await this.redisClient.eval(TOKEN_BUCKET_LUA, {
            keys: [key],
            arguments: args,
        });
        return raw;
    }

    /**
     * Translate the Lua return tuple `[allowed, remaining, count]` to the
     * public {@link RateLimitResult} shape. Keeps the legacy fields
     * (`current`, `remaining`, `resetIn`, optional `code`) bit-identical
     * to the in-memory path so consumers (sendError + 429 contract) don't
     * have to care which path served them.
     */
    private _toResult(
        raw: any,
        messageType: string,
        limit: number,
        _now: number,
    ): RateLimitResult {
        const allowed = Number(raw && raw[0]) === 1;
        const remaining = Number(raw && raw[1]) || 0;
        const count = Number(raw && raw[2]) || 0;
        if (allowed) {
            return {
                allowed: true,
                current: count,
                limit,
                remaining,
                resetIn: 1,
            };
        }
        return {
            allowed: false,
            code: messageType === 'cursor'
                ? ErrorCodes.RATE_LIMIT_CURSOR_QUOTA
                : ErrorCodes.RATE_LIMIT_MESSAGE_QUOTA,
            current: count,
            limit,
            remaining: 0,
            resetIn: 1,
        };
    }

    /**
     * Shared bucket-check implementation used by both per-client and per-user
     * dimensions. Mirrors the original inline checkLimit logic exactly so the
     * legacy single-dimension behavior is preserved byte-for-byte.
     *
     * Note: the over-limit warn log is intentionally NOT emitted here for the
     * single-dimension path (clientResult logs in checkLimit's combined path
     * only). When the legacy path runs (no userId context), we log inside this
     * function via the `emitWarn` flag to preserve the historical log message.
     */
    private _checkBucket(
        store: Map<string, Map<string, RateBucket>>,
        key: string,
        messageType: string,
        limitsTable: Record<string, number>,
        now: number,
    ): RateLimitResult {
        // Invariant: limitsTable always has a 'general' entry (constants.ts:RATE_LIMITS
        // and PER_USER_RATE_LIMITS both define 'general'). Fall back to a hard floor
        // of 1 only as a belt-and-suspenders defense; without this, callers passing
        // an unknown messageType would observe NaN math downstream.
        const limit: number = limitsTable[messageType] ?? limitsTable['general'] ?? 1;

        if (!store.has(key)) {
            store.set(key, new Map());
        }
        const buckets = store.get(key)!;

        let bucket = buckets.get(messageType);
        if (!bucket || (now - bucket.windowStart) >= 1000) {
            const tb = new TokenBucket(
                { capacity: limit, refillRate: limit, maxBurstSeconds: 1 },
                now,
            );
            tb.tryConsume(1, now);
            bucket = { tb, count: 1, windowStart: now };
            buckets.set(messageType, bucket);
            return {
                allowed: true,
                current: 1,
                limit,
                remaining: limit - 1,
                resetIn: 1,
            };
        }

        bucket.count++;
        const allowed = bucket.tb.tryConsume(1, now);

        if (!allowed) {
            // Note: legacy single-dimension callers expect the warn log to fire
            // here (preserved for compatibility with the existing 17 unit tests).
            // When called via the combined path, checkLimit() re-logs with the
            // dimension annotation — duplicate logging is acceptable and the
            // combined-path log carries the user/client tag.
            if (store === this.clients) {
                this.logger.warn(`Rate limit exceeded: ${key} ${messageType} ${bucket.count}/${limit}`);
            }
            return {
                allowed: false,
                code: messageType === 'cursor'
                    ? ErrorCodes.RATE_LIMIT_CURSOR_QUOTA
                    : ErrorCodes.RATE_LIMIT_MESSAGE_QUOTA,
                current: bucket.count,
                limit,
                remaining: 0,
                resetIn: Math.max(1, Math.ceil((1000 - (now - bucket.windowStart)) / 1000)),
            };
        }

        return {
            allowed: true,
            current: bucket.count,
            limit,
            remaining: limit - bucket.count,
            resetIn: Math.max(1, Math.ceil((1000 - (now - bucket.windowStart)) / 1000)),
        };
    }

    /**
     * Detect message type from payload
     * @param message - Message object
     * @returns 'cursor', 'crdt', 'awareness', or 'general'
     */
    detectMessageType(message: any): string {
        if (message.service === 'cursor') return 'cursor';
        if (message.service === 'crdt') {
            // Separate awareness from CRDT document updates so cursor spam
            // doesn't consume the CRDT budget and block document edits
            if (message.action === 'awareness') return 'awareness';
            return 'crdt';
        }
        // P5 (H1) — call signaling has its own tight cap so a runaway
        // script can't mass-invite. See RATE_LIMITS.call in constants.
        if (message.service === 'call') {
            // Queries and live state spend their own budget; invites,
            // answers, hang-ups and moderation keep the tight anti-abuse cap.
            if (message.action === 'status') return 'call-status';
            return CALL_QUERY_ACTIONS.has(message.action) ? 'call-query' : 'call';
        }
        return 'general';
    }

    /**
     * Remove all rate-limit state for a disconnected client.
     *
     * Note: per-user buckets are intentionally NOT removed here — the same
     * userId may have other live connections, and the per-user bucket should
     * survive across disconnect/reconnect to prevent a churn-storm bypass.
     * Stale per-user buckets are reaped by the periodic {@link _cleanup}.
     *
     * Redis-backed buckets self-expire via the EXPIRE TTL set in the Lua
     * script, so we don't issue an explicit DEL here — that would race
     * with concurrent in-flight checks on the same clientId.
     * @param clientId
     */
    removeClient(clientId: string): void {
        this.clients.delete(clientId);
    }

    /**
     * Periodic cleanup: remove entries whose windows are older than 5 seconds.
     * @private
     */
    private _cleanup(): void {
        const now = Date.now();
        for (const [clientId, buckets] of this.clients) {
            for (const [type, bucket] of buckets) {
                if (now - bucket.windowStart > RATE_LIMIT_STALE_WINDOW_MS) {
                    buckets.delete(type);
                }
            }
            if (buckets.size === 0) {
                this.clients.delete(clientId);
            }
        }
        for (const [userId, buckets] of this.users) {
            for (const [type, bucket] of buckets) {
                if (now - bucket.windowStart > RATE_LIMIT_STALE_WINDOW_MS) {
                    buckets.delete(type);
                }
            }
            if (buckets.size === 0) {
                this.users.delete(userId);
            }
        }
    }

    /**
     * Stop the cleanup interval (for graceful shutdown / tests).
     */
    destroy(): void {
        void this._cleanupInterval.stop();
    }
}

export = RateLimiter;
