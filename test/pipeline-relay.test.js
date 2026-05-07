// test/pipeline-relay.test.js
/**
 * Coverage for the Redis → pipelineEventSource relay. We mock the redis
 * client (no real socket) by injecting a stub via the `_redisFactory`
 * test seam. The stub captures the `pSubscribe` listener so the test
 * can simulate pmessage frames and assert on emitter behavior.
 */

'use strict';

const EventEmitter = require('events');
const { start, resolveRedisUrl, PATTERN } = require('../src/pipeline-relay');

/**
 * Build a minimal stub of the node-redis client API surface that
 * pipeline-relay touches: connect / pSubscribe / pUnsubscribe / quit / on.
 * Exposes `deliver(channel, message)` so tests can drive the listener.
 */
function makeStubClient() {
  let listener = null;
  let subscribedPattern = null;
  const calls = { connect: 0, pSubscribe: 0, pUnsubscribe: 0, quit: 0 };
  const errorHandlers = [];

  return {
    calls,
    get subscribedPattern() {
      return subscribedPattern;
    },
    deliver(channel, message) {
      if (!listener) throw new Error('stub: pSubscribe was never called');
      listener(message, channel);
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
    async pSubscribe(pattern, handler) {
      calls.pSubscribe += 1;
      subscribedPattern = pattern;
      listener = handler;
    },
    async pUnsubscribe(pattern) {
      calls.pUnsubscribe += 1;
      if (pattern && pattern !== subscribedPattern) {
        throw new Error(`stub: pUnsubscribe pattern mismatch ${pattern} != ${subscribedPattern}`);
      }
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

describe('pipeline-relay', () => {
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

  test('connects, psubscribes to pipeline.events.*, logs subscription line', async () => {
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
    expect(stub.calls.pSubscribe).toBe(1);
    expect(stub.subscribedPattern).toBe(PATTERN);
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining(`subscribed to ${PATTERN}`),
    );

    await handle.stop();
  });

  test('forwards a parsed BusEvent on the eventSource as "event"', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt));

    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger: makeLogger(),
      _redisFactory: () => stub,
    });

    const busEvent = {
      id: 'abc',
      type: 'pipeline:run:started',
      payload: { runId: 'r1', pipelineId: 'p1' },
      timestamp: Date.now(),
      sourceNodeId: 'node-A',
      version: 17,
    };
    stub.deliver('pipeline.events.node-A', JSON.stringify(busEvent));

    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(busEvent);

    await handle.stop();
  });

  test('forwards multiple BusEvents in order', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt.type));

    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger: makeLogger(),
      _redisFactory: () => stub,
    });

    const types = ['pipeline:run:started', 'pipeline:step:started', 'pipeline:llm:token', 'pipeline:run:completed'];
    for (const type of types) {
      stub.deliver('pipeline.events.node-A', JSON.stringify({
        type, payload: { runId: 'r1' }, timestamp: 1, version: 1,
      }));
    }
    expect(received).toEqual(types);

    await handle.stop();
  });

  test('malformed JSON pmessage is logged at warn but does not crash', async () => {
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

    expect(() => stub.deliver('pipeline.events.node-A', '{ not: valid json')).not.toThrow();
    expect(received).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('failed to parse'),
      expect.objectContaining({ channel: 'pipeline.events.node-A' }),
    );

    // Subsequent valid frames still flow through.
    stub.deliver('pipeline.events.node-A', JSON.stringify({
      type: 'pipeline:run:started', payload: {}, timestamp: 1, version: 1,
    }));
    expect(received).toHaveLength(1);

    await handle.stop();
  });

  test('drops payload that parses but lacks .type, logs at warn, no crash', async () => {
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

    stub.deliver('pipeline.events.node-A', JSON.stringify({ payload: {} }));
    expect(received).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('no .type'),
      expect.objectContaining({ channel: 'pipeline.events.node-A' }),
    );

    await handle.stop();
  });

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

    expect(() => stub.deliver('pipeline.events.node-A', JSON.stringify({
      type: 'pipeline:run:started', payload: {}, timestamp: 1, version: 1,
    }))).not.toThrow();

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('listener threw'),
      expect.objectContaining({ type: 'pipeline:run:started' }),
    );

    await handle.stop();
  });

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

  test('stop() pUnsubscribes + quits and is idempotent', async () => {
    const eventSource = new EventEmitter();
    const stub = makeStubClient();
    const handle = await start({
      eventSource,
      logger: makeLogger(),
      _redisFactory: () => stub,
    });

    await handle.stop();
    expect(stub.calls.pUnsubscribe).toBe(1);
    expect(stub.calls.quit).toBe(1);

    // Second stop is a no-op — does not double-call the client.
    await handle.stop();
    expect(stub.calls.pUnsubscribe).toBe(1);
    expect(stub.calls.quit).toBe(1);
  });
});
