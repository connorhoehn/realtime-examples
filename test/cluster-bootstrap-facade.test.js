'use strict';
// test/cluster-bootstrap-facade.test.js
//
// Branch coverage for bootstrapGatewayCluster — the facade (size=1) path.
// Mocks distributed-core and observability/metrics so the async bootstrap
// function exercises every major code path without a real cluster.

jest.mock('distributed-core', () => ({
    Cluster: { create: jest.fn() },
    RebalanceManager: jest.fn(),
    PeerMessaging: jest.fn(),
    EntityRegistryFactory: { create: jest.fn() },
    loadOrCreateNodeId: jest.fn(),
    HashPlacement: jest.fn(),
}));

jest.mock('../src/observability/metrics', () => ({
    getRegistry: jest.fn().mockReturnValue({ __mock: true }),
}));

// Wave 7 Stream 4.3: mock RedisPeerRegister so we can inject pre-boot peer
// snapshots and assert that Cluster.create receives seedNodes.
jest.mock('../src/cluster/redis-peer-register', () => ({
    RedisPeerRegister: jest.fn(),
}));

const dc = require('distributed-core');
const rpr = require('../src/cluster/redis-peer-register');
const { bootstrapGatewayCluster } = require('../src/cluster/cluster-bootstrap');

// ── helpers ─────────────────────────────────────────────────────────────────

function mkLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}
function mkClusterManager() {
    return { stop: jest.fn().mockResolvedValue(undefined), transport: {} };
}
function mkCluster(extra = {}) {
    return {
        start: jest.fn().mockResolvedValue(undefined),
        stop: jest.fn().mockResolvedValue(undefined),
        router: {}, registry: {},
        clusterManager: mkClusterManager(),
        ...extra,
    };
}
function mkRM() {
    return { start: jest.fn().mockResolvedValue(undefined), stop: jest.fn().mockResolvedValue(undefined) };
}
function mkPM() { return { start: jest.fn(), stop: jest.fn() }; }
function mkPR() {
    return { start: jest.fn().mockResolvedValue(undefined), stop: jest.fn().mockResolvedValue(undefined) };
}
// Wave 7 Stream 4.3: helper for a mock RedisPeerRegister instance.
// peers = array of { nodeId, addr } entries for listPeers() to return.
function mkRedisPeerRegister(peers = []) {
    return {
        register: jest.fn().mockResolvedValue(undefined),
        unregister: jest.fn().mockResolvedValue(undefined),
        listPeers: jest.fn().mockResolvedValue(peers),
    };
}
function opts(extra = {}) {
    return { enableOwnershipRouting: true, metrics: false, teardownDelayMs: 0, logger: mkLogger(), ...extra };
}

let cluster, rm, pm, pr;

beforeEach(() => {
    jest.resetAllMocks();
    cluster = mkCluster();
    rm = mkRM();
    pm = mkPM();
    pr = mkPR();
    dc.Cluster.create.mockResolvedValue(cluster);
    dc.RebalanceManager.mockImplementation(() => rm);
    dc.PeerMessaging.mockImplementation(() => pm);
    dc.EntityRegistryFactory.create.mockReturnValue(pr);
    dc.loadOrCreateNodeId.mockResolvedValue('loaded-node-id');
    const metricsModule = require('../src/observability/metrics');
    metricsModule.getRegistry.mockReturnValue({ __mock: true });
    // Default: RedisPeerRegister constructor returns null-like — tests that need
    // a real register instance override this per-test.
    rpr.RedisPeerRegister.mockImplementation(() => mkRedisPeerRegister([]));
    delete process.env.WSG_PRESENCE_REGISTRY_ENABLED;
});

afterEach(() => { delete process.env.WSG_PRESENCE_REGISTRY_ENABLED; });

// ── feature-flag gate ────────────────────────────────────────────────────────

