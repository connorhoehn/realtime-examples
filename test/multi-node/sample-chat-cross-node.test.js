'use strict';
// test/multi-node/sample-chat-cross-node.test.js
//
// CANONICAL CROSS-NODE TEST.
//
// Spawns two in-process gateway nodes (see two-node-harness.ts), connects
// a real WebSocket to each, subscribes both to the same channel, sends a
// `channel_message` through node A, and asserts that the client connected
// to node B receives the message.
//
// What this proves:
//   - NodeManager populates `websocket:channel:<ch>:nodes` on subscribe,
//     so node A's `getNodesForChannel(channel)` sees node B in the result.
//   - MessageRouter on node A wraps the payload in the canonical envelope
//     (with `targetNodes: [B]`) and publishes to `websocket:route:<ch>`.
//   - MessageRouter on node B's `handleChannelMessage` decodes the
//     envelope, filters on `targetNodes.includes(myId)`, and fans out via
//     `broadcastToLocalChannel` to the locally-subscribed WS client.
//
// What this catches:
//   - Channel-envelope schema drift (e.g. someone renames `targetNodes` →
//     `targetNodeIds` on one side of the message bus only).
//   - `subscribeClientToChannel` silently failing to write the node-id
//     into the Redis set — which would make `getNodesForChannel` return
//     a single-node answer at N=2, suppressing all cross-node delivery.
//   - The Redis pub/sub subscriber on node B not actually firing
//     `handleChannelMessage` (e.g. a future change that breaks the
//     `redis.createClient` subscribe path).
//
// Skip semantics:
//   - When Redis is not reachable (no REDIS_URL / REDIS_ENDPOINT and no
//     local 6379), the entire describe block is skipped with a clear
//     message — matching the pattern from
//     test/integration/redis-hot-cache.localstack.test.ts.

const WebSocket = require('ws');
const {
  spawnTwoGatewayNodes,
  isRedisReachable,
  resolveRedisUrl,
  REDIS_SKIP_MESSAGE,
} = require('./two-node-harness');

jest.setTimeout(20_000);

// Synchronous skip-decision: jest needs `describe.skip` resolved at file
// load. We do the actual Redis probe in beforeAll; describe block uses a
// shared flag toggled there.
const REDIS_URL = resolveRedisUrl();
// Probe at module load — this is one PING with a 2s timeout.
// The promise is resolved before jest enters the describe block because
// jest awaits the top-level `await` via the ESM transform; for CJS the
// pattern is to gate inside beforeAll and conditionally `it.skip` each
// test. We do the gate inside beforeAll for portability.

describe('cross-node chat fan-out (two-node harness)', () => {
  let harness = null;
  let redisAvailable = false;

  beforeAll(async () => {
    redisAvailable = await isRedisReachable(REDIS_URL);
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn(`[sample-chat-cross-node] SKIPPED — ${REDIS_SKIP_MESSAGE}`);
      return;
    }
    harness = await spawnTwoGatewayNodes({ redisUrl: REDIS_URL });
  });

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
  });

  it('node-A publish to chat:test-channel reaches a subscriber on node B', async () => {
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn('skipping (no Redis)');
      return;
    }
    const { nodeA, nodeB } = harness;
    // Use a unique channel per test run so a stray Redis entry from a
    // previous run can't pollute the assertion.
    const channel = `chat:test-channel-${Date.now()}`;
    const clientAId = 'sample-A-1';
    const clientBId = 'sample-B-1';

    // ---- Connect WS to node A and node B.
    const wsA = new WebSocket(`${nodeA.wsUrl}/?clientId=${clientAId}&userId=alice`);
    const wsB = new WebSocket(`${nodeB.wsUrl}/?clientId=${clientBId}&userId=bob`);
    await Promise.all([
      new Promise((resolve, reject) => {
        wsA.once('open', resolve);
        wsA.once('error', reject);
      }),
      new Promise((resolve, reject) => {
        wsB.once('open', resolve);
        wsB.once('error', reject);
      }),
    ]);

    // ---- Subscribe both clients to the channel via their node's
    // message router. We call the router directly rather than sending
    // a WS frame because the harness deliberately omits the inbound
    // frame validator — it's not the system-under-test for cross-node
    // semantics.
    const subA = await nodeA.messageRouter.subscribeToChannel(clientAId, channel);
    const subB = await nodeB.messageRouter.subscribeToChannel(clientBId, channel);
    expect(subA).toBe(true);
    expect(subB).toBe(true);

    // Give Redis pub/sub a tick to register both subscribers in
    // `websocket:channel:<ch>:nodes` and let node A's subscriber finish
    // wiring its handleChannelMessage handler.
    await new Promise((r) => setTimeout(r, 150));

    // ---- Promise that resolves when node B's WS receives our message.
    const received = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('client on node B did not receive the message within 5s'));
      }, 5_000);
      wsB.on('message', (raw) => {
        try {
          const frame = JSON.parse(raw.toString());
          // The router stamps `_meta` (seq / nodeId / timestamp) on
          // cross-node deliveries — see handleChannelMessage in
          // src/core/message-router.ts.
          if (frame && frame.type === 'channel_message' && frame.channel === channel) {
            clearTimeout(timer);
            resolve(frame);
          }
        } catch (_e) {
          // Ignore non-JSON frames (none expected, but be defensive).
        }
      });
    });

    // ---- Publish through node A's router. Use the canonical envelope
    // shape so handleChannelMessage on node B treats it as a routable
    // channel_message frame.
    const payload = {
      type: 'channel_message',
      channel,
      message: { text: 'hello from A', ts: Date.now() },
    };
    // Invalidate node A's cache so the first sendToChannel after
    // subscription doesn't read a stale "only myself" snapshot. In
    // production this is moot because subscribes happen far apart from
    // the first publish; the test is just compressing time.
    nodeA.nodeManager.invalidateChannelNodesCache(channel);

    await nodeA.messageRouter.sendToChannel(channel, payload, clientAId);

    const frame = await received;
    expect(frame.channel).toBe(channel);
    // The handleChannelMessage path attaches `_meta` with the source
    // nodeId — node A's id, not node B's. This is a useful invariant
    // because it also catches the "ECHO" failure mode where node A
    // accidentally delivers its own publish locally as if from node B.
    expect(frame._meta).toBeDefined();
    expect(frame._meta.nodeId).toBe(nodeA.nodeId);

    wsA.close();
    wsB.close();
  });
});
