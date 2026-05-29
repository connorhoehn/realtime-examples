'use strict';
// test/multi-node/presence-cross-node-integration.test.js
//
// PR-W2.3 follow-up — real-Redis, real-WS integration test for the
// presence authoritative-reads default flip (commit 6875f93, 2026-05-28).
//
// What this proves end-to-end
// ---------------------------
//  - Two in-process gateway nodes (spawned via two-node-harness.ts) share
//    a single Redis substrate AND a single in-process EntityRegistry-
//    shaped store wired into each node's PresenceService as the shadow-
//    write target. Production wires a CRDT-replicated EntityRegistry per
//    node; here we collapse that to a shared in-process Map because the
//    test is asserting cross-node READ semantics (authoritative-reads),
//    not full CRDT replication.
//  - A real WebSocket client connects to node A, registers presence on
//    `channel:test` via PresenceService.handleSetPresence (driven by the
//    test, the same way the harness's chat sample drives subscribeToChannel
//    directly — the harness omits the inbound frame dispatcher).
//  - A real WebSocket client connects to node B, queries presence via
//    PresenceService.handleGetPresence, and receives the cross-node
//    roster including the node-A client over its actual WS connection.
//  - The reverse case (clientB → clientA) is also covered.
//  - Disconnecting a client triggers presence release through the shadow-
//    write release path; a follow-up query on the peer node observes the
//    cleared roster cluster-wide.
//
// Why this is orthogonal to test/services/presence-cross-node-delta.test.js
// ------------------------------------------------------------------------
// The `presence-cross-node-delta` test mocks the messageRouter entirely
// and pulls reply frames off a sent-array. THIS test runs the real
// MessageRouter, real ws.Server, real Redis pub/sub fan-out, and assertions
// flow through actual JSON.parse'd WS frames. It catches integration drift
// (sendToClient → ws.send wiring, ws.Server close semantics, registry-
// write timing under real-network jitter) that the unit test cannot.
//
// What we deliberately DON'T do
// -----------------------------
//  - We don't set WSG_PRESENCE_REGISTRY_AUTHORITATIVE explicitly anywhere.
//    The whole point is to validate the default-ON flip from W2.3.
//  - We don't fork the harness — we wire PresenceService on top of the
//    nodes returned by spawnTwoGatewayNodes.

const WebSocket = require('ws');
const {
  spawnTwoGatewayNodes,
  isRedisReachable,
  resolveRedisUrl,
  REDIS_SKIP_MESSAGE,
} = require('./two-node-harness');

// Pre-empt the gateway's metrics + authz singletons so we don't pull a
// distributed-core metrics pipeline into this test process. The presence
// service emits action + shadow counters; in this test we don't care.
jest.mock('../../src/observability/metrics', () => ({
  recordPresenceShadow: jest.fn(),
  recordPresenceAction: jest.fn(),
  recordCleanupSkipped: jest.fn(),
}));
jest.mock('../../src/realtime-fanout/authz-interceptor', () => ({
  enforceChannelPermission: jest.fn().mockReturnValue(true),
  AuthzError: class AuthzError extends Error {},
}));

const PresenceService = require('../../src/realtime-fanout/presence-service');

jest.setTimeout(30_000);

// ---------------------------------------------------------------------------
// Shared cross-node registry stub.
//
// EntityRegistry-shaped (proposeEntity / updateEntity / releaseEntity /
// getEntity / getEntitiesByPrefix). Both PresenceService instances point
// at the SAME instance so writes from either node are visible to the
// other on read — modelling the cross-pod CRDT registry without standing
// up a real DC cluster.
// ---------------------------------------------------------------------------

function makeSharedRegistry() {
  const entries = new Map();
  return {
    async proposeEntity(entityId, metadata, _opts) {
      if (entries.has(entityId)) {
        const err = new Error(`Entity ${entityId} already exists`);
        err.name = 'EntityAlreadyExistsError';
        throw err;
      }
      entries.set(entityId, {
        entityId,
        metadata: { ...metadata },
        lastUpdated: Date.now(),
      });
    },
    async updateEntity(entityId, metadata, _opts) {
      const prev = entries.get(entityId);
      entries.set(entityId, {
        entityId,
        metadata: { ...(prev && prev.metadata), ...metadata },
        lastUpdated: Date.now(),
      });
    },
    async releaseEntity(entityId) { entries.delete(entityId); },
    getEntity(entityId) { return entries.get(entityId) || null; },
    getEntitiesByPrefix(prefix) {
      const out = [];
      for (const [id, rec] of entries) {
        if (id.startsWith(prefix)) out.push(rec);
      }
      return out;
    },
    _entries: entries,
  };
}

class SilentLogger {
  debug() {} info() {} warn() {} error() {}
}

// ---------------------------------------------------------------------------
// Helper: open WS + wait for open.
// ---------------------------------------------------------------------------

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

