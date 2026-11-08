// test/realtime-fanout/api-routes-correlation-id.test.js
//
// Verifies that dispatchApiRoute establishes an AsyncLocalStorage request
// context and echoes X-Correlation-ID back to the caller.
//
// Two cases:
//   1. No incoming correlation ID → auto-generated UUID echoed in response.
//   2. Incoming X-Correlation-ID: my-id-123 → same value echoed + accessible
//      via getCorrelationId() inside the handler.

'use strict';

const { EventEmitter } = require('events');
const { matchApiRoute, dispatchApiRoute, _internal } = require('../../src/realtime-fanout/api-routes');
const { getCorrelationId } = require('@connorhoehn/service-runtime');

// ─── Helpers ──────────────────────────────────────────────────────────────

function makeReq(opts = {}) {
    const req = new EventEmitter();
    req.url = opts.url || '/api/presence/test-channel';
    req.method = opts.method || 'GET';
    req.headers = opts.headers || {};
    process.nextTick(() => {
        if (opts.body) {
            req.emit('data', Buffer.from(opts.body, 'utf8'));
        }
        req.emit('end');
    });
    return req;
}

function createStubResponse() {
    const headers = {};
    const calls = { writeHead: null, body: null };
    const res = {
        calls,
        headers,
        headersSent: false,
        setHeader(name, value) {
            headers[name.toLowerCase()] = value;
        },
        getHeader(name) {
            return headers[name.toLowerCase()];
        },
        writeHead(status, hdrs) {
            calls.writeHead = { status, headers: hdrs };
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
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    };
}

function makeDeps(overrides = {}) {
    return {
        messageRouter: {
            sendToChannel: jest.fn(async () => undefined),
            getChannelClients: jest.fn(() => []),
        },
        presenceService: {
            getChannelPresence: jest.fn(() => [{ userId: 'u1' }]),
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

// dispatchApiRoute delegates to the fail-closed service-auth guard, which 401s
// when SERVICE_AUTH_SECRET is set without a valid header and 503s when the
// secret is unset. Force the open dev posture by unsetting the secret AND
// setting the explicit SERVICE_AUTH_DEV_OPEN opt-in (the security fix requires
// the opt-in — a missing secret alone now fails closed).
let origSecret;
let origDevOpen;
beforeAll(() => {
    origSecret = process.env.SERVICE_AUTH_SECRET;
    origDevOpen = process.env.SERVICE_AUTH_DEV_OPEN;
    delete process.env.SERVICE_AUTH_SECRET;
    process.env.SERVICE_AUTH_DEV_OPEN = 'true';
});
afterAll(() => {
    if (origSecret !== undefined) {
        process.env.SERVICE_AUTH_SECRET = origSecret;
    }
    if (origDevOpen === undefined) delete process.env.SERVICE_AUTH_DEV_OPEN;
    else process.env.SERVICE_AUTH_DEV_OPEN = origDevOpen;
});

// Flush both the 'end' listener + any awaited async work inside the handler.
function drainReq() {
    return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

// ─── Tests ────────────────────────────────────────────────────────────────

describe('X-Correlation-ID propagation via dispatchApiRoute', () => {

    test('auto-generates X-Correlation-ID when none supplied', async () => {
        const req = makeReq({ url: '/api/presence/room-1' });
        const res = createStubResponse();
        const match = matchApiRoute('GET', '/api/presence/room-1');

        const promise = dispatchApiRoute(req, res, match, makeDeps());
        await drainReq();
        await promise;

        const echoed = res.headers['x-correlation-id'];
        expect(typeof echoed).toBe('string');
        expect(echoed.length).toBeGreaterThan(0);
        // UUID format — 8-4-4-4-12 hex segments separated by hyphens.
        expect(echoed).toMatch(/^[0-9a-f-]{32,}$/i);
    });

    test('echoes caller-supplied X-Correlation-ID unchanged', async () => {
        const suppliedId = 'my-id-123';
        const req = makeReq({
            url: '/api/presence/room-1',
            headers: { 'x-correlation-id': suppliedId },
        });
        const res = createStubResponse();
        const match = matchApiRoute('GET', '/api/presence/room-1');

        const promise = dispatchApiRoute(req, res, match, makeDeps());
        await drainReq();
        await promise;

        expect(res.headers['x-correlation-id']).toBe(suppliedId);
    });

    test('getCorrelationId() returns caller ID inside handler', async () => {
        const suppliedId = 'trace-abc-456';
        let capturedId = null;

        const deps = makeDeps({
            presenceService: {
                // Read the ALS value from inside a service call that the handler awaits.
                getChannelPresence: jest.fn(() => {
                    capturedId = getCorrelationId();
                    return [];
                }),
            },
        });

        const req = makeReq({
            url: '/api/presence/room-1',
            headers: { 'x-correlation-id': suppliedId },
        });
        const res = createStubResponse();
        const match = matchApiRoute('GET', '/api/presence/room-1');

        const promise = dispatchApiRoute(req, res, match, deps);
        await drainReq();
        await promise;

        expect(capturedId).toBe(suppliedId);
    });

    test('X-Correlation-ID is set before auth runs (present even on 401)', async () => {
        const suppliedId = 'pre-auth-id';
        // Set a secret so the missing auth header triggers 401.
        process.env.SERVICE_AUTH_SECRET = 'test-secret-padded-to-32-byte-minimum-0123';
        try {
            const req = makeReq({
                url: '/api/presence/room-1',
                headers: { 'x-correlation-id': suppliedId },
                // no SERVICE_AUTH header → will 401
            });
            const res = createStubResponse();
            const match = matchApiRoute('GET', '/api/presence/room-1');

            const promise = dispatchApiRoute(req, res, match, makeDeps());
            await drainReq();
            await promise;

            // Header must be echoed regardless of auth outcome.
            expect(res.headers['x-correlation-id']).toBe(suppliedId);
        } finally {
            delete process.env.SERVICE_AUTH_SECRET;
        }
    });

});
