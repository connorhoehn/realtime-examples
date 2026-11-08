// test/service-auth-guard.test.js
//
// Tests the gateway-side FAIL-CLOSED service-auth wrapper
// (src/middleware/service-auth-guard.ts).
//
// The threat: service-runtime's requireServiceAuthRawHttp passes requests
// through unauthenticated when SERVICE_AUTH_SECRET is unset (in non-prod). The
// guard makes that posture an EXPLICIT opt-in (SERVICE_AUTH_DEV_OPEN=true);
// otherwise it fails closed with a 503 BEFORE the handler runs.

'use strict';

const {
    guardServiceAuthRawHttp,
    isServiceAuthDevOpen,
    _resetServiceAuthGuardWarning,
} = require('../src/middleware/service-auth-guard');

function silentLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

// Minimal req/res stubs. res captures status + body.
function makeReq() {
    return { method: 'GET', url: '/x', headers: {}, on: () => {}, };
}
function makeRes() {
    const res = {
        statusCode: null,
        headers: null,
        bodyStr: '',
        writeHead(status, headers) { res.statusCode = status; res.headers = headers || {}; return res; },
        end(body) { if (body != null) res.bodyStr += String(body); },
        json() { try { return JSON.parse(res.bodyStr); } catch { return null; } },
    };
    return res;
}

beforeEach(() => { _resetServiceAuthGuardWarning(); });

describe('isServiceAuthDevOpen', () => {
    test('true only for the literal "true" (case-insensitive, trimmed)', () => {
        const dev = { INSECURE_DEV_MODE: 'true' };
        expect(isServiceAuthDevOpen({ ...dev, SERVICE_AUTH_DEV_OPEN: 'true' })).toBe(true);
        expect(isServiceAuthDevOpen({ ...dev, SERVICE_AUTH_DEV_OPEN: 'TRUE' })).toBe(true);
        expect(isServiceAuthDevOpen({ ...dev, SERVICE_AUTH_DEV_OPEN: '  true ' })).toBe(true);
        expect(isServiceAuthDevOpen({ ...dev, SERVICE_AUTH_DEV_OPEN: '1' })).toBe(false);
        expect(isServiceAuthDevOpen({ ...dev, SERVICE_AUTH_DEV_OPEN: 'yes' })).toBe(false);
        expect(isServiceAuthDevOpen({ ...dev })).toBe(false);
    });

    test('ignored without INSECURE_DEV_MODE, and in production', () => {
        expect(isServiceAuthDevOpen({ SERVICE_AUTH_DEV_OPEN: 'true' })).toBe(false);
        expect(isServiceAuthDevOpen({ SERVICE_AUTH_DEV_OPEN: 'true', INSECURE_DEV_MODE: 'true', NODE_ENV: 'production' })).toBe(false);
    });

    test('guard fails closed (503) for SERVICE_AUTH_DEV_OPEN without the flag', () => {
        const handler = jest.fn();
        const res = makeRes();
        guardServiceAuthRawHttp(handler, { logger: silentLogger(), env: { SERVICE_AUTH_DEV_OPEN: 'true' } })(makeReq(), res);
        expect(handler).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(503);
    });
});

describe('guardServiceAuthRawHttp fail-closed posture', () => {
    test('secret unset + no opt-in → 503, handler NEVER runs', () => {
        const handler = jest.fn();
        const logger = silentLogger();
        const guarded = guardServiceAuthRawHttp(handler, { logger, env: {} });

        const res = makeRes();
        guarded(makeReq(), res);

        expect(handler).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(503);
        expect(res.json().code).toBe('SERVICE_AUTH_NOT_CONFIGURED');
        expect(logger.error).toHaveBeenCalled();
    });

    test('secret unset + SERVICE_AUTH_DEV_OPEN=true → open pass-through (handler runs), with a loud warning', () => {
        const handler = jest.fn((_req, res) => { res.writeHead(200); res.end('ok'); });
        const logger = silentLogger();
        const guarded = guardServiceAuthRawHttp(handler, {
            logger,
            env: { SERVICE_AUTH_DEV_OPEN: 'true', INSECURE_DEV_MODE: 'true' },
        });

        const res = makeRes();
        guarded(makeReq(), res);

        // The lib's open path invokes the handler (no secret to verify).
        expect(handler).toHaveBeenCalledTimes(1);
        expect(res.statusCode).toBe(200);
        // One-time loud warning about the unauthenticated posture.
        expect(logger.warn).toHaveBeenCalled();
        expect(String(logger.warn.mock.calls[0][0])).toMatch(/UNAUTHENTICATED/);
    });

    test('the open-posture warning is logged once, not per request', () => {
        const handler = jest.fn((_req, res) => { res.writeHead(200); res.end(); });
        const logger = silentLogger();
        const env = { SERVICE_AUTH_DEV_OPEN: 'true', INSECURE_DEV_MODE: 'true' };

        guardServiceAuthRawHttp(handler, { logger, env })(makeReq(), makeRes());
        guardServiceAuthRawHttp(handler, { logger, env })(makeReq(), makeRes());

        // The guard's own open-posture warning is one-time (the underlying lib
        // may emit its own per-request warnings — we only de-dupe ours).
        const ownWarnings = logger.warn.mock.calls.filter((c) => /UNAUTHENTICATED/.test(String(c[0])));
        expect(ownWarnings).toHaveLength(1);
    });

    test('secret SET → normal verification path (no 503, no open-posture warning)', () => {
        const handler = jest.fn();
        const logger = silentLogger();
        const guarded = guardServiceAuthRawHttp(handler, {
            logger,
            allowedServices: ['orchestrator'],
            env: { SERVICE_AUTH_SECRET: 'super-secret-padded-to-32-byte-minimum-0123' },
        });

        const res = makeRes();
        // Unsigned request → the LIB rejects (401), but crucially NOT our 503
        // fail-closed and the handler does not run.
        guarded(makeReq(), res);

        expect(res.statusCode).not.toBe(503);
        expect(handler).not.toHaveBeenCalled(); // unsigned → lib 401s
        // No open-posture warning since a secret is configured.
        const warnedOpen = logger.warn.mock.calls.some((c) => /UNAUTHENTICATED/.test(String(c[0])));
        expect(warnedOpen).toBe(false);
    });

    test('whitespace-only secret is treated as unset → fail-closed', () => {
        const handler = jest.fn();
        const guarded = guardServiceAuthRawHttp(handler, {
            logger: silentLogger(),
            env: { SERVICE_AUTH_SECRET: '   ' },
        });
        const res = makeRes();
        guarded(makeReq(), res);
        expect(res.statusCode).toBe(503);
        expect(handler).not.toHaveBeenCalled();
    });
});

