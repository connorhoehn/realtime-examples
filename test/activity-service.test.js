// test/activity-service.test.js
//
// Core action-handler tests for ActivityService.
// Covers subscribe/unsubscribe channel validation, publish event validation,
// getHistory (with and without Redis), onClientConnect auto-subscribe,
// handleDisconnect cleanup, and unknown actions.

const ActivityService = require('../src/realtime-fanout/activity-service');
const metrics = require('../src/observability/metrics');

function getActivityPublishFailuresCount() {
    const snapshot = metrics.getRegistry().getSnapshot();
    const sample = snapshot.metrics.find(
        (m) => m.name === 'activity_publish_failures_total' && m.type === 'counter',
    );
    return sample ? sample.value : 0;
}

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

    test('publish routes through event-catalog when wired', async () => {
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

    // ── wave2-gw-5: MQ is the sole durable transport ───────────────────────
    // The inline-DDB fallback was removed once message-queue gained durable
    // persistence (MQ Phase 1). These tests verify the new behaviour:
    //   (a) MQ-up → publish succeeds, no DDB write attempted
    //   (b) MQ-down → bounded retries, then counter increment + log
    //   (c) WS client request completes regardless of MQ outcome

    test('wave2-gw-5: MQ-up — single catalog publish, no DDB write attempted', async () => {
        const dynamoSends = [];
        // Pass a dynamo client just to prove it is unused; if the legacy path
        // were still alive `.send` would be invoked.
        const dynamo = { send: async (cmd) => { dynamoSends.push(cmd); return {}; } };
        const { service, router } = makeService({ dynamo });
        const catalogCalls = [];
        service.setEventCatalog({
            publish: async (name, payload) => { catalogCalls.push({ name, payload }); },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        await service.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        await new Promise((r) => setTimeout(r, 10));
        // Single catalog publish — no retry needed.
        expect(catalogCalls).toHaveLength(1);
        // No DDB write — inline fallback is gone.
        expect(dynamoSends).toHaveLength(0);
    });

    test('wave2-gw-5: catalog unwired — no DDB write attempted, no error', async () => {
        const dynamoSends = [];
        const dynamo = { send: async (cmd) => { dynamoSends.push(cmd); return {}; } };
        const { service, router } = makeService({ dynamo });
        // catalog left unset (dev/test path) — used to fall back to inline DDB,
        // now it is a quiet no-op for the durable copy.
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        await service.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        await new Promise((r) => setTimeout(r, 10));
        expect(dynamoSends).toHaveLength(0);
        // Live broadcast still happened — the durable copy is a separate
        // concern from real-time fan-out.
        expect(router.channelSends).toHaveLength(1);
    });

    test('wave2-gw-5: MQ-down — retries fired, then counter increments + error logged', async () => {
        const { service, router } = makeService();
        const calls = [];
        let errorCount = 0;
        service.logger = {
            debug: () => {}, info: () => {},
            warn: () => {},
            error: () => { errorCount += 1; },
        };
        service.setEventCatalog({
            publish: async (...args) => {
                calls.push(args);
                throw new Error('mq-unreachable');
            },
        });
        // Bound the wait — backoffs are 50ms + 100ms = 150ms; pad to 300ms.
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        const beforeCounter = getActivityPublishFailuresCount();
        await service.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        await new Promise((r) => setTimeout(r, 300));
        // 3 attempts fired (ACTIVITY_PUBLISH_MAX_ATTEMPTS).
        expect(calls.length).toBe(3);
        // Final-failure error logged exactly once.
        expect(errorCount).toBe(1);
        // Prometheus counter ticked exactly once.
        expect(getActivityPublishFailuresCount()).toBe(beforeCounter + 1);
        // Live broadcast happened despite durable copy failing.
        expect(router.channelSends).toHaveLength(1);
    });

    test('wave2-gw-5: WS published-ack returns regardless of MQ outcome', async () => {
        const { service, router } = makeService();
        // Catalog that hangs forever on publish — should NOT block the ack.
        service.setEventCatalog({
            publish: () => new Promise(() => { /* never resolves */ }),
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        // handleAction must resolve immediately even though the catalog
        // publish never settles.
        await service.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        const ack = findSent(router, (m) => m.type === 'activity' && m.action === 'published');
        expect(ack).toBeDefined();
        expect(ack.eventType).toBe('doc.created');
        // Broadcast also went through.
        expect(router.channelSends).toHaveLength(1);
    });

    test('wave2-gw-5: transient MQ failure that recovers on retry succeeds without error log', async () => {
        const { service, router } = makeService();
        let errorCount = 0;
        let attempts = 0;
        service.logger = {
            debug: () => {}, info: () => {}, warn: () => {},
            error: () => { errorCount += 1; },
        };
        service.setEventCatalog({
            publish: async () => {
                attempts += 1;
                if (attempts === 1) throw new Error('transient');
                return undefined;
            },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        await service.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        // Wait long enough for one 50ms backoff + retry.
        await new Promise((r) => setTimeout(r, 150));
        expect(attempts).toBe(2);
        // No final-failure error — retry succeeded.
        expect(errorCount).toBe(0);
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
