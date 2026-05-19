// test/service-edge-branches.test.js
//
// Pins uncovered branches in service and utility files:
//
// @connorhoehn/realtime-modules/ingest (Wave 2 swap — was services/ingest-service.ts)
//   handleUnsubscribe: channels is falsy (client not in map)
//   _broadcastToLocalSubscribers: channels.has(channel) false branch
//   sendToClient: this.messageRouter is falsy
//
// utils/logger.ts
//   52  — cond-expr: message is not a string → JSON.stringify(message)
//   93  — if (this.shouldLog('error')) false → level set too high
//   99  — if (this.shouldLog('warn')) false → level 'error' suppresses warn
//
// Note: DocumentEventsService edge-branch coverage moved to
// realtime-modules' own test suite when the WS subscribe/unsubscribe
// surface was lifted out of gateway (Wave 2 gateway-side swap).

'use strict';

// ── IngestService ─────────────────────────────────────────────────────────────

describe('IngestService — edge branches', () => {
  const { IngestService } = require('@connorhoehn/realtime-modules/ingest');

  function makeRouter() {
    return {
      subscribeToChannel: jest.fn().mockResolvedValue(undefined),
      unsubscribeFromChannel: jest.fn().mockResolvedValue(undefined),
      sendToClient: jest.fn(),
      sendToChannel: jest.fn().mockResolvedValue(undefined),
    };
  }
  function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  }

  test('handleUnsubscribe: client not in map → channels is falsy, no crash', async () => {
    const svc = new IngestService({ messageRouter: makeRouter(), logger: makeLogger() });
    await expect(
      svc.handleUnsubscribe('ghost', { channel: 'ingest:progress' }),
    ).resolves.toBeUndefined();
  });

  test('_broadcastToLocalSubscribers: client subscribed to different channel → channels.has false', () => {
    const svc = new IngestService({ messageRouter: null, logger: makeLogger() });
    // Manually add a client subscribed to 'ingest:progress'
    svc.clientChannels.set('c1', new Set(['ingest:progress']));
    // Broadcast to 'ingest:source:other' — c1 is NOT subscribed to it
    expect(() => svc._broadcastToLocalSubscribers('ingest:source:other', { type: 'x' })).not.toThrow();
    // sendToClient should NOT have been called (no messageRouter, and has false so skipped)
  });

  test('sendToClient: no-op when messageRouter is null', () => {
    const svc = new IngestService({ messageRouter: null, logger: makeLogger() });
    expect(() => svc.sendToClient('c1', { type: 'ping' })).not.toThrow();
  });
});

// ── Logger ────────────────────────────────────────────────────────────────────

describe('Logger — edge branches', () => {
  const Logger = require('../src/utils/logger');
  const consoleSpy = {};

  beforeEach(() => {
    consoleSpy.error = jest.spyOn(console, 'error').mockImplementation(() => {});
    consoleSpy.warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    consoleSpy.error.mockRestore();
    consoleSpy.warn.mockRestore();
  });

  test('formatMessage: non-string message hits JSON.stringify branch (line 52 false)', () => {
    const logger = new Logger('test');
    const out = logger.formatMessage('info', { foo: 'bar' });
    const parsed = JSON.parse(out);
    expect(parsed.message).toBe('{"foo":"bar"}');
  });

  test('error() is suppressed when level makes shouldLog false (line 93 false)', () => {
    const logger = new Logger('test');
    logger.level = 'nonexistent'; // levels['nonexistent'] = undefined → 0 <= undefined = false
    logger.error('should be suppressed');
    expect(consoleSpy.error).not.toHaveBeenCalled();
  });

  test('warn() is suppressed when level is error (line 99 false)', () => {
    const logger = new Logger('test');
    logger.level = 'error'; // levels['warn']=1, levels['error']=0 → 1 <= 0 = false
    logger.warn('should be suppressed');
    expect(consoleSpy.warn).not.toHaveBeenCalled();
  });
});
