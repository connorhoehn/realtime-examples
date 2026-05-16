// test/message-router-peer-messaging.test.js
//
// Tests for MessageRouter's PeerMessaging receive-side integration:
// attachPeerMessaging, detachPeerMessaging, _handlePeerChannelMessage.

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

const THIS_NODE = 'node-local';
const REMOTE_NODE = 'node-remote';

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeNodeManager() {
    const channelToClients = new Map();
    return {
        nodeId: THIS_NODE,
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

function makeRouter() {
    const nodeManager = makeNodeManager();
    const pub = makeRedis();
    const sub = makeRedis();
    const router = new MessageRouter(nodeManager, pub, sub, new NoopLogger());
    return { router, nodeManager };
}

function makePeerMessaging() {
    const handlers = new Map();
    const pm = {
        onPeerMessage: jest.fn((topic, cb) => {
            handlers.set(topic, cb);
            return jest.fn(() => handlers.delete(topic)); // unsub fn
        }),
        _handlers: handlers,
    };
    return pm;
}

afterEach(() => jest.clearAllMocks());

// ─── attachPeerMessaging ──────────────────────────────────────────────────────

describe('MessageRouter — attachPeerMessaging', () => {
    test('ignores falsy input (null, undefined)', () => {
        const { router } = makeRouter();
        expect(() => router.attachPeerMessaging(null)).not.toThrow();
        expect(() => router.attachPeerMessaging(undefined)).not.toThrow();
        expect(router.peerMessaging).toBeNull();
    });

    test('ignores instance that lacks onPeerMessage', () => {
        const { router } = makeRouter();
        expect(() => router.attachPeerMessaging({ noOnPeerMessage: true })).not.toThrow();
        expect(router.peerMessaging).toBeNull();
    });

    test('sets peerMessaging on valid instance', () => {
        const { router } = makeRouter();
        const pm = makePeerMessaging();
        router.attachPeerMessaging(pm);
        expect(router.peerMessaging).toBe(pm);
    });

    test('backfills onPeerMessage for already-subscribed channels', async () => {
        const { router } = makeRouter();
        // Simulate a channel already subscribed before peer messaging is attached.
        // We add it directly to the internal set to avoid needing full Redis setup.
        router.subscribedChannels.add('room:1');
        router.subscribedChannels.add('room:2');

        const pm = makePeerMessaging();
        router.attachPeerMessaging(pm);

        expect(pm.onPeerMessage).toHaveBeenCalledWith('wsg.channel.room:1', expect.any(Function));
        expect(pm.onPeerMessage).toHaveBeenCalledWith('wsg.channel.room:2', expect.any(Function));
    });

    test('is idempotent for the same instance', () => {
        const { router } = makeRouter();
        const pm = makePeerMessaging();
        router.attachPeerMessaging(pm);
        router.attachPeerMessaging(pm);
        // onPeerMessage should only be called on the first attach
        expect(pm.onPeerMessage).toHaveBeenCalledTimes(0); // no subscribed channels
        expect(router.peerMessaging).toBe(pm);
    });

    test('replaces old instance — detaches existing handlers before attaching new one', () => {
        const { router } = makeRouter();
        router.subscribedChannels.add('room:A');

        const pmA = makePeerMessaging();
        router.attachPeerMessaging(pmA);
        expect(pmA.onPeerMessage).toHaveBeenCalledTimes(1);

        const pmB = makePeerMessaging();
        router.attachPeerMessaging(pmB);

        // Old unsub was called (detach fired)
        const oldUnsub = pmA.onPeerMessage.mock.results[0].value;
        expect(oldUnsub).toHaveBeenCalledTimes(1);
        // New instance is now the active one
        expect(router.peerMessaging).toBe(pmB);
    });
});

// ─── detachPeerMessaging ──────────────────────────────────────────────────────

describe('MessageRouter — detachPeerMessaging', () => {
    test('calls unsub functions for all registered channel handlers', () => {
        const { router } = makeRouter();
        router.subscribedChannels.add('room:1');
        router.subscribedChannels.add('room:2');

        const pm = makePeerMessaging();
        router.attachPeerMessaging(pm);
        expect(router._peerMessageUnsubs.size).toBe(2);

        const unsubs = Array.from(router._peerMessageUnsubs.values());
        router.detachPeerMessaging();

        for (const unsub of unsubs) {
            expect(unsub).toHaveBeenCalledTimes(1);
        }
    });

    test('clears _peerMessageUnsubs and sets peerMessaging to null', () => {
        const { router } = makeRouter();
        router.subscribedChannels.add('room:X');
        const pm = makePeerMessaging();
        router.attachPeerMessaging(pm);

        router.detachPeerMessaging();

        expect(router.peerMessaging).toBeNull();
        expect(router._peerMessageUnsubs.size).toBe(0);
    });

    test('is a no-op when nothing is attached', () => {
        const { router } = makeRouter();
        expect(() => router.detachPeerMessaging()).not.toThrow();
        expect(router.peerMessaging).toBeNull();
    });
});

// ─── _handlePeerChannelMessage ────────────────────────────────────────────────

describe('MessageRouter — _handlePeerChannelMessage', () => {
    test('skips broadcast for self-loop (fromNode === this nodeId)', () => {
        const { router } = makeRouter();
        const spy = jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);

        router._handlePeerChannelMessage('room:1', {
            payload: { fromNode: THIS_NODE, message: { type: 'msg' }, seq: 1, timestamp: 't' },
        });

        expect(spy).not.toHaveBeenCalled();
    });

    test('calls broadcastToLocalChannel for messages from a remote node', () => {
        const { router } = makeRouter();
        const spy = jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);

        router._handlePeerChannelMessage('room:2', {
            payload: { fromNode: REMOTE_NODE, message: { type: 'cursor', x: 5 }, seq: 7, timestamp: 'ts' },
        });

        expect(spy).toHaveBeenCalledTimes(1);
        const [channel, msg] = spy.mock.calls[0];
        expect(channel).toBe('room:2');
        expect(msg._meta.seq).toBe(7);
        expect(msg._meta.nodeId).toBe(REMOTE_NODE);
        expect(msg._meta.timestamp).toBe('ts');
    });

    test('merges _meta into the message object (preserves existing fields)', () => {
        const { router } = makeRouter();
        const spy = jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);

        router._handlePeerChannelMessage('room:3', {
            payload: { fromNode: REMOTE_NODE, message: { type: 'delta', op: 'insert' }, seq: 3, timestamp: 'now' },
        });

        const routed = spy.mock.calls[0][1];
        expect(routed.type).toBe('delta');
        expect(routed.op).toBe('insert');
        expect(routed._meta).toBeDefined();
    });

    test('fires onRemoteChannelMessage interceptors for remote-origin messages', () => {
        const { router } = makeRouter();
        jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);

        const intercepted = [];
        router.onRemoteChannelMessage('peer-interceptor', (ch, msg, from) => {
            intercepted.push({ ch, from });
        });

        router._handlePeerChannelMessage('room:4', {
            payload: { fromNode: REMOTE_NODE, message: { type: 'event' }, seq: 1, timestamp: 't' },
        });

        expect(intercepted).toHaveLength(1);
        expect(intercepted[0].ch).toBe('room:4');
        expect(intercepted[0].from).toBe(REMOTE_NODE);
    });

    test('does not throw when ctx.payload is absent', () => {
        const { router } = makeRouter();
        jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);
        expect(() => router._handlePeerChannelMessage('room:5', {})).not.toThrow();
    });
});
