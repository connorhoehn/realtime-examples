// test/event-catalog-setup.test.js
//
// Coverage for the Phase 56.5 EventCatalog setup helper.
// Uses the `_catalogFactory` test seam to avoid actually connecting to Redis.

'use strict';

const { start, resolveRedisUrl } = require('../src/observability/event-catalog-setup');
const {
    GATEWAY_EVENT_DECLARATIONS,
    IMPORTED_PIPELINE_DECLARATIONS,
    IMPORTED_GATEWAY_SIGNAL_DECLARATIONS,
    ALL_DECLARATIONS,
} = require('../src/observability/gateway-event-declarations');

function makeLogger() {
    return {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    };
}

function makeFakeCatalogCtor() {
    const calls = {
        construct: 0,
        connect: 0,
        disconnect: 0,
        declare: [],
    };
    let lastConfig = null;
    function FakeCatalog(config) {
        calls.construct += 1;
        lastConfig = config;
    }
    FakeCatalog.prototype.connect = async function () { calls.connect += 1; };
    FakeCatalog.prototype.disconnect = async function () { calls.disconnect += 1; };
    FakeCatalog.prototype.declare = async function (decl) { calls.declare.push(decl); };
    return { FakeCatalog, calls, getLastConfig: () => lastConfig };
}

describe('event-catalog-setup.start', () => {
    test('returns no-op when redisUrl is empty', async () => {
        const logger = makeLogger();
        const { catalog, shutdown } = await start({ redisUrl: '', logger });
        expect(catalog).toBeNull();
        await shutdown(); // must not throw
        expect(logger.info).toHaveBeenCalledWith(
            expect.stringContaining('no REDIS URL'),
        );
    });

    test('constructs catalog, connects, declares all events, returns shutdown', async () => {
        const logger = makeLogger();
        const { FakeCatalog, calls, getLastConfig } = makeFakeCatalogCtor();
        const { catalog, shutdown } = await start({
            redisUrl: 'redis://localhost:6379',
            registryUrl: 'http://catalog:3010',
            logger,
            _catalogFactory: FakeCatalog,
        });

        expect(catalog).toBeInstanceOf(FakeCatalog);
        expect(calls.construct).toBe(1);
        expect(calls.connect).toBe(1);
        // wave19-b1: declare-all now spans gateway-owned + pipeline + gateway-signal decls
        expect(calls.declare).toHaveLength(ALL_DECLARATIONS.length);
        expect(calls.declare.length).toBe(
            GATEWAY_EVENT_DECLARATIONS.length
            + IMPORTED_PIPELINE_DECLARATIONS.length
            + IMPORTED_GATEWAY_SIGNAL_DECLARATIONS.length,
        );
        const cfg = getLastConfig();
        expect(cfg.redis.url).toBe('redis://localhost:6379');
        expect(cfg.registryUrl).toBe('http://catalog:3010');
        expect(cfg.serviceName).toBe('websocket-gateway');

        await shutdown();
        expect(calls.disconnect).toBe(1);
    });

    test('connect failure does not throw; declare is skipped', async () => {
        const logger = makeLogger();
        function FailingCatalog() {}
        FailingCatalog.prototype.connect = async () => { throw new Error('boom'); };
        FailingCatalog.prototype.disconnect = async () => {};
        FailingCatalog.prototype.declare = jest.fn();
        const { catalog, shutdown } = await start({
            redisUrl: 'redis://x',
            logger,
            _catalogFactory: FailingCatalog,
        });
        expect(catalog).toBeInstanceOf(FailingCatalog);
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('connect failed'),
            expect.objectContaining({ error: 'boom' }),
        );
        await shutdown(); // no-op when connect failed
    });

    test('declare failure is logged but not thrown', async () => {
        const logger = makeLogger();
        function Catalog() {}
        Catalog.prototype.connect = async () => {};
        Catalog.prototype.disconnect = async () => {};
        let calledOnce = false;
        Catalog.prototype.declare = async () => {
            if (!calledOnce) { calledOnce = true; throw new Error('compat-broken'); }
        };
        await start({
            redisUrl: 'redis://x',
            logger,
            _catalogFactory: Catalog,
        });
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('declareGatewayEvents failed'),
            expect.objectContaining({ error: 'compat-broken' }),
        );
    });
});

describe('resolveRedisUrl', () => {
    test('honors REDIS_URL when set', () => {
        expect(resolveRedisUrl({ REDIS_URL: 'redis://override:1' })).toBe('redis://override:1');
    });
    test('builds from REDIS_ENDPOINT + REDIS_PORT', () => {
        expect(resolveRedisUrl({ REDIS_ENDPOINT: 'h', REDIS_PORT: '6400' })).toBe('redis://h:6400');
    });
    test('falls back to defaults', () => {
        expect(resolveRedisUrl({})).toBe('redis://redis:6379');
    });
});
