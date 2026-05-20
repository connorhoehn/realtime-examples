// test/metadata-validation.test.js
//
// Covers the two untested branches of the private validateMetadata() function
// that lives in presence-service.ts:
//
//   1. Non-object metadata → coerced to {} (no validation error, message still sent)
//   2. >MAX_METADATA_KEYS keys → truncated to 20 keys, logger.warn called
//   3. >MAX_METADATA_SIZE bytes → returns {_truncated:true}, logger.warn called
//
// Note: chat-service used to share an identical copy of validateMetadata,
// but Wave 2 lifted ChatService to @connorhoehn/realtime-modules/chat and
// its validateMetadata branches are now covered by the library's own tests.
// The presence portion below remains because PresenceService is still
// gateway-side.

'use strict';

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

jest.mock('../src/observability/metrics', () => ({
    recordPresenceShadow: jest.fn(),
    recordPresenceAction: jest.fn(),
}));

const PresenceService = require('../src/realtime-fanout/presence-service');

// ─── shared helpers ───────────────────────────────────────────────────────────

function makeLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

// ─── PresenceService — validateMetadata ──────────────────────────────────────

describe('PresenceService — validateMetadata (via handleSetPresence)', () => {
    function makePresence(logger) {
        const sent = [];
        const channelSent = [];
        const router = {
            sent,
            channelSent,
            sendToClient: (id, msg) => sent.push(msg),
            sendToChannel: async (ch, msg) => channelSent.push({ ch, msg }),
            subscribeToChannel: async () => {},
            unsubscribeFromChannel: async () => {},
        };
        const svc = new PresenceService(router, null, logger);
        return { svc, router };
    }

    test('non-object metadata is coerced to {} without error', async () => {
        const logger = makeLogger();
        const { svc, router } = makePresence(logger);
        await svc.handleSetPresence('c-1', { status: 'online', metadata: 42 });
        const errors = router.sent.filter((m) => m.type === 'error');
        expect(errors).toHaveLength(0);
        expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('Metadata exceeds'));
        // Confirm the stored presence data has an empty object as metadata
        const ack = router.sent.find((m) => m.type === 'presence' && m.action === 'set');
        expect(ack).toBeDefined();
        expect(ack.presence.metadata).toEqual({});
    });

    test('metadata with >20 keys is truncated to 20 and logs warn', async () => {
        const logger = makeLogger();
        const { svc, router } = makePresence(logger);
        const bigMeta = {};
        for (let i = 0; i < 25; i++) bigMeta[`key${i}`] = `value${i}`;
        await svc.handleSetPresence('c-1', { status: 'online', metadata: bigMeta });
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('Metadata exceeds key limit'),
        );
        // Presence ack was still sent
        const ack = router.sent.find((m) => m.type === 'presence' && m.action === 'set');
        expect(ack).toBeDefined();
        expect(Object.keys(ack.presence.metadata)).toHaveLength(20);
    });

    test('metadata exceeding 4096 bytes is replaced with {_truncated:true} and logs warn', async () => {
        const logger = makeLogger();
        const { svc, router } = makePresence(logger);
        const hugeMeta = { displayName: 'Bob', payload: 'x'.repeat(5000) };
        await svc.handleSetPresence('c-1', { status: 'online', metadata: hugeMeta });
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('Metadata exceeds size limit'),
        );
        const ack = router.sent.find((m) => m.type === 'presence' && m.action === 'set');
        expect(ack).toBeDefined();
        expect(ack.presence.metadata._truncated).toBe(true);
        expect(ack.presence.metadata.displayName).toBe('Bob');
    });
});
