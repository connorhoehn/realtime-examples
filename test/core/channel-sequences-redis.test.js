// test/core/channel-sequences-redis.test.js
//
// audit #15 (sev-3): MessageRouter.channelSequences was per-node, so at N>1
// each gateway pod assigned its own monotonic sequence. Two pods publishing
// to the same channel emitted overlapping seq numbers, breaking reordering
// buffers on the client.
//
// The fix: getNextSequenceAsync() uses Redis `INCR channel:seq:<channel>`
// — atomic, cluster-wide — when clusterSize >= 2 and Redis is healthy.
// N=1 keeps the in-memory fast path. Redis errors / timeouts pin the
// limiter to in-memory until the next `ready` event.
//
// This suite covers:
//   1. INCR returns monotonic values on the Redis path.
//   2. Two simulated nodes incrementing the same channel produce a
//      strictly monotonic single shared sequence (the whole point).
//   3. Redis down → falls back to in-memory.
//   4. N=1 → never touches Redis.
//   5. INCR spike (timeout) → degrade flag set + in-memory fallback.

const EventEmitter = require('events');
const MessageRouter = require('../../src/core/message-router');

class NoopLogger {
    debug() {}
    info() {}
    warn() {}
    error() {}
}

function makeNodeManager(nodeId = 'node-A') {
    return {
        nodeId,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
        getNodesForChannel: jest.fn().mockResolvedValue([]),
    };
}

/**
 * Cluster-wide Redis mock — a single state object shared across every
 * "node" so INCR on the same key from different routers returns a single
 * strictly-monotonic sequence per key. This is exactly how a real Redis
 * cluster behaves; tests assert that property directly.
 */
function makeSharedRedis() {
    const ee = new EventEmitter();
    const store = new Map(); // key -> integer counter
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(0);
    ee.incr = jest.fn(async (key) => {
        const next = (store.get(key) || 0) + 1;
        store.set(key, next);
        return next;
    });
    ee.expire = jest.fn().mockResolvedValue(1);
    ee._store = store;
    return ee;
}

function makeRouter({ nodeId = 'node-A', clusterSize = 2, pub, sub } = {}) {
    const nodeManager = makeNodeManager(nodeId);
    const _pub = pub || makeSharedRedis();
    const _sub = sub || makeSharedRedis();
    const logger = new NoopLogger();
    const router = new MessageRouter(
        nodeManager,
        _pub,
        _sub,
        logger,
        null, // sessionService
        null, // pubSub
        { clusterSize },
    );
    return { router, nodeManager, pub: _pub, sub: _sub };
}

