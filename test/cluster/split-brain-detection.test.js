// test/cluster/split-brain-detection.test.js
/**
 * Split-brain detection (PR-W3.4).
 *
 * Per /tmp/PLAN-NEXT-WEEKS.md Week 3 #4: BOTH gossip AND Redis health
 * must be checked before declaring the cluster healthy. The combined
 * verdict drives /ready (503 on partitioned) and exposes 3 fields on
 * /health. A bounded `cluster_split_brain_detected_total{from}`
 * counter increments when partitioned is detected.
 *
 * Covered cases:
 *   - N=1 trivially healthy regardless of substrate state
 *   - Healthy: gossip ≥1, register ≥1, redis reachable
 *   - Degraded: gossip ≥1, register ≥1, redis UNREACHABLE
 *     → /ready still 200
 *   - Partitioned (from='redis'): gossip says 2 peers, register says 0
 *     → /ready 503, metric increments
 *   - Partitioned (from='gossip'): gossip says 0 peers, register says 1
 *     → /ready 503, metric increments
 *   - Partitioned (from='both'): both substrates report 0 peers at N>1
 *   - Cardinality: the metric only accepts the 3 enumerated `from` values
 */

'use strict';

const { clusterHealth, emitSplitBrainMetric } = require('../../src/cluster/cluster-health');
const metrics = require('../../src/observability/metrics');

describe('clusterHealth() — pure verdict function', () => {
    test('N=1: trivially healthy regardless of any peer signal', () => {
        const cases = [
            { gossipPeers: 0, redisPeers: 0, redisReachable: false },
            { gossipPeers: 5, redisPeers: 0, redisReachable: true },
            { gossipPeers: 0, redisPeers: 7, redisReachable: false },
        ];
        for (const partial of cases) {
            const snap = clusterHealth({ ...partial, expectedClusterSize: 1 });
            expect(snap.status).toBe('healthy');
            expect(snap.from).toBeUndefined();
        }
    });

    test('N>1: all three signals OK → healthy', () => {
        const snap = clusterHealth({
            gossipPeers: 1,
            redisPeers: 1,
            redisReachable: true,
            expectedClusterSize: 2,
        });
        expect(snap.status).toBe('healthy');
        expect(snap.gossipPeers).toBe(1);
        expect(snap.redisPeers).toBe(1);
        expect(snap.redisReachable).toBe(true);
        expect(snap.from).toBeUndefined();
    });

    test('N>1: gossip OK + register OK but Redis unreachable → degraded', () => {
        const snap = clusterHealth({
            gossipPeers: 2,
            redisPeers: 2,
            redisReachable: false,
            expectedClusterSize: 3,
        });
        expect(snap.status).toBe('degraded');
        expect(snap.from).toBeUndefined();
    });

    test('N>1: gossip says 2 peers, register says 0 → partitioned from=redis', () => {
        const snap = clusterHealth({
            gossipPeers: 2,
            redisPeers: 0,
            redisReachable: true,
            expectedClusterSize: 3,
        });
        expect(snap.status).toBe('partitioned');
        expect(snap.from).toBe('redis');
    });

    test('N>1: gossip says 0, register says 1 → partitioned from=gossip', () => {
        const snap = clusterHealth({
            gossipPeers: 0,
            redisPeers: 1,
            redisReachable: true,
            expectedClusterSize: 2,
        });
        expect(snap.status).toBe('partitioned');
        expect(snap.from).toBe('gossip');
    });

    test('N>1: both substrates report 0 peers → partitioned from=both', () => {
        const snap = clusterHealth({
            gossipPeers: 0,
            redisPeers: 0,
            redisReachable: true,
            expectedClusterSize: 2,
        });
        expect(snap.status).toBe('partitioned');
        expect(snap.from).toBe('both');
    });

    test('non-finite inputs are clamped to safe defaults', () => {
        const snap = clusterHealth({
            gossipPeers: NaN,
            redisPeers: -3,
            redisReachable: true,
            expectedClusterSize: 2,
        });
        // NaN→0, -3→0, both zero at N=2 → partitioned both
        expect(snap.gossipPeers).toBe(0);
        expect(snap.redisPeers).toBe(0);
        expect(snap.status).toBe('partitioned');
        expect(snap.from).toBe('both');
    });
});

