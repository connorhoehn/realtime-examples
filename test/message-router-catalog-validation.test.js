// test/message-router-catalog-validation.test.js
//
// Minimum-viable tests for wave4-gw-6: EventCatalog validation wiring in
// MessageRouter. These tests exercise attachEventCatalog(),
// _resolveCatalogValidationMode(), and the validation path in sendToChannel().
//
// All tests use a minimal mock catalog so no real EventCatalog/Redis is needed.

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

// ---------------------------------------------------------------------------
// Test infrastructure
// ---------------------------------------------------------------------------

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeNodeManager() {
    const channelToClients = new Map();
    return {
        nodeId: 'node-test-cat-1',
        channelToClients,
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

function makeRouter() {
    const nodeManager = makeNodeManager();
    const pub = makeRedis();
    const sub = makeRedis();
    const logger = new NoopLogger();
    const router = new MessageRouter(nodeManager, pub, sub, logger);
    return { router, nodeManager };
}

/**
 * Build a minimal catalog mock compatible with the registry API:
 *   - registry.list()         returns declared entries
 *   - registry.get(name)      returns entry or undefined
 *   - registry.validate(name, payload)  returns { valid, errors }
 *
 * Declared event: 'foo.bar'
 *   valid when payload.ok === true
 *   invalid otherwise, errors: [{ message: 'mock error' }]
 */
function makeCatalogMock() {
    const validateFn = jest.fn((name, msg) => {
        if (msg && msg.ok === true) return { valid: true };
        return { valid: false, errors: [{ message: 'mock error' }] };
    });
    const getFn = jest.fn((name) => name === 'foo.bar' ? { name: 'foo.bar' } : undefined);
    const listFn = jest.fn(() => [{ name: 'foo.bar' }]);

    const registry = { list: listFn, get: getFn, validate: validateFn };
    const catalog = { getRegistry: jest.fn(() => registry) };
    return { catalog, registry, validateFn, getFn, listFn };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('MessageRouter — attachEventCatalog', () => {
    test('accepts a valid catalog and sets _eventCatalog', () => {
        const { router } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);
        expect(router._eventCatalog).toBe(catalog);
    });

    test('is idempotent: re-attaching same instance is no-op', () => {
        const { router } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);
        router.attachEventCatalog(catalog);
        // getRegistry called once for snapshot (second call short-circuits)
        expect(catalog.getRegistry).toHaveBeenCalledTimes(1);
    });

    test('rejects null catalog gracefully', () => {
        const { router } = makeRouter();
        expect(() => router.attachEventCatalog(null)).not.toThrow();
        expect(router._eventCatalog).toBeNull();
    });

    test('rejects catalog without getRegistry gracefully', () => {
        const { router } = makeRouter();
        expect(() => router.attachEventCatalog({ notGetRegistry: true })).not.toThrow();
        expect(router._eventCatalog).toBeNull();
    });

    test('snapshots declared event names via registry.list()', () => {
        const { router } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);
        expect(router._catalogDeclaredEvents).toBeInstanceOf(Set);
        expect(router._catalogDeclaredEvents.has('foo.bar')).toBe(true);
    });
});

describe('MessageRouter — _resolveCatalogValidationMode', () => {
    let originalEnv;
    beforeEach(() => { originalEnv = process.env.WSG_CATALOG_VALIDATION; });
    afterEach(() => {
        if (originalEnv === undefined) delete process.env.WSG_CATALOG_VALIDATION;
        else process.env.WSG_CATALOG_VALIDATION = originalEnv;
    });

    test('defaults to warn when env var not set', () => {
        delete process.env.WSG_CATALOG_VALIDATION;
        const { router } = makeRouter();
        expect(router._resolveCatalogValidationMode()).toBe('warn');
    });

    test('returns off when env var is "off"', () => {
        process.env.WSG_CATALOG_VALIDATION = 'off';
        const { router } = makeRouter();
        expect(router._resolveCatalogValidationMode()).toBe('off');
    });

    test('returns off when env var is "false"', () => {
        process.env.WSG_CATALOG_VALIDATION = 'false';
        const { router } = makeRouter();
        expect(router._resolveCatalogValidationMode()).toBe('off');
    });

    test('returns off when env var is "0"', () => {
        process.env.WSG_CATALOG_VALIDATION = '0';
        const { router } = makeRouter();
        expect(router._resolveCatalogValidationMode()).toBe('off');
    });

    test('returns strict when env var is "strict"', () => {
        process.env.WSG_CATALOG_VALIDATION = 'strict';
        const { router } = makeRouter();
        expect(router._resolveCatalogValidationMode()).toBe('strict');
    });

    test('returns warn for unrecognized values', () => {
        process.env.WSG_CATALOG_VALIDATION = 'banana';
        const { router } = makeRouter();
        expect(router._resolveCatalogValidationMode()).toBe('warn');
    });
});

