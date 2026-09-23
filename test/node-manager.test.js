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

// ─── registerNode ─────────────────────────────────────────────────────────────

describe('NodeManager — registerNode', () => {
    test('returns false and warns when redis is null', async () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const nm = new NodeManager(null, logger);
        const result = await nm.registerNode();
        expect(result).toBe(false);
        expect(logger.warn).toHaveBeenCalled();
    });

    test('returns true and registers via sAdd + hSet + updateHeartbeat when redis available', async () => {
        const redis = makeRedis();
        redis.set = jest.fn().mockResolvedValue('OK');
        redis.hSet = jest.fn().mockResolvedValue(1);
        redis.expire = jest.fn().mockResolvedValue(1);
        redis.sCard = jest.fn().mockResolvedValue(0);
        const nm = new NodeManager(redis, new NoopLogger());
        // Stub startHeartbeat so no actual interval leaks into the test.
        nm.startHeartbeat = jest.fn();

        const result = await nm.registerNode();

        expect(result).toBe(true);
        expect(redis.sAdd).toHaveBeenCalled();
        expect(redis.hSet).toHaveBeenCalled();
    });

    test('returns false and logs error when redis throws', async () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const redis = makeRedis();
        redis.sAdd = jest.fn().mockRejectedValue(new Error('connection lost'));
        const nm = new NodeManager(redis, logger);
        nm.startHeartbeat = jest.fn();

        const result = await nm.registerNode();

        expect(result).toBe(false);
        expect(logger.error).toHaveBeenCalled();
    });
});

// ─── updateHeartbeat ──────────────────────────────────────────────────────────

describe('NodeManager — updateHeartbeat', () => {
    test('is a no-op when redis is null', async () => {
        const { nm } = makeManager({ redis: null });
        await expect(nm.updateHeartbeat()).resolves.not.toThrow();
    });

    test('calls hSet and expire when redis is available', async () => {
        const redis = makeRedis();
        redis.hSet = jest.fn().mockResolvedValue(1);
        redis.expire = jest.fn().mockResolvedValue(1);
        redis.sCard = jest.fn().mockResolvedValue(2);
        const nm = new NodeManager(redis, new NoopLogger());

        await nm.updateHeartbeat();

        expect(redis.hSet).toHaveBeenCalled();
        expect(redis.expire).toHaveBeenCalled();
    });
});

// ─── _updateClusterMemberGauge ────────────────────────────────────────────────

describe('NodeManager — _updateClusterMemberGauge', () => {
    test('calls sMembers and does not throw when redis is available', async () => {
        const redis = makeRedis();
        redis.sMembers = jest.fn().mockResolvedValue(['n1', 'n2']);
        const nm = new NodeManager(redis, new NoopLogger());

        await expect(nm._updateClusterMemberGauge()).resolves.not.toThrow();
        expect(redis.sMembers).toHaveBeenCalled();
    });

    test('does not throw when redis is null', async () => {
        const { nm } = makeManager({ redis: null });
        await expect(nm._updateClusterMemberGauge()).resolves.not.toThrow();
    });

    test('swallows redis errors silently', async () => {
        const redis = makeRedis();
        redis.sMembers = jest.fn().mockRejectedValue(new Error('timeout'));
        const nm = new NodeManager(redis, new NoopLogger());
        await expect(nm._updateClusterMemberGauge()).resolves.not.toThrow();
    });
});

// ─── registerClient ───────────────────────────────────────────────────────────

describe('NodeManager — registerClient', () => {
    test('is a no-op when redis is null', async () => {
        const { nm } = makeManager({ redis: null });
        await expect(nm.registerClient('c1')).resolves.not.toThrow();
    });

    test('calls set + sAdd (no hSet) when no metadata', async () => {
        const redis = makeRedis();
        redis.set = jest.fn().mockResolvedValue('OK');
        redis.hSet = jest.fn().mockResolvedValue(1);
        const nm = new NodeManager(redis, new NoopLogger());

        await nm.registerClient('c1');

        expect(redis.set).toHaveBeenCalledWith(expect.any(String), nm.nodeId);
        expect(redis.sAdd).toHaveBeenCalled();
        expect(redis.hSet).not.toHaveBeenCalled();
    });

    test('calls set + sAdd + hSet when metadata is provided', async () => {
        const redis = makeRedis();
        redis.set = jest.fn().mockResolvedValue('OK');
        redis.hSet = jest.fn().mockResolvedValue(1);
        const nm = new NodeManager(redis, new NoopLogger());

        await nm.registerClient('c1', { userId: 'u-1', role: 'admin' });

        expect(redis.hSet).toHaveBeenCalled();
    });

    test('logs error but does not throw when redis throws', async () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const redis = makeRedis();
        redis.set = jest.fn().mockRejectedValue(new Error('boom'));
        const nm = new NodeManager(redis, logger);

        await expect(nm.registerClient('c1')).resolves.not.toThrow();
        expect(logger.error).toHaveBeenCalled();
    });
});

