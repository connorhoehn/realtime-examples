'use strict';
// test/realtime-fanout/api-routes-capability-flags-live.test.js
//
// Tests for the live-update additions to the capability + feature-flag HTTP
// surface (un-betas useCapability / useFeatureFlag):
//
//   1. matchApiRoute('GET', '/api/feature-flags')      → feature-flags-list
//   2. handleFeatureFlagsList  → { flags: [...] } snapshot (shape match)
//   3. handleCapabilityQuery   → ENABLED_SERVICES static-service fallback
//      (name matches an enabled service, no CRD config → enabled:true)
//
// The existing per-flag (/:name) + per-channel capability tests live in
// api-routes-feature-flag.test.js + api-routes-capability.test.js; this file
// only exercises the new behaviour so it doesn't disturb those baselines.

const { EventEmitter } = require('events');
const {
    matchApiRoute,
    handleCapabilityQuery,
    handleFeatureFlagsList,
} = require('../../src/realtime-fanout/api-routes');
const { InMemoryFeatureFlagStore } = require('../../src/feature-flags/InMemoryFeatureFlagStore');

function silentLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function createStubResponse() {
    const calls = { writeHead: null, body: null };
    const res = {
        calls,
        headersSent: false,
        writeHead(status, headers) { calls.writeHead = { status, headers }; res.headersSent = true; },
        end(body) { calls.body = body; },
        setHeader() {},
    };
    return res;
}

function makeReq(opts = {}) {
    const req = new EventEmitter();
    req.url = opts.url || '/api/capabilities';
    req.method = opts.method || 'GET';
    req.headers = opts.headers || {};
    process.nextTick(() => req.emit('end'));
    return req;
}

function makeDeps(extra = {}) {
    return {
        messageRouter: null,
        presenceService: null,
        chatService: null,
        activityService: null,
        logger: silentLogger(),
        ...extra,
    };
}

function parseBody(res) { return JSON.parse(res.calls.body); }

// ─── matchApiRoute — feature-flags-list (bare path) ───────────────────

describe('matchApiRoute — feature-flags-list', () => {
    it('GET /api/feature-flags → feature-flags-list kind', () => {
        expect(matchApiRoute('GET', '/api/feature-flags')).toEqual({ kind: 'feature-flags-list' });
    });

    it('GET /api/feature-flags/:name still resolves the per-flag route', () => {
        expect(matchApiRoute('GET', '/api/feature-flags/myflag')).toEqual({
            kind: 'feature-flag-query',
            name: 'myflag',
        });
    });

    it('POST /api/feature-flags → null (wrong method)', () => {
        expect(matchApiRoute('POST', '/api/feature-flags')).toBeNull();
    });
});

// ─── handleFeatureFlagsList ───────────────────────────────────────────

describe('handleFeatureFlagsList', () => {
    it('returns the full store snapshot under { flags: [...] }', async () => {
        const store = new InMemoryFeatureFlagStore();
        store.set('new-ui', { enabled: true, variant: 'b', metadata: { rollout: 50 } });
        store.set('legacy', { enabled: false });

        const res = createStubResponse();
        await handleFeatureFlagsList(makeReq({ url: '/api/feature-flags' }), res, makeDeps({ featureFlags: store }));

        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.flags).toEqual(
            expect.arrayContaining([
                { name: 'new-ui', enabled: true, variant: 'b', metadata: { rollout: 50 } },
                { name: 'legacy', enabled: false },
            ]),
        );
        expect(body.flags).toHaveLength(2);
    });

    it('absent store → { flags: [] }', async () => {
        const res = createStubResponse();
        await handleFeatureFlagsList(makeReq(), res, makeDeps({ featureFlags: null }));
        expect(res.calls.writeHead.status).toBe(200);
        expect(parseBody(res)).toEqual({ flags: [] });
    });

    it('non-listable store → { flags: [] }', async () => {
        const res = createStubResponse();
        const store = { evaluate: async () => null }; // no list()
        await handleFeatureFlagsList(makeReq(), res, makeDeps({ featureFlags: store }));
        expect(parseBody(res)).toEqual({ flags: [] });
    });
});

// ─── handleCapabilityQuery — ENABLED_SERVICES fallback ────────────────

describe('handleCapabilityQuery — static-service fallback', () => {
    it('name matches an enabled service, no CRD config → enabled:true', async () => {
        const res = createStubResponse();
        await handleCapabilityQuery(
            makeReq({ url: '/api/capabilities?name=chat' }),
            res,
            makeDeps({ enabledServices: ['chat', 'presence', 'cursor'] }),
        );
        expect(res.calls.writeHead.status).toBe(200);
        const body = parseBody(res);
        expect(body.enabled).toBe(true);
        expect(body.name).toBe('chat');
        expect(body.source).toBe('enabled-services');
    });

    it('name NOT in enabled services → enabled:false, no-config-registered', async () => {
        const res = createStubResponse();
        await handleCapabilityQuery(
            makeReq({ url: '/api/capabilities?name=video' }),
            res,
            makeDeps({ enabledServices: ['chat', 'presence'] }),
        );
        const body = parseBody(res);
        expect(body.enabled).toBe(false);
        expect(body.reason).toBe('no-config-registered');
    });

    it('without enabledServices dep → legacy behaviour preserved (enabled:false)', async () => {
        const res = createStubResponse();
        await handleCapabilityQuery(makeReq({ url: '/api/capabilities?name=chat' }), res, makeDeps());
        const body = parseBody(res);
        expect(body.enabled).toBe(false);
        expect(body.reason).toBe('no-config-registered');
    });

    it('CRD channel config still takes precedence over static fallback', async () => {
        const router = {
            getChannelConfig: jest.fn((ch) => (ch === 'chat:foo'
                ? { enabled: true, eventBundle: 'chat@1.0.0', permissions: {} }
                : null)),
        };
        const res = createStubResponse();
        await handleCapabilityQuery(
            makeReq({ url: '/api/capabilities?name=chat&channel=chat%3Afoo' }),
            res,
            makeDeps({ messageRouter: router, enabledServices: ['chat'] }),
        );
        const body = parseBody(res);
        expect(body.enabled).toBe(true);
        expect(body.bundle).toBe('chat@1.0.0'); // came from CRD path, not static fallback
        expect(body.source).toBeUndefined();
    });
});
