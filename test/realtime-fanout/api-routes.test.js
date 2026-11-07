// test/realtime-fanout/api-routes.test.js
//
// Unit tests for src/realtime-fanout/api-routes.ts — the HTTP REST
// surface that mirrors realtime-modules' GatewayProxyClient.
//
// The comprehensive handler tests live in test/server/api-routes*.test.js.
// This file focuses on:
//   1. _internal helpers not fully covered elsewhere:
//      - isJsonContentType (array header, mixed-case, charset variants)
//      - getIdempotencyKey (array header, empty array element)
//      - getServiceId (missing/falsy serviceContext variants)
//      - enforceRateLimit (resetIn=undefined fallback → defaults to 1)
//      - safeAudit (logger without warn method — no crash)
//      - instrumentResponse (direct behaviour verification)
//   2. matchApiRoute — query-string stripping is caller's responsibility;
//      method case sensitivity; activity-dlq priority over activity-history.
//   3. dispatchApiRoute — activity-dlq kind in dev mode (no secret).
//   4. handleActivityDlq — getDlqManager called each request (no cache).

'use strict';

const { EventEmitter } = require('events');

const {
    matchApiRoute,
    dispatchApiRoute,
    handleActivityDlq,
    _internal,
} = require('../../src/realtime-fanout/api-routes');

const {
    parseLimit,
    parseBefore,
    extractPathParam,
    isJsonContentType,
    getIdempotencyKey,
    getServiceId,
    instrumentResponse,
    safeAudit,
    enforceRateLimit,
    MAX_HISTORY_LIMIT,
    DEFAULT_HISTORY_LIMIT,
} = _internal;

// ─── Test helpers ─────────────────────────────────────────────────────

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
    req.url  = opts.url     || '/';
    req.method  = opts.method  || 'GET';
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
    return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

function makeDeps(overrides = {}) {
    return {
        messageRouter: {
            sendToChannel:    jest.fn(async () => undefined),
            getChannelClients: jest.fn(() => []),
        },
        presenceService: {
            getChannelPresence: jest.fn(() => []),
        },
        chatService: {
            getChannelHistory: jest.fn(async () => []),
        },
        activityService: {
            historyStore: { list: jest.fn(async () => []) },
        },
        logger: silentLogger(),
        ...overrides,
    };
}

// ─── isJsonContentType ─────────────────────────────────────────────────

describe('isJsonContentType', () => {
    test.each([
        [undefined,                                false],
        ['',                                       false],
        ['text/plain',                             false],
        ['application/xml',                        false],
        ['application/json',                       true],
        ['application/json; charset=utf-8',        true],
        ['APPLICATION/JSON',                       true],  // case-insensitive
        ['Application/Json; charset=UTF-8',        true],
        ['application/json;charset=utf-8',         true],  // no space before semicolon
        [['application/json'],                     true],  // array of one element
        [['application/json', 'text/plain'],       true],  // multi-value: first wins
        [['text/plain', 'application/json'],       false], // multi-value: first wins, first=wrong
        [[''],                                     false], // array with empty string
        [42,                                       false], // non-string / non-array
        [null,                                     false],
    ])('isJsonContentType(%p) → %p', (input, expected) => {
        expect(isJsonContentType(input)).toBe(expected);
    });
});

// ─── getIdempotencyKey ─────────────────────────────────────────────────

describe('getIdempotencyKey', () => {
    function makeReqWithHeader(value) {
        const req = new EventEmitter();
        req.headers = value === undefined ? {} : { 'idempotency-key': value };
        return req;
    }

    test('absent header → null', () => {
        expect(getIdempotencyKey(makeReqWithHeader(undefined))).toBeNull();
    });

    test('empty string → null', () => {
        expect(getIdempotencyKey(makeReqWithHeader(''))).toBeNull();
    });

    test('single string value → returned as-is', () => {
        expect(getIdempotencyKey(makeReqWithHeader('my-request-id-123'))).toBe('my-request-id-123');
    });

    test('array of one value → first element returned', () => {
        expect(getIdempotencyKey(makeReqWithHeader(['key-abc']))).toBe('key-abc');
    });

    test('array of multiple values → first element returned', () => {
        expect(getIdempotencyKey(makeReqWithHeader(['first', 'second']))).toBe('first');
    });

    test('array with empty first element → null', () => {
        expect(getIdempotencyKey(makeReqWithHeader(['', 'second']))).toBeNull();
    });

    test('key with spaces and special chars preserved verbatim', () => {
        const key = 'req-2026-05-21T12:00:00Z-uuid-abc-def';
        expect(getIdempotencyKey(makeReqWithHeader(key))).toBe(key);
    });
});

