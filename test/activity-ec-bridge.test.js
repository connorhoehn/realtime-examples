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
