// cell-router/src/cell-health-poller.ts
//
// Cell-health poller → saturation signal. The design's #4 producer and the
// FLEET-LEVEL roll-up of the per-pod finding-#18 readiness cascade-breaker.
//
// WHAT IT DOES
// ------------
// Periodically polls each cell's gateway readiness endpoint. A cell's gateway
// pods, when CPU/connection-saturated, mark themselves NotReady with a
// machine-readable `readinessReason` of:
//   - 'event-loop-saturation-shedding'   (PRIMARY — real CPU starvation)
//   - 'connection-saturation-shedding'   (BACKSTOP — near conn cap)
// (shipped gateway-side in src/cluster/cluster-health.ts + /ready in
// src/server.ts; metrics wsg_live_connections / wsg_event_loop_lag_seconds).
//
// When a cell trips that signal, the poller flips it to drainStatus:'saturated'
// in the dynamic registry. listRoutableCells() then excludes it, the resolver
// rebuilds its ring, and the router STOPS PLACING NEW orgs on the drowning
// cell — while existing orgs (sticky-by-cell pins) still resolve there. When
// the cell recovers, it goes back to 'active'.
//
// HYSTERESIS (anti-flap)
// ----------------------
// The per-pod readiness signal already has lag hysteresis, but a cell
// aggregates many pods that can wobble across the line. To avoid thrashing the
// ring (every flip is a rebuild + a routing-table change), we require:
//   - `enterThreshold` consecutive SATURATED observations before marking
//     'saturated', and
//   - `exitThreshold` consecutive HEALTHY observations before clearing back to
//     'active'.
// The exit threshold is independent (and typically larger) so a cell must prove
// sustained recovery, not a single lucky poll, before it reattracts new orgs.
//
// SCOPE: the poller only ever toggles cells between 'active' <-> 'saturated'.
// It NEVER touches 'draining' cells — drain is an explicit operator/lifecycle
// state (Phase-3) and must not be overwritten by transient health.

import { MutableShardRegistry } from './types';

/**
 * Per-cell health observation, normalised from whatever the gateway endpoint
 * returned. `saturated` is the only field the poller's state machine consumes;
 * the rest are kept for diagnostics.
 */
export interface CellHealthObservation {
    /** `true` if the cell is saturation-shedding (drowning); `false` if healthy. */
    saturated: boolean;
    /** The raw readinessReason the gateway surfaced, if any. */
    reason?: string;
    /** `true` if the poll itself failed (unreachable/timeout/parse error). */
    error?: boolean;
    /**
     * `true` if the cell RESPONDED but reported a FAULT (a {@link FAULT_REASONS}
     * readinessReason — redis down, http not ready, cluster partitioned). Distinct
     * from `error` (unreachable) and from `saturated` (merely busy). Both `error`
     * and `faulted` drive the cell toward the `'failed'` drainStatus.
     */
    faulted?: boolean;
    /**
     * Observed connection load, parsed from the gateway /ready endpoint's
     * `connectionSaturation` ({live,max}) when present. OBSERVABILITY ONLY —
     * recorded onto the CellDescriptor for /fleet + a fleet gauge; never affects
     * routing. `undefined` when the cell doesn't report it.
     */
    load?: { live: number; max: number };
}

/**
 * Pluggable health probe. Injected so tests mock the gateway's responses and
 * production wires a real fetch. Receives the cell's resolved health URL.
 */
export type CellHealthProbe = (healthUrl: string) => Promise<CellHealthObservation>;

