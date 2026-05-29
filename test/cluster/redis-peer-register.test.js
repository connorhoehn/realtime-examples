// test/cluster/redis-peer-register.test.js
/**
 * RedisPeerRegister unit tests (PR-W2.6).
 *
 * Simulated 2-node setup: a single in-process fake Redis with TTL
 * semantics that drives:
 *   - cross-node visibility (node-a's register surfaces in node-b's listPeers)
 *   - TTL expiry (skipped heartbeat → entry disappears)
 *   - immediate unregister
 *
 * The fake Redis tracks last-write time per key and lets the test
 * advance "now" via jest fake timers, so TTL expiry is deterministic
 * without sleeping.
 */

'use strict';

const { RedisPeerRegister } = require('../../src/cluster/redis-peer-register');

function silentLogger() {
    return {
        info: () => {},
        debug: () => {},
        warn: () => {},
        error: () => {},
    };
}

/**
 * Minimal in-process fake Redis with TTL. Keys carry an `expiresAt` (ms
 * since epoch); reads transparently delete expired entries. Hand-written
 * because mocking the full node-redis surface for TTL semantics is heavier
 * than the SUT.
 */
function makeFakeRedis() {
    const hashes = new Map();   // key -> Map<field, value>
    const sets = new Map();     // key -> Set<member>
    const expirations = new Map(); // key -> expiresAtMs

    function isExpired(key) {
        const exp = expirations.get(key);
        if (typeof exp !== 'number') return false;
        return Date.now() >= exp;
    }
    function checkExpiry(key) {
        if (isExpired(key)) {
            hashes.delete(key);
            sets.delete(key);
            expirations.delete(key);
        }
    }

    return {
        // diagnostic
        _hashes: hashes,
        _sets: sets,
        _expirations: expirations,

        async sadd(key, ...members) {
            checkExpiry(key);
            let set = sets.get(key);
            if (!set) { set = new Set(); sets.set(key, set); }
            let added = 0;
            for (const m of members) { if (!set.has(m)) { set.add(m); added++; } }
            return added;
        },
        async srem(key, ...members) {
            checkExpiry(key);
            const set = sets.get(key);
            if (!set) return 0;
            let removed = 0;
            for (const m of members) { if (set.delete(m)) removed++; }
            if (set.size === 0) sets.delete(key);
            return removed;
        },
        async smembers(key) {
            checkExpiry(key);
            const set = sets.get(key);
            return set ? Array.from(set) : [];
        },
        async hset(key, field, value) {
            checkExpiry(key);
            let h = hashes.get(key);
            if (!h) { h = new Map(); hashes.set(key, h); }
            h.set(field, value);
            return 1;
        },
        async hgetall(key) {
            checkExpiry(key);
            const h = hashes.get(key);
            if (!h) return null;
            const out = {};
            for (const [k, v] of h) out[k] = v;
            return out;
        },
        async del(...keys) {
            let n = 0;
            for (const k of keys) {
                if (hashes.delete(k)) n++;
                if (sets.delete(k)) n++;
                expirations.delete(k);
            }
            return n;
        },
        async expire(key, seconds) {
            // If the key doesn't exist, return 0 (matches Redis semantics).
            if (!hashes.has(key) && !sets.has(key)) return 0;
            expirations.set(key, Date.now() + seconds * 1000);
            return 1;
        },
    };
}

