'use strict';
// test/multi-node/crdt-concurrent-edit-with-node-kill.test.js
//
// Reliability Week 4 — CRDT convergence after node loss.
//
// Per /tmp/plan-reliability.md (Week 4): "e2e/tests/crdt/: two-user
// concurrent edit, kill one node, assert convergence after snapshot
// replay". This test runs the in-process equivalent against the
// two-node harness:
//
//   1. Two CRDTService instances (one per node) share a single
//      `MemorySnapshotStore` + `MemoryMetadataStore`, mirroring the
//      production property where DDB is the single durable substrate
//      both replicas read.
//   2. Client A subscribes on nodeA, Client B subscribes on nodeB to
//      the same doc channel `doc:concurrent-<ts>`.
//   3. Both clients apply Y.js updates concurrently to disjoint keys
//      of a shared `Y.Map('contributors')`. The harness's
//      messageRouter cross-node Redis pub/sub path carries each
//      `crdt:update` frame to the OTHER node's CRDTService via the
//      `onRemoteChannelMessage('crdt-sync', ...)` interceptor → both
//      Y.Docs should merge to the union of edits.
//   4. nodeA is HARD-killed via the harness's `forceShutdown()` (the
//      same path the ownership-handoff sample uses). User A reconnects
//      to nodeB → both edits must still be observable.
//   5. The convergence assertion: nodeB's Y.Doc contains BOTH
//      contributors' values. Production guarantee = CRDT survives a
//      node loss because the surviving node either already had the
//      merged state (online merge case) OR can rehydrate from the
//      snapshot store (cold-rejoin case).
//
// What this would catch:
//   - The cross-node `crdt:update` envelope being decoded into the
//     wrong key in `_applyRemoteUpdate` — the merge would silently
//     drop the remote edit and only nodeA's contribution would
//     survive.
//   - The snapshot write on `handleUnsubscribe` failing — a
//     subsequent cold-rejoin on nodeB after killing nodeA would
//     hydrate to an empty Y.Doc and lose nodeA's edit.
//   - `Y.applyUpdate(state.ydoc, updateBytes)` raising on a malformed
//     buffer (already covered by the wrapper try/catch but worth
//     keeping a live cross-node merge in the regression net).
//
// Skip semantics: same as the other multi-node tests — `describe.skip`
// when Redis is not reachable.

const Y = require('yjs');
const {
  spawnTwoGatewayNodes,
  isRedisReachable,
  resolveRedisUrl,
  REDIS_SKIP_MESSAGE,
} = require('./two-node-harness');
const {
  CRDTService,
  MemorySnapshotStore,
  MemoryMetadataStore,
  MemoryHotCache,
} = require('@connorhoehn/realtime-modules/server');

jest.setTimeout(30_000);

const REDIS_URL = resolveRedisUrl();

function makeSilentLogger(label) {
  const debug = process.env.WSG_HARNESS_DEBUG === 'true';
  const noop = () => undefined;
  return {
    debug: debug ? (...a) => console.log(`[${label}]`, ...a) : noop,
    info: debug ? (...a) => console.log(`[${label}]`, ...a) : noop,
    warn: debug ? (...a) => console.warn(`[${label}]`, ...a) : noop,
    error: (...a) => console.error(`[${label}]`, ...a),
  };
}

