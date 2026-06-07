// test/cluster/cluster-health-contract.test.js
//
// Contract coverage for `src/cluster/cluster-health.ts`. Siblings the
// existing `split-brain-detection.test.js` which covers the canonical
// 6-state verdict matrix (N=1 trivially healthy / N>1 healthy /
// degraded / partitioned-from-redis / partitioned-from-gossip /
// partitioned-from-both) plus one combined NaN+negative input-clamping
// smoke test.
//
// What this file pins that the existing test does NOT:
//
//   1. `expectedClusterSize` normalization (cluster-health.ts:129-132)
//        - non-finite (NaN / Infinity / undefined) clamps to 1 → trivially
//          healthy regardless of peer signals
//        - fractional (2.7) → Math.floor → 2
//        - <=0 (0, -5) → clamps to 1
//
//   2. `gossipPeers` / `redisPeers` normalization (cluster-health.ts:133-138)
//        - fractional (2.7 → 2)
//        - Infinity (Number.isFinite false → 0)
//        - undefined (→ 0)
//
//   3. `redisReachable` Boolean coercion (cluster-health.ts:139)
//        - truthy non-bool ('yes' / 1 → true)
//        - falsy non-bool (0 / null / undefined / '' → false)
//
//   4. `emitSplitBrainMetric` fallback + best-effort contract
//      (cluster-health.ts:224-232):
//        - Hand-constructed { status: 'partitioned' } snapshot with no
//          `from` field → emits with `from='both'` (the `||` fallback
//          at line 226).
//        - `recordSplitBrainDetected` throwing → swallowed (try/catch
//          at lines 227-230), no rethrow, function returns normally.
//          Pins the "metrics are best-effort" contract documented in
//          the source.
//        - `status === 'healthy'` and `status === 'degraded'` snapshots
//          short-circuit before touching metrics at all (the early
//          return at line 225).
//
//   5. Previously-implicit case: N>1 with both peer counts 0 AND
//      `redisReachable: false` is STILL `partitioned from='both'`
//      (cluster-health.ts:189-197 ignores redisReachable when both
//      peer counts are zero). The existing test only sets
//      `redisReachable: true` for the both=0 case.
//
// A refactor that drops the `Number.isFinite` clamp, the `Math.floor`
// flooring, the `Boolean()` coercion, the `|| 'both'` fallback, or the
// best-effort try/catch — any of which is the kind of "tidy this up"
// move that looks harmless in code review — would flunk here before
// reaching main. The split-brain dashboard depends on every one of
// those guarantees holding.

'use strict';

const { clusterHealth, emitSplitBrainMetric } = require('../../src/cluster/cluster-health');

describe('clusterHealth() — expectedClusterSize normalization', () => {
    test('NaN expectedClusterSize → clamps to 1 → trivially healthy', () => {
        const snap = clusterHealth({
            gossipPeers: 0,
            redisPeers: 0,
            redisReachable: false,
            expectedClusterSize: NaN,
        });
        expect(snap.status).toBe('healthy');
        expect(snap.from).toBeUndefined();
    });

    test('Infinity expectedClusterSize → clamps to 1 → trivially healthy', () => {
        const snap = clusterHealth({
            gossipPeers: 0,
            redisPeers: 0,
            redisReachable: true,
            expectedClusterSize: Infinity,
        });
        expect(snap.status).toBe('healthy');
        expect(snap.from).toBeUndefined();
    });

    test('undefined expectedClusterSize → clamps to 1 → trivially healthy', () => {
        const snap = clusterHealth({
            gossipPeers: 5,
            redisPeers: 0,
            redisReachable: false,
            // expectedClusterSize intentionally omitted
        });
        expect(snap.status).toBe('healthy');
        expect(snap.from).toBeUndefined();
    });

    test('zero expectedClusterSize → clamps to 1 → trivially healthy', () => {
        const snap = clusterHealth({
            gossipPeers: 0,
            redisPeers: 0,
            redisReachable: false,
            expectedClusterSize: 0,
        });
        expect(snap.status).toBe('healthy');
    });

    test('negative expectedClusterSize → clamps to 1 → trivially healthy', () => {
        const snap = clusterHealth({
            gossipPeers: 0,
            redisPeers: 0,
            redisReachable: false,
            expectedClusterSize: -5,
        });
        expect(snap.status).toBe('healthy');
    });

    test('fractional expectedClusterSize (2.7) → Math.floor → 2 — partition logic still fires', () => {
        const snap = clusterHealth({
            gossipPeers: 0,
            redisPeers: 0,
            redisReachable: true,
            expectedClusterSize: 2.7,
        });
        // At N>=2, both=0 ⇒ partitioned from=both (not the N=1 short-circuit)
        expect(snap.status).toBe('partitioned');
        expect(snap.from).toBe('both');
    });
});

