// test/message-router.test.js
//
// Tests for MessageRouter local-state operations: client registration,
// channel subscribe/unsubscribe, sequence counter, stats, interceptor
// registration, and Redis health monitoring.  No real Redis or nodeManager
// needed — all external collaborators are mocked.

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeNodeManager() {
    const channelToClients = new Map();
    return {
        nodeId: 'node-test-1',
        channelToClients,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
    };
}

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(0);
    return ee;
}

function makeRouter(opts = {}) {
    const nodeManager = opts.nodeManager || makeNodeManager();
    const pub = opts.pub !== undefined ? opts.pub : makeRedis();
    const sub = opts.sub !== undefined ? opts.sub : makeRedis();
    const logger = new NoopLogger();
    const router = new MessageRouter(nodeManager, pub, sub, logger);
    return { router, nodeManager, pub, sub };
}

// ─── null Redis → redisAvailable=false ───────────────────────────────────────

describe('MessageRouter — null Redis', () => {
    test('sets redisAvailable=false when both Redis clients are null', () => {
        const { router } = makeRouter({ pub: null, sub: null });
        expect(router.redisAvailable).toBe(false);
    });
});

// ─── Redis health monitoring ──────────────────────────────────────────────────

describe('MessageRouter — Redis health monitoring', () => {
    test('publisher error with connection code sets redisAvailable=false', () => {
        const { router, pub } = makeRouter();
        pub.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
        expect(router.redisAvailable).toBe(false);
    });

    test('publisher ready event sets redisAvailable=true after it was false', () => {
        const { router, pub } = makeRouter();
        pub.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
        pub.emit('ready');
        expect(router.redisAvailable).toBe(true);
    });

    test('subscriber error with connection code sets redisAvailable=false', () => {
        const { router, sub } = makeRouter();
        sub.emit('error', Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
        expect(router.redisAvailable).toBe(false);
    });

    test('non-connection error code does not change redisAvailable', () => {
        const { router, pub } = makeRouter();
        pub.emit('error', Object.assign(new Error('boom'), { code: 'ERR_OTHER' }));
        expect(router.redisAvailable).toBe(true);
    });
});

// ─── registerLocalClient / getClientData ─────────────────────────────────────

describe('MessageRouter — registerLocalClient / getClientData', () => {
    test('getClientData returns null for unknown client', () => {
        const { router } = makeRouter();
        expect(router.getClientData('no-such')).toBeNull();
    });

    test('registerLocalClient stores client and getClientData returns it', () => {
        const { router } = makeRouter();
        const ws = {};
        router.registerLocalClient('c1', ws, { userId: 'u-1' });
        const data = router.getClientData('c1');
        expect(data).not.toBeNull();
        expect(data.clientId).toBe('c1');
        expect(data.metadata.userId).toBe('u-1');
        expect(data.channels).toEqual([]);
    });

    test('registerLocalClient calls nodeManager.registerClient', () => {
        const { router, nodeManager } = makeRouter();
        router.registerLocalClient('c1', {}, { role: 'viewer' });
        expect(nodeManager.registerClient).toHaveBeenCalledWith('c1', { role: 'viewer' });
    });
});

// ─── unregisterLocalClient ────────────────────────────────────────────────────

describe('MessageRouter — unregisterLocalClient', () => {
    test('removes client from localClients', async () => {
        const { router } = makeRouter();
        router.registerLocalClient('c1', {});
        await router.unregisterLocalClient('c1');
        expect(router.localClients.has('c1')).toBe(false);
    });

    test('calls nodeManager.unregisterClient', async () => {
        const { router, nodeManager } = makeRouter();
        router.registerLocalClient('c1', {});
        await router.unregisterLocalClient('c1');
        expect(nodeManager.unregisterClient).toHaveBeenCalledWith('c1');
    });

    test('no-op for unknown clientId', async () => {
        const { router } = makeRouter();
        await expect(router.unregisterLocalClient('nobody')).resolves.not.toThrow();
    });
});

// ─── subscribeToChannel / unsubscribeFromChannel ──────────────────────────────

describe('MessageRouter — subscribeToChannel / unsubscribeFromChannel', () => {
    test('subscribeToChannel adds channel to client set and returns true', async () => {
        const { router, nodeManager } = makeRouter();
        router.registerLocalClient('c1', {});
        const result = await router.subscribeToChannel('c1', 'room:1');
        expect(result).toBe(true);
        expect(router.localClients.get('c1').channels.has('room:1')).toBe(true);
        expect(nodeManager.subscribeClientToChannel).toHaveBeenCalledWith('c1', 'room:1');
    });

    test('subscribeToChannel on unknown client returns false', async () => {
        const { router } = makeRouter();
        const result = await router.subscribeToChannel('nobody', 'room:1');
        expect(result).toBe(false);
    });

    test('unsubscribeFromChannel removes channel from client set', async () => {
        const { router } = makeRouter();
        router.registerLocalClient('c1', {});
        await router.subscribeToChannel('c1', 'room:1');
        await router.unsubscribeFromChannel('c1', 'room:1');
        expect(router.localClients.get('c1').channels.has('room:1')).toBe(false);
    });

    test('second subscribe to same channel does not call subscribeToRedisChannel twice', async () => {
        const { router, sub } = makeRouter();
        router.registerLocalClient('c1', {});
        router.registerLocalClient('c2', {});
        await router.subscribeToChannel('c1', 'room:shared');
        await router.subscribeToChannel('c2', 'room:shared');
        // Redis subscribe called once for the channel route (on first sub)
        const routeCalls = sub.subscribe.mock.calls.filter(
            ([ch]) => ch === 'websocket:route:room:shared',
        );
        expect(routeCalls.length).toBe(1);
    });

    test('last-subscriber unsubscribe clears channelSequences entry (happy path)', async () => {
        const { router } = makeRouter();
        router.registerLocalClient('c1', {});
        await router.subscribeToChannel('c1', 'room:ephemeral');
        // Bump sequence so an entry exists
        router.getNextSequence('room:ephemeral');
        expect(router.channelSequences.has('room:ephemeral')).toBe(true);
        await router.unsubscribeFromChannel('c1', 'room:ephemeral');
        expect(router.channelSequences.has('room:ephemeral')).toBe(false);
    });

    test('error path during unregisterLocalClient still clears channelSequences for last subscriber', async () => {
        // Reproduces the leak path documented in QUALITY-ANALYSIS.md:218 —
        // unsubscribeFromChannel throws, force-cleanup runs, must drop the
        // sequence entry instead of leaking it forever.
        const nodeManager = makeNodeManager();
        // Make unsubscribeClientFromChannel throw to trigger the catch branch
        nodeManager.unsubscribeClientFromChannel = jest.fn()
            .mockRejectedValue(new Error('redis down'));
        // Seed reverse index so the catch-branch's force-cleanup sees the client
        nodeManager.channelToClients.set('room:dying', new Set(['c1']));
        nodeManager.getClientsForChannel = (ch) =>
            nodeManager.channelToClients.get(ch) || new Set();

        const { router } = makeRouter({ nodeManager });
        router.registerLocalClient('c1', {});
        await router.subscribeToChannel('c1', 'room:dying');
        router.getNextSequence('room:dying');
        expect(router.channelSequences.has('room:dying')).toBe(true);

        await router.unregisterLocalClient('c1');

        expect(router.channelSequences.has('room:dying')).toBe(false);
        expect(nodeManager.channelToClients.has('room:dying')).toBe(false);
    });
});

// ─── getClientsByUserId ──────────────────────────────────────────────────────

describe('MessageRouter — getClientsByUserId (M3 split seam)', () => {
    function registerWithUser(router, clientId, userId) {
        router.registerLocalClient(clientId, {}, { userContext: { userId } });
    }

    test('returns empty array when userIds is empty or non-array', () => {
        const { router } = makeRouter();
        registerWithUser(router, 'c1', 'u1');
        expect(router.getClientsByUserId([])).toEqual([]);
        expect(router.getClientsByUserId(null)).toEqual([]);
        expect(router.getClientsByUserId(undefined)).toEqual([]);
    });

    test('resolves matching clientIds via userContext.userId', () => {
        const { router } = makeRouter();
        registerWithUser(router, 'c1', 'u1');
        registerWithUser(router, 'c2', 'u2');
        registerWithUser(router, 'c3', 'u1'); // 2nd tab for u1
        const matches = router.getClientsByUserId(['u1']);
        const clientIds = matches.map((m) => m.clientId).sort();
        expect(clientIds).toEqual(['c1', 'c3']);
        expect(matches.every((m) => m.userId === 'u1')).toBe(true);
    });

    test('respects excludeClientId (sender exclusion)', () => {
        const { router } = makeRouter();
        registerWithUser(router, 'c1', 'u1');
        registerWithUser(router, 'c2', 'u1');
        const matches = router.getClientsByUserId(['u1'], 'c1');
        expect(matches.map((m) => m.clientId)).toEqual(['c2']);
    });

    test('skips clients without userContext (anonymous connections)', () => {
        const { router } = makeRouter();
        router.registerLocalClient('anon', {}, {}); // no userContext
        registerWithUser(router, 'c1', 'u1');
        const matches = router.getClientsByUserId(['u1']);
        expect(matches.map((m) => m.clientId)).toEqual(['c1']);
    });

    test('returns shape { clientId, userId } per match (M3 forward-compat)', () => {
        const { router } = makeRouter();
        registerWithUser(router, 'c1', 'u1');
        const matches = router.getClientsByUserId(['u1']);
        expect(matches[0]).toEqual({ clientId: 'c1', userId: 'u1' });
    });
});

// ─── getNextSequence ──────────────────────────────────────────────────────────

describe('MessageRouter — getNextSequence', () => {
    test('returns 1 on first call for a channel', () => {
        const { router } = makeRouter();
        expect(router.getNextSequence('ch:1')).toBe(1);
    });

    test('increments monotonically per channel', () => {
        const { router } = makeRouter();
        router.getNextSequence('ch:1');
        router.getNextSequence('ch:1');
        expect(router.getNextSequence('ch:1')).toBe(3);
    });

    test('different channels have independent counters', () => {
        const { router } = makeRouter();
        router.getNextSequence('ch:A');
        router.getNextSequence('ch:A');
        expect(router.getNextSequence('ch:B')).toBe(1);
    });
});

// ─── getStats / getChannelDistribution ───────────────────────────────────────

describe('MessageRouter — getStats / getChannelDistribution', () => {
    test('getStats returns expected shape with zero clients', () => {
        const { router } = makeRouter();
        const stats = router.getStats();
        expect(stats.nodeId).toBe('node-test-1');
        expect(stats.localClients).toBe(0);
        expect(stats.subscribedChannels).toBe(0);
        expect(typeof stats.channelDistribution).toBe('object');
    });

    test('getChannelDistribution counts clients per channel', async () => {
        const { router } = makeRouter();
        router.registerLocalClient('c1', {});
        router.registerLocalClient('c2', {});
        await router.subscribeToChannel('c1', 'room:x');
        await router.subscribeToChannel('c2', 'room:x');
        await router.subscribeToChannel('c1', 'room:y');
        const dist = router.getChannelDistribution();
        expect(dist['room:x']).toBe(2);
        expect(dist['room:y']).toBe(1);
    });
});

// ─── onRemoteChannelMessage ───────────────────────────────────────────────────

describe('MessageRouter — onRemoteChannelMessage', () => {
    test('registers interceptor under the given label', () => {
        const { router } = makeRouter();
        const cb = jest.fn();
        router.onRemoteChannelMessage('my-svc', cb);
        expect(router.channelMessageInterceptors.get('my-svc')).toBe(cb);
    });

    test('second registration under same label replaces first', () => {
        const { router } = makeRouter();
        const cb1 = jest.fn();
        const cb2 = jest.fn();
        router.onRemoteChannelMessage('my-svc', cb1);
        router.onRemoteChannelMessage('my-svc', cb2);
        expect(router.channelMessageInterceptors.get('my-svc')).toBe(cb2);
        expect(router.channelMessageInterceptors.size).toBe(1);
    });
});
