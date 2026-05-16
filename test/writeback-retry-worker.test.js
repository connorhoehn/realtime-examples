// test/writeback-retry-worker.test.js
//
// Coverage for WriteBackRetryWorker — the periodic drain worker that
// re-pushes `failed` writeback rows through their registered drivers.
//
// Uses in-memory stubs for eventRepo and driverRegistry so no real DDB
// or external calls are made.

'use strict';

const { WriteBackRetryWorker } = require('../src/sync/writeback-retry-worker');
const { InMemoryWriteBackDriverRegistry } = require('../src/sync/writeback-driver-registry');

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeRow(overrides = {}) {
    return {
        eventId:      'evt-1',
        documentId:   'doc-abc',
        sourceId:     'src-1',
        sourcePath:   'path/to/file.md',
        changeKind:   'edit',
        payload:      { op: 'replace', path: '/title', value: 'New Title' },
        baseRevision: 'rev-1',
        at:           '2026-05-16T00:00:00.000Z',
        status:       'failed',
        attempts:     1,
        driverKind:   'google-drive',
        lastError:    'timeout',
        ...overrides,
    };
}

function makeEventRepo(failedRows = []) {
    return {
        rows: [...failedRows],
        statusUpdates: [],
        async listByStatus(status, opts = {}) {
            return this.rows.filter(r => r.status === status).slice(0, opts.limit || 50);
        },
        async updateStatus(eventId, update) {
            this.statusUpdates.push({ eventId, update });
            // Simulate status mutation on the in-memory row.
            const row = this.rows.find(r => r.eventId === eventId);
            if (row) {
                if (update.status) row.status = update.status;
                if (update.incrementAttempts) row.attempts += update.incrementAttempts;
                if (Object.prototype.hasOwnProperty.call(update, 'lastError')) {
                    row.lastError = update.lastError;
                }
            }
        },
    };
}

function makeDriver(kind, pushImpl) {
    return { kind, push: pushImpl };
}

function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

// ─── Constructor guards ───────────────────────────────────────────────────────

describe('WriteBackRetryWorker — constructor', () => {
    test('throws when eventRepo is missing', () => {
        const registry = new InMemoryWriteBackDriverRegistry();
        expect(() => new WriteBackRetryWorker({ driverRegistry: registry }))
            .toThrow('eventRepo is required');
    });

    test('throws when driverRegistry is missing', () => {
        const repo = makeEventRepo();
        expect(() => new WriteBackRetryWorker({ eventRepo: repo }))
            .toThrow('driverRegistry is required');
    });

    test('constructs successfully with required args', () => {
        const repo = makeEventRepo();
        const registry = new InMemoryWriteBackDriverRegistry();
        expect(() => new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry }))
            .not.toThrow();
    });
});

// ─── drain() — happy paths ────────────────────────────────────────────────────

describe('WriteBackRetryWorker — drain: ack path', () => {
    test('marks row as acked when driver returns ack', async () => {
        const repo = makeEventRepo([makeRow({ attempts: 0 })]);
        const registry = new InMemoryWriteBackDriverRegistry();
        registry.register(makeDriver('google-drive', async () => ({ status: 'ack', newRevision: 'rev-2' })));

        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });
        const result = await worker.drain();

        expect(result.acked).toBe(1);
        expect(result.failures).toBe(0);
        expect(result.skipped).toBe(0);

        expect(repo.statusUpdates).toHaveLength(1);
        expect(repo.statusUpdates[0].update.status).toBe('acked');
        expect(repo.statusUpdates[0].update.incrementAttempts).toBe(1);
    });

    test('increments stats.acked on ack', async () => {
        const repo = makeEventRepo([makeRow(), makeRow({ eventId: 'evt-2' })]);
        const registry = new InMemoryWriteBackDriverRegistry();
        registry.register(makeDriver('google-drive', async () => ({ status: 'ack' })));

        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });
        await worker.drain();

        expect(worker.getStats().acked).toBe(2);
    });
});

describe('WriteBackRetryWorker — drain: conflict path', () => {
    test('marks row as conflict when driver returns conflict', async () => {
        const repo = makeEventRepo([makeRow()]);
        const registry = new InMemoryWriteBackDriverRegistry();
        registry.register(makeDriver('google-drive', async () => ({
            status: 'conflict', expectedRevision: 'rev-1', remoteRevision: 'rev-3',
        })));

        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });
        const result = await worker.drain();

        expect(result.conflicts).toBe(1);
        expect(repo.statusUpdates[0].update.status).toBe('conflict');
        expect(repo.statusUpdates[0].update.incrementAttempts).toBe(1);
    });
});

describe('WriteBackRetryWorker — drain: error / re-fail path', () => {
    test('leaves row as failed when driver returns error', async () => {
        const repo = makeEventRepo([makeRow()]);
        const registry = new InMemoryWriteBackDriverRegistry();
        registry.register(makeDriver('google-drive', async () => ({
            status: 'error', message: 'upstream timeout',
        })));

        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });
        const result = await worker.drain();

        expect(result.failures).toBe(1);
        expect(repo.statusUpdates[0].update.status).toBe('failed');
        expect(repo.statusUpdates[0].update.lastError).toBe('upstream timeout');
    });

    test('leaves row as failed when driver throws', async () => {
        const repo = makeEventRepo([makeRow()]);
        const registry = new InMemoryWriteBackDriverRegistry();
        registry.register(makeDriver('google-drive', async () => { throw new Error('network error'); }));

        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });
        const result = await worker.drain();

        expect(result.failures).toBe(1);
        expect(repo.statusUpdates[0].update.status).toBe('failed');
        expect(repo.statusUpdates[0].update.lastError).toMatch(/network error/);
    });
});

