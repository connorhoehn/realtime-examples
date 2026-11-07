// test/activity-ec-bridge.test.js
//
// Gateway-side event-catalog durable-publish bridge for the lifted
// realtime-modules ActivityService. Pins the wave2-gw-5 behaviours the
// gateway wrapper inherits from the deleted in-tree activity-service.ts:
//
//   - On `publish`, the wrapper forwards the same enriched payload the
//     library broadcasts to `eventCatalog.publish('activity.recorded',
//     payload)`, fire-and-forget.
//   - Bounded retries (ACTIVITY_PUBLISH_MAX_ATTEMPTS) with exponential
//     backoff (ACTIVITY_PUBLISH_BACKOFF_BASE_MS * 2^(n-1)).
//   - Final failure logs an error + increments
//     `activity_publish_failures_total`.
//   - Catalog unwired → silent no-op (durable copy skipped, live
//     broadcast unaffected).
//   - Catalog publish never blocks the WS published ack — hangs / errors
//     are swallowed inside the fire-and-forget chain.

'use strict';

const {
    GatewayActivityService,
} = require('../src/realtime-fanout/activity/GatewayActivityService');

// realtime-modules >= 0.107 refuses client `publish` unless the host opts in
// (`allowClientPublish`). These tests are about the gateway's catalog bridge
// on the library's publish path, so they opt in; production never reaches
// the library's publish (guardActivityService publishes to the tenant feed).
const BRIDGE_TEST_CONFIG = { allowClientPublish: true };
const {
    InMemoryActivityHistoryStore,
} = require('@connorhoehn/realtime-modules/activity');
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
        this._clientData = {};
    }
    sendToClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    async sendToChannel(channel, msg) { this.channelSends.push({ channel, message: msg }); }
    getClientData(clientId) { return this._clientData[clientId] || null; }
}

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function findSent(router, predicate) {
    return router.sent.find((s) => predicate(s.message))?.message;
}

function makeService(opts = {}) {
    const router = opts.router || new MockRouter();
    const logger = opts.logger || new NoopLogger();
    const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
        messageRouter: router,
        logger,
        historyStore: new InMemoryActivityHistoryStore(),
    });
    return { svc, router, logger };
}

