// test/message-router-egress-shedding-real-buffer.test.js
//
// EKS finding #17/#18 — PROVE egress shedding actually FIRES under real
// per-socket back-pressure.
//
// The companion test (test/message-router-egress-shedding.test.js) stubs
// `ws.bufferedAmount` to a hardcoded constant, so it proves the shed *decision*
// in isolation but NOT that the watermark is ever crossed in practice. Finding
// #17/#18 is precisely that gap: shedding shipped + unit-tested, but in the
// field the raw send rate never pushed a real socket's bufferedAmount past the
// 256 KiB watermark before pods died, so the shed counter never moved.
//
// This test closes that gap IN-PROCESS with a FAKE SOCKET whose bufferedAmount
// behaves like a real ws socket's:
//   - every send() ENQUEUES bytes (bufferedAmount += byteLength of the frame)
//   - bytes only leave the buffer on an EXPLICIT drain() (modelling the OS
//     socket buffer flushing to a consumer that is actually reading)
//   - a SLOW reader simply never drains (or drains slowly) → its bufferedAmount
//     climbs monotonically with each broadcast until it crosses the watermark
//   - a FAST reader drains after every frame → its bufferedAmount stays ~0
//
// We then drive REAL broadcasts through the REAL MessageRouter funnel
// (broadcastToLocalChannel → sendToLocalClient, the single per-recipient egress
// point where the shed decision lives) and assert:
//   1. the slow (above-watermark) client gets presence/cursor frames DROPPED
//   2. the fast (below-watermark) client on the SAME broadcast keeps them all
//   3. wsg_frames_shed_total actually ticks (scraped from renderPrometheusText)
//   4. chat / crdt are NEVER shed even on the slow socket
//   5. flag OFF → no drops, byte-identical delivery to both cohorts
//
// The watermark crossing here is REAL (accumulated unsent bytes), not stubbed —
// that is the whole point of this test vs. the existing one.

'use strict';

const MessageRouter = require('../src/core/message-router');
const metrics = require('../src/observability/metrics');
const { EGRESS_SHED_WATERMARK_BYTES } = require('../src/config/constants');

class NoopLogger { debug() {} info() {} warn() {} error() {} }

// ---------------------------------------------------------------------------
// FakeSocket — a ws-shaped socket whose bufferedAmount GROWS when not drained.
//
// This is the load-bearing difference from the stub in the sibling test:
// `bufferedAmount` is not a frozen number, it is the live sum of every frame
// we've been handed minus everything an explicit drain() has flushed. A reader
// that never drains backs the buffer up for real.
// ---------------------------------------------------------------------------
class FakeSocket {
  constructor() {
    this.readyState = 1; // OPEN
    this.bufferedAmount = 0;
    this.delivered = [];   // frames that actually made it onto the wire
    this._queue = [];      // byteLengths still "in the OS send buffer"
  }

  // ws.send: the frame is handed to the socket. On a real socket it sits in
  // bufferedAmount until the kernel flushes it to a draining peer. Here we
  // record the frame as "delivered to the socket" AND add its bytes to the
  // backlog; only drain() removes them. (sendToLocalClient treats a successful
  // ws.send as delivery — the backlog growth is what later trips the shed gate.)
  send(data) {
    const bytes = Buffer.byteLength(typeof data === 'string' ? data : String(data));
    this.delivered.push(data);
    this._queue.push(bytes);
    this.bufferedAmount += bytes;
  }

  // Model the consumer reading: flush up to `maxBytes` (default: everything).
  // A FAST reader calls this after every frame (buffer returns to ~0); a SLOW
  // reader never calls it (buffer climbs) or calls it with a small cap.
  drain(maxBytes = Infinity) {
    let freed = 0;
    while (this._queue.length && freed < maxBytes) {
      freed += this._queue.shift();
    }
    this.bufferedAmount = Math.max(0, this.bufferedAmount - freed);
    return freed;
  }
}

// NodeManager stub: the ONLY behaviour broadcastToLocalChannel needs is
// getClientsForChannel(channel) → the set of clientIds subscribed. We keep a
// real per-channel membership map so the broadcast fans out to exactly the
// registered cohort, exercising the real recipient loop.
function makeNodeManager() {
  const channels = new Map(); // channel -> Set<clientId>
  return {
    nodeId: 'node-local',
    _channels: channels,
    registerClient: () => {},
    addUserClient: () => {},
    getClientsForChannel: (channel) => channels.get(channel) || new Set(),
    getClientNode: async () => null,
    subscribe: (clientId, channel) => {
      if (!channels.has(channel)) channels.set(channel, new Set());
      channels.get(channel).add(clientId);
    },
  };
}

