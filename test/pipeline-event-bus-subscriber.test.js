// test/pipeline-event-bus-subscriber.test.js
/**
 * Coverage for the M4.4 message-queue → pipelineEventSource consumer.
 *
 * Strategy: inject a fake `_fetch` that the subscriber uses instead of the
 * global fetch. The fake routes by URL/method and lets each test seed a
 * scripted sequence of receiveMessages responses. No real HTTP, no real
 * timers (we feed a sync `_setTimeout` shim so backoffs resolve immediately).
 *
 * M4.4 v1 (shipped) — lifecycle: pipeline.run.{started,completed,failed}
 * M4.4 v2 (wave4)   — adds approval: pipeline.approval.{requested,recorded}
 *
 * Note: the consumer is intentionally shape-agnostic — it forwards whatever
 * BusEvent JSON it pulls from the queue. The producer-side whitelist is
 * what gates which event types reach this consumer. The v2 end-to-end tests
 * (bottom of this file) wire the subscriber to a real PipelineBridge and
 * assert approval events project to the `pipeline:approvals` WS channel.
 */

'use strict';

const EventEmitter = require('events');
const {
  startEventBusSubscriber,
  QUEUE_NAME,
} = require('../src/pipeline-bridge/event-bus-subscriber');

/**
 * Synchronous setTimeout shim so cancelable-sleep backoffs resolve on the
 * microtask queue instead of waiting on real wall-clock. The subscriber's
 * sleep helper only uses the timer id for unref(); returning a noop is fine.
 */
function makeSyncSetTimeout() {
  return (cb) => {
    Promise.resolve().then(() => {
      try { cb(); } catch (_e) { /* swallow — matches setTimeout semantics */ }
    });
    return { unref() {} };
  };
}

function makeLogger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
}

/**
 * Build a programmable fake fetch.
 *
 * @param {object} opts
 * @param {Array<{messages: Array}|Error>} opts.receiveScript
 *   Per-call responses to GET /messages. Each entry is either a parsed body
 *   object or an Error to throw before responding. After the script is
 *   exhausted, subsequent receive calls return an empty `{ messages: [] }`
 *   (idle long-poll) so the loop continues without crashing.
 * @param {boolean} [opts.queueExists=true]
 *   Whether the queue-existence probe (GET /attributes) returns 200.
 * @param {Array<boolean>} [opts.queueExistsScript]
 *   Optional sequenced override: first N attempts return false, then true.
 * @param {number} [opts.deleteFailUntilCall]
 *   If set, the first N-1 DELETEs fail (500). The Nth and later succeed.
 */
function makeFakeFetch({
  receiveScript = [],
  queueExists = true,
  queueExistsScript = null,
  deleteFailUntilCall = 0,
} = {}) {
  const calls = {
    attributes: 0,
    receive: 0,
    deletes: [], // list of receipt handles in delete order
  };
  let receiveIdx = 0;
  let attrIdx = 0;
  let deleteIdx = 0;

  async function fakeFetch(url, opts = {}) {
    const method = (opts.method || 'GET').toUpperCase();

    if (url.includes('/attributes')) {
      calls.attributes += 1;
      let ok = queueExists;
      if (queueExistsScript) {
        ok = !!queueExistsScript[attrIdx];
        attrIdx += 1;
      }
      if (ok) {
        return {
          ok: true,
          status: 200,
          async json() { return { attributes: {} }; },
        };
      }
      return {
        ok: false,
        status: 404,
        async json() { return { error: 'queue not found' }; },
      };
    }

    if (url.includes('/messages/') && method === 'DELETE') {
      deleteIdx += 1;
      const handle = decodeURIComponent(url.split('/messages/')[1]);
      const shouldFail = deleteIdx < deleteFailUntilCall;
      calls.deletes.push(handle);
      if (shouldFail) {
        return { ok: false, status: 500, async json() { return {}; } };
      }
      return { ok: true, status: 200, async json() { return { success: true }; } };
    }

    if (url.includes('/messages') && method === 'GET') {
      calls.receive += 1;
      let entry;
      if (receiveIdx < receiveScript.length) {
        entry = receiveScript[receiveIdx];
        receiveIdx += 1;
      } else {
        // After the script is exhausted, yield to the macrotask queue before
        // resolving the empty long-poll so the test's drain helper (which
        // also yields via setImmediate) gets a chance to call stop().
        // Without this, the await-chain stays on the microtask queue and
        // the consumer loop tight-spins forever.
        await new Promise((r) => setImmediate(r));
        entry = { messages: [] };
      }
      if (entry instanceof Error) throw entry;
      return {
        ok: true,
        status: 200,
        async json() { return entry; },
      };
    }

    throw new Error(`fakeFetch: unhandled request ${method} ${url}`);
  }

  return { fakeFetch, calls };
}

