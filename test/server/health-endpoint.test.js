// test/server/health-endpoint.test.js
/**
 * Unit tests for the /health HTTP handler logic.
 *
 * Since server.js doesn't export the DistributedWebSocketServer class and
 * instantiates on require, we test the handler logic by recreating it as a
 * standalone function with the same shape. This validates the contract and
 * response structure without needing a live server.
 *
 * As of the @connorhoehn/service-runtime adoption (this file), the gateway
 * emits the platform-wide health body shape:
 *   { service, version, status: 'healthy'|'unhealthy'|'degraded',
 *     checks: HealthCheckReport[], timestamp }
 * Per-check gateway specifics (nodeId, uptime, connections, enabledServices,
 * memoryUsage) ride along inside the redis check's `details`.
 *
 * Covers:
 *   1. Healthy case (redis connected) → 200 + status: 'healthy'
 *   2. Unhealthy case (redis disconnected) → 503 + status: 'unhealthy'
 *   3. Response shape includes all required top-level fields
 *   4. Per-check details still expose gateway-specific context
 *   5. Content-Type header is application/json
 */

const { makeHealthHandler } = require('@connorhoehn/service-runtime');

const config = {
    server: {
        enabledServices: ['chat', 'presence', 'cursor', 'reaction', 'crdt']
    }
};

/**
 * Standalone re-implementation of DistributedWebSocketServer.handleHealthCheck
 * post-service-runtime adoption. Mirrors src/server.js exactly so the contract
 * is exercised without needing to boot the whole server.
 */
function makeHandler(context) {
    let cached;
    return async function handleHealthCheck(req, res) {
        if (!cached) {
            cached = makeHealthHandler({
                service: 'gateway',
                version: process.env.SERVICE_VERSION || '0.1.0',
                checks: [
                    {
                        name: 'redis',
                        check: async () => {
                            const ok = context.redisConnected === true;
                            return {
                                ok,
                                details: {
                                    redis: ok ? 'connected' : 'disconnected',
                                    nodeId: context.nodeManager?.nodeId,
                                    websocket: 'running',
                                    uptime: process.uptime(),
                                    connections: context.connections.size,
                                    enabledServices: config.server.enabledServices,
                                    memoryUsage: process.memoryUsage(),
                                },
                            };
                        },
                    },
                ],
            });
        }
        const adapter = {
            status(code) { this._code = code; return this; },
            json(body) {
                res.writeHead(this._code || 200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(body, null, 2));
                return this;
            },
        };
        await cached(req, adapter);
    };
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

describe('GET /health', () => {
    let context;

    beforeEach(() => {
        context = {
            connections: new Set(),
            redisConnected: true,
            nodeManager: { nodeId: 'test-node-1' }
        };
    });

    test('returns 200 with status: "healthy" when redis is connected', async () => {
        context.redisConnected = true;

        const handler = makeHandler(context);
        const req = {};
        const res = createStubResponse();

        await handler(req, res);

        expect(res.calls.writeHead).toEqual({
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });

        const body = JSON.parse(res.calls.body);
        expect(body.status).toBe('healthy');
        expect(body.service).toBe('gateway');
        expect(Array.isArray(body.checks)).toBe(true);
        const redisCheck = body.checks.find((c) => c.name === 'redis');
        expect(redisCheck).toBeDefined();
        expect(redisCheck.ok).toBe(true);
        expect(redisCheck.details.redis).toBe('connected');
        expect(body).toHaveProperty('timestamp');
    });

    test('returns 503 with status: "unhealthy" when redis is disconnected', async () => {
        context.redisConnected = false;

        const handler = makeHandler(context);
        const req = {};
        const res = createStubResponse();

        await handler(req, res);

        expect(res.calls.writeHead).toEqual({
            status: 503,
            headers: { 'Content-Type': 'application/json' },
        });

        const body = JSON.parse(res.calls.body);
        expect(body.status).toBe('unhealthy');
        const redisCheck = body.checks.find((c) => c.name === 'redis');
        expect(redisCheck.ok).toBe(false);
        expect(redisCheck.details.redis).toBe('disconnected');
    });

    test('response includes all expected top-level + per-check fields', async () => {
        context.redisConnected = true;
        context.connections.add('client-1');
        context.connections.add('client-2');

        const handler = makeHandler(context);
        const req = {};
        const res = createStubResponse();

        await handler(req, res);

        const body = JSON.parse(res.calls.body);

        // Required top-level fields per platform-wide contract
        expect(body).toHaveProperty('service');
        expect(body).toHaveProperty('version');
        expect(body).toHaveProperty('status');
        expect(body).toHaveProperty('checks');
        expect(body).toHaveProperty('timestamp');

        // Per-check gateway specifics ride inside redis.details
        const redisCheck = body.checks.find((c) => c.name === 'redis');
        expect(redisCheck.details.nodeId).toBe('test-node-1');
        expect(redisCheck.details.websocket).toBe('running');
        expect(typeof redisCheck.details.uptime).toBe('number');
        expect(redisCheck.details.connections).toBe(2);
        expect(Array.isArray(redisCheck.details.enabledServices)).toBe(true);
        expect(typeof redisCheck.details.memoryUsage).toBe('object');

        // Type checks on top-level fields
        expect(typeof body.timestamp).toBe('string');
        expect(typeof redisCheck.durationMs).toBe('number');
    });

    test('response has Content-Type: application/json', async () => {
        const handler = makeHandler(context);
        const req = {};
        const res = createStubResponse();

        await handler(req, res);

        expect(res.calls.writeHead.headers['Content-Type']).toBe('application/json');
    });
});
