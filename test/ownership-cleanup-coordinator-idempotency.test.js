// test/ownership-cleanup-coordinator-idempotency.test.js
//
// Audit #21 — OwnershipCleanupCoordinator handlers are unbounded + non-
// idempotent: duplicate ownership:lost/gained events for the same roomId
// would re-fire all registered cleanup handlers.
//
// Fix: a per-(kind, roomId) dedup window inside the coordinator suppresses
// repeat dispatches within `idempotencyWindowMs` (default 5s). These tests
// pin that contract: the same room within the window is silently dropped;
// different rooms / different kinds / a window-elapsed repeat all dispatch
// normally; the dedup state is bounded and clears on stop().

jest.mock('../src/observability/metrics', () => ({
    recordCoordDispatchSkipped: jest.fn(),
}));

const EventEmitter = require('events');
const {
    OwnershipCleanupCoordinator,
} = require('../src/services/ownership-cleanup-coordinator');
const { recordCoordDispatchSkipped } = require('../src/observability/metrics');

function silentLogger() {
    return {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    };
}

/**
 * Build a coordinator with a single spy resource type, using a manual clock
 * so we can pin idempotency-window behavior deterministically (no timers).
 */
function buildCoord({ windowMs = 5000 } = {}) {
    const ownership = new EventEmitter();
    const logger = silentLogger();
    let now = 1_000_000;
    const coord = new OwnershipCleanupCoordinator({
        ownershipService: ownership,
        logger,
        idempotencyWindowMs: windowMs,
        now: () => now,
    });
    const spy = {
        onLost: jest.fn(async () => {}),
        onGained: jest.fn(async () => {}),
    };
    coord.registerCleanupHandler('chat', spy);
    coord.start();
    return {
        coord,
        ownership,
        logger,
        spy,
        advance: (ms) => { now += ms; },
        currentTime: () => now,
    };
}

async function drainMicrotasks() {
    // _dispatch runs allSettled fire-and-forget; two ticks is plenty.
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
}

