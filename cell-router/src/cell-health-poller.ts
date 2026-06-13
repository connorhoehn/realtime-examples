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
}

export class CellHealthPoller {
    private readonly registry: MutableShardRegistry;
    private readonly probe: CellHealthProbe;
    private readonly intervalMs: number;
    private readonly enterThreshold: number;
    private readonly exitThreshold: number;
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

                if (!obs.error) {
                    // A successful poll stamps health bookkeeping (no ring impact).
                    await this.registry.recordHealth(cell.cellId, now);
                }

                const isSaturated = obs.saturated;
                const streak = this.streaks.get(cell.cellId) ?? { saturatedRun: 0, healthyRun: 0 };
                if (isSaturated) {
                    streak.saturatedRun += 1;
                    streak.healthyRun = 0;
                } else {
                    streak.healthyRun += 1;
                    streak.saturatedRun = 0;
                }
                this.streaks.set(cell.cellId, streak);

                // Apply hysteresis transitions.
                if (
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
                    !isSaturated &&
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
 * `saturated:false` (the poller leaves placement alone; a different operator
 * signal handles outright cell failure).
 */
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
                        if (status === 200) return done({ saturated: false });
                        // Non-200: inspect readinessReason for the saturation family.
                        let reason: string | undefined;
                        try {
                            const parsed = JSON.parse(body) as Record<string, unknown>;
                            reason =
                                (parsed.readinessReason as string | undefined) ??
                                ((parsed.details as Record<string, unknown> | undefined)
                                    ?.readinessReason as string | undefined);
                        } catch {
                            /* unparseable body — not a saturation signal */
                        }
                        const saturated = reason ? SATURATION_REASONS.has(reason) : false;
                        return done({ saturated, reason, error: !saturated && status >= 500 ? false : undefined });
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
