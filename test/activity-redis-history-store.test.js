// test/activity-redis-history-store.test.js
//
// Gateway-side Redis adapter for the realtime-modules
// `ActivityHistoryStore` interface. Pins the load-bearing pieces the
// adapter took over from the deleted in-tree activity-service.ts:
//
//   - key shape `activity:history:<channelId>` (operator dashboards +
//     the platform-api activity consumer assume this exact prefix)
//   - LPUSH + LTRIM + EXPIRE on append, with the bound from
//     ACTIVITY_MAX_HISTORY_ITEMS + TTL from ACTIVITY_HISTORY_TTL_SEC
//   - LRANGE on list, capped at `limit`, JSON.parse failures dropped
//   - both methods degrade silently on Redis error (logger.error + empty
//     return for list; warn-only for append) and on null redisClient

'use strict';

const {
    RedisActivityHistoryStore,
} = require('../src/realtime-fanout/activity/adapters/RedisActivityHistoryStore');
const {
    ACTIVITY_MAX_HISTORY_ITEMS,
    ACTIVITY_HISTORY_TTL_SEC,
} = require('../src/config/constants');

class SpyLogger {
    constructor() {
        this.errors = [];
        this.warns = [];
    }
    error(msg, meta) { this.errors.push({ msg, meta }); }
    warn(msg, meta) { this.warns.push({ msg, meta }); }
}

class MockRedis {
    constructor() {
        this.store = {};
        this.calls = [];
    }
    async lPush(key, value) {
        this.calls.push({ op: 'lPush', key, value });
        if (!this.store[key]) this.store[key] = [];
        this.store[key].unshift(value);
    }
    async lTrim(key, start, stop) {
        this.calls.push({ op: 'lTrim', key, start, stop });
        if (this.store[key]) this.store[key] = this.store[key].slice(start, stop + 1);
    }
    async expire(key, seconds) {
        this.calls.push({ op: 'expire', key, seconds });
    }
    async lRange(key, start, stop) {
        this.calls.push({ op: 'lRange', key, start, stop });
        const list = this.store[key] || [];
        if (stop === -1) return list.slice(start);
        return list.slice(start, stop + 1);
    }
}

const fakeEvent = (eventType = 'demo') => ({
    eventType,
    detail: { x: 1 },
    timestamp: '2026-05-18T00:00:00.000Z',
    userId: 'u-1',
    displayName: 'User One',
});

describe('RedisActivityHistoryStore — constructor', () => {
    test('throws without logger', () => {
        expect(() => new RedisActivityHistoryStore({ redisClient: new MockRedis() }))
            .toThrow(/logger is required/);
    });

    test('accepts null redisClient (no-op mode)', () => {
        const store = new RedisActivityHistoryStore({
            redisClient: null,
            logger: new SpyLogger(),
        });
        expect(store).toBeDefined();
    });
});

describe('RedisActivityHistoryStore — append', () => {
    test('writes LPUSH + LTRIM + EXPIRE with the expected key', async () => {
        const redis = new MockRedis();
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger });

        await store.append('activity:broadcast', fakeEvent());

        const key = 'activity:history:activity:broadcast';
        expect(redis.calls).toEqual([
            { op: 'lPush', key, value: JSON.stringify(fakeEvent()) },
            { op: 'lTrim', key, start: 0, stop: ACTIVITY_MAX_HISTORY_ITEMS - 1 },
            { op: 'expire', key, seconds: ACTIVITY_HISTORY_TTL_SEC },
        ]);
    });

    test('honours custom maxHistoryItems + ttlSec', async () => {
        const redis = new MockRedis();
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({
            redisClient: redis,
            logger,
            maxHistoryItems: 50,
            ttlSec: 3600,
        });

        await store.append('c', fakeEvent());

        const trim = redis.calls.find((c) => c.op === 'lTrim');
        const expire = redis.calls.find((c) => c.op === 'expire');
        expect(trim.stop).toBe(49);
        expect(expire.seconds).toBe(3600);
    });

    test('no-ops silently when redisClient is null', async () => {
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: null, logger });

        await store.append('c', fakeEvent());

        expect(logger.errors).toHaveLength(0);
    });

    test('swallows lPush errors and logs via logger.error', async () => {
        const throwing = {
            lPush: jest.fn().mockRejectedValue(new Error('redis-oom')),
            lTrim: jest.fn(),
            expire: jest.fn(),
            lRange: jest.fn(),
        };
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: throwing, logger });

        await expect(store.append('c', fakeEvent())).resolves.toBeUndefined();
        expect(logger.errors).toHaveLength(1);
        expect(logger.errors[0].msg).toMatch(/persist activity event/);
        expect(logger.errors[0].meta.errorMessage).toBe('redis-oom');
    });
});

