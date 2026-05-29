// cluster/cluster-bootstrap.ts
/**
 * Gateway-side cluster bootstrap.
 *
 * Phase 3 (April 2026): migrated the **size === 1** (single-process / production)
 * path from `createCluster()` (multi-node test front-door, returns ClusterHandle)
 * to `Cluster.create()` (single-process facade, returns Cluster).
 *
 * @group cluster
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const Logger = require('../utils/logger');
import { IS_TEST_ENV } from 'distributed-core';

/**
 * Returns true unless the WSG_ENABLE_OWNERSHIP_ROUTING flag is explicitly
 * set to "false" (case-insensitive).
 *
 * Default flipped to ON 2026-05-25 (PR-W1.2 of the multi-node sequence —
 * see .agent/MULTI-NODE-DESIGN.md). Rationale: at N=1 every channel's
 * `isLocal` resolves to true, so the cross-node `sendToPeer` branch in
 * `MessageRouter.sendToChannel` never fires. The owner-aware code path
 * runs in quiet dogfooding mode in production so the multi-node
 * substrate gets exercised before N>1 is flipped.
 *
 * Explicit opt-out: set `WSG_ENABLE_OWNERSHIP_ROUTING=false` (or pass
 * `opts.enableOwnershipRouting=false`) to disable the substrate
 * entirely — `bootstrapGatewayCluster` returns null and no
 * RoomOwnershipService is wired.
 */
function isOwnershipRoutingEnabled(opts: any = {}): boolean {
    const raw = opts.enableOwnershipRouting != null
        ? String(opts.enableOwnershipRouting)
        : process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
    if (raw == null) return true; // default ON (PR-W1.2, 2026-05-25)
    return String(raw).trim().toLowerCase() !== 'false';
}

function resolveIdentityFile(opts: any = {}): string | null {
    if (opts.identityFile !== undefined) return opts.identityFile;
    if (process.env.WSG_CLUSTER_IDENTITY_FILE) return process.env.WSG_CLUSTER_IDENTITY_FILE;
    if (process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID) return null;
    if (process.env.NODE_ENV === 'production') {
        return '/var/lib/wsg-gateway/node-identity';
    }
    return '/tmp/wsg-gateway-node-identity';
}

function resolveTombstoneTtl(opts: any = {}): number {
    const v = opts.tombstoneTTLMs != null ? opts.tombstoneTTLMs : process.env.WSG_TOMBSTONE_TTL_MS;
    const n = v != null ? Number(v) : NaN;
    if (Number.isFinite(n) && n > 0) return n;
    return 7 * 24 * 3600 * 1000; // one week
}

function resolveTeardownDelay(opts: any = {}): number {
    const v = opts.teardownDelayMs != null ? opts.teardownDelayMs : process.env.WSG_TEARDOWN_DELAY_MS;
    const n = v != null ? Number(v) : NaN;
    if (Number.isFinite(n) && n >= 0) return n;
    return 50;
}

function resolveTransport(opts: any = {}): string {
    return opts.transport || process.env.WSG_CLUSTER_TRANSPORT || 'in-memory';
}

function resolveSize(opts: any = {}): number {
    const v = opts.size != null ? opts.size : process.env.WSG_CLUSTER_SIZE;
    const n = v != null ? Number(v) : NaN;
    if (Number.isFinite(n) && n >= 1) return Math.floor(n);
    return 1;
}

// Delegates to DC's `IS_TEST_ENV` (single source of truth across the
// toolkit). Retained as a function so the `_internal.isTestEnv()` call
// surface (used by the cluster-bootstrap-internal test + isFastTestModeEnabled
// below) doesn't change.
function isTestEnv(): boolean {
    return IS_TEST_ENV;
}

function isFastTestModeEnabled(): boolean {
    if (!isTestEnv()) return false;
    const raw = process.env.WSG_TEST_FAST_MODE;
    if (raw == null) return true;
    return String(raw).trim().toLowerCase() !== 'false';
}

function fastTimerNodeDefaults(): any {
    return {
        logging: false,
        gossipInterval: 50,
        joinTimeout: 500,
        failureDetector: {
            heartbeatInterval: 100,
            failureTimeout: 300,
            deadTimeout: 600,
            pingTimeout: 200,
        },
        lifecycle: {
            enableGracefulShutdown: true,
            maxShutdownWait: 50,
        },
    };
}

function fastFailureDetection(): any {
    return {
        heartbeatMs: 100,
        deadTimeoutMs: 600,
        activeProbing: true,
    };
}

