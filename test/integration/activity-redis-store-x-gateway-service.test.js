// test/integration/activity-redis-store-x-gateway-service.test.js
//
// Wave-2 integration seam: real RedisActivityHistoryStore adapter wired
// into GatewayActivityService (which wraps the realtime-modules
// ActivityService). The pre-existing tests cover each half in
// isolation:
//
//   - test/activity-redis-history-store.test.js — adapter only
//   - test/activity-ec-bridge.test.js           — wrapper +
//     InMemoryActivityHistoryStore
//
// Neither exercises the two together, so the EC-bridge × Redis-adapter
// seam (the production path) is unverified. This file closes that gap by
// driving `svc.handleAction('publish' | 'getHistory', ...)` through the
// real Redis adapter (stubbed transport) and observing both:
//
//   (a) the LPUSH → LTRIM → EXPIRE ordering + key shape + TTL on append
//   (b) the LRANGE shape + parsed payloads on getHistory
//   (c) the EC durable-publish fan-out + bounded-retry semantics
//
// Stub transport only — no real Redis. Tracks call order so we can
// assert the adapter's strict LPUSH → LTRIM → EXPIRE sequencing.

'use strict';

const {
    GatewayActivityService,
} = require('../../src/realtime-fanout/activity/GatewayActivityService');

// realtime-modules >= 0.107 refuses client `publish` unless the host opts in
// (`allowClientPublish`). These tests are about the gateway's catalog bridge
// on the library's publish path, so they opt in; production never reaches
// the library's publish (guardActivityService publishes to the tenant feed).
const BRIDGE_TEST_CONFIG = { allowClientPublish: true };
const {
    RedisActivityHistoryStore,
} = require('../../src/realtime-fanout/activity/adapters/RedisActivityHistoryStore');
const {
    ACTIVITY_MAX_HISTORY_ITEMS,
    ACTIVITY_HISTORY_TTL_SEC,
    ACTIVITY_PUBLISH_MAX_ATTEMPTS,
    ACTIVITY_PUBLISH_BACKOFF_BASE_MS,
} = require('../../src/config/constants');

// ---------------------------------------------------------------------------
// Test doubles
// ---------------------------------------------------------------------------

class MockRedis {
    constructor() {
        this.store = {};
        this.calls = [];
    }
    async lPush(key, value) {
        this.calls.push({ op: 'lPush', key, value });
        if (!this.store[key]) this.store[key] = [];
        this.store[key].unshift(value);
    }
    async lTrim(key, start, stop) {
        this.calls.push({ op: 'lTrim', key, start, stop });
        if (this.store[key]) {
            this.store[key] = this.store[key].slice(start, stop + 1);
        }
    }
    async expire(key, seconds) {
        this.calls.push({ op: 'expire', key, seconds });
    }
    async lRange(key, start, stop) {
        this.calls.push({ op: 'lRange', key, start, stop });
        const list = this.store[key] || [];
        if (stop === -1) return list.slice(start);
        return list.slice(start, stop + 1);
    }
}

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
    // realtime-modules >= 0.107 answers getHistory only when the router's
    // checkChannel('subscribe') admits the channel. These tests are about the
    // Redis store round-trip, so this router admits everything.
    async checkChannel() { return true; }
}

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class SpyLogger {
    constructor() {
        this.errors = [];
        this.warns = [];
        this.infos = [];
    }
    debug() {}
    info(msg, meta) { this.infos.push({ msg, meta }); }
    warn(msg, meta) { this.warns.push({ msg, meta }); }
    error(msg, meta) { this.errors.push({ msg, meta }); }
}

const BROADCAST_CHANNEL = 'activity:broadcast';
const HISTORY_KEY = `activity:history:${BROADCAST_CHANNEL}`;

function findSent(router, predicate) {
    return router.sent.find((s) => predicate(s.message))?.message;
}

