// cell-router/src/index.ts
//
// Entrypoint + public API for the cell-router module (Phase-1).

export * from './types';
export {
    StaticShardRegistry,
    ShardRegistryError,
    parseRegistryDocument,
} from './shard-registry';
export { DynamicShardRegistry } from './dynamic-shard-registry';
export type { DynamicShardRegistryOpts } from './dynamic-shard-registry';
export {
    InMemoryRegistryStore,
    DdbRegistryStore,
} from './registry-store';
export type {
    DdbClientLike,
    DdbCommandFactory,
    DdbRegistryStoreOpts,
} from './registry-store';
export {
    CellHealthPoller,
    defaultHttpProbe,
    defaultHealthUrlFor,
    SATURATION_REASONS,
    FAULT_REASONS,
} from './cell-health-poller';
export type {
    CellHealthObservation,
    CellHealthProbe,
    CellHealthPollerOptions,
} from './cell-health-poller';
export { extractShardKey, extractRawToken, readCellPin, DEFAULT_ORG_ID } from './shard-key';
export type { ShardKeyResult, ExtractableRequest } from './shard-key';
export { CellResolver, DEFAULT_VIRTUAL_NODES } from './cell-resolver';
export type { CellResolverOptions } from './cell-resolver';
export { resolveRequest } from './resolve-request';
export type { PureCellResolver } from './resolve-request';
export { runCellFleet } from './fleet-cli';
export type { FleetCliDeps } from './fleet-cli';
export { LoadWeightedPlacement } from './load-weighted-placement';
export type { LoadProvider, LoadWeightedPlacementOptions } from './load-weighted-placement';
export { BoundedLoadPlacement } from './bounded-load-placement';
export type { BoundedLoadPlacementOptions } from './bounded-load-placement';
export { RouterMetrics } from './metrics';
export { RouterServer } from './server';
export type { RouterServerOptions, RouterAuthorizer } from './server';

import { StaticShardRegistry } from './shard-registry';
import { DynamicShardRegistry } from './dynamic-shard-registry';
import { InMemoryRegistryStore, DdbRegistryStore } from './registry-store';
import { CellHealthPoller, defaultHttpProbe } from './cell-health-poller';
import { CellResolver, DEFAULT_VIRTUAL_NODES } from './cell-resolver';
import { LoadWeightedPlacement } from './load-weighted-placement';
import { BoundedLoadPlacement } from './bounded-load-placement';
import { RouterServer, RouterAuthorizer } from './server';
import type { CellDescriptor, MutableShardRegistry, RegistryStore } from './types';

/** Everything `main` returns so a caller (or tests) can drive/teardown the router. */
export interface RouterBoot {
    server: RouterServer;
    resolver: CellResolver;
    /** The dynamic registry, when CELL_REGISTRY_MODE=dynamic; else undefined. */
    registry?: MutableShardRegistry;
    /** The health poller, when running in dynamic mode with polling enabled. */
    poller?: CellHealthPoller;
    /** Tear down timers/subscriptions + close the HTTP server. */
    shutdown(): Promise<void>;
}

/**
 * Build the backing RegistryStore for dynamic mode from env. Seeds the
 * in-memory store from the SAME CELL_REGISTRY_JSON/FILE config the static mode
 * uses, so dynamic mode starts from the configured fleet and then mutates live.
 *
 *   CELL_REGISTRY_BACKEND = 'memory' (default) | 'ddb'
 *   CELL_REGISTRY_DDB_TABLE              (ddb backend; table name)
 * DDB backend requires the gateway to inject a client+commands via
 * {@link bootDynamicRegistry}; the env path only supports the in-memory backend
 * to keep `@aws-sdk/client-dynamodb` out of the router's standalone closure.
 */
function buildStoreFromEnv(env: NodeJS.ProcessEnv): RegistryStore {
    const backend = (env.CELL_REGISTRY_BACKEND ?? 'memory').toLowerCase();
    if (backend === 'ddb') {
        throw new Error(
            'CELL_REGISTRY_BACKEND=ddb requires injecting a DDB client via bootDynamicRegistry(); ' +
                'the standalone env path supports only the in-memory backend (no AWS SDK dependency).',
        );
    }
    // Seed from static config (reuse the validated parser).
    const seed: CellDescriptor[] = StaticShardRegistry.fromEnv(env).listCells();
    return new InMemoryRegistryStore(seed);
}

