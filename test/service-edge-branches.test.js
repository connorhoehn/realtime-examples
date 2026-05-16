// test/service-edge-branches.test.js
//
// Pins uncovered branches in service and utility files:
//
// realtime-fanout/document-events-service.ts
//   91  — handleUnsubscribe: tracked is falsy (client not in map)
//   95  — handleUnsubscribe: tracked still has other channels after delete (size > 0)
//   126 — sendToClient: this.messageRouter is falsy
//
// services/ingest-service.ts
//   94  — handleUnsubscribe: channels is falsy (client not in map)
//   145 — _broadcastToLocalSubscribers: channels.has(channel) false branch
//   181 — sendToClient: this.messageRouter is falsy
//
// utils/logger.ts
//   52  — cond-expr: message is not a string → JSON.stringify(message)
//   93  — if (this.shouldLog('error')) false → level set too high
//   99  — if (this.shouldLog('warn')) false → level 'error' suppresses warn

'use strict';

// ── DocumentEventsService ─────────────────────────────────────────────────────

describe('DocumentEventsService — edge branches', () => {
  const DocumentEventsService = require('../src/realtime-fanout/document-events-service');

  function makeRouter() {
    return {
      subscribeToChannel: jest.fn().mockResolvedValue(undefined),
      unsubscribeFromChannel: jest.fn().mockResolvedValue(undefined),
      sendToClient: jest.fn(),
    };
  }
  function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  }

  test('handleUnsubscribe: client not in map → tracked is falsy, no crash (line 91 false)', async () => {
    const svc = new DocumentEventsService(makeRouter(), makeLogger());
    // 'ghost-client' was never subscribed
    await expect(
      svc.handleUnsubscribe('ghost-client', { documentId: 'doc-1' }),
    ).resolves.toBeUndefined();
  });

  test('handleUnsubscribe: client still has other channels after remove → size > 0 (line 95 false)', async () => {
    const router = makeRouter();
    const svc = new DocumentEventsService(router, makeLogger());
    // Subscribe to two different documents
    await svc.handleSubscribe('c1', { documentId: 'doc-1' });
    await svc.handleSubscribe('c1', { documentId: 'doc-2' });
    // After subscribing to two docs, clientChannels has 4 channels (2 per doc)
    expect(svc.clientChannels.get('c1').size).toBeGreaterThan(2);

    // Unsubscribe from doc-1 — client still has doc-2 channels
    await svc.handleUnsubscribe('c1', { documentId: 'doc-1' });
    expect(svc.clientChannels.has('c1')).toBe(true);
  });

  test('sendToClient: no-op when messageRouter is null (line 126 false)', () => {
    const svc = new DocumentEventsService(null, makeLogger());
    expect(() => svc.sendToClient('c1', { type: 'ping' })).not.toThrow();
  });
});

// ── IngestService ─────────────────────────────────────────────────────────────

describe('IngestService — edge branches', () => {
  const IngestService = require('../src/services/ingest-service');

  function makeRouter() {
    return {
      subscribeToChannel: jest.fn().mockResolvedValue(undefined),
      unsubscribeFromChannel: jest.fn().mockResolvedValue(undefined),
      sendToClient: jest.fn(),
    };
  }
  function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  }

  test('handleUnsubscribe: client not in map → channels is falsy, no crash (line 94 false)', async () => {
    const svc = new IngestService(makeRouter(), makeLogger());
    await expect(
      svc.handleUnsubscribe('ghost', { channel: 'ingest:progress' }),
    ).resolves.toBeUndefined();
  });

  test('_broadcastToLocalSubscribers: client subscribed to different channel → channels.has false (line 145 false)', () => {
    const svc = new IngestService(null, makeLogger());
    // Manually add a client subscribed to 'ingest:progress'
    svc.clientChannels.set('c1', new Set(['ingest:progress']));
    // Broadcast to 'ingest:source:other' — c1 is NOT subscribed to it
    expect(() => svc._broadcastToLocalSubscribers('ingest:source:other', { type: 'x' })).not.toThrow();
    // sendToClient should NOT have been called (no messageRouter, and has false so skipped)
  });

  test('sendToClient: no-op when messageRouter is null (line 181 false)', () => {
    const svc = new IngestService(null, makeLogger());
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
