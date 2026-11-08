// test/server/api-routes.test.js
//
// Unit tests for the realtime-modules GatewayProxyClient HTTP surface
// (Phase: realtime-modules v0.2.0 wire-up). Exercises the four routes
// the proxy-client pins:
//
//   POST /api/channels/:id/messages
//   GET  /api/presence/:channel
//   GET  /api/chat/:channel/history
//   GET  /api/activity/:channel/history
//
// All handlers are exported standalone from src/realtime-fanout/api-routes.ts
// so we drive them with stub req/res + DI'd services — same hermetic-test
// pattern as test/server/pipeline-webhook.test.js + test/server/internal-postmortem.test.js.

'use strict';

const { EventEmitter } = require('events');

const {
    matchApiRoute,
    dispatchApiRoute,
    handleChannelPublish,
    handlePresenceQuery,
    handleChatHistory,
    handleActivityHistory,
    handleActivityDlq,
    _internal,
} = require('../../src/realtime-fanout/api-routes');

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
    // Two macrotask flushes — first for the 'end' listener, second for
    // any awaited service call inside the handler to settle.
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

// ─── matchApiRoute ────────────────────────────────────────────────────

describe('matchApiRoute — URL → kind dispatch', () => {
    test.each([
        ['POST', '/api/channels/room-1/messages',       { kind: 'channel-publish',   channel: 'room-1' }],
        ['POST', '/api/channels/room%3A1/messages',     { kind: 'channel-publish',   channel: 'room:1' }],
        ['GET',  '/api/presence/room-1',                { kind: 'presence-query',    channel: 'room-1' }],
        ['GET',  '/api/chat/room-1/history',            { kind: 'chat-history',      channel: 'room-1' }],
        ['GET',  '/api/activity/room-1/history',        { kind: 'activity-history',  channel: 'room-1' }],
        ['GET',  '/api/activity/dlq',                   { kind: 'activity-dlq' }],
    ])('matches %s %s → %p', (method, url, expected) => {
        expect(matchApiRoute(method, url)).toEqual(expected);
    });

    test.each([
        ['GET',    '/api/channels/room-1/messages'],   // wrong method
        ['POST',   '/api/presence/room-1'],            // wrong method
        ['POST',   '/api/chat/room-1/history'],        // wrong method
        ['POST',   '/api/activity/room-1/history'],    // wrong method
        ['GET',    '/api/unknown/route'],              // unknown api shape
        ['GET',    '/health'],                          // non-api
    ])('returns null for unknown shape %s %s', (method, url) => {
        expect(matchApiRoute(method, url)).toBeNull();
    });

    test('returns malformed for empty channel id', () => {
        expect(matchApiRoute('POST', '/api/channels//messages')).toEqual({ kind: 'malformed' });
        expect(matchApiRoute('GET',  '/api/presence/')).toEqual({ kind: 'malformed' });
        expect(matchApiRoute('GET',  '/api/chat//history')).toEqual({ kind: 'malformed' });
        expect(matchApiRoute('GET',  '/api/activity//history')).toEqual({ kind: 'malformed' });
    });
});

// ─── _internal helpers ────────────────────────────────────────────────

describe('parseLimit', () => {
    test.each([
        [undefined, null],
        ['',        null],
        ['50',      50],
        ['1',       1],
        ['500',     500],
    ])('parseLimit(%p) → %p', (input, expected) => {
        expect(_internal.parseLimit(input)).toBe(expected);
    });

    test.each([
        ['0'],
        ['-1'],
        ['501'],
        ['1.5'],
        ['abc'],
        ['NaN'],
        ['Infinity'],
    ])('parseLimit(%p) → invalid', (input) => {
        expect(_internal.parseLimit(input)).toBe('invalid');
    });
});

describe('parseBefore', () => {
    test('parseBefore undefined → null', () => {
        expect(_internal.parseBefore(undefined)).toBeNull();
    });
    test('parseBefore "" → null', () => {
        expect(_internal.parseBefore('')).toBeNull();
    });
    test('parseBefore ISO-8601 → echoes input', () => {
        expect(_internal.parseBefore('2026-05-19T00:00:00Z')).toBe('2026-05-19T00:00:00Z');
    });
    test('parseBefore garbage → invalid', () => {
        expect(_internal.parseBefore('not-a-date')).toBe('invalid');
    });
});