function resolveMetricsRegistry(opts: any = {}, logger: any = null): any {
    if (opts.metrics === false) return null;
    if (opts.metrics) return opts.metrics;
    try {
        // eslint-disable-next-line global-require
        const obs = require('../observability/metrics');
        if (obs && typeof obs.getRegistry === 'function') {
            return obs.getRegistry();
        }
        return null;
    } catch (err: any) {
        if (logger && logger.debug) {
            logger.debug('No MetricsRegistry available for cluster substrate', {
                error: err && err.message,
            });
        }
        return null;
    }
}

function delay(ms: number): Promise<void> {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise((r) => setTimeout(r, ms));
}

/**
 * Bootstraps the gateway's distributed-core cluster substrate.
 *
 * Returns `null` when the feature flag is off.
 */
async function bootstrapGatewayCluster(opts: any = {}): Promise<any | null> {
    const baseLogger = opts.logger || new Logger('cluster-bootstrap');

    const quietInfoInTest = isFastTestModeEnabled();
    const logger = quietInfoInTest
        ? {
            ...baseLogger,
            info: () => {},
            debug: () => {},
            warn: baseLogger.warn ? baseLogger.warn.bind(baseLogger) : () => {},
            error: baseLogger.error ? baseLogger.error.bind(baseLogger) : () => {},
        }
        : baseLogger;

    if (!isOwnershipRoutingEnabled(opts)) {
        logger.debug && logger.debug('Ownership routing disabled (WSG_ENABLE_OWNERSHIP_ROUTING != "true")');
        return null;
    }

    const transport = resolveTransport(opts);
    const size = resolveSize(opts);
    const tombstoneTTLMs = resolveTombstoneTtl(opts);
    const identityFile = resolveIdentityFile(opts);
    const teardownDelayMs = resolveTeardownDelay(opts);
    const fastTimers = isFastTestModeEnabled();

    const metrics = resolveMetricsRegistry(opts, logger);

    if (size === 1) {
        return bootstrapViaFacade({
            opts, logger, transport, tombstoneTTLMs, identityFile,
            teardownDelayMs, fastTimers, metrics,
        });
    }
    return bootstrapViaCreateCluster({
        opts, logger, transport, size, tombstoneTTLMs, identityFile,
        teardownDelayMs, fastTimers, metrics,
    });
}

// ---------------------------------------------------------------------------
// size === 1: Cluster.create() facade path
// ---------------------------------------------------------------------------

