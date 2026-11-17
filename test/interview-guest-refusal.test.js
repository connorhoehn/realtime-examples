// test/interview-guest-refusal.test.js
//
// This gateway seats no interview guest (src/middleware/interview-guest.ts):
// the portal's own gateway admits a candidate to one interview and filters
// its call chat; this one knows neither, so a guest is refused at the
// connection, on every bearer HTTP route (they all go through
// validateToken) and on every channel rule. Staff tokens are unchanged.

const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');

jest.mock('jwks-rsa', () => jest.fn(() => ({ getSigningKey: jest.fn() })));

process.env.COGNITO_REGION = 'us-east-1';
process.env.COGNITO_USER_POOL_ID = 'us-east-1_TestPool';
process.env.INSECURE_DEV_MODE = 'true';
process.env.COGNITO_CLIENT_ID = 'test-client-id';
process.env.BIND_HOST = '127.0.0.1';

const AuthMiddleware = require('../src/middleware/auth-middleware');
const { isInterviewGuest, isGuestContext, GUEST_REFUSAL_MESSAGE } = require('../src/middleware/interview-guest');
const { routerChannelDenial } = require('../src/middleware/router-channel-access');
const { checkChannelPermission, AuthzError } = require('../src/middleware/authz-middleware');
const { browserChannelDenial } = require('../src/realtime-fanout/raw-channel-guards');
const { activityFeedChannel } = require('../src/realtime-fanout/activity/activity-feed');

const logger = () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });
const unsigned = (claims) => jwt.sign(claims, 'dev-secret');
const wsReq = (token, url = 'ws://localhost/?') => ({
    url,
    headers: token ? { 'sec-websocket-protocol': `bearer-token-v1, ${token}` } : {},
});
const GUEST_CLAIMS = {
    sub: 'guest:inv-1',
    role: 'interview-guest',
    tenants: [],
    guest: { interviewId: 'iv-1', inviteId: 'inv-1', session: 's-1' },
};

describe('isInterviewGuest: any one sign is enough', () => {
    test('a sub starting with guest:', () => {
        expect(isInterviewGuest({ sub: 'guest:inv-1' })).toBe(true);
        expect(isInterviewGuest('guest:inv-1')).toBe(true);
    });
    test('role interview-guest', () => {
        expect(isInterviewGuest({ sub: 'u1', role: 'interview-guest' })).toBe(true);
    });
    test('a guest object', () => {
        expect(isInterviewGuest({ sub: 'u1', guest: { interviewId: 'iv-1' } })).toBe(true);
    });
    test('staff claims and ids are not guests', () => {
        expect(isInterviewGuest({ sub: 'u1', role: 'admin', guest: false })).toBe(false);
        expect(isInterviewGuest('u1')).toBe(false);
        expect(isInterviewGuest('my-guest:x')).toBe(false);
        expect(isInterviewGuest(null)).toBe(false);
    });
    test('a context with the mark, a guest user id or the role', () => {
        expect(isGuestContext({ userId: 'u1', guest: true })).toBe(true);
        expect(isGuestContext({ userId: 'guest:x' })).toBe(true);
        expect(isGuestContext({ userId: 'u1', roles: ['interview-guest'] })).toBe(true);
        expect(isGuestContext({ userId: 'u1', channels: [], isAdmin: true })).toBe(false);
    });
});

describe('dev path (SKIP_AUTH): a guest is refused, staff unchanged', () => {
    beforeEach(() => { process.env.SKIP_AUTH = 'true'; });
    afterEach(() => { delete process.env.SKIP_AUTH; });

    test('a guest token is refused with the ordinary auth error', async () => {
        await expect(new AuthMiddleware(logger()).validateToken(wsReq(unsigned(GUEST_CLAIMS))))
            .rejects.toMatchObject({ code: 'AUTH_FAILED', statusCode: 401, message: GUEST_REFUSAL_MESSAGE });
    });

    test('each single sign in a token is refused', async () => {
        for (const claims of [{ sub: 'guest:inv-1' }, { sub: 'u9', role: 'interview-guest' }, { sub: 'u9', guest: { interviewId: 'iv-1' } }]) {
            await expect(new AuthMiddleware(logger()).validateToken(wsReq(unsigned(claims))))
                .rejects.toMatchObject({ statusCode: 401, message: GUEST_REFUSAL_MESSAGE });
        }
    });

    test('?userId=guest:x is a guest, and ?roles= / ?org= give it nothing', async () => {
        const mw = new AuthMiddleware(logger());
        const req = wsReq(null, 'ws://localhost/?userId=guest:x&roles=admin,editor&org=acme');
        const ctx = await mw.resolveUserContext(req);
        expect(ctx).toMatchObject({ userId: 'guest:x', guest: true, isAdmin: false, channels: [] });
        expect(ctx.roles).toBeUndefined();
        await expect(mw.validateToken(req)).rejects.toMatchObject({ statusCode: 401, message: GUEST_REFUSAL_MESSAGE });
    });

    test('the refusal names no interview, invite or person', async () => {
        const err = await new AuthMiddleware(logger()).validateToken(wsReq(unsigned(GUEST_CLAIMS))).catch((e) => e);
        expect(err.message).not.toMatch(/inv-1|iv-1|guest:/);
    });

    test('a staff token is unchanged: admin, ?roles= honoured, no guest mark', async () => {
        const ctx = await new AuthMiddleware(logger()).validateToken(
            wsReq(unsigned({ sub: 'staff-1', email: 'a@example.com' }), 'ws://localhost/?roles=admin'),
        );
        expect(ctx).toMatchObject({ userId: 'staff-1', isAdmin: true, channels: [], roles: ['admin'] });
        expect(ctx.guest).toBeUndefined();
    });

    test('?userId= for a staff id is unchanged', async () => {
        const ctx = await new AuthMiddleware(logger()).validateToken(wsReq(null, 'ws://localhost/?userId=staff-2'));
        expect(ctx).toMatchObject({ userId: 'staff-2', isAdmin: true });
    });
});

