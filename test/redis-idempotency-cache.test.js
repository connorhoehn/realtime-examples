// test/redis-idempotency-cache.test.js
//
// Unit tests for the Redis-backed idempotency cache additions in
// src/services/idempotency-cache.ts.
//
// Uses a mock Redis client — no real Redis connection required.
//
// Covers:
//   - Redis available: get miss returns null
//   - Redis available: set+get round-trip returns correct value
//   - Redis available: TTL passed as PX milliseconds to redis.set
//   - Redis unavailable (null): factory falls back to InMemoryIdempotencyCache
//   - Key format: redis key is prefixed as `idem::<key>`
//   - Redis errors are swallowed (fail-open): get error → null, set error → silent

'use strict';

const {
    RedisIdempotencyCache,
    InMemoryIdempotencyCache,
    IdempotencyCache,
    createIdempotencyCache,
} = require('../src/services/idempotency-cache');

// ---------------------------------------------------------------------------
// Helper: build a mock Redis client
// ---------------------------------------------------------------------------

function makeMockRedis({ getResult = null, setError = null } = {}) {
    const store = new Map();
    return {
        _store: store,
        get: jest.fn(async (key) => {
            if (getResult !== undefined && getResult !== null) return getResult;
            return store.get(key) ?? null;
        }),
        set: jest.fn(async (key, value, opts) => {
            if (setError) throw setError;
            store.set(key, value);
        }),
    };
}

// ---------------------------------------------------------------------------
// 1. RedisIdempotencyCache — get miss
// ---------------------------------------------------------------------------

describe('RedisIdempotencyCache — get miss', () => {
    test('returns null when key not found in Redis', async () => {
        const redis = makeMockRedis({ getResult: null });
        const cache = new RedisIdempotencyCache(redis);
        const result = await cache.get('svc::key-1');
        expect(result).toBeNull();
    });

    test('calls redis.get with the prefixed key', async () => {
        const redis = makeMockRedis();
        const cache = new RedisIdempotencyCache(redis);
        await cache.get('svc::my-key');
        expect(redis.get).toHaveBeenCalledWith('idem::svc::my-key');
    });
});

// ---------------------------------------------------------------------------
// 2. RedisIdempotencyCache — set + get round-trip
// ---------------------------------------------------------------------------

describe('RedisIdempotencyCache — set + get round-trip', () => {
    test('set then get returns the correct status and body', async () => {
        const redis = makeMockRedis();
        const cache = new RedisIdempotencyCache(redis);
        await cache.set('svc::key-2', 200, '{"ok":true}');
        const result = await cache.get('svc::key-2');
        expect(result).not.toBeNull();
        expect(result.status).toBe(200);
        expect(result.body).toBe('{"ok":true}');
    });

    test('set serializes value as JSON and get deserializes it', async () => {
        const redis = makeMockRedis();
        const cache = new RedisIdempotencyCache(redis);
        await cache.set('svc::json-key', 409, '{"error":"conflict"}');
        // Verify what was actually stored in the mock
        const rawStored = redis._store.get('idem::svc::json-key');
        expect(typeof rawStored).toBe('string');
        const parsed = JSON.parse(rawStored);
        expect(parsed.status).toBe(409);
        expect(parsed.body).toBe('{"error":"conflict"}');
        expect(typeof parsed.insertedAt).toBe('number');
    });
});

// ---------------------------------------------------------------------------
// 3. RedisIdempotencyCache — TTL is passed as PX milliseconds
// ---------------------------------------------------------------------------

describe('RedisIdempotencyCache — TTL option', () => {
    test('redis.set is called with PX option matching ttlMs', async () => {
        const redis = makeMockRedis();
        const cache = new RedisIdempotencyCache(redis, { ttlMs: 5000 });
        await cache.set('svc::ttl-key', 200, '{}');
        expect(redis.set).toHaveBeenCalledWith(
            'idem::svc::ttl-key',
            expect.any(String),
            { PX: 5000 },
        );
    });

    test('default TTL is 24h (86400000 ms)', async () => {
        const redis = makeMockRedis();
        const cache = new RedisIdempotencyCache(redis);
        await cache.set('svc::default-ttl', 200, '{}');
        const [, , opts] = redis.set.mock.calls[0];
        expect(opts.PX).toBe(86400000);
    });
});

