// test/message-router-dispatch.test.js
//
// Tests for MessageRouter's three primary cross-node dispatch methods:
// sendToChannel (Redis fan-out + local fallback),
// sendToClient  (direct local or Redis direct-message),
// broadcastToAll (local + Redis broadcast envelope).

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

const THIS_NODE = 'node-local';
const REMOTE_NODE = 'node-remote';

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class SpyLogger {
    constructor() { this.warns = []; this.errors = []; this.debugs = []; }
    debug(msg) { this.debugs.push(msg); }
    info() {}
    warn(msg, meta) { this.warns.push({ msg, meta }); }
    error(msg, meta) { this.errors.push({ msg, meta }); }
}

function makeNodeManager(opts = {}) {
    const channelToClients = new Map();
    return {
        nodeId: THIS_NODE,
        channelToClients,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
        getNodesForChannel: jest.fn().mockResolvedValue(opts.nodesForChannel ?? [THIS_NODE]),
        getClientNode: jest.fn().mockResolvedValue(opts.clientNode ?? null),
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

function makeRouter(opts = {}) {
    const nodeManager = opts.nodeManager || makeNodeManager(opts);
    const pub = opts.pub !== undefined ? opts.pub : makeRedis();
    const sub = opts.sub !== undefined ? opts.sub : makeRedis();
    const logger = opts.logger || new NoopLogger();
    const router = new MessageRouter(nodeManager, pub, sub, logger);
    return { router, nodeManager, pub };
}

afterEach(() => {
    delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
    jest.clearAllMocks();
});

// ─── sendToChannel ────────────────────────────────────────────────────────────

describe('MessageRouter — sendToChannel', () => {
    test('falls back to broadcastToLocalChannel when Redis is unavailable', async () => {
        const { router } = makeRouter({ pub: null, sub: null });
        const spy = jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);

        await router.sendToChannel('room:1', { type: 'msg' });

        expect(spy).toHaveBeenCalledWith('room:1', expect.objectContaining({ type: 'msg' }), null);
    });

    test('returns early without publish when no target nodes', async () => {
        const nodeManager = makeNodeManager({ nodesForChannel: [] });
        const { router, pub } = makeRouter({ nodeManager });

        await router.sendToChannel('room:empty', { type: 'msg' });

        expect(pub.publish).not.toHaveBeenCalled();
    });

    test('publishes to Redis channel when nodes are available', async () => {
        const nodeManager = makeNodeManager({ nodesForChannel: [THIS_NODE, REMOTE_NODE] });
        const { router, pub } = makeRouter({ nodeManager });

        await router.sendToChannel('room:2', { type: 'update', data: 42 });

        expect(pub.publish).toHaveBeenCalledTimes(1);
        const [redisChannel, payload] = pub.publish.mock.calls[0];
        expect(redisChannel).toBe('websocket:route:room:2');
        const envelope = JSON.parse(payload);
        expect(envelope.type).toBe('channel_message');
        expect(envelope.channel).toBe('room:2');
        expect(envelope.targetNodes).toContain(THIS_NODE);
    });

    test('falls back to broadcastToLocalChannel when Redis publish throws', async () => {
        const nodeManager = makeNodeManager({ nodesForChannel: [THIS_NODE] });
        const pub = makeRedis();
        pub.publish.mockRejectedValueOnce(new Error('Redis down'));
        const logger = new SpyLogger();
        const { router } = makeRouter({ nodeManager, pub, logger });
        const spy = jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);

        await router.sendToChannel('room:3', { type: 'fallback' });

        expect(logger.errors).toHaveLength(1);
        expect(spy).toHaveBeenCalledWith('room:3', expect.objectContaining({ type: 'fallback' }), null);
    });

    test('passes excludeClientId through to the envelope and local fallback', async () => {
        const nodeManager = makeNodeManager({ nodesForChannel: [THIS_NODE] });
        const { router, pub } = makeRouter({ nodeManager });

        await router.sendToChannel('room:4', { type: 'chat' }, 'sender-c1');

        const envelope = JSON.parse(pub.publish.mock.calls[0][1]);
        expect(envelope.excludeClientId).toBe('sender-c1');
    });
});

// ─── sendToClient ─────────────────────────────────────────────────────────────

