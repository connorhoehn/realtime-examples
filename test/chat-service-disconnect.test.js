// test/chat-service-disconnect.test.js
//
// Tests for ChatService.handleAction (dispatch), onClientDisconnect, and
// getStats — behaviors not covered by chat-service-pure.test.js
// (history/cache helpers), chat-service-join-leave.test.js (handleJoin/Leave),
// or chat-service-fallback.test.js (handleSendMessage Redis degradation).

'use strict';

const ChatService = require('../src/realtime-fanout/chat-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class MockRouter {
    constructor({ clientData = null } = {}) {
        this.sent          = [];
        this.unsubscribed  = [];
        this.subscribed    = [];
        this.redisAvailable = true;
        this._clientData   = clientData;
    }
    sendToClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async sendToChannel() {}
    async subscribeToChannel(clientId, ch) { this.subscribed.push({ clientId, channel: ch }); }
    async unsubscribeFromChannel(clientId, ch) { this.unsubscribed.push({ clientId, channel: ch }); }
    getClientData() { return this._clientData; }
}

function makeClientData(channels = ['room-a', 'room-b', 'lobby']) {
    return {
        clientId:    'c-1',
        userContext: { userId: 'u-1', roles: ['member'], channels },
    };
}

function makeService({ clientData = makeClientData() } = {}) {
    const router = new MockRouter({ clientData });
    const svc    = new ChatService(router, new NoopLogger(), null, null);
    return { svc, router };
}

function sentTo(router, clientId) {
    return router.sent.filter((s) => s.clientId === clientId).map((s) => s.message);
}

// ─── handleAction (dispatch) ──────────────────────────────────────────────────

describe('ChatService — handleAction dispatch', () => {
    test('dispatches "join" to handleJoinChannel', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('c-1', 'join', { channel: 'room-a' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'joined');
        expect(acks).toHaveLength(1);
    });

    test('dispatches "leave" to handleLeaveChannel', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('c-1', 'leave', { channel: 'room-a' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'left');
        expect(acks).toHaveLength(1);
    });

    test('dispatches "history" to handleGetHistory', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('c-1', 'history', { channel: 'room-a' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'history');
        expect(acks).toHaveLength(1);
    });

    test('sends error frame for unknown action', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('c-1', 'teleport', {});

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });
});

// ─── onClientDisconnect ───────────────────────────────────────────────────────

describe('ChatService — onClientDisconnect', () => {
    test('removes client from clientChannels on disconnect', async () => {
        const { svc } = makeService();
        // Seed a subscription without going through join.
        svc.clientChannels.set('c-1', new Set(['room-a', 'room-b']));

        await svc.onClientDisconnect('c-1');

        expect(svc.clientChannels.has('c-1')).toBe(false);
    });

    test('calls unsubscribeFromChannel for every subscribed channel', async () => {
        const { svc, router } = makeService();
        svc.clientChannels.set('c-1', new Set(['room-a', 'room-b']));

        await svc.onClientDisconnect('c-1');

        const channels = router.unsubscribed.map((u) => u.channel).sort();
        expect(channels).toEqual(['room-a', 'room-b'].sort());
    });

    test('is a no-op when client was not subscribed', async () => {
        const { svc, router } = makeService();
        await svc.onClientDisconnect('c-unknown');

        expect(router.unsubscribed).toHaveLength(0);
        expect(svc.clientChannels.has('c-unknown')).toBe(false);
    });
});

// ─── getStats ─────────────────────────────────────────────────────────────────

describe('ChatService — getStats', () => {
    test('returns zero stats when no activity', () => {
        const { svc } = makeService();
        const stats = svc.getStats();

        expect(stats.connectedClients).toBe(0);
        expect(stats.activeChannels).toBe(0);
        expect(stats.totalMessages).toBe(0);
    });

    test('connectedClients reflects clientChannels size', async () => {
        const { svc } = makeService();
        svc.clientChannels.set('c-1', new Set(['room-a']));
        svc.clientChannels.set('c-2', new Set(['room-b']));

        expect(svc.getStats().connectedClients).toBe(2);
    });

    test('activeChannels reflects channelCaches size after history access', async () => {
        const { svc } = makeService();
        svc.getChannelCache('ch-1');
        svc.getChannelCache('ch-2');

        expect(svc.getStats().activeChannels).toBe(2);
    });

    test('isDistributed is true when messageRouter is provided', () => {
        const { svc } = makeService();
        expect(svc.getStats().isDistributed).toBe(true);
    });
});
