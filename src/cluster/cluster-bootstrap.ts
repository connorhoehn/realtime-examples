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
import {
    IS_TEST_ENV,
    Cluster,
    RebalanceManager,
    PeerMessaging,
    EntityRegistryFactory,
    loadOrCreateNodeId,
    HashPlacement,
    createCluster,
    ResourceRouter,
} from 'distributed-core';
import { RedisPeerRegister } from './redis-peer-register';
import { startPresenceRegistrySync, type PresenceRegistrySync } from './presence-registry-sync';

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

// ---------------------------------------------------------------------------
// shape-2 (true cross-pod tcp gossip) — listen/announce wiring
// ---------------------------------------------------------------------------
//
// On k8s each pod runs ONE distributed-core node (the size===1 facade path)
// and the pods federate into a single TCP gossip cluster. Two addresses
// matter and must NOT be conflated:
//
//   - the BIND address/port the local listener opens on. In a container the
//     bind host is '0.0.0.0' (the loopback default '127.0.0.1' would make the
//     listener unreachable from sibling pods). The bind PORT must NOT collide
//     with the WS/HTTP port (8080) — hence the dedicated WSG_CLUSTER_PORT
//     (default 7946, the conventional SWIM/gossip port).
//   - the ANNOUNCE address advertised to peers for inbound dials. On k8s this
//     is the pod IP (POD_IP, injected via a fieldRef). DC's createTransport()
//     splits these two (`address` = bind, `announceAddress` = advertised).
//
// The in-memory default path is untouched: when transport === 'in-memory'
// none of these resolvers feed the cluster config, so the size===1 facade
// stays byte-identical to its pre-shape-2 behaviour.

function resolveClusterPort(opts: any = {}): number {
    const v = opts.clusterPort != null ? opts.clusterPort : process.env.WSG_CLUSTER_PORT;
    const n = v != null ? Number(v) : NaN;
    if (Number.isFinite(n) && n > 0 && n < 65536) return Math.floor(n);
    return 7946;
}

// Bind host for the cluster listener. Defaults to '0.0.0.0' for a real
// network transport (so sibling pods can reach it) and to DC's loopback
// default for in-memory (irrelevant there — no socket is opened).
function resolveClusterBindHost(opts: any = {}): string {
    if (opts.clusterBindHost) return String(opts.clusterBindHost);
    if (process.env.WSG_CLUSTER_BIND_HOST) return process.env.WSG_CLUSTER_BIND_HOST;
    return '0.0.0.0';
}

// Address advertised to peers for inbound gossip connections. Mirrors
// resolveAdvertisedAddr() (which carries the host:port form for the Redis
// peer register) but returns the bare HOST so it can be handed to DC's
// `announceAddress` (DC pairs it with the configured port internally).
function resolveClusterAnnounceHost(opts: any = {}): string | null {
    if (opts.clusterAnnounceHost) return String(opts.clusterAnnounceHost);
    if (process.env.WSG_CLUSTER_ANNOUNCE_HOST) return process.env.WSG_CLUSTER_ANNOUNCE_HOST;
    if (process.env.POD_IP) return process.env.POD_IP;
    return null;
}

// Expected fleet size for the readiness gate. Decoupled from the per-process
// node count (`resolveSize`) so a pod can run a single local node (size===1
// facade) while the probe still waits for the full N-pod fleet to converge.
// Defaults to resolveSize() for backward compatibility (callers that never
// set WSG_EXPECTED_CLUSTER_SIZE keep the old expected===configured semantics).
function resolveExpectedClusterSize(opts: any = {}): number {
    const v = opts.expectedClusterSize != null
        ? opts.expectedClusterSize
        : process.env.WSG_EXPECTED_CLUSTER_SIZE;
    const n = v != null ? Number(v) : NaN;
    if (Number.isFinite(n) && n >= 1) return Math.floor(n);
    return resolveSize(opts);
}