describe('bootstrapGatewayCluster — feature-flag gate', () => {
    test('returns null when ownership routing is disabled', async () => {
        const r = await bootstrapGatewayCluster({ enableOwnershipRouting: false, logger: mkLogger() });
        expect(r).toBeNull();
        expect(dc.Cluster.create).not.toHaveBeenCalled();
    });

    // PR-W1.2 (2026-05-25): default flipped to ON. Absent flag now
    // bootstraps the substrate at N=1 (quiet dogfood).
    test('bootstraps the substrate when flag is absent (default ON since PR-W1.2)', async () => {
        const prior = process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        try {
            const r = await bootstrapGatewayCluster({
                logger: mkLogger(),
                metrics: false,
                teardownDelayMs: 0,
            });
            expect(r).not.toBeNull();
            expect(dc.Cluster.create).toHaveBeenCalled();
        } finally {
            if (prior === undefined) delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
            else process.env.WSG_ENABLE_OWNERSHIP_ROUTING = prior;
        }
    });

    test('returns null when env explicitly says "false"', async () => {
        const prior = process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'false';
        try {
            const r = await bootstrapGatewayCluster({ logger: mkLogger() });
            expect(r).toBeNull();
            expect(dc.Cluster.create).not.toHaveBeenCalled();
        } finally {
            if (prior === undefined) delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
            else process.env.WSG_ENABLE_OWNERSHIP_ROUTING = prior;
        }
    });
});

// ── nodeId resolution ────────────────────────────────────────────────────────

describe('bootstrapGatewayCluster — nodeId resolution', () => {
    test('generates ephemeral nodeId when no identityFile in test env', async () => {
        const r = await bootstrapGatewayCluster(opts());
        expect(r.nodeId).toMatch(/^wsg-/);
        expect(dc.loadOrCreateNodeId).not.toHaveBeenCalled();
    });

    test('loads nodeId from identityFile when provided', async () => {
        const r = await bootstrapGatewayCluster(opts({ identityFile: '/tmp/gw-id' }));
        expect(r.nodeId).toBe('loaded-node-id');
        expect(dc.loadOrCreateNodeId).toHaveBeenCalledWith('/tmp/gw-id');
    });

    test('falls back to ephemeral nodeId when loadOrCreateNodeId throws', async () => {
        dc.loadOrCreateNodeId.mockRejectedValue(new Error('disk error'));
        const r = await bootstrapGatewayCluster(opts({ identityFile: '/tmp/gw-id' }));
        expect(r.nodeId).toMatch(/^wsg-/);
    });

    test('opts.nodeId used directly — skips loadOrCreateNodeId', async () => {
        const r = await bootstrapGatewayCluster(opts({ nodeId: 'pinned-id', identityFile: '/tmp/gw-id' }));
        expect(r.nodeId).toBe('pinned-id');
        expect(dc.loadOrCreateNodeId).not.toHaveBeenCalled();
    });
});

// ── attachRebalanceManager ───────────────────────────────────────────────────

describe('bootstrapGatewayCluster — attachRebalanceManager', () => {
    test('calls attachRebalanceManager when present on cluster', async () => {
        const attachRM = jest.fn();
        cluster.attachRebalanceManager = attachRM;
        const r = await bootstrapGatewayCluster(opts());
        expect(attachRM).toHaveBeenCalledWith(r.rebalanceManager);
    });

    test('logs warn and continues when attachRebalanceManager throws', async () => {
        const logger = mkLogger();
        cluster.attachRebalanceManager = jest.fn().mockImplementation(() => { throw new Error('attach fail'); });
        const r = await bootstrapGatewayCluster(opts({ logger }));
        expect(logger.warn).toHaveBeenCalled();
        expect(r).not.toBeNull();
    });
});

// ── PeerMessaging ────────────────────────────────────────────────────────────

describe('bootstrapGatewayCluster — PeerMessaging', () => {
    test('starts peerMessaging and returns it in result', async () => {
        const r = await bootstrapGatewayCluster(opts());
        expect(pm.start).toHaveBeenCalled();
        expect(r.peerMessaging).toBe(pm);
    });

    test('peerMessaging=null when PeerMessaging constructor throws', async () => {
        dc.PeerMessaging.mockImplementation(() => { throw new Error('pm fail'); });
        const r = await bootstrapGatewayCluster(opts());
        expect(r.peerMessaging).toBeNull();
    });

    test('peerMessaging=null when peerMessaging.start() throws', async () => {
        pm.start.mockImplementation(() => { throw new Error('pm start fail'); });
        const r = await bootstrapGatewayCluster(opts());
        expect(r.peerMessaging).toBeNull();
    });
});

// ── presenceRegistry ─────────────────────────────────────────────────────────

