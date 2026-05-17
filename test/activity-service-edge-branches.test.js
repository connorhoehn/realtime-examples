// test/activity-service-edge-branches.test.js
//
// Pins the remaining uncovered branches in
// src/realtime-fanout/activity-service.ts: ctor default-args,
// outer handleAction catch, channels-absent in unsubscribe/disconnect,
// falsy-error catch arms in handleAction / onClientConnect /
// handleDisconnect, _broadcastToLocalSubscribers filter, null-router
// fallbacks in handlePublish / sendToClient.

'use strict';

const ActivityService = require('../src/realtime-fanout/activity-service');

class MockRouter {
    constructor() {
        this.sent = [];
        this.subscribed = [];
        this.unsubscribed = [];
        this.channelSends = [];
        this._clientData = {};
    }
    sendToClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async subscribeToChannel(clientId, ch) { this.subscribed.push({ clientId, ch }); }
    async unsubscribeFromChannel(clientId, ch) { this.unsubscribed.push({ clientId, ch }); }
    async sendToChannel(channel, msg) { this.channelSends.push({ channel, message: msg }); }
    getClientData(clientId) { return this._clientData[clientId] || null; }
}

class SpyLogger {
    constructor() { this.errors = []; this.infos = []; this.warns = []; this.debugs = []; }
    debug(...a) { this.debugs.push(a); }
    info(...a) { this.infos.push(a); }
    warn(...a) { this.warns.push(a); }
    error(...a) { this.errors.push(a); }
}

afterEach(() => jest.clearAllMocks());

describe('ActivityService — ctor default args', () => {
    test('uses null defaults when only router+logger are provided', () => {
        const svc = new ActivityService(new MockRouter(), new SpyLogger());
        expect(svc.metricsCollector).toBeNull();
        expect(svc.redisClient).toBeNull();
        expect(svc.eventCatalog).toBeNull();
    });
});

describe('ActivityService — handleAction outer catch (error && error.message arms)', () => {
    test('logs error with errorMessage when handler throws an Error', async () => {
        const router = new MockRouter();
        const logger = new SpyLogger();
        router.subscribeToChannel = async () => { throw new Error('boom'); };
        const svc = new ActivityService(router, logger);

        await svc.handleAction('c1', 'subscribe', { channelId: 'ch' });

        const log = logger.errors.find((args) => args[0] === 'Error handling activity action');
        expect(log).toBeTruthy();
        expect(log[1].errorMessage).toBe('boom');
        const errorFrame = router.sent.find((s) => s.message.type === 'error');
        expect(errorFrame).toBeTruthy();
    });

    test('logs error with no errorMessage when handler throws a falsy value', async () => {
        const router = new MockRouter();
        const logger = new SpyLogger();
        router.subscribeToChannel = async () => { throw null; };
        const svc = new ActivityService(router, logger);

        await svc.handleAction('c1', 'subscribe', { channelId: 'ch' });

        const log = logger.errors.find((args) => args[0] === 'Error handling activity action');
        expect(log).toBeTruthy();
        expect(log[1].errorMessage).toBeFalsy();
    });
});

describe('ActivityService — handleUnsubscribe (channels missing / size > 0)', () => {
    test('handles unsubscribe gracefully when client was never tracked locally', async () => {
        const router = new MockRouter();
        const logger = new SpyLogger();
        const svc = new ActivityService(router, logger);

        await svc.handleUnsubscribe('never-tracked', { channelId: 'ch' });

        const ack = router.sent.find((s) => s.message.action === 'unsubscribed');
        expect(ack).toBeTruthy();
        expect(svc.clientChannels.has('never-tracked')).toBe(false);
    });

    test('keeps client entry when other channel subscriptions remain', async () => {
        const router = new MockRouter();
        const logger = new SpyLogger();
        const svc = new ActivityService(router, logger);

        await svc.handleSubscribe('c1', { channelId: 'ch-a' });
        await svc.handleSubscribe('c1', { channelId: 'ch-b' });
        await svc.handleUnsubscribe('c1', { channelId: 'ch-a' });

        expect(svc.clientChannels.has('c1')).toBe(true);
        const remaining = svc.clientChannels.get('c1');
        expect(remaining.size).toBe(1);
        expect(remaining.has('ch-b')).toBe(true);
    });
});

