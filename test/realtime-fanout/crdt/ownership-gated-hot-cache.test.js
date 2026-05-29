// test/realtime-fanout/crdt/ownership-gated-hot-cache.test.js
//
// PR-W2.10 — unit tests for OwnershipGatedHotCache.
//
// The wrapper sits between @connorhoehn/realtime-modules/server's
// SnapshotManager (which fires `setEx("crdt:snapshot:<channelId>", ...)`
// after every CRDT update) and the gateway's RedisHotCache adapter.
// Under N>1, only the owner replica's setEx should hit Redis; all
// other replicas must short-circuit silently. Reads (`get`) and
// deletions (`del`) always pass through so non-owner nodes can still
// serve hydrate from cache.
//
// Coverage:
//   - setEx forwards to inner when isLocal=true.
//   - setEx no-ops when isLocal=false; metric + log fire; inner setEx
//     receives ZERO calls.
//   - setEx fails OPEN when isLocal throws (predicate must never break
//     the apply loop).
//   - setEx fails OPEN when key does NOT match the known snapshot prefix
//     (future hot-cache uses must not be silently black-holed).
//   - Read path (get) always passes through regardless of ownership.
//   - Delete path (del) always passes through regardless of ownership.
//   - Constructor input validation.
//   - onSkip + logger callbacks are defensive.

'use strict';

const {
    OwnershipGatedHotCache,
} = require('../../../src/realtime-fanout/crdt/adapters/OwnershipGatedHotCache');

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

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

const KEY = 'crdt:snapshot:doc:abc';
const CH = 'doc:abc';
const PAYLOAD = Buffer.from('payload');

// ---------------------------------------------------------------------------
// Constructor validation
// ---------------------------------------------------------------------------

describe('OwnershipGatedHotCache — constructor', () => {
    test('throws when inner is missing', () => {
        expect(() => new OwnershipGatedHotCache({ isLocal: () => true }))
            .toThrow(/inner is required/);
    });

    test('throws when isLocal is not a function', () => {
        expect(() => new OwnershipGatedHotCache({ inner: makeInner() }))
            .toThrow(/isLocal must be a function/);
        expect(() => new OwnershipGatedHotCache({
            inner: makeInner(),
            isLocal: 'not-a-fn',
        })).toThrow(/isLocal must be a function/);
    });
});

// ---------------------------------------------------------------------------
// setEx — owner case
// ---------------------------------------------------------------------------

describe('OwnershipGatedHotCache.setEx — owner', () => {
    test('forwards to inner when isLocal=true', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: jest.fn(() => true),
            onSkip,
        });

        await cache.setEx(KEY, 60, PAYLOAD);

        expect(inner.setEx).toHaveBeenCalledTimes(1);
        expect(inner.setEx).toHaveBeenCalledWith(KEY, 60, PAYLOAD);
        expect(onSkip).not.toHaveBeenCalled();
    });

    test('parses channelId out of the key and passes it to isLocal', async () => {
        const inner = makeInner();
        const isLocal = jest.fn(() => true);
        const cache = new OwnershipGatedHotCache({ inner, isLocal });

        await cache.setEx(KEY, 60, PAYLOAD);

        expect(isLocal).toHaveBeenCalledWith(CH);
    });
});

// ---------------------------------------------------------------------------
// setEx — non-owner case
// ---------------------------------------------------------------------------

