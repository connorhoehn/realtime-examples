'use strict';
// test/realtime-fanout/api-routes-feature-flag.test.js
//
// Tests for GET /api/feature-flags/:name — handleFeatureFlagQuery + matchApiRoute
// extension. Added to power realtime-modules' useFeatureFlag hook.

const { EventEmitter } = require('events');
const {
    matchApiRoute,
    handleFeatureFlagQuery,
} = require('../../src/realtime-fanout/api-routes');
const { InMemoryFeatureFlagStore } = require('../../src/feature-flags/InMemoryFeatureFlagStore');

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
    req.url = opts.url || '/api/feature-flags/test-flag';
    req.method = opts.method || 'GET';
    req.headers = opts.headers || {};
    process.nextTick(() => req.emit('end'));
    return req;
}

function makeDeps(opts = {}) {
    return {
        messageRouter: null,
        presenceService: null,
        chatService: null,
        activityService: null,
        logger: silentLogger(),
        featureFlags: opts.featureFlags ?? null,
    };
}

function parseBody(res) {
    return JSON.parse(res.calls.body);
}

// ─── matchApiRoute — feature-flag-query ───────────────────────────────

describe('matchApiRoute — feature-flag-query', () => {
    it('GET /api/feature-flags/myflag → feature-flag-query kind with name', () => {
        expect(matchApiRoute('GET', '/api/feature-flags/myflag')).toEqual({
            kind: 'feature-flag-query',
            name: 'myflag',
        });
    });

    it('GET /api/feature-flags/encoded%3Aflag → decodes name', () => {
        const result = matchApiRoute('GET', '/api/feature-flags/encoded%3Aflag');
        expect(result).toEqual({ kind: 'feature-flag-query', name: 'encoded:flag' });
    });

    it('POST /api/feature-flags/myflag → null (wrong method)', () => {
        expect(matchApiRoute('POST', '/api/feature-flags/myflag')).toBeNull();
    });

    it('GET /api/feature-flags/ (trailing slash, no name) → malformed', () => {
        expect(matchApiRoute('GET', '/api/feature-flags/')).toEqual({ kind: 'malformed' });
    });

    it('does not interfere with /api/capabilities route', () => {
        expect(matchApiRoute('GET', '/api/capabilities')).toEqual({ kind: 'capability-query' });
    });

    it('does not interfere with /api/activity/dlq', () => {
        expect(matchApiRoute('GET', '/api/activity/dlq')).toEqual({ kind: 'activity-dlq' });
    });
});

// ─── handleFeatureFlagQuery ───────────────────────────────────────────

describe('handleFeatureFlagQuery — no store wired', () => {
    it('returns 200 with enabled:false and reason when no store is configured', async () => {
        const req = makeReq();
        const res = createStubResponse();
        await handleFeatureFlagQuery(req, res, 'myflag', makeDeps());
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.name).toBe('myflag');
        expect(body.enabled).toBe(false);
        expect(body.reason).toBe('no-feature-flags-store');
    });
});

