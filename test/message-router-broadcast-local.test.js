// test/message-router-broadcast-local.test.js
//
// Direct unit tests for broadcastToLocalChannel and broadcastToLocalClients.
// All other test files mock these methods rather than exercising them — this
// file covers the two branching paths:
//   - sync send (recipients.length <= BROADCAST_BATCH_SIZE)
//   - batched async send via setImmediate (recipients.length > BROADCAST_BATCH_SIZE)
// and the cross-cutting concerns: excludeClientId filtering, partial delivery
// (closed connections), and return-value semantics.

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');
const { BROADCAST_BATCH_SIZE } = require('../src/config/constants');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeNodeManager() {
    const channelToClients = new Map();
    return {
        nodeId: 'node-local',
        channelToClients,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn((ch) => new Set(channelToClients.get(ch) || [])),
        getNodesForChannel: jest.fn().mockResolvedValue(['node-local']),
        getClientNode: jest.fn().mockResolvedValue(null),
        removeClientFromAllChannels: jest.fn(),
    };
}

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(1);
    return ee;
}

function makeRouter() {
    const nodeManager = makeNodeManager();
    const router = new MessageRouter(nodeManager, makeRedis(), makeRedis(), new NoopLogger());
    return { router, nodeManager };
}

// Drain all pending setImmediates so async batches complete before assertions.
function drainImmediates(rounds = 5) {
    return new Promise((resolve) => {
        let count = 0;
        function tick() {
            if (count++ >= rounds) return resolve();
            setImmediate(tick);
        }
        setImmediate(tick);
    });
}

afterEach(() => jest.restoreAllMocks());

// ─── broadcastToLocalChannel ──────────────────────────────────────────────────

describe('MessageRouter — broadcastToLocalChannel', () => {
    test('returns 0 when channel has no clients', () => {
        const { router } = makeRouter();
        expect(router.broadcastToLocalChannel('empty-room', { type: 'msg' })).toBe(0);
    });

    test('sync path: sends to all clients and returns actual delivered count', () => {
        const { router, nodeManager } = makeRouter();
        const spy = jest.spyOn(router, 'sendToLocalClient').mockReturnValue(true);
        nodeManager.channelToClients.set('room:1', new Set(['c1', 'c2']));

        const count = router.broadcastToLocalChannel('room:1', { type: 'x' });

        expect(count).toBe(2);
        expect(spy).toHaveBeenCalledWith('c1', expect.objectContaining({ type: 'x' }));
        expect(spy).toHaveBeenCalledWith('c2', expect.objectContaining({ type: 'x' }));
    });

    test('sync path: excludeClientId is skipped and not counted', () => {
        const { router, nodeManager } = makeRouter();
        const spy = jest.spyOn(router, 'sendToLocalClient').mockReturnValue(true);
        nodeManager.channelToClients.set('room:2', new Set(['sender', 'c2', 'c3']));

        const count = router.broadcastToLocalChannel('room:2', { type: 'chat' }, 'sender');

        expect(count).toBe(2);
        expect(spy).not.toHaveBeenCalledWith('sender', expect.anything());
        expect(spy).toHaveBeenCalledTimes(2);
    });

    test('sync path: closed connection (sendToLocalClient → false) is not counted', () => {
        const { router, nodeManager } = makeRouter();
        jest.spyOn(router, 'sendToLocalClient').mockImplementation((id) => id !== 'closed-c');
        nodeManager.channelToClients.set('room:3', new Set(['ok-c', 'closed-c']));

        expect(router.broadcastToLocalChannel('room:3', { type: 'x' })).toBe(1);
    });

    test('async path (>BROADCAST_BATCH_SIZE): returns full recipient count immediately, delivers all async', async () => {
        const { router, nodeManager } = makeRouter();
        const delivered = [];
        jest.spyOn(router, 'sendToLocalClient').mockImplementation((id) => { delivered.push(id); return true; });

        const bigSet = new Set();
        for (let i = 0; i < BROADCAST_BATCH_SIZE + 1; i++) bigSet.add(`c${i}`);
        nodeManager.channelToClients.set('room:big', bigSet);

        const returned = router.broadcastToLocalChannel('room:big', { type: 'x' });

        // Return value is the pre-delivery recipient count, not actual sent
        expect(returned).toBe(BROADCAST_BATCH_SIZE + 1);

        // Not all delivered yet — first batch is sync, remainder is async
        await drainImmediates(3);
        expect(delivered).toHaveLength(BROADCAST_BATCH_SIZE + 1);
    });
});

// ─── broadcastToLocalClients ──────────────────────────────────────────────────

describe('MessageRouter — broadcastToLocalClients', () => {
    test('returns 0 when no local clients are registered', () => {
        const { router } = makeRouter();
        expect(router.broadcastToLocalClients({ type: 'msg' })).toBe(0);
    });

    test('sync path: delivers to all registered clients and returns sent count', () => {
        const { router } = makeRouter();
        const spy = jest.spyOn(router, 'sendToLocalClient').mockReturnValue(true);

        router.localClients.set('c1', { ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date() });
        router.localClients.set('c2', { ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date() });

        const count = router.broadcastToLocalClients({ type: 'announce' });

        expect(count).toBe(2);
        expect(spy).toHaveBeenCalledTimes(2);
    });

    test('sync path: excludeClientId is not sent to and not counted', () => {
        const { router } = makeRouter();
        const spy = jest.spyOn(router, 'sendToLocalClient').mockReturnValue(true);

        router.localClients.set('c1', { ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date() });
        router.localClients.set('c2', { ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date() });

        const count = router.broadcastToLocalClients({ type: 'x' }, 'c1');

        expect(count).toBe(1);
        expect(spy).not.toHaveBeenCalledWith('c1', expect.anything());
    });

    test('sync path: closed connection (sendToLocalClient → false) reduces returned count', () => {
        const { router } = makeRouter();
        jest.spyOn(router, 'sendToLocalClient').mockImplementation((id) => id !== 'closed');

        router.localClients.set('ok', { ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date() });
        router.localClients.set('closed', { ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date() });

        expect(router.broadcastToLocalClients({ type: 'x' })).toBe(1);
    });

    test('async path (>BROADCAST_BATCH_SIZE): returns full count immediately, delivers all async', async () => {
        const { router } = makeRouter();
        const delivered = [];
        jest.spyOn(router, 'sendToLocalClient').mockImplementation((id) => { delivered.push(id); return true; });

        for (let i = 0; i < BROADCAST_BATCH_SIZE + 1; i++) {
            router.localClients.set(`c${i}`, { ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date() });
        }

        const returned = router.broadcastToLocalClients({ type: 'x' });

        expect(returned).toBe(BROADCAST_BATCH_SIZE + 1);

        await drainImmediates(3);
        expect(delivered).toHaveLength(BROADCAST_BATCH_SIZE + 1);
    });
});