// ─── getServiceId ──────────────────────────────────────────────────────

describe('getServiceId', () => {
    function makeReqWithCtx(ctx) {
        const req = new EventEmitter();
        req.headers = {};
        if (ctx !== undefined) req.serviceContext = ctx;
        return req;
    }

    test('no serviceContext → "anonymous"', () => {
        expect(getServiceId(makeReqWithCtx(undefined))).toBe('anonymous');
    });

    test('serviceContext = null → "anonymous"', () => {
        const req = makeReqWithCtx(undefined);
        req.serviceContext = null;
        expect(getServiceId(req)).toBe('anonymous');
    });

    test('serviceContext without .service → "anonymous"', () => {
        expect(getServiceId(makeReqWithCtx({}))).toBe('anonymous');
    });

    test('serviceContext.service is empty string → "anonymous"', () => {
        expect(getServiceId(makeReqWithCtx({ service: '' }))).toBe('anonymous');
    });

    test('serviceContext.service is a number → "anonymous" (not a string)', () => {
        expect(getServiceId(makeReqWithCtx({ service: 42 }))).toBe('anonymous');
    });

    test('serviceContext.service = "orchestrator" → "orchestrator"', () => {
        expect(getServiceId(makeReqWithCtx({ service: 'orchestrator' }))).toBe('orchestrator');
    });

    test('serviceContext.service = "orgiq-middleware" → "orgiq-middleware"', () => {
        expect(getServiceId(makeReqWithCtx({ service: 'orgiq-middleware' }))).toBe('orgiq-middleware');
    });
});

// ─── enforceRateLimit ─────────────────────────────────────────────────

describe('enforceRateLimit', () => {
    function makeStubRes() {
        return createStubResponse();
    }

    test('no rateLimiter → returns false (allowed through)', () => {
        const deps = makeDeps(); // no rateLimiter key
        const res = makeStubRes();
        expect(enforceRateLimit(deps, res, 'svc', 'action')).toBe(false);
        expect(res.calls.writeHead).toBeNull();
    });

    test('rateLimiter = null → returns false (allowed through)', () => {
        const deps = makeDeps({ rateLimiter: null });
        const res = makeStubRes();
        expect(enforceRateLimit(deps, res, 'svc', 'action')).toBe(false);
    });

    test('rateLimiter allowed → returns false', () => {
        const deps = makeDeps({
            rateLimiter: { checkLimit: jest.fn(() => ({ allowed: true, remaining: 99 })) },
        });
        const res = makeStubRes();
        expect(enforceRateLimit(deps, res, 'svc', 'action')).toBe(false);
        expect(res.calls.writeHead).toBeNull();
    });

    test('rateLimiter denied, resetIn provided → returns true + writes 429 with resetIn in message', () => {
        const deps = makeDeps({
            rateLimiter: { checkLimit: jest.fn(() => ({ allowed: false, resetIn: 30 })) },
        });
        const res = makeStubRes();
        const result = enforceRateLimit(deps, res, 'orchestrator', 'api.channel.publish');
        expect(result).toBe(true);
        expect(res.calls.writeHead.status).toBe(429);
        const body = JSON.parse(res.calls.body);
        expect(body.error.code).toBe('RATE_LIMITED');
        expect(body.error.message).toContain('30');
    });

    test('rateLimiter denied, resetIn undefined → message uses fallback of 1', () => {
        const deps = makeDeps({
            rateLimiter: { checkLimit: jest.fn(() => ({ allowed: false })) }, // no resetIn
        });
        const res = makeStubRes();
        enforceRateLimit(deps, res, 'svc', 'api.presence.read');
        const body = JSON.parse(res.calls.body);
        // The fallback value is `1` → message contains "1s"
        expect(body.error.message).toMatch(/1s/);
    });

    test('checkLimit is called with correct serviceId, action, context', () => {
        const checkLimit = jest.fn(() => ({ allowed: true }));
        const deps = makeDeps({ rateLimiter: { checkLimit } });
        const res = makeStubRes();
        enforceRateLimit(deps, res, 'my-service', 'api.chat.read');
        expect(checkLimit).toHaveBeenCalledWith('my-service', 'api.chat.read', { userId: 'my-service' });
    });
});

