'use strict';
// test/cluster-bootstrap-create-cluster.test.js
//
// Branch coverage for bootstrapViaCreateCluster — the size>1 createCluster() path.
// Mocks distributed-core and observability/metrics; exercises nodeId loading,
// convergence handling, presenceRegistry lifecycle, and all shutdown error paths.

jest.mock('distributed-core', () => ({
    createCluster: jest.fn(),
    EntityRegistryFactory: { create: jest.fn() },
    ResourceRouter: jest.fn(),
    HashPlacement: jest.fn(),
    RebalanceManager: jest.fn(),
    loadOrCreateNodeId: jest.fn(),
}));

jest.mock('../src/observability/metrics', () => ({
    getRegistry: jest.fn().mockReturnValue({ __mock: true }),
}));

const dc = require('distributed-core');
const { bootstrapGatewayCluster } = require('../src/cluster/cluster-bootstrap');

// ── helpers ─────────────────────────────────────────────────────────────────

function mkLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}
function mkNodeHandle(extra = {}) {
    return {
        id: 'node-0',
        getCluster: jest.fn().mockReturnValue({}),
        peer: null,
        stop: jest.fn().mockResolvedValue(undefined),
        ...extra,
    };
}
function mkClusterHandle(nodeHandle) {
    return {
        waitForConvergence: jest.fn().mockResolvedValue(true),
        getNode: jest.fn().mockReturnValue(nodeHandle),
        stop: jest.fn().mockResolvedValue(undefined),
    };
}
function mkRegistry() {
    return { start: jest.fn().mockResolvedValue(undefined), stop: jest.fn().mockResolvedValue(undefined) };
}
function mkRouter() {
    return { start: jest.fn().mockResolvedValue(undefined), stop: jest.fn().mockResolvedValue(undefined) };
}
function mkRM() {
    return { start: jest.fn().mockResolvedValue(undefined), stop: jest.fn().mockResolvedValue(undefined) };
}
function mkPR() {
    return { start: jest.fn().mockResolvedValue(undefined), stop: jest.fn().mockResolvedValue(undefined) };
}
function opts(extra = {}) {
    return { enableOwnershipRouting: true, size: 2, metrics: false, teardownDelayMs: 0, logger: mkLogger(), ...extra };
}

let nodeHandle, clusterHandle, registry, router, rm, pr;

beforeEach(() => {
    jest.resetAllMocks();
    nodeHandle = mkNodeHandle();
    clusterHandle = mkClusterHandle(nodeHandle);
    registry = mkRegistry();
    router = mkRouter();
    rm = mkRM();
    pr = mkPR();
    dc.createCluster.mockResolvedValue(clusterHandle);
    dc.EntityRegistryFactory.create.mockReturnValue(registry);
    dc.ResourceRouter.mockImplementation(() => router);
    dc.RebalanceManager.mockImplementation(() => rm);
    dc.loadOrCreateNodeId.mockResolvedValue('loaded-node-id');
    const metricsModule = require('../src/observability/metrics');
    metricsModule.getRegistry.mockReturnValue({ __mock: true });
    delete process.env.WSG_PRESENCE_REGISTRY_ENABLED;
});

afterEach(() => { delete process.env.WSG_PRESENCE_REGISTRY_ENABLED; });

// ── happy path ───────────────────────────────────────────────────────────────

