// test/server/require-service-auth.test.js
/**
 * Unit tests for src/middleware/require-service-auth.ts.
 *
 * The helper is a thin raw-http wrapper around
 * `@connorhoehn/service-runtime#verifyEnvelope`. Tests exercise the five
 * paths the operator cares about:
 *
 *   1. Valid signature      → accept (returns true, no response written)
 *   2. Missing header in prod with secret → 401 unauthorized
 *   3. Bad signature        → 401 unauthorized
 *   4. Unknown serviceId    → 401 unauthorized
 *   5. Dev with no secret   → accept + warning log
 *
 * Plus the production guardrail (no secret + NODE_ENV=production → 503) and
 * the dev-no-secret warning side-effect.
 *
 * All cases drive the helper with a stub req/res (no Node http server)
 * because the helper is shape-driven, not transport-coupled.
 */

const { requireServiceAuth } = require('../../src/middleware/require-service-auth');
const { signEnvelope, SERVICE_AUTH_HEADER } = require('@connorhoehn/service-runtime');

const SECRET = 'test-secret-do-not-use-in-prod';

function createStubReq({ headers = {}, url = '/internal/postmortem', body = '' } = {}) {
    // Lowercase header names — Node normalises req.headers this way.
    const lowered = {};
    for (const [k, v] of Object.entries(headers)) lowered[k.toLowerCase()] = v;
    return {
        url,
        method: 'GET',
        headers: lowered,
        // The helper reads via opts.readBody seam in tests; this body is here
        // only so the stub looks like a real IncomingMessage to handlers that
        // peek at it.
        _testBody: body,
    };
}

function createStubRes() {
    const calls = { writeHead: null, body: null };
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
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

describe('requireServiceAuth', () => {
    test('valid signature → accepted, no response written, serviceContext attached', async () => {
        const body = '';
        const header = signEnvelope(body, { secret: SECRET, serviceId: 'orchestrator' });
        const req = createStubReq({ headers: { [SERVICE_AUTH_HEADER]: header } });
        const res = createStubRes();

        const ok = await requireServiceAuth(req, res, {
            env: {
                SERVICE_AUTH_SECRET: SECRET,
                SERVICE_AUTH_ALLOWED_SERVICES: 'orchestrator,oncall-cli',
                NODE_ENV: 'production',
            },
            logger: silentLogger(),
            readBody: async () => body,
        });

        expect(ok).toBe(true);
        expect(res.calls.writeHead).toBeNull();
        expect(res.calls.body).toBeNull();
        expect(req.serviceContext).toEqual({
            service: 'orchestrator',
            signedAt: expect.any(Number),
        });
    });

    test('missing header in prod with secret → 401 AUTH_FAILED', async () => {
        const req = createStubReq();
        const res = createStubRes();

        const ok = await requireServiceAuth(req, res, {
            env: {
                SERVICE_AUTH_SECRET: SECRET,
                SERVICE_AUTH_ALLOWED_SERVICES: 'orchestrator',
                NODE_ENV: 'production',
            },
            logger: silentLogger(),
            readBody: async () => '',
        });

        expect(ok).toBe(false);
        expect(res.calls.writeHead.status).toBe(401);
        const body = JSON.parse(res.calls.body);
        expect(body.error).toBe('unauthorized');
        expect(body.code).toBe('AUTH_FAILED');
    });

    test('bad signature → 401', async () => {
        // Sign with one secret, verify with another → bad-signature.
        const body = '';
        const header = signEnvelope(body, { secret: 'wrong-secret', serviceId: 'orchestrator' });
        const req = createStubReq({ headers: { [SERVICE_AUTH_HEADER]: header } });
        const res = createStubRes();

        const ok = await requireServiceAuth(req, res, {
            env: {
                SERVICE_AUTH_SECRET: SECRET,
                SERVICE_AUTH_ALLOWED_SERVICES: 'orchestrator',
                NODE_ENV: 'production',
            },
            logger: silentLogger(),
            readBody: async () => body,
        });

        expect(ok).toBe(false);
        expect(res.calls.writeHead.status).toBe(401);
        expect(JSON.parse(res.calls.body)).toMatchObject({
            error: 'unauthorized',
            code: 'AUTH_FAILED',
            reason: 'bad-signature',
        });
    });

    test('unknown service (not in allowedServices) → 401 unknown-service', async () => {
        const body = '';
        const header = signEnvelope(body, { secret: SECRET, serviceId: 'mystery-svc' });
        const req = createStubReq({ headers: { [SERVICE_AUTH_HEADER]: header } });
        const res = createStubRes();

        const ok = await requireServiceAuth(req, res, {
            env: {
                SERVICE_AUTH_SECRET: SECRET,
                SERVICE_AUTH_ALLOWED_SERVICES: 'orchestrator,oncall-cli',
                NODE_ENV: 'production',
            },
            logger: silentLogger(),
            readBody: async () => body,
        });

        expect(ok).toBe(false);
        expect(res.calls.writeHead.status).toBe(401);
        expect(JSON.parse(res.calls.body)).toMatchObject({
            error: 'unauthorized',
            code: 'AUTH_FAILED',
            reason: 'unknown-service',
        });
    });

    test('dev with no secret → accept + warning log', async () => {
        const logger = silentLogger();
        const req = createStubReq();
        const res = createStubRes();

        const ok = await requireServiceAuth(req, res, {
            env: { NODE_ENV: 'development' },
            logger,
            readBody: async () => '',
        });

        expect(ok).toBe(true);
        expect(res.calls.writeHead).toBeNull();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('[service-auth] SERVICE_AUTH_SECRET unset'),
            expect.objectContaining({ path: '/internal/postmortem' }),
        );
    });

    test('prod with no secret → 503 AUTH_NOT_CONFIGURED (route refuses to mount)', async () => {
        const req = createStubReq();
        const res = createStubRes();

        const ok = await requireServiceAuth(req, res, {
            env: { NODE_ENV: 'production' },
            logger: silentLogger(),
            readBody: async () => '',
        });

        expect(ok).toBe(false);
        expect(res.calls.writeHead.status).toBe(503);
        expect(JSON.parse(res.calls.body)).toMatchObject({
            error: 'service_unavailable',
            code: 'AUTH_NOT_CONFIGURED',
        });
    });

    test('signature covers body — tampered body → 401 bad-signature', async () => {
        // Caller signs body `{"x":1}` but verifier reads `{"x":2}` off the
        // wire. MAC over different payloads → bad-signature.
        const signedBody = '{"x":1}';
        const tamperedBody = '{"x":2}';
        const header = signEnvelope(signedBody, { secret: SECRET, serviceId: 'orchestrator' });
        const req = createStubReq({ headers: { [SERVICE_AUTH_HEADER]: header } });
        const res = createStubRes();

        const ok = await requireServiceAuth(req, res, {
            env: {
                SERVICE_AUTH_SECRET: SECRET,
                SERVICE_AUTH_ALLOWED_SERVICES: 'orchestrator',
                NODE_ENV: 'production',
            },
            logger: silentLogger(),
            readBody: async () => tamperedBody,
        });

        expect(ok).toBe(false);
        expect(res.calls.writeHead.status).toBe(401);
        expect(JSON.parse(res.calls.body)).toMatchObject({
            reason: 'bad-signature',
        });
    });
});
