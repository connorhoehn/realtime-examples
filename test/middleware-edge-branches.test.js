// test/middleware-edge-branches.test.js
//
// Pins uncovered branches across middleware files:
//
// middleware/authz-middleware.ts
//   55  — if (metricsCollector) true → recordMetric called on admin denial
//   68  — if (logger) true → logger.warn called on admin denial
//   79  — if (metricsCollector) true → recordMetric called on channel-permission denial
//
// middleware/rate-limiter.ts
//   46  — setInterval timer without .unref → false branch
//   137 — _cleanup: bucket NOT stale → false branch (not deleted)
//   141 — _cleanup: buckets map still has entries after cleanup → false branch (not deleted)

'use strict';

// ── authz-middleware — logger + metricsCollector truthy paths ─────────────────

describe('authz-middleware — metricsCollector + logger on denial (lines 55, 68, 79)', () => {
  const { checkChannelPermission } = require('../src/middleware/authz-middleware');

  test('admin-channel denial calls metricsCollector.recordMetric and logger.warn (lines 55, 68)', () => {
    const logger = { warn: jest.fn() };
    const metricsCollector = { recordMetric: jest.fn() };
    const userContext = { userId: 'u1', isAdmin: false, channels: [] };

    expect(() =>
      checkChannelPermission(userContext, 'admin:secret', logger, metricsCollector),
    ).toThrow(/Admin access required/);

    expect(metricsCollector.recordMetric).toHaveBeenCalledWith('AuthorizationDenials', 1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('admin access required'),
      expect.any(Object),
    );
  });

  test('channel-permission denial calls metricsCollector.recordMetric and logger.warn (lines 79, 82)', () => {
    const logger = { warn: jest.fn() };
    const metricsCollector = { recordMetric: jest.fn() };
    const userContext = { userId: 'u1', isAdmin: false, channels: ['other-channel'] };

    expect(() =>
      checkChannelPermission(userContext, 'restricted:ch1', logger, metricsCollector),
    ).toThrow();

    expect(metricsCollector.recordMetric).toHaveBeenCalledWith('AuthorizationDenials', 1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('channel not in permissions'),
      expect.any(Object),
    );
  });
});

// ── rate-limiter — timer without .unref (line 46 false) ──────────────────────

describe('rate-limiter — timer.unref false branch (line 46)', () => {
  test('RateLimiter constructor does not throw when setInterval returns object without .unref', () => {
    const RateLimiter = require('../src/middleware/rate-limiter');
    const fakeTimer = { _fake: true }; // no .unref
    const savedSetInterval = global.setInterval;
    const savedClearInterval = global.clearInterval;
    global.setInterval = jest.fn().mockReturnValue(fakeTimer);
    global.clearInterval = jest.fn();
    try {
      const rl = new RateLimiter();
      expect(rl).toBeDefined();
      rl.destroy?.();
    } finally {
      global.setInterval = savedSetInterval;
      global.clearInterval = savedClearInterval;
    }
  });
});

// ── rate-limiter — _cleanup false branches (lines 137, 141) ──────────────────

describe('rate-limiter — _cleanup with non-stale and multi-type buckets', () => {
  test('non-stale bucket is not deleted (line 137 false)', () => {
    const RateLimiter = require('../src/middleware/rate-limiter');
    const rl = new RateLimiter();

    // Inject a fresh bucket — windowStart is now, so it's not stale
    const now = Date.now();
    const buckets = new Map();
    buckets.set('chat', { count: 1, windowStart: now }); // not stale
    rl.clients.set('c1', buckets);

    rl._cleanup();

    // Bucket should still be there (not stale, not deleted)
    expect(rl.clients.has('c1')).toBe(true);
    expect(rl.clients.get('c1').has('chat')).toBe(true);
    rl.destroy?.();
  });

  test('client with multiple types keeps entry after partial cleanup (line 141 false)', () => {
    const RateLimiter = require('../src/middleware/rate-limiter');
    const rl = new RateLimiter();

    const now = Date.now();
    const staleTs = now - 999999; // definitely stale
    const buckets = new Map();
    buckets.set('stale-type', { count: 1, windowStart: staleTs }); // will be deleted
    buckets.set('fresh-type', { count: 1, windowStart: now }); // stays
    rl.clients.set('c2', buckets);

    rl._cleanup();

    // Client still present because fresh-type survived
    expect(rl.clients.has('c2')).toBe(true);
    expect(rl.clients.get('c2').has('stale-type')).toBe(false);
    expect(rl.clients.get('c2').has('fresh-type')).toBe(true);
    rl.destroy?.();
  });
});