// ─── unregisterClient ─────────────────────────────────────────────────────────

describe('NodeManager — unregisterClient', () => {
    test('is a no-op when redis is null', async () => {
        const { nm } = makeManager({ redis: null });
        await expect(nm.unregisterClient('c1')).resolves.not.toThrow();
    });

    test('calls del + sRem + del when redis is available', async () => {
        const redis = makeRedis();
        redis.del = jest.fn().mockResolvedValue(1);
        redis.sRem = jest.fn().mockResolvedValue(1);
        const nm = new NodeManager(redis, new NoopLogger());

        await nm.unregisterClient('c1');

        expect(redis.del).toHaveBeenCalledTimes(2);
        expect(redis.sRem).toHaveBeenCalled();
    });

    test('logs error but does not throw when redis throws', async () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const redis = makeRedis();
        redis.del = jest.fn().mockRejectedValue(new Error('gone'));
        const nm = new NodeManager(redis, logger);

        await expect(nm.unregisterClient('c1')).resolves.not.toThrow();
        expect(logger.error).toHaveBeenCalled();
    });
});

// ─── cross-node userId index ──────────────────────────────────────────────────

describe('NodeManager — addUserClient / removeUserClient / getClientsForUsers', () => {
    test('addUserClient writes hSet(userClients(userId), clientId, nodeId)', async () => {
        const redis = makeRedis();
        redis.hSet = jest.fn().mockResolvedValue(1);
        const nm = new NodeManager(redis, new NoopLogger());

        await nm.addUserClient('u1', 'c1');

        expect(redis.hSet).toHaveBeenCalledWith(
            `websocket:user:u1:clients`,
            'c1',
            nm.nodeId,
        );
    });

    test('addUserClient is a no-op when redis is null', async () => {
        const { nm } = makeManager({ redis: null });
        await expect(nm.addUserClient('u1', 'c1')).resolves.not.toThrow();
    });

    test('addUserClient is a no-op on empty userId or clientId', async () => {
        const redis = makeRedis();
        redis.hSet = jest.fn();
        const nm = new NodeManager(redis, new NoopLogger());
        await nm.addUserClient('', 'c1');
        await nm.addUserClient('u1', '');
        expect(redis.hSet).not.toHaveBeenCalled();
    });

    test('addUserClient swallows redis errors', async () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const redis = makeRedis();
        redis.hSet = jest.fn().mockRejectedValue(new Error('boom'));
        const nm = new NodeManager(redis, logger);
        await expect(nm.addUserClient('u1', 'c1')).resolves.not.toThrow();
        expect(logger.error).toHaveBeenCalled();
    });

    test('removeUserClient calls hDel(userClients(userId), clientId)', async () => {
        const redis = makeRedis();
        redis.hDel = jest.fn().mockResolvedValue(1);
        const nm = new NodeManager(redis, new NoopLogger());

        await nm.removeUserClient('u1', 'c1');

        expect(redis.hDel).toHaveBeenCalledWith(`websocket:user:u1:clients`, 'c1');
    });

    test('removeUserClient is a no-op when redis is null', async () => {
        const { nm } = makeManager({ redis: null });
        await expect(nm.removeUserClient('u1', 'c1')).resolves.not.toThrow();
    });

    test('removeUserClient swallows redis errors', async () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const redis = makeRedis();
        redis.hDel = jest.fn().mockRejectedValue(new Error('gone'));
        const nm = new NodeManager(redis, logger);
        await expect(nm.removeUserClient('u1', 'c1')).resolves.not.toThrow();
        expect(logger.error).toHaveBeenCalled();
    });

    test('getClientsForUsers returns [] when redis is null', async () => {
        const { nm } = makeManager({ redis: null });
        await expect(nm.getClientsForUsers(['u1'])).resolves.toEqual([]);
    });

    test('getClientsForUsers returns [] on empty input', async () => {
        const { nm } = makeManager();
        await expect(nm.getClientsForUsers([])).resolves.toEqual([]);
    });

    test('getClientsForUsers flattens hGetAll output across multiple userIds', async () => {
        const redis = makeRedis();
        redis.hGetAll = jest.fn().mockImplementation((key) => {
            if (key === 'websocket:user:u1:clients') {
                return Promise.resolve({ 'c1': 'node-A', 'c2': 'node-B' });
            }
            if (key === 'websocket:user:u2:clients') {
                return Promise.resolve({ 'c3': 'node-A' });
            }
            return Promise.resolve({});
        });
        const nm = new NodeManager(redis, new NoopLogger());

        const out = await nm.getClientsForUsers(['u1', 'u2']);
        const sorted = [...out].sort((a, b) => a.clientId.localeCompare(b.clientId));
        expect(sorted).toEqual([
            { userId: 'u1', clientId: 'c1', nodeId: 'node-A' },
            { userId: 'u1', clientId: 'c2', nodeId: 'node-B' },
            { userId: 'u2', clientId: 'c3', nodeId: 'node-A' },
        ]);
    });

    test('getClientsForUsers continues past a userId whose hGetAll throws', async () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const redis = makeRedis();
        redis.hGetAll = jest.fn().mockImplementation((key) => {
            if (key === 'websocket:user:u-bad:clients') return Promise.reject(new Error('redis down'));
            return Promise.resolve({ 'c1': 'node-A' });
        });
        const nm = new NodeManager(redis, logger);

        const out = await nm.getClientsForUsers(['u-bad', 'u-ok']);
        expect(out).toEqual([{ userId: 'u-ok', clientId: 'c1', nodeId: 'node-A' }]);
        expect(logger.error).toHaveBeenCalled();
    });
});

