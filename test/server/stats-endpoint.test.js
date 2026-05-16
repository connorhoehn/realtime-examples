// test/server/stats-endpoint.test.js
//
// Unit tests for the /stats HTTP handler logic (DistributedWebSocketServer.handleStats).
//
// handleStats is pure: it reads messageRouter.getStats() and iterates over the
// services Map, collecting getStats() from services that expose it. No Redis,
// no network calls needed.
//
// The handler is extracted as a standalone function mirroring its implementation
// (same approach as test/server/health-endpoint.test.js), so no full server boot
// is required.

'use strict';

// ─── Standalone re-implementation of handleStats ──────────────────────────────
// Mirrors src/server.ts:1076-1090 exactly.

async function handleStats(context, req, res) {
    const stats = {
        node: context.messageRouter?.getStats() || {},
        services: {},
    };

    for (const [serviceName, service] of context.services) {
        if (service.getStats) {
            stats.services[serviceName] = service.getStats();
        }
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(stats, null, 2));
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function createStubResponse() {
    const calls = { writeHead: null, body: null };
    return {
        calls,
        writeHead(status, headers) { calls.writeHead = { status, headers }; },
        end(body) { calls.body = body; },
    };
}

function makeContext({ messageRouter = null, services = new Map() } = {}) {
    return { messageRouter, services };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('GET /stats', () => {
    test('returns 200 with Content-Type: application/json', async () => {
        const res = createStubResponse();
        await handleStats(makeContext(), {}, res);

        expect(res.calls.writeHead.status).toBe(200);
        expect(res.calls.writeHead.headers['Content-Type']).toBe('application/json');
    });

    test('body has node and services keys', async () => {
        const res = createStubResponse();
        await handleStats(makeContext(), {}, res);

        const body = JSON.parse(res.calls.body);
        expect(body).toHaveProperty('node');
        expect(body).toHaveProperty('services');
    });

    test('node key contains messageRouter.getStats() result', async () => {
        const messageRouter = { getStats: () => ({ queued: 3, processed: 42 }) };
        const res = createStubResponse();
        await handleStats(makeContext({ messageRouter }), {}, res);

        const body = JSON.parse(res.calls.body);
        expect(body.node).toEqual({ queued: 3, processed: 42 });
    });

    test('node key is {} when messageRouter is null', async () => {
        const res = createStubResponse();
        await handleStats(makeContext({ messageRouter: null }), {}, res);

        const body = JSON.parse(res.calls.body);
        expect(body.node).toEqual({});
    });

    test('services with getStats() are included', async () => {
        const services = new Map([
            ['chat',     { getStats: () => ({ rooms: 5 }) }],
            ['presence', { getStats: () => ({ online: 12 }) }],
        ]);
        const res = createStubResponse();
        await handleStats(makeContext({ services }), {}, res);

        const body = JSON.parse(res.calls.body);
        expect(body.services.chat).toEqual({ rooms: 5 });
        expect(body.services.presence).toEqual({ online: 12 });
    });

    test('services without getStats() are excluded from output', async () => {
        const services = new Map([
            ['chat',   { getStats: () => ({ rooms: 1 }) }],
            ['cursor', {}],  // no getStats
        ]);
        const res = createStubResponse();
        await handleStats(makeContext({ services }), {}, res);

        const body = JSON.parse(res.calls.body);
        expect(body.services).toHaveProperty('chat');
        expect(body.services).not.toHaveProperty('cursor');
    });

    test('services object is empty when no services expose getStats()', async () => {
        const services = new Map([['crdt', {}], ['reaction', {}]]);
        const res = createStubResponse();
        await handleStats(makeContext({ services }), {}, res);

        const body = JSON.parse(res.calls.body);
        expect(body.services).toEqual({});
    });

    test('node and services are included together in one response', async () => {
        const messageRouter = { getStats: () => ({ in: 7 }) };
        const services = new Map([['chat', { getStats: () => ({ rooms: 2 }) }]]);
        const res = createStubResponse();
        await handleStats(makeContext({ messageRouter, services }), {}, res);

        const body = JSON.parse(res.calls.body);
        expect(body.node).toEqual({ in: 7 });
        expect(body.services.chat).toEqual({ rooms: 2 });
    });

    test('response body is valid JSON', async () => {
        const res = createStubResponse();
        await handleStats(makeContext(), {}, res);

        expect(() => JSON.parse(res.calls.body)).not.toThrow();
    });
});
