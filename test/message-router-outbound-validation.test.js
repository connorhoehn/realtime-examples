// test/message-router-outbound-validation.test.js
//
// wave20-c1: unit tests for outbound signal payload validation against
// EventDeclaration schemas pre-loaded at attachEventCatalog() time.
//
// Covers:
//   1. Valid chat message payload passes without warn log
//   2. Invalid payload (missing required field) triggers warn in warn-mode
//   3. Invalid payload throws in strict-mode (WSG_CATALOG_VALIDATION=strict)
//   4. Unknown event type skips payload validation (no schema found)
//   5. Declaration without schema skips validation gracefully
//   6. No catalog attached → sendToChannel bypasses validation entirely
//   7. _payloadValidationMetrics tracks checks/ok/warned/thrown/schemaNotFound
//   8. Validator infrastructure error is absorbed (never breaks sendToChannel)

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeNodeManager() {
    const channelToClients = new Map();
    return {
        nodeId: 'node-outbound-val-1',
        channelToClients,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
        getNodesForChannel: jest.fn().mockResolvedValue([]),
    };
}

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(0);
    return ee;
}

function makeRouter(loggerOverride) {
    const logger = loggerOverride || {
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

/**
 * Build a catalog mock that exposes a registry with:
 *   - list()        → returns all declared entries
 *   - get(name)     → returns entry or undefined
 *   - validate(…)   → mock (not exercised in outbound-payload path)
 *
 * Declared events:
 *   'ws.chat.message'  — schema requires { type, action, channel, message }
 *   'no-schema-event'  — schema is empty {}
 */
function makeCatalogMock() {
    // Schema with required fields: type, action, channel, message
    const chatMessageSchema = {
        type: 'object',
        properties: {
            type: { type: 'string' },
            action: { type: 'string' },
            channel: { type: 'string' },
            message: { type: 'object' },
        },
        required: ['type', 'action', 'channel', 'message'],
        additionalProperties: true,
    };

    const declarations = [
        { name: 'ws.chat.message', schema: chatMessageSchema },
        { name: 'no-schema-event', schema: {} },  // empty schema → skipped in pre-load
    ];

    const validateFn = jest.fn(() => ({ valid: true }));
    const getFn = jest.fn((name) => declarations.find(d => d.name === name));
    const listFn = jest.fn(() => declarations);

    const registry = { list: listFn, get: getFn, validate: validateFn };
    const catalog = { getRegistry: jest.fn(() => registry) };
    return { catalog, registry, validateFn, chatMessageSchema };
}

// ---------------------------------------------------------------------------
// Tests: _validatePayloadAgainstDeclaration (unit-level)
// ---------------------------------------------------------------------------

describe('MessageRouter — _validatePayloadAgainstDeclaration (wave20-c1)', () => {
    let originalEnv;
    beforeEach(() => {
        originalEnv = process.env.WSG_CATALOG_VALIDATION;
    });
    afterEach(() => {
        if (originalEnv === undefined) delete process.env.WSG_CATALOG_VALIDATION;
        else process.env.WSG_CATALOG_VALIDATION = originalEnv;
    });

    test('1. valid chat message payload passes without warn log', () => {
        process.env.WSG_CATALOG_VALIDATION = 'warn';
        const { router, logger } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);

        // ws.chat.message schema requires type, action, channel, message
        const validFrame = {
            type: 'ws.chat.message',
            action: 'message',
            channel: 'room:123',
            message: { text: 'hello' },
        };

        router._validatePayloadAgainstDeclaration('ws.chat.message', validFrame);

        const warnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('payload failed schema validation'),
        );
        expect(warnCalls).toHaveLength(0);
        expect(router._payloadValidationMetrics.ok).toBe(1);
        expect(router._payloadValidationMetrics.warned).toBe(0);
    });

    test('2. invalid payload (missing required field) triggers warn in warn-mode', () => {
        process.env.WSG_CATALOG_VALIDATION = 'warn';
        const { router, logger } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);

        // Missing 'message' field which is required
        const invalidFrame = {
            type: 'ws.chat.message',
            action: 'message',
            channel: 'room:123',
            // message field omitted
        };

        expect(() => router._validatePayloadAgainstDeclaration('ws.chat.message', invalidFrame))
            .not.toThrow();

        const warnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('Outbound signal payload failed schema validation'),
        );
        expect(warnCalls).toHaveLength(1);
        expect(warnCalls[0][1]).toHaveProperty('eventType', 'ws.chat.message');
        expect(warnCalls[0][1]).toHaveProperty('errors');
        expect(router._payloadValidationMetrics.warned).toBe(1);
    });

    test('3. invalid payload throws in strict-mode', () => {
        const { router } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);
        router._catalogValidationMode = 'strict';

        // Missing 'message' field
        const invalidFrame = {
            type: 'ws.chat.message',
            action: 'message',
            channel: 'room:123',
        };

        expect(() => router._validatePayloadAgainstDeclaration('ws.chat.message', invalidFrame))
            .toThrow(/outbound payload validation failed for "ws.chat.message"/);

        expect(router._payloadValidationMetrics.thrown).toBe(1);
        expect(router._payloadValidationMetrics.warned).toBe(0);
    });

    test('4. unknown event type skips validation (no schema found)', () => {
        const { router, logger } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);

        router._validatePayloadAgainstDeclaration('completely.unknown.event', { type: 'completely.unknown.event' });

        const warnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('payload failed schema validation'),
        );
        expect(warnCalls).toHaveLength(0);
        // schemaNotFound should be incremented
        expect(router._payloadValidationMetrics.schemaNotFound).toBe(1);
        expect(router._payloadValidationMetrics.checks).toBe(0);
    });

    test('5. declaration without schema (empty {}) skips validation gracefully', () => {
        const { router, logger } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);

        // 'no-schema-event' was declared with schema: {} → not pre-loaded
        router._validatePayloadAgainstDeclaration('no-schema-event', { type: 'no-schema-event' });

        const warnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('payload failed schema validation'),
        );
        expect(warnCalls).toHaveLength(0);
        // The empty schema is not loaded into _declarationSchemas, so schemaNotFound
        expect(router._payloadValidationMetrics.schemaNotFound).toBe(1);
        expect(router._payloadValidationMetrics.checks).toBe(0);
    });

    test('8. validator infrastructure error is absorbed without throw', () => {
        const { router, logger } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);

        // Inject a broken validator
        router._payloadValidator = {
            validate: jest.fn(() => { throw new Error('ajv exploded'); }),
        };

        // Should NOT throw even with a broken validator
        expect(() => router._validatePayloadAgainstDeclaration('ws.chat.message', { type: 'ws.chat.message' }))
            .not.toThrow();

        const warnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('payload failed schema validation'),
        );
        expect(warnCalls).toHaveLength(0);
    });
});

