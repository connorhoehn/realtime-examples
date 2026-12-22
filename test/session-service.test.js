// test/session-service.test.js
const SessionService = require('../src/services/session-service');

describe('SessionService', () => {
  let sessionService;
  let mockRedisClient;
  let mockLogger;
  let mockMessageRouter;

  beforeEach(() => {
    // Mock Redis client
    mockRedisClient = {
      setEx: jest.fn().mockResolvedValue('OK'),
      get: jest.fn(),
      del: jest.fn().mockResolvedValue(1)
    };

    // Mock logger
    mockLogger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn()
    };

    // Mock message router
    mockMessageRouter = {
      redisAvailable: true
    };

    sessionService = new SessionService(mockRedisClient, mockLogger, mockMessageRouter);
  });

  describe('sliding expiry', () => {
    const HOUR = 3_600_000;
    let now;
    let store;
    beforeEach(() => {
      let clock = 1_800_000_000_000;
      now = jest.spyOn(Date, 'now').mockImplementation(() => clock);
      now.advance = (ms) => { clock += ms; };
      store = new Map();
      mockRedisClient.get = async (k) => store.get(k) ?? null;
      mockRedisClient.setEx = async (k, _ttl, v) => { store.set(k, v); };
      mockRedisClient.set = async (k, v, o) => (o.XX && !store.has(k) ? null : (store.set(k, v), 'OK'));
      mockRedisClient.del = async (k) => (store.delete(k) ? 1 : 0);
    });
    afterEach(() => now.mockRestore());

    it.each([
      ['a subscription change', (t) => sessionService.updateSubscriptions(t, ['chat:a'])],
      ['a resume', (t) => sessionService.restoreSession(t)],
    ])('%s moves the expiry on', async (_name, use) => {
      const token = await sessionService.createSession('c1', { userId: 'u1' });
      now.advance(23 * HOUR);
      await use(token);
      now.advance(2 * HOUR);
      expect(await sessionService.restoreSession(token)).toMatchObject({ clientId: 'c1' });
      now.advance(25 * HOUR);
      expect(await sessionService.restoreSession(token)).toBeNull();
    });

    it('a write queued during an outage does not bring back a destroyed session', async () => {
      mockMessageRouter.redisAvailable = false;
      const token = await sessionService.createSession('c1', { userId: 'u1' });
      mockMessageRouter.redisAvailable = true;
      await sessionService.destroySession(token);
      await sessionService._drainDegradedQueue();
      expect(await sessionService.restoreSession(token)).toBeNull();
    });
  });

  describe('createSession', () => {
    it('should generate UUID token and store in Redis with 24hr TTL', async () => {
      const clientId = 'client-123';
      const userContext = { userId: 'user-456', email: 'test@example.com' };

      const sessionToken = await sessionService.createSession(clientId, userContext);

      // Verify token is a UUID
      expect(sessionToken).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

      // Verify Redis setEx was called with correct TTL (24 hours = 86400 seconds)
      expect(mockRedisClient.setEx).toHaveBeenCalledWith(
        `session:${sessionToken}`,
        86400,
        expect.stringContaining(clientId)
      );

      // Verify session data structure
      const storedData = JSON.parse(mockRedisClient.setEx.mock.calls[0][2]);
      expect(storedData).toMatchObject({
        clientId,
        userContext,
        subscriptions: []
      });
      expect(storedData.createdAt).toBeDefined();
      expect(storedData.expiresAt).toBeDefined();
    });
  });

  describe('restoreSession', () => {
    it('should retrieve valid session data before expiry', async () => {
      const sessionToken = 'valid-token-123';
      const sessionData = {
        clientId: 'client-123',
        userContext: { userId: 'user-456' },
        subscriptions: ['channel-1', 'channel-2'],
        createdAt: Date.now(),
        expiresAt: Date.now() + 10000 // Expires in 10 seconds (valid)
      };

      mockRedisClient.get.mockResolvedValue(JSON.stringify(sessionData));

      const result = await sessionService.restoreSession(sessionToken);

      expect(result).toEqual(sessionData);
      expect(mockRedisClient.get).toHaveBeenCalledWith(`session:${sessionToken}`);
    });

    it('should return null for expired sessions', async () => {
      const sessionToken = 'expired-token-123';
      const sessionData = {
        clientId: 'client-123',
        userContext: { userId: 'user-456' },
        subscriptions: [],
        createdAt: Date.now() - 100000,
        expiresAt: Date.now() - 10000 // Expired 10 seconds ago
      };

      mockRedisClient.get.mockResolvedValue(JSON.stringify(sessionData));

      const result = await sessionService.restoreSession(sessionToken);

      expect(result).toBeNull();
      // Verify expired session was deleted
      expect(mockRedisClient.del).toHaveBeenCalledWith(`session:${sessionToken}`);
    });

    it('should return null for non-existent tokens', async () => {
      const sessionToken = 'non-existent-token';
      mockRedisClient.get.mockResolvedValue(null);

      const result = await sessionService.restoreSession(sessionToken);

      expect(result).toBeNull();
    });

    it('should fall back to local Map when Redis unavailable', async () => {
      const sessionToken = 'local-token-123';
      const sessionData = {
        clientId: 'client-123',
        userContext: { userId: 'user-456' },
        subscriptions: [],
        createdAt: Date.now(),
        expiresAt: Date.now() + 10000
      };

      // Mark Redis as unavailable
      mockMessageRouter.redisAvailable = false;

      // Pre-populate local cache
      sessionService.localSessionStore.set(`session:${sessionToken}`, sessionData);

      const result = await sessionService.restoreSession(sessionToken);

      expect(result).toEqual(sessionData);
      // Redis should NOT be called when unavailable
      expect(mockRedisClient.get).not.toHaveBeenCalled();
    });

    it('should fall back to local cache when Redis errors', async () => {
      const sessionToken = 'fallback-token-123';
      const sessionData = {
        clientId: 'client-123',
        userContext: { userId: 'user-456' },
        subscriptions: [],
        createdAt: Date.now(),
        expiresAt: Date.now() + 10000
      };

      // Redis throws error
      mockRedisClient.get.mockRejectedValue(new Error('Redis connection lost'));

      // Pre-populate local cache
      sessionService.localSessionStore.set(`session:${sessionToken}`, sessionData);

      const result = await sessionService.restoreSession(sessionToken);

      expect(result).toEqual(sessionData);
      expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('Redis error'));
    });

    it('should return null for expired sessions in local cache', async () => {
      const sessionToken = 'expired-local-token';
      const sessionData = {
        clientId: 'client-123',
        userContext: { userId: 'user-456' },
        subscriptions: [],
        createdAt: Date.now() - 100000,
        expiresAt: Date.now() - 10000 // Expired
      };

      mockMessageRouter.redisAvailable = false;
      // Set entry with a past TTL so LRUCache considers it expired.
      // The service relies on LRUCache's built-in TTL handling rather than
      // checking expiresAt directly for locally-cached sessions.
      sessionService.localSessionStore.set(
        `session:${sessionToken}`,
        sessionData,
        { ttl: 1 }
      );
      await new Promise((resolve) => setTimeout(resolve, 5));

      const result = await sessionService.restoreSession(sessionToken);

      expect(result).toBeNull();
      // LRUCache evicts expired entries on access
      expect(sessionService.localSessionStore.has(`session:${sessionToken}`)).toBe(false);
    });
  });

  describe('updateSubscriptions', () => {
    it('should add new channels to session state', async () => {
      const sessionToken = 'token-123';
      const sessionData = {
        clientId: 'client-123',
        userContext: { userId: 'user-456' },
        subscriptions: ['channel-1'],
        createdAt: Date.now(),
        expiresAt: Date.now() + 10000
      };

      mockRedisClient.get.mockResolvedValue(JSON.stringify(sessionData));

      const newSubscriptions = ['channel-1', 'channel-2', 'channel-3'];
      const result = await sessionService.updateSubscriptions(sessionToken, newSubscriptions);

      expect(result).toBe(true);

      // Verify Redis was updated with new subscriptions
      expect(mockRedisClient.setEx).toHaveBeenCalledWith(
        `session:${sessionToken}`,
        86400,
        expect.stringContaining('"subscriptions":["channel-1","channel-2","channel-3"]')
      );
    });

    it('should return false for non-existent sessions', async () => {
      const sessionToken = 'invalid-token';
      mockRedisClient.get.mockResolvedValue(null);

      const result = await sessionService.updateSubscriptions(sessionToken, ['channel-1']);

      expect(result).toBe(false);
    });

    it('should update local cache when Redis unavailable', async () => {
      const sessionToken = 'token-123';
      const sessionData = {
        clientId: 'client-123',
        userContext: { userId: 'user-456' },
        subscriptions: ['channel-1'],
        createdAt: Date.now(),
        expiresAt: Date.now() + 10000
      };

      mockMessageRouter.redisAvailable = false;
      sessionService.localSessionStore.set(`session:${sessionToken}`, sessionData);

      const newSubscriptions = ['channel-1', 'channel-2'];
      const result = await sessionService.updateSubscriptions(sessionToken, newSubscriptions);

      expect(result).toBe(true);

      // Verify local cache was updated
      const updatedSession = sessionService.localSessionStore.get(`session:${sessionToken}`);
      expect(updatedSession.subscriptions).toEqual(newSubscriptions);
    });
  });

  describe('isRedisAvailable', () => {
    it('should return true when messageRouter indicates Redis is available', () => {
      mockMessageRouter.redisAvailable = true;
      expect(sessionService.isRedisAvailable()).toBe(true);
    });

    it('should return false when messageRouter indicates Redis is unavailable', () => {
      mockMessageRouter.redisAvailable = false;
      expect(sessionService.isRedisAvailable()).toBe(false);
    });

    it('should default to true when messageRouter is not provided', () => {
      const standaloneService = new SessionService(mockRedisClient, mockLogger, null);
      expect(standaloneService.isRedisAvailable()).toBe(true);
    });
  });

  describe('Session falls back to local Map if Redis unavailable', () => {
    it('should create session in local cache only when Redis unavailable', async () => {
      mockMessageRouter.redisAvailable = false;

      const clientId = 'client-123';
      const userContext = { userId: 'user-456' };

      const sessionToken = await sessionService.createSession(clientId, userContext);

      // Verify token was generated
      expect(sessionToken).toBeDefined();

      // Redis should NOT be called
      expect(mockRedisClient.setEx).not.toHaveBeenCalled();

      // Verify local cache was populated
      const localSession = sessionService.localSessionStore.get(`session:${sessionToken}`);
      expect(localSession).toBeDefined();
      expect(localSession.clientId).toBe(clientId);
    });
  });

  describe('defensive branch coverage', () => {
    it('constructor applies messageRouter default of null when third arg omitted', () => {
      const svc = new SessionService(mockRedisClient, mockLogger);
      expect(svc.messageRouter).toBeNull();
      // Default isRedisAvailable() returns true when messageRouter is missing.
      expect(svc.isRedisAvailable()).toBe(true);
    });

    it('createSession logs warn and still returns a token when Redis setEx throws', async () => {
      mockRedisClient.setEx.mockRejectedValueOnce(new Error('redis blip'));
      const token = await sessionService.createSession('client-redis-blip', { userId: 'u' });
      expect(token).toBeDefined();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Redis unavailable, session cached locally only')
      );
      // Local cache should still have it.
      expect(sessionService.localSessionStore.get(`session:${token}`)).toBeDefined();
    });

    it('updateSubscriptions logs warn and still returns true when Redis setEx throws', async () => {
      const token = await sessionService.createSession('client-1', { userId: 'u' });
      // Audit #17: restoreSession is Redis-first; mock get to return the
      // session so updateSubscriptions resolves the session, then make the
      // subsequent setEx (the subscription persist) reject.
      const stored = sessionService.localSessionStore.get(`session:${token}`);
      mockRedisClient.get.mockResolvedValueOnce(JSON.stringify(stored));
      mockRedisClient.setEx.mockRejectedValueOnce(new Error('redis blip'));
      const ok = await sessionService.updateSubscriptions(token, ['ch-1', 'ch-2']);
      expect(ok).toBe(true);
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Redis unavailable, subscriptions updated locally only')
      );
      const cached = sessionService.localSessionStore.get(`session:${token}`);
      expect(cached.subscriptions).toEqual(['ch-1', 'ch-2']);
    });
  });

  // ─── Wave 8 Phase 4 backfill ───────────────────────────────────────────

  describe('Wave 8 Phase 4 — additional coverage', () => {
    it('createSession with redis.setEx rejecting (Redis down) falls back to LRU + restoreSession works', async () => {
      mockRedisClient.setEx.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const token = await sessionService.createSession('c-redis-down', { userId: 'u-1' });

      expect(token).toBeDefined();
      // No exception bubbled — promise resolved with a real token shape.
      expect(token).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

      // Audit #17: a clean Redis miss is now treated as authoritative (the
      // cross-node invalidation propagation path). To confirm the LRU
      // fallback under a real outage we must mark Redis unavailable so the
      // restore takes the degraded path.
      mockMessageRouter.redisAvailable = false;
      const restored = await sessionService.restoreSession(token);
      expect(restored).toBeTruthy();
      expect(restored.clientId).toBe('c-redis-down');
      expect(restored.subscriptions).toEqual([]);
    });

    it('restoreSession with corrupted Redis JSON falls through to local cache', async () => {
      const sessionToken = 'corrupt-json-token';
      const sessionData = {
        clientId: 'c-corrupt',
        userContext: { userId: 'u' },
        subscriptions: [],
        createdAt: Date.now(),
        expiresAt: Date.now() + 10000,
      };

      // Redis returns garbage that JSON.parse rejects.
      mockRedisClient.get.mockResolvedValue('{not valid json');
      sessionService.localSessionStore.set(`session:${sessionToken}`, sessionData);

      const result = await sessionService.restoreSession(sessionToken);
      expect(result).toEqual(sessionData);
      // The catch path emits a warn (Redis error during session restore).
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Redis error')
      );
    });

    it('restoreSession with corrupted Redis JSON AND no local entry returns null', async () => {
      mockRedisClient.get.mockResolvedValue('{not valid json');
      const result = await sessionService.restoreSession('nowhere-token');
      expect(result).toBeNull();
    });

    it('100 concurrent createSession calls yield unique tokens', async () => {
      // No Redis, no slowness — just ensure no collisions in crypto.randomUUID
      // and no shared-state races in LRU writes.
      mockMessageRouter.redisAvailable = false;
      const tokens = await Promise.all(
        Array.from({ length: 100 }, (_, i) =>
          sessionService.createSession(`client-${i}`, { userId: `u-${i}` }),
        ),
      );
      expect(tokens).toHaveLength(100);
      const unique = new Set(tokens);
      expect(unique.size).toBe(100);
      tokens.forEach((t) =>
        expect(t).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
      );
    });

    it('updateSubscriptions returns false when token missing in both Redis and local cache', async () => {
      // Redis available but token unknown there + not pre-seeded locally.
      mockRedisClient.get.mockResolvedValue(null);
      const ok = await sessionService.updateSubscriptions('ghost-token', ['ch-1']);
      expect(ok).toBe(false);
      // setEx must NOT be called for a non-existent session.
      expect(mockRedisClient.setEx).not.toHaveBeenCalled();
    });

    it('restoreSession with Redis-expired token deletes from both Redis and local cache', async () => {
      const sessionToken = 'expired-redis-token';
      const sessionData = {
        clientId: 'c-expired',
        userContext: { userId: 'u' },
        subscriptions: [],
        createdAt: Date.now() - 86_500_000,
        expiresAt: Date.now() - 1000, // expired 1s ago
      };
      mockRedisClient.get.mockResolvedValue(JSON.stringify(sessionData));
      // Pre-seed local cache to confirm it also gets wiped.
      sessionService.localSessionStore.set(`session:${sessionToken}`, sessionData);

      const result = await sessionService.restoreSession(sessionToken);
      expect(result).toBeNull();
      expect(mockRedisClient.del).toHaveBeenCalledWith(`session:${sessionToken}`);
      // Local cache also cleared so subsequent local-only restore would miss.
      expect(sessionService.localSessionStore.has(`session:${sessionToken}`)).toBe(false);
      // Debug log emitted for the expired path.
      expect(mockLogger.debug).toHaveBeenCalledWith(
        'Session expired',
        expect.objectContaining({ sessionToken })
      );
    });
  });
});
