// test/crdt-service-hydrate-race.test.js
//
// Regression coverage for R2 bug #7: remote crdt:update frames that arrive
// between subscribeToChannel() and the moment hydrateYDoc resolves used to be
// silently dropped, leaving the late node permanently behind by those ops.
//
// CRDTService now:
//   - tags new channel state with `hydrated: false` until hydrate finishes
//   - buffers remote updates in `pendingRemoteUpdates` while !hydrated
//   - drains the buffer (in arrival order) once hydrate resolves
//   - caps buffer size per channel to prevent unbounded growth
//
// These tests construct a CRDTService against in-memory mocks and exercise
// the cross-node sync interceptor directly via the captured callback.

const Y = require('yjs');
const CRDTService = require('../src/realtime-fanout/crdt-service');

class NoopLogger {
    constructor() {
        this.warn = jest.fn();
        this.info = jest.fn();
        this.debug = jest.fn();
        this.error = jest.fn();
    }
}

function makeMockMessageRouter() {
    const remoteCallbacks = {};
    return {
        _remoteCallbacks: remoteCallbacks,
        onRemoteChannelMessage: jest.fn((service, cb) => {
            remoteCallbacks[service] = cb;
        }),
        subscribeToChannel: jest.fn().mockResolvedValue(true),
        unsubscribeFromChannel: jest.fn().mockResolvedValue(true),
        sendToChannel: jest.fn().mockResolvedValue(true),
        sendToClient: jest.fn(),
        broadcastToAll: jest.fn(),
        getClientData: jest.fn(() => ({ userContext: { userId: 'u1' }, channels: [] })),
    };
}

function encodeY(doc) {
    return Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
}

function makeService({ hydrateImpl } = {}) {
    const router = makeMockMessageRouter();
    const logger = new NoopLogger();
    // Pass dynamoClient stub so CRDTService doesn't try to construct a real one.
    const dynamoClient = { send: jest.fn().mockResolvedValue({}) };
    const svc = new CRDTService(router, logger, null, null, dynamoClient);

    // Replace SnapshotManager methods we touch with safe no-ops / hooks.
    svc.snapshotManager.hydrateYDoc = hydrateImpl
        || jest.fn().mockResolvedValue();
    svc.snapshotManager.scheduleDebouncedSnapshot = jest.fn();
    svc.snapshotManager.writeSnapshot = jest.fn().mockResolvedValue();
    svc.snapshotManager.cancelDebouncedSnapshot = jest.fn();

    // Bypass auth interceptor.
    router.getClientData = jest.fn(() => ({
        clientId: 'c1',
        userContext: { userId: 'u1', channels: ['doc:test'] },
        channels: [],
    }));

    return { svc, router, logger };
}

afterEach(() => {
    jest.useRealTimers();
});

