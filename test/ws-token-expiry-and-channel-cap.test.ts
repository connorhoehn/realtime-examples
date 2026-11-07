// test/ws-token-expiry-and-channel-cap.test.ts
//
// The gateway's own ws handler (realtime-modules 0.146.0 adoption, decision 2d):
//   - a socket is closed with 4001 once its token's `exp` plus a 30 s grace
//     has passed (core/token-expiry.ts, scheduled per connection in server.ts);
//   - a socket holds at most 200 channels (MessageRouter, configurable with
//     WS_MAX_CHANNELS_PER_SOCKET); one more is refused with CHANNEL_LIMIT.

import { EventEmitter } from 'events';
import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import {
    DEFAULT_TOKEN_EXPIRY_GRACE_MS,
    TOKEN_EXPIRED_CLOSE_CODE,
    scheduleTokenExpiryClose,
    tokenExpiresAtMs,
    tokenExpiryGraceMs,
} from '../src/core/token-expiry';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const MessageRouter = require('../src/core/message-router');

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

function fakeSocket() {
    const sent: any[] = [];
    const closes: Array<{ code?: number; reason?: string }> = [];
    const ws = {
        readyState: 1,
        send: (d: string) => sent.push(JSON.parse(d)),
        close: (code?: number, reason?: string) => { closes.push({ code, reason }); ws.readyState = 3; },
    };
    return { ws, sent, closes };
}

/** A controllable clock + timer queue. */
function fakeClock(start: number) {
    let now = start;
    const timers: Array<{ at: number; fn: () => void; id: number }> = [];
    let next = 1;
    return {
        now: () => now,
        setTimer: (fn: () => void, ms: number) => { const id = next++; timers.push({ at: now + ms, fn, id }); return id; },
        clearTimer: (id: number) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
        advance(ms: number) {
            now += ms;
            for (;;) {
                timers.sort((a, b) => a.at - b.at);
                const due = timers[0];
                if (!due || due.at > now) break;
                timers.shift();
                due.fn();
            }
        },
        pending: () => timers.length,
    };
}

describe('token expiry closes the socket', () => {
    const T0 = Date.UTC(2026, 10, 7, 12, 0, 0);
    const exp = T0 / 1000 + 600; // ten minutes from T0

    test('open until exp + 30 s, then an AUTH_TOKEN_EXPIRED frame and close 4001', () => {
        const clock = fakeClock(T0);
        const { ws, sent, closes } = fakeSocket();
        scheduleTokenExpiryClose(ws, { exp }, { graceMs: tokenExpiryGraceMs({}), ...clock });

        clock.advance(600_000); // at exp: inside the grace
        expect(closes).toHaveLength(0);
        clock.advance(29_999);
        expect(closes).toHaveLength(0);
        clock.advance(1);
        expect(closes).toEqual([{ code: TOKEN_EXPIRED_CLOSE_CODE, reason: 'TOKEN_EXPIRED' }]);
        expect(TOKEN_EXPIRED_CLOSE_CODE).toBe(4001);
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ type: 'error', code: 'AUTH_TOKEN_EXPIRED', error: { code: 'AUTH_TOKEN_EXPIRED' } });
    });

    test('a token already past exp + grace closes at once', () => {
        const clock = fakeClock(T0 + 700_000);
        const { ws, closes } = fakeSocket();
        scheduleTokenExpiryClose(ws, { exp }, { graceMs: 30_000, ...clock });
        expect(closes).toEqual([{ code: 4001, reason: 'TOKEN_EXPIRED' }]);
    });

    test('closing the socket first cancels the timer', () => {
        const clock = fakeClock(T0);
        const { ws, closes } = fakeSocket();
        const cancel = scheduleTokenExpiryClose(ws, { exp }, { graceMs: 30_000, ...clock });
        expect(clock.pending()).toBe(1);
        cancel();
        expect(clock.pending()).toBe(0);
        clock.advance(10 * 60_000);
        expect(closes).toHaveLength(0);
    });

    test('no numeric exp (SKIP_AUTH identities, a millisecond string) schedules nothing', () => {
        const clock = fakeClock(T0);
        const { ws } = fakeSocket();
        scheduleTokenExpiryClose(ws, { exp: undefined }, clock);
        scheduleTokenExpiryClose(ws, { exp: String(exp) }, clock);
        scheduleTokenExpiryClose(ws, null, clock);
        expect(clock.pending()).toBe(0);
        expect(tokenExpiresAtMs({ exp })).toBe(exp * 1000);
    });

    test('a far-off exp is re-armed rather than overflowing setTimeout', () => {
        const clock = fakeClock(T0);
        const { ws, closes } = fakeSocket();
        const farExp = T0 / 1000 + 40 * 24 * 3600; // 40 days
        scheduleTokenExpiryClose(ws, { exp: farExp }, { graceMs: 0, ...clock });
        clock.advance(2 ** 31 - 1);
        expect(closes).toHaveLength(0);
        expect(clock.pending()).toBe(1);
        clock.advance(40 * 24 * 3600 * 1000);
        expect(closes).toHaveLength(1);
    });

    test('WS_TOKEN_EXPIRY_GRACE_MS: default 30 s, a valid override, garbage ignored', () => {
        expect(DEFAULT_TOKEN_EXPIRY_GRACE_MS).toBe(30_000);
        expect(tokenExpiryGraceMs({})).toBe(30_000);
        expect(tokenExpiryGraceMs({ WS_TOKEN_EXPIRY_GRACE_MS: '5000' })).toBe(5000);
        expect(tokenExpiryGraceMs({ WS_TOKEN_EXPIRY_GRACE_MS: '-1' })).toBe(30_000);
        expect(tokenExpiryGraceMs({ WS_TOKEN_EXPIRY_GRACE_MS: 'soon' })).toBe(30_000);
    });
});

