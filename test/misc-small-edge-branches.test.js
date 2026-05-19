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
// (SocialService branch pins removed under Wave 2 — WS-side fan-out
//  moved to @connorhoehn/realtime-modules/social; its branches are
//  covered by the library's own test suite.)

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