describe('clusterHealth() — gossipPeers / redisPeers normalization', () => {
    test('fractional gossipPeers (2.7) → floor to 2 in snapshot', () => {
        const snap = clusterHealth({
            gossipPeers: 2.7,
            redisPeers: 2,
            redisReachable: true,
            expectedClusterSize: 3,
        });
        expect(snap.gossipPeers).toBe(2);
        expect(snap.status).toBe('healthy');
    });

    test('fractional redisPeers (4.9) → floor to 4 in snapshot', () => {
        const snap = clusterHealth({
            gossipPeers: 4,
            redisPeers: 4.9,
            redisReachable: true,
            expectedClusterSize: 5,
        });
        expect(snap.redisPeers).toBe(4);
        expect(snap.status).toBe('healthy');
    });

    test('Infinity peer counts → clamp to 0 (Number.isFinite false)', () => {
        const snap = clusterHealth({
            gossipPeers: Infinity,
            redisPeers: Infinity,
            redisReachable: true,
            expectedClusterSize: 2,
        });
        // Both clamped to 0 → partitioned from=both at N>1
        expect(snap.gossipPeers).toBe(0);
        expect(snap.redisPeers).toBe(0);
        expect(snap.status).toBe('partitioned');
        expect(snap.from).toBe('both');
    });

    test('undefined peer counts → clamp to 0', () => {
        const snap = clusterHealth({
            // gossipPeers + redisPeers intentionally omitted
            redisReachable: true,
            expectedClusterSize: 2,
        });
        expect(snap.gossipPeers).toBe(0);
        expect(snap.redisPeers).toBe(0);
        expect(snap.status).toBe('partitioned');
        expect(snap.from).toBe('both');
    });

    test('fractional positive < 1 (0.4) → floor to 0 → triggers register-side partition', () => {
        const snap = clusterHealth({
            gossipPeers: 2,
            redisPeers: 0.4,
            redisReachable: true,
            expectedClusterSize: 3,
        });
        expect(snap.redisPeers).toBe(0);
        expect(snap.status).toBe('partitioned');
        expect(snap.from).toBe('redis');
    });
});

describe('clusterHealth() — redisReachable Boolean coercion', () => {
    test("truthy non-bool 'yes' coerces to true → healthy", () => {
        const snap = clusterHealth({
            gossipPeers: 1,
            redisPeers: 1,
            redisReachable: 'yes',
            expectedClusterSize: 2,
        });
        expect(snap.redisReachable).toBe(true);
        expect(snap.status).toBe('healthy');
    });

    test('truthy non-bool 1 coerces to true → healthy', () => {
        const snap = clusterHealth({
            gossipPeers: 1,
            redisPeers: 1,
            redisReachable: 1,
            expectedClusterSize: 2,
        });
        expect(snap.redisReachable).toBe(true);
        expect(snap.status).toBe('healthy');
    });

    test('falsy non-bool 0 coerces to false → degraded when peers OK', () => {
        const snap = clusterHealth({
            gossipPeers: 1,
            redisPeers: 1,
            redisReachable: 0,
            expectedClusterSize: 2,
        });
        expect(snap.redisReachable).toBe(false);
        expect(snap.status).toBe('degraded');
    });

    test('falsy non-bool null coerces to false → degraded when peers OK', () => {
        const snap = clusterHealth({
            gossipPeers: 1,
            redisPeers: 1,
            redisReachable: null,
            expectedClusterSize: 2,
        });
        expect(snap.redisReachable).toBe(false);
        expect(snap.status).toBe('degraded');
    });

    test("falsy empty string '' coerces to false → degraded when peers OK", () => {
        const snap = clusterHealth({
            gossipPeers: 1,
            redisPeers: 1,
            redisReachable: '',
            expectedClusterSize: 2,
        });
        expect(snap.redisReachable).toBe(false);
        expect(snap.status).toBe('degraded');
    });

    test('undefined redisReachable coerces to false', () => {
        const snap = clusterHealth({
            gossipPeers: 1,
            redisPeers: 1,
            // redisReachable intentionally omitted
            expectedClusterSize: 2,
        });
        expect(snap.redisReachable).toBe(false);
    });
});

describe('clusterHealth() — both peers 0 + redis unreachable at N>1', () => {
    // The existing split-brain test only sets `redisReachable: true` for
    // the both=0 case. The source short-circuits at lines 189-197 BEFORE
    // checking redisReachable, so a future reorder could accidentally
    // demote this to 'degraded' (or worse, 'healthy'). Pin it.
    test('both substrates report 0 peers + redis unreachable → still partitioned from=both', () => {
        const snap = clusterHealth({
            gossipPeers: 0,
            redisPeers: 0,
            redisReachable: false,
            expectedClusterSize: 3,
        });
        expect(snap.status).toBe('partitioned');
        expect(snap.from).toBe('both');
        expect(snap.redisReachable).toBe(false);
    });
});