describe('MessageRouter — getNextSequenceAsync (audit #15)', () => {
    afterEach(async () => {
        // PeriodicSweep timers are unref'd but explicit cleanup keeps
        // jest --detectOpenHandles clean.
        jest.clearAllMocks();
    });

    test('INCR returns monotonic values on a single node', async () => {
        const { router, pub } = makeRouter({ clusterSize: 2 });

        expect(router.isSeqRedisBacked()).toBe(true);

        const a = await router.getNextSequenceAsync('ch:1');
        const b = await router.getNextSequenceAsync('ch:1');
        const c = await router.getNextSequenceAsync('ch:1');

        expect(a).toBe(1);
        expect(b).toBe(2);
        expect(c).toBe(3);
        expect(pub.incr).toHaveBeenCalledWith('channel:seq:ch:1');
        // EXPIRE is set on every hit so quiet channels eventually evict.
        expect(pub.expire).toHaveBeenCalledWith('channel:seq:ch:1', 60 * 60);
        // Local write-through: per-node cache mirrors the cluster counter
        // so the sweeper still bounds idle send-only entries on this node.
        expect(router.channelSequences.get('ch:1')).toBe(3);
        await router.cleanup();
    });

    test('two simulated nodes share a single strictly-monotonic sequence per channel', async () => {
        // The whole point of audit #15: same Redis cluster, two routers,
        // one channel — sequence numbers MUST NOT collide across nodes.
        const sharedPub = makeSharedRedis();
        const sharedSub = makeSharedRedis();
        const routerA = makeRouter({
            nodeId: 'node-A',
            clusterSize: 2,
            pub: sharedPub,
            sub: sharedSub,
        }).router;
        const routerB = makeRouter({
            nodeId: 'node-B',
            clusterSize: 2,
            pub: sharedPub,
            sub: sharedSub,
        }).router;

        // Interleave INCRs across the two nodes — simulates real
        // multi-node publishing on the same channel.
        const v1 = await routerA.getNextSequenceAsync('chat:room-42');
        const v2 = await routerB.getNextSequenceAsync('chat:room-42');
        const v3 = await routerA.getNextSequenceAsync('chat:room-42');
        const v4 = await routerB.getNextSequenceAsync('chat:room-42');
        const v5 = await routerB.getNextSequenceAsync('chat:room-42');
        const v6 = await routerA.getNextSequenceAsync('chat:room-42');

        const all = [v1, v2, v3, v4, v5, v6];
        // Strictly monotonic — no two nodes ever got the same number.
        expect(new Set(all).size).toBe(all.length);
        // Cluster-wide monotonic — values are 1..6 in publish order.
        expect(all).toEqual([1, 2, 3, 4, 5, 6]);

        // Each node's local write-through cache trails the cluster
        // counter for the channel, never leads it.
        expect(routerA.channelSequences.get('chat:room-42')).toBeLessThanOrEqual(6);
        expect(routerB.channelSequences.get('chat:room-42')).toBeLessThanOrEqual(6);

        await routerA.cleanup();
        await routerB.cleanup();
    });

    test('Redis incr error → degraded + in-memory fallback', async () => {
        const pub = makeSharedRedis();
        pub.incr = jest.fn().mockRejectedValue(
            Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
        );
        const { router } = makeRouter({ clusterSize: 2, pub });

        // First call: Redis throws → falls back to in-memory (returns 1)
        // and marks the limiter degraded.
        const v1 = await router.getNextSequenceAsync('ch:err');
        expect(v1).toBe(1);
        expect(router._seqRedisDegraded).toBe(true);
        expect(router.isSeqRedisBacked()).toBe(false);

        // Subsequent calls: skip Redis entirely (stay on in-memory).
        const v2 = await router.getNextSequenceAsync('ch:err');
        const v3 = await router.getNextSequenceAsync('ch:err');
        expect(v2).toBe(2);
        expect(v3).toBe(3);
        // Redis was attempted exactly once before the sticky degrade.
        expect(pub.incr).toHaveBeenCalledTimes(1);

        // Recovery: `ready` event clears the sticky degrade.
        pub.emit('ready');
        expect(router._seqRedisDegraded).toBe(false);
        expect(router.isSeqRedisBacked()).toBe(true);

        await router.cleanup();
    });

    test('N=1 (clusterSize=1) bypasses Redis entirely', async () => {
        const pub = makeSharedRedis();
        const { router } = makeRouter({ clusterSize: 1, pub });
        expect(router.isSeqRedisBacked()).toBe(false);

        const a = await router.getNextSequenceAsync('ch:n1');
        const b = await router.getNextSequenceAsync('ch:n1');
        expect(a).toBe(1);
        expect(b).toBe(2);
        // Redis INCR was never called on the N=1 fast path.
        expect(pub.incr).not.toHaveBeenCalled();

        await router.cleanup();
    });

    test('INCR timeout (spike) → degraded + in-memory fallback', async () => {
        // Simulate a Redis spike that exceeds REDIS_SEQ_INCR_TIMEOUT_MS (50ms).
        const pub = makeSharedRedis();
        pub.incr = jest.fn(() => new Promise((resolve) => {
            // Never resolves within the timeout window — withOperationTimeout
            // aborts and getNextSequenceAsync falls back to in-memory.
            // .unref() so jest --detectOpenHandles stays clean.
            const t = setTimeout(() => resolve(999), 500);
            if (typeof t.unref === 'function') t.unref();
        }));
        const { router } = makeRouter({ clusterSize: 2, pub });

        const v = await router.getNextSequenceAsync('ch:spike');
        // In-memory fallback returns 1 (per-node counter from zero).
        expect(v).toBe(1);
        expect(router._seqRedisDegraded).toBe(true);

        await router.cleanup();
    });

    test('legacy sync getNextSequence() still returns numbers and stays in-memory', async () => {
        // Existing test contract: the in-memory map + sync API must keep
        // working verbatim so the 5+ existing message-router tests + the
        // sweeper continue to pass.
        const { router, pub } = makeRouter({ clusterSize: 2 });
        const a = router.getNextSequence('ch:sync');
        const b = router.getNextSequence('ch:sync');
        expect(a).toBe(1);
        expect(b).toBe(2);
        // Sync path NEVER touches Redis, regardless of clusterSize.
        expect(pub.incr).not.toHaveBeenCalled();
        await router.cleanup();
    });
});