// ---------------------------------------------------------------------------
// Tests: _declarationSchemas pre-loading at attachEventCatalog time
// ---------------------------------------------------------------------------

describe('MessageRouter — declaration schema pre-loading (wave20-c1)', () => {
    test('pre-loads schemas from all declared events with non-empty schema', () => {
        const { router } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);

        // ws.chat.message has a non-empty schema
        expect(router._declarationSchemas.has('ws.chat.message')).toBe(true);
        expect(router._declarationSchemas.get('ws.chat.message')).toHaveProperty('required');
    });

    test('skips declarations with empty schema ({})', () => {
        const { router } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);

        // no-schema-event has schema: {} → should NOT be pre-loaded
        expect(router._declarationSchemas.has('no-schema-event')).toBe(false);
    });

    test('pre-loading is idempotent (catalog re-attach)', () => {
        const { router } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);
        // A second attach of the same instance is a no-op
        router.attachEventCatalog(catalog);
        // Schema map should still be valid
        expect(router._declarationSchemas.has('ws.chat.message')).toBe(true);
    });

    test('_payloadValidationMetrics initializes with zero counts', () => {
        const { router } = makeRouter();
        expect(router._payloadValidationMetrics).toEqual({
            checks: 0,
            schemaNotFound: 0,
            ok: 0,
            warned: 0,
            thrown: 0,
        });
    });
});

