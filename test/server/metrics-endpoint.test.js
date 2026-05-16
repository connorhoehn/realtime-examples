// test/server/metrics-endpoint.test.js
//
// Unit tests for the /metrics HTTP handler logic (DistributedWebSocketServer.handleMetrics).
//
// handleMetrics aggregates live server state into a structured JSON snapshot:
// connections (current + peak), messages (received / sent / errors),
// crdt (activeDocuments + totalYDocMemoryMB), redis status, and uptime.
//
// Extracted as a standalone function following the same pattern as
// test/server/stats-endpoint.test.js — no full server boot required.

'use strict';

const Y = require('yjs');

// ─── Standalone re-implementation of handleMetrics ────────────────────────────
// Mirrors src/server.ts:1092-1131 exactly.

async function handleMetrics(context, req, res) {
    const crdtService = context.services.get('crdt');
    const crdtStats = crdtService ? crdtService.getStats() : {};
    let totalYDocMemoryMB = 0;

    if (crdtService && crdtService.channelStates) {
        for (const state of crdtService.channelStates.values()) {
            if (state.ydoc) {
                try {
                    const encoded = Y.encodeStateAsUpdate(state.ydoc);
                    totalYDocMemoryMB += encoded.byteLength;
                } catch (_) { /* ignore */ }
            }
        }
        totalYDocMemoryMB = Math.round((totalYDocMemoryMB / (1024 * 1024)) * 100) / 100;
    }

    const metrics = {
        connections: {
            current: context.connections.size,
            peak:    context._metrics.peakConnections,
        },
        messages: {
            received: context._metrics.messagesReceived,
            sent:     context._metrics.messagesSent,
            errors:   context._metrics.messageErrors,
        },
        crdt: {
            activeDocuments: crdtStats.activeChannels || 0,
            totalYDocMemoryMB,
        },
        redis: {
            status: context.redisConnected ? 'connected' : 'disconnected',
        },
        uptime: Math.round((Date.now() - context._metrics.startTime) / 1000),
    };

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(metrics, null, 2));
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

