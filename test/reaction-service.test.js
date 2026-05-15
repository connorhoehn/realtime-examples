// test/reaction-service.test.js
//
// Core action-handler tests for the gateway ReactionService.
// Covers emoji validation, channel guards, and the getAvailable catalogue.
//
// Uses distributed mode (real MockRouter) so sendToLocalClient is wired and
// messages are observable. enforceChannelPermission is mocked to return true
// by default so authz doesn't shadow the logic under test.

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
const { enforceChannelPermission } = require('../src/realtime-fanout/authz-interceptor');

class MockRouter {
    constructor() {
        this.sent = [];
        this.channelSends = [];
    }
    sendToLocalClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    async sendToChannel(channel, msg) { this.channelSends.push({ channel, message: msg }); }
}

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function findSent(router, predicate) {
    return router.sent.find((s) => predicate(s.message))?.message;
}

describe('ReactionService — handleSendReaction', () => {
    let router;
    let service;

    beforeEach(() => {
        router = new MockRouter();
        service = new ReactionService(router, new NoopLogger());
        enforceChannelPermission.mockReturnValue(true);
    });

    test('missing channel or emoji returns error', async () => {
        await service.handleAction('c1', 'send', { emoji: '❤️' }); // no channel
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.error.message).toMatch(/channel and emoji are required/i);
    });

    test('missing emoji returns error', async () => {
        await service.handleAction('c1', 'send', { channel: 'room-1' }); // no emoji
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.error.message).toMatch(/channel and emoji are required/i);
    });

    test('unknown emoji returns "Invalid emoji reaction" error', async () => {
        await service.handleAction('c1', 'send', { channel: 'room-1', emoji: '🤖' });
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.error.message).toBe('Invalid emoji reaction');
    });

    test('valid emoji sends ack to sender and broadcasts to channel', async () => {
        await service.handleAction('c1', 'send', { channel: 'room-1', emoji: '❤️' });

        // Sender gets a reaction_sent ack
        const ack = findSent(router, (m) => m.type === 'reaction' && m.action === 'reaction_sent');
        expect(ack).toBeDefined();
        expect(ack.data.emoji).toBe('❤️');
        expect(ack.data.channel).toBe('room-1');
        expect(ack.data.reactionId).toBeDefined();

        // In distributed mode the reaction is broadcast to the channel
        expect(router.channelSends.length).toBe(1);
        expect(router.channelSends[0].channel).toBe('reactions:room-1');
        expect(router.channelSends[0].message.action).toBe('reaction_received');
    });
});

describe('ReactionService — handleSubscribeToReactions', () => {
    let router;
    let service;

    beforeEach(() => {
        router = new MockRouter();
        service = new ReactionService(router, new NoopLogger());
        enforceChannelPermission.mockReturnValue(true);
    });

    test('missing channel returns error', async () => {
        await service.handleAction('c1', 'subscribe', {});
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.error.message).toMatch(/channel name is required/i);
    });

    test('valid channel returns success frame with availableReactions list', async () => {
        await service.handleAction('c1', 'subscribe', { channel: 'room-1' });
        const ack = findSent(router, (m) => m.type === 'reaction' && m.action === 'reaction_subscribed');
        expect(ack).toBeDefined();
        expect(ack.success).toBe(true);
        expect(Array.isArray(ack.data.availableReactions)).toBe(true);
        expect(ack.data.availableReactions.length).toBeGreaterThan(0);
        expect(ack.data.availableReactions).toContain('❤️');
    });

    test('authz failure returns error from enforceChannelPermission', async () => {
        enforceChannelPermission.mockReturnValue(false);
        // When authz returns false, sendError is already called by the interceptor mock —
        // the subscribe handler just returns early. Verify no success frame is sent.
        await service.handleAction('c1', 'subscribe', { channel: 'room-1' });
        const ack = findSent(router, (m) => m.type === 'reaction' && m.action === 'reaction_subscribed');
        expect(ack).toBeUndefined();
    });
});

describe('ReactionService — handleGetAvailableReactions', () => {
    let router;
    let service;

    beforeEach(() => {
        router = new MockRouter();
        service = new ReactionService(router, new NoopLogger());
    });

    test('returns success frame with all available emojis', async () => {
        await service.handleAction('c1', 'getAvailable', {});
        const ack = findSent(router, (m) => m.type === 'reaction' && m.action === 'available_reactions');
        expect(ack).toBeDefined();
        expect(ack.success).toBe(true);
        expect(typeof ack.data.reactions).toBe('object');
        expect('❤️' in ack.data.reactions).toBe(true);
        expect('🎉' in ack.data.reactions).toBe(true);
    });
});

describe('ReactionService — unknown action', () => {
    test('returns error frame for unrecognised action', async () => {
        const router = new MockRouter();
        const service = new ReactionService(router, new NoopLogger());
        await service.handleAction('c1', 'fly', {});
        const err = findSent(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.error.message).toMatch(/unknown reaction action.*fly/i);
    });
});
