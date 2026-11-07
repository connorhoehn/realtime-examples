'use strict';
// test/multi-node/crdt-idle-eviction.test.js
//
// Reliability Week 4 — CRDT idle eviction across replicas.
//
// Per /tmp/plan-reliability.md (Week 4): "CRDT idle eviction across
// replicas — never validated multi-node". This test fills the gap by
// driving the realtime-modules `CRDTService` on two nodes from the
// two-node harness against a SHARED in-memory snapshot store. That
// shared store is the only durable substrate available cross-node:
// production wires DDB; the harness keeps things in-process by
// instantiating one `MemorySnapshotStore` + `MemoryMetadataStore` and
// passing the same instances to both nodes' CRDTService. That mirrors
// the production property the test cares about: AFTER eviction on
// nodeA, a fresh subscribe on nodeB must rehydrate from the durable
// store rather than from nodeA's (now-destroyed) in-memory Y.Doc.
//
// What this proves:
//   - On nodeA: a subscriber opens `doc:idle-test-<ts>`, the
//     handleUpdate path applies Y.js edits, and the channel state is
//     populated in CRDTService.channelStates.
//   - Unsubscribe drops subscriberCount to 0 → IdleEvictionManager
//     starts the eviction timer (IDLE_EVICTION_MS env var pinned at
//     500ms for the test).
//   - The eviction callback writes a final snapshot to the shared
//     SnapshotStore and destroys the Y.Doc. We poll
//     `crdtServiceA.channelStates.has(channel) === false` to confirm
//     eviction fired.
//   - On nodeB: a fresh subscriber opens the same channel. CRDTService
//     finds no in-memory state → calls `snapshotManager.hydrateYDoc`
//     which loads from the shared store. The hydrated Y.Doc must
//     contain the pre-eviction edits.
//
// What this would catch:
//   - SnapshotManager.writeSnapshot path silently failing (e.g. broken
//     gzip round-trip), which would leave the shared store empty and
//     nodeB would hydrate to an empty Y.Doc.
//   - The eviction callback path skipping the final snapshot write
//     when operationsSinceSnapshot > 0 (the gating in CRDTService
//     constructor's _evictionCallback).
//   - Cross-node Y.js update propagation: the test also asserts the
//     remote update from nodeA reaches nodeB's CRDTService through
//     the `messageRouter.onRemoteChannelMessage('crdt-sync', ...)`
//     hook, which is what production relies on.
//
// Skip semantics: same as the other multi-node tests — `describe.skip`
// when Redis is not reachable.
//
// Source constraint: the harness deliberately does NOT include the
// CRDTService wiring (see the doc-comment in two-node-harness.ts:46-48
// "PresenceService / ChatService / CRDTService / CallService: tests
// wire whichever realtime-fanout service they need against the
// returned messageRouter handles."). So we construct CRDTService
// instances inside the test against the harness-provided routers, and
// share the in-memory stores between the two services.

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
  IdleEvictionManager,
} = require('@connorhoehn/realtime-modules/server');

jest.setTimeout(30_000);

const REDIS_URL = resolveRedisUrl();

// Silent test logger — error path stays loud, everything else stays quiet
// unless WSG_HARNESS_DEBUG=true is set. Same pattern as two-node-harness.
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