describe('RedisPeerRegister — register/unregister/listPeers (PR-W2.6)', () => {
    let redis;

    beforeEach(() => {
        redis = makeFakeRedis();
    });

    test('register + listPeers across two simulated nodes returns both', async () => {
        const nodeA = new RedisPeerRegister({
            redisClient: redis,
            env: 'staging',
            nodeId: 'wsg-a',
            advertisedAddr: '10.0.0.1:8080',
            ttlSec: 30,
            logger: silentLogger(),
        });
        const nodeB = new RedisPeerRegister({
            redisClient: redis,
            env: 'staging',
            nodeId: 'wsg-b',
            advertisedAddr: '10.0.0.2:8080',
            ttlSec: 30,
            logger: silentLogger(),
        });

        await nodeA.register();
        await nodeB.register();

        // Either register can read the shared set + see both peers.
        const peersFromA = await nodeA.listPeers();
        const peersFromB = await nodeB.listPeers();

        const ids = (peers) => peers.map((p) => p.nodeId).sort();
        const addrs = (peers) => peers
            .reduce((m, p) => { m[p.nodeId] = p.addr; return m; }, {});

        expect(ids(peersFromA)).toEqual(['wsg-a', 'wsg-b']);
        expect(ids(peersFromB)).toEqual(['wsg-a', 'wsg-b']);
        expect(addrs(peersFromA)).toEqual({
            'wsg-a': '10.0.0.1:8080',
            'wsg-b': '10.0.0.2:8080',
        });

        await nodeA.unregister();
        await nodeB.unregister();
    });

    test('TTL expiry: skipped heartbeat removes peer from listPeers', async () => {
        const nodeA = new RedisPeerRegister({
            redisClient: redis,
            env: 'prod',
            nodeId: 'wsg-a',
            advertisedAddr: '10.0.0.1:8080',
            ttlSec: 5,
            heartbeatIntervalSec: 4, // refresh fires at ttl/2 = 2s — irrelevant; we don't run timers
            logger: silentLogger(),
        });
        const nodeB = new RedisPeerRegister({
            redisClient: redis,
            env: 'prod',
            nodeId: 'wsg-b',
            advertisedAddr: '10.0.0.2:8080',
            ttlSec: 5,
            logger: silentLogger(),
        });

        await nodeA.register();
        await nodeB.register();

        // Both visible immediately.
        let peers = await nodeA.listPeers();
        expect(peers.map((p) => p.nodeId).sort()).toEqual(['wsg-a', 'wsg-b']);

        // Mute the heartbeat timer for both nodes to simulate a stalled
        // node (e.g. GC pause, network partition). Manually expire the
        // backing keys by advancing Date.now past the TTL.
        const realNow = Date.now;
        try {
            const advanceMs = 6_000; // > ttlSec=5s
            const frozen = realNow() + advanceMs;
            Date.now = () => frozen;

            // After expiry, the listing should drop wsg-a (we expire only
            // its keys; we keep wsg-b alive by re-registering to simulate
            // a healthy peer).
            await nodeB.register(); // refreshes wsg-b's TTL in the new clock

            peers = await nodeB.listPeers();
            const ids = peers.map((p) => p.nodeId).sort();
            expect(ids).toEqual(['wsg-b']);
        } finally {
            Date.now = realNow;
        }

        // Cleanup so timers don't leak between tests.
        await nodeA.unregister();
        await nodeB.unregister();
    });

    test('unregister removes entry immediately', async () => {
        const node = new RedisPeerRegister({
            redisClient: redis,
            env: 'dev',
            nodeId: 'wsg-only',
            advertisedAddr: '127.0.0.1:9090',
            ttlSec: 60,
            logger: silentLogger(),
        });

        await node.register();
        let peers = await node.listPeers();
        expect(peers).toEqual([{ nodeId: 'wsg-only', addr: '127.0.0.1:9090' }]);

        await node.unregister();
        peers = await node.listPeers();
        expect(peers).toEqual([]);
        // Backing keys are gone.
        expect(redis._sets.get('gateway:peers:dev')).toBeUndefined();
        expect(redis._hashes.get('gateway:peer:dev:wsg-only')).toBeUndefined();
    });

    test('listPeers opportunistically prunes SET members whose HASH expired', async () => {
        const node = new RedisPeerRegister({
            redisClient: redis,
            env: 'staging',
            nodeId: 'wsg-self',
            advertisedAddr: '10.0.0.99:8080',
            ttlSec: 30,
            logger: silentLogger(),
        });
        await node.register();

        // Simulate a dead peer whose HASH expired but whose SET membership
        // somehow lingers (Redis SET TTL is independent of per-hash TTL —
        // possible if EXPIRE on the hash succeeded but the SET refresh
        // hit a partition).
        redis._sets.get('gateway:peers:staging').add('dead-peer');

        const peers = await node.listPeers();
        // Only the live self-peer survives.
        expect(peers).toEqual([{ nodeId: 'wsg-self', addr: '10.0.0.99:8080' }]);
        // Pruning removed dead-peer from the SET.
        expect(redis._sets.get('gateway:peers:staging').has('dead-peer')).toBe(false);

        await node.unregister();
    });

    test('register fails-soft on Redis errors (does not throw)', async () => {
        const flaky = {
            sadd: async () => { throw new Error('boom'); },
            srem: async () => 0,
            smembers: async () => [],
            hset: async () => 1,
            hgetall: async () => null,
            del: async () => 0,
            expire: async () => 1,
        };
        const logger = silentLogger();
        const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});
        const node = new RedisPeerRegister({
            redisClient: flaky,
            env: 'dev',
            nodeId: 'wsg-flaky',
            advertisedAddr: '127.0.0.1:1',
            ttlSec: 30,
            logger,
        });
        // Must NOT throw — boot path must stay clean.
        await expect(node.register()).resolves.toBeUndefined();
        expect(warnSpy).toHaveBeenCalled();
        await node.unregister();
    });

    test('camelCase (node-redis v4) method names are probed correctly', async () => {
        const calls = [];
        const v4 = {
            async sAdd(k, ...m) { calls.push(['sAdd', k, m]); return m.length; },
            async sRem(k, ...m) { calls.push(['sRem', k, m]); return m.length; },
            async sMembers(k) { calls.push(['sMembers', k]); return ['wsg-self']; },
            async hSet(k, f, v) { calls.push(['hSet', k, f, v]); return 1; },
            async hGetAll(k) {
                calls.push(['hGetAll', k]);
                return { addr: '127.0.0.1:8080', registeredAt: '0' };
            },
            async del(...k) { calls.push(['del', k]); return k.length; },
            async expire(k, s) { calls.push(['expire', k, s]); return 1; },
        };
        const node = new RedisPeerRegister({
            redisClient: v4,
            env: 'dev',
            nodeId: 'wsg-self',
            advertisedAddr: '127.0.0.1:8080',
            ttlSec: 30,
            logger: silentLogger(),
        });
        await node.register();
        const peers = await node.listPeers();
        expect(peers).toEqual([{ nodeId: 'wsg-self', addr: '127.0.0.1:8080' }]);
        // Verify the camelCase variants were invoked.
        const names = calls.map((c) => c[0]);
        expect(names).toEqual(expect.arrayContaining(['sAdd', 'hSet', 'expire', 'sMembers', 'hGetAll']));
        await node.unregister();
    });
});
