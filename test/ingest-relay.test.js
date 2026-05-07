// test/ingest-relay.test.js
/**
 * Coverage for the Redis → ingestEventSource relay. We mock the redis
 * client (no real socket) by injecting a stub via the `_redisFactory`
 * test seam. The stub captures the `subscribe` listener so the test
 * can simulate message frames and assert on emitter behavior.
 *
 * Follows the same structure as pipeline-relay.test.js.
 */

'use strict';

const EventEmitter = require('events');
const { start, resolveRedisUrl, CHANNEL } = require('../src/ingest-relay');

/**
 * Build a minimal stub of the node-redis client API surface that
 * ingest-relay touches: connect / subscribe / unsubscribe / quit / on.
 * Exposes `deliver(message, channel)` so tests can drive the listener.
 */
function makeStubClient() {
  let listener = null;
  let subscribedChannel = null;
  const calls = { connect: 0, subscribe: 0, unsubscribe: 0, quit: 0 };
  const errorHandlers = [];

  return {
    calls,
    get subscribedChannel() {
      return subscribedChannel;
    },
    deliver(message, channel) {
      if (!listener) throw new Error('stub: subscribe was never called');
      listener(message, channel || subscribedChannel);
    },
    triggerError(err) {
      for (const h of errorHandlers) h(err);
    },
    on(event, handler) {
      if (event === 'error') errorHandlers.push(handler);
    },
    async connect() {
      calls.connect += 1;
    },
    async subscribe(channel, handler) {
      calls.subscribe += 1;
      subscribedChannel = channel;
      listener = handler;
    },
    async unsubscribe(channel) {
      calls.unsubscribe += 1;
      listener = null;
    },
    async quit() {
      calls.quit += 1;
    },
  };
}

/** Capture-only logger so we can assert on warn/info lines. */
function makeLogger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

