// test/reaction-service-unsub-disconnect.test.js
//
// Tests for ReactionService.handleUnsubscribeFromReactions, handleDisconnect,
// and getStats — behaviors not covered by reaction-service.test.js.
// Uses the same mocking approach: authz mocked to pass, coordinator mocked.

'use strict';

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

jest.mock('../src/services/ownership-cleanup-coordinator', () => ({
    getOwnershipCleanupCoordinator: jest.fn().mockReturnValue({
        registerCleanupHandler: jest.fn(),
    }),
}));

const ReactionService = require('../src/realtime-fanout/reaction-service');

class MockRouter {
    constructor() {
        this.sent          = [];
        this.unsubscribed  = [];
    }
    sendToLocalClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async subscribeToChannel() {}
    async unsubscribeFromChannel(clientId, channel) {
        this.unsubscribed.push({ clientId, channel });
    }
    async sendToChannel() {}
}

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeService() {
    const router = new MockRouter();
    const svc    = new ReactionService(router, new NoopLogger());
    return { svc, router };
}

function sentTo(router, clientId) {
    return router.sent.filter((s) => s.clientId === clientId).map((s) => s.message);
}

// ─── handleUnsubscribeFromReactions ───────────────────────────────────────────

describe('ReactionService — handleUnsubscribeFromReactions', () => {
    test('missing channel sends error and returns early', async () => {
        const { svc, router } = makeService();
        await svc.handleUnsubscribeFromReactions('c-1', {});

        const msgs = sentTo(router, 'c-1');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('error');
    });

    test('sends reaction_unsubscribed success frame', async () => {
        const { svc, router } = makeService();
        await svc.handleUnsubscribeFromReactions('c-1', { channel: 'general' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'reaction_unsubscribed');
        expect(acks).toHaveLength(1);
        expect(acks[0].data.channel).toBe('general');
    });

    test('removes channel from clientChannels', async () => {
        const { svc } = makeService();
        // Seed clientChannels as subscribe would.
        svc.clientChannels.set('c-1', new Set(['general']));

        await svc.handleUnsubscribeFromReactions('c-1', { channel: 'general' });

        expect(svc.clientChannels.has('c-1')).toBe(false);
    });

    test('retains other channels when one is removed', async () => {
        const { svc } = makeService();
        svc.clientChannels.set('c-1', new Set(['general', 'room-b']));

        await svc.handleUnsubscribeFromReactions('c-1', { channel: 'general' });

        expect(svc.clientChannels.get('c-1').has('general')).toBe(false);
        expect(svc.clientChannels.get('c-1').has('room-b')).toBe(true);
    });

    test('calls unsubscribeFromChannel on router with reactions: prefix', async () => {
        const { svc, router } = makeService();
        await svc.handleUnsubscribeFromReactions('c-1', { channel: 'lobby' });

        expect(router.unsubscribed).toContainEqual({ clientId: 'c-1', channel: 'reactions:lobby' });
    });

    test('no-op on clientChannels when client was not subscribed', async () => {
        const { svc, router } = makeService();
        // c-1 has no channels registered.
        await svc.handleUnsubscribeFromReactions('c-1', { channel: 'phantom' });

        // Should still send success ack.
        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'reaction_unsubscribed');
        expect(acks).toHaveLength(1);
    });
});

// ─── handleDisconnect ─────────────────────────────────────────────────────────

describe('ReactionService — handleDisconnect', () => {
    test('removes client from clientChannels on disconnect', async () => {
        const { svc } = makeService();
        svc.clientChannels.set('c-1', new Set(['room-a', 'room-b']));

        await svc.handleDisconnect('c-1');

        expect(svc.clientChannels.has('c-1')).toBe(false);
    });

    test('calls unsubscribeFromChannel for each subscribed channel', async () => {
        const { svc, router } = makeService();
        svc.clientChannels.set('c-1', new Set(['room-a', 'room-b']));

        await svc.handleDisconnect('c-1');

        const channels = router.unsubscribed.map((u) => u.channel).sort();
        expect(channels).toEqual(['reactions:room-a', 'reactions:room-b'].sort());
    });

    test('is a no-op when client was not subscribed', async () => {
        const { svc, router } = makeService();
        await svc.handleDisconnect('c-unknown');

        expect(router.unsubscribed).toHaveLength(0);
        expect(svc.clientChannels.has('c-unknown')).toBe(false);
    });
});

// ─── getStats ─────────────────────────────────────────────────────────────────

describe('ReactionService — getStats', () => {
    test('returns zero stats when no activity', () => {
        const { svc } = makeService();
        const stats = svc.getStats();

        expect(stats.connectedClients).toBe(0);
        expect(stats.activeChannels).toBe(0);
        expect(stats.totalReactions).toBe(0);
        expect(stats.availableReactionsCount).toBeGreaterThan(0);
    });

    test('connectedClients reflects clientChannels map size', async () => {
        const { svc } = makeService();
        svc.clientChannels.set('c-1', new Set(['room-a']));
        svc.clientChannels.set('c-2', new Set(['room-b']));

        expect(svc.getStats().connectedClients).toBe(2);
    });

    test('totalReactions sums across all channels', async () => {
        const { svc } = makeService();
        svc.reactionHistory.set('ch-1', [{ id: 'r1' }, { id: 'r2' }]);
        svc.reactionHistory.set('ch-2', [{ id: 'r3' }]);

        expect(svc.getStats().totalReactions).toBe(3);
    });

    test('activeChannels reflects reactionHistory map size', () => {
        const { svc } = makeService();
        svc.reactionHistory.set('ch-1', []);
        svc.reactionHistory.set('ch-2', []);

        expect(svc.getStats().activeChannels).toBe(2);
    });
});
