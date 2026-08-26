// test/session-error-branches.test.js
//
// Pins uncovered error-catch branches in SessionService:
//   - createSession setEx throws        → logger.warn (line 62)
//   - updateSubscriptions setEx throws  → logger.warn (line 135)

'use strict';

const SessionService = require('../src/services/session-service');

// ── SessionService helpers ────────────────────────────────────────────

function makeSessionService({ setExImpl } = {}) {
  const redis = {
    setEx: setExImpl ?? jest.fn().mockResolvedValue('OK'),
    get:   jest.fn().mockResolvedValue(null),
    del:   jest.fn().mockResolvedValue(1),
  };
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const router = { redisAvailable: true };
  const svc = new SessionService(redis, logger, router);
  return { svc, redis, logger };
}

// ── SessionService — createSession setEx throws (line 62) ───────────────────

describe('SessionService — createSession Redis error', () => {
  test('logs warn and still returns a token when setEx throws', async () => {
    const { svc, logger } = makeSessionService({
      setExImpl: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    });

    const token = await svc.createSession('c1', { userId: 'u1' });

    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThan(0);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/Redis unavailable/));
  });
});

// ── SessionService — updateSubscriptions setEx throws (line 135) ────────────

describe('SessionService — updateSubscriptions Redis error', () => {
  test('logs warn but returns true when setEx throws', async () => {
    const { svc, redis, logger } = makeSessionService();

    // Create a session successfully first
    const token = await svc.createSession('c1', { userId: 'u1' });

    // Audit #17: restoreSession (called inside updateSubscriptions) is
    // Redis-first; mock get to return the persisted session so the resolve
    // succeeds, then make the next setEx (the subscription persist) reject.
    const stored = svc.localSessionStore.get(`session:${token}`);
    redis.get.mockResolvedValueOnce(JSON.stringify(stored));
    redis.setEx.mockRejectedValueOnce(new Error('timeout'));

    const result = await svc.updateSubscriptions(token, ['room:1', 'room:2']);

    expect(result).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/Redis unavailable/));
  });
});
