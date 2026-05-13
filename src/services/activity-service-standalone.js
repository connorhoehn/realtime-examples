// services/activity-service-standalone.js
//
// M3 SPIKE — realtime-activity standalone entry point.
//
// Proves the extraction path for splitting ActivityService out of the
// gateway monolith into a sibling `realtime-activity` service. This file
// is NOT wired into the gateway boot path (`src/server.js` is unchanged);
// it can be invoked directly with `node src/services/activity-service-standalone.js`
// and run side-by-side with the monolith.
//
// Scope (intentionally minimal):
//   - HTTP server on ACTIVITY_STANDALONE_PORT (default 3099)
//   - GET /health returns { service: 'realtime-activity', status: 'healthy' }
//   - WS upgrade reuses AuthMiddleware (Sec-WebSocket-Protocol bearer-token-v1)
//   - Per-connection message loop dispatches `service: 'activity'` only;
//     all other service messages are silently dropped (debug-logged)
//   - EventCatalog is constructed the same way the monolith does
//     (src/observability/event-catalog-setup.js — same env vars:
//      EVENT_CATALOG_URL, REDIS_ENDPOINT/REDIS_URL, MESSAGE_QUEUE_URL)
//   - SIGINT/SIGTERM cleanly close WS clients, the WS server, the HTTP
//     server, and the catalog
//
// HARD non-goals: no CRDT, no presence, no chat, no message-router
// fan-out across nodes, no Redis history persistence wiring (the
// in-process clientChannels map handles local broadcast — see
// `LocalActivityRouter` below).
//
// =============================================================================
// EXTRACTION-BLOCKER REPORT (Phase M3 audit, written from this file)
// =============================================================================
//
// Imports `src/services/activity-service.js` currently pulls in (the actual
// import graph at the time of this spike):
//
//   1. @aws-sdk/client-dynamodb        (PutItemCommand)        — PORTABLE
//   2. ../config/constants             (ACTIVITY_MAX_HISTORY_ITEMS,
//                                       ACTIVITY_HISTORY_TTL_SEC)
//                                                              — PORTABLE
//      (gateway-internal file path, but the two constants are tiny enough
//      to inline / fork into the sibling repo with zero coupling.)
//   3. ../lib/ddb-table-name           (tableName helper)      — PORTABLE
//      (5-line helper reading DDB_TABLE_PREFIX env var; trivial to copy.)
//
// That's it. ActivityService has NO direct dependency on:
//   - the message-router (it accepts one via constructor injection)
//   - the gateway logger (constructor-injected)
//   - the metrics collector (constructor-injected, optional)
//   - the dynamo client (constructor-injected, optional)
//   - the redis client (constructor-injected, optional)
//   - the event-catalog (set via setEventCatalog() post-construction)
//
// Verdict: ActivityService is genuinely already extraction-ready. The
// Researcher 1 audit was correct.
//
// Of the three imports above, all are either AWS-SDK (portable across
// any Node process) or 5-10 lines of gateway-local helper code that can
// be lift-and-shifted to the sibling repo without modification.
//
// Estimated LOC for full extraction to sibling repo `realtime-activity`:
//   - package.json (dependencies copied from gateway):       ~30 LOC
//   - Tiltfile entry + Dockerfile + docker-compose:          ~80 LOC
//   - copy of src/services/activity-service.js:             ~365 LOC
//   - copy of src/middleware/auth-middleware.js:            ~190 LOC
//   - copy of src/observability/event-catalog-setup.js:     ~125 LOC
//   - copy of src/observability/gateway-event-declarations.js (filtered
//     to activity events only):                              ~60 LOC
//   - copy of src/utils/structured-logger.js:                ~65 LOC
//   - copy of src/lib/ddb-table-name.js:                     ~10 LOC
//   - inlined activity constants (2 numbers):                ~10 LOC
//   - new entry point (this file, adapted):                 ~230 LOC
//   - test file (this spike's test, adapted):               ~250 LOC
//   - CI workflow + README + .gitignore:                     ~80 LOC
//   ────────────────────────────────────────────────────────────────
//   total NEW LOC for sibling repo:                       ~1,500 LOC
//   (~80% is verbatim copies; ~20% is genuinely new wiring)
//
// Confidence: extraction-to-sibling-repo is roughly 2-3 days from here.
// The remaining gating work is the deployment/Tilt/CI scaffolding, NOT
// the code itself — which is what this spike has proven.
// =============================================================================

