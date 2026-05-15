// services/activity-service-standalone.ts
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

import http from 'http';
import WebSocket from 'ws';
import crypto from 'crypto';

import ActivityService from './activity-service';
import AuthMiddleware from '../middleware/auth-middleware';
import structuredLogger from '../utils/structured-logger';
import * as eventCatalogSetup from '../observability/event-catalog-setup';

/**
 * Minimal in-process router that ActivityService can call. The full
 * monolith uses src/core/message-router.js (which fans out across the
 * cluster via Redis pub/sub). In this spike we keep everything local;
 * a future sibling repo would either ship its own message-router or
 * call the realtime-fanout service.
 */
class LocalActivityRouter {
    logger: any;
    _clients: Map<string, { ws: WebSocket; userContext: any }>;
    _channels: Map<string, Set<string>>;
    redisAvailable: boolean;

    constructor(logger: any) {
        this.logger = logger;
        // clientId -> { ws, userContext }
        this._clients = new Map();
        // channelId -> Set<clientId>
        this._channels = new Map();
        this.redisAvailable = false; // disables redis-only code paths in ActivityService
    }

    registerClient(clientId: string, ws: WebSocket, userContext: any) {
        this._clients.set(clientId, { ws, userContext });
    }

    removeClient(clientId: string) {
        this._clients.delete(clientId);
        for (const set of this._channels.values()) set.delete(clientId);
    }

    getClientData(clientId: string) {
        const entry = this._clients.get(clientId);
        if (!entry) return null;
        return { userContext: entry.userContext, metadata: {} };
    }

    sendToClient(clientId: string, msg: any) {
        const entry = this._clients.get(clientId);
        if (!entry) return;
        if (entry.ws.readyState === WebSocket.OPEN) {
            try {
                entry.ws.send(JSON.stringify(msg));
            } catch (err: any) {
                this.logger.warn('[standalone] sendToClient failed', { clientId, error: err && err.message });
            }
        }
    }

    async subscribeToChannel(clientId: string, channelId: string) {
        if (!this._channels.has(channelId)) this._channels.set(channelId, new Set());
        this._channels.get(channelId)!.add(clientId);
    }

    async unsubscribeFromChannel(clientId: string, channelId: string) {
        const set = this._channels.get(channelId);
        if (set) {
            set.delete(clientId);
            if (set.size === 0) this._channels.delete(channelId);
        }
    }

    async sendToChannel(channelId: string, msg: any) {
        const set = this._channels.get(channelId);
        if (!set) return;
        for (const cid of set) this.sendToClient(cid, msg);
    }
}

export interface StandaloneOptions {
    port?: number;
    logger?: any;
    authMiddleware?: any;
    eventCatalog?: any;
    skipCatalog?: boolean;
}

/**
 * Build the standalone server. Exported so tests can boot it without
 * spawning a subprocess.
 *
 * @param {StandaloneOptions} [options]
 * @returns {object} { start, stop, getPort, _service, _router }
 */
function createStandalone(options: StandaloneOptions = {}) {
    const logger = options.logger || (structuredLogger as any).withContext({ component: 'realtime-activity-standalone' });
    const port = options.port != null ? options.port : parseInt(process.env.ACTIVITY_STANDALONE_PORT || '3099', 10);

    const router = new LocalActivityRouter(logger);
    const service = new ActivityService(router, logger, null, null, null);

    let authMiddleware: any = options.authMiddleware;
    let catalogShutdown: () => Promise<void> = async () => {};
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

    const wss = new (WebSocket as any).Server({
        noServer: true,
        handleProtocols: (protocols: any) => {
            const has = typeof protocols.has === 'function'
                ? protocols.has('bearer-token-v1')
                : protocols.includes('bearer-token-v1');
            return has ? 'bearer-token-v1' : false;
        },
    });

    httpServer.on('upgrade', async (request: any, socket: any, head: any) => {
        try {
            if (!authMiddleware) {
                socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
                socket.destroy();
                return;
            }
            const userContext = await authMiddleware.validateToken(request);
            wss.handleUpgrade(request, socket, head, (ws: WebSocket) => {
                wss.emit('connection', ws, request, userContext);
            });
        } catch (err: any) {
            logger.warn('[standalone] auth rejected', { error: err && err.message });
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
        }
    });

    wss.on('connection', async (ws: WebSocket, _req: any, userContext: any) => {
        const clientId = crypto.randomUUID();
        router.registerClient(clientId, ws, userContext);

        try {
            await service.onClientConnect(clientId);
        } catch (err: any) {
            logger.warn('[standalone] onClientConnect failed', { clientId, error: err && err.message });
        }

        ws.on('message', async (raw: any) => {
            let parsed: any;
            try {
                const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
                parsed = JSON.parse(text);
            } catch (err: any) {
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
            } catch (err: any) {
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

        ws.on('error', (err: any) => {
            logger.warn('[standalone] ws error', { clientId, error: err && err.message });
        });
    });

    async function start() {
        if (!authMiddleware) {
            authMiddleware = new (AuthMiddleware as any)(logger);
        }

        if (!options.skipCatalog) {
            const catalog = options.eventCatalog;
            if (catalog) {
                service.setEventCatalog(catalog);
            } else if (process.env.EVENT_CATALOG_URL) {
                try {
                    const result = await (eventCatalogSetup as any).start({
                        redisUrl: (eventCatalogSetup as any).resolveRedisUrl(process.env),
                        registryUrl: process.env.EVENT_CATALOG_URL,
                        messageQueueUrl: process.env.MESSAGE_QUEUE_URL,
                        serviceName: 'realtime-activity',
                        logger,
                    });
                    if (result.catalog) service.setEventCatalog(result.catalog);
                    catalogShutdown = result.shutdown;
                } catch (err: any) {
                    logger.warn('[standalone] event-catalog setup failed (non-fatal)', {
                        error: err && err.message,
                    });
                }
            }
        }

        await new Promise<void>((resolve, reject) => {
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
        await new Promise<void>((resolve) => wss.close(() => resolve()));
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
        try { await catalogShutdown(); } catch (_) {}
        logger.info('[standalone] realtime-activity stopped');
    }

    function getPort(): number {
        const addr = httpServer.address();
        return addr && typeof addr === 'object' ? (addr as any).port : port;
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

export { createStandalone, LocalActivityRouter };

// CLI entry — only run when invoked directly (`node activity-service-standalone.js`).
if (require.main === module) {
    const standalone = createStandalone();
    standalone.start().catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[standalone] failed to start', err);
        process.exit(1);
    });

    const shutdown = async (signal: string) => {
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
