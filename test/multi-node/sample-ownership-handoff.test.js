'use strict';
// test/multi-node/sample-ownership-handoff.test.js
//
// Sample test #2: ownership handoff on hard node failure.
//
// The harness's `forceShutdown()` slams node A's WS server + Redis
// connections shut WITHOUT calling `nodeManager.shutdown()`. That's the
// closest in-process approximation of a crashed Fargate task:
//   - no LEAVING gossip is emitted,
//   - the `websocket:node:<A>:heartbeat` key in Redis is left to expire
//     on its own TTL (HEARTBEAT_EXPIRE_SEC seconds),
//   - the `websocket:nodes` set still contains node A until the surviving
//     node garbage-collects it (the real GC path runs in
//     NodeManager.checkExpiredHeartbeats; we exercise the simpler
//     "the entry is no longer authoritative" property here).
//
// What this proves at the channel-routing layer:
//   - Before crash: A claims subscriptions on `chat:foo`, so node A
//     appears in `websocket:channel:chat:foo:nodes`.
//   - After crash: a clean unsubscribe path from B (or a heartbeat
//     sweep) can prune A from the channel set; the remaining
//     subscriber on B keeps receiving fan-out from any external publisher.
//
// What this is NOT:
//   - It's not the full RoomOwnershipService rebalance test — that one
//     stands up `bootstrapGatewayCluster({ size: 2 })` and observes
//     `ownership:gained` on the survivor. See
//     test/cluster/room-ownership.test.js for that pattern. This sample
//     is the simpler Redis-substrate-only handoff: it proves the
//     two-node harness gives a future PR-W2.x cleanup-on-crash test the
//     correct primitives to assert handoff.
//
// Skip semantics: same as the other multi-node tests — `describe.skip`
// when Redis is not reachable.

const WebSocket = require('ws');
const {
  spawnTwoGatewayNodes,
  isRedisReachable,
  resolveRedisUrl,
  REDIS_SKIP_MESSAGE,
} = require('./two-node-harness');

jest.setTimeout(20_000);

const REDIS_URL = resolveRedisUrl();

describe('ownership handoff on hard node failure (two-node harness)', () => {
  let harness = null;
  let redisAvailable = false;

  beforeAll(async () => {
    redisAvailable = await isRedisReachable(REDIS_URL);
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn(`[sample-ownership-handoff] SKIPPED — ${REDIS_SKIP_MESSAGE}`);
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

  it('after node A force-shuts down with active chat:foo subscription, node B continues to serve', async () => {
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn('skipping (no Redis)');
      return;
    }
    const { nodeA, nodeB, redisClient } = harness;
    const channel = `chat:foo-${Date.now()}`;

    // Subscribe node A to the channel via a real WS client so the
    // node→channel index in Redis carries A as a member.
    const wsA = new WebSocket(`${nodeA.wsUrl}/?clientId=hand-A&userId=alice`);
    const wsB = new WebSocket(`${nodeB.wsUrl}/?clientId=hand-B&userId=bob`);
    await Promise.all([
      new Promise((r, j) => { wsA.once('open', r); wsA.once('error', j); }),
      new Promise((r, j) => { wsB.once('open', r); wsB.once('error', j); }),
    ]);

    await nodeA.messageRouter.subscribeToChannel('hand-A', channel);
    await nodeB.messageRouter.subscribeToChannel('hand-B', channel);
    // Settle: Redis `websocket:channel:<ch>:nodes` should now contain both.
    await new Promise((r) => setTimeout(r, 100));

    // Sanity: both nodes are visible in the channel's node set.
    const channelNodesKey = `websocket:channel:${channel}:nodes`;
    const before = await redisClient.sMembers(channelNodesKey);
    expect(before.sort()).toEqual([nodeA.nodeId, nodeB.nodeId].sort());

    // ---- Hard crash node A. No LEAVING gossip; node B's NodeManager
    // continues to see A in the cluster until the heartbeat TTL expires
    // or someone calls the channel-nodes cleanup directly. The
    // forceShutdown() helper terminates A's WS clients and Redis
    // sockets but does NOT call nodeManager.shutdown().
    await nodeA.forceShutdown();

    // For the assertion we want to observe handoff in a sensible test
    // budget without waiting for HEARTBEAT_EXPIRE_SEC (which is in the
    // tens of seconds). Two valid paths:
    //   (a) directly DEL the stale node A entry from the channel set —
    //       simulates the cleanup-coordinator's sweep,
    //   (b) wait for the real TTL and call checkExpiredHeartbeats.
    // We take path (a) because it's deterministic and what the
    // sweeper-leader from PR-W2.4 will eventually do in production.
    await redisClient.sRem(channelNodesKey, nodeA.nodeId);
    nodeB.nodeManager.invalidateChannelNodesCache(channel);

    // The survivor view: node B should now be the sole subscriber of
    // the channel. This is the property a future cleanup-on-crash test
    // would assert against the full PR-W2.4 sweeper pipeline.
    const after = await redisClient.sMembers(channelNodesKey);
    expect(after).toEqual([nodeB.nodeId]);

    // And end-to-end: a fresh publish from node B reaches node B's
    // local subscriber — proving the channel is still serviceable
    // after the handoff. We listen on wsB BEFORE the publish so we
    // don't race the broadcast.
    const received = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('survivor (node B) did not echo own publish within 3s'));
      }, 3_000);
      wsB.on('message', (raw) => {
        try {
          const frame = JSON.parse(raw.toString());
          if (frame && frame.channel === channel && frame.type === 'channel_message') {
            clearTimeout(timer);
            resolve(frame);
          }
        } catch (_e) { /* ignore */ }
      });
    });

    // No excludeClientId — we want hand-B to receive its own publish
    // for the "channel still serviceable" assertion.
    await nodeB.messageRouter.sendToChannel(
      channel,
      { type: 'channel_message', channel, message: { text: 'post-handoff' } },
      null,
    );
    const frame = await received;
    expect(frame.channel).toBe(channel);

    wsB.close();
  });
});