// ---------------------------------------------------------------------------
// Tests: sendToChannel integration
// ---------------------------------------------------------------------------

describe('MessageRouter — sendToChannel outbound payload validation (wave20-c1)', () => {
    let originalEnv;
    beforeEach(() => {
        originalEnv = process.env.WSG_CATALOG_VALIDATION;
    });
    afterEach(() => {
        if (originalEnv === undefined) delete process.env.WSG_CATALOG_VALIDATION;
        else process.env.WSG_CATALOG_VALIDATION = originalEnv;
    });

    test('6. no catalog attached → sendToChannel bypasses payload validation', async () => {
        const { router, logger } = makeRouter();
        // No catalog attached

        // Should not throw or warn
        await expect(
            router.sendToChannel('test:channel', { type: 'ws.chat.message', action: 'message', channel: 'test:channel', message: {} }),
        ).resolves.not.toThrow();

        const warnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('payload failed schema validation'),
        );
        expect(warnCalls).toHaveLength(0);
    });

    test('valid outbound frame passes through without warn (warn-mode)', async () => {
        process.env.WSG_CATALOG_VALIDATION = 'warn';
        const { router, logger } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);

        const validFrame = {
            type: 'ws.chat.message',
            action: 'message',
            channel: 'room:123',
            message: { text: 'hello' },
        };

        await expect(router.sendToChannel('room:123', validFrame)).resolves.not.toThrow();

        const warnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('Outbound signal payload failed schema validation'),
        );
        expect(warnCalls).toHaveLength(0);
    });

    test('invalid outbound frame warns but does not throw (warn-mode)', async () => {
        process.env.WSG_CATALOG_VALIDATION = 'warn';
        const { router, logger } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);

        // Missing required 'message' field for ws.chat.message
        const invalidFrame = {
            type: 'ws.chat.message',
            action: 'message',
            channel: 'room:123',
            // message: omitted
        };

        await expect(router.sendToChannel('room:123', invalidFrame)).resolves.not.toThrow();

        const warnCalls = logger.warn.mock.calls.filter(
            ([msg]) => typeof msg === 'string' && msg.includes('Outbound signal payload failed schema validation'),
        );
        expect(warnCalls).toHaveLength(1);
    });

    test('invalid outbound frame throws in strict-mode', async () => {
        process.env.WSG_CATALOG_VALIDATION = 'strict';
        const { router } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);

        // ws.chat.message schema requires type, action, channel, message —
        // the registry mock validate() returns valid:true but payload validator
        // checks the actual schema. Set mode to strict after attach.
        router._catalogValidationMode = 'strict';

        const invalidFrame = {
            type: 'ws.chat.message',
            action: 'message',
            // channel + message omitted
        };

        await expect(
            router.sendToChannel('room:123', invalidFrame),
        ).rejects.toThrow(/outbound payload validation failed for "ws.chat.message"/);
    });

    test('7. _payloadValidationMetrics tracked across sendToChannel calls', async () => {
        process.env.WSG_CATALOG_VALIDATION = 'warn';
        const { router } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);

        // Call 1: valid
        await router.sendToChannel('ch', {
            type: 'ws.chat.message',
            action: 'message',
            channel: 'ch',
            message: {},
        });
        // Call 2: invalid (warn)
        await router.sendToChannel('ch', {
            type: 'ws.chat.message',
            // missing required fields
        });
        // Call 3: unknown type → schemaNotFound
        await router.sendToChannel('ch', { type: 'some.unknown.event' });

        expect(router._payloadValidationMetrics.ok).toBe(1);
        expect(router._payloadValidationMetrics.warned).toBe(1);
        expect(router._payloadValidationMetrics.schemaNotFound).toBeGreaterThanOrEqual(1);
    });
});
