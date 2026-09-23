'use strict';

// NFR #88 (loop 13): after a Redis restart without persistence the node
// registry was gone for good — only the heartbeat key came back. The
// heartbeat now re-creates what this node holds.

const NodeManager = require('../src/core/node-manager');

class NoopLogger { debug() {} info() {} warn() {} error() {} }

/** A tiny in-memory Redis: sets, hashes, strings; flushAll models a restart. */
function memRedis() {
    const sets = new Map(); const hashes = new Map(); const strings = new Map();
    const set = (k) => { if (!sets.has(k)) sets.set(k, new Set()); return sets.get(k); };
    return {
        sets, hashes, strings,
        flushAll() { sets.clear(); hashes.clear(); strings.clear(); },
        sAdd: jest.fn(async (k, m) => { const s = set(k); const had = s.has(m); s.add(m); return had ? 0 : 1; }),
        sRem: jest.fn(async (k, m) => (set(k).delete(m) ? 1 : 0)),
        sMembers: jest.fn(async (k) => [...set(k)]),
        sCard: jest.fn(async (k) => set(k).size),
        hSet: jest.fn(async (k, f, v) => { const h = hashes.get(k) || {}; if (typeof f === 'object') Object.assign(h, f); else h[f] = v; hashes.set(k, h); return 1; }),
        hDel: jest.fn(async (k, f) => { const h = hashes.get(k) || {}; delete h[f]; return 1; }),
        hGetAll: jest.fn(async (k) => hashes.get(k) || {}),
        expire: jest.fn(async () => 1),
        exists: jest.fn(async (k) => (hashes.has(k) || strings.has(k) ? 1 : 0)),
        set: jest.fn(async (k, v) => { strings.set(k, v); return 'OK'; }),
        get: jest.fn(async (k) => strings.get(k) ?? null),
        del: jest.fn(async (k) => { strings.delete(k); hashes.delete(k); sets.delete(k); return 1; }),
    };
}

describe('NodeManager.reassertRegistration', () => {
    test('re-creates the node, its clients, users and channel memberships after Redis lost them', async () => {
        const redis = memRedis();
        const nm = new NodeManager(redis, new NoopLogger());
        await nm.registerNode();
        await nm.heartbeatSweep?.stop();
        await nm.registerClient('c1', { userId: 'u1' });
        await nm.addUserClient('u1', 'c1');
        await nm.subscribeClientToChannel('c1', 'presence:active-now:dev-connor');

        // Nothing lost: the heartbeat's re-add is a no-op.
        expect(await nm.reassertRegistration()).toBe(0);

        redis.flushAll(); // Redis restarted without persistence
        expect(await nm.reassertRegistration()).toBeGreaterThan(0);
        expect([...redis.sets.get('websocket:nodes')]).toEqual([nm.nodeId]);
        expect(redis.hashes.has(`websocket:node:${nm.nodeId}:info`)).toBe(true);
        expect(redis.strings.get('websocket:client:c1:node')).toBe(nm.nodeId);
        expect(redis.hashes.get('websocket:user:u1:clients')).toEqual({ c1: nm.nodeId });
        expect([...redis.sets.get('websocket:channel:presence:active-now:dev-connor:nodes')]).toEqual([nm.nodeId]);
        expect(await nm.getNodesForChannel('presence:active-now:dev-connor')).toEqual([nm.nodeId]);
    });

    test('forgets disconnected clients and does nothing before registration or after shutdown', async () => {
        const redis = memRedis();
        const nm = new NodeManager(redis, new NoopLogger());
        expect(await nm.reassertRegistration()).toBe(0); // never registered
        await nm.registerNode();
        await nm.heartbeatSweep?.stop();
        await nm.registerClient('gone', {});
        await nm.unregisterClient('gone');
        redis.flushAll();
        await nm.reassertRegistration();
        expect(redis.strings.has('websocket:client:gone:node')).toBe(false);
        await nm.shutdown().catch(() => {});
        redis.flushAll();
        expect(await nm.reassertRegistration()).toBe(0);
    });
});
