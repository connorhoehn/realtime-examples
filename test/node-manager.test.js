// test/node-manager.test.js
//
// Tests for NodeManager local-state operations: channelToClients reverse
// index mutations, getClientsForChannel lookup, removeClientFromAllChannels
// disconnect cleanup, channelNodesCache invalidation and TTL, and
// getNodesForChannel (null-redis, cache-hit, redis-fetch paths).
// Redis is mocked so no real Redis connection is needed.

const NodeManager = require('../src/core/node-manager');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makePipeline() {
    const p = {
        sRem: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
    };
    return p;
}

function makeRedis() {
    const pipeline = makePipeline();
    const redis = {
        sAdd: jest.fn().mockResolvedValue(1),
        sRem: jest.fn().mockResolvedValue(1),
        sMembers: jest.fn().mockResolvedValue([]),
        multi: jest.fn().mockReturnValue(pipeline),
        _pipeline: pipeline,
    };
    return redis;
}

function makeManager(opts = {}) {
    const redis = 'redis' in opts ? opts.redis : makeRedis();
    const nm = new NodeManager(redis, new NoopLogger());
    return { nm, redis };
}

// ─── generateNodeId ───────────────────────────────────────────────────────────

describe('NodeManager — generateNodeId', () => {
    test('generates a non-empty string ID', () => {
        const { nm } = makeManager();
        expect(typeof nm.nodeId).toBe('string');
        expect(nm.nodeId.length).toBeGreaterThan(0);
    });

    test('two instances get different node IDs', () => {
        const { nm: a } = makeManager();
        const { nm: b } = makeManager();
        expect(a.nodeId).not.toBe(b.nodeId);
    });
});

// ─── subscribeClientToChannel — local index ───────────────────────────────────

describe('NodeManager — subscribeClientToChannel (local state)', () => {
    test('adds client to channelToClients map', async () => {
        const { nm } = makeManager();
        await nm.subscribeClientToChannel('c1', 'room:1');
        expect(nm.channelToClients.get('room:1').has('c1')).toBe(true);
    });

    test('multiple clients for same channel are tracked independently', async () => {
        const { nm } = makeManager();
        await nm.subscribeClientToChannel('c1', 'room:1');
        await nm.subscribeClientToChannel('c2', 'room:1');
        const set = nm.channelToClients.get('room:1');
        expect(set.size).toBe(2);
        expect(set.has('c2')).toBe(true);
    });

    test('works with null redis (no error thrown)', async () => {
        const { nm } = makeManager({ redis: null });
        await expect(nm.subscribeClientToChannel('c1', 'room:1')).resolves.not.toThrow();
        expect(nm.channelToClients.get('room:1').has('c1')).toBe(true);
    });
});

// ─── unsubscribeClientFromChannel — local index ───────────────────────────────

describe('NodeManager — unsubscribeClientFromChannel (local state)', () => {
    test('removes client from channelToClients', async () => {
        const { nm } = makeManager();
        await nm.subscribeClientToChannel('c1', 'room:1');
        await nm.unsubscribeClientFromChannel('c1', 'room:1');
        expect(nm.channelToClients.has('room:1')).toBe(false);
    });

    test('channel entry is removed when last client leaves', async () => {
        const { nm } = makeManager();
        await nm.subscribeClientToChannel('c1', 'room:1');
        await nm.unsubscribeClientFromChannel('c1', 'room:1');
        expect(nm.channelToClients.has('room:1')).toBe(false);
    });

    test('channel entry is retained while other clients remain', async () => {
        const { nm } = makeManager();
        await nm.subscribeClientToChannel('c1', 'room:1');
        await nm.subscribeClientToChannel('c2', 'room:1');
        await nm.unsubscribeClientFromChannel('c1', 'room:1');
        expect(nm.channelToClients.get('room:1').has('c1')).toBe(false);
        expect(nm.channelToClients.get('room:1').has('c2')).toBe(true);
    });

    test('uses multi pipeline when last client leaves (Redis cleanup)', async () => {
        const { nm, redis } = makeManager();
        await nm.subscribeClientToChannel('c1', 'room:1');
        await nm.unsubscribeClientFromChannel('c1', 'room:1');
        expect(redis.multi).toHaveBeenCalled();
        expect(redis._pipeline.exec).toHaveBeenCalled();
    });

    test('does NOT use pipeline when other clients remain', async () => {
        const { nm, redis } = makeManager();
        await nm.subscribeClientToChannel('c1', 'room:1');
        await nm.subscribeClientToChannel('c2', 'room:1');
        redis.multi.mockClear();
        await nm.unsubscribeClientFromChannel('c1', 'room:1');
        expect(redis.multi).not.toHaveBeenCalled();
    });
});