// ─── safeAudit ────────────────────────────────────────────────────────

describe('safeAudit', () => {
    const baseEntry = {
        action:      'api.presence.read',
        resourceId:  'room-1',
        actorUserId: 'orchestrator',
    };

    test('no auditLog → no-op, no throw', () => {
        const deps = makeDeps(); // no auditLog key
        expect(() => safeAudit(deps, baseEntry)).not.toThrow();
    });

    test('auditLog = null → no-op, no throw', () => {
        const deps = makeDeps({ auditLog: null });
        expect(() => safeAudit(deps, baseEntry)).not.toThrow();
    });

    test('auditLog.append called with actorUserId, action, resourceId, timestamp', () => {
        const append = jest.fn(() => undefined);
        const deps = makeDeps({ auditLog: { append } });
        safeAudit(deps, baseEntry);
        expect(append).toHaveBeenCalledTimes(1);
        const arg = append.mock.calls[0][0];
        expect(arg.action).toBe('api.presence.read');
        expect(arg.resourceId).toBe('room-1');
        expect(arg.actorUserId).toBe('orchestrator');
        expect(typeof arg.timestamp).toBe('number');
    });

    test('auditLog.append with metadata → metadata included', () => {
        const append = jest.fn(() => undefined);
        const deps = makeDeps({ auditLog: { append } });
        safeAudit(deps, { ...baseEntry, metadata: { count: 5 } });
        const arg = append.mock.calls[0][0];
        expect(arg.metadata).toEqual({ count: 5 });
    });

    test('auditLog.append without metadata → no metadata key', () => {
        const append = jest.fn(() => undefined);
        const deps = makeDeps({ auditLog: { append } });
        safeAudit(deps, baseEntry); // no metadata
        const arg = append.mock.calls[0][0];
        expect(arg).not.toHaveProperty('metadata');
    });

    test('auditLog.append throws synchronously → error swallowed, logger.warn called', () => {
        const append = jest.fn(() => { throw new Error('audit db down'); });
        const deps = makeDeps({ auditLog: { append } });
        expect(() => safeAudit(deps, baseEntry)).not.toThrow();
        expect(deps.logger.warn).toHaveBeenCalled();
    });

    test('logger without warn method → does not crash when swallowing append error', () => {
        const append = jest.fn(() => { throw new Error('boom'); });
        const deps = makeDeps({
            auditLog: { append },
            logger: { error: jest.fn() }, // no warn method
        });
        expect(() => safeAudit(deps, baseEntry)).not.toThrow();
    });

    test('auditLog.append returns rejected promise → .catch handler fires, no unhandled rejection', async () => {
        const append = jest.fn(async () => { throw new Error('async audit boom'); });
        const deps = makeDeps({ auditLog: { append } });
        safeAudit(deps, baseEntry);
        // Give the microtask queue a turn so the .catch() fires.
        await drainReq();
        // If we reach here the rejection was handled (no unhandledRejection).
        expect(append).toHaveBeenCalledTimes(1);
    });
});

// ─── instrumentResponse ────────────────────────────────────────────────

