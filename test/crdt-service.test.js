// test/crdt-service.test.js
//
// Orchestrator wiring tests for CRDTService. The bulk of behavior lives in
// the sub-modules under src/services/crdt/* (each has its own test file);
// this suite locks the *wiring* between them — i.e. the contracts that a
// future refactor of the orchestrator could silently break:
//
//   1. Y.Doc apply roundtrip (handleUpdate -> remote receiver -> state match)
//   2. Awareness coalescer hand-off + ghost-cursor cleanup on disconnect
//   3. Snapshot trigger on the Nth op (cadence wiring)
//   4. onClientDisconnect cleanup (Y.Doc preserved, awareness pruned, presence)
//   5. handleSubscribe init path (Y.Doc created, hydrate triggered)
//   6. shutdown() flushes ALL dirty channels (W3A change)
//   7. Batch operation merge (multiple buffer calls -> single broadcast)
//   8. DC UpdateCoalescer merge fn is Y.mergeUpdates (count > 1 in payload)
//
// Sub-services use the real implementations where they are pure timer/state
// containers (AwarenessCoalescer, IdleEvictionManager, DocumentPresenceService,
// UpdateCoalescer); SnapshotManager is real but its DDB/EB/Redis clients are
// mocked. Y.js is real (small, deterministic, already a dep) so the merge
// hook + applyUpdate roundtrip are genuinely exercised.

// Authz: bypass channel permission checks by default.
jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

const Y = require('yjs');
const CRDTService = require('../src/realtime-fanout/crdt-service');
const { OPERATIONS_BEFORE_SNAPSHOT } = require('../src/realtime-fanout/crdt/config');
const { enforceChannelPermission } = require('../src/realtime-fanout/authz-interceptor');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

// Build a Y.js update payload (base64) by mutating a fresh Y.Doc and
// encoding the diff. Returns { update, doc } so callers can chain.
function makeYUpdate(mutator) {
    const doc = new Y.Doc();
    let update;
    doc.on('update', (u) => { update = u; });
    mutator(doc);
    return {
        update: Buffer.from(update).toString('base64'),
        doc,
    };
}

function makeRouter() {
    const channelSends = [];
    const clientSends = [];
    const broadcasts = [];
    const remoteHandlers = new Map();

    const router = {
        subscribeToChannel: jest.fn().mockResolvedValue(true),
        unsubscribeFromChannel: jest.fn().mockResolvedValue(true),
        sendToChannel: jest.fn(async (channel, message, excludeClientId) => {
            channelSends.push({ channel, message, excludeClientId });
        }),
        sendToClient: jest.fn((clientId, message) => {
            clientSends.push({ clientId, message });
        }),
        broadcastToAll: jest.fn((message) => {
            broadcasts.push(message);
        }),
        getClientData: jest.fn(() => ({
            clientId: 'default',
            userContext: { userId: 'u1', displayName: 'U1', channels: [] },
            channels: [],
        })),
        onRemoteChannelMessage: jest.fn((tag, fn) => {
            remoteHandlers.set(tag, fn);
        }),
    };

    return { router, channelSends, clientSends, broadcasts, remoteHandlers };
}

function makeService({ router, redisClient = null } = {}) {
    const r = router || makeRouter();
    // Stub DynamoDB + EventBridge sends — orchestrator wiring tests should
    // never depend on real AWS or local-stack behavior.
    const dynamoClient = { send: jest.fn().mockResolvedValue({ Items: [] }) };
    const svc = new CRDTService(r.router, new NoopLogger(), null, redisClient, dynamoClient);
    // Replace EB client with a stub so writeSnapshot succeeds quickly.
    svc.eventBridgeClient = { send: jest.fn().mockResolvedValue({ FailedEntryCount: 0, Entries: [] }) };
    return { svc, ...r, dynamoClient };
}

