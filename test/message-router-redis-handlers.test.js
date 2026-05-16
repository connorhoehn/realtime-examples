// test/message-router-redis-handlers.test.js
//
// Tests for MessageRouter's three Redis pub/sub ingress handlers:
// handleDirectMessage, handleBroadcastMessage, handleChannelMessage.
// Uses the real event-catalog envelope builders so the encoding matches
// exactly what a remote node would publish to Redis.

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');
const {
    buildDirectMessageEnvelope,
    buildBroadcastEnvelope,
    buildChannelMessageEnvelope,
} = require('@connorhoehn/event-catalog');

const THIS_NODE = 'node-local';
const REMOTE_NODE = 'node-remote';

class SpyLogger {
    constructor() { this.warns = []; this.errors = []; }
    debug() {} info() {}
    warn(msg, meta) { this.warns.push({ msg, meta }); }
    error(msg, meta) { this.errors.push({ msg, meta }); }
}

function makeNodeManager(nodeId = THIS_NODE) {
    const channelToClients = new Map();
    return {
        nodeId,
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
    const logger = opts.logger || new SpyLogger();
    const router = new MessageRouter(nodeManager, pub, sub, logger);
    return { router, nodeManager, logger };
}

function encode(obj) {
    return JSON.stringify(obj);
}

afterEach(() => jest.clearAllMocks());

// ─── handleDirectMessage ──────────────────────────────────────────────────────

describe('MessageRouter — handleDirectMessage', () => {
    test('logs warn and does not throw on malformed JSON', () => {
        const { router, logger } = makeRouter();
        expect(() => router.handleDirectMessage('not-json', 'some-channel')).not.toThrow();
        expect(logger.warns).toHaveLength(1);
        expect(logger.warns[0].msg).toMatch(/malformed direct message/i);
    });

    test('logs warn and does not throw on structurally invalid envelope', () => {
        const { router, logger } = makeRouter();
        const bad = encode({ type: 'wrong_type', clientId: 'c1', fromNode: 'n1', targetNode: 'n2', timestamp: new Date().toISOString(), message: {} });
        expect(() => router.handleDirectMessage(bad, 'ch')).not.toThrow();
        expect(logger.warns).toHaveLength(1);
    });

    test('delivers message to registered local client on valid envelope', () => {
        const { router } = makeRouter();
        const received = [];
        const ws = { readyState: 1, send: jest.fn((m) => received.push(JSON.parse(m))) };
        router.registerLocalClient('c1', ws, { userId: 'u1' });

        const envelope = buildDirectMessageEnvelope({
            clientId: 'c1',
            message: { type: 'ping', payload: 'hello' },
            fromNode: REMOTE_NODE,
            targetNode: THIS_NODE,
        });
        router.handleDirectMessage(encode(envelope), `websocket:direct:${THIS_NODE}`);

        expect(ws.send).toHaveBeenCalledTimes(1);
        expect(received[0]).toMatchObject({ type: 'ping', payload: 'hello' });
    });

    test('silently no-ops when target clientId is not locally registered', () => {
        const { router, logger } = makeRouter();
        const envelope = buildDirectMessageEnvelope({
            clientId: 'not-here',
            message: { type: 'pong' },
            fromNode: REMOTE_NODE,
            targetNode: THIS_NODE,
        });
        expect(() => router.handleDirectMessage(encode(envelope), '')).not.toThrow();
        expect(logger.warns).toHaveLength(0);
    });
});

// ─── handleBroadcastMessage ───────────────────────────────────────────────────

describe('MessageRouter — handleBroadcastMessage', () => {
    test('logs warn and does not throw on malformed JSON', () => {
        const { router, logger } = makeRouter();
        expect(() => router.handleBroadcastMessage('{broken', '')).not.toThrow();
        expect(logger.warns).toHaveLength(1);
        expect(logger.warns[0].msg).toMatch(/malformed broadcast/i);
    });

    test('logs warn on structurally invalid broadcast envelope', () => {
        const { router, logger } = makeRouter();
        const bad = encode({ type: 'not_broadcast', fromNode: 'n1', message: {} });
        expect(() => router.handleBroadcastMessage(bad, '')).not.toThrow();
        expect(logger.warns).toHaveLength(1);
    });

    test('calls broadcastToLocalClients when fromNode is a remote node', () => {
        const { router } = makeRouter();
        const spy = jest.spyOn(router, 'broadcastToLocalClients').mockReturnValue(0);

        const envelope = buildBroadcastEnvelope({
            message: { type: 'announce', text: 'hi' },
            fromNode: REMOTE_NODE,
            excludeClientId: null,
        });
        router.handleBroadcastMessage(encode(envelope), 'websocket:broadcast:all');

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'announce' }),
            null,
        );
    });

    test('does NOT call broadcastToLocalClients when fromNode is this node (echo suppression)', () => {
        const { router } = makeRouter();
        const spy = jest.spyOn(router, 'broadcastToLocalClients').mockReturnValue(0);

        const envelope = buildBroadcastEnvelope({
            message: { type: 'announce' },
            fromNode: THIS_NODE,
            excludeClientId: null,
        });
        router.handleBroadcastMessage(encode(envelope), 'websocket:broadcast:all');

        expect(spy).not.toHaveBeenCalled();
    });

    test('passes excludeClientId through to broadcastToLocalClients', () => {
        const { router } = makeRouter();
        const spy = jest.spyOn(router, 'broadcastToLocalClients').mockReturnValue(0);

        const envelope = buildBroadcastEnvelope({
            message: { type: 'update' },
            fromNode: REMOTE_NODE,
            excludeClientId: 'sender-client',
        });
        router.handleBroadcastMessage(encode(envelope), '');

        expect(spy).toHaveBeenCalledWith(expect.anything(), 'sender-client');
    });
});