describe('handleFeatureFlagQuery — with InMemoryFeatureFlagStore', () => {
    it('returns 404 when flag is not in the store', async () => {
        const store = new InMemoryFeatureFlagStore();
        const req = makeReq({ url: '/api/feature-flags/missing' });
        const res = createStubResponse();
        await handleFeatureFlagQuery(req, res, 'missing', makeDeps({ featureFlags: store }));
        expect(res.calls.writeHead.status).toBe(404);
        const body = parseBody(res);
        expect(body.error).toBe('flag_not_found');
        expect(body.name).toBe('missing');
    });

    it('returns 200 with enabled:true for a seeded enabled flag', async () => {
        const store = new InMemoryFeatureFlagStore();
        store.set('myflag', { enabled: true });
        const req = makeReq({ url: '/api/feature-flags/myflag' });
        const res = createStubResponse();
        await handleFeatureFlagQuery(req, res, 'myflag', makeDeps({ featureFlags: store }));
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.name).toBe('myflag');
        expect(body.enabled).toBe(true);
        expect(body.variant).toBeUndefined();
        expect(body.metadata).toBeUndefined();
    });

    it('returns 200 with enabled:false for an explicitly disabled flag', async () => {
        const store = new InMemoryFeatureFlagStore();
        store.set('darkmode', { enabled: false });
        const req = makeReq({ url: '/api/feature-flags/darkmode' });
        const res = createStubResponse();
        await handleFeatureFlagQuery(req, res, 'darkmode', makeDeps({ featureFlags: store }));
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.enabled).toBe(false);
    });

    it('returns variant field when evaluation includes it', async () => {
        const store = new InMemoryFeatureFlagStore();
        store.set('experiment', { enabled: true, variant: 'v2' });
        const req = makeReq({ url: '/api/feature-flags/experiment' });
        const res = createStubResponse();
        await handleFeatureFlagQuery(req, res, 'experiment', makeDeps({ featureFlags: store }));
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.enabled).toBe(true);
        expect(body.variant).toBe('v2');
    });

    it('returns metadata field when evaluation includes it', async () => {
        const store = new InMemoryFeatureFlagStore();
        store.set('rollout', { enabled: true, metadata: { percentage: 50, tier: 'beta' } });
        const req = makeReq({ url: '/api/feature-flags/rollout' });
        const res = createStubResponse();
        await handleFeatureFlagQuery(req, res, 'rollout', makeDeps({ featureFlags: store }));
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.metadata).toEqual({ percentage: 50, tier: 'beta' });
    });

    it('passes x-user-id header to evaluate context (no error thrown)', async () => {
        const store = new InMemoryFeatureFlagStore();
        store.set('user-flag', { enabled: true });
        const req = makeReq({
            url: '/api/feature-flags/user-flag',
            headers: { 'x-user-id': 'user-123' },
        });
        const res = createStubResponse();
        await handleFeatureFlagQuery(req, res, 'user-flag', makeDeps({ featureFlags: store }));
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.enabled).toBe(true);
    });

    it('handles store evaluate() throwing → returns 500', async () => {
        const store = {
            evaluate: jest.fn().mockRejectedValue(new Error('store exploded')),
        };
        const req = makeReq({ url: '/api/feature-flags/boom' });
        const res = createStubResponse();
        await handleFeatureFlagQuery(req, res, 'boom', makeDeps({ featureFlags: store }));
        expect(res.calls.writeHead.status).toBe(500);
        const body = parseBody(res);
        expect(body.error.code).toBe('INTERNAL_ERROR');
    });
});

// ─── InMemoryFeatureFlagStore unit tests ──────────────────────────────

describe('InMemoryFeatureFlagStore', () => {
    it('evaluate returns null for unknown flag', async () => {
        const store = new InMemoryFeatureFlagStore();
        expect(await store.evaluate('unknown')).toBeNull();
    });

    it('evaluate returns the set evaluation', async () => {
        const store = new InMemoryFeatureFlagStore();
        store.set('f', { enabled: true, variant: 'a' });
        expect(await store.evaluate('f')).toEqual({ enabled: true, variant: 'a' });
    });

    it('delete removes the flag', async () => {
        const store = new InMemoryFeatureFlagStore();
        store.set('f', { enabled: true });
        store.delete('f');
        expect(await store.evaluate('f')).toBeNull();
    });

    it('list returns all flags as name+evaluation pairs', () => {
        const store = new InMemoryFeatureFlagStore();
        store.set('a', { enabled: true });
        store.set('b', { enabled: false, variant: 'x' });
        const list = store.list();
        expect(list).toHaveLength(2);
        expect(list.find((e) => e.name === 'a')).toMatchObject({ name: 'a', enabled: true });
        expect(list.find((e) => e.name === 'b')).toMatchObject({ name: 'b', enabled: false, variant: 'x' });
    });

    it('size reflects current flag count', () => {
        const store = new InMemoryFeatureFlagStore();
        expect(store.size()).toBe(0);
        store.set('x', { enabled: true });
        expect(store.size()).toBe(1);
        store.delete('x');
        expect(store.size()).toBe(0);
    });
});