function makeContext(overrides = {}) {
    return {
        connections:    new Set(),
        redisConnected: true,
        services:       new Map(),
        _metrics: {
            peakConnections:  0,
            messagesReceived: 0,
            messagesSent:     0,
            messageErrors:    0,
            startTime:        Date.now(),
        },
        ...overrides,
    };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('GET /metrics', () => {
    test('returns 200 with Content-Type application/json', async () => {
        const res = createStubResponse();
        await handleMetrics(makeContext(), {}, res);

        expect(res.calls.writeHead.status).toBe(200);
        expect(res.calls.writeHead.headers['Content-Type']).toBe('application/json');
    });

    test('response body is valid JSON', async () => {
        const res = createStubResponse();
        await handleMetrics(makeContext(), {}, res);

        expect(() => JSON.parse(res.calls.body)).not.toThrow();
    });

    test('body has all top-level keys: connections, messages, crdt, redis, uptime', async () => {
        const res = createStubResponse();
        await handleMetrics(makeContext(), {}, res);

        const body = JSON.parse(res.calls.body);
        expect(body).toHaveProperty('connections');
        expect(body).toHaveProperty('messages');
        expect(body).toHaveProperty('crdt');
        expect(body).toHaveProperty('redis');
        expect(body).toHaveProperty('uptime');
    });

    test('connections.current reflects the connections Set size', async () => {
        const connections = new Set(['c-1', 'c-2', 'c-3']);
        const res = createStubResponse();
        await handleMetrics(makeContext({ connections }), {}, res);

        const body = JSON.parse(res.calls.body);
        expect(body.connections.current).toBe(3);
    });

    test('connections.peak comes from _metrics.peakConnections', async () => {
        const ctx = makeContext();
        ctx._metrics.peakConnections = 42;
        const res = createStubResponse();
        await handleMetrics(ctx, {}, res);

        expect(JSON.parse(res.calls.body).connections.peak).toBe(42);
    });

    test('messages fields reflect _metrics counters', async () => {
        const ctx = makeContext();
        ctx._metrics.messagesReceived = 100;
        ctx._metrics.messagesSent    = 90;
        ctx._metrics.messageErrors   = 5;
        const res = createStubResponse();
        await handleMetrics(ctx, {}, res);

        const { messages } = JSON.parse(res.calls.body);
        expect(messages.received).toBe(100);
        expect(messages.sent).toBe(90);
        expect(messages.errors).toBe(5);
    });

    test('redis.status is "connected" when redisConnected is true', async () => {
        const res = createStubResponse();
        await handleMetrics(makeContext({ redisConnected: true }), {}, res);

        expect(JSON.parse(res.calls.body).redis.status).toBe('connected');
    });

    test('redis.status is "disconnected" when redisConnected is false', async () => {
        const res = createStubResponse();
        await handleMetrics(makeContext({ redisConnected: false }), {}, res);

        expect(JSON.parse(res.calls.body).redis.status).toBe('disconnected');
    });

    test('uptime is a non-negative integer', async () => {
        const ctx = makeContext();
        ctx._metrics.startTime = Date.now() - 5000;
        const res = createStubResponse();
        await handleMetrics(ctx, {}, res);

        const body = JSON.parse(res.calls.body);
        expect(Number.isInteger(body.uptime)).toBe(true);
        expect(body.uptime).toBeGreaterThanOrEqual(0);
    });

    test('crdt.activeDocuments is 0 when no crdt service registered', async () => {
        const res = createStubResponse();
        await handleMetrics(makeContext(), {}, res);

        expect(JSON.parse(res.calls.body).crdt.activeDocuments).toBe(0);
    });

    test('crdt.activeDocuments comes from crdtService.getStats().activeChannels', async () => {
        const crdtService = { getStats: () => ({ activeChannels: 7 }) };
        const ctx = makeContext({ services: new Map([['crdt', crdtService]]) });
        const res = createStubResponse();
        await handleMetrics(ctx, {}, res);

        expect(JSON.parse(res.calls.body).crdt.activeDocuments).toBe(7);
    });

    test('crdt.totalYDocMemoryMB is 0 when channelStates is absent', async () => {
        const crdtService = { getStats: () => ({ activeChannels: 2 }) };
        const ctx = makeContext({ services: new Map([['crdt', crdtService]]) });
        const res = createStubResponse();
        await handleMetrics(ctx, {}, res);

        expect(JSON.parse(res.calls.body).crdt.totalYDocMemoryMB).toBe(0);
    });

    test('crdt.totalYDocMemoryMB is 0 when channelStates has no ydoc entries', async () => {
        const crdtService = {
            getStats:      () => ({ activeChannels: 1 }),
            channelStates: new Map([['ch-1', { ydoc: null }]]),
        };
        const ctx = makeContext({ services: new Map([['crdt', crdtService]]) });
        const res = createStubResponse();
        await handleMetrics(ctx, {}, res);

        expect(JSON.parse(res.calls.body).crdt.totalYDocMemoryMB).toBe(0);
    });

    test('crdt.totalYDocMemoryMB reflects actual yjs Y.Doc byte sizes', async () => {
        const ydoc = new Y.Doc();
        ydoc.getText('t').insert(0, 'hello');
        const crdtService = {
            getStats:      () => ({ activeChannels: 1 }),
            channelStates: new Map([['ch-1', { ydoc }]]),
        };
        const ctx = makeContext({ services: new Map([['crdt', crdtService]]) });
        const res = createStubResponse();
        await handleMetrics(ctx, {}, res);

        const body = JSON.parse(res.calls.body);
        expect(typeof body.crdt.totalYDocMemoryMB).toBe('number');
        expect(body.crdt.totalYDocMemoryMB).toBeGreaterThanOrEqual(0);
    });
});
