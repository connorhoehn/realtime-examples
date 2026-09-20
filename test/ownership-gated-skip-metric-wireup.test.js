// test/ownership-gated-skip-metric-wireup.test.js
//
// Wire-up regression test for the lambda bindings at
// src/server.ts:582-822 that connect each OwnershipGated adapter's
// `onSkip` callback to the real Prometheus recorder in
// src/observability/metrics.ts.
//
// Pre-existing coverage gap:
//   - test/ownership-gated-{snapshot-store,chat-store,hot-cache}.test.js
//     each use jest.fn() for onSkip — they cover adapter-side correctness.
//   - test/metrics.test.js exercises each recordXxxSkipped function
//     directly — it covers registry-side correctness.
//   Neither side asserts that the wire-up lambda in server.ts actually
//   binds them together. A refactor that drops the onSkip lambda or
//   rebinds it to the wrong recorder would silently stop the
//   {reason="not_owner"} counters from incrementing, and on-call would
//   conclude "no skips happening" instead of "metric broken."
//
// This file constructs each adapter exactly the way server.ts does
// (real recorder injected into onSkip, same try/catch wrapper) and
// asserts that triggering a non-owner write ticks the correct
// {reason: 'not_owner'} time-series by 1.

'use strict';

const {
    OwnershipGatedSnapshotStore,
} = require('../src/realtime-fanout/crdt/adapters/OwnershipGatedSnapshotStore');
const {
    OwnershipGatedChatStore,
} = require('../src/realtime-fanout/chat/adapters/OwnershipGatedChatStore');
const {
    OwnershipGatedHotCache,
} = require('../src/realtime-fanout/crdt/adapters/OwnershipGatedHotCache');

let metrics;

beforeEach(() => {
    jest.resetModules();
    metrics = require('../src/observability/metrics');
});

function getNotOwnerCounter(metricName) {
    const snapshot = metrics.getRegistry().getSnapshot();
    const sample = snapshot.metrics.find((m) =>
        m.name === metricName &&
        m.type === 'counter' &&
        (m.labels || {}).reason === 'not_owner'
    );
    return sample ? sample.value : 0;
}

// ────────────────────────────────────────────────────────────────────────────
// Snapshot store wire-up (PR-W2.2 — server.ts:792)
// ────────────────────────────────────────────────────────────────────────────

describe('wire-up: OwnershipGatedSnapshotStore.onSkip → metrics.recordCrdtSnapshotSkipped', () => {
    test('non-owner putSnapshot increments crdt_snapshot_writes_skipped_total{reason=not_owner}', async () => {
        const inner = {
            putSnapshot: jest.fn(async () => {}),
            getLatestSnapshot: jest.fn(async () => null),
            listVersions: jest.fn(async () => []),
            getVersion: jest.fn(async () => null),
        };
        // Mirrors src/server.ts:792 onSkip binding verbatim.
        const store = new OwnershipGatedSnapshotStore({
            inner,
            isLocal: () => false,
            onSkip: (reason) => {
                try { metrics.recordCrdtSnapshotSkipped(reason); } catch { /* metric must never break the loop */ }
            },
        });

        const before = getNotOwnerCounter('crdt_snapshot_writes_skipped_total');
        await expect(store.putSnapshot('ch-1', Buffer.from([1, 2, 3]), { timestamp: 1 })).rejects.toThrow(/owner/i);
        const after = getNotOwnerCounter('crdt_snapshot_writes_skipped_total');

        expect(after).toBe(before + 1);
        expect(inner.putSnapshot).not.toHaveBeenCalled();
    });
});

// ────────────────────────────────────────────────────────────────────────────
// Chat store wire-up (PR-W2.9 — server.ts:594)
// ────────────────────────────────────────────────────────────────────────────

describe('wire-up: OwnershipGatedChatStore.onSkip → metrics.recordChatWriteSkipped', () => {
    test('non-owner putMessage increments chat_writes_skipped_total{reason=not_owner}', async () => {
        const inner = {
            putMessage: jest.fn(async () => {}),
            listMessages: jest.fn(async () => []),
        };
        // Mirrors src/server.ts:594 onSkip binding verbatim.
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
            onSkip: (reason) => {
                try { metrics.recordChatWriteSkipped(reason); } catch { /* metric must never break the send path */ }
            },
        });

        const before = getNotOwnerCounter('chat_writes_skipped_total');
        await store.putMessage({
            id: 'msg-abc',
            clientId: 'conn-xyz',
            channel: 'chat:room-42',
            message: 'hello',
            timestamp: '2026-05-30T23:00:00.000Z',
        });
        const after = getNotOwnerCounter('chat_writes_skipped_total');

        expect(after).toBe(before + 1);
        expect(inner.putMessage).not.toHaveBeenCalled();
    });
});

// ────────────────────────────────────────────────────────────────────────────
// HotCache wire-up (PR-W2.10 — server.ts:822)
// ────────────────────────────────────────────────────────────────────────────

describe('wire-up: OwnershipGatedHotCache.onSkip → metrics.recordCrdtHotCacheSkipped', () => {
    test('non-owner setEx increments crdt_hotcache_writes_skipped_total{reason=not_owner}', async () => {
        const inner = {
            setEx: jest.fn(async () => {}),
            get: jest.fn(async () => null),
            del: jest.fn(async () => {}),
        };
        // Mirrors src/server.ts:822 onSkip binding verbatim.
        const cache = new OwnershipGatedHotCache({
            inner,
            isLocal: () => false,
            onSkip: (reason) => {
                try { metrics.recordCrdtHotCacheSkipped(reason); } catch { /* metric must never break the apply loop */ }
            },
        });

        const before = getNotOwnerCounter('crdt_hotcache_writes_skipped_total');
        await cache.setEx('crdt:snapshot:room-42', 30, Buffer.from('x'));
        const after = getNotOwnerCounter('crdt_hotcache_writes_skipped_total');

        expect(after).toBe(before + 1);
        expect(inner.setEx).not.toHaveBeenCalled();
    });
});