describe('OwnershipCleanupCoordinator — idempotency guard (audit #21)', () => {
    beforeEach(() => {
        recordCoordDispatchSkipped.mockClear();
    });

    test('duplicate ownership:lost for same roomId within window fires handler exactly once', async () => {
        const { ownership, spy, advance } = buildCoord({ windowMs: 5000 });

        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();
        advance(100); // well inside the window
        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();
        advance(4000);
        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();

        expect(spy.onLost).toHaveBeenCalledTimes(1);
    });

    test('logs at debug when a duplicate is suppressed', async () => {
        const { ownership, logger, advance } = buildCoord({ windowMs: 5000 });

        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();
        advance(100);
        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();

        expect(logger.debug).toHaveBeenCalledWith(
            expect.stringContaining('skipping duplicate dispatch'),
            expect.objectContaining({ kind: 'onLost', roomId: 'room-A' }),
        );
    });

    test('different roomIds within the window each dispatch independently', async () => {
        const { ownership, spy } = buildCoord({ windowMs: 5000 });

        ownership.emit('ownership:lost', { roomId: 'room-A' });
        ownership.emit('ownership:lost', { roomId: 'room-B' });
        ownership.emit('ownership:lost', { roomId: 'room-C' });
        await drainMicrotasks();

        expect(spy.onLost).toHaveBeenCalledTimes(3);
    });

    test('onLost and onGained for the same roomId are independent kinds', async () => {
        const { ownership, spy } = buildCoord({ windowMs: 5000 });

        ownership.emit('ownership:lost', { roomId: 'room-A' });
        ownership.emit('ownership:gained', { roomId: 'room-A' });
        await drainMicrotasks();

        expect(spy.onLost).toHaveBeenCalledTimes(1);
        expect(spy.onGained).toHaveBeenCalledTimes(1);
    });

    test('after the dedup window elapses, the same (kind, roomId) dispatches again', async () => {
        const { ownership, spy, advance } = buildCoord({ windowMs: 5000 });

        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();
        advance(5001); // just past the window
        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();

        expect(spy.onLost).toHaveBeenCalledTimes(2);
    });

    test('idempotencyWindowMs=0 disables the guard (legacy behavior)', async () => {
        const { ownership, spy } = buildCoord({ windowMs: 0 });

        ownership.emit('ownership:lost', { roomId: 'room-A' });
        ownership.emit('ownership:lost', { roomId: 'room-A' });
        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();

        expect(spy.onLost).toHaveBeenCalledTimes(3);
    });

    test('stop() clears the dedup map — restart re-dispatches the same room', async () => {
        const { coord, ownership, spy, advance } = buildCoord({ windowMs: 5000 });

        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();
        expect(spy.onLost).toHaveBeenCalledTimes(1);

        coord.stop();
        coord.start();
        advance(100); // still inside the original window — but stop() cleared it

        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();
        expect(spy.onLost).toHaveBeenCalledTimes(2);
    });

    test('constructor default window is enabled (>0)', () => {
        const ownership = new EventEmitter();
        const coord = new OwnershipCleanupCoordinator({
            ownershipService: ownership,
            logger: silentLogger(),
        });
        expect(coord._idempotencyWindowMs).toBeGreaterThan(0);
    });

    test('negative idempotencyWindowMs falls back to the default', () => {
        const ownership = new EventEmitter();
        const coord = new OwnershipCleanupCoordinator({
            ownershipService: ownership,
            logger: silentLogger(),
            idempotencyWindowMs: -1,
        });
        expect(coord._idempotencyWindowMs).toBeGreaterThan(0);
    });

    test('bumps coord_dispatch_skipped_total{kind=lost, reason=duplicate} on each suppressed dispatch', async () => {
        const { ownership, advance } = buildCoord({ windowMs: 5000 });

        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();
        expect(recordCoordDispatchSkipped).not.toHaveBeenCalled();

        advance(100);
        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();
        advance(200);
        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();

        expect(recordCoordDispatchSkipped).toHaveBeenCalledTimes(2);
        expect(recordCoordDispatchSkipped).toHaveBeenCalledWith('lost', 'duplicate');
    });

    test('bumps coord_dispatch_skipped_total{kind=gained, ...} when onGained dedupes', async () => {
        const { ownership, advance } = buildCoord({ windowMs: 5000 });

        ownership.emit('ownership:gained', { roomId: 'room-A' });
        await drainMicrotasks();
        advance(100);
        ownership.emit('ownership:gained', { roomId: 'room-A' });
        await drainMicrotasks();

        expect(recordCoordDispatchSkipped).toHaveBeenCalledTimes(1);
        expect(recordCoordDispatchSkipped).toHaveBeenCalledWith('gained', 'duplicate');
    });

    test('does not bump the skip counter when the dedup window is disabled (windowMs=0)', async () => {
        const { ownership } = buildCoord({ windowMs: 0 });

        ownership.emit('ownership:lost', { roomId: 'room-A' });
        ownership.emit('ownership:lost', { roomId: 'room-A' });
        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();

        expect(recordCoordDispatchSkipped).not.toHaveBeenCalled();
    });

    test('metric failure does not block dispatch (recorder errors are swallowed)', async () => {
        recordCoordDispatchSkipped.mockImplementationOnce(() => {
            throw new Error('registry exploded');
        });
        const { ownership, spy, advance } = buildCoord({ windowMs: 5000 });

        ownership.emit('ownership:lost', { roomId: 'room-A' });
        await drainMicrotasks();
        advance(100);
        // This skip would normally throw inside the recorder; the dispatch
        // should still return cleanly and the handler should still NOT
        // re-fire (the dedup decision is independent of the metric).
        expect(() => ownership.emit('ownership:lost', { roomId: 'room-A' })).not.toThrow();
        await drainMicrotasks();

        expect(spy.onLost).toHaveBeenCalledTimes(1);
    });
});