describe('RedisActivityHistoryStore — list', () => {
    test('returns parsed events newest-first up to limit', async () => {
        const redis = new MockRedis();
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger });

        // Seed two events in LPUSH order (newest first at index 0)
        await redis.lPush('activity:history:c', JSON.stringify(fakeEvent('older')));
        await redis.lPush('activity:history:c', JSON.stringify(fakeEvent('newer')));

        const events = await store.list('c', 50);
        expect(events).toHaveLength(2);
        expect(events[0].eventType).toBe('newer');
        expect(events[1].eventType).toBe('older');
    });

    test('caps to `limit` via LRANGE 0..limit-1', async () => {
        const redis = new MockRedis();
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger });

        await store.list('c', 5);

        const call = redis.calls.find((c) => c.op === 'lRange');
        expect(call.start).toBe(0);
        expect(call.stop).toBe(4);
    });

    test('returns [] for limit === 0 without hitting Redis', async () => {
        const redis = new MockRedis();
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger });

        const events = await store.list('c', 0);
        expect(events).toEqual([]);
        expect(redis.calls.filter((c) => c.op === 'lRange')).toHaveLength(0);
    });

    test('drops items that fail JSON.parse', async () => {
        const redis = new MockRedis();
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger });
        await redis.lPush('activity:history:c', JSON.stringify(fakeEvent('ok')));
        await redis.lPush('activity:history:c', 'not-json');

        const events = await store.list('c', 50);
        expect(events).toHaveLength(1);
        expect(events[0].eventType).toBe('ok');
    });

    test('returns [] + logs on Redis lRange error', async () => {
        const throwing = {
            lPush: jest.fn(),
            lTrim: jest.fn(),
            expire: jest.fn(),
            lRange: jest.fn().mockRejectedValue(new Error('econnrefused')),
        };
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: throwing, logger });

        const events = await store.list('c', 50);
        expect(events).toEqual([]);
        expect(logger.errors).toHaveLength(1);
        expect(logger.errors[0].meta.errorMessage).toBe('econnrefused');
    });

    test('returns [] when redisClient is null', async () => {
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: null, logger });

        const events = await store.list('c', 50);
        expect(events).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// Phase-4 backfill (Wave 8): Redis client slow-fail / malformed-event coverage.
// Notes:
//   - The adapter has no explicit per-op deadline; bounding comes from the
//     caller and from the Redis client's own connection timeouts. These
//     tests pin the failure-mode contract: a slow-rejecting client still
//     resolves to []/undefined without throwing into the caller, and the
//     observed wall-time matches the rejection delay (no internal hang).
//   - The library-level ActivityEvent shape is { eventType, detail,
//     timestamp, userId, displayName }. The adapter accepts whatever it's
//     given — validation lives upstream in the library's handlePublish.
//     These tests pin: malformed events round-trip through the wire (no
//     partial writes; no crashes), and the gate that prevents persistence
//     is `!redisClient`, not an event-shape check.
// ---------------------------------------------------------------------------

