// test/reconnection-live-holder.test.js
//
// One socket per clientId. A sessionToken restore re-points the clientId at
// the new socket (registerLocalClient overwrites the entry). When the old
// socket was still in use — a duplicated tab (sessionStorage is copied with
// it) or a scratch client that reused the browser's URL — the newcomer
// silently took the identity over: authorize results, error replies and call
// frames went to it, and the browser's invite was refused with nothing on
// screen. The restore is now honoured only when the holder is gone.
//
//   MessageRouter.probeLocalSocket     — absent / closed / live / unresponsive
//   refuseRestoreOverLiveSocket        — live holder → fresh clientId
//   handleReconnection                 — the combined entry-point applies it

'use strict';

// These tests exercise restore mechanics through the legacy ?sessionToken=
// query form, which is off by default since the first-frame resume protocol
// (security review package 17); opt back in for this file only.
process.env.WSG_ACCEPT_QUERY_SESSION_TOKEN = 'true';

jest.mock('../src/observability/metrics', () => ({
    recordReconnectionAttempt: jest.fn(),
    recordReconnectionSuccess: jest.fn(),
    recordReconnectionFailure: jest.fn(),
}));

const EventEmitter = require('events');
const WebSocket = require('ws');
const MessageRouter = require('../src/core/message-router');
const {
    handleReconnection,
    refuseRestoreOverLiveSocket,
} = require('../src/middleware/reconnection-handler');

class SpyLogger {
    constructor() { this.infos = []; this.warns = []; }
    debug() {}
    info(msg, meta) { this.infos.push({ msg, meta }); }
    warn(msg, meta) { this.warns.push({ msg, meta }); }
    error() {}
}

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(1);
    return ee;
}

function makeRouter() {
    const channelToClients = new Map();
    const nodeManager = {
        nodeId: 'node-live-holder',
        channelToClients,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn((ch) => new Set(channelToClients.get(ch) || [])),
        getNodesForChannel: jest.fn().mockResolvedValue([]),
        getClientNode: jest.fn().mockResolvedValue(null),
        removeClientFromAllChannels: jest.fn(),
        removeUserClient: jest.fn().mockResolvedValue(undefined),
    };
    return new MessageRouter(nodeManager, makeRedis(), makeRedis(), new SpyLogger());
}

/** A half-open socket: OPEN, never answers a ping. */
function silentWs() {
    const ee = new EventEmitter();
    ee.readyState = 1;
    ee.send = jest.fn();
    ee.ping = jest.fn();
    return ee;
}

/** A real server-side socket paired with a real client over loopback. */
async function realPair() {
    const wss = new WebSocket.Server({ port: 0 });
    await new Promise((r) => wss.once('listening', r));
    const serverSide = new Promise((r) => wss.once('connection', r));
    const client = new WebSocket(`ws://127.0.0.1:${wss.address().port}`);
    await new Promise((r) => client.once('open', r));
    const server = await serverSide;
    return {
        client,
        server,
        close: async () => {
            try { client.terminate(); } catch { /* ignore */ }
            await new Promise((r) => wss.close(r));
        },
    };
}

const CID = 'c-held';
const SESSION = {
    clientId: CID,
    userContext: { userId: 'dev-hank' },
    subscriptions: [],
    createdAt: Date.now() - 5_000,
};
const req = () => ({ url: '/ws?sessionToken=tok-held' });
const sessions = () => ({ restoreSession: jest.fn().mockResolvedValue(SESSION) });

describe('MessageRouter.probeLocalSocket', () => {
    it("answers 'absent' for an unknown clientId", async () => {
        await expect(makeRouter().probeLocalSocket('nobody', 50)).resolves.toBe('absent');
    });

    it("answers 'closed' without waiting when the holder is not OPEN", async () => {
        const router = makeRouter();
        const ws = silentWs();
        ws.readyState = 2; // CLOSING — the browser's close frame is in
        router.registerLocalClient(CID, ws, {});
        const t0 = Date.now();
        await expect(router.probeLocalSocket(CID, 5_000)).resolves.toBe('closed');
        expect(Date.now() - t0).toBeLessThan(100);
        expect(ws.ping).not.toHaveBeenCalled();
    });

    it("answers 'live' when the holder answers a protocol ping (real ws)", async () => {
        const pair = await realPair();
        try {
            const router = makeRouter();
            router.registerLocalClient(CID, pair.server, {});
            await expect(router.probeLocalSocket(CID, 2_000)).resolves.toBe('live');
            // No listeners left behind.
            expect(pair.server.listenerCount('pong')).toBe(0);
        } finally {
            await pair.close();
        }
    });

    it("answers 'closed' when the holder closes while being probed (real ws)", async () => {
        const pair = await realPair();
        try {
            const router = makeRouter();
            router.registerLocalClient(CID, pair.server, {});
            // A client that stops answering and then closes: pause the
            // client's socket so the ping goes unanswered, then close.
            pair.client._socket.pause();
            const probe = router.probeLocalSocket(CID, 3_000);
            pair.server.terminate();
            await expect(probe).resolves.toBe('closed');
        } finally {
            await pair.close();
        }
    });

    it("answers 'unresponsive' for an OPEN socket that never pongs", async () => {
        const router = makeRouter();
        const ws = silentWs();
        router.registerLocalClient(CID, ws, {});
        await expect(router.probeLocalSocket(CID, 30)).resolves.toBe('unresponsive');
        expect(ws.ping).toHaveBeenCalledTimes(1);
    });
});

