// test/sweeper-leader-wireup.test.js
//
// Wire-up regression test for the leader-elected sweeper gates that
// `src/server.ts` injects into CallService (options-bag, ~line 913)
// and PresenceService (5th positional opts arg, ~line 654).
//
// Pre-existing coverage gap (surfaced by blocker #65, resolved as
// hub#1393 via operator decision Option B):
//   - test/sweeper-leader.test.js covers createSweeperLeader() in
//     isolation (helper-side correctness).
//   - test/metrics.test.js covers recordCleanupSkipped() directly
//     (registry-side correctness).
//   Neither side asserts that server.ts actually binds them together.
//   Before hub#1393, `grep -rn 'createSweeperLeader' src/ test/`
//   returned ZERO callers outside the helper module itself — the
//   sentinel claim was simply never made at boot, so at N>1 every
//   replica would have fired its call-sweep + presence-sweep ticks
//   instead of only the elected leader, and the
//   `cleanup_skipped_total{sweeper,reason=not_leader}` counters
//   would have stayed at zero forever even when skips were happening.
//
// This file constructs each service exactly the way server.ts now
// does (real recorder reachable via the inline call in
// presence-service.ts:764/810, or via the injected onSweepSkipped
// lambda in CallService) and asserts that triggering a tick while
// the leader closure returns false ticks the matching
// {sweeper, reason='not_leader'} time-series by 1.
//
// Mirrors the shape of test/ownership-gated-skip-metric-wireup.test.js
// (hub#1390), which covers the W2.2/W2.9/W2.10 OwnershipGated adapter
// onSkip → recordXxxSkipped composition pattern.