describe('RedisActivityHistoryStore — slow-rejecting client (bounded by client timeout)', () => {
    test('append: delayed-reject still resolves; no internal hang', async () => {
        const REJECT_AFTER_MS = 30;
        const throwing = {
            lPush: jest.fn().mockImplementation(
                () => new Promise((_, rej) => setTimeout(
                    () => rej(new Error('redis-timeout')), REJECT_AFTER_MS,
                )),
            ),
            lTrim: jest.fn(),
            expire: jest.fn(),
            lRange: jest.fn(),
        };
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: throwing, logger });
        const start = Date.now();

        await expect(store.append('c', fakeEvent())).resolves.toBeUndefined();
        const elapsed = Date.now() - start;

        // Bounded by the mock's reject delay — adapter must not add its own.
        expect(elapsed).toBeLessThan(REJECT_AFTER_MS + 200);
        // Failure mode: log + count (count via logger.errors).
        expect(logger.errors).toHaveLength(1);
        expect(logger.errors[0].meta.errorMessage).toBe('redis-timeout');
        // Downstream ops are NOT issued after lPush rejects.
        expect(throwing.lTrim).not.toHaveBeenCalled();
        expect(throwing.expire).not.toHaveBeenCalled();
    });

    test('list: delayed-reject resolves to [] without crash', async () => {
        const REJECT_AFTER_MS = 30;
        const throwing = {
            lPush: jest.fn(),
            lTrim: jest.fn(),
            expire: jest.fn(),
            lRange: jest.fn().mockImplementation(
                () => new Promise((_, rej) => setTimeout(
                    () => rej(new Error('econnrefused-after-delay')), REJECT_AFTER_MS,
                )),
            ),
        };
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: throwing, logger });
        const start = Date.now();

        const events = await store.list('c', 50);
        const elapsed = Date.now() - start;

        expect(events).toEqual([]);
        expect(elapsed).toBeLessThan(REJECT_AFTER_MS + 200);
        expect(logger.errors).toHaveLength(1);
        expect(logger.errors[0].meta.errorMessage).toBe('econnrefused-after-delay');
    });

    test('append: lTrim rejection swallowed; expire still NOT called after rejection', async () => {
        const throwing = {
            lPush: jest.fn().mockResolvedValue(undefined),
            lTrim: jest.fn().mockRejectedValue(new Error('lTrim-failed')),
            expire: jest.fn().mockResolvedValue(undefined),
            lRange: jest.fn(),
        };
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: throwing, logger });

        await expect(store.append('c', fakeEvent())).resolves.toBeUndefined();
        // lPush ran; lTrim ran (and rejected); expire was skipped due to throw.
        expect(throwing.lPush).toHaveBeenCalledTimes(1);
        expect(throwing.lTrim).toHaveBeenCalledTimes(1);
        expect(throwing.expire).not.toHaveBeenCalled();
        expect(logger.errors).toHaveLength(1);
        expect(logger.errors[0].meta.errorMessage).toBe('lTrim-failed');
    });
});

describe('RedisActivityHistoryStore — malformed events (adapter is shape-agnostic)', () => {
    // The adapter trusts upstream validation; it serializes whatever's
    // handed in. These tests pin: no crashes on partial events, and no
    // partial-write side effects when the wiring gate (`!redisClient`)
    // says we should no-op.
    test('null redisClient + malformed event: no side effects, no throw', async () => {
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: null, logger });

        // Event missing every field except eventType.
        await expect(store.append('c', { eventType: 'partial' })).resolves.toBeUndefined();
        await expect(store.append('c', {})).resolves.toBeUndefined();

        expect(logger.errors).toHaveLength(0);
        expect(logger.warns).toHaveLength(0);
    });

    test('malformed event is serialized verbatim when redisClient is present', async () => {
        const redis = new MockRedis();
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger });

        // Library never produces this shape, but adapter must not crash.
        const malformed = { eventType: 'doc.created' /* no detail/timestamp/userId/displayName */ };
        await store.append('c', malformed);

        const lPush = redis.calls.find((c) => c.op === 'lPush');
        expect(lPush.value).toBe(JSON.stringify(malformed));
        // Subsequent ops still ran (no early-return based on event shape).
        expect(redis.calls.map((c) => c.op)).toEqual(['lPush', 'lTrim', 'expire']);
    });

    test('non-serializable event (circular ref) is caught and logged, not thrown', async () => {
        const redis = new MockRedis();
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger });

        const circular = { eventType: 'cycle' };
        circular.self = circular;

        await expect(store.append('c', circular)).resolves.toBeUndefined();
        // JSON.stringify throws inside the try/catch — logged via logger.error.
        expect(logger.errors).toHaveLength(1);
        expect(logger.errors[0].msg).toMatch(/persist activity event/);
        // No partial write — lPush never reached.
        expect(redis.calls.filter((c) => c.op === 'lPush')).toHaveLength(0);
    });
});