// ---------------------------------------------------------------------------
// 4. Redis unavailable — factory falls back to in-memory cache
// ---------------------------------------------------------------------------

describe('createIdempotencyCache — fallback to in-memory', () => {
    test('null redisClient returns InMemoryIdempotencyCache', () => {
        const cache = createIdempotencyCache(null);
        expect(cache).toBeInstanceOf(InMemoryIdempotencyCache);
    });

    test('undefined redisClient returns InMemoryIdempotencyCache', () => {
        const cache = createIdempotencyCache(undefined);
        expect(cache).toBeInstanceOf(InMemoryIdempotencyCache);
    });

    test('in-memory fallback works for set+get', () => {
        const cache = createIdempotencyCache(null);
        cache.set('svc::k', 200, 'body');
        expect(cache.get('svc::k')).not.toBeNull();
    });

    test('with redis client returns RedisIdempotencyCache', () => {
        const redis = makeMockRedis();
        const cache = createIdempotencyCache(redis);
        expect(cache).toBeInstanceOf(RedisIdempotencyCache);
    });
});

// ---------------------------------------------------------------------------
// 5. Key format: full key is prefixed with "idem::"
// ---------------------------------------------------------------------------

describe('RedisIdempotencyCache — key format', () => {
    test('redis key is idem::{provided key}', async () => {
        const redis = makeMockRedis();
        const cache = new RedisIdempotencyCache(redis);
        await cache.set('myservice::abc123', 200, 'body');
        expect(redis.set).toHaveBeenCalledWith(
            'idem::myservice::abc123',
            expect.any(String),
            expect.any(Object),
        );
        await cache.get('myservice::abc123');
        expect(redis.get).toHaveBeenCalledWith('idem::myservice::abc123');
    });

    test('custom keyPrefix is respected', async () => {
        const redis = makeMockRedis();
        const cache = new RedisIdempotencyCache(redis, { keyPrefix: 'custom::' });
        await cache.set('svc::k', 200, 'b');
        expect(redis.set).toHaveBeenCalledWith(
            'custom::svc::k',
            expect.any(String),
            expect.any(Object),
        );
    });
});

// ---------------------------------------------------------------------------
// 6. Fail-open: Redis errors are silently swallowed
// ---------------------------------------------------------------------------

describe('RedisIdempotencyCache — fail-open on Redis errors', () => {
    test('get error returns null (does not throw)', async () => {
        const redis = {
            get: jest.fn(async () => { throw new Error('Redis down'); }),
            set: jest.fn(async () => {}),
        };
        const cache = new RedisIdempotencyCache(redis);
        await expect(cache.get('svc::k')).resolves.toBeNull();
    });

    test('set error is silently ignored (does not throw)', async () => {
        const redis = {
            get: jest.fn(async () => null),
            set: jest.fn(async () => { throw new Error('Redis down'); }),
        };
        const cache = new RedisIdempotencyCache(redis);
        await expect(cache.set('svc::k', 200, '{}')).resolves.toBeUndefined();
    });
});

// ---------------------------------------------------------------------------
// 7. Backward-compat: IdempotencyCache alias still works
// ---------------------------------------------------------------------------

describe('IdempotencyCache backward-compat alias', () => {
    test('IdempotencyCache is an alias for InMemoryIdempotencyCache', () => {
        const cache = new IdempotencyCache();
        expect(cache).toBeInstanceOf(InMemoryIdempotencyCache);
        cache.set('k', 200, 'b');
        expect(cache.get('k')).not.toBeNull();
    });
});
