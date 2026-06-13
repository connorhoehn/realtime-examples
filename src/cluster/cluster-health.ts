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

/**
 * Default formation grace window (ms). For the first
 * WSG_CLUSTER_FORMATION_GRACE_MS after boot a fresh pod legitimately
 * sees 0 peers (gossip JOIN not yet complete) and reports
 * `partitioned`. During this window that status is EXPECTED and must
 * not flip the readiness gate (EKS finding #13) nor log at warn level
 * (EKS finding #3 spam reduction). 3 minutes covers a cold JIT pod +
 * gossip convergence on a shared m5.large node.
 */
export const DEFAULT_FORMATION_GRACE_MS = 180_000;

/**
 * Read the operator strict-readiness flag. When
 * `WSG_READINESS_REQUIRE_CLUSTER=true`, a `partitioned` cluster status
 * once again flips the readiness check to ok:false — the pre-finding-#14
 * behavior, retained for operators who would rather drop a split-brained
 * pod from rotation than serve through it.
 */
export function readinessRequiresCluster(
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    return String(env.WSG_READINESS_REQUIRE_CLUSTER || '').toLowerCase() === 'true';
}

/**
 * Resolve the formation grace window from the environment, falling back
 * to {@link DEFAULT_FORMATION_GRACE_MS}. Non-positive / non-finite values
 * clamp to 0 (grace disabled) so an operator can opt out explicitly.
 */
export function formationGraceMs(
    env: NodeJS.ProcessEnv = process.env,
): number {
    const raw = Number(env.WSG_CLUSTER_FORMATION_GRACE_MS);
    if (Number.isFinite(raw) && raw >= 0) return Math.floor(raw);
    return DEFAULT_FORMATION_GRACE_MS;
}

/**
 * True while the pod is still inside its formation grace window.
 * `uptimeMs` is the milliseconds elapsed since process boot (e.g.
 * `process.uptime() * 1000`). A grace of 0 means "never in grace".
 */
export function inFormationGrace(
    uptimeMs: number,
    graceMs: number = formationGraceMs(),
): boolean {
    if (!(graceMs > 0)) return false;
    const up = Number.isFinite(uptimeMs) && uptimeMs >= 0 ? uptimeMs : 0;
    return up < graceMs;
}

export interface ReadinessVerdictInput {
    /** HTTP listener is accepting connections. */
    httpReady: boolean;
    /**
     * Whether Redis must be reachable to serve traffic (NODE_ENV=production
     * or REDIS_REQUIRED=true). When false, a Redis outage does NOT block
     * readiness — the gateway falls back to in-memory/gossip routing.
     */
    redisRequired: boolean;
    /** Current Redis connection state. */
    redisConnected: boolean;
    /** Combined cluster-health status (informational unless strict). */
    clusterStatus: ClusterHealthStatus;
    /**
     * Operator strict mode. When true, `partitioned` flips ok:false
     * (restores the pre-finding-#14 gate). Defaults from
     * WSG_READINESS_REQUIRE_CLUSTER.
     */
    strictCluster: boolean;
    /** True while inside the formation grace window (suppresses strict-mode 503 during boot). */
    inGrace: boolean;
    /**
     * EKS finding #18 — connection-saturation shedding tier. When this pod is
     * currently shedding NEW connections (its live connection count crossed the
     * high-watermark and has not yet recovered below the low-watermark), the
     * verdict flips ok:false so the Service/ingress removes it from endpoints
     * and stops routing NEW connections to it — WHILE established sockets keep
     * being served (NotReady does not kill the pod or its open connections).
     * This breaks the overload cascade that load-blind k8s LB would otherwise
     * drive (it keeps sending new connections to a drowning pod). Computed by
     * the stateful {@link ConnectionSaturationTracker}; null/false when the
     * tier is not engaged. NEVER affects /livez — a shedding pod is alive and
     * draining, not to be killed.
     */
    connectionShedding?: boolean;
    /**
     * EKS finding #18 (cross-ref #12/#16) — event-loop-saturation shedding tier.
     * The PRIMARY saturation signal. True while this pod is shedding NEW
     * connections because its event-loop lag crossed the high threshold and has
     * not yet recovered below the low threshold (hysteresis). This fires on real
     * CPU starvation — the wall finding #12 measured at ~60-70 clients/half-core
     * — long before the connection-count tier (a static cap that fired ~25x too
     * late). Computed by {@link ConnectionSaturationTracker.evaluate}'s lag arm.
     * Like connectionShedding, NEVER affects /livez.
     */
    eventLoopShedding?: boolean;
}

