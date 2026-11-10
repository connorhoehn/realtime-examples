'use strict';
// test/multi-node/call-cross-node-integration.test.js
//
// HARNESS-BASED multi-node CALL lifecycle integration test.
//
// Validates PR-W2.1 (CallStateStore Redis migration + handleCrossNodeDeparted
// fix) END-TO-END against a real two-in-process-node harness sharing a
// real Redis substrate. The unit-level sibling `call-cross-node.test.ts`
// exercises the same paths against an InMemoryCallStateStore + fake bus;
// this file is the integration counterpart — it stands up:
//
//   - Real GatewayNode pair via `spawnTwoGatewayNodes` (real Redis, real
//     NodeManager, real MessageRouter with cross-node direct-message
//     pub/sub on `websocket:direct:<nodeId>`).
//   - Real WebSocket clients connected via `new WebSocket(node.wsUrl)`.
//   - Real `RedisCallStateStore` (one per node, sharing the substrate).
//   - Real `call:client-departed` cross-node pub/sub bridge backed by
//     each node's raw redis publisher + subscriber pair (matches the
//     CallCrossNodePubSub contract).
//
// What this catches that the unit test cannot:
//   - RedisCallStateStore key-schema drift (HSET vs HSETNX, SET TTLs).
//   - MessageRouter cross-node `getClientsByUserId` resolving the Redis
//     `websocket:user:<u>:clients` hash and returning the right peer
//     node id.
//   - The actual Redis pub/sub round-trip on `wsg.direct.<node>` so the
//     peer node's `handleDirectMessage` decodes the envelope and
//     delivers to the real WS socket.
//   - PR-W2.1's `handleCrossNodeDeparted` reading
//     `stateStore.getCallsForClient(departedClientId)` from Redis
//     (rather than the local Map) when the origin's local cache is
//     cold — proving the fix end-to-end.
//
// Skip semantics: matches every other multi-node harness test — when
// Redis is not reachable the whole describe block skips with a clear
// console.warn pointing the operator at REDIS_URL / docker run redis.

const WebSocket = require('ws');
const {
  spawnTwoGatewayNodes,
  isRedisReachable,
  resolveRedisUrl,
  REDIS_SKIP_MESSAGE,
} = require('./two-node-harness');

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CallService } = require('../../src/realtime-fanout/call/CallService');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { RedisCallStateStore } = require('../../src/realtime-fanout/call/CallStateStore');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { createClient } = require('redis');

jest.setTimeout(30_000);

const REDIS_URL = resolveRedisUrl();

const CROSS_NODE_DEPARTED_TOPIC = 'call:client-departed';

const silentLogger = {
  debug() { /* */ },
  info() { /* */ },
  // Surfaced under WSG_HARNESS_DEBUG: this is where a dropped invite says so
  // ("findClientsForUsers dropped N non-OPEN local client(s)"), which is the
  // only visible trace when fan-out silently plans zero recipients.
  warn(...args) { if (process.env.WSG_HARNESS_DEBUG === 'true') console.warn('[call-svc]', ...args); },
  error(...args) { if (process.env.WSG_HARNESS_DEBUG === 'true') console.error('[call-svc]', ...args); },
};

// ----------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------

/**
 * Collect WS frames into an array and expose a wait-for-predicate helper.
 * Mirrors the pattern used by the sample chat cross-node test (one
 * resolver per assertion) but lets us re-use the same socket across
 * multiple assertions inside a single test.
 */
function makeFrameWaiter(ws) {
  const frames = [];
  const waiters = [];
  ws.on('message', (raw) => {
    let frame;
    try { frame = JSON.parse(raw.toString()); } catch (_e) { return; }
    frames.push(frame);
    // Fire any pending waiters whose predicate now matches; remove the
    // satisfied ones from the list.
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const w = waiters[i];
      if (w.predicate(frame)) {
        clearTimeout(w.timer);
        waiters.splice(i, 1);
        w.resolve(frame);
      }
    }
  });
  return {
    frames,
    waitFor(predicate, { timeoutMs = 5_000, label = 'frame' } = {}) {
      // Fast-path: maybe the frame already arrived before we started waiting.
      const match = frames.find(predicate);
      if (match) return Promise.resolve(match);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          // Drop the waiter so a late frame doesn't trigger a stale resolve.
          const idx = waiters.findIndex((w) => w.resolve === resolve);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error(`timeout waiting for ${label} after ${timeoutMs}ms (got ${frames.length} frame(s))`));
        }, timeoutMs);
        waiters.push({ predicate, resolve, timer });
      });
    },
  };
}

/**
 * Build a CallCrossNodePubSub adapter backed by raw redis publisher +
 * subscriber clients. Matches the contract in src/realtime-fanout/call/types.ts
 * (publish + subscribe → unsubscribe fn). One pair per node so the two
 * services have independent subscribers; both publish on the same topic
 * so a departed event from node A is received by node B's CallService.
 *
 * Note we deliberately do NOT share the harness's MessageRouter Redis
 * subscriber — that client is in subscribe-only mode for the
 * `websocket:direct:<node>` topic. Mixing topics on one client works but
 * cross-coupling test failures back to harness state would be opaque, so
 * we open a dedicated subscriber for the call topic.
 */
