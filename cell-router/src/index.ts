// cell-router/src/index.ts
//
// Entrypoint + public API for the cell-router module (Phase-1).

export * from './types';
export {
    StaticShardRegistry,
    ShardRegistryError,
    parseRegistryDocument,
} from './shard-registry';
export { extractShardKey, extractRawToken, DEFAULT_ORG_ID } from './shard-key';
export type { ShardKeyResult, ExtractableRequest } from './shard-key';
export { CellResolver, DEFAULT_VIRTUAL_NODES } from './cell-resolver';
export { RouterMetrics } from './metrics';
export { RouterServer } from './server';
export type { RouterServerOptions } from './server';

import { StaticShardRegistry } from './shard-registry';
import { CellResolver, DEFAULT_VIRTUAL_NODES } from './cell-resolver';
import { RouterServer } from './server';

/**
 * Boot the router from environment configuration. Used by the `start` script.
 *
 * Env:
 *   CELL_REGISTRY_JSON | CELL_REGISTRY_FILE   (required — see StaticShardRegistry)
 *   CELL_ROUTER_PORT                          (default 8088)
 *   CELL_ROUTER_VNODES                        (default 100)
 */
export async function main(env: NodeJS.ProcessEnv = process.env): Promise<RouterServer> {
    const registry = StaticShardRegistry.fromEnv(env);
    const vnodes = env.CELL_ROUTER_VNODES ? Number(env.CELL_ROUTER_VNODES) : DEFAULT_VIRTUAL_NODES;
    const resolver = new CellResolver(registry, vnodes);
    const server = new RouterServer({ resolver });
    const port = env.CELL_ROUTER_PORT ? Number(env.CELL_ROUTER_PORT) : 8088;
    await server.listen(port);
    // eslint-disable-next-line no-console
    console.log(
        `[cell-router] listening on :${port} — routable cells: ${resolver.routableCellIds().join(', ')}`,
    );
    return server;
}

// Run directly: `node dist/index.js`
if (require.main === module) {
    main().catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[cell-router] failed to start:', err);
        process.exit(1);
    });
}
