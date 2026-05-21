// test/integration/redis-idempotency-cache.localstack.test.ts
//
// Real Redis integration tests for RedisIdempotencyCache.
//
// Requires a live Redis endpoint. Set REDIS_ENDPOINT to target a local
// Redis instance:
//
//   REDIS_ENDPOINT=redis://localhost:6379 npm run test:integration
//
// When the env var is not set the describe block is skipped (not failed)
// so `npm run test:integration` with no Redis running exits cleanly.

import { createClient, type RedisClientType } from 'redis';
import { RedisIdempotencyCache } from '../../src/services/idempotency-cache';

// ---------------------------------------------------------------------------
// Skip guard — tests require a real Redis endpoint.
// ---------------------------------------------------------------------------

const REDIS_ENDPOINT = process.env.REDIS_ENDPOINT;
const skip = !REDIS_ENDPOINT;

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

(skip ? describe.skip : describe)(
  'RedisIdempotencyCache — real Redis integration',
  () => {
    let redisClient: RedisClientType;
    let cache: RedisIdempotencyCache;

    // Use a unique prefix per test run to avoid cross-test collisions
    const runId = Date.now();
    const keyPrefix = `test:idem:${runId}`;
    const makeKey = (label: string) => `svc::${keyPrefix}:${label}`;

    beforeAll(async () => {
      redisClient = createClient({ url: REDIS_ENDPOINT! }) as RedisClientType;
      await redisClient.connect();
      // Use a distinct keyPrefix so integration tests don't conflict with
      // any production idem:: keys that might exist on the same instance.
      cache = new RedisIdempotencyCache(redisClient, {
        ttlMs: 5_000,          // 5-second default for tests
        keyPrefix: `idem-test:${runId}::`,
      });
    });

    afterAll(async () => {
      // Flush all keys this test run touched
      const keys = await redisClient.keys(`idem-test:${runId}::*`);
      if (keys.length > 0) {
        await redisClient.del(keys);
      }
      await redisClient.disconnect();
    });

    afterEach(async () => {
      // Wipe keys after each test for a clean slate
      const keys = await redisClient.keys(`idem-test:${runId}::*`);
      if (keys.length > 0) {
        await redisClient.del(keys);
      }
    });

    // -----------------------------------------------------------------------
    // 1. Round-trip: set then get returns the stored response
    // -----------------------------------------------------------------------

    it('round-trips a cached response (set → get)', async () => {
      const key = makeKey('round-trip');
      await cache.set(key, 200, '{"ok":true}');
      const result = await cache.get(key);

      expect(result).not.toBeNull();
      expect(result!.status).toBe(200);
      expect(result!.body).toBe('{"ok":true}');
    });

    // -----------------------------------------------------------------------
    // 2. get on missing key returns null (no throw)
    // -----------------------------------------------------------------------

    it('get on a missing key returns null without throwing', async () => {
      const result = await cache.get(makeKey('never-set'));
      expect(result).toBeNull();
    });

    // -----------------------------------------------------------------------
    // 3. TTL expiry: entry disappears after the TTL window
    // -----------------------------------------------------------------------

    it('entry expires after ttlMs elapses', async () => {
      // Create a cache with an aggressively short TTL
      const shortCache = new RedisIdempotencyCache(redisClient, {
        ttlMs: 100,
        keyPrefix: `idem-test:${runId}:short::`,
      });

      const key = makeKey('short-ttl');
      await shortCache.set(key, 201, '"created"');

      // Should be readable immediately
      const before = await shortCache.get(key);
      expect(before).not.toBeNull();

      // Wait past the TTL
      await new Promise((resolve) => setTimeout(resolve, 200));

      const after = await shortCache.get(key);
      expect(after).toBeNull();
    }, 10_000);

    // -----------------------------------------------------------------------
    // 4. Two different keys don't interfere
    // -----------------------------------------------------------------------

    it('two different keys are stored and retrieved independently', async () => {
      const keyA = makeKey('isolated-a');
      const keyB = makeKey('isolated-b');

      await cache.set(keyA, 200, '"response-a"');
      await cache.set(keyB, 409, '"conflict"');

      const resultA = await cache.get(keyA);
      const resultB = await cache.get(keyB);

      expect(resultA!.status).toBe(200);
      expect(resultA!.body).toBe('"response-a"');
      expect(resultB!.status).toBe(409);
      expect(resultB!.body).toBe('"conflict"');
    });

    // -----------------------------------------------------------------------
    // 5. Overwrite: setting same key twice replaces the entry
    // -----------------------------------------------------------------------

    it('set on an existing key replaces the stored value', async () => {
      const key = makeKey('overwrite');

      await cache.set(key, 200, '"first"');
      await cache.set(key, 201, '"second"');

      const result = await cache.get(key);
      expect(result).not.toBeNull();
      expect(result!.status).toBe(201);
      expect(result!.body).toBe('"second"');
    });

    // -----------------------------------------------------------------------
    // 6. insertedAt is a reasonable epoch-ms timestamp
    // -----------------------------------------------------------------------

    it('stored entry carries a numeric insertedAt timestamp', async () => {
      const before = Date.now();
      const key = makeKey('timestamp');
      await cache.set(key, 200, '{}');
      const after = Date.now();

      const result = await cache.get(key);
      expect(result).not.toBeNull();
      expect(typeof result!.insertedAt).toBe('number');
      expect(result!.insertedAt).toBeGreaterThanOrEqual(before);
      expect(result!.insertedAt).toBeLessThanOrEqual(after);
    });

    // -----------------------------------------------------------------------
    // 7. Fail-open: Redis errors do not throw
    // -----------------------------------------------------------------------

    it('get on a corrupt (non-JSON) Redis value returns null (fail-open)', async () => {
      // Write a raw non-JSON string directly via the Redis client so the
      // cache hits its JSON.parse error path.
      const rawKey = `idem-test:${runId}::${makeKey('corrupt')}`;
      await redisClient.set(rawKey, 'not-json', { PX: 5_000 });

      const result = await cache.get(makeKey('corrupt'));
      // The cache must fail open — no throw, just null.
      expect(result).toBeNull();
    });

    // -----------------------------------------------------------------------
    // 8. Status codes other than 200 round-trip correctly
    // -----------------------------------------------------------------------

    it('preserves non-200 status codes (4xx, 5xx)', async () => {
      const cases: Array<{ key: string; status: number; body: string }> = [
        { key: makeKey('400'), status: 400, body: '{"error":"bad request"}' },
        { key: makeKey('404'), status: 404, body: '{"error":"not found"}' },
        { key: makeKey('500'), status: 500, body: '{"error":"internal"}' },
      ];

      await Promise.all(cases.map(({ key, status, body }) => cache.set(key, status, body)));

      for (const { key, status, body } of cases) {
        const result = await cache.get(key);
        expect(result!.status).toBe(status);
        expect(result!.body).toBe(body);
      }
    });
  },
);
