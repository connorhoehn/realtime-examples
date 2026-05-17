// test/ingest-service.test.js
//
// Tests for IngestService: channel validation, subscribe/unsubscribe,
// emitEvent broadcasting, disconnect cleanup, and getStats.

const IngestService = require('../src/services/ingest-service');

// ─── helpers ──────────────────────────────────────────────────────────────

class MockRouter {
    constructor() {
        this.sent = [];
        this.channelSends = [];
        this.subs = [];
    }
    async subscribeToChannel(clientId, channel) { this.subs.push({ clientId, channel, op: 'sub' }); }
    async unsubscribeFromChannel(clientId, channel) { this.subs.push({ clientId, channel, op: 'unsub' }); }
    async sendToChannel(channel, message) { this.channelSends.push({ channel, message }); }
    sendToClient(clientId, message) { this.sent.push({ clientId, message }); }
}

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeService(routerOverride) {
    const router = routerOverride ?? new MockRouter();
    const logger = new NoopLogger();
    const service = new IngestService(router, logger);
    return { service, router, logger };
}

// ─── _isValidChannel ──────────────────────────────────────────────────────

describe('IngestService._isValidChannel', () => {
    let service;
    beforeEach(() => { ({ service } = makeService()); });

    test('accepts ingest:progress', () => {
        expect(service._isValidChannel('ingest:progress')).toBe(true);
    });

    test('accepts ingest:source:{sourceId}', () => {
        expect(service._isValidChannel('ingest:source:src-1')).toBe(true);
    });

    test('rejects null', () => {
        expect(service._isValidChannel(null)).toBe(false);
    });

    test('rejects empty string', () => {
        expect(service._isValidChannel('')).toBe(false);
    });

    test('rejects unknown channel', () => {
        expect(service._isValidChannel('ingest:other')).toBe(false);
    });

    test('rejects bare ingest:source: with no id', () => {
        expect(service._isValidChannel('ingest:source:')).toBe(false);
    });

    test('rejects channel exceeding MAX_CHANNEL_LENGTH', () => {
        const longId = 'x'.repeat(IngestService.MAX_CHANNEL_LENGTH);
        expect(service._isValidChannel(`ingest:source:${longId}`)).toBe(false);
    });
});

// ─── handleSubscribe ──────────────────────────────────────────────────────

describe('IngestService.handleSubscribe', () => {
    test('sends subscribed ack on valid channel', async () => {
        const { service, router } = makeService();
        await service.handleSubscribe('client-1', { channel: 'ingest:progress' });
        const ack = router.sent.find((s) => s.clientId === 'client-1' && s.message.action === 'subscribed');
        expect(ack).toBeDefined();
        expect(ack.message.channel).toBe('ingest:progress');
    });

    test('calls messageRouter.subscribeToChannel', async () => {
        const { service, router } = makeService();
        await service.handleSubscribe('client-1', { channel: 'ingest:progress' });
        expect(router.subs).toContainEqual({ clientId: 'client-1', channel: 'ingest:progress', op: 'sub' });
    });

    test('tracks channel in clientChannels', async () => {
        const { service } = makeService();
        await service.handleSubscribe('client-1', { channel: 'ingest:progress' });
        expect(service.clientChannels.has('client-1')).toBe(true);
        expect(service.clientChannels.get('client-1').has('ingest:progress')).toBe(true);
    });

    test('sends error frame on invalid channel', async () => {
        const { service, router } = makeService();
        await service.handleSubscribe('client-1', { channel: 'ingest:unknown' });
        const err = router.sent.find((s) => s.message.type === 'error');
        expect(err).toBeDefined();
    });

    test('subscribing to ingest:source: channel is valid', async () => {
        const { service, router } = makeService();
        await service.handleSubscribe('client-1', { channel: 'ingest:source:src-42' });
        const ack = router.sent.find((s) => s.message.action === 'subscribed');
        expect(ack).toBeDefined();
        expect(ack.message.channel).toBe('ingest:source:src-42');
    });

    test('multiple subscriptions from same client accumulate', async () => {
        const { service } = makeService();
        await service.handleSubscribe('client-1', { channel: 'ingest:progress' });
        await service.handleSubscribe('client-1', { channel: 'ingest:source:src-1' });
        expect(service.clientChannels.get('client-1').size).toBe(2);
    });
});

// ─── handleUnsubscribe ────────────────────────────────────────────────────

