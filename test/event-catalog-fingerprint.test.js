// test/event-catalog-fingerprint.test.js
//
// wave25-c: EC schema fingerprint map at startup + drift detection.
// Uses the _catalogFactory test seam — no real Redis required.

'use strict';

const { computeSchemaFingerprint } = require('@connorhoehn/event-catalog');
const { start } = require('../src/observability/event-catalog-setup');
const {
    ALL_DECLARATIONS,
    WS_FRAME_DECLARATIONS,
} = require('../src/observability/gateway-event-declarations');

function makeLogger() {
    return {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    };
}

/**
 * Build a minimal FakeCatalog constructor with optional overrides for
 * getSchemaFingerprint (used by drift check tests).
 */
function makeFakeCatalogCtor({ getSchemaFingerprintImpl } = {}) {
    const calls = { connect: 0, disconnect: 0, declare: [], getSchemaFingerprint: [] };
    function FakeCatalog(config) { this._config = config; }
    FakeCatalog.prototype.connect = async function () { calls.connect += 1; };
    FakeCatalog.prototype.disconnect = async function () { calls.disconnect += 1; };
    FakeCatalog.prototype.declare = async function (decl) { calls.declare.push(decl); };
    if (getSchemaFingerprintImpl) {
        FakeCatalog.prototype.getSchemaFingerprint = async function (name) {
            calls.getSchemaFingerprint.push(name);
            return getSchemaFingerprintImpl(name);
        };
    }
    return { FakeCatalog, calls };
}

// ---------------------------------------------------------------------------
// computeSchemaFingerprint unit tests
// ---------------------------------------------------------------------------

describe('computeSchemaFingerprint (EC export)', () => {
    const schemaA = { type: 'object', properties: { x: { type: 'string' } } };
    const schemaB = { type: 'object', properties: { y: { type: 'number' } } };

    test('returns a non-empty string', () => {
        const fp = computeSchemaFingerprint(schemaA);
        expect(typeof fp).toBe('string');
        expect(fp.length).toBeGreaterThan(0);
    });

    test('is deterministic — same schema yields same fingerprint', () => {
        expect(computeSchemaFingerprint(schemaA)).toBe(computeSchemaFingerprint(schemaA));
    });

    test('is collision-resistant — different schemas yield different fingerprints', () => {
        expect(computeSchemaFingerprint(schemaA)).not.toBe(computeSchemaFingerprint(schemaB));
    });

    test('property order does not affect the fingerprint (stable serialisation)', () => {
        const s1 = { b: 2, a: 1 };
        const s2 = { a: 1, b: 2 };
        expect(computeSchemaFingerprint(s1)).toBe(computeSchemaFingerprint(s2));
    });
});

// ---------------------------------------------------------------------------
// startup fingerprint map
// ---------------------------------------------------------------------------

describe('event-catalog-setup: fingerprintMap at startup', () => {
    test('returns empty Map when redisUrl is absent', async () => {
        const { fingerprintMap } = await start({ redisUrl: '', logger: makeLogger() });
        expect(fingerprintMap).toBeInstanceOf(Map);
        expect(fingerprintMap.size).toBe(0);
    });

    test('returns empty Map when connect fails', async () => {
        function FailCatalog() {}
        FailCatalog.prototype.connect = async () => { throw new Error('no-redis'); };
        FailCatalog.prototype.disconnect = async () => {};
        FailCatalog.prototype.declare = async () => {};
        const { fingerprintMap } = await start({
            redisUrl: 'redis://x',
            logger: makeLogger(),
            _catalogFactory: FailCatalog,
        });
        expect(fingerprintMap.size).toBe(0);
    });

    test('builds a fingerprint entry for every declaration that has a schema', async () => {
        const { FakeCatalog } = makeFakeCatalogCtor();
        const { fingerprintMap } = await start({
            redisUrl: 'redis://localhost:6379',
            logger: makeLogger(),
            _catalogFactory: FakeCatalog,
        });

        expect(fingerprintMap).toBeInstanceOf(Map);

        // Every declaration with both a name and a schema should have an entry.
        const expectedCount = ALL_DECLARATIONS.filter(
            (d) => d && typeof d.name === 'string' && d.schema,
        ).length;
        expect(fingerprintMap.size).toBe(expectedCount);
    });

    test('fingerprint values are non-empty strings', async () => {
        const { FakeCatalog } = makeFakeCatalogCtor();
        const { fingerprintMap } = await start({
            redisUrl: 'redis://localhost:6379',
            logger: makeLogger(),
            _catalogFactory: FakeCatalog,
        });

        for (const [, fp] of fingerprintMap) {
            expect(typeof fp).toBe('string');
            expect(fp.length).toBeGreaterThan(0);
        }
    });

    test('startup log includes fingerprint map summary', async () => {
        const logger = makeLogger();
        const { FakeCatalog } = makeFakeCatalogCtor();
        await start({
            redisUrl: 'redis://localhost:6379',
            logger,
            _catalogFactory: FakeCatalog,
        });

        const infoCall = logger.info.mock.calls.find(
            (args) => typeof args[0] === 'string' && args[0].includes('fingerprint map built'),
        );
        expect(infoCall).toBeDefined();
        expect(infoCall[0]).toMatch(/fingerprint map built \(\d+ unique schemas\)/);
        expect(infoCall[1]).toMatchObject({ fingerprintCount: expect.any(Number) });
    });

    test('shutdown clears drift timer without throwing', async () => {
        const { FakeCatalog } = makeFakeCatalogCtor();
        const { shutdown } = await start({
            redisUrl: 'redis://localhost:6379',
            registryUrl: 'http://catalog:3010',
            logger: makeLogger(),
            _catalogFactory: FakeCatalog,
        });
        // Should complete without error even with a registryUrl (which arms the timer).
        await expect(shutdown()).resolves.toBeUndefined();
    });
});