// NFR #97 (loop 17): a Redis counter that restarted (no persistence) is
// healed from this node's last value so sequences never go backwards here.
describe('channel sequence heal after a lost Redis key (NFR #97)', () => {
    test('INCR back at 1 after the node handed out 5 → healed to 6 and written back', async () => {
        const pub = makeSharedRedis();
        pub.set = jest.fn(async (k, v) => { pub._store.set(k, Number(v)); return 'OK'; });
        const { router } = makeRouter({ pub });
        for (let i = 0; i < 5; i++) await router.getNextSequenceAsync('ch:lost');
        expect(await router.getNextSequenceAsync('ch:lost')).toBe(6);
        pub._store.delete('channel:seq:ch:lost'); // Redis restarted / key evicted
        const next = await router.getNextSequenceAsync('ch:lost');
        expect(next).toBe(7);
        expect(pub.set).toHaveBeenCalledWith('channel:seq:ch:lost', '7', { EX: 60 * 60 });
        expect(await router.getNextSequenceAsync('ch:lost')).toBe(8); // INCR from the healed key continues
    });
});

// NFR #110: the heal above was `SET key local+1` per node. With two gateways
// that both served the channel and both find the key lost, both wrote the
// SAME number and handed it out twice. The heal is now one Lua step
// (floor the key to the node's mark if it is below it, then INCR), and a
// node that only RECEIVED the channel from a peer keeps the mark too.
describe('channel sequence heal is cluster-consistent (NFR #110)', () => {
    /** The shared mock with EVAL of the floor+INCR script, atomic like Redis. */
    function withEval(pub) {
        pub.eval = jest.fn(async (_script, { keys: [key], arguments: [floor, _ttl] }) => {
            const cur = pub._store.get(key) || 0;
            if (cur < Number(floor)) pub._store.set(key, Number(floor));
            const next = pub._store.get(key) + 1;
            pub._store.set(key, next);
            return next;
        });
        pub.set = jest.fn(async () => { throw new Error('SET must not be used when EVAL exists'); });
        return pub;
    }

    test('two nodes healing the same lost key get distinct, ascending numbers', async () => {
        const pub = withEval(makeSharedRedis());
        const a = makeRouter({ nodeId: 'node-A', pub }).router;
        const b = makeRouter({ nodeId: 'node-B', pub }).router;
        for (let i = 0; i < 3; i++) await a.getNextSequenceAsync('ch:two');   // 1..3
        for (let i = 0; i < 2; i++) await b.getNextSequenceAsync('ch:two');   // 4..5
        // A's subscribers received B's two frames through the peer fan-out.
        a._handlePeerChannelMessage('ch:two', { payload: { fromNode: 'node-B', seq: 5, message: { t: 1 } } });
        pub._store.delete('channel:seq:ch:two');                              // Redis lost the key

        // Interleave the two heals the way two pods would: each INCRs first
        // (1 and 2, both "backwards"), then each runs the floor+INCR step.
        const [fromA, fromB] = await Promise.all([
            a.getNextSequenceAsync('ch:two'),
            b.getNextSequenceAsync('ch:two'),
        ]);
        expect(new Set([fromA, fromB]).size).toBe(2);
        expect(Math.min(fromA, fromB)).toBeGreaterThan(5);
        expect(Math.max(fromA, fromB)).toBe(Math.min(fromA, fromB) + 1);
        expect(pub.set).not.toHaveBeenCalled();
        // and the cluster continues from the higher of the two
        expect(await a.getNextSequenceAsync('ch:two')).toBe(Math.max(fromA, fromB) + 1);
    });

    test('a node that only received the channel from a peer heals from the peer\'s mark', async () => {
        const pub = withEval(makeSharedRedis());
        const a = makeRouter({ nodeId: 'node-A', pub }).router;
        const b = makeRouter({ nodeId: 'node-B', pub }).router;
        for (let i = 0; i < 9; i++) await a.getNextSequenceAsync('ch:recv');  // A published 1..9
        // B never published; it saw A's messages through the peer fan-out.
        b._handlePeerChannelMessage('ch:recv', { payload: { fromNode: 'node-A', seq: 9, message: { t: 1 } } });
        expect(b.channelSequences.get('ch:recv')).toBe(9);
        pub._store.delete('channel:seq:ch:recv');
        expect(await b.getNextSequenceAsync('ch:recv')).toBe(10);
        expect(await a.getNextSequenceAsync('ch:recv')).toBe(11);
    });

    test('a lower or malformed peer seq never lowers the mark', () => {
        const { router } = makeRouter({ pub: withEval(makeSharedRedis()) });
        router.noteChannelSequence('ch:m', 7);
        router.noteChannelSequence('ch:m', 3);
        router.noteChannelSequence('ch:m', 'x');
        router.noteChannelSequence('ch:m', -1);
        expect(router.channelSequences.get('ch:m')).toBe(7);
    });
});
