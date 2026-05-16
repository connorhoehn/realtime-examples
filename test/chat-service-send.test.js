// test/chat-service-send.test.js
//
// Tests for ChatService.handleSendMessage — validation and happy-path behaviors
// not covered by chat-service-fallback.test.js (Redis degradation) or
// chat-service-join-leave.test.js (join/leave lifecycle).

'use strict';

const ChatService = require('../src/realtime-fanout/chat-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class MockRouter {
    constructor({ clientData = null } = {}) {
        this.sent         = [];
        this.channelSent  = [];
        this.subscribed   = [];
        this.redisAvailable = true;
        this._clientData  = clientData;
    }
    sendToClient(clientId, message) { this.sent.push({ clientId, message }); }
    async sendToChannel(ch, msg) { this.channelSent.push({ channel: ch, message: msg }); }
    async subscribeToChannel(clientId, channel) { this.subscribed.push({ clientId, channel }); }
    async unsubscribeFromChannel() {}
    getClientData() { return this._clientData; }
}

function userContext(channels = ['general', 'room-a']) {
    return {
        clientId: 'c-1',
        userContext: { userId: 'u-1', roles: ['member'], channels },
    };
}

function makeService({ clientData = userContext() } = {}) {
    const router = new MockRouter({ clientData });
    const svc    = new ChatService(router, new NoopLogger(), null, null);
    return { svc, router };
}

function sentTo(router, clientId) {
    return router.sent.filter((s) => s.clientId === clientId).map((s) => s.message);
}

async function joined(svc, router, channel = 'general') {
    await svc.handleJoinChannel('c-1', { channel });
    router.sent = [];
    router.channelSent = [];
}

// ─── handleSendMessage: validation ───────────────────────────────────────────

describe('ChatService — handleSendMessage: validation', () => {
    test('missing channel sends error and returns early', async () => {
        const { svc, router } = makeService();
        await svc.handleSendMessage('c-1', { message: 'hello' });

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });

    test('missing message sends error and returns early', async () => {
        const { svc, router } = makeService();
        await svc.handleSendMessage('c-1', { channel: 'general' });

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });

    test('empty string message sends error', async () => {
        const { svc, router } = makeService();
        await svc.handleSendMessage('c-1', { channel: 'general', message: '' });

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });

    test('message exceeding 1000 characters sends error', async () => {
        const { svc, router } = makeService();
        await svc.handleSendMessage('c-1', { channel: 'general', message: 'x'.repeat(1001) });

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });

    test('client not in channel sends error', async () => {
        const { svc, router } = makeService();
        // clientChannels is empty — client has not joined anything.
        await svc.handleSendMessage('c-1', { channel: 'general', message: 'hello' });

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
        expect(errs[0].error.message).toMatch(/must join/);
    });
});

// ─── handleSendMessage: happy path ───────────────────────────────────────────

describe('ChatService — handleSendMessage: happy path', () => {
    test('sends type:chat action:sent ack to sender', async () => {
        const { svc, router } = makeService();
        await joined(svc, router);

        await svc.handleSendMessage('c-1', { channel: 'general', message: 'hello' });

        const ack = sentTo(router, 'c-1').find((m) => m.action === 'sent');
        expect(ack).toBeTruthy();
        expect(ack.type).toBe('chat');
        expect(ack.channel).toBe('general');
    });

    test('ack includes a messageId', async () => {
        const { svc, router } = makeService();
        await joined(svc, router);

        await svc.handleSendMessage('c-1', { channel: 'general', message: 'hi' });

        const ack = sentTo(router, 'c-1').find((m) => m.action === 'sent');
        expect(typeof ack.messageId).toBe('string');
        expect(ack.messageId.length).toBeGreaterThan(0);
    });

    test('ack includes a timestamp string', async () => {
        const { svc, router } = makeService();
        await joined(svc, router);

        await svc.handleSendMessage('c-1', { channel: 'general', message: 'hi' });

        const ack = sentTo(router, 'c-1').find((m) => m.action === 'sent');
        expect(typeof ack.timestamp).toBe('string');
    });

    test('broadcasts message to channel via router.sendToChannel', async () => {
        const { svc, router } = makeService();
        await joined(svc, router);

        await svc.handleSendMessage('c-1', { channel: 'general', message: 'broadcast me' });

        const broadcast = router.channelSent.find((e) => e.channel.includes('general'));
        expect(broadcast).toBeTruthy();
    });

    test('stores message in channel history', async () => {
        const { svc, router } = makeService();
        await joined(svc, router);

        await svc.handleSendMessage('c-1', { channel: 'general', message: 'persisted' });

        const history = await svc.getChannelHistory('general', 10);
        expect(history.length).toBeGreaterThan(0);
        expect(history.some((m) => m.message === 'persisted')).toBe(true);
    });

    test('1000-character message is accepted (boundary)', async () => {
        const { svc, router } = makeService();
        await joined(svc, router);

        await svc.handleSendMessage('c-1', { channel: 'general', message: 'x'.repeat(1000) });

        const ack = sentTo(router, 'c-1').find((m) => m.action === 'sent');
        expect(ack).toBeTruthy();
    });
});

// ─── handleAction dispatch: "send" ───────────────────────────────────────────

describe('ChatService — handleAction dispatch: send', () => {
    test('dispatches "send" to handleSendMessage', async () => {
        const { svc, router } = makeService();
        await svc.handleJoinChannel('c-1', { channel: 'general' });
        router.sent = [];

        await svc.handleAction('c-1', 'send', { channel: 'general', message: 'dispatched' });

        const ack = sentTo(router, 'c-1').find((m) => m.action === 'sent');
        expect(ack).toBeTruthy();
    });
});