export interface ReadinessVerdict {
    /** Whether the readiness gate should report ok (200) for this pod. */
    ok: boolean;
    /** Machine-readable reason — surfaced in /health details for operators. */
    reason:
        | 'serving'
        | 'http-not-ready'
        | 'redis-required-unavailable'
        | 'cluster-partitioned-strict'
        | 'event-loop-saturation-shedding'
        | 'connection-saturation-shedding';
}

/**
 * Tiered readiness verdict (EKS findings #13 + #14).
 *
 * Traffic-serving readiness is decoupled from cluster-gossip optimality:
 *
 *   1. HTTP must be up (process can accept WS upgrades).
 *   2. When Redis is REQUIRED (prod / REDIS_REQUIRED), it must be
 *      connected — that's the authoritative coordination substrate a
 *      split-brained pod still serves fine through (finding #14).
 *   3. Cluster gossip `partitioned` is INFORMATIONAL by default — it
 *      does NOT flip ok:false. A gossip-layer problem must not zero out
 *      Service endpoints when Redis-coordinated serving works (#14), and
 *      a fresh pod still forming the mesh must not deadlock the rollout
 *      (#13).
 *   4. Saturation shedding (EKS finding #18, the cascade-breaker). Two arms,
 *      both flip ok:false so the load-blind k8s LB stops routing NEW
 *      connections here WHILE established sockets keep being served:
 *        a. EVENT-LOOP-lag shedding (PRIMARY) — the pod's event-loop lag
 *           crossed the high threshold (WSG_READINESS_LAG_SHED_MS, hysteresis)
 *           → it is CPU-saturated NOW. Finding #12 measured the real wall at
 *           ~60-70 clients/half-core; finding #16 showed /livez itself starves
 *           there. Reason 'event-loop-saturation-shedding'.
 *        b. CONNECTION-COUNT shedding (BACKSTOP) — the live connection count
 *           crossed the high-watermark fraction of MAX_TOTAL_CONNECTIONS. With
 *           the cap now lowered toward measured reality this is a secondary
 *           guard; lag is the honest primary signal. Reason
 *           'connection-saturation-shedding'.
 *      Lag is checked FIRST so the operator-facing reason reflects the real
 *      cause when a pod is both lag-saturated and near the conn cap. Both arms
 *      are independent of cluster strictness.
 *   5. UNLESS strict mode is on (WSG_READINESS_REQUIRE_CLUSTER=true):
 *      then `partitioned` flips ok:false again — BUT not during the
 *      formation grace window, where partitioned is expected (#13).
 */
export function readinessVerdict(input: ReadinessVerdictInput): ReadinessVerdict {
    if (!input.httpReady) {
        return { ok: false, reason: 'http-not-ready' };
    }
    if (input.redisRequired && !input.redisConnected) {
        return { ok: false, reason: 'redis-required-unavailable' };
    }
    // Event-loop-saturation shed (EKS #18, PRIMARY). Checked before the
    // connection-count arm so the surfaced reason reflects the honest cause
    // (real CPU starvation) rather than the static backstop. Composes WITH the
    // cluster tiers — a saturated pod sheds regardless of gossip/redis state.
    if (input.eventLoopShedding === true) {
        return { ok: false, reason: 'event-loop-saturation-shedding' };
    }
    // Connection-saturation shed (EKS #18, BACKSTOP). Composes WITH the cluster
    // tiers: a saturated pod sheds NEW connections regardless of gossip/redis
    // state. Surfaced as its own reason so an operator can tell "shedding,
    // alive, draining" apart from a real fault.
    if (input.connectionShedding === true) {
        return { ok: false, reason: 'connection-saturation-shedding' };
    }
    // Cluster gossip state is informational by default. Only strict mode
    // re-couples `partitioned` to the gate — and even then we hold the
    // pod IN rotation during formation grace so rolling deploys proceed.
    if (
        input.strictCluster
        && input.clusterStatus === 'partitioned'
        && !input.inGrace
    ) {
        return { ok: false, reason: 'cluster-partitioned-strict' };
    }
    return { ok: true, reason: 'serving' };
}

/**
 * Default connection-saturation watermarks (EKS finding #18), as a fraction of
 * MAX_TOTAL_CONNECTIONS. Go NotReady (shed NEW connections) when the live count
 * crosses HIGH; return to Ready only after it drops below LOW. The gap between
 * them is the hysteresis band that prevents endpoint flapping (a pod hovering
 * right at one threshold would otherwise oscillate Ready/NotReady every probe,
 * thrashing Service endpoints). Env-overridable via WSG_READINESS_CONN_HIGH_PCT
 * / WSG_READINESS_CONN_LOW_PCT (expressed as percentages, e.g. 85 / 70).
 */