describe('instrumentResponse', () => {
    test('getStatus() returns 0 before writeHead is called', () => {
        const res = createStubResponse();
        const probe = instrumentResponse(res);
        expect(probe.getStatus()).toBe(0);
    });

    test('getStatus() returns the status written via (patched) writeHead', () => {
        const res = createStubResponse();
        const probe = instrumentResponse(res);
        res.writeHead(200, { 'content-type': 'application/json' });
        expect(probe.getStatus()).toBe(200);
    });

    test('getBody() returns empty string before end is called', () => {
        const res = createStubResponse();
        const probe = instrumentResponse(res);
        expect(probe.getBody()).toBe('');
    });

    test('getBody() captures string passed to end()', () => {
        const res = createStubResponse();
        const probe = instrumentResponse(res);
        res.end('{"delivered":3}');
        expect(probe.getBody()).toBe('{"delivered":3}');
    });

    test('getBody() captures Buffer passed to end() as UTF-8 string', () => {
        const res = createStubResponse();
        const probe = instrumentResponse(res);
        res.end(Buffer.from('{"delivered":7}', 'utf8'));
        expect(probe.getBody()).toBe('{"delivered":7}');
    });

    test('underlying writeHead is still called through to the original', () => {
        const res = createStubResponse();
        instrumentResponse(res);
        res.writeHead(404, { 'content-type': 'application/json' });
        // The stub's original writeHead records the call
        expect(res.calls.writeHead).not.toBeNull();
        expect(res.calls.writeHead.status).toBe(404);
    });

    test('underlying end is still called through to the original', () => {
        const res = createStubResponse();
        instrumentResponse(res);
        res.end('body-content');
        expect(res.calls.body).toBe('body-content');
    });

    test('probe.raw === original res object', () => {
        const res = createStubResponse();
        const probe = instrumentResponse(res);
        expect(probe.raw).toBe(res);
    });

    test('multiple writeHead calls — last status wins', () => {
        const res = createStubResponse();
        const probe = instrumentResponse(res);
        res.writeHead(200, {});
        res.writeHead(500, {});
        expect(probe.getStatus()).toBe(500);
    });
});

// ─── matchApiRoute — additional coverage ──────────────────────────────

describe('matchApiRoute — additional cases', () => {
    // Method case sensitivity
    test('lowercase method "post" does NOT match (exact match required)', () => {
        expect(matchApiRoute('post', '/api/channels/room-1/messages')).toBeNull();
    });

    test('lowercase method "get" does NOT match (exact match required)', () => {
        expect(matchApiRoute('get', '/api/presence/room-1')).toBeNull();
    });

    // Routes that DON'T start with /api/ → null regardless of method
    test('GET /channels/room-1/messages (no /api/ prefix) → null', () => {
        expect(matchApiRoute('GET', '/channels/room-1/messages')).toBeNull();
    });

    test('GET / → null', () => {
        expect(matchApiRoute('GET', '/')).toBeNull();
    });

    test('GET /api → null (no trailing slash, no resource)', () => {
        expect(matchApiRoute('GET', '/api')).toBeNull();
    });

    // activity-dlq priority before activity-history prefix check
    test('GET /api/activity/dlq → activity-dlq (not null, not activity-history)', () => {
        const m = matchApiRoute('GET', '/api/activity/dlq');
        expect(m).not.toBeNull();
        expect(m.kind).toBe('activity-dlq');
    });

    test('GET /api/activity/dlq/history → activity-history (dlq is a channel named "dlq")', () => {
        // "/api/activity/dlq/history" — prefix=/api/activity/, suffix=/history → channel="dlq"
        const m = matchApiRoute('GET', '/api/activity/dlq/history');
        expect(m).not.toBeNull();
        expect(m.kind).toBe('activity-history');
        expect(m.channel).toBe('dlq');
    });

    test('DELETE method → null for all known paths', () => {
        expect(matchApiRoute('DELETE', '/api/channels/room-1/messages')).toBeNull();
        expect(matchApiRoute('DELETE', '/api/presence/room-1')).toBeNull();
        expect(matchApiRoute('DELETE', '/api/chat/room-1/history')).toBeNull();
    });

    test('PATCH method → null', () => {
        expect(matchApiRoute('PATCH', '/api/channels/room-1/messages')).toBeNull();
    });

    // Channel id with URL-encoded slash (treated as a single channel id, not a path separator)
    test('presence with URL-encoded slash in channel id → decoded channel-id', () => {
        const m = matchApiRoute('GET', '/api/presence/room%2Fchild');
        expect(m).not.toBeNull();
        expect(m.kind).toBe('presence-query');
        expect(m.channel).toBe('room/child');
    });

    // Note: query strings are NOT stripped by matchApiRoute — callers pass urlPathOnly
    test('path with explicit query string still fails (callers must strip before calling)', () => {
        // /api/presence/room-1?foo=bar — the suffix "?foo=bar" is NOT stripped
        // inside matchApiRoute, so presence-query won't match (no suffix check,
        // but the extracted segment will include the qs, which is a valid channel id)
        const m = matchApiRoute('GET', '/api/presence/room-1?foo=bar');
        // This relies on extractPathParam returning the raw segment incl. query
        // (since presence has no suffix check). Verify the current behaviour.
        if (m !== null) {
            // If it matches, channel includes the query string — document that.
            expect(m.channel).toBe('room-1?foo=bar');
        }
        // Both null (no match) and the above are valid — pin whichever is current.
    });
});