describe('verified path: a verified guest token is refused too', () => {
    const ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool';
    const { privateKey, publicKey } = require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048 });
    beforeEach(() => { delete process.env.SKIP_AUTH; });
    const mw = () => {
        const m = new AuthMiddleware(logger());
        m.jwksClient = { getSigningKey: jest.fn().mockResolvedValue({ getPublicKey: () => publicKey.export({ type: 'spki', format: 'pem' }) }) };
        return m;
    };
    const signed = (claims) => jwt.sign({ aud: 'test-client-id', token_use: 'id', ...claims }, privateKey, { algorithm: 'RS256', issuer: ISSUER, header: { kid: 'k' } });

    test('a guest with isAdmin and channels claims gets neither, and is refused', async () => {
        const req = wsReq(signed({ ...GUEST_CLAIMS, isAdmin: true, channels: ['orgiq:huddle:abc'] }));
        const ctx = await mw().resolveUserContext(req);
        expect(ctx).toMatchObject({ guest: true, isAdmin: false, channels: [] });
        await expect(mw().validateToken(req)).rejects.toMatchObject({ code: 'AUTH_FAILED', statusCode: 401, message: GUEST_REFUSAL_MESSAGE });
    });

    test('a verified staff token is unchanged', async () => {
        const ctx = await mw().validateToken(wsReq(signed({ sub: 'u1', isAdmin: true, channels: ['c1'] })));
        expect(ctx).toMatchObject({ userId: 'u1', isAdmin: true, channels: ['c1'] });
        expect(ctx.guest).toBeUndefined();
    });
});

describe('HTTP bearer routes: a guest bearer is refused', () => {
    beforeEach(() => { process.env.SKIP_AUTH = 'true'; });
    afterEach(() => { delete process.env.SKIP_AUTH; });

    test('the request shape _authBrowserRoute builds (chat conversations, history) is refused 401', async () => {
        // server.ts hands validateToken { headers: { 'sec-websocket-protocol': 'bearer-token-v1, <bearer>' }, url }
        // and answers the error's statusCode / code / message.
        const fakeReq = { headers: { 'sec-websocket-protocol': `bearer-token-v1, ${unsigned(GUEST_CLAIMS)}` }, url: '/api/chat/conversations' };
        await expect(new AuthMiddleware(logger()).validateToken(fakeReq))
            .rejects.toMatchObject({ code: 'AUTH_FAILED', statusCode: 401 });
    });

    test('every bearer route in server.ts authenticates through validateToken and answers its error', () => {
        const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.ts'), 'utf8');
        // WS upgrade + presence snapshot + browser routes + calls/active + uploads.
        expect(src.match(/this\.authMiddleware\.validateToken\(/g).length).toBeGreaterThanOrEqual(5);
        expect(src).not.toMatch(/\bjwt\.(decode|verify)\(/);
        expect(src).not.toMatch(/resolveUserContext\(/);
        for (const handler of ['handleChatConversations', 'handleChatChannelHistorySnapshot', 'handleChatPins', 'handleCreateDmGroup', 'handleChatConversationState']) {
            const start = src.search(new RegExp(`^    (?:private |public )?(?:async )?${handler}\\(`, 'm'));
            expect(start).toBeGreaterThan(-1);
            expect(src.slice(start, src.indexOf('\n    }\n', start))).toContain('this._authBrowserRoute(req, res)');
        }
    });
});

describe('channel rules: a guest context gets no channel', () => {
    const guest = { userId: 'guest:inv-1', guest: true, isAdmin: false, channels: [], orgId: null };
    const staff = { userId: 'u1', isAdmin: false, channels: ['orgiq:huddle:abc'], orgId: null };

    test.each([
        'orgiq:huddle:abc',
        'presence:x',
        'reactions:orgiq:huddle:abc',
        'cursor:doc:d1',
        'public:lobby',
        'doc:d1',
        'room:r1',
    ])('routerChannelDenial refuses %s', (channel) => {
        expect(routerChannelDenial(guest, channel)).toBe(GUEST_REFUSAL_MESSAGE);
    });

    test('its own activity feed is refused, before the activity-feed shortcut', () => {
        const feed = activityFeedChannel(guest);
        expect(feed).toBeTruthy();
        expect(routerChannelDenial(guest, feed)).toBe(GUEST_REFUSAL_MESSAGE);
    });

    test('a guest context that somehow carries admin and channels still gets nothing', () => {
        const leaky = { userId: 'guest:inv-1', isAdmin: true, channels: ['orgiq:huddle:abc'], orgId: null };
        expect(() => checkChannelPermission(leaky, 'orgiq:huddle:abc')).toThrow(AuthzError);
        expect(() => checkChannelPermission(leaky, 'admin:ops')).toThrow(GUEST_REFUSAL_MESSAGE);
        expect(browserChannelDenial(leaky, 'orgiq:huddle:abc')).toBe(GUEST_REFUSAL_MESSAGE);
    });

    test('staff unchanged: presence open, own channel allowed, other channel refused', () => {
        expect(routerChannelDenial(staff, 'presence:x')).toBeNull();
        expect(routerChannelDenial(staff, 'orgiq:huddle:abc')).toBeNull();
        expect(routerChannelDenial(staff, 'reactions:orgiq:huddle:abc')).toBeNull();
        expect(routerChannelDenial(staff, 'orgiq:huddle:other')).toBe('No permission for channel');
    });
});
