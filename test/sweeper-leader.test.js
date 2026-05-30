// test/sweeper-leader.test.js
//
// Unit tests for createSweeperLeader (PR-W2.4, src/services/sweeper-leader.ts).
//
// The SweeperLeader primitive gates cluster-wide sweepers (call-invite TTL
// reaper, presence-stale-clients pruner, …) so that under N>1 only the
// sentinel-owning node fires its periodic tick; the other N-1 nodes skip
// the tick and bump a `cleanup_skipped_total{reason='not_leader'}` counter.
// A regression in either the four `isLeader()` branches or the fail-soft
// `claim()` / `release()` contract would silently re-introduce N concurrent
// sweeps racing on shared Redis state. These tests pin both surfaces in
// pure-JS (no Redis, no ownership-service singleton, no cluster).

const {
    createSweeperLeader,
    SWEEPER_SENTINELS,
} = require('../src/services/sweeper-leader');

function makeOwnershipServiceStub({
    enabled = true,
    owner = null,
    claimImpl,
    releaseImpl,
    omit = [],
} = {}) {
    const svc = {
        isEnabled: () => enabled,
        getOwner: () => owner,
        claim: claimImpl || (async () => null),
        release: releaseImpl || (async () => undefined),
    };
    for (const method of omit) delete svc[method];
    return svc;
}

function makeRecordingLogger() {
    const calls = [];
    return {
        calls,
        warn: (msg, meta) => calls.push({ msg, meta }),
    };
}

// ─── Construction + constants ────────────────────────────────────────────────

describe('createSweeperLeader — construction', () => {
    test('throws when sentinel is empty string', () => {
        expect(() =>
            createSweeperLeader({ ownershipService: null, sentinel: '' })
        ).toThrow(/sentinel is required/);
    });

    test('throws when sentinel is undefined', () => {
        expect(() =>
            createSweeperLeader({ ownershipService: null })
        ).toThrow(/sentinel is required/);
    });

    test('returns object exposing sentinel string + claim/isLeader/release', () => {
        const leader = createSweeperLeader({
            ownershipService: null,
            sentinel: '__leader:test-feature',
        });
        expect(leader.sentinel).toBe('__leader:test-feature');
        expect(typeof leader.claim).toBe('function');
        expect(typeof leader.isLeader).toBe('function');
        expect(typeof leader.release).toBe('function');
    });
});

describe('SWEEPER_SENTINELS', () => {
    test('exports CALL_INVITE + PRESENCE_STALE with reserved __leader: prefix', () => {
        expect(SWEEPER_SENTINELS.CALL_INVITE).toBe('__leader:call-sweep');
        expect(SWEEPER_SENTINELS.PRESENCE_STALE).toBe('__leader:presence-sweep');
    });

    test('object is frozen so callers cannot mutate the naming convention', () => {
        expect(Object.isFrozen(SWEEPER_SENTINELS)).toBe(true);
        // Non-strict assignment is silently dropped on frozen objects; assert
        // the property survived rather than expecting a throw.
        try {
            SWEEPER_SENTINELS.CALL_INVITE = 'tampered';
        } catch (_) {
            /* strict mode would throw; non-strict silently no-ops */
        }
        expect(SWEEPER_SENTINELS.CALL_INVITE).toBe('__leader:call-sweep');
    });
});

// ─── isLeader — flag-OFF / disabled paths (returns true) ─────────────────────

describe('isLeader — disabled paths return true (single-node fast path)', () => {
    test('ownershipService === null → leader on every node', () => {
        const leader = createSweeperLeader({
            ownershipService: null,
            sentinel: '__leader:x',
        });
        expect(leader.isLeader()).toBe(true);
    });

    test('ownershipService === undefined → leader on every node', () => {
        const leader = createSweeperLeader({
            ownershipService: undefined,
            sentinel: '__leader:x',
        });
        expect(leader.isLeader()).toBe(true);
    });

    test('svc.isEnabled() returns false → leader on every node', () => {
        const svc = makeOwnershipServiceStub({ enabled: false });
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:x',
        });
        expect(leader.isLeader()).toBe(true);
    });

    test('svc missing getOwner method → leader on every node (defensive)', () => {
        const svc = makeOwnershipServiceStub({ omit: ['getOwner'] });
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:x',
        });
        expect(leader.isLeader()).toBe(true);
    });
});

// ─── isLeader — flag-ON paths ────────────────────────────────────────────────

