// test/room-ownership-service-handoff-metric-wireup.test.js
//
// Wire-up regression test for the lambda bindings at
// src/services/room-ownership-service.ts:226-232 (_onGained) and :261-267
// (_onLost) that connect the W2.7 ownership-handoff observability surface
// to the real Prometheus recorder in src/observability/metrics.ts.
//
// Pre-existing coverage gap (verified 2026-06-07):
//   - test/metrics.test.js:606-... exercises recordOwnerHandoff(...)
//     directly via the recorder — registry-side correctness only.
//   - test/room-ownership-service{,.edge,.scope}.test.js cover the
//     service's claim/release/getEntity/getOwner logic but
//     `grep -n "recordOwnerHandoff\|cluster_owner_handoffs"` returns
//     ZERO hits across all three suites — no test asserts the metric
//     binding from the service side.
//   Neither side asserts that the two handler call sites actually
//   bind to the recorder. A refactor that drops one of the
//   `m.recordOwnerHandoff(...)` calls or rebinds it to a different
//   recorder would silently stop the {from_node_id, to_node_id,
//   room_class} time-series from incrementing, and on-call would
//   conclude "no handoffs happening" instead of "metric broken."
//
// This file is the sibling to test/message-router-peer-publish-failure-
// wireup.test.js (hub#1397) — together they fully regression-protect
// the W2.7 metric pair (cluster_owner_handoffs_total +
// peer_publish_failures_total).
//
// Test shape: construct a real RoomOwnershipService with a minimal
// EventEmitter as `scope` so _attachListeners() subscribes our
// _onGained/_onLost handlers via the real scope.on() path. Emit the
// scope's ownership event with each channel-prefix + node-id tuple,
// then snapshot the counter and assert the expected label tuple
// ticked by exactly 1.

'use strict';

const { EventEmitter } = require('events');

// Import the JS-compiled service (matches how src/server.ts consumes it
// in production). The .ts source is at src/services/room-ownership-service.ts.
const { RoomOwnershipService } = require('../src/services/room-ownership-service');

let metrics;
let warnSpy;

beforeEach(() => {
    jest.resetModules();
    metrics = require('../src/observability/metrics');
    // Silence the expected `[metrics] recordOwnerHandoff: unknown room_class`
    // warning that the cardinality guard emits for the 'feed' prefix case.
    // Asserting that the warning fired is already covered by
    // test/metrics.test.js — this file only asserts the wire-up binding.
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    if (warnSpy) warnSpy.mockRestore();
});

function getCounterValueByLabels(registry, metricName, wantedLabels) {
    const snapshot = registry.getSnapshot();
    const sample = snapshot.metrics.find((m) => {
        if (m.name !== metricName || m.type !== 'counter') return false;
        const labels = m.labels || {};
        return Object.entries(wantedLabels).every(([k, v]) => labels[k] === v);
    });
    return sample ? sample.value : 0;
}

// Construct a service through the scope path. EventEmitter satisfies the
// .on()/.off() surface that _attachListeners() needs; ownership events
// are then driven by emit('ownership:gained' | 'ownership:lost', payload).
// The legacy raw-deps path would also work but requires three mocks; scope
// is the production path on the gateway since DC v0.6.7+ so this mirrors
// reality more closely.
function makeService(nodeId = 'nodeA') {
    const scope = new EventEmitter();
    const svc = new RoomOwnershipService({
        scope,
        nodeId,
        logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    });
    return { svc, scope };
}

// Channel-prefix → expected room_class label per _roomClassFromChannel
// at src/services/room-ownership-service.ts:47-52.
const ROOM_CLASS_CASES = [
    { channelPrefix: 'chat', resourceId: 'chat:room-1', expectedClass: 'chat' },
    { channelPrefix: 'doc', resourceId: 'doc:doc-1', expectedClass: 'doc' },
    { channelPrefix: 'call', resourceId: 'call:call-1', expectedClass: 'call' },
    { channelPrefix: 'feed', resourceId: 'feed:weather-1', expectedClass: 'unknown' },
];

// ────────────────────────────────────────────────────────────────────────────
// _onGained → metrics.recordOwnerHandoff (PR-W2.7, room-ownership-service.ts:226)
// ────────────────────────────────────────────────────────────────────────────

