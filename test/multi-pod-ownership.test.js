// Two gateway pods on one in-memory Redis: what one pod may do to state the
// other pod now holds.

const NodeManager = require('../src/core/node-manager');
const MessageRouter = require('../src/core/message-router');

const logger = { debug() {}, info() {}, warn() {}, error() {} };

/** The commands NodeManager and MessageRouter use, over plain maps. */
function fakeRedis() {
    const data = new Map();
    const topics = new Map();
    const get = (k, make) => { if (!data.has(k)) data.set(k, make()); return data.get(k); };
    const redis = {
        data,
        isOpen: true,
        on() {},
        async get(k) { return data.get(k) ?? null; },
        async set(k, v, o = {}) { if (o.NX && data.has(k)) return null; data.set(k, v); return 'OK'; },
        async del(k) { return [].concat(k).filter((x) => data.delete(x)).length; },
        async exists(k) { return data.has(k) ? 1 : 0; },
        async expire() { return 1; },
        async incr(k) { const v = Number(data.get(k) ?? 0) + 1; data.set(k, String(v)); return v; },
        async sAdd(k, m) { const s = get(k, () => new Set()); const had = s.has(m); s.add(m); return had ? 0 : 1; },
        async sRem(k, m) { return data.get(k)?.delete(m) ? 1 : 0; },
        async sMembers(k) { return [...(data.get(k) ?? [])]; },
        async sCard(k) { return data.get(k)?.size ?? 0; },
        async hSet(k, f, v) {
            const h = get(k, () => ({}));
            if (typeof f === 'object') Object.assign(h, f); else h[f] = v;
        },
        async hGet(k, f) { return data.get(k)?.[f] ?? null; },
        async hGetAll(k) { return { ...(data.get(k) ?? {}) }; },
        async hDel(k, f) { const h = data.get(k); if (!h || !(f in h)) return 0; delete h[f]; return 1; },
        multi() {
            const ops = [];
            const p = { sRem: (k, m) => { ops.push(() => redis.sRem(k, m)); return p; }, exec: () => Promise.all(ops.map((f) => f())) };
            return p;
        },
        // The two guarded deletes, recognised by the command they check with.
        async eval(script, { keys, arguments: args }) {
            if (script.includes('HGET')) {
                const holder = data.get(keys[0])?.[args[0]];
                if (holder && holder !== args[1]) return 0;
                return redis.hDel(keys[0], args[0]);
            }
            const holder = data.get(keys[0]);
            if (holder && holder !== args[0]) return 0;
            await redis.del(keys);
            return 1;
        },
        async publish(topic, payload) { for (const cb of topics.get(topic) ?? []) cb(payload, topic); return 1; },
        async subscribe(topic, cb) { if (!topics.has(topic)) topics.set(topic, new Set()); topics.get(topic).add(cb); },
        async unsubscribe() {},
    };
    return redis;
}

function pod(redis, sessionService = null, options = {}) {
    const nodeManager = new NodeManager(redis, logger);
    const router = new MessageRouter(nodeManager, redis, redis, logger, sessionService, null, options);
    pods.push(router);
    return { nodeManager, router, id: nodeManager.nodeId };
}

const pods = [];
afterEach(() => {
    for (const router of pods.splice(0)) {
        void router.rateLimiter._cleanupInterval.stop();
        void router._channelSequencesSweepTimer?.stop?.();
    }
});

const socket = () => ({ readyState: 1, bufferedAmount: 0, send: jest.fn(), close() {} });
const flush = () => new Promise((r) => setTimeout(r, 10));
const meta = { sessionToken: 'tok', userContext: { userId: 'u1' } };

