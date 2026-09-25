// test/core/message-router-is-client-live.test.js
//
// `isClientLive` is a THREE-state probe, and the third state is the one that
// matters: null means "not local — could be a peer node", and CallService
// only drops a recipient on an explicit `false`.
//
// The bug this pins: the single-node shortcut read NodeManager's cluster
// health snapshot, which is seeded `{gossipPeers: 0, redisPeers: 0}` at
// construction and only filled in after attachClusterManager() and the first
// `_refreshClusterHealthSnapshot()`. Reading that seed as "I am alone"
// declared every peer-node client DEAD, so on a real two-node cluster the
// call invite was dropped before it was ever sent — the caller saw no error
// and the callee never rang.

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../../src/core/message-router');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(1);
    return ee;
}

/**
 * @param health  null                  → never measured (the bootstrap seed)
 *                {gossipPeers, redisPeers} → measured, with those counts
 */
function makeRouter(health) {
    const nodeManager = {
        nodeId: 'node-under-test',
        channelToClients: new Map(),
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn(() => new Set()),
        getNodesForChannel: jest.fn().mockResolvedValue([]),
        getClientNode: jest.fn().mockResolvedValue(null),
        removeClientFromAllChannels: jest.fn(),
        // The seed NodeManager's constructor installs, either way.
        _clusterHealthSnapshot: {
            status: 'healthy',
            gossipPeers: health?.gossipPeers ?? 0,
            redisPeers: health?.redisPeers ?? 0,
            redisReachable: false,
        },
        _clusterHealthLastRefreshAt: health ? Date.now() : 0,
        _liveHeartbeatPeers: health && 'heartbeatPeers' in health ? health.heartbeatPeers : (health ? 0 : null),
        _lastRemoteNodeAliveAt: health?.remoteAliveAt ?? 0,
    };
    return new MessageRouter(nodeManager, makeRedis(), makeRedis(), new NoopLogger());
}

describe('MessageRouter.isClientLive', () => {
    // The regression. A two-node cluster whose health sweep has not run yet
    // is NOT a single-node cluster, and the difference is a call that rings.
    it('says "cannot tell" for an unknown client when peers were never measured', () => {
        expect(makeRouter(null).isClientLive('client-on-another-node')).toBeNull();
    });

    it('says "cannot tell" for an unknown client when peers are known to exist', () => {
        expect(makeRouter({ gossipPeers: 1 }).isClientLive('peer-client')).toBeNull();
        expect(makeRouter({ redisPeers: 3 }).isClientLive('peer-client')).toBeNull();
    });

    // The behaviour the shortcut exists for: a registration outliving the
    // process that made it, on a node that really is alone.
    it('calls an unknown client dead when a MEASURED count says we are alone', () => {
        expect(makeRouter({ gossipPeers: 0, redisPeers: 0 }).isClientLive('restart-ghost')).toBe(false);
    });

    // Live 2026-09-25 on Tilt with 2 gateway replicas: no POD_IP → no peer
    // register and no gossip → both counts measured 0 → every cross-replica
    // invite dropped. The heartbeat set still sees the other replica.
    it('trusts the heartbeat peer count when gossip and the peer register see nobody', () => {
        expect(makeRouter({ gossipPeers: 0, redisPeers: 0, heartbeatPeers: 1 }).isClientLive('peer-client')).toBeNull();
    });

    // Right after a scale-up the old pod's tick still says 0, but the lookup
    // that found the new pod's client just saw that pod's heartbeat.
    it('trusts a peer seen alive by a lookup since the last tick', () => {
        expect(makeRouter({ gossipPeers: 0, redisPeers: 0, heartbeatPeers: 0, remoteAliveAt: Date.now() - 1000 }).isClientLive('new-pod-client')).toBeNull();
        expect(makeRouter({ gossipPeers: 0, redisPeers: 0, heartbeatPeers: 0, remoteAliveAt: Date.now() - 120_000 }).isClientLive('old-ghost')).toBe(false);
    });

    it('says "cannot tell" until the heartbeat tick has counted', () => {
        expect(makeRouter({ gossipPeers: 0, redisPeers: 0, heartbeatPeers: null }).isClientLive('peer-client')).toBeNull();
    });

    it('reports a local socket by its readyState, regardless of the cluster', () => {
        for (const health of [null, { gossipPeers: 0, redisPeers: 0 }, { gossipPeers: 2 }]) {
            const router = makeRouter(health);
            router.localClients.set('open-one', { ws: { readyState: 1 }, readyState: 1 });
            router.localClients.set('closing-one', { ws: { readyState: 2 }, readyState: 2 });
            expect(router.isClientLive('open-one')).toBe(true);
            expect(router.isClientLive('closing-one')).toBe(false);
        }
    });
});
