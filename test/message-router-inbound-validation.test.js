// test/message-router-inbound-validation.test.js
//
// wave19-b2: unit tests for inbound WS frame warn-mode schema validation.
//
// Covers:
//   - Valid channel_message envelope does NOT trigger a warn log.
//   - Invalid channel_message envelope (missing required field) DOES trigger warn.
//   - Non-channel_message frames (service/action client frames) are skipped.
//   - Control frames (ping/pong/auth) that lack type:'channel_message' are skipped.

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeNodeManager() {
    return {
        nodeId: 'node-inbound-val-1',
        channelToClients: new Map(),
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
    };
}

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(0);
    return ee;
}

/** Build a router with a spy-based logger so we can assert warn calls. */
function makeRouter() {
    const logger = {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    };
    const nodeManager = makeNodeManager();
    const pub = makeRedis();
    const sub = makeRedis();
    const router = new MessageRouter(nodeManager, pub, sub, logger);
    return { router, logger };
}

// A fully valid channel_message envelope as inbound payload.
// (Clients would never normally send this shape — it's the Redis pub/sub
// format. The validation guards against envelope injection attacks.)
// All required fields per channelMessageEnvelopeSchema:
//   type, channel, message (with type+channel+payload+timestamp), excludeClientId,
//   fromNode, seq, timestamp
function makeValidChannelMessage() {
    const ts = new Date().toISOString();
    return {
        type: 'channel_message',
        channel: 'test:channel',
        message: {
            type: 'chat',
            channel: 'test:channel',
            payload: {},
            timestamp: ts,
        },
        excludeClientId: null,
        fromNode: 'node-a',
        targetNodes: ['node-b'],
        seq: 1,
        timestamp: ts,
    };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('MessageRouter — inbound frame schema validation (wave19-b2)', () => {
    test('valid channel_message frame does NOT trigger a warn log', async () => {
        const { router, logger } = makeRouter();
        const rawMessage = JSON.stringify(makeValidChannelMessage());

        // validateAndRateLimit will fail later at validateStructure (missing
        // service/action) — we only care that no schema-validation warn fired.
        await router.validateAndRateLimit('client-1', rawMessage);

        // No warn about schema validation should have been emitted.
        const schemaWarnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('Inbound frame failed schema validation'),
        );
        expect(schemaWarnCalls).toHaveLength(0);
    });

    test('invalid channel_message frame (missing channel) triggers warn log', async () => {
        const { router, logger } = makeRouter();
        // omit 'channel' which is required by channelMessageEnvelopeSchema
        const invalidMsg = {
            type: 'channel_message',
            // channel is omitted
            message: { type: 'chat' },
            fromNode: 'node-a',
            targetNodes: ['node-b'],
            seq: 1,
            timestamp: new Date().toISOString(),
        };
        const rawMessage = JSON.stringify(invalidMsg);

        await router.validateAndRateLimit('client-1', rawMessage);

        const schemaWarnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('Inbound frame failed schema validation'),
        );
        expect(schemaWarnCalls).toHaveLength(1);
        // Confirm it carries the errors details
        expect(schemaWarnCalls[0][1]).toHaveProperty('errors');
        expect(schemaWarnCalls[0][1]).toHaveProperty('frameType', 'channel_message');
    });

    test('client service/action frames (no type field) skip inbound validation', async () => {
        const { router, logger } = makeRouter();
        // A normal inbound client message — has service+action, not type:'channel_message'
        const clientFrame = { service: 'chat', action: 'join', channelId: 'my-channel' };
        const rawMessage = JSON.stringify(clientFrame);

        // This is a valid client frame and should pass validateAndRateLimit
        await router.validateAndRateLimit('client-1', rawMessage);

        const schemaWarnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('Inbound frame failed schema validation'),
        );
        expect(schemaWarnCalls).toHaveLength(0);
    });

    test('frames with non-channel_message type are skipped by inbound validation', async () => {
        const { router, logger } = makeRouter();
        // A ping-like frame with a different type
        const pingFrame = { type: 'ping', ts: Date.now() };
        const rawMessage = JSON.stringify(pingFrame);

        await router.validateAndRateLimit('client-1', rawMessage);

        const schemaWarnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('Inbound frame failed schema validation'),
        );
        expect(schemaWarnCalls).toHaveLength(0);
    });

    test('invalid channel_message does NOT throw (warn-mode only)', async () => {
        const { router } = makeRouter();
        const invalidMsg = JSON.stringify({ type: 'channel_message' }); // empty envelope

        // Must not throw even with a completely empty channel_message
        await expect(
            router.validateAndRateLimit('client-1', invalidMsg),
        ).resolves.not.toThrow();
    });
});
