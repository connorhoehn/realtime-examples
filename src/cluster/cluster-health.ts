// cluster/cluster-health.ts
/**
 * Combined cluster health signal — split-brain detection (PR-W3.4).
 *
 * Why this exists
 * ---------------
 * Today's readiness probe gate (`NodeManager.readinessProbeReady`)
 * trusts a single substrate: the in-process distributed-core
 * ClusterManager / gossip view. Under a network partition where the
 * gossip channel survives but Redis goes silent (or vice versa), a
 * pod can report healthy while it has actually lost half the picture
 * — gossip still hears peers but the authoritative state-store
 * (Redis SET via {@link RedisPeerRegister}) can no longer be reached
 * to confirm them.
 *
 * Per /tmp/PLAN-NEXT-WEEKS.md Week 3 #4 ("Split-brain detection:
 * BOTH gossip AND Redis health"), this module composes the two
 * signals into a single tri-state status:
 *
 *   healthy     — N=1 trivially OR (gossip ≥1 peer AND redis reachable
 *                 AND peer-register shows ≥1 peer beyond self)
 *   degraded    — gossip ≥1 peer AND redis UNREACHABLE
 *                 (cluster can still route, but authoritative state
 *                 lookup is degraded — serve traffic but warn)
 *   partitioned — gossip says ≥1 peer but redis-register sees 0 peers,
 *                 OR redis-register sees ≥1 peer but gossip says 0
 *                 (the two substrates disagree on who's alive — a real
 *                 split-brain candidate — pull this pod out)
 *
 * The state machine
 * -----------------
 *
 *     ┌─────────┐   N=1
 *     │ healthy │ ─────────────────────────────────┐
 *     └─────────┘                                  │
 *          ▲                                       │
 *          │  redis reachable + gossip peers≥1     │
 *          │  + register peers≥1                   │
 *          │                                       │
 *     ┌─────────┐  redis unreachable          ┌─────────┐
 *     │degraded │ ◀────────────────────────── │ healthy │
 *     └─────────┘                             └─────────┘
 *          │
 *          │  gossip ≠ register (one says 0,
 *          │  the other says ≥1)
 *          ▼
 *     ┌────────────┐
 *     │partitioned │  ← /ready returns 503 here
 *     └────────────┘
 *
 * The `from` label on `cluster_split_brain_detected_total` records
 * which substrate is reporting the unreachable side:
 *
 *   from='gossip' — gossip says 0 peers, but redis-register says ≥1
 *                   (this node is isolated on the gossip layer)
 *   from='redis'  — register says 0 peers, but gossip says ≥1
 *                   (this node can't see peers via the authoritative
 *                   state store — Redis partition OR our register
 *                   key has been evicted)
 *   from='both'   — gossip says ≥1, redis-register says ≥1, but the
 *                   redis client itself is unreachable for ping (we
 *                   could be reading stale data from a local TTL cache)
 *
 * Bounded cardinality: `from` is enumerated; nothing else flows in.
 *
 * Non-blocking contract
 * ---------------------
 * `clusterHealth()` itself is pure — it takes a snapshot input and
 * returns a verdict in O(1). The I/O (Redis PING + listPeers) is
 * the caller's responsibility, and is expected to be cached behind
 * a periodic refresh so /ready stays synchronous (see
 * NodeManager._refreshClusterHealthSnapshot).
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { recordSplitBrainDetected } = require('../observability/metrics') as {
    recordSplitBrainDetected: (from: 'gossip' | 'redis' | 'both') => void;
};

export type ClusterHealthStatus = 'healthy' | 'degraded' | 'partitioned';
export type SplitBrainSource = 'gossip' | 'redis' | 'both';

export interface ClusterHealthInput {
    /** Count of OTHER peers (self excluded) the gossip layer can see. */
    gossipPeers: number;
    /** Count of OTHER peers (self excluded) the Redis-register reports. */
    redisPeers: number;
    /** Result of a recent Redis PING (true = reachable). */
    redisReachable: boolean;
    /** Configured cluster size (≥1). At 1, status is always healthy. */
    expectedClusterSize: number;
}

export interface ClusterHealthSnapshot {
    status: ClusterHealthStatus;
    gossipPeers: number;
    redisPeers: number;
    redisReachable: boolean;
    /**
     * Populated only when status === 'partitioned'. Names the substrate
     * that's reporting zero peers (or 'both' when redis itself is
     * unreachable AND gossip+register disagree). Used as the metric
     * label.
     */
    from?: SplitBrainSource;
}

