// gateway/src/observability/event-catalog-setup.js
//
// Phase 56.5: stand up an EventCatalog instance for the gateway and declare
// every WS frame type on startup. Gracefully degrades when EVENT_CATALOG_URL
// is unset (declarations stay in-process only — no remote sync).
//
// The catalog instance is OPT-IN. Callers receive a `{ catalog, shutdown }`
// pair; if catalog construction or connect fails, shutdown is a no-op and
// catalog is null. The gateway's hot path does not depend on this — the
// purpose is topology + governance, not message delivery.

'use strict';

const {
    GATEWAY_EVENT_DECLARATIONS,
    declareGatewayEvents,
} = require('./gateway-event-declarations');

/**
 * Build the EventCatalog instance and run declare-all.
 *
 * @param {object} options
 * @param {string} options.redisUrl   redis URL (required when enabled)
 * @param {string} [options.registryUrl] EVENT_CATALOG_URL — remote registry endpoint
 * @param {string} [options.messageQueueUrl] MESSAGE_QUEUE_URL — durable transport (signal-only producers may stub)
 * @param {string} [options.serviceName='websocket-gateway']
 * @param {{info,warn,error}} options.logger
 * @param {object} [options._catalogFactory] test seam — returns an EventCatalog-shaped instance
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
}) {
    if (!logger || typeof logger.info !== 'function') {
        throw new Error('event-catalog-setup: logger with .info is required');
    }
    if (!redisUrl) {
        logger.info('[event-catalog] no REDIS URL — skipping catalog setup');
        return { catalog: null, shutdown: async () => {} };
    }

    let EventCatalog;
    try {
        ({ EventCatalog } = require('@connorhoehn/event-catalog'));
    } catch (err) {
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
    } catch (err) {
        logger.warn('[event-catalog] connect failed — declarations not registered remotely', {
            error: err && err.message,
        });
        return { catalog, shutdown: async () => {} };
    }

    try {
        await declareGatewayEvents(catalog);
        logger.info(
            `[event-catalog] declared ${GATEWAY_EVENT_DECLARATIONS.length} signal events`,
            { registryUrl: registryUrl || '(none)' },
        );
    } catch (err) {
        logger.warn('[event-catalog] declareGatewayEvents failed', {
            error: err && err.message,
        });
    }

    async function shutdown() {
        try {
            if (typeof catalog.disconnect === 'function') {
                await catalog.disconnect();
            }
        } catch (err) {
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
 * @param {{REDIS_URL?: string, REDIS_ENDPOINT?: string, REDIS_PORT?: string}} env
 * @returns {string}
 */
function resolveRedisUrl(env = process.env) {
    if (env.REDIS_URL) return env.REDIS_URL;
    const host = env.REDIS_ENDPOINT || 'redis';
    const port = env.REDIS_PORT || '6379';
    return `redis://${host}:${port}`;
}

module.exports = {
    start,
    resolveRedisUrl,
};
