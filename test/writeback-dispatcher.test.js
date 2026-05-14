// test/writeback-dispatcher.test.js
//
// Coverage for the bidirectional sync dispatcher (Agent F slice).
// Mirrors the test style of pipeline-bridge.test.js — pin the contract
// surface with stubs so the dispatcher can be wired into the gateway
// before any real driver lands.
//
// Three scenarios from the slice spec:
//   1. edit event → driver call (with stub)
//   2. conflict path persists a conflict row
//   3. no-source-mapping path is a no-op

const EventEmitter = require('events');

const { WriteBackDispatcher } = require('../src/sync/writeback-dispatcher');
const { InMemoryWriteBackDriverRegistry } = require('../src/sync/writeback-driver-registry');
const { DefaultStubWriteBackDriver } = require('../src/sync/default-writeback-driver');

// -------- in-memory test doubles for the repos -----------------------------

class StubEventRepo {
    constructor() {
        this.rows = new Map(); // eventId -> row
        this.statusUpdates = []; // [{ eventId, update }]
        this._seq = 0;
    }
    async createPending(change, extra = {}) {
        const eventId = `evt-${++this._seq}`;
        const row = {
            eventId,
            documentId: change.documentId,
            sourceId: change.sourceId,
            sourcePath: change.sourcePath,
            changeKind: change.changeKind,
            payload: change.payload,
            baseRevision: change.baseRevision,
            at: change.at,
            status: 'pending',
            attempts: 0,
            driverKind: extra.driverKind || null,
        };
        this.rows.set(eventId, row);
        return row;
    }
    async updateStatus(eventId, update) {
        this.statusUpdates.push({ eventId, update });
        const row = this.rows.get(eventId);
        if (row) {
            Object.assign(row, update, { status: update.status });
            if (update.incrementAttempts) {
                row.attempts = (row.attempts || 0) + update.incrementAttempts;
            }
        }
    }
}

class StubConflictRepo {
    constructor() {
        this.conflicts = [];
        this._seq = 0;
    }
    async recordConflict(input) {
        const conflictId = `cnf-${++this._seq}`;
        const row = { conflictId, status: 'open', detectedAt: new Date().toISOString(), ...input };
        this.conflicts.push(row);
        return row;
    }
}

class StubSyncCursorLookup {
    constructor() {
        this.entries = new Map(); // documentId -> { sourceId, filePath, sourceType }
    }
    async resolveByDocumentId(documentId) {
        return this.entries.get(documentId) || null;
    }
}

// -------- helpers ---------------------------------------------------------

function makeBusEvent(payload = {}) {
    return {
        type: 'crdt.step.completed',
        payload: {
            documentId: 'doc-1',
            payload: { op: 'insert', text: 'hello' },
            baseRevision: 'rev-7',
            at: '2026-05-06T12:00:00.000Z',
            ...payload,
        },
    };
}

