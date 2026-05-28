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

// ─── R2 bug #6: concurrent broadcast / unregister race ──────────────────────
//
// Reproduces the race documented in R2's audit: when sendToLocalClient hits
// a dead socket, it used to synchronously fire-and-forget unregisterLocalClient,
// which mutates nodeManager.channelToClients. A second concurrent broadcast on
// the same channel would iterate the live, mutating Set and could double-send
// or skip recipients.
//
// Fix is two-layered:
//   1. nodeManager.getClientsForChannel returns a defensive copy → bounds the
//      iteration risk for any single broadcast loop
//   2. sendToLocalClient defers the cleanup via setImmediate + coalesces
//      duplicate scheduling per clientId → cross-broadcast cleanup runs after
//      the current macrotask, never mid-iteration
describe('MessageRouter — concurrent broadcast / unregister race (R2 #6)', () => {
    function makeFakeWs({ dead = false } = {}) {
        const sent = [];
        return {
            readyState: 1, // WebSocket.OPEN — broadcast still tries to send
            sent,
            send(msg) {
                if (dead) {
                    // Simulate a socket that errors on write (e.g. RST after
                    // OPEN-state was last polled). This is the catch branch
                    // that previously floated unregisterLocalClient.
                    throw new Error('EPIPE: dead socket');
                }
                sent.push(msg);
            },
        };
    }

    // Real-shape nodeManager whose subscribeClientToChannel/unsubscribeClientFromChannel
    // mutate channelToClients exactly like the production class — the race is in the
    // mutation timing, so we need real Set mutations, not jest.fn() stubs.
    function makeRealishNodeManager() {
        const channelToClients = new Map();
        return {
            nodeId: 'node-test-race',
            channelToClients,
            registerClient: jest.fn(),
            unregisterClient: jest.fn().mockResolvedValue(undefined),
            subscribeClientToChannel: jest.fn(async (clientId, channel) => {
                if (!channelToClients.has(channel)) {
                    channelToClients.set(channel, new Set());
                }
                channelToClients.get(channel).add(clientId);
            }),
            unsubscribeClientFromChannel: jest.fn(async (clientId, channel) => {
                const s = channelToClients.get(channel);
                if (!s) return;
                s.delete(clientId);
                if (s.size === 0) channelToClients.delete(channel);
            }),
            getClientsForChannel(channel) {
                // Mirror the production defensive copy
                return new Set(channelToClients.get(channel) || []);
            },
        };
    }

    test('getClientsForChannel returns a defensive copy (mutation does not leak)', () => {
        const NodeManager = require('../src/core/node-manager');
        const nm = new NodeManager(null, new NoopLogger());
        nm.channelToClients.set('room:1', new Set(['a', 'b', 'c']));

        const snap = nm.getClientsForChannel('room:1');
        snap.delete('a');
        snap.add('z');

        // Underlying live Set must be untouched
        const live = nm.channelToClients.get('room:1');
        expect(live.has('a')).toBe(true);
        expect(live.has('z')).toBe(false);
        expect(live.size).toBe(3);
    });

    test('sendToLocalClient defers unregister via setImmediate + coalesces duplicates', async () => {
        const { router } = makeRouter({ nodeManager: makeRealishNodeManager() });
        const ws = makeFakeWs({ dead: true });
        router.registerLocalClient('dead-1', ws);

        // First failure schedules the deferred cleanup
        router.sendToLocalClient('dead-1', { type: 'x' });
        expect(router._pendingUnregisters.has('dead-1')).toBe(true);
        // Synchronously, the client is STILL present (not yet unregistered)
        expect(router.localClients.has('dead-1')).toBe(true);

        // Second failure on the same dead client coalesces — same Promise
        const p1 = router._pendingUnregisters.get('dead-1');
        router.sendToLocalClient('dead-1', { type: 'y' });
        const p2 = router._pendingUnregisters.get('dead-1');
        expect(p2).toBe(p1);

        // Drain — now the unregister actually runs
        await router.drainPendingUnregisters();
        expect(router.localClients.has('dead-1')).toBe(false);
        expect(router._pendingUnregisters.size).toBe(0);
    });

    test('concurrent broadcasts see consistent recipient set despite mid-flight dead-socket cleanup', async () => {
        const nodeManager = makeRealishNodeManager();
        const { router } = makeRouter({ nodeManager });

        // 1 healthy, 2 dead, 1 healthy. All on the same channel.
        const wsHealthy1 = makeFakeWs();
        const wsDead1 = makeFakeWs({ dead: true });
        const wsDead2 = makeFakeWs({ dead: true });
        const wsHealthy2 = makeFakeWs();

        router.registerLocalClient('h1', wsHealthy1);
        router.registerLocalClient('d1', wsDead1);
        router.registerLocalClient('d2', wsDead2);
        router.registerLocalClient('h2', wsHealthy2);

        await router.subscribeToChannel('h1', 'room:race');
        await router.subscribeToChannel('d1', 'room:race');
        await router.subscribeToChannel('d2', 'room:race');
        await router.subscribeToChannel('h2', 'room:race');

        // First broadcast: should attempt all 4 sends. The 2 dead sockets
        // schedule deferred cleanups but DO NOT mutate channelToClients
        // synchronously.
        router.broadcastToLocalChannel('room:race', { type: 'first', n: 1 });

        // Two cleanups should be pending; live channelToClients still has all 4.
        expect(router._pendingUnregisters.size).toBe(2);
        expect(nodeManager.channelToClients.get('room:race').size).toBe(4);

        // Second concurrent broadcast (BEFORE setImmediate has fired). Even
        // though it sees all 4 clients in the snapshot, the dead ones simply
        // throw again and re-coalesce onto the same pending cleanup. Crucially,
        // healthy recipients receive EXACTLY ONE copy each (no double-send,
        // no skip).
        router.broadcastToLocalChannel('room:race', { type: 'second', n: 2 });

        // Healthy clients each got both broadcasts, in order
        expect(wsHealthy1.sent.length).toBe(2);
        expect(wsHealthy2.sent.length).toBe(2);
        expect(JSON.parse(wsHealthy1.sent[0]).type).toBe('first');
        expect(JSON.parse(wsHealthy1.sent[1]).type).toBe('second');
        expect(JSON.parse(wsHealthy2.sent[0]).type).toBe('first');
        expect(JSON.parse(wsHealthy2.sent[1]).type).toBe('second');

        // Pending cleanups still coalesced to 2 (not 4)
        expect(router._pendingUnregisters.size).toBe(2);

        // Drain the deferred cleanups — dead clients should now be gone
        await router.drainPendingUnregisters();

        expect(router.localClients.has('d1')).toBe(false);
        expect(router.localClients.has('d2')).toBe(false);
        expect(router.localClients.has('h1')).toBe(true);
        expect(router.localClients.has('h2')).toBe(true);

        // After cleanup, channelToClients should reflect only the healthy 2
        const remaining = nodeManager.channelToClients.get('room:race');
        expect(remaining.size).toBe(2);
        expect(remaining.has('h1')).toBe(true);
        expect(remaining.has('h2')).toBe(true);

        // A third broadcast post-cleanup hits only the healthy clients
        router.broadcastToLocalChannel('room:race', { type: 'third', n: 3 });
        expect(wsHealthy1.sent.length).toBe(3);
        expect(wsHealthy2.sent.length).toBe(3);
    });

    test('drainPendingUnregisters resolves immediately when no cleanups are pending', async () => {
        const { router } = makeRouter();
        await expect(router.drainPendingUnregisters()).resolves.toBeUndefined();
    });
});

