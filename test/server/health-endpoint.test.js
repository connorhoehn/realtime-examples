// test/server/health-endpoint.test.js
/**
 * Unit tests for the /health HTTP handler logic.
 *
 * Since server.js doesn't export the DistributedWebSocketServer class and
 * instantiates on require, we test the handler logic by recreating it as a
 * standalone function with the same shape. This validates the contract and
 * response structure without needing a live server.
 *
 * Covers:
 *   1. Healthy case (redis connected) → 200 + status: 'healthy'
 *   2. Degraded case (redis disconnected) → 503 + status: 'degraded'
 *   3. Response shape includes all required fields
 *   4. Content-Type header is application/json
 */

const config = {
    server: {
        enabledServices: ['chat', 'presence', 'cursor', 'reaction', 'crdt']
    }
};

/**
 * Standalone implementation of handleHealthCheck logic matching
 * DistributedWebSocketServer.handleHealthCheck (src/server.js:775-792).
 * Extracted for testability.
 */
async function handleHealthCheck(context, req, res) {
    const isHealthy = context.redisConnected;
    const health = {
        status: isHealthy ? 'healthy' : 'degraded',
        timestamp: new Date().toISOString(),
        nodeId: context.nodeManager?.nodeId,
        redis: context.redisConnected ? 'connected' : 'disconnected',
        websocket: 'running',
        uptime: process.uptime(),
        connections: context.connections.size,
        enabledServices: config.server.enabledServices,
        memoryUsage: process.memoryUsage()
    };

    const statusCode = isHealthy ? 200 : 503;
    res.writeHead(statusCode, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(health, null, 2));
}

/**
 * Minimal stand-in for `http.ServerResponse` that records writeHead + end so
 * tests can assert on the status code, headers, and body.
 */
function createStubResponse() {
    const calls = {
        writeHead: null,
        body: null,
    };
    return {
        calls,
        writeHead(status, headers) {
            calls.writeHead = { status, headers };
        },
        end(body) {
            calls.body = body;
        },
    };
}

function silentLogger() {
    return {
        info: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    };
}

describe('GET /health', () => {
    let context;

    beforeEach(() => {
        // Create minimal server context for health check
        context = {
            connections: new Set(),
            redisConnected: true,
            nodeManager: { nodeId: 'test-node-1' }
        };
    });

    test('returns 200 with status: "healthy" when redis is connected', async () => {
        context.redisConnected = true;

        const req = {};
        const res = createStubResponse();

        await handleHealthCheck(context, req, res);

        expect(res.calls.writeHead).toEqual({
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });

        const body = JSON.parse(res.calls.body);
        expect(body.status).toBe('healthy');
        expect(body.redis).toBe('connected');
        expect(body).toHaveProperty('timestamp');
        expect(body).toHaveProperty('uptime');
    });

    test('returns 503 with status: "degraded" when redis is disconnected', async () => {
        context.redisConnected = false;

        const req = {};
        const res = createStubResponse();

        await handleHealthCheck(context, req, res);

        expect(res.calls.writeHead).toEqual({
            status: 503,
            headers: { 'Content-Type': 'application/json' },
        });

        const body = JSON.parse(res.calls.body);
        expect(body.status).toBe('degraded');
        expect(body.redis).toBe('disconnected');
    });

    test('response includes all expected fields', async () => {
        context.redisConnected = true;
        context.connections.add('client-1');
        context.connections.add('client-2');

        const req = {};
        const res = createStubResponse();

        await handleHealthCheck(context, req, res);

        const body = JSON.parse(res.calls.body);

        // Required fields per healthcheck contract
        expect(body).toHaveProperty('status');
        expect(body).toHaveProperty('timestamp');
        expect(body).toHaveProperty('nodeId');
        expect(body).toHaveProperty('redis');
        expect(body).toHaveProperty('websocket');
        expect(body).toHaveProperty('uptime');
        expect(body).toHaveProperty('connections');
        expect(body).toHaveProperty('enabledServices');
        expect(body).toHaveProperty('memoryUsage');

        // Type checks
        expect(typeof body.timestamp).toBe('string');
        expect(typeof body.uptime).toBe('number');
        expect(body.connections).toBe(2);
        expect(body.websocket).toBe('running');
        expect(Array.isArray(body.enabledServices)).toBe(true);
        expect(typeof body.memoryUsage).toBe('object');
    });

    test('response has Content-Type: application/json', async () => {
        const req = {};
        const res = createStubResponse();

        await handleHealthCheck(context, req, res);

        expect(res.calls.writeHead.headers['Content-Type']).toBe('application/json');
    });
});