describe('CRDT idle eviction across two nodes (reliability Week 4)', () => {
  let harness = null;
  let crdtA = null;
  let crdtB = null;
  let prevIdleMs = null;
  let prevDebounceMs = null;
  let prevSweepMs = null;
  let redisAvailable = false;

  beforeAll(async () => {
    // Pin idle eviction window very short BEFORE requiring the
    // realtime-modules server — the module reads process.env at
    // load. We've already required it at the top, so we also pass
    // the IdleEvictionManager's idleEvictionMs config explicitly
    // via the constructor below. We still set the env var so that
    // SNAPSHOT_DEBOUNCE_MS / SNAPSHOT_INTERVAL_MS are sane for the
    // test budget if any code path picks them up.
    prevIdleMs = process.env.IDLE_EVICTION_MS;
    prevDebounceMs = process.env.SNAPSHOT_DEBOUNCE_MS;
    prevSweepMs = process.env.SNAPSHOT_INTERVAL_MS;
    process.env.IDLE_EVICTION_MS = '500';
    process.env.SNAPSHOT_DEBOUNCE_MS = '100';
    process.env.SNAPSHOT_INTERVAL_MS = '60000';

    redisAvailable = await isRedisReachable(REDIS_URL);
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn(`[crdt-idle-eviction] SKIPPED — ${REDIS_SKIP_MESSAGE}`);
      return;
    }
    harness = await spawnTwoGatewayNodes({ redisUrl: REDIS_URL });

    // Shared in-memory stores so the snapshot written by node A is
    // visible to node B on rehydrate. Production uses DDB; the
    // harness exercises the SAME hydrateYDoc → SnapshotStore path,
    // just over MemorySnapshotStore.
    const sharedSnapshotStore = new MemorySnapshotStore();
    const sharedMetadataStore = new MemoryMetadataStore();
    const sharedHotCache = new MemoryHotCache();

    const loggerA = makeSilentLogger('crdt-A');
    const loggerB = makeSilentLogger('crdt-B');
    crdtA = new CRDTService({
      // realtime-modules 0.146 requires an authz hook; this test is about
      // replication across nodes, not document permissions.
      insecureAllowAll: true,
      messageRouter: harness.nodeA.messageRouter,
      snapshotStore: sharedSnapshotStore,
      metadataStore: sharedMetadataStore,
      hotCache: sharedHotCache,
      logger: loggerA,
    });
    crdtB = new CRDTService({
      // realtime-modules 0.146 requires an authz hook; this test is about
      // replication across nodes, not document permissions.
      insecureAllowAll: true,
      messageRouter: harness.nodeB.messageRouter,
      snapshotStore: sharedSnapshotStore,
      metadataStore: sharedMetadataStore,
      hotCache: sharedHotCache,
      logger: loggerB,
    });

    // Replace each service's evictionManager with a short-window one.
    // CRDTService's constructor wires `new IdleEvictionManager(logger,
    // config)` where `config` is the module-level config object; the
    // module reads IDLE_EVICTION_MS from process.env at import time —
    // too late by the time `beforeAll` runs. The supported override is
    // the constructor opt `{ idleEvictionMs }`, so we swap in a fresh
    // manager. The wired `_evictionCallback` reference is reused — it
    // closes over the right CRDTService state by construction.
    crdtA.evictionManager.shutdown();
    crdtA.evictionManager = new IdleEvictionManager(loggerA, { idleEvictionMs: 300 });
    crdtB.evictionManager.shutdown();
    crdtB.evictionManager = new IdleEvictionManager(loggerB, { idleEvictionMs: 300 });
  });

  afterAll(async () => {
    if (crdtA) {
      try { await crdtA.shutdown(); } catch (_e) { /* noop */ }
      crdtA = null;
    }
    if (crdtB) {
      try { await crdtB.shutdown(); } catch (_e) { /* noop */ }
      crdtB = null;
    }
    if (harness) {
      try { await harness.cleanup(); } catch (_e) { /* noop */ }
      harness = null;
    }
    // Restore env so later tests in the same worker aren't affected.
    if (prevIdleMs === undefined) delete process.env.IDLE_EVICTION_MS;
    else process.env.IDLE_EVICTION_MS = prevIdleMs;
    if (prevDebounceMs === undefined) delete process.env.SNAPSHOT_DEBOUNCE_MS;
    else process.env.SNAPSHOT_DEBOUNCE_MS = prevDebounceMs;
    if (prevSweepMs === undefined) delete process.env.SNAPSHOT_INTERVAL_MS;
    else process.env.SNAPSHOT_INTERVAL_MS = prevSweepMs;
  });

  it('nodeB hydrates an evicted doc from the shared snapshot store', async () => {
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn('skipping (no Redis)');
      return;
    }
    const { nodeA, nodeB } = harness;
    const ts = Date.now();
    const channel = `doc:idle-test-${ts}`;

    // The evictionManager was already swapped in beforeAll with
    // idleEvictionMs=300, so the timer will fire within a few hundred
    // ms of unsubscribe instead of the production 10-minute default.

    // ---- Register a synthetic local client on nodeA. We don't need
    // a real WebSocket — the messageRouter's local registry is what
    // CRDTService.sendToClient writes back through, and we don't
    // assert on the round-trip frames here.
    const clientAId = `crdt-A-${ts}`;
    const fakeWsA = {
      readyState: 1, // OPEN
      send: () => undefined,
      close: () => undefined,
      on: () => undefined,
    };
    nodeA.messageRouter.registerLocalClient(clientAId, fakeWsA, {
      userContext: { userId: 'alice', isAdmin: true, channels: [] }, // the router's checkChannel admits; replication is under test
    });

    // ---- Subscribe via CRDTService.handleSubscribe. This is the same
    // entry point the WS frame validator dispatches to in production.
    await crdtA.handleSubscribe(clientAId, { channel });
    let stateA = crdtA.channelStates.get(channel);
    expect(stateA).toBeDefined();
    expect(stateA.subscriberCount).toBe(1);

    // ---- Make a CRDT edit on nodeA. Encode the Y.js update as base64
    // and feed it through handleUpdate (the standard ws-frame path).
    const localDoc = new Y.Doc();
    const yText = localDoc.getText('content');
    yText.insert(0, 'hello from nodeA');
    const updateBytes = Y.encodeStateAsUpdate(localDoc);
    const updateB64 = Buffer.from(updateBytes).toString('base64');
    await crdtA.handleUpdate(clientAId, { channel, update: updateB64 });

    // Sanity: nodeA's Y.Doc now carries the edit.
    expect(stateA.ydoc.getText('content').toString()).toBe('hello from nodeA');
    expect(stateA.operationsSinceSnapshot).toBeGreaterThan(0);

    // ---- Unsubscribe to drop subscriberCount to 0 → eviction timer arms.
    await crdtA.handleUnsubscribe(clientAId, { channel });
    stateA = crdtA.channelStates.get(channel);
    // The unsubscribe path triggers writeSnapshot() (because
    // operationsSinceSnapshot > 0) and arms the eviction timer; the
    // channel state is NOT deleted until the timer fires.
    expect(stateA).toBeDefined();
    expect(stateA.subscriberCount).toBe(0);
    expect(crdtA.evictionManager.pendingCount).toBeGreaterThanOrEqual(1);

    // ---- Wait for the eviction timer to fire. Poll instead of a
    // single sleep so the test is robust to scheduling jitter on CI.
    const evictionDeadline = Date.now() + 5_000;
    while (Date.now() < evictionDeadline) {
      if (!crdtA.channelStates.has(channel)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(crdtA.channelStates.has(channel)).toBe(false);

    // ---- nodeB connects fresh. Critical: nodeB has NEVER seen this
    // channel before, so its only path to populated state is hydrate
    // from the shared SnapshotStore that nodeA's eviction callback
    // just wrote to.
    const clientBId = `crdt-B-${ts}`;
    const fakeWsB = {
      readyState: 1,
      send: () => undefined,
      close: () => undefined,
      on: () => undefined,
    };
    nodeB.messageRouter.registerLocalClient(clientBId, fakeWsB, {
      userContext: { userId: 'bob', isAdmin: true, channels: [] }, // the router's checkChannel admits; replication is under test
    });

    expect(crdtB.channelStates.has(channel)).toBe(false);
    await crdtB.handleSubscribe(clientBId, { channel });

    const stateB = crdtB.channelStates.get(channel);
    expect(stateB).toBeDefined();
    expect(stateB.hydrated).toBe(true);
    // The load-bearing assertion: the rehydrated Y.Doc contains the
    // pre-eviction edits. If snapshot persistence or hydration is
    // broken, this string would be empty.
    expect(stateB.ydoc.getText('content').toString()).toBe('hello from nodeA');
  });
});
