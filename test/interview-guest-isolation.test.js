// test/interview-guest-isolation.test.js
//
// The portal's own gateway carries an interview's pad and call; this gateway
// seats no guest (src/middleware/interview-guest.ts). What can be proved in
// process is proved here; the same checks against a running gateway on the
// portal's `social` compose profile are in
// test/integration/interview-guest-social-profile.test.js (skipped unless
// pointed at one).
//
//   1. Two sockets at a real upgrade: the guest gets 401 before any frame,
//      staff are seated and allowed an `orgiq:huddle:` channel. The upgrade
//      runs the real AuthMiddleware.validateToken behind a real `ws` server;
//      server.ts cannot be imported (it starts at import time), so its own
//      upgrade wiring is pinned by test/bearer-routes-validate-token.test.js.
//   2. A verified (signed) token with a staff-looking subject but a guest
//      role, roles entry or guest claim is refused.
//   3. The HMAC'd chat history route (`GET /api/chat/:channel/history`):
//      with SERVICE_AUTH_SECRET set (the social profile) a guest bearer and
//      no credential both get 401 and the handler never runs; the open
//      dev posture (SERVICE_AUTH_DEV_OPEN) is refused in production.

'use strict';

const http = require('http');
const { EventEmitter } = require('events');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const WebSocket = require('ws');

jest.mock('jwks-rsa', () => jest.fn(() => ({ getSigningKey: jest.fn() })));

process.env.COGNITO_REGION = 'us-east-1';
process.env.COGNITO_USER_POOL_ID = 'us-east-1_TestPool';
process.env.INSECURE_DEV_MODE = 'true';
process.env.COGNITO_CLIENT_ID = 'test-client-id';
process.env.BIND_HOST = '127.0.0.1';

const AuthMiddleware = require('../src/middleware/auth-middleware');
const { GUEST_REFUSAL_MESSAGE } = require('../src/middleware/interview-guest');
const { routerChannelDenial } = require('../src/middleware/router-channel-access');
const { matchApiRoute, dispatchApiRoute } = require('../src/realtime-fanout/api-routes');
const { skipAuthStartupDenial } = require('../src/middleware/skip-auth-guard');

const logger = () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });
const unsigned = (claims) => jwt.sign(claims, 'dev-secret');
// The claims the portal's invite mints (middleware/src/lib/interviews/invite/realtime.ts).
const GUEST_CLAIMS = {
    sub: 'guest:inv-1',
    role: 'interview-guest',
    org: 'interviews',
    tenants: [],
    guest: { interviewId: 'iv-1', inviteId: 'inv-1', session: 's-1' },
};
const HUDDLE = 'orgiq:huddle:abc';

function saveEnv(keys) {
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    return () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
}

// ─── 1. Two sockets at a real upgrade ─────────────────────────────────

/**
 * A `ws` server whose upgrade does what server.ts's does: validateToken, then
 * seat; on any error a complete 401 and the socket closed.
 */
function startGateway(auth) {
    const seated = [];
    const wss = new WebSocket.Server({
        noServer: true,
        handleProtocols: (protocols) => (protocols.has('bearer-token-v1') ? 'bearer-token-v1' : false),
    });
    const server = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
    server.on('upgrade', async (request, socket, head) => {
        try {
            const userContext = await auth.validateToken(request);
            wss.handleUpgrade(request, socket, head, (ws) => { seated.push(userContext); wss.emit('connection', ws); });
        } catch (error) {
            const body = JSON.stringify({ code: error.code, message: error.message });
            socket.write([
                'HTTP/1.1 401 Unauthorized',
                'Content-Type: application/json',
                `Content-Length: ${Buffer.byteLength(body)}`,
                `X-Auth-Error-Code: ${error.code}`,
                'Connection: close',
                '',
                body,
            ].join('\r\n'));
            socket.destroy();
        }
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
        port: server.address().port,
        seated,
        stop: () => new Promise((r) => { wss.close(); server.close(() => r()); }),
    })));
}

