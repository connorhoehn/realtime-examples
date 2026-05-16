// test/relay-edge-branches.test.js
//
// Pins uncovered branches in src/pipeline-relay.ts and src/ingest-relay.ts:
//
// pipeline-relay:
//   42     — start() called with no args (default-parameter path → guard fires)
//   47     — logger fallback to console
//   77-78  — isWrappedEnvelope unwrapping (topic+payload DC bus envelope)
//   105    — stop() pUnsubscribe error catch → warn
//   110-111— stop() disconnect fallback when client has no quit
//   114    — stop() client shutdown error catch → warn
//
// ingest-relay:
//   35     — start() called with no args (default-parameter path → guard fires)
//   40     — logger fallback to console
//   100    — stop() unsubscribe error catch → warn
//   105-106— stop() disconnect fallback when client has no quit
//   109    — stop() client shutdown error catch → warn

'use strict';

const EventEmitter = require('events');
const { start: startPipeline, PATTERN } = require('../src/pipeline-relay');
const { start: startIngest, CHANNEL } = require('../src/ingest-relay');

// ── shared stub builders ──────────────────────────────────────────────────────

function makeStubClientPipeline({ noQuit, pUnsubscribeThrows, quitThrows, disconnectThrows } = {}) {
  let listener = null;
  const errorHandlers = [];
  const calls = { connect: 0, pSubscribe: 0, pUnsubscribe: 0, quit: 0, disconnect: 0 };

  const stub = {
    calls,
    deliver(channel, message) {
      listener(message, channel);
    },
    triggerError(err) { for (const h of errorHandlers) h(err); },
    on(event, handler) { if (event === 'error') errorHandlers.push(handler); },
    async connect() { calls.connect += 1; },
    async pSubscribe(pattern, handler) { calls.pSubscribe += 1; listener = handler; },
    async pUnsubscribe() {
      calls.pUnsubscribe += 1;
      if (pUnsubscribeThrows) throw new Error('pUnsubscribe failed');
    },
  };

  if (noQuit) {
    stub.disconnect = async function () {
      calls.disconnect += 1;
      if (disconnectThrows) throw new Error('disconnect failed');
    };
  } else {
    stub.quit = async function () {
      calls.quit += 1;
      if (quitThrows) throw new Error('quit failed');
    };
  }
  return stub;
}

function makeStubClientIngest({ noQuit, unsubscribeThrows, quitThrows, disconnectThrows } = {}) {
  let listener = null;
  const errorHandlers = [];
  const calls = { connect: 0, subscribe: 0, unsubscribe: 0, quit: 0, disconnect: 0 };

  const stub = {
    calls,
    deliver(message, channel) { listener(message, channel || CHANNEL); },
    triggerError(err) { for (const h of errorHandlers) h(err); },
    on(event, handler) { if (event === 'error') errorHandlers.push(handler); },
    async connect() { calls.connect += 1; },
    async subscribe(channel, handler) { calls.subscribe += 1; listener = handler; },
    async unsubscribe() {
      calls.unsubscribe += 1;
      if (unsubscribeThrows) throw new Error('unsubscribe failed');
    },
  };

  if (noQuit) {
    stub.disconnect = async function () {
      calls.disconnect += 1;
      if (disconnectThrows) throw new Error('disconnect failed');
    };
  } else {
    stub.quit = async function () {
      calls.quit += 1;
      if (quitThrows) throw new Error('quit failed');
    };
  }
  return stub;
}

function makeLogger() {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
}

// ─────────────────────────────────────────────────────────────────────────────
// pipeline-relay edge branches
// ─────────────────────────────────────────────────────────────────────────────

