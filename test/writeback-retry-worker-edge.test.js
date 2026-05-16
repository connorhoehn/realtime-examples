'use strict';
// test/writeback-retry-worker-edge.test.js
//
// Covers branches not reached by writeback-retry-worker.test.js:
//   1. row.attempts not a number → treated as 0 (L93 cond-expr branch 1)
//   2. row.baseRevision is null → baseRevision: null in change (L116 binary-expr branch 1)
//   3. driver.push returns { status: 'error' } with no message (L127 binary-expr branch 1)
//   4. driver.push throws an error without a .message property (L130 cond-expr branch 1)
//   5. drain() throws inside timer → logger.error called with err.message (L161 branch 0)
//   6. drain() throws a non-Error → logger.error called with the raw value (L161 branch 1)

const { WriteBackRetryWorker } = require('../src/sync/writeback-retry-worker');
const { InMemoryWriteBackDriverRegistry } = require('../src/sync/writeback-driver-registry');

// ─── helpers ──────────────────────────────────────────────────────────────────

function makeRow(overrides = {}) {
    return {
        eventId:      'evt-1',
        documentId:   'doc-abc',
        sourceId:     'src-1',
        sourcePath:   'path/to/file.md',
        changeKind:   'edit',
        payload:      { op: 'replace' },
        baseRevision: 'rev-1',
        at:           '2026-05-16T00:00:00.000Z',
        status:       'failed',
        attempts:     1,
        driverKind:   'stub',
        ...overrides,
    };
}

function makeEventRepo(rows = []) {
    return {
        _rows: rows,
        statusUpdates: [],
        async listByStatus(status, opts = {}) {
            return this._rows.filter(r => r.status === status).slice(0, opts.limit || 50);
        },
        async updateStatus(eventId, update) {
            this.statusUpdates.push({ eventId, update });
        },
    };
}

function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function makeWorker({ rows = [], pushImpl, logger } = {}) {
    const repo = makeEventRepo(rows);
    const registry = new InMemoryWriteBackDriverRegistry();
    if (pushImpl) registry.register({ kind: 'stub', push: pushImpl });
    const worker = new WriteBackRetryWorker({
        eventRepo: repo,
        driverRegistry: registry,
        logger: logger || makeLogger(),
    });
    return { worker, repo };
}

// ─── L93: row.attempts not a number ──────────────────────────────────────────

describe('WriteBackRetryWorker — row.attempts not a number', () => {
    test('treats non-number attempts as 0 (below maxRetries → proceeds to dispatch)', async () => {
        const push = jest.fn().mockResolvedValue({ status: 'ack' });
        const { worker, repo } = makeWorker({
            rows: [makeRow({ attempts: undefined, driverKind: 'stub' })],
            pushImpl: push,
        });
        await worker.drain();
        expect(push).toHaveBeenCalled();
        expect(repo.statusUpdates[0].update.status).toBe('acked');
    });
});

// ─── L116: row.baseRevision is null ──────────────────────────────────────────

describe('WriteBackRetryWorker — null baseRevision', () => {
    test('passes null baseRevision to driver without throwing', async () => {
        const push = jest.fn().mockResolvedValue({ status: 'ack' });
        const { worker } = makeWorker({
            rows: [makeRow({ baseRevision: null })],
            pushImpl: push,
        });
        await worker.drain();
        expect(push).toHaveBeenCalled();
        const change = push.mock.calls[0][0];
        expect(change.baseRevision).toBeNull();
    });
});

// ─── L127: driver.push returns error status with no message ──────────────────

describe('WriteBackRetryWorker — push error status without message', () => {
    test('handles { status: "error" } with no message — errorMsg becomes null', async () => {
        const push = jest.fn().mockResolvedValue({ status: 'error' }); // no .message
        const { worker, repo } = makeWorker({
            rows: [makeRow()],
            pushImpl: push,
        });
        await worker.drain();
        const update = repo.statusUpdates[0].update;
        expect(update.status).toBe('failed');
        expect(update.lastError).toBeNull();
    });
});

// ─── L130: driver.push throws with no .message ───────────────────────────────

describe('WriteBackRetryWorker — push throws a non-Error value', () => {
    test('throws a plain string → stringified as lastError', async () => {
        const push = jest.fn().mockRejectedValue('connection refused');
        const { worker, repo } = makeWorker({
            rows: [makeRow()],
            pushImpl: push,
        });
        await worker.drain();
        const update = repo.statusUpdates[0].update;
        expect(update.status).toBe('failed');
        expect(typeof update.lastError).toBe('string');
        expect(update.lastError).toContain('connection refused');
    });

    test('throws an object without message → stringified as lastError', async () => {
        const push = jest.fn().mockRejectedValue({ code: 'ECONNRESET' });
        const { worker, repo } = makeWorker({
            rows: [makeRow()],
            pushImpl: push,
        });
        await worker.drain();
        const update = repo.statusUpdates[0].update;
        expect(update.status).toBe('failed');
        expect(typeof update.lastError).toBe('string');
    });
});

// ─── L161: drain() throws inside timer ───────────────────────────────────────

describe('WriteBackRetryWorker — drain error inside timer', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('logger.error called with err.message when drain rejects with an Error', async () => {
        const logger = makeLogger();
        const { worker } = makeWorker({ logger });
        // Override drain to reject
        worker.drain = jest.fn().mockRejectedValue(new Error('drain boom'));
        worker.start(100);
        jest.advanceTimersByTime(100);
        // Yield microtask queue so the catch handler runs
        await Promise.resolve();
        await Promise.resolve();
        expect(logger.error).toHaveBeenCalledWith(
            '[writeback-retry] drain error',
            'drain boom',
        );
    });

    test('logger.error called with raw value when drain rejects with non-Error', async () => {
        const logger = makeLogger();
        const { worker } = makeWorker({ logger });
        worker.drain = jest.fn().mockRejectedValue('plain string error');
        worker.start(100);
        jest.advanceTimersByTime(100);
        await Promise.resolve();
        await Promise.resolve();
        expect(logger.error).toHaveBeenCalledWith(
            '[writeback-retry] drain error',
            'plain string error',
        );
    });
});
