'use strict';
// test/multi-node/perf-cluster-size-comparison.test.js
//
// CLUSTER-SIZE PERFORMANCE BENCHMARK.
//
// ----------------------------------------------------------------------------
// What this measures
// ----------------------------------------------------------------------------
//
// Several Redis-backed paths in the gateway (rate-limiter, sessions, channel
// sequences, peer-register) have an N=1 fast path that bypasses Redis. The
// risk we want to monitor: a refactor accidentally takes the Redis-coordinated
// path even when `WSG_CLUSTER_SIZE=1`, regressing single-node latency without
// any test catching it. Production stays "fine" because Redis is fast, but the
// fast-path bypass is silently dead.
//
// This bench gives us a coarse but real number for both modes on the same
// box, against the same Redis. We measure the hot path that every chat /
// presence / call payload goes through:
//
//   subscribe sender + receiver to a single channel
//   → loop X times:
//       sender.sendToChannel(channel, payload)
//       wait for receiver's WS to receive the corresponding frame
//   → record (receive_time - send_time) for each iteration
//   → aggregate p50 / p95 / p99 / mean
//
// At N=1 the path is `sendToChannel → broadcastToLocalChannel → ws.send` —
// no Redis publish round-trip on the synchronous critical path. At N=2 the
// sender's local-fanout path still triggers, but if the receiver is on the
// OTHER node we add `Redis PUBLISH websocket:route:<ch>` + the subscriber's
// `handleChannelMessage` decode + `broadcastToLocalChannel` on the peer.
//
// We compare the two and warn if N=2 mode is >50% slower at p50 (rough
// sentinel for an unintended Redis hot-path use under N=1).
//
// ----------------------------------------------------------------------------
// Gating
// ----------------------------------------------------------------------------
//
// This file is `describe.skip`'d unless `WSG_PERF_BENCH=1`. That keeps it
// out of regular jest runs (which already cap workers + memory and don't
// have time for a 1000-iteration WS bench). To run it:
//
//   WSG_PERF_BENCH=1 REDIS_URL=redis://localhost:6399 \
//     npx jest test/multi-node/perf-cluster-size-comparison.test.js \
//     --runInBand
//
// `--runInBand` because spinning up + tearing down N gateway nodes in
// parallel jest workers will flood the box. The bench is exclusive by nature.
//
// ----------------------------------------------------------------------------
// What this is NOT
// ----------------------------------------------------------------------------
//
//   - A throughput benchmark. We sequentially round-trip messages to keep
//     the latency distribution clean. Throughput-under-concurrency belongs
//     in a separate harness (k6 / artillery) outside jest.
//   - A correctness test. Cross-node delivery semantics are covered by
//     test/multi-node/sample-chat-cross-node.test.js. This file trusts
//     that delivery works and only measures the cost of getting there.
//   - A CI guard. The >50% sentinel is a `console.warn` only — bench
//     numbers are noisy on a shared dev box and we don't want to flake
//     PRs on it. The failure mode this catches (N=1 going through Redis
//     anyway) is something an operator notices in the bench output, not
//     something CI should gate on.

const WebSocket = require('ws');
const { performance } = require('perf_hooks');
const {
  spawnSingleGatewayNode,
  spawnTwoGatewayNodes,
  isRedisReachable,
  resolveRedisUrl,
  REDIS_SKIP_MESSAGE,
} = require('./two-node-harness');

// Per-mode budget: spawning two nodes + running 1000 round-trips + tearing
// down can take 30-60s on a warm box.
jest.setTimeout(180_000);

const BENCH_ENABLED = process.env.WSG_PERF_BENCH === '1';
const MESSAGE_COUNT = Number(process.env.WSG_PERF_MESSAGES || 1000);
const REDIS_URL = resolveRedisUrl();

// ----------------------------------------------------------------------------
// Stats helpers — keep deps zero (use Node's built-in perf_hooks only).
// ----------------------------------------------------------------------------

function percentile(sortedSamples, p) {
  if (sortedSamples.length === 0) return 0;
  // Nearest-rank, matches the convention most tracing tools use.
  const idx = Math.min(
    sortedSamples.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedSamples.length) - 1),
  );
  return sortedSamples[idx];
}