describe('GatewayActivityService — publish routes through event-catalog when wired', () => {
    test('forwards `activity.recorded` with the enriched payload', async () => {
        const { svc, router } = makeService();
        const catalogCalls = [];
        svc.setEventCatalog({
            publish: async (name, payload) => { catalogCalls.push({ name, payload }); },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };

        await svc.handleAction('c1', 'publish', {
            event: { eventType: 'doc.created', detail: { docId: 'd-1' } },
        });
        await new Promise((r) => setTimeout(r, 10));

        expect(catalogCalls).toHaveLength(1);
        expect(catalogCalls[0].name).toBe('activity.recorded');
        expect(catalogCalls[0].payload.eventType).toBe('doc.created');
        expect(catalogCalls[0].payload.userId).toBe('u-1');
        expect(catalogCalls[0].payload.detail).toEqual({ docId: 'd-1' });
    });

    test('durable copy carries the SAME enriched payload the broadcast carried', async () => {
        const { svc, router } = makeService();
        const catalogCalls = [];
        svc.setEventCatalog({
            publish: async (name, payload) => { catalogCalls.push({ name, payload }); },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1', displayName: 'Alice' } };

        await svc.handleAction('c1', 'publish', { event: { eventType: 'ping' } });
        await new Promise((r) => setTimeout(r, 10));

        const broadcast = router.channelSends[0].message.payload;
        const durable = catalogCalls[0].payload;
        // Critical parity contract: both paths must carry byte-identical
        // payloads (same timestamp, userId, displayName).
        expect(durable).toEqual(broadcast);
    });
});

describe('GatewayActivityService — catalog unwired', () => {
    test('publish is a silent no-op for the durable path', async () => {
        const { svc, router } = makeService();
        // catalog left unset
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };

        await svc.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        await new Promise((r) => setTimeout(r, 10));

        // Live broadcast still went through.
        expect(router.channelSends).toHaveLength(1);
        // No error frames.
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeUndefined();
    });

    test('setEventCatalog(null) reverts to no-op', async () => {
        const { svc, router } = makeService();
        const catalogCalls = [];
        svc.setEventCatalog({
            publish: async (name, payload) => { catalogCalls.push({ name, payload }); },
        });
        svc.setEventCatalog(null);
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };

        await svc.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        await new Promise((r) => setTimeout(r, 10));

        expect(catalogCalls).toHaveLength(0);
    });
});

describe('GatewayActivityService — retry semantics', () => {
    test('MQ-down: 3 attempts fired, final-failure error logged + counter ticks once', async () => {
        const { svc, router } = makeService();
        let errorCount = 0;
        const calls = [];
        svc.logger = { debug() {}, info() {}, warn() {}, error() { errorCount += 1; } };
        svc.setEventCatalog({
            publish: async (...args) => {
                calls.push(args);
                throw new Error('mq-unreachable');
            },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        const before = getActivityPublishFailuresCount();

        await svc.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        // Backoffs: 50ms + 100ms = 150ms; pad to 300ms.
        await new Promise((r) => setTimeout(r, 300));

        expect(calls.length).toBe(3);
        expect(errorCount).toBe(1);
        expect(getActivityPublishFailuresCount()).toBe(before + 1);
        // Live broadcast happened despite durable copy failing.
        expect(router.channelSends).toHaveLength(1);
    });

    test('transient failure that recovers on retry succeeds without final-failure log', async () => {
        const { svc, router } = makeService();
        let errorCount = 0;
        let attempts = 0;
        svc.logger = { debug() {}, info() {}, warn() {}, error() { errorCount += 1; } };
        svc.setEventCatalog({
            publish: async () => {
                attempts += 1;
                if (attempts === 1) throw new Error('transient');
                return undefined;
            },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };

        await svc.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        await new Promise((r) => setTimeout(r, 150));

        expect(attempts).toBe(2);
        expect(errorCount).toBe(0);
    });

    test('WS published-ack returns regardless of MQ outcome', async () => {
        const { svc, router } = makeService();
        // Catalog that hangs forever — must NOT block the ack.
        svc.setEventCatalog({
            publish: () => new Promise(() => { /* never resolves */ }),
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };

        await svc.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });

        const ack = findSent(router, (m) => m.type === 'activity' && m.action === 'published');
        expect(ack).toBeDefined();
        expect(ack.eventType).toBe('doc.created');
        expect(router.channelSends).toHaveLength(1);
    });
});

describe('GatewayActivityService — invalid input', () => {
    test('publish without event does not call catalog (library validation rejects first)', async () => {
        const { svc, router } = makeService();
        const calls = [];
        svc.setEventCatalog({
            publish: async (...args) => { calls.push(args); },
        });

        await svc.handleAction('c1', 'publish', {});
        await new Promise((r) => setTimeout(r, 10));

        expect(calls).toHaveLength(0);
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
    });
});

// ---------------------------------------------------------------------------
// Phase-4 backfill (Wave 8): EC bridge failure-mode coverage.
// ---------------------------------------------------------------------------

describe('GatewayActivityService — EC bridge publish rejection (sync throw)', () => {
    // Mirrors a remote-registry transport failure. The EC publish call
    // throws synchronously (or rejects without delay). Verify:
    //   - Activity event still appended to the wrapped history store.
    //   - Rejection swallowed; no error frames emitted to caller.
    //   - `activity_publish_failures_total` increments once (final
    //     failure after bounded retries).
    //   - Caller-visible outcome is success (published ack delivered).
    test('history-store append still runs; ack delivered; failures counter increments', async () => {
        const router = new MockRouter();
        const logger = new NoopLogger();
        const historyStore = new InMemoryActivityHistoryStore();
        const appendSpy = jest.spyOn(historyStore, 'append');
        const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
            messageRouter: router,
            logger,
            historyStore,
        });
        svc.setEventCatalog({
            publish: async () => { throw new Error('network-reset'); },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        const before = getActivityPublishFailuresCount();

        await svc.handleAction('c1', 'publish', {
            event: { eventType: 'doc.created', detail: { docId: 'd-1' } },
        });
        // Bounded backoffs: 50 + 100 = 150ms; pad to 300ms.
        await new Promise((r) => setTimeout(r, 300));

        // (1) history-store persistence happened.
        expect(appendSpy).toHaveBeenCalledTimes(1);
        const [persistedChannel, persistedEvent] = appendSpy.mock.calls[0];
        expect(persistedChannel).toBe('activity:broadcast');
        expect(persistedEvent.eventType).toBe('doc.created');
        expect(persistedEvent.userId).toBe('u-1');

        // (2) caller-visible outcome: published ack delivered, no error frame.
        const ack = findSent(router, (m) => m.type === 'activity' && m.action === 'published');
        expect(ack).toBeDefined();
        expect(findSent(router, (m) => m.type === 'error')).toBeUndefined();

        // (3) failures counter incremented exactly once.
        expect(getActivityPublishFailuresCount()).toBe(before + 1);
    });

    test('warn logged on transient retry with err message field', async () => {
        const router = new MockRouter();
        const warns = [];
        const logger = {
            debug() {}, info() {},
            warn(msg, meta) { warns.push({ msg, meta }); },
            error() {},
        };
        const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
            messageRouter: router,
            logger,
            historyStore: new InMemoryActivityHistoryStore(),
        });
        let attempts = 0;
        svc.setEventCatalog({
            publish: async () => {
                attempts += 1;
                if (attempts < 3) throw new Error('econnreset');
                return undefined;
            },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };

        await svc.handleAction('c1', 'publish', { event: { eventType: 'doc.x' } });
        await new Promise((r) => setTimeout(r, 300));

        expect(attempts).toBe(3);
        // Two retries => two warn entries; each carries the error message.
        expect(warns.length).toBe(2);
        expect(warns[0].msg).toMatch(/event-catalog publish failed/);
        expect(warns[0].meta.error).toBe('econnreset');
    });
});

describe('GatewayActivityService — partial-failure semantics', () => {
    // The wrapper layers EC publish on top of the library's persistence.
    // Document the two partial-failure shapes:
    //   - EC succeeds + history-store append fails: library swallows the
    //     persistence error, broadcast still happens, ack delivered.
    //     Outcome is success from the caller's view.
    //   - EC fails + history-store append succeeds: caller sees success,
    //     EC failure counter ticks. (Covered above.)
    test('EC publish succeeds but history-store append fails: ack still sent', async () => {
        const router = new MockRouter();
        const errors = [];
        const logger = {
            debug() {}, info() {}, warn() {},
            error(msg, meta) { errors.push({ msg, meta }); },
        };
        // History store that always rejects on append.
        const brokenStore = {
            async append() { throw new Error('redis-down'); },
            async list() { return []; },
        };
        const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
            messageRouter: router,
            logger,
            historyStore: brokenStore,
        });
        const catalogCalls = [];
        svc.setEventCatalog({
            publish: async (name, payload) => { catalogCalls.push({ name, payload }); },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };
        const before = getActivityPublishFailuresCount();

        await svc.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        await new Promise((r) => setTimeout(r, 50));

        // EC durable copy went through.
        expect(catalogCalls).toHaveLength(1);
        expect(catalogCalls[0].name).toBe('activity.recorded');
        // Broadcast went through.
        expect(router.channelSends).toHaveLength(1);
        // Published ack delivered.
        const ack = findSent(router, (m) => m.type === 'activity' && m.action === 'published');
        expect(ack).toBeDefined();
        // Library logged the persistence failure via logger.error.
        expect(errors.some((e) => /persist activity event/i.test(e.msg))).toBe(true);
        // EC failures counter NOT incremented (only history-store failed).
        expect(getActivityPublishFailuresCount()).toBe(before);
    });
});

// ---------------------------------------------------------------------------
// DLQ integration tests (EC v0.3.36)
// ---------------------------------------------------------------------------

describe('GatewayActivityService — DLQ via onValidationError', () => {
    test('getDlqManager() is available on every instance', () => {
        const { svc } = makeService();
        expect(typeof svc.getDlqManager).toBe('function');
        const mgr = svc.getDlqManager();
        expect(mgr).toBeDefined();
        expect(typeof mgr.list).toBe('function');
        expect(typeof mgr.append).toBe('function');
    });

    test('valid publish: no DLQ record appended', async () => {
        const { svc, router } = makeService();
        // Registry whose validate() always returns valid — onValidationError never fires.
        const catalogCalls = [];
        const fakeRegistry = {
            validate: (_name, _payload) => ({ valid: true }),
        };
        svc.setEventCatalog({
            publish: async (name, payload) => { catalogCalls.push({ name, payload }); },
            getRegistry: () => fakeRegistry,
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };

        await svc.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        await new Promise((r) => setTimeout(r, 20));

        const records = await svc.getDlqManager().list();
        expect(records).toHaveLength(0);
        expect(catalogCalls).toHaveLength(1);
    });

    test('DLQ list returns records with correct shape when validator fires onValidationError', async () => {
        const { svc, router } = makeService();
        // Registry whose validate() always returns invalid — exercises
        // the onValidationError → dlqManager.append path without a real EC schema.
        const fakeRegistry = {
            validate: (_name, _payload) => ({
                valid: false,
                errors: [{ message: 'field "eventType" must be a string' }],
            }),
        };
        svc.setEventCatalog({
            // publish still called in 'warn' mode even after validation failure
            publish: async () => { /* allow through */ },
            getRegistry: () => fakeRegistry,
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };

        await svc.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        await new Promise((r) => setTimeout(r, 20));

        const records = await svc.getDlqManager().list();
        // DLQ must have captured the validation failure.
        expect(records).toHaveLength(1);
        const rec = records[0];
        expect(rec).toHaveProperty('eventName', 'activity.recorded');
        expect(rec).toHaveProperty('payload');
        expect(rec).toHaveProperty('reason', 'VALIDATION_FAILED');
        // Either way the service itself did not throw and the broadcast went out.
        expect(router.channelSends).toHaveLength(1);
    });

    test('DLQ holds multiple entries and list() returns them all', async () => {
        // Directly call getDlqManager().append() to verify multi-entry storage.
        const { svc } = makeService();
        const mgr = svc.getDlqManager();
        await mgr.append('evt.a', { x: 1 }, 'VALIDATION_FAILED', 'err-a');
        await mgr.append('evt.b', { x: 2 }, 'VALIDATION_FAILED', 'err-b');

        const records = await mgr.list();
        expect(records).toHaveLength(2);
        expect(records.map((r) => r.eventName)).toEqual(
            expect.arrayContaining(['evt.a', 'evt.b']),
        );
        expect(records.map((r) => r.reason)).toEqual(
            expect.arrayContaining(['VALIDATION_FAILED', 'VALIDATION_FAILED']),
        );
        expect(records[0]).toHaveProperty('payload');
        expect(records[0]).toHaveProperty('enqueuedAt');
    });

    test('catalog without getRegistry(): DLQ stays empty (raw publish fallback)', async () => {
        const { svc, router } = makeService();
        const catalogCalls = [];
        // No getRegistry — falls back to rawPublishFn, onValidationError never fires.
        svc.setEventCatalog({
            publish: async (name, payload) => { catalogCalls.push({ name, payload }); },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1' } };

        await svc.handleAction('c1', 'publish', { event: { eventType: 'doc.created' } });
        await new Promise((r) => setTimeout(r, 20));

        expect(catalogCalls).toHaveLength(1);
        const records = await svc.getDlqManager().list();
        expect(records).toHaveLength(0);
    });
});

describe('GatewayActivityService — EC bridge wrapping correctness', () => {
    test('every publish exercises BOTH library persistence and EC publish with identical payload', async () => {
        const router = new MockRouter();
        const logger = new NoopLogger();
        const historyStore = new InMemoryActivityHistoryStore();
        const appendSpy = jest.spyOn(historyStore, 'append');
        const svc = new GatewayActivityService({
        config: BRIDGE_TEST_CONFIG,
            messageRouter: router,
            logger,
            historyStore,
        });
        const catalogCalls = [];
        svc.setEventCatalog({
            publish: async (name, payload) => { catalogCalls.push({ name, payload }); },
        });
        router._clientData['c1'] = { userContext: { userId: 'u-1', displayName: 'Alice' } };

        await svc.handleAction('c1', 'publish', {
            event: { eventType: 'doc.created', detail: { docId: 'd-1' } },
        });
        await svc.handleAction('c1', 'publish', {
            event: { eventType: 'doc.updated', detail: { docId: 'd-1' } },
        });
        await new Promise((r) => setTimeout(r, 20));

        // Library persistence path: two appends.
        expect(appendSpy).toHaveBeenCalledTimes(2);
        // EC durable path: two publishes.
        expect(catalogCalls).toHaveLength(2);
        // Per-call payload parity: history-store append payload === EC payload.
        for (let i = 0; i < 2; i++) {
            const persistedEvent = appendSpy.mock.calls[i][1];
            const durableEvent = catalogCalls[i].payload;
            expect(persistedEvent).toEqual(durableEvent);
        }
    });
});
