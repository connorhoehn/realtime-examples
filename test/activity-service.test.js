// test/activity-service.test.js
//
// Core action-handler tests for ActivityService.
// Covers subscribe/unsubscribe channel validation, publish event validation,
// getHistory (with and without Redis), onClientConnect auto-subscribe,
// handleDisconnect cleanup, and unknown actions.

const ActivityService = require('../src/services/activity-service');

class MockRouter {
    constructor() {
        this.sent = [];
        this.channelSends = [];
        this.subs = [];
        this._clientData = {};
    }
    sendToClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async subscribeToChannel(clientId, channel) { this.subs.push({ clientId, channel }); }
    async unsubscribeFromChannel(clientId, channel) { this.subs.push({ clientId, channel, op: 'unsub' }); }
    async sendToChannel(channel, msg) { this.channelSends.push({ channel, message: msg }); }
    getClientData(clientId) { return this._clientData[clientId] || null; }
}

class MockRedis {
    constructor() { this._store = {}; }
    async lPush(key, val) {
        if (!this._store[key]) this._store[key] = [];
        this._store[key].unshift(val);
    }
    async lTrim(key, start, stop) {
        if (this._store[key]) this._store[key] = this._store[key].slice(start, stop + 1);
    }
    async expire() {}
    async lRange(key, start, stop) {
        const list = this._store[key] || [];
        return list.slice(start, stop === -1 ? undefined : stop + 1);
    }
}

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function findSent(router, predicate) {
    return router.sent.find((s) => predicate(s.message))?.message;
}

function makeService(opts = {}) {
    const router = opts.router || new MockRouter();
    const redis = opts.redis !== undefined ? opts.redis : null;
    const dynamo = opts.dynamo !== undefined ? opts.dynamo : null;
    const service = new ActivityService(router, new NoopLogger(), null, redis, dynamo);
    return { router, redis, service };
}

// ─── subscribe ────────────────────────────────────────────────────────────────

describe('ActivityService — subscribe', () => {
    test('missing channelId returns error', async () => {
        const { router, service } = makeService();
        await service.handleAction('c1', 'subscribe', {});
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.message).toMatch(/channelId is required/i);
    });

    test('channelId over 100 chars returns error', async () => {
        const { router, service } = makeService();
        await service.handleAction('c1', 'subscribe', { channelId: 'x'.repeat(101) });
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.message).toMatch(/channelId is required/i);
    });

    test('valid channelId sends subscribed ack and registers with router', async () => {
        const { router, service } = makeService();
        await service.handleAction('c1', 'subscribe', { channelId: 'activity:u1' });
        expect(router.subs.find((s) => s.channel === 'activity:u1')).toBeDefined();
        const ack = findSent(router, (m) => m.type === 'activity' && m.action === 'subscribed');
        expect(ack).toBeDefined();
        expect(ack.channelId).toBe('activity:u1');
    });

    test('valid subscribe tracks channel in clientChannels', async () => {
        const { service } = makeService();
        await service.handleAction('c1', 'subscribe', { channelId: 'activity:u1' });
        expect(service.clientChannels.get('c1')?.has('activity:u1')).toBe(true);
    });
});

// ─── unsubscribe ──────────────────────────────────────────────────────────────

describe('ActivityService — unsubscribe', () => {
    test('missing channelId returns error', async () => {
        const { router, service } = makeService();
        await service.handleAction('c1', 'unsubscribe', {});
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.message).toMatch(/channelId is required/i);
    });

    test('valid unsubscribe removes tracking and sends ack', async () => {
        const { router, service } = makeService();
        await service.handleAction('c1', 'subscribe', { channelId: 'activity:u1' });
        router.sent = [];
        await service.handleAction('c1', 'unsubscribe', { channelId: 'activity:u1' });
        expect(service.clientChannels.has('c1')).toBe(false);
        const ack = findSent(router, (m) => m.type === 'activity' && m.action === 'unsubscribed');
        expect(ack).toBeDefined();
        expect(ack.channelId).toBe('activity:u1');
        expect(router.subs.find((s) => s.op === 'unsub')).toBeDefined();
    });
});

