// test/misc-small-edge-branches.test.js
//
// Pins 1-2 uncovered branches each across several files:
//
// sync/default-writeback-driver.ts
//   21   — constructor opts default (no-arg instantiation)
//   23   — opts.logger || console (console fallback)
//
// services/session-service.ts
//   22   — messageRouter default = null
//
// realtime-fanout/crdt/IdleEvictionManager.ts
//   28   — config default = {}
//
// services/social-service.ts
//   75   — handleUnsubscribe: channels is undefined (client not in map)
//   108  — sendToClient: this.messageRouter is falsy

'use strict';

// ── DefaultStubWriteBackDriver — default param + console fallback ─────────────

describe('DefaultStubWriteBackDriver — no-arg instantiation (lines 21, 23)', () => {
  test('new DefaultStubWriteBackDriver() uses defaults without throwing', () => {
    const { DefaultStubWriteBackDriver } = require('../src/sync/default-writeback-driver');
    const consoleSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const driver = new DefaultStubWriteBackDriver(); // hits opts = {} default + console fallback
      expect(driver.kind).toBe('default-stub');
      expect(driver.logger).toBe(console);
    } finally {
      consoleSpy.mockRestore();
    }
  });
});

// ── SessionService — messageRouter default = null (line 22) ──────────────────

describe('SessionService — messageRouter default param (line 22)', () => {
  test('new SessionService(redis, logger) leaves messageRouter as null', () => {
    const SessionService = require('../src/services/session-service');
    const redis = { get: jest.fn(), set: jest.fn(), del: jest.fn() };
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
    const svc = new SessionService(redis, logger); // no third arg → messageRouter = null
    expect(svc.messageRouter).toBeNull();
  });
});

// ── IdleEvictionManager — config default = {} (line 28) ──────────────────────

describe('IdleEvictionManager — config default param (line 28)', () => {
  test('new IdleEvictionManager(logger) uses default config = {}', () => {
    const IdleEvictionManager = require('../src/realtime-fanout/crdt/IdleEvictionManager');
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
    // No second arg → config = {} default fires
    expect(() => new IdleEvictionManager(logger)).not.toThrow();
  });
});

// ── SocialService — sendToClient with no messageRouter (line 108 false) ──────

describe('SocialService — sendToClient without messageRouter (line 108 false)', () => {
  test('sendToClient is a no-op when messageRouter is null', () => {
    const SocialService = require('../src/services/social-service');
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
    const svc = new SocialService(null, logger); // null messageRouter → false branch in sendToClient
    expect(() => svc.sendToClient('c1', { type: 'ping' })).not.toThrow();
  });
});

// ── SocialService — handleUnsubscribe when client not in map (line 75 false) ──

describe('SocialService — handleUnsubscribe channels falsy (line 75 false)', () => {
  test('unsubscribing an unknown client skips channels.delete()', async () => {
    const SocialService = require('../src/services/social-service');
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
    const messageRouter = {
      subscribeToChannel: jest.fn().mockResolvedValue(undefined),
      unsubscribeFromChannel: jest.fn().mockResolvedValue(undefined),
      sendToClient: jest.fn(),
    };
    const svc = new SocialService(messageRouter, logger);
    // 'ghost-client' was never subscribed — clientChannels has no entry for it
    await expect(
      svc.handleUnsubscribe('ghost-client', { channelId: 'ch1' }),
    ).resolves.toBeUndefined();
    expect(messageRouter.unsubscribeFromChannel).toHaveBeenCalledWith('ghost-client', 'ch1');
  });
});
