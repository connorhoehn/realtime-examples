// test/ownership-gated-snapshot-store.test.js
//
// PR-W2.2 — unit tests for OwnershipGatedSnapshotStore.
//
// The wrapper sits between @connorhoehn/realtime-modules/server's
// SnapshotManager (the periodic writer loop) and the gateway's DDB
// adapter. Under N>1, only the owner replica's putSnapshot should hit
// the underlying store; all other replicas must reject before persistence.
//
// Coverage:
//   - putSnapshot forwards to inner when isLocal=true.
//   - putSnapshot rejects when isLocal=false; metric + log fire; inner
//     receives ZERO calls.
//   - putSnapshot rejects when isLocal throws; the library retries dirty state.
//   - Read paths (getLatestSnapshot, listVersions, getVersion) always
//     pass through regardless of ownership state.
//   - Ownership handoff race: a putSnapshot in flight when ownership
//     transfers to another node completes normally (the gate was already
//     consulted; we never abort an in-flight write).
//   - Constructor input validation.

'use strict';

const {
    OwnershipGatedSnapshotStore,
} = require('../src/realtime-fanout/crdt/adapters/OwnershipGatedSnapshotStore');

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeInner(overrides = {}) {
    return {
        putSnapshot: jest.fn(async () => {}),
        getLatestSnapshot: jest.fn(async () => null),
        listVersions: jest.fn(async () => []),
        getVersion: jest.fn(async () => null),
        ...overrides,
    };
}

function makeLogger() {
    return { debug: jest.fn() };
}

// ---------------------------------------------------------------------------
// Constructor validation
// ---------------------------------------------------------------------------

describe('OwnershipGatedSnapshotStore — constructor', () => {
    test('throws when inner is missing', () => {
        expect(() => new OwnershipGatedSnapshotStore({ isLocal: () => true }))
            .toThrow(/inner is required/);
    });

    test('throws when isLocal is not a function', () => {
        expect(() => new OwnershipGatedSnapshotStore({ inner: makeInner() }))
            .toThrow(/isLocal must be a function/);
        expect(() => new OwnershipGatedSnapshotStore({
            inner: makeInner(),
            isLocal: 'not-a-fn',
        })).toThrow(/isLocal must be a function/);
    });
});

// ---------------------------------------------------------------------------
// putSnapshot — owner case
// ---------------------------------------------------------------------------

describe('OwnershipGatedSnapshotStore.putSnapshot — owner', () => {
    test('forwards to inner when isLocal=true', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => true,
            onSkip,
            logger: makeLogger(),
        });
        const bytes = Buffer.from([1, 2, 3]);
        await store.putSnapshot('ch-1', bytes, { timestamp: 1000 });

        expect(inner.putSnapshot).toHaveBeenCalledTimes(1);
        expect(inner.putSnapshot).toHaveBeenCalledWith('ch-1', bytes, { timestamp: 1000 });
        expect(onSkip).not.toHaveBeenCalled();
    });

    test('forwards versionName through to inner', async () => {
        const inner = makeInner();
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => true,
        });
        await store.putSnapshot('ch-1', Buffer.from([0]), {
            timestamp: 2000,
            versionName: 'v1',
        });
        expect(inner.putSnapshot).toHaveBeenCalledWith('ch-1', Buffer.alloc(1, 0), {
            timestamp: 2000,
            versionName: 'v1',
        });
    });

    test('propagates inner.putSnapshot rejections (owner errors are surfaced)', async () => {
        const err = new Error('ddb-timeout');
        const inner = makeInner({ putSnapshot: jest.fn(async () => { throw err; }) });
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => true,
        });
        await expect(store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: 1 }))
            .rejects.toBe(err);
    });
});

// ---------------------------------------------------------------------------
// putSnapshot — non-owner case (the load-bearing test)
// ---------------------------------------------------------------------------

describe('OwnershipGatedSnapshotStore.putSnapshot — non-owner', () => {
    test('rejects when isLocal=false; inner receives zero calls', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const logger = makeLogger();
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => false,
            onSkip,
            logger,
        });

        await expect(store.putSnapshot('ch-1', Buffer.from([1, 2]), { timestamp: 1000 }))
            .rejects.toThrow(/owner/i);

        expect(inner.putSnapshot).not.toHaveBeenCalled();
    });

    test('emits the not_owner skip metric exactly once per skip', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => false,
            onSkip,
        });
        await expect(store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: 1 })).rejects.toThrow(/owner/i);
        await expect(store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: 2 })).rejects.toThrow(/owner/i);
        await expect(store.putSnapshot('ch-2', Buffer.from([0]), { timestamp: 3 })).rejects.toThrow(/owner/i);

        expect(onSkip).toHaveBeenCalledTimes(3);
        for (const call of onSkip.mock.calls) {
            expect(call[0]).toBe('not_owner');
        }
        expect(onSkip.mock.calls.map((c) => c[1])).toEqual(['ch-1', 'ch-1', 'ch-2']);
    });

    test('emits a debug breadcrumb on skip', async () => {
        const inner = makeInner();
        const logger = makeLogger();
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => false,
            logger,
        });
        await expect(store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: 1234 })).rejects.toThrow(/owner/i);

        expect(logger.debug).toHaveBeenCalledTimes(1);
        const [msg, ctx] = logger.debug.mock.calls[0];
        expect(msg).toMatch(/skipped non-owner/);
        expect(ctx).toMatchObject({
            channelId: 'ch-1',
            timestamp: 1234,
            reason: 'not_owner',
        });
    });

    test('survives a throwing onSkip without breaking the writer loop', async () => {
        const inner = makeInner();
        const onSkip = jest.fn(() => { throw new Error('registry-down'); });
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => false,
            onSkip,
        });
        // The ownership rejection must survive a broken metric collector.
        await expect(store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: 1 }))
            .rejects.toThrow(/owner/i);
        expect(inner.putSnapshot).not.toHaveBeenCalled();
    });

    test('survives a throwing logger without breaking the writer loop', async () => {
        const inner = makeInner();
        const logger = {
            debug: jest.fn(() => { throw new Error('logger-down'); }),
        };
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => false,
            logger,
        });
        await expect(store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: 1 }))
            .rejects.toThrow(/owner/i);
        expect(inner.putSnapshot).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// putSnapshot — predicate exception handling (fail closed)
