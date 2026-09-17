// test/message-router-operation-timeout.test.js
//
// Tests for wave20-d1: withOperationTimeout wrapping on Redis publish and
// subscribe calls inside MessageRouter.
//
// For "hang" tests we use jest.useFakeTimers() + jest.advanceTimersByTimeAsync()
// (Jest 29+) which flushes microtasks after each timer tick, so the async
// chains inside sendToChannel/broadcastToAll/etc. settle correctly.
//
// We avoid jest.runAllTimers() because the MessageRouter channelSequences
// sweeper is a repeating setInterval and running ALL timers causes an
// infinite-loop abort.

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeNodeManager() {
    const channelToClients = new Map();
    return {
        nodeId: 'node-ot-test-1',
        channelToClients,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
        getNodesForChannel: jest.fn().mockResolvedValue(['node-ot-test-1']),
        // Return a different node so sendToClient takes the publish path
        getClientNode: jest.fn().mockResolvedValue('node-remote-2'),
    };
}

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(0);
    return ee;
}

/** Promise that never resolves — simulates a hung call. */
function hangingPromise() {
    return new Promise(() => { /* intentionally never resolves */ });
}

function makeRouter(opts = {}) {
    const nodeManager = opts.nodeManager || makeNodeManager();
    const pub = opts.pub !== undefined ? opts.pub : makeRedis();
    const sub = opts.sub !== undefined ? opts.sub : makeRedis();
    const logger = new NoopLogger();
    const router = new MessageRouter(nodeManager, pub, sub, logger);
    return { router, nodeManager, pub, sub };
}

// ---------------------------------------------------------------------------
// OperationTimeoutError / withOperationTimeout — load once
// ---------------------------------------------------------------------------

let OperationTimeoutError;
let withOperationTimeout;
beforeAll(() => {
    const dc = require('distributed-core');
    OperationTimeoutError = dc.OperationTimeoutError;
    withOperationTimeout = dc.withOperationTimeout;
});

// ---------------------------------------------------------------------------
// 1. DC contract tests — OperationTimeoutError, withOperationTimeout
// ---------------------------------------------------------------------------

describe('distributed-core OperationTimeoutError (wave20-d1)', () => {
    test('OperationTimeoutError is a proper Error subclass with message', () => {
        const err = new OperationTimeoutError(5000);
        expect(err).toBeInstanceOf(Error);
        expect(err.name).toBe('OperationTimeoutError');
        expect(err.message).toContain('5000');
    });

    test('withOperationTimeout resolves when fn completes before timeout', async () => {
        const result = await withOperationTimeout(() => Promise.resolve('hello'), 1000);
        expect(result).toBe('hello');
    });

    test('withOperationTimeout rejects with OperationTimeoutError when fn hangs', async () => {
        jest.useFakeTimers();
        try {
            const promise = withOperationTimeout(() => hangingPromise(), 100);
            // Attach a no-op catch BEFORE advancing time so the rejection is
            // not reported as unhandled when the fake timer fires.
            const caught = promise.catch((e) => e);
            await jest.advanceTimersByTimeAsync(200);
            const result = await caught;
            expect(result).toBeInstanceOf(OperationTimeoutError);
        } finally {
            jest.useRealTimers();
        }
    });
});

// ---------------------------------------------------------------------------
// 2. sendToChannel — channel-message Redis publish
// ---------------------------------------------------------------------------

describe('MessageRouter — sendToChannel Redis publish timeout (wave20-d1)', () => {
    test('succeeds when channel publish resolves within timeout', async () => {
        const { router, pub } = makeRouter();
        try {
            pub.publish = jest.fn().mockResolvedValue(1);
            await router.sendToChannel('ch-1', { type: 'test.event' });
            expect(pub.publish).toHaveBeenCalledTimes(1);
        } finally {
            router.cleanup().catch(() => {});
        }
    });

    test('handles gracefully when channel publish hangs past timeout', async () => {
        jest.useFakeTimers();
        const { router, pub } = makeRouter();
        try {
            pub.publish = jest.fn().mockImplementation(() => hangingPromise());

            const promise = router.sendToChannel('ch-1', { type: 'test.event' });
            // Advance past the 5s publish timeout; keep under 60s sweeper
            await jest.advanceTimersByTimeAsync(6_000);

            // sendToChannel catches the error and falls back to local broadcast
            await promise;
            expect(pub.publish).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
            router.cleanup().catch(() => {});
        }
    });
});

