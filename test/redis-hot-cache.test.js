// test/redis-hot-cache.test.js
//
// Unit tests for RedisHotCache — the Redis-backed HotCache adapter used by
// the CRDT orchestrator for fast snapshot reads/writes.
//
// All tests use a mock Redis client — no real Redis connection required.
// Covers:
//   - get: available + key exists → returns decoded Buffer
//   - get: available + key missing → null
//   - get: unavailable → null (no Redis call made)
//   - get: Redis error → null (swallowed; orchestrator falls back to store)
//   - setEx: available → calls redis.setEx with base64 encoding + correct TTL
//   - setEx: unavailable → no-op (no Redis call made)
//   - del: available → calls redis.del with the key
//   - del: unavailable → no-op
//   - isAvailable default: truthy client → available; null client → unavailable
//   - base64 round-trip: get(setEx(buf)) round-trips raw bytes correctly

'use strict';

const { RedisHotCache } = require('../src/realtime-fanout/crdt/adapters/RedisHotCache');

// ---------------------------------------------------------------------------
// Helper: build a mock Redis client
// ---------------------------------------------------------------------------

function makeRedis({ store = new Map(), getError = null, setExError = null, delError = null } = {}) {
    return {
        _store: store,
        get: jest.fn(async (key) => {
            if (getError) throw getError;
            return store.get(key) ?? null;
        }),
        setEx: jest.fn(async (key, ttl, value) => {
            if (setExError) throw setExError;
            store.set(key, value);
        }),
        del: jest.fn(async (key) => {
            if (delError) throw delError;
            store.delete(key);
        }),
    };
}

// ---------------------------------------------------------------------------
// get — Redis available
// ---------------------------------------------------------------------------

describe('RedisHotCache.get — Redis available', () => {
    test('returns null when key is not present', async () => {
        const redis = makeRedis();
        const cache = new RedisHotCache({ redisClient: redis });
        const result = await cache.get('crdt:snapshot:ch-1');
        expect(result).toBeNull();
        expect(redis.get).toHaveBeenCalledWith('crdt:snapshot:ch-1');
    });

    test('returns null when Redis returns null explicitly', async () => {
        const store = new Map([['k', null]]);
        const redis = makeRedis({ store });
        const cache = new RedisHotCache({ redisClient: redis });
        expect(await cache.get('k')).toBeNull();
    });

    test('returns a Buffer decoded from the stored base64 string', async () => {
        const original = Buffer.from([1, 2, 3, 255]);
        const store = new Map([['k', original.toString('base64')]]);
        const redis = makeRedis({ store });
        const cache = new RedisHotCache({ redisClient: redis });
        const result = await cache.get('k');
        expect(Buffer.isBuffer(result)).toBe(true);
        expect(result).toEqual(original);
    });

    test('swallows Redis errors and returns null', async () => {
        const redis = makeRedis({ getError: new Error('connection lost') });
        const cache = new RedisHotCache({ redisClient: redis });
        await expect(cache.get('k')).resolves.toBeNull();
    });
});

// ---------------------------------------------------------------------------
// get — Redis unavailable
// ---------------------------------------------------------------------------

describe('RedisHotCache.get — Redis unavailable', () => {
    test('returns null without calling redis.get when isAvailable() is false', async () => {
        const redis = makeRedis();
        const cache = new RedisHotCache({ redisClient: redis, isAvailable: () => false });
        const result = await cache.get('crdt:snapshot:ch-2');
        expect(result).toBeNull();
        expect(redis.get).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// setEx
// ---------------------------------------------------------------------------

describe('RedisHotCache.setEx — Redis available', () => {
    test('calls redis.setEx with the key, ttl, and base64-encoded value', async () => {
        const redis = makeRedis();
        const cache = new RedisHotCache({ redisClient: redis });
        const buf = Buffer.from([10, 20, 30]);
        await cache.setEx('crdt:snapshot:ch-3', 3600, buf);
        expect(redis.setEx).toHaveBeenCalledWith(
            'crdt:snapshot:ch-3',
            3600,
            buf.toString('base64'),
        );
    });

    test('stores value retrievable by get (round-trip)', async () => {
        const store = new Map();
        const redis = makeRedis({ store });
        const cache = new RedisHotCache({ redisClient: redis });
        const original = Buffer.from('hello-crdt-world');
        await cache.setEx('ch-rt', 60, original);
        const retrieved = await cache.get('ch-rt');
        expect(retrieved).toEqual(original);
    });

    test('propagates setEx errors (adapter does not swallow write errors)', async () => {
        const redis = makeRedis({ setExError: new Error('write failed') });
        const cache = new RedisHotCache({ redisClient: redis });
        await expect(cache.setEx('k', 60, Buffer.from([1]))).rejects.toThrow('write failed');
    });
});

describe('RedisHotCache.setEx — Redis unavailable', () => {
    test('is a no-op without calling redis.setEx', async () => {
        const redis = makeRedis();
        const cache = new RedisHotCache({ redisClient: redis, isAvailable: () => false });
        await cache.setEx('k', 60, Buffer.from([1, 2]));
        expect(redis.setEx).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// del
// ---------------------------------------------------------------------------

describe('RedisHotCache.del — Redis available', () => {
    test('calls redis.del with the key', async () => {
        const redis = makeRedis();
        const cache = new RedisHotCache({ redisClient: redis });
        await cache.del('crdt:snapshot:ch-4');
        expect(redis.del).toHaveBeenCalledWith('crdt:snapshot:ch-4');
    });

    test('actually removes the entry from the underlying store', async () => {
        const original = Buffer.from([9, 8, 7]);
        const store = new Map([['ch-del', original.toString('base64')]]);
        const redis = makeRedis({ store });
        const cache = new RedisHotCache({ redisClient: redis });
        await cache.del('ch-del');
        expect(await cache.get('ch-del')).toBeNull();
    });
});

describe('RedisHotCache.del — Redis unavailable', () => {
    test('is a no-op without calling redis.del', async () => {
        const redis = makeRedis();
        const cache = new RedisHotCache({ redisClient: redis, isAvailable: () => false });
        await cache.del('k');
        expect(redis.del).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// isAvailable — default resolution
// ---------------------------------------------------------------------------

describe('RedisHotCache — isAvailable default', () => {
    test('truthy redisClient makes cache available by default', async () => {
        const redis = makeRedis();
        const cache = new RedisHotCache({ redisClient: redis });
        // Verify by confirming get actually calls redis.get (meaning it's available)
        await cache.get('probe');
        expect(redis.get).toHaveBeenCalled();
    });

    test('null redisClient makes cache unavailable by default', async () => {
        const cache = new RedisHotCache({ redisClient: null });
        // Should not throw; should return null without calling anything
        await expect(cache.get('probe')).resolves.toBeNull();
    });
});