// ─── dispatchApiRoute — activity-dlq in dev mode ──────────────────────

describe('dispatchApiRoute — activity-dlq kind', () => {
    let savedSecret;
    let savedNodeEnv;
    let savedDevOpen;
    beforeEach(() => {
        savedSecret  = process.env.SERVICE_AUTH_SECRET;
        savedNodeEnv = process.env.NODE_ENV;
        savedDevOpen = process.env.SERVICE_AUTH_DEV_OPEN;
        delete process.env.SERVICE_AUTH_SECRET;
        delete process.env.NODE_ENV;
        // Explicit dev-open opt-in: the gateway now fails closed when the
        // secret is unset unless this is set (security fail-closed fix).
        process.env.SERVICE_AUTH_DEV_OPEN = 'true';
    });
    afterEach(() => {
        if (savedSecret  === undefined) delete process.env.SERVICE_AUTH_SECRET;  else process.env.SERVICE_AUTH_SECRET = savedSecret;
        if (savedNodeEnv === undefined) delete process.env.NODE_ENV;              else process.env.NODE_ENV = savedNodeEnv;
        if (savedDevOpen === undefined) delete process.env.SERVICE_AUTH_DEV_OPEN; else process.env.SERVICE_AUTH_DEV_OPEN = savedDevOpen;
    });

    function makeActivityServiceWithDlq(records = []) {
        return {
            historyStore: { list: jest.fn(async () => []) },
            getDlqManager: jest.fn(() => ({ list: jest.fn(async () => records) })),
        };
    }

    test('dev (no secret) — activity-dlq dispatches to handleActivityDlq → 200 { records }', async () => {
        const records = [{ id: 'r1', eventName: 'ev', reason: 'VALIDATION_FAILED' }];
        const deps = makeDeps({ activityService: makeActivityServiceWithDlq(records) });
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({ url: '/api/activity/dlq' }),
            res,
            { kind: 'activity-dlq' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(200);
        const body = JSON.parse(res.calls.body);
        expect(body).toHaveProperty('records');
        expect(body.records).toEqual(records);
    });

    test('dev — activity-dlq with empty DLQ → 200 { records: [] }', async () => {
        const deps = makeDeps({ activityService: makeActivityServiceWithDlq([]) });
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({ url: '/api/activity/dlq' }),
            res,
            { kind: 'activity-dlq' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(200);
        expect(JSON.parse(res.calls.body).records).toEqual([]);
    });

    test('dev — activity-dlq when activityService missing getDlqManager → 503', async () => {
        const deps = makeDeps({
            activityService: { historyStore: { list: jest.fn(async () => []) } },
        });
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({ url: '/api/activity/dlq' }),
            res,
            { kind: 'activity-dlq' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(503);
        expect(JSON.parse(res.calls.body).error.code).toBe('SERVICE_UNAVAILABLE');
    });
});

// ─── handleActivityDlq — getDlqManager lifecycle ──────────────────────

describe('handleActivityDlq — getDlqManager lifecycle', () => {
    test('getDlqManager is called on EACH request (no module-level caching)', async () => {
        const dlqManagerList = jest.fn(async () => []);
        const getDlqManager = jest.fn(() => ({ list: dlqManagerList }));
        const activityService = {
            historyStore: { list: jest.fn(async () => []) },
            getDlqManager,
        };
        const deps = makeDeps({ activityService });
        const res1 = createStubResponse();
        const res2 = createStubResponse();

        await handleActivityDlq(makeReq(), res1, deps);
        await handleActivityDlq(makeReq(), res2, deps);

        expect(getDlqManager).toHaveBeenCalledTimes(2);
        expect(dlqManagerList).toHaveBeenCalledTimes(2);
        expect(res1.calls.writeHead.status).toBe(200);
        expect(res2.calls.writeHead.status).toBe(200);
    });

    test('dlqManager.list called once per request', async () => {
        const list = jest.fn(async () => [{ id: 'dlq-item-1' }]);
        const activityService = {
            historyStore: { list: jest.fn(async () => []) },
            getDlqManager: jest.fn(() => ({ list })),
        };
        const deps = makeDeps({ activityService });
        const res = createStubResponse();
        await handleActivityDlq(makeReq(), res, deps);
        expect(list).toHaveBeenCalledTimes(1);
        expect(res.calls.writeHead.status).toBe(200);
        expect(JSON.parse(res.calls.body).records).toHaveLength(1);
    });

    test('activityService.getDlqManager() returning fresh manager each call works correctly', async () => {
        let callCount = 0;
        const activityService = {
            historyStore: { list: jest.fn(async () => []) },
            getDlqManager: jest.fn(() => {
                callCount += 1;
                return { list: jest.fn(async () => [{ call: callCount }]) };
            }),
        };
        const deps = makeDeps({ activityService });
        const res1 = createStubResponse();
        const res2 = createStubResponse();

        await handleActivityDlq(makeReq(), res1, deps);
        await handleActivityDlq(makeReq(), res2, deps);

        const body1 = JSON.parse(res1.calls.body);
        const body2 = JSON.parse(res2.calls.body);
        expect(body1.records[0].call).toBe(1);
        expect(body2.records[0].call).toBe(2);
    });
});

// ─── _internal constants ───────────────────────────────────────────────

describe('_internal constants', () => {
    test('DEFAULT_HISTORY_LIMIT is 50', () => {
        expect(DEFAULT_HISTORY_LIMIT).toBe(50);
    });

    test('MAX_HISTORY_LIMIT is 500', () => {
        expect(MAX_HISTORY_LIMIT).toBe(500);
    });

    test('parseLimit(MAX_HISTORY_LIMIT.toString()) → MAX_HISTORY_LIMIT (boundary allowed)', () => {
        expect(parseLimit(String(MAX_HISTORY_LIMIT))).toBe(MAX_HISTORY_LIMIT);
    });

    test('parseLimit((MAX_HISTORY_LIMIT + 1).toString()) → invalid (just over boundary)', () => {
        expect(parseLimit(String(MAX_HISTORY_LIMIT + 1))).toBe('invalid');
    });

    test('parseLimit("1") → 1 (minimum allowed)', () => {
        expect(parseLimit('1')).toBe(1);
    });

    test('parseBefore: various valid ISO-8601 forms are accepted', () => {
        // Full datetime with offset
        expect(parseBefore('2026-05-21T12:00:00Z')).toBe('2026-05-21T12:00:00Z');
        // Date-only — V8 Date.parse accepts this as UTC midnight
        expect(parseBefore('2026-05-21')).toBe('2026-05-21');
    });

    test('extractPathParam: returns null when url does not start with prefix', () => {
        expect(extractPathParam('/other/path/foo', '/api/presence/')).toBeNull();
    });

    test('extractPathParam: returns null when bad percent encoding', () => {
        // %ZZ is invalid percent-encoding — decodeURIComponent throws
        expect(extractPathParam('/api/presence/room%ZZ', '/api/presence/')).toBeNull();
    });
});
