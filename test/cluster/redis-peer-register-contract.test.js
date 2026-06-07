// test/cluster/redis-peer-register-contract.test.js
//
// Contract tests for src/cluster/redis-peer-register.ts.
//
// The existing test/cluster/redis-peer-register.test.js covers the happy
// paths: cross-node register/listPeers, TTL-driven eviction, idempotent
// unregister, opportunistic SET prune, fail-soft on Redis errors, and the
// camelCase (node-redis v4) method probe. This file pins the operator-
// facing boot-path safety contracts that those tests leave unpinned:
//
//   1. Constructor required-field validation. A misconfigured client
//      (missing redisClient / env / nodeId / advertisedAddr) must throw a
//      SPECIFIC error during construction so the boot log identifies the
//      misconfig instead of failing silently on first Redis call.
//
//   2. ttlSec defaulting + heartbeat math. An operator typo
//      `WSG_PEER_REGISTER_TTL_SEC=0` must NOT silently make every register
//      expire instantly — it must fall back to the documented 30s default.
//      The `heartbeatEverySec` value the operator sees in the
//      `Registered in Redis peer set` log accurately reflects the half-
//      of-heartbeat schedule.
//
//   3. Stopped/registered guards. SIGTERM during a partial boot must not
//      throw; unregister-before-register must be a no-op; register-after-
//      unregister must NOT re-arm a stopped instance.
//
//   4. del → unlink fallback. A v5-style client that exposes `unlink` but
//      not `del` must still clean up correctly on unregister.

'use strict';

const { RedisPeerRegister } = require('../../src/cluster/redis-peer-register');

function silentLogger() {
    return { info: () => {}, debug: () => {}, warn: () => {}, error: () => {} };
}

function noopRedis() {
    return {
        sadd: async () => 1,
        srem: async () => 1,
        smembers: async () => [],
        hset: async () => 1,
        hgetall: async () => null,
        del: async () => 1,
        expire: async () => 1,
    };
}

// ---------------------------------------------------------------------------
// 1. Constructor required-field validation
// ---------------------------------------------------------------------------

describe('RedisPeerRegister constructor — required field validation', () => {
    test('missing redisClient throws specific error', () => {
        expect(() => new RedisPeerRegister({
            env: 'dev', nodeId: 'n1', advertisedAddr: '1.1.1.1:1',
            logger: silentLogger(),
        })).toThrow(/redisClient is required/);
    });

    test('null redisClient throws specific error', () => {
        expect(() => new RedisPeerRegister({
            redisClient: null,
            env: 'dev', nodeId: 'n1', advertisedAddr: '1.1.1.1:1',
            logger: silentLogger(),
        })).toThrow(/redisClient is required/);
    });

    test('missing env throws specific error', () => {
        expect(() => new RedisPeerRegister({
            redisClient: noopRedis(),
            nodeId: 'n1', advertisedAddr: '1.1.1.1:1',
            logger: silentLogger(),
        })).toThrow(/env is required/);
    });

    test('missing nodeId throws specific error', () => {
        expect(() => new RedisPeerRegister({
            redisClient: noopRedis(),
            env: 'dev', advertisedAddr: '1.1.1.1:1',
            logger: silentLogger(),
        })).toThrow(/nodeId is required/);
    });

    test('missing advertisedAddr throws specific error', () => {
        expect(() => new RedisPeerRegister({
            redisClient: noopRedis(),
            env: 'dev', nodeId: 'n1',
            logger: silentLogger(),
        })).toThrow(/advertisedAddr is required/);
    });

    test('all required fields present does not throw', () => {
        expect(() => new RedisPeerRegister({
            redisClient: noopRedis(),
            env: 'dev', nodeId: 'n1', advertisedAddr: '1.1.1.1:1',
            logger: silentLogger(),
        })).not.toThrow();
    });

    test('no opts at all throws (defensive null-check)', () => {
        expect(() => new RedisPeerRegister()).toThrow(/redisClient is required/);
    });
});

// ---------------------------------------------------------------------------
// 2. ttlSec defaulting + heartbeat math
// ---------------------------------------------------------------------------

function newReg(overrides = {}) {
    return new RedisPeerRegister({
        redisClient: noopRedis(),
        env: 'dev', nodeId: 'n1', advertisedAddr: '1.1.1.1:1',
        logger: silentLogger(),
        ...overrides,
    });
}

describe('RedisPeerRegister — ttlSec defaulting contract', () => {
    test('omitted ttlSec → 30s default (heartbeat refresh = floor(15/2) = 7)', () => {
        const r = newReg({});
        // ttlSec=30 → heartbeatIntervalSec=floor(30/2)=15 → refresh=floor(15/2)=7
        expect(r.heartbeatRefreshIntervalSec()).toBe(7);
    });

    test('ttlSec=0 → falls back to 30s default', () => {
        const r = newReg({ ttlSec: 0 });
        expect(r.heartbeatRefreshIntervalSec()).toBe(7);
    });

    test('ttlSec=-5 → falls back to 30s default', () => {
        const r = newReg({ ttlSec: -5 });
        expect(r.heartbeatRefreshIntervalSec()).toBe(7);
    });

    test('null ttlSec → 30s default', () => {
        const r = newReg({ ttlSec: null });
        expect(r.heartbeatRefreshIntervalSec()).toBe(7);
    });

    test('ttlSec=10 respected (heartbeat=5, refresh=2)', () => {
        const r = newReg({ ttlSec: 10 });
        expect(r.heartbeatRefreshIntervalSec()).toBe(2);
    });
});