// ─── getClientsForChannel ─────────────────────────────────────────────────────

describe('NodeManager — getClientsForChannel', () => {
    test('returns empty Set for unknown channel', () => {
        const { nm } = makeManager();
        const result = nm.getClientsForChannel('no-such');
        expect(result).toBeInstanceOf(Set);
        expect(result.size).toBe(0);
    });

    test('returns Set with subscribed clients', async () => {
        const { nm } = makeManager();
        await nm.subscribeClientToChannel('c1', 'room:1');
        await nm.subscribeClientToChannel('c2', 'room:1');
        const result = nm.getClientsForChannel('room:1');
        expect(result.size).toBe(2);
        expect(result.has('c1') && result.has('c2')).toBe(true);
    });
});

// ─── removeClientFromAllChannels ──────────────────────────────────────────────

describe('NodeManager — removeClientFromAllChannels', () => {
    test('removes client from every channel it was in', async () => {
        const { nm } = makeManager();
        await nm.subscribeClientToChannel('c1', 'room:A');
        await nm.subscribeClientToChannel('c1', 'room:B');
        nm.removeClientFromAllChannels('c1');
        expect(nm.channelToClients.has('room:A')).toBe(false);
        expect(nm.channelToClients.has('room:B')).toBe(false);
    });

    test('leaves other clients in shared channels', async () => {
        const { nm } = makeManager();
        await nm.subscribeClientToChannel('c1', 'room:A');
        await nm.subscribeClientToChannel('c2', 'room:A');
        nm.removeClientFromAllChannels('c1');
        expect(nm.channelToClients.get('room:A').has('c2')).toBe(true);
    });

    test('no-op when client has no subscriptions', () => {
        const { nm } = makeManager();
        expect(() => nm.removeClientFromAllChannels('nobody')).not.toThrow();
    });
});

// ─── channelNodesCache / invalidateChannelNodesCache ──────────────────────────

describe('NodeManager — channelNodesCache', () => {
    test('invalidateChannelNodesCache removes the cached entry', async () => {
        const { nm } = makeManager();
        nm.channelNodesCache.set('room:1', { nodes: ['n1'], expiry: Date.now() + 5000 });
        nm.invalidateChannelNodesCache('room:1');
        expect(nm.channelNodesCache.has('room:1')).toBe(false);
    });

    test('subscribeClientToChannel invalidates cache for that channel', async () => {
        const { nm } = makeManager();
        nm.channelNodesCache.set('room:1', { nodes: ['n1'], expiry: Date.now() + 5000 });
        await nm.subscribeClientToChannel('c1', 'room:1');
        expect(nm.channelNodesCache.has('room:1')).toBe(false);
    });
});

// ─── getNodesForChannel ───────────────────────────────────────────────────────

describe('NodeManager — getNodesForChannel', () => {
    test('returns [nodeId] when redis is null', async () => {
        const { nm } = makeManager({ redis: null });
        const result = await nm.getNodesForChannel('room:1');
        expect(result).toEqual([nm.nodeId]);
    });

    test('returns cached result when TTL has not expired', async () => {
        const { nm, redis } = makeManager();
        const cached = ['n1', 'n2'];
        nm.channelNodesCache.set('room:1', { nodes: cached, expiry: Date.now() + 5000 });
        const result = await nm.getNodesForChannel('room:1');
        expect(result).toBe(cached);
        expect(redis.sMembers).not.toHaveBeenCalled();
    });

    test('fetches from redis and caches when no valid cache entry', async () => {
        const { nm, redis } = makeManager();
        redis.sMembers.mockResolvedValueOnce(['n1', 'n2']);
        const result = await nm.getNodesForChannel('room:1');
        expect(result).toEqual(['n1', 'n2']);
        expect(nm.channelNodesCache.has('room:1')).toBe(true);
    });

    test('returns [nodeId] when redis sMembers returns empty array', async () => {
        const { nm } = makeManager();
        const result = await nm.getNodesForChannel('room:1');
        expect(result).toEqual([nm.nodeId]);
    });
});

