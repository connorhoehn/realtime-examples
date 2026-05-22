'use strict';
// test/realtime-fanout/api-routes-capability.test.js
//
// Tests for GET /api/capabilities — handleCapabilityQuery + matchApiRoute
// extension. Added for M3 Blocker 3 (capability discovery endpoint).

const { EventEmitter } = require('events');
const {
    matchApiRoute,
    handleCapabilityQuery,
    _internal,
} = require('../../src/realtime-fanout/api-routes');

// ─── Helpers ──────────────────────────────────────────────────────────

function silentLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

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
        setHeader() {},
    };
    return res;
}

function makeReq(opts = {}) {
    const req = new EventEmitter();
    req.url     = opts.url     || '/api/capabilities';
    req.method  = opts.method  || 'GET';
    req.headers = opts.headers || {};
    process.nextTick(() => req.emit('end'));
    return req;
}

function makeDeps(opts = {}) {
    return {
        messageRouter: opts.messageRouter ?? null,
        presenceService: null,
        chatService: null,
        activityService: null,
        logger: silentLogger(),
        ...opts.extra,
    };
}

function makeRouterWithConfig(configsByChannel = {}) {
    return {
        sendToChannel: jest.fn(),
        getChannelClients: jest.fn().mockReturnValue([]),
        getChannelConfig: jest.fn((channel) => configsByChannel[channel] ?? null),
    };
}

function parseBody(res) {
    return JSON.parse(res.calls.body);
}

// ─── matchApiRoute — capability-query ─────────────────────────────────

describe('matchApiRoute — capability-query', () => {
    it('GET /api/capabilities → capability-query kind', () => {
        expect(matchApiRoute('GET', '/api/capabilities')).toEqual({ kind: 'capability-query' });
    });

    it('POST /api/capabilities → null (wrong method)', () => {
        expect(matchApiRoute('POST', '/api/capabilities')).toBeNull();
    });

    it('GET /api/capabilities/extra → null (wrong path)', () => {
        // '/api/capabilities/extra' does not match the exact check
        expect(matchApiRoute('GET', '/api/capabilities/extra')).toBeNull();
    });

    it('activity-dlq still matched before capability', () => {
        expect(matchApiRoute('GET', '/api/activity/dlq')).toEqual({ kind: 'activity-dlq' });
    });
});

// ─── handleCapabilityQuery ────────────────────────────────────────────

describe('handleCapabilityQuery', () => {
    it('missing name param → 400', async () => {
        const req = makeReq({ url: '/api/capabilities' });
        const res = createStubResponse();
        await handleCapabilityQuery(req, res, makeDeps());
        expect(res.calls.writeHead.status).toBe(400);
        expect(parseBody(res).error.code).toBe('BAD_REQUEST');
    });

    it('name param present, no config registered → 200 enabled:false', async () => {
        const req = makeReq({ url: '/api/capabilities?name=chat' });
        const res = createStubResponse();
        const router = makeRouterWithConfig(); // all configs null
        await handleCapabilityQuery(req, res, makeDeps({ messageRouter: router }));
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.enabled).toBe(false);
        expect(body.name).toBe('chat');
        expect(body.reason).toBe('no-config-registered');
    });

    it('name + channel, config bundle matches → 200 enabled:true', async () => {
        const req = makeReq({ url: '/api/capabilities?name=chat&channel=chat%3Afoo' });
        const res = createStubResponse();
        const router = makeRouterWithConfig({
            'chat:foo': { enabled: true, eventBundle: 'chat@1.0.0', permissions: {} },
        });
        await handleCapabilityQuery(req, res, makeDeps({ messageRouter: router }));
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.enabled).toBe(true);
        expect(body.name).toBe('chat');
        expect(body.channel).toBe('chat:foo');
        expect(body.bundle).toBe('chat@1.0.0');
    });

    it('bundle name mismatch → enabled:false', async () => {
        const req = makeReq({ url: '/api/capabilities?name=presence&channel=chat%3Afoo' });
        const res = createStubResponse();
        const router = makeRouterWithConfig({
            'chat:foo': { enabled: true, eventBundle: 'chat@1.0.0', permissions: {} },
        });
        await handleCapabilityQuery(req, res, makeDeps({ messageRouter: router }));
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.enabled).toBe(false);
    });

    it('config exists but enabled=false → enabled:false in response', async () => {
        const req = makeReq({ url: '/api/capabilities?name=chat&channel=chat%3Afoo' });
        const res = createStubResponse();
        const router = makeRouterWithConfig({
            'chat:foo': { enabled: false, eventBundle: 'chat@1.0.0', permissions: {} },
        });
        await handleCapabilityQuery(req, res, makeDeps({ messageRouter: router }));
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.enabled).toBe(false);
    });

    it('no channel param → no config lookup, returns enabled:false', async () => {
        const req = makeReq({ url: '/api/capabilities?name=chat' });
        const res = createStubResponse();
        const router = makeRouterWithConfig({
            // router has configs but we queried without channel
            'chat:foo': { enabled: true, eventBundle: 'chat@1.0.0', permissions: {} },
        });
        await handleCapabilityQuery(req, res, makeDeps({ messageRouter: router }));
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.enabled).toBe(false);
        expect(body.reason).toBe('no-config-registered');
    });

    it('no messageRouter → enabled:false with reason', async () => {
        const req = makeReq({ url: '/api/capabilities?name=chat&channel=chat%3Afoo' });
        const res = createStubResponse();
        await handleCapabilityQuery(req, res, makeDeps({ messageRouter: null }));
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.enabled).toBe(false);
        expect(body.reason).toBe('no-config-registered');
    });

    it('config without eventBundle → enabled:false', async () => {
        const req = makeReq({ url: '/api/capabilities?name=chat&channel=chat%3Afoo' });
        const res = createStubResponse();
        const router = makeRouterWithConfig({
            'chat:foo': { enabled: true, permissions: {} }, // no eventBundle
        });
        await handleCapabilityQuery(req, res, makeDeps({ messageRouter: router }));
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.enabled).toBe(false);
    });
});
