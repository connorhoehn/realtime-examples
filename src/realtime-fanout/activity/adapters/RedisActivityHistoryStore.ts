// src/realtime-fanout/activity/adapters/RedisActivityHistoryStore.ts
//
// Gateway-side Redis adapter for the activity-feed history persistence
// contract from `@connorhoehn/realtime-modules/activity`. Lifted verbatim
// from the LPUSH+LTRIM+EXPIRE persistence path that previously lived
// inline in src/realtime-fanout/activity-service.ts (`_persistEvent` +
// `handleGetHistory` Redis branches).
//
// Key shape (load-bearing — operator dashboards + the legacy
// activity-service tests both assume this exact prefix):
//
//   activity:history:<channelId>
//
// Behavioural parity with the in-tree predecessor:
//   - append: LPUSH new event JSON, then LTRIM 0..maxHistoryItems-1, then
//     EXPIRE to ACTIVITY_HISTORY_TTL_SEC. All three are best-effort —
//     transport errors are logged and swallowed; never thrown into the
//     ActivityService handler.
//   - list: LRANGE 0..limit-1; failures degrade to an empty array.
//     JSON.parse failures per-item are silently dropped (matches the
//     in-tree `.filter(Boolean)` predecessor).
//
// The `redisAvailable` gate from the previous implementation
// (`messageRouter.redisAvailable !== false`) is intentionally NOT
// reproduced here — it conflated transport health with a wiring concern.
// Callers that want a no-op store should pass the library's
// `InMemoryActivityHistoryStore` instead.
//
// Type-import note: realtime-modules subpath types
// (`@connorhoehn/realtime-modules/activity`) are NOT pulled in via
// `import type` because ts-jest's tsconfig uses
// `moduleResolution: 'node'` which doesn't honour package.json `exports`
// for subpaths. Instead we declare a structural `ActivityEvent` locally
// here. The runtime contract is preserved — this is purely a build-tool
// workaround, mirroring the pattern other gateway-side adapters use.

import {
    ACTIVITY_MAX_HISTORY_ITEMS,
    ACTIVITY_HISTORY_TTL_SEC,
} from '../../../config/constants';

const HISTORY_KEY_PREFIX = 'activity:history:';

/**
 * Local structural mirror of `ActivityEvent` from
 * `@connorhoehn/realtime-modules/activity`. See type-import note above.
 */
export interface ActivityEvent {
    eventType: string;
    detail: Record<string, unknown>;
    timestamp: string;
    userId: string | null;
    displayName: string;
}

/**
 * Local structural mirror of `ActivityHistoryStore` from the library.
 * Production wiring up-casts the concrete adapter to the library's
 * exported interface at the ActivityService construction site.
 */
export interface ActivityHistoryStoreContract {
    append(channelId: string, event: ActivityEvent): Promise<void>;
    list(channelId: string, limit: number): Promise<ActivityEvent[]>;
}

export interface ActivityRedisClient {
    lPush(key: string, value: string): Promise<unknown>;
    lTrim(key: string, start: number, stop: number): Promise<unknown>;
    expire(key: string, seconds: number): Promise<unknown>;
    lRange(key: string, start: number, stop: number): Promise<string[]>;
}

export interface ActivityHistoryLogger {
    error(message: string, meta?: Record<string, unknown>): void;
}

export interface RedisActivityHistoryStoreOpts {
    redisClient: ActivityRedisClient | null;
    logger: ActivityHistoryLogger;
    /** Defaults to ACTIVITY_MAX_HISTORY_ITEMS (200). */
    maxHistoryItems?: number;
    /** Defaults to ACTIVITY_HISTORY_TTL_SEC (86400). */
    ttlSec?: number;
    /** Override the `activity:history:` key prefix. Tests only. */
    keyPrefix?: string;
}

/**
 * Concrete Redis adapter satisfying the library's `ActivityHistoryStore`
 * interface. Constructor accepts a `redisClient` that may be null — in
 * that case both `append` and `list` no-op (append silently, list returns
 * `[]`), preserving the in-tree `_isRedisAvailable() === false` behaviour.
 */
export class RedisActivityHistoryStore implements ActivityHistoryStoreContract {
    private readonly redisClient: ActivityRedisClient | null;
    private readonly logger: ActivityHistoryLogger;
    private readonly maxHistoryItems: number;
    private readonly ttlSec: number;
    private readonly keyPrefix: string;

    constructor(opts: RedisActivityHistoryStoreOpts) {
        if (!opts || !opts.logger) {
            throw new Error('RedisActivityHistoryStore: logger is required');
        }
        this.redisClient = opts.redisClient ?? null;
        this.logger = opts.logger;
        this.maxHistoryItems = opts.maxHistoryItems ?? ACTIVITY_MAX_HISTORY_ITEMS;
        this.ttlSec = opts.ttlSec ?? ACTIVITY_HISTORY_TTL_SEC;
        this.keyPrefix = opts.keyPrefix ?? HISTORY_KEY_PREFIX;
    }

    async append(channelId: string, event: ActivityEvent): Promise<void> {
        if (!this.redisClient) return;
        const key = `${this.keyPrefix}${channelId}`;
        try {
            const serialized = JSON.stringify(event);
            await this.redisClient.lPush(key, serialized);
            await this.redisClient.lTrim(key, 0, this.maxHistoryItems - 1);
            await this.redisClient.expire(key, this.ttlSec);
        } catch (err: any) {
            this.logger.error('Failed to persist activity event', {
                errorMessage: err && err.message,
            });
        }
    }

    async list(channelId: string, limit: number): Promise<ActivityEvent[]> {
        if (!this.redisClient) return [];
        const key = `${this.keyPrefix}${channelId}`;
        try {
            const cap = Math.max(0, limit);
            if (cap === 0) return [];
            const items = await this.redisClient.lRange(key, 0, cap - 1);
            const events: ActivityEvent[] = [];
            for (const item of items) {
                try {
                    const parsed = JSON.parse(item) as ActivityEvent;
                    if (parsed) events.push(parsed);
                } catch (_parseErr) {
                    // Drop unparsable history entries silently — matches
                    // the in-tree `.filter(Boolean)` predecessor.
                }
            }
            return events;
        } catch (err: any) {
            this.logger.error('Error retrieving activity history', {
                channelId,
                errorMessage: err && err.message,
            });
            return [];
        }
    }
}

export { HISTORY_KEY_PREFIX };