describe('extractPathParam', () => {
    test('extracts plain segment', () => {
        expect(_internal.extractPathParam('/api/presence/room-1', '/api/presence/')).toBe('room-1');
    });
    test('extracts with suffix stripped', () => {
        expect(_internal.extractPathParam('/api/chat/room-1/history', '/api/chat/', '/history')).toBe('room-1');
    });
    test('decodes URI-encoded segments', () => {
        expect(_internal.extractPathParam('/api/presence/room%3Aabc', '/api/presence/')).toBe('room:abc');
    });
    test('returns null for empty segment', () => {
        expect(_internal.extractPathParam('/api/presence/', '/api/presence/')).toBeNull();
    });
    test('returns null when suffix not present', () => {
        expect(_internal.extractPathParam('/api/chat/room-1', '/api/chat/', '/history')).toBeNull();
    });
});

// ─── handleChannelPublish ─────────────────────────────────────────────

describe('POST /api/channels/:id/messages — handleChannelPublish', () => {
    test('happy path: returns 200 + delivered count + invokes sendToChannel', async () => {
        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => undefined),
                getChannelClients: jest.fn(() => ['c1', 'c2', 'c3']),
            },
        });
        const res = createStubResponse();
        const payload = { hello: 'world' };
        await handleChannelPublish(makeReq(), res, 'room-1', deps, JSON.stringify({ payload }));

        expect(res.calls.writeHead.status).toBe(200);
        expect(JSON.parse(res.calls.body)).toEqual({ delivered: 3 });
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledWith('room-1', payload);
        expect(deps.messageRouter.getChannelClients).toHaveBeenCalledWith('room-1');
    });

    test('returns 400 when channel id is empty', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, '', deps, JSON.stringify({ payload: {} }));
        expect(res.calls.writeHead.status).toBe(400);
        expect(JSON.parse(res.calls.body).error.code).toBe('BAD_REQUEST');
    });

    test('returns 400 when body missing payload field', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'room-1', deps, JSON.stringify({ other: 1 }));
        expect(res.calls.writeHead.status).toBe(400);
        expect(JSON.parse(res.calls.body).error.code).toBe('BAD_REQUEST');
        expect(JSON.parse(res.calls.body).error.message).toMatch(/payload/);
    });

    test('returns 400 on malformed JSON body', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'room-1', deps, '{not json');
        expect(res.calls.writeHead.status).toBe(400);
        expect(JSON.parse(res.calls.body).error.code).toBe('BAD_REQUEST');
    });

    test('returns 500 when messageRouter missing', async () => {
        const deps = makeDeps({ messageRouter: null });
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'room-1', deps, JSON.stringify({ payload: {} }));
        expect(res.calls.writeHead.status).toBe(500);
        expect(JSON.parse(res.calls.body).error.code).toBe('SERVICE_UNAVAILABLE');
    });

    test('returns 500 when sendToChannel throws', async () => {
        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => { throw new Error('router boom'); }),
                getChannelClients: jest.fn(() => []),
            },
        });
        const res = createStubResponse();
        await handleChannelPublish(makeReq(), res, 'room-1', deps, JSON.stringify({ payload: {} }));
        expect(res.calls.writeHead.status).toBe(500);
        expect(JSON.parse(res.calls.body).error.code).toBe('INTERNAL_ERROR');
    });

    test('reads from req stream when preReadBody is not provided', async () => {
        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => undefined),
                getChannelClients: jest.fn(() => ['c1']),
            },
        });
        const res = createStubResponse();
        const req = makeReq({
            method: 'POST',
            body: JSON.stringify({ payload: { greeting: 'hi' } }),
            headers: { 'content-type': 'application/json' },
        });
        const p = handleChannelPublish(req, res, 'room-1', deps);
        await drainReq();
        await p;
        expect(res.calls.writeHead.status).toBe(200);
        expect(JSON.parse(res.calls.body)).toEqual({ delivered: 1 });
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledWith('room-1', { greeting: 'hi' });
    });
});