export const DEFAULT_READINESS_CONN_HIGH_PCT = 0.85;
export const DEFAULT_READINESS_CONN_LOW_PCT = 0.70;

/**
 * Default event-loop-lag shed thresholds (ms), EKS finding #18 (cross-ref
 * #12/#16). The event loop is the HONEST saturation signal: finding #12 put
 * the per-pod wall at ~60-70 clients/half-core, and finding #16 showed /livez
 * itself times out once the loop is starved — long before the connection-count
 * cap was ever reached (the old cap fired ~25x too late). So a pod sheds NEW
 * connections when its p99 event-loop lag crosses HIGH (250ms — well into
 * "probes start to suffer" territory but before the loop fully wedges) and
 * recovers only once lag drops back below LOW (100ms). The HIGH-LOW gap is the
 * hysteresis band that stops endpoint flapping (mirrors the conn-count tier).
 * Env-overridable via WSG_READINESS_LAG_SHED_MS (high) / WSG_READINESS_LAG_RECOVER_MS
 * (low), expressed in milliseconds.
 */
export const DEFAULT_READINESS_LAG_SHED_MS = 250;
export const DEFAULT_READINESS_LAG_RECOVER_MS = 100;

export interface ConnectionSaturationConfig {
    /** High-watermark fraction of max (default 0.85). At/above this, start shedding. */
    highPct: number;
    /** Low-watermark fraction of max (default 0.70). Below this, stop shedding. */
    lowPct: number;
    /**
     * Event-loop-lag high threshold (ms). At/above this p99 lag, start shedding
     * (PRIMARY signal). Default {@link DEFAULT_READINESS_LAG_SHED_MS}.
     */
    lagShedMs: number;
    /**
     * Event-loop-lag low threshold (ms). Below this p99 lag, stop shedding.
     * Default {@link DEFAULT_READINESS_LAG_RECOVER_MS}.
     */
    lagRecoverMs: number;
}

/**
 * Resolve the connection-saturation watermark config from the environment.
 * WSG_READINESS_CONN_HIGH_PCT / WSG_READINESS_CONN_LOW_PCT are read as PERCENT
 * integers (85, 70). Invalid / out-of-range values fall back to defaults, and
 * the invariant low < high is enforced (a low ≥ high collapses the hysteresis
 * band, so we revert BOTH to defaults rather than ship a flapping config).
 */
export function connectionSaturationConfig(
    env: NodeJS.ProcessEnv = process.env,
): ConnectionSaturationConfig {
    const parsePct = (raw: string | undefined, fallback: number): number => {
        const n = Number(raw);
        if (Number.isFinite(n) && n > 0 && n <= 100) return n / 100;
        return fallback;
    };
    let highPct = parsePct(env.WSG_READINESS_CONN_HIGH_PCT, DEFAULT_READINESS_CONN_HIGH_PCT);
    let lowPct = parsePct(env.WSG_READINESS_CONN_LOW_PCT, DEFAULT_READINESS_CONN_LOW_PCT);
    if (!(lowPct < highPct)) {
        highPct = DEFAULT_READINESS_CONN_HIGH_PCT;
        lowPct = DEFAULT_READINESS_CONN_LOW_PCT;
    }

    // Event-loop-lag thresholds (ms). Positive, finite, recover < shed enforced;
    // a recover ≥ shed collapses the hysteresis band so we revert BOTH to
    // defaults rather than ship a flapping config (mirrors the conn-pct guard).
    const parseMs = (raw: string | undefined, fallback: number): number => {
        const n = Number(raw);
        if (Number.isFinite(n) && n > 0) return n;
        return fallback;
    };
    let lagShedMs = parseMs(env.WSG_READINESS_LAG_SHED_MS, DEFAULT_READINESS_LAG_SHED_MS);
    let lagRecoverMs = parseMs(env.WSG_READINESS_LAG_RECOVER_MS, DEFAULT_READINESS_LAG_RECOVER_MS);
    if (!(lagRecoverMs < lagShedMs)) {
        lagShedMs = DEFAULT_READINESS_LAG_SHED_MS;
        lagRecoverMs = DEFAULT_READINESS_LAG_RECOVER_MS;
    }

    return { highPct, lowPct, lagShedMs, lagRecoverMs };
}