function summarize(label, samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    label,
    n: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    mean: sorted.length === 0 ? 0 : sum / sorted.length,
    min: sorted[0] || 0,
    max: sorted[sorted.length - 1] || 0,
  };
}

function fmtMs(v) {
  return `${v.toFixed(2)}ms`;
}

function printSummary(s) {
  // eslint-disable-next-line no-console
  console.log(
    `  ${s.label}: p50: ${fmtMs(s.p50)} p95: ${fmtMs(s.p95)} ` +
    `p99: ${fmtMs(s.p99)} mean: ${fmtMs(s.mean)} ` +
    `min: ${fmtMs(s.min)} max: ${fmtMs(s.max)} n=${s.n}`,
  );
}

// ----------------------------------------------------------------------------
// Bench primitive — sequential round-trip latency loop.
// ----------------------------------------------------------------------------
//
// Subscribes a sender + receiver to a unique channel, then iterates:
//   1. Stamp `send_t = performance.now()` on the payload.
//   2. Call `senderRouter.sendToChannel(channel, payload, senderId)`.
//   3. Wait for the receiver's WS to surface the matching frame.
//   4. Record `performance.now() - send_t`.
//
// We use the payload-stamp instead of an external `Date.now()` so each
// sample is internally consistent — the receiver pulls `send_t` out of the
// frame and we subtract from a local clock. Both clocks are the same
// `performance.now()` so there's no skew.
//
// `excludeClientId = null` so the sender's local-fanout path doesn't suppress
// delivery to the receiver. In a real client flow the publishing client is
// excluded; for benchmarking we want every message to round-trip.

async function benchRoundTrip({ senderNode, receiverNode, channel, count }) {
  const senderId = `bench-sender-${Math.random().toString(36).slice(2, 8)}`;
  const receiverId = `bench-receiver-${Math.random().toString(36).slice(2, 8)}`;

  // ---- Connect WS clients
  const wsSender = new WebSocket(
    `${senderNode.wsUrl}/?clientId=${senderId}&userId=bench-sender`,
  );
  const wsReceiver = new WebSocket(
    `${receiverNode.wsUrl}/?clientId=${receiverId}&userId=bench-receiver`,
  );
  await Promise.all([
    new Promise((resolve, reject) => {
      wsSender.once('open', resolve);
      wsSender.once('error', reject);
    }),
    new Promise((resolve, reject) => {
      wsReceiver.once('open', resolve);
      wsReceiver.once('error', reject);
    }),
  ]);

  // ---- Subscribe both clients to the channel
  await senderNode.messageRouter.subscribeToChannel(senderId, channel);
  await receiverNode.messageRouter.subscribeToChannel(receiverId, channel);

  // Cross-node case: give Redis pub/sub a beat to register both nodes in
  // `websocket:channel:<ch>:nodes` and wire the subscribe handler on the
  // receiver's side. Without this the first few iterations can drop or
  // race their cache invalidation.
  await new Promise((r) => setTimeout(r, 200));
  if (
    typeof senderNode.nodeManager.invalidateChannelNodesCache === 'function'
  ) {
    senderNode.nodeManager.invalidateChannelNodesCache(channel);
  }

  // ---- Iterate
  //
  // One in-flight message at a time, indexed by bench_seq. The single WS
  // 'message' handler dispatches to a per-seq waiter map. We keep one
  // listener attached for the whole bench to avoid `MaxListenersExceeded`.
  const waiters = new Map();
  wsReceiver.on('message', (raw) => {
    try {
      const frame = JSON.parse(raw.toString());
      if (
        frame
        && frame.type === 'channel_message'
        && frame.channel === channel
        && typeof frame.bench_seq === 'number'
      ) {
        const w = waiters.get(frame.bench_seq);
        if (w) {
          waiters.delete(frame.bench_seq);
          w(performance.now() - frame.send_t);
        }
      }
    } catch (_e) { /* ignore non-JSON noise */ }
  });

  // Warm up — discard the first 50 iterations to skip cache fill, V8
  // optimization, Redis-subscriber wiring, etc.
  const warmup = Math.min(50, Math.floor(count * 0.05));
  const samples = new Array(count);
  for (let i = 0; i < count + warmup; i += 1) {
    const send_t = performance.now();
    const payload = {
      type: 'channel_message',
      channel,
      bench_seq: i,
      send_t,
      message: { text: `bench-${i}` },
    };
    const elapsed = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(i);
        reject(new Error(`bench timeout at seq=${i} (5s)`));
      }, 5_000);
      waiters.set(i, (t) => {
        clearTimeout(timer);
        resolve(t);
      });
      senderNode.messageRouter
        .sendToChannel(channel, payload, null)
        .catch((err) => {
          clearTimeout(timer);
          waiters.delete(i);
          reject(err);
        });
    });
    if (i >= warmup) samples[i - warmup] = elapsed;
  }

  try { wsSender.close(); } catch (_e) { /* noop */ }
  try { wsReceiver.close(); } catch (_e) { /* noop */ }

  return samples;
}

