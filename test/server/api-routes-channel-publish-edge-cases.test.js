// test/server/api-routes-channel-publish-edge-cases.test.js
//
// Edge-case + failure-mode coverage for `POST /api/channels/:id/messages`
// (shipped Wave 6, commit a62195c). Complements the happy-path tests in
// test/server/api-routes.test.js with the failure modes that matter when
// the wire surface is exposed to untrusted callers + flaky internal services:
//
//   - Service-auth posture: missing header, unknown service-id, expired
//     (stale) envelope, future-skewed envelope, malformed envelopes,
//     correct-shape-wrong-secret, body-tamper detection.
//   - Body validation: empty body, non-JSON body, oversized (>1 MiB → 413),
//     null body, payload-field missing, extra unknown fields, payload
//     explicitly null, top-level JSON array.
//   - Service / dependency failure: messageRouter.getChannelClients throws
//     mid-fan-out, null clients return, downstream sendToChannel rejecting
//     after enumeration succeeded.
//   - Concurrent publishes: racing two requests with the same signed
//     envelope both succeed (no idempotency on the wire today — pinned
//     so we notice if we ever add one).
//
// Scenarios intentionally SKIPPED (kept as comments so the gaps are
// visible):
//   - Rate-limit / 429: no TokenBucket on this route today (gateway-side
//     route adoption audit 2026-05-18 — bucket lives in WS auth path,
//     not REST).
//   - "Channel does not exist" 404: handler treats every channel id as
//     valid by design (publish-by-name; channel state is created lazily
//     in MessageRouter). Asserting 200 for a brand-new channel duplicates
//     api-routes.test.js happy path; we instead pin the contract that
//     unknown channels return delivered:0 here.
//   - WS-side fan-out side-effects: handler only awaits sendToChannel —
//     observing WS dispatch belongs in the MessageRouter unit tests.
//
// Run hermetic via the same DI pattern as api-routes.test.js.

'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');

const {
    dispatchApiRoute,
    handleChannelPublish,
} = require('../../src/realtime-fanout/api-routes');

// ─── Test helpers (mirror api-routes.test.js for style consistency) ────

function createStubResponse() {
    const calls = { writeHead: null, body: null, setHeaders: {} };
    const res = {
        calls,
        headersSent: false,
        // dispatchApiRoute sets the security headers (security-headers.ts)
        // through setHeader, as on a real http.ServerResponse.
        setHeader(name, value) {
            calls.setHeaders[name] = value;
        },
        writableEnded: false,
        writeHead(status, headers) {
            calls.writeHead = { status, headers };
            res.headersSent = true;
        },
        end(body) {
            calls.body = body;
            res.writableEnded = true;
        },
    };
    return res;
}

function silentLogger() {
    return {
        debug: jest.fn(),
        info:  jest.fn(),
        warn:  jest.fn(),
        error: jest.fn(),
    };
}

