// test/node-manager-ghost-reap.test.js
//
// EKS finding #7 (.agent/EKS-DISCOVERY-2026-06-11.md) — `websocket:nodes`
// ghost-set lazy reaping.
//
// `sAdd` happens at registerNode; `sRem` only ran in graceful shutdown, so
// crash exits (OOM, SIGKILL, spot reclaim) leaked set entries forever —
// observed on sfu-dev: 29 entries for 3 live pods. Every live member keeps a
// TTL'd heartbeat hash at `websocket:node:<id>:heartbeat`, so a set member
// with no heartbeat key is dead by definition.
//
// Contract under test:
//   1. _filterLiveNodes partitions by heartbeat presence and returns only
//      live members.
//   2. Dead members are lazily reaped: SREM from websocket:nodes + DEL of
//      the nodeId-namespaced info/clients/channels/heartbeat keys — and
//      ONLY those (no channel/client keys).
//   3. _updateClusterMemberGauge reports the LIVE count, not the raw SCARD.
//   4. getClusterInfo iterates only live nodes (no O(dead) hGetAll calls).
//   5. Self is never reaped; heartbeat-read errors fail open (treated live).
//   6. registerNode writes the heartbeat BEFORE sAdd so a registering node
//      can't be reaped by a concurrent reader mid-registration.

'use strict';

jest.mock('../src/observability/metrics', () => {
    const actual = jest.requireActual('../src/observability/metrics');
    return { ...actual, recordClusterMemberCount: jest.fn() };
});

const { recordClusterMemberCount } = require('../src/observability/metrics');
const NodeManager = require('../src/core/node-manager');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

const HB = (id) => `websocket:node:${id}:heartbeat`;

/**
 * Mock redis where heartbeat liveness is driven by a Set of live node ids.
 * Records every destructive call so tests can assert reap scope precisely.
 */
function makeRedis({ members = [], liveIds = [], existsError = false } = {}) {
    const ops = [];
    return {
        ops,
        sMembers: jest.fn(async (key) => (key === 'websocket:nodes' ? [...members] : [])),
        exists: jest.fn(async (key) => {
            if (existsError) throw new Error('redis blip');
            const m = key.match(/^websocket:node:(.+):heartbeat$/);
            return m && liveIds.includes(m[1]) ? 1 : 0;
        }),
        sRem: jest.fn(async (key, member) => { ops.push(['sRem', key, member]); return 1; }),
        del: jest.fn(async (key) => { ops.push(['del', key]); return 1; }),
        sAdd: jest.fn(async (key, member) => { ops.push(['sAdd', key, member]); return 1; }),
        hSet: jest.fn(async (key) => { ops.push(['hSet', key]); return 1; }),
        hGetAll: jest.fn(async () => ({ connectionCount: '2', timestamp: 'now', uptime: '1' })),
        expire: jest.fn(async (key) => { ops.push(['expire', key]); return 1; }),
        sCard: jest.fn(async () => 0),
        set: jest.fn(async () => 'OK'),
        multi: jest.fn(() => ({ sRem: jest.fn().mockReturnThis(), exec: jest.fn(async () => []) })),
    };
}

function makeManager(redisOpts) {
    const redis = makeRedis(redisOpts);
    const nm = new NodeManager(redis, new NoopLogger());
    return { nm, redis };
}

afterEach(() => jest.clearAllMocks());

// ─── _filterLiveNodes ─────────────────────────────────────────────────────────