describe('refuseRestoreOverLiveSocket', () => {
    const restored = () => ({
        clientId: CID,
        sessionToken: 'tok-held',
        userContext: { userId: 'dev-hank' },
        restored: true,
        subscriptions: ['room:1'],
        sessionAgeMs: 5_000,
    });

    it('gives the newcomer a fresh clientId when the holder is live', async () => {
        const pair = await realPair();
        try {
            const router = makeRouter();
            router.registerLocalClient(CID, pair.server, {});
            const logger = new SpyLogger();
            const mc = { recordReconnectionFailure: jest.fn() };
            const out = await refuseRestoreOverLiveSocket(restored(), router, logger, mc, 2_000);
            expect(out.restored).toBe(false);
            expect(out.clientId).not.toBe(CID);
            expect(out.sessionToken).toBeNull();
            expect(out.userContext).toBeNull();
            expect(out.subscriptions).toEqual([]);
            expect(logger.warns.map((w) => w.msg)).toContain(
                'sessionToken presented by a second live socket; issued a new clientId',
            );
            expect(mc.recordReconnectionFailure).toHaveBeenCalledWith('second_live_socket');
            // The holder keeps its entry.
            expect(router.localClients.get(CID).ws).toBe(pair.server);
        } finally {
            await pair.close();
        }
    });

    it('restores when the holder is gone (refresh / page reload)', async () => {
        const router = makeRouter();
        const out = await refuseRestoreOverLiveSocket(restored(), router, new SpyLogger(), null, 50);
        expect(out.restored).toBe(true);
        expect(out.clientId).toBe(CID);
    });

    it('restores when the holder is already closing (url-change reconnect)', async () => {
        const router = makeRouter();
        const ws = silentWs();
        ws.readyState = 3;
        router.registerLocalClient(CID, ws, {});
        const out = await refuseRestoreOverLiveSocket(restored(), router, new SpyLogger(), null, 50);
        expect(out.restored).toBe(true);
        expect(out.clientId).toBe(CID);
    });

    it('restores over a half-open holder (network blip)', async () => {
        const router = makeRouter();
        router.registerLocalClient(CID, silentWs(), {});
        const out = await refuseRestoreOverLiveSocket(restored(), router, new SpyLogger(), null, 30);
        expect(out.restored).toBe(true);
        expect(out.clientId).toBe(CID);
    });

    it('passes a non-restored result through untouched', async () => {
        const fresh = { ...restored(), restored: false, clientId: 'x' };
        await expect(
            refuseRestoreOverLiveSocket(fresh, makeRouter(), new SpyLogger()),
        ).resolves.toBe(fresh);
    });
});

describe('handleReconnection — holder liveness', () => {
    it('refuses the restore while the holder is live', async () => {
        const pair = await realPair();
        try {
            const router = makeRouter();
            router.registerLocalClient(CID, pair.server, {});
            const out = await handleReconnection({}, req(), sessions(), router, new SpyLogger());
            expect(out.restored).toBe(false);
            expect(out.clientId).not.toBe(CID);
        } finally {
            await pair.close();
        }
    });

    it('restores once the holder has closed', async () => {
        const pair = await realPair();
        try {
            const router = makeRouter();
            router.registerLocalClient(CID, pair.server, {});
            pair.client.close();
            await new Promise((r) => pair.server.once('close', r));
            const out = await handleReconnection({}, req(), sessions(), router, new SpyLogger());
            expect(out.restored).toBe(true);
            expect(out.clientId).toBe(CID);
        } finally {
            await pair.close();
        }
    });
});