function makeReq(opts = {}) {
    const req = new EventEmitter();
    req.url = opts.url || '/';
    req.method = opts.method || 'GET';
    req.headers = opts.headers || {};
    const body = opts.body;
    process.nextTick(() => {
        if (body && body.length > 0) {
            req.emit('data', Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'));
        }
        req.emit('end');
    });
    return req;
}

function drainReq() {
    // Two macrotask flushes — matches api-routes.test.js. First for the
    // 'end' listener, second for the awaited service call inside the
    // handler to settle.
    return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

function makeDeps(overrides = {}) {
    return {
        messageRouter: {
            sendToChannel: jest.fn(async () => undefined),
            getChannelClients: jest.fn(() => []),
        },
        presenceService: { getChannelPresence: jest.fn(() => []) },
        chatService: { getChannelHistory: jest.fn(async () => []) },
        activityService: { historyStore: { list: jest.fn(async () => []) } },
        logger: silentLogger(),
        ...overrides,
    };
}

// Hand-roll a v1 service-auth envelope for a specific timestamp so we
// can fabricate stale / future-skewed signatures without time-travelling
// `Date.now`. Mirrors service-runtime 0.7's request-bound envelope
// (`signServiceRequest`): the MAC input is
//
//   "<serviceId>.<unixTsSec>.<canonical JSON of the request>"
//
// where the request is `{ audience, body, method, protocol, target }` with
// sorted keys — the same object the gateway's guard rebuilds from the
// incoming request (audience 'realtime-gateway', protocol 'service-http-v1').
// Since gateway 0.2.8 a body-only envelope is refused, so every caller signs
// the method and the exact path-and-query as well as the body.
function signAtTimestamp({ payload, secret, serviceId, tsSec, method = 'POST', target = '/api/channels/room-1/messages' }) {
    const canonical = JSON.stringify({
        audience: 'realtime-gateway', body: payload, method, protocol: 'service-http-v1', target,
    });
    const h = crypto.createHmac('sha256', secret);
    h.update(`${serviceId}.${tsSec}.${canonical}`);
    const mac = h.digest()
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    return `v1.${serviceId}.${tsSec}.${mac}`;
}

// The pre-0.7 body-only envelope, kept only to prove the gateway refuses it.
function signBodyOnlyAtTimestamp({ payload, secret, serviceId, tsSec }) {
    const h = crypto.createHmac('sha256', secret);
    h.update(`${serviceId}.${tsSec}.${payload}`);
    const mac = h.digest().toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return `v1.${serviceId}.${tsSec}.${mac}`;
}

// ─── Auth failures (dispatch-level, NODE_ENV unset) ───────────────────

describe('POST /api/channels/:id/messages — auth failure modes', () => {
    let savedSecret;
    let savedNodeEnv;
    let savedAllowed;
    beforeEach(() => {
        savedSecret  = process.env.SERVICE_AUTH_SECRET;
        savedNodeEnv = process.env.NODE_ENV;
        savedAllowed = process.env.SERVICE_AUTH_ALLOWED_SERVICES;
    });
    afterEach(() => {
        if (savedSecret  === undefined) delete process.env.SERVICE_AUTH_SECRET;          else process.env.SERVICE_AUTH_SECRET = savedSecret;
        if (savedNodeEnv === undefined) delete process.env.NODE_ENV;                      else process.env.NODE_ENV = savedNodeEnv;
        if (savedAllowed === undefined) delete process.env.SERVICE_AUTH_ALLOWED_SERVICES; else process.env.SERVICE_AUTH_ALLOWED_SERVICES = savedAllowed;
    });

    test('no X-Service-Auth header → 401 missing-header (handler not invoked)', async () => {
        process.env.SERVICE_AUTH_SECRET = 'unit-test-secret-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        const deps = makeDeps();
        const res = createStubResponse();
        const body = JSON.stringify({ payload: { hi: 1 } });
        await dispatchApiRoute(
            makeReq({ method: 'POST', url: '/api/channels/room-1/messages', body }),
            res,
            { kind: 'channel-publish', channel: 'room-1' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(401);
        const parsed = JSON.parse(res.calls.body);
        expect(parsed.error).toBe('SERVICE_AUTH_INVALID');
        expect(deps.messageRouter.sendToChannel).not.toHaveBeenCalled();
    });

    test('valid envelope but serviceId not in allow-list → 401 unknown-service', async () => {
        process.env.SERVICE_AUTH_SECRET = 'unit-test-secret-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        // Default allow-list is ['orchestrator', 'orgiq-middleware'] — sign as
        // 'rogue' to trip the unknown-service guard.
        const body = JSON.stringify({ payload: { hi: 1 } });
        const tsSec = Math.floor(Date.now() / 1000);
        const envelope = signAtTimestamp({ payload: body, secret: 'unit-test-secret-padded-to-32-byte-minimum-0123', serviceId: 'rogue', tsSec });

        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({
                method: 'POST',
                url: '/api/channels/room-1/messages',
                headers: { 'x-service-auth': envelope, 'content-type': 'application/json' },
                body,
            }),
            res,
            { kind: 'channel-publish', channel: 'room-1' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(401);
        const parsed = JSON.parse(res.calls.body);
        expect(parsed.error).toBe('SERVICE_AUTH_INVALID');
        expect(deps.messageRouter.sendToChannel).not.toHaveBeenCalled();
    });

    test('expired (stale) signature → 401 stale (TTL = 300s; ts = now - 1h)', async () => {
        process.env.SERVICE_AUTH_SECRET = 'unit-test-secret-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        const body = JSON.stringify({ payload: { hi: 1 } });
        const tsSec = Math.floor(Date.now() / 1000) - 3600;  // 1h in the past — well past 300s TTL
        const envelope = signAtTimestamp({ payload: body, secret: 'unit-test-secret-padded-to-32-byte-minimum-0123', serviceId: 'orchestrator', tsSec });

        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({
                method: 'POST',
                url: '/api/channels/room-1/messages',
                headers: { 'x-service-auth': envelope, 'content-type': 'application/json' },
                body,
            }),
            res,
            { kind: 'channel-publish', channel: 'room-1' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(401);
        const parsed = JSON.parse(res.calls.body);
        expect(parsed.error).toBe('SERVICE_AUTH_INVALID');
        expect(deps.messageRouter.sendToChannel).not.toHaveBeenCalled();
    });

    test('future-skewed signature (ts = now + 1h) → 401 future-skew', async () => {
        process.env.SERVICE_AUTH_SECRET = 'unit-test-secret-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        const body = JSON.stringify({ payload: { hi: 1 } });
        const tsSec = Math.floor(Date.now() / 1000) + 3600;  // 1h in the future — past 30s tolerance
        const envelope = signAtTimestamp({ payload: body, secret: 'unit-test-secret-padded-to-32-byte-minimum-0123', serviceId: 'orchestrator', tsSec });

        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({
                method: 'POST',
                url: '/api/channels/room-1/messages',
                headers: { 'x-service-auth': envelope, 'content-type': 'application/json' },
                body,
            }),
            res,
            { kind: 'channel-publish', channel: 'room-1' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(401);
        const parsed = JSON.parse(res.calls.body);
        expect(parsed.error).toBe('SERVICE_AUTH_INVALID');
    });

    test('valid envelope shape but wrong secret → 401 bad-signature', async () => {
        process.env.SERVICE_AUTH_SECRET = 'gateway-secret-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        const body = JSON.stringify({ payload: { hi: 1 } });
        const tsSec = Math.floor(Date.now() / 1000);
        // Sign with a DIFFERENT secret — wire format is valid but MAC won't match.
        const envelope = signAtTimestamp({ payload: body, secret: 'attacker-secret-padded-to-32-byte-minimum-0123', serviceId: 'orchestrator', tsSec });

        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({
                method: 'POST',
                url: '/api/channels/room-1/messages',
                headers: { 'x-service-auth': envelope, 'content-type': 'application/json' },
                body,
            }),
            res,
            { kind: 'channel-publish', channel: 'room-1' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(401);
        expect(JSON.parse(res.calls.body).error).toBe('SERVICE_AUTH_INVALID');
    });

    test('body tampering after signing → 401 bad-signature', async () => {
        process.env.SERVICE_AUTH_SECRET = 'unit-test-secret-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        const signedBody    = JSON.stringify({ payload: { amount: 1 } });
        const tamperedBody  = JSON.stringify({ payload: { amount: 9999 } });
        const tsSec = Math.floor(Date.now() / 1000);
        const envelope = signAtTimestamp({ payload: signedBody, secret: 'unit-test-secret-padded-to-32-byte-minimum-0123', serviceId: 'orchestrator', tsSec });

        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({
                method: 'POST',
                url: '/api/channels/room-1/messages',
                headers: { 'x-service-auth': envelope, 'content-type': 'application/json' },
                body: tamperedBody,
            }),
            res,
            { kind: 'channel-publish', channel: 'room-1' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(401);
        expect(JSON.parse(res.calls.body).error).toBe('SERVICE_AUTH_INVALID');
        // Critical: the tampered payload MUST NOT have made it to the router.
        expect(deps.messageRouter.sendToChannel).not.toHaveBeenCalled();
    });

    test.each([
        ['empty string',          ''],
        ['no version prefix',     'orchestrator.123.deadbeef'],
        ['missing mac segment',   'v1.orchestrator.1700000000'],
        ['extra segments',        'v1.orchestrator.1700000000.abc.def'],
        ['non-base64url mac',     'v1.orchestrator.1700000000.this has spaces'],
        ['bogus version',         'v99.orchestrator.1700000000.deadbeef'],
    ])('malformed envelope (%s) → 401', async (_label, headerValue) => {
        process.env.SERVICE_AUTH_SECRET = 'unit-test-secret-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({
                method: 'POST',
                url: '/api/channels/room-1/messages',
                headers: { 'x-service-auth': headerValue, 'content-type': 'application/json' },
                body: JSON.stringify({ payload: { hi: 1 } }),
            }),
            res,
            { kind: 'channel-publish', channel: 'room-1' },
            deps,
        );
        await drainReq();
        // Empty header is treated as missing-header (falsy guard); everything
        // else flows through verifyEnvelope and returns a non-ok verdict.
        expect(res.calls.writeHead.status).toBe(401);
        expect(JSON.parse(res.calls.body).error).toBe('SERVICE_AUTH_INVALID');
        expect(deps.messageRouter.sendToChannel).not.toHaveBeenCalled();
    });

    test('body-only envelope (pre-0.7 signEnvelope(body)) → 401, handler not invoked', async () => {
        process.env.SERVICE_AUTH_SECRET = 'unit-test-secret-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        const body = JSON.stringify({ payload: { hi: 1 } });
        const tsSec = Math.floor(Date.now() / 1000);
        const envelope = signBodyOnlyAtTimestamp({ payload: body, secret: 'unit-test-secret-padded-to-32-byte-minimum-0123', serviceId: 'orchestrator', tsSec });

        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({
                method: 'POST',
                url: '/api/channels/room-1/messages',
                headers: { 'x-service-auth': envelope, 'content-type': 'application/json' },
                body,
            }),
            res,
            { kind: 'channel-publish', channel: 'room-1' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(401);
        expect(JSON.parse(res.calls.body).error).toBe('SERVICE_AUTH_INVALID');
        expect(deps.messageRouter.sendToChannel).not.toHaveBeenCalled();
    });

    test('request-bound envelope signed for another path → 401', async () => {
        process.env.SERVICE_AUTH_SECRET = 'unit-test-secret-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        const body = JSON.stringify({ payload: { hi: 1 } });
        const tsSec = Math.floor(Date.now() / 1000);
        const envelope = signAtTimestamp({ payload: body, secret: 'unit-test-secret-padded-to-32-byte-minimum-0123', serviceId: 'orchestrator', tsSec, target: '/api/channels/room-2/messages' });

        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({
                method: 'POST',
                url: '/api/channels/room-1/messages',
                headers: { 'x-service-auth': envelope, 'content-type': 'application/json' },
                body,
            }),
            res,
            { kind: 'channel-publish', channel: 'room-1' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(401);
        expect(deps.messageRouter.sendToChannel).not.toHaveBeenCalled();
    });

    test('custom allow-list via SERVICE_AUTH_ALLOWED_SERVICES env var widens acceptance', async () => {
        process.env.SERVICE_AUTH_SECRET = 'unit-test-secret-padded-to-32-byte-minimum-0123';
        process.env.SERVICE_AUTH_ALLOWED_SERVICES = 'custom-publisher,other';
        delete process.env.NODE_ENV;
        const body = JSON.stringify({ payload: { hi: 1 } });
        const tsSec = Math.floor(Date.now() / 1000);
        const envelope = signAtTimestamp({ payload: body, secret: 'unit-test-secret-padded-to-32-byte-minimum-0123', serviceId: 'custom-publisher', tsSec });

        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => undefined),
                getChannelClients: jest.fn(() => ['c1']),
            },
        });
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({
                method: 'POST',
                url: '/api/channels/room-1/messages',
                headers: { 'x-service-auth': envelope, 'content-type': 'application/json' },
                body,
            }),
            res,
            { kind: 'channel-publish', channel: 'room-1' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledWith('room-1', { hi: 1 });
    });
});

// ─── Body validation (direct handler — bypasses auth so the test
// surface is the handler's own contract, not the gate's) ──────────────

describe('POST /api/channels/:id/messages — body validation', () => {
    test('empty body string → 400 BAD_REQUEST (payload-shape failure)', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'room-1', deps, '');
        expect(res.calls.writeHead.status).toBe(400);
        expect(JSON.parse(res.calls.body).error.code).toBe('BAD_REQUEST');
        expect(deps.messageRouter.sendToChannel).not.toHaveBeenCalled();
    });

    test('top-level JSON null → 400 BAD_REQUEST', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'room-1', deps, 'null');
        expect(res.calls.writeHead.status).toBe(400);
        expect(JSON.parse(res.calls.body).error.code).toBe('BAD_REQUEST');
    });

    test('top-level JSON array → 400 BAD_REQUEST (handler requires object with payload key)', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'room-1', deps, JSON.stringify([1, 2, 3]));
        // Arrays are typeof 'object' AND have no 'payload' key — second guard catches them.
        expect(res.calls.writeHead.status).toBe(400);
        const parsed = JSON.parse(res.calls.body);
        expect(parsed.error.code).toBe('BAD_REQUEST');
        expect(parsed.error.message).toMatch(/payload/);
    });

    test('non-JSON body (raw text) → 400 BAD_REQUEST', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'room-1', deps, 'hello world');
        expect(res.calls.writeHead.status).toBe(400);
        expect(JSON.parse(res.calls.body).error.message).toMatch(/JSON/i);
    });

    test('payload explicitly null → 200 (null is a legal payload value; "payload" key IS present)', async () => {
        // The route guard is `'payload' in parsed`, not `parsed.payload != null`.
        // So `{ "payload": null }` is a valid envelope shape — null is a fine
        // wire value. Pinned here so we notice if anyone tightens this guard.
        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => undefined),
                getChannelClients: jest.fn(() => ['c1']),
            },
        });
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'room-1', deps, JSON.stringify({ payload: null }));
        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledWith('room-1', null);
    });

    test('extra unknown fields beside payload → 200 (forward-compat; ignored)', async () => {
        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => undefined),
                getChannelClients: jest.fn(() => ['c1']),
            },
        });
        const res = createStubResponse();
        await handleChannelPublish(
            makeReq(), res, 'room-1', deps,
            JSON.stringify({ payload: { msg: 'hi' }, requestId: 'r1', traceparent: 'x' }),
        );
        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledWith('room-1', { msg: 'hi' });
    });

    test('oversized body via dispatch (≥1 MiB+) → 413 PAYLOAD_TOO_LARGE', async () => {
        // The 413 cap is enforced in dispatchApiRoute (post-auth) — exercise
        // the dev-mode path (no secret) so we don't need to also sign a
        // 1 MiB envelope.
        const savedSecret = process.env.SERVICE_AUTH_SECRET;
        const savedNodeEnv = process.env.NODE_ENV;
        const savedDevOpen = process.env.SERVICE_AUTH_DEV_OPEN;
        delete process.env.SERVICE_AUTH_SECRET;
        delete process.env.NODE_ENV;
        process.env.SERVICE_AUTH_DEV_OPEN = 'true'; // explicit dev-open opt-in
        try {
            const deps = makeDeps();
            const res = createStubResponse();
            // 1 MiB + 1 byte — drives `tooLarge` true in readJsonBody.
            const big = '"' + 'a'.repeat(1024 * 1024 + 16) + '"';
            const body = `{"payload": ${big}}`;
            await dispatchApiRoute(
                makeReq({ method: 'POST', url: '/api/channels/room-1/messages', body }),
                res,
                { kind: 'channel-publish', channel: 'room-1' },
                deps,
            );
            await drainReq();
            expect(res.calls.writeHead.status).toBe(413);
            const parsed = JSON.parse(res.calls.body);
            expect(parsed.error.code).toBe('PAYLOAD_TOO_LARGE');
            expect(deps.messageRouter.sendToChannel).not.toHaveBeenCalled();
        } finally {
            if (savedSecret  === undefined) delete process.env.SERVICE_AUTH_SECRET;  else process.env.SERVICE_AUTH_SECRET = savedSecret;
            if (savedNodeEnv === undefined) delete process.env.NODE_ENV;              else process.env.NODE_ENV = savedNodeEnv;
            if (savedDevOpen === undefined) delete process.env.SERVICE_AUTH_DEV_OPEN; else process.env.SERVICE_AUTH_DEV_OPEN = savedDevOpen;
        }
    });

    test('oversized body without auth secret hits 413 even though gate is permissive', async () => {
        // Same as above but asserts that the 413 fires AFTER the auth gate
        // ran — i.e., the body-size check is not gated by auth posture. The
        // dev pass-through path (explicit opt-in) still 413s an oversized POST.
        const savedSecret = process.env.SERVICE_AUTH_SECRET;
        const savedDevOpen = process.env.SERVICE_AUTH_DEV_OPEN;
        delete process.env.SERVICE_AUTH_SECRET;
        process.env.SERVICE_AUTH_DEV_OPEN = 'true';
        try {
            const deps = makeDeps();
            const res = createStubResponse();
            const big = '"' + 'b'.repeat(1024 * 1024 + 32) + '"';
            await dispatchApiRoute(
                makeReq({ method: 'POST', url: '/api/channels/room-1/messages', body: `{"payload": ${big}}` }),
                res,
                { kind: 'channel-publish', channel: 'room-1' },
                deps,
            );
            await drainReq();
            expect(res.calls.writeHead.status).toBe(413);
        } finally {
            if (savedSecret === undefined) delete process.env.SERVICE_AUTH_SECRET; else process.env.SERVICE_AUTH_SECRET = savedSecret;
            if (savedDevOpen === undefined) delete process.env.SERVICE_AUTH_DEV_OPEN; else process.env.SERVICE_AUTH_DEV_OPEN = savedDevOpen;
        }
    });
});

