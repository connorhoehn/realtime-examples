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
        expect(cfg.serviceName).toBe('realtime-examples');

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

// ── missing-logger guard ──────────────────────────────────────────────────────
describe('event-catalog-setup.start — missing logger guard', () => {
    test('throws when logger is null', async () => {
        await expect(start({ redisUrl: 'redis://x', logger: null }))
            .rejects.toThrow('logger with .info is required');
    });

    test('throws when logger is omitted entirely', async () => {
        await expect(start({ redisUrl: 'redis://x', logger: undefined }))
            .rejects.toThrow('logger with .info is required');
    });
});

// ── fingerprintMap ────────────────────────────────────────────────────────────
describe('event-catalog-setup.start — fingerprintMap', () => {
    test('returns a Map with entries for declarations that carry schemas', async () => {
        const { FakeCatalog } = makeFakeCatalogCtor();
        const { fingerprintMap, shutdown } = await start({
            redisUrl: 'redis://x',
            logger: makeLogger(),
            _catalogFactory: FakeCatalog,
        });
        expect(fingerprintMap).toBeInstanceOf(Map);
        // WS_FRAME_DECLARATIONS all have schemas → at least those must appear
        expect(fingerprintMap.size).toBeGreaterThan(0);
        // Keys are event names (strings), values are hex fingerprints
        for (const [name, fp] of fingerprintMap) {
            expect(typeof name).toBe('string');
            expect(typeof fp).toBe('string');
            expect(fp.length).toBeGreaterThan(0);
        }
        await shutdown();
    });

    test('fingerprintMap is returned even when connect fails', async () => {
        // connect failure returns early → map is empty (built before declare, after connect-fail)
        function FailingCatalog() {}
        FailingCatalog.prototype.connect = async () => { throw new Error('oops'); };
        FailingCatalog.prototype.disconnect = async () => {};
        FailingCatalog.prototype.declare = async () => {};
        const { fingerprintMap } = await start({
            redisUrl: 'redis://x',
            logger: makeLogger(),
            _catalogFactory: FailingCatalog,
        });
        // connect-fail path returns before building the map → empty Map
        expect(fingerprintMap).toBeInstanceOf(Map);
        expect(fingerprintMap.size).toBe(0);
    });
});

// ── drift detection timer ─────────────────────────────────────────────────────
describe('event-catalog-setup.start — drift detection timer', () => {
    let savedSetInterval;
    let savedClearInterval;

    beforeEach(() => {
        savedSetInterval = global.setInterval;
        savedClearInterval = global.clearInterval;
    });

    afterEach(() => {
        global.setInterval = savedSetInterval;
        global.clearInterval = savedClearInterval;
    });

    function makeConnectedCatalog(getSchemaFingerprint) {
        function Catalog() {}
        Catalog.prototype.connect = async () => {};
        Catalog.prototype.disconnect = async () => {};
        Catalog.prototype.declare = async () => {};
        if (getSchemaFingerprint) {
            Catalog.prototype.getSchemaFingerprint = getSchemaFingerprint;
        }
        return Catalog;
    }

    test('drift timer is NOT installed when registryUrl is absent', async () => {
        let setIntervalCalled = false;
        global.setInterval = () => { setIntervalCalled = true; return 1; };

        const { shutdown } = await start({
            redisUrl: 'redis://x',
            logger: makeLogger(),
            _catalogFactory: makeConnectedCatalog(async () => null),
        });
        expect(setIntervalCalled).toBe(false);
        await shutdown();
    });

    test('drift timer is NOT installed when catalog lacks getSchemaFingerprint', async () => {
        let setIntervalCalled = false;
        global.setInterval = () => { setIntervalCalled = true; return 1; };

        const CatalogNoFp = makeConnectedCatalog(null); // no getSchemaFingerprint
        const { shutdown } = await start({
            redisUrl: 'redis://x',
            registryUrl: 'http://catalog:3010',
            logger: makeLogger(),
            _catalogFactory: CatalogNoFp,
        });
        expect(setIntervalCalled).toBe(false);
        await shutdown();
    });

    test('does not log warn when getSchemaFingerprint returns null (remote unknown)', async () => {
        let capturedCb = null;
        global.setInterval = (cb) => { capturedCb = cb; return 42; };

        const logger = makeLogger();
        const { shutdown } = await start({
            redisUrl: 'redis://x',
            registryUrl: 'http://catalog:3010',
            logger,
            _catalogFactory: makeConnectedCatalog(async () => null),
        });

        expect(capturedCb).not.toBeNull();
        await capturedCb(); // manually fire the drift check
        expect(logger.warn).not.toHaveBeenCalledWith(
            expect.stringContaining('schema drift'),
            expect.anything(),
        );
        await shutdown();
    });

    test('logs warn when getSchemaFingerprint returns a different fingerprint', async () => {
        let capturedCb = null;
        global.setInterval = (cb) => { capturedCb = cb; return 42; };

        const logger = makeLogger();
        const { shutdown } = await start({
            redisUrl: 'redis://x',
            registryUrl: 'http://catalog:3010',
            logger,
            _catalogFactory: makeConnectedCatalog(async () => 'remote-different-fp'),
        });

        expect(capturedCb).not.toBeNull();
        await capturedCb();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('schema drift detected'),
            expect.objectContaining({ remote: 'remote-different-fp' }),
        );
        await shutdown();
    });

    test('shutdown() clears the drift timer', async () => {
        let capturedTimerId = null;
        global.setInterval = (cb) => { capturedTimerId = 77; return 77; };
        let clearedId = null;
        global.clearInterval = (id) => { clearedId = id; };

        const { shutdown } = await start({
            redisUrl: 'redis://x',
            registryUrl: 'http://catalog:3010',
            logger: makeLogger(),
            _catalogFactory: makeConnectedCatalog(async () => null),
        });

        expect(capturedTimerId).toBe(77);
        await shutdown();
        expect(clearedId).toBe(77);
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
