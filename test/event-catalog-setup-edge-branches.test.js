// test/event-catalog-setup-edge-branches.test.js
//
// Pins uncovered branches in src/observability/event-catalog-setup.ts:
//   94-97   — require('@connorhoehn/event-catalog') throws → warn + null catalog
//   100     — const Ctor = _catalogFactory || EventCatalog (EventCatalog branch)
//   211-212 — shutdown() catalog.disconnect() throws → warn
//   226     — resolveRedisUrl() called with no args uses process.env default

'use strict';

const { resolveRedisUrl } = require('../src/observability/event-catalog-setup');

function makeLogger() {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

// ── resolveRedisUrl() default-param (line 226) ────────────────────────────

describe('event-catalog-setup — resolveRedisUrl default param (line 226)', () => {
  test('called with no args reads REDIS_URL from process.env', () => {
    const saved = process.env.REDIS_URL;
    process.env.REDIS_URL = 'redis://from-process-env:9999';
    try {
      expect(resolveRedisUrl()).toBe('redis://from-process-env:9999');
    } finally {
      if (saved == null) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = saved;
    }
  });

  test('called with no args falls back to defaults when env is empty', () => {
    const savedUrl = process.env.REDIS_URL;
    const savedHost = process.env.REDIS_ENDPOINT;
    const savedPort = process.env.REDIS_PORT;
    delete process.env.REDIS_URL;
    delete process.env.REDIS_ENDPOINT;
    delete process.env.REDIS_PORT;
    try {
      expect(resolveRedisUrl()).toBe('redis://redis:6379');
    } finally {
      if (savedUrl != null) process.env.REDIS_URL = savedUrl;
      if (savedHost != null) process.env.REDIS_ENDPOINT = savedHost;
      if (savedPort != null) process.env.REDIS_PORT = savedPort;
    }
  });
});

// ── shutdown() disconnect throws (lines 211-212) ─────────────────────────

describe('event-catalog-setup — shutdown() disconnect error (lines 211-212)', () => {
  test('disconnect() throwing is caught and logged at warn', async () => {
    // Import start directly — no module isolation needed since we pass _catalogFactory
    const { start } = require('../src/observability/event-catalog-setup');

    const logger = makeLogger();
    const { shutdown } = await start({
      redisUrl: 'redis://x',
      logger,
      _catalogFactory: class FailDisconnect {
        connect() { return Promise.resolve(); }
        async disconnect() { throw new Error('disconnect exploded'); }
        declare() { return Promise.resolve(); }
      },
    });

    await expect(shutdown()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('disconnect failed'),
      expect.objectContaining({ error: 'disconnect exploded' }),
    );
  });
});

// ── @connorhoehn/event-catalog not available (lines 94-97) ───────────────
// Uses jest.resetModules + jest.doMock so the dynamic require inside start()
// sees the mock. jest.mock is hoisted and cannot be conditionally applied.

describe('event-catalog-setup — module unavailable (lines 94-97)', () => {
  afterEach(() => jest.resetModules());

  test('returns null catalog and logs warn when event-catalog require throws', async () => {
    jest.resetModules();
    jest.doMock('@connorhoehn/event-catalog', () => {
      throw new Error('Cannot find module');
    });
    const { start: startFn } = require('../src/observability/event-catalog-setup');

    const logger = makeLogger();
    const { catalog, shutdown } = await startFn({ redisUrl: 'redis://x', logger });
    expect(catalog).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('not available'),
      expect.objectContaining({ error: 'Cannot find module' }),
    );
    await shutdown();
  });
});

// ── EventCatalog fallback path (line 100) ────────────────────────────────

describe('event-catalog-setup — EventCatalog from module (line 100)', () => {
  afterEach(() => jest.resetModules());

  test('uses module EventCatalog when _catalogFactory is not provided', async () => {
    const calls = { connect: 0, disconnect: 0, declare: 0 };

    jest.resetModules();
    jest.doMock('@connorhoehn/event-catalog', () => ({
      EventCatalog: class FakeEventCatalog {
        connect() { calls.connect++; return Promise.resolve(); }
        disconnect() { calls.disconnect++; return Promise.resolve(); }
        declare() { calls.declare++; return Promise.resolve(); }
      },
      computeSchemaFingerprint: (s) => JSON.stringify(s),
    }));
    const { start: startFn } = require('../src/observability/event-catalog-setup');

    const { shutdown } = await startFn({
      redisUrl: 'redis://x',
      logger: makeLogger(),
      // no _catalogFactory — should fall back to module's EventCatalog
    });

    expect(calls.connect).toBe(1);
    expect(calls.declare).toBeGreaterThan(0);
    await shutdown();
    expect(calls.disconnect).toBe(1);
  });
});