// ─── getClientsByUserId ──────────────────────────────────────────────────────

describe('MessageRouter — getClientsByUserId (M3 split seam)', () => {
    function registerWithUser(router, clientId, userId) {
        router.registerLocalClient(clientId, {}, { userContext: { userId } });
    }

    test('returns empty array when userIds is empty or non-array', async () => {
        const { router } = makeRouter();
        registerWithUser(router, 'c1', 'u1');
        await expect(router.getClientsByUserId([])).resolves.toEqual([]);
        await expect(router.getClientsByUserId(null)).resolves.toEqual([]);
        await expect(router.getClientsByUserId(undefined)).resolves.toEqual([]);
    });

    test('resolves matching clientIds via userContext.userId', async () => {
        const { router } = makeRouter();
        registerWithUser(router, 'c1', 'u1');
        registerWithUser(router, 'c2', 'u2');
        registerWithUser(router, 'c3', 'u1'); // 2nd tab for u1
        const matches = await router.getClientsByUserId(['u1']);
        const clientIds = matches.map((m) => m.clientId).sort();
        expect(clientIds).toEqual(['c1', 'c3']);
        expect(matches.every((m) => m.userId === 'u1')).toBe(true);
    });

    test('respects excludeClientId (sender exclusion)', async () => {
        const { router } = makeRouter();
        registerWithUser(router, 'c1', 'u1');
        registerWithUser(router, 'c2', 'u1');
        const matches = await router.getClientsByUserId(['u1'], 'c1');
        expect(matches.map((m) => m.clientId)).toEqual(['c2']);
    });

    test('skips clients without userContext (anonymous connections)', async () => {
        const { router } = makeRouter();
        router.registerLocalClient('anon', {}, {}); // no userContext
        registerWithUser(router, 'c1', 'u1');
        const matches = await router.getClientsByUserId(['u1']);
        expect(matches.map((m) => m.clientId)).toEqual(['c1']);
    });

    test('returns shape { clientId, userId, nodeId } per match (cross-node aware)', async () => {
        const { router } = makeRouter();
        registerWithUser(router, 'c1', 'u1');
        const matches = await router.getClientsByUserId(['u1']);
        expect(matches[0]).toEqual({ clientId: 'c1', userId: 'u1', nodeId: 'node-test-1' });
    });

    test('merges cross-node entries from nodeManager.getClientsForUsers', async () => {
        const nodeManager = makeNodeManager();
        nodeManager.getClientsForUsers = jest.fn().mockResolvedValue([
            { userId: 'u1', clientId: 'remote-c9', nodeId: 'peer-node' },
        ]);
        const { router } = makeRouter({ nodeManager });
        registerWithUser(router, 'c1', 'u1');
        const matches = await router.getClientsByUserId(['u1']);
        const byClient = Object.fromEntries(matches.map((m) => [m.clientId, m]));
        expect(byClient['c1'].nodeId).toBe('node-test-1');
        expect(byClient['remote-c9'].nodeId).toBe('peer-node');
        expect(nodeManager.getClientsForUsers).toHaveBeenCalledWith(['u1']);
    });

    test('local entry wins when same clientId appears in both local map and Redis hash', async () => {
        const nodeManager = makeNodeManager();
        // Simulate the index returning the same clientId we hold locally
        // (the normal case — every local client writes to the hash).
        nodeManager.getClientsForUsers = jest.fn().mockResolvedValue([
            { userId: 'u1', clientId: 'c1', nodeId: 'node-test-1' },
        ]);
        const { router } = makeRouter({ nodeManager });
        registerWithUser(router, 'c1', 'u1');
        const matches = await router.getClientsByUserId(['u1']);
        expect(matches).toHaveLength(1);
        expect(matches[0]).toEqual({ clientId: 'c1', userId: 'u1', nodeId: 'node-test-1' });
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

// ─── channelSequences send-only eviction (E2 follow-up) ──────────────────────
//
// A node that ONLY publishes to a channel (no local subscribers) bumps
// channelSequences via getNextSequence() but never hits the subscriber-side
// cleanup. The periodic sweeper bounds the Map by evicting entries idle
// longer than the TTL — but only for channels NOT currently in
// subscribedChannels, so we never drop counters for channels we're actively
// serving.
describe('MessageRouter — channelSequences send-only eviction', () => {
    test('sweeper evicts entries idle past TTL on send-only channels', () => {
        const { router } = makeRouter();
        // Tighten TTL so the test does not have to fast-forward 5 minutes
        router._channelSequencesTtlMs = 50;

        // Simulate the publish-only path: getNextSequence is called but
        // the channel was never subscribed locally.
        router.getNextSequence('room:send-only-1');
        router.getNextSequence('room:send-only-2');
        expect(router.channelSequences.has('room:send-only-1')).toBe(true);
        expect(router.channelSequences.has('room:send-only-2')).toBe(true);

        // Fast-forward virtually past TTL by passing a forged "now"
        const future = Date.now() + 10_000;
        const evicted = router._sweepIdleChannelSequences(future);
        expect(evicted).toBe(2);
        expect(router.channelSequences.has('room:send-only-1')).toBe(false);
        expect(router.channelSequences.has('room:send-only-2')).toBe(false);
        expect(router.channelSequenceLastTouch.size).toBe(0);
    });

    test('sweeper does NOT evict entries for channels still in subscribedChannels', async () => {
        const { router } = makeRouter();
        router._channelSequencesTtlMs = 50;

        router.registerLocalClient('c1', {});
        await router.subscribeToChannel('c1', 'room:active');
        router.getNextSequence('room:active');
        expect(router.subscribedChannels.has('room:active')).toBe(true);

        const future = Date.now() + 10_000;
        const evicted = router._sweepIdleChannelSequences(future);
        expect(evicted).toBe(0);
        expect(router.channelSequences.has('room:active')).toBe(true);
    });

    test('Map size stays bounded under repeated send-only publishing across many channels', () => {
        const { router } = makeRouter();
        router._channelSequencesTtlMs = 1; // any positive value

        // Simulate a node that fan-publishes to 500 ephemeral channels with
        // no local subscriber for any of them.
        for (let i = 0; i < 500; i++) {
            router.getNextSequence(`room:ephem:${i}`);
        }
        expect(router.channelSequences.size).toBe(500);

        const future = Date.now() + 1000;
        router._sweepIdleChannelSequences(future);
        expect(router.channelSequences.size).toBe(0);
        expect(router.channelSequenceLastTouch.size).toBe(0);
    });

    test('cleanup() stops the sweep timer (no dangling interval)', async () => {
        const { router } = makeRouter();
        expect(router._channelSequencesSweepTimer).not.toBeNull();
        await router.cleanup();
        expect(router._channelSequencesSweepTimer).toBeNull();
    });

    test('recent (sub-TTL) entries are NOT evicted', () => {
        const { router } = makeRouter();
        router._channelSequencesTtlMs = 5 * 60 * 1000; // default

        router.getNextSequence('room:fresh');
        // "Now" — entry is freshly written, should survive sweep
        const evicted = router._sweepIdleChannelSequences(Date.now());
        expect(evicted).toBe(0);
        expect(router.channelSequences.has('room:fresh')).toBe(true);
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

// ─── attachRoomOwnership (R5 #3 — DI seam) ───────────────────────────────────

describe('MessageRouter — attachRoomOwnership (DI seam)', () => {
    const PRIOR_FLAG = process.env.WSG_ENABLE_OWNERSHIP_ROUTING;

    afterEach(() => {
        if (PRIOR_FLAG === undefined) {
            delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        } else {
            process.env.WSG_ENABLE_OWNERSHIP_ROUTING = PRIOR_FLAG;
        }
    });

    test('attachRoomOwnership wires the service onto _roomOwnershipService', () => {
        const { router } = makeRouter();
        const svc = { isEnabled: () => true, getOwner: () => null };
        expect(router._roomOwnershipService).toBeNull();
        router.attachRoomOwnership(svc);
        expect(router._roomOwnershipService).toBe(svc);
    });

    test('attachRoomOwnership is idempotent for the same instance', () => {
        const { router } = makeRouter();
        const svc = { isEnabled: () => true, getOwner: () => null };
        router.attachRoomOwnership(svc);
        router.attachRoomOwnership(svc);
        expect(router._roomOwnershipService).toBe(svc);
    });

    test('attachRoomOwnership ignores falsy input', () => {
        const { router } = makeRouter();
        router.attachRoomOwnership(null);
        router.attachRoomOwnership(undefined);
        expect(router._roomOwnershipService).toBeNull();
    });

    test('DI-attached service is preferred over the lazy-require fallback in sendToChannel', async () => {
        // With DI attached and the ownership flag on, the broadcast path
        // must consult the DI'd service (isEnabled / getOwner) and never
        // touch the lazy-require cache. Uses chat:* (owner-routed since
        // PR-W1.4) so the predicate engages.
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        const { router } = makeRouter({ pub: null, sub: null });

        const isEnabled = jest.fn().mockReturnValue(true);
        const getOwner = jest.fn().mockReturnValue({ isLocal: true, ownerId: 'self' });
        const svc = {
            isEnabled,
            getOwner,
            getPeerMessaging: () => null,
        };
        router.attachRoomOwnership(svc);

        await router.sendToChannel('chat:di', { type: 'x' });

        expect(isEnabled).toHaveBeenCalled();
        expect(getOwner).toHaveBeenCalledWith('chat:di');
        // Lazy-require cache must NOT have been initialized — DI short-circuits.
        expect(router._roomOwnershipServiceCached).toBeUndefined();
    });

    test('lazy-require fallback still kicks in when attachRoomOwnership was never called', async () => {
        // Backward-compat: tests/bootstrap paths that flip the flag without
        // wiring DI must still see the lazy-bootstrap path engage. We don't
        // assert on the singleton itself (would pull in the cluster); we
        // just assert the pending-sentinel transition happens. Uses chat:*
        // (owner-routed since PR-W1.4) so the predicate engages.
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        const { router } = makeRouter({ pub: null, sub: null });

        expect(router._roomOwnershipService).toBeNull();
        expect(router._roomOwnershipServiceCached).toBeUndefined();

        await router.sendToChannel('chat:lazy', { type: 'x' });

        // Sentinel was set (null = "pending" or "failed"); the value
        // transitioned away from `undefined`, proving the fallback ran.
        expect(router).toHaveProperty('_roomOwnershipServiceCached');
        expect(router._roomOwnershipServiceCached === null
            || typeof router._roomOwnershipServiceCached === 'object').toBe(true);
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

// ─── sendError ────────────────────────────────────────────────────────────────

describe('MessageRouter — sendError', () => {
    test('calls sendToClient with type=error, code, message, and timestamp', () => {
        const { router } = makeRouter({ pub: null, sub: null });
        router.registerLocalClient('c1', { send: jest.fn() }, {});
        const sendSpy = jest.spyOn(router, 'sendToClient').mockResolvedValue(true);

        router.sendError('c1', 'RATE_LIMITED', 'Too many messages');

        expect(sendSpy).toHaveBeenCalledWith('c1', expect.objectContaining({
            type: 'error',
            code: 'RATE_LIMITED',
            message: 'Too many messages',
        }));
        sendSpy.mockRestore();
    });
});

// ─── getChannelClients ────────────────────────────────────────────────────────

describe('MessageRouter — getChannelClients', () => {
    test('delegates to nodeManager.getClientsForChannel and returns an array', () => {
        const nodeManager = makeNodeManager();
        nodeManager.getClientsForChannel.mockReturnValue(new Set(['c1', 'c2']));
        const { router } = makeRouter({ nodeManager, pub: null, sub: null });

        const result = router.getChannelClients('room:1');

        expect(Array.isArray(result)).toBe(true);
        expect(result).toContain('c1');
        expect(result).toContain('c2');
        expect(nodeManager.getClientsForChannel).toHaveBeenCalledWith('room:1');
    });

    test('returns empty array for a channel with no clients', () => {
        const { router } = makeRouter({ pub: null, sub: null });

        const result = router.getChannelClients('room:empty');

        expect(result).toEqual([]);
    });
});

// ─── setupRedisHealthMonitoring ───────────────────────────────────────────────

describe('MessageRouter — setupRedisHealthMonitoring', () => {
    test('sets redisAvailable=false and returns early when redis is null', () => {
        const { router } = makeRouter({ pub: null, sub: null });
        // already null — should not throw
        expect(() => router.setupRedisHealthMonitoring()).not.toThrow();
        expect(router.redisAvailable).toBe(false);
    });

    test('sets redisAvailable=false when publisher emits a connection error', () => {
        const pub = makeRedis();
        const sub = makeRedis();
        const { router } = makeRouter({ pub, sub });
        router.setupRedisHealthMonitoring();

        const err = new Error('refused');
        err.code = 'ECONNREFUSED';
        pub.emit('error', err);

        expect(router.redisAvailable).toBe(false);
    });

    test('sets redisAvailable=true when publisher emits ready', () => {
        const pub = makeRedis();
        const sub = makeRedis();
        const { router } = makeRouter({ pub, sub });
        router.redisAvailable = false;
        router.setupRedisHealthMonitoring();

        pub.emit('ready');

        expect(router.redisAvailable).toBe(true);
    });

    test('sets redisAvailable=false when subscriber emits a connection error', () => {
        const pub = makeRedis();
        const sub = makeRedis();
        const { router } = makeRouter({ pub, sub });
        router.setupRedisHealthMonitoring();

        const err = new Error('reset');
        err.code = 'ECONNRESET';
        sub.emit('error', err);

        expect(router.redisAvailable).toBe(false);
    });

    test('does NOT flip redisAvailable for non-connection errors', () => {
        const pub = makeRedis();
        const sub = makeRedis();
        const { router } = makeRouter({ pub, sub });
        router.redisAvailable = true;
        router.setupRedisHealthMonitoring();

        const err = new Error('something else');
        err.code = 'ERR_UNKNOWN';
        pub.emit('error', err);

        expect(router.redisAvailable).toBe(true);
    });
});

// ─── _startChannelSequencesSweeper ───────────────────────────────────────────

describe('MessageRouter — _startChannelSequencesSweeper', () => {
    test('creates a non-null sweep timer', () => {
        const { router } = makeRouter({ pub: null, sub: null });
        // constructor already calls it; timer should exist
        expect(router._channelSequencesSweepTimer).not.toBeNull();
        router.cleanup().catch(() => {});
    });

    test('is idempotent — second call does not replace the existing timer', async () => {
        const { router } = makeRouter({ pub: null, sub: null });
        const firstTimer = router._channelSequencesSweepTimer;

        router._startChannelSequencesSweeper();

        expect(router._channelSequencesSweepTimer).toBe(firstTimer);
        await router.cleanup();
    });
});