// ─── shutdown ─────────────────────────────────────────────────────────────────

describe('NodeManager — shutdown', () => {
    function makeFullRedis() {
        const r = {
            sMembers: jest.fn().mockResolvedValue([]),
            sRem: jest.fn().mockResolvedValue(1),
            del: jest.fn().mockResolvedValue(1),
            set: jest.fn().mockResolvedValue('OK'),
            hSet: jest.fn().mockResolvedValue(1),
            expire: jest.fn().mockResolvedValue(1),
            sAdd: jest.fn().mockResolvedValue(1),
            sCard: jest.fn().mockResolvedValue(0),
            multi: jest.fn().mockReturnValue({ sRem: jest.fn().mockReturnThis(), exec: jest.fn().mockResolvedValue([]) }),
        };
        return r;
    }

    test('clears heartbeat sweep and sets it to null', async () => {
        const redis = makeFullRedis();
        const nm = new NodeManager(redis, new NoopLogger());
        nm.startHeartbeat();

        await nm.shutdown();

        expect(nm.heartbeatSweep).toBeNull();
    });

    test('completes without error when redis is null', async () => {
        const { nm } = makeManager({ redis: null });
        await expect(nm.shutdown()).resolves.not.toThrow();
    });

    test('calls unregisterClient for each client in nodeClients set', async () => {
        const redis = makeFullRedis();
        redis.sMembers
            .mockResolvedValueOnce(['c1', 'c2'])  // nodeClients
            .mockResolvedValueOnce([]);             // nodeChannels
        const nm = new NodeManager(redis, new NoopLogger());
        const unregSpy = jest.spyOn(nm, 'unregisterClient').mockResolvedValue(undefined);

        await nm.shutdown();

        expect(unregSpy).toHaveBeenCalledWith('c1');
        expect(unregSpy).toHaveBeenCalledWith('c2');
    });

    test('removes node from all channel mappings during shutdown', async () => {
        const redis = makeFullRedis();
        redis.sMembers
            .mockResolvedValueOnce([])                      // nodeClients → empty
            .mockResolvedValueOnce(['room:1', 'room:2']);   // nodeChannels
        const nm = new NodeManager(redis, new NoopLogger());
        jest.spyOn(nm, 'unregisterClient').mockResolvedValue(undefined);

        await nm.shutdown();

        expect(redis.sRem).toHaveBeenCalled();
        expect(redis.del).toHaveBeenCalled();
    });

    test('clears channelNodesCache and channelToClients on shutdown', async () => {
        const redis = makeFullRedis();
        const nm = new NodeManager(redis, new NoopLogger());
        nm.channelNodesCache.set('room:1', { nodes: [], expiry: Date.now() + 10000 });
        nm.channelToClients.set('room:1', new Set(['c1']));

        await nm.shutdown();

        expect(nm.channelNodesCache.size).toBe(0);
        expect(nm.channelToClients.size).toBe(0);
    });

    test('logs warn on ClientClosedError, does not rethrow', async () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const redis = makeFullRedis();
        const err = new Error('closed');
        err.name = 'ClientClosedError';
        redis.sMembers = jest.fn().mockRejectedValue(err);
        const nm = new NodeManager(redis, logger);

        await expect(nm.shutdown()).resolves.not.toThrow();
        expect(logger.warn).toHaveBeenCalled();
    });

    test('executes addShutdownHandler callbacks during shutdown', async () => {
        const redis = makeFullRedis();
        const nm = new NodeManager(redis, new NoopLogger());
        const handler = jest.fn().mockResolvedValue(undefined);
        nm.addShutdownHandler(handler);

        await nm.shutdown();

        expect(handler).toHaveBeenCalled();
    });

    test('continues shutdown when a handler throws', async () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const redis = makeFullRedis();
        const nm = new NodeManager(redis, logger);
        const bad  = jest.fn().mockRejectedValue(new Error('handler failed'));
        const good = jest.fn().mockResolvedValue(undefined);
        nm.addShutdownHandler(bad);
        nm.addShutdownHandler(good);

        await nm.shutdown();

        expect(good).toHaveBeenCalled();
        expect(logger.error).toHaveBeenCalled();
    });
});

