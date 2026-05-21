// test/integration/redis-hot-cache.localstack.test.ts
//
// Real Redis integration tests for RedisHotCache.
//
// Requires a live Redis endpoint. Set REDIS_ENDPOINT to target a local
// Redis instance:
//
//   REDIS_ENDPOINT=redis://localhost:6379 npm run test:integration
//
// When the env var is not set the describe block is skipped (not failed)
// so `npm run test:integration` with no Redis running exits cleanly.

import { createClient, type RedisClientType } from 'redis';
import { RedisHotCache } from '../../src/realtime-fanout/crdt/adapters/RedisHotCache';

// ---------------------------------------------------------------------------
// Skip guard — tests require a real Redis endpoint.
// ---------------------------------------------------------------------------

const REDIS_ENDPOINT = process.env.REDIS_ENDPOINT;
const skip = !REDIS_ENDPOINT;

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

(skip ? describe.skip : describe)(
  'RedisHotCache — real Redis integration',
  () => {
    let redisClient: RedisClientType;
    let cache: RedisHotCache;

    // Use a unique prefix per test run to avoid cross-test key collisions
    const keyPrefix = `test:hot-cache:${Date.now()}`;
    const makeKey = (id: string) => `${keyPrefix}:${id}`;

    beforeAll(async () => {
      redisClient = createClient({ url: REDIS_ENDPOINT! }) as RedisClientType;
      await redisClient.connect();
      cache = new RedisHotCache({ redisClient });
    });

    afterAll(async () => {
      // Flush any stray keys from this test run
      const keys = await redisClient.keys(`${keyPrefix}:*`);
      if (keys.length > 0) {
        await redisClient.del(keys);
      }
      await redisClient.disconnect();
    });

    afterEach(async () => {
      // Clean up keys touched during each test
      const keys = await redisClient.keys(`${keyPrefix}:*`);
      if (keys.length > 0) {
        await redisClient.del(keys);
      }
    });

    // -----------------------------------------------------------------------
    // 1. Round-trip: setEx persists bytes, get retrieves them unchanged
    // -----------------------------------------------------------------------

    it('round-trips a Buffer via setEx → get', async () => {
      const key = makeKey('round-trip');
      const original = Buffer.from('hello crdt world', 'utf8');

      await cache.setEx(key, 60, original);
      const result = await cache.get(key);

      expect(result).not.toBeNull();
      expect(Buffer.isBuffer(result)).toBe(true);
      expect(result!.equals(original)).toBe(true);
    });

    // -----------------------------------------------------------------------
    // 2. Binary fidelity: arbitrary bytes round-trip without corruption
    // -----------------------------------------------------------------------

    it('preserves arbitrary binary content (Y.js-style update bytes)', async () => {
      const key = makeKey('binary');
      // Simulate a small Y.js update: random bytes including nulls and high bytes
      const original = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x80, 0x7f, 0x42]);

      await cache.setEx(key, 60, original);
      const result = await cache.get(key);

      expect(result).not.toBeNull();
      expect(result!.equals(original)).toBe(true);
    });

    // -----------------------------------------------------------------------
    // 3. TTL is enforced: key expires after ttlSec seconds
    // -----------------------------------------------------------------------

    it('expires the key after ttlSec elapses', async () => {
      const key = makeKey('ttl');
      const data = Buffer.from('expiring data');

      // Set with 1-second TTL
      await cache.setEx(key, 1, data);

      // Immediately readable
      const before = await cache.get(key);
      expect(before).not.toBeNull();

      // Wait for expiry
      await new Promise((resolve) => setTimeout(resolve, 1200));

      const after = await cache.get(key);
      expect(after).toBeNull();
    }, 10_000);

    // -----------------------------------------------------------------------
    // 4. del: removes the key so subsequent get returns null
    // -----------------------------------------------------------------------

    it('del removes the key and get returns null', async () => {
      const key = makeKey('delete');
      const data = Buffer.from('to be deleted');

      await cache.setEx(key, 60, data);
      expect(await cache.get(key)).not.toBeNull();

      await cache.del(key);

      expect(await cache.get(key)).toBeNull();
    });

    // -----------------------------------------------------------------------
    // 5. get on missing key returns null (no throw)
    // -----------------------------------------------------------------------

    it('get on a missing key returns null without throwing', async () => {
      const key = makeKey('never-set');
      const result = await cache.get(key);
      expect(result).toBeNull();
    });

    // -----------------------------------------------------------------------
    // 6. del on missing key is a no-op (no throw)
    // -----------------------------------------------------------------------

    it('del on a missing key is a no-op and does not throw', async () => {
      const key = makeKey('never-set-del');
      await expect(cache.del(key)).resolves.toBeUndefined();
    });

    // -----------------------------------------------------------------------
    // 7. Multiple keys don't interfere with each other
    // -----------------------------------------------------------------------

    it('independent keys do not interfere', async () => {
      const keyA = makeKey('isolated-a');
      const keyB = makeKey('isolated-b');
      const dataA = Buffer.from('channel-a-snapshot');
      const dataB = Buffer.from('channel-b-snapshot');

      await cache.setEx(keyA, 60, dataA);
      await cache.setEx(keyB, 60, dataB);

      const resultA = await cache.get(keyA);
      const resultB = await cache.get(keyB);

      expect(resultA!.equals(dataA)).toBe(true);
      expect(resultB!.equals(dataB)).toBe(true);

      // Deleting A does not affect B
      await cache.del(keyA);
      expect(await cache.get(keyA)).toBeNull();
      expect(await cache.get(keyB)).not.toBeNull();
    });

    // -----------------------------------------------------------------------
    // 8. isAvailable=false guard: operations are no-ops
    // -----------------------------------------------------------------------

    it('skips all operations when isAvailable returns false', async () => {
      const guardedCache = new RedisHotCache({
        redisClient,
        isAvailable: () => false,
      });
      const key = makeKey('guarded');
      const data = Buffer.from('should not be written');

      // set is a no-op
      await guardedCache.setEx(key, 60, data);

      // get returns null (bypassed)
      const result = await guardedCache.get(key);
      expect(result).toBeNull();

      // del is also a no-op
      await expect(guardedCache.del(key)).resolves.toBeUndefined();
    });
  },
);