// ─── getNodeClients ───────────────────────────────────────────────────────────

describe('NodeManager — getNodeClients', () => {
    test('returns [] when redis is null', async () => {
        const { nm } = makeManager({ redis: null });
        expect(await nm.getNodeClients()).toEqual([]);
    });

    test('returns sMembers result when redis is available', async () => {
        const redis = makeRedis();
        redis.sMembers = jest.fn().mockResolvedValue(['c1', 'c2', 'c3']);
        const { nm } = makeManager({ redis });
        expect(await nm.getNodeClients()).toEqual(['c1', 'c2', 'c3']);
    });

    test('returns [] when redis.sMembers throws', async () => {
        const redis = makeRedis();
        redis.sMembers = jest.fn().mockRejectedValue(new Error('connection lost'));
        const { nm } = makeManager({ redis });
        expect(await nm.getNodeClients()).toEqual([]);
    });
});

// ─── getClientNode ────────────────────────────────────────────────────────────

describe('NodeManager — getClientNode', () => {
    test('returns own nodeId when redis is null', async () => {
        const { nm } = makeManager({ redis: null });
        const result = await nm.getClientNode('c1');
        expect(result).toBe(nm.nodeId);
    });

    test('returns redis.get result when redis is available', async () => {
        const redis = { ...makeRedis(), get: jest.fn().mockResolvedValue('node-remote') };
        const { nm } = makeManager({ redis });
        expect(await nm.getClientNode('c1')).toBe('node-remote');
    });

    test('returns null when redis.get returns null', async () => {
        const redis = { ...makeRedis(), get: jest.fn().mockResolvedValue(null) };
        const { nm } = makeManager({ redis });
        expect(await nm.getClientNode('c1')).toBeNull();
    });

    test('returns null when redis.get throws', async () => {
        const redis = { ...makeRedis(), get: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) };
        const { nm } = makeManager({ redis });
        expect(await nm.getClientNode('c1')).toBeNull();
    });
});

// ─── getConnectionCount ───────────────────────────────────────────────────────

describe('NodeManager — getConnectionCount', () => {
    test('returns 0 when redis is null', async () => {
        const { nm } = makeManager({ redis: null });
        expect(await nm.getConnectionCount()).toBe(0);
    });

    test('returns sCard result when redis is available', async () => {
        const redis = { ...makeRedis(), sCard: jest.fn().mockResolvedValue(7) };
        const { nm } = makeManager({ redis });
        expect(await nm.getConnectionCount()).toBe(7);
    });

    test('returns 0 when redis.sCard throws', async () => {
        const redis = { ...makeRedis(), sCard: jest.fn().mockRejectedValue(new Error('timeout')) };
        const { nm } = makeManager({ redis });
        expect(await nm.getConnectionCount()).toBe(0);
    });
});

// ─── getClusterInfo — null-redis path ─────────────────────────────────────────

describe('NodeManager — getClusterInfo (null redis)', () => {
    test('returns single-node stub with totalNodes=1 and connectionCount=0', async () => {
        const { nm } = makeManager({ redis: null });
        const info = await nm.getClusterInfo();
        expect(info.totalNodes).toBe(1);
        expect(info.totalConnections).toBe(0);
        expect(info.nodes).toHaveLength(1);
        expect(info.nodes[0].connectionCount).toBe(0);
    });

    test('stub node contains nodeId field from this node', async () => {
        const { nm } = makeManager({ redis: null });
        const info = await nm.getClusterInfo();
        expect(info.nodes[0].nodeId).toBe(nm.nodeId);
    });
});