function flushAsync() {
    // Two ticks — _handleEvent kicks off an async _dispatch that
    // awaits two await points before resolving.
    return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

// -------- tests ----------------------------------------------------------

describe('WriteBackDispatcher — start/stop wiring', () => {
    test('start() subscribes to the event source and stop() unsubscribes', async () => {
        const src = new EventEmitter();
        const { dispatcher } = makeDispatcher({ src });
        dispatcher.start();
        expect(src.listenerCount('event')).toBe(1);
        await dispatcher.stop();
        expect(src.listenerCount('event')).toBe(0);
    });

    test('start() is idempotent', () => {
        const src = new EventEmitter();
        const { dispatcher } = makeDispatcher({ src });
        dispatcher.start();
        dispatcher.start();
        expect(src.listenerCount('event')).toBe(1);
    });

    test('throws when eventSource is missing', () => {
        expect(() => new WriteBackDispatcher({})).toThrow(/eventSource/);
    });

    test('throws when syncCursorLookup.resolveByDocumentId is missing', () => {
        expect(() => new WriteBackDispatcher({
            eventSource: new EventEmitter(),
            syncCursorLookup: {},
            driverRegistry: new InMemoryWriteBackDriverRegistry(),
            eventRepo: new StubEventRepo(),
            conflictRepo: new StubConflictRepo(),
        })).toThrow(/syncCursorLookup/);
    });
});

describe('WriteBackDispatcher — edit event → driver call (stub)', () => {
    test('routes a CRDT edit to the registered driver and persists ack', async () => {
        const src = new EventEmitter();
        const driver = {
            kind: 'google-drive',
            push: jest.fn().mockResolvedValue({ status: 'ack', newRevision: 'rev-8' }),
        };
        const { dispatcher, eventRepo, lookup, registry } = makeDispatcher({ src, driver });
        registry.register(driver);
        lookup.entries.set('doc-1', {
            sourceId: 'src-drive',
            filePath: 'folder/file.md',
            sourceType: 'google-drive',
        });

        dispatcher.start();
        src.emit('event', makeBusEvent());
        await flushAsync();

        // Driver was called with the dispatcher-shaped WriteBackChange.
        expect(driver.push).toHaveBeenCalledTimes(1);
        const change = driver.push.mock.calls[0][0];
        expect(change).toMatchObject({
            documentId: 'doc-1',
            sourceId: 'src-drive',
            sourcePath: 'folder/file.md',
            changeKind: 'edit',
            baseRevision: 'rev-7',
            at: '2026-05-06T12:00:00.000Z',
        });
        expect(change.payload).toEqual({ op: 'insert', text: 'hello' });

        // One pending row + (in_flight, acked) status transitions.
        expect(eventRepo.rows.size).toBe(1);
        const row = Array.from(eventRepo.rows.values())[0];
        expect(row.status).toBe('acked');
        expect(row.driverKind).toBe('google-drive');
        expect(row.attempts).toBe(1);

        const stats = dispatcher.getStats();
        expect(stats.received).toBe(1);
        expect(stats.dispatched).toBe(1);
        expect(stats.acked).toBe(1);
        expect(stats.conflicts).toBe(0);
    });

    test('falls back to default stub when no driver is registered for the source type', async () => {
        const src = new EventEmitter();
        const stub = new DefaultStubWriteBackDriver({ logger: { info() {}, warn() {}, error() {}, debug() {} } });
        const { dispatcher, eventRepo, lookup } = makeDispatcher({ src, defaultDriver: stub });
        lookup.entries.set('doc-1', {
            sourceId: 'src-x',
            filePath: 'a/b.txt',
            sourceType: 'unknown-kind',
        });

        dispatcher.start();
        src.emit('event', makeBusEvent());
        await flushAsync();

        expect(stub.observed).toHaveLength(1);
        expect(stub.observed[0].sourceId).toBe('src-x');
        const row = Array.from(eventRepo.rows.values())[0];
        expect(row.status).toBe('acked');
        expect(row.driverKind).toBe('default-stub');
    });

    test('coerces unknown changeKind values to "edit"', async () => {
        const src = new EventEmitter();
        const driver = { kind: 'local', push: jest.fn().mockResolvedValue({ status: 'ack' }) };
        const { dispatcher, lookup, registry } = makeDispatcher({ src });
        registry.register(driver);
        lookup.entries.set('doc-1', { sourceId: 's1', filePath: 'p', sourceType: 'local' });

        dispatcher.start();
        src.emit('event', makeBusEvent({ changeKind: 'totally-bogus' }));
        await flushAsync();

        expect(driver.push.mock.calls[0][0].changeKind).toBe('edit');
    });

    test('preserves recognized changeKind values (comment, status, delete)', async () => {
        const src = new EventEmitter();
        const driver = { kind: 'local', push: jest.fn().mockResolvedValue({ status: 'ack' }) };
        const { dispatcher, lookup, registry } = makeDispatcher({ src });
        registry.register(driver);
        lookup.entries.set('doc-1', { sourceId: 's1', filePath: 'p', sourceType: 'local' });

        dispatcher.start();
        for (const kind of ['comment', 'status', 'delete']) {
            src.emit('event', makeBusEvent({ changeKind: kind }));
        }
        await flushAsync();

        const observed = driver.push.mock.calls.map((c) => c[0].changeKind);
        expect(observed).toEqual(['comment', 'status', 'delete']);
    });
});

describe('WriteBackDispatcher — conflict path', () => {
    test('persists a conflict row and marks the event as conflict', async () => {
        const src = new EventEmitter();
        const driver = {
            kind: 'google-drive',
            push: jest.fn().mockResolvedValue({
                status: 'conflict',
                expectedRevision: 'rev-7',
                remoteRevision: 'rev-9',
                remotePayload: { text: 'someone-else-wrote' },
            }),
        };
        const { dispatcher, eventRepo, conflictRepo, lookup, registry } = makeDispatcher({ src });
        registry.register(driver);
        lookup.entries.set('doc-1', {
            sourceId: 'src-drive',
            filePath: 'folder/file.md',
            sourceType: 'google-drive',
        });

        dispatcher.start();
        src.emit('event', makeBusEvent());
        await flushAsync();

        expect(conflictRepo.conflicts).toHaveLength(1);
        const c = conflictRepo.conflicts[0];
        expect(c).toMatchObject({
            documentId: 'doc-1',
            sourceId: 'src-drive',
            sourcePath: 'folder/file.md',
            expectedRevision: 'rev-7',
            remoteRevision: 'rev-9',
        });
        expect(c.localPayload).toEqual({ op: 'insert', text: 'hello' });
        expect(c.remotePayload).toEqual({ text: 'someone-else-wrote' });

        const row = Array.from(eventRepo.rows.values())[0];
        expect(row.status).toBe('conflict');

        const stats = dispatcher.getStats();
        expect(stats.conflicts).toBe(1);
        expect(stats.acked).toBe(0);
    });

    test('driver-thrown errors mark event as failed with lastError', async () => {
        const src = new EventEmitter();
        const driver = {
            kind: 'google-drive',
            push: jest.fn().mockRejectedValue(new Error('rate limited')),
        };
        const { dispatcher, eventRepo, lookup, registry } = makeDispatcher({ src });
        registry.register(driver);
        lookup.entries.set('doc-1', { sourceId: 's1', filePath: 'p', sourceType: 'google-drive' });

        dispatcher.start();
        src.emit('event', makeBusEvent());
        await flushAsync();

        const row = Array.from(eventRepo.rows.values())[0];
        expect(row.status).toBe('failed');
        expect(row.lastError).toMatch(/rate limited/);
        expect(dispatcher.getStats().errors).toBe(1);
    });

    test('error-status push results mark event as failed', async () => {
        const src = new EventEmitter();
        const driver = {
            kind: 'google-drive',
            push: jest.fn().mockResolvedValue({
                status: 'error',
                code: 'missing_scope',
                message: 'no write scope',
                retriable: false,
            }),
        };
        const { dispatcher, eventRepo, lookup, registry } = makeDispatcher({ src });
        registry.register(driver);
        lookup.entries.set('doc-1', { sourceId: 's1', filePath: 'p', sourceType: 'google-drive' });

        dispatcher.start();
        src.emit('event', makeBusEvent());
        await flushAsync();

        const row = Array.from(eventRepo.rows.values())[0];
        expect(row.status).toBe('failed');
        expect(row.lastError).toMatch(/no write scope/);
    });
});

describe('WriteBackDispatcher — no-source-mapping is a no-op', () => {
    test('skips the event entirely when SyncCursorLookup returns null', async () => {
        const src = new EventEmitter();
        const driver = { kind: 'google-drive', push: jest.fn() };
        const { dispatcher, eventRepo, conflictRepo, registry } = makeDispatcher({ src });
        registry.register(driver);
        // lookup is empty — doc-1 is platform-native.

        dispatcher.start();
        src.emit('event', makeBusEvent());
        await flushAsync();

        expect(driver.push).not.toHaveBeenCalled();
        expect(eventRepo.rows.size).toBe(0);
        expect(conflictRepo.conflicts).toHaveLength(0);

        const stats = dispatcher.getStats();
        expect(stats.received).toBe(1);
        expect(stats.ignoredNoMapping).toBe(1);
        expect(stats.dispatched).toBe(0);
    });

    test('ignores events of other types', async () => {
        const src = new EventEmitter();
        const driver = { kind: 'google-drive', push: jest.fn() };
        const { dispatcher, registry } = makeDispatcher({ src });
        registry.register(driver);

        dispatcher.start();
        src.emit('event', { type: 'pipeline.run.started', payload: { runId: 'r1' } });
        src.emit('event', { type: 'crdt.snapshot.taken', payload: { documentId: 'doc-1' } });
        await flushAsync();

        expect(driver.push).not.toHaveBeenCalled();
        expect(dispatcher.getStats().received).toBe(0);
    });

    test('drops malformed events missing documentId', async () => {
        const src = new EventEmitter();
        const driver = { kind: 'google-drive', push: jest.fn() };
        const { dispatcher, registry } = makeDispatcher({ src });
        registry.register(driver);

        dispatcher.start();
        src.emit('event', { type: 'crdt.step.completed', payload: { /* no documentId */ } });
        await flushAsync();

        expect(driver.push).not.toHaveBeenCalled();
        const stats = dispatcher.getStats();
        expect(stats.received).toBe(1);
        expect(stats.ignoredMalformed).toBe(1);
    });

    test('leaves event in pending when no driver and no default available', async () => {
        const src = new EventEmitter();
        const { dispatcher, eventRepo, lookup } = makeDispatcher({ src });
        // No driver registered, no defaultDriver passed.
        lookup.entries.set('doc-1', { sourceId: 's1', filePath: 'p', sourceType: 'unknown' });

        dispatcher.start();
        src.emit('event', makeBusEvent());
        await flushAsync();

        expect(eventRepo.rows.size).toBe(1);
        const row = Array.from(eventRepo.rows.values())[0];
        // Stays pending — operator/replay can pick it up later.
        expect(row.status).toBe('pending');
        expect(row.driverKind).toBeNull();
    });
});

describe('WriteBackDispatcher — prom metric mirror (R3 wave 3 #8)', () => {
    test('an acked dispatch increments wsg_writeback_total{outcome="acked"}', async () => {
        // Reset module cache so the metrics singleton starts at zero for this test.
        jest.resetModules();
        const metrics = require('../src/observability/metrics');
        const { WriteBackDispatcher: Dispatcher } = require('../src/sync/writeback-dispatcher');
        const { InMemoryWriteBackDriverRegistry: Registry } = require('../src/sync/writeback-driver-registry');

        const src = new EventEmitter();
        const driver = {
            kind: 'google-drive',
            push: jest.fn().mockResolvedValue({ status: 'ack', newRevision: 'rev-8' }),
        };
        const registry = new Registry();
        registry.register(driver);
        const lookup = new StubSyncCursorLookup();
        lookup.entries.set('doc-1', {
            sourceId: 'src-drive',
            filePath: 'folder/file.md',
            sourceType: 'google-drive',
        });
        const dispatcher = new Dispatcher({
            eventSource: src,
            syncCursorLookup: lookup,
            driverRegistry: registry,
            eventRepo: new StubEventRepo(),
            conflictRepo: new StubConflictRepo(),
            logger: { info() {}, warn() {}, error() {}, debug() {} },
        });

        const before = readCounter(metrics, 'wsg_writeback_total', { outcome: 'acked' });
        dispatcher.start();
        src.emit('event', makeBusEvent());
        await flushAsync();
        const after = readCounter(metrics, 'wsg_writeback_total', { outcome: 'acked' });

        expect(after).toBe(before + 1);
    });
});

function readCounter(metrics, name, wantedLabels) {
    const snapshot = metrics.getRegistry().getSnapshot();
    const sample = snapshot.metrics.find((m) => {
        if (m.name !== name || m.type !== 'counter') return false;
        const labels = m.labels || {};
        return Object.entries(wantedLabels).every(([k, v]) => labels[k] === v);
    });
    return sample ? sample.value : 0;
}

// -------- helper: dispatcher factory ---------------------------------------

function makeDispatcher(opts = {}) {
    const eventSource = opts.src || new EventEmitter();
    const lookup = opts.lookup || new StubSyncCursorLookup();
    const registry = opts.registry || new InMemoryWriteBackDriverRegistry();
    const eventRepo = opts.eventRepo || new StubEventRepo();
    const conflictRepo = opts.conflictRepo || new StubConflictRepo();
    const dispatcher = new WriteBackDispatcher({
        eventSource,
        syncCursorLookup: lookup,
        driverRegistry: registry,
        eventRepo,
        conflictRepo,
        defaultDriver: opts.defaultDriver,
        logger: { info() {}, warn() {}, error() {}, debug() {} },
    });
    return { dispatcher, lookup, registry, eventRepo, conflictRepo };
}