// ─── getNetworkInterfaces ─────────────────────────────────────────────────────

describe('NodeManager — getNetworkInterfaces', () => {
    test('returns an array', () => {
        const { nm } = makeManager();
        const result = nm.getNetworkInterfaces();
        expect(Array.isArray(result)).toBe(true);
    });

    test('every returned entry has interface, address, and netmask fields', () => {
        const { nm } = makeManager();
        const result = nm.getNetworkInterfaces();
        for (const entry of result) {
            expect(typeof entry.interface).toBe('string');
            expect(typeof entry.address).toBe('string');
            expect(typeof entry.netmask).toBe('string');
        }
    });
});

// ─── getNodeInfo ──────────────────────────────────────────────────────────────

describe('NodeManager — getNodeInfo', () => {
    test('returns an object with nodeId, hostname, pid, startTime, version, port, networks', () => {
        const { nm } = makeManager();
        const info = nm.getNodeInfo();
        expect(info.nodeId).toBe(nm.nodeId);
        expect(typeof info.hostname).toBe('string');
        expect(typeof info.pid).toBe('number');
        expect(typeof info.startTime).toBe('string');
        expect(info.networks).toBeDefined();
    });
});

// ─── startHeartbeat ───────────────────────────────────────────────────────────

describe('NodeManager — startHeartbeat', () => {
    test('sets heartbeatSweep to a non-null value', () => {
        const { nm } = makeManager({ redis: null });
        nm.startHeartbeat();
        expect(nm.heartbeatSweep).not.toBeNull();
        void nm.heartbeatSweep.stop();
        nm.heartbeatSweep = null;
    });

    test('is idempotent — calling again replaces the old sweep', () => {
        const { nm } = makeManager({ redis: null });
        nm.startHeartbeat();
        const first = nm.heartbeatSweep;
        nm.startHeartbeat();
        const second = nm.heartbeatSweep;
        // The sweep handle has been replaced
        expect(second).not.toBe(first);
        void nm.heartbeatSweep.stop();
        nm.heartbeatSweep = null;
    });
});

// ─── getClusterInfo (Redis path) ──────────────────────────────────────────────

