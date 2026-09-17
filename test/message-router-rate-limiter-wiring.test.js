// test/message-router-rate-limiter-wiring.test.js
//
// F18(a): MessageRouter constructed `new RateLimiter(logger)` with no
// options, so the Redis client and clusterSize were never passed through —
// the per-user rate limit was enforced per-node only, effectively 60xN
// across N nodes instead of cluster-wide. This asserts the limiter created
// by MessageRouter is actually Redis-backed when a redisPublisher and
// clusterSize >= 2 are available, mirroring RateLimiter.isRedisBacked()'s
// own gate (redisClient present + clusterSize >= 2).

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeNodeManager() {
    return {
        nodeId: 'node-test-1',
        channelToClients: new Map(),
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
    ee.eval = jest.fn().mockResolvedValue([1, 59, 1000]);
    return ee;
}

describe('MessageRouter — rate limiter Redis wiring (F18a)', () => {
    test('rateLimiter.isRedisBacked() is true when redisPublisher + clusterSize>=2 are supplied', () => {
        const nodeManager = makeNodeManager();
        const pub = makeRedis();
        const sub = makeRedis();
        const logger = new NoopLogger();

        const router = new MessageRouter(
            nodeManager,
            pub,
            sub,
            logger,
            null,
            null,
            { clusterSize: 2 },
        );

        expect(router.rateLimiter.isRedisBacked()).toBe(true);
    });

    test('rateLimiter stays in-memory at clusterSize=1 (N=1 fast path preserved)', () => {
        const nodeManager = makeNodeManager();
        const pub = makeRedis();
        const sub = makeRedis();
        const logger = new NoopLogger();

        const router = new MessageRouter(
            nodeManager,
            pub,
            sub,
            logger,
            null,
            null,
            { clusterSize: 1 },
        );

        expect(router.rateLimiter.isRedisBacked()).toBe(false);
    });
});