async function bootstrapViaFacade({
    opts, logger, transport, tombstoneTTLMs, identityFile,
    teardownDelayMs, fastTimers, metrics,
}: any): Promise<any> {
    const {
        Cluster,
        RebalanceManager,
        PeerMessaging,
        EntityRegistryFactory,
        loadOrCreateNodeId,
        HashPlacement,
    } = require('distributed-core');

    let resolvedNodeId: string | undefined = opts.nodeId;
    if (!resolvedNodeId && identityFile) {
        try {
            resolvedNodeId = await loadOrCreateNodeId(identityFile);
        } catch (err: any) {
            logger.warn(`loadOrCreateNodeId failed for ${identityFile}; falling back to ephemeral id`, {
                error: err && err.message,
            });
            resolvedNodeId = undefined;
        }
    }
    const nodeId: string = resolvedNodeId || `wsg-${Math.random().toString(36).slice(2, 10)}-${Date.now()}`;

    const transportConfig = transport === 'in-memory'
        ? { type: 'in-memory' }
        : { type: transport };

    const clusterConfig: any = {
        nodeId,
        topic: `wsg-rooms-${nodeId}`,
        pubsub: { type: 'memory' },
        transport: transportConfig,
        registry: { type: 'crdt', crdtOptions: { tombstoneTTLMs } },
        ...(metrics ? { metrics } : {}),
        ...(fastTimers ? { failureDetection: fastFailureDetection() } : {}),
    };

    const cluster = await Cluster.create(clusterConfig);
    await cluster.start();

    const router = cluster.router;
    const registry = cluster.registry;
    const clusterManager = cluster.clusterManager;

    void HashPlacement;

    const rebalanceManager = new RebalanceManager(router, clusterManager, {
        ...(fastTimers ? { autoRebalanceIntervalMs: 0 } : {}),
        ...(metrics ? { metrics } : {}),
    });

    if (typeof cluster.attachRebalanceManager === 'function') {
        try {
            cluster.attachRebalanceManager(rebalanceManager);
        } catch (err: any) {
            logger.warn && logger.warn(
                'cluster.attachRebalanceManager failed; scope ownership events will be unavailable',
                { error: err && err.message },
            );
        }
    }

    let peerMessaging: any = null;
    try {
        peerMessaging = new PeerMessaging(nodeId, clusterManager.transport, clusterManager);
        peerMessaging.start();
    } catch (err: any) {
        logger.warn && logger.warn(
            'PeerMessaging construction/start failed; falling back to null (Redis pub/sub still works)',
            { error: err && err.message },
        );
        peerMessaging = null;
    }

    let presenceRegistry: any = null;
    presenceRegistry = EntityRegistryFactory.create({
        type: 'crdt',
        nodeId,
        crdtOptions: { tombstoneTTLMs: 60_000 },
    });
    try {
        await presenceRegistry.start();
        logger.info && logger.info('Presence shadow-write registry started', { nodeId });
    } catch (err: any) {
        logger.warn && logger.warn('presenceRegistry.start() failed; disabling shadow-writes', {
            error: err && err.message,
        });
        presenceRegistry = null;
    }

    await rebalanceManager.start({ seedOwnership: true });

    logger.info && logger.info('Gateway cluster bootstrap complete (Cluster.create facade)', {
        nodeId,
        transport,
        size: 1,
        tombstoneTTLMs,
        identityFile: identityFile || '(ephemeral)',
        peerMessaging: peerMessaging ? 'enabled' : 'disabled',
    });

    let shuttingDown = false;

    async function shutdown(): Promise<void> {
        if (shuttingDown) return;
        shuttingDown = true;

        logger.info && logger.info('Cluster shutdown: phase 1 — clusterManager.stop() (LEAVING gossip)', { nodeId });
        try {
            await clusterManager.stop();
        } catch (err: any) {
            logger.warn && logger.warn('clusterManager.stop() failed', { error: err && err.message });
        }

        await delay(teardownDelayMs);

        logger.info && logger.info('Cluster shutdown: phase 2 — tearing down local services', { nodeId });
        try { await rebalanceManager.stop(); } catch (err: any) {
            logger.warn && logger.warn('rebalanceManager.stop() failed', { error: err && err.message });
        }
        if (peerMessaging) {
            try { peerMessaging.stop(); } catch (err: any) {
                logger.warn && logger.warn('peerMessaging.stop() failed', { error: err && err.message });
            }
        }
        if (presenceRegistry) {
            try { await presenceRegistry.stop(); } catch (err: any) {
                logger.warn && logger.warn('presenceRegistry.stop() failed', { error: err && err.message });
            }
        }

        logger.info && logger.info('Cluster shutdown: phase 3 — cluster.stop() (facade teardown)', { nodeId });
        try { await cluster.stop(); } catch (err: any) {
            logger.warn && logger.warn('cluster.stop() failed', { error: err && err.message });
        }
    }

    return {
        registry,
        rebalanceManager,
        router,
        clusterHandle: cluster,
        nodeId,
        peerMessaging,
        presenceRegistry,
        cluster,
        // PR-W1.5 follow-up: surface the underlying ClusterManager so
        // server.ts can wire it into NodeManager.attachClusterManager() for
        // the readiness probe gate. The Cluster facade in size===1 path
        // exposes it as `cluster.clusterManager`.
        clusterManager,
        // Configured size, surfaced so the readiness probe can know
        // whether the peer-count gate applies (size > 1).
        expectedClusterSize: 1,
        shutdown,
    };
}

// ---------------------------------------------------------------------------
// size > 1: createCluster() multi-node test path
// ---------------------------------------------------------------------------