describe('MessageRouter — _validateFrameAgainstCatalog', () => {
    let originalEnv;
    beforeEach(() => { originalEnv = process.env.WSG_CATALOG_VALIDATION; });
    afterEach(() => {
        if (originalEnv === undefined) delete process.env.WSG_CATALOG_VALIDATION;
        else process.env.WSG_CATALOG_VALIDATION = originalEnv;
    });

    test('mode=off: validate is never called even when catalog attached', () => {
        process.env.WSG_CATALOG_VALIDATION = 'off';
        const { router } = makeRouter();
        const { catalog, validateFn } = makeCatalogMock();
        router.attachEventCatalog(catalog);
        // force mode to off (attachEventCatalog read env at attach time)
        router._catalogValidationMode = 'off';
        router._validateFrameAgainstCatalog('ch', { type: 'foo.bar' });
        expect(validateFn).not.toHaveBeenCalled();
    });

    test('no catalog: _validateFrameAgainstCatalog returns without error', () => {
        const { router } = makeRouter();
        expect(() => router._validateFrameAgainstCatalog('ch', { type: 'foo.bar' })).not.toThrow();
    });

    test('undeclared event-name: validate not called (skipped)', () => {
        const { router } = makeRouter();
        const { catalog, validateFn } = makeCatalogMock();
        router.attachEventCatalog(catalog);
        // 'unknown.event' is not in declared set
        router._validateFrameAgainstCatalog('ch', { type: 'unknown.event' });
        expect(validateFn).not.toHaveBeenCalled();
        expect(router._catalogValidationMetrics.misses).toBe(1);
    });

    test('declared + valid payload: increments ok counter', () => {
        const { router } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);
        router._validateFrameAgainstCatalog('ch', { type: 'foo.bar', ok: true });
        expect(router._catalogValidationMetrics.ok).toBe(1);
        expect(router._catalogValidationMetrics.warned).toBe(0);
        expect(router._catalogValidationMetrics.thrown).toBe(0);
    });

    test('mode=warn: invalid payload logs and does NOT throw', () => {
        process.env.WSG_CATALOG_VALIDATION = 'warn';
        const { router } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);
        // ok is false → validate returns invalid
        expect(() => router._validateFrameAgainstCatalog('ch', { type: 'foo.bar', ok: false }))
            .not.toThrow();
        expect(router._catalogValidationMetrics.warned).toBe(1);
        expect(router._catalogValidationMetrics.thrown).toBe(0);
    });

    test('mode=strict: invalid payload throws', () => {
        const { router } = makeRouter();
        const { catalog } = makeCatalogMock();
        router.attachEventCatalog(catalog);
        router._catalogValidationMode = 'strict';
        expect(() => router._validateFrameAgainstCatalog('ch', { type: 'foo.bar', ok: false }))
            .toThrow(/catalog validation failed/);
        expect(router._catalogValidationMetrics.thrown).toBe(1);
        expect(router._catalogValidationMetrics.warned).toBe(0);
    });

    test('message without type field is skipped', () => {
        const { router } = makeRouter();
        const { catalog, validateFn } = makeCatalogMock();
        router.attachEventCatalog(catalog);
        router._validateFrameAgainstCatalog('ch', { noType: true });
        expect(validateFn).not.toHaveBeenCalled();
    });

    test('validate infrastructure throws: error is absorbed, no throw from _validate', () => {
        const { router } = makeRouter();
        const { catalog, registry } = makeCatalogMock();
        registry.validate = jest.fn(() => { throw new Error('ajv exploded'); });
        router.attachEventCatalog(catalog);
        expect(() => router._validateFrameAgainstCatalog('ch', { type: 'foo.bar', ok: true }))
            .not.toThrow();
    });
});
