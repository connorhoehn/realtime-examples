// test/reaction-service-utils.test.js
//
// Tests for ReactionService utility methods with zero prior coverage:
//   generateReactionId, broadcastToLocalChannel, sendSuccess.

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

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class MockRouter {
    constructor() {
        this.sent = [];
        this.channelSends = [];
    }
    sendToLocalClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    async sendToChannel(ch, msg) { this.channelSends.push({ ch, msg }); }
}

function makeService(opts = {}) {
    const router = opts.router || new MockRouter();
    const svc = new ReactionService(router, new NoopLogger());
    return { svc, router };
}

afterEach(() => jest.clearAllMocks());

// ─── generateReactionId ───────────────────────────────────────────────────────

describe('ReactionService — generateReactionId', () => {
    test('returns a string prefixed with "reaction_"', () => {
        const { svc } = makeService();
        const id = svc.generateReactionId();
        expect(typeof id).toBe('string');
        expect(id.startsWith('reaction_')).toBe(true);
    });

    test('returns unique values on successive calls', () => {
        const { svc } = makeService();
        const ids = new Set(Array.from({ length: 10 }, () => svc.generateReactionId()));
        expect(ids.size).toBe(10);
    });
});

// ─── broadcastToLocalChannel ──────────────────────────────────────────────────

describe('ReactionService — broadcastToLocalChannel', () => {
    test('sends message to every client subscribed to the channel', () => {
        const { svc, router } = makeService();
        svc.clientChannels.set('c1', new Set(['room:A']));
        svc.clientChannels.set('c2', new Set(['room:A']));
        svc.clientChannels.set('c3', new Set(['room:B']));

        const msg = { type: 'reaction', action: 'update' };
        svc.broadcastToLocalChannel('room:A', msg);

        const sentIds = router.sent.map((s) => s.clientId);
        expect(sentIds).toContain('c1');
        expect(sentIds).toContain('c2');
        expect(sentIds).not.toContain('c3');
    });

    test('is a no-op when no clients are subscribed to the channel', () => {
        const { svc, router } = makeService();
        svc.clientChannels.set('c1', new Set(['room:B']));

        svc.broadcastToLocalChannel('room:A', { type: 'reaction' });

        expect(router.sent).toHaveLength(0);
    });

    test('is a no-op when clientChannels is empty', () => {
        const { svc, router } = makeService();

        svc.broadcastToLocalChannel('room:A', { type: 'reaction' });

        expect(router.sent).toHaveLength(0);
    });
});

// ─── sendSuccess ──────────────────────────────────────────────────────────────

describe('ReactionService — sendSuccess', () => {
    test('sends a message with type=reaction, success=true, and the given action + data', () => {
        const { svc, router } = makeService();

        svc.sendSuccess('c1', 'subscribed', { channel: 'room:1' });

        expect(router.sent).toHaveLength(1);
        const { message } = router.sent[0];
        expect(message.type).toBe('reaction');
        expect(message.action).toBe('subscribed');
        expect(message.success).toBe(true);
        expect(message.data).toEqual({ channel: 'room:1' });
    });
});