'use strict';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CallService } = require('../src/realtime-fanout/call/CallService');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PresenceService = require('../src/realtime-fanout/presence-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const metrics = require('../src/observability/metrics');

// NOTE: presence-service.ts imports `recordCleanupSkipped` directly at
// module load time and calls it inline at presence-service.ts:764/810.
// We deliberately do NOT call `jest.resetModules()` between tests, because
// resetting would give us a fresh `metrics` registry instance while
// presence-service still holds a stale binding to its original metrics
// module — causing the counter increment to land on a DIFFERENT registry
// than the one this test queries. Counter deltas (before / after) are
// computed against the live registry, so test isolation is preserved
// without needing module reset.

function getNotLeaderCounter(sweeper) {
    const snapshot = metrics.getRegistry().getSnapshot();
    const sample = snapshot.metrics.find((m) =>
        m.name === 'cleanup_skipped_total'
        && m.type === 'counter'
        && (m.labels || {}).sweeper === sweeper
        && (m.labels || {}).reason === 'not_leader'
    );
    return sample ? sample.value : 0;
}

function makeNoopLogger() {
    return {
        info: () => {},
        warn: () => {},
        debug: () => {},
        error: () => {},
    };
}

// ────────────────────────────────────────────────────────────────────────────
// CallService wire-up (hub#1393 — server.ts CallService options bag)
// ────────────────────────────────────────────────────────────────────────────
//
// The inviteSweep tick (CallService.ts:189-194) consults
// `sweeperIsLeader()` and, when it returns false, calls
// `onSweepSkipped('not_leader')` instead of running the sweep body.
// Server.ts binds onSweepSkipped to recordCleanupSkipped('call_invite', r)
// via a try/catch wrapper.

describe('wire-up: CallService.onSweepSkipped → metrics.recordCleanupSkipped(call_invite, not_leader)', () => {
    test('non-leader inviteSweep tick increments cleanup_skipped_total{sweeper=call_invite,reason=not_leader}', () => {
        jest.useFakeTimers();
        let service = null;
        try {
            // Minimal mocks — the sweep tick exits early when
            // sweeperIsLeader returns false, so messageRouter / stateStore
            // are never touched on the skip path.
            const messageRouter = {
                registerCustomHandler: () => {},
                addEventListener: () => {},
                sendToClient: () => {},
                sendToChannel: () => {},
                localClients: new Map(),
            };

            // Mirrors src/server.ts CallService construction verbatim —
            // sweeperIsLeader closure returns false (non-leader),
            // onSweepSkipped routes through the same try/catch wrapper
            // used in server.ts.
            service = new CallService({ insecureAllowAll: true,
                messageRouter,
                logger: makeNoopLogger(),
                sweeperIsLeader: () => false,
                onSweepSkipped: (reason) => {
                    try { metrics.recordCleanupSkipped('call_invite', reason); }
                    catch { /* metric hook must not crash the tick */ }
                },
            });

            const before = getNotLeaderCounter('call_invite');
            // Advance past INVITE_SWEEP_INTERVAL_MS = 15_000 so the
            // setInterval callback fires at least once.
            jest.advanceTimersByTime(15_100);
            const after = getNotLeaderCounter('call_invite');

            expect(after).toBe(before + 1);
        } finally {
            if (service && typeof service.shutdown === 'function') {
                try { service.shutdown(); } catch { /* ignore */ }
            } else if (service && typeof service.stop === 'function') {
                try { service.stop(); } catch { /* ignore */ }
            }
            jest.useRealTimers();
        }
    });

    test('leader inviteSweep tick does NOT increment the skip counter', () => {
        jest.useFakeTimers();
        let service = null;
        try {
            const messageRouter = {
                registerCustomHandler: () => {},
                addEventListener: () => {},
                sendToClient: () => {},
                sendToChannel: () => {},
                localClients: new Map(),
            };

            service = new CallService({ insecureAllowAll: true,
                messageRouter,
                logger: makeNoopLogger(),
                sweeperIsLeader: () => true,
                onSweepSkipped: (reason) => {
                    try { metrics.recordCleanupSkipped('call_invite', reason); }
                    catch { /* metric hook must not crash the tick */ }
                },
            });

            const before = getNotLeaderCounter('call_invite');
            jest.advanceTimersByTime(15_100);
            const after = getNotLeaderCounter('call_invite');

            expect(after).toBe(before);
        } finally {
            if (service && typeof service.shutdown === 'function') {
                try { service.shutdown(); } catch { /* ignore */ }
            } else if (service && typeof service.stop === 'function') {
                try { service.stop(); } catch { /* ignore */ }
            }
            jest.useRealTimers();
        }
    });
});

// ────────────────────────────────────────────────────────────────────────────
// PresenceService wire-up (hub#1393 — server.ts PresenceService 5th opts arg)
// ────────────────────────────────────────────────────────────────────────────
//
// PresenceService.cleanupStaleClients() (presence-service.ts:763) and
// cleanupStalePresence() (presence-service.ts:809) consult
// `_sweeperIsLeader()` and, when it returns false, call
// `recordCleanupSkipped('presence_stale_clients', 'not_leader')` INLINE.
// Server.ts wires only `sweeperIsLeader` via the 5th opts arg — there
// is no separate onSweepSkipped, by design (the in-line recorder call
// is intentional and well-covered by metrics.test.js).

describe('wire-up: PresenceService.sweeperIsLeader → metrics.recordCleanupSkipped(presence_stale_clients, not_leader)', () => {
    test('non-leader cleanupStaleClients increments cleanup_skipped_total{sweeper=presence_stale_clients,reason=not_leader}', () => {
        const messageRouter = {
            registerCustomHandler: () => {},
            addEventListener: () => {},
            sendToClient: () => {},
            sendToChannel: () => {},
            localClients: new Map(),
        };
        const nodeManager = { nodeId: 'test-node' };

        // Mirrors src/server.ts PresenceService construction verbatim —
        // 5th opts arg with sweeperIsLeader closure returning false.
        const svc = new PresenceService(
            messageRouter,
            nodeManager,
            makeNoopLogger(),
            null,
            { sweeperIsLeader: () => false },
        );

        const before = getNotLeaderCounter('presence_stale_clients');
        svc.cleanupStaleClients();
        const after = getNotLeaderCounter('presence_stale_clients');

        expect(after).toBe(before + 1);
    });

    test('non-leader cleanupStalePresence also increments the same counter', () => {
        const messageRouter = {
            registerCustomHandler: () => {},
            addEventListener: () => {},
            sendToClient: () => {},
            sendToChannel: () => {},
            localClients: new Map(),
        };
        const nodeManager = { nodeId: 'test-node' };

        const svc = new PresenceService(
            messageRouter,
            nodeManager,
            makeNoopLogger(),
            null,
            { sweeperIsLeader: () => false },
        );

        const before = getNotLeaderCounter('presence_stale_clients');
        svc.cleanupStalePresence();
        const after = getNotLeaderCounter('presence_stale_clients');

        expect(after).toBe(before + 1);
    });

    test('leader cleanupStaleClients does NOT increment the skip counter', () => {
        const messageRouter = {
            registerCustomHandler: () => {},
            addEventListener: () => {},
            sendToClient: () => {},
            sendToChannel: () => {},
            localClients: new Map(),
        };
        const nodeManager = { nodeId: 'test-node' };

        const svc = new PresenceService(
            messageRouter,
            nodeManager,
            makeNoopLogger(),
            null,
            { sweeperIsLeader: () => true },
        );

        const before = getNotLeaderCounter('presence_stale_clients');
        svc.cleanupStaleClients();
        const after = getNotLeaderCounter('presence_stale_clients');

        expect(after).toBe(before);
    });
});