describe('CRDTService — remote update buffering during hydrate (R2 bug #7)', () => {
    test('remote update arriving DURING hydrate is buffered, then applied on drain', async () => {
        // Build a remote Y.Doc that produced the in-flight update.
        const remoteDoc = new Y.Doc();
        remoteDoc.getMap('m').set('k', 'remote-value');
        const remoteUpdate = Buffer.from(Y.encodeStateAsUpdate(remoteDoc)).toString('base64');

        // hydrate will wait until we resolve `releaseHydrate`.
        let releaseHydrate;
        const hydrateGate = new Promise((res) => { releaseHydrate = res; });
        const hydrateImpl = jest.fn(() => hydrateGate);

        const { svc, router } = makeService({ hydrateImpl });
        const remoteCb = router._remoteCallbacks['crdt-sync'];
        expect(typeof remoteCb).toBe('function');

        // Kick off subscribe — it will block on hydrate.
        const subscribePromise = svc.handleSubscribe('client1', { channel: 'doc:test' });
        // Yield so handleSubscribe can install state and reach `await hydrateYDoc`.
        await Promise.resolve();
        await Promise.resolve();

        // Sanity: state exists and is NOT yet hydrated.
        const state = svc.channelStates.get('doc:test');
        expect(state).toBeDefined();
        expect(state.hydrated).toBe(false);

        // Pre-fix this would silently drop. With the fix it must buffer.
        remoteCb('doc:test', { type: 'crdt:update', update: remoteUpdate }, 'node-2');

        expect(svc.pendingRemoteUpdates.get('doc:test')).toBeDefined();
        expect(svc.pendingRemoteUpdates.get('doc:test')).toHaveLength(1);
        // The Y.Doc has not yet been mutated (still empty map).
        expect(state.ydoc.getMap('m').get('k')).toBeUndefined();

        // Resolve hydrate -> drain should fire and apply the buffered op.
        releaseHydrate();
        await subscribePromise;

        // Buffer is drained.
        expect(svc.pendingRemoteUpdates.has('doc:test')).toBe(false);
        // Y.Doc now reflects the previously-pending remote update.
        expect(state.ydoc.getMap('m').get('k')).toBe('remote-value');
        expect(state.hydrated).toBe(true);

        await svc.shutdown();
    });

    test('regression guard: without buffering the update would have been dropped (state.hydrated=false at arrival)', async () => {
        // This test asserts the state observability that the fix relies on:
        // at the moment the remote update arrives (during hydrate), the channel
        // state is present but `hydrated === false` and the Y.Doc is empty.
        // The previous implementation only applied updates when state existed —
        // it had no notion of `hydrated`, so the `state && state.ydoc` guard
        // passed during the await, but the Y.Doc was empty AND there was no
        // drain step to replay the lost update later. Our new implementation
        // routes the update into a buffer instead of `Y.applyUpdate`, so we
        // verify that the buffer caught it BEFORE drain runs.
        let releaseHydrate;
        const hydrateGate = new Promise((res) => { releaseHydrate = res; });
        const { svc, router } = makeService({ hydrateImpl: jest.fn(() => hydrateGate) });

        const remoteCb = router._remoteCallbacks['crdt-sync'];

        const remoteDoc = new Y.Doc();
        remoteDoc.getMap('m').set('lost-op', 1);
        const remoteUpdate = encodeY(remoteDoc);

        const subscribePromise = svc.handleSubscribe('client1', { channel: 'doc:test' });
        await Promise.resolve();
        await Promise.resolve();

        remoteCb('doc:test', { type: 'crdt:update', update: remoteUpdate }, 'node-2');

        // Buffered, NOT applied.
        const state = svc.channelStates.get('doc:test');
        expect(state.hydrated).toBe(false);
        expect(state.ydoc.getMap('m').get('lost-op')).toBeUndefined();
        expect(svc.pendingRemoteUpdates.get('doc:test')).toHaveLength(1);

        releaseHydrate();
        await subscribePromise;

        // After drain, op is present.
        expect(state.ydoc.getMap('m').get('lost-op')).toBe(1);

        await svc.shutdown();
    });

    test('multiple remote updates buffered during hydrate are drained in order', async () => {
        let releaseHydrate;
        const hydrateGate = new Promise((res) => { releaseHydrate = res; });
        const { svc, router } = makeService({ hydrateImpl: jest.fn(() => hydrateGate) });
        const remoteCb = router._remoteCallbacks['crdt-sync'];

        // Build three independent updates from the same source doc so that
        // applying them in order yields the expected merged state.
        const sourceDoc = new Y.Doc();
        const arr = sourceDoc.getArray('list');

        const updates = [];
        sourceDoc.on('update', (u) => updates.push(Buffer.from(u).toString('base64')));
        arr.push(['a']);
        arr.push(['b']);
        arr.push(['c']);
        sourceDoc.off('update', () => {});

        const subPromise = svc.handleSubscribe('c1', { channel: 'doc:test' });
        await Promise.resolve();
        await Promise.resolve();

        for (const u of updates) {
            remoteCb('doc:test', { type: 'crdt:update', update: u }, 'node-2');
        }
        expect(svc.pendingRemoteUpdates.get('doc:test')).toHaveLength(updates.length);

        releaseHydrate();
        await subPromise;

        const state = svc.channelStates.get('doc:test');
        const finalArr = state.ydoc.getArray('list').toArray();
        expect(finalArr).toEqual(['a', 'b', 'c']);
        expect(svc.pendingRemoteUpdates.has('doc:test')).toBe(false);

        await svc.shutdown();
    });

    test('after hydrate completes, subsequent remote updates apply directly (no buffering)', async () => {
        const { svc, router } = makeService(); // hydrate resolves immediately
        const remoteCb = router._remoteCallbacks['crdt-sync'];

        await svc.handleSubscribe('c1', { channel: 'doc:test' });

        const remoteDoc = new Y.Doc();
        remoteDoc.getMap('m').set('post-hydrate', 'yes');
        const u = encodeY(remoteDoc);

        remoteCb('doc:test', { type: 'crdt:update', update: u }, 'node-2');

        // Should have applied directly, never buffered.
        expect(svc.pendingRemoteUpdates.has('doc:test')).toBe(false);
        expect(svc.channelStates.get('doc:test').ydoc.getMap('m').get('post-hydrate'))
            .toBe('yes');

        await svc.shutdown();
    });

    test('remote update arriving with no local state is buffered, then applied if state appears', async () => {
        const { svc, router } = makeService();
        const remoteCb = router._remoteCallbacks['crdt-sync'];

        const remoteDoc = new Y.Doc();
        remoteDoc.getMap('m').set('orphan', true);
        const u = encodeY(remoteDoc);

        // Arrive before any subscribe / state allocation.
        remoteCb('doc:test', { type: 'crdt:update', update: u }, 'node-2');
        expect(svc.pendingRemoteUpdates.get('doc:test')).toHaveLength(1);
        expect(svc.channelStates.has('doc:test')).toBe(false);

        // Now a local subscriber arrives — drain should fire.
        await svc.handleSubscribe('c1', { channel: 'doc:test' });

        expect(svc.pendingRemoteUpdates.has('doc:test')).toBe(false);
        expect(svc.channelStates.get('doc:test').ydoc.getMap('m').get('orphan')).toBe(true);

        await svc.shutdown();
    });

    test('buffer is capped — overflow drops oldest and warns', async () => {
        let releaseHydrate;
        const hydrateGate = new Promise((res) => { releaseHydrate = res; });
        const { svc, router, logger } = makeService({ hydrateImpl: jest.fn(() => hydrateGate) });
        const remoteCb = router._remoteCallbacks['crdt-sync'];

        const cap = svc.PENDING_REMOTE_UPDATES_CAP;
        expect(cap).toBeGreaterThan(0);

        // Build a single valid update payload — bytes content doesn't matter
        // for this test, just buffer accounting.
        const remoteDoc = new Y.Doc();
        remoteDoc.getMap('m').set('x', 1);
        const u = encodeY(remoteDoc);

        const subPromise = svc.handleSubscribe('c1', { channel: 'doc:test' });
        await Promise.resolve();
        await Promise.resolve();

        // Fill to cap + a few extras.
        for (let i = 0; i < cap + 5; i++) {
            remoteCb('doc:test', { type: 'crdt:update', update: u }, 'node-2');
        }

        expect(svc.pendingRemoteUpdates.get('doc:test')).toHaveLength(cap);
        expect(logger.warn).toHaveBeenCalled();

        releaseHydrate();
        await subPromise;
        await svc.shutdown();
    });

    test('hydrate failure still drains buffered updates (failure is non-fatal)', async () => {
        const hydrateImpl = jest.fn().mockRejectedValue(new Error('ddb down'));
        const { svc, router } = makeService({ hydrateImpl });
        const remoteCb = router._remoteCallbacks['crdt-sync'];

        const remoteDoc = new Y.Doc();
        remoteDoc.getMap('m').set('survives', 'yes');
        const u = encodeY(remoteDoc);

        // Start subscribe; we'll race a remote update in before catching.
        const subPromise = svc.handleSubscribe('c1', { channel: 'doc:test' });
        await Promise.resolve();
        await Promise.resolve();
        remoteCb('doc:test', { type: 'crdt:update', update: u }, 'node-2');

        await subPromise;

        // hydrate rejected, but state exists, hydrated=true, buffer drained.
        const state = svc.channelStates.get('doc:test');
        expect(state).toBeDefined();
        expect(state.hydrated).toBe(true);
        expect(svc.pendingRemoteUpdates.has('doc:test')).toBe(false);
        expect(state.ydoc.getMap('m').get('survives')).toBe('yes');

        await svc.shutdown();
    });

    test('eviction clears any leftover pending updates for the channel', async () => {
        const { svc, router } = makeService();
        const remoteCb = router._remoteCallbacks['crdt-sync'];

        // Buffer something for a channel that has no state.
        const remoteDoc = new Y.Doc();
        remoteDoc.getMap('m').set('k', 'v');
        const u = encodeY(remoteDoc);
        remoteCb('doc:evict-me', { type: 'crdt:update', update: u }, 'node-2');
        expect(svc.pendingRemoteUpdates.has('doc:evict-me')).toBe(true);

        // Manually create + then evict the channel.
        svc.channelStates.set('doc:evict-me', {
            ydoc: new Y.Doc(), operationsSinceSnapshot: 0, subscriberCount: 0, hydrated: true,
        });
        await svc._evictionCallback('doc:evict-me');

        expect(svc.pendingRemoteUpdates.has('doc:evict-me')).toBe(false);
        expect(svc.channelStates.has('doc:evict-me')).toBe(false);

        await svc.shutdown();
    });

    test('getStats exposes pending-remote-update counters', async () => {
        let releaseHydrate;
        const hydrateGate = new Promise((res) => { releaseHydrate = res; });
        const { svc, router } = makeService({ hydrateImpl: jest.fn(() => hydrateGate) });
        const remoteCb = router._remoteCallbacks['crdt-sync'];

        const remoteDoc = new Y.Doc();
        remoteDoc.getMap('m').set('k', 'v');
        const u = encodeY(remoteDoc);

        const subPromise = svc.handleSubscribe('c1', { channel: 'doc:test' });
        await Promise.resolve();
        await Promise.resolve();
        remoteCb('doc:test', { type: 'crdt:update', update: u }, 'node-2');
        remoteCb('doc:other', { type: 'crdt:update', update: u }, 'node-2');

        const stats = svc.getStats();
        expect(stats.pendingRemoteUpdateChannels).toBe(2);
        expect(stats.pendingRemoteUpdatesTotal).toBe(2);

        releaseHydrate();
        await subPromise;
        await svc.shutdown();
    });
});