/**
 * Run start → drain one receive cycle → stop, returning the captured emits +
 * delete handles. The polling loop runs on the microtask queue (no real
 * timers) so we drive it by yielding to setImmediate a few times.
 */
async function drainOnce(subscriber) {
  // Yield several times to let the run() driver advance: probe → poll →
  // emit → delete → loop-back to next poll (which gets the empty script
  // tail-default so it idles).
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setImmediate(r));
  }
  await subscriber.stop();
}

describe('startEventBusSubscriber', () => {
  test('throws when eventSource is missing or has no .emit', () => {
    expect(() => startEventBusSubscriber({ queueServiceUrl: 'http://q' }))
      .toThrow(/eventSource/);
    expect(() => startEventBusSubscriber({ eventSource: {}, queueServiceUrl: 'http://q' }))
      .toThrow(/eventSource/);
  });

  test('throws when queueServiceUrl is missing', () => {
    const es = new EventEmitter();
    expect(() => startEventBusSubscriber({ eventSource: es })).toThrow(/queueServiceUrl/);
  });

  test('exports the expected queue name (M4.4 v1 contract)', () => {
    expect(QUEUE_NAME).toBe('pipeline-events');
  });

  test('emits received BusEvents on the eventSource as "event"', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (e) => received.push(e));

    const busEvent = {
      id: 'm1',
      type: 'pipeline.run.completed',
      payload: { runId: 'r1' },
      timestamp: 1234,
      sourceNodeId: 'node-A',
      version: 7,
    };

    const { fakeFetch, calls } = makeFakeFetch({
      receiveScript: [
        { messages: [{ message_id: 'srv-1', body: JSON.stringify(busEvent), receipt_handle: 'rh-1' }] },
      ],
    });

    const sub = startEventBusSubscriber({
      eventSource,
      queueServiceUrl: 'http://message-queue:3100',
      logger: makeLogger(),
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);

    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(busEvent);
    expect(calls.deletes).toContain('rh-1');
  });

  test('calls deleteMessage after each successful emit (ack semantics)', async () => {
    const eventSource = new EventEmitter();
    eventSource.on('event', () => {});

    const events = [
      { type: 'pipeline.run.started', payload: { runId: 'r1' }, timestamp: 1, version: 1 },
      { type: 'pipeline.run.completed', payload: { runId: 'r1' }, timestamp: 2, version: 2 },
    ];

    const { fakeFetch, calls } = makeFakeFetch({
      receiveScript: [
        { messages: [
          { message_id: 'srv-1', body: JSON.stringify(events[0]), receipt_handle: 'rh-1' },
          { message_id: 'srv-2', body: JSON.stringify(events[1]), receipt_handle: 'rh-2' },
        ] },
      ],
    });

    const sub = startEventBusSubscriber({
      eventSource,
      queueServiceUrl: 'http://q',
      logger: makeLogger(),
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);

    expect(calls.deletes).toEqual(['rh-1', 'rh-2']);
  });

  test('emits a whole batch before acking any of it (NFR loop 30)', async () => {
    const order = [];
    const eventSource = new EventEmitter();
    eventSource.on('event', (e) => order.push(`emit:${e.payload.runId}`));
    const { fakeFetch: inner } = makeFakeFetch({
      receiveScript: [
        { messages: ['a', 'b', 'c'].map((id) => ({
          message_id: `srv-${id}`,
          body: JSON.stringify({ type: 'pipeline.step.started', payload: { runId: id }, timestamp: 1, version: 1 }),
          receipt_handle: `rh-${id}`,
        })) },
      ],
    });
    const fakeFetch = async (url, opts = {}) => {
      if ((opts.method || '').toUpperCase() === 'DELETE') order.push(`delete:${decodeURIComponent(url.split('/messages/')[1])}`);
      return inner(url, opts);
    };

    const sub = startEventBusSubscriber({
      eventSource,
      queueServiceUrl: 'http://q',
      logger: makeLogger(),
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });
    await drainOnce(sub);

    expect(order).toEqual(['emit:a', 'emit:b', 'emit:c', 'delete:rh-a', 'delete:rh-b', 'delete:rh-c']);
  });

  test('JSON.parse failure on body is logged and loop continues without crash', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (e) => received.push(e));
    const logger = makeLogger();

    const good = { type: 'pipeline.run.completed', payload: { runId: 'r1' }, timestamp: 1, version: 1 };

    const { fakeFetch, calls } = makeFakeFetch({
      receiveScript: [
        { messages: [
          { message_id: 'bad', body: '{ not valid json', receipt_handle: 'rh-bad' },
          { message_id: 'ok', body: JSON.stringify(good), receipt_handle: 'rh-ok' },
        ] },
      ],
    });

    const sub = startEventBusSubscriber({
      eventSource,
      queueServiceUrl: 'http://q',
      logger,
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);

    // The bad message is logged at error and left on the queue (no delete).
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('failed to parse'),
      expect.objectContaining({ messageId: 'bad' }),
    );
    // Subsequent good message still emits + deletes.
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(good);
    expect(calls.deletes).toEqual(['rh-ok']);
  });

  test('message body lacking .type field is logged and deleted (no infinite redeliver)', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (e) => received.push(e));
    const logger = makeLogger();

    const { fakeFetch, calls } = makeFakeFetch({
      receiveScript: [
        { messages: [
          { message_id: 'no-type', body: JSON.stringify({ payload: {} }), receipt_handle: 'rh-no-type' },
        ] },
      ],
    });

    const sub = startEventBusSubscriber({
      eventSource,
      queueServiceUrl: 'http://q',
      logger,
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);

    expect(received).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('lacks .type'),
      expect.objectContaining({ messageId: 'no-type' }),
    );
    // Structurally bad body — we DO delete to avoid infinite redelivery.
    expect(calls.deletes).toEqual(['rh-no-type']);
  });

  test('startup queue probe retries with backoff until queue becomes reachable', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (e) => received.push(e));

    const busEvent = { type: 'pipeline.run.started', payload: { runId: 'r1' }, timestamp: 1, version: 1 };

    const { fakeFetch, calls } = makeFakeFetch({
      queueExistsScript: [false, false, true], // 404, 404, 200 → then poll
      receiveScript: [
        { messages: [{ message_id: 'm1', body: JSON.stringify(busEvent), receipt_handle: 'rh-1' }] },
      ],
    });

    const sub = startEventBusSubscriber({
      eventSource,
      queueServiceUrl: 'http://q',
      logger: makeLogger(),
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);

    expect(calls.attributes).toBeGreaterThanOrEqual(3);
    expect(received).toEqual([busEvent]);
    expect(calls.deletes).toContain('rh-1');
  });

  test('receiveMessage HTTP failure is logged and the loop backs off + retries', async () => {
    const eventSource = new EventEmitter();
    const received = [];
    eventSource.on('event', (e) => received.push(e));
    const logger = makeLogger();

    const busEvent = { type: 'pipeline.run.completed', payload: { runId: 'r1' }, timestamp: 1, version: 1 };

    const { fakeFetch } = makeFakeFetch({
      receiveScript: [
        new Error('ECONNRESET'),
        { messages: [{ message_id: 'm1', body: JSON.stringify(busEvent), receipt_handle: 'rh-1' }] },
      ],
    });

    const sub = startEventBusSubscriber({
      eventSource,
      queueServiceUrl: 'http://q',
      logger,
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('receiveMessage failed'),
    );
    expect(received).toEqual([busEvent]);
  });

  test('listener throwing on emit does not stall the consumer or leave message un-acked', async () => {
    const eventSource = new EventEmitter();
    eventSource.on('event', () => { throw new Error('listener boom'); });
    const logger = makeLogger();

    const busEvent = { type: 'pipeline.run.completed', payload: { runId: 'r1' }, timestamp: 1, version: 1 };

    const { fakeFetch, calls } = makeFakeFetch({
      receiveScript: [
        { messages: [{ message_id: 'm1', body: JSON.stringify(busEvent), receipt_handle: 'rh-1' }] },
      ],
    });

    const sub = startEventBusSubscriber({
      eventSource,
      queueServiceUrl: 'http://q',
      logger,
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('listener threw'),
      expect.objectContaining({ type: 'pipeline.run.completed' }),
    );
    // Critically, delete still ran — we don't leave acked-in-FE messages
    // looping forever on the queue.
    expect(calls.deletes).toEqual(['rh-1']);
  });

  test('stop() is idempotent and awaits the in-flight driver', async () => {
    const eventSource = new EventEmitter();
    const { fakeFetch } = makeFakeFetch({ receiveScript: [] });

    const sub = startEventBusSubscriber({
      eventSource,
      queueServiceUrl: 'http://q',
      logger: makeLogger(),
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    // Two consecutive stops resolve cleanly.
    await sub.stop();
    await sub.stop();
  });
});

// =============================================================================
// M4.4 v2 (wave4) — end-to-end subscriber → PipelineBridge → WS channel
// =============================================================================
//
// The subscriber is intentionally shape-agnostic: it re-emits whatever BusEvent
// JSON it pulled from the queue onto `pipelineEventSource`. The bridge is the
// component that does the actual approval-channel projection. These tests pin
// the FULL local hop (subscriber receive → JSON.parse → emit → bridge fan-out
// → StubPipelineService.emitEvent) for the two approval event types that v2
// adds to the upstream producer whitelist.
//
// Why test here vs. pipeline-bridge.test.js: the bridge-only tests use
// hand-rolled BusEvents. These tests verify that BusEvents serialised by the
// producer and dropped onto the queue body survive the consumer's JSON.parse
// + emit step intact, with the bridge attached as the actual listener.

const { PipelineBridge } = require('../src/pipeline-bridge/pipeline-bridge');

/**
 * Minimal stub matching the PipelineService surface the bridge calls.
 * Captures every emitEvent() invocation so the test can assert channel
 * fan-out for the BusEvents it published into the queue.
 */
class StubPipelineService {
  constructor() {
    this.emitted = [];
  }
  emitEvent(channel, eventType, payload, envelope) {
    this.emitted.push({ channel, eventType, payload, envelope });
  }
}

describe('M4.4 v2 subscriber → PipelineBridge end-to-end (approval events)', () => {
  test('pipeline.approval.requested fans to pipeline:approvals + pipeline:run:{runId} + pipeline:all', async () => {
    const eventSource = new EventEmitter();
    const pipelineService = new StubPipelineService();
    const bridge = new PipelineBridge({
      eventSource,
      pipelineService,
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });
    bridge.start();

    // Canonical colon-form on the wire (what PipelineExecutor's canonical
    // publish produces). The dot-form alias is suppressed by the bridge —
    // see DEPRECATED_DUAL_EMIT_ALIASES.
    const busEvent = {
      id: 'evt-appr-req',
      type: 'pipeline:approval:requested',
      payload: {
        runId: 'run-appr-1',
        stepId: 'step-decide',
        pipelineId: 'p-appr',
        approval: { kind: 'manual', requiredCount: 1 },
      },
      timestamp: 1714000000000,
      sourceNodeId: 'pipeline-worker-1',
      version: 11,
    };

    const { fakeFetch } = makeFakeFetch({
      receiveScript: [
        { messages: [{ message_id: 'srv-appr-1', body: JSON.stringify(busEvent), receipt_handle: 'rh-appr-1' }] },
      ],
    });

    const sub = startEventBusSubscriber({
      eventSource,
      queueServiceUrl: 'http://message-queue:3100',
      logger: makeLogger(),
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);
    bridge.stop();

    // Bridge fans the approval event to three channels: run-specific,
    // firehose, and the approvals dedicated channel.
    const byChannel = pipelineService.emitted.reduce((acc, e) => {
      acc[e.channel] = acc[e.channel] || [];
      acc[e.channel].push(e);
      return acc;
    }, {});
    expect(byChannel['pipeline:run:run-appr-1']).toHaveLength(1);
    expect(byChannel['pipeline:all']).toHaveLength(1);
    expect(byChannel['pipeline:approvals']).toHaveLength(1);

    // The bridge canonicalises colon-form to dot-form for the wire frame.
    const apprFrame = byChannel['pipeline:approvals'][0];
    expect(apprFrame.eventType).toBe('pipeline.approval.requested');
    expect(apprFrame.payload.runId).toBe('run-appr-1');
    expect(apprFrame.payload.stepId).toBe('step-decide');
    // Approval-specific payload survives the round-trip unchanged.
    expect(apprFrame.payload.approval).toEqual({ kind: 'manual', requiredCount: 1 });
    // BusEvent.version becomes envelope.seq for FE dedupe.
    expect(apprFrame.envelope.seq).toBe(11);
    expect(apprFrame.envelope.sourceNodeId).toBe('pipeline-worker-1');
  });

  test('pipeline.approval.recorded fans to pipeline:approvals with the decision payload preserved', async () => {
    const eventSource = new EventEmitter();
    const pipelineService = new StubPipelineService();
    const bridge = new PipelineBridge({
      eventSource,
      pipelineService,
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });
    bridge.start();

    const busEvent = {
      id: 'evt-appr-rec',
      type: 'pipeline:approval:recorded',
      payload: {
        runId: 'run-appr-2',
        stepId: 'step-decide',
        pipelineId: 'p-appr',
        decision: 'approve',
        reviewer: 'alice',
      },
      timestamp: 1714000000500,
      sourceNodeId: 'pipeline-worker-1',
      version: 12,
    };

    const { fakeFetch } = makeFakeFetch({
      receiveScript: [
        { messages: [{ message_id: 'srv-appr-2', body: JSON.stringify(busEvent), receipt_handle: 'rh-appr-2' }] },
      ],
    });

    const sub = startEventBusSubscriber({
      eventSource,
      queueServiceUrl: 'http://message-queue:3100',
      logger: makeLogger(),
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);
    bridge.stop();

    const apprFrames = pipelineService.emitted.filter((e) => e.channel === 'pipeline:approvals');
    expect(apprFrames).toHaveLength(1);
    expect(apprFrames[0].eventType).toBe('pipeline.approval.recorded');
    expect(apprFrames[0].payload.decision).toBe('approve');
    expect(apprFrames[0].payload.reviewer).toBe('alice');
  });

  test('dual-emit pair (colon canonical + dot alias) yields exactly ONE pipeline:approvals frame', async () => {
    // PipelineExecutor publishes every approval event twice — canonical
    // colon-form and deprecated dot-form alias. v2 forwards BOTH to MQ
    // (the producer whitelist is intentionally form-agnostic so an upstream
    // translator switch doesn't silently drop messages). The gateway
    // bridge's existing dual-emit suppression collapses them back to one
    // wire frame per logical event. This test pins that promise — without
    // it, FE approval counters would double-fire.
    const eventSource = new EventEmitter();
    const pipelineService = new StubPipelineService();
    const bridge = new PipelineBridge({
      eventSource,
      pipelineService,
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });
    bridge.start();

    const payload = { runId: 'run-appr-dual', stepId: 'step-decide', pipelineId: 'p1' };
    const canonical = {
      id: 'evt-canon',
      type: 'pipeline:approval:requested',
      payload,
      timestamp: 1714000000000,
      sourceNodeId: 'pipeline-worker-1',
      version: 20,
    };
    const alias = {
      id: 'evt-alias',
      type: 'pipeline.approval.requested',
      payload,
      timestamp: 1714000000001,
      sourceNodeId: 'pipeline-worker-1',
      version: 21,
    };

    const { fakeFetch } = makeFakeFetch({
      receiveScript: [
        { messages: [
          { message_id: 'srv-canon', body: JSON.stringify(canonical), receipt_handle: 'rh-canon' },
          { message_id: 'srv-alias', body: JSON.stringify(alias), receipt_handle: 'rh-alias' },
        ] },
      ],
    });

    const sub = startEventBusSubscriber({
      eventSource,
      queueServiceUrl: 'http://message-queue:3100',
      logger: makeLogger(),
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);
    bridge.stop();

    const apprFrames = pipelineService.emitted.filter((e) => e.channel === 'pipeline:approvals');
    expect(apprFrames).toHaveLength(1);
    // The surviving frame mirrors the canonical version (20), not the
    // alias's (21) — confirms dual-emit suppression ran on the alias.
    expect(apprFrames[0].envelope.seq).toBe(20);
  });
});

// =============================================================================
// Edge-branch coverage — error paths not exercised by the happy-path suite
// =============================================================================
//
// Covers lines 84, 99, 108, 138, 145, 186, 205 in event-bus-subscriber.ts.

describe('startEventBusSubscriber — edge branches', () => {
  // ── line 84: no _fetch AND no global fetch ─────────────────────────────────

  test('throws immediately when _fetch is null and global.fetch is unavailable', () => {
    const savedFetch = global.fetch;
    global.fetch = undefined;
    try {
      expect(() =>
        startEventBusSubscriber({
          eventSource: new EventEmitter(),
          queueServiceUrl: 'http://q',
          _fetch: null,
          _setTimeout: makeSyncSetTimeout(),
        }),
      ).toThrow(/fetch unavailable/);
    } finally {
      global.fetch = savedFetch;
    }
  });

  // ── lines 99 + 138: queue probe returns 5xx → queueExists throws → warn ───

  test('5xx queue probe triggers warn log and retry until stopped', async () => {
    const logger = makeLogger();

    // Yield via setImmediate so drainOnce can advance between probes.
    // Without the yield the loop tight-spins on microtasks faster than
    // setImmediate fires and drainOnce never gets to call stop().
    async function fivexxFetch(url) {
      await new Promise((r) => setImmediate(r));
      if (url.includes('/attributes')) {
        return { ok: false, status: 503, async json() { return {}; } };
      }
      return { ok: true, status: 200, async json() { return { messages: [] }; } };
    }

    const sub = startEventBusSubscriber({
      eventSource: new EventEmitter(),
      queueServiceUrl: 'http://q',
      logger,
      _fetch: fivexxFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('queue probe failed'),
    );
  });

  // ── line 108: receiveMessages returns non-ok HTTP ──────────────────────────

  test('receiveMessages non-ok HTTP response is warned and loop retries', async () => {
    const logger = makeLogger();
    const busEvent = { type: 'pipeline.run.completed', payload: {}, timestamp: 1, version: 1 };
    const received = [];
    const es = new EventEmitter();
    es.on('event', (e) => received.push(e));

    let receiveCount = 0;
    async function customFetch(url, opts = {}) {
      const method = (opts.method || 'GET').toUpperCase();
      if (url.includes('/attributes')) return { ok: true, status: 200, async json() { return {}; } };
      if (url.includes('/messages/') && method === 'DELETE') return { ok: true, status: 200, async json() { return {}; } };
      if (url.includes('/messages') && method === 'GET') {
        receiveCount++;
        if (receiveCount === 1) return { ok: false, status: 429, async json() { return {}; } };
        if (receiveCount === 2) return {
          ok: true, status: 200,
          async json() {
            return { messages: [{ message_id: 'm1', body: JSON.stringify(busEvent), receipt_handle: 'rh-1' }] };
          },
        };
        await new Promise((r) => setImmediate(r));
        return { ok: true, status: 200, async json() { return { messages: [] }; } };
      }
      throw new Error(`unhandled ${method} ${url}`);
    }

    const sub = startEventBusSubscriber({
      eventSource: es,
      queueServiceUrl: 'http://q',
      logger,
      _fetch: customFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('receiveMessage failed'));
    expect(received).toHaveLength(1);
  });

  // ── line 145: waitForQueue returns false when stopped while probing ────────

  test('stopping while queue probe retries causes waitForQueue to return false', async () => {
    const logger = makeLogger();

    // Custom fetch that yields to the macrotask queue on every /attributes
    // call so drainOnce's setImmediate rounds can advance and call stop().
    // makeFakeFetch({ queueExists: false }) returns 404 synchronously, which
    // would tight-spin on microtasks and OOM before setImmediate fires.
    async function neverReadyFetch(url) {
      await new Promise((r) => setImmediate(r));
      if (url.includes('/attributes')) {
        return { ok: false, status: 404, async json() { return { error: 'queue not found' }; } };
      }
      return { ok: true, status: 200, async json() { return { messages: [] }; } };
    }

    const sub = startEventBusSubscriber({
      eventSource: new EventEmitter(),
      queueServiceUrl: 'http://q',
      logger,
      _fetch: neverReadyFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);

    // run() exited cleanly via the finally block
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('subscriber loop exited'),
    );
  });

  // ── line 186: deleteMessage fails for a malformed-body (no .type) message ──

  test('deleteMessage failure for no-.type message is warned but loop continues', async () => {
    const logger = makeLogger();

    const { fakeFetch } = makeFakeFetch({
      receiveScript: [
        { messages: [{ message_id: 'bad', body: JSON.stringify({ payload: {} }), receipt_handle: 'rh-bad' }] },
      ],
      deleteFailUntilCall: 999,
    });

    const sub = startEventBusSubscriber({
      eventSource: new EventEmitter(),
      queueServiceUrl: 'http://q',
      logger,
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('deleteMessage failed for malformed body'),
    );
  });

  // ── line 205: deleteMessage fails for a valid emitted message ─────────────

  test('deleteMessage failure for valid message is warned but event was still emitted', async () => {
    const logger = makeLogger();
    const received = [];
    const es = new EventEmitter();
    es.on('event', (e) => received.push(e));

    const busEvent = { type: 'pipeline.run.completed', payload: {}, timestamp: 1, version: 1 };

    const { fakeFetch } = makeFakeFetch({
      receiveScript: [
        { messages: [{ message_id: 'm1', body: JSON.stringify(busEvent), receipt_handle: 'rh-1' }] },
      ],
      deleteFailUntilCall: 999,
    });

    const sub = startEventBusSubscriber({
      eventSource: es,
      queueServiceUrl: 'http://q',
      logger,
      _fetch: fakeFetch,
      _setTimeout: makeSyncSetTimeout(),
    });

    await drainOnce(sub);

    expect(received).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('deleteMessage failed; message will redeliver'),
      expect.objectContaining({ messageId: 'm1' }),
    );
  });
});
