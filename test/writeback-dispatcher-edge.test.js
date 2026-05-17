// test/writeback-dispatcher-edge.test.js
//
// Covers branches not reached by writeback-dispatcher.test.js:
//   1. start() throws when eventSource lacks .on()
//   2. stop() removeListener fallback — eventSource has removeListener but not off
//   3. stop() with _inFlight entries — awaits them before returning
//   4. _dispatch(): eventRepo.createPending throws → error caught by _handleEvent
//   5. _dispatch(): isWriteBackChange returns false after assembly → ignoredMalformed
//   6. _dispatch(): driver.push returns non-object → marks row failed
//   7. stop() with eventSource.off throwing → logger.warn catch branch
//   8. _recordWritebackOutcome require() failure → _metricsModule set to null sentinel

const EventEmitter = require('events');
const { WriteBackDispatcher } = require('../src/sync/writeback-dispatcher');
const { InMemoryWriteBackDriverRegistry } = require('../src/sync/writeback-driver-registry');

// ─── shared test doubles ──────────────────────────────────────────────────────

class StubEventRepo {
    constructor(createPendingImpl) {
        this._createPending = createPendingImpl || (async (change) => ({
            eventId: 'evt-1',
            documentId: change.documentId,
            sourceId: change.sourceId,
            sourcePath: change.sourcePath,
            changeKind: change.changeKind,
            payload: change.payload,
            baseRevision: change.baseRevision,
            at: change.at,
            status: 'pending',
            attempts: 0,
            driverKind: null,
        }));
        this.statusUpdates = [];
    }
    async createPending(change, extra = {}) { return this._createPending(change, extra); }
    async updateStatus(eventId, update) { this.statusUpdates.push({ eventId, update }); }
}

class StubConflictRepo {
    async recordConflict() {}
}

class StubSyncCursorLookup {
    constructor(entry = null) { this._entry = entry; }
    async resolveByDocumentId() { return this._entry; }
}

function makeDispatcher({ eventSource, lookup, eventRepo, logger } = {}) {
    const src = eventSource || new EventEmitter();
    const registry = new InMemoryWriteBackDriverRegistry();
    const svc = new WriteBackDispatcher({
        eventSource: src,
        syncCursorLookup: lookup || new StubSyncCursorLookup(),
        driverRegistry: registry,
        eventRepo: eventRepo || new StubEventRepo(),
        conflictRepo: new StubConflictRepo(),
        logger: logger || { info() {}, warn() {}, error() {}, debug() {} },
    });
    return { svc, src, registry };
}

function makeBusEvent(payloadOverrides = {}) {
    return {
        type: 'crdt.step.completed',
        payload: {
            documentId: 'doc-1',
            payload: { op: 'insert' },
            baseRevision: 'rev-1',
            at: '2026-05-16T00:00:00.000Z',
            ...payloadOverrides,
        },
    };
}

async function flushAsync() {
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
}

// ─── start() no-.on() guard ───────────────────────────────────────────────────

describe('WriteBackDispatcher — start() no-.on() guard', () => {
    test('throws when eventSource lacks .on()', () => {
        const stubSrc = { /* no .on */ };
        const { svc } = makeDispatcher({ eventSource: stubSrc });
        expect(() => svc.start()).toThrow(/eventSource must expose .on/);
    });
});

// ─── stop() removeListener fallback ──────────────────────────────────────────

describe('WriteBackDispatcher — stop() removeListener fallback', () => {
    test('uses removeListener when off is absent', async () => {
        // Build a minimal stub: has .on() and .removeListener() but NOT .off()
        const listeners = [];
        const removeListener = jest.fn((event, fn) => {
            const idx = listeners.findIndex((e) => e.event === event && e.fn === fn);
            if (idx !== -1) listeners.splice(idx, 1);
        });
        const stubSrc = {
            on: jest.fn((event, fn) => listeners.push({ event, fn })),
            removeListener,
            // deliberately no .off
        };
        const { svc } = makeDispatcher({ eventSource: stubSrc });
        svc.start();
        await svc.stop();
        expect(removeListener).toHaveBeenCalledWith('event', expect.any(Function));
        expect(svc._started).toBe(false);
    });
});

// ─── stop() _inFlight wait ────────────────────────────────────────────────────

describe('WriteBackDispatcher — stop() _inFlight wait', () => {
    test('awaits in-flight dispatches before returning', async () => {
        let resolveDriver = null;
        const driverPromise = new Promise((r) => { resolveDriver = r; });

        const slowDriver = {
            kind: 'slow',
            push: jest.fn().mockReturnValue(driverPromise.then(() => ({ status: 'ack' }))),
        };
        const lookup = new StubSyncCursorLookup({
            sourceId: 'src-1',
            filePath: '/path.md',
            sourceType: 'slow',
        });
        const eventRepo = new StubEventRepo();
        const registry = new InMemoryWriteBackDriverRegistry();
        const svc = new WriteBackDispatcher({
            eventSource: new EventEmitter(),
            syncCursorLookup: lookup,
            driverRegistry: registry,
            eventRepo,
            conflictRepo: new StubConflictRepo(),
            logger: { info() {}, warn() {}, error() {}, debug() {} },
        });
        registry.register(slowDriver);
        svc.start();

        // Trigger a dispatch but don't await it
        svc._handleEvent(makeBusEvent());

        // stop() should await the in-flight dispatch
        const stopPromise = svc.stop();
        // Resolve the slow driver
        resolveDriver();
        await stopPromise;

        expect(svc._started).toBe(false);
        // The event repo should have been updated
        expect(eventRepo.statusUpdates.length).toBeGreaterThan(0);
    });
});