/**
 * Stateful hysteresis state machine for connection-saturation shedding
 * (EKS finding #18). Tracks whether the pod is currently shedding NEW
 * connections across probe calls:
 *
 *     ┌──────────┐  count ≥ high-watermark   ┌──────────┐
 *     │ serving  │ ────────────────────────▶ │ shedding │
 *     │ (Ready)  │                            │(NotReady)│
 *     └──────────┘ ◀──────────────────────── └──────────┘
 *                    count < low-watermark
 *
 * Between the two thresholds the state is STICKY: once shedding, it stays
 * shedding until the count drops all the way below the low-watermark; once
 * serving, it stays serving until the count reaches the high-watermark. This
 * gap is what stops Service endpoints from flapping when the connection count
 * hovers near a single threshold.
 *
 * `maxConnections ≤ 0` disables the tier entirely (never sheds) — a guard
 * against a misconfigured cap silently pulling every pod out of rotation.
 */
export class ConnectionSaturationTracker {
    private shedding = false;
    private lagShedding = false;
    private readonly highPct: number;
    private readonly lowPct: number;
    private readonly lagShedMs: number;
    private readonly lagRecoverMs: number;

    constructor(config: ConnectionSaturationConfig = connectionSaturationConfig()) {
        this.highPct = config.highPct;
        this.lowPct = config.lowPct;
        this.lagShedMs = config.lagShedMs;
        this.lagRecoverMs = config.lagRecoverMs;
    }

    /**
     * Feed the current live connection count + the configured max, and OPTIONALLY
     * the current event-loop lag in ms (the PRIMARY saturation signal, EKS #18).
     * Returns the resolved shed state for BOTH arms plus the combined verdict:
     *
     *   - lagShedding         : the event-loop-lag hysteresis state (primary).
     *   - shedding            : the connection-count hysteresis state (backstop).
     *   - enteredShedding     : transitioned into EITHER shed state this call
     *                           (serving→shedding) so the caller ticks the
     *                           "entered shedding" counter once per episode.
     *
     * The two arms are independent hysteresis machines; either one shedding
     * pulls the pod NotReady. Pass `lagMs = null` (or omit) when the lag signal
     * is unavailable (old Node / monitor failed) — the lag arm then never
     * engages and only the conn-count backstop applies (fail-open).
     */
    evaluate(currentConnections: number, maxConnections: number, lagMs: number | null = null): {
        shedding: boolean;
        lagShedding: boolean;
        enteredShedding: boolean;
        highWatermark: number;
        lowWatermark: number;
    } {
        const max = Number.isFinite(maxConnections) && maxConnections > 0
            ? Math.floor(maxConnections)
            : 0;
        const current = Number.isFinite(currentConnections) && currentConnections >= 0
            ? Math.floor(currentConnections)
            : 0;
        const highWatermark = Math.floor(max * this.highPct);
        const lowWatermark = Math.floor(max * this.lowPct);

        const wasShedding = this.shedding || this.lagShedding;

        // ── Event-loop-lag arm (PRIMARY). Only engages when a finite lag value
        //    is supplied; null/NaN means "no signal" → fail open (never shed on
        //    lag, leaving the conn-count backstop). Sticky hysteresis: start at/
        //    above lagShedMs, recover only once below lagRecoverMs.
        if (typeof lagMs === 'number' && Number.isFinite(lagMs) && lagMs >= 0) {
            if (this.lagShedding) {
                if (lagMs < this.lagRecoverMs) this.lagShedding = false;
            } else if (lagMs >= this.lagShedMs) {
                this.lagShedding = true;
            }
        }
        // (lagMs unavailable: leave lagShedding state untouched — a transient
        //  missing read should not silently flip a pod back to Ready.)

        // ── Connection-count arm (BACKSTOP). Tier disabled when no defensible
        //    cap is configured (max ≤ 0) — never sheds on count.
        if (max <= 0) {
            this.shedding = false;
        } else if (this.shedding) {
            // Sticky: only recover once below the low-watermark.
            if (current < lowWatermark) this.shedding = false;
        } else if (current >= highWatermark) {
            // Sticky: only start shedding at/above the high-watermark.
            this.shedding = true;
        }

        const nowShedding = this.shedding || this.lagShedding;
        const enteredShedding = nowShedding && !wasShedding;
        return {
            shedding: this.shedding,
            lagShedding: this.lagShedding,
            enteredShedding,
            highWatermark,
            lowWatermark,
        };
    }