describe('cluster_split_brain_detected_total metric', () => {
    function countTotalForFrom(prom, from) {
        const re = new RegExp(
            `^cluster_split_brain_detected_total\\{[^}]*\\bfrom="${from}"[^}]*\\}\\s+(\\d+(?:\\.\\d+)?)`,
            'm',
        );
        const m = prom.match(re);
        return m ? Number(m[1]) : 0;
    }

    test('emitSplitBrainMetric increments only on partitioned snapshots, per from', () => {
        const before = metrics.renderPrometheusText();
        const baselineGossip = countTotalForFrom(before, 'gossip');
        const baselineRedis = countTotalForFrom(before, 'redis');
        const baselineBoth = countTotalForFrom(before, 'both');

        // healthy: no increment
        emitSplitBrainMetric(clusterHealth({
            gossipPeers: 1, redisPeers: 1, redisReachable: true, expectedClusterSize: 2,
        }));
        // degraded: no increment
        emitSplitBrainMetric(clusterHealth({
            gossipPeers: 1, redisPeers: 1, redisReachable: false, expectedClusterSize: 2,
        }));
        // partitioned from=redis: +1
        emitSplitBrainMetric(clusterHealth({
            gossipPeers: 2, redisPeers: 0, redisReachable: true, expectedClusterSize: 3,
        }));
        // partitioned from=gossip: +1
        emitSplitBrainMetric(clusterHealth({
            gossipPeers: 0, redisPeers: 1, redisReachable: true, expectedClusterSize: 2,
        }));
        // partitioned from=both: +1
        emitSplitBrainMetric(clusterHealth({
            gossipPeers: 0, redisPeers: 0, redisReachable: true, expectedClusterSize: 2,
        }));

        const after = metrics.renderPrometheusText();
        expect(countTotalForFrom(after, 'gossip')).toBe(baselineGossip + 1);
        expect(countTotalForFrom(after, 'redis')).toBe(baselineRedis + 1);
        expect(countTotalForFrom(after, 'both')).toBe(baselineBoth + 1);
    });

    test('cardinality is bounded to exactly 3 from values', () => {
        // Unknown `from` is silently dropped at the call-site guard.
        metrics.recordSplitBrainDetected('not-a-real-from');
        metrics.recordSplitBrainDetected(undefined);
        metrics.recordSplitBrainDetected('');
        // No new label set should be created.
        const prom = metrics.renderPrometheusText();
        const matches = prom.match(/^cluster_split_brain_detected_total\{[^}]*\bfrom="[^"]*"/gm) || [];
        const distinct = new Set(
            matches.map((line) => /from="([^"]*)"/.exec(line)[1]),
        );
        for (const v of distinct) {
            expect(['gossip', 'redis', 'both']).toContain(v);
        }
    });
});