describe('bootstrapGatewayCluster — presenceRegistry', () => {
    test('starts presenceRegistry always (Phase 59-lite: flag removed)', async () => {
        const r = await bootstrapGatewayCluster(opts());
        expect(pr.start).toHaveBeenCalled();
        expect(r.presenceRegistry).toBe(pr);
    });

    test('presenceRegistry=null when start() throws', async () => {
        pr.start.mockRejectedValue(new Error('start fail'));
        const r = await bootstrapGatewayCluster(opts());
        expect(r.presenceRegistry).toBeNull();
    });
});

// ── metrics resolution ────────────────────────────────────────────────────────

describe('bootstrapGatewayCluster — metrics resolution', () => {
    test('metrics=false → cluster created without metrics field', async () => {
        await bootstrapGatewayCluster(opts({ metrics: false }));
        const [config] = dc.Cluster.create.mock.calls;
        expect(config[0].metrics).toBeUndefined();
    });

    test('explicit metrics object forwarded to Cluster.create', async () => {
        const myMetrics = { register: jest.fn() };
        await bootstrapGatewayCluster(opts({ metrics: myMetrics }));
        const [config] = dc.Cluster.create.mock.calls;
        expect(config[0].metrics).toBe(myMetrics);
    });

    test('no metrics opt → auto-require path (observability module) resolves successfully', async () => {
        const o = opts();
        delete o.metrics;
        const r = await bootstrapGatewayCluster(o);
        expect(r).not.toBeNull();
        expect(dc.Cluster.create).toHaveBeenCalled();
    });
});

// ── shutdown ──────────────────────────────────────────────────────────────────

describe('bootstrapGatewayCluster — shutdown', () => {
    test('shutdown() stops all services (with presenceRegistry)', async () => {
        const r = await bootstrapGatewayCluster(opts());
        await r.shutdown();
        expect(cluster.clusterManager.stop).toHaveBeenCalled();
        expect(rm.stop).toHaveBeenCalled();
        expect(pm.stop).toHaveBeenCalled();
        expect(pr.stop).toHaveBeenCalled();
        expect(cluster.stop).toHaveBeenCalled();
    });

    test('shutdown() is idempotent — second call skipped', async () => {
        const r = await bootstrapGatewayCluster(opts());
        await r.shutdown();
        await r.shutdown();
        expect(cluster.clusterManager.stop).toHaveBeenCalledTimes(1);
        expect(cluster.stop).toHaveBeenCalledTimes(1);
    });

    test('shutdown() continues when clusterManager.stop throws', async () => {
        cluster.clusterManager.stop.mockRejectedValue(new Error('cm stop fail'));
        const r = await bootstrapGatewayCluster(opts());
        await expect(r.shutdown()).resolves.toBeUndefined();
        expect(cluster.stop).toHaveBeenCalled();
    });

    test('shutdown() continues when rebalanceManager.stop throws', async () => {
        rm.stop.mockRejectedValue(new Error('rm stop fail'));
        const r = await bootstrapGatewayCluster(opts());
        await expect(r.shutdown()).resolves.toBeUndefined();
        expect(cluster.stop).toHaveBeenCalled();
    });

    test('shutdown() continues when peerMessaging.stop throws', async () => {
        pm.stop.mockImplementation(() => { throw new Error('pm stop fail'); });
        const r = await bootstrapGatewayCluster(opts());
        await expect(r.shutdown()).resolves.toBeUndefined();
    });

    test('shutdown() continues when presenceRegistry.stop throws', async () => {
        pr.stop.mockRejectedValue(new Error('pr stop fail'));
        const r = await bootstrapGatewayCluster(opts());
        await expect(r.shutdown()).resolves.toBeUndefined();
        expect(cluster.stop).toHaveBeenCalled();
    });

    test('shutdown() continues when cluster.stop throws', async () => {
        cluster.stop.mockRejectedValue(new Error('cluster stop fail'));
        const r = await bootstrapGatewayCluster(opts());
        await expect(r.shutdown()).resolves.toBeUndefined();
    });
});