// ─── drain() — skip paths ────────────────────────────────────────────────────

describe('WriteBackRetryWorker — drain: max-retries skip', () => {
    test('skips rows at or above maxRetries (default 5)', async () => {
        const exhausted = makeRow({ attempts: 5 });
        const repo = makeEventRepo([exhausted]);
        const registry = new InMemoryWriteBackDriverRegistry();
        const pushSpy = jest.fn().mockResolvedValue({ status: 'ack' });
        registry.register(makeDriver('google-drive', pushSpy));

        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });
        const result = await worker.drain();

        expect(result.skipped).toBe(1);
        expect(result.acked).toBe(0);
        expect(pushSpy).not.toHaveBeenCalled();
        expect(repo.statusUpdates).toHaveLength(0);
        expect(worker.getStats().maxRetriesSkipped).toBe(1);
    });

    test('respects custom maxRetries option', async () => {
        const row = makeRow({ attempts: 2 });
        const repo = makeEventRepo([row]);
        const registry = new InMemoryWriteBackDriverRegistry();
        registry.register(makeDriver('google-drive', async () => ({ status: 'ack' })));

        // maxRetries: 2 → attempts 2 hits the ceiling, skip
        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry, maxRetries: 2 });
        const result = await worker.drain();

        expect(result.skipped).toBe(1);
    });
});

describe('WriteBackRetryWorker — drain: no-driver skip', () => {
    test('skips row when no driver is registered for its kind', async () => {
        const repo = makeEventRepo([makeRow({ driverKind: 'notion' })]);
        const registry = new InMemoryWriteBackDriverRegistry(); // notion not registered
        const logger = makeLogger();

        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry, logger });
        const result = await worker.drain();

        expect(result.skipped).toBe(1);
        expect(repo.statusUpdates).toHaveLength(0);
        expect(worker.getStats().noDriverSkipped).toBe(1);
        expect(logger.warn).toHaveBeenCalled();
    });

    test('skips row when driverKind is null', async () => {
        const repo = makeEventRepo([makeRow({ driverKind: null })]);
        const registry = new InMemoryWriteBackDriverRegistry();

        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });
        const result = await worker.drain();

        expect(result.skipped).toBe(1);
    });
});

// ─── start() / stop() ────────────────────────────────────────────────────────

describe('WriteBackRetryWorker — start / stop', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('start() triggers drain on the configured interval', async () => {
        const repo = makeEventRepo([]);
        const registry = new InMemoryWriteBackDriverRegistry();
        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });
        const drainSpy = jest.spyOn(worker, 'drain').mockResolvedValue({
            processed: 0, acked: 0, conflicts: 0, failures: 0, skipped: 0,
        });

        worker.start(10_000);
        await jest.advanceTimersByTimeAsync(10_000);
        expect(drainSpy).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(10_000);
        expect(drainSpy).toHaveBeenCalledTimes(2);

        worker.stop();
    });

    test('stop() cancels the interval — no further drain calls', async () => {
        const repo = makeEventRepo([]);
        const registry = new InMemoryWriteBackDriverRegistry();
        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });
        const drainSpy = jest.spyOn(worker, 'drain').mockResolvedValue({
            processed: 0, acked: 0, conflicts: 0, failures: 0, skipped: 0,
        });

        worker.start(5_000);
        worker.stop();

        await jest.advanceTimersByTimeAsync(15_000);
        expect(drainSpy).not.toHaveBeenCalled();
    });

    test('start() is idempotent — multiple calls do not double-schedule', async () => {
        const repo = makeEventRepo([]);
        const registry = new InMemoryWriteBackDriverRegistry();
        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });
        const drainSpy = jest.spyOn(worker, 'drain').mockResolvedValue({
            processed: 0, acked: 0, conflicts: 0, failures: 0, skipped: 0,
        });

        worker.start(5_000);
        worker.start(5_000); // second call should be a no-op

        await jest.advanceTimersByTimeAsync(5_000);
        expect(drainSpy).toHaveBeenCalledTimes(1); // not 2

        worker.stop();
    });

    test('stop() is idempotent — calling twice does not throw', () => {
        const repo = makeEventRepo([]);
        const registry = new InMemoryWriteBackDriverRegistry();
        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });

        worker.start(5_000);
        worker.stop();
        expect(() => worker.stop()).not.toThrow();
    });
});

// ─── getStats() ──────────────────────────────────────────────────────────────

describe('WriteBackRetryWorker — getStats', () => {
    test('returns a snapshot of all counters', async () => {
        const repo = makeEventRepo([makeRow()]);
        const registry = new InMemoryWriteBackDriverRegistry();
        registry.register(makeDriver('google-drive', async () => ({ status: 'ack' })));

        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });
        await worker.drain();

        const stats = worker.getStats();
        expect(stats.drains).toBe(1);
        expect(stats.retried).toBe(1);
        expect(stats.acked).toBe(1);
        expect(stats.conflicts).toBe(0);
        expect(stats.reFailures).toBe(0);
        expect(stats.maxRetriesSkipped).toBe(0);
        expect(stats.noDriverSkipped).toBe(0);
    });

    test('getStats() returns a copy — mutations do not affect internal state', async () => {
        const repo = makeEventRepo([]);
        const registry = new InMemoryWriteBackDriverRegistry();
        const worker = new WriteBackRetryWorker({ eventRepo: repo, driverRegistry: registry });

        const stats = worker.getStats();
        stats.acked = 999;
        expect(worker.getStats().acked).toBe(0);
    });
});