describe('RedisPeerRegister — heartbeatIntervalSec defaulting + math contract', () => {
    test('explicit heartbeatIntervalSec=20 (ttl=30) → refresh=10', () => {
        const r = newReg({ ttlSec: 30, heartbeatIntervalSec: 20 });
        expect(r.heartbeatRefreshIntervalSec()).toBe(10);
    });

    test('heartbeatIntervalSec=0 → falls back to derived (ttl/2)', () => {
        const r = newReg({ ttlSec: 30, heartbeatIntervalSec: 0 });
        // derived heartbeat = floor(30/2) = 15 → refresh = floor(15/2) = 7
        expect(r.heartbeatRefreshIntervalSec()).toBe(7);
    });

    test('negative heartbeatIntervalSec → falls back to derived', () => {
        const r = newReg({ ttlSec: 30, heartbeatIntervalSec: -1 });
        expect(r.heartbeatRefreshIntervalSec()).toBe(7);
    });

    test('ttlSec=1 floor-of-half clamped to 1 (no division-by-zero)', () => {
        const r = newReg({ ttlSec: 1 });
        // heartbeatIntervalSec = max(1, floor(1/2)) = 1 → refresh = max(1, floor(1/2)) = 1
        expect(r.heartbeatRefreshIntervalSec()).toBe(1);
    });

    test('heartbeatIntervalSec=1 floor-of-half clamped to 1', () => {
        const r = newReg({ ttlSec: 30, heartbeatIntervalSec: 1 });
        expect(r.heartbeatRefreshIntervalSec()).toBe(1);
    });
});

// ---------------------------------------------------------------------------
// 3. Stopped / registered guards
// ---------------------------------------------------------------------------

describe('RedisPeerRegister — stopped/registered guards', () => {
    test('unregister BEFORE register is a no-op (no throw, no del/srem)', async () => {
        const calls = [];
        const r = newReg({
            redisClient: {
                sadd: async () => { calls.push('sadd'); return 1; },
                srem: async () => { calls.push('srem'); return 1; },
                smembers: async () => [],
                hset: async () => 1,
                hgetall: async () => null,
                del: async () => { calls.push('del'); return 1; },
                expire: async () => 1,
            },
        });
        await expect(r.unregister()).resolves.toBeUndefined();
        expect(calls).not.toContain('srem');
        expect(calls).not.toContain('del');
    });

    test('register AFTER unregister is a no-op (stopped flag honored)', async () => {
        const calls = [];
        const r = newReg({
            redisClient: {
                sadd: async () => { calls.push('sadd'); return 1; },
                srem: async () => 1,
                smembers: async () => [],
                hset: async () => 1,
                hgetall: async () => null,
                del: async () => 1,
                expire: async () => 1,
            },
        });
        await r.unregister();
        calls.length = 0;
        await r.register();
        expect(calls).toEqual([]);
    });

    test('heartbeat when stopped is a no-op (no writeEntry)', async () => {
        const calls = [];
        const r = newReg({
            redisClient: {
                sadd: async () => { calls.push('sadd'); return 1; },
                srem: async () => 1,
                smembers: async () => [],
                hset: async () => { calls.push('hset'); return 1; },
                hgetall: async () => null,
                del: async () => 1,
                expire: async () => { calls.push('expire'); return 1; },
            },
        });
        await r.unregister();
        calls.length = 0;
        await r.heartbeat();
        expect(calls).toEqual([]);
    });

    test('heartbeat when not registered is a no-op (no writeEntry)', async () => {
        const calls = [];
        const r = newReg({
            redisClient: {
                sadd: async () => { calls.push('sadd'); return 1; },
                srem: async () => 1,
                smembers: async () => [],
                hset: async () => { calls.push('hset'); return 1; },
                hgetall: async () => null,
                del: async () => 1,
                expire: async () => { calls.push('expire'); return 1; },
            },
        });
        // Never called register — registered=false.
        await r.heartbeat();
        expect(calls).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// 4. del → unlink fallback
// ---------------------------------------------------------------------------

describe('RedisPeerRegister — del/unlink fallback contract', () => {
    test('client exposing only unlink (no del) still cleans up on unregister', async () => {
        const calls = [];
        const r = newReg({
            redisClient: {
                sadd: async () => 1,
                srem: async (k, ...m) => { calls.push(['srem', k, m]); return m.length; },
                smembers: async () => [],
                hset: async () => 1,
                hgetall: async () => null,
                // No del — only unlink.
                unlink: async (...keys) => { calls.push(['unlink', keys]); return keys.length; },
                expire: async () => 1,
            },
        });
        await r.register();
        calls.length = 0;
        await r.unregister();
        const ops = calls.map((c) => c[0]);
        expect(ops).toContain('srem');
        expect(ops).toContain('unlink');
    });
});