describe('NodeManager — _filterLiveNodes (EKS #7 lazy reap)', () => {
    test('returns only members with a heartbeat key; reaps the rest', async () => {
        const { nm, redis } = makeManager({ liveIds: ['live-1', 'live-2'] });
        const live = await nm._filterLiveNodes(['live-1', 'dead-1', 'live-2', 'dead-2']);

        expect(live.sort()).toEqual(['live-1', 'live-2']);
        // Dead members SREM'd from the set…
        expect(redis.sRem).toHaveBeenCalledWith('websocket:nodes', 'dead-1');
        expect(redis.sRem).toHaveBeenCalledWith('websocket:nodes', 'dead-2');
        // …live members untouched.
        expect(redis.sRem).not.toHaveBeenCalledWith('websocket:nodes', 'live-1');
        expect(redis.sRem).not.toHaveBeenCalledWith('websocket:nodes', 'live-2');
    });

    test('reaps ONLY the dead node\'s namespaced companion keys', async () => {
        const { nm, redis } = makeManager({ liveIds: ['live-1'] });
        await nm._filterLiveNodes(['live-1', 'dead-1']);

        const deleted = redis.del.mock.calls.map((c) => c[0]).sort();
        expect(deleted).toEqual([
            'websocket:node:dead-1:channels',
            'websocket:node:dead-1:clients',
            'websocket:node:dead-1:heartbeat',
            'websocket:node:dead-1:info',
        ]);
        // Nothing outside the dead nodeId namespace — channel mappings and
        // client keys belong to other cleanup paths.
        for (const key of deleted) {
            expect(key).toMatch(/^websocket:node:dead-1:/);
        }
    });

    test('self is always treated as live, even with no heartbeat key', async () => {
        const { nm, redis } = makeManager({ liveIds: [] });
        const live = await nm._filterLiveNodes([nm.nodeId]);
        expect(live).toEqual([nm.nodeId]);
        expect(redis.sRem).not.toHaveBeenCalled();
        // No EXISTS round-trip is even issued for self.
        expect(redis.exists).not.toHaveBeenCalledWith(HB(nm.nodeId));
    });

    test('fails open on heartbeat read error — no mass reap on a Redis blip', async () => {
        const { nm, redis } = makeManager({ existsError: true });
        const live = await nm._filterLiveNodes(['a', 'b', 'c']);
        expect(live.sort()).toEqual(['a', 'b', 'c']);
        expect(redis.sRem).not.toHaveBeenCalled();
        expect(redis.del).not.toHaveBeenCalled();
    });

    test('concurrent reaps are idempotent (second pass is a no-op partition)', async () => {
        const { nm } = makeManager({ liveIds: ['live-1'] });
        const first = await nm._filterLiveNodes(['live-1', 'dead-1']);
        const second = await nm._filterLiveNodes(['live-1', 'dead-1']);
        expect(first).toEqual(second); // SREM/DEL of gone keys are no-ops
    });
});

// ─── metrics count ────────────────────────────────────────────────────────────

describe('NodeManager — _updateClusterMemberGauge reports live nodes only', () => {
    test('set contains dead+live → gauge records live count', async () => {
        const { nm, redis } = makeManager({
            members: ['live-1', 'live-2', 'live-3', 'dead-1', 'dead-2'],
            liveIds: ['live-1', 'live-2', 'live-3'],
        });
        await nm._updateClusterMemberGauge();
        expect(recordClusterMemberCount).toHaveBeenCalledWith(3);
        // And the ghosts were reaped on the way through.
        expect(redis.sRem).toHaveBeenCalledWith('websocket:nodes', 'dead-1');
        expect(redis.sRem).toHaveBeenCalledWith('websocket:nodes', 'dead-2');
    });

    test('no redis → records 1 (self, standalone mode)', async () => {
        const nm = new NodeManager(null, new NoopLogger());
        await nm._updateClusterMemberGauge();
        expect(recordClusterMemberCount).toHaveBeenCalledWith(1);
    });
});

// ─── getClusterInfo ───────────────────────────────────────────────────────────

describe('NodeManager — getClusterInfo skips + reaps ghosts', () => {
    test('iterates only live nodes; no hGetAll for dead ones', async () => {
        const { nm, redis } = makeManager({
            members: ['live-1', 'dead-1', 'live-2'],
            liveIds: ['live-1', 'live-2'],
        });
        const info = await nm.getClusterInfo();

        expect(info.totalNodes).toBe(2);
        const fetched = redis.hGetAll.mock.calls.map((c) => c[0]);
        expect(fetched).not.toContain('websocket:node:dead-1:info');
        expect(fetched).not.toContain('websocket:node:dead-1:heartbeat');
        expect(redis.sRem).toHaveBeenCalledWith('websocket:nodes', 'dead-1');
    });
});

// ─── registerNode ordering ────────────────────────────────────────────────────

describe('NodeManager — registerNode writes heartbeat before joining the set', () => {
    test('heartbeat hSet+expire precede sAdd(websocket:nodes)', async () => {
        const { nm, redis } = makeManager({});
        nm.startHeartbeat = jest.fn(); // keep the sweep out of the test
        const ok = await nm.registerNode();
        expect(ok).toBe(true);

        const hbWrite = redis.ops.findIndex(
            (op) => op[0] === 'hSet' && op[1] === HB(nm.nodeId));
        const hbExpire = redis.ops.findIndex(
            (op) => op[0] === 'expire' && op[1] === HB(nm.nodeId));
        const setAdd = redis.ops.findIndex(
            (op) => op[0] === 'sAdd' && op[1] === 'websocket:nodes');

        expect(hbWrite).toBeGreaterThanOrEqual(0);
        expect(hbExpire).toBeGreaterThan(hbWrite);
        expect(setAdd).toBeGreaterThan(hbExpire);
    });
});
