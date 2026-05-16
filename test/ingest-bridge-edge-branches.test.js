// test/ingest-bridge-edge-branches.test.js
//
// Pins uncovered branches in src/ingest-bridge/ingest-bridge.ts:
//   31    — constructor default param (no-arg → guard fires)
//   41    — logger || console fallback
//   70-71 — stop() removeListener fallback (no .off on eventSource)
//   74    — stop() catch block (off/removeListener throws)
//   109   — _emit: maybePromise.catch branch (async-reject path)
//   113   — _emit: emitEvent rejected → error logged
//   120   — _emit: emitEvent threw synchronously → error logged

'use strict';

const { EventEmitter } = require('events');
const { IngestBridge } = require('../src/ingest-bridge/ingest-bridge');

function makeService() {
  return { emitEvent: jest.fn().mockResolvedValue(undefined) };
}

function makeLogger() {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
}

// ── constructor default param (line 31) ──────────────────────────────────────

describe('IngestBridge — constructor default param (line 31)', () => {
  test('new IngestBridge() with no args hits default param and throws', () => {
    expect(() => new IngestBridge()).toThrow(/eventSource is required/);
  });
});

// ── logger fallback to console (line 41) ─────────────────────────────────────

describe('IngestBridge — logger fallback to console (line 41)', () => {
  test('no logger uses console.info on start()', () => {
    const consoleSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const bridge = new IngestBridge({
        eventSource: new EventEmitter(),
        ingestService: makeService(),
        // no logger — falls back to console
      });
      bridge.start();
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('[ingest-bridge] started'));
      bridge.stop();
    } finally {
      consoleSpy.mockRestore();
    }
  });
});

// ── stop() removeListener fallback (lines 70-71) ─────────────────────────────

describe('IngestBridge — stop() removeListener fallback (lines 70-71)', () => {
  test('uses removeListener when eventSource has no .off', () => {
    // Build an eventSource that has removeListener but not .off
    const ee = new EventEmitter();
    const removeSpy = jest.spyOn(ee, 'removeListener');
    ee.off = undefined; // shadow prototype .off so typeof check fails, else-if fires

    const bridge = new IngestBridge({
      eventSource: ee,
      ingestService: makeService(),
      logger: makeLogger(),
    });
    bridge.start();
    bridge.stop();
    expect(removeSpy).toHaveBeenCalledWith('event', bridge._boundHandler);
  });
});

// ── stop() catch block (line 74) ─────────────────────────────────────────────

describe('IngestBridge — stop() catch block (line 74)', () => {
  test('off() throwing is caught and logged at warn', () => {
    const logger = makeLogger();
    const ee = new EventEmitter();
    ee.off = () => { throw new Error('off exploded'); };

    const bridge = new IngestBridge({ eventSource: ee, ingestService: makeService(), logger });
    bridge.start();
    expect(() => bridge.stop()).not.toThrow();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('[ingest-bridge] error during stop()'),
      'off exploded',
    );
  });
});

// ── _emit async-reject (lines 109, 113) ──────────────────────────────────────

describe('IngestBridge — _emit async rejection (lines 109, 113)', () => {
  test('emitEvent returning rejected promise is caught and error-logged', async () => {
    const logger = makeLogger();
    const service = {
      emitEvent: jest.fn().mockReturnValue(Promise.reject(new Error('emit rejected'))),
    };
    const ee = new EventEmitter();
    const bridge = new IngestBridge({ eventSource: ee, ingestService: service, logger });
    bridge.start();

    ee.emit('event', { type: 'sync.started' });

    // Give the microtask queue a tick to settle the rejected promise
    await new Promise((r) => setImmediate(r));

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('emitEvent rejected for channel=ingest:progress:'),
      'emit rejected',
    );
    bridge.stop();
  });
});

// ── _emit sync throw (line 120) ──────────────────────────────────────────────

describe('IngestBridge — _emit sync throw (line 120)', () => {
  test('emitEvent throwing synchronously is caught and error-logged', () => {
    const logger = makeLogger();
    const service = {
      emitEvent: jest.fn().mockImplementation(() => { throw new Error('emit threw'); }),
    };
    const ee = new EventEmitter();
    const bridge = new IngestBridge({ eventSource: ee, ingestService: service, logger });
    bridge.start();

    expect(() => ee.emit('event', { type: 'sync.started' })).not.toThrow();
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('emitEvent threw for channel=ingest:progress:'),
      'emit threw',
    );
    bridge.stop();
  });
});
