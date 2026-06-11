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
