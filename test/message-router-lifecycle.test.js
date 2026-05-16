// test/message-router-lifecycle.test.js
//
// Tests for three MessageRouter lifecycle / utility methods:
//   cleanup()              — full shutdown: unregisters clients, unsubscribes channels,
//                            stops sweep timer, calls detachPeerMessaging.
//   getChannelDistribution — returns a {channel→clientCount} map from localClients.
//   attachRoomOwnership    — wires a RoomOwnershipService into the router (idempotent).

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

// ---------------------------------------------------------------------------
// Minimal helpers
// ---------------------------------------------------------------------------

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class SpyLogger {
    constructor() { this.debugs = []; this.infos = []; this.warns = []; this.errors = []; }
    debug(msg, meta) { this.debugs.push({ msg, meta }); }
    info(msg, meta)  { this.infos.push({ msg, meta }); }
    warn(msg, meta)  { this.warns.push({ msg, meta }); }
    error(msg, meta) { this.errors.push({ msg, meta }); }
}

function makeNodeManager() {
    const channelToClients = new Map();
    return {
        nodeId: 'node-a',
        channelToClients,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
        getNodesForChannel: jest.fn().mockResolvedValue(['node-a']),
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

function makeRouter(opts = {}) {
    const nodeManager = opts.nodeManager || makeNodeManager();
    const pub = opts.pub !== undefined ? opts.pub : makeRedis();
    const sub = opts.sub !== undefined ? opts.sub : makeRedis();
    const logger = opts.logger || new NoopLogger();
    return new MessageRouter(nodeManager, pub, sub, logger);
}

// ---------------------------------------------------------------------------
// cleanup()
// ---------------------------------------------------------------------------

describe('MessageRouter — cleanup()', () => {
    test('cleanup on empty router: resolves and clears all maps', async () => {
        const router = makeRouter();
        await expect(router.cleanup()).resolves.not.toThrow();
        expect(router.localClients.size).toBe(0);
        expect(router.subscribedChannels.size).toBe(0);
        expect(router.channelSequences.size).toBe(0);
        expect(router.channelSequenceLastTouch.size).toBe(0);
    });

    test('cleanup calls unregisterLocalClient for each registered client', async () => {
        const router = makeRouter();
        // Seed two clients directly so we can verify both get processed.
        router.localClients.set('c1', { ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date() });
        router.localClients.set('c2', { ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date() });
        const unregSpy = jest.spyOn(router, 'unregisterLocalClient').mockResolvedValue(undefined);

        await router.cleanup();

        expect(unregSpy).toHaveBeenCalledTimes(2);
        expect(unregSpy).toHaveBeenCalledWith('c1');
        expect(unregSpy).toHaveBeenCalledWith('c2');
    });

    test('cleanup swallows ClientClosedError and does NOT log a warning', async () => {
        const logger = new SpyLogger();
        const router = makeRouter({ logger });

        router.localClients.set('c1', { ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date() });

        const clientClosedErr = new Error('Connection closed');
        clientClosedErr.name = 'ClientClosedError';
        jest.spyOn(router, 'unregisterLocalClient').mockRejectedValue(clientClosedErr);

        await expect(router.cleanup()).resolves.not.toThrow();
        const warnAboutClient = logger.warns.find(w => w.meta && w.meta.clientId === 'c1');
        expect(warnAboutClient).toBeUndefined();
    });

    test('cleanup logs warning on non-ClientClosedError and continues', async () => {
        const logger = new SpyLogger();
        const router = makeRouter({ logger });

        router.localClients.set('c1', { ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date() });
        router.localClients.set('c2', { ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date() });

        const badErr = new Error('timeout');
        jest.spyOn(router, 'unregisterLocalClient').mockImplementation(async (clientId) => {
            if (clientId === 'c1') throw badErr;
            // c2 succeeds
        });

        await expect(router.cleanup()).resolves.not.toThrow();
        const warn = logger.warns.find(w => w.meta && w.meta.clientId === 'c1');
        expect(warn).toBeDefined();
        // c2 still processed (no exception propagates)
    });

    test('cleanup unsubscribes from all subscribedChannels', async () => {
        const router = makeRouter();
        router.subscribedChannels.add('room-1');
        router.subscribedChannels.add('room-2');
        const unsubSpy = jest.spyOn(router, 'unsubscribeFromRedisChannel').mockResolvedValue(undefined);

        await router.cleanup();

        expect(unsubSpy).toHaveBeenCalledTimes(2);
        expect(unsubSpy).toHaveBeenCalledWith('room-1');
        expect(unsubSpy).toHaveBeenCalledWith('room-2');
    });

    test('cleanup clears channelSequences and channelSequenceLastTouch', async () => {
        const router = makeRouter();
        router.channelSequences.set('ch1', 42);
        router.channelSequenceLastTouch.set('ch1', Date.now());

        await router.cleanup();

        expect(router.channelSequences.size).toBe(0);
        expect(router.channelSequenceLastTouch.size).toBe(0);
    });

    test('cleanup stops _channelSequencesSweepTimer', async () => {
        const router = makeRouter();
        // Verify the timer was started during construction.
        expect(router._channelSequencesSweepTimer).not.toBeNull();

        await router.cleanup();

        expect(router._channelSequencesSweepTimer).toBeNull();
    });

    test('cleanup calls detachPeerMessaging', async () => {
        const router = makeRouter();
        const detachSpy = jest.spyOn(router, 'detachPeerMessaging');

        await router.cleanup();

        expect(detachSpy).toHaveBeenCalledTimes(1);
    });
});

// ---------------------------------------------------------------------------
// getChannelDistribution()
// ---------------------------------------------------------------------------

describe('MessageRouter — getChannelDistribution()', () => {
    test('returns empty object when no clients are registered', () => {
        const router = makeRouter();
        expect(router.getChannelDistribution()).toEqual({});
    });

    test('single client subscribed to two channels', () => {
        const router = makeRouter();
        router.localClients.set('c1', {
            ws: {}, metadata: {}, channels: new Set(['ch1', 'ch2']), joinedAt: new Date(),
        });
        expect(router.getChannelDistribution()).toEqual({ ch1: 1, ch2: 1 });
    });

    test('two clients sharing one channel and one exclusive channel each', () => {
        const router = makeRouter();
        router.localClients.set('c1', {
            ws: {}, metadata: {}, channels: new Set(['shared', 'only-c1']), joinedAt: new Date(),
        });
        router.localClients.set('c2', {
            ws: {}, metadata: {}, channels: new Set(['shared', 'only-c2']), joinedAt: new Date(),
        });
        const dist = router.getChannelDistribution();
        expect(dist).toEqual({ shared: 2, 'only-c1': 1, 'only-c2': 1 });
    });

    test('client with no channels contributes nothing', () => {
        const router = makeRouter();
        router.localClients.set('c1', {
            ws: {}, metadata: {}, channels: new Set(), joinedAt: new Date(),
        });
        expect(router.getChannelDistribution()).toEqual({});
    });
});

// ---------------------------------------------------------------------------
// attachRoomOwnership()
// ---------------------------------------------------------------------------

describe('MessageRouter — attachRoomOwnership()', () => {
    test('null argument → no-op (debug logged, _roomOwnershipService stays null)', () => {
        const logger = new SpyLogger();
        const router = makeRouter({ logger });

        router.attachRoomOwnership(null);

        expect(router._roomOwnershipService).toBeNull();
        expect(logger.debugs.some(d => typeof d.msg === 'string' && d.msg.includes('attachRoomOwnership'))).toBe(true);
    });

    test('undefined argument → no-op', () => {
        const router = makeRouter();
        router.attachRoomOwnership(undefined);
        expect(router._roomOwnershipService).toBeNull();
    });

    test('valid service → assigned and info logged', () => {
        const logger = new SpyLogger();
        const router = makeRouter({ logger });
        const svc = { claim: jest.fn(), release: jest.fn() };

        router.attachRoomOwnership(svc);

        expect(router._roomOwnershipService).toBe(svc);
        expect(logger.infos.some(i => typeof i.msg === 'string' && i.msg.includes('RoomOwnershipService'))).toBe(true);
    });

    test('same instance attached twice → idempotent (no second info log)', () => {
        const logger = new SpyLogger();
        const router = makeRouter({ logger });
        const svc = { claim: jest.fn() };

        router.attachRoomOwnership(svc);
        const infoCountAfterFirst = logger.infos.length;

        router.attachRoomOwnership(svc);

        expect(router._roomOwnershipService).toBe(svc);
        expect(logger.infos.length).toBe(infoCountAfterFirst); // no second info on re-attach
    });

    test('different instance replaces previous', () => {
        const router = makeRouter();
        const svc1 = { claim: jest.fn() };
        const svc2 = { claim: jest.fn() };

        router.attachRoomOwnership(svc1);
        router.attachRoomOwnership(svc2);

        expect(router._roomOwnershipService).toBe(svc2);
    });
});
