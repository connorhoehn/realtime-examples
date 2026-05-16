// test/chat-service-join-leave.test.js
//
// Tests for ChatService.handleJoinChannel and handleLeaveChannel —
// the channel subscription management handlers that are not covered by
// chat-service-pure.test.js (which focuses on history/cache) or
// chat-service-fallback.test.js (which focuses on Redis degradation
// during handleSendMessage).
//
// Uses the same MockRouter / NoopLogger pattern as chat-service-pure.test.js.

'use strict';

const ChatService = require('../src/realtime-fanout/chat-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class MockRouter {
    constructor({ clientData = null } = {}) {
        this.sent          = [];
        this.subscribed    = [];
        this.unsubscribed  = [];
        this.redisAvailable = true;
        this._clientData   = clientData;
    }
    sendToClient(clientId, message) { this.sent.push({ clientId, message }); }
    async sendToChannel() {}
    async subscribeToChannel(clientId, channel) { this.subscribed.push({ clientId, channel }); }
    async unsubscribeFromChannel(clientId, channel) { this.unsubscribed.push({ clientId, channel }); }
    getClientData(clientId) { return this._clientData; }
}

function userContext(channels = ['general', 'room-a', 'room-b', 'lobby', 'phantom']) {
    return {
        clientId:    'c-1',
        userContext: { userId: 'u-1', roles: ['member'], channels },
    };
}

function makeService({ clientData = userContext() } = {}) {
    const router = new MockRouter({ clientData });
    const svc = new ChatService(router, new NoopLogger(), null, null);
    return { svc, router };
}

function sentTo(router, clientId) {
    return router.sent.filter((s) => s.clientId === clientId).map((s) => s.message);
}

// ─── handleJoinChannel ────────────────────────────────────────────────────────

describe('ChatService — handleJoinChannel: validation', () => {
    afterEach(() => jest.clearAllMocks());

    test('missing channel sends error and returns early', async () => {
        const { svc, router } = makeService();
        await svc.handleJoinChannel('c-1', {});

        const msgs = sentTo(router, 'c-1');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('error');
    });

    test('channel over 50 chars sends error and returns early', async () => {
        const { svc, router } = makeService();
        await svc.handleJoinChannel('c-1', { channel: 'a'.repeat(51) });

        const msgs = sentTo(router, 'c-1');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('error');
    });

    test('no user context (getClientData returns null) sends error and returns early', async () => {
        const { svc, router } = makeService({ clientData: null });
        await svc.handleJoinChannel('c-1', { channel: 'general' });

        const msgs = sentTo(router, 'c-1');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('error');
    });
});

describe('ChatService — handleJoinChannel: happy path', () => {
    test('sends joined ack with type:chat action:joined channel and timestamp', async () => {
        const { svc, router } = makeService();
        await svc.handleJoinChannel('c-1', { channel: 'general' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'joined');
        expect(acks).toHaveLength(1);
        expect(acks[0].type).toBe('chat');
        expect(acks[0].channel).toBe('general');
        expect(typeof acks[0].timestamp).toBe('string');
    });

    test('tracks the channel in clientChannels', async () => {
        const { svc } = makeService();
        await svc.handleJoinChannel('c-1', { channel: 'room-a' });

        expect(svc.clientChannels.has('c-1')).toBe(true);
        expect(svc.clientChannels.get('c-1').has('room-a')).toBe(true);
    });

    test('accumulates multiple channels for the same client', async () => {
        const { svc } = makeService();
        await svc.handleJoinChannel('c-1', { channel: 'room-a' });
        await svc.handleJoinChannel('c-1', { channel: 'room-b' });

        expect(svc.clientChannels.get('c-1').size).toBe(2);
    });

    test('calls subscribeToChannel on the messageRouter (distributed mode)', async () => {
        const { svc, router } = makeService();
        await svc.handleJoinChannel('c-1', { channel: 'lobby' });

        expect(router.subscribed).toContainEqual({ clientId: 'c-1', channel: 'lobby' });
    });
});

// ─── handleLeaveChannel ───────────────────────────────────────────────────────

describe('ChatService — handleLeaveChannel: validation', () => {
    test('missing channel sends error and returns early', async () => {
        const { svc, router } = makeService();
        await svc.handleLeaveChannel('c-1', {});

        const msgs = sentTo(router, 'c-1');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('error');
    });
});

describe('ChatService — handleLeaveChannel: happy path', () => {
    test('sends left ack with type:chat action:left channel and timestamp', async () => {
        const { svc, router } = makeService();
        // Join first so clientChannels is tracked, then leave.
        await svc.handleJoinChannel('c-1', { channel: 'general' });
        router.sent = []; // clear join messages

        await svc.handleLeaveChannel('c-1', { channel: 'general' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'left');
        expect(acks).toHaveLength(1);
        expect(acks[0].type).toBe('chat');
        expect(acks[0].channel).toBe('general');
        expect(typeof acks[0].timestamp).toBe('string');
    });

    test('removes channel from clientChannels', async () => {
        const { svc } = makeService();
        await svc.handleJoinChannel('c-1', { channel: 'room-a' });
        await svc.handleLeaveChannel('c-1', { channel: 'room-a' });

        expect(svc.clientChannels.has('c-1')).toBe(false);
    });

    test('leaves other subscribed channels intact when one is removed', async () => {
        const { svc } = makeService();
        await svc.handleJoinChannel('c-1', { channel: 'room-a' });
        await svc.handleJoinChannel('c-1', { channel: 'room-b' });
        await svc.handleLeaveChannel('c-1', { channel: 'room-a' });

        expect(svc.clientChannels.get('c-1').has('room-a')).toBe(false);
        expect(svc.clientChannels.get('c-1').has('room-b')).toBe(true);
    });

    test('calls unsubscribeFromChannel on the messageRouter', async () => {
        const { svc, router } = makeService();
        await svc.handleLeaveChannel('c-1', { channel: 'lobby' });

        expect(router.unsubscribed).toContainEqual({ clientId: 'c-1', channel: 'lobby' });
    });

    test('leave is a no-op for a channel the client never joined', async () => {
        const { svc, router } = makeService();
        // No prior join — leaving should not throw or send error.
        await expect(svc.handleLeaveChannel('c-1', { channel: 'phantom' })).resolves.toBeUndefined();
        // A "left" ack is still sent.
        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'left');
        expect(acks).toHaveLength(1);
    });
});