describe('pipeline-relay — edge branches', () => {
  test('start() with no args hits default param and throws on missing eventSource (line 42)', async () => {
    await expect(startPipeline()).rejects.toThrow(/eventSource/);
  });

  test('logger falls back to console when not provided (line 47)', async () => {
    const eventSource = new EventEmitter();
    const stub = makeStubClientPipeline();
    const consoleSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const handle = await startPipeline({
        eventSource,
        _redisFactory: () => stub,
        // no logger — should fall back to console
      });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('subscribed'));
      await handle.stop();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  test('wrapped DC bus envelope (topic+payload) is unwrapped before emit (lines 77-78)', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (evt) => received.push(evt));

    const stub = makeStubClientPipeline();
    const handle = await startPipeline({
      eventSource,
      logger: makeLogger(),
      _redisFactory: () => stub,
    });

    // DC bus format: { topic: string, payload: BusEvent }
    const busEvent = { type: 'pipeline:run:started', runId: 'r1', version: 1, timestamp: 1 };
    const envelope = { topic: 'pipeline.events.node-A', payload: busEvent };
    stub.deliver('pipeline.events.node-A', JSON.stringify(envelope));

    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(busEvent);

    await handle.stop();
  });

  test('stop() pUnsubscribe error is caught and logged at warn (line 105)', async () => {
    const logger = makeLogger();
    const stub = makeStubClientPipeline({ pUnsubscribeThrows: true });
    const handle = await startPipeline({
      eventSource: new EventEmitter(),
      logger,
      _redisFactory: () => stub,
    });
    await expect(handle.stop()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('pUnsubscribe'),
      expect.objectContaining({ error: 'pUnsubscribe failed' }),
    );
  });

  test('stop() uses disconnect when client has no quit (lines 110-111)', async () => {
    const stub = makeStubClientPipeline({ noQuit: true });
    const handle = await startPipeline({
      eventSource: new EventEmitter(),
      logger: makeLogger(),
      _redisFactory: () => stub,
    });
    await handle.stop();
    expect(stub.calls.disconnect).toBe(1);
    expect(stub.calls.quit).toBe(0);
  });

  test('stop() client shutdown error is caught and logged at warn (line 114)', async () => {
    const logger = makeLogger();
    const stub = makeStubClientPipeline({ quitThrows: true });
    const handle = await startPipeline({
      eventSource: new EventEmitter(),
      logger,
      _redisFactory: () => stub,
    });
    await expect(handle.stop()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('client shutdown'),
      expect.objectContaining({ error: 'quit failed' }),
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ingest-relay edge branches
// ─────────────────────────────────────────────────────────────────────────────

describe('ingest-relay — edge branches', () => {
  test('start() with no args hits default param and throws on missing eventSource (line 35)', async () => {
    await expect(startIngest()).rejects.toThrow(/eventSource/);
  });

  test('logger falls back to console when not provided (line 40)', async () => {
    const eventSource = new EventEmitter();
    const stub = makeStubClientIngest();
    const consoleSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const handle = await startIngest({
        eventSource,
        _redisFactory: () => stub,
        // no logger
      });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('subscribed'));
      await handle.stop();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  test('stop() unsubscribe error is caught and logged at warn (line 100)', async () => {
    const logger = makeLogger();
    const stub = makeStubClientIngest({ unsubscribeThrows: true });
    const handle = await startIngest({
      eventSource: new EventEmitter(),
      logger,
      _redisFactory: () => stub,
    });
    await expect(handle.stop()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('unsubscribe'),
      expect.objectContaining({ error: 'unsubscribe failed' }),
    );
  });

  test('stop() uses disconnect when client has no quit (lines 105-106)', async () => {
    const stub = makeStubClientIngest({ noQuit: true });
    const handle = await startIngest({
      eventSource: new EventEmitter(),
      logger: makeLogger(),
      _redisFactory: () => stub,
    });
    await handle.stop();
    expect(stub.calls.disconnect).toBe(1);
    expect(stub.calls.quit).toBe(0);
  });

  test('stop() client shutdown error is caught and logged at warn (line 109)', async () => {
    const logger = makeLogger();
    const stub = makeStubClientIngest({ quitThrows: true });
    const handle = await startIngest({
      eventSource: new EventEmitter(),
      logger,
      _redisFactory: () => stub,
    });
    await expect(handle.stop()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('client shutdown'),
      expect.objectContaining({ error: 'quit failed' }),
    );
  });
});
