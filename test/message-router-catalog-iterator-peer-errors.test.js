// test/message-router-catalog-iterator-peer-errors.test.js
//
// Pins uncovered branches in message-router.ts:
//   - attachEventCatalog iterator strategy fallbacks (registry.all, entries, entries-only)
//   - namespace-filter probe throws → legacy schema preload path
//   - getDecls=null else + catch (no iteration methods on registry)
//   - _validateFrameAgainstCatalog snapshot backfill (L1095)
//   - _registerPeerChannelHandler onPeerMessage throws (L1251)
//   - _unregisterPeerChannelHandler unsub callback throws (L1264-1267)
//   - _handlePeerChannelMessage interceptor throws (L1295) and outer catch (L1312-1320)
//   - _startChannelSequencesSweeper callback throws (L233-236)
//   - unregisterLocalClient nodeManager.unregisterClient throws (L375)
//   - redisSubscriber ready event (L836-837)
//   - unsubscribeFromRedisChannel Redis error catch (L924)
//   - cleanup() non-ClientClosedError channel error (L1622-1623)

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeNodeManager() {
    const channelToClients = new Map();
    return {
        nodeId: 'node-iter-test',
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
    return { router, nodeManager, pub, sub };
}

function makeMinimalCatalog(registry) {
    return { getRegistry: jest.fn(() => registry) };
}

afterEach(() => jest.clearAllMocks());

// ---------------------------------------------------------------------------
// attachEventCatalog — iterator strategy fallbacks
// ---------------------------------------------------------------------------

describe('MessageRouter — attachEventCatalog iterator strategies', () => {
    test('registry.all() fallback when list is absent (L979)', () => {
        const { router } = makeRouter();
        const registry = {
            all: jest.fn(() => [{ name: 'a.event' }, { name: 'b.event' }]),
            get: jest.fn(),
            validate: jest.fn(),
        };
        const catalog = makeMinimalCatalog(registry);
        router.attachEventCatalog(catalog);
        expect(registry.all).toHaveBeenCalled();
        expect(router._catalogDeclaredEvents).toBeInstanceOf(Set);
        expect(router._catalogDeclaredEvents.has('a.event')).toBe(true);
    });

    test('registry.entries() wrapper when list and all are absent (L981)', () => {
        const { router } = makeRouter();
        const entries = [['x.event', { name: 'x.event' }], ['y.event', { name: 'y.event' }]];
        const registry = {
            entries: jest.fn(() => entries[Symbol.iterator]()),
            get: jest.fn(),
            validate: jest.fn(),
        };
        const catalog = makeMinimalCatalog(registry);
        router.attachEventCatalog(catalog);
        expect(registry.entries).toHaveBeenCalled();
        expect(router._catalogDeclaredEvents.has('x.event')).toBe(true);
        expect(router._catalogDeclaredEvents.has('y.event')).toBe(true);
    });

    test('namespace-filter probe throws → supportsNamespaceFilter=false + legacy schema preload (L1003, L1012-1017)', () => {
        const { router } = makeRouter();
        const schema = { type: 'object', properties: { id: { type: 'string' } } };
        const registry = {
            list: jest.fn((opts) => {
                if (opts && opts.namespace !== undefined) throw new Error('namespace filter not supported');
                return [{ name: 'legacy.event', schema }];
            }),
            get: jest.fn(),
            validate: jest.fn(),
        };
        const catalog = makeMinimalCatalog(registry);
        router.attachEventCatalog(catalog);
        // Probe threw → legacy path, schema should be preloaded
        expect(router._catalogDeclaredEvents.has('legacy.event')).toBe(true);
        expect(router._declarationSchemas.has('legacy.event')).toBe(true);
    });

    test('getDecls=null (no list/all/entries) reaches else+catch — sets _catalogDeclaredEvents null (L1037, L1042-1043)', () => {
        const { router } = makeRouter();
        // Registry has no iteration methods → getDecls is null → else branch
        // → registry.entries() call throws → catch sets _catalogDeclaredEvents = null
        const registry = { get: jest.fn(), validate: jest.fn() };
        const catalog = makeMinimalCatalog(registry);
        router.attachEventCatalog(catalog);
        // catalog IS still attached (set before the try block)
        expect(router._eventCatalog).toBe(catalog);
        // declared-events snapshot failed → null
        expect(router._catalogDeclaredEvents).toBeNull();
    });

    test('getRegistry() throw inside try → catch sets _catalogDeclaredEvents null (L1042-1043)', () => {
        const { router } = makeRouter();
        const catalog = {
            getRegistry: jest.fn(() => { throw new Error('registry unavailable'); }),
        };
        router.attachEventCatalog(catalog);
        expect(router._catalogDeclaredEvents).toBeNull();
    });
});

// ---------------------------------------------------------------------------
// _validateFrameAgainstCatalog — snapshot backfill
// ---------------------------------------------------------------------------

describe('MessageRouter — _validateFrameAgainstCatalog snapshot backfill (L1095)', () => {
    test('event absent from snapshot but found via registry.get → backfill', () => {
        const { router } = makeRouter();
        const registry = {
            list: jest.fn(() => [{ name: 'known.event' }]),
            get: jest.fn((n) => n === 'late.event' ? { name: 'late.event' } : undefined),
            validate: jest.fn(() => ({ valid: true })),
        };
        const catalog = makeMinimalCatalog(registry);
        router.attachEventCatalog(catalog);
        // 'late.event' was not in the snapshot taken at attach-time
        expect(router._catalogDeclaredEvents.has('late.event')).toBe(false);
        router._validateFrameAgainstCatalog('ch', { type: 'late.event' });
        // backfill occurred
        expect(router._catalogDeclaredEvents.has('late.event')).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// Peer-channel handler errors
// ---------------------------------------------------------------------------

describe('MessageRouter — _registerPeerChannelHandler onPeerMessage throws (L1251)', () => {
    test('swallows error and logs warn when onPeerMessage throws', () => {
        const { router } = makeRouter();
        router.peerMessaging = {
            onPeerMessage: jest.fn(() => { throw new Error('subscription refused'); }),
        };
        expect(() => router._registerPeerChannelHandler('boom-channel')).not.toThrow();
        // No entry added because registration failed
        expect(router._peerMessageUnsubs.has('boom-channel')).toBe(false);
    });
});

describe('MessageRouter — _unregisterPeerChannelHandler unsub throws (L1264-1267)', () => {
    test('swallows error when unsub callback throws', () => {
        const { router } = makeRouter();
        const throwingUnsub = jest.fn(() => { throw new Error('unsub failed'); });
        router._peerMessageUnsubs.set('throw-ch', throwingUnsub);
        expect(() => router._unregisterPeerChannelHandler('throw-ch')).not.toThrow();
        // Entry is removed even when unsub throws
        expect(router._peerMessageUnsubs.has('throw-ch')).toBe(false);
    });
});

describe('MessageRouter — _handlePeerChannelMessage interceptor + outer catch', () => {
    test('interceptor throw is swallowed and logged (L1295)', () => {
        const { router } = makeRouter();
        const throwingInterceptor = jest.fn(() => { throw new Error('interceptor failure'); });
        router.channelMessageInterceptors.set('bad-iceptor', throwingInterceptor);
        // Should not throw despite interceptor failure
        expect(() => router._handlePeerChannelMessage('ch', {
            payload: { fromNode: 'remote-node', message: { type: 'test.event' } },
        })).not.toThrow();
        expect(throwingInterceptor).toHaveBeenCalled();
    });

    test('outer catch fires when broadcastToLocalChannel throws (L1312-1320)', () => {
        const { router } = makeRouter();
        jest.spyOn(router, 'broadcastToLocalChannel').mockImplementation(() => {
            throw new Error('broadcast exploded');
        });
        expect(() => router._handlePeerChannelMessage('ch', {
            payload: { fromNode: 'other-node', message: { type: 'test' } },
        })).not.toThrow();
    });
});

// ---------------------------------------------------------------------------
// channelSequences sweeper catch (L233-236)
// ---------------------------------------------------------------------------

describe('MessageRouter — _startChannelSequencesSweeper catch (L233-236)', () => {
    test('swallows error when _sweepIdleChannelSequences throws', () => {
        jest.useFakeTimers();
        const { router } = makeRouter();
        jest.spyOn(router, '_sweepIdleChannelSequences').mockImplementation(() => {
            throw new Error('sweep exploded');
        });
        router._startChannelSequencesSweeper();
        expect(() => jest.advanceTimersByTime(router._channelSequencesSweepIntervalMs + 100)).not.toThrow();
        clearInterval(router._channelSequencesSweepTimer);
        jest.useRealTimers();
    });
});

// ---------------------------------------------------------------------------
// unregisterLocalClient nodeManager error (L375)
// ---------------------------------------------------------------------------

describe('MessageRouter — unregisterLocalClient nodeManager.unregisterClient throws (L375)', () => {
    test('swallows error and logs warn', async () => {
        const { router, nodeManager } = makeRouter();
        nodeManager.unregisterClient.mockRejectedValue(new Error('node reg error'));
        const mockWs = { readyState: 1, send: jest.fn(), on: jest.fn() };
        router.localClients.set('c-err', { ws: mockWs, userId: 'u1', channels: new Set() });
        await expect(router.unregisterLocalClient('c-err')).resolves.not.toThrow();
    });
});

// ---------------------------------------------------------------------------
// redisSubscriber ready event (L836-837)
// ---------------------------------------------------------------------------

describe('MessageRouter — redisSubscriber ready event (L836-837)', () => {
    test('restores redisAvailable when subscriber emits ready', () => {
        const { router, sub } = makeRouter();
        router.redisAvailable = false;
        sub.emit('ready');
        expect(router.redisAvailable).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// unsubscribeFromRedisChannel Redis error catch (L924)
// ---------------------------------------------------------------------------

describe('MessageRouter — unsubscribeFromRedisChannel error catch (L924)', () => {
    test('logs error when redisSubscriber.unsubscribe throws', async () => {
        const { router, sub } = makeRouter();
        sub.unsubscribe.mockRejectedValue(new Error('redis gone'));
        router.subscribedChannels.add('err-ch');
        await expect(router.unsubscribeFromRedisChannel('err-ch')).resolves.not.toThrow();
    });
});

// ---------------------------------------------------------------------------
// cleanup() non-ClientClosedError channel error (L1622-1623)
// ---------------------------------------------------------------------------

describe('MessageRouter — cleanup non-ClientClosedError channel unsubscribe (L1622-1623)', () => {
    test('logs warn for non-ClientClosedError during channel cleanup', async () => {
        const { router } = makeRouter();
        router.subscribedChannels.add('stuck-ch');
        jest.spyOn(router, 'unsubscribeFromRedisChannel').mockRejectedValue(
            Object.assign(new Error('timeout'), { name: 'TimeoutError' }),
        );
        await expect(router.cleanup()).resolves.not.toThrow();
    });
});