// ── Wave 7 Stream 4.3: pre-boot seedNodes from Redis peer register ────────────
//
// Verifies that bootstrapViaFacade() passes transport.seedNodes to Cluster.create()
// when Redis already contains peer registrations (i.e. other pods are live).
// This closes the gossipPeers=0 split-brain where every pod booted with an empty
// gossip ring because the peer register was constructed after Cluster.create().
// (Consumer audit G4, 2026-06-12.)

describe('bootstrapGatewayCluster — pre-boot seed nodes (Wave 7 G4)', () => {
    // Builds opts() with a fake redisClient so tryCreatePeerRegister proceeds
    // past its early-return guard.
    function optsWithRedis(extraPeers = [], extra = {}) {
        const mockRegister = mkRedisPeerRegister(extraPeers);
        rpr.RedisPeerRegister.mockImplementation(() => mockRegister);
        return {
            ...opts(extra),
            redisClient: { __fakeRedis: true },
            peerRegisterEnv: 'test',
            advertisedAddr: '10.0.0.1:4000',
        };
    }

    test('Cluster.create receives non-empty seedNodes when Redis has 2+ peer registrations', async () => {
        const peers = [
            { nodeId: 'pod-A', addr: '10.0.0.2:4000' },
            { nodeId: 'pod-B', addr: '10.0.0.3:4000' },
        ];
        await bootstrapGatewayCluster(optsWithRedis(peers, { transport: 'tcp' }));

        const [clusterConfig] = dc.Cluster.create.mock.calls[0];
        expect(clusterConfig.transport.seedNodes).toEqual(['10.0.0.2:4000', '10.0.0.3:4000']);
    });

    test('Cluster.create receives empty seedNodes when Redis peer register returns 0 peers', async () => {
        await bootstrapGatewayCluster(optsWithRedis([], { transport: 'tcp' }));

        const [clusterConfig] = dc.Cluster.create.mock.calls[0];
        // No seedNodes key, or empty array — either is acceptable.
        const seeds = clusterConfig.transport.seedNodes;
        expect(!seeds || seeds.length === 0).toBe(true);
    });

    test('Cluster.create is not given seedNodes when transport is in-memory (local dev / test)', async () => {
        const peers = [{ nodeId: 'pod-A', addr: '10.0.0.2:4000' }];
        // in-memory transport: seedNodes are irrelevant and must not be injected
        await bootstrapGatewayCluster(optsWithRedis(peers, { transport: 'in-memory' }));

        const [clusterConfig] = dc.Cluster.create.mock.calls[0];
        expect(clusterConfig.transport.type).toBe('in-memory');
        expect(clusterConfig.transport.seedNodes).toBeUndefined();
    });

    test('own nodeId is filtered from seedNodes to avoid self-dial', async () => {
        const myNodeId = 'my-own-node';
        const peers = [
            { nodeId: myNodeId, addr: '10.0.0.1:4000' },   // self — must be excluded
            { nodeId: 'pod-B', addr: '10.0.0.3:4000' },
        ];
        await bootstrapGatewayCluster({
            ...optsWithRedis(peers, { transport: 'tcp' }),
            nodeId: myNodeId,
        });

        const [clusterConfig] = dc.Cluster.create.mock.calls[0];
        expect(clusterConfig.transport.seedNodes).toEqual(['10.0.0.3:4000']);
        expect(clusterConfig.transport.seedNodes).not.toContain('10.0.0.1:4000');
    });

    test('bootstrap continues (fail-soft) when listPeers() rejects', async () => {
        const mockRegister = mkRedisPeerRegister([]);
        mockRegister.listPeers.mockRejectedValue(new Error('Redis timeout'));
        rpr.RedisPeerRegister.mockImplementation(() => mockRegister);

        const r = await bootstrapGatewayCluster({
            ...opts({ transport: 'tcp' }),
            redisClient: { __fakeRedis: true },
            peerRegisterEnv: 'test',
            advertisedAddr: '10.0.0.1:4000',
        });

        // Should still boot successfully despite listPeers() throwing.
        expect(r).not.toBeNull();
        expect(dc.Cluster.create).toHaveBeenCalled();
    });

    test('peerRegister is surfaced on the bootstrap result', async () => {
        const peers = [{ nodeId: 'pod-A', addr: '10.0.0.2:4000' }];
        const r = await bootstrapGatewayCluster(optsWithRedis(peers, { transport: 'tcp' }));
        expect(r.peerRegister).not.toBeNull();
    });
});
