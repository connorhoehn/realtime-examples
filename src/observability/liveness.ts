// src/observability/liveness.ts
//
// EKS finding #3 (.agent/EKS-DISCOVERY-2026-06-11.md) — process-only
// liveness probe.
//
// Before this module, the kubelet liveness probe and readiness probe both
// hit /health, which runs dependency-inclusive checks (Redis ping, DDB
// DescribeTable, cluster membership). Verified on sfu-dev: a DDB or Redis
// outage lasting longer than the liveness failure window (~45s) SIGTERM-
// restarts EVERY gateway pod simultaneously — a full-fleet connection wipe —
// when the correct behavior is merely marking the pods unready until the
// dependency returns.
//
// /livez answers exactly one question: "is this process able to serve its
// HTTP event loop?" It NEVER touches Redis, DDB, the cluster substrate, or
// any other dependency, and it always returns 200 when reached — being able
// to accept the TCP connection and run this handler IS the liveness signal.
// Event-loop delay stats ride along as observability detail (a throttled or
// wedged-but-not-dead pod shows up here) but never flip the status code:
// restarting a temporarily-slow pod under CPU throttle is exactly the
// false-positive this split exists to avoid.
//
// /health keeps the dependency-inclusive checks and serves the READINESS
// role (see deployment-gateway.yaml probes wiring).

import { monitorEventLoopDelay } from 'perf_hooks';

const NS_PER_MS = 1e6;

function roundMs(ns: number): number {
    if (!Number.isFinite(ns)) return 0;
    return Math.round((ns / NS_PER_MS) * 100) / 100;
}

/**
 * Shared process-wide event-loop-delay monitor (EKS finding #18 / #12).
 *
 * The liveness probe runs a `monitorEventLoopDelay` purely for the
 * informational `eventLoopDelay` block in /livez — but that delay is ALSO
 * the only honest signal of CPU saturation on this pod: finding #16 proved
 * /livez itself starts timing out once the loop is starved (~60-70 clients/
 * half-core, finding #12), long before the static connection-count cap is
 * reached. The readiness saturation tier (cluster-health.ts) needs to read
 * that same lag to shed NEW connections when the pod is actually CPU-bound,
 * not just when an arbitrary connection count is hit.
 *
 * So instead of each consumer spinning up its own monitor (each
 * `monitorEventLoopDelay` is a libuv timer with real overhead), this module
 * owns ONE shared monitor and exposes a non-resetting reader. /livez keeps
 * its own per-window monitor (it resets after each probe to report the
 * window-local delay), while metrics + readiness read this shared one whose
 * stats accumulate continuously and are surfaced as a gauge — a momentary
 * spike is exactly what we want shedding to react to.
 *
 * Best-effort: if `monitorEventLoopDelay` is unavailable (very old Node) the
 * reader returns null and every consumer fails open (no lag signal → never
 * sheds on lag, conn-count backstop still applies).
 */
let _sharedMonitor: any = null;
let _sharedMonitorInit = false;

function _ensureSharedMonitor(): any {
    if (_sharedMonitorInit) return _sharedMonitor;
    _sharedMonitorInit = true;
    try {
        _sharedMonitor = monitorEventLoopDelay({ resolution: 20 });
        _sharedMonitor.enable();
    } catch (_) {
        _sharedMonitor = null;
    }
    return _sharedMonitor;
}

/**
 * Read the current event-loop lag from the shared monitor, in SECONDS
 * (Prometheus-gauge convention). Returns null when the monitor is
 * unavailable so callers can fail open. `stat` selects which summary to
 * read: 'p99' (default — the tail that actually starves probes) or 'mean'.
 *
 * NOTE: this does NOT reset the monitor — the shared monitor accumulates
 * continuously so multiple readers (gauge scrape + readiness probe) see a
 * consistent picture within a tick. Bounded work (a couple of field reads).
 */
export function readEventLoopLagSeconds(stat: 'p99' | 'mean' = 'p99'): number | null {
    const monitor = _ensureSharedMonitor();
    if (!monitor) return null;
    try {
        const ns = stat === 'mean' ? monitor.mean : monitor.percentile(99);
        if (!Number.isFinite(ns)) return 0;
        return ns / NS_PER_MS / 1000;
    } catch (_) {
        return null;
    }
}

/**
 * Convenience reader in MILLISECONDS for the readiness lag threshold
 * comparison (the env threshold WSG_READINESS_LAG_SHED_MS is in ms).
 * Returns null when the monitor is unavailable.
 */
export function readEventLoopLagMs(stat: 'p99' | 'mean' = 'p99'): number | null {
    const sec = readEventLoopLagSeconds(stat);
    return sec === null ? null : sec * 1000;
}

/**
 * Build the `/livez` request handler. The returned function is synchronous
 * and dependency-free by contract — tests assert it responds 200 even when
 * every backing service is down, because it never consults them.
 */
export function createLivenessHandler(): (req: any, res: any) => void {
    // Event-loop delay monitor: best-effort. If perf_hooks is unavailable
    // (very old Node) the probe still works — the stats block is just
    // omitted. Reset after each read so every probe reports the delay
    // observed since the previous probe window, not since boot.
    let monitor: any = null;
    try {
        monitor = monitorEventLoopDelay({ resolution: 20 });
        monitor.enable();
    } catch (_) {
        monitor = null;
    }

    return function handleLivenessProbe(_req: any, res: any): void {
        const body: Record<string, any> = {
            alive: true,
            pid: process.pid,
            uptimeSeconds: Math.round(process.uptime()),
        };
        if (monitor) {
            try {
                body.eventLoopDelay = {
                    meanMs: roundMs(monitor.mean),
                    p99Ms: roundMs(monitor.percentile(99)),
                    maxMs: roundMs(monitor.max),
                };
                monitor.reset();
            } catch (_) { /* stats are informational only — fail open */ }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
    };
}
