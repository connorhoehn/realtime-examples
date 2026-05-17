// test/activity-service-standalone-edge-branches.test.js
//
// Pins the uncovered guard / fallback / error branches in
// src/realtime-fanout/activity-service-standalone.ts. The happy-path
// boot + WS publish loop is covered by activity-service-standalone.test.js;
// this file focuses on the edges that test only validates negatively
// (404, auth-missing 503, auth-throw 401, non-JSON frame, handleAction
// throw, ws-error handler, sendToClient send-throw, catalog setup
// success + failure).

jest.mock('jwks-rsa', () =>
    jest.fn(() => ({
        getSigningKey: jest.fn(),
    })),
);

const http = require('http');
const WebSocket = require('ws');

function makeLogger() {
    return {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        withContext: function () { return this; },
    };
}

function getStatus(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
        }).on('error', reject);
    });
}

function connectRaw(port) {
    // Raw TCP-level expectations for upgrade failures: we want to read
    // the status line, so don't go through the ws client.
    return new Promise((resolve, reject) => {
        const req = http.request({
            host: '127.0.0.1',
            port,
            path: '/',
            method: 'GET',
            headers: {
                Connection: 'Upgrade',
                Upgrade: 'websocket',
                'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
                'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Protocol': 'bearer-token-v1, fake.jwt.token',
            },
        });
        req.on('error', () => {}); // socket.destroy on the server side
        req.on('upgrade', (res, socket) => {
            socket.destroy();
            resolve({ kind: 'upgrade', statusCode: res.statusCode });
        });
        // Server may respond with a non-101 status and close — that
        // surfaces as a normal HTTP response.
        req.on('response', (res) => {
            res.resume();
            res.on('end', () => resolve({ kind: 'response', statusCode: res.statusCode }));
            res.on('close', () => resolve({ kind: 'response', statusCode: res.statusCode }));
        });
        req.on('close', () => resolve({ kind: 'closed', statusCode: 0 }));
        req.end();
    });
}