function makeRouter(nodeManager) {
  return new MessageRouter(nodeManager, null, null, new NoopLogger(), null, null);
}

// Register a client on the router AND subscribe it to a channel in the node
// manager so broadcastToLocalChannel routes to it.
function join(router, nodeManager, clientId, ws, channel) {
  router.registerLocalClient(clientId, ws, { userContext: { userId: clientId } });
  nodeManager.subscribe(clientId, channel);
}

// Scrape the REAL wsg_frames_shed_total{frame_type=...} value from the same
// Prometheus renderer the gateway exposes at /metrics. Returns the summed
// value across all label sets for the given frame_type (0 if absent).
function shedCount(frameType) {
  const text = metrics.renderPrometheusText();
  let total = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('#') || !line.startsWith('wsg_frames_shed_total')) continue;
    if (!line.includes(`frame_type="${frameType}"`)) continue;
    // `name{labels} value [timestamp_ms]` — value is the 2nd token.
    const m = line.trim().match(/\}\s+(\S+)(?:\s+\d+)?$/);
    if (m) total += Number(m[1]) || 0;
  }
  return total;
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

// A presence frame whose serialized size is known, so we can compute how many
// broadcasts a slow reader must absorb to cross the watermark. We pad the
// payload so each frame is ~4 KiB on the wire → ~64 frames to cross 256 KiB.
function presenceFrame(seq) {
  return {
    type: 'presence',
    action: 'update',
    presence: { status: 'online', seq, pad: 'x'.repeat(4000), metadata: { t: Date.now(), seq } },
  };
}
function cursorFrame(seq) {
  return {
    type: 'cursor',
    action: 'update',
    cursor: { x: seq, y: seq, pad: 'x'.repeat(4000), metadata: { t: Date.now(), seq } },
  };
}