describe('emitSplitBrainMetric() — fallback + best-effort contract', () => {
    test("partitioned snapshot with NO 'from' field → emits with from='both' fallback", () => {
        const metrics = require('../../src/observability/metrics');
        const before = metrics.renderPrometheusText();
        const baselineBoth = (
            before.match(/^cluster_split_brain_detected_total\{[^}]*from="both"[^}]*\}\s+(\d+)/m)
            || [0, '0']
        )[1];

        // Hand-construct a partitioned snapshot WITHOUT the `from` field
        // (e.g. simulating a corrupted snapshot or future code path that
        // forgets to set `from`). The `|| 'both'` fallback at
        // cluster-health.ts:226 should kick in.
        emitSplitBrainMetric({
            status: 'partitioned',
            gossipPeers: 1,
            redisPeers: 1,
            redisReachable: true,
            // from intentionally omitted
        });

        const after = metrics.renderPrometheusText();
        const newBoth = (
            after.match(/^cluster_split_brain_detected_total\{[^}]*from="both"[^}]*\}\s+(\d+)/m)
            || [0, '0']
        )[1];
        expect(Number(newBoth)).toBe(Number(baselineBoth) + 1);
    });

    test('healthy snapshot → no-op, no metric emission', () => {
        const metrics = require('../../src/observability/metrics');
        const before = metrics.renderPrometheusText();

        emitSplitBrainMetric({
            status: 'healthy',
            gossipPeers: 1,
            redisPeers: 1,
            redisReachable: true,
        });

        const after = metrics.renderPrometheusText();
        // No new partitioned counter rows; the totals for all three sources
        // are unchanged.
        for (const from of ['gossip', 'redis', 'both']) {
            const re = new RegExp(
                `^cluster_split_brain_detected_total\\{[^}]*\\bfrom="${from}"[^}]*\\}\\s+(\\d+)`,
                'm',
            );
            const beforeN = Number((before.match(re) || [0, '0'])[1]);
            const afterN = Number((after.match(re) || [0, '0'])[1]);
            expect(afterN).toBe(beforeN);
        }
    });

    test('degraded snapshot → no-op, no metric emission', () => {
        const metrics = require('../../src/observability/metrics');
        const before = metrics.renderPrometheusText();

        emitSplitBrainMetric({
            status: 'degraded',
            gossipPeers: 2,
            redisPeers: 2,
            redisReachable: false,
        });

        const after = metrics.renderPrometheusText();
        for (const from of ['gossip', 'redis', 'both']) {
            const re = new RegExp(
                `^cluster_split_brain_detected_total\\{[^}]*\\bfrom="${from}"[^}]*\\}\\s+(\\d+)`,
                'm',
            );
            const beforeN = Number((before.match(re) || [0, '0'])[1]);
            const afterN = Number((after.match(re) || [0, '0'])[1]);
            expect(afterN).toBe(beforeN);
        }
    });

    test('recordSplitBrainDetected throwing → swallowed, no rethrow', () => {
        // The cluster-health module captures the metrics export at require
        // time, so we have to load a fresh copy of cluster-health AFTER
        // mocking the metrics module — otherwise the original (non-throwing)
        // binding is in scope.
        jest.isolateModules(() => {
            jest.doMock('../../src/observability/metrics', () => ({
                recordSplitBrainDetected: () => {
                    throw new Error('metrics backend exploded');
                },
            }));
            // eslint-disable-next-line global-require
            const fresh = require('../../src/cluster/cluster-health');

            // Should NOT throw despite the recordSplitBrainDetected backend
            // tossing an exception. Pins the "metrics are best-effort"
            // contract at cluster-health.ts:227-230.
            expect(() => {
                fresh.emitSplitBrainMetric({
                    status: 'partitioned',
                    gossipPeers: 1,
                    redisPeers: 0,
                    redisReachable: true,
                    from: 'redis',
                });
            }).not.toThrow();
        });
    });

    test('recordSplitBrainDetected throwing on fallback path → also swallowed', () => {
        // Same swallow guarantee, but exercising the `from || 'both'`
        // fallback in the same hop — pins that the catch wraps BOTH the
        // recorder call and any work the recorder does internally.
        jest.isolateModules(() => {
            jest.doMock('../../src/observability/metrics', () => ({
                recordSplitBrainDetected: () => {
                    throw new Error('metrics backend exploded');
                },
            }));
            // eslint-disable-next-line global-require
            const fresh = require('../../src/cluster/cluster-health');

            expect(() => {
                fresh.emitSplitBrainMetric({
                    status: 'partitioned',
                    gossipPeers: 0,
                    redisPeers: 0,
                    redisReachable: true,
                    // from intentionally omitted — hits the `|| 'both'` fallback
                });
            }).not.toThrow();
        });
    });
});
