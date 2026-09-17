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

// F20 — readinessProbeReady() now checks a formation-grace window
// (WSG_CLUSTER_FORMATION_GRACE_MS, default 180s — see cluster-health.ts)
// before failing the 'partitioned' and peer-count gates. A fresh jest
// worker's `process.uptime()` is always well under that default, so
// EVERY test below would silently be "in grace" (probe reports ready
// regardless of the scenario under test) unless grace is disabled here.
// The dedicated "formation grace window" describe block below re-enables
// it explicitly to test the grace behavior itself.
const ORIGINAL_GRACE_MS = process.env.WSG_CLUSTER_FORMATION_GRACE_MS;
beforeEach(() => {
    process.env.WSG_CLUSTER_FORMATION_GRACE_MS = '0';
});
afterEach(() => {
    if (ORIGINAL_GRACE_MS === undefined) delete process.env.WSG_CLUSTER_FORMATION_GRACE_MS;
    else process.env.WSG_CLUSTER_FORMATION_GRACE_MS = ORIGINAL_GRACE_MS;
});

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

// ─── F20: real distributed-core ClusterManager API surface ───────────────────
//
// distributed-core's ClusterManager has NO `getMembers()` method and NO
// `.members` array — only `getMembership(): Map<id, MembershipEntry>` and
// `getAliveMembers(): MembershipEntry[]`. The prior implementation probed for
// the wrong surface, so `peers` was always `[]` against the real class and
// `/ready` 503'd forever once WSG_EXPECTED_CLUSTER_SIZE > 1. These test
// doubles expose ONLY the real API (no getMembers/.members) to catch that
// regression returning.

describe('NodeManager.readinessProbeReady() — real ClusterManager API (F20)', () => {
    test('getAliveMembers() (self-inclusive) with 1 other member → ready', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        const cm = {
            state: 'joined',
            getAliveMembers: jest.fn().mockReturnValue([{ id: nm.nodeId }, { id: 'peer-2' }]),
        };
        nm.attachClusterManager(cm, 2);
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('getAliveMembers() returning only self → not ready', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        const cm = {
            state: 'joined',
            getAliveMembers: jest.fn().mockReturnValue([{ id: nm.nodeId }]),
        };
        nm.attachClusterManager(cm, 2);
        expect(nm.readinessProbeReady()).toBe(false);
    });

    test('falls back to getMembership() Map (self-inclusive) when getAliveMembers is absent', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        const membership = new Map([[nm.nodeId, {}], ['peer-2', {}]]);
        const cm = {
            state: 'joined',
            getMembership: jest.fn().mockReturnValue(membership),
        };
        nm.attachClusterManager(cm, 2);
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('getAliveMembers() is preferred over a stale getMembership()', () => {
        const nm = makeManager();
        nm.markHttpReady(true);
        const cm = {
            state: 'joined',
            getAliveMembers: jest.fn().mockReturnValue([{ id: nm.nodeId }, { id: 'peer-2' }]),
            getMembership: jest.fn().mockReturnValue(new Map([[nm.nodeId, {}]])), // would say "no peers"
        };
        nm.attachClusterManager(cm, 2);
        expect(nm.readinessProbeReady()).toBe(true);
        expect(cm.getMembership).not.toHaveBeenCalled();
    });
});

// ─── F20: formation grace window ──────────────────────────────────────────────

describe('NodeManager.readinessProbeReady() — formation grace window (F20)', () => {
    test('0 peers at N>1 is tolerated inside a generous grace window', () => {
        process.env.WSG_CLUSTER_FORMATION_GRACE_MS = '600000'; // 10 min — far longer than this test run
        const nm = makeManager();
        nm.markHttpReady(true);
        nm.attachClusterManager(makeClusterManager({ state: 'joined', members: [] }), 2);
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('a partitioned cluster-health snapshot is tolerated inside the grace window', () => {
        process.env.WSG_CLUSTER_FORMATION_GRACE_MS = '600000';
        const nm = makeManager();
        nm.markHttpReady(true);
        nm._clusterHealthSnapshot = {
            status: 'partitioned', gossipPeers: 0, redisPeers: 1, redisReachable: true,
        };
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('grace explicitly disabled (0) restores the strict partitioned 503', () => {
        process.env.WSG_CLUSTER_FORMATION_GRACE_MS = '0';
        const nm = makeManager();
        nm.markHttpReady(true);
        nm._clusterHealthSnapshot = {
            status: 'partitioned', gossipPeers: 0, redisPeers: 1, redisReachable: true,
        };
        expect(nm.readinessProbeReady()).toBe(false);
    });

    test('grace explicitly disabled (0) restores the strict 0-peer 503', () => {
        process.env.WSG_CLUSTER_FORMATION_GRACE_MS = '0';
        const nm = makeManager();
        nm.markHttpReady(true);
        nm.attachClusterManager(makeClusterManager({ state: 'joined', members: [] }), 2);
        expect(nm.readinessProbeReady()).toBe(false);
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
