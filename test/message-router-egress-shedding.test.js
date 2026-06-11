// test/message-router-egress-shedding.test.js
//
// EKS finding #12 — flag-gated latest-wins egress shedding (WSG_EGRESS_SHEDDING).
//
// Exercises the shed decision at the single per-client egress funnel
// (MessageRouter.sendToLocalClient):
//   - SHEDDABLE frame above watermark  → dropped (no ws.send), metric ticks
//   - SHEDDABLE frame at/below watermark → delivered
//   - NON-sheddable frame above watermark → delivered (never shed)
//   - flag OFF → byte-identical to pre-flag behaviour (no .bufferedAmount read,
//     no metric, frame always written regardless of buffer)
//   - resolve-at-construction: env read once; watermark override honoured
//
// The flag + watermark are resolved in the MessageRouter constructor, so each
// test sets process.env BEFORE `new MessageRouter(...)` and restores after.

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');
const metrics = require('../src/observability/metrics');
const {
  EGRESS_SHED_WATERMARK_BYTES,
} = require('../src/config/constants');

class NoopLogger {
  debug() {} info() {} warn() {} error() {}
}

function makeNodeManager() {
  return {
    nodeId: 'node-local',
    getClientsForChannel: jest.fn(() => new Set()),
    getClientNode: jest.fn().mockResolvedValue(null),
  };
}

function makeRedis() {
  const ee = new EventEmitter();
  ee.subscribe = jest.fn().mockResolvedValue(undefined);
  ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
  ee.publish = jest.fn().mockResolvedValue(1);
  return ee;
}

// A minimal ws stub: readyState OPEN (1), configurable bufferedAmount, and a
// spyable send().
function makeWs(bufferedAmount = 0) {
  return {
    readyState: 1,
    bufferedAmount,
    send: jest.fn(),
  };
}

function makeRouter() {
  const router = new MessageRouter(makeNodeManager(), makeRedis(), makeRedis(), new NoopLogger());
  return router;
}

function registerClient(router, clientId, ws) {
  router.localClients.set(clientId, {
    ws,
    metadata: {},
    channels: new Set(),
    joinedAt: new Date(),
  });
}

const ENV_KEYS = ['WSG_EGRESS_SHEDDING', 'WSG_EGRESS_SHED_WATERMARK_BYTES'];
let savedEnv;

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  jest.restoreAllMocks();
});

