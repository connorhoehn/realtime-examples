// test/pipeline-service-subscribe.test.js
//
// Tests for PipelineService._isValidChannel, handleSubscribe, and
// handleUnsubscribe — behaviors only smoke-tested in pipeline-service.test.js
// via the single "subscribe + unsubscribe are still wired" test.

'use strict';

const PipelineService = require('../src/services/pipeline-service');

class MockRouter {
    constructor() {
        this.sent          = [];
        this.subscribed    = [];
        this.unsubscribed  = [];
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

// ─── _isValidChannel ──────────────────────────────────────────────────────────

describe('PipelineService — _isValidChannel', () => {
    let svc;
    beforeEach(() => { ({ svc } = makeService()); });

    test('accepts "pipeline:all"', () => {
        expect(svc._isValidChannel('pipeline:all')).toBe(true);
    });

    test('accepts "pipeline:approvals"', () => {
        expect(svc._isValidChannel('pipeline:approvals')).toBe(true);
    });

    test('accepts "pipeline:run:{runId}" with a non-empty runId', () => {
        expect(svc._isValidChannel('pipeline:run:abc-123')).toBe(true);
    });

    test('rejects "pipeline:run:" with no runId suffix', () => {
        expect(svc._isValidChannel('pipeline:run:')).toBe(false);
    });

    test('rejects null', () => {
        expect(svc._isValidChannel(null)).toBe(false);
    });

    test('rejects empty string', () => {
        expect(svc._isValidChannel('')).toBe(false);
    });

    test('rejects non-pipeline channel name', () => {
        expect(svc._isValidChannel('chat:general')).toBe(false);
    });

    test('rejects plain "pipeline:" prefix without valid suffix', () => {
        expect(svc._isValidChannel('pipeline:random')).toBe(false);
    });
});

// ─── handleSubscribe: validation ─────────────────────────────────────────────

describe('PipelineService — handleSubscribe: validation', () => {
    test('invalid channel format sends error frame', async () => {
        const { svc, router } = makeService();
        await svc.handleSubscribe('c-1', { channel: 'chat:general' });

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });

    test('missing channel sends error frame', async () => {
        const { svc, router } = makeService();
        await svc.handleSubscribe('c-1', {});

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });
});

// ─── handleSubscribe: happy path ─────────────────────────────────────────────

describe('PipelineService — handleSubscribe: happy path', () => {
    test('sends type:pipeline action:subscribed ack with channel and timestamp', async () => {
        const { svc, router } = makeService();
        await svc.handleSubscribe('c-1', { channel: 'pipeline:all' });

        const ack = sentTo(router, 'c-1').find((m) => m.action === 'subscribed');
        expect(ack).toBeTruthy();
        expect(ack.type).toBe('pipeline');
        expect(ack.channel).toBe('pipeline:all');
        expect(typeof ack.timestamp).toBe('string');
    });

    test('tracks channel in clientChannels', async () => {
        const { svc } = makeService();
        await svc.handleSubscribe('c-1', { channel: 'pipeline:run:r1' });

        expect(svc.clientChannels.get('c-1').has('pipeline:run:r1')).toBe(true);
    });

    test('accumulates multiple channels for the same client', async () => {
        const { svc } = makeService();
        await svc.handleSubscribe('c-1', { channel: 'pipeline:all' });
        await svc.handleSubscribe('c-1', { channel: 'pipeline:approvals' });

        expect(svc.clientChannels.get('c-1').size).toBe(2);
    });

    test('calls subscribeToChannel on router', async () => {
        const { svc, router } = makeService();
        await svc.handleSubscribe('c-1', { channel: 'pipeline:all' });

        expect(router.subscribed).toContainEqual({ clientId: 'c-1', channel: 'pipeline:all' });
    });
});

// ─── handleUnsubscribe: validation ───────────────────────────────────────────

describe('PipelineService — handleUnsubscribe: validation', () => {
    test('missing channel sends error frame', async () => {
        const { svc, router } = makeService();
        await svc.handleUnsubscribe('c-1', {});

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });
});

// ─── handleUnsubscribe: happy path ───────────────────────────────────────────

describe('PipelineService — handleUnsubscribe: happy path', () => {
    test('sends type:pipeline action:unsubscribed ack', async () => {
        const { svc, router } = makeService();
        await svc.handleUnsubscribe('c-1', { channel: 'pipeline:all' });

        const ack = sentTo(router, 'c-1').find((m) => m.action === 'unsubscribed');
        expect(ack).toBeTruthy();
        expect(ack.type).toBe('pipeline');
        expect(ack.channel).toBe('pipeline:all');
    });

    test('removes channel from clientChannels tracking', async () => {
        const { svc } = makeService();
        await svc.handleSubscribe('c-1', { channel: 'pipeline:all' });
        await svc.handleUnsubscribe('c-1', { channel: 'pipeline:all' });

        expect(svc.clientChannels.has('c-1')).toBe(false);
    });

    test('retains other channels when one is unsubscribed', async () => {
        const { svc } = makeService();
        await svc.handleSubscribe('c-1', { channel: 'pipeline:all' });
        await svc.handleSubscribe('c-1', { channel: 'pipeline:approvals' });
        await svc.handleUnsubscribe('c-1', { channel: 'pipeline:all' });

        expect(svc.clientChannels.get('c-1').has('pipeline:all')).toBe(false);
        expect(svc.clientChannels.get('c-1').has('pipeline:approvals')).toBe(true);
    });

    test('calls unsubscribeFromChannel on router', async () => {
        const { svc, router } = makeService();
        await svc.handleUnsubscribe('c-1', { channel: 'pipeline:run:r1' });

        expect(router.unsubscribed).toContainEqual({ clientId: 'c-1', channel: 'pipeline:run:r1' });
    });
});