describe('bootstrapViaCreateCluster — happy path', () => {
    test('resolves with registry/router/rebalanceManager/nodeId from createCluster', async () => {
        const r = await bootstrapGatewayCluster(opts());
        expect(dc.createCluster).toHaveBeenCalled();
        expect(r.nodeId).toBe('node-0');
        expect(r.registry).toBe(registry);
        expect(r.router).toBe(router);
        expect(r.rebalanceManager).toBe(rm);
        expect(r.clusterHandle).toBe(clusterHandle);
        expect(r.cluster).toBeNull(); // size>1 returns cluster: null
    });

    test('passes size to createCluster', async () => {
        await bootstrapGatewayCluster(opts({ size: 3 }));
        const [config] = dc.createCluster.mock.calls;
        expect(config[0].size).toBe(3);
    });

    test('peerMessaging comes from primaryHandle.peer', async () => {
        const pm = { start: jest.fn(), stop: jest.fn() };
        nodeHandle.peer = pm;
        const r = await bootstrapGatewayCluster(opts());
        expect(r.peerMessaging).toBe(pm);
    });

    test('peerMessaging is null when primaryHandle.peer is falsy', async () => {
        nodeHandle.peer = null;
        const r = await bootstrapGatewayCluster(opts());
        expect(r.peerMessaging).toBeNull();
    });
});

// ── nodeId resolution ────────────────────────────────────────────────────────

describe('bootstrapViaCreateCluster — nodeId resolution', () => {
    test('generates ephemeral nodeId when no identityFile in test env', async () => {
        const r = await bootstrapGatewayCluster(opts());
        // nodeId comes from primaryHandle.id, not from ephemeral generation here
        expect(r.nodeId).toBe('node-0');
        expect(dc.loadOrCreateNodeId).not.toHaveBeenCalled();
    });

    test('loads nodeId from identityFile when provided, uses it in first node', async () => {
        await bootstrapGatewayCluster(opts({ identityFile: '/tmp/gw-id' }));
        expect(dc.loadOrCreateNodeId).toHaveBeenCalledWith('/tmp/gw-id');
        const [config] = dc.createCluster.mock.calls;
        expect(config[0].nodes[0]).toEqual({ id: 'loaded-node-id' });
    });

    test('falls back to empty first node when loadOrCreateNodeId throws', async () => {
        dc.loadOrCreateNodeId.mockRejectedValue(new Error('disk error'));
        await bootstrapGatewayCluster(opts({ identityFile: '/tmp/gw-id' }));
        const [config] = dc.createCluster.mock.calls;
        expect(config[0].nodes[0]).toEqual({});
    });

    test('opts.nodeId used directly — skips loadOrCreateNodeId', async () => {
        await bootstrapGatewayCluster(opts({ nodeId: 'pinned', identityFile: '/tmp/gw-id' }));
        expect(dc.loadOrCreateNodeId).not.toHaveBeenCalled();
        const [config] = dc.createCluster.mock.calls;
        expect(config[0].nodes[0]).toEqual({ id: 'pinned' });
    });
});

// ── convergence ──────────────────────────────────────────────────────────────

describe('bootstrapViaCreateCluster — convergence', () => {
    test('logs warn and continues when cluster does not converge', async () => {
        const logger = mkLogger();
        clusterHandle.waitForConvergence.mockResolvedValue(false);
        const r = await bootstrapGatewayCluster(opts({ logger }));
        expect(logger.warn).toHaveBeenCalled();
        expect(r).not.toBeNull();
    });

    test('does not warn when cluster converges successfully', async () => {
        const logger = mkLogger();
        const r = await bootstrapGatewayCluster(opts({ logger }));
        const warnCalls = logger.warn.mock.calls.filter(c => String(c[0]).includes('converge'));
        expect(warnCalls).toHaveLength(0);
        expect(r).not.toBeNull();
    });
});

// ── presenceRegistry ─────────────────────────────────────────────────────────

describe('bootstrapViaCreateCluster — presenceRegistry', () => {
    test('presenceRegistry is null when env var not set', async () => {
        const r = await bootstrapGatewayCluster(opts());
        expect(r.presenceRegistry).toBeNull();
        // EntityRegistryFactory.create called only once (for main registry)
        expect(dc.EntityRegistryFactory.create).toHaveBeenCalledTimes(1);
    });

    test('starts presenceRegistry when WSG_PRESENCE_REGISTRY_ENABLED=true', async () => {
        process.env.WSG_PRESENCE_REGISTRY_ENABLED = 'true';
        dc.EntityRegistryFactory.create.mockReturnValueOnce(registry).mockReturnValueOnce(pr);
        const r = await bootstrapGatewayCluster(opts());
        expect(pr.start).toHaveBeenCalled();
        expect(r.presenceRegistry).toBe(pr);
    });

    test('presenceRegistry=null when start() throws', async () => {
        process.env.WSG_PRESENCE_REGISTRY_ENABLED = 'true';
        pr.start.mockRejectedValue(new Error('start fail'));
        dc.EntityRegistryFactory.create.mockReturnValueOnce(registry).mockReturnValueOnce(pr);
        const r = await bootstrapGatewayCluster(opts());
        expect(r.presenceRegistry).toBeNull();
    });
});