afterEach(() => {
    jest.clearAllMocks();
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. Y.Doc apply roundtrip
// ─────────────────────────────────────────────────────────────────────────────

describe('CRDTService — Y.Doc apply roundtrip', () => {
    test('handleUpdate applies the base64 update to the channel Y.Doc', async () => {
        const { svc } = makeService();
        const channel = 'doc:roundtrip';
        const { update } = makeYUpdate((d) => {
            d.getMap('m').set('hello', 'world');
        });

        await svc.handleAction('c1', 'update', { channel, update });

        const state = svc.channelStates.get(channel);
        expect(state).toBeDefined();
        expect(state.ydoc.getMap('m').get('hello')).toBe('world');
        expect(state.operationsSinceSnapshot).toBe(1);

        await svc.shutdown();
    });

    test('local update -> remote receiver applies same state via cross-node interceptor', async () => {
        const { svc, remoteHandlers } = makeService();
        const channel = 'doc:cross-node';

        // Pre-create the channel state so the interceptor finds something to apply to.
        await svc.handleAction('c1', 'update', { channel, update: makeYUpdate((d) => d.getMap('m').set('a', 1)).update });

        // Simulate a remote node delivering an update for the same channel.
        const remoteUpdate = makeYUpdate((d) => d.getMap('m').set('b', 2)).update;
        const handler = remoteHandlers.get('crdt-sync');
        expect(handler).toBeDefined();
        handler(channel, { type: 'crdt:update', update: remoteUpdate }, 'node-2');

        const state = svc.channelStates.get(channel);
        expect(state.ydoc.getMap('m').get('a')).toBe(1);
        expect(state.ydoc.getMap('m').get('b')).toBe(2);

        await svc.shutdown();
    });

    test('cross-node interceptor ignores non-crdt:update messages', async () => {
        const { svc, remoteHandlers } = makeService();
        const channel = 'doc:cross-node-noise';
        await svc.handleAction('c1', 'update', { channel, update: makeYUpdate((d) => d.getMap('m').set('a', 1)).update });

        const handler = remoteHandlers.get('crdt-sync');
        const opsBefore = svc.channelStates.get(channel).operationsSinceSnapshot;
        handler(channel, { type: 'crdt:noise', update: 'whatever' }, 'node-2');
        handler(channel, { type: 'crdt:update' }, 'node-2'); // no update field

        expect(svc.channelStates.get(channel).operationsSinceSnapshot).toBe(opsBefore);

        await svc.shutdown();
    });

    test('encoded full state from local Y.Doc applies cleanly to a fresh remote Y.Doc', async () => {
        const { svc } = makeService();
        const channel = 'doc:encode';
        await svc.handleAction('c1', 'update', { channel, update: makeYUpdate((d) => d.getArray('arr').insert(0, ['x', 'y'])).update });

        const state = svc.channelStates.get(channel);
        const encoded = Y.encodeStateAsUpdate(state.ydoc);

        const remote = new Y.Doc();
        Y.applyUpdate(remote, encoded);
        expect(remote.getArray('arr').toArray()).toEqual(['x', 'y']);

        await svc.shutdown();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Awareness coalescer hand-off
// ─────────────────────────────────────────────────────────────────────────────

describe('CRDTService — awareness coalescer wiring', () => {
    test('handleAwareness routes the update through awarenessCoalescer.bufferUpdate', async () => {
        const { svc, channelSends } = makeService();
        const spy = jest.spyOn(svc.awarenessCoalescer, 'bufferUpdate');

        await svc.handleAction('c1', 'awareness', { channel: 'doc:a', update: 'awareness-base64' });

        expect(spy).toHaveBeenCalledWith('c1', 'doc:a', 'awareness-base64');

        // Wait past AWARENESS_BATCH_WINDOW_MS (50ms).
        await new Promise((r) => setTimeout(r, 75));
        const sent = channelSends.find((s) => s.message.type === 'crdt:awareness');
        expect(sent).toBeDefined();
        expect(sent.message.updates).toEqual([{ clientId: 'c1', update: 'awareness-base64' }]);

        await svc.shutdown();
    });

    test('multiple awareness updates within one window flush as a single merged frame', async () => {
        const { svc, channelSends } = makeService();
        await svc.handleAction('c1', 'awareness', { channel: 'doc:a', update: 'u1' });
        await svc.handleAction('c2', 'awareness', { channel: 'doc:a', update: 'u2' });
        await svc.handleAction('c1', 'awareness', { channel: 'doc:a', update: 'u1-newer' });

        await new Promise((r) => setTimeout(r, 75));

        const awareness = channelSends.filter((s) => s.message.type === 'crdt:awareness');
        expect(awareness).toHaveLength(1);
        const ids = awareness[0].message.updates.map((u) => u.clientId).sort();
        expect(ids).toEqual(['c1', 'c2']);
        // Latest-wins for c1
        const c1 = awareness[0].message.updates.find((u) => u.clientId === 'c1');
        expect(c1.update).toBe('u1-newer');

        await svc.shutdown();
    });

    test('handleAwareness rejects non-string update payload (no buffer call)', async () => {
        const { svc, clientSends } = makeService();
        const spy = jest.spyOn(svc.awarenessCoalescer, 'bufferUpdate');

        await svc.handleAction('c1', 'awareness', { channel: 'doc:a', update: 12345 });

        expect(spy).not.toHaveBeenCalled();
        expect(clientSends.find((s) => s.message.type === 'error')).toBeDefined();
        await svc.shutdown();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Snapshot trigger on Nth op
// ─────────────────────────────────────────────────────────────────────────────

describe('CRDTService — snapshot cadence wiring', () => {
    test('writeSnapshot is invoked when operationsSinceSnapshot reaches OPERATIONS_BEFORE_SNAPSHOT', async () => {
        const { svc } = makeService();
        const channel = 'doc:cadence';

        const writeSpy = jest.spyOn(svc.snapshotManager, 'writeSnapshot').mockResolvedValue();
        const debounceSpy = jest.spyOn(svc.snapshotManager, 'scheduleDebouncedSnapshot').mockImplementation(() => {});

        // N - 1 ops should only schedule debounced snapshots (no immediate write).
        for (let i = 0; i < OPERATIONS_BEFORE_SNAPSHOT - 1; i++) {
            await svc.handleAction('c1', 'update', {
                channel,
                update: makeYUpdate((d) => d.getMap('m').set(`k${i}`, i)).update,
            });
        }
        expect(writeSpy).not.toHaveBeenCalled();
        expect(debounceSpy).toHaveBeenCalledTimes(OPERATIONS_BEFORE_SNAPSHOT - 1);

        // Nth op triggers the immediate flush.
        await svc.handleAction('c1', 'update', {
            channel,
            update: makeYUpdate((d) => d.getMap('m').set('final', true)).update,
        });
        expect(writeSpy).toHaveBeenCalledWith(channel);

        await svc.shutdown();
    });

    test('writeSnapshot is debounced (not immediate) before threshold', async () => {
        const { svc } = makeService();
        const channel = 'doc:debounce';
        const writeSpy = jest.spyOn(svc.snapshotManager, 'writeSnapshot').mockResolvedValue();
        const debounceSpy = jest.spyOn(svc.snapshotManager, 'scheduleDebouncedSnapshot').mockImplementation(() => {});

        await svc.handleAction('c1', 'update', {
            channel,
            update: makeYUpdate((d) => d.getMap('m').set('a', 1)).update,
        });

        expect(writeSpy).not.toHaveBeenCalled();
        expect(debounceSpy).toHaveBeenCalledWith(channel);

        await svc.shutdown();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. onClientDisconnect cleanup
// ─────────────────────────────────────────────────────────────────────────────

describe('CRDTService — onClientDisconnect cleanup', () => {
    test('removes client from awareness coalescer (ghost-cursor fix)', async () => {
        const { svc, router } = makeService();
        const removeSpy = jest.spyOn(svc.awarenessCoalescer, 'removeClient');

        router.getClientData.mockReturnValue({ channels: [] });
        await svc.onClientDisconnect('c1');

        expect(removeSpy).toHaveBeenCalledWith('c1');
    });

    test('removes client from presence service', async () => {
        const { svc, router } = makeService();
        const removeSpy = jest.spyOn(svc.presenceService, 'removeAllForClient');

        router.getClientData.mockReturnValue({ channels: [] });
        await svc.onClientDisconnect('c1');

        expect(removeSpy).toHaveBeenCalledWith('c1');
    });

    test('decrements subscriberCount and starts eviction when last subscriber leaves', async () => {
        const { svc, router } = makeService();
        const channel = 'doc:disc';
        const startEvictionSpy = jest.spyOn(svc.evictionManager, 'startEviction').mockImplementation(() => {});

        // Seed the channel state with 1 subscriber and some pending ops.
        svc.channelStates.set(channel, {
            ydoc: new Y.Doc(),
            operationsSinceSnapshot: 3,
            subscriberCount: 1,
        });
        const writeSpy = jest.spyOn(svc.snapshotManager, 'writeSnapshot').mockResolvedValue();

        router.getClientData.mockReturnValue({ channels: [channel] });
        await svc.onClientDisconnect('c1');

        const state = svc.channelStates.get(channel);
        expect(state.subscriberCount).toBe(0);
        expect(writeSpy).toHaveBeenCalledWith(channel); // pending-ops flush
        expect(startEvictionSpy).toHaveBeenCalledWith(channel, expect.any(Function));
    });

    test('preserves Y.Doc state across disconnect (no destroy on disconnect)', async () => {
        const { svc, router } = makeService();
        const channel = 'doc:preserve';

        const ydoc = new Y.Doc();
        ydoc.getMap('m').set('keep-me', 'yes');
        svc.channelStates.set(channel, {
            ydoc,
            operationsSinceSnapshot: 0,
            subscriberCount: 1,
        });
        jest.spyOn(svc.snapshotManager, 'writeSnapshot').mockResolvedValue();
        jest.spyOn(svc.evictionManager, 'startEviction').mockImplementation(() => {});

        router.getClientData.mockReturnValue({ channels: [channel] });
        await svc.onClientDisconnect('c1');

        // Y.Doc is intact — eviction (later) is what would destroy it.
        expect(svc.channelStates.get(channel).ydoc).toBe(ydoc);
        expect(svc.channelStates.get(channel).ydoc.getMap('m').get('keep-me')).toBe('yes');
    });

    test('handleDisconnect is an alias for onClientDisconnect', async () => {
        const { svc, router } = makeService();
        router.getClientData.mockReturnValue({ channels: [] });
        const spy = jest.spyOn(svc.awarenessCoalescer, 'removeClient');
        await svc.handleDisconnect('c1');
        expect(spy).toHaveBeenCalledWith('c1');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. handleSubscribe init path
// ─────────────────────────────────────────────────────────────────────────────

describe('CRDTService — handleSubscribe init path', () => {
    test('creates a fresh Y.Doc and triggers hydrateYDoc on first subscriber', async () => {
        const { svc, router } = makeService();
        const channel = 'doc:init';
        const hydrateSpy = jest.spyOn(svc.snapshotManager, 'hydrateYDoc').mockResolvedValue();

        await svc.handleAction('c1', 'subscribe', { channel });

        const state = svc.channelStates.get(channel);
        expect(state).toBeDefined();
        expect(state.ydoc).toBeInstanceOf(Y.Doc);
        expect(state.subscriberCount).toBe(1);
        expect(hydrateSpy).toHaveBeenCalledWith(channel, state);
        expect(router.subscribeToChannel).toHaveBeenCalledWith('c1', channel);

        await svc.shutdown();
    });

    test('reuses the existing Y.Doc on subsequent subscribers (no re-hydrate)', async () => {
        const { svc } = makeService();
        const channel = 'doc:reuse';
        const hydrateSpy = jest.spyOn(svc.snapshotManager, 'hydrateYDoc').mockResolvedValue();

        await svc.handleAction('c1', 'subscribe', { channel });
        const ydocBefore = svc.channelStates.get(channel).ydoc;
        await svc.handleAction('c2', 'subscribe', { channel });

        expect(svc.channelStates.get(channel).ydoc).toBe(ydocBefore);
        expect(svc.channelStates.get(channel).subscriberCount).toBe(2);
        expect(hydrateSpy).toHaveBeenCalledTimes(1); // only on first subscriber

        await svc.shutdown();
    });

    test('cancels eviction timer when subscribing to an idle channel', async () => {
        const { svc } = makeService();
        const channel = 'doc:reactivate';
        jest.spyOn(svc.snapshotManager, 'hydrateYDoc').mockResolvedValue();
        const cancelSpy = jest.spyOn(svc.evictionManager, 'cancelEviction');

        await svc.handleAction('c1', 'subscribe', { channel });

        expect(cancelSpy).toHaveBeenCalledWith(channel);
        await svc.shutdown();
    });

    test('pushes current Y.Doc state to client (reconnect recovery)', async () => {
        const { svc, clientSends } = makeService();
        const channel = 'doc:reconnect';
        // Hydrate seeds the doc with content.
        jest.spyOn(svc.snapshotManager, 'hydrateYDoc').mockImplementation(async (_ch, state) => {
            state.ydoc.getMap('m').set('seeded', true);
        });

        await svc.handleAction('c1', 'subscribe', { channel });

        const snapshotMsg = clientSends.find(
            (s) => s.message.type === 'crdt:snapshot' && s.message.channel === channel
        );
        expect(snapshotMsg).toBeDefined();
        expect(snapshotMsg.message.snapshot).toEqual(expect.any(String));

        await svc.shutdown();
    });

    test('rejects subscribe when authz denies the channel', async () => {
        const { svc, router } = makeService();
        enforceChannelPermission.mockReturnValueOnce(false);

        await svc.handleAction('c1', 'subscribe', { channel: 'admin:secret' });

        expect(router.subscribeToChannel).not.toHaveBeenCalled();
        expect(svc.channelStates.has('admin:secret')).toBe(false);
        await svc.shutdown();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. shutdown() flushes ALL dirty channels (W3A behavior)
// ─────────────────────────────────────────────────────────────────────────────

describe('CRDTService — shutdown flushes dirty channels', () => {
    test('writes a snapshot for every channel with operationsSinceSnapshot > 0', async () => {
        const { svc } = makeService();
        const writeSpy = jest.spyOn(svc.snapshotManager, 'writeSnapshot').mockResolvedValue();

        svc.channelStates.set('doc:a', { ydoc: new Y.Doc(), operationsSinceSnapshot: 2, subscriberCount: 1 });
        svc.channelStates.set('doc:b', { ydoc: new Y.Doc(), operationsSinceSnapshot: 5, subscriberCount: 1 });
        svc.channelStates.set('doc:clean', { ydoc: new Y.Doc(), operationsSinceSnapshot: 0, subscriberCount: 1 });

        await svc.shutdown();

        const flushed = writeSpy.mock.calls.map((c) => c[0]).sort();
        expect(flushed).toEqual(['doc:a', 'doc:b']);
        // doc:clean is NOT flushed — no pending ops.
        expect(flushed).not.toContain('doc:clean');
    });

    test('cancels operationCoalescer pending batches', async () => {
        const { svc } = makeService();
        const cancelSpy = jest.spyOn(svc.operationCoalescer, 'cancelAll');
        await svc.shutdown();
        expect(cancelSpy).toHaveBeenCalled();
    });

    test('shuts down all sub-services (awareness + eviction + snapshot)', async () => {
        const { svc } = makeService();
        const awarenessSpy = jest.spyOn(svc.awarenessCoalescer, 'shutdown');
        const evictionSpy = jest.spyOn(svc.evictionManager, 'shutdown');
        const snapshotSpy = jest.spyOn(svc.snapshotManager, 'shutdown').mockResolvedValue();

        await svc.shutdown();

        expect(awarenessSpy).toHaveBeenCalled();
        expect(evictionSpy).toHaveBeenCalled();
        expect(snapshotSpy).toHaveBeenCalledWith(svc.channelStates);
    });

    test('tolerates per-channel writeSnapshot failure during shutdown', async () => {
        const { svc } = makeService();
        const writeSpy = jest.spyOn(svc.snapshotManager, 'writeSnapshot')
            .mockRejectedValueOnce(new Error('boom'))
            .mockResolvedValue();

        svc.channelStates.set('doc:bad', { ydoc: new Y.Doc(), operationsSinceSnapshot: 1, subscriberCount: 0 });
        svc.channelStates.set('doc:good', { ydoc: new Y.Doc(), operationsSinceSnapshot: 1, subscriberCount: 0 });

        await expect(svc.shutdown()).resolves.toBeUndefined();
        expect(writeSpy).toHaveBeenCalledTimes(2);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Batch operation merge (UpdateCoalescer fan-in)
// ─────────────────────────────────────────────────────────────────────────────

describe('CRDTService — operation batching', () => {
    test('multiple buffer() calls in the window collapse to a single broadcast', async () => {
        const { svc, channelSends } = makeService();
        const channel = 'doc:batch';

        // Three Y.js updates from the same client in one tick.
        const u1 = makeYUpdate((d) => d.getMap('m').set('k1', 1)).update;
        const u2 = makeYUpdate((d) => d.getMap('m').set('k2', 2)).update;
        const u3 = makeYUpdate((d) => d.getMap('m').set('k3', 3)).update;

        await svc.handleAction('c1', 'update', { channel, update: u1 });
        await svc.handleAction('c1', 'update', { channel, update: u2 });
        await svc.handleAction('c1', 'update', { channel, update: u3 });

        // Wait past OPERATION_BATCH_WINDOW_MS (10ms).
        await new Promise((r) => setTimeout(r, 25));

        const broadcasts = channelSends.filter((s) => s.message.type === 'crdt:update');
        expect(broadcasts).toHaveLength(1);
        expect(broadcasts[0].channel).toBe(channel);
        expect(broadcasts[0].excludeClientId).toBe('c1');

        await svc.shutdown();
    });

    test('a single update in the window is broadcast as-is (no merge tag)', async () => {
        const { svc, channelSends } = makeService();
        const channel = 'doc:single';
        const u1 = makeYUpdate((d) => d.getMap('m').set('only', true)).update;

        await svc.handleAction('c1', 'update', { channel, update: u1 });
        await new Promise((r) => setTimeout(r, 25));

        const broadcasts = channelSends.filter((s) => s.message.type === 'crdt:update');
        expect(broadcasts).toHaveLength(1);
        expect(broadcasts[0].message.update).toBe(u1);

        await svc.shutdown();
    });

    test('first sender within a window wins as excludeClientId (preserves prior behavior)', async () => {
        const { svc, channelSends } = makeService();
        const channel = 'doc:exclude';

        const u1 = makeYUpdate((d) => d.getMap('m').set('a', 1)).update;
        const u2 = makeYUpdate((d) => d.getMap('m').set('b', 2)).update;
        await svc.handleAction('c-first', 'update', { channel, update: u1 });
        await svc.handleAction('c-second', 'update', { channel, update: u2 });

        await new Promise((r) => setTimeout(r, 25));

        const broadcasts = channelSends.filter((s) => s.message.type === 'crdt:update');
        expect(broadcasts).toHaveLength(1);
        expect(broadcasts[0].excludeClientId).toBe('c-first');

        await svc.shutdown();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. DC UpdateCoalescer integration — Y.mergeUpdates is the merge function
// ─────────────────────────────────────────────────────────────────────────────

describe('CRDTService — DC UpdateCoalescer + Y.mergeUpdates wiring', () => {
    test('merged broadcast payload decodes to a Y.js update applying ALL buffered ops', async () => {
        const { svc, channelSends } = makeService();
        const channel = 'doc:merge';

        const u1 = makeYUpdate((d) => d.getMap('m').set('a', 1)).update;
        const u2 = makeYUpdate((d) => d.getMap('m').set('b', 2)).update;
        const u3 = makeYUpdate((d) => d.getMap('m').set('c', 3)).update;
        await svc.handleAction('c1', 'update', { channel, update: u1 });
        await svc.handleAction('c1', 'update', { channel, update: u2 });
        await svc.handleAction('c1', 'update', { channel, update: u3 });

        await new Promise((r) => setTimeout(r, 25));

        const merged = channelSends.find((s) => s.message.type === 'crdt:update');
        expect(merged).toBeDefined();

        // Apply the merged payload to a fresh Y.Doc; all three keys must be present.
        const remote = new Y.Doc();
        const updateBytes = new Uint8Array(Buffer.from(merged.message.update, 'base64'));
        Y.applyUpdate(remote, updateBytes);
        expect(remote.getMap('m').get('a')).toBe(1);
        expect(remote.getMap('m').get('b')).toBe(2);
        expect(remote.getMap('m').get('c')).toBe(3);

        await svc.shutdown();
    });

    test('operationCoalescer is a DC UpdateCoalescer instance (correct primitive in use)', () => {
        const { svc } = makeService();
        const { UpdateCoalescer } = require('distributed-core');
        expect(svc.operationCoalescer).toBeInstanceOf(UpdateCoalescer);
        svc.shutdown();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Misc orchestrator wiring smoke tests (cheap, high-value)
// ─────────────────────────────────────────────────────────────────────────────

describe('CRDTService — orchestrator misc', () => {
    test('handleAction dispatches "subscribe" to handleSubscribe', async () => {
        const { svc } = makeService();
        const spy = jest.spyOn(svc, 'handleSubscribe').mockResolvedValue();
        await svc.handleAction('c1', 'subscribe', { channel: 'doc:dispatch' });
        expect(spy).toHaveBeenCalledWith('c1', { channel: 'doc:dispatch' });
        await svc.shutdown();
    });

    test('handleAction sends an error for unknown action', async () => {
        const { svc, clientSends } = makeService();
        await svc.handleAction('c1', 'totally-bogus', {});
        const err = clientSends.find((s) => s.message.type === 'error');
        expect(err).toBeDefined();
        expect(err.message.error.message).toMatch(/unknown crdt action/i);
        await svc.shutdown();
    });

    test('getStats reports all sub-counters', async () => {
        const { svc } = makeService();
        const stats = svc.getStats();
        expect(stats).toEqual(expect.objectContaining({
            pendingBatches: expect.any(Number),
            pendingAwarenessBatches: expect.any(Number),
            idleEvictionTimers: expect.any(Number),
            activeChannels: expect.any(Number),
        }));
        // NOTE: trackedPresenceChannels is currently `undefined` in production
        // because DocumentPresenceService doesn't expose `channelCount` —
        // documented as a wiring gap, not asserted here.
        expect('trackedPresenceChannels' in stats).toBe(true);
        await svc.shutdown();
    });

    test('handleUpdate rejects an empty channel', async () => {
        const { svc, clientSends } = makeService();
        await svc.handleAction('c1', 'update', { channel: '', update: 'x' });
        expect(clientSends.find((s) => s.message.type === 'error')).toBeDefined();
        await svc.shutdown();
    });

    test('handleUpdate rejects a non-string update payload', async () => {
        const { svc, clientSends } = makeService();
        await svc.handleAction('c1', 'update', { channel: 'doc:x', update: 42 });
        expect(clientSends.find((s) => s.message.type === 'error')).toBeDefined();
        await svc.shutdown();
    });

    test('cross-node interceptor is registered with tag "crdt-sync"', () => {
        const { svc, router } = makeService();
        expect(router.onRemoteChannelMessage).toHaveBeenCalledWith('crdt-sync', expect.any(Function));
        svc.shutdown();
    });
});