describe('a client that resumed on another pod', () => {
    test('keeps its shared records when the old pod drops the old socket', async () => {
        const redis = fakeRedis();
        const session = { updateSubscriptions: jest.fn(async () => true) };
        const a = pod(redis, session);
        const b = pod(redis, session);
        const oldSocket = socket();
        a.router.registerLocalClient('x', oldSocket, meta);
        await flush();
        await a.router.subscribeToChannel('x', 'chat:general');
        b.router.registerLocalClient('x', socket(), meta);
        await flush();
        await b.router.subscribeToChannel('x', 'chat:general');
        session.updateSubscriptions.mockClear();
        const published = jest.spyOn(redis, 'publish');

        await a.router.unregisterLocalClient('x', oldSocket);
        await flush();

        expect(await a.nodeManager.getClientNode('x')).toBe(b.id);
        expect(await redis.hGetAll('websocket:user:u1:clients')).toEqual({ x: b.id });
        expect(await redis.hGetAll('websocket:client:x:metadata')).toHaveProperty('sessionToken', 'tok');
        expect(await redis.sMembers('websocket:client:x:channels')).toEqual(['chat:general']);
        expect(await redis.sMembers('websocket:channel:chat:general:nodes')).toEqual([b.id]);
        expect(session.updateSubscriptions).not.toHaveBeenCalled();
        expect(published).not.toHaveBeenCalled();
        expect(a.router.localClients.has('x')).toBe(false);
    });

    test('an ordinary disconnect still removes everything', async () => {
        const redis = fakeRedis();
        const a = pod(redis);
        const ws = socket();
        a.router.registerLocalClient('x', ws, meta);
        await flush();
        await a.router.unregisterLocalClient('x', ws);
        expect(await a.nodeManager.getClientNode('x')).toBeNull();
        expect(await redis.hGetAll('websocket:user:u1:clients')).toEqual({});
        expect(await redis.exists('websocket:client:x:metadata')).toBe(0);
    });
});

describe('a dead pod', () => {
    test('leaves the channel sets and the user index, but not a client that moved', async () => {
        const redis = fakeRedis();
        const a = pod(redis);
        const b = pod(redis);
        a.router.registerLocalClient('gone', socket(), meta);
        a.router.registerLocalClient('moved', socket(), meta);
        await flush();
        await a.router.subscribeToChannel('gone', 'chat:c');
        b.router.registerLocalClient('moved', socket(), meta);
        await flush();

        expect(await b.nodeManager._filterLiveNodes([a.id, b.id])).toEqual([b.id]);

        expect(await redis.sMembers('websocket:channel:chat:c:nodes')).toEqual([]);
        expect(await redis.hGetAll('websocket:user:u1:clients')).toEqual({ moved: b.id });
        expect(await b.nodeManager.getClientNode('gone')).toBeNull();
        expect(await b.nodeManager.getClientNode('moved')).toBe(b.id);
    });
});

describe('fan-out to a pod the publisher does not know about yet', () => {
    const texts = (ws) => ws.send.mock.calls.map(([frame]) => JSON.parse(frame).text).filter(Boolean);

    test('a new subscriber on another pod gets the next message, once', async () => {
        const redis = fakeRedis();
        const a = pod(redis);
        const b = pod(redis);
        const [wsA, wsB] = [socket(), socket()];
        a.router.registerLocalClient('a1', wsA, {});
        b.router.registerLocalClient('b1', wsB, {});
        await a.router.subscribeToChannel('a1', 'chat:general');
        await a.router.sendToChannel('chat:general', { type: 'chat', text: 'one' });
        await b.router.subscribeToChannel('b1', 'chat:general');
        await a.router.sendToChannel('chat:general', { type: 'chat', text: 'two' });
        await flush();
        expect(texts(wsB)).toEqual(['two']);
        expect(texts(wsA)).toEqual(['one', 'two']);
    });

    test('a pod skips its own frame when the list leaves it out (already delivered)', async () => {
        const a = pod(fakeRedis());
        const ws = socket();
        a.router.registerLocalClient('a1', ws, {});
        await a.router.subscribeToChannel('a1', 'chat:general');
        a.router.handleChannelMessage(JSON.stringify({
            type: 'channel_message', channel: 'chat:general', message: { type: 'chat', text: 'dup' },
            fromNode: a.id, seq: 1, timestamp: new Date().toISOString(), targetNodes: ['other'], excludeClientId: null,
        }), 'websocket:route:chat:general');
        expect(texts(ws)).toEqual([]);
    });
});