describe('ingest-relay', () => {
  test('resolveRedisUrl honors override > REDIS_URL > REDIS_ENDPOINT/PORT', () => {
    expect(resolveRedisUrl('redis://override:1')).toBe('redis://override:1');

    const prevUrl = process.env.REDIS_URL;
    const prevHost = process.env.REDIS_ENDPOINT;
    const prevPort = process.env.REDIS_PORT;
    delete process.env.REDIS_URL;
    process.env.REDIS_ENDPOINT = 'h';
    process.env.REDIS_PORT = '6400';
    try {
      expect(resolveRedisUrl()).toBe('redis://h:6400');
      process.env.REDIS_URL = 'redis://from-env:9';
      expect(resolveRedisUrl()).toBe('redis://from-env:9');
    } finally {
      if (prevUrl == null) delete process.env.REDIS_URL; else process.env.REDIS_URL = prevUrl;
      if (prevHost == null) delete process.env.REDIS_ENDPOINT; else process.env.REDIS_ENDPOINT = prevHost;
      if (prevPort == null) delete process.env.REDIS_PORT; else process.env.REDIS_PORT = prevPort;
    }
  });

  test('start() requires an eventSource with .emit', async () => {
    await expect(start({})).rejects.toThrow(/eventSource/);
    await expect(start({ eventSource: {} })).rejects.toThrow(/eventSource/);
  });

  test('connects, subscribes to ingest:events, logs subscription line', async () => {
    const eventSource = new EventEmitter();
    const logger = makeLogger();
    const stub = makeStubClient();

    const handle = await start({
      eventSource,
      redisUrl: 'redis://stub:6379',
      logger,
      _redisFactory: () => stub,
    });

    expect(stub.calls.connect).toBe(1);
    expect(stub.calls.subscribe).toBe(1);
    expect(stub.subscribedChannel).toBe(CHANNEL);
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining(`subscribed to ${CHANNEL}`),
    );

    await handle.stop();
  });

  // ─── Legacy format pass-through ───────────────────────────────────────────

  test('legacy format: raw event with .type is passed through unchanged', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt));

    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger: makeLogger(),
      _redisFactory: () => stub,
    });

    const legacyEvent = {
      type: 'chunk',
      sourceId: 'source-123',
      data: { content: 'hello world' },
    };
    stub.deliver(JSON.stringify(legacyEvent));

    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(legacyEvent);

    await handle.stop();
  });

  test('legacy format: preserves sourceId for downstream fan-out', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt));

    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger: makeLogger(),
      _redisFactory: () => stub,
    });

    const event = { type: 'sync.started', sourceId: 'src-abc' };
    stub.deliver(JSON.stringify(event));

    expect(received).toHaveLength(1);
    expect(received[0].sourceId).toBe('src-abc');

    await handle.stop();
  });

  // ─── EventEnvelope unwrapping ─────────────────────────────────────────────

  test('EventEnvelope format: payload is unwrapped and emitted as the event', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt));

    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger: makeLogger(),
      _redisFactory: () => stub,
    });

    const envelope = {
      eventName: 'ingest:progress',
      payload: { type: 'chunk', sourceId: 'source-456', data: { content: 'hi' } },
      metadata: { id: 'evt-1', producer: 'platform-api', timestamp: Date.now() },
    };
    stub.deliver(JSON.stringify(envelope));

    expect(received).toHaveLength(1);
    // Should receive the unwrapped payload, not the envelope
    expect(received[0]).toEqual(envelope.payload);
    expect(received[0].type).toBe('chunk');
    expect(received[0].sourceId).toBe('source-456');

    await handle.stop();
  });

  test('EventEnvelope: metadata is stripped — only payload emitted', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt));

    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger: makeLogger(),
      _redisFactory: () => stub,
    });

    const envelope = {
      eventName: 'ingest:progress',
      payload: { type: 'sync.completed', sourceId: 'src-789' },
      metadata: { id: 'evt-2', producer: 'platform-api', timestamp: 1700000000000 },
    };
    stub.deliver(JSON.stringify(envelope));

    expect(received).toHaveLength(1);
    expect(received[0]).not.toHaveProperty('eventName');
    expect(received[0]).not.toHaveProperty('metadata');
    expect(received[0].type).toBe('sync.completed');

    await handle.stop();
  });

  test('EventEnvelope: envelope with non-object payload is treated as legacy (drops if no .type)', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt));

    const logger = makeLogger();
    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger,
      _redisFactory: () => stub,
    });

    // payload is a string, not an object — won't match envelope detection
    const msg = { eventName: 'ingest:progress', payload: 'not-an-object', type: 'chunk' };
    stub.deliver(JSON.stringify(msg));

    // Since payload is a string, the envelope detection (parsed.payload && typeof parsed.payload === 'object')
    // won't fire. The message itself has .type='chunk', so it passes through as legacy.
    expect(received).toHaveLength(1);
    expect(received[0].type).toBe('chunk');

    await handle.stop();
  });

  // ─── Malformed messages ───────────────────────────────────────────────────

  test('malformed JSON message is logged at warn but does not crash', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt));

    const logger = makeLogger();
    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger,
      _redisFactory: () => stub,
    });

    expect(() => stub.deliver('{ not valid json')).not.toThrow();
    expect(received).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('failed to parse'),
      expect.objectContaining({ channel: CHANNEL }),
    );

    // Subsequent valid messages still flow through
    stub.deliver(JSON.stringify({ type: 'chunk', sourceId: 'x' }));
    expect(received).toHaveLength(1);

    await handle.stop();
  });

  test('message that parses but lacks .type is dropped with a warning', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt));

    const logger = makeLogger();
    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger,
      _redisFactory: () => stub,
    });

    stub.deliver(JSON.stringify({ sourceId: 'src-1', data: {} }));
    expect(received).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('no .type'),
      expect.objectContaining({ channel: CHANNEL }),
    );

    await handle.stop();
  });

  test('null and empty-object messages are handled gracefully', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt));

    const logger = makeLogger();
    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger,
      _redisFactory: () => stub,
    });

    stub.deliver(JSON.stringify(null));
    stub.deliver(JSON.stringify({}));
    expect(received).toHaveLength(0);
    // Both should trigger the "no .type" warning
    expect(logger.warn).toHaveBeenCalledTimes(2);

    await handle.stop();
  });

  // ─── Listener error isolation ─────────────────────────────────────────────

  test('listener throwing on emit is contained — relay survives', async () => {
    const eventSource = new EventEmitter();
    eventSource.on('event', () => { throw new Error('boom'); });

    const logger = makeLogger();
    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger,
      _redisFactory: () => stub,
    });

    expect(() => stub.deliver(JSON.stringify({
      type: 'chunk', sourceId: 's1', data: {},
    }))).not.toThrow();

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('listener threw'),
      expect.objectContaining({ type: 'chunk' }),
    );

    await handle.stop();
  });

  test('a throwing listener does not prevent subsequent events', async () => {
    const eventSource = new EventEmitter();
    let callCount = 0;
    eventSource.on('event', () => {
      callCount += 1;
      if (callCount === 1) throw new Error('first call explodes');
    });

    const logger = makeLogger();
    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger,
      _redisFactory: () => stub,
    });

    stub.deliver(JSON.stringify({ type: 'chunk', sourceId: 's1' }));
    stub.deliver(JSON.stringify({ type: 'sync.completed', sourceId: 's2' }));

    // Both events were processed (listener was called twice)
    expect(callCount).toBe(2);

    await handle.stop();
  });

  // ─── Redis client errors ──────────────────────────────────────────────────

  test('redis client error is logged at warn — relay does not throw', async () => {
    const eventSource = new EventEmitter();
    const logger = makeLogger();
    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger,
      _redisFactory: () => stub,
    });

    expect(() => stub.triggerError(new Error('connection lost'))).not.toThrow();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('redis client error'),
      expect.objectContaining({ error: 'connection lost' }),
    );

    await handle.stop();
  });

  // ─── Source-based fan-out preservation ────────────────────────────────────

  test('events with sourceId preserve it for downstream per-source fan-out', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt));

    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger: makeLogger(),
      _redisFactory: () => stub,
    });

    const events = [
      { type: 'chunk', sourceId: 'source-A', data: { idx: 1 } },
      { type: 'sync.started', sourceId: 'source-B' },
      { type: 'chunk', sourceId: 'source-A', data: { idx: 2 } },
    ];

    for (const evt of events) {
      stub.deliver(JSON.stringify(evt));
    }

    expect(received).toHaveLength(3);
    expect(received[0].sourceId).toBe('source-A');
    expect(received[1].sourceId).toBe('source-B');
    expect(received[2].sourceId).toBe('source-A');

    await handle.stop();
  });

  test('EventEnvelope sourceId in payload is preserved after unwrapping', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt));

    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger: makeLogger(),
      _redisFactory: () => stub,
    });

    const envelope = {
      eventName: 'ingest:progress',
      payload: { type: 'chunk', sourceId: 'envelope-source-1', data: { x: 1 } },
      metadata: { id: 'e1', producer: 'p', timestamp: 1 },
    };
    stub.deliver(JSON.stringify(envelope));

    expect(received).toHaveLength(1);
    expect(received[0].sourceId).toBe('envelope-source-1');

    await handle.stop();
  });

  // ─── stop() lifecycle ─────────────────────────────────────────────────────

  test('stop() unsubscribes + quits and is idempotent', async () => {
    const eventSource = new EventEmitter();
    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger: makeLogger(),
      _redisFactory: () => stub,
    });

    await handle.stop();
    expect(stub.calls.unsubscribe).toBe(1);
    expect(stub.calls.quit).toBe(1);

    // Second stop is a no-op — does not double-call the client.
    await handle.stop();
    expect(stub.calls.unsubscribe).toBe(1);
    expect(stub.calls.quit).toBe(1);
  });
});