export interface CellHealthPollerOptions {
    registry: MutableShardRegistry;
    /** Health probe (injected). See {@link defaultHttpProbe} for a node-http impl. */
    probe: CellHealthProbe;
    /** Poll period in ms. Default 5000. */
    intervalMs?: number;
    /** Consecutive saturated polls required to mark 'saturated'. Default 2. */
    enterThreshold?: number;
    /** Consecutive healthy polls required to clear back to 'active'. Default 3. */
    exitThreshold?: number;
    /**
     * Consecutive FAULTED polls (unreachable or fault-family reason) required to
     * mark a cell `'failed'`. Default 2. A failed cell auto-recovers to `active`
     * after {@link exitThreshold} sustained-healthy polls (same as saturation).
     */
    faultEnterThreshold?: number;
    /**
     * Derive a cell's health URL from its descriptor when `healthUrl` is unset.
     * Default: swap a `ws(s)://host[/...]` wsUrl to `http(s)://host/ready`.
     */
    healthUrlFor?: (cell: { wsUrl: string; healthUrl?: string }) => string;
    /** Treat a failed probe as a saturated observation? Default `false` (errors do not shed). */
    treatErrorAsSaturated?: boolean;
    /** Optional logger. */
    logger?: { warn?: (msg: string, meta?: unknown) => void; info?: (msg: string, meta?: unknown) => void };
}

/** The readiness reasons that constitute the saturation signal. */
export const SATURATION_REASONS: ReadonlySet<string> = new Set([
    'event-loop-saturation-shedding',
    'connection-saturation-shedding',
]);

/**
 * The readiness reasons that constitute a FAULT (cell is broken, not merely
 * busy). The gateway surfaces these on /ready when a dependency is down or the
 * node cannot serve. Distinct from {@link SATURATION_REASONS} — these drive the
 * cell to `'failed'` (operator-attention), not `'saturated'` (self-healing load).
 */
export const FAULT_REASONS: ReadonlySet<string> = new Set([
    'redis-required-unavailable',
    'http-not-ready',
    'cluster-partitioned',
]);

/** Default ws(s)->http(s) /ready URL derivation. */
export function defaultHealthUrlFor(cell: { wsUrl: string; healthUrl?: string }): string {
    if (cell.healthUrl) return cell.healthUrl;
    let u = cell.wsUrl;
    u = u.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://');
    try {
        const url = new URL(u);
        return `${url.protocol}//${url.host}/ready`;
    } catch {
        // Best-effort: strip any path and append /ready.
        return u.replace(/\/.*$/, '') + '/ready';
    }
}

/**
 * Per-cell hysteresis counters. Tracked in-process; if the poller restarts the
 * registry's persisted drainStatus is the source of truth and counters reset
 * (a restarting router re-derives state within `enter`/`exit` polls).
 */
interface CellStreak {
    saturatedRun: number;
    healthyRun: number;
    faultedRun: number;
}

export class CellHealthPoller {
    private readonly registry: MutableShardRegistry;
    private readonly probe: CellHealthProbe;
    private readonly intervalMs: number;
    private readonly enterThreshold: number;
    private readonly exitThreshold: number;
    private readonly faultEnterThreshold: number;
    private readonly healthUrlFor: (cell: { wsUrl: string; healthUrl?: string }) => string;
    private readonly treatErrorAsSaturated: boolean;
    private readonly logger?: CellHealthPollerOptions['logger'];

    private readonly streaks = new Map<string, CellStreak>();
    private timer: ReturnType<typeof setInterval> | null = null;
    private running = false;

    constructor(opts: CellHealthPollerOptions) {
        this.registry = opts.registry;
        this.probe = opts.probe;
        this.intervalMs = opts.intervalMs ?? 5000;
        this.enterThreshold = Math.max(1, opts.enterThreshold ?? 2);
        this.faultEnterThreshold = Math.max(1, opts.faultEnterThreshold ?? 2);
        this.exitThreshold = Math.max(1, opts.exitThreshold ?? 3);
        this.healthUrlFor = opts.healthUrlFor ?? defaultHealthUrlFor;
        this.treatErrorAsSaturated = opts.treatErrorAsSaturated ?? false;
        this.logger = opts.logger;
    }

    /** Start the periodic loop. Idempotent. Does not run an immediate tick. */
    start(): void {
        if (this.timer) return;
        this.timer = setInterval(() => {
            void this.pollOnce();
        }, this.intervalMs);
        // Don't keep the process alive solely for the poller.
        if (typeof this.timer === 'object' && this.timer && 'unref' in this.timer) {
            (this.timer as { unref(): void }).unref();
        }
    }

