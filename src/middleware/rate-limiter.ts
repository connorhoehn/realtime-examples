// middleware/rate-limiter.ts

import { TokenBucket } from 'distributed-core';
import { ErrorCodes } from '../utils/error-codes';
import {
    RATE_LIMITS,
    RATE_LIMIT_CLEANUP_INTERVAL_MS,
    RATE_LIMIT_STALE_WINDOW_MS,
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
}

/**
 * In-memory per-(client,messageType) rate limiter.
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
 */
class RateLimiter {
    private logger: any;
    private limits: Record<string, number>;
    private clients: Map<string, Map<string, RateBucket>>;
    private _cleanupInterval: any;

    constructor(logger: any) {
        this.logger = logger;

        // Rate limits (messages per second)
        this.limits = { ...(RATE_LIMITS as Record<string, number>) };

        // Map<clientId, Map<messageType, RateBucket>>
        this.clients = new Map();

        // Periodic cleanup of stale entries
        this._cleanupInterval = setInterval(() => this._cleanup(), RATE_LIMIT_CLEANUP_INTERVAL_MS);
        if (this._cleanupInterval.unref) {
            this._cleanupInterval.unref(); // Don't prevent process exit
        }
    }

    /**
     * Check if a client is within their rate limit
     * @param clientId - Client identifier
     * @param messageType - 'cursor', 'crdt', 'awareness', or 'general'
     * @returns rate limit result object
     */
    checkLimit(clientId: string, messageType: string): RateLimitResult {
        const limit = this.limits[messageType] || this.limits['general'];
        const now = Date.now();

        if (!this.clients.has(clientId)) {
            this.clients.set(clientId, new Map());
        }
        const buckets = this.clients.get(clientId)!;

        let bucket = buckets.get(messageType);
        if (!bucket || (now - bucket.windowStart) >= 1000) {
            // New window — fresh TokenBucket sized to this message type's limit.
            const tb = new TokenBucket(
                { capacity: limit, refillRate: limit, maxBurstSeconds: 1 },
                now,
            );
            // The first call in the window always consumes 1 token.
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
            this.logger.warn(`Rate limit exceeded: ${clientId} ${messageType} ${bucket.count}/${limit}`);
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
        return 'general';
    }

    /**
     * Remove all rate-limit state for a disconnected client.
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
    }

    /**
     * Stop the cleanup interval (for graceful shutdown / tests).
     */
    destroy(): void {
        clearInterval(this._cleanupInterval);
    }
}

export = RateLimiter;