// Gateway processes the configuration says share one Redis: the larger of the
// expected fleet and the in-process node count (which is 1 on each fleet pod).
function resolveFleetSize(): number {
    return Math.max(resolveExpectedClusterSize(), resolveSize());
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

// ---------------------------------------------------------------------------
// PR-W2.6 — Redis-backed peer register (seed discovery)
// ---------------------------------------------------------------------------
//
// Construct + register a RedisPeerRegister when:
//   - a Redis client is supplied via opts.redisClient, AND
//   - the env name is resolvable (WSG_CLUSTER_ENV or NODE_ENV)
//
// At N=1 the register is OPTIONAL (so operators can still see this node
// in Redis), at N>1 it's the live seed source. `register()` is fire-and-
// fail-soft — a 200ms Redis hiccup must never wedge the boot path.
//
// DC gap: as of v0.36.x, the bootstrap accepts only a STATIC
// `transport.seedNodes`. We snapshot `listPeers()` at boot time and
// feed it into that array; live updates after boot rely on DC's gossip
// once the first peer is reached. The register-only path additionally
// keeps Redis warm so a future DC release with a `seedProvider` callback
// can plug straight in.
function resolvePeerRegisterEnv(opts: any = {}): string | null {
    if (opts.peerRegisterEnv) return String(opts.peerRegisterEnv);
    if (process.env.WSG_CLUSTER_ENV) return process.env.WSG_CLUSTER_ENV;
    if (process.env.NODE_ENV) return process.env.NODE_ENV;
    return null;
}

function resolvePeerRegisterTtl(opts: any = {}): number | undefined {
    const v = opts.peerRegisterTtlSec != null ? opts.peerRegisterTtlSec : process.env.WSG_PEER_REGISTER_TTL_SEC;
    const n = v != null ? Number(v) : NaN;
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
    return undefined;
}

function resolveAdvertisedAddr(opts: any = {}): string | null {
    if (opts.advertisedAddr) return String(opts.advertisedAddr);
    if (process.env.WSG_ADVERTISED_ADDR) return process.env.WSG_ADVERTISED_ADDR;
    // shape-2 fix: the peer register's advertised addr is a SEED for the
    // cluster gossip transport, so it must point at the CLUSTER listener
    // (POD_IP:WSG_CLUSTER_PORT) — NOT the WS/HTTP port (8080). The previous
    // `POD_IP:WSG_PORT` form advertised the wrong port: a peer dialling it
    // would hit the WebSocket server instead of the TCP gossip listener and
    // the JOIN handshake would never complete. WSG_PORT remains the fallback
    // for legacy single-transport deployments that overload one port.
    const announceHost = resolveClusterAnnounceHost(opts);
    if (announceHost) {
        return `${announceHost}:${resolveClusterPort(opts)}`;
    }
    if (process.env.POD_IP && process.env.WSG_PORT) {
        return `${process.env.POD_IP}:${process.env.WSG_PORT}`;
    }
    return null;
}

async function tryCreatePeerRegister(
    opts: any,
    nodeId: string,
    logger: any,
): Promise<RedisPeerRegister | null> {
    const redisClient = opts.redisClient || null;
    if (!redisClient) {
        logger.debug && logger.debug('RedisPeerRegister: no redisClient supplied; skipping');
        return null;
    }
    const env = resolvePeerRegisterEnv(opts);
    if (!env) {
        logger.debug && logger.debug('RedisPeerRegister: no env resolvable; skipping');
        return null;
    }
    const addr = resolveAdvertisedAddr(opts);
    if (!addr) {
        logger.debug && logger.debug('RedisPeerRegister: no advertisedAddr; skipping');
        return null;
    }
    try {
        const register = new RedisPeerRegister({
            redisClient,
            env,
            nodeId,
            advertisedAddr: addr,
            ttlSec: resolvePeerRegisterTtl(opts),
            logger,
        });
        // Fire-and-forget on the boot path — register() itself fails-soft
        // inside. We `await` here only to surface the initial logging,
        // but the underlying register is bounded by Redis client timeouts.
        await register.register();
        return register;
    } catch (err: any) {
        logger.warn && logger.warn('RedisPeerRegister construction/register failed (fail-soft)', {
            error: err && err.message,
        });
        return null;
    }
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
    // Cluster, RebalanceManager, etc. are imported at module top level
    // (replacing the inline require) so jest.mock('distributed-core')
    // intercepts them cleanly in tests (Wave 7 Stream 4.3 testability fix).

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

    // shape-2: for a real network transport, gather the seed snapshot from the
    // Redis peer register BEFORE Cluster.create so DC can dial existing pods on
    // join. The register is constructed early (instead of post-converge as in
    // the diagnostic-only N=1 path) precisely so its listPeers() snapshot can
    // seed transport.seedNodes — the wiring the PR-W2.6 comment flagged as a
    // gap is now real on this path.
    let earlyPeerRegister: RedisPeerRegister | null = null;
    let seedNodes: string[] = [];
    if (transport !== 'in-memory') {
        earlyPeerRegister = await tryCreatePeerRegister(opts, nodeId, logger);
        if (earlyPeerRegister) {
            try {
                const peers = await earlyPeerRegister.listPeers();
                const selfAddr = resolveAdvertisedAddr(opts);
                // Filter out our own advertised addr — DC must not seed to self.
                seedNodes = peers
                    .map((p: any) => p.addr)
                    .filter((addr: string) => addr && addr !== selfAddr);
                logger.info && logger.info('shape-2 seed snapshot from Redis peer register', {
                    env: resolvePeerRegisterEnv(opts),
                    seedCount: seedNodes.length,
                    selfAddr,
                });
            } catch (err: any) {
                logger.warn && logger.warn('shape-2 seed snapshot failed (continuing seedless)', {
                    error: err && err.message,
                });
            }
        }
    }

    // The in-memory default stays byte-identical: `{ type: 'in-memory' }`,
    // no bind/announce/seeds. A network transport adds the listen interface
    // (bind 0.0.0.0:WSG_CLUSTER_PORT), the advertised host (POD_IP), and the
    // Redis-sourced seed list so sibling pods federate into one gossip cluster.
    const transportConfig: any = transport === 'in-memory'
        ? { type: 'in-memory' }
        : {
            type: transport,
            address: resolveClusterBindHost(opts),
            port: resolveClusterPort(opts),
            ...(resolveClusterAnnounceHost(opts)
                ? { announceAddress: resolveClusterAnnounceHost(opts) }
                : {}),
            ...(seedNodes.length > 0 ? { seedNodes } : {}),
        };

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
    // NFR #45: without this the registry half of a presence snapshot is pod-local.
    const presenceSync: PresenceRegistrySync | null = presenceRegistry
        ? await startPresenceRegistrySync({ registry: presenceRegistry, nodeId, logger })
        : null;

    await rebalanceManager.start({ seedOwnership: true });

    // Redis peer register. For a network transport (shape-2) the register
    // was already constructed above to source the seed snapshot — reuse it so
    // we don't double-register / start two heartbeat timers. For the in-memory
    // path (no earlyPeerRegister) construct it here: at N=1 it's purely
    // diagnostic (operators can see "this node is alive" via Redis); the
    // cluster never reads the set in that path.
    const peerRegister = earlyPeerRegister || await tryCreatePeerRegister(opts, nodeId, logger);

    // shape-2: the readiness gate's expected fleet size is decoupled from the
    // per-process node count (always 1 on this facade path). On k8s every pod
    // runs one node here but the probe must wait for the full N-pod fleet to
    // converge before the Service routes traffic — so surface the expected
    // size (WSG_EXPECTED_CLUSTER_SIZE, default 1) rather than a hardcoded 1.
    const expectedClusterSize = resolveExpectedClusterSize(opts);

    logger.info && logger.info('Gateway cluster bootstrap complete (Cluster.create facade)', {
        nodeId,
        transport,
        size: 1,
        expectedClusterSize,
        clusterPort: transport === 'in-memory' ? undefined : resolveClusterPort(opts),
        announceHost: transport === 'in-memory' ? undefined : resolveClusterAnnounceHost(opts),
        seedCount: seedNodes.length,
        tombstoneTTLMs,
        identityFile: identityFile || '(ephemeral)',
        peerMessaging: peerMessaging ? 'enabled' : 'disabled',
        peerRegister: peerRegister ? 'enabled' : 'disabled',
    });

    let shuttingDown = false;

    async function shutdown(): Promise<void> {
        if (shuttingDown) return;
        shuttingDown = true;

        // PR-W2.6 — unregister from the peer set BEFORE stopping gossip so
        // newly-arriving pods don't try to seed off a node that's already
        // tearing down. Best-effort: failures here don't block teardown.
        if (peerRegister) {
            try { await peerRegister.unregister(); } catch (err: any) {
                logger.warn && logger.warn('peerRegister.unregister() failed', { error: err && err.message });
            }
        }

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
        if (presenceSync) {
            try { await presenceSync.stop(); } catch (err: any) {
                logger.warn && logger.warn('presenceSync.stop() failed', { error: err && err.message });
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
        // Expected fleet size, surfaced so the readiness probe knows whether
        // the peer-count gate applies (> 1). On the facade path the local node
        // count is always 1, but shape-2 sets WSG_EXPECTED_CLUSTER_SIZE so the
        // probe waits for the whole pod fleet to converge over TCP gossip.
        expectedClusterSize,
        // PR-W2.6 — surface for operator diagnostics + future DC seedProvider.
        peerRegister,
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
    // createCluster, EntityRegistryFactory, etc. are imported at module top level
    // so jest.mock('distributed-core') works in tests (Wave 7 Stream 4.3).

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
    // size > 1 path: NodeHandle.getCluster() returns the ClusterManager
    // DIRECTLY (unlike the size=1 Cluster.create facade at ~L440 which exposes
    // it as `.clusterManager`). The old `.clusterManager` access here returned
    // undefined→null, silently disabling readiness gossip-gating on the
    // multi-node path; it also tripped tsc (masked by the Docker --noCheck).
    const clusterManager = cluster || null;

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
    // NFR #45: replicate the presence registry across pods over Redis.
    const presenceSync: PresenceRegistrySync | null = presenceRegistry
        ? await startPresenceRegistrySync({ registry: presenceRegistry, nodeId, logger })
        : null;
    await rebalanceManager.start({ seedOwnership: true });

    // PR-W2.6 — register this node in the Redis peer set AFTER the
    // cluster has converged + we know our final nodeId. The set is the
    // live seed-discovery source for future pods that boot after this
    // one. Fails-soft on Redis errors (boot must never wedge).
    //
    // Snapshot of pre-existing peers BEFORE our own register would let us
    // feed `transport.seedNodes` for the initial dial, but the current
    // createCluster() call signature doesn't accept a `seedNodes` override
    // (it builds a fresh in-test cluster). The static seed-list path stays
    // env-var driven for now; live discovery is enabled via `listPeers()`
    // surfaced on the bootstrap return value.
    const peerRegister = await tryCreatePeerRegister(opts, nodeId, logger);
    if (peerRegister) {
        try {
            const peers = await peerRegister.listPeers();
            logger.info && logger.info('RedisPeerRegister: live peer snapshot', {
                env: resolvePeerRegisterEnv(opts),
                count: peers.length,
            });
        } catch { /* best-effort */ }
    }

    logger.info && logger.info('Gateway cluster bootstrap complete (createCluster size>1)', {
        nodeId,
        transport,
        size,
        tombstoneTTLMs,
        identityFile: identityFile || '(ephemeral)',
        peerRegister: peerRegister ? 'enabled' : 'disabled',
    });

    let shuttingDown = false;
    async function shutdown(): Promise<void> {
        if (shuttingDown) return;
        shuttingDown = true;

        // PR-W2.6 — unregister before leaving gossip so new pods don't
        // dial a draining node.
        if (peerRegister) {
            try { await peerRegister.unregister(); } catch (err: any) {
                logger.warn && logger.warn('peerRegister.unregister() failed', { error: err && err.message });
            }
        }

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
        if (presenceSync) {
            try { await presenceSync.stop(); } catch (err: any) {
                logger.warn && logger.warn('presenceSync.stop() failed', { error: err && err.message });
            }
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
        // PR-W2.6 — live peer source. SeedDiscovery consumers can call
        // `peerRegister.listPeers()` at any moment. DC's current API only
        // accepts a static seed array at create time (gap doc'd inline);
        // the register-only path stays useful for operator diagnostics
        // + a future DC seedProvider hook.
        peerRegister,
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
    resolveClusterPort,
    resolveClusterBindHost,
    resolveClusterAnnounceHost,
    resolveExpectedClusterSize,
    resolveAdvertisedAddr,
    isTestEnv,
    isFastTestModeEnabled,
    fastTimerNodeDefaults,
    fastFailureDetection,
    resolveMetricsRegistry,
};

export { bootstrapGatewayCluster, isOwnershipRoutingEnabled, resolveFleetSize, _internal };
