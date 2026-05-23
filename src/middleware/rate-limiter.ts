// middleware/rate-limiter.ts

import { TokenBucket, PeriodicSweep } from 'distributed-core';
import { ErrorCodes } from '../utils/error-codes';
import {
    RATE_LIMITS,
    RATE_LIMIT_CLEANUP_INTERVAL_MS,
    RATE_LIMIT_STALE_WINDOW_MS,
    PER_USER_RATE_LIMITS,
} from '../config/constants';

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
 * In-memory per-(client,messageType) rate limiter with optional per-user
 * dimension overlay (Phase 53).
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
 * Backwards-compatible: callers that don't pass a context get the original
 * single-dimension behavior verbatim, and the existing 17 unit tests
 * continue to pass unchanged.
 */
class RateLimiter {
    private logger: any;
    private limits: Record<string, number>;
    private perUserLimits: Record<string, number>;
    private clients: Map<string, Map<string, RateBucket>>;
    /** Phase 53 — per-user bucket store, keyed by `${userId}::${messageType}`. */
    private users: Map<string, Map<string, RateBucket>>;
    private _cleanupInterval: PeriodicSweep;

    constructor(logger: any) {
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
    checkLimit(clientId: string, messageType: string, context?: RateLimitContext): RateLimitResult {
        const now = Date.now();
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
        if (message.service === 'call') return 'call';
        return 'general';
    }

    /**
     * Remove all rate-limit state for a disconnected client.
     *
     * Note: per-user buckets are intentionally NOT removed here — the same
     * userId may have other live connections, and the per-user bucket should
     * survive across disconnect/reconnect to prevent a churn-storm bypass.
     * Stale per-user buckets are reaped by the periodic {@link _cleanup}.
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