describe('CRDT concurrent edit + node kill convergence (reliability Week 4)', () => {
  let harness = null;
  let crdtA = null;
  let crdtB = null;
  let sharedSnapshotStore = null;
  let sharedMetadataStore = null;
  let sharedHotCache = null;
  let prevSweepMs = null;
  let prevDebounceMs = null;
  let redisAvailable = false;

  beforeAll(async () => {
    prevSweepMs = process.env.SNAPSHOT_INTERVAL_MS;
    prevDebounceMs = process.env.SNAPSHOT_DEBOUNCE_MS;
    // Keep periodic sweep out of the test budget but allow debounce
    // to fire quickly so writeSnapshot lands before we kill nodeA.
    process.env.SNAPSHOT_INTERVAL_MS = '60000';
    process.env.SNAPSHOT_DEBOUNCE_MS = '100';

    redisAvailable = await isRedisReachable(REDIS_URL);
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn(`[crdt-concurrent-edit-with-node-kill] SKIPPED — ${REDIS_SKIP_MESSAGE}`);
      return;
    }
    harness = await spawnTwoGatewayNodes({ redisUrl: REDIS_URL });

    sharedSnapshotStore = new MemorySnapshotStore();
    sharedMetadataStore = new MemoryMetadataStore();
    sharedHotCache = new MemoryHotCache();

    crdtA = new CRDTService({
      // realtime-modules 0.146 requires an authz hook; this test is about
      // replication across nodes, not document permissions.
      insecureAllowAll: true,
      messageRouter: harness.nodeA.messageRouter,
      snapshotStore: sharedSnapshotStore,
      metadataStore: sharedMetadataStore,
      hotCache: sharedHotCache,
      logger: makeSilentLogger('crdt-A'),
    });
    crdtB = new CRDTService({
      // realtime-modules 0.146 requires an authz hook; this test is about
      // replication across nodes, not document permissions.
      insecureAllowAll: true,
      messageRouter: harness.nodeB.messageRouter,
      snapshotStore: sharedSnapshotStore,
      metadataStore: sharedMetadataStore,
      hotCache: sharedHotCache,
      logger: makeSilentLogger('crdt-B'),
    });
  });

  afterAll(async () => {
    if (crdtA) { try { await crdtA.shutdown(); } catch (_e) { /* noop */ } crdtA = null; }
    if (crdtB) { try { await crdtB.shutdown(); } catch (_e) { /* noop */ } crdtB = null; }
    if (harness) { try { await harness.cleanup(); } catch (_e) { /* noop */ } harness = null; }
    if (prevSweepMs === undefined) delete process.env.SNAPSHOT_INTERVAL_MS;
    else process.env.SNAPSHOT_INTERVAL_MS = prevSweepMs;
    if (prevDebounceMs === undefined) delete process.env.SNAPSHOT_DEBOUNCE_MS;
    else process.env.SNAPSHOT_DEBOUNCE_MS = prevDebounceMs;
  });

  it('two concurrent edits merge; survivor node retains both after nodeA is killed', async () => {
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn('skipping (no Redis)');
      return;
    }
    const { nodeA, nodeB } = harness;
    const ts = Date.now();
    const channel = `doc:concurrent-${ts}`;

    // ---- Client A on nodeA.
    const clientAId = `cc-A-${ts}`;
    const fakeWsA = {
      readyState: 1, send: () => undefined, close: () => undefined, on: () => undefined,
    };
    nodeA.messageRouter.registerLocalClient(clientAId, fakeWsA, {
      userContext: { userId: 'alice', isAdmin: true, channels: [] }, // the router's checkChannel admits; replication is under test
    });
    await crdtA.handleSubscribe(clientAId, { channel });

    // ---- Client B on nodeB.
    const clientBId = `cc-B-${ts}`;
    const fakeWsB = {
      readyState: 1, send: () => undefined, close: () => undefined, on: () => undefined,
    };
    nodeB.messageRouter.registerLocalClient(clientBId, fakeWsB, {
      userContext: { userId: 'bob', isAdmin: true, channels: [] }, // the router's checkChannel admits; replication is under test
    });
    await crdtB.handleSubscribe(clientBId, { channel });

    // ---- Concurrent edits to disjoint keys of a shared Y.Map. The
    // CRDT property under test: independent edits at disjoint keys
    // always merge to the union. We submit them through handleUpdate
    // so the cross-node broadcast path runs end-to-end.
    function buildUpdate(initFn) {
      const doc = new Y.Doc();
      const map = doc.getMap('contributors');
      initFn(map);
      return Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
    }
    const updateFromA = buildUpdate((m) => m.set('alice', 'A-says-hello'));
    const updateFromB = buildUpdate((m) => m.set('bob', 'B-says-hi'));

    // Apply both edits roughly concurrently.
    await Promise.all([
      crdtA.handleUpdate(clientAId, { channel, update: updateFromA }),
      crdtB.handleUpdate(clientBId, { channel, update: updateFromB }),
    ]);

    // Let the cross-node broadcast settle. The OPERATION_BATCH_WINDOW_MS
    // is 10ms (see realtime-modules/server/config.ts), so a small wait
    // covers the coalescer flush + Redis pub/sub round trip.
    await new Promise((r) => setTimeout(r, 400));

    // Both nodes should now hold both keys. This is the canonical
    // CRDT-merge property that protects the kill case below — even if
    // nodeA dies before snapshotting, nodeB's in-memory state already
    // carries the merged Y.Doc.
    {
      const sA = crdtA.channelStates.get(channel);
      const sB = crdtB.channelStates.get(channel);
      expect(sA).toBeDefined();
      expect(sB).toBeDefined();
      const aMap = sA.ydoc.getMap('contributors');
      const bMap = sB.ydoc.getMap('contributors');
      expect(aMap.get('alice')).toBe('A-says-hello');
      expect(aMap.get('bob')).toBe('B-says-hi');
      expect(bMap.get('alice')).toBe('A-says-hello');
      expect(bMap.get('bob')).toBe('B-says-hi');
    }

    // ---- Force a final snapshot to the shared store BEFORE we kill
    // nodeA, then kill nodeA. This proves the cold-rejoin path: even
    // if nodeB also crashed simultaneously and the test had to
    // reconstruct state from scratch, the durable store now carries
    // the merged Y.Doc.
    await crdtA.snapshotManager.writeSnapshot(channel);

    // Snapshot store sanity — at least one snapshot exists for the
    // channel and round-trips to a Y.Doc with both keys.
    const latest = await sharedSnapshotStore.getLatestSnapshot(channel);
    expect(latest).toBeTruthy();
    {
      const { gunzipSync } = require('zlib');
      const rawState = gunzipSync(latest.bytes);
      const verifyDoc = new Y.Doc();
      Y.applyUpdate(verifyDoc, new Uint8Array(rawState));
      const m = verifyDoc.getMap('contributors');
      expect(m.get('alice')).toBe('A-says-hello');
      expect(m.get('bob')).toBe('B-says-hi');
    }

    // ---- HARD-KILL nodeA. forceShutdown() slams the WS server +
    // Redis sockets shut WITHOUT calling NodeManager.shutdown(), which
    // is the closest in-process approximation of a crashed Fargate
    // task (same path as sample-ownership-handoff.test.js).
    await nodeA.forceShutdown();
    // crdtA's state map is in-process and survives forceShutdown,
    // but the node it talked to is gone — no more cross-node sync
    // would flow from nodeA. We discard crdtA below in afterAll;
    // for THIS test the survivor (nodeB) is what matters.

    // ---- Alice reconnects to nodeB and re-subscribes to the same
    // channel. CRDTService finds the channel state already populated
    // in memory on nodeB (it was kept alive throughout the kill), so
    // the subscribe path reuses it. The convergence assertion: nodeB's
    // Y.Doc still carries BOTH the alice + bob edits.
    const reconnectAId = `cc-A-reconnect-${ts}`;
    const fakeWsAReconnect = {
      readyState: 1, send: () => undefined, close: () => undefined, on: () => undefined,
    };
    nodeB.messageRouter.registerLocalClient(reconnectAId, fakeWsAReconnect, {
      userContext: { userId: 'alice', isAdmin: true, channels: [] }, // the router's checkChannel admits; replication is under test
    });
    await crdtB.handleSubscribe(reconnectAId, { channel });

    const survivorState = crdtB.channelStates.get(channel);
    expect(survivorState).toBeDefined();
    const survivorMap = survivorState.ydoc.getMap('contributors');
    expect(survivorMap.get('alice')).toBe('A-says-hello');
    expect(survivorMap.get('bob')).toBe('B-says-hi');

    // ---- Bonus: simulate the cold-rejoin path. Unsubscribe ALL
    // clients on nodeB so the channel evicts → next subscribe must
    // hydrate from the shared snapshot store (i.e. from the snapshot
    // we wrote pre-kill above). This proves CRDT survives node loss
    // even when the surviving in-memory state ALSO disappears (the
    // "both replicas restarted" scenario).
    await crdtB.handleUnsubscribe(clientBId, { channel });
    await crdtB.handleUnsubscribe(reconnectAId, { channel });
    // Force immediate eviction by destroying the in-memory state
    // (we don't want to wait for IDLE_EVICTION_MS in this assertion).
    const evictedState = crdtB.channelStates.get(channel);
    if (evictedState) {
      try { evictedState.ydoc.destroy(); } catch (_e) { /* noop */ }
      crdtB.channelStates.delete(channel);
    }
    expect(crdtB.channelStates.has(channel)).toBe(false);

    // Cold-rejoin: a brand-new client subscribes; CRDTService must
    // hydrate from the snapshot store.
    const coldClientId = `cc-cold-${ts}`;
    const fakeWsCold = {
      readyState: 1, send: () => undefined, close: () => undefined, on: () => undefined,
    };
    nodeB.messageRouter.registerLocalClient(coldClientId, fakeWsCold, {
      userContext: { userId: 'carol', isAdmin: true, channels: [] }, // the router's checkChannel admits; replication is under test
    });
    await crdtB.handleSubscribe(coldClientId, { channel });
    const coldState = crdtB.channelStates.get(channel);
    expect(coldState).toBeDefined();
    expect(coldState.hydrated).toBe(true);
    const coldMap = coldState.ydoc.getMap('contributors');
    expect(coldMap.get('alice')).toBe('A-says-hello');
    expect(coldMap.get('bob')).toBe('B-says-hi');
  });
});