describe('ActivityService — handlePublish without a messageRouter', () => {
    test('falls through to local-broadcast path when messageRouter is null', async () => {
        const logger = new SpyLogger();
        const svc = new ActivityService(null, logger);

        // Pre-register a local subscriber so _broadcastToLocalSubscribers has work to do.
        svc.clientChannels.set('listener-1', new Set([ActivityService.BROADCAST_CHANNEL]));

        await svc.handlePublish('publisher-1', { event: { eventType: 'demo' } });

        expect(logger.infos.some((args) => args[0] === 'Client published activity event')).toBe(true);
    });
});

describe('ActivityService — onClientConnect catch (error && error.message arms)', () => {
    test('logs errorMessage when auto-subscribe throws an Error', async () => {
        const router = new MockRouter();
        const logger = new SpyLogger();
        router.subscribeToChannel = async () => { throw new Error('subscribe-fail'); };
        const svc = new ActivityService(router, logger);

        await svc.onClientConnect('c1');

        const log = logger.errors.find((args) => args[0] === 'Failed to auto-subscribe client to broadcast channel');
        expect(log).toBeTruthy();
        expect(log[1].errorMessage).toBe('subscribe-fail');
    });

    test('logs with falsy errorMessage when auto-subscribe throws null', async () => {
        const router = new MockRouter();
        const logger = new SpyLogger();
        router.subscribeToChannel = async () => { throw null; };
        const svc = new ActivityService(router, logger);

        await svc.onClientConnect('c1');

        const log = logger.errors.find((args) => args[0] === 'Failed to auto-subscribe client to broadcast channel');
        expect(log).toBeTruthy();
        expect(log[1].errorMessage).toBeFalsy();
    });
});

describe('ActivityService — _broadcastToLocalSubscribers channel filter', () => {
    test('delivers to subscribers that have the channel and skips subscribers that do not', () => {
        const router = new MockRouter();
        const logger = new SpyLogger();
        const svc = new ActivityService(router, logger);

        svc.clientChannels.set('with-ch', new Set(['target']));
        svc.clientChannels.set('without-ch', new Set(['other']));

        svc._broadcastToLocalSubscribers('target', { type: 'x' });

        const recipients = router.sent.map((s) => s.clientId);
        expect(recipients).toEqual(['with-ch']);
    });
});

describe('ActivityService — handleDisconnect (channels missing / falsy-error catch)', () => {
    test('handles disconnect gracefully when client was never tracked locally', async () => {
        const router = new MockRouter();
        const logger = new SpyLogger();
        const svc = new ActivityService(router, logger);

        await svc.handleDisconnect('never-tracked');

        expect(router.unsubscribed).toHaveLength(0);
    });

    test('logs errorMessage when unsubscribeFromChannel throws an Error', async () => {
        const router = new MockRouter();
        const logger = new SpyLogger();
        const svc = new ActivityService(router, logger);
        await svc.handleSubscribe('c1', { channelId: 'ch' });
        router.unsubscribeFromChannel = async () => { throw new Error('unsub-fail'); };

        await svc.handleDisconnect('c1');

        const log = logger.errors.find((args) => args[0] === 'Error unsubscribing client from activity channel');
        expect(log).toBeTruthy();
        expect(log[1].errorMessage).toBe('unsub-fail');
        expect(svc.clientChannels.has('c1')).toBe(false);
    });

    test('logs with falsy errorMessage when unsubscribeFromChannel throws null', async () => {
        const router = new MockRouter();
        const logger = new SpyLogger();
        const svc = new ActivityService(router, logger);
        await svc.handleSubscribe('c1', { channelId: 'ch' });
        router.unsubscribeFromChannel = async () => { throw null; };

        await svc.handleDisconnect('c1');

        const log = logger.errors.find((args) => args[0] === 'Error unsubscribing client from activity channel');
        expect(log).toBeTruthy();
        expect(log[1].errorMessage).toBeFalsy();
    });
});

describe('ActivityService — sendToClient with null messageRouter', () => {
    test('is a no-op when messageRouter is null', () => {
        const svc = new ActivityService(null, new SpyLogger());
        expect(() => svc.sendToClient('c1', { type: 'noop' })).not.toThrow();
    });
});