async function bootstrapViaCreateCluster({
    opts, logger, transport, size, tombstoneTTLMs, identityFile,
    teardownDelayMs, fastTimers, metrics,
}: any): Promise<any> {
    const {
        createCluster,
        EntityRegistryFactory,
        ResourceRouter,
        HashPlacement,
        RebalanceManager,
        loadOrCreateNodeId,
    } = require('distributed-core');

    let primaryNodeId: string | undefined = opts.nodeId;
    if (!primaryNodeId && identityFile) {
        try {
            primaryNodeId = await loadOrCreateNodeId(identityFile);
        } catch (err: any) {
            logger.warn(`loadOrCreateNodeId failed for ${identityFile}; falling back to ephemeral id`, {
                error: err && err.message,
            });
            primaryNodeId = undefined;
        }
    }

    const nodes: any[] = [];
    if (size >= 1) {
        nodes.push(primaryNodeId ? { id: primaryNodeId } : {});
        for (let i = 1; i < size; i++) nodes.push({});
    }

    const nodeDefaults = fastTimers ? fastTimerNodeDefaults() : undefined;

    const clusterHandle = await createCluster({
        size,
        transport,
        autoStart: true,
        nodes,
        ...(nodeDefaults ? { nodeDefaults } : {}),
    });

    const convergenceTimeoutMs = fastTimers ? 1000 : 5000;
    const converged = await clusterHandle.waitForConvergence(convergenceTimeoutMs);
    if (!converged) {
        logger.warn(`Cluster did not fully converge within ${convergenceTimeoutMs}ms; continuing best-effort`);
    }

    const primaryHandle = clusterHandle.getNode(0);
    const nodeId: string = primaryHandle.id;
    const cluster = primaryHandle.getCluster();
    const peerMessaging = primaryHandle.peer || null;
    // PR-W1.5 follow-up: surface the primary node's ClusterManager so the
    // readiness probe can gate on `state === 'joined'` + peer visibility.
    // size > 1 path takes the cluster's primary-node manager.
    const clusterManager = (cluster && cluster.clusterManager) || null;

    const registry = EntityRegistryFactory.create({
        type: 'crdt',
        nodeId,
        crdtOptions: { tombstoneTTLMs },
    });

    const router = new ResourceRouter(nodeId, registry, cluster, {
        placement: new HashPlacement(),
        ...(metrics ? { metrics } : {}),
    });

    const rebalanceManager = new RebalanceManager(router, cluster, {
        ...(metrics ? { metrics } : {}),
    });

    let presenceRegistry: any = null;
    presenceRegistry = EntityRegistryFactory.create({
        type: 'crdt',
        nodeId,
        crdtOptions: { tombstoneTTLMs: 60_000 },
    });

    await registry.start();
    await router.start();
    if (presenceRegistry) {
        try {
            await presenceRegistry.start();
            logger.info && logger.info('Presence shadow-write registry started', { nodeId });
        } catch (err: any) {
            logger.warn && logger.warn('presenceRegistry.start() failed; disabling shadow-writes', {
                error: err && err.message,
            });
            presenceRegistry = null;
        }
    }
    await rebalanceManager.start({ seedOwnership: true });

    logger.info && logger.info('Gateway cluster bootstrap complete (createCluster size>1)', {
        nodeId,
        transport,
        size,
        tombstoneTTLMs,
        identityFile: identityFile || '(ephemeral)',
    });

    let shuttingDown = false;
    async function shutdown(): Promise<void> {
        if (shuttingDown) return;
        shuttingDown = true;

        logger.info && logger.info('Cluster shutdown: phase 1 — stopping primary node (LEAVING gossip)', { nodeId });
        try {
            await primaryHandle.stop();
        } catch (err: any) {
            logger.warn && logger.warn('primary node.stop() failed', { error: err && err.message });
        }

        await delay(teardownDelayMs);

        logger.info && logger.info('Cluster shutdown: phase 2 — tearing down local services', { nodeId });
        try { await rebalanceManager.stop(); } catch (err: any) {
            logger.warn && logger.warn('rebalanceManager.stop() failed', { error: err && err.message });
        }
        try { await router.stop(); } catch (err: any) {
            logger.warn && logger.warn('router.stop() failed', { error: err && err.message });
        }
        try { await registry.stop(); } catch (err: any) {
            logger.warn && logger.warn('registry.stop() failed', { error: err && err.message });
        }
        if (presenceRegistry) {
            try { await presenceRegistry.stop(); } catch (err: any) {
                logger.warn && logger.warn('presenceRegistry.stop() failed', { error: err && err.message });
            }
        }

        logger.info && logger.info('Cluster shutdown: phase 3 — full cluster teardown', { nodeId });
        try { await clusterHandle.stop(); } catch (err: any) {
            logger.warn && logger.warn('clusterHandle.stop() failed', { error: err && err.message });
        }
    }

    return {
        registry,
        rebalanceManager,
        router,
        clusterHandle,
        nodeId,
        peerMessaging,
        presenceRegistry,
        cluster: null,
        // PR-W1.5 follow-up: surface the primary node's ClusterManager so
        // server.ts can wire it into NodeManager.attachClusterManager().
        clusterManager,
        expectedClusterSize: size,
        shutdown,
    };
}

const _internal = {
    isOwnershipRoutingEnabled,
    resolveIdentityFile,
    resolveTombstoneTtl,
    resolveTeardownDelay,
    resolveTransport,
    resolveSize,
    isTestEnv,
    isFastTestModeEnabled,
    fastTimerNodeDefaults,
    fastFailureDetection,
    resolveMetricsRegistry,
};

export { bootstrapGatewayCluster, _internal };
