// utils/redis-startup-check.ts
//
// Phase 53 — Redis-required-in-prod startup gate.
//
// Today the gateway silently falls back to "standalone mode" when Redis
// cannot be reached (see server.ts → initializeRedis()). In production
// this masks real outages: the process boots, accepts WS connections,
// and silently breaks fan-out / session restoration. Phase 53 closes
// that loop with an explicit, configurable startup assertion.
//
// Behavior:
//   - Prod (NODE_ENV=production OR REDIS_REQUIRED=true):
//       PING Redis; if it fails or times out within `timeoutMs` (default 5s),
//       log a fatal error and call `exit(1)` (DI'd for testability — defaults
//       to process.exit).
//   - Dev/test (or REDIS_REQUIRED=false explicitly):
//       Log a warning, return ok=false, allow boot to continue.
//
// The helper logs a clear "Redis required: yes|no" line either way so
// operators can tell at a glance from boot logs whether the gate is armed.

export interface RedisLike {
    /** node-redis v4 ping(): returns 'PONG' on success. */
    ping: () => Promise<string>;
}

export interface RedisStartupCheckOptions {
    /** node-redis client. Pass null when the connect step failed entirely. */
    redisClient: RedisLike | null;
    /** Pino-or-Logger-like sink. Must have info/warn/error methods. */
    logger: {
        info: (...args: any[]) => void;
        warn: (...args: any[]) => void;
        error: (...args: any[]) => void;
    };
    /**
     * Env snapshot for `NODE_ENV` + `REDIS_REQUIRED`. Defaulted to
     * `process.env` — overridable for tests.
     */
    env?: NodeJS.ProcessEnv;
    /**
     * PING timeout in ms (default 5000).
     */
    timeoutMs?: number;
    /**
     * DI'd exit hook — defaults to `process.exit`. Tests pass a spy.
     */
    exit?: (code: number) => void;
}

export interface RedisStartupCheckResult {
    /** True if the gate passed (or was not required and boot may continue). */
    ok: boolean;
    /** True if the gate was armed (prod or REDIS_REQUIRED=true). */
    required: boolean;
    /** Reason string for telemetry / log review. */
    reason: string;
}

/**
 * Phase 53 — assert Redis is reachable when running in production.
 *
 * Returns synchronously after either a PING success, a PING failure
 * (which calls exit() in prod), or a timeout. In dev/test, never
 * exits — only logs a warning.
 *
 * Call from boot, BEFORE the WS server starts accepting connections.
 */
export async function assertRedisAvailableInProd(
    opts: RedisStartupCheckOptions,
): Promise<RedisStartupCheckResult> {
    const env = opts.env ?? process.env;
    const logger = opts.logger;
    const timeoutMs = opts.timeoutMs ?? 5000;
    const exit = opts.exit ?? ((code: number) => process.exit(code));

    // Explicit opt-out wins: REDIS_REQUIRED=false forces the gate off
    // even in prod (operator escape hatch for staged rollouts).
    const explicitlyDisabled = env.REDIS_REQUIRED === 'false';
    const explicitlyEnabled = env.REDIS_REQUIRED === 'true';
    const isProd = env.NODE_ENV === 'production';
    const required = explicitlyEnabled || (isProd && !explicitlyDisabled);

    logger.info(`[startup] Redis required: ${required ? 'yes' : 'no'}`, {
        nodeEnv: env.NODE_ENV ?? '(unset)',
        redisRequired: env.REDIS_REQUIRED ?? '(unset)',
        timeoutMs,
    });

    if (!required) {
        if (!opts.redisClient) {
            logger.warn(
                '[startup] Redis unavailable — continuing in standalone mode (dev/test only)',
            );
            return { ok: false, required: false, reason: 'redis-missing-dev' };
        }
        try {
            await runWithTimeout(opts.redisClient.ping(), timeoutMs);
            logger.info('[startup] Redis PING ok');
            return { ok: true, required: false, reason: 'ping-ok' };
        } catch (err: any) {
            logger.warn('[startup] Redis PING failed — continuing in standalone mode (dev/test only)', {
                error: err && err.message ? err.message : String(err),
            });
            return { ok: false, required: false, reason: 'ping-failed-dev' };
        }
    }

    // Required path — exit(1) on any failure.
    if (!opts.redisClient) {
        logger.error(
            '[startup] FATAL: Redis required (prod) but client is null. Refusing to accept connections.',
        );
        exit(1);
        return { ok: false, required: true, reason: 'redis-missing-prod' };
    }

    try {
        await runWithTimeout(opts.redisClient.ping(), timeoutMs);
        logger.info('[startup] Redis PING ok (prod gate satisfied)');
        return { ok: true, required: true, reason: 'ping-ok' };
    } catch (err: any) {
        logger.error(
            '[startup] FATAL: Redis PING failed in prod. Refusing to accept connections.',
            { error: err && err.message ? err.message : String(err), timeoutMs },
        );
        exit(1);
        return { ok: false, required: true, reason: 'ping-failed-prod' };
    }
}

function runWithTimeout<T>(p: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`PING timeout after ${timeoutMs}ms`)), timeoutMs);
        if (typeof (t as any).unref === 'function') (t as any).unref();
        p.then(
            (v) => { clearTimeout(t); resolve(v); },
            (e) => { clearTimeout(t); reject(e); },
        );
    });
}