    /** Current combined shed state without re-evaluating. */
    isShedding(): boolean {
        return this.shedding || this.lagShedding;
    }

    /** Current event-loop-lag shed state without re-evaluating. */
    isLagShedding(): boolean {
        return this.lagShedding;
    }
}

export interface SplitBrainWarnDecisionInput {
    /** True while inside the formation grace window. */
    inGrace: boolean;
    /** Count of partitioned ticks already observed (this run). */
    priorWarnCount: number;
    /** ms since the last warn-level emission, or null if none yet. */
    msSinceLastWarn: number | null;
    /** How many warn-level lines to allow before rate-limiting kicks in. Default 3. */
    burst?: number;
    /** Minimum spacing between warn-level lines once past the burst. Default 60s. */
    minIntervalMs?: number;
}

export type SplitBrainLogLevel = 'warn' | 'info' | 'suppress';

export interface SplitBrainWarnDecision {
    /** Whether to emit a log line at all. */
    shouldLog: boolean;
    /** The level to log at. */
    level: SplitBrainLogLevel;
    /** Whether this emission counts toward the warn burst budget. */
    countsAsWarn: boolean;
}

/**
 * Decide how a `partitioned` tick should be logged (EKS findings #3/#13).
 *
 * - During formation grace: DOWNGRADE to info — a forming pod is
 *   expected to be partitioned; warn-level spam here is noise that masks
 *   real incidents.
 * - Outside grace: warn, but RATE-LIMIT. The pre-fix loop warned every
 *   refresh tick (~5s) forever; this allows a short burst (default 3)
 *   then caps to once/minute so a genuinely-stuck split brain still
 *   surfaces without flooding the log.
 */
export function splitBrainWarnDecision(
    input: SplitBrainWarnDecisionInput,
): SplitBrainWarnDecision {
    const burst = Number.isFinite(input.burst as number) && (input.burst as number) >= 0
        ? Math.floor(input.burst as number)
        : 3;
    const minIntervalMs = Number.isFinite(input.minIntervalMs as number)
        && (input.minIntervalMs as number) >= 0
        ? Math.floor(input.minIntervalMs as number)
        : 60_000;

    if (input.inGrace) {
        // Expected-during-formation: info, never warn. Does not consume
        // the warn burst budget so the first real post-grace partition
        // still gets the full burst.
        return { shouldLog: true, level: 'info', countsAsWarn: false };
    }

    const prior = Number.isFinite(input.priorWarnCount) && input.priorWarnCount >= 0
        ? Math.floor(input.priorWarnCount)
        : 0;

    // Allow the opening burst unconditionally.
    if (prior < burst) {
        return { shouldLog: true, level: 'warn', countsAsWarn: true };
    }

    // Past the burst: only warn once per minIntervalMs.
    const since = input.msSinceLastWarn;
    if (since === null || !(Number.isFinite(since)) || since >= minIntervalMs) {
        return { shouldLog: true, level: 'warn', countsAsWarn: true };
    }
    return { shouldLog: false, level: 'suppress', countsAsWarn: false };
}

/**
 * Stateful helper that node-manager's cluster-health sweep can own to
 * drive grace-aware, rate-limited split-brain warnings off
 * {@link splitBrainWarnDecision}. Kept here (not in core/) so the policy
 * and its tests live next to the verdict logic. The sweep calls
 * `evaluate()` once per partitioned tick and logs only when the returned
 * decision says to.
 */
export class SplitBrainWarnLimiter {
    private warnCount = 0;
    private lastWarnAt: number | null = null;

    constructor(
        private readonly burst: number = 3,
        private readonly minIntervalMs: number = 60_000,
    ) {}

    evaluate(opts: { inGrace: boolean; now?: number }): SplitBrainWarnDecision {
        const now = Number.isFinite(opts.now as number) ? (opts.now as number) : Date.now();
        const decision = splitBrainWarnDecision({
            inGrace: opts.inGrace,
            priorWarnCount: this.warnCount,
            msSinceLastWarn: this.lastWarnAt === null ? null : now - this.lastWarnAt,
            burst: this.burst,
            minIntervalMs: this.minIntervalMs,
        });
        if (decision.countsAsWarn) {
            this.warnCount += 1;
            this.lastWarnAt = now;
        }
        return decision;
    }

    /** Reset on recovery (status leaves 'partitioned') so the next event gets a fresh burst. */
    reset(): void {
        this.warnCount = 0;
        this.lastWarnAt = null;
    }
}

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
