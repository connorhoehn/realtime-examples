// test/activity-service-errors.test.js
//
// Tests for ActivityService Redis error-path degradation and getStats.
// Complements activity-service.test.js which covers happy paths.

'use strict';

const ActivityService = require('../src/realtime-fanout/activity-service');

class MockRouter {
    constructor() {
        this.sent = [];
        this.channelSends = [];
        this._clientData = {};
    }
    sendToClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    async sendToChannel(channel, msg) { this.channelSends.push({ channel, message: msg }); }
    getClientData(clientId) { return this._clientData[clientId] || null; }
}

class SpyLogger {
    constructor() { this.errors = []; this.infos = []; }
    debug() {}
    info(msg) { this.infos.push(msg); }
    warn() {}
    error(msg, meta) { this.errors.push({ msg, meta }); }
}

function makeService(redisOverride) {
    const router = new MockRouter();
    const logger = new SpyLogger();
    const redis = redisOverride !== undefined ? redisOverride : null;
    const svc = new ActivityService(router, logger, null, redis, null);
    router._clientData['c1'] = {
        clientId: 'c1',
        userContext: { userId: 'u1', displayName: 'User1' },
    };
    return { svc, router, logger };
}

function sent(router, clientId) {
    return router.sent.filter((s) => s.clientId === clientId).map((s) => s.message);
}

afterEach(() => jest.clearAllMocks());

// ─── handleGetHistory — Redis throws ─────────────────────────────────────────

describe('ActivityService — handleGetHistory Redis error', () => {
    test('sends empty history when Redis.lRange throws', async () => {
        const throwingRedis = {
            lRange: jest.fn().mockRejectedValue(new Error('Redis connection lost')),
        };
        const { svc, router } = makeService(throwingRedis);

        await svc.handleGetHistory('c1', {});

        const frame = sent(router, 'c1').find((m) => m.action === 'history');
        expect(frame).toBeTruthy();
        expect(frame.type).toBe('activity');
        expect(frame.events).toEqual([]);
    });

    test('logs error when Redis.lRange throws', async () => {
        const throwingRedis = {
            lRange: jest.fn().mockRejectedValue(new Error('timeout')),
        };
        const { svc, logger } = makeService(throwingRedis);

        await svc.handleGetHistory('c1', {});

        expect(logger.errors.length).toBeGreaterThan(0);
    });

    test('sends history frame even on Redis throw (client is unblocked)', async () => {
        const throwingRedis = {
            lRange: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
        };
        const { svc, router } = makeService(throwingRedis);

        await svc.handleGetHistory('c1', {});

        const historyFrames = sent(router, 'c1').filter((m) => m.action === 'history');
        expect(historyFrames).toHaveLength(1);
    });
});

// ─── handlePublish — _persistEvent Redis throw ───────────────────────────────

describe('ActivityService — handlePublish: _persistEvent Redis failure', () => {
    test('client still receives published ack when Redis.lPush throws', async () => {
        const throwingRedis = {
            lPush: jest.fn().mockRejectedValue(new Error('Redis OOM')),
            lTrim: jest.fn().mockResolvedValue(undefined),
            expire: jest.fn().mockResolvedValue(undefined),
        };
        const { svc, router } = makeService(throwingRedis);

        await svc.handleAction('c1', 'publish', { event: { eventType: 'user.action' } });

        // Give fire-and-forget promise time to settle
        await new Promise((r) => setImmediate(r));

        const ack = sent(router, 'c1').find((m) => m.action === 'published');
        expect(ack).toBeTruthy();
        expect(ack.eventType).toBe('user.action');
    });

    test('no error frame sent to client when _persistEvent fails', async () => {
        const throwingRedis = {
            lPush: jest.fn().mockRejectedValue(new Error('Redis OOM')),
            lTrim: jest.fn().mockResolvedValue(undefined),
            expire: jest.fn().mockResolvedValue(undefined),
        };
        const { svc, router } = makeService(throwingRedis);

        await svc.handleAction('c1', 'publish', { event: { eventType: 'user.action' } });
        await new Promise((r) => setImmediate(r));

        const errors = sent(router, 'c1').filter((m) => m.type === 'error');
        expect(errors).toHaveLength(0);
    });
});

// ─── getStats ─────────────────────────────────────────────────────────────────

describe('ActivityService — getStats', () => {
    test('returns zero counts when no clients have subscribed', () => {
        const { svc } = makeService();
        const stats = svc.getStats();
        expect(stats.subscribedClients).toBe(0);
        expect(stats.totalSubscriptions).toBe(0);
    });

    test('subscribedClients counts distinct clients after subscribe', async () => {
        const { svc } = makeService();
        await svc.handleSubscribe('c1', { channelId: 'ch-1' });
        await svc.handleSubscribe('c2', { channelId: 'ch-1' });
        expect(svc.getStats().subscribedClients).toBe(2);
    });

    test('totalSubscriptions sums all subscriptions across clients', async () => {
        const { svc } = makeService();
        await svc.handleSubscribe('c1', { channelId: 'ch-a' });
        await svc.handleSubscribe('c1', { channelId: 'ch-b' });
        await svc.handleSubscribe('c2', { channelId: 'ch-a' });
        expect(svc.getStats().totalSubscriptions).toBe(3);
    });

    test('counts drop to zero after all clients disconnect', async () => {
        const { svc } = makeService();
        await svc.handleSubscribe('c1', { channelId: 'ch-a' });
        await svc.handleDisconnect('c1');
        expect(svc.getStats().subscribedClients).toBe(0);
        expect(svc.getStats().totalSubscriptions).toBe(0);
    });
});