describe('isLeader — enabled paths', () => {
    test('getOwner returns null (claim not propagated yet) → leader', () => {
        const svc = makeOwnershipServiceStub({ owner: null });
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:x',
        });
        expect(leader.isLeader()).toBe(true);
    });

    test('this node owns sentinel (isLocal: true) → leader', () => {
        const svc = makeOwnershipServiceStub({
            owner: { ownerId: 'node-self', isLocal: true },
        });
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:x',
        });
        expect(leader.isLeader()).toBe(true);
    });

    test('peer owns sentinel (isLocal: false) → NOT leader', () => {
        const svc = makeOwnershipServiceStub({
            owner: { ownerId: 'node-peer', isLocal: false },
        });
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:x',
        });
        expect(leader.isLeader()).toBe(false);
    });
});

// ─── claim — fail-soft contract ──────────────────────────────────────────────

describe('claim — fail-soft contract', () => {
    test('disabled svc → resolves no-op, never calls svc.claim', async () => {
        const claimCalls = [];
        const svc = makeOwnershipServiceStub({
            enabled: false,
            claimImpl: async (s) => {
                claimCalls.push(s);
                return null;
            },
        });
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:x',
        });
        await expect(leader.claim()).resolves.toBeUndefined();
        expect(claimCalls).toEqual([]);
    });

    test('null svc → resolves no-op', async () => {
        const leader = createSweeperLeader({
            ownershipService: null,
            sentinel: '__leader:x',
        });
        await expect(leader.claim()).resolves.toBeUndefined();
    });

    test('enabled svc → forwards sentinel to svc.claim', async () => {
        const claimCalls = [];
        const svc = makeOwnershipServiceStub({
            claimImpl: async (s) => {
                claimCalls.push(s);
                return 'node-self';
            },
        });
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:my-feature',
        });
        await leader.claim();
        expect(claimCalls).toEqual(['__leader:my-feature']);
    });

    test('svc.claim throws → resolves (no rethrow) AND logger.warn fires with sentinel + error', async () => {
        const svc = makeOwnershipServiceStub({
            claimImpl: async () => {
                throw new Error('redis EHOSTUNREACH');
            },
        });
        const logger = makeRecordingLogger();
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:x',
            logger,
        });
        await expect(leader.claim()).resolves.toBeUndefined();
        expect(logger.calls).toHaveLength(1);
        expect(logger.calls[0].msg).toContain('claim(__leader:x) failed');
        expect(logger.calls[0].meta).toEqual({ error: 'redis EHOSTUNREACH' });
    });

    test('svc.claim throws without logger configured → still resolves (no crash on missing .warn)', async () => {
        const svc = makeOwnershipServiceStub({
            claimImpl: async () => {
                throw new Error('boom');
            },
        });
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:x',
        });
        await expect(leader.claim()).resolves.toBeUndefined();
    });
});

// ─── release — fail-soft contract ────────────────────────────────────────────

describe('release — fail-soft contract', () => {
    test('disabled svc → resolves no-op, never calls svc.release', async () => {
        const releaseCalls = [];
        const svc = makeOwnershipServiceStub({
            enabled: false,
            releaseImpl: async (s) => {
                releaseCalls.push(s);
            },
        });
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:x',
        });
        await expect(leader.release()).resolves.toBeUndefined();
        expect(releaseCalls).toEqual([]);
    });

    test('null svc → resolves no-op', async () => {
        const leader = createSweeperLeader({
            ownershipService: null,
            sentinel: '__leader:x',
        });
        await expect(leader.release()).resolves.toBeUndefined();
    });

    test('enabled svc → forwards sentinel to svc.release', async () => {
        const releaseCalls = [];
        const svc = makeOwnershipServiceStub({
            releaseImpl: async (s) => {
                releaseCalls.push(s);
            },
        });
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:graceful-shutdown',
        });
        await leader.release();
        expect(releaseCalls).toEqual(['__leader:graceful-shutdown']);
    });

    test('svc.release throws → resolves (no rethrow) AND logger.warn fires with sentinel + error', async () => {
        const svc = makeOwnershipServiceStub({
            releaseImpl: async () => {
                throw new Error('lease lost');
            },
        });
        const logger = makeRecordingLogger();
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:x',
            logger,
        });
        await expect(leader.release()).resolves.toBeUndefined();
        expect(logger.calls).toHaveLength(1);
        expect(logger.calls[0].msg).toContain('release(__leader:x) failed');
        expect(logger.calls[0].meta).toEqual({ error: 'lease lost' });
    });

    test('svc.release throws without logger configured → still resolves (no crash)', async () => {
        const svc = makeOwnershipServiceStub({
            releaseImpl: async () => {
                throw new Error('boom');
            },
        });
        const leader = createSweeperLeader({
            ownershipService: svc,
            sentinel: '__leader:x',
        });
        await expect(leader.release()).resolves.toBeUndefined();
    });
});