// ─── handlePresenceQuery ──────────────────────────────────────────────

describe('GET /api/presence/:channel — handlePresenceQuery', () => {
    test('happy path: returns 200 + { users }', () => {
        const entries = [
            { clientId: 'c1', status: 'online', metadata: {}, channels: ['room-1'], nodeId: 'n1', timestamp: 't', lastSeen: 't', lastHeartbeat: 1 },
            { clientId: 'c2', status: 'away',   metadata: {}, channels: ['room-1'], nodeId: 'n1', timestamp: 't', lastSeen: 't', lastHeartbeat: 1 },
        ];
        const deps = makeDeps({
            presenceService: { getChannelPresence: jest.fn(() => entries) },
        });
        const res = createStubResponse();
        handlePresenceQuery(makeReq(), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(200);
        const body = JSON.parse(res.calls.body);
        expect(body).toEqual({ users: entries });
        expect(body.users).toHaveLength(2);
        expect(body.users[0]).toHaveProperty('clientId');
        expect(body.users[0]).toHaveProperty('status');
    });

    test('returns 400 on empty channel id', () => {
        const deps = makeDeps();
        const res = createStubResponse();
        handlePresenceQuery(makeReq(), res, '', deps);
        expect(res.calls.writeHead.status).toBe(400);
    });

    test('returns 500 when presenceService missing', () => {
        const deps = makeDeps({ presenceService: null });
        const res = createStubResponse();
        handlePresenceQuery(makeReq(), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(500);
        expect(JSON.parse(res.calls.body).error.code).toBe('SERVICE_UNAVAILABLE');
    });

    test('returns 500 when presence throws', () => {
        const deps = makeDeps({
            presenceService: { getChannelPresence: jest.fn(() => { throw new Error('boom'); }) },
        });
        const res = createStubResponse();
        handlePresenceQuery(makeReq(), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(500);
        expect(JSON.parse(res.calls.body).error.code).toBe('INTERNAL_ERROR');
    });

    test('returns empty users array on no presence', () => {
        const deps = makeDeps({ presenceService: { getChannelPresence: jest.fn(() => []) } });
        const res = createStubResponse();
        handlePresenceQuery(makeReq(), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(200);
        expect(JSON.parse(res.calls.body)).toEqual({ users: [] });
    });
});

// ─── handleChatHistory ────────────────────────────────────────────────

describe('GET /api/chat/:channel/history — handleChatHistory', () => {
    const buildMsg = (id, ts, message = 'hi') => ({
        id, clientId: 'c1', channel: 'room-1', message, timestamp: ts,
    });

    test('happy path: returns 200 + ChatMessage[] with default limit', async () => {
        const messages = [buildMsg('m1', '2026-05-19T00:00:00Z')];
        const deps = makeDeps({ chatService: { getChannelHistory: jest.fn(async () => messages) } });
        const res = createStubResponse();
        await handleChatHistory(makeReq({ url: '/api/chat/room-1/history' }), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(200);
        expect(JSON.parse(res.calls.body)).toEqual(messages);
        expect(deps.chatService.getChannelHistory).toHaveBeenCalledWith('room-1', 50);
    });

    test('honors limit query param', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleChatHistory(makeReq({ url: '/api/chat/room-1/history?limit=10' }), res, 'room-1', deps);
        expect(deps.chatService.getChannelHistory).toHaveBeenCalledWith('room-1', 10);
    });

    test('honors before query param — filters out messages at or after cutoff', async () => {
        const messages = [
            buildMsg('m1', '2026-05-18T00:00:00Z'),
            buildMsg('m2', '2026-05-19T00:00:00Z'),
            buildMsg('m3', '2026-05-20T00:00:00Z'),
        ];
        const deps = makeDeps({ chatService: { getChannelHistory: jest.fn(async () => messages) } });
        const res = createStubResponse();
        await handleChatHistory(
            makeReq({ url: '/api/chat/room-1/history?limit=50&before=2026-05-19T12:00:00Z' }),
            res, 'room-1', deps,
        );
        expect(res.calls.writeHead.status).toBe(200);
        const out = JSON.parse(res.calls.body);
        expect(out.map((m) => m.id)).toEqual(['m1', 'm2']);
    });

    test('when before is set, fetches wider window from store and trims to limit', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleChatHistory(
            makeReq({ url: '/api/chat/room-1/history?limit=5&before=2026-05-19T00:00:00Z' }),
            res, 'room-1', deps,
        );
        // wider fetch — MAX_HISTORY_LIMIT (500), not 5
        expect(deps.chatService.getChannelHistory).toHaveBeenCalledWith('room-1', _internal.MAX_HISTORY_LIMIT);
    });

    test('trims filtered results to limit when before is set', async () => {
        const messages = [];
        for (let i = 0; i < 10; i++) {
            messages.push(buildMsg(`m${i}`, `2026-05-0${i % 9 + 1}T00:00:00Z`));
        }
        const deps = makeDeps({ chatService: { getChannelHistory: jest.fn(async () => messages) } });
        const res = createStubResponse();
        await handleChatHistory(
            makeReq({ url: '/api/chat/room-1/history?limit=3&before=2026-12-31T00:00:00Z' }),
            res, 'room-1', deps,
        );
        const out = JSON.parse(res.calls.body);
        // tail-trimmed to limit
        expect(out).toHaveLength(3);
        // should be the LAST three from the input
        expect(out.map((m) => m.id)).toEqual(['m7', 'm8', 'm9']);
    });

    test('returns 400 on invalid limit', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleChatHistory(makeReq({ url: '/api/chat/room-1/history?limit=abc' }), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(400);
    });

    test('returns 400 on invalid before', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleChatHistory(makeReq({ url: '/api/chat/room-1/history?before=garbage' }), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(400);
    });

    test('returns 400 on empty channel', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleChatHistory(makeReq({ url: '/api/chat//history' }), res, '', deps);
        expect(res.calls.writeHead.status).toBe(400);
    });

    test('returns 500 when chatService missing', async () => {
        const deps = makeDeps({ chatService: null });
        const res = createStubResponse();
        await handleChatHistory(makeReq({ url: '/api/chat/room-1/history' }), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(500);
        expect(JSON.parse(res.calls.body).error.code).toBe('SERVICE_UNAVAILABLE');
    });

    test('returns 500 when chat service throws', async () => {
        const deps = makeDeps({ chatService: { getChannelHistory: jest.fn(async () => { throw new Error('chat boom'); }) } });
        const res = createStubResponse();
        await handleChatHistory(makeReq({ url: '/api/chat/room-1/history' }), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(500);
        expect(JSON.parse(res.calls.body).error.code).toBe('INTERNAL_ERROR');
    });
});

// ─── handleActivityHistory ────────────────────────────────────────────

describe('GET /api/activity/:channel/history — handleActivityHistory', () => {
    const buildEvent = (eventType) => ({
        eventType, detail: { x: 1 }, timestamp: '2026-05-19T00:00:00Z', userId: 'u1', displayName: 'alice',
    });

    test('happy path: returns 200 + ActivityEvent[] with default limit', async () => {
        const events = [buildEvent('test')];
        const deps = makeDeps({ activityService: { historyStore: { list: jest.fn(async () => events) } } });
        const res = createStubResponse();
        await handleActivityHistory(makeReq({ url: '/api/activity/room-1/history' }), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(200);
        expect(JSON.parse(res.calls.body)).toEqual(events);
        expect(deps.activityService.historyStore.list).toHaveBeenCalledWith('room-1', 50);
    });

    test('honors limit query param', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleActivityHistory(makeReq({ url: '/api/activity/room-1/history?limit=25' }), res, 'room-1', deps);
        expect(deps.activityService.historyStore.list).toHaveBeenCalledWith('room-1', 25);
    });

    test('returns 400 on invalid limit', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleActivityHistory(makeReq({ url: '/api/activity/room-1/history?limit=-5' }), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(400);
    });

    test('returns 400 on empty channel id', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleActivityHistory(makeReq(), res, '', deps);
        expect(res.calls.writeHead.status).toBe(400);
    });

    test('returns 500 when activity service missing', async () => {
        const deps = makeDeps({ activityService: null });
        const res = createStubResponse();
        await handleActivityHistory(makeReq({ url: '/api/activity/room-1/history' }), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(500);
    });

    test('returns 500 when historyStore.list throws', async () => {
        const deps = makeDeps({ activityService: { historyStore: { list: jest.fn(async () => { throw new Error('act boom'); }) } } });
        const res = createStubResponse();
        await handleActivityHistory(makeReq({ url: '/api/activity/room-1/history' }), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(500);
    });

    test('returns empty array when no events', async () => {
        const deps = makeDeps();
        const res = createStubResponse();
        await handleActivityHistory(makeReq({ url: '/api/activity/room-1/history' }), res, 'room-1', deps);
        expect(res.calls.writeHead.status).toBe(200);
        expect(JSON.parse(res.calls.body)).toEqual([]);
    });
});

// ─── dispatchApiRoute end-to-end (auth + routing) ─────────────────────

describe('dispatchApiRoute — service-auth gating', () => {
    let savedSecret;
    let savedNodeEnv;
    let savedDevOpen;
    beforeEach(() => {
        savedSecret = process.env.SERVICE_AUTH_SECRET;
        savedNodeEnv = process.env.NODE_ENV;
        savedDevOpen = process.env.SERVICE_AUTH_DEV_OPEN;
    });
    afterEach(() => {
        if (savedSecret === undefined) delete process.env.SERVICE_AUTH_SECRET; else process.env.SERVICE_AUTH_SECRET = savedSecret;
        if (savedNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = savedNodeEnv;
        if (savedDevOpen === undefined) delete process.env.SERVICE_AUTH_DEV_OPEN; else process.env.SERVICE_AUTH_DEV_OPEN = savedDevOpen;
    });

    // Fail-closed (security): with no secret AND no explicit dev-open opt-in,
    // the gateway refuses regardless of NODE_ENV — a missing secret can no
    // longer silently open these routes.
    test('secret unset + no SERVICE_AUTH_DEV_OPEN — 503 fail-closed (handler never runs)', async () => {
        delete process.env.SERVICE_AUTH_SECRET;
        delete process.env.NODE_ENV;
        delete process.env.SERVICE_AUTH_DEV_OPEN;
        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({ url: '/api/presence/room-1' }),
            res,
            { kind: 'presence-query', channel: 'room-1' },
            deps,
        );
        expect(res.calls.writeHead.status).toBe(503);
        expect(JSON.parse(res.calls.body).code).toBe('SERVICE_AUTH_NOT_CONFIGURED');
        expect(deps.presenceService.getChannelPresence).not.toHaveBeenCalled();
        // Fix package 20: the security headers are on every API response,
        // refusals included.
        expect(res.calls.setHeaders['X-Content-Type-Options']).toBe('nosniff');
        expect(res.calls.setHeaders['X-Frame-Options']).toBe('DENY');
        expect(res.calls.setHeaders['Content-Security-Policy']).toBe("default-src 'none'; frame-ancestors 'none'");
    });

    test('dev (secret unset, SERVICE_AUTH_DEV_OPEN=true) — GET presence passes through', async () => {
        delete process.env.SERVICE_AUTH_SECRET;
        delete process.env.NODE_ENV;
        process.env.SERVICE_AUTH_DEV_OPEN = 'true';
        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({ url: '/api/presence/room-1' }),
            res,
            { kind: 'presence-query', channel: 'room-1' },
            deps,
        );
        await drainReq();
        expect(res.calls.writeHead.status).toBe(200);
        expect(deps.presenceService.getChannelPresence).toHaveBeenCalledWith('room-1');
    });

    test('dev (secret unset, SERVICE_AUTH_DEV_OPEN=true) — POST publish passes through and forwards body', async () => {
        delete process.env.SERVICE_AUTH_SECRET;
        delete process.env.NODE_ENV;
        process.env.SERVICE_AUTH_DEV_OPEN = 'true';
        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => undefined),
                getChannelClients: jest.fn(() => ['c1']),
            },
        });
        const res = createStubResponse();
        const req = makeReq({
            method: 'POST',
            url: '/api/channels/room-1/messages',
            body: JSON.stringify({ payload: { hi: 1 } }),
        });
        await dispatchApiRoute(req, res, { kind: 'channel-publish', channel: 'room-1' }, deps);
        await drainReq();
        expect(res.calls.writeHead.status).toBe(200);
        expect(JSON.parse(res.calls.body)).toEqual({ delivered: 1 });
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledWith('room-1', { hi: 1 });
    });

    test('prod (secret unset) — 503 fail-closed', async () => {
        delete process.env.SERVICE_AUTH_SECRET;
        delete process.env.SERVICE_AUTH_DEV_OPEN;
        process.env.NODE_ENV = 'production';
        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({ url: '/api/presence/room-1' }),
            res,
            { kind: 'presence-query', channel: 'room-1' },
            deps,
        );
        expect(res.calls.writeHead.status).toBe(503);
        expect(JSON.parse(res.calls.body).code).toBe('SERVICE_AUTH_NOT_CONFIGURED');
        // Handler should NOT have run.
        expect(deps.presenceService.getChannelPresence).not.toHaveBeenCalled();
    });

    test('secret set, no X-Service-Auth header → 401', async () => {
        process.env.SERVICE_AUTH_SECRET = 'shhh-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({ url: '/api/presence/room-1' }),
            res,
            { kind: 'presence-query', channel: 'room-1' },
            deps,
        );
        expect(res.calls.writeHead.status).toBe(401);
        expect(JSON.parse(res.calls.body).error).toBe('SERVICE_AUTH_INVALID');
        expect(deps.presenceService.getChannelPresence).not.toHaveBeenCalled();
    });

    test('secret set, bogus X-Service-Auth header → 401', async () => {
        process.env.SERVICE_AUTH_SECRET = 'shhh-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({ url: '/api/presence/room-1', headers: { 'x-service-auth': 'v1.orchestrator.0.deadbeef' } }),
            res,
            { kind: 'presence-query', channel: 'room-1' },
            deps,
        );
        expect(res.calls.writeHead.status).toBe(401);
        expect(JSON.parse(res.calls.body).error).toBe('SERVICE_AUTH_INVALID');
    });

    test('secret set, valid envelope → handler runs (POST publish round-trip)', async () => {
        process.env.SERVICE_AUTH_SECRET = 'shhh-secret-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        // Sign a real request-bound envelope (service-runtime 0.7) so the guard accepts it.
        // eslint-disable-next-line @typescript-eslint/no-var-requires, global-require
        const { signServiceRequest } = require('@connorhoehn/service-runtime');
        const body = JSON.stringify({ payload: { greet: 'hi' } });
        const envelope = signServiceRequest(
            { method: 'POST', target: '/api/channels/room-1/messages', body },
            { secret: 'shhh-secret-padded-to-32-byte-minimum-0123', serviceId: 'orchestrator', audience: 'realtime-gateway' },
        );

        const deps = makeDeps({
            messageRouter: {
                sendToChannel: jest.fn(async () => undefined),
                getChannelClients: jest.fn(() => ['c1', 'c2']),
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
        expect(JSON.parse(res.calls.body)).toEqual({ delivered: 2 });
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledWith('room-1', { greet: 'hi' });
    });

    test('secret set, body-only envelope (pre-0.7 signEnvelope(body)) → 401, handler not invoked', async () => {
        process.env.SERVICE_AUTH_SECRET = 'shhh-secret-padded-to-32-byte-minimum-0123';
        delete process.env.NODE_ENV;
        // eslint-disable-next-line @typescript-eslint/no-var-requires, global-require
        const { signEnvelope } = require('@connorhoehn/service-runtime');
        const body = JSON.stringify({ payload: { greet: 'hi' } });
        const envelope = signEnvelope(body, { secret: 'shhh-secret-padded-to-32-byte-minimum-0123', serviceId: 'orchestrator' });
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

    test('malformed route kind → 400 with BAD_REQUEST code', async () => {
        delete process.env.SERVICE_AUTH_SECRET;
        delete process.env.NODE_ENV;
        const deps = makeDeps();
        const res = createStubResponse();
        await dispatchApiRoute(
            makeReq({ url: '/api/presence/' }),
            res,
            { kind: 'malformed' },
            deps,
        );
        expect(res.calls.writeHead.status).toBe(400);
        expect(JSON.parse(res.calls.body).error.code).toBe('BAD_REQUEST');
    });
});

// ─── handleActivityDlq ───────────────────────────────────────────────

describe('GET /api/activity/dlq — handleActivityDlq', () => {
    // Build a minimal DLQ-manager stub without importing the real DLQManager.
    function makeDlqManagerStub(records = []) {
        return {
            list: jest.fn(async () => records),
            append: jest.fn(async () => {}),
        };
    }

    // Build an activityService stub that exposes getDlqManager().
    function makeActivityServiceWithDlq(records = []) {
        return {
            historyStore: { list: jest.fn(async () => []) },
            getDlqManager: jest.fn(() => makeDlqManagerStub(records)),
        };
    }

    test('returns 200 + { records: [] } when DLQ is empty', async () => {
        const deps = makeDeps({ activityService: makeActivityServiceWithDlq([]) });
        const res = createStubResponse();
        await handleActivityDlq(makeReq(), res, deps);
        expect(res.calls.writeHead.status).toBe(200);
        const body = JSON.parse(res.calls.body);
        expect(body).toHaveProperty('records');
        expect(body.records).toEqual([]);
    });

    test('returns 200 + records array with correct shape', async () => {
        const records = [
            {
                id: 'abc-123',
                eventName: 'activity.recorded',
                payload: { eventType: 'doc.created', userId: 'u-1' },
                reason: 'VALIDATION_FAILED',
                errorMessage: 'field missing',
                enqueuedAt: '2026-05-21T00:00:00Z',
                retryCount: 0,
            },
        ];
        const deps = makeDeps({ activityService: makeActivityServiceWithDlq(records) });
        const res = createStubResponse();
        await handleActivityDlq(makeReq(), res, deps);
        expect(res.calls.writeHead.status).toBe(200);
        const body = JSON.parse(res.calls.body);
        expect(body.records).toHaveLength(1);
        expect(body.records[0].eventName).toBe('activity.recorded');
        expect(body.records[0].reason).toBe('VALIDATION_FAILED');
        expect(body.records[0]).toHaveProperty('payload');
    });

    test('returns 503 when activityService is null', async () => {
        const deps = makeDeps({ activityService: null });
        const res = createStubResponse();
        await handleActivityDlq(makeReq(), res, deps);
        expect(res.calls.writeHead.status).toBe(503);
        expect(JSON.parse(res.calls.body).error.code).toBe('SERVICE_UNAVAILABLE');
    });

    test('returns 503 when activityService lacks getDlqManager', async () => {
        // Plain historyStore-only service (no DLQ wired).
        const deps = makeDeps({
            activityService: { historyStore: { list: jest.fn(async () => []) } },
        });
        const res = createStubResponse();
        await handleActivityDlq(makeReq(), res, deps);
        expect(res.calls.writeHead.status).toBe(503);
        expect(JSON.parse(res.calls.body).error.code).toBe('SERVICE_UNAVAILABLE');
    });

    test('returns 500 when dlqManager.list() throws', async () => {
        const activityService = {
            historyStore: { list: jest.fn(async () => []) },
            getDlqManager: jest.fn(() => ({
                list: jest.fn(async () => { throw new Error('store exploded'); }),
                append: jest.fn(async () => {}),
            })),
        };
        const deps = makeDeps({ activityService });
        const res = createStubResponse();
        await handleActivityDlq(makeReq(), res, deps);
        expect(res.calls.writeHead.status).toBe(500);
        expect(JSON.parse(res.calls.body).error.code).toBe('INTERNAL_ERROR');
    });

    test('matchApiRoute routes GET /api/activity/dlq to activity-dlq kind', () => {
        expect(matchApiRoute('GET', '/api/activity/dlq')).toEqual({ kind: 'activity-dlq' });
    });

    test('GET /api/activity/dlq does NOT match activity-history', () => {
        // Regression guard: dlq must not accidentally match the /history suffix check.
        const match = matchApiRoute('GET', '/api/activity/dlq');
        expect(match).not.toBeNull();
        expect(match.kind).toBe('activity-dlq');
        expect(match.kind).not.toBe('activity-history');
    });
});