'use strict';

const http = require('http');
const WebSocket = require('ws');
const crypto = require('crypto');

const ActivityService = require('./activity-service');
const AuthMiddleware = require('../middleware/auth-middleware');
const structuredLogger = require('../utils/structured-logger');
const eventCatalogSetup = require('../observability/event-catalog-setup');

/**
 * Minimal in-process router that ActivityService can call. The full
 * monolith uses src/core/message-router.js (which fans out across the
 * cluster via Redis pub/sub). In this spike we keep everything local;
 * a future sibling repo would either ship its own message-router or
 * call the realtime-fanout service.
 */
class LocalActivityRouter {
    constructor(logger) {
        this.logger = logger;
        // clientId -> { ws, userContext }
        this._clients = new Map();
        // channelId -> Set<clientId>
        this._channels = new Map();
        this.redisAvailable = false; // disables redis-only code paths in ActivityService
    }

    registerClient(clientId, ws, userContext) {
        this._clients.set(clientId, { ws, userContext });
    }

    removeClient(clientId) {
        this._clients.delete(clientId);
        for (const set of this._channels.values()) set.delete(clientId);
    }

    getClientData(clientId) {
        const entry = this._clients.get(clientId);
        if (!entry) return null;
        return { userContext: entry.userContext, metadata: {} };
    }

    sendToClient(clientId, msg) {
        const entry = this._clients.get(clientId);
        if (!entry) return;
        if (entry.ws.readyState === WebSocket.OPEN) {
            try {
                entry.ws.send(JSON.stringify(msg));
            } catch (err) {
                this.logger.warn('[standalone] sendToClient failed', { clientId, error: err && err.message });
            }
        }
    }

    async subscribeToChannel(clientId, channelId) {
        if (!this._channels.has(channelId)) this._channels.set(channelId, new Set());
        this._channels.get(channelId).add(clientId);
    }

    async unsubscribeFromChannel(clientId, channelId) {
        const set = this._channels.get(channelId);
        if (set) {
            set.delete(clientId);
            if (set.size === 0) this._channels.delete(channelId);
        }
    }

    async sendToChannel(channelId, msg) {
        const set = this._channels.get(channelId);
        if (!set) return;
        for (const cid of set) this.sendToClient(cid, msg);
    }
}

/**
 * Build the standalone server. Exported so tests can boot it without
 * spawning a subprocess.
 *
 * @param {object} [options]
 * @param {number} [options.port]         override ACTIVITY_STANDALONE_PORT
 * @param {object} [options.logger]       override structured-logger
 * @param {object} [options.authMiddleware] override AuthMiddleware (for tests)
 * @param {object} [options.eventCatalog] pre-built catalog instance (for tests)
 * @param {boolean} [options.skipCatalog] do not auto-build the catalog (for tests)
 * @returns {Promise<{start, stop, getPort, _service, _router}>}
 */