// ─── _dispatch(): eventRepo.createPending throws ──────────────────────────────

describe('WriteBackDispatcher — _dispatch createPending throw', () => {
    test('createPending error is caught by _handleEvent (no uncaught rejection)', async () => {
        const lookup = new StubSyncCursorLookup({
            sourceId: 'src-x',
            filePath: '/x.md',
            sourceType: 'notion',
        });
        const eventRepo = new StubEventRepo(async () => {
            throw new Error('DB down');
        });
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
        const { svc } = makeDispatcher({ lookup, eventRepo, logger });
        svc.start();

        // Should not throw or crash the process
        expect(() => svc._handleEvent(makeBusEvent())).not.toThrow();
        await flushAsync();

        // The error is swallowed at the _handleEvent boundary
        // (no status update since createPending threw before any row existed)
        expect(eventRepo.statusUpdates).toHaveLength(0);
    });
});

// ─── _dispatch(): isWriteBackChange returns false after assembly ─────────────

describe('WriteBackDispatcher — _dispatch isWriteBackChange rejects assembled change', () => {
    test('cursor with empty sourceId yields ignoredMalformed without persisting', async () => {
        // sourceId === '' fails isWriteBackChange's `o.sourceId.length > 0`
        // check, exercising lines 270-273 (post-assembly malformed branch).
        const lookup = new StubSyncCursorLookup({
            sourceId: '',
            filePath: '/path.md',
            sourceType: 'notion',
        });
        const eventRepo = new StubEventRepo();
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
        const { svc } = makeDispatcher({ lookup, eventRepo, logger });
        svc.start();
        svc._handleEvent(makeBusEvent());
        await flushAsync();

        expect(svc._stats.ignoredMalformed).toBe(1);
        expect(eventRepo.statusUpdates).toHaveLength(0);
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('dropping malformed change after assembly'),
            expect.objectContaining({ change: expect.any(Object) }),
        );
    });
});

// ─── _dispatch(): driver.push returns non-object ──────────────────────────────

describe('WriteBackDispatcher — _dispatch driver returns non-object', () => {
    test('marks event as failed with "driver returned non-object result"', async () => {
        const lookup = new StubSyncCursorLookup({
            sourceId: 'src-y',
            filePath: '/y.md',
            sourceType: 'bad-driver',
        });
        const eventRepo = new StubEventRepo();
        const registry = new InMemoryWriteBackDriverRegistry();
        const badDriver = { kind: 'bad-driver', push: jest.fn().mockResolvedValue(null) };
        registry.register(badDriver);

        const svc = new WriteBackDispatcher({
            eventSource: new EventEmitter(),
            syncCursorLookup: lookup,
            driverRegistry: registry,
            eventRepo,
            conflictRepo: new StubConflictRepo(),
            logger: { info() {}, warn() {}, error() {}, debug() {} },
        });
        svc.start();
        svc._handleEvent(makeBusEvent());
        await flushAsync();

        const failUpdate = eventRepo.statusUpdates.find(
            (u) => u.update.status === 'failed' && u.update.lastError === 'driver returned non-object result',
        );
        expect(failUpdate).toBeDefined();
    });
});

// ─── stop() with eventSource.off() throwing ──────────────────────────────────

describe('WriteBackDispatcher — stop() off-throw catch branch', () => {
    test('logs warn and still transitions to stopped when off() throws', async () => {
        // Build an eventSource whose .on() works but .off() throws — exercises
        // the try/catch in stop() (line 189).
        const stubSrc = {
            on: jest.fn(),
            off: jest.fn(() => { throw new Error('detach boom'); }),
        };
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
        const { svc } = makeDispatcher({ eventSource: stubSrc, logger });
        svc.start();
        await svc.stop();

        expect(stubSrc.off).toHaveBeenCalledWith('event', expect.any(Function));
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('error during unsubscribe'),
            expect.stringContaining('detach boom'),
        );
        expect(svc._started).toBe(false);
    });
});

// ─── _recordWritebackOutcome require() failure ───────────────────────────────

describe('WriteBackDispatcher — _recordWritebackOutcome require failure', () => {
    test('swallows require error and continues dispatching', () => {
        // Force require('../observability/metrics') to throw on first call so
        // _metricsModule is pinned to null (line 52 of writeback-dispatcher.ts).
        // jest.isolateModules gives us a fresh module-scoped _metricsModule.
        jest.isolateModules(() => {
            jest.doMock('../src/observability/metrics', () => {
                throw new Error('metrics module load failed');
            });
            const { WriteBackDispatcher: Fresh } = require('../src/sync/writeback-dispatcher');
            const svc = new Fresh({
                eventSource: new EventEmitter(),
                syncCursorLookup: { resolveByDocumentId: async () => null },
                driverRegistry: { get: () => null, list: () => [] },
                eventRepo: { createPending: async () => ({}), updateStatus: async () => {} },
                conflictRepo: { recordConflict: async () => {} },
                logger: { info() {}, warn() {}, error() {}, debug() {} },
            });
            // Triggers _recordWritebackOutcome('ignored') → metrics require throws → caught.
            expect(() => svc._handleEvent({ type: 'crdt.step.completed', payload: null })).not.toThrow();
            expect(svc._stats.ignoredMalformed).toBe(1);
        });
    });
});
