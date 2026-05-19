// test/redis-startup-check.test.js
//
// Phase 53 — assertRedisAvailableInProd:
//  - Dev (NODE_ENV unset/non-prod, REDIS_REQUIRED unset): warn + continue.
//  - Dev with PING failure: warn + continue, never exit.
//  - Prod (NODE_ENV=production) with no client: fatal + exit(1).
//  - Prod with PING success: continue (no exit).
//  - Prod with PING failure: fatal + exit(1).
//  - Prod with PING timeout: fatal + exit(1).
//  - REDIS_REQUIRED=true overrides non-prod env to enforce gate.
//  - REDIS_REQUIRED=false in prod opts out (operator escape hatch).

const { assertRedisAvailableInProd } = require('../src/utils/redis-startup-check');

function makeLogger() {
    return {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
    };
}

function makeRedis({ pingResolves = true, pingError = null, delayMs = 0 } = {}) {
    return {
        ping: jest.fn(() => new Promise((resolve, reject) => {
            const t = setTimeout(() => {
                if (pingResolves) resolve('PONG');
                else reject(pingError || new Error('PING failed'));
            }, delayMs);
            if (t && typeof t.unref === 'function') t.unref();
        })),
    };
}

describe('assertRedisAvailableInProd', () => {
    test('dev (no NODE_ENV, no REDIS_REQUIRED, no client) → warn, ok=false, no exit', async () => {
        const exit = jest.fn();
        const logger = makeLogger();
        const result = await assertRedisAvailableInProd({
            redisClient: null,
            logger,
            env: {},
            exit,
        });
        expect(result.required).toBe(false);
        expect(result.ok).toBe(false);
        expect(exit).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalled();
    });

    test('dev with client + ping success → ok=true, no exit', async () => {
        const exit = jest.fn();
        const logger = makeLogger();
        const redis = makeRedis({ pingResolves: true });
        const result = await assertRedisAvailableInProd({
            redisClient: redis,
            logger,
            env: { NODE_ENV: 'development' },
            exit,
        });
        expect(result.ok).toBe(true);
        expect(result.required).toBe(false);
        expect(exit).not.toHaveBeenCalled();
    });

    test('dev with ping failure → ok=false, no exit (continue)', async () => {
        const exit = jest.fn();
        const logger = makeLogger();
        const redis = makeRedis({ pingResolves: false });
        const result = await assertRedisAvailableInProd({
            redisClient: redis,
            logger,
            env: { NODE_ENV: 'development' },
            exit,
        });
        expect(result.ok).toBe(false);
        expect(result.required).toBe(false);
        expect(exit).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalled();
    });

    test('prod with no client → fatal, exit(1)', async () => {
        const exit = jest.fn();
        const logger = makeLogger();
        const result = await assertRedisAvailableInProd({
            redisClient: null,
            logger,
            env: { NODE_ENV: 'production' },
            exit,
        });
        expect(result.required).toBe(true);
        expect(result.ok).toBe(false);
        expect(exit).toHaveBeenCalledWith(1);
        expect(logger.error).toHaveBeenCalled();
    });

    test('prod with ping success → ok=true, no exit', async () => {
        const exit = jest.fn();
        const logger = makeLogger();
        const redis = makeRedis({ pingResolves: true });
        const result = await assertRedisAvailableInProd({
            redisClient: redis,
            logger,
            env: { NODE_ENV: 'production' },
            exit,
        });
        expect(result.ok).toBe(true);
        expect(result.required).toBe(true);
        expect(exit).not.toHaveBeenCalled();
    });

    test('prod with ping failure → fatal, exit(1)', async () => {
        const exit = jest.fn();
        const logger = makeLogger();
        const redis = makeRedis({ pingResolves: false, pingError: new Error('ECONNREFUSED') });
        const result = await assertRedisAvailableInProd({
            redisClient: redis,
            logger,
            env: { NODE_ENV: 'production' },
            exit,
        });
        expect(result.ok).toBe(false);
        expect(result.required).toBe(true);
        expect(exit).toHaveBeenCalledWith(1);
        expect(logger.error).toHaveBeenCalled();
    });

    test('prod with ping timeout → fatal, exit(1)', async () => {
        const exit = jest.fn();
        const logger = makeLogger();
        // Ping never resolves — should hit the timeout path.
        const redis = {
            ping: jest.fn(() => new Promise(() => { /* never resolves */ })),
        };
        const result = await assertRedisAvailableInProd({
            redisClient: redis,
            logger,
            env: { NODE_ENV: 'production' },
            exit,
            timeoutMs: 30,
        });
        expect(result.ok).toBe(false);
        expect(result.required).toBe(true);
        expect(exit).toHaveBeenCalledWith(1);
        expect(logger.error).toHaveBeenCalled();
    });

    test('REDIS_REQUIRED=true (in dev) enables the gate', async () => {
        const exit = jest.fn();
        const logger = makeLogger();
        const result = await assertRedisAvailableInProd({
            redisClient: null,
            logger,
            env: { NODE_ENV: 'development', REDIS_REQUIRED: 'true' },
            exit,
        });
        expect(result.required).toBe(true);
        expect(exit).toHaveBeenCalledWith(1);
    });

    test('REDIS_REQUIRED=false (in prod) opts out of the gate', async () => {
        const exit = jest.fn();
        const logger = makeLogger();
        const result = await assertRedisAvailableInProd({
            redisClient: null,
            logger,
            env: { NODE_ENV: 'production', REDIS_REQUIRED: 'false' },
            exit,
        });
        expect(result.required).toBe(false);
        expect(exit).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalled();
    });

    test('clear "Redis required: yes|no" startup log line is emitted', async () => {
        const logger = makeLogger();
        await assertRedisAvailableInProd({
            redisClient: makeRedis({ pingResolves: true }),
            logger,
            env: { NODE_ENV: 'production' },
            exit: jest.fn(),
        });
        const calls = logger.info.mock.calls.map((c) => c[0]);
        expect(calls.some((m) => typeof m === 'string' && /Redis required: yes/.test(m))).toBe(true);

        const logger2 = makeLogger();
        await assertRedisAvailableInProd({
            redisClient: makeRedis({ pingResolves: true }),
            logger: logger2,
            env: { NODE_ENV: 'development' },
            exit: jest.fn(),
        });
        const calls2 = logger2.info.mock.calls.map((c) => c[0]);
        expect(calls2.some((m) => typeof m === 'string' && /Redis required: no/.test(m))).toBe(true);
    });
});