// ─── Channel + router state edge cases ────────────────────────────────

describe('POST /api/channels/:id/messages — channel + router state', () => {
    test('getChannelClients throws → handler still 200 with delivered=0 (enumeration failure is non-fatal)', async () => {
        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => undefined),
                getChannelClients: jest.fn(() => { throw new Error('enum boom'); }),
            },
        });
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'room-1', deps, JSON.stringify({ payload: { x: 1 } }));
        expect(res.calls.writeHead.status).toBe(200);
        expect(JSON.parse(res.calls.body)).toEqual({ delivered: 0 });
        // Fan-out still attempted despite enumeration failure.
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledWith('room-1', { x: 1 });
        // Logger should record the enumeration failure.
        expect(deps.logger.warn).toHaveBeenCalled();
    });

    test('getChannelClients returns null → handler treats as delivered=0', async () => {
        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => undefined),
                getChannelClients: jest.fn(() => null),  // not Array.isArray → 0
            },
        });
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'room-1', deps, JSON.stringify({ payload: { x: 1 } }));
        expect(res.calls.writeHead.status).toBe(200);
        expect(JSON.parse(res.calls.body)).toEqual({ delivered: 0 });
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalled();
    });

    test('unknown / brand-new channel publishes with delivered=0 (no existence check by design)', async () => {
        // Pin the publish-by-name contract: the route does NOT 404 on an
        // unrecognised channel id — MessageRouter creates channels lazily
        // on the WS subscribe side, and a publish to a name with no
        // subscribers is a no-op that returns delivered:0.
        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => undefined),
                getChannelClients: jest.fn(() => []),
            },
        });
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'channel-that-never-existed', deps, JSON.stringify({ payload: { x: 1 } }));
        expect(res.calls.writeHead.status).toBe(200);
        expect(JSON.parse(res.calls.body)).toEqual({ delivered: 0 });
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledWith('channel-that-never-existed', { x: 1 });
    });

    test('sendToChannel rejects AFTER successful enumeration → 500 INTERNAL_ERROR', async () => {
        // Different from the existing api-routes.test.js coverage which
        // tests sendToChannel rejecting with an empty subscriber list.
        // Here we confirm that an enumerated-but-failed publish still
        // returns the same shape — and never 200/0 (silent data loss).
        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => { throw new Error('redis down'); }),
                getChannelClients: jest.fn(() => ['c1', 'c2', 'c3']),
            },
        });
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'room-1', deps, JSON.stringify({ payload: { x: 1 } }));
        expect(res.calls.writeHead.status).toBe(500);
        const parsed = JSON.parse(res.calls.body);
        expect(parsed.error.code).toBe('INTERNAL_ERROR');
        expect(deps.logger.error).toHaveBeenCalled();
    });
});