/**
 * Programmatic dynamic-registry boot for an embedding host (e.g. the gateway
 * running the router in-process) that wants to supply its own RegistryStore —
 * notably a {@link DdbRegistryStore} built from the gateway's already-
 * constructed DDB client. Keeps the AWS SDK an injected detail of the host.
 */
export async function bootDynamicRegistry(store: RegistryStore): Promise<DynamicShardRegistry> {
    return DynamicShardRegistry.create({ store });
}

/**
 * Boot the router from environment configuration. Used by the `start` script.
 *
 * Env:
 *   CELL_REGISTRY_JSON | CELL_REGISTRY_FILE   (required — the cell fleet config)
 *   CELL_ROUTER_PORT                          (default 8088)
 *   CELL_ROUTER_VNODES                        (default 100)
 *   CELL_REGISTRY_MODE = 'static' (default) | 'dynamic'
 *   CELL_REGISTRY_BACKEND = 'memory' (default) | 'ddb'   (dynamic only)
 *   CELL_HEALTH_POLL = 'true' to run the saturation poller (dynamic only)
 *   CELL_HEALTH_POLL_INTERVAL_MS              (default 5000)
 *   CELL_HEALTH_ENTER_THRESHOLD               (default 2)
 *   CELL_HEALTH_EXIT_THRESHOLD                (default 3)
 *   CELL_ROUTER_ADMIN_TOKEN    operator-write bearer/x-admin-token (dynamic only;
 *                              absent => drain/undrain endpoints respond 401)
 *   CELL_REGISTRY_MIN_ROUTABLE shrink-guard floor — refuse a refresh dropping
 *                              routable cells below this (dynamic only)
 *   CELL_REGISTRY_MAX_SHRINK_RATIO shrink-guard — refuse a refresh shrinking
 *                              routable by > this ratio in one step (dynamic only)
 *   CELL_PLACEMENT             'hash' (default) | 'bounded-load' (CH-BL, the safe
 *                              load-aware option) | 'load-weighted' (sim shows it
 *                              worsens balance — not recommended). DORMANT
 *                              new-org steering, dynamic only, deterministic.
 *   CELL_PLACEMENT_BIAS        bounded-load epsilon (default 0.25) /
 *                              load-weighted bias 0..1 (default 0.5)
 *
 * Back-compat: with no CELL_REGISTRY_MODE (or 'static') this behaves exactly as
 * Phase-1 — a StaticShardRegistry, no poller, no dynamism.
 */