describe('NodeManager — getClusterInfo (Redis path)', () => {
    function makeFullRedis2(nodeIds = [], nodeInfo = {}, heartbeat = {}) {
        return {
            sAdd: jest.fn().mockResolvedValue(1),
            sRem: jest.fn().mockResolvedValue(1),
            sMembers: jest.fn().mockResolvedValue(nodeIds),
            hGetAll: jest.fn()
                .mockResolvedValueOnce(nodeInfo)   // nodeInfo call
                .mockResolvedValueOnce(heartbeat),  // heartbeat call
            del: jest.fn().mockResolvedValue(1),
            set: jest.fn().mockResolvedValue('OK'),
            hSet: jest.fn().mockResolvedValue(1),
            expire: jest.fn().mockResolvedValue(1),
            sCard: jest.fn().mockResolvedValue(0),
            multi: jest.fn().mockReturnValue({ sRem: jest.fn().mockReturnThis(), exec: jest.fn().mockResolvedValue([]) }),
        };
    }

    test('returns nodes list when Redis has cluster members', async () => {
        const redis = makeFullRedis2(
            ['node-A'],
            { nodeId: 'node-A', hostname: 'host-1', networks: '[]' },
            { connectionCount: '5', timestamp: '2026-01-01T00:00:00Z', uptime: '100', memoryUsage: '{}' },
        );
        const nm = new NodeManager(redis, new NoopLogger());

        const info = await nm.getClusterInfo();

        expect(info.totalNodes).toBe(1);
        expect(info.totalConnections).toBe(5);
        expect(info.nodes[0].connectionCount).toBe(5);
    });

    test('returns empty result and logs error when Redis throws', async () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const redis = makeFullRedis2();
        redis.sMembers = jest.fn().mockRejectedValue(new Error('redis down'));
        const nm = new NodeManager(redis, logger);

        const info = await nm.getClusterInfo();

        expect(info.nodes).toEqual([]);
        expect(info.totalNodes).toBe(0);
        expect(logger.error).toHaveBeenCalled();
    });

    test('handles malformed networks JSON gracefully', async () => {
        const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const redis = makeFullRedis2(
            ['node-B'],
            { nodeId: 'node-B', networks: '{{{invalid}}}' },
            { connectionCount: '0', uptime: '0' },
        );
        const nm = new NodeManager(redis, logger);

        const info = await nm.getClusterInfo();

        expect(info.nodes[0].networks).toEqual([]);
        expect(logger.warn).toHaveBeenCalled();
    });
});

// ─── NFR #96 (loop 17): a reaped ghost node takes its clients' keys with it ──

describe('NodeManager — ghost reap removes the dead node\'s per-client keys (NFR #96)', () => {
    test('client node map, metadata, channel set and user index go with the node', async () => {
        const { nm, redis } = makeManager();
        redis.del = jest.fn().mockResolvedValue(1);
        redis.hGetAll = jest.fn(async (key) => (key === 'websocket:client:c1:metadata' ? { userId: 'u1' } : {}));
        redis.sMembers = jest.fn(async (key) => (key === 'websocket:node:dead:clients' ? ['c1', 'c2'] : []));
        await nm._reapDeadNode('dead');
        const dels = redis.del.mock.calls.map((c) => c[0]);
        expect(dels).toEqual(expect.arrayContaining([
            'websocket:client:c1:node', 'websocket:client:c1:metadata', 'websocket:client:c1:channels',
            'websocket:client:c2:node', 'websocket:client:c2:metadata', 'websocket:client:c2:channels',
            'websocket:node:dead:clients',
        ]));
        expect(redis.sRem).toHaveBeenCalledWith('websocket:user:u1:clients', 'c1');
        expect(redis.sRem).toHaveBeenCalledWith('websocket:nodes', 'dead');
        expect(redis.sRem.mock.calls.filter((c) => c[0].startsWith('websocket:user:'))).toHaveLength(1);
    });
    test('a failing client scan still reaps the node itself', async () => {
        const { nm, redis } = makeManager();
        redis.del = jest.fn().mockResolvedValue(1);
        redis.sMembers = jest.fn().mockRejectedValue(new Error('redis blip'));
        await nm._reapDeadNode('dead');
        expect(redis.sRem).toHaveBeenCalledWith('websocket:nodes', 'dead');
        expect(redis.del).toHaveBeenCalledWith('websocket:node:dead:clients');
    });
});