function buildService({ redis, logger, catalog } = {}) {
    const router = new MockRouter();
    const lgr = logger || new NoopLogger();
    const store = new RedisActivityHistoryStore({
        redisClient: redis === undefined ? new MockRedis() : redis,
        logger: lgr,
    });
    const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
        messageRouter: router,
        logger: lgr,
        historyStore: store,
    });
    if (catalog) svc.setEventCatalog(catalog);
    return { svc, router, store, logger: lgr };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('integration: RedisActivityHistoryStore × GatewayActivityService', () => {

    test('append roundtrip — LPUSH → LTRIM → EXPIRE fires AND EC fan-out fires with enriched payload', async () => {
        const redis = new MockRedis();
        const catalogCalls = [];
        const catalog = {
            publish: async (name, payload) => { catalogCalls.push({ name, payload }); },
        };
        const router = new MockRouter();
        router._clientData['c1'] = {
            userContext: { userId: 'u-1', displayName: 'Alice' },
        };
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger: new NoopLogger() });
        const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
            messageRouter: router,
            logger: new NoopLogger(),
            historyStore: store,
        });
        svc.setEventCatalog(catalog);

        await svc.handleAction('c1', 'publish', {
            event: { eventType: 'doc.created', detail: { docId: 'd-1' } },
        });
        // Allow the fire-and-forget EC publish to flush.
        await new Promise((r) => setTimeout(r, 20));

        // (a) Redis: exactly the LPUSH → LTRIM → EXPIRE triplet, in order.
        const ops = redis.calls.map((c) => c.op);
        expect(ops).toEqual(['lPush', 'lTrim', 'expire']);
        expect(redis.calls[0].key).toBe(HISTORY_KEY);

        // The LPUSH value must be the byte-identical JSON of the
        // enriched payload (eventType + detail + timestamp + userId +
        // displayName) so the durable + broadcast copies carry the same
        // bytes operators see on the wire.
        const written = JSON.parse(redis.calls[0].value);
        expect(written.eventType).toBe('doc.created');
        expect(written.detail).toEqual({ docId: 'd-1' });
        expect(written.userId).toBe('u-1');
        expect(written.displayName).toBe('Alice');
        expect(typeof written.timestamp).toBe('string');

        // (b) EC durable-publish fan-out: same enriched payload, same name.
        expect(catalogCalls).toHaveLength(1);
        expect(catalogCalls[0].name).toBe('activity.recorded');
        expect(catalogCalls[0].payload).toEqual(written);
    });

    test('key namespace + TTL — adapter uses `activity:history:` prefix and ACTIVITY_HISTORY_TTL_SEC', async () => {
        const redis = new MockRedis();
        const router = new MockRouter();
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger: new NoopLogger() });
        const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
            messageRouter: router,
            logger: new NoopLogger(),
            historyStore: store,
        });

        await svc.handleAction('c1', 'publish', {
            event: { eventType: 'ping' },
        });
        await new Promise((r) => setTimeout(r, 10));

        const lPush = redis.calls.find((c) => c.op === 'lPush');
        const expire = redis.calls.find((c) => c.op === 'expire');
        expect(lPush.key).toBe(`activity:history:${BROADCAST_CHANNEL}`);
        expect(expire.key).toBe(`activity:history:${BROADCAST_CHANNEL}`);
        expect(expire.seconds).toBe(ACTIVITY_HISTORY_TTL_SEC);
    });

    test('LTRIM cap — append asserts LTRIM args 0..ACTIVITY_MAX_HISTORY_ITEMS-1 (200 → 0,199)', async () => {
        const redis = new MockRedis();
        const router = new MockRouter();
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger: new NoopLogger() });
        const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
            messageRouter: router,
            logger: new NoopLogger(),
            historyStore: store,
        });

        // Fire well above the cap so we exercise every LTRIM call.
        const N = ACTIVITY_MAX_HISTORY_ITEMS + 25;
        for (let i = 0; i < N; i += 1) {
            await svc.handleAction('c1', 'publish', {
                event: { eventType: 'tick', detail: { i } },
            });
        }

        const trims = redis.calls.filter((c) => c.op === 'lTrim');
        expect(trims).toHaveLength(N);
        for (const t of trims) {
            expect(t.start).toBe(0);
            expect(t.stop).toBe(ACTIVITY_MAX_HISTORY_ITEMS - 1); // 199
        }
        // And the in-memory list never exceeded the cap (stub honours LTRIM).
        expect(redis.store[HISTORY_KEY].length).toBeLessThanOrEqual(ACTIVITY_MAX_HISTORY_ITEMS);
    });

    test('getHistory roundtrip — LRANGE 0..limit-1, newest-first, returned via WS history frame', async () => {
        const redis = new MockRedis();
        // Pre-seed the Redis stub with three events. LPUSH ordering ⇒
        // index 0 is newest.
        const events = [
            { eventType: 'e-newest', detail: {}, timestamp: 't3', userId: 'u', displayName: 'd' },
            { eventType: 'e-middle', detail: {}, timestamp: 't2', userId: 'u', displayName: 'd' },
            { eventType: 'e-oldest', detail: {}, timestamp: 't1', userId: 'u', displayName: 'd' },
        ];
        // Push in reverse so newest ends up at LRANGE index 0.
        for (let i = events.length - 1; i >= 0; i -= 1) {
            await redis.lPush(HISTORY_KEY, JSON.stringify(events[i]));
        }
        // Reset call log so the test only sees what the service triggers.
        redis.calls = [];

        const router = new MockRouter();
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger: new NoopLogger() });
        const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
            messageRouter: router,
            logger: new NoopLogger(),
            historyStore: store,
        });

        await svc.handleAction('c1', 'getHistory', { limit: 50 });

        // LRANGE was called with the expected key + 0..limit-1 bounds.
        const lr = redis.calls.find((c) => c.op === 'lRange');
        expect(lr).toBeDefined();
        expect(lr.key).toBe(HISTORY_KEY);
        expect(lr.start).toBe(0);
        expect(lr.stop).toBe(49);

        // The history frame contains the parsed events in newest-first order.
        const frame = findSent(router, (m) => m.type === 'activity' && m.action === 'history');
        expect(frame).toBeDefined();
        expect(frame.events).toHaveLength(3);
        expect(frame.events[0].eventType).toBe('e-newest');
        expect(frame.events[2].eventType).toBe('e-oldest');
    });

    test('EC publish failure does NOT block the Redis append — retries fire then final failure logs', async () => {
        const redis = new MockRedis();
        const router = new MockRouter();
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };

        const ecLogger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger: new NoopLogger() });
        const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
            messageRouter: router,
            logger: ecLogger,
            historyStore: store,
        });

        const ecCalls = [];
        svc.setEventCatalog({
            publish: async (...args) => {
                ecCalls.push(args);
                throw new Error('ec-down');
            },
        });

        await svc.handleAction('c1', 'publish', {
            event: { eventType: 'doc.created', detail: { id: 'd-1' } },
        });

        // Wait long enough for ACTIVITY_PUBLISH_MAX_ATTEMPTS attempts to
        // play out. Backoff schedule = 50 * (2^0 + 2^1) = 150ms; pad.
        const maxBackoff = ACTIVITY_PUBLISH_BACKOFF_BASE_MS *
            (Math.pow(2, ACTIVITY_PUBLISH_MAX_ATTEMPTS - 1) - 1);
        await new Promise((r) => setTimeout(r, maxBackoff + 200));

        // (1) Redis append happened even though EC was hard-down.
        expect(redis.calls.map((c) => c.op)).toEqual(['lPush', 'lTrim', 'expire']);
        expect(redis.store[HISTORY_KEY]).toHaveLength(1);
        const stored = JSON.parse(redis.store[HISTORY_KEY][0]);
        expect(stored.eventType).toBe('doc.created');

        // (2) EC publish was tried ACTIVITY_PUBLISH_MAX_ATTEMPTS times.
        expect(ecCalls.length).toBe(ACTIVITY_PUBLISH_MAX_ATTEMPTS);

        // (3) Final failure was logged via the wrapper's logger.error
        // (the post-retry "publish failed after retries" line).
        const finalFailure = ecLogger.errors.find((e) =>
            typeof e.msg === 'string' && /publish failed after retries/.test(e.msg)
        );
        expect(finalFailure).toBeDefined();
        expect(finalFailure.meta.attempts).toBe(ACTIVITY_PUBLISH_MAX_ATTEMPTS);

        // (4) WS broadcast went out regardless — the EC failure path
        // never blocks the live fan-out.
        expect(router.channelSends).toHaveLength(1);
        expect(router.channelSends[0].channel).toBe(BROADCAST_CHANNEL);
    });

    test('null redisClient — append is a silent no-op (no throws, no Redis calls, EC still fires)', async () => {
        const router = new MockRouter();
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: null, logger });
        const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
            messageRouter: router,
            logger,
            historyStore: store,
        });

        const ecCalls = [];
        svc.setEventCatalog({
            publish: async (name, payload) => { ecCalls.push({ name, payload }); },
        });

        await svc.handleAction('c1', 'publish', {
            event: { eventType: 'doc.created' },
        });
        await new Promise((r) => setTimeout(r, 20));

        // No Redis errors logged.
        expect(logger.errors.filter((e) =>
            /persist activity event/.test(String(e.msg))
        )).toHaveLength(0);

        // EC durable-publish still fired (independent of Redis health).
        expect(ecCalls).toHaveLength(1);
        expect(ecCalls[0].name).toBe('activity.recorded');

        // Live broadcast still went out.
        expect(router.channelSends).toHaveLength(1);

        // Subsequent list() on the same null-client store yields [].
        const out = await store.list(BROADCAST_CHANNEL, 50);
        expect(out).toEqual([]);
    });

    test('malformed JSON in stored Redis item is filtered out gracefully by list()', async () => {
        const redis = new MockRedis();
        await redis.lPush(HISTORY_KEY, JSON.stringify({
            eventType: 'good', detail: {}, timestamp: 't', userId: 'u', displayName: 'd',
        }));
        await redis.lPush(HISTORY_KEY, 'NOT-VALID-JSON{{{');
        await redis.lPush(HISTORY_KEY, JSON.stringify({
            eventType: 'also-good', detail: {}, timestamp: 't2', userId: 'u', displayName: 'd',
        }));

        const router = new MockRouter();
        const logger = new SpyLogger();
        const store = new RedisActivityHistoryStore({ redisClient: redis, logger });
        const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
            messageRouter: router,
            logger,
            historyStore: store,
        });

        await svc.handleAction('c1', 'getHistory', { limit: 50 });

        const frame = findSent(router, (m) => m.type === 'activity' && m.action === 'history');
        expect(frame).toBeDefined();
        // The malformed entry is silently dropped (per adapter's
        // .filter(Boolean) predecessor parity comment).
        expect(frame.events).toHaveLength(2);
        const types = frame.events.map((e) => e.eventType);
        expect(types).toContain('good');
        expect(types).toContain('also-good');

        // No noisy logger.error for parse failures (parity with the
        // in-tree predecessor's silent-drop behaviour).
        const parseErr = logger.errors.find((e) =>
            /retrieving activity history/.test(String(e.msg))
        );
        expect(parseErr).toBeUndefined();
    });
});