describe('wire-up: RoomOwnershipService._onGained → metrics.recordOwnerHandoff', () => {
    test.each(ROOM_CLASS_CASES)(
        '$channelPrefix: prefix resourceId emits cluster_owner_handoffs_total{room_class=$expectedClass}',
        ({ resourceId, expectedClass }) => {
            const { scope } = makeService('nodeA');
            const labels = { from_node_id: 'nodeA', to_node_id: 'nodeB', room_class: expectedClass };
            const before = getCounterValueByLabels(
                metrics.getRegistry(), 'cluster_owner_handoffs_total', labels,
            );

            scope.emit('ownership:gained', {
                resourceId,
                newOwnerId: 'nodeB',
                previousOwnerId: 'nodeA',
            });

            const after = getCounterValueByLabels(
                metrics.getRegistry(), 'cluster_owner_handoffs_total', labels,
            );
            expect(after).toBe(before + 1);
        },
    );

    test('first-claim (no previousOwnerId) does NOT emit a handoff (source guard at :222)', () => {
        const { scope } = makeService('nodeA');
        const snapshotBefore = metrics.getRegistry().getSnapshot();
        const beforeTotal = snapshotBefore.metrics
            .filter((m) => m.name === 'cluster_owner_handoffs_total')
            .reduce((sum, m) => sum + (m.value || 0), 0);

        // First-claim: previousOwnerId absent — comment at :213-216 explains
        // these are not handoffs, they're new assignments observable via
        // room_active_count instead.
        scope.emit('ownership:gained', {
            resourceId: 'chat:fresh-room',
            newOwnerId: 'nodeA',
            // previousOwnerId intentionally omitted
        });

        const snapshotAfter = metrics.getRegistry().getSnapshot();
        const afterTotal = snapshotAfter.metrics
            .filter((m) => m.name === 'cluster_owner_handoffs_total')
            .reduce((sum, m) => sum + (m.value || 0), 0);
        expect(afterTotal).toBe(beforeTotal);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// _onLost → metrics.recordOwnerHandoff (PR-W2.7, room-ownership-service.ts:261)
// ────────────────────────────────────────────────────────────────────────────

describe('wire-up: RoomOwnershipService._onLost → metrics.recordOwnerHandoff', () => {
    test.each(ROOM_CLASS_CASES)(
        '$channelPrefix: prefix resourceId emits cluster_owner_handoffs_total{room_class=$expectedClass}',
        ({ resourceId, expectedClass }) => {
            const { scope } = makeService('nodeA');
            const labels = { from_node_id: 'nodeA', to_node_id: 'nodeC', room_class: expectedClass };
            const before = getCounterValueByLabels(
                metrics.getRegistry(), 'cluster_owner_handoffs_total', labels,
            );

            // _onLost payload: previousOwnerId defaults to this.nodeId (we
            // just lost it). newOwnerId is the post-handoff owner. The
            // recorder receives (fromNodeId, ownerId, roomClass) where
            // fromNodeId = previousOwnerId || this.nodeId = 'nodeA'.
            scope.emit('ownership:lost', {
                resourceId,
                newOwnerId: 'nodeC',
                previousOwnerId: 'nodeA',
            });

            const after = getCounterValueByLabels(
                metrics.getRegistry(), 'cluster_owner_handoffs_total', labels,
            );
            expect(after).toBe(before + 1);
        },
    );

    test('self-handoff (fromNodeId === ownerId) does NOT emit a handoff (source guard at :257)', () => {
        const { scope } = makeService('nodeA');
        const snapshotBefore = metrics.getRegistry().getSnapshot();
        const beforeTotal = snapshotBefore.metrics
            .filter((m) => m.name === 'cluster_owner_handoffs_total')
            .reduce((sum, m) => sum + (m.value || 0), 0);

        // Self-handoff: previousOwnerId == newOwnerId. The from→to arrow
        // collapses to a no-op so the source guards against it explicitly.
        scope.emit('ownership:lost', {
            resourceId: 'doc:noop',
            newOwnerId: 'nodeA',
            previousOwnerId: 'nodeA',
        });

        const snapshotAfter = metrics.getRegistry().getSnapshot();
        const afterTotal = snapshotAfter.metrics
            .filter((m) => m.name === 'cluster_owner_handoffs_total')
            .reduce((sum, m) => sum + (m.value || 0), 0);
        expect(afterTotal).toBe(beforeTotal);
    });
});