describe('NodeManager + /ready + /health integration', () => {
    // F20 — readinessProbeReady() now tolerates 'partitioned' / 0-peer
    // snapshots inside a formation-grace window (WSG_CLUSTER_FORMATION_GRACE_MS,
    // default 180s). A fresh jest worker's process.uptime() is always well
    // under that default, so every readinessProbeReady() call here would be
    // "in grace" (reporting ready regardless of the partitioned scenario under
    // test) unless grace is disabled. These tests are exercising the strict,
    // post-grace gate, so turn grace off for this block.
    const ORIGINAL_GRACE_MS = process.env.WSG_CLUSTER_FORMATION_GRACE_MS;
    beforeEach(() => {
        process.env.WSG_CLUSTER_FORMATION_GRACE_MS = '0';
    });
    afterAll(() => {
        if (ORIGINAL_GRACE_MS === undefined) delete process.env.WSG_CLUSTER_FORMATION_GRACE_MS;
        else process.env.WSG_CLUSTER_FORMATION_GRACE_MS = ORIGINAL_GRACE_MS;
    });

    // Stub PeriodicSweep ergonomics: we call _refreshClusterHealthSnapshot()
    // directly so the periodic sweep is never installed in tests (avoids
    // open-handle warnings under jest).
    function makeRedis(opts = {}) {
        return {
            ping: jest.fn().mockImplementation(async () => {
                if (opts.reachable === false) throw new Error('redis down');
                return 'PONG';
            }),
            sCard: jest.fn().mockResolvedValue(0),
        };
    }
    function makeClusterManager(otherPeers) {
        return {
            state: () => 'joined',
            getMembers: () => otherPeers.map((id) => ({ id })),
        };
    }
    function makePeerRegister(otherPeers) {
        return {
            listPeers: jest.fn().mockResolvedValue(otherPeers.map((nodeId) => ({ nodeId, addr: 'x' }))),
        };
    }
    function silentLogger() {
        return {
            info: () => {}, debug: () => {}, warn: () => {}, error: () => {},
        };
    }

    let NodeManager;
    beforeAll(() => {
        // require lazily so the cluster-health constants pick up env overrides.
        NodeManager = require('../../src/core/node-manager');
    });

    test('N=1 healthy: /ready predicate true, snapshot.status=healthy', async () => {
        const nm = new NodeManager(makeRedis(), silentLogger());
        nm.markHttpReady(true);
        nm.attachClusterManager(null, 1);
        nm.attachPeerRegister(null);
        await nm._refreshClusterHealthSnapshot();
        expect(nm.getClusterHealth().status).toBe('healthy');
        expect(nm.readinessProbeReady()).toBe(true);
    });

    // Ghost-member regression (2026-08-20, colima 3-replica kill test):
    // getMembership() is the FULL map including dead entries, so counting its
    // size accumulated departed pods forever. The gauge must prefer
    // getAliveMembers() when the cluster manager exposes it.
    test('gossipPeers prefers getAliveMembers over the full membership map', async () => {
        const nm = new NodeManager(makeRedis({ reachable: true }), silentLogger());
        nm.markHttpReady(true);
        const cm = {
            state: () => 'joined',
            // Full map: self + 2 live peers + 2 dead ghosts = 5 entries.
            getMembership: () => new Map(
                ['self', 'peer-a', 'peer-b', 'ghost-1', 'ghost-2'].map((id) => [id, { id }]),
            ),
            // Alive view: self + 2 live peers.
            getAliveMembers: () => [{ id: 'self' }, { id: 'peer-a' }, { id: 'peer-b' }],
        };
        nm.attachClusterManager(cm, 3);
        nm.attachPeerRegister(makePeerRegister(['peer-a', 'peer-b']));
        await nm._refreshClusterHealthSnapshot();
        expect(nm.getClusterHealth().gossipPeers).toBe(2);
    });

    test('N=3 healthy: /ready 200 when all three signals OK', async () => {
        const nm = new NodeManager(makeRedis({ reachable: true }), silentLogger());
        nm.markHttpReady(true);
        nm.attachClusterManager(makeClusterManager(['peer-a', 'peer-b']), 3);
        nm.attachPeerRegister(makePeerRegister(['peer-a', 'peer-b']));
        await nm._refreshClusterHealthSnapshot();
        const snap = nm.getClusterHealth();
        expect(snap.status).toBe('healthy');
        expect(snap.gossipPeers).toBe(2);
        expect(snap.redisPeers).toBe(2);
        expect(snap.redisReachable).toBe(true);
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('N=3 degraded: Redis down but gossip+register OK → /ready still 200', async () => {
        const nm = new NodeManager(makeRedis({ reachable: false }), silentLogger());
        nm.markHttpReady(true);
        nm.attachClusterManager(makeClusterManager(['peer-a', 'peer-b']), 3);
        nm.attachPeerRegister(makePeerRegister(['peer-a', 'peer-b']));
        await nm._refreshClusterHealthSnapshot();
        const snap = nm.getClusterHealth();
        expect(snap.status).toBe('degraded');
        expect(snap.redisReachable).toBe(false);
        // Degraded is still serveable — /ready stays true.
        expect(nm.readinessProbeReady()).toBe(true);
    });

    test('N=3 partitioned (from=redis): gossip 2 peers, register 0 → /ready false, metric increments', async () => {
        const before = metrics.renderPrometheusText();
        const baseline = (before.match(/^cluster_split_brain_detected_total\{[^}]*from="redis"[^}]*\}\s+(\d+)/m) || [0, '0'])[1];

        const nm = new NodeManager(makeRedis({ reachable: true }), silentLogger());
        nm.markHttpReady(true);
        nm.attachClusterManager(makeClusterManager(['peer-a', 'peer-b']), 3);
        nm.attachPeerRegister(makePeerRegister([])); // register reports 0 peers
        await nm._refreshClusterHealthSnapshot();

        const snap = nm.getClusterHealth();
        expect(snap.status).toBe('partitioned');
        expect(snap.from).toBe('redis');
        expect(nm.readinessProbeReady()).toBe(false);

        const after = metrics.renderPrometheusText();
        const post = (after.match(/^cluster_split_brain_detected_total\{[^}]*from="redis"[^}]*\}\s+(\d+)/m) || [0, '0'])[1];
        expect(Number(post)).toBe(Number(baseline) + 1);
    });

    test('N=2 partitioned (from=gossip): gossip 0 peers, register 1 → /ready false', async () => {
        const nm = new NodeManager(makeRedis({ reachable: true }), silentLogger());
        nm.markHttpReady(true);
        nm.attachClusterManager(makeClusterManager([]), 2);
        nm.attachPeerRegister(makePeerRegister(['peer-a']));
        await nm._refreshClusterHealthSnapshot();
        const snap = nm.getClusterHealth();
        expect(snap.status).toBe('partitioned');
        expect(snap.from).toBe('gossip');
        expect(nm.readinessProbeReady()).toBe(false);
    });

    test('readinessProbeReady gate: not-httpReady → false even when health snapshot is healthy', async () => {
        const nm = new NodeManager(makeRedis(), silentLogger());
        nm.attachClusterManager(null, 1);
        nm.attachPeerRegister(null);
        await nm._refreshClusterHealthSnapshot();
        expect(nm._clusterHealthSnapshot.status).toBe('healthy');
        // http not yet flipped:
        expect(nm.readinessProbeReady()).toBe(false);
    });
});