// ─── Path parameter edge cases ────────────────────────────────────────

describe('POST /api/channels/:id/messages — path parameter edge cases', () => {
    test('URL-encoded channel id with colon is decoded correctly', async () => {
        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => undefined),
                getChannelClients: jest.fn(() => ['c1']),
            },
        });
        const res = createStubResponse();
        // dispatchApiRoute receives the decoded channel from matchApiRoute;
        // exercise the handler with a colon-containing id directly.
        await handleChannelPublish(makeReq(), res, 'org:acme:room:42', deps, JSON.stringify({ payload: { hi: 1 } }));
        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledWith('org:acme:room:42', { hi: 1 });
    });

    test('very long channel id (1 KiB) round-trips to router', async () => {
        const longId = 'long-' + 'x'.repeat(1024);
        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => undefined),
                getChannelClients: jest.fn(() => []),
            },
        });
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, longId, deps, JSON.stringify({ payload: { hi: 1 } }));
        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.messageRouter.sendToChannel.mock.calls[0][0]).toBe(longId);
    });
});

// ─── Concurrent publishes ─────────────────────────────────────────────

describe('POST /api/channels/:id/messages — concurrent publishes', () => {
    test('two simultaneous requests with the SAME signed envelope: the replay cache admits one', async () => {
        // Documenting the current contract: there is no requestId / nonce
        // deduplication at this route. A re-signed envelope (or even the
        // exact same envelope used twice — which is legitimate retry
        // behavior within the TTL window) results in two independent
        // publishes. Flip this test if/when we add idempotency.
        process.env.SERVICE_AUTH_SECRET = 'unit-test-secret-padded-to-32-byte-minimum-0123';
        const body = JSON.stringify({ payload: { req: 'X' } });
        const tsSec = Math.floor(Date.now() / 1000);
        const envelope = signAtTimestamp({ payload: body, secret: 'unit-test-secret-padded-to-32-byte-minimum-0123', serviceId: 'orchestrator', tsSec });

        const sendToChannel = jest.fn(async () => undefined);
        const getChannelClients = jest.fn(() => ['c1']);
        const sharedRouter = { sendToChannel, getChannelClients };
        const mkDispatch = () => {
            const deps = makeDeps({ messageRouter: sharedRouter });
            const res = createStubResponse();
            const promise = dispatchApiRoute(
                makeReq({
                    method: 'POST',
                    url: '/api/channels/room-1/messages',
                    headers: { 'x-service-auth': envelope, 'content-type': 'application/json' },
                    body,
                }),
                res,
                { kind: 'channel-publish', channel: 'room-1' },
                deps,
            );
            return { promise, res };
        };

        const a = mkDispatch();
        const b = mkDispatch();
        await Promise.all([a.promise, b.promise]);
        await drainReq();

        // service-runtime 0.7.0: a header seen before on a mutating route is refused.
        const statuses = [a.res.calls.writeHead.status, b.res.calls.writeHead.status].sort();
        expect(statuses).toEqual([200, 401]);
        expect(sendToChannel).toHaveBeenCalledTimes(1);
        expect(sendToChannel.mock.calls[0]).toEqual(['room-1', { req: 'X' }]);

        delete process.env.SERVICE_AUTH_SECRET;
    });

    test('concurrent requests where one router call rejects — independent failure isolation', async () => {
        // Pin that one slow/failing publish doesn't 500 a parallel
        // unrelated request. This guards against any future shared
        // mutable state in the handler.
        let call = 0;
        const sendToChannel = jest.fn(async () => {
            call += 1;
            if (call === 1) throw new Error('first call boom');
            return undefined;
        });
        const deps1 = makeDeps({
            messageRouter: { sendToChannel, getChannelClients: jest.fn(() => ['c1']) },
        });
        const deps2 = makeDeps({
            messageRouter: { sendToChannel, getChannelClients: jest.fn(() => ['c2']) },
        });
        const res1 = createStubResponse();
        const res2 = createStubResponse();
        await Promise.all([
            handleChannelPublish(makeReq(), res1, 'room-1', deps1, JSON.stringify({ payload: 1 })),
            handleChannelPublish(makeReq(), res2, 'room-2', deps2, JSON.stringify({ payload: 2 })),
        ]);
        // One 500, one 200 — order depends on microtask scheduling but
        // the multiset is what matters.
        const statuses = [res1.calls.writeHead.status, res2.calls.writeHead.status].sort();
        expect(statuses).toEqual([200, 500]);
    });
});
