// test/default-writeback-driver.test.js
//
// Pins constructor defaults + push() round-trip for the dispatcher's
// safe-default driver. The registry test exercises the wire-up only;
// these tests cover the driver's own surface so regressions in the
// "no per-source driver registered" fallback path are caught by CI.

const { DefaultStubWriteBackDriver } = require('../src/sync/default-writeback-driver');

describe('DefaultStubWriteBackDriver constructor', () => {
    test('applies defaults when called with no opts', () => {
        const drv = new DefaultStubWriteBackDriver();
        expect(drv.kind).toBe('default-stub');
        expect(drv.logger).toBe(console);
        expect(drv.observed).toEqual([]);
    });

    test('opts.kind overrides the default kind', () => {
        const drv = new DefaultStubWriteBackDriver({ kind: 'custom-stub' });
        expect(drv.kind).toBe('custom-stub');
    });

    test('opts.logger overrides the default console', () => {
        const logger = { info: jest.fn() };
        const drv = new DefaultStubWriteBackDriver({ logger });
        expect(drv.logger).toBe(logger);
    });

    test('falls back to console when opts.logger is undefined', () => {
        const drv = new DefaultStubWriteBackDriver({ kind: 'k-only' });
        expect(drv.logger).toBe(console);
    });
});

describe('DefaultStubWriteBackDriver.push', () => {
    test('returns ack with a synthetic newRevision and records the change', async () => {
        const logger = { info: jest.fn() };
        const drv = new DefaultStubWriteBackDriver({ logger });
        const change = {
            documentId: 'doc-1',
            sourceId: 'src-1',
            sourcePath: 'path/to/doc',
            changeKind: 'update',
            baseRevision: 'rev-0',
            payload: { foo: 'bar' },
        };
        const result = await drv.push(change);
        expect(result.status).toBe('ack');
        expect(typeof result.newRevision).toBe('string');
        expect(result.newRevision).toMatch(/^stub-\d+$/);
        expect(drv.observed).toEqual([change]);
        expect(logger.info).toHaveBeenCalled();
    });

    test('does not throw when logger lacks info() (optional-chain branch)', async () => {
        const drv = new DefaultStubWriteBackDriver({ logger: {} });
        await expect(
            drv.push({ documentId: 'd', sourceId: 's', sourcePath: 'p', changeKind: 'update', baseRevision: 'r' })
        ).resolves.toMatchObject({ status: 'ack' });
        expect(drv.observed).toHaveLength(1);
    });
});