describe('the verified token carries exp into the socket context', () => {
    const saved = { ...process.env };
    afterAll(() => { process.env = saved; });

    test('validateToken returns the JWT exp claim', async () => {
        process.env.COGNITO_REGION = 'us-east-1';
        process.env.COGNITO_USER_POOL_ID = 'us-east-1_TestPool';
        process.env.COGNITO_CLIENT_ID = 'test-client-id';
        delete process.env.SKIP_AUTH;
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const AuthMiddleware = require('../src/middleware/auth-middleware');
        const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
        const exp = Math.floor(Date.now() / 1000) + 3600;
        const token = jwt.sign({ sub: 'u1', aud: 'test-client-id', token_use: 'id', exp }, privateKey, {
            algorithm: 'RS256',
            issuer: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool',
            header: { kid: 'key-1', alg: 'RS256' },
        });
        const mw = new AuthMiddleware(quiet);
        mw.jwksClient = { getSigningKey: jest.fn().mockResolvedValue({ getPublicKey: () => publicKey.export({ type: 'spki', format: 'pem' }) }) };
        const ctx = await mw.validateToken({ url: '/', headers: { 'sec-websocket-protocol': `bearer-token-v1, ${token}` } });
        expect(ctx.userId).toBe('u1');
        expect(ctx.exp).toBe(exp);
    });
});

function makeRouter(options: any = {}) {
    const ee = () => {
        const e: any = new EventEmitter();
        e.subscribe = jest.fn().mockResolvedValue(undefined);
        e.unsubscribe = jest.fn().mockResolvedValue(undefined);
        e.publish = jest.fn().mockResolvedValue(1);
        return e;
    };
    const nodeManager = {
        nodeId: 'node-test',
        channelToClients: new Map(),
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
        getNodesForChannel: jest.fn().mockResolvedValue(['node-test']),
        getClientNode: jest.fn().mockResolvedValue(null),
        removeClientFromAllChannels: jest.fn(),
    };
    return new MessageRouter(nodeManager, ee(), ee(), quiet, null, null, options);
}

describe('channels per socket are capped', () => {
    const savedCap = process.env.WS_MAX_CHANNELS_PER_SOCKET;
    afterEach(() => {
        if (savedCap === undefined) delete process.env.WS_MAX_CHANNELS_PER_SOCKET;
        else process.env.WS_MAX_CHANNELS_PER_SOCKET = savedCap;
    });

    function connect(router: any, clientId: string) {
        const sent: any[] = [];
        router.registerLocalClient(clientId, { readyState: 1, send: (d: string) => sent.push(JSON.parse(d)) }, { userContext: { userId: clientId } });
        return sent;
    }

    test('the 201st channel is refused with CHANNEL_LIMIT; a held one and another socket are not', async () => {
        delete process.env.WS_MAX_CHANNELS_PER_SOCKET;
        const router = makeRouter();
        const sent = connect(router, 'c1');
        for (let i = 0; i < 200; i++) expect(await router.subscribeToChannel('c1', `chan:${i}`)).toBe(true);
        expect(await router.subscribeToChannel('c1', 'chan:200')).toBe(false);
        expect(router.getClientData('c1').channels).toHaveLength(200);
        const refusal = sent.find((f) => f.type === 'error' && f.code === 'CHANNEL_LIMIT');
        expect(refusal).toMatchObject({ details: { channel: 'chan:200', limit: 200 } });
        // Re-subscribing a channel already held is not one more.
        expect(await router.subscribeToChannel('c1', 'chan:7')).toBe(true);
        // After leaving one, there is room again.
        await router.unsubscribeFromChannel('c1', 'chan:0');
        expect(await router.subscribeToChannel('c1', 'chan:200')).toBe(true);
        // The cap is per socket.
        connect(router, 'c2');
        expect(await router.subscribeToChannel('c2', 'chan:0')).toBe(true);
    });

    test('concurrent subscribes cannot overshoot the cap', async () => {
        const router = makeRouter({ maxChannelsPerClient: 5 });
        connect(router, 'c1');
        const results = await Promise.all(Array.from({ length: 12 }, (_, i) => router.subscribeToChannel('c1', `chan:${i}`)));
        expect(results.filter(Boolean)).toHaveLength(5);
        expect(router.getClientData('c1').channels).toHaveLength(5);
    });

    test('configurable: WS_MAX_CHANNELS_PER_SOCKET, or the constructor option', async () => {
        process.env.WS_MAX_CHANNELS_PER_SOCKET = '3';
        const fromEnv = makeRouter();
        connect(fromEnv, 'c1');
        for (let i = 0; i < 3; i++) expect(await fromEnv.subscribeToChannel('c1', `chan:${i}`)).toBe(true);
        expect(await fromEnv.subscribeToChannel('c1', 'chan:3')).toBe(false);

        expect(MessageRouter.resolveMaxChannelsPerClient(undefined, {})).toBe(200);
        expect(MessageRouter.resolveMaxChannelsPerClient(undefined, { WS_MAX_CHANNELS_PER_SOCKET: '0' })).toBe(200);
        expect(MessageRouter.resolveMaxChannelsPerClient(50, { WS_MAX_CHANNELS_PER_SOCKET: '3' })).toBe(50);
    });
});