function createStandalone(options = {}) {
    const logger = options.logger || structuredLogger.withContext({ component: 'realtime-activity-standalone' });
    const port = options.port != null ? options.port : parseInt(process.env.ACTIVITY_STANDALONE_PORT || '3099', 10);

    const router = new LocalActivityRouter(logger);
    const service = new ActivityService(router, logger, null, null, null);

    let authMiddleware = options.authMiddleware;
    let catalogShutdown = async () => {};
    let droppedNonActivityCount = 0;

    const httpServer = http.createServer((req, res) => {
        if (req.method === 'GET' && req.url === '/health') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ service: 'realtime-activity', status: 'healthy' }));
            return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not_found' }));
    });

    const wss = new WebSocket.Server({
        noServer: true,
        handleProtocols: (protocols) => {
            const has = typeof protocols.has === 'function'
                ? protocols.has('bearer-token-v1')
                : protocols.includes('bearer-token-v1');
            return has ? 'bearer-token-v1' : false;
        },
    });

    httpServer.on('upgrade', async (request, socket, head) => {
        try {
            if (!authMiddleware) {
                socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
                socket.destroy();
                return;
            }
            const userContext = await authMiddleware.validateToken(request);
            wss.handleUpgrade(request, socket, head, (ws) => {
                wss.emit('connection', ws, request, userContext);
            });
        } catch (err) {
            logger.warn('[standalone] auth rejected', { error: err && err.message });
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
        }
    });

    wss.on('connection', async (ws, _req, userContext) => {
        const clientId = crypto.randomUUID();
        router.registerClient(clientId, ws, userContext);

        try {
            await service.onClientConnect(clientId);
        } catch (err) {
            logger.warn('[standalone] onClientConnect failed', { clientId, error: err && err.message });
        }

        ws.on('message', async (raw) => {
            let parsed;
            try {
                const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
                parsed = JSON.parse(text);
            } catch (err) {
                logger.debug('[standalone] non-JSON frame dropped', { clientId });
                return;
            }
            if (!parsed || typeof parsed !== 'object') return;

            if (parsed.service !== 'activity') {
                droppedNonActivityCount += 1;
                logger.debug('[standalone] non-activity frame dropped', {
                    clientId,
                    service: parsed.service,
                    droppedTotal: droppedNonActivityCount,
                });
                return;
            }

            const { action, ...data } = parsed;
            try {
                await service.handleAction(clientId, action, data);
            } catch (err) {
                logger.error('[standalone] handleAction threw', {
                    clientId, action, error: err && err.message,
                });
            }
        });

        ws.on('close', async () => {
            try {
                await service.handleDisconnect(clientId);
            } finally {
                router.removeClient(clientId);
            }
        });

        ws.on('error', (err) => {
            logger.warn('[standalone] ws error', { clientId, error: err && err.message });
        });
    });

    async function start() {
        if (!authMiddleware) {
            authMiddleware = new AuthMiddleware(logger);
        }

        if (!options.skipCatalog) {
            const catalog = options.eventCatalog;
            if (catalog) {
                service.setEventCatalog(catalog);
            } else if (process.env.EVENT_CATALOG_URL) {
                try {
                    const result = await eventCatalogSetup.start({
                        redisUrl: eventCatalogSetup.resolveRedisUrl(process.env),
                        registryUrl: process.env.EVENT_CATALOG_URL,
                        messageQueueUrl: process.env.MESSAGE_QUEUE_URL,
                        serviceName: 'realtime-activity',
                        logger,
                    });
                    if (result.catalog) service.setEventCatalog(result.catalog);
                    catalogShutdown = result.shutdown;
                } catch (err) {
                    logger.warn('[standalone] event-catalog setup failed (non-fatal)', {
                        error: err && err.message,
                    });
                }
            }
        }

        await new Promise((resolve, reject) => {
            httpServer.once('error', reject);
            httpServer.listen(port, () => {
                httpServer.off('error', reject);
                resolve();
            });
        });
        logger.info('[standalone] realtime-activity listening', { port: getPort() });
    }

    async function stop() {
        for (const { ws } of router._clients.values()) {
            try { ws.terminate(); } catch (_) {}
        }
        await new Promise((resolve) => wss.close(() => resolve()));
        await new Promise((resolve) => httpServer.close(() => resolve()));
        try { await catalogShutdown(); } catch (_) {}
        logger.info('[standalone] realtime-activity stopped');
    }

    function getPort() {
        const addr = httpServer.address();
        return addr && typeof addr === 'object' ? addr.port : port;
    }

    return {
        start,
        stop,
        getPort,
        getDroppedNonActivityCount: () => droppedNonActivityCount,
        _service: service,
        _router: router,
        _httpServer: httpServer,
        _wss: wss,
    };
}

module.exports = { createStandalone, LocalActivityRouter };

// CLI entry — only run when invoked directly (`node activity-service-standalone.js`).
if (require.main === module) {
    const standalone = createStandalone();
    standalone.start().catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[standalone] failed to start', err);
        process.exit(1);
    });

    const shutdown = async (signal) => {
        // eslint-disable-next-line no-console
        console.log(`[standalone] ${signal} received — shutting down`);
        try {
            await standalone.stop();
            process.exit(0);
        } catch (err) {
            // eslint-disable-next-line no-console
            console.error('[standalone] shutdown error', err);
            process.exit(1);
        }
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
}
