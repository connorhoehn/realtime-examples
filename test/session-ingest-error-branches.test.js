// test/session-ingest-error-branches.test.js
//
// Pins 5 uncovered error-catch branches:
//   SessionService:
//     - createSession setEx throws        → logger.warn (line 62)
//     - updateSubscriptions setEx throws  → logger.warn (line 135)
//   IngestService:
//     - handleAction handler throws       → logger.error + sendError (lines 49-50)
//     - emitEvent sendToChannel throws    → logger.error (line 133)
//     - handleDisconnect unsubscribe throws → logger.error (line 172)

'use strict';

const SessionService = require('../src/services/session-service');
// Wave 2 swap: IngestService now consumed from realtime-modules.
const { IngestService } = require('@connorhoehn/realtime-modules/ingest');

// ── SessionService helpers ───────────────────────────────────────────────────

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

// ── IngestService helpers ────────────────────────────────────────────────────

function makeIngestService({ sendToChannelImpl, unsubscribeFromChannelImpl } = {}) {
  const router = {
    sendToClient: jest.fn(),
    sendToChannel: sendToChannelImpl ?? jest.fn().mockResolvedValue(undefined),
    subscribeToChannel: jest.fn().mockResolvedValue(undefined),
    unsubscribeFromChannel: unsubscribeFromChannelImpl ?? jest.fn().mockResolvedValue(undefined),
  };
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const svc = new IngestService({ messageRouter: router, logger });
  return { svc, router, logger };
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

// ── IngestService — handleAction catch (lines 49-50) ────────────────────────

describe('IngestService — handleAction handler throws', () => {
  test('logs error and sends error frame to client when handleSubscribe rejects', async () => {
    const { svc, router, logger } = makeIngestService();
    jest.spyOn(svc, 'handleSubscribe').mockRejectedValue(new Error('unexpected boom'));

    await svc.handleAction('c1', 'subscribe', { channel: 'ingest:progress' });

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Error handling ingest action subscribe for client c1'),
      expect.any(Error),
    );
    expect(router.sendToClient).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ type: 'error' }),
    );
  });
});

// ── IngestService — emitEvent sendToChannel throws (line 133) ───────────────

describe('IngestService — emitEvent sendToChannel error', () => {
  test('logs error but does not throw when sendToChannel rejects', async () => {
    const { svc, logger } = makeIngestService({
      sendToChannelImpl: jest.fn().mockRejectedValue(new Error('channel publish failed')),
    });

    await expect(svc.emitEvent('ingest:progress', { kind: 'progress', pct: 42 }))
      .resolves.not.toThrow();

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Failed to broadcast event to ingest:progress'),
      expect.any(String),
    );
  });
});

// ── IngestService — handleDisconnect unsubscribeFromChannel throws (line 172)

describe('IngestService — handleDisconnect unsubscribe error', () => {
  test('logs error for each failing channel but does not throw', async () => {
    const { svc, logger } = makeIngestService({
      unsubscribeFromChannelImpl: jest.fn().mockRejectedValue(new Error('unsubscribe failed')),
    });

    // Pre-seed two channel subscriptions directly on the internal map
    svc.clientChannels.set('c1', new Set(['ingest:progress', 'ingest:source:s1']));

    await expect(svc.handleDisconnect('c1')).resolves.not.toThrow();

    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Error unsubscribing client c1 from ingest channel ingest:progress'),
      expect.any(Error),
    );
  });
});
