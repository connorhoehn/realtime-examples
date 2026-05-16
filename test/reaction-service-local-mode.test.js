'use strict';
// test/reaction-service-local-mode.test.js
//
// Covers branches not reached by the other reaction-service test files:
//   1. handleAction — unknown action hits the default case (L107 branch 1)
//   2. handleSubscribeToReactions — channel name too long → error (L132 branch 0)
//   3. handleSubscribeToReactions — client already has channels (no new Set) (L144 branch 1)
//   4-7. isDistributed=false paths: subscribe, unsubscribe, send, disconnect skip Router calls
//   8. sendReaction — channel already has reaction history (no map creation) (L218 branch 1)
//   9. sendReaction — history length exceeds maxHistorySize → shift() (L225 branch 0)
//  10. sendToClient — messageRouter present but no sendToLocalClient (L275 branch 1)
//  11. sendError — metricsCollector set → recordError called (L302 branch 0)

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

function makeLocal(extra = {}) {
    // null router → isDistributed = false
    return new ReactionService(null, new NoopLogger(), extra.metricsCollector || null);
}

function makeDistributed(extra = {}) {
    const router = {
        sent: [],
        sendToLocalClient(clientId, msg) { this.sent.push({ clientId, message: msg }); },
        async subscribeToChannel() {},
        async unsubscribeFromChannel() {},
        async sendToChannel() {},
        ...extra.routerOverrides,
    };
    return { service: new ReactionService(router, new NoopLogger(), extra.metricsCollector || null), router };
}

// ─── handleAction — default (unknown action) ──────────────────────────────────

describe('ReactionService — handleAction default case', () => {
    test('unknown action sends an error response', async () => {
        const { service, router } = makeDistributed();
        await service.handleAction('c1', 'bogusAction', {});
        const err = router.sent.find((s) => s.message.type === 'error');
        expect(err).toBeDefined();
    });
});

// ─── invalid channel name (too long) ─────────────────────────────────────────

describe('ReactionService — handleSubscribeToReactions channel validation', () => {
    test('channel name longer than 50 chars returns error', async () => {
        const { service, router } = makeDistributed();
        const longName = 'a'.repeat(51);
        await service.handleAction('c1', 'subscribe', { channel: longName });
        const err = router.sent.find((s) => s.message.type === 'error');
        expect(err).toBeDefined();
    });
});

// ─── double-subscribe — clientId already has channels ────────────────────────

describe('ReactionService — handleSubscribeToReactions double subscribe', () => {
    test('subscribing a client to a second channel reuses existing Set', async () => {
        const { service, router } = makeDistributed();
        await service.handleAction('c1', 'subscribe', { channel: 'ch-a' });
        await service.handleAction('c1', 'subscribe', { channel: 'ch-b' });
        expect(service.clientChannels.get('c1').size).toBe(2);
        const successes = router.sent.filter((s) => s.message.action === 'reaction_subscribed');
        expect(successes).toHaveLength(2);
    });
});

// ─── isDistributed=false paths ────────────────────────────────────────────────

describe('ReactionService — local mode (isDistributed=false)', () => {
    test('subscribe does not call messageRouter.subscribeToChannel', async () => {
        const svc = makeLocal();
        // Should not throw and clientChannels should be updated
        await svc.handleAction('c1', 'subscribe', { channel: 'ch' });
        expect(svc.clientChannels.has('c1')).toBe(true);
    });

    test('unsubscribe does not call messageRouter.unsubscribeFromChannel', async () => {
        const svc = makeLocal();
        await svc.handleAction('c1', 'subscribe', { channel: 'ch' });
        await svc.handleAction('c1', 'unsubscribe', { channel: 'ch' });
        expect(svc.clientChannels.has('c1')).toBe(false);
    });

    test('send uses broadcastToLocalChannel instead of messageRouter.sendToChannel', async () => {
        const svc = makeLocal();
        await svc.handleAction('c1', 'subscribe', { channel: 'ch' });
        // No throw even though there is no messageRouter.sendToChannel
        await expect(svc.handleAction('c1', 'send', { channel: 'ch', emoji: '❤️' })).resolves.toBeUndefined();
    });

    test('handleDisconnect in local mode skips router.unsubscribeFromChannel', async () => {
        const svc = makeLocal();
        await svc.handleAction('c1', 'subscribe', { channel: 'ch' });
        await svc.handleDisconnect('c1');
        expect(svc.clientChannels.has('c1')).toBe(false);
    });
});

// ─── reaction history already exists for channel ──────────────────────────────

describe('ReactionService — handleSendReaction history reuse', () => {
    test('second reaction to same channel reuses existing history array', async () => {
        const svc = makeLocal();
        await svc.handleAction('c1', 'subscribe', { channel: 'ch' });
        await svc.handleAction('c1', 'send', { channel: 'ch', emoji: '❤️' });
        await svc.handleAction('c1', 'send', { channel: 'ch', emoji: '👍' });
        expect(svc.reactionHistory.get('ch').length).toBe(2);
    });

    test('history exceeds maxHistorySize → oldest entry shifted out', async () => {
        const svc = makeLocal();
        svc.maxHistorySize = 2; // small limit for test
        await svc.handleAction('c1', 'subscribe', { channel: 'ch' });
        await svc.handleAction('c1', 'send', { channel: 'ch', emoji: '❤️' });
        await svc.handleAction('c1', 'send', { channel: 'ch', emoji: '👍' });
        await svc.handleAction('c1', 'send', { channel: 'ch', emoji: '🎉' }); // triggers shift
        expect(svc.reactionHistory.get('ch').length).toBe(2);
    });
});

// ─── sendToClient — router without sendToLocalClient ─────────────────────────

describe('ReactionService — sendToClient router missing sendToLocalClient', () => {
    test('does not throw when router has no sendToLocalClient', async () => {
        const router = {
            async subscribeToChannel() {},
            async unsubscribeFromChannel() {},
            async sendToChannel() {},
            // no sendToLocalClient
        };
        const svc = new ReactionService(router, new NoopLogger());
        expect(() => svc.sendToClient('c1', { type: 'test' })).not.toThrow();
    });
});

// ─── sendError — metricsCollector set ────────────────────────────────────────

describe('ReactionService — sendError with metricsCollector', () => {
    test('recordError called when metricsCollector is provided', async () => {
        const recordError = jest.fn();
        const { service, router } = makeDistributed({ metricsCollector: { recordError } });
        // Trigger sendError via an unknown action (default case)
        await service.handleAction('c1', 'bogusAction', {});
        // sendError is called from handleAction try/catch default
        // Actually, the default case calls sendError directly
        expect(recordError).toHaveBeenCalled();
    });
});