/**
 * Pure verdict function. Given a snapshot of substrate signals, returns
 * the combined cluster-health verdict.
 *
 * - N=1 trivially healthy: there are no other peers to disagree about.
 * - When redis is unreachable: degraded (cluster routes via gossip;
 *   authoritative state-store reads will fail soft).
 * - When gossip says ≥1 peer but the Redis-register says 0: partitioned
 *   (from='redis' — the state store can't see our peers).
 * - When gossip says 0 peers but the Redis-register says ≥1: partitioned
 *   (from='gossip' — our gossip layer is isolated even though peers
 *   are alive per the state store).
 * - When BOTH say ≥1 but redis is unreachable: degraded — same as the
 *   unreachable case above. We do NOT cross into partitioned here:
 *   a fresh register snapshot may have been served from cache.
 *
 * Returns a snapshot object; caller is responsible for emitting the
 * metric exactly once per refresh tick (so a 30s refresh ⇒ at most
 * 2 increments/min per partitioned pod, not one per call).
 */
export function clusterHealth(input: ClusterHealthInput): ClusterHealthSnapshot {
    const expectedClusterSize = Number.isFinite(input.expectedClusterSize)
        && input.expectedClusterSize >= 1
        ? Math.floor(input.expectedClusterSize)
        : 1;
    const gossipPeers = Number.isFinite(input.gossipPeers) && input.gossipPeers >= 0
        ? Math.floor(input.gossipPeers)
        : 0;
    const redisPeers = Number.isFinite(input.redisPeers) && input.redisPeers >= 0
        ? Math.floor(input.redisPeers)
        : 0;
    const redisReachable = Boolean(input.redisReachable);

    // N=1 — trivially healthy. There's no peer to disagree with us.
    if (expectedClusterSize === 1) {
        return {
            status: 'healthy',
            gossipPeers,
            redisPeers,
            redisReachable,
        };
    }

    // N>1 partition detection. Order matters — partitioned wins over
    // degraded so an operator scraping /health sees the worst signal.
    const gossipSeesPeers = gossipPeers >= 1;
    const redisSeesPeers = redisPeers >= 1;

    // Split-brain case A: gossip says we have peers, register says we
    // don't. The Redis state store can't confirm — either Redis is
    // partitioned from US specifically (only our register key path
    // failed) or our register entry has been evicted (TTL race). Either
    // way the two substrates disagree.
    if (gossipSeesPeers && !redisSeesPeers) {
        return {
            status: 'partitioned',
            gossipPeers,
            redisPeers,
            redisReachable,
            from: 'redis',
        };
    }

    // Split-brain case B: register sees peers but gossip doesn't. This
    // node is isolated from the gossip mesh — peers are alive in the
    // authoritative state store but we can't reach them via gossip.
    if (!gossipSeesPeers && redisSeesPeers) {
        return {
            status: 'partitioned',
            gossipPeers,
            redisPeers,
            redisReachable,
            from: 'gossip',
        };
    }

    // Both agree there are NO peers visible. This is partitioned too:
    // at N>1 we expect peers. `from='both'` captures the case where
    // both substrates report zero peers but Redis is still reachable
    // (so it's not the trivially-isolated-startup case which would
    // also have redisReachable=false).
    if (!gossipSeesPeers && !redisSeesPeers) {
        return {
            status: 'partitioned',
            gossipPeers,
            redisPeers,
            redisReachable,
            from: 'both',
        };
    }

    // Both see peers. If Redis isn't reachable for a fresh ping the
    // register data might be stale — degrade rather than promote to
    // healthy, but DO NOT mark partitioned: we're still safely
    // routable via gossip.
    if (!redisReachable) {
        return {
            status: 'degraded',
            gossipPeers,
            redisPeers,
            redisReachable,
        };
    }

    return {
        status: 'healthy',
        gossipPeers,
        redisPeers,
        redisReachable,
    };
}

/**
 * Emit the split-brain counter for a snapshot. No-op when status is
 * not 'partitioned'. Safe to call once per refresh tick.
 */
export function emitSplitBrainMetric(snapshot: ClusterHealthSnapshot): void {
    if (snapshot.status !== 'partitioned') return;
    const from: SplitBrainSource = snapshot.from || 'both';
    try {
        recordSplitBrainDetected(from);
    } catch (_err) {
        // metrics are best-effort
    }
}
