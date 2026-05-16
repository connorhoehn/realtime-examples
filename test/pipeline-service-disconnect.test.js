// test/pipeline-service-disconnect.test.js
//
// Tests for PipelineService.handleDisconnect and getStats —
// behaviors not covered by pipeline-service.test.js (which focuses on
// handleTrigger / handleGetRun / handleGetHistory / resolveBreakpoint /
// emitEvent and the subscribe+unsubscribe wiring smoke test).

'use strict';

const PipelineService = require('../src/services/pipeline-service');

class MockRouter {
    constructor() {
        this.sent          = [];
        this.unsubscribed  = [];
        this.subscribed    = [];
    }
    sendToClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async sendToChannel() {}
    async subscribeToChannel(clientId, ch) { this.subscribed.push({ clientId, channel: ch }); }
    async unsubscribeFromChannel(clientId, ch) { this.unsubscribed.push({ clientId, channel: ch }); }
}

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeService() {
    const router = new MockRouter();
    const svc    = new PipelineService(router, new NoopLogger());
    return { svc, router };
}

function sentTo(router, clientId) {
    return router.sent.filter((s) => s.clientId === clientId).map((s) => s.message);
}

// ─── handleDisconnect ─────────────────────────────────────────────────────────

describe('PipelineService — handleDisconnect', () => {
    test('removes client from clientChannels on disconnect', async () => {
        const { svc } = makeService();
        svc.clientChannels.set('c-1', new Set(['pipeline:run:abc', 'pipeline:all']));

        await svc.handleDisconnect('c-1');

        expect(svc.clientChannels.has('c-1')).toBe(false);
    });

    test('calls unsubscribeFromChannel for every tracked channel', async () => {
        const { svc, router } = makeService();
        svc.clientChannels.set('c-1', new Set(['pipeline:run:r1', 'pipeline:approvals']));

        await svc.handleDisconnect('c-1');

        const channels = router.unsubscribed.map((u) => u.channel).sort();
        expect(channels).toEqual(['pipeline:approvals', 'pipeline:run:r1'].sort());
    });

    test('is a no-op when client was not subscribed', async () => {
        const { svc, router } = makeService();
        await svc.handleDisconnect('c-unknown');

        expect(router.unsubscribed).toHaveLength(0);
        expect(svc.clientChannels.has('c-unknown')).toBe(false);
    });

    test('retains other clients after one disconnects', async () => {
        const { svc } = makeService();
        svc.clientChannels.set('c-1', new Set(['pipeline:all']));
        svc.clientChannels.set('c-2', new Set(['pipeline:all']));

        await svc.handleDisconnect('c-1');

        expect(svc.clientChannels.has('c-1')).toBe(false);
        expect(svc.clientChannels.has('c-2')).toBe(true);
    });
});

// ─── getStats ─────────────────────────────────────────────────────────────────

describe('PipelineService — getStats', () => {
    test('returns zero stats when no clients subscribed', () => {
        const { svc } = makeService();
        const stats = svc.getStats();

        expect(stats.subscribedClients).toBe(0);
        expect(stats.totalSubscriptions).toBe(0);
    });

    test('subscribedClients reflects clientChannels map size', () => {
        const { svc } = makeService();
        svc.clientChannels.set('c-1', new Set(['pipeline:all']));
        svc.clientChannels.set('c-2', new Set(['pipeline:run:r1', 'pipeline:approvals']));

        expect(svc.getStats().subscribedClients).toBe(2);
    });

    test('totalSubscriptions sums subscriptions across all clients', () => {
        const { svc } = makeService();
        svc.clientChannels.set('c-1', new Set(['pipeline:all']));
        svc.clientChannels.set('c-2', new Set(['pipeline:run:r1', 'pipeline:approvals']));

        expect(svc.getStats().totalSubscriptions).toBe(3);
    });

    test('stats reflect actual state after disconnect', async () => {
        const { svc } = makeService();
        svc.clientChannels.set('c-1', new Set(['pipeline:all']));
        svc.clientChannels.set('c-2', new Set(['pipeline:all']));

        await svc.handleDisconnect('c-1');

        const stats = svc.getStats();
        expect(stats.subscribedClients).toBe(1);
        expect(stats.totalSubscriptions).toBe(1);
    });
});

// ─── handleAction — unknown action ────────────────────────────────────────────

describe('PipelineService — handleAction: unknown action', () => {
    test('sends error frame for unrecognized action', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('c-1', 'launch-rockets', {});

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });
});