    /** Stop the periodic loop. */
    stop(): void {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /**
     * Poll every known cell once, applying the hysteresis state machine. Exposed
     * so tests drive ticks deterministically (no fake timers needed) and so an
     * operator endpoint could force a sweep. Re-entrancy guarded.
     */
    async pollOnce(): Promise<void> {
        if (this.running) return;
        this.running = true;
        try {
            const cells = this.registry.listCells();
            const now = Date.now();
            for (const cell of cells) {
                // Never override an explicit drain. Drain is a lifecycle state.
                if (cell.drainStatus === 'draining') continue;

                const url = this.healthUrlFor(cell);
                let obs: CellHealthObservation;
                try {
                    obs = await this.probe(url);
                } catch {
                    obs = { saturated: this.treatErrorAsSaturated, error: true };
                }

                // Three-way classification with FAULT precedence: a cell that is
                // unreachable (obs.error) or reports a fault-family reason
                // (obs.faulted) is FAULTED regardless of the saturation bit.
                const isFaulted = obs.error === true || obs.faulted === true;
                const isSaturated = !isFaulted && obs.saturated;
                const isHealthy = !isFaulted && !obs.saturated;

                if (!isFaulted) {
                    // A cell that RESPONDED (healthy or merely saturated) is alive —
                    // stamp health bookkeeping + observed load (no ring impact). A
                    // faulted/unreachable cell does not.
                    await this.registry.recordHealth(cell.cellId, now, obs.load);
                }

                const streak =
                    this.streaks.get(cell.cellId) ?? { saturatedRun: 0, healthyRun: 0, faultedRun: 0 };
                if (isFaulted) {
                    streak.faultedRun += 1;
                    streak.saturatedRun = 0;
                    streak.healthyRun = 0;
                } else if (isSaturated) {
                    streak.saturatedRun += 1;
                    streak.healthyRun = 0;
                    streak.faultedRun = 0;
                } else {
                    streak.healthyRun += 1;
                    streak.saturatedRun = 0;
                    streak.faultedRun = 0;
                }
                this.streaks.set(cell.cellId, streak);

                // Apply hysteresis transitions. FAULT takes precedence — a cell
                // can enter 'failed' from either 'active' or 'saturated'. 'failed'
                // and 'saturated' both auto-recover to 'active' on sustained health.
                if (
                    cell.drainStatus !== 'failed' &&
                    isFaulted &&
                    streak.faultedRun >= this.faultEnterThreshold
                ) {
                    const changed = await this.registry.setDrainStatus(cell.cellId, 'failed');
                    if (changed) {
                        this.logger?.warn?.(
                            `[cell-health] cell ${cell.cellId} -> FAILED (cell faulted — NEW-org placement halted; existing-org pins fail-closed; OPERATOR ATTENTION)`,
                            { reason: obs.reason, unreachable: obs.error === true, faultedRun: streak.faultedRun },
                        );
                    }
                } else if (
                    cell.drainStatus === 'failed' &&
                    isHealthy &&
                    streak.healthyRun >= this.exitThreshold
                ) {
                    const changed = await this.registry.setDrainStatus(cell.cellId, 'active');
                    if (changed) {
                        this.logger?.info?.(
                            `[cell-health] cell ${cell.cellId} -> active (recovered from failed, resumed NEW-org placement)`,
                            { healthyRun: streak.healthyRun },
                        );
                    }
                } else if (
                    cell.drainStatus === 'active' &&
                    isSaturated &&
                    streak.saturatedRun >= this.enterThreshold
                ) {
                    const changed = await this.registry.setDrainStatus(cell.cellId, 'saturated');
                    if (changed) {
                        this.logger?.warn?.(
                            `[cell-health] cell ${cell.cellId} -> saturated (NEW-org placement halted)`,
                            { reason: obs.reason, saturatedRun: streak.saturatedRun },
                        );
                    }
                } else if (
                    cell.drainStatus === 'saturated' &&
                    isHealthy &&
                    streak.healthyRun >= this.exitThreshold
                ) {
                    const changed = await this.registry.setDrainStatus(cell.cellId, 'active');
                    if (changed) {
                        this.logger?.info?.(
                            `[cell-health] cell ${cell.cellId} -> active (recovered, resumed NEW-org placement)`,
                            { healthyRun: streak.healthyRun },
                        );
                    }
                }
            }
        } finally {
            this.running = false;
        }
    }
}

/**
 * A dependency-free node-http probe. Treats HTTP 200 as healthy. On non-200 (the
 * gateway returns 503 when NotReady) it parses the JSON body and looks for a
 * `readinessReason` in the saturation family; only THEN is it `saturated:true`.
 * Other non-200 reasons (redis-required-unavailable, http-not-ready, cluster-
 * partitioned) are NOT saturation — they are faults, not load — so they yield
 * `faulted:true` (which drives the cell to drainStatus 'failed': excluded from
 * NEW-org placement + an operator alert, distinct from self-healing saturation).
 * An unreachable/timeout/parse failure yields `error:true` (also → 'failed').
 */
/**
 * Pull `{live,max}` connection load out of a parsed /ready body, looking under
 * `connectionSaturation` at the top level or nested in `details` (the gateway
 * shape). Returns undefined when absent/malformed — load is best-effort
 * observability and must never throw.
 */
function extractLoad(
    parsed: Record<string, unknown> | undefined,
): { live: number; max: number } | undefined {
    if (!parsed) return undefined;
    const cs =
        (parsed.connectionSaturation as Record<string, unknown> | undefined) ??
        ((parsed.details as Record<string, unknown> | undefined)?.connectionSaturation as
            | Record<string, unknown>
            | undefined);
    if (!cs) return undefined;
    const live = cs.live;
    const max = cs.max;
    if (typeof live === 'number' && typeof max === 'number') return { live, max };
    return undefined;
}

export function defaultHttpProbe(timeoutMs = 2000): CellHealthProbe {
    // Lazy-require so the module has no top-level http import cost in test paths
    // that inject their own probe.
    const http = require('http') as typeof import('http');
    const https = require('https') as typeof import('https');

    return (healthUrl: string) =>
        new Promise<CellHealthObservation>((resolve) => {
            let settled = false;
            const done = (o: CellHealthObservation) => {
                if (!settled) {
                    settled = true;
                    resolve(o);
                }
            };
            let url: URL;
            try {
                url = new URL(healthUrl);
            } catch {
                return done({ saturated: false, error: true });
            }
            const lib = url.protocol === 'https:' ? https : http;
            const req = lib.request(
                url,
                { method: 'GET', timeout: timeoutMs },
                (res) => {
                    let body = '';
                    res.on('data', (c) => (body += c));
                    res.on('end', () => {
                        const status = res.statusCode ?? 0;
                        // Parse the body once for BOTH the load signal (present on
                        // 200 and 503 — /ready always emits connectionSaturation)
                        // and, on non-200, the readinessReason.
                        let parsed: Record<string, unknown> | undefined;
                        try {
                            parsed = JSON.parse(body) as Record<string, unknown>;
                        } catch {
                            /* unparseable body — no load / reason signal */
                        }
                        const load = extractLoad(parsed);
                        if (status === 200) return done({ saturated: false, load });
                        // Non-200: inspect readinessReason for the saturation family.
                        const reason =
                            (parsed?.readinessReason as string | undefined) ??
                            ((parsed?.details as Record<string, unknown> | undefined)
                                ?.readinessReason as string | undefined);
                        const saturated = reason ? SATURATION_REASONS.has(reason) : false;
                        // Fault-family reasons (redis down, http not ready, cluster
                        // partitioned) are a FAULT, not load — drive the cell to 'failed'.
                        const faulted = reason ? FAULT_REASONS.has(reason) : false;
                        return done({ saturated, reason, faulted, load });
                    });
                },
            );
            req.on('error', () => done({ saturated: false, error: true }));
            req.on('timeout', () => {
                req.destroy();
                done({ saturated: false, error: true });
            });
            req.end();
        });
}
