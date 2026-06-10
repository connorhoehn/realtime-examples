// src/utils/redis-boot-strategy.ts
//
// hub#1496 — bound INITIAL Redis connect attempts so the standalone-mode
// fallback in server.ts initializeRedis() is actually reachable.
//
// Why: node-redis consults socket.reconnectStrategy on every socket drop,
// INCLUDING failures of the very first connect(). With the previous
// always-return-a-number strategy, connect() retried forever and never
// rejected when Redis was down, so initializeRedis() never threw, its
// catch/retry/standalone ladder never ran, and boot hung (~70s+ observed —
// see scripts/ws-swarm-server.js header + WAVE-PLAN-2026-06-10 B4 finding).
//
// Fix: until the FIRST successful connect, the strategy returns an Error
// once the attempt budget is exhausted — node-redis then stops retrying and
// the in-flight connect() promise rejects, letting initializeRedis() count
// down its outer retries and drop into standalone mode within seconds.
// After markConnected() (called once connect() resolves), the strategy
// reverts to the pre-existing infinite capped-backoff behavior, so a
// transient Redis blip POST-boot keeps reconnecting forever and never
// kills the process.

export interface BootBoundedReconnectStrategy {
    /** Pass as `socket.reconnectStrategy` to redis.createClient(). */
    reconnectStrategy: (retries: number) => number | Error;
    /**
     * Call once the client's initial connect() has resolved. Permanently
     * switches the strategy to infinite capped backoff for reconnects.
     */
    markConnected: () => void;
}

/** Default total connect attempts during boot (initial attempt included). */
export const DEFAULT_REDIS_BOOT_CONNECT_ATTEMPTS = 3;

/**
 * Resolve the boot-time connect-attempt budget from the environment.
 * REDIS_BOOT_CONNECT_ATTEMPTS must be a number >= 1; anything else
 * (unset, garbage, 0, negative) falls back to the default of 3.
 */
export function resolveBootConnectAttempts(
    env: Record<string, string | undefined> = process.env,
): number {
    const raw = env.REDIS_BOOT_CONNECT_ATTEMPTS;
    if (raw === undefined || raw === '') return DEFAULT_REDIS_BOOT_CONNECT_ATTEMPTS;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 1) return DEFAULT_REDIS_BOOT_CONNECT_ATTEMPTS;
    return Math.floor(n);
}

/**
 * Build a reconnect strategy that is bounded until the first successful
 * connect, then infinite.
 *
 * @param opts.bootAttempts - total socket connect attempts allowed during
 *   boot, INCLUDING the initial one (node-redis's `retries` argument counts
 *   re-attempts after the initial connect, starting at 0 — so we give up
 *   when `retries + 1 >= bootAttempts`).
 * @param opts.baseMs - backoff multiplier (delay = retries * baseMs), same
 *   formula initializeRedis used before this change.
 * @param opts.maxMs  - backoff cap.
 * @param opts.label  - client name for the give-up error message.
 */
export function createBootBoundedReconnectStrategy(opts: {
    bootAttempts: number;
    baseMs: number;
    maxMs: number;
    label?: string;
}): BootBoundedReconnectStrategy {
    const { bootAttempts, baseMs, maxMs, label } = opts;
    let connectedOnce = false;

    return {
        reconnectStrategy(retries: number): number | Error {
            if (!connectedOnce && retries + 1 >= bootAttempts) {
                // Returning an Error makes node-redis stop reconnecting and
                // reject the pending connect() promise — exactly what the
                // initializeRedis() fallback ladder needs to observe.
                return new Error(
                    `Redis initial connect${label ? ` (${label})` : ''} failed after `
                    + `${bootAttempts} attempt(s) — giving up so the standalone-mode `
                    + 'fallback can engage (REDIS_BOOT_CONNECT_ATTEMPTS to tune)',
                );
            }
            // Pre-existing backoff formula, verbatim.
            return Math.min(retries * baseMs, maxMs);
        },
        markConnected(): void {
            connectedOnce = true;
        },
    };
}