/** Open a socket; resolves { open: true } or { status, code, body } on a refused upgrade. */
function connect(port, { token, query = '' } = {}) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/${query}`, token ? ['bearer-token-v1', token] : undefined);
        const timer = setTimeout(() => { ws.terminate(); reject(new Error('upgrade timed out')); }, 3000);
        ws.once('open', () => { clearTimeout(timer); ws.close(); resolve({ open: true }); });
        ws.once('unexpected-response', (_req, res) => {
            let body = '';
            res.on('data', (c) => { body += c; });
            res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode, code: res.headers['x-auth-error-code'], body }); });
        });
        ws.once('error', () => { /* the refused upgrade also errors; unexpected-response carries it */ });
    });
}

describe('two sockets at the upgrade (social profile posture: SKIP_AUTH)', () => {
    let gw;
    let restore;
    beforeAll(async () => {
        restore = saveEnv(['SKIP_AUTH']);
        process.env.SKIP_AUTH = 'true';
        gw = await startGateway(new AuthMiddleware(logger()));
    });
    afterAll(async () => { await gw.stop(); restore(); });

    test('the guest token gets 401 at the upgrade, before any frame', async () => {
        const r = await connect(gw.port, { token: unsigned(GUEST_CLAIMS) });
        expect(r).toMatchObject({ status: 401, code: 'AUTH_FAILED' });
        expect(JSON.parse(r.body).message).toBe(GUEST_REFUSAL_MESSAGE);
        expect(r.body).not.toMatch(/inv-1|iv-1|s-1/);
    });

    test('a guest naming itself by ?userId=guest: gets 401 too', async () => {
        expect(await connect(gw.port, { query: '?userId=guest:inv-1&roles=admin' })).toMatchObject({ status: 401 });
    });

    test('staff are seated and allowed the huddle channel; the guest never was', async () => {
        const before = gw.seated.length;
        expect(await connect(gw.port, { token: unsigned({ sub: 'staff-1', org: 'orgiq' }) })).toEqual({ open: true });
        expect(gw.seated.length).toBe(before + 1);
        const staff = gw.seated[gw.seated.length - 1];
        expect(staff.userId).toBe('staff-1');
        expect(staff.guest).toBeUndefined();
        expect(routerChannelDenial(staff, HUDDLE)).toBeNull();
        expect(gw.seated.some((c) => c.guest || String(c.userId).startsWith('guest:'))).toBe(false);
    });
});

describe('two sockets at the upgrade (verified path: signed tokens)', () => {
    const ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool';
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const signed = (claims) => jwt.sign({ aud: 'test-client-id', token_use: 'id', ...claims }, privateKey, { algorithm: 'RS256', issuer: ISSUER, header: { kid: 'k' } });
    const mw = () => {
        const m = new AuthMiddleware(logger());
        m.jwksClient = { getSigningKey: jest.fn().mockResolvedValue({ getPublicKey: () => publicKey.export({ type: 'spki', format: 'pem' }) }) };
        return m;
    };
    let gw;
    let restore;
    beforeAll(async () => {
        restore = saveEnv(['SKIP_AUTH']);
        delete process.env.SKIP_AUTH;
        gw = await startGateway(mw());
    });
    afterAll(async () => { await gw.stop(); restore(); });

    test('the guest gets 401; staff are seated on their huddle channel', async () => {
        expect(await connect(gw.port, { token: signed(GUEST_CLAIMS) })).toMatchObject({ status: 401, code: 'AUTH_FAILED' });
        expect(await connect(gw.port, { token: signed({ sub: 'staff-1', channels: [HUDDLE] }) })).toEqual({ open: true });
        const staff = gw.seated[gw.seated.length - 1];
        expect(routerChannelDenial(staff, HUDDLE)).toBeNull();
    });

    // ─── 2. A guest role behind a staff-looking subject ───────────────
    test.each([
        ['the interview-guest role', { role: 'interview-guest' }],
        ['the role in a roles list', { roles: ['member', 'interview-guest'] }],
        ['a guest claim object', { guest: { interviewId: 'iv-1', inviteId: 'inv-1' } }],
    ])('a signed token with a staff-looking subject and %s is refused', async (_name, extra) => {
        const token = signed({ sub: 'staff-1', email: 'someone@example.com', isAdmin: true, channels: [HUDDLE], ...extra });
        const req = { url: '/', headers: { 'sec-websocket-protocol': `bearer-token-v1, ${token}` } };
        expect(await mw().resolveUserContext(req)).toMatchObject({ guest: true, isAdmin: false, channels: [] });
        await expect(mw().validateToken(req)).rejects.toMatchObject({ statusCode: 401, message: GUEST_REFUSAL_MESSAGE });
        expect(await connect(gw.port, { token })).toMatchObject({ status: 401 });
    });
});

// ─── 3. The HMAC'd chat history route ─────────────────────────────────

function makeReq(url, headers = {}) {
    const req = new EventEmitter();
    req.url = url;
    req.method = 'GET';
    req.headers = headers;
    process.nextTick(() => req.emit('end'));
    return req;
}
function stubRes() {
    const res = { status: null, body: null, headersSent: false, setHeader() {}, writeHead(s) { res.status = s; res.headersSent = true; }, end(b) { res.body = b; } };
    return res;
}
const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));
function deps() {
    return {
        messageRouter: { sendToChannel: jest.fn(), getChannelClients: jest.fn(() => []) },
        presenceService: { getChannelPresence: jest.fn(() => []) },
        chatService: { getChannelHistory: jest.fn(async () => [{ id: 'm1', content: 'staff only' }]) },
        activityService: { historyStore: { list: jest.fn(async () => []) } },
        logger: logger(),
    };
}
async function getHistory(headers) {
    const url = `/api/chat/${HUDDLE}/history`;
    const d = deps();
    const res = stubRes();
    await dispatchApiRoute(makeReq(url, headers), res, matchApiRoute('GET', url), d);
    await settle();
    return { status: res.status, ran: d.chatService.getChannelHistory.mock.calls.length > 0 };
}

describe('GET /api/chat/:channel/history (HMAC service auth)', () => {
    let restore;
    beforeEach(() => { restore = saveEnv(['SERVICE_AUTH_SECRET', 'SERVICE_AUTH_DEV_OPEN', 'NODE_ENV', 'INSECURE_DEV_MODE']); });
    afterEach(() => restore());

    test('with a secret set (the social profile): a guest bearer gets 401 and nothing is read', async () => {
        process.env.SERVICE_AUTH_SECRET = 'test-service-auth-secret-0123456789';
        expect(await getHistory({ authorization: `Bearer ${unsigned(GUEST_CLAIMS)}` })).toEqual({ status: 401, ran: false });
    });

    test('with a secret set: no credential gets 401, and a secret set wins over SERVICE_AUTH_DEV_OPEN', async () => {
        process.env.SERVICE_AUTH_SECRET = 'test-service-auth-secret-0123456789';
        expect(await getHistory({})).toEqual({ status: 401, ran: false });
        process.env.SERVICE_AUTH_DEV_OPEN = 'true';
        expect(await getHistory({ authorization: `Bearer ${unsigned(GUEST_CLAIMS)}` })).toEqual({ status: 401, ran: false });
    });

    test('no secret and no opt-in: 503, nothing is read', async () => {
        delete process.env.SERVICE_AUTH_SECRET;
        delete process.env.SERVICE_AUTH_DEV_OPEN;
        expect(await getHistory({ authorization: `Bearer ${unsigned(GUEST_CLAIMS)}` })).toEqual({ status: 503, ran: false });
    });

    test('SERVICE_AUTH_DEV_OPEN with no secret (npm run dev:gw only) is open to anyone, guest bearer or none', async () => {
        // This is the posture's definition, not a guest leak: the route reads no
        // bearer at all, so it cannot tell a guest from no credential.
        delete process.env.SERVICE_AUTH_SECRET;
        process.env.SERVICE_AUTH_DEV_OPEN = 'true';
        process.env.INSECURE_DEV_MODE = 'true';
        expect(await getHistory({})).toEqual({ status: 200, ran: true });
    });

    test('SERVICE_AUTH_DEV_OPEN counts for nothing in production or without INSECURE_DEV_MODE', async () => {
        delete process.env.SERVICE_AUTH_SECRET;
        process.env.SERVICE_AUTH_DEV_OPEN = 'true';
        process.env.NODE_ENV = 'production';
        expect(await getHistory({})).toEqual({ status: 503, ran: false });
        expect(skipAuthStartupDenial({ SERVICE_AUTH_DEV_OPEN: 'true', NODE_ENV: 'production', INSECURE_DEV_MODE: 'true' })).toMatch(/not allowed in production/);
        process.env.NODE_ENV = 'test';
        delete process.env.INSECURE_DEV_MODE;
        expect(await getHistory({})).toEqual({ status: 503, ran: false });
        expect(skipAuthStartupDenial({ SERVICE_AUTH_DEV_OPEN: 'true' })).toMatch(/requires INSECURE_DEV_MODE/);
    });
});