describe('shared counters', () => {
    test('switch on when a live peer is seen, and off for a single process', async () => {
        const redis = fakeRedis();
        const a = pod(redis);
        await redis.sAdd('websocket:nodes', a.id);
        await a.nodeManager._updateClusterMemberGauge();
        expect(a.router.isSeqRedisBacked()).toBe(false);
        expect(a.router.rateLimiter.isRedisBacked()).toBe(false);

        await redis.sAdd('websocket:nodes', 'peer');
        await redis.hSet('websocket:node:peer:heartbeat', { timestamp: 'now' });
        await a.nodeManager._updateClusterMemberGauge();
        expect(a.router.isSeqRedisBacked()).toBe(true);
        expect(a.router.rateLimiter.isRedisBacked()).toBe(true);
    });

    test('the configured fleet size counts, not only the in-process node count', () => {
        const { resolveFleetSize } = require('../src/cluster/cluster-bootstrap');
        const saved = { ...process.env };
        try {
            process.env.WSG_CLUSTER_SIZE = '1';
            process.env.WSG_EXPECTED_CLUSTER_SIZE = '3';
            expect(resolveFleetSize()).toBe(3);
            delete process.env.WSG_CLUSTER_SIZE;
            delete process.env.WSG_EXPECTED_CLUSTER_SIZE;
            expect(resolveFleetSize()).toBe(1);
        } finally {
            process.env = saved;
        }
    });

    test('one failed command does not disable the shared counter for good', async () => {
        const redis = fakeRedis();
        const a = pod(redis, null, { clusterSize: 2 });
        const now = jest.spyOn(Date, 'now');
        const incr = redis.incr;
        redis.incr = async () => { throw new Error('slow'); };
        await a.router.getNextSequenceAsync('chat:x');
        redis.incr = incr;
        expect(a.router.isSeqRedisBacked()).toBe(false);
        now.mockReturnValue(Date.now() + 60_000);
        expect(a.router.isSeqRedisBacked()).toBe(true);
        now.mockRestore();
    });
});

describe('moved-client teardown', () => {
    const { movedAwayHandler } = require('../src/core/moved-client');

    test('call, room and cursor drop local bookkeeping without their disconnect handler', () => {
        const call = { handleDisconnect: jest.fn(), dropLobbyWatcher: jest.fn(), participantUserIds: new Map([['x', 'u']]), clientToCalls: new Map([['x', new Set()]]), roomLobbyPresence: new Map([['l', new Set(['x'])]]) };
        const room = { handleDisconnect: jest.fn(), clientToSubscriptions: new Map([['x', new Set(['s'])]]), roomSubscribers: new Map([['s', new Set(['x'])]]), indexSubscribers: new Set(['x']) };
        const cursor = { onClientDisconnect: jest.fn(), clientCursors: new Map([['x', { channel: 'c' }]]), channelCursors: new Map([['c', new Map([['x', {}]])]]), cursorUpdateThrottle: new Map([['x', 1]]) };
        for (const [name, service] of Object.entries({ call, room, cursor })) movedAwayHandler(name, service).call(service, 'x');
        expect(call.handleDisconnect).not.toHaveBeenCalled();
        expect(call.dropLobbyWatcher).toHaveBeenCalledWith('x');
        expect(call.roomLobbyPresence.size + call.participantUserIds.size).toBe(0);
        expect(room.handleDisconnect).not.toHaveBeenCalled();
        expect(room.roomSubscribers.size + room.indexSubscribers.size).toBe(0);
        expect(cursor.onClientDisconnect).not.toHaveBeenCalled();
        expect(cursor.channelCursors.size).toBe(0);
    });

    test('the library services still have the fields this relies on', () => {
        const { CallService } = require('@connorhoehn/realtime-modules/call');
        const { RoomService } = require('@connorhoehn/realtime-modules/room');
        const { CursorService } = require('@connorhoehn/realtime-modules/cursor');
        const source = (C) => C.toString();
        for (const f of ['dropLobbyWatcher', 'participantUserIds', 'clientToCalls', 'roomLobbyPresence']) expect(source(CallService)).toContain(f);
        for (const f of ['clientToSubscriptions', 'roomSubscribers', 'indexSubscribers']) expect(source(RoomService)).toContain(f);
        for (const f of ['clientCursors', 'channelCursors', 'cursorUpdateThrottle']) expect(source(CursorService)).toContain(f);
    });
});