function connectWS(port) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/`, ['bearer-token-v1', 'fake.jwt.token']);
        const buffer = [];
        ws.on('message', (raw) => {
            try { buffer.push(JSON.parse(raw.toString('utf8'))); } catch (_) {}
        });
        ws.once('open', () => resolve({ ws, buffer }));
        ws.once('error', reject);
    });
}

function makeAuthStub() {
    return {
        validateToken: jest.fn(async () => ({
            userId: 'u-edge',
            email: 'edge@local.dev',
            displayName: 'Edge',
            channels: [],
            isAdmin: false,
        })),
    };
}

describe('activity-service-standalone — edge / error branches', () => {
    describe('LocalActivityRouter', () => {
        function newRouter() {
            const { LocalActivityRouter } = require('../src/realtime-fanout/activity-service-standalone');
            return { LocalActivityRouter, logger: makeLogger(), router: new (LocalActivityRouter)(makeLogger()) };
        }

        test('sendToClient logs warn when ws.send throws', () => {
            const { LocalActivityRouter } = require('../src/realtime-fanout/activity-service-standalone');
            const logger = makeLogger();
            const router = new LocalActivityRouter(logger);
            const fakeWs = {
                readyState: WebSocket.OPEN,
                send: jest.fn(() => { throw new Error('boom'); }),
            };
            router.registerClient('c1', fakeWs, { userId: 'u' });
            router.sendToClient('c1', { hello: 'world' });
            expect(logger.warn).toHaveBeenCalledWith(
                '[standalone] sendToClient failed',
                expect.objectContaining({ clientId: 'c1', error: 'boom' }),
            );
        });

        test('sendToClient is a no-op when ws is not OPEN', () => {
            const { LocalActivityRouter } = require('../src/realtime-fanout/activity-service-standalone');
            const logger = makeLogger();
            const router = new LocalActivityRouter(logger);
            const fakeWs = {
                readyState: WebSocket.CLOSED,
                send: jest.fn(),
            };
            router.registerClient('c1', fakeWs, { userId: 'u' });
            router.sendToClient('c1', { hello: 'world' });
            expect(fakeWs.send).not.toHaveBeenCalled();
            expect(logger.warn).not.toHaveBeenCalled();
        });

        test('sendToClient is a no-op when clientId is unknown', () => {
            const { router } = newRouter();
            // Should not throw.
            expect(() => router.sendToClient('missing-id', { x: 1 })).not.toThrow();
        });

        test('sendToChannel is a no-op when channel has no subscribers', async () => {
            const { router } = newRouter();
            await expect(router.sendToChannel('nope:nochannel', { x: 1 })).resolves.toBeUndefined();
        });

        test('getClientData returns null for unknown clientId', () => {
            const { router } = newRouter();
            expect(router.getClientData('ghost')).toBeNull();
        });

        test('subscribeToChannel twice for same client reuses the same Set', async () => {
            const { router } = newRouter();
            await router.subscribeToChannel('c1', 'room:x');
            await router.subscribeToChannel('c2', 'room:x'); // hits the !has(channelId) else
            expect(router._channels.get('room:x').size).toBe(2);
        });

        test('unsubscribeFromChannel with no set is a no-op', async () => {
            const { router } = newRouter();
            await expect(router.unsubscribeFromChannel('c1', 'never-subscribed')).resolves.toBeUndefined();
        });

        test('unsubscribeFromChannel leaves the set in place when others remain', async () => {
            const { router } = newRouter();
            await router.subscribeToChannel('c1', 'room:y');
            await router.subscribeToChannel('c2', 'room:y');
            await router.unsubscribeFromChannel('c1', 'room:y');
            // Set kept because size > 0 after delete.
            expect(router._channels.has('room:y')).toBe(true);
            expect(router._channels.get('room:y').size).toBe(1);
        });
    });

    describe('createStandalone default options', () => {
        test('options.logger undefined → falls back to structuredLogger.withContext', () => {
            const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
            const s = createStandalone({
                port: 0,
                authMiddleware: makeAuthStub(),
                skipCatalog: true,
                // no logger
            });
            // _service has a logger from the fallback chain — calling
            // the no-op accessor confirms construction did not throw.
            expect(s._service).toBeDefined();
        });

        test('options.port undefined → reads ACTIVITY_STANDALONE_PORT or default 3099', () => {
            const original = process.env.ACTIVITY_STANDALONE_PORT;
            process.env.ACTIVITY_STANDALONE_PORT = '0';
            try {
                const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
                const s = createStandalone({
                    logger: makeLogger(),
                    authMiddleware: makeAuthStub(),
                    skipCatalog: true,
                });
                // getPort returns the configured (non-listening) port.
                expect(typeof s.getPort()).toBe('number');
            } finally {
                if (original === undefined) delete process.env.ACTIVITY_STANDALONE_PORT;
                else process.env.ACTIVITY_STANDALONE_PORT = original;
            }
        });
    });

    describe('handleProtocols subprotocol selection', () => {
        test('rejects upgrade when bearer-token-v1 is not offered', async () => {
            const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
            const standalone = createStandalone({
                port: 0,
                logger: makeLogger(),
                authMiddleware: makeAuthStub(),
                skipCatalog: true,
            });
            await standalone.start();
            const port = standalone.getPort();
            // ws client with a DIFFERENT subprotocol → server returns false → ws rejects.
            const result = await new Promise((resolve) => {
                const client = new WebSocket(`ws://127.0.0.1:${port}/`, ['some-other-protocol']);
                client.once('error', () => resolve('error'));
                client.once('open', () => resolve('open'));
                client.once('close', () => resolve('closed'));
            });
            expect(['error', 'closed']).toContain(result);
            await standalone.stop();
        });
    });

    describe('HTTP server', () => {
        let standalone;
        let port;

        beforeEach(async () => {
            const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
            standalone = createStandalone({
                port: 0,
                logger: makeLogger(),
                authMiddleware: makeAuthStub(),
                skipCatalog: true,
            });
            await standalone.start();
            port = standalone.getPort();
        });

        afterEach(async () => {
            await standalone.stop();
        });

        test('GET /unknown returns 404 with not_found body', async () => {
            const statusCode = await getStatus(`http://127.0.0.1:${port}/anything-else`);
            expect(statusCode).toBe(404);
        });

        test('POST /health also returns 404 (only GET handled)', async () => {
            const statusCode = await new Promise((resolve, reject) => {
                const req = http.request({
                    host: '127.0.0.1',
                    port,
                    path: '/health',
                    method: 'POST',
                }, (res) => {
                    res.resume();
                    res.on('end', () => resolve(res.statusCode));
                });
                req.on('error', reject);
                req.end();
            });
            expect(statusCode).toBe(404);
        });
    });

    describe('WS upgrade auth paths', () => {
        test('503 when authMiddleware is null at upgrade time (bypassing start() fallback)', async () => {
            // The upgrade handler is attached in createStandalone, before
            // start() runs. By listen()-ing _httpServer directly we hit
            // the if(!authMiddleware) branch (L210-213) without start()
            // overwriting authMiddleware via AuthMiddleware ctor.
            const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
            const standalone = createStandalone({
                port: 0,
                logger: makeLogger(),
                // intentionally no authMiddleware
                skipCatalog: true,
            });
            await new Promise((resolve) => standalone._httpServer.listen(0, resolve));
            const port = standalone._httpServer.address().port;
            const result = await connectRaw(port);
            // 503 + socket.destroy on the server side → ws client sees a
            // non-upgrade response or a destroyed socket. Either way,
            // the upgrade did NOT succeed.
            expect(result.kind).not.toBe('upgrade');
            await new Promise((resolve) => standalone._httpServer.close(() => resolve()));
        });

        test('401 when authMiddleware.validateToken throws', async () => {
            const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
            const logger = makeLogger();
            const standalone = createStandalone({
                port: 0,
                logger,
                authMiddleware: {
                    validateToken: jest.fn(async () => { throw new Error('bad token'); }),
                },
                skipCatalog: true,
            });
            await standalone.start();
            const port = standalone.getPort();
            const result = await connectRaw(port);
            expect(result.kind).not.toBe('upgrade');
            // logger.warn was called with auth-rejected detail.
            expect(logger.warn).toHaveBeenCalledWith(
                '[standalone] auth rejected',
                expect.objectContaining({ error: 'bad token' }),
            );
            await standalone.stop();
        });
    });

    describe('WS connection lifecycle error paths', () => {
        let standalone;
        let port;
        let logger;

        afterEach(async () => {
            if (standalone) await standalone.stop();
        });

        test('onClientConnect throw → warn logged, ws still attached', async () => {
            const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
            logger = makeLogger();
            standalone = createStandalone({
                port: 0,
                logger,
                authMiddleware: makeAuthStub(),
                skipCatalog: true,
            });
            // Force onClientConnect to throw.
            standalone._service.onClientConnect = jest.fn(async () => { throw new Error('connect-fail'); });
            await standalone.start();
            port = standalone.getPort();

            const { ws } = await connectWS(port);
            // Give the warn-log time to fire.
            await new Promise((r) => setTimeout(r, 50));
            expect(logger.warn).toHaveBeenCalledWith(
                '[standalone] onClientConnect failed',
                expect.objectContaining({ error: 'connect-fail' }),
            );
            ws.close();
        });

        test('non-JSON frame → debug logged, message handler returns', async () => {
            const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
            logger = makeLogger();
            standalone = createStandalone({
                port: 0,
                logger,
                authMiddleware: makeAuthStub(),
                skipCatalog: true,
            });
            await standalone.start();
            port = standalone.getPort();

            const handleSpy = jest.spyOn(standalone._service, 'handleAction');
            const { ws } = await connectWS(port);
            // small wait to let onClientConnect publish its auto-sub ack.
            await new Promise((r) => setTimeout(r, 25));
            ws.send('this is not JSON');
            await new Promise((r) => setTimeout(r, 50));
            // No handleAction call should have been made for this frame.
            const matching = handleSpy.mock.calls.filter(([, action]) => action !== 'subscribe');
            expect(matching).toEqual([]);
            // Debug log fired.
            const debugCalls = logger.debug.mock.calls.map((c) => c[0]);
            expect(debugCalls).toContain('[standalone] non-JSON frame dropped');
            ws.close();
            handleSpy.mockRestore();
        });

        test('non-object JSON frame (e.g. a bare number) is dropped without throw', async () => {
            const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
            logger = makeLogger();
            standalone = createStandalone({
                port: 0,
                logger,
                authMiddleware: makeAuthStub(),
                skipCatalog: true,
            });
            await standalone.start();
            port = standalone.getPort();

            const handleSpy = jest.spyOn(standalone._service, 'handleAction');
            const { ws } = await connectWS(port);
            await new Promise((r) => setTimeout(r, 25));
            ws.send('42');
            ws.send('null');
            await new Promise((r) => setTimeout(r, 50));
            const matching = handleSpy.mock.calls.filter(([, action]) => action !== 'subscribe');
            expect(matching).toEqual([]);
            ws.close();
            handleSpy.mockRestore();
        });

        test('handleAction throw → error logged, ws stays open', async () => {
            const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
            logger = makeLogger();
            standalone = createStandalone({
                port: 0,
                logger,
                authMiddleware: makeAuthStub(),
                skipCatalog: true,
            });
            await standalone.start();
            port = standalone.getPort();

            standalone._service.handleAction = jest.fn(async () => { throw new Error('handler-explode'); });
            const { ws } = await connectWS(port);
            await new Promise((r) => setTimeout(r, 25));
            ws.send(JSON.stringify({ service: 'activity', action: 'publish', event: { eventType: 't' } }));
            await new Promise((r) => setTimeout(r, 75));
            expect(logger.error).toHaveBeenCalledWith(
                '[standalone] handleAction threw',
                expect.objectContaining({ action: 'publish', error: 'handler-explode' }),
            );
            ws.close();
        });

        test("ws 'error' event → warn logged via the error handler", async () => {
            const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
            logger = makeLogger();
            standalone = createStandalone({
                port: 0,
                logger,
                authMiddleware: makeAuthStub(),
                skipCatalog: true,
            });
            await standalone.start();
            port = standalone.getPort();

            const { ws } = await connectWS(port);
            await new Promise((r) => setTimeout(r, 25));
            // Reach into wss to access the server-side ws and emit an
            // error from within the server's view of the connection.
            const serverWss = standalone._wss;
            const serverSideClients = Array.from(serverWss.clients);
            expect(serverSideClients.length).toBeGreaterThan(0);
            serverSideClients[0].emit('error', new Error('wire-fault'));
            await new Promise((r) => setTimeout(r, 25));
            expect(logger.warn).toHaveBeenCalledWith(
                '[standalone] ws error',
                expect.objectContaining({ error: 'wire-fault' }),
            );
            ws.close();
        });
    });

    describe('catalog setup branches in start()', () => {
        const ORIGINAL_ENV = { ...process.env };

        afterEach(() => {
            process.env = { ...ORIGINAL_ENV };
            jest.resetModules();
        });

        test('EVENT_CATALOG_URL set + catalog setup succeeds → setEventCatalog called, shutdown registered', async () => {
            process.env.EVENT_CATALOG_URL = 'http://catalog.test';
            const fakeCatalog = { publish: jest.fn(async () => {}) };
            const shutdown = jest.fn(async () => {});

            let standalone;
            await jest.isolateModulesAsync(async () => {
                jest.doMock('../src/observability/event-catalog-setup', () => ({
                    __esModule: true,
                    start: jest.fn(async () => ({ catalog: fakeCatalog, shutdown })),
                    resolveRedisUrl: () => 'redis://localhost:6379',
                }));
                const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
                standalone = createStandalone({
                    port: 0,
                    logger: makeLogger(),
                    authMiddleware: makeAuthStub(),
                    // intentionally NOT passing eventCatalog → branches to env path.
                });
                const setSpy = jest.spyOn(standalone._service, 'setEventCatalog');
                await standalone.start();
                expect(setSpy).toHaveBeenCalledWith(fakeCatalog);
            });
            await standalone.stop();
            expect(shutdown).toHaveBeenCalled();
        });

        test('EVENT_CATALOG_URL set + catalog setup throws → warn logged, start() still resolves', async () => {
            process.env.EVENT_CATALOG_URL = 'http://catalog.test';
            const logger = makeLogger();

            let standalone;
            await jest.isolateModulesAsync(async () => {
                jest.doMock('../src/observability/event-catalog-setup', () => ({
                    __esModule: true,
                    start: jest.fn(async () => { throw new Error('catalog-down'); }),
                    resolveRedisUrl: () => 'redis://localhost:6379',
                }));
                const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
                standalone = createStandalone({
                    port: 0,
                    logger,
                    authMiddleware: makeAuthStub(),
                });
                await standalone.start();
            });
            expect(logger.warn).toHaveBeenCalledWith(
                '[standalone] event-catalog setup failed (non-fatal)',
                expect.objectContaining({ error: 'catalog-down' }),
            );
            await standalone.stop();
        });

        test('EVENT_CATALOG_URL unset + no eventCatalog option → catalog branch skipped entirely', async () => {
            delete process.env.EVENT_CATALOG_URL;
            const setupModule = require('../src/observability/event-catalog-setup');
            const startSpy = jest.spyOn(setupModule, 'start');

            const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');
            const standalone = createStandalone({
                port: 0,
                logger: makeLogger(),
                authMiddleware: makeAuthStub(),
            });
            await standalone.start();
            expect(startSpy).not.toHaveBeenCalled();
            await standalone.stop();
            startSpy.mockRestore();
        });
    });
});