// Wait for a single WS frame matching predicate, with a deadline.
function waitForFrame(ws, predicate, label, timeoutMs = 5_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error(`timed out waiting for ${label} after ${timeoutMs}ms`));
    }, timeoutMs);
    function onMessage(raw) {
      let frame;
      try { frame = JSON.parse(raw.toString()); } catch (_e) { return; }
      try {
        if (predicate(frame)) {
          clearTimeout(timer);
          ws.off('message', onMessage);
          resolve(frame);
        }
      } catch (_e) {
        // predicate threw — keep listening.
      }
    }
    ws.on('message', onMessage);
  });
}

// ---------------------------------------------------------------------------
// Suite.
// ---------------------------------------------------------------------------

const REDIS_URL = resolveRedisUrl();

describe('presence cross-node integration (two-node harness, real Redis)', () => {
  let harness = null;
  let presenceA = null;
  let presenceB = null;
  let registry = null;
  let redisAvailable = false;
  // Snapshot + restore the kill-switch env var so we can prove the default
  // works without it set (the explicit goal of step 2 of the task spec).
  const PRESERVED_AUTH_ENV = process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE;

  beforeAll(async () => {
    redisAvailable = await isRedisReachable(REDIS_URL);
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn(`[presence-cross-node-integration] SKIPPED — ${REDIS_SKIP_MESSAGE}`);
      return;
    }
    // CRITICAL: do not set WSG_PRESENCE_REGISTRY_AUTHORITATIVE. The W2.3
    // default-flip means a fresh PresenceService should come up with
    // authoritativeReads === true even when the env var is absent.
    delete process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE;

    harness = await spawnTwoGatewayNodes({ redisUrl: REDIS_URL });

    // Single in-process registry shared by both nodes' PresenceService.
    // In production this is the CRDT-replicated EntityRegistry; here we
    // collapse it to a Map because the test asserts cross-node READ
    // semantics (registry-as-source-of-truth) not the CRDT replication.
    registry = makeSharedRegistry();

    presenceA = new PresenceService(
      harness.nodeA.messageRouter,
      harness.nodeA.nodeManager,
      new SilentLogger(),
      null,
      { presenceRegistry: registry },
    );
    presenceB = new PresenceService(
      harness.nodeB.messageRouter,
      harness.nodeB.nodeManager,
      new SilentLogger(),
      null,
      { presenceRegistry: registry },
    );
  });

  afterAll(async () => {
    if (presenceA) { try { await presenceA.shutdown(); } catch (_e) { /* noop */ } }
    if (presenceB) { try { await presenceB.shutdown(); } catch (_e) { /* noop */ } }
    if (harness) {
      try { await harness.cleanup(); } catch (_e) { /* noop */ }
      harness = null;
    }
    if (PRESERVED_AUTH_ENV === undefined) {
      delete process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE;
    } else {
      process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE = PRESERVED_AUTH_ENV;
    }
  });

  test('W2.3 default-flip: PresenceService comes up with authoritativeReads === true (env unset)', () => {
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn('skipping (no Redis)');
      return;
    }
    // Pin the post-flip contract on the running services: the multi-node
    // assertions below all depend on this being TRUE without WSG_PRESENCE_
    // REGISTRY_AUTHORITATIVE being set. If a future change reverts the
    // default this test fails loud BEFORE the cross-node assertions hide
    // the regression behind a "no roster found" timeout.
    expect(process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE).toBeUndefined();
    expect(presenceA.authoritativeReads).toBe(true);
    expect(presenceB.authoritativeReads).toBe(true);
  });

  test('clientA on node-A registers; clientB on node-B sees clientA in channel roster (cross-node, authoritative-reads)', async () => {
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn('skipping (no Redis)');
      return;
    }
    const channel = `channel:test-fwd-${Date.now()}`;
    const clientAId = `xn-A-${Date.now()}`;
    const clientBId = `xn-B-${Date.now()}`;

    const wsA = await openWs(`${harness.nodeA.wsUrl}/?clientId=${clientAId}&userId=alice`);
    const wsB = await openWs(`${harness.nodeB.wsUrl}/?clientId=${clientBId}&userId=bob`);

    try {
      // Register presence on node-A. handleSetPresence shadow-writes
      // into the shared registry under entityId `presence:<clientId>`.
      await presenceA.handleSetPresence(clientAId, {
        status: 'online',
        metadata: { userId: 'alice', displayName: 'Alice' },
        channels: [channel],
      });

      // Sanity: shared registry observed the write under the right key.
      const registryEntry = registry.getEntity(`presence:${clientAId}`);
      expect(registryEntry).toBeTruthy();
      expect(registryEntry.metadata.presence.status).toBe('online');

      // CRITICAL: node-B has NO local entry for clientA — its
      // clientPresence Map only carries clients it directly registered.
      expect(presenceB.clientPresence.has(clientAId)).toBe(false);

      // Drive a presence query from node-B. With authoritativeReads ON
      // (the W2.3 default), handleGetPresence calls _mergedChannelPresence
      // which consults the shared registry and sees clientA even though
      // node-B's local Map is empty for that client. The reply lands on
      // clientB's actual WebSocket connection via real sendToClient →
      // sendToLocalClient → ws.send.
      const reply = waitForFrame(
        wsB,
        (f) => f && f.type === 'presence' && f.action === 'presence' && Array.isArray(f.data),
        'presence reply on node-B',
      );
      await presenceB.handleGetPresence(clientBId, { channel });
      const frame = await reply;

      const ids = frame.data.map((p) => p.clientId);
      expect(ids).toContain(clientAId);
      const aliceEntry = frame.data.find((p) => p.clientId === clientAId);
      expect(aliceEntry).toBeTruthy();
      expect(aliceEntry.status).toBe('online');
    } finally {
      try { wsA.close(); } catch (_e) { /* noop */ }
      try { wsB.close(); } catch (_e) { /* noop */ }
      // Best-effort cleanup so the next test starts from an empty roster
      // for its unique channel name.
      try { await presenceA.onClientDisconnect(clientAId); } catch (_e) { /* noop */ }
      try { await presenceB.onClientDisconnect(clientBId); } catch (_e) { /* noop */ }
    }
  });

  test('reverse: clientB on node-B registers; clientA on node-A sees clientB in channel roster', async () => {
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn('skipping (no Redis)');
      return;
    }
    const channel = `channel:test-rev-${Date.now()}`;
    const clientAId = `rv-A-${Date.now()}`;
    const clientBId = `rv-B-${Date.now()}`;

    const wsA = await openWs(`${harness.nodeA.wsUrl}/?clientId=${clientAId}&userId=alice`);
    const wsB = await openWs(`${harness.nodeB.wsUrl}/?clientId=${clientBId}&userId=bob`);

    try {
      await presenceB.handleSetPresence(clientBId, {
        status: 'online',
        metadata: { userId: 'bob', displayName: 'Bob' },
        channels: [channel],
      });

      // node-A has no local entry for clientB.
      expect(presenceA.clientPresence.has(clientBId)).toBe(false);

      const reply = waitForFrame(
        wsA,
        (f) => f && f.type === 'presence' && f.action === 'presence' && Array.isArray(f.data),
        'presence reply on node-A',
      );
      await presenceA.handleGetPresence(clientAId, { channel });
      const frame = await reply;

      const ids = frame.data.map((p) => p.clientId);
      expect(ids).toContain(clientBId);
    } finally {
      try { wsA.close(); } catch (_e) { /* noop */ }
      try { wsB.close(); } catch (_e) { /* noop */ }
      try { await presenceA.onClientDisconnect(clientAId); } catch (_e) { /* noop */ }
      try { await presenceB.onClientDisconnect(clientBId); } catch (_e) { /* noop */ }
    }
  });

  test('clientA disconnects → presence cleared cluster-wide (peer node observes empty roster)', async () => {
    if (!redisAvailable) {
      // eslint-disable-next-line no-console
      console.warn('skipping (no Redis)');
      return;
    }
    const channel = `channel:test-disc-${Date.now()}`;
    const clientAId = `dc-A-${Date.now()}`;
    const clientBId = `dc-B-${Date.now()}`;

    const wsA = await openWs(`${harness.nodeA.wsUrl}/?clientId=${clientAId}&userId=alice`);
    const wsB = await openWs(`${harness.nodeB.wsUrl}/?clientId=${clientBId}&userId=bob`);

    try {
      await presenceA.handleSetPresence(clientAId, {
        status: 'online',
        metadata: { userId: 'alice' },
        channels: [channel],
      });

      // Sanity: registry has clientA before disconnect.
      expect(registry.getEntity(`presence:${clientAId}`)).toBeTruthy();

      // Compress the disconnect-eviction window. PRESENCE_DISCONNECT_DELAY_MS
      // defaults to 5s — too long for a tight integration loop. The
      // library wires `disconnectEviction` as a `distributed-core`
      // EvictionTimer whose `delayMs` is a plain instance field (the
      // `private` modifier in the d.ts is TS-only). Mutating it BEFORE
      // calling onClientDisconnect makes the next `schedule()` use 0ms.
      presenceA.disconnectEviction.delayMs = 0;

      await presenceA.onClientDisconnect(clientAId);

      // Poll until the shared registry shows clientA released. The
      // shadow-release is fire-and-forget so a small wait is needed.
      // Polling is cheap (in-process Map read).
      const deadline = Date.now() + 3_000;
      let released = false;
      while (Date.now() < deadline) {
        if (!registry.getEntity(`presence:${clientAId}`)) {
          released = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(released).toBe(true);

      // Cluster-wide view: node-B's authoritative-read should now reflect
      // an empty roster (clientA is gone from the shared registry, and
      // node-B never had a local entry).
      const reply = waitForFrame(
        wsB,
        (f) => f && f.type === 'presence' && f.action === 'presence' && Array.isArray(f.data),
        'post-disconnect presence reply on node-B',
      );
      await presenceB.handleGetPresence(clientBId, { channel });
      const frame = await reply;

      const idsAfter = frame.data.map((p) => p.clientId);
      expect(idsAfter).not.toContain(clientAId);
    } finally {
      try { wsA.close(); } catch (_e) { /* noop */ }
      try { wsB.close(); } catch (_e) { /* noop */ }
      try { await presenceB.onClientDisconnect(clientBId); } catch (_e) { /* noop */ }
    }
  });
});