// ---------------------------------------------------------------------------

describe('OwnershipGatedSnapshotStore.putSnapshot — predicate failure', () => {
    test('fails closed when isLocal throws', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => { throw new Error('ownership-service-down'); },
            onSkip,
        });
        await expect(store.putSnapshot('ch-1', Buffer.from([1]), { timestamp: 1 })).rejects.toThrow(/owner/i);

        expect(inner.putSnapshot).not.toHaveBeenCalled();
        expect(onSkip).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// Read paths — always pass through
// ---------------------------------------------------------------------------

describe('OwnershipGatedSnapshotStore — read pass-through', () => {
    test('getLatestSnapshot delegates regardless of ownership', async () => {
        const result = { bytes: Buffer.from([9]), timestamp: 42 };
        const inner = makeInner({ getLatestSnapshot: jest.fn(async () => result) });
        const store = new OwnershipGatedSnapshotStore({
            inner,
            // Even though we're "not the owner", reads must still work
            // (non-owner replicas serve hydrate requests from DDB too).
            isLocal: () => false,
        });
        await expect(store.getLatestSnapshot('ch-1')).resolves.toBe(result);
        expect(inner.getLatestSnapshot).toHaveBeenCalledWith('ch-1');
    });

    test('listVersions delegates regardless of ownership', async () => {
        const result = [{ channelId: 'ch-1', timestamp: 100, size: 16 }];
        const inner = makeInner({ listVersions: jest.fn(async () => result) });
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => false,
        });
        await expect(store.listVersions('ch-1', 5)).resolves.toBe(result);
        expect(inner.listVersions).toHaveBeenCalledWith('ch-1', 5);
    });

    test('getVersion delegates regardless of ownership', async () => {
        const bytes = Buffer.from([7, 8]);
        const inner = makeInner({ getVersion: jest.fn(async () => bytes) });
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => false,
        });
        await expect(store.getVersion('ch-1', 1234)).resolves.toBe(bytes);
        expect(inner.getVersion).toHaveBeenCalledWith('ch-1', 1234);
    });
});

// ---------------------------------------------------------------------------
// Ownership handoff race
// ---------------------------------------------------------------------------

describe('OwnershipGatedSnapshotStore — ownership handoff race', () => {
    test('a write that started before handoff completes against the inner store', async () => {
        // Setup: at call time we are the owner. Mid-flight (after the
        // predicate has been read), ownership transfers — the inner
        // putSnapshot is already in flight against DDB and must complete
        // normally. The wrapper does NOT abort it.
        let isOwner = true;
        let resolveInner;
        const innerPromise = new Promise((resolve) => { resolveInner = resolve; });
        const inner = makeInner({
            putSnapshot: jest.fn(() => innerPromise),
        });
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => isOwner,
        });

        const putPromise = store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: 1 });

        // Ownership flips while the inner write is in flight.
        isOwner = false;

        // The wrapper does NOT re-check the predicate after dispatching;
        // the in-flight write completes normally.
        resolveInner();
        await expect(putPromise).resolves.toBeUndefined();
        expect(inner.putSnapshot).toHaveBeenCalledTimes(1);
    });

    test('the next interval after handoff is skipped on the demoted node', async () => {
        let isOwner = true;
        const inner = makeInner();
        const onSkip = jest.fn();
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => isOwner,
            onSkip,
        });

        // First write — owner path.
        await store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: 1 });
        expect(inner.putSnapshot).toHaveBeenCalledTimes(1);
        expect(onSkip).not.toHaveBeenCalled();

        // Handoff.
        isOwner = false;

        // Second write must reject; the new owner is the one writing.
        await expect(store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: 2 })).rejects.toThrow(/owner/i);
        expect(inner.putSnapshot).toHaveBeenCalledTimes(1); // unchanged
        expect(onSkip).toHaveBeenCalledTimes(1);
        expect(onSkip).toHaveBeenCalledWith('not_owner', 'ch-1');
    });

    test('the new owner picks up writes on the next interval (symmetric path)', async () => {
        // Simulates the OTHER node from the previous test — the one that
        // just gained ownership. Its predicate flips from false → true.
        let isOwner = false;
        const inner = makeInner();
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => isOwner,
        });

        // Pre-handoff: reject.
        await expect(store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: 1 })).rejects.toThrow(/owner/i);
        expect(inner.putSnapshot).not.toHaveBeenCalled();

        // Ownership gained.
        isOwner = true;

        // Next interval writes through.
        await store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: 2 });
        expect(inner.putSnapshot).toHaveBeenCalledTimes(1);
        expect(inner.putSnapshot).toHaveBeenCalledWith('ch-1', Buffer.alloc(1, 0), { timestamp: 2 });
    });
});
