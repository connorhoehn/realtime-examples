// test/activity-service-standalone.test.js
//
// M3 spike — boots the realtime-activity standalone server in-process,
// connects a real `ws` client over loopback, and exercises:
//   - GET /health returns { service: 'realtime-activity', status: 'healthy' }
//   - WS upgrade succeeds with a (mocked) AuthMiddleware
//   - { service: 'activity', action: 'publish', ... } reaches
//     ActivityService.handleAction (verified via spy)
//   - non-activity messages are silently dropped (no error frame, drop
//     counter ticks)
//   - stop() closes WS clients + the HTTP server cleanly
//
// We do NOT spin up Redis / DDB / a real EventCatalog — the catalog is
// injected as a stub via the createStandalone({ eventCatalog }) option.
// The auth middleware is also stubbed (the real one would otherwise
// hit Cognito JWKS).

// jwks-rsa stub mirrors test/auth-middleware.test.js — keeps the real
// AuthMiddleware constructor from blowing up if it ever loads (we don't
// actually use it here; we inject a fake authMiddleware below).
jest.mock('jwks-rsa', () =>
    jest.fn(() => ({
        getSigningKey: jest.fn(),
    })),
);

const http = require('http');
const WebSocket = require('ws');

const { createStandalone } = require('../src/realtime-fanout/activity-service-standalone');

function makeLogger() {
    return {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        withContext: function () { return this; },
    };
}

// Minimal authMiddleware stub — accepts any request, returns a fixed user.
function makeAuthStub() {
    return {
        validateToken: jest.fn(async () => ({
            userId: 'u-spike',
            email: 'spike@local.dev',
            displayName: 'Spike',
            channels: [],
            isAdmin: false,
        })),
    };
}

function getJSON(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let body = '';
            res.on('data', (c) => { body += c; });
            res.on('end', () => {
                try {
                    resolve({ statusCode: res.statusCode, body: JSON.parse(body) });
                } catch (err) {
                    reject(err);
                }
            });
        }).on('error', reject);
    });
}

// Connect a WS client AND start buffering messages from the moment the
// socket exists. The server fires onClientConnect (which sends the
// auto-subscribe ack) immediately on `connection`, so a naive
// `ws.on('message', ...)` attached after the 'open' event can race and
// miss it. Returning the buffer + a `waitFor(predicate)` helper means
// the test sees every frame the server emitted, in order.
function connectWS(port) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/`, ['bearer-token-v1', 'fake.jwt.token']);
        const buffer = [];
        const waiters = []; // { predicate, resolve, reject, timer }

        ws.on('message', (raw) => {
            let msg;
            try { msg = JSON.parse(raw.toString('utf8')); } catch (_) { return; }
            buffer.push(msg);
            for (let i = waiters.length - 1; i >= 0; i--) {
                const w = waiters[i];
                if (w.predicate(msg)) {
                    clearTimeout(w.timer);
                    waiters.splice(i, 1);
                    w.resolve(msg);
                }
            }
        });

        function waitFor(predicate, timeoutMs = 2000, label = 'frame') {
            // Check buffer first.
            const existing = buffer.find(predicate);
            if (existing) return Promise.resolve(existing);
            return new Promise((res, rej) => {
                const timer = setTimeout(() => {
                    const idx = waiters.findIndex((w) => w.predicate === predicate);
                    if (idx !== -1) waiters.splice(idx, 1);
                    rej(new Error(`waitFor(${label}) timed out`));
                }, timeoutMs);
                waiters.push({ predicate, resolve: res, reject: rej, timer });
            });
        }

        ws.once('open', () => resolve({ ws, waitFor, buffer }));
        ws.once('error', reject);
    });
}

describe('activity-service-standalone — spike', () => {
    let standalone;
    let port;
    let logger;
    let catalogStub;

    beforeEach(async () => {
        logger = makeLogger();
        catalogStub = { publish: jest.fn(async () => {}) };
        standalone = createStandalone({
            port: 0, // ephemeral
            logger,
            authMiddleware: makeAuthStub(),
            eventCatalog: catalogStub,
        });
        await standalone.start();
        port = standalone.getPort();
    });

    afterEach(async () => {
        await standalone.stop();
    });

    test('GET /health returns 200 with realtime-activity body', async () => {
        const res = await getJSON(`http://127.0.0.1:${port}/health`);
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ service: 'realtime-activity', status: 'healthy' });
    });

    test('WS client connects (auth stub accepts) and gets auto-subscribed ack', async () => {
        const { ws, waitFor } = await connectWS(port);
        const ack = await waitFor(
            (m) => m.type === 'activity' && m.action === 'subscribed',
            2000,
            'subscribed-ack',
        );
        expect(ack.channelId).toBe('activity:broadcast');
        ws.close();
    });

    test('publishing an activity event reaches ActivityService.handleAction + event-catalog', async () => {
        const handleSpy = jest.spyOn(standalone._service, 'handleAction');
        const { ws, waitFor } = await connectWS(port);

        await waitFor((m) => m.type === 'activity' && m.action === 'subscribed', 2000, 'subscribed-ack');

        ws.send(JSON.stringify({
            service: 'activity',
            action: 'publish',
            event: { eventType: 'spike.test', detail: { ok: true } },
        }));

        const publishedAck = await waitFor(
            (m) => m.type === 'activity' && m.action === 'published',
            2000,
            'published-ack',
        );
        expect(publishedAck.eventType).toBe('spike.test');

        const publishCall = handleSpy.mock.calls.find(([, action]) => action === 'publish');
        expect(publishCall).toBeDefined();
        expect(publishCall[2].event.eventType).toBe('spike.test');

        // Allow fire-and-forget catalog publish to settle.
        await new Promise((r) => setTimeout(r, 25));
        expect(catalogStub.publish).toHaveBeenCalledWith(
            'activity.recorded',
            expect.objectContaining({ eventType: 'spike.test', userId: 'u-spike' }),
        );

        ws.close();
        handleSpy.mockRestore();
    });

    test('non-activity service messages are silently dropped (no error frame, counter ticks)', async () => {
        const { ws, waitFor, buffer } = await connectWS(port);
        await waitFor((m) => m.type === 'activity' && m.action === 'subscribed', 2000, 'subscribed-ack');

        const beforeBuffered = buffer.length;

        ws.send(JSON.stringify({ service: 'chat', action: 'sendMessage', text: 'hi' }));

        // Wait a beat; assert no new frames (especially no error frame) arrived.
        await new Promise((r) => setTimeout(r, 200));
        const newFrames = buffer.slice(beforeBuffered);
        const errorFrame = newFrames.find((m) => m && m.type === 'error');
        expect(errorFrame).toBeUndefined();
        expect(standalone.getDroppedNonActivityCount()).toBeGreaterThan(0);

        ws.close();
    });

    test('stop() closes connected WS clients and the HTTP server', async () => {
        const { ws, waitFor } = await connectWS(port);
        await waitFor((m) => m.type === 'activity' && m.action === 'subscribed', 2000, 'subscribed-ack');

        const closed = new Promise((resolve) => ws.on('close', resolve));
        await standalone.stop();
        await closed;
        expect(ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING).toBe(true);

        // After stop, the HTTP server should refuse new connections.
        await expect(getJSON(`http://127.0.0.1:${port}/health`)).rejects.toBeDefined();

        // Re-create a no-op standalone for afterEach to stop without error.
        standalone = createStandalone({
            port: 0,
            logger,
            authMiddleware: makeAuthStub(),
            eventCatalog: catalogStub,
        });
        await standalone.start();
    });
});
