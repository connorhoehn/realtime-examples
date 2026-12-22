// test/server/api-routes-p3-hardening.test.js
//
// Comprehensive test coverage for Wave 8 Phase 3 HTTP API hardening paths
// shipped in commit ba32155. Covers the 5 new orthogonal concerns added on
// top of the original 4 route handlers:
//
//   1. Content-Type validation on POST channel-publish (400 UNSUPPORTED_CONTENT_TYPE)
//   2. Rate-limiter 429 gate on all 4 routes
//   3. Idempotency-Key cache hit → cached response replay, miss → cache fill
//   4. AuditLog.append called with correct fields (fire-and-forget, errors swallowed)
//   5. instrumentResponse — metric wiring (classifyApiOutcome verification)
//
// All handlers are exercised hermetically via direct function calls with
// injected deps — same DI pattern as api-routes.test.js.

'use strict';

const { EventEmitter } = require('events');

const {
    handleChannelPublish,
    handlePresenceQuery,
    handleChatHistory,
    handleActivityHistory,
} = require('../../src/realtime-fanout/api-routes');

// ─── Test helpers (kept in-sync with api-routes.test.js) ──────────────

function createStubResponse() {
    const calls = { writeHead: null, body: null };
    const res = {
        calls,
        headersSent: false,
        writeHead(status, headers) {
            calls.writeHead = { status, headers };
            res.headersSent = true;
        },
        end(body) {
            calls.body = body;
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
    // Two macrotask flushes — first for the 'end' listener, second for any
    // awaited service call inside the handler to settle.
    return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

function makeDeps(overrides = {}) {
    return {
        messageRouter: {
            sendToChannel: jest.fn(async () => undefined),
            getChannelClients: jest.fn(() => []),
        },
        presenceService: {
            getChannelPresence: jest.fn(() => []),
        },
        chatService: {
            getChannelHistory: jest.fn(async () => []),
        },
        activityService: {
            historyStore: {
                list: jest.fn(async () => []),
            },
        },
        logger: silentLogger(),
        ...overrides,
    };
}

// Parse the JSON body written to the stub response.
function parseBody(res) {
    return JSON.parse(res.calls.body);
}

// ─────────────────────────────────────────────────────────────────────
// 1. Content-Type validation on POST channel-publish
// ─────────────────────────────────────────────────────────────────────

describe('Content-Type validation — POST channel-publish', () => {
    test('missing Content-Type → 400 UNSUPPORTED_CONTENT_TYPE', async () => {
        const req = makeReq({ method: 'POST', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps();
        // preReadBody=undefined triggers the Content-Type gate
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(400);
        expect(parseBody(res).error.code).toBe('UNSUPPORTED_CONTENT_TYPE');
        expect(deps.messageRouter.sendToChannel).not.toHaveBeenCalled();
    });

    test('Content-Type: text/plain → 400 UNSUPPORTED_CONTENT_TYPE', async () => {
        const req = makeReq({ method: 'POST', headers: { 'content-type': 'text/plain' } });
        const res = createStubResponse();
        const deps = makeDeps();
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(400);
        expect(parseBody(res).error.code).toBe('UNSUPPORTED_CONTENT_TYPE');
    });

    test('Content-Type: application/xml → 400 UNSUPPORTED_CONTENT_TYPE', async () => {
        const req = makeReq({ method: 'POST', headers: { 'content-type': 'application/xml' } });
        const res = createStubResponse();
        const deps = makeDeps();
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(400);
        expect(parseBody(res).error.code).toBe('UNSUPPORTED_CONTENT_TYPE');
    });

    test('Content-Type: application/json → proceeds past CT gate (200 on valid body)', async () => {
        const body = JSON.stringify({ payload: { msg: 'hello' } });
        const req = makeReq({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
        });
        const res = createStubResponse();
        const deps = makeDeps();
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        // Not blocked by CT gate — goes all the way to 200
        expect(res.calls.writeHead.status).toBe(200);
        expect(parseBody(res)).toMatchObject({ delivered: 0 });
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledWith('room-1', { msg: 'hello' });
    });

    test('Content-Type: application/json; charset=utf-8 → accepted (not 400)', async () => {
        const body = JSON.stringify({ payload: { msg: 'hello' } });
        const req = makeReq({
            method: 'POST',
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body,
        });
        const res = createStubResponse();
        const deps = makeDeps();
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(200);
        expect(parseBody(res).error).toBeUndefined();
    });

    test('when preReadBody is provided (string), CT gate is skipped entirely', async () => {
        // Simulates the dispatchApiRoute path where body was already drained
        const req = makeReq({ method: 'POST', headers: {} }); // no content-type
        const res = createStubResponse();
        const deps = makeDeps();
        // Passing preReadBody as a string bypasses the CT check
        const preReadBody = JSON.stringify({ payload: { skipped: true } });
        const p = handleChannelPublish(req, res, 'room-1', deps, preReadBody);
        await p;
        await drainReq();

        // Gate was skipped — handler proceeds normally
        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalled();
    });

    test('GET presence-query — no Content-Type check (GET routes are unaffected)', async () => {
        // GET routes never run the CT check regardless of headers
        const req = makeReq({ method: 'GET', url: '/api/presence/room-1', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps();
        const p = handlePresenceQuery(req, res, 'room-1', deps);
        await p;

        expect(res.calls.writeHead.status).toBe(200);
        expect(parseBody(res)).toMatchObject({ users: [] });
    });
});

// ─────────────────────────────────────────────────────────────────────
// 2. Rate-limiter 429 gate — all 4 routes
// ─────────────────────────────────────────────────────────────────────

describe('Rate-limiter 429 gate', () => {
    function deniedRateLimiter() {
        return {
            checkLimit: jest.fn(() => ({ allowed: false, code: 'RATE_LIMITED', resetIn: 30 })),
        };
    }

    function allowedRateLimiter() {
        return {
            checkLimit: jest.fn(() => ({ allowed: true, remaining: 99 })),
        };
    }

    test('channel-publish: denied → 429 RATE_LIMITED, sendToChannel NOT called', async () => {
        const req = makeReq({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
        });
        const res = createStubResponse();
        const deps = makeDeps({ rateLimiter: deniedRateLimiter() });
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(429);
        expect(parseBody(res).error.code).toBe('RATE_LIMITED');
        expect(deps.messageRouter.sendToChannel).not.toHaveBeenCalled();
    });

    test('presence-query: denied → 429 RATE_LIMITED, presenceService NOT called', async () => {
        const req = makeReq({ method: 'GET', url: '/api/presence/room-1', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ rateLimiter: deniedRateLimiter() });
        const p = handlePresenceQuery(req, res, 'room-1', deps);
        await p;

        expect(res.calls.writeHead.status).toBe(429);
        expect(parseBody(res).error.code).toBe('RATE_LIMITED');
        expect(deps.presenceService.getChannelPresence).not.toHaveBeenCalled();
    });

    test('chat-history: denied → 429 RATE_LIMITED, chatService NOT called', async () => {
        const req = makeReq({ method: 'GET', url: '/api/chat/room-1/history', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ rateLimiter: deniedRateLimiter() });
        const p = handleChatHistory(req, res, 'room-1', deps);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(429);
        expect(parseBody(res).error.code).toBe('RATE_LIMITED');
        expect(deps.chatService.getChannelHistory).not.toHaveBeenCalled();
    });

    test('activity-history: denied → 429 RATE_LIMITED, historyStore NOT called', async () => {
        const req = makeReq({ method: 'GET', url: '/api/activity/room-1/history', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ rateLimiter: deniedRateLimiter() });
        const p = handleActivityHistory(req, res, 'room-1', deps);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(429);
        expect(parseBody(res).error.code).toBe('RATE_LIMITED');
        expect(deps.activityService.historyStore.list).not.toHaveBeenCalled();
    });

    test('429 response body contains resetIn in the message', async () => {
        const req = makeReq({
            method: 'GET',
            url: '/api/presence/room-1',
            headers: {},
        });
        const res = createStubResponse();
        const deps = makeDeps({
            rateLimiter: { checkLimit: jest.fn(() => ({ allowed: false, resetIn: 42 })) },
        });
        const p = handlePresenceQuery(req, res, 'room-1', deps);
        await p;

        expect(res.calls.writeHead.status).toBe(429);
        const body = parseBody(res);
        expect(body.error.message).toContain('42');
    });

    test('when rateLimiter is absent (undefined), request proceeds normally', async () => {
        const req = makeReq({ method: 'GET', url: '/api/presence/room-1', headers: {} });
        const res = createStubResponse();
        // No rateLimiter in deps — feature is disabled
        const deps = makeDeps();
        delete deps.rateLimiter;
        const p = handlePresenceQuery(req, res, 'room-1', deps);
        await p;

        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.presenceService.getChannelPresence).toHaveBeenCalledWith('room-1');
    });

    test('when rateLimiter is null, request proceeds normally', async () => {
        const req = makeReq({ method: 'GET', url: '/api/chat/room-1/history', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ rateLimiter: null });
        const p = handleChatHistory(req, res, 'room-1', deps);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.chatService.getChannelHistory).toHaveBeenCalled();
    });

    test('when rateLimiter.checkLimit returns allowed:true, request proceeds', async () => {
        const req = makeReq({ method: 'GET', url: '/api/activity/room-1/history', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ rateLimiter: allowedRateLimiter() });
        const p = handleActivityHistory(req, res, 'room-1', deps);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.activityService.historyStore.list).toHaveBeenCalled();
    });

    // F18(b): the real RateLimiter's checkLimit() returns a Promise when
    // it's Redis-backed (WSG_CLUSTER_SIZE >= 2 + Redis up — see
    // rate-limiter.ts). enforceRateLimit() used to read `.allowed` straight
    // off that return value without awaiting it: `.allowed` on a pending
    // Promise is `undefined` (falsy), so every request would fall through
    // to the 429 branch — a real rateLimiter wired in under a multi-node
    // deploy would have rate-limited 100% of HTTP API traffic.
    function promiseRateLimiter(result) {
        return { checkLimit: jest.fn(() => Promise.resolve(result)) };
    }

    test('checkLimit resolving a Promise({allowed:true}) still lets the request through', async () => {
        const req = makeReq({ method: 'GET', url: '/api/presence/room-1', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ rateLimiter: promiseRateLimiter({ allowed: true, remaining: 10 }) });
        const p = handlePresenceQuery(req, res, 'room-1', deps);
        await p;

        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.presenceService.getChannelPresence).toHaveBeenCalledWith('room-1');
    });

    test('checkLimit resolving a Promise({allowed:false}) still 429s (Redis-backed cluster path)', async () => {
        const req = makeReq({ method: 'GET', url: '/api/activity/room-1/history', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ rateLimiter: promiseRateLimiter({ allowed: false, resetIn: 7 }) });
        const p = handleActivityHistory(req, res, 'room-1', deps);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(429);
        expect(parseBody(res).error.code).toBe('RATE_LIMITED');
        expect(deps.activityService.historyStore.list).not.toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────
// 3. Idempotency-Key cache
// ─────────────────────────────────────────────────────────────────────

describe('Idempotency-Key cache — channel-publish', () => {
    function makeIdempotencyCache(overrides = {}) {
        return {
            get: jest.fn(() => null),
            set: jest.fn(),
            ...overrides,
        };
    }

    test('cache HIT → replays cached response, sendToChannel NOT called', async () => {
        const cached = { status: 200, body: '{"delivered":5}' };
        const idempotency = makeIdempotencyCache({ get: jest.fn(() => cached) });
        const req = makeReq({
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'idempotency-key': 'key-123',
            },
        });
        const res = createStubResponse();
        const deps = makeDeps({ idempotency });
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(200);
        expect(res.calls.body).toBe('{"delivered":5}');
        expect(deps.messageRouter.sendToChannel).not.toHaveBeenCalled();
    });

    test('cache HIT → idempotency.get was called with correct full key', async () => {
        const cached = { status: 200, body: '{"delivered":3}' };
        const idempotency = makeIdempotencyCache({ get: jest.fn(() => cached) });
        const req = makeReq({
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'idempotency-key': 'key-123',
            },
        });
        // No serviceContext → falls back to 'anonymous'
        const res = createStubResponse();
        const deps = makeDeps({ idempotency });
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(idempotency.get).toHaveBeenCalledWith('anonymous::room-1::key-123');
    });

    test('cache MISS → does real work, sendToChannel IS called', async () => {
        const idempotency = makeIdempotencyCache({ get: jest.fn(() => null) });
        const body = JSON.stringify({ payload: { data: 'hello' } });
        const req = makeReq({
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'idempotency-key': 'key-abc',
            },
            body,
        });
        const res = createStubResponse();
        const deps = makeDeps({ idempotency });
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledWith('room-1', { data: 'hello' });
    });

    test('cache MISS → idempotency.set called with correct key after success', async () => {
        const idempotency = makeIdempotencyCache();
        const body = JSON.stringify({ payload: { data: 'hello' } });
        const req = makeReq({
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'idempotency-key': 'key-abc',
            },
            body,
        });
        const res = createStubResponse();
        const deps = makeDeps({ idempotency });
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        // set must be called with (fullKey, status, body)
        expect(idempotency.set).toHaveBeenCalledTimes(1);
        const [fullKey, status] = idempotency.set.mock.calls[0];
        expect(fullKey).toBe('anonymous::room-1::key-abc');
        expect(status).toBe(200);
    });

    test('cache MISS with known serviceId → full key uses serviceId prefix', async () => {
        const idempotency = makeIdempotencyCache();
        const body = JSON.stringify({ payload: {} });
        const req = makeReq({
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'idempotency-key': 'req-xyz',
            },
            body,
        });
        // Inject a service context as auth middleware would
        req.serviceContext = { service: 'orchestrator' };
        const res = createStubResponse();
        const deps = makeDeps({ idempotency });
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(idempotency.set.mock.calls[0][0]).toBe('orchestrator::room-1::req-xyz');
    });

    test('no Idempotency-Key header → idempotency.get NOT called', async () => {
        const idempotency = makeIdempotencyCache();
        const body = JSON.stringify({ payload: {} });
        const req = makeReq({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
        });
        const res = createStubResponse();
        const deps = makeDeps({ idempotency });
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(idempotency.get).not.toHaveBeenCalled();
        expect(idempotency.set).not.toHaveBeenCalled();
    });

    test('when deps.idempotency is absent, no idempotency check, handler proceeds normally', async () => {
        const body = JSON.stringify({ payload: {} });
        const req = makeReq({
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'idempotency-key': 'key-123',
            },
            body,
        });
        const res = createStubResponse();
        const deps = makeDeps(); // no idempotency key in deps
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalled();
    });

    test('when deps.idempotency is null, handler proceeds without cache', async () => {
        const body = JSON.stringify({ payload: { x: 1 } });
        const req = makeReq({
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'idempotency-key': 'key-null',
            },
            body,
        });
        const res = createStubResponse();
        const deps = makeDeps({ idempotency: null });
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────
// 4. AuditLog.append — correct fields, fire-and-forget, swallows errors
// ─────────────────────────────────────────────────────────────────────

describe('AuditLog.append — correct fields per route', () => {
    function makeAuditLog() {
        return { append: jest.fn(async () => undefined) };
    }

    test('channel-publish success → auditLog.append called with api.channel.publish', async () => {
        const auditLog = makeAuditLog();
        const body = JSON.stringify({ payload: { data: 'x' } });
        const req = makeReq({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
        });
        const res = createStubResponse();
        const deps = makeDeps({ auditLog });
        const p = handleChannelPublish(req, res, 'room-audit', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(200);
        expect(auditLog.append).toHaveBeenCalledTimes(1);
        const entry = auditLog.append.mock.calls[0][0];
        expect(entry.action).toBe('api.channel.publish');
        expect(entry.resourceId).toBe('room-audit');
        expect(typeof entry.actorUserId).toBe('string');
    });

    test('presence-query success → auditLog.append called with api.presence.read', async () => {
        const auditLog = makeAuditLog();
        const req = makeReq({ method: 'GET', url: '/api/presence/room-audit', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ auditLog });
        const p = handlePresenceQuery(req, res, 'room-audit', deps);
        await p;

        expect(auditLog.append).toHaveBeenCalledTimes(1);
        const entry = auditLog.append.mock.calls[0][0];
        expect(entry.action).toBe('api.presence.read');
        expect(entry.resourceId).toBe('room-audit');
    });

    test('chat-history success → auditLog.append called with api.chat.read', async () => {
        const auditLog = makeAuditLog();
        const req = makeReq({ method: 'GET', url: '/api/chat/room-audit/history', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ auditLog });
        const p = handleChatHistory(req, res, 'room-audit', deps);
        await p;
        await drainReq();

        expect(auditLog.append).toHaveBeenCalledTimes(1);
        const entry = auditLog.append.mock.calls[0][0];
        expect(entry.action).toBe('api.chat.read');
        expect(entry.resourceId).toBe('room-audit');
    });

    test('activity-history success → auditLog.append called with api.activity.read', async () => {
        const auditLog = makeAuditLog();
        const req = makeReq({ method: 'GET', url: '/api/activity/room-audit/history', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ auditLog });
        const p = handleActivityHistory(req, res, 'room-audit', deps);
        await p;
        await drainReq();

        expect(auditLog.append).toHaveBeenCalledTimes(1);
        const entry = auditLog.append.mock.calls[0][0];
        expect(entry.action).toBe('api.activity.read');
        expect(entry.resourceId).toBe('room-audit');
    });

    test('auditLog.append throws synchronously → handler still returns 200 (error swallowed)', async () => {
        const auditLog = {
            append: jest.fn(() => { throw new Error('audit storage down'); }),
        };
        const req = makeReq({ method: 'GET', url: '/api/presence/room-1', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ auditLog });
        const p = handlePresenceQuery(req, res, 'room-1', deps);
        await p;

        // The 200 was already written before safeAudit fires
        expect(res.calls.writeHead.status).toBe(200);
        // safeAudit swallows the throw — logger.warn should have been called
        expect(deps.logger.warn).toHaveBeenCalled();
    });

    test('auditLog.append returns rejected promise → handler still returns 200 (error swallowed)', async () => {
        const auditLog = {
            append: jest.fn(async () => { throw new Error('async audit failure'); }),
        };
        const req = makeReq({ method: 'GET', url: '/api/presence/room-1', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ auditLog });
        const p = handlePresenceQuery(req, res, 'room-1', deps);
        await p;
        await drainReq(); // let the rejected promise settle

        // 200 was already written; async rejection is caught by safeAudit .catch()
        expect(res.calls.writeHead.status).toBe(200);
    });

    test('when deps.auditLog is absent → no error, handler proceeds normally', async () => {
        const req = makeReq({ method: 'GET', url: '/api/presence/room-1', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps(); // no auditLog
        const p = handlePresenceQuery(req, res, 'room-1', deps);
        await p;

        expect(res.calls.writeHead.status).toBe(200);
    });

    test('when deps.auditLog is null → no error, handler proceeds normally', async () => {
        const req = makeReq({ method: 'GET', url: '/api/activity/room-1/history', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({ auditLog: null });
        const p = handleActivityHistory(req, res, 'room-1', deps);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(200);
    });

    test('audit entry carries actorUserId from serviceContext when present', async () => {
        const auditLog = makeAuditLog();
        const req = makeReq({ method: 'GET', url: '/api/presence/room-1', headers: {} });
        req.serviceContext = { service: 'orchestrator' };
        const res = createStubResponse();
        const deps = makeDeps({ auditLog });
        const p = handlePresenceQuery(req, res, 'room-1', deps);
        await p;

        const entry = auditLog.append.mock.calls[0][0];
        expect(entry.actorUserId).toBe('orchestrator');
    });

    test('audit is NOT called when rate-limiter denies (429 path — no real work done)', async () => {
        const auditLog = makeAuditLog();
        const req = makeReq({ method: 'GET', url: '/api/presence/room-1', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps({
            auditLog,
            rateLimiter: { checkLimit: jest.fn(() => ({ allowed: false, resetIn: 10 })) },
        });
        const p = handlePresenceQuery(req, res, 'room-1', deps);
        await p;

        expect(res.calls.writeHead.status).toBe(429);
        expect(auditLog.append).not.toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────
// 5. instrumentResponse — metric wiring via classifyApiOutcome
// ─────────────────────────────────────────────────────────────────────
// We verify correct outcome classification rather than asserting on the
// internal Prometheus counter internals. The handler wraps writeHead via
// instrumentResponse and passes the captured status to recordApiRequest
// (internal to the module). We confirm that successful routes produce
// status 200 and error routes produce the expected 4xx/5xx so that
// classifyApiOutcome('success') logic is exercised indirectly.

describe('instrumentResponse — response status captured correctly', () => {
    test('successful presence-query produces 200 in response (2xx outcome)', async () => {
        const req = makeReq({ method: 'GET', url: '/api/presence/room-1', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps();
        deps.presenceService.getChannelPresence.mockReturnValue([
            { userId: 'user-1', status: 'online' },
        ]);
        await handlePresenceQuery(req, res, 'room-1', deps);

        expect(res.calls.writeHead.status).toBe(200);
    });

    test('presence-query on unknown channel returns 200 with empty users (not 404)', async () => {
        const req = makeReq({ method: 'GET', url: '/api/presence/unknown-ch', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps();
        deps.presenceService.getChannelPresence.mockReturnValue([]);
        await handlePresenceQuery(req, res, 'unknown-ch', deps);

        expect(res.calls.writeHead.status).toBe(200);
        expect(parseBody(res)).toMatchObject({ users: [] });
    });

    test('presence service throwing produces 500 (5xx outcome)', async () => {
        const req = makeReq({ method: 'GET', url: '/api/presence/room-1', headers: {} });
        const res = createStubResponse();
        const deps = makeDeps();
        deps.presenceService.getChannelPresence.mockImplementation(() => { throw new Error('db down'); });
        await handlePresenceQuery(req, res, 'room-1', deps);

        expect(res.calls.writeHead.status).toBe(500);
        expect(parseBody(res).error.code).toBe('INTERNAL_ERROR');
    });

    test('rate-limited channel-publish produces 429 (4xx outcome)', async () => {
        const req = makeReq({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
        });
        const res = createStubResponse();
        const deps = makeDeps({
            rateLimiter: { checkLimit: jest.fn(() => ({ allowed: false, resetIn: 5 })) },
        });
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(429);
    });

    test('successful channel-publish → writeHead(200) reached after real work', async () => {
        const body = JSON.stringify({ payload: { evt: 'ping' } });
        const req = makeReq({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
        });
        const res = createStubResponse();
        const deps = makeDeps();
        deps.messageRouter.getChannelClients.mockReturnValue(['client-a', 'client-b']);
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(200);
        expect(parseBody(res)).toMatchObject({ delivered: 2 });
    });

    test('sendToChannel rejection → 500, metric outcome is 5xx', async () => {
        const body = JSON.stringify({ payload: {} });
        const req = makeReq({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
        });
        const res = createStubResponse();
        const deps = makeDeps();
        deps.messageRouter.sendToChannel.mockRejectedValue(new Error('router crash'));
        const p = handleChannelPublish(req, res, 'room-1', deps, undefined);
        await p;
        await drainReq();

        expect(res.calls.writeHead.status).toBe(500);
        expect(parseBody(res).error.code).toBe('INTERNAL_ERROR');
    });
});
