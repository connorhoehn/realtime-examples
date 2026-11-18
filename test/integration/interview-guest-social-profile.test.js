// test/integration/interview-guest-social-profile.test.js
//
// Live check against websocket-gateway as the agent-portal `social` compose
// profile runs it (SKIP_AUTH=true + INSECURE_DEV_MODE, SERVICE_AUTH_SECRET
// set, published on loopback). Skipped unless pointed at one:
//
//   H6_SOCIAL_GATEWAY_URL=http://127.0.0.1:<port> \
//     npx jest test/integration/interview-guest-social-profile.test.js
//
// Two sockets: the candidate's guest token is refused 401 at the upgrade;
// a staff token is seated and joins an `orgiq:huddle:` channel with no error.
// The browser chat routes answer 401 to the guest bearer and 200 to staff;
// the HMAC'd history route answers 401 to the guest bearer.
//
// The in-process proofs of the same rules run by default in
// test/interview-guest-isolation.test.js.

'use strict';

const jwt = require('jsonwebtoken');
const WebSocket = require('ws');

const BASE = (process.env.H6_SOCIAL_GATEWAY_URL || '').replace(/\/+$/, '');
const LOOPBACK = /^https?:\/\/(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?$/i;
if (BASE && !LOOPBACK.test(BASE)) throw new Error('H6_SOCIAL_GATEWAY_URL must be a loopback URL');
const live = BASE ? describe : describe.skip;

// Unsigned: the social profile's gateway runs SKIP_AUTH (decode, no verify).
const token = (claims) => jwt.sign(claims, 'dev-secret');
const GUEST = token({
    sub: 'guest:h6-invite',
    role: 'interview-guest',
    org: 'interviews',
    tenants: [],
    guest: { interviewId: 'h6-interview', inviteId: 'h6-invite', session: 'h6-session' },
});
const STAFF = token({ sub: 'h6-staff', org: 'orgiq', email: 'staff@example.com' });
const HUDDLE = `orgiq:huddle:h6-${Date.now()}`;

function upgrade(bearer) {
    const url = BASE.replace(/^http/, 'ws');
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(url, ['bearer-token-v1', bearer]);
        const timer = setTimeout(() => { ws.terminate(); reject(new Error('upgrade timed out')); }, 10_000);
        ws.once('unexpected-response', (_req, res) => { clearTimeout(timer); resolve({ status: res.statusCode, code: res.headers['x-auth-error-code'] }); });
        ws.once('error', () => {});
        ws.once('open', () => { clearTimeout(timer); resolve({ open: true, ws }); });
    });
}

/** Wait for the session frame, join the huddle, collect frames for a moment. */
function seatAndJoin(ws) {
    return new Promise((resolve, reject) => {
        const frames = [];
        const timer = setTimeout(() => { ws.close(); reject(new Error('no session frame')); }, 10_000);
        ws.on('message', (raw) => {
            const msg = JSON.parse(raw.toString());
            frames.push(msg);
            if (msg.type === 'session' && msg.status === 'connected') {
                ws.send(JSON.stringify({ service: 'chat', action: 'join', channel: HUDDLE }));
                setTimeout(() => { clearTimeout(timer); ws.close(); resolve(frames); }, 1_500);
            }
        });
    });
}

const get = (path, bearer) => fetch(`${BASE}${path}`, { headers: bearer ? { Authorization: `Bearer ${bearer}` } : {} })
    .then((r) => r.status);

live('social profile: websocket-gateway seats no interview guest', () => {
    jest.setTimeout(30_000);

    test('the guest gets 401 at the upgrade', async () => {
        expect(await upgrade(GUEST)).toMatchObject({ status: 401, code: 'AUTH_FAILED' });
    });

    test('staff are seated and join an orgiq:huddle channel without an error', async () => {
        const r = await upgrade(STAFF);
        expect(r.open).toBe(true);
        const frames = await seatAndJoin(r.ws);
        expect(frames.some((f) => f.type === 'session' && f.status === 'connected')).toBe(true);
        expect(frames.filter((f) => f.type === 'error')).toEqual([]);
    });

    test('the browser chat routes answer 401 to the guest bearer and 200 to staff', async () => {
        expect(await get('/api/chat/conversations', GUEST)).toBe(401);
        expect(await get(`/api/chat/channel/${encodeURIComponent(HUDDLE)}/history`, GUEST)).toBe(401);
        expect(await get('/api/chat/conversations', STAFF)).toBe(200);
    });

    test('the HMAC history route answers 401 to a guest bearer (a secret is set on the profile)', async () => {
        expect(await get(`/api/chat/${encodeURIComponent(HUDDLE)}/history`, GUEST)).toBe(401);
        expect(await get(`/api/chat/${encodeURIComponent(HUDDLE)}/history`)).toBe(401);
    });
});
