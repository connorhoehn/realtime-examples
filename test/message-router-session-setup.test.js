// test/message-router-session-setup.test.js
//
// Tests for MessageRouter.updateSessionSubscriptions and
// MessageRouter.setupNodeMessageHandlers — two Phase 50 paths with zero
// prior unit coverage.

'use strict';

const { EventEmitter } = require('events');
const MessageRouter = require('../src/core/message-router');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeNodeManager(nodeId = 'node-ss-1') {
    return {
        nodeId,
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getNodesForChannel: jest.fn().mockResolvedValue([nodeId]),
    };
}

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe   = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish     = jest.fn().mockResolvedValue(0);
    return ee;
}

function makeRouter(opts = {}) {
    const nodeManager = opts.nodeManager || makeNodeManager();
    const pub = 'pub' in opts ? opts.pub : makeRedis();
    const sub = 'sub' in opts ? opts.sub : makeRedis();
    const sessionService = opts.sessionService || null;
    const router = new MessageRouter(nodeManager, pub, sub, new NoopLogger(), sessionService);
    return { router, nodeManager, pub, sub };
}

afterEach(() => jest.clearAllMocks());

// ─── updateSessionSubscriptions ───────────────────────────────────────────────

describe('MessageRouter — updateSessionSubscriptions', () => {
    test('is a no-op when no sessionService is wired', async () => {
        const { router } = makeRouter({ sessionService: null });
        await expect(router.updateSessionSubscriptions('c1')).resolves.not.toThrow();
    });

    test('is a no-op when client is not in localClients', async () => {
        const svc = { updateSubscriptions: jest.fn() };
        const { router } = makeRouter({ sessionService: svc });

        await router.updateSessionSubscriptions('ghost-client');

        expect(svc.updateSubscriptions).not.toHaveBeenCalled();
    });

    test('is a no-op when client has no sessionToken in metadata', async () => {
        const svc = { updateSubscriptions: jest.fn() };
        const { router } = makeRouter({ sessionService: svc });

        // Register a client with no sessionToken
        router.registerLocalClient('c1', { send: jest.fn() }, { userId: 'u1' });

        await router.updateSessionSubscriptions('c1');

        expect(svc.updateSubscriptions).not.toHaveBeenCalled();
    });

    test('calls updateSubscriptions with the client sessionToken and channel list', async () => {
        const svc = { updateSubscriptions: jest.fn().mockResolvedValue(true) };
        const { router } = makeRouter({ sessionService: svc });

        router.registerLocalClient('c1', { send: jest.fn() }, {
            userId: 'u1',
            sessionToken: 'tok-abc',
        });
        // Subscribe to a channel so channels array is non-empty.
        await router.subscribeToChannel('c1', 'room:1');

        await router.updateSessionSubscriptions('c1');

        expect(svc.updateSubscriptions).toHaveBeenCalledWith(
            'tok-abc',
            expect.arrayContaining(['room:1']),
        );
    });

    test('includes all subscribed channels in the updateSubscriptions call', async () => {
        const svc = { updateSubscriptions: jest.fn().mockResolvedValue(true) };
        const { router } = makeRouter({ sessionService: svc });

        router.registerLocalClient('c1', { send: jest.fn() }, { sessionToken: 'tok-xyz' });
        await router.subscribeToChannel('c1', 'room:A');
        await router.subscribeToChannel('c1', 'room:B');

        await router.updateSessionSubscriptions('c1');

        // subscribeToChannel calls updateSubscriptions internally too; use
        // the last call (our explicit call) which sees both channels.
        const lastCall = svc.updateSubscriptions.mock.calls.at(-1);
        const [, channels] = lastCall;
        expect(channels).toHaveLength(2);
        expect(channels).toContain('room:A');
        expect(channels).toContain('room:B');
    });
});

// ─── setupNodeMessageHandlers ─────────────────────────────────────────────────

describe('MessageRouter — setupNodeMessageHandlers', () => {
    test('is a no-op when redisSubscriber is null', async () => {
        const { router } = makeRouter({ sub: null });
        await expect(router.setupNodeMessageHandlers()).resolves.not.toThrow();
    });

    test('subscribes to the direct-message channel for this node', async () => {
        const sub = makeRedis();
        const { router, nodeManager } = makeRouter({ sub });

        await router.setupNodeMessageHandlers();

        const subscribedChannels = sub.subscribe.mock.calls.map(([ch]) => ch);
        expect(subscribedChannels).toContain(`websocket:direct:${nodeManager.nodeId}`);
    });

    test('subscribes to the broadcast channel', async () => {
        const sub = makeRedis();
        const { router } = makeRouter({ sub });

        await router.setupNodeMessageHandlers();

        const subscribedChannels = sub.subscribe.mock.calls.map(([ch]) => ch);
        expect(subscribedChannels).toContain('websocket:broadcast:all');
    });

    test('logs error and does not rethrow when subscribe throws', async () => {
        const sub = makeRedis();
        sub.subscribe = jest.fn().mockRejectedValue(new Error('subscribe failed'));
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const nm = makeNodeManager();
        const router = new MessageRouter(nm, makeRedis(), sub, logger);

        await expect(router.setupNodeMessageHandlers()).resolves.not.toThrow();
        expect(logger.error).toHaveBeenCalled();
    });
});