// ── shutdown ──────────────────────────────────────────────────────────────────

describe('bootstrapViaCreateCluster — shutdown', () => {
    test('shutdown() stops all services (with presenceRegistry)', async () => {
        process.env.WSG_PRESENCE_REGISTRY_ENABLED = 'true';
        dc.EntityRegistryFactory.create.mockReturnValueOnce(registry).mockReturnValueOnce(pr);
        const r = await bootstrapGatewayCluster(opts());
        await r.shutdown();
        expect(nodeHandle.stop).toHaveBeenCalled();
        expect(rm.stop).toHaveBeenCalled();
        expect(router.stop).toHaveBeenCalled();
        expect(registry.stop).toHaveBeenCalled();
        expect(pr.stop).toHaveBeenCalled();
        expect(clusterHandle.stop).toHaveBeenCalled();
    });

    test('shutdown() is idempotent — second call skipped', async () => {
        const r = await bootstrapGatewayCluster(opts());
        await r.shutdown();
        await r.shutdown();
        expect(nodeHandle.stop).toHaveBeenCalledTimes(1);
        expect(clusterHandle.stop).toHaveBeenCalledTimes(1);
    });

    test('shutdown() continues when primaryHandle.stop throws', async () => {
        nodeHandle.stop.mockRejectedValue(new Error('node stop fail'));
        const r = await bootstrapGatewayCluster(opts());
        await expect(r.shutdown()).resolves.toBeUndefined();
        expect(clusterHandle.stop).toHaveBeenCalled();
    });

    test('shutdown() continues when rebalanceManager.stop throws', async () => {
        rm.stop.mockRejectedValue(new Error('rm stop fail'));
        const r = await bootstrapGatewayCluster(opts());
        await expect(r.shutdown()).resolves.toBeUndefined();
        expect(clusterHandle.stop).toHaveBeenCalled();
    });

    test('shutdown() continues when router.stop throws', async () => {
        router.stop.mockRejectedValue(new Error('router stop fail'));
        const r = await bootstrapGatewayCluster(opts());
        await expect(r.shutdown()).resolves.toBeUndefined();
        expect(clusterHandle.stop).toHaveBeenCalled();
    });

    test('shutdown() continues when registry.stop throws', async () => {
        registry.stop.mockRejectedValue(new Error('registry stop fail'));
        const r = await bootstrapGatewayCluster(opts());
        await expect(r.shutdown()).resolves.toBeUndefined();
        expect(clusterHandle.stop).toHaveBeenCalled();
    });

    test('shutdown() continues when presenceRegistry.stop throws', async () => {
        process.env.WSG_PRESENCE_REGISTRY_ENABLED = 'true';
        pr.stop.mockRejectedValue(new Error('pr stop fail'));
        dc.EntityRegistryFactory.create.mockReturnValueOnce(registry).mockReturnValueOnce(pr);
        const r = await bootstrapGatewayCluster(opts());
        await expect(r.shutdown()).resolves.toBeUndefined();
        expect(clusterHandle.stop).toHaveBeenCalled();
    });

    test('shutdown() continues when clusterHandle.stop throws', async () => {
        clusterHandle.stop.mockRejectedValue(new Error('cluster stop fail'));
        const r = await bootstrapGatewayCluster(opts());
        await expect(r.shutdown()).resolves.toBeUndefined();
    });
});