describe('IngestService.handleUnsubscribe', () => {
    test('sends unsubscribed ack', async () => {
        const { service, router } = makeService();
        await service.handleSubscribe('client-1', { channel: 'ingest:progress' });
        await service.handleUnsubscribe('client-1', { channel: 'ingest:progress' });
        const ack = router.sent.find((s) => s.message.action === 'unsubscribed');
        expect(ack).toBeDefined();
        expect(ack.message.channel).toBe('ingest:progress');
    });

    test('removes channel from client tracking', async () => {
        const { service } = makeService();
        await service.handleSubscribe('client-1', { channel: 'ingest:progress' });
        await service.handleUnsubscribe('client-1', { channel: 'ingest:progress' });
        expect(service.clientChannels.has('client-1')).toBe(false);
    });

    test('removes clientId entry when last channel unsubscribed', async () => {
        const { service } = makeService();
        await service.handleSubscribe('client-1', { channel: 'ingest:progress' });
        await service.handleSubscribe('client-1', { channel: 'ingest:source:s1' });
        await service.handleUnsubscribe('client-1', { channel: 'ingest:progress' });
        expect(service.clientChannels.has('client-1')).toBe(true); // still has source channel
        await service.handleUnsubscribe('client-1', { channel: 'ingest:source:s1' });
        expect(service.clientChannels.has('client-1')).toBe(false);
    });

    test('sends error frame when channel missing', async () => {
        const { service, router } = makeService();
        await service.handleUnsubscribe('client-1', {});
        const err = router.sent.find((s) => s.message.type === 'error');
        expect(err).toBeDefined();
    });

    test('tolerates unsubscribe for clientId not tracked (no channels entry)', async () => {
        const { service, router } = makeService();
        await service.handleUnsubscribe('ghost-client', { channel: 'ingest:progress' });
        expect(router.subs).toContainEqual({ clientId: 'ghost-client', channel: 'ingest:progress', op: 'unsub' });
        const ack = router.sent.find((s) => s.message.action === 'unsubscribed');
        expect(ack).toBeDefined();
        expect(service.clientChannels.has('ghost-client')).toBe(false);
    });
});

// ─── handleAction dispatch ────────────────────────────────────────────────

describe('IngestService.handleAction', () => {
    test('dispatches subscribe', async () => {
        const { service, router } = makeService();
        await service.handleAction('client-1', 'subscribe', { channel: 'ingest:progress' });
        expect(router.sent.some((s) => s.message.action === 'subscribed')).toBe(true);
    });

    test('dispatches unsubscribe', async () => {
        const { service, router } = makeService();
        await service.handleSubscribe('client-1', { channel: 'ingest:progress' });
        await service.handleAction('client-1', 'unsubscribe', { channel: 'ingest:progress' });
        expect(router.sent.some((s) => s.message.action === 'unsubscribed')).toBe(true);
    });

    test('sends error frame on unknown action', async () => {
        const { service, router } = makeService();
        await service.handleAction('client-1', 'launch_missiles', {});
        const err = router.sent.find((s) => s.message.type === 'error');
        expect(err).toBeDefined();
        expect(err.message.message).toContain('launch_missiles');
    });

    test('catches handler throws and replies with generic error frame', async () => {
        const { service, router } = makeService();
        const errs = [];
        service.logger.error = (...args) => errs.push(args);
        // Force handleSubscribe to throw by making subscribeToChannel reject
        router.subscribeToChannel = async () => { throw new Error('router blew up'); };
        await service.handleAction('client-1', 'subscribe', { channel: 'ingest:progress' });
        const err = router.sent.find((s) => s.message.type === 'error' && s.message.message === 'Internal server error');
        expect(err).toBeDefined();
        expect(errs.length).toBeGreaterThan(0);
    });
});

// ─── emitEvent ────────────────────────────────────────────────────────────