describe('MessageRouter — sendToClient', () => {
    test('delivers directly via sendToLocalClient when client is registered locally', async () => {
        const { router } = makeRouter();
        const received = [];
        const ws = { readyState: 1, send: jest.fn((m) => received.push(JSON.parse(m))) };
        router.registerLocalClient('c1', ws, { userId: 'u1' });

        const result = await router.sendToClient('c1', { type: 'direct' });

        expect(result).toBe(true);
        expect(received[0]).toMatchObject({ type: 'direct' });
    });

    test('logs warn and returns false when client not local and no Redis', async () => {
        const logger = new SpyLogger();
        const { router } = makeRouter({ pub: null, sub: null, logger });

        const result = await router.sendToClient('c-remote', { type: 'msg' });

        expect(result).toBe(false);
        expect(logger.warns).toHaveLength(1);
        expect(logger.warns[0].msg).toMatch(/Redis not available/i);
    });

    test('logs warn and returns false when getClientNode returns null', async () => {
        const nodeManager = makeNodeManager({ clientNode: null });
        const logger = new SpyLogger();
        const { router } = makeRouter({ nodeManager, logger });

        const result = await router.sendToClient('c-unknown', { type: 'msg' });

        expect(result).toBe(false);
        expect(logger.warns.some((w) => w.msg.includes('not found'))).toBe(true);
    });

    test('publishes direct-message envelope to Redis when client is on a remote node', async () => {
        const nodeManager = makeNodeManager({ clientNode: REMOTE_NODE });
        const { router, pub } = makeRouter({ nodeManager });

        const result = await router.sendToClient('c-remote', { type: 'ping' });

        expect(result).toBe(true);
        expect(pub.publish).toHaveBeenCalledTimes(1);
        const [channel, payload] = pub.publish.mock.calls[0];
        expect(channel).toBe(`websocket:direct:${REMOTE_NODE}`);
        const envelope = JSON.parse(payload);
        expect(envelope.type).toBe('direct_message');
        expect(envelope.clientId).toBe('c-remote');
        expect(envelope.targetNode).toBe(REMOTE_NODE);
    });

    test('returns false and logs error when Redis publish throws', async () => {
        const nodeManager = makeNodeManager({ clientNode: REMOTE_NODE });
        const pub = makeRedis();
        pub.publish.mockRejectedValueOnce(new Error('publish failed'));
        const logger = new SpyLogger();
        const { router } = makeRouter({ nodeManager, pub, logger });

        const result = await router.sendToClient('c-remote', { type: 'msg' });

        expect(result).toBe(false);
        expect(logger.errors).toHaveLength(1);
    });
});

// ─── broadcastToAll ───────────────────────────────────────────────────────────

describe('MessageRouter — broadcastToAll', () => {
    test('always calls broadcastToLocalClients first', async () => {
        const { router } = makeRouter({ pub: null, sub: null });
        const spy = jest.spyOn(router, 'broadcastToLocalClients').mockReturnValue(0);

        await router.broadcastToAll({ type: 'announce' });

        expect(spy).toHaveBeenCalledWith(expect.objectContaining({ type: 'announce' }), null);
    });

    test('skips Redis publish when no publisher', async () => {
        const { router } = makeRouter({ pub: null, sub: null });
        jest.spyOn(router, 'broadcastToLocalClients').mockReturnValue(0);

        // Should resolve without throwing even with no publisher
        await expect(router.broadcastToAll({ type: 'msg' })).resolves.not.toThrow();
    });

    test('publishes broadcast envelope to Redis when publisher is available', async () => {
        const { router, pub } = makeRouter();
        jest.spyOn(router, 'broadcastToLocalClients').mockReturnValue(0);

        await router.broadcastToAll({ type: 'global' }, 'exclude-c1');

        expect(pub.publish).toHaveBeenCalledTimes(1);
        const [channel, payload] = pub.publish.mock.calls[0];
        expect(channel).toBe('websocket:broadcast:all');
        const envelope = JSON.parse(payload);
        expect(envelope.type).toBe('broadcast');
        expect(envelope.excludeClientId).toBe('exclude-c1');
        expect(envelope.fromNode).toBe(THIS_NODE);
    });

    test('does not throw when Redis publish fails (local already delivered)', async () => {
        const pub = makeRedis();
        pub.publish.mockRejectedValueOnce(new Error('broadcast failed'));
        const { router } = makeRouter({ pub });
        jest.spyOn(router, 'broadcastToLocalClients').mockReturnValue(0);

        await expect(router.broadcastToAll({ type: 'msg' })).resolves.not.toThrow();
    });
});