// Since gateway 0.2.8 the guard verifies only service-runtime 0.7's
// request-bound envelope (audience 'realtime-gateway', method, exact
// path-and-query, body). The pre-0.7 body-only envelope is refused on every
// guarded route.
describe('guardServiceAuthRawHttp — request-bound envelopes only', () => {
    const { signEnvelope, signServiceRequest, SERVICE_AUTH_HEADER } = require('@connorhoehn/service-runtime');
    const SECRET = 'guard-secret-padded-to-32-byte-minimum-0123';

    // Runs one request through the guard and resolves when it has answered.
    function run({ method, url, body = '', header, allowedServices = ['orchestrator', 'orgiq-middleware', 'platform-api'] }) {
        return new Promise((resolve) => {
            const res = makeRes();
            const originalEnd = res.end;
            res.end = (chunk) => { originalEnd(chunk); resolve({ res, handled }); };
            let handled = false;
            const handler = (_req, hRes) => { handled = true; hRes.writeHead(200); hRes.end('{}'); };
            const req = { method, url, headers: header ? { [SERVICE_AUTH_HEADER.toLowerCase()]: header } : {}, on: () => {} };
            guardServiceAuthRawHttp(handler, {
                logger: silentLogger(),
                allowedServices,
                env: { SERVICE_AUTH_SECRET: SECRET },
                readBody: async () => body,
            })(req, res);
        });
    }

    test.each([
        ['POST', '/api/notify', JSON.stringify({ userId: 'u1', type: 'mention' }), 'platform-api'],
        ['GET', '/internal/postmortem', '', 'orgiq-middleware'],
        ['POST', '/api/channels/room-1/messages', JSON.stringify({ payload: { hi: 1 } }), 'orchestrator'],
    ])('%s %s — request-bound envelope accepted', async (method, url, body, serviceId) => {
        const header = signServiceRequest({ method, target: url, body }, { secret: SECRET, serviceId, audience: 'realtime-gateway' });
        const { res, handled } = await run({ method, url, body, header });
        expect(res.statusCode).toBe(200);
        expect(handled).toBe(true);
    });

    test.each([
        ['POST', '/api/notify', JSON.stringify({ userId: 'u1', type: 'mention' }), 'platform-api'],
        ['GET', '/internal/postmortem', '', 'orgiq-middleware'],
        ['POST', '/api/channels/room-1/messages', JSON.stringify({ payload: { hi: 1 } }), 'orchestrator'],
    ])('%s %s — body-only envelope refused (401)', async (method, url, body, serviceId) => {
        const header = signEnvelope(body, { secret: SECRET, serviceId });
        const { res, handled } = await run({ method, url, body, header });
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual({ error: 'SERVICE_AUTH_INVALID' });
        expect(handled).toBe(false);
    });

    test('an envelope signed for another audience is refused', async () => {
        const url = '/internal/postmortem';
        const header = signServiceRequest({ method: 'GET', target: url, body: '' }, { secret: SECRET, serviceId: 'orgiq-middleware', audience: 'message-queue' });
        const { res, handled } = await run({ method: 'GET', url, header });
        expect(res.statusCode).toBe(401);
        expect(handled).toBe(false);
    });
});