async function makeCallCrossNodePubSub(redisUrl) {
  const pub = createClient({ url: redisUrl });
  const sub = createClient({ url: redisUrl });
  pub.on('error', () => undefined);
  sub.on('error', () => undefined);
  await pub.connect();
  await sub.connect();
  const handlers = new Set();
  const adapter = {
    async publish(topic, payload) {
      try { await pub.publish(topic, payload); } catch (_e) { /* best-effort */ }
    },
    subscribe(topic, handler) {
      const wrapped = (message) => {
        try { handler(message); } catch (_e) { /* */ }
      };
      // node-redis v4 client.subscribe is async; we kick it off but
      // don't block (the CallCrossNodePubSub contract is sync-subscribe).
      void sub.subscribe(topic, wrapped);
      handlers.add({ topic, wrapped });
      return () => {
        for (const h of handlers) {
          if (h.topic === topic && h.wrapped === wrapped) {
            handlers.delete(h);
            void sub.unsubscribe(topic, wrapped);
            break;
          }
        }
      };
    },
  };
  adapter._dispose = async () => {
    try { await sub.unsubscribe(); } catch (_e) { /* */ }
    try { await sub.quit(); } catch (_e) { /* */ }
    try { await pub.quit(); } catch (_e) { /* */ }
  };
  return adapter;
}

// ----------------------------------------------------------------------
// describe block — gated on Redis reachability.
// ----------------------------------------------------------------------

