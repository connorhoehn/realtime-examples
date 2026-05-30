// test/ownership-gated-hot-cache.test.js
//
// PR-W2.10 — unit tests for OwnershipGatedHotCache.
//
// The wrapper sits between @connorhoehn/realtime-modules/server's
// SnapshotManager (the per-update hot-cache writer) and the gateway's
// RedisHotCache. Under N>1, only the owner replica's setEx should hit
// Redis; all other replicas must short-circuit silently. Reads / del
// always pass through.
//
// Coverage:
//   - Constructor input validation (mirrors snapshot-store sibling).
//   - setEx forwards to inner when isLocal=true.
//   - setEx no-ops when isLocal=false; metric + debug log fire; inner
//     receives ZERO calls.
//   - setEx fails OPEN when isLocal throws (predicate must never break
//     the apply loop).
//   - setEx fails OPEN on unknown key shape (forwards to inner so future
//     hot-cache uses can't be silently black-holed).
//   - Metric / log callbacks are wrapped in try-catch so a buggy hook
//     can't break the apply loop.
//   - Read / del paths always pass through regardless of ownership.

'use strict';

const {
    OwnershipGatedHotCache,
} = require('../src/realtime-fanout/crdt/adapters/OwnershipGatedHotCache');

function makeInner(overrides = {}) {
    return {
        setEx: jest.fn(async () => {}),
        get: jest.fn(async () => null),
        del: jest.fn(async () => {}),
        ...overrides,
    };
}

function makeLogger() {
    return { debug: jest.fn() };
}

// ---------------------------------------------------------------------------
// Constructor validation
// ---------------------------------------------------------------------------

describe('OwnershipGatedHotCache — constructor', () => {
    test('throws when opts is missing entirely', () => {
        expect(() => new OwnershipGatedHotCache())
            .toThrow(/inner is required/);
    });

    test('throws when inner is missing', () => {
        expect(() => new OwnershipGatedHotCache({ isLocal: () => true }))
            .toThrow(/inner is required/);
    });

    test('throws when isLocal is not a function', () => {
        expect(() => new OwnershipGatedHotCache({ inner: makeInner() }))
            .toThrow(/isLocal must be a function/);
        expect(() => new OwnershipGatedHotCache({
            inner: makeInner(),
            isLocal: 'truthy-but-not-a-function',
        })).toThrow(/isLocal must be a function/);
    });
});

// ---------------------------------------------------------------------------
// setEx — owner path
// ---------------------------------------------------------------------------

describe('OwnershipGatedHotCache.setEx — owner path', () => {
    test('isLocal=true forwards args to inner.setEx', async () => {
        const inner = makeInner();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => true,
        });
        const key = 'crdt:snapshot:room-42';
        const buf = Buffer.from([1, 2, 3]);
        await cache.setEx(key, 30, buf);
        expect(inner.setEx).toHaveBeenCalledTimes(1);
        expect(inner.setEx).toHaveBeenCalledWith(key, 30, buf);
    });
});

// ---------------------------------------------------------------------------
// setEx — non-owner path
// ---------------------------------------------------------------------------

describe('OwnershipGatedHotCache.setEx — non-owner skip path', () => {
    test('isLocal=false short-circuits, fires onSkip + debug log', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const logger = makeLogger();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
            onSkip,
            logger,
        });

        await cache.setEx('crdt:snapshot:room-42', 30, Buffer.from('x'));

        expect(inner.setEx).not.toHaveBeenCalled();
        expect(onSkip).toHaveBeenCalledTimes(1);
        expect(onSkip).toHaveBeenCalledWith('not_owner', 'room-42');
        expect(logger.debug).toHaveBeenCalledWith(
            expect.stringContaining('skipped non-owner write'),
            { channelId: 'room-42', reason: 'not_owner' }
        );
    });

    test('skip resolves cleanly when onSkip is undefined', async () => {
        const inner = makeInner();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
        });
        await expect(
            cache.setEx('crdt:snapshot:room-42', 30, Buffer.from('x'))
        ).resolves.toBeUndefined();
        expect(inner.setEx).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// setEx — fail-OPEN cases
// ---------------------------------------------------------------------------

describe('OwnershipGatedHotCache.setEx — fail-OPEN safeguards', () => {
    test('unknown key prefix → writes to inner (future hot-cache uses not black-holed)', async () => {
        const inner = makeInner();
        const isLocal = jest.fn(() => false);
        const cache = new OwnershipGatedHotCache({ inner, isLocal });
        await cache.setEx('not-a-snapshot-key:abc', 30, Buffer.from('x'));
        expect(inner.setEx).toHaveBeenCalledTimes(1);
        expect(isLocal).not.toHaveBeenCalled();
    });

    test('empty channelId after prefix → writes to inner (defensive)', async () => {
        const inner = makeInner();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
        });
        await cache.setEx('crdt:snapshot:', 30, Buffer.from('x'));
        expect(inner.setEx).toHaveBeenCalledTimes(1);
    });

    test('isLocal throws → write proceeds (predicate cannot break the apply loop)', async () => {
        const inner = makeInner();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => {
                throw new Error('predicate boom');
            },
        });
        await cache.setEx('crdt:snapshot:room-42', 30, Buffer.from('x'));
        expect(inner.setEx).toHaveBeenCalledTimes(1);
    });
});

// ---------------------------------------------------------------------------
// setEx — metric / log fail-soft
// ---------------------------------------------------------------------------

describe('OwnershipGatedHotCache.setEx — metric/log fail-soft', () => {
    test('onSkip throwing does not break the skip path', async () => {
        const inner = makeInner();
        const onSkip = jest.fn(() => {
            throw new Error('metric exporter dead');
        });
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
            onSkip,
        });
        await expect(
            cache.setEx('crdt:snapshot:room-42', 30, Buffer.from('x'))
        ).resolves.toBeUndefined();
        expect(inner.setEx).not.toHaveBeenCalled();
    });

    test('logger.debug throwing does not break the skip path', async () => {
        const inner = makeInner();
        const logger = {
            debug: jest.fn(() => {
                throw new Error('logger transport dead');
            }),
        };
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
            logger,
        });
        await expect(
            cache.setEx('crdt:snapshot:room-42', 30, Buffer.from('x'))
        ).resolves.toBeUndefined();
        expect(inner.setEx).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// Read / del — pass-through
// ---------------------------------------------------------------------------

describe('OwnershipGatedHotCache — read/del always pass through', () => {
    test('get forwards to inner regardless of ownership', async () => {
        const inner = makeInner({
            get: jest.fn(async () => Buffer.from('cached')),
        });
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
        });
        const result = await cache.get('crdt:snapshot:room-42');
        expect(inner.get).toHaveBeenCalledWith('crdt:snapshot:room-42');
        expect(result.toString()).toBe('cached');
    });

    test('del forwards to inner regardless of ownership', async () => {
        const inner = makeInner();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
        });
        await cache.del('crdt:snapshot:room-42');
        expect(inner.del).toHaveBeenCalledWith('crdt:snapshot:room-42');
    });
});
