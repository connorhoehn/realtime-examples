// test/services/session-service-redis.test.js
//
// Audit #17 (sev-4-on-Redis-down): SessionService must use Redis as the
// cross-node source of truth, with a bounded LRU as a per-node read cache.
//
// These tests cover the four scenarios called out in the audit:
//   1. create on Node A + read on Node B (cross-node via Redis)
//   2. LRU hit avoids Redis round-trip (when Redis stays the truth, second
//      read on the same node hits the synced LRU)
//   3. Redis-down fallback returns LRU value + emits warn log
//   4. Invalidation (destroySession) propagates to both Redis and LRU

const SessionService = require('../../src/services/session-service');

/**
 * SharedRedisFake — a tiny in-memory Redis-compatible double that two
 * SessionService instances can share so we can simulate Node A creating a
 * session and Node B reading it.
 */
function makeSharedRedis() {
  const store = new Map();
  return {
    store,
    setEx: jest.fn(async (key, _ttl, value) => {
      store.set(key, value);
      return 'OK';
    }),
    get: jest.fn(async (key) => store.get(key) ?? null),
    del: jest.fn(async (key) => (store.delete(key) ? 1 : 0)),
  };
}

function makeLogger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
}

describe('SessionService — Redis-first + LRU read-cache (audit #17)', () => {
  describe('cross-node reconnect via Redis', () => {
    it('Node A.createSession → Node B.restoreSession returns the same session', async () => {
      const sharedRedis = makeSharedRedis();
      const router = { redisAvailable: true };

      // Two independent SessionService instances share the Redis but NOT the
      // LRU — modeling two gateway nodes.
      const nodeA = new SessionService(sharedRedis, makeLogger(), router);
      const nodeB = new SessionService(sharedRedis, makeLogger(), router);

      const token = await nodeA.createSession('client-cross-node', {
        userId: 'u-1',
        displayName: 'Alice',
      });

      // Node B's LRU is empty for this token — verify it really comes from
      // Redis cross-node.
      expect(nodeB.localSessionStore.has(`session:${token}`)).toBe(false);

      const restored = await nodeB.restoreSession(token);
      expect(restored).toBeTruthy();
      expect(restored.clientId).toBe('client-cross-node');
      expect(restored.userContext.userId).toBe('u-1');

      // Redis.get was called on Node B (proves cross-node lookup happened).
      expect(sharedRedis.get).toHaveBeenCalledWith(`session:${token}`);

      // Node B's LRU is now populated as a read cache.
      expect(nodeB.localSessionStore.has(`session:${token}`)).toBe(true);
    });
  });

  describe('LRU read-cache', () => {
    it('second restoreSession on the same node still consults Redis for cross-node truth', async () => {
      // The audit explicitly wants Redis to remain authoritative when healthy.
      // LRU is a perf cache that gets refreshed every Redis hit; we do NOT
      // skip Redis on a hot read because LRU could be stale relative to
      // another node's invalidation.
      const sharedRedis = makeSharedRedis();
      const router = { redisAvailable: true };
      const svc = new SessionService(sharedRedis, makeLogger(), router);

      const token = await svc.createSession('c-warm', { userId: 'u-warm' });
      sharedRedis.get.mockClear();

      // Warm read.
      const r1 = await svc.restoreSession(token);
      expect(r1).toBeTruthy();
      expect(sharedRedis.get).toHaveBeenCalledTimes(1);

      // After Redis disappears, the warm LRU absorbs the read — proves the
      // LRU is doing real cache work.
      router.redisAvailable = false;
      sharedRedis.get.mockClear();
      const r2 = await svc.restoreSession(token);
      expect(r2).toBeTruthy();
      expect(r2.clientId).toBe('c-warm');
      expect(sharedRedis.get).not.toHaveBeenCalled();
    });
  });

  describe('Redis-down fallback', () => {
    it('returns LRU value + emits warn when Redis read throws', async () => {
      const sharedRedis = makeSharedRedis();
      const router = { redisAvailable: true };
      const logger = makeLogger();
      const svc = new SessionService(sharedRedis, logger, router);

      // Seed locally as if a prior read had populated the LRU.
      const key = 'session:degraded-token';
      const session = {
        clientId: 'c-degraded',
        userContext: { userId: 'u-d' },
        subscriptions: [],
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      };
      svc.localSessionStore.set(key, session);

      // Redis throws on the next read.
      sharedRedis.get.mockRejectedValueOnce(new Error('ECONNRESET'));

      const restored = await svc.restoreSession('degraded-token');
      expect(restored).toEqual(session);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Redis error'),
      );
    });

    it('write under Redis-down enqueues for retry + drains when Redis returns', async () => {
      const sharedRedis = makeSharedRedis();
      const router = { redisAvailable: false }; // Redis "down"
      const svc = new SessionService(sharedRedis, makeLogger(), router);

      const token = await svc.createSession('c-q', { userId: 'u-q' });

      // Nothing landed in Redis because router says it's down.
      expect(sharedRedis.setEx).not.toHaveBeenCalled();
      // Local LRU still serves the session.
      expect(svc.localSessionStore.has(`session:${token}`)).toBe(true);
      // The pending write is queued for drain when Redis returns.
      expect(svc.degradedWriteQueue.length).toBe(1);
      expect(svc.degradedWriteQueue[0].key).toBe(`session:${token}`);

      // Redis comes back. The next successful read should opportunistically
      // drain the queue (fire-and-forget).
      router.redisAvailable = true;
      sharedRedis.get.mockResolvedValueOnce(null);
      await svc.restoreSession('some-other-token');

      // Allow the void-promise drain to flush.
      await new Promise((r) => setImmediate(r));
      expect(sharedRedis.setEx).toHaveBeenCalledWith(
        `session:${token}`,
        expect.any(Number),
        expect.stringContaining('c-q'),
      );
      expect(svc.degradedWriteQueue.length).toBe(0);
    });

    it('degraded-write queue is bounded — drops oldest beyond max', async () => {
      const sharedRedis = makeSharedRedis();
      const router = { redisAvailable: false };
      const svc = new SessionService(sharedRedis, makeLogger(), router);
      svc.degradedWriteQueueMax = 3; // shrink for the test

      await svc.createSession('c-1', { userId: 'u-1' });
      await svc.createSession('c-2', { userId: 'u-2' });
      await svc.createSession('c-3', { userId: 'u-3' });
      await svc.createSession('c-4', { userId: 'u-4' });

      expect(svc.degradedWriteQueue.length).toBe(3);
      // Oldest ("c-1") was dropped — queue holds c-2, c-3, c-4.
      const clientIds = svc.degradedWriteQueue.map((op) =>
        JSON.parse(op.value).clientId,
      );
      expect(clientIds).toEqual(['c-2', 'c-3', 'c-4']);
    });
  });

  describe('invalidation propagation', () => {
    it('destroySession removes from both Redis and LRU', async () => {
      const sharedRedis = makeSharedRedis();
      const router = { redisAvailable: true };
      const svc = new SessionService(sharedRedis, makeLogger(), router);

      const token = await svc.createSession('c-die', { userId: 'u-die' });
      const key = `session:${token}`;
      expect(svc.localSessionStore.has(key)).toBe(true);
      expect(sharedRedis.store.has(key)).toBe(true);

      const result = await svc.destroySession(token);
      expect(result).toBe(true);
      expect(svc.localSessionStore.has(key)).toBe(false);
      expect(sharedRedis.store.has(key)).toBe(false);
      expect(sharedRedis.del).toHaveBeenCalledWith(key);
    });

    it('destroySession during Redis outage still evicts LRU', async () => {
      const sharedRedis = makeSharedRedis();
      const router = { redisAvailable: true };
      const logger = makeLogger();
      const svc = new SessionService(sharedRedis, logger, router);

      const token = await svc.createSession('c-die-2', { userId: 'u-die-2' });
      router.redisAvailable = false;

      const result = await svc.destroySession(token);
      expect(result).toBe(true);
      expect(svc.localSessionStore.has(`session:${token}`)).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Redis unavailable during session destroy'),
      );
    });

    it('cross-node: destroy on Node A invalidates Node B on next restore', async () => {
      const sharedRedis = makeSharedRedis();
      const router = { redisAvailable: true };
      const nodeA = new SessionService(sharedRedis, makeLogger(), router);
      const nodeB = new SessionService(sharedRedis, makeLogger(), router);

      const token = await nodeA.createSession('c-share', { userId: 'u-share' });
      // Node B warms its read cache by doing a restore (proves Redis hit).
      const warm = await nodeB.restoreSession(token);
      expect(warm).toBeTruthy();
      expect(nodeB.localSessionStore.has(`session:${token}`)).toBe(true);

      // Node A invalidates.
      await nodeA.destroySession(token);

      // Node B reads again — Redis is the truth, so even though Node B's LRU
      // still has a stale copy, the Redis miss returns null. The hot read
      // path will NOT serve a stale LRU when Redis is healthy.
      const after = await nodeB.restoreSession(token);
      expect(after).toBeNull();
    });
  });
});