describe('call cross-node integration (two-node harness + real RedisCallStateStore)', () => {
  let harness = null;
  let redisAvailable = false;
  let pubsubA = null;
  let pubsubB = null;
  let serviceA = null;
  let serviceB = null;
  let storeA = null;
  let storeB = null;

  beforeAll(async () => {
    redisAvailable = await isRedisReachable(REDIS_URL);
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn(`[call-cross-node-integration] SKIPPED — ${REDIS_SKIP_MESSAGE}`);
      return;
    }
    harness = await spawnTwoGatewayNodes({ redisUrl: REDIS_URL });

    // One Redis-backed CallStateStore per node, sharing the substrate
    // through the per-node redisPublisher the harness already wired.
    // Matches server.ts wiring (`new RedisCallStateStore(this.redisPublisher)`).
    storeA = new RedisCallStateStore(harness.nodeA.redisPublisher);
    storeB = new RedisCallStateStore(harness.nodeB.redisPublisher);

    // Cross-node `call:client-departed` adapters — one per node so each
    // CallService has its own subscribe handle (matches production where
    // each pod has its own RedisPubSubManager). Publishes from node A
    // travel through Redis to node B's subscriber, and vice-versa.
    pubsubA = await makeCallCrossNodePubSub(REDIS_URL);
    pubsubB = await makeCallCrossNodePubSub(REDIS_URL);

    // rejoinGraceMs: 0 — same opt-in the unit sibling took in b758946a. The
    // rejoin grace defers the synthetic `ended` by 30s, which is the very
    // fan-out this test exists to verify; grace behavior has its own suite in
    // realtime-modules. Without it the caller-disconnect step just waits out
    // its timeout.
    serviceA = new CallService({ insecureAllowAll: true,
      rejoinGraceMs: 0,
      messageRouter: harness.nodeA.messageRouter,
      logger: silentLogger,
      stateStore: storeA,
      crossNodePubSub: pubsubA,
    });
    serviceB = new CallService({ insecureAllowAll: true,
      rejoinGraceMs: 0,
      messageRouter: harness.nodeB.messageRouter,
      logger: silentLogger,
      stateStore: storeB,
      crossNodePubSub: pubsubB,
    });

    // Redis SUBSCRIBE is asynchronous even though our adapter signature
    // is sync. Give both subscribers a tick to install their handlers
    // before any test publishes — otherwise the FIRST published payload
    // can land before SUBSCRIBE completes and is silently dropped.
    await new Promise((r) => setTimeout(r, 200));
  });

  afterAll(async () => {
    try { if (serviceA) await serviceA.dispose(); } catch (_e) { /* */ }
    try { if (serviceB) await serviceB.dispose(); } catch (_e) { /* */ }
    try { if (pubsubA) await pubsubA._dispose(); } catch (_e) { /* */ }
    try { if (pubsubB) await pubsubB._dispose(); } catch (_e) { /* */ }
    if (harness) { await harness.cleanup(); harness = null; }
  });

  it('invite → accepted → caller-disconnect: full cross-node lifecycle via real Redis', async () => {
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn('skipping (no Redis)');
      return;
    }
    const callId = `c-int-${Date.now()}`;
    const lobbyName = `lobby-int-${Date.now()}`;
    const aliceClientId = `int-alice-${Date.now()}`;
    const bobClientId = `int-bob-${Date.now()}`;

    // ---- 1) Connect Alice to node A, Bob to node B. The harness's
    //         WSS connection handler picks up clientId + userId from the
    //         query string and calls registerLocalClient, which writes
    //         the userId → clientId index into Redis.
    const wsA = new WebSocket(`${harness.nodeA.wsUrl}/?clientId=${aliceClientId}&userId=u-alice`);
    const wsB = new WebSocket(`${harness.nodeB.wsUrl}/?clientId=${bobClientId}&userId=u-bob`);
    await Promise.all([
      new Promise((resolve, reject) => { wsA.once('open', resolve); wsA.once('error', reject); }),
      new Promise((resolve, reject) => { wsB.once('open', resolve); wsB.once('error', reject); }),
    ]);

    const waiterA = makeFrameWaiter(wsA);
    const waiterB = makeFrameWaiter(wsB);

    // Let the user-index write + cross-node mirror settle so node A's
    // getClientsByUserId(['u-bob']) sees Bob's clientId on node B.
    await new Promise((r) => setTimeout(r, 200));

    // Sanity: node A's router should resolve Bob as a peer-node client.
    const matches = await harness.nodeA.messageRouter.getClientsByUserId(['u-bob'], aliceClientId);
    const bobMatch = matches.find((m) => m.clientId === bobClientId);
    expect(bobMatch).toBeDefined();
    expect(bobMatch.nodeId).toBe(harness.nodeB.nodeId);

    // ---- 2) Alice invites Bob from node A. CallService resolves Bob's
    //         clientId via the Redis userId index, then sendToClient
    //         publishes on websocket:direct:<nodeB> which node B's
    //         MessageRouter subscribed to at construction time. The
    //         peer's handleDirectMessage decodes the envelope and
    //         delivers to wsB.
    await serviceA.handleCallEvent(aliceClientId, 'invite', {
      callId,
      lobbyName,
      callerId: 'u-alice',
      targetUserIds: ['u-bob'],
    });

    const inviteFrame = await waiterB.waitFor(
      (f) => f && f.type === 'call' && f.action === 'invite' && f.data && f.data.callId === callId,
      { timeoutMs: 7_000, label: 'invite frame on Bob' },
    );
    expect(inviteFrame.data.lobbyName).toBe(lobbyName);
    expect(inviteFrame.data.callerId).toBe('u-alice');

    // RedisCallStateStore mirror visibility from node B's view — proves
    // the write-through path landed in shared Redis, not just node A's
    // local Map. Node B's store reads the same `call:<id>` hash.
    const viewFromB = await storeB.getCall(callId);
    expect(viewFromB).not.toBeNull();
    expect(viewFromB.callerId).toBe('u-alice');
    expect(viewFromB.lobbyName).toBe(lobbyName);
    expect(viewFromB.participantClientIds).toContain(aliceClientId);

    // ---- 3) Bob accepts from node B. Same routing path in reverse —
    //         the accepted envelope rides direct-message pub/sub back to
    //         node A.
    await serviceB.handleCallEvent(bobClientId, 'accepted', {
      callId,
      callerId: 'u-bob',
      targetUserIds: ['u-alice'],
    });

    const acceptedFrame = await waiterA.waitFor(
      (f) => f && f.type === 'call' && f.action === 'accepted' && f.data && f.data.callId === callId,
      { timeoutMs: 7_000, label: 'accepted frame on Alice' },
    );
    expect(acceptedFrame.data.callerId).toBe('u-bob');

    // After accept, node B's participantClientIds set should now contain
    // Bob too (via stateStore.registerParticipant write-through).
    const viewAfterAccept = await storeA.getCall(callId);
    expect(viewAfterAccept).not.toBeNull();
    expect(viewAfterAccept.participantClientIds).toEqual(
      expect.arrayContaining([aliceClientId, bobClientId]),
    );

    // ---- 4) Alice disconnects. The harness's ws.on('close') wires
    //         MessageRouter.unregisterLocalClient but NOT
    //         CallService.handleDisconnect (the gateway server does the
    //         latter at the higher level via the per-service shutdown
    //         hook). Drive it explicitly so we exercise the PR-W2.1
    //         handleCrossNodeDeparted fix end-to-end.
    wsA.close();
    await new Promise((r) => setTimeout(r, 100));
    await serviceA.handleDisconnect(aliceClientId);

    // Cross-node `call:client-departed` lands on node B; service B
    // resolves the call via Redis stateStore.getCallsForClient(alice) +
    // stateStore.getCall(callId), then fires synthetic `ended` to Bob.
    // Allow generous slack for the Redis publish round-trip + the
    // multi-await handleCrossNodeDeparted chain.
    const endedFrame = await waiterB.waitFor(
      (f) => f && f.type === 'call' && f.action === 'ended' && f.data && f.data.callId === callId,
      { timeoutMs: 8_000, label: 'cross-node synthetic ended on Bob' },
    );
    expect(endedFrame.data.reason).toBe('peer-disconnected');

    // Cleanup the second socket. (afterAll handles harness teardown.)
    try { wsB.close(); } catch (_e) { /* */ }
  });
});