export async function main(env: NodeJS.ProcessEnv = process.env): Promise<RouterBoot> {
    const vnodes = env.CELL_ROUTER_VNODES ? Number(env.CELL_ROUTER_VNODES) : DEFAULT_VIRTUAL_NODES;
    const port = env.CELL_ROUTER_PORT ? Number(env.CELL_ROUTER_PORT) : 8088;
    const mode = (env.CELL_REGISTRY_MODE ?? 'static').toLowerCase();

    let registry: MutableShardRegistry | undefined;
    let poller: CellHealthPoller | undefined;
    let resolver: CellResolver;

    if (mode === 'dynamic') {
        const store = buildStoreFromEnv(env);
        registry = await DynamicShardRegistry.create({
            store,
            minRoutableFloor: env.CELL_REGISTRY_MIN_ROUTABLE
                ? Number(env.CELL_REGISTRY_MIN_ROUTABLE)
                : undefined,
            maxShrinkRatio: env.CELL_REGISTRY_MAX_SHRINK_RATIO
                ? Number(env.CELL_REGISTRY_MAX_SHRINK_RATIO)
                : undefined,
            logger: console,
        });
        // DORMANT load-aware placement (off by default). When
        // CELL_PLACEMENT=load-weighted, steer NEW orgs toward less-loaded cells
        // using the per-cell load the poller stamps onto CellDescriptor.load.
        // Deterministic (quantized) so router replicas agree — see
        // LoadWeightedPlacement. Default (unset/'hash') = the cached hash ring.
        const reg = registry;
        const loadProvider = () => {
            const m = new Map<string, number>();
            for (const c of reg.listCells()) {
                if (c.load && c.load.max > 0) m.set(c.cellId, c.load.live / c.load.max);
            }
            return m;
        };
        let placement: import('distributed-core/routing').PlacementStrategy | undefined;
        const strategy = (env.CELL_PLACEMENT ?? 'hash').toLowerCase();
        if (strategy === 'bounded-load') {
            // CH-BL — the SAFE load-aware option (sim: matches hash when balanced,
            // bounds the hot cell; never worsens balance). Preferred over
            // load-weighted if load-aware placement is ever activated.
            placement = new BoundedLoadPlacement({
                loadProvider,
                virtualNodesPerCell: vnodes,
                epsilon: env.CELL_PLACEMENT_BIAS ? Number(env.CELL_PLACEMENT_BIAS) : undefined,
            });
            console.log('[cell-router] placement: bounded-load / CH-BL (new-org steering ON)');
        } else if (strategy === 'load-weighted') {
            // NOTE: the fleet-balance sim shows reweighted-ring load-weighting
            // OVER-corrects and worsens balance vs hash — kept for completeness
            // but bounded-load is preferred. See sim-fleet-balance.test.ts.
            placement = new LoadWeightedPlacement({
                loadProvider,
                baseVirtualNodes: vnodes,
                biasStrength: env.CELL_PLACEMENT_BIAS ? Number(env.CELL_PLACEMENT_BIAS) : undefined,
            });
            console.log('[cell-router] placement: load-weighted (new-org steering ON — NB: sim shows worse balance than hash)');
        }
        resolver = new CellResolver(registry, { virtualNodesPerCell: vnodes, placement });

        if ((env.CELL_HEALTH_POLL ?? '').toLowerCase() === 'true') {
            poller = new CellHealthPoller({
                registry,
                probe: defaultHttpProbe(),
                intervalMs: env.CELL_HEALTH_POLL_INTERVAL_MS
                    ? Number(env.CELL_HEALTH_POLL_INTERVAL_MS)
                    : undefined,
                enterThreshold: env.CELL_HEALTH_ENTER_THRESHOLD
                    ? Number(env.CELL_HEALTH_ENTER_THRESHOLD)
                    : undefined,
                exitThreshold: env.CELL_HEALTH_EXIT_THRESHOLD
                    ? Number(env.CELL_HEALTH_EXIT_THRESHOLD)
                    : undefined,
                logger: console,
            });
            poller.start();
        }
    } else {
        // Phase-1 static mode (back-compat).
        const staticRegistry = StaticShardRegistry.fromEnv(env);
        resolver = new CellResolver(staticRegistry, { virtualNodesPerCell: vnodes });
    }

    // Operator-write authorizer: a shared bearer/x-admin-token. Absent =>
    // operator write endpoints (drain/undrain) respond 401 (locked). Only
    // wired in dynamic mode (static mode has no mutable registry → 501).
    const adminToken = env.CELL_ROUTER_ADMIN_TOKEN;
    const authorize: RouterAuthorizer | undefined = adminToken
        ? (req): boolean => {
              const h = req.headers['authorization'];
              const v = Array.isArray(h) ? h[0] : h;
              return v === `Bearer ${adminToken}` || req.headers['x-admin-token'] === adminToken;
          }
        : undefined;

    const server = new RouterServer({ resolver, registry, authorize });
    await server.listen(port);
    // eslint-disable-next-line no-console
    console.log(
        `[cell-router] listening on :${port} — mode=${mode} — routable cells: ${resolver
            .routableCellIds()
            .join(', ')}${poller ? ' — health poller ON' : ''}`,
    );

    const shutdown = async (): Promise<void> => {
        poller?.stop();
        resolver.dispose();
        await server.close();
    };

    return { server, resolver, registry, poller, shutdown };
}

// Run directly: `node dist/index.js`
if (require.main === module) {
    main().catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[cell-router] failed to start:', err);
        process.exit(1);
    });
}
