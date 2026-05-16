// test/server/cluster-info-endpoint.test.js
//
// Unit tests for the GET /cluster HTTP handler (handleClusterInfo).
//
// handleClusterInfo delegates to nodeManager.getClusterInfo() when
// available, and falls back to a minimal single-node stub when it is null.
// Mirrors the pattern from test/server/stats-endpoint.test.js.

'use strict';

// ─── Standalone re-implementation of handleClusterInfo ───────────────────────
// Mirrors src/server.ts:1065-1074 exactly.

async function handleClusterInfo(context, req, res) {
    const clusterInfo = await context.nodeManager?.getClusterInfo() || {
        nodes: [],
        totalNodes: 1,
        totalConnections: context.connections.size,
    };

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(clusterInfo, null, 2));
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

function makeContext({ nodeManager = null, connections = new Set() } = {}) {
    return { nodeManager, connections };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('GET /cluster', () => {
    test('returns 200 with Content-Type application/json', async () => {
        const res = createStubResponse();
        await handleClusterInfo(makeContext(), {}, res);

        expect(res.calls.writeHead.status).toBe(200);
        expect(res.calls.writeHead.headers['Content-Type']).toBe('application/json');
    });

    test('response body is valid JSON', async () => {
        const res = createStubResponse();
        await handleClusterInfo(makeContext(), {}, res);

        expect(() => JSON.parse(res.calls.body)).not.toThrow();
    });

    test('falls back to single-node stub when nodeManager is null', async () => {
        const connections = new Set(['c-1', 'c-2']);
        const res = createStubResponse();
        await handleClusterInfo(makeContext({ nodeManager: null, connections }), {}, res);

        const body = JSON.parse(res.calls.body);
        expect(body.nodes).toEqual([]);
        expect(body.totalNodes).toBe(1);
        expect(body.totalConnections).toBe(2);
    });

    test('totalConnections in fallback reflects the connections Set size', async () => {
        const connections = new Set(['a', 'b', 'c', 'd', 'e']);
        const res = createStubResponse();
        await handleClusterInfo(makeContext({ nodeManager: null, connections }), {}, res);

        expect(JSON.parse(res.calls.body).totalConnections).toBe(5);
    });

    test('delegates to nodeManager.getClusterInfo() when available', async () => {
        const clusterData = {
            nodes: [{ nodeId: 'n-1', connections: 3 }, { nodeId: 'n-2', connections: 7 }],
            totalNodes: 2,
            totalConnections: 10,
        };
        const nodeManager = { getClusterInfo: async () => clusterData };
        const res = createStubResponse();
        await handleClusterInfo(makeContext({ nodeManager }), {}, res);

        expect(JSON.parse(res.calls.body)).toEqual(clusterData);
    });

    test('falls back to stub when nodeManager.getClusterInfo() returns null', async () => {
        const connections = new Set(['x']);
        const nodeManager = { getClusterInfo: async () => null };
        const res = createStubResponse();
        await handleClusterInfo(makeContext({ nodeManager, connections }), {}, res);

        const body = JSON.parse(res.calls.body);
        expect(body.totalNodes).toBe(1);
        expect(body.totalConnections).toBe(1);
    });

    test('falls back to stub when nodeManager.getClusterInfo() returns undefined', async () => {
        const nodeManager = { getClusterInfo: async () => undefined };
        const res = createStubResponse();
        await handleClusterInfo(makeContext({ nodeManager }), {}, res);

        const body = JSON.parse(res.calls.body);
        expect(body.totalNodes).toBe(1);
        expect(Array.isArray(body.nodes)).toBe(true);
    });
});
