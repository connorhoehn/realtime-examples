// test/redis-boot-strategy.test.js
//
// hub#1496 — bounded initial Redis connect attempts.
//
// Three layers:
//  1. Unit: createBootBoundedReconnectStrategy gives capped backoff while
//     attempts remain, returns an Error once the boot budget is exhausted,
//     and switches to infinite backoff permanently after markConnected().
//  2. Env: resolveBootConnectAttempts parsing + fallback.
//  3. Real client: node-redis createClient() against a closed local port —
//     with the bounded strategy connect() actually REJECTS (within a couple
//     of seconds), which is the property server.ts initializeRedis() needs
//     for its standalone-mode fallback to be reachable. (Before this fix the
//     always-a-number strategy retried forever and connect() never settled.)

'use strict';

const net = require('net');
const redis = require('redis');
const {
    createBootBoundedReconnectStrategy,
    resolveBootConnectAttempts,
    DEFAULT_REDIS_BOOT_CONNECT_ATTEMPTS,
} = require('../src/utils/redis-boot-strategy');

// ---------------------------------------------------------------------------
// 1. Strategy — unit
// ---------------------------------------------------------------------------

describe('createBootBoundedReconnectStrategy — unit (hub#1496)', () => {
    const baseOpts = { bootAttempts: 3, baseMs: 50, maxMs: 1000 };

    test('returns capped backoff delays while boot attempts remain', () => {
        const { reconnectStrategy } = createBootBoundedReconnectStrategy(baseOpts);

        // retries counts re-attempts after the initial connect, from 0.
        // bootAttempts=3 → initial + retries 0 and 1 allowed.
        expect(reconnectStrategy(0)).toBe(0);   // 0 * 50
        expect(reconnectStrategy(1)).toBe(50);  // 1 * 50
    });

    test('returns an Error once the boot budget is exhausted (initial attempt counts)', () => {
        const { reconnectStrategy } = createBootBoundedReconnectStrategy(baseOpts);

        const result = reconnectStrategy(2); // attempt #3 of 3 failed
        expect(result).toBeInstanceOf(Error);
        expect(result.message).toContain('3 attempt(s)');
    });

    test('includes the label in the give-up error', () => {
        const { reconnectStrategy } = createBootBoundedReconnectStrategy({
            ...baseOpts, label: 'publisher',
        });

        expect(reconnectStrategy(99).message).toContain('(publisher)');
    });

    test('after markConnected, never returns an Error — infinite capped backoff', () => {
        const { reconnectStrategy, markConnected } = createBootBoundedReconnectStrategy(baseOpts);
        markConnected();

        // Way past the boot budget: a post-boot Redis outage must keep
        // reconnecting forever, never killing the process.
        expect(reconnectStrategy(2)).toBe(100);
        expect(reconnectStrategy(10)).toBe(500);
        expect(reconnectStrategy(10_000)).toBe(1000); // capped at maxMs
    });

    test('bootAttempts=1 fails on the very first reconnect consultation', () => {
        const { reconnectStrategy } = createBootBoundedReconnectStrategy({
            ...baseOpts, bootAttempts: 1,
        });

        expect(reconnectStrategy(0)).toBeInstanceOf(Error);
    });
});

// ---------------------------------------------------------------------------
// 2. Env resolution
// ---------------------------------------------------------------------------

describe('resolveBootConnectAttempts (hub#1496)', () => {
    test('defaults to 3 when unset', () => {
        expect(resolveBootConnectAttempts({})).toBe(DEFAULT_REDIS_BOOT_CONNECT_ATTEMPTS);
        expect(DEFAULT_REDIS_BOOT_CONNECT_ATTEMPTS).toBe(3);
    });

    test('honors REDIS_BOOT_CONNECT_ATTEMPTS', () => {
        expect(resolveBootConnectAttempts({ REDIS_BOOT_CONNECT_ATTEMPTS: '5' })).toBe(5);
        expect(resolveBootConnectAttempts({ REDIS_BOOT_CONNECT_ATTEMPTS: '1' })).toBe(1);
    });

    test('floors fractional values', () => {
        expect(resolveBootConnectAttempts({ REDIS_BOOT_CONNECT_ATTEMPTS: '2.9' })).toBe(2);
    });

    test.each(['', 'banana', '0', '-3', 'NaN', 'Infinity'])(
        "falls back to default for invalid value '%s'",
        (raw) => {
            expect(resolveBootConnectAttempts({ REDIS_BOOT_CONNECT_ATTEMPTS: raw }))
                .toBe(DEFAULT_REDIS_BOOT_CONNECT_ATTEMPTS);
        },
    );
});

// ---------------------------------------------------------------------------
// 3. Real node-redis client against a closed port
// ---------------------------------------------------------------------------

/** Grab an ephemeral port that is guaranteed closed (bind, read, release). */
function getClosedPort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}

describe('node-redis connect() against a closed port (hub#1496)', () => {
    test('bounded strategy makes connect() reject within the boot budget', async () => {
        const port = await getClosedPort();
        const strategy = createBootBoundedReconnectStrategy({
            bootAttempts: 2,
            baseMs: 10,
            maxMs: 20,
            label: 'test',
        });

        const client = redis.createClient({
            url: `redis://127.0.0.1:${port}`,
            socket: { reconnectStrategy: strategy.reconnectStrategy },
        });
        client.on('error', () => { /* expected — swallow so jest doesn't see unhandled */ });

        const started = Date.now();
        try {
            await expect(client.connect()).rejects.toThrow();
            // ECONNREFUSED on loopback is immediate; 2 attempts + 10ms backoff
            // should settle in well under 3s. The point: it settles AT ALL —
            // the unbounded strategy hung here forever.
            expect(Date.now() - started).toBeLessThan(3000);
        } finally {
            try { client.destroy(); } catch (_e) { /* already closed */ }
        }
    }, 10_000);
});