describe('IngestService.emitEvent', () => {
    test('broadcasts to channel via messageRouter.sendToChannel', async () => {
        const { service, router } = makeService();
        const event = { type: 'sync.started', sourceId: 'src-1' };
        await service.emitEvent('ingest:progress', event);
        const send = router.channelSends.find((s) => s.channel === 'ingest:progress');
        expect(send).toBeDefined();
        expect(send.message.type).toBe('ingest:event');
        expect(send.message.event).toEqual(event);
    });

    test('uses local broadcast when messageRouter is null', async () => {
        const service = new IngestService(null, new NoopLogger());
        // subscribe client manually since no router
        service.clientChannels.set('c-1', new Set(['ingest:progress']));
        const sent = [];
        service.sendToClient = (id, msg) => sent.push({ id, msg });
        await service.emitEvent('ingest:progress', { type: 'sync.started' });
        expect(sent).toHaveLength(1);
        expect(sent[0].id).toBe('c-1');
    });

    test('skips emit when channel is missing', async () => {
        const { service, router } = makeService();
        await service.emitEvent(null, { type: 'sync.started' });
        expect(router.channelSends).toHaveLength(0);
    });

    test('skips emit when event is missing', async () => {
        const { service, router } = makeService();
        await service.emitEvent('ingest:progress', null);
        expect(router.channelSends).toHaveLength(0);
    });

    test('local broadcast skips subscribers whose channels set does not contain the channel', async () => {
        const service = new IngestService(null, new NoopLogger());
        service.clientChannels.set('c-match', new Set(['ingest:progress']));
        service.clientChannels.set('c-other', new Set(['ingest:source:s-9']));
        const sent = [];
        service.sendToClient = (id, msg) => sent.push({ id, msg });
        await service.emitEvent('ingest:progress', { type: 'sync.started' });
        expect(sent).toHaveLength(1);
        expect(sent[0].id).toBe('c-match');
    });

    test('catches messageRouter.sendToChannel failures and logs them', async () => {
        const { service, router } = makeService();
        const errs = [];
        service.logger.error = (...args) => errs.push(args);
        router.sendToChannel = async () => { throw new Error('redis down'); };
        await expect(
            service.emitEvent('ingest:progress', { type: 'sync.started' })
        ).resolves.toBeUndefined();
        expect(errs.length).toBeGreaterThan(0);
    });
});

// ─── handleDisconnect ─────────────────────────────────────────────────────

describe('IngestService.handleDisconnect', () => {
    test('unsubscribes all tracked channels on disconnect', async () => {
        const { service, router } = makeService();
        await service.handleSubscribe('client-1', { channel: 'ingest:progress' });
        await service.handleSubscribe('client-1', { channel: 'ingest:source:s1' });
        await service.handleDisconnect('client-1');
        const unsubs = router.subs.filter((s) => s.clientId === 'client-1' && s.op === 'unsub');
        expect(unsubs).toHaveLength(2);
    });

    test('removes client from clientChannels after disconnect', async () => {
        const { service } = makeService();
        await service.handleSubscribe('client-1', { channel: 'ingest:progress' });
        await service.handleDisconnect('client-1');
        expect(service.clientChannels.has('client-1')).toBe(false);
    });

    test('no-op when client was not subscribed', async () => {
        const { service } = makeService();
        await expect(service.handleDisconnect('client-never-seen')).resolves.toBeUndefined();
    });

    test('catches per-channel unsubscribe failures during disconnect', async () => {
        const { service, router } = makeService();
        const errs = [];
        service.logger.error = (...args) => errs.push(args);
        await service.handleSubscribe('client-1', { channel: 'ingest:progress' });
        router.unsubscribeFromChannel = async () => { throw new Error('router gone'); };
        await expect(service.handleDisconnect('client-1')).resolves.toBeUndefined();
        expect(errs.length).toBeGreaterThan(0);
        expect(service.clientChannels.has('client-1')).toBe(false);
    });
});

// ─── getStats ─────────────────────────────────────────────────────────────

describe('IngestService.getStats', () => {
    test('returns zero stats when no clients subscribed', () => {
        const { service } = makeService();
        expect(service.getStats()).toEqual({ subscribedClients: 0, totalSubscriptions: 0 });
    });

    test('counts clients and total subscriptions', async () => {
        const { service } = makeService();
        await service.handleSubscribe('c-1', { channel: 'ingest:progress' });
        await service.handleSubscribe('c-1', { channel: 'ingest:source:s1' });
        await service.handleSubscribe('c-2', { channel: 'ingest:progress' });
        const stats = service.getStats();
        expect(stats.subscribedClients).toBe(2);
        expect(stats.totalSubscriptions).toBe(3);
    });
});

// ─── sendToClient null-router fallback ────────────────────────────────────

describe('IngestService.sendToClient (no router)', () => {
    test('is a no-op when messageRouter is null', () => {
        const service = new IngestService(null, new NoopLogger());
        expect(() => service.sendToClient('c-1', { type: 'ingest:event' })).not.toThrow();
        expect(() => service.sendError('c-1', 'boom')).not.toThrow();
    });
});