describe('OwnershipGatedHotCache.setEx — non-owner', () => {
    test('no-ops when isLocal=false; inner.setEx receives ZERO calls', async () => {
        const inner = makeInner();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
        });

        await cache.setEx(KEY, 60, PAYLOAD);

        expect(inner.setEx).not.toHaveBeenCalled();
    });

    test('fires onSkip("not_owner", channelId) on skip', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
            onSkip,
        });

        await cache.setEx(KEY, 60, PAYLOAD);

        expect(onSkip).toHaveBeenCalledTimes(1);
        expect(onSkip).toHaveBeenCalledWith('not_owner', CH);
    });

    test('emits a debug breadcrumb on skip when logger is provided', async () => {
        const inner = makeInner();
        const logger = makeLogger();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
            logger,
        });

        await cache.setEx(KEY, 60, PAYLOAD);

        expect(logger.debug).toHaveBeenCalledTimes(1);
        const [msg, ctx] = logger.debug.mock.calls[0];
        expect(msg).toMatch(/skipped non-owner write/);
        expect(ctx).toMatchObject({ channelId: CH, reason: 'not_owner' });
    });

    test('resolves with undefined (matches HotCache.setEx contract)', async () => {
        const inner = makeInner();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
        });
        const ret = await cache.setEx(KEY, 60, PAYLOAD);
        expect(ret).toBeUndefined();
    });

    test('throwing onSkip does not break the no-op return', async () => {
        const inner = makeInner();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
            onSkip: () => { throw new Error('boom'); },
        });
        await expect(cache.setEx(KEY, 60, PAYLOAD)).resolves.toBeUndefined();
        expect(inner.setEx).not.toHaveBeenCalled();
    });

    test('throwing logger.debug does not break the no-op return', async () => {
        const inner = makeInner();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
            logger: { debug: () => { throw new Error('boom'); } },
        });
        await expect(cache.setEx(KEY, 60, PAYLOAD)).resolves.toBeUndefined();
        expect(inner.setEx).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// setEx — fail-OPEN on predicate throw
// ---------------------------------------------------------------------------

describe('OwnershipGatedHotCache.setEx — predicate failure', () => {
    test('forwards to inner when isLocal throws (fail-OPEN)', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => { throw new Error('predicate boom'); },
            onSkip,
        });

        await cache.setEx(KEY, 60, PAYLOAD);

        expect(inner.setEx).toHaveBeenCalledTimes(1);
        expect(onSkip).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// setEx — unknown key shape fails OPEN
// ---------------------------------------------------------------------------

describe('OwnershipGatedHotCache.setEx — unknown key shape', () => {
    test('forwards to inner when key does NOT start with crdt:snapshot:', async () => {
        const inner = makeInner();
        const isLocal = jest.fn(() => false);
        const cache = new OwnershipGatedHotCache({ inner, isLocal });

        await cache.setEx('some:other:key', 60, PAYLOAD);

        expect(inner.setEx).toHaveBeenCalledTimes(1);
        // isLocal should NOT be consulted for unknown key shapes — fail OPEN.
        expect(isLocal).not.toHaveBeenCalled();
    });

    test('forwards to inner when key is exactly the prefix with empty channelId', async () => {
        const inner = makeInner();
        const isLocal = jest.fn(() => false);
        const cache = new OwnershipGatedHotCache({ inner, isLocal });

        await cache.setEx('crdt:snapshot:', 60, PAYLOAD);

        expect(inner.setEx).toHaveBeenCalledTimes(1);
        expect(isLocal).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// Read + delete pass-through
// ---------------------------------------------------------------------------

describe('OwnershipGatedHotCache.get — read pass-through', () => {
    test('forwards to inner regardless of isLocal=true', async () => {
        const inner = makeInner({ get: jest.fn(async () => PAYLOAD) });
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => true,
        });
        const out = await cache.get(KEY);
        expect(out).toBe(PAYLOAD);
        expect(inner.get).toHaveBeenCalledWith(KEY);
    });

    test('forwards to inner even when isLocal=false (hydrate-from-cache is valid on any replica)', async () => {
        const inner = makeInner({ get: jest.fn(async () => PAYLOAD) });
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
        });
        const out = await cache.get(KEY);
        expect(out).toBe(PAYLOAD);
        expect(inner.get).toHaveBeenCalledTimes(1);
    });
});

describe('OwnershipGatedHotCache.del — delete pass-through', () => {
    test('forwards to inner regardless of isLocal=true', async () => {
        const inner = makeInner();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => true,
        });
        await cache.del(KEY);
        expect(inner.del).toHaveBeenCalledWith(KEY);
    });

    test('forwards to inner even when isLocal=false (del is idempotent across replicas)', async () => {
        const inner = makeInner();
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
        });
        await cache.del(KEY);
        expect(inner.del).toHaveBeenCalledTimes(1);
    });
});
