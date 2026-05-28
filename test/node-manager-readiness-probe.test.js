// test/node-manager-readiness-probe.test.js
//
// PR-W1.5 (2026-05-25): readiness probe gate.
//
// NodeManager.readinessProbeReady() returns true iff:
//   • HTTP is up (markHttpReady(true))
//   • AND (no clusterManager attached OR clusterManager.state === 'joined')
//   • AND (expectedClusterSize === 1 OR at least one OTHER peer is visible)
//
// ALB target-group probes consume this — at N>1 a node accepts WS only
// after cluster join, so connections don't land on a pod that can't yet
// forward to peers.

const NodeManager = require('../src/core/node-manager');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeManager() {
    return new NodeManager(null, new NoopLogger()); // null redis is fine — probe doesn't touch it
}

function makeClusterManager({ state = 'joined', members = [] } = {}) {
    return {
        state,
        getMembers: jest.fn().mockReturnValue(members),
    };
}

// ─── default posture (nothing wired) ──────────────────────────────────────────

describe('NodeManager.readinessProbeReady() — default posture', () => {
    test('returns false before markHttpReady is called', () => {
        const nm = makeManager();
        expect(nm.readinessProbeReady()).toBe(false);
    });

    test('returns true after markHttpReady, with no clusterManager attached (single-node legacy)', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('markHttpReady(false) takes the probe red again', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        expect(nm.readinessProbeReady()).toBe(true);
        nm.markHttpReady(false);
        expect(nm.readinessProbeReady()).toBe(false);
    });
});

// ─── clusterManager state gate ────────────────────────────────────────────────

describe('NodeManager.readinessProbeReady() — clusterManager state gate', () => {
    test('returns false while clusterManager.state === "joining"', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        nm.attachClusterManager(makeClusterManager({ state: 'joining' }), 1);
        expect(nm.readinessProbeReady()).toBe(false);
    });

    test('returns true once clusterManager.state === "joined" at N=1', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        nm.attachClusterManager(makeClusterManager({ state: 'joined' }), 1);
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('returns false for any non-"joined" state (e.g. "left")', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        nm.attachClusterManager(makeClusterManager({ state: 'left' }), 1);
        expect(nm.readinessProbeReady()).toBe(false);
    });

    test('accepts state as a function (some DC builds expose it that way)', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        const cm = { state: () => 'joined', getMembers: () => [] };
        nm.attachClusterManager(cm, 1);
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('returns false if state() throws', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        const cm = { state: () => { throw new Error('boom'); }, getMembers: () => [] };
        nm.attachClusterManager(cm, 1);
        expect(nm.readinessProbeReady()).toBe(false);
    });
});

// ─── peer-count gate (N>1) ────────────────────────────────────────────────────

describe('NodeManager.readinessProbeReady() — peer-count gate (N>1)', () => {
    test('returns false when joined but no peers visible at N>1', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        nm.attachClusterManager(makeClusterManager({ state: 'joined', members: [] }), 2);
        expect(nm.readinessProbeReady()).toBe(false);
    });

    test('returns false when only self is in the member list at N>1', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        nm.attachClusterManager(
            makeClusterManager({ state: 'joined', members: [{ id: nm.nodeId }] }),
            2,
        );
        expect(nm.readinessProbeReady()).toBe(false);
    });

    test('returns true when ≥1 OTHER peer is visible at N>1', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        nm.attachClusterManager(
            makeClusterManager({
                state: 'joined',
                members: [{ id: nm.nodeId }, { id: 'peer-2' }],
            }),
            2,
        );
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('also accepts `nodeId` (not just `id`) field on members', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        nm.attachClusterManager(
            makeClusterManager({
                state: 'joined',
                members: [{ nodeId: 'peer-x' }],
            }),
            3,
        );
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('falls back to clusterManager.members array when getMembers is missing', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        const cm = {
            state: 'joined',
            members: [{ id: 'peer-y' }],
        };
        nm.attachClusterManager(cm, 2);
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('returns false if getMembers throws', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        const cm = { state: 'joined', getMembers: () => { throw new Error('rpc fail'); } };
        nm.attachClusterManager(cm, 2);
        expect(nm.readinessProbeReady()).toBe(false);
    });

    test('peer count is NOT required at N=1 (single-node opt-in)', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        nm.attachClusterManager(makeClusterManager({ state: 'joined', members: [] }), 1);
        expect(nm.readinessProbeReady()).toBe(true);
    });
});

// ─── attach is idempotent ─────────────────────────────────────────────────────

describe('NodeManager.attachClusterManager() — idempotency', () => {
    test('later attach overrides the earlier one', () => {
        const nm = makeManager();
        nm.markHttpReady(true);

        nm.attachClusterManager(makeClusterManager({ state: 'joining' }), 2);
        expect(nm.readinessProbeReady()).toBe(false);

        nm.attachClusterManager(
            makeClusterManager({ state: 'joined', members: [{ id: 'peer-a' }] }),
            2,
        );
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('attaching null detaches the substrate (probe falls back to HTTP-only)', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        nm.attachClusterManager(makeClusterManager({ state: 'joining' }), 2);
        expect(nm.readinessProbeReady()).toBe(false);

        nm.attachClusterManager(null, 1);
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('non-numeric expectedSize falls back to 1 (defensive)', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        // @ts-expect-error
        nm.attachClusterManager(makeClusterManager({ state: 'joined' }), 'banana');
        expect(nm._expectedClusterSize).toBe(1);
        expect(nm.readinessProbeReady()).toBe(true);
    });
});

// ─── integration: WS acceptance gate ──────────────────────────────────────────

describe('NodeManager.readinessProbeReady() — WS acceptance ordering at N>1', () => {
    test('node only accepts WS after cluster join (mock-substrate scenario)', () => {
        const nm = makeManager();
        // Bootstrap order matches server.ts: HTTP comes up first, then
        // cluster substrate is wired. ALB probes during the gap → red.
        nm.markHttpReady(true);
        expect(nm.readinessProbeReady()).toBe(true); // single-node legacy still ready

        // Operator opts into N=2 by attaching the substrate. Probe goes
        // red until the cluster has joined gossip AND can see a peer.
        const cm = makeClusterManager({ state: 'joining', members: [] });
        nm.attachClusterManager(cm, 2);
        expect(nm.readinessProbeReady()).toBe(false);

        // Cluster manager transitions to joined; still no peers yet.
        cm.state = 'joined';
        expect(nm.readinessProbeReady()).toBe(false);

        // First peer becomes visible. Probe flips green.
        cm.getMembers.mockReturnValue([{ id: nm.nodeId }, { id: 'peer-b' }]);
        expect(nm.readinessProbeReady()).toBe(true);
    });
});
