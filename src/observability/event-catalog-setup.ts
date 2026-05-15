// gateway/src/observability/event-catalog-setup.ts
//
// Phase 56.5: stand up an EventCatalog instance for the gateway and declare
// every WS frame type on startup. Gracefully degrades when EVENT_CATALOG_URL
// is unset (declarations stay in-process only — no remote sync).
//
// wave2-gw-4 update: declare-all now also covers the imported pipeline
// inner-event schemas pulled from `@connorhoehn/event-catalog`. The gateway
// is the *carrier* of these events (re-broadcast inside `pipeline:event`
// frames), so declaring them here registers the gateway as a known consumer
// in the central topology view.
//
// The catalog instance is OPT-IN. Callers receive a `{ catalog, shutdown }`
// pair; if catalog construction or connect fails, shutdown is a no-op and
// catalog is null. The gateway's hot path does not depend on this — the
// purpose is topology + governance, not message delivery.
//
// Routing decision (wave2-gw-4): we deliberately do NOT route the
// pipeline-bridge through `catalog.publishSignal()` today. The bridge
// emits via `pipelineService.emitEvent` → `messageRouter.sendToChannel`,
// which already builds the canonical Phase 55 `channel_message` envelope
// and addresses gateway-node fan-out. Switching to `publishSignal` would
// add per-event schema validation to the LLM-token hot path (~40/s
// sustained) without an enforcement benefit until strict-mode lands
// (Wave 3). Re-evaluate when EC strict mode is on.

import {
    ALL_DECLARATIONS,
    GATEWAY_EVENT_DECLARATIONS,
    IMPORTED_PIPELINE_DECLARATIONS,
    IMPORTED_GATEWAY_SIGNAL_DECLARATIONS,
    WS_NAMESPACE,
    declareGatewayEvents,
} from './gateway-event-declarations';

export interface EventCatalogStartOptions {
    redisUrl: string;
    registryUrl?: string;
    messageQueueUrl?: string;
    serviceName?: string;
    logger: { info: (...args: any[]) => void; warn: (...args: any[]) => void; error: (...args: any[]) => void };
    _catalogFactory?: any;
}

export interface EventCatalogStartResult {
    catalog: any | null;
    shutdown: () => Promise<void>;
}

/**
 * Build the EventCatalog instance and run declare-all.
 *
 * @param options
 * @param options.redisUrl   redis URL (required when enabled)
 * @param options.registryUrl EVENT_CATALOG_URL — remote registry endpoint
 * @param options.messageQueueUrl MESSAGE_QUEUE_URL — durable transport (signal-only producers may stub)
 * @param options.serviceName default 'websocket-gateway'
 * @param options.logger
 * @param options._catalogFactory test seam — returns an EventCatalog-shaped instance
 *
 * @returns {Promise<{catalog: object|null, shutdown: () => Promise<void>}>}
 */
async function start({
    redisUrl,
    registryUrl,
    messageQueueUrl,
    serviceName = 'websocket-gateway',
    logger,
    _catalogFactory,
}: EventCatalogStartOptions): Promise<EventCatalogStartResult> {
    if (!logger || typeof logger.info !== 'function') {
        throw new Error('event-catalog-setup: logger with .info is required');
    }
    if (!redisUrl) {
        logger.info('[event-catalog] no REDIS URL — skipping catalog setup');
        return { catalog: null, shutdown: async () => {} };
    }

    let EventCatalog: any;
    try {
        ({ EventCatalog } = require('@connorhoehn/event-catalog') as any);
    } catch (err: any) {
        logger.warn('[event-catalog] @connorhoehn/event-catalog not available — skipping setup', {
            error: err && err.message,
        });
        return { catalog: null, shutdown: async () => {} };
    }

    const Ctor = _catalogFactory || EventCatalog;
    const catalog = new Ctor({
        redis: { url: redisUrl },
        // Durable transport is not used by the gateway today; stub URL keeps the
        // EventCatalog constructor happy. Replace with a real URL when the
        // gateway begins publishing durable events (Phase 57+).
        messageQueue: { url: messageQueueUrl || 'http://localhost:3004' },
        serviceName,
        registryUrl: registryUrl || undefined,
    });

    try {
        if (typeof catalog.connect === 'function') {
            await catalog.connect();
        }
    } catch (err: any) {
        logger.warn('[event-catalog] connect failed — declarations not registered remotely', {
            error: err && err.message,
        });
        return { catalog, shutdown: async () => {} };
    }

    try {
        await declareGatewayEvents(catalog);
        // Phase E7 (EC v0.3.12): report namespace breakdown. All
        // WS_FRAME_DECLARATIONS carry namespace: 'ws' explicitly; the
        // imported gateway-signal declarations (ws.*) carry the same.
        const wsCount = ALL_DECLARATIONS.filter((d) => d.namespace === WS_NAMESPACE).length;
        const pipelineCount = ALL_DECLARATIONS.filter(
            (d) => d.namespace === 'pipeline' || (typeof d.name === 'string' && d.name.startsWith('pipeline')),
        ).length;
        logger.info(
            `[event-catalog] declared ${ALL_DECLARATIONS.length} events `
            + `(${GATEWAY_EVENT_DECLARATIONS.length} gateway-owned + `
            + `${IMPORTED_PIPELINE_DECLARATIONS.length} pipeline + `
            + `${IMPORTED_GATEWAY_SIGNAL_DECLARATIONS.length} gateway-signal from event-catalog)`,
            {
                registryUrl: registryUrl || '(none)',
                namespaces: { ws: wsCount, pipeline: pipelineCount },
            },
        );
    } catch (err: any) {
        logger.warn('[event-catalog] declareGatewayEvents failed', {
            error: err && err.message,
        });
    }

    async function shutdown(): Promise<void> {
        try {
            if (typeof catalog.disconnect === 'function') {
                await catalog.disconnect();
            }
        } catch (err: any) {
            logger.warn('[event-catalog] disconnect failed', {
                error: err && err.message,
            });
        }
    }

    return { catalog, shutdown };
}

/**
 * Resolve a Redis URL from the gateway's existing env-var conventions.
 *
 * @param env - environment variables object (defaults to process.env)
 * @returns resolved Redis URL string
 */
function resolveRedisUrl(env: Record<string, string | undefined> = process.env): string {
    if (env.REDIS_URL) return env.REDIS_URL;
    const host = env.REDIS_ENDPOINT || 'redis';
    const port = env.REDIS_PORT || '6379';
    return `redis://${host}:${port}`;
}

export {
    start,
    resolveRedisUrl,
};