// ---------------------------------------------------------------------------
// 3. sendToClient — direct-message Redis publish
// ---------------------------------------------------------------------------

describe('MessageRouter — sendToClient Redis publish timeout (wave20-d1)', () => {
    test('succeeds when direct publish resolves within timeout', async () => {
        // getClientNode returns 'node-remote-2' (different from local 'node-ot-test-1')
        // so the Redis publish path is taken.
        const { router, pub } = makeRouter();
        try {
            pub.publish = jest.fn().mockResolvedValue(1);
            const result = await router.sendToClient('remote-client-1', { type: 'hello' });
            expect(result).toBe(true);
            expect(pub.publish).toHaveBeenCalledTimes(1);
        } finally {
            router.cleanup().catch(() => {});
        }
    });

    test('returns false when direct publish hangs past timeout', async () => {
        jest.useFakeTimers();
        const { router, pub } = makeRouter();
        try {
            pub.publish = jest.fn().mockImplementation(() => hangingPromise());

            const promise = router.sendToClient('remote-client-1', { type: 'hello' });
            await jest.advanceTimersByTimeAsync(6_000);

            const result = await promise;
            // sendToClient catches the error and returns false
            expect(result).toBe(false);
            expect(pub.publish).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
            router.cleanup().catch(() => {});
        }
    });
});

// ---------------------------------------------------------------------------
// 4. broadcastToAll — broadcast Redis publish
// ---------------------------------------------------------------------------

describe('MessageRouter — broadcastToAll Redis publish timeout (wave20-d1)', () => {
    test('succeeds when broadcast publish resolves within timeout', async () => {
        const { router, pub } = makeRouter();
        try {
            pub.publish = jest.fn().mockResolvedValue(1);
            await router.broadcastToAll({ type: 'broadcast.event' });
            expect(pub.publish).toHaveBeenCalledTimes(1);
        } finally {
            router.cleanup().catch(() => {});
        }
    });

    test('continues when broadcast publish hangs past timeout', async () => {
        jest.useFakeTimers();
        const { router, pub } = makeRouter();
        try {
            pub.publish = jest.fn().mockImplementation(() => hangingPromise());

            const promise = router.broadcastToAll({ type: 'broadcast.event' });
            await jest.advanceTimersByTimeAsync(6_000);

            // broadcastToAll catches errors and resolves
            await promise;
            expect(pub.publish).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
            router.cleanup().catch(() => {});
        }
    });
});

// ---------------------------------------------------------------------------
// 5. subscribeToRedisChannel — subscribe timeout
// ---------------------------------------------------------------------------

describe('MessageRouter — subscribeToRedisChannel timeout (wave20-d1)', () => {
    test('adds channel when subscribe resolves within timeout', async () => {
        const { router, sub } = makeRouter();
        try {
            sub.subscribe = jest.fn().mockResolvedValue(undefined);
            await router.subscribeToRedisChannel('fast-channel');
            expect(router.subscribedChannels.has('fast-channel')).toBe(true);
        } finally {
            router.cleanup().catch(() => {});
        }
    });

    test('tracks channel as pending (not falsely subscribed) when subscribe hangs past timeout', async () => {
        jest.useFakeTimers();
        const { router, sub } = makeRouter();
        try {
            sub.subscribe = jest.fn().mockImplementation(() => hangingPromise());

            const promise = router.subscribeToRedisChannel('hung-channel');
            await jest.advanceTimersByTimeAsync(6_000);

            await promise;
            // Bug fix: a timed-out subscribe attempt must NOT be recorded as
            // subscribed — that used to permanently block the real subscribe
            // (the `subscribedChannels.has(channel)` guard short-circuits on
            // every future call, and nothing ever retried it). It's tracked
            // as pending instead, so a later Redis 'ready' event re-drives it.
            expect(router.subscribedChannels.has('hung-channel')).toBe(false);
            expect(router.pendingChannels.has('hung-channel')).toBe(true);
        } finally {
            jest.useRealTimers();
            router.cleanup().catch(() => {});
        }
    });
});
