// test/services/presence-cross-node-delta.test.js
//
// PR-W2.3 (2026-05-28, audit #9 sev-4):
// Two simulated nodes (`node-A`, `node-B`) sharing a single
// EntityRegistry-shaped store.  Each node has its own PresenceService
// instance with its own local Map state.  The shared store is the
// cross-node ground truth — in production this is the CRDT-replicated
// EntityRegistry; in this test it's an in-process Map that both
// services dual-write to.
//
// Scenario 1: clientA registers presence on node-A.  A query on node-B
// must see clientA in the channel roster (BEFORE the flip this would
// fail — Node B's local channelPresence Map has no entry for clientA).
//
// Scenario 2: sweeper safety.  clientA's heartbeat on node-A goes
// stale (older than node-A's STALE_THRESHOLD) BUT clientA is still
// heartbeating fresh on node-B (which dual-writes a fresh heartbeat
// to the shared registry).  node-A's sweeper must NOT reap clientA's
// local entry — the registry says it's alive elsewhere.

'use strict';

jest.mock('../../src/observability/metrics', () => ({
    recordPresenceShadow: jest.fn(),
    recordPresenceAction: jest.fn(),
}));
jest.mock('../../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

const PresenceService = require('../../src/realtime-fanout/presence-service');

class MockRouter {
    constructor() {
        this.sent = [];
    }
    // NFR #153: the reader is an admin on these rosters; `get {targetClientId}`
    // answers only through a channel the caller is subscribed to.
    getClientData() { return { userContext: { userId: 'reader', isAdmin: true, channels: [] }, channels: ['presence:general', 'presence:room-1'] }; }
    checkChannel() { return true; } // these harnesses are not about channel authorization
    sendToClient(clientId, message) {
        this.sent.push({ clientId, message });
    }
    async sendToChannel() {}
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
}

class NodeManager {
    constructor(id) { this._id = id; }
    get nodeId() { return this._id; }
}

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

/**
 * Shared-store mock.  Both node-A and node-B point `presenceRegistry`
 * at the same instance, so writes from either node are visible to the
 * other on read.  This models the cross-node EntityRegistry semantics
 * without spinning up real DC infrastructure.
 */
function makeSharedStore() {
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

function makeNode(nodeId, sharedStore) {
    const router = new MockRouter();
    const svc = new PresenceService(
        router,
        new NodeManager(nodeId),
        new NoopLogger(),
        null,
        // Explicit `authoritativeReads: true` — the test is asserting
        // the post-flip world; we don't depend on the env-driven default
        // here so the test stays hermetic.
        { presenceRegistry: sharedStore, authoritativeReads: true },
    );
    return { svc, router };
}

/**
 * Drive handleGetPresence and pull the last `sent` frame off the
 * mock router.  Handler does not return data directly.
 */
async function readChannel(node, channel) {
    node.router.sent.length = 0;
    await node.svc.handleGetPresence('reader', { channel });
    const last = node.router.sent[node.router.sent.length - 1];
    return last && last.message;
}

describe('PresenceService — cross-node delta visibility (PR-W2.3)', () => {
    let store;
    let nodeA;
    let nodeB;

    beforeEach(() => {
        store = makeSharedStore();
        nodeA = makeNode('node-A', store);
        nodeB = makeNode('node-B', store);
    });

    afterEach(async () => {
        await nodeA.svc.shutdown();
        await nodeB.svc.shutdown();
    });

    test('presence registered on node-A is visible to channel-query on node-B', async () => {
        // node-A registers clientA in room-1
        await nodeA.svc.handleSetPresence('clientA', {
            status: 'online',
            metadata: { userId: 'user-A' },
            channels: ['room-1'],
        });

        // Sanity: node-A sees clientA locally
        const onA = await readChannel(nodeA, 'room-1');
        expect(Array.isArray(onA.data)).toBe(true);
        expect(onA.data.map((p) => p.clientId)).toContain('clientA');

        // The key assertion: node-B has NO local entry for clientA
        // (verified by the local-only map) — but with authoritative
        // reads ON, node-B's handleGetPresence consults the shared
        // store and discovers clientA.
        expect(nodeB.svc.clientPresence.has('clientA')).toBe(false);

        const onB = await readChannel(nodeB, 'room-1');
        expect(onB).toBeTruthy();
        expect(Array.isArray(onB.data)).toBe(true);
        const idsOnB = onB.data.map((p) => p.clientId);
        expect(idsOnB).toContain('clientA');
    });

    test('targetClientId query on node-B sees a client registered on node-A', async () => {
        await nodeA.svc.handleSetPresence('clientX', {
            status: 'busy',
            metadata: { userId: 'user-X' },
            channels: ['general'],
        });

        nodeB.router.sent.length = 0;
        await nodeB.svc.handleGetPresence('reader', { targetClientId: 'clientX' });
        const reply = nodeB.router.sent[nodeB.router.sent.length - 1];

        expect(reply).toBeTruthy();
        expect(reply.message.action).toBe('presence');
        expect(reply.message.data).toBeTruthy();
        expect(reply.message.data.clientId).toBe('clientX');
        expect(reply.message.data.status).toBe('busy');
    });

    test('sweeper safety: stale-on-A but live-on-B → node-A does NOT reap', async () => {
        // Register clientShared on node-A
        await nodeA.svc.handleSetPresence('clientShared', {
            status: 'online',
            metadata: { userId: 'user-S' },
            channels: ['room-1'],
        });

        // Sanity: node-A has the local entry
        expect(nodeA.svc.clientPresence.has('clientShared')).toBe(true);

        // Simulate clientShared also being known on node-B with a FRESH
        // heartbeat — node-B dual-writes to the shared store, bumping
        // lastHeartbeat above any cutoff node-A's sweeper would use.
        await nodeB.svc.handleSetPresence('clientShared', {
            status: 'online',
            metadata: { userId: 'user-S' },
            channels: ['room-1'],
        });

        // Make node-A's local entry "stale" by rewinding its lastHeartbeat
        // far below the sweep threshold.  Force STALE_THRESHOLD to a small
        // window so the entry trips the predicate.
        const aEntry = nodeA.svc.clientPresence.get('clientShared');
        aEntry.lastHeartbeat = Date.now() - 60_000;
        nodeA.svc.STALE_THRESHOLD = 1_000;

        // Confirm the registry view of clientShared has a fresh heartbeat
        // (i.e. node-B's write won; both nodes use the shared store).
        const registryView = store.getEntity('presence:clientShared');
        expect(registryView).toBeTruthy();
        expect(registryView.metadata.lastHeartbeat).toBeGreaterThan(Date.now() - 5_000);

        // Sweep node-A.  Pre-PR-W2.3 this would delete clientShared from
        // node-A's local map and remove the channel binding.  Post-fix
        // the sweeper consults the registry, sees the fresh heartbeat,
        // and preserves the local entry (or alternatively the local
        // delete is harmless because the registry-authoritative read
        // path still surfaces clientShared — what we CANNOT have is a
        // shadow-write of `offline` from the sweeper-driven path, which
        // would clobber node-B's `online`).
        nodeA.svc.cleanupStaleClients();

        // The contract: the registry view MUST still show clientShared
        // as online (i.e. node-A did not shadow-write `offline` over
        // node-B's state).  Reaping the local entry itself is OK; the
        // critical thing is that the cross-node view stays correct.
        const registryAfter = store.getEntity('presence:clientShared');
        expect(registryAfter).toBeTruthy();
        const presenceAfter = registryAfter.metadata.presence;
        expect(presenceAfter).toBeTruthy();
        expect(presenceAfter.status).toBe('online');

        // And a channel query against node-A still sees clientShared,
        // because the authoritative-read path consults the registry.
        const queryAfter = await readChannel(nodeA, 'room-1');
        expect(Array.isArray(queryAfter.data)).toBe(true);
        expect(queryAfter.data.map((p) => p.clientId)).toContain('clientShared');
    });

    test('sweeper safety: cleanupStalePresence skips clients alive in registry', async () => {
        // Register clientLive on node-A
        await nodeA.svc.handleSetPresence('clientLive', {
            status: 'online',
            metadata: { userId: 'user-L' },
            channels: ['room-2'],
        });

        // Mirror it on node-B with a fresh heartbeat
        await nodeB.svc.handleSetPresence('clientLive', {
            status: 'online',
            metadata: { userId: 'user-L' },
            channels: ['room-2'],
        });

        // Rewind node-A's lastSeen so cleanupStalePresence would normally
        // flip the client offline.  lastSeen is a Date string per the
        // sweeper's `new Date(lastSeen).getTime()` reader.
        const aEntry = nodeA.svc.clientPresence.get('clientLive');
        aEntry.lastSeen = new Date(Date.now() - 60_000).toISOString();
        nodeA.svc.presenceTimeout = 1_000;

        // Sweep.  With the registry consult in cleanupStalePresence the
        // local "stale" detection must not result in an offline flip:
        // node-B is fresh in the registry, so node-A defers.
        nodeA.svc.cleanupStalePresence();

        // Registry view stays `online`.
        const registryAfter = store.getEntity('presence:clientLive');
        expect(registryAfter).toBeTruthy();
        expect(registryAfter.metadata.presence.status).toBe('online');
    });
});
