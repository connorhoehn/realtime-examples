// test/ownership-cleanup-coordinator-skip-metric-wireup.test.js
//
// Audit #21 wire-up regression. The OwnershipCleanupCoordinator dedup
// guard records `coord_dispatch_skipped_total{kind, reason}` whenever
// the idempotency window suppresses a duplicate dispatch
// (src/services/ownership-cleanup-coordinator.ts:258).
//
// Pre-existing coverage gap:
//   - test/metrics.test.js exercises recordCoordDispatchSkipped directly
//     (registry-side correctness: allow-list, cardinality bound, no-throw).
//   - test/ownership-cleanup-coordinator-idempotency.test.js stubs the
//     metrics module via jest.mock(...) and asserts the call shape
//     (`expect(recordCoordDispatchSkipped).toHaveBeenCalledWith('lost',
//     'duplicate')`). That is unit-level coverage of the call shape, NOT
//     the wire-up to the real Prometheus registry.
//   Neither asserts that the coordinator's import binds to the real
//   recorder and ticks the real time-series. A refactor that drops the
//   recordCoordDispatchSkipped call, swaps the kind/reason argument
//   order, breaks the 'onLost' → 'lost' / 'onGained' → 'gained'
//   translation, or rebinds the import would silently stop the counter
//   from incrementing and on-call would conclude "no dedup-guard skips
//   happening" instead of "metric broken."
//
// This file uses the REAL src/observability/metrics module (no jest.mock)
// and exercises _dispatch via the ownership-service EventEmitter path,
// then reads `coord_dispatch_skipped_total{kind=<expected>, reason='duplicate'}`
// out of the registry to assert the binding stays connected end-to-end.
// Parallel shape to hub#1390 / hub#1397 / hub#1401 — completes the W2 +
// audit-21 cardinality-bounded metric wire-up sweep.

'use strict';

const EventEmitter = require('events');

let metrics;
let OwnershipCleanupCoordinator;

beforeEach(() => {
    // Fresh registry per test. The coordinator imports recordCoordDispatchSkipped
    // at module load time, so we must re-require it AFTER resetting modules — a
    // stale coordinator reference would tick the previous registry instance.
    jest.resetModules();
    metrics = require('../src/observability/metrics');
    ({ OwnershipCleanupCoordinator } = require('../src/services/ownership-cleanup-coordinator'));
});

function silentLogger() {
    return {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    };
}

function buildCoord({ windowMs = 5000 } = {}) {
    const ownership = new EventEmitter();
    let now = 1_000_000;
    const coord = new OwnershipCleanupCoordinator({
        ownershipService: ownership,
        logger: silentLogger(),
        idempotencyWindowMs: windowMs,
        now: () => now,
    });
    coord.registerCleanupHandler('chat', {
        onLost: jest.fn(async () => {}),
        onGained: jest.fn(async () => {}),
    });
    coord.start();
    return {
        coord,
        ownership,
        advance: (ms) => { now += ms; },
    };
}

// Mirror of test/metrics.test.js:1119 — superset-match a counter time-series
// by its (kind, reason) labels. Returns 0 when the series isn't registered
// yet, which is the right behavior for "no tick" negative cases.
function getSkipCounter(kind, reason) {
    const snapshot = metrics.getRegistry().getSnapshot();
    const sample = snapshot.metrics.find((m) => {
        if (m.name !== 'coord_dispatch_skipped_total' || m.type !== 'counter') return false;
        const labels = m.labels || {};
        return labels.kind === kind && labels.reason === reason;
    });
    return sample ? sample.value : 0;
}

async function drainMicrotasks() {
    // _dispatch runs Promise.allSettled fire-and-forget; two ticks is plenty.
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
}

// ────────────────────────────────────────────────────────────────────────────
// kind='onLost' → 'lost' wire-up (src/services/ownership-cleanup-coordinator.ts:258-261)
// ────────────────────────────────────────────────────────────────────────────

describe('wire-up: _dispatch(onLost) duplicate → recordCoordDispatchSkipped(lost, duplicate)', () => {
    test('second ownership:lost for same roomId within window ticks {kind=lost, reason=duplicate} by 1', async () => {
        const { ownership, advance } = buildCoord({ windowMs: 5000 });

        ownership.emit('ownership:lost', { roomId: 'room-L1' });
        await drainMicrotasks();

        const before = getSkipCounter('lost', 'duplicate');
        advance(100); // well inside the 5s window
        ownership.emit('ownership:lost', { roomId: 'room-L1' });
        await drainMicrotasks();
        const after = getSkipCounter('lost', 'duplicate');

        expect(after).toBe(before + 1);
    });

    test('first ownership:lost for a fresh roomId does NOT tick {kind=lost, reason=duplicate}', async () => {
        const { ownership } = buildCoord({ windowMs: 5000 });

        const before = getSkipCounter('lost', 'duplicate');
        ownership.emit('ownership:lost', { roomId: 'room-L2' });
        await drainMicrotasks();
        const after = getSkipCounter('lost', 'duplicate');

        expect(after).toBe(before);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// kind='onGained' → 'gained' wire-up (same call site, opposite branch)
// ────────────────────────────────────────────────────────────────────────────

describe('wire-up: _dispatch(onGained) duplicate → recordCoordDispatchSkipped(gained, duplicate)', () => {
    test('second ownership:gained for same roomId within window ticks {kind=gained, reason=duplicate} by 1', async () => {
        const { ownership, advance } = buildCoord({ windowMs: 5000 });

        ownership.emit('ownership:gained', { roomId: 'room-G1' });
        await drainMicrotasks();

        const before = getSkipCounter('gained', 'duplicate');
        advance(250);
        ownership.emit('ownership:gained', { roomId: 'room-G1' });
        await drainMicrotasks();
        const after = getSkipCounter('gained', 'duplicate');

        expect(after).toBe(before + 1);
    });

    test('first ownership:gained for a fresh roomId does NOT tick {kind=gained, reason=duplicate}', async () => {
        const { ownership } = buildCoord({ windowMs: 5000 });

        const before = getSkipCounter('gained', 'duplicate');
        ownership.emit('ownership:gained', { roomId: 'room-G2' });
        await drainMicrotasks();
        const after = getSkipCounter('gained', 'duplicate');

        expect(after).toBe(before);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// Out-of-window negative — guard rolls over correctly when the dedup window
// elapses, so the recorder must NOT be called on the second dispatch.
// ────────────────────────────────────────────────────────────────────────────

describe('wire-up: dedup window elapsed → recordCoordDispatchSkipped NOT called', () => {
    test('second ownership:lost for same roomId past the 5s window does NOT tick the skip counter', async () => {
        const { ownership, advance } = buildCoord({ windowMs: 5000 });

        ownership.emit('ownership:lost', { roomId: 'room-L3' });
        await drainMicrotasks();

        const before = getSkipCounter('lost', 'duplicate');
        advance(5001); // just past the window
        ownership.emit('ownership:lost', { roomId: 'room-L3' });
        await drainMicrotasks();
        const after = getSkipCounter('lost', 'duplicate');

        expect(after).toBe(before);
    });
});