// ─── publish ──────────────────────────────────────────────────────────────────

describe('ActivityService — publish', () => {
    test('missing event returns error', async () => {
        const { router, service } = makeService();
        await service.handleAction('c1', 'publish', {});
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.message).toMatch(/event object is required/i);
    });

    test('missing event.eventType returns error', async () => {
        const { router, service } = makeService();
        await service.handleAction('c1', 'publish', { event: {} });
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.message).toMatch(/event\.eventType is required/i);
    });

    test('valid publish broadcasts to activity:broadcast and sends published ack', async () => {
        const { router, service } = makeService();
        await service.handleAction('c1', 'publish', { event: { eventType: 'user.joined', detail: { roomId: 'r1' } } });

        expect(router.channelSends.length).toBe(1);
        expect(router.channelSends[0].channel).toBe('activity:broadcast');
        expect(router.channelSends[0].message.type).toBe('activity:event');
        expect(router.channelSends[0].message.payload.eventType).toBe('user.joined');

        const ack = findSent(router, (m) => m.type === 'activity' && m.action === 'published');
        expect(ack).toBeDefined();
        expect(ack.eventType).toBe('user.joined');
    });

    test('publish enriches payload with userId from client data', async () => {
        const { router, service } = makeService();
        router._clientData['c1'] = { userContext: { userId: 'u-42', displayName: 'Alice' } };
        await service.handleAction('c1', 'publish', { event: { eventType: 'ping' } });
        const payload = router.channelSends[0].message.payload;
        expect(payload.userId).toBe('u-42');
        expect(payload.displayName).toBe('Alice');
    });

    test('publish persists to Redis when available', async () => {
        const redis = new MockRedis();
        const { router, service } = makeService({ redis });
        router.redisAvailable = true;
        await service.handleAction('c1', 'publish', { event: { eventType: 'ping' } });
        // Allow fire-and-forget to settle
        await new Promise((r) => setTimeout(r, 10));
        const key = `activity:history:activity:broadcast`;
        expect(redis._store[key]?.length).toBeGreaterThan(0);
    });

    test('publish dual-publishes to event-catalog when wired (Phase 57a)', async () => {
        const { service, router } = makeService();
        const catalogCalls = [];
        service.setEventCatalog({
            publish: async (name, payload) => { catalogCalls.push({ name, payload }); },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        await service.handleAction('c1', 'publish', {
            event: { eventType: 'doc.created', detail: { docId: 'd-1' } },
        });
        await new Promise((r) => setTimeout(r, 10));
        expect(catalogCalls).toHaveLength(1);
        expect(catalogCalls[0].name).toBe('activity.recorded');
        expect(catalogCalls[0].payload.eventType).toBe('doc.created');
        expect(catalogCalls[0].payload.userId).toBe('u-1');
        expect(catalogCalls[0].payload.detail).toEqual({ docId: 'd-1' });
    });

    test('publish does not call event-catalog when not wired (no-op)', async () => {
        const { service } = makeService();
        // catalog left unset
        await service.handleAction('c1', 'publish', { event: { eventType: 'ping' } });
        // Test passes if no exception thrown.
        expect(service.eventCatalog).toBeNull();
    });

    test('event-catalog publish failure is logged but does not block the live broadcast', async () => {
        const { router, service } = makeService();
        let warnCount = 0;
        service.logger = {
            debug: () => {}, info: () => {}, error: () => {},
            warn: () => { warnCount += 1; },
        };
        service.setEventCatalog({
            publish: async () => { throw new Error('boom'); },
        });
        await service.handleAction('c1', 'publish', { event: { eventType: 'ping' } });
        await new Promise((r) => setTimeout(r, 10));
        expect(warnCount).toBe(1);
        // Live broadcast still happened.
        expect(router.channelSends.length).toBe(1);
    });

    test('Phase 57c: when catalog wired, inline DDB write is skipped', async () => {
        const dynamoSends = [];
        const dynamo = { send: async (cmd) => { dynamoSends.push(cmd); return {}; } };
        const { service, router } = makeService({ dynamo });
        const catalogCalls = [];
        service.setEventCatalog({
            publish: async (name, payload) => { catalogCalls.push({ name, payload }); },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        await service.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        await new Promise((r) => setTimeout(r, 10));
        // Catalog publish fired.
        expect(catalogCalls).toHaveLength(1);
        // Inline DDB write was skipped — platform-api's consumer (Phase 57b)
        // handles durability now.
        expect(dynamoSends).toHaveLength(0);
    });

    test('Phase 57c: fallback to inline DDB write when catalog is not wired', async () => {
        const dynamoSends = [];
        const dynamo = { send: async (cmd) => { dynamoSends.push(cmd); return {}; } };
        const { service, router } = makeService({ dynamo });
        // catalog left unset (dev/test path)
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        await service.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        await new Promise((r) => setTimeout(r, 10));
        // Inline write fired — no catalog to take it.
        expect(dynamoSends.length).toBe(1);
    });
});

// ─── getHistory ───────────────────────────────────────────────────────────────

describe('ActivityService — getHistory', () => {
    test('no Redis returns empty history', async () => {
        const { router, service } = makeService();
        await service.handleAction('c1', 'getHistory', {});
        const frame = findSent(router, (m) => m.type === 'activity' && m.action === 'history');
        expect(frame).toBeDefined();
        expect(frame.events).toEqual([]);
    });

    test('with Redis returns parsed events', async () => {
        const redis = new MockRedis();
        const { router, service } = makeService({ redis });
        router.redisAvailable = true;
        const event = { eventType: 'user.joined', detail: {}, timestamp: new Date().toISOString(), userId: null, displayName: 'anon' };
        await redis.lPush('activity:history:activity:broadcast', JSON.stringify(event));
        await service.handleAction('c1', 'getHistory', {});
        const frame = findSent(router, (m) => m.type === 'activity' && m.action === 'history');
        expect(frame.events.length).toBe(1);
        expect(frame.events[0].eventType).toBe('user.joined');
    });

    test('with Redis on a specific channelId', async () => {
        const redis = new MockRedis();
        const { router, service } = makeService({ redis });
        router.redisAvailable = true;
        const event = { eventType: 'test', detail: {}, timestamp: new Date().toISOString() };
        await redis.lPush('activity:history:activity:u1', JSON.stringify(event));
        await service.handleAction('c1', 'getHistory', { channelId: 'activity:u1' });
        const frame = findSent(router, (m) => m.action === 'history');
        expect(frame.channelId).toBe('activity:u1');
        expect(frame.events[0].eventType).toBe('test');
    });
});

// ─── onClientConnect / handleDisconnect ───────────────────────────────────────

describe('ActivityService — connect and disconnect', () => {
    test('onClientConnect auto-subscribes to activity:broadcast', async () => {
        const { router, service } = makeService();
        await service.onClientConnect('c1');
        expect(router.subs.find((s) => s.channel === 'activity:broadcast')).toBeDefined();
        expect(service.clientChannels.get('c1')?.has('activity:broadcast')).toBe(true);
    });

    test('handleDisconnect unsubscribes all channels and removes tracking', async () => {
        const { router, service } = makeService();
        await service.handleAction('c1', 'subscribe', { channelId: 'activity:u1' });
        await service.handleAction('c1', 'subscribe', { channelId: 'activity:broadcast' });
        await service.handleDisconnect('c1');
        expect(service.clientChannels.has('c1')).toBe(false);
        const unsubs = router.subs.filter((s) => s.op === 'unsub');
        expect(unsubs.length).toBe(2);
    });
});

// ─── unknown action ───────────────────────────────────────────────────────────

describe('ActivityService — unknown action', () => {
    test('returns error for unrecognised action', async () => {
        const { router, service } = makeService();
        await service.handleAction('c1', 'explode', {});
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.message).toMatch(/unknown activity action.*explode/i);
    });
});