// ----------------------------------------------------------------------------
// Test block — gated on WSG_PERF_BENCH=1.
// ----------------------------------------------------------------------------

const describeMaybe = BENCH_ENABLED ? describe : describe.skip;

describeMaybe('cluster-size benchmark (WSG_PERF_BENCH=1)', () => {
  let redisAvailable = false;

  beforeAll(async () => {
    redisAvailable = await isRedisReachable(REDIS_URL);
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn(`[perf-bench] SKIPPED — ${REDIS_SKIP_MESSAGE}`);
    }
  });

  it(`measures N=1 vs N=2 chat round-trip latency (${MESSAGE_COUNT} msgs)`, async () => {
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn('[perf-bench] skipping body — Redis unreachable');
      return;
    }

    // eslint-disable-next-line no-console
    console.log('=== Cluster-size benchmark ===');

    // ---- N=1
    const oneHarness = await spawnSingleGatewayNode({ redisUrl: REDIS_URL });
    let n1Summary;
    try {
      const samples = await benchRoundTrip({
        senderNode: oneHarness.node,
        receiverNode: oneHarness.node,
        channel: `chat:bench-n1-${Date.now()}`,
        count: MESSAGE_COUNT,
      });
      n1Summary = summarize(
        `N=1 (${MESSAGE_COUNT} msgs, single channel, in-process)`,
        samples,
      );
      // eslint-disable-next-line no-console
      console.log(`N=1 (${MESSAGE_COUNT} msgs, single channel):`);
      printSummary(n1Summary);
    } finally {
      await oneHarness.cleanup();
    }

    // ---- N=2
    const twoHarness = await spawnTwoGatewayNodes({ redisUrl: REDIS_URL });
    let n2Summary;
    try {
      const samples = await benchRoundTrip({
        senderNode: twoHarness.nodeA,
        receiverNode: twoHarness.nodeB,
        channel: `chat:bench-n2-${Date.now()}`,
        count: MESSAGE_COUNT,
      });
      n2Summary = summarize(
        `N=2 (${MESSAGE_COUNT} msgs, single channel, cross-node)`,
        samples,
      );
      // eslint-disable-next-line no-console
      console.log(`N=2 (${MESSAGE_COUNT} msgs, single channel, owner-routed):`);
      printSummary(n2Summary);
    } finally {
      await twoHarness.cleanup();
    }

    // ---- Comparison + sentinel
    const deltaP50Pct = n1Summary.p50 > 0
      ? ((n2Summary.p50 - n1Summary.p50) / n1Summary.p50) * 100
      : 0;
    const sentinelPct = 100;
    const within = Math.abs(deltaP50Pct) < sentinelPct;
    // eslint-disable-next-line no-console
    console.log(
      `Δ p50: ${deltaP50Pct >= 0 ? '+' : ''}${deltaP50Pct.toFixed(0)}% ` +
      `(${within ? 'within' : 'EXCEEDS'} sentinel: <${sentinelPct}%)`,
    );
    if (deltaP50Pct > 50) {
      // eslint-disable-next-line no-console
      console.warn(
        `[perf-bench] WARNING: N=2 p50 is ${deltaP50Pct.toFixed(0)}% slower ` +
        'than N=1 — check that the Redis fast-path bypass is still firing at N=1.',
      );
    }

    // Smoke assertion: both runs produced the requested number of samples.
    expect(n1Summary.n).toBe(MESSAGE_COUNT);
    expect(n2Summary.n).toBe(MESSAGE_COUNT);
  });
});