// ---------------------------------------------------------------------------
// drift check
// ---------------------------------------------------------------------------

describe('event-catalog-setup: drift detection', () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    test('logs a warning when remote fingerprint differs from local', async () => {
        const logger = makeLogger();

        // Build local fingerprint for 'chat' so we can tamper with the remote.
        const chatDecl = WS_FRAME_DECLARATIONS.find((d) => d.name === 'chat');
        const localChatFp = computeSchemaFingerprint(chatDecl.schema);
        const remoteChatFp = 'aaaa0000' + localChatFp.slice(8); // deliberately different

        const { FakeCatalog } = makeFakeCatalogCtor({
            getSchemaFingerprintImpl: (name) => (name === 'chat' ? remoteChatFp : localChatFp),
        });

        const { shutdown } = await start({
            redisUrl: 'redis://localhost:6379',
            registryUrl: 'http://catalog:3010',
            logger,
            _catalogFactory: FakeCatalog,
        });

        // Advance time by 60 s to fire the drift interval.
        await jest.advanceTimersByTimeAsync(60_000);

        // At least one warn call should mention schema drift for 'chat'.
        const driftWarn = logger.warn.mock.calls.find(
            (args) => typeof args[0] === 'string' && args[0].includes('schema drift detected for chat'),
        );
        expect(driftWarn).toBeDefined();
        expect(driftWarn[1]).toMatchObject({
            eventName: 'chat',
            local: localChatFp,
            remote: remoteChatFp,
        });

        await shutdown();
    });

    test('does not warn when remote fingerprint matches local', async () => {
        const logger = makeLogger();

        // Return the correct local fingerprint for every event.
        const { FakeCatalog } = makeFakeCatalogCtor({
            getSchemaFingerprintImpl: (name) => {
                const decl = WS_FRAME_DECLARATIONS.find((d) => d.name === name);
                return decl ? computeSchemaFingerprint(decl.schema) : null;
            },
        });

        const { shutdown } = await start({
            redisUrl: 'redis://localhost:6379',
            registryUrl: 'http://catalog:3010',
            logger,
            _catalogFactory: FakeCatalog,
        });

        await jest.advanceTimersByTimeAsync(60_000);

        const driftWarn = logger.warn.mock.calls.find(
            (args) => typeof args[0] === 'string' && args[0].includes('schema drift detected'),
        );
        expect(driftWarn).toBeUndefined();

        await shutdown();
    });

    test('drift check does not start when registryUrl is absent', async () => {
        const logger = makeLogger();
        const getSchemaFingerprintImpl = jest.fn().mockResolvedValue('irrelevant');
        const { FakeCatalog, calls } = makeFakeCatalogCtor({ getSchemaFingerprintImpl });

        const { shutdown } = await start({
            redisUrl: 'redis://localhost:6379',
            // no registryUrl
            logger,
            _catalogFactory: FakeCatalog,
        });

        await jest.advanceTimersByTimeAsync(60_000);
        expect(calls.getSchemaFingerprint).toHaveLength(0);

        await shutdown();
    });

    test('drift check is silenced after shutdown', async () => {
        const logger = makeLogger();
        const warnSpy = jest.spyOn(logger, 'warn');

        const { FakeCatalog } = makeFakeCatalogCtor({
            getSchemaFingerprintImpl: () => 'changed-fingerprint',
        });

        const { shutdown } = await start({
            redisUrl: 'redis://localhost:6379',
            registryUrl: 'http://catalog:3010',
            logger,
            _catalogFactory: FakeCatalog,
        });

        await shutdown();

        // After shutdown the timer is cleared; advancing time should not fire it.
        const warnCountAfterShutdown = warnSpy.mock.calls.filter(
            (args) => typeof args[0] === 'string' && args[0].includes('schema drift'),
        ).length;

        await jest.advanceTimersByTimeAsync(120_000);

        const warnCountAfterAdvance = warnSpy.mock.calls.filter(
            (args) => typeof args[0] === 'string' && args[0].includes('schema drift'),
        ).length;

        expect(warnCountAfterAdvance).toBe(warnCountAfterShutdown);
    });
});
