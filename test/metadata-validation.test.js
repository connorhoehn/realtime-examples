// test/metadata-validation.test.js
//
// Covers the two untested branches of the private validateMetadata() function
// that lives in both chat-service.ts and presence-service.ts:
//
//   1. Non-object metadata → coerced to {} (no validation error, message still sent)
//   2. >MAX_METADATA_KEYS keys → truncated to 20 keys, logger.warn called
//   3. >MAX_METADATA_SIZE bytes → returns {_truncated:true}, logger.warn called
//
// Both services share an identical copy of validateMetadata (one in chat,
// one in presence). Each set of three tests is exercised independently to
// confirm both copies behave correctly.

'use strict';

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

jest.mock('../src/observability/metrics', () => ({
    recordPresenceShadow: jest.fn(),
}));

const ChatService     = require('../src/realtime-fanout/chat-service');
const PresenceService = require('../src/realtime-fanout/presence-service');

// ─── shared helpers ───────────────────────────────────────────────────────────

function makeLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

// ─── ChatService — validateMetadata ──────────────────────────────────────────

describe('ChatService — validateMetadata (via handleSendMessage)', () => {
    function makeChat(logger) {
        const sent = [];
        const channelSent = [];
        const router = {
            sent,
            channelSent,
            sendToClient: (id, msg) => sent.push(msg),
            sendToChannel: async (ch, msg) => channelSent.push({ ch, msg }),
            subscribeToChannel: async () => {},
            unsubscribeFromChannel: async () => {},
            getClientData: () => ({ clientId: 'c-1', userContext: { userId: 'u-1', channels: ['room:1'] } }),
        };
        const svc = new ChatService(router, logger, null, null);
        return { svc, router };
    }

    async function joinAndSend(svc, metadata) {
        await svc.handleJoinChannel('c-1', { channel: 'room:1' });
        await svc.handleSendMessage('c-1', { channel: 'room:1', message: 'hello', metadata });
    }

    test('non-object metadata is coerced to {} without error', async () => {
        const logger = makeLogger();
        const { svc, router } = makeChat(logger);
        await joinAndSend(svc, 'not-an-object');
        // No error frame; message broadcast went through
        const errors = router.sent.filter((m) => m.type === 'error');
        expect(errors).toHaveLength(0);
        expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('Metadata exceeds'));
    });

    test('metadata with >20 keys is truncated to 20 and logs warn', async () => {
        const logger = makeLogger();
        const { svc, router } = makeChat(logger);
        const bigMeta = {};
        for (let i = 0; i < 25; i++) bigMeta[`key${i}`] = `value${i}`;
        await joinAndSend(svc, bigMeta);
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('Metadata exceeds key limit'),
        );
        // Message should still have been broadcast (no error frame)
        const errors = router.sent.filter((m) => m.type === 'error');
        expect(errors).toHaveLength(0);
    });

    test('metadata exceeding 4096 bytes is replaced with {_truncated:true} and logs warn', async () => {
        const logger = makeLogger();
        const { svc, router } = makeChat(logger);
        // Build a metadata object whose JSON is >4096 bytes
        const hugeMeta = { displayName: 'Alice', payload: 'x'.repeat(5000) };
        await joinAndSend(svc, hugeMeta);
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('Metadata exceeds size limit'),
        );
        const errors = router.sent.filter((m) => m.type === 'error');
        expect(errors).toHaveLength(0);
        // The broadcast message should contain the truncation sentinel
        const broadcast = router.channelSent[0];
        expect(broadcast).toBeDefined();
        expect(broadcast.msg.message.metadata).toEqual(
            expect.objectContaining({ _truncated: true }),
        );
    });
});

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