describe('egress shedding — REAL bufferedAmount growth (EKS #17/#18)', () => {
  describe('flag ON', () => {
    beforeEach(() => {
      process.env.WSG_EGRESS_SHEDDING = 'true';
      delete process.env.WSG_EGRESS_SHED_WATERMARK_BYTES;
    });

    test('slow reader backs up past the REAL watermark and starts shedding presence; fast reader on the same channel does not', () => {
      const nodeManager = makeNodeManager();
      const router = makeRouter(nodeManager);
      const channel = 'hot-presence';

      const slow = new FakeSocket(); // never drains → bufferedAmount climbs
      const fast = new FakeSocket(); // drains every frame → stays ~0
      join(router, nodeManager, 'slow', slow, channel);
      join(router, nodeManager, 'fast', fast, channel);

      const before = shedCount('presence');

      // A high-rate sender drives presence updates. Each broadcast funnels to
      // BOTH clients via the real broadcastToLocalChannel → sendToLocalClient.
      // The fast reader drains after every frame; the slow reader never does.
      const FRAMES = 200;
      let slowDelivered = 0;
      let fastDelivered = 0;
      for (let i = 0; i < FRAMES; i++) {
        const sent = router.broadcastToLocalChannel(channel, presenceFrame(i), null);
        // Fast reader drains immediately — models a healthy consumer keeping up.
        fast.drain();
        // Track per-cohort what actually landed (delivered array only grows on
        // a real ws.send, i.e. NOT on a shed).
        slowDelivered = slow.delivered.length;
        fastDelivered = fast.delivered.length;
        // `sent` is the count broadcastToLocalChannel reports as delivered.
        expect(sent).toBeGreaterThanOrEqual(1);
      }

      const after = shedCount('presence');

      // 1. The slow socket DID cross the real watermark — its bufferedAmount is
      //    now well over 256 KiB of un-drained presence frames.
      expect(slow.bufferedAmount).toBeGreaterThan(EGRESS_SHED_WATERMARK_BYTES);

      // 2. The shed counter actually ticked (this is the finding-#17 gap: it
      //    must go NON-ZERO under real back-pressure).
      expect(after - before).toBeGreaterThan(0);

      // 3. The slow reader received FEWER frames than were broadcast (drops),
      //    while the fast reader received ALL of them.
      expect(slowDelivered).toBeLessThan(FRAMES);
      expect(fastDelivered).toBe(FRAMES);
      expect(fast.bufferedAmount).toBeLessThan(EGRESS_SHED_WATERMARK_BYTES);

      // 4. The number of frames the slow reader missed equals the metric delta
      //    for presence (every shed is one missed frame + one counter tick).
      expect(FRAMES - slowDelivered).toBe(after - before);
    });

    test('cursor frames shed on the backed-up socket too', () => {
      const nodeManager = makeNodeManager();
      const router = makeRouter(nodeManager);
      const channel = 'hot-cursor';
      const slow = new FakeSocket();
      join(router, nodeManager, 'slow', slow, channel);

      const before = shedCount('cursor');
      for (let i = 0; i < 200; i++) router.broadcastToLocalChannel(channel, cursorFrame(i), null);
      const after = shedCount('cursor');

      expect(slow.bufferedAmount).toBeGreaterThan(EGRESS_SHED_WATERMARK_BYTES);
      expect(after - before).toBeGreaterThan(0);
      expect(slow.delivered.length).toBeLessThan(200);
    });

    test('chat and crdt are NEVER shed, even when the socket is far over the watermark', () => {
      const nodeManager = makeNodeManager();
      const router = makeRouter(nodeManager);
      const channel = 'lossless';
      const slow = new FakeSocket();
      join(router, nodeManager, 'slow', slow, channel);

      // Pre-load the slow socket far past the watermark with a big chat frame
      // (chat is not sheddable, so this just establishes back-pressure).
      slow.send('x'.repeat(EGRESS_SHED_WATERMARK_BYTES + 50000));
      expect(slow.bufferedAmount).toBeGreaterThan(EGRESS_SHED_WATERMARK_BYTES);

      const beforeP = shedCount('presence');
      const beforeC = shedCount('cursor');

      // Every lossless frame must still be delivered (no shedding on durable
      // streams — they have no latest-wins self-healing property).
      const lossless = 50;
      for (let i = 0; i < lossless; i++) {
        router.broadcastToLocalChannel(channel, { type: 'chat', action: 'message', message: { n: i } }, null);
        router.broadcastToLocalChannel(channel, { type: 'crdt:update', channel, update: `op${i}` }, null);
      }

      // delivered includes the 1 preload frame; the lossless*2 broadcasts must
      // ALL have landed (none shed).
      expect(slow.delivered.length).toBe(1 + lossless * 2);
      // The shed counters for presence/cursor did NOT move on lossless traffic.
      expect(shedCount('presence')).toBe(beforeP);
      expect(shedCount('cursor')).toBe(beforeC);
    });
  });

  describe('flag OFF (default)', () => {
    beforeEach(() => {
      delete process.env.WSG_EGRESS_SHEDDING;
      delete process.env.WSG_EGRESS_SHED_WATERMARK_BYTES;
    });

    test('no shedding even when a slow reader backs the socket up far past the watermark', () => {
      const nodeManager = makeNodeManager();
      const router = makeRouter(nodeManager);
      const channel = 'hot-presence-off';
      const slow = new FakeSocket();
      join(router, nodeManager, 'slow', slow, channel);

      const before = shedCount('presence');
      const FRAMES = 200;
      for (let i = 0; i < FRAMES; i++) router.broadcastToLocalChannel(channel, presenceFrame(i), null);
      const after = shedCount('presence');

      // The buffer is genuinely over the watermark...
      expect(slow.bufferedAmount).toBeGreaterThan(EGRESS_SHED_WATERMARK_BYTES);
      // ...but with the flag off every frame was still delivered and the
      // counter never moved (byte-identical to pre-flag behaviour).
      expect(slow.delivered.length).toBe(FRAMES);
      expect(after - before).toBe(0);
    });
  });

  describe('partial drain — recovery', () => {
    beforeEach(() => {
      process.env.WSG_EGRESS_SHEDDING = 'true';
      delete process.env.WSG_EGRESS_SHED_WATERMARK_BYTES;
    });

    test('a reader that catches up (drains below the watermark) resumes receiving frames', () => {
      const nodeManager = makeNodeManager();
      const router = makeRouter(nodeManager);
      const channel = 'recovering';
      const ws = new FakeSocket();
      join(router, nodeManager, 'recover', ws, channel);

      // Phase 1: back up past the watermark — shedding kicks in.
      for (let i = 0; i < 200; i++) router.broadcastToLocalChannel(channel, presenceFrame(i), null);
      expect(ws.bufferedAmount).toBeGreaterThan(EGRESS_SHED_WATERMARK_BYTES);
      const deliveredAtPeak = ws.delivered.length;
      expect(deliveredAtPeak).toBeLessThan(200);

      // Phase 2: the consumer catches up — fully drain back to ~0.
      ws.drain();
      expect(ws.bufferedAmount).toBe(0);

      // Phase 3: new frames are delivered again (shedding self-heals; no replay
      // needed — the next frame supersedes whatever was dropped).
      const beforeResume = ws.delivered.length;
      for (let i = 0; i < 10; i++) {
        router.broadcastToLocalChannel(channel, presenceFrame(1000 + i), null);
        ws.drain(); // keep draining so we stay under the watermark
      }
      expect(ws.delivered.length).toBe(beforeResume + 10);
    });
  });
});