describe('MessageRouter — egress shedding (WSG_EGRESS_SHEDDING)', () => {
  describe('flag ON', () => {
    beforeEach(() => {
      process.env.WSG_EGRESS_SHEDDING = 'true';
      delete process.env.WSG_EGRESS_SHED_WATERMARK_BYTES; // use default
    });

    test('sheds a sheddable frame when bufferedAmount exceeds the watermark', () => {
      const router = makeRouter();
      const spy = jest.spyOn(metrics, 'recordFrameShed');
      const ws = makeWs(EGRESS_SHED_WATERMARK_BYTES + 1);
      registerClient(router, 'c1', ws);

      const ok = router.sendToLocalClient('c1', { type: 'presence', presence: { x: 1 } });

      expect(ok).toBe(false);
      expect(ws.send).not.toHaveBeenCalled();
      expect(spy).toHaveBeenCalledWith('presence');
    });

    test('sheds cursor frames too (both latest-wins types)', () => {
      const router = makeRouter();
      const spy = jest.spyOn(metrics, 'recordFrameShed');
      const ws = makeWs(EGRESS_SHED_WATERMARK_BYTES + 100000);
      registerClient(router, 'c1', ws);

      const ok = router.sendToLocalClient('c1', { type: 'cursor', cursor: { x: 5 } });

      expect(ok).toBe(false);
      expect(ws.send).not.toHaveBeenCalled();
      expect(spy).toHaveBeenCalledWith('cursor');
    });

    test('delivers a sheddable frame when bufferedAmount is at/below the watermark', () => {
      const router = makeRouter();
      const spy = jest.spyOn(metrics, 'recordFrameShed');
      const ws = makeWs(EGRESS_SHED_WATERMARK_BYTES); // exactly at watermark — not over
      registerClient(router, 'c1', ws);

      const ok = router.sendToLocalClient('c1', { type: 'presence', presence: {} });

      expect(ok).toBe(true);
      expect(ws.send).toHaveBeenCalledTimes(1);
      expect(spy).not.toHaveBeenCalled();
    });

    test('delivers a sheddable frame on a healthy (empty-buffer) socket', () => {
      const router = makeRouter();
      const ws = makeWs(0);
      registerClient(router, 'c1', ws);

      const ok = router.sendToLocalClient('c1', { type: 'cursor', cursor: {} });

      expect(ok).toBe(true);
      expect(ws.send).toHaveBeenCalledTimes(1);
    });

    test('NEVER sheds non-sheddable frame types, even far over the watermark', () => {
      const router = makeRouter();
      const spy = jest.spyOn(metrics, 'recordFrameShed');
      const ws = makeWs(EGRESS_SHED_WATERMARK_BYTES * 100);
      registerClient(router, 'c1', ws);

      for (const type of ['chat', 'crdt', 'call', 'session', 'error']) {
        ws.send.mockClear();
        const ok = router.sendToLocalClient('c1', { type, payload: 'x' });
        expect(ok).toBe(true);
        expect(ws.send).toHaveBeenCalledTimes(1);
      }
      expect(spy).not.toHaveBeenCalled();
    });

    test('does not shed string messages (type unclassifiable) over watermark', () => {
      const router = makeRouter();
      const spy = jest.spyOn(metrics, 'recordFrameShed');
      const ws = makeWs(EGRESS_SHED_WATERMARK_BYTES * 10);
      registerClient(router, 'c1', ws);

      const ok = router.sendToLocalClient('c1', JSON.stringify({ type: 'presence' }));

      expect(ok).toBe(true);
      expect(ws.send).toHaveBeenCalledTimes(1);
      expect(spy).not.toHaveBeenCalled();
    });

    test('honours WSG_EGRESS_SHED_WATERMARK_BYTES override (resolved at construction)', () => {
      process.env.WSG_EGRESS_SHED_WATERMARK_BYTES = '1000';
      const router = makeRouter();
      const spy = jest.spyOn(metrics, 'recordFrameShed');

      const wsOver = makeWs(1001);
      registerClient(router, 'over', wsOver);
      expect(router.sendToLocalClient('over', { type: 'presence' })).toBe(false);
      expect(wsOver.send).not.toHaveBeenCalled();

      const wsUnder = makeWs(999);
      registerClient(router, 'under', wsUnder);
      expect(router.sendToLocalClient('under', { type: 'presence' })).toBe(true);
      expect(wsUnder.send).toHaveBeenCalledTimes(1);

      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith('presence');
    });
  });

  describe('flag OFF (default)', () => {
    beforeEach(() => {
      delete process.env.WSG_EGRESS_SHEDDING;
      delete process.env.WSG_EGRESS_SHED_WATERMARK_BYTES;
    });

    test('byte-identical: sheddable frame ALWAYS delivered regardless of buffer; bufferedAmount never read', () => {
      const router = makeRouter();
      const spy = jest.spyOn(metrics, 'recordFrameShed');

      // bufferedAmount is a getter that fails the test if accessed — proves the
      // flag-off fast path never touches it.
      let bufferedRead = false;
      const ws = {
        readyState: 1,
        get bufferedAmount() { bufferedRead = true; return Number.MAX_SAFE_INTEGER; },
        send: jest.fn(),
      };
      registerClient(router, 'c1', ws);

      const ok = router.sendToLocalClient('c1', { type: 'presence', presence: {} });

      expect(ok).toBe(true);
      expect(ws.send).toHaveBeenCalledTimes(1);
      expect(bufferedRead).toBe(false);
      expect(spy).not.toHaveBeenCalled();
    });

    test('flag explicitly "false" is treated as OFF', () => {
      process.env.WSG_EGRESS_SHEDDING = 'false';
      const router = makeRouter();
      const ws = makeWs(EGRESS_SHED_WATERMARK_BYTES * 10);
      registerClient(router, 'c1', ws);

      expect(router.sendToLocalClient('c1', { type: 'cursor' })).toBe(true);
      expect(ws.send).toHaveBeenCalledTimes(1);
    });
  });
});

describe('metrics.recordFrameShed — bounded cardinality', () => {
  test('only presence/cursor are accepted; unknown types are no-ops', () => {
    expect(metrics.ALLOWED_SHED_FRAME_TYPES).toEqual(['presence', 'cursor']);
    // Should not throw for any input
    expect(() => metrics.recordFrameShed('chat')).not.toThrow();
    expect(() => metrics.recordFrameShed(undefined)).not.toThrow();
    expect(() => metrics.recordFrameShed(123)).not.toThrow();
    expect(() => metrics.recordFrameShed('presence')).not.toThrow();
  });
});