describe('OwnershipCleanupCoordinator — FIFO eviction at maxDedupEntries (audit #21 memory safety)', () => {
    /**
     * Build a coord whose dedup map evicts at a small testable cap. The
     * production default is 10_000; we use a small N to exercise the same
     * boundary deterministically without driving a 10K-entry loop on every
     * test run.
     */
    function buildBoundedCoord({ windowMs = 60_000, maxDedupEntries = 10 } = {}) {
        const ownership = new EventEmitter();
        const logger = silentLogger();
        let now = 1_000_000;
        const coord = new OwnershipCleanupCoordinator({
            ownershipService: ownership,
            logger,
            idempotencyWindowMs: windowMs,
            maxDedupEntries,
            now: () => now,
        });
        const spy = {
            onLost: jest.fn(async () => {}),
            onGained: jest.fn(async () => {}),
        };
        coord.registerCleanupHandler('chat', spy);
        coord.start();
        return {
            coord,
            ownership,
            spy,
            advance: (ms) => { now += ms; },
        };
    }

    test('eviction activates once dedup map exceeds maxDedupEntries — size trims to ~90% of cap', async () => {
        const { coord, ownership, advance } = buildBoundedCoord({ maxDedupEntries: 10 });

        // Drive 11 distinct first-time dispatches (each occupies one dedup
        // slot). The 11th insertion crosses the cap and triggers eviction.
        for (let i = 0; i < 11; i++) {
            ownership.emit('ownership:lost', { roomId: `room-${i}` });
            advance(1); // each at a distinct timestamp so FIFO is unambiguous
        }
        await drainMicrotasks();

        // Trim target = floor(maxDedupEntries * 0.9) = 9. The while-loop
        // evicts until size ≤ trimTarget, so the final size is 9.
        expect(coord._recentDispatches.size).toBe(9);
    });

    test('FIFO ordering — oldest inserted dedup key is evicted first; newest survives', async () => {
        const { coord, ownership, advance } = buildBoundedCoord({ maxDedupEntries: 10 });

        for (let i = 0; i < 11; i++) {
            ownership.emit('ownership:lost', { roomId: `room-${i}` });
            advance(1);
        }
        await drainMicrotasks();

        // Cap = 10, trim target = 9, so the 2 oldest entries (room-0 and
        // room-1) are evicted; room-2..room-10 survive.
        expect(coord._recentDispatches.has('onLost|room-0')).toBe(false);
        expect(coord._recentDispatches.has('onLost|room-1')).toBe(false);
        expect(coord._recentDispatches.has('onLost|room-2')).toBe(true);
        expect(coord._recentDispatches.has('onLost|room-10')).toBe(true);
    });

    test('evicted (kind, roomId) re-dispatches the handler even inside the original idempotency window', async () => {
        const { ownership, spy, advance } = buildBoundedCoord({
            windowMs: 60_000,
            maxDedupEntries: 10,
        });

        // 11 distinct first-time dispatches. After this room-0 was evicted
        // (eviction trims to 9 entries, dropping the 2 oldest).
        for (let i = 0; i < 11; i++) {
            ownership.emit('ownership:lost', { roomId: `room-${i}` });
            advance(1);
        }
        await drainMicrotasks();

        // Each first-time dispatch fired the handler. 11 distinct rooms = 11 calls.
        expect(spy.onLost).toHaveBeenCalledTimes(11);

        // Re-emit room-0. We are still well inside the 60s idempotency window
        // (only ~11ms elapsed). If the dedup entry had survived, this would
        // be suppressed. Because room-0 was evicted, the handler must fire.
        advance(100);
        ownership.emit('ownership:lost', { roomId: 'room-0' });
        await drainMicrotasks();

        expect(spy.onLost).toHaveBeenCalledTimes(12);
        expect(spy.onLost).toHaveBeenLastCalledWith('room-0', expect.objectContaining({ roomId: 'room-0' }));
    });

    test('non-evicted entries inside the window still dedup after eviction tick', async () => {
        const { ownership, spy, advance } = buildBoundedCoord({
            windowMs: 60_000,
            maxDedupEntries: 10,
        });

        for (let i = 0; i < 11; i++) {
            ownership.emit('ownership:lost', { roomId: `room-${i}` });
            advance(1);
        }
        await drainMicrotasks();
        expect(spy.onLost).toHaveBeenCalledTimes(11);

        // room-10 is the newest entry — it survived the trim. Re-emitting it
        // inside the window must still suppress.
        advance(100);
        ownership.emit('ownership:lost', { roomId: 'room-10' });
        await drainMicrotasks();

        expect(spy.onLost).toHaveBeenCalledTimes(11);
        expect(recordCoordDispatchSkipped).toHaveBeenCalledWith('lost', 'duplicate');
    });

    test('constructor default maxDedupEntries falls back to the production cap when omitted', () => {
        const ownership = new EventEmitter();
        const coord = new OwnershipCleanupCoordinator({
            ownershipService: ownership,
            logger: silentLogger(),
        });
        // Production cap is 10_000. The exact number is an implementation
        // detail; assert it is large enough that real workloads never trip it.
        expect(coord._maxDedupEntries).toBeGreaterThanOrEqual(10_000);
    });

    test('invalid maxDedupEntries (zero / negative / non-numeric) falls back to the default', () => {
        const ownership = new EventEmitter();
        for (const bad of [0, -1, Number.NaN, 'lots']) {
            const coord = new OwnershipCleanupCoordinator({
                ownershipService: ownership,
                logger: silentLogger(),
                maxDedupEntries: bad,
            });
            expect(coord._maxDedupEntries).toBeGreaterThanOrEqual(10_000);
        }
    });
});
