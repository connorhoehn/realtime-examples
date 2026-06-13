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
export { RouterMetrics } from './metrics';
export { RouterServer } from './server';
export type { RouterServerOptions } from './server';

import { StaticShardRegistry } from './shard-registry';
import { DynamicShardRegistry } from './dynamic-shard-registry';
import { InMemoryRegistryStore, DdbRegistryStore } from './registry-store';
import { CellHealthPoller, defaultHttpProbe } from './cell-health-poller';
import { CellResolver, DEFAULT_VIRTUAL_NODES } from './cell-resolver';
import { RouterServer } from './server';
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
        registry = await DynamicShardRegistry.create({ store });
        resolver = new CellResolver(registry, { virtualNodesPerCell: vnodes });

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

    const server = new RouterServer({ resolver });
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