// ─── handleChannelMessage ─────────────────────────────────────────────────────

describe('MessageRouter — handleChannelMessage', () => {
    test('logs warn and does not throw on malformed JSON', () => {
        const { router, logger } = makeRouter();
        expect(() => router.handleChannelMessage('bad-json', '')).not.toThrow();
        expect(logger.warns).toHaveLength(1);
        expect(logger.warns[0].msg).toMatch(/malformed channel message/i);
    });

    test('skips broadcast when targetNodes does not include this node', () => {
        const { router } = makeRouter();
        const spy = jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);

        const envelope = buildChannelMessageEnvelope({
            channel: 'room:1',
            message: { type: 'msg' },
            fromNode: REMOTE_NODE,
            targetNodes: ['some-other-node'],
            seq: 1,
        });
        router.handleChannelMessage(encode(envelope), 'websocket:route:room:1');

        expect(spy).not.toHaveBeenCalled();
    });

    test('calls broadcastToLocalChannel when this node is in targetNodes', () => {
        const { router } = makeRouter();
        const spy = jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);

        const envelope = buildChannelMessageEnvelope({
            channel: 'room:1',
            message: { type: 'msg', data: 'hello' },
            fromNode: REMOTE_NODE,
            targetNodes: [THIS_NODE],
            seq: 7,
        });
        router.handleChannelMessage(encode(envelope), 'websocket:route:room:1');

        expect(spy).toHaveBeenCalledTimes(1);
        const [channel, msg, excludeId] = spy.mock.calls[0];
        expect(channel).toBe('room:1');
        expect(msg._meta).toBeDefined();
        expect(msg._meta.seq).toBe(7);
        expect(msg._meta.nodeId).toBe(REMOTE_NODE);
    });

    test('attaches _meta with seq + nodeId + timestamp to the routed message', () => {
        const { router } = makeRouter();
        const spy = jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);

        const envelope = buildChannelMessageEnvelope({
            channel: 'room:2',
            message: { type: 'cursor', x: 10 },
            fromNode: REMOTE_NODE,
            targetNodes: [THIS_NODE],
            seq: 42,
        });
        router.handleChannelMessage(encode(envelope), '');

        const routed = spy.mock.calls[0][1];
        expect(routed._meta.seq).toBe(42);
        expect(routed._meta.nodeId).toBe(REMOTE_NODE);
        expect(typeof routed._meta.timestamp).toBe('string');
    });

    test('fires onRemoteChannelMessage interceptors for messages from other nodes', () => {
        const { router } = makeRouter();
        jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);

        const intercepted = [];
        router.onRemoteChannelMessage('test-interceptor', (ch, msg, from) => {
            intercepted.push({ ch, msg, from });
        });

        const envelope = buildChannelMessageEnvelope({
            channel: 'room:3',
            message: { type: 'event' },
            fromNode: REMOTE_NODE,
            targetNodes: [THIS_NODE],
            seq: 1,
        });
        router.handleChannelMessage(encode(envelope), '');

        expect(intercepted).toHaveLength(1);
        expect(intercepted[0].ch).toBe('room:3');
        expect(intercepted[0].from).toBe(REMOTE_NODE);
    });

    test('does NOT fire interceptors for messages originating from this node', () => {
        const { router } = makeRouter();
        jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);

        const intercepted = [];
        router.onRemoteChannelMessage('self-interceptor', () => {
            intercepted.push(true);
        });

        const envelope = buildChannelMessageEnvelope({
            channel: 'room:4',
            message: { type: 'ack' },
            fromNode: THIS_NODE,
            targetNodes: [THIS_NODE],
            seq: 2,
        });
        router.handleChannelMessage(encode(envelope), '');

        expect(intercepted).toHaveLength(0);
    });
});
