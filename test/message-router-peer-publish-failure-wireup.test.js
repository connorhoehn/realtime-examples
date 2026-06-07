// test/message-router-peer-publish-failure-wireup.test.js
//
// Wire-up regression test for the four `recordPeerPublishFailure(topic, reason)`
// call sites in src/core/message-router.ts (PR-W2.7):
//
//   1145  recordPeerPublishFailure('wsg_channel',   reason)  — peer-route fallback
//   1252  recordPeerPublishFailure('wsg_channel',   reason)  — channel Redis publish err
//   1322  recordPeerPublishFailure('wsg_direct',    reason)  — direct-message Redis publish err
//   1371  recordPeerPublishFailure('wsg_broadcast', reason)  — broadcast Redis publish err
//
// Pre-existing coverage gap:
//   - test/metrics.test.js exercises recordPeerPublishFailure directly
//     (registry-side correctness).
//   - test/message-router-redis-handlers.test.js constructs MessageRouter
//     against the real metrics module but only covers receive-side handlers,
//     not these four publish-side catch blocks.
//   Neither covers the lambda binding between the two halves. A refactor
//   that drops one of the four call sites or rebinds it to the wrong topic
//   literal would silently stop that {topic, reason} time-series from
//   incrementing, and on-call would conclude "no peer fan-out failures"
//   when in fact "the counter is broken."
//
// This file forces each of the four failure paths and asserts the
// `peer_publish_failures_total{topic, reason}` time-series ticked by 1.

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');
const metrics = require('../src/observability/metrics');

const THIS_NODE = 'node-local';
const REMOTE_NODE = 'node-remote';

class SilentLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeNodeManager(overrides = {}) {
    return Object.assign({
        nodeId: THIS_NODE,
        getNodesForChannel: jest.fn().mockResolvedValue([]),
        getClientNode: jest.fn().mockResolvedValue(null),
        // Called by broadcastToLocalChannel which the channel-publish catch
        // falls through to after recording the failure.
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
    }, overrides);
}

function makeRedis(overrides = {}) {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(0);
    return Object.assign(ee, overrides);
}

function peerPublishFailureCount(topic, reason) {
    const snapshot = metrics.getRegistry().getSnapshot();
    const sample = snapshot.metrics.find((m) => {
        if (m.name !== 'peer_publish_failures_total' || m.type !== 'counter') return false;
        const labels = m.labels || {};
        return labels.topic === topic && labels.reason === reason;
    });
    return sample ? sample.value : 0;
}

// Ensure ownership routing is in its documented default-ON state for the
// tests that exercise the chat: peer-route path.
const _origOwnershipEnv = process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
beforeAll(() => { delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING; });
afterAll(() => {
    if (_origOwnershipEnv == null) delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
    else process.env.WSG_ENABLE_OWNERSHIP_ROUTING = _origOwnershipEnv;
});

afterEach(() => jest.clearAllMocks());

// ────────────────────────────────────────────────────────────────────────────
// 1) wsg_channel — peer-route fallback (message-router.ts:1145)
// ────────────────────────────────────────────────────────────────────────────

describe('wire-up: MessageRouter peer-route fallback → recordPeerPublishFailure(wsg_channel)', () => {
    test('ECONNRESET from peerMessaging.sendToPeer ticks peer_publish_failures_total{topic=wsg_channel, reason=redis_error}', async () => {
        const nodeManager = makeNodeManager({
            // Short-circuit the Redis fan-out fallthrough so we don't get a
            // second tick from the channel Redis-publish catch at L1252.
            getNodesForChannel: jest.fn().mockResolvedValue([]),
        });
        const pub = makeRedis();
        const sub = makeRedis();
        const router = new MessageRouter(nodeManager, pub, sub, new SilentLogger());

        const econn = Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' });
        const ownershipSvc = {
            isEnabled: () => true,
            getOwner: () => ({ ownerId: REMOTE_NODE, isLocal: false }),
            getPeerMessaging: () => ({
                sendToPeer: jest.fn().mockRejectedValue(econn),
            }),
        };
        router.attachRoomOwnership(ownershipSvc);

        const before = peerPublishFailureCount('wsg_channel', 'redis_error');
        await router.sendToChannel('chat:room-w27', { type: 'test_msg' });
        const after = peerPublishFailureCount('wsg_channel', 'redis_error');

        expect(after).toBe(before + 1);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// 2) wsg_channel — channel Redis publish err (message-router.ts:1252)
// ────────────────────────────────────────────────────────────────────────────

describe('wire-up: MessageRouter channel Redis publish err → recordPeerPublishFailure(wsg_channel)', () => {
    test('redisPublisher.publish reject ticks peer_publish_failures_total{topic=wsg_channel, reason=redis_error}', async () => {
        const nodeManager = makeNodeManager({
            getNodesForChannel: jest.fn().mockResolvedValue([REMOTE_NODE]),
        });
        const pubErr = Object.assign(new Error('redis publish failed'), { code: 'ECONNREFUSED' });
        const pub = makeRedis({ publish: jest.fn().mockRejectedValue(pubErr) });
        const sub = makeRedis();
        const router = new MessageRouter(nodeManager, pub, sub, new SilentLogger());

        // `feed:` is NOT in OWNER_ROUTED_PREFIXES — skips the peer-route
        // branch and goes straight to the channel Redis publish block.
        const before = peerPublishFailureCount('wsg_channel', 'redis_error');
        await router.sendToChannel('feed:room-w27', { type: 'test_msg' });
        const after = peerPublishFailureCount('wsg_channel', 'redis_error');

        expect(after).toBe(before + 1);
        expect(pub.publish).toHaveBeenCalled();
    });
});

// ────────────────────────────────────────────────────────────────────────────
// 3) wsg_direct — direct-message Redis publish err (message-router.ts:1322)
// ────────────────────────────────────────────────────────────────────────────

describe('wire-up: MessageRouter direct Redis publish err → recordPeerPublishFailure(wsg_direct)', () => {
    test('timeout from redisPublisher.publish ticks peer_publish_failures_total{topic=wsg_direct, reason=timeout}', async () => {
        const nodeManager = makeNodeManager({
            getClientNode: jest.fn().mockResolvedValue(REMOTE_NODE),
        });
        const timeoutErr = Object.assign(new Error('operation timed out'), {
            name: 'OperationTimeoutError',
        });
        const pub = makeRedis({ publish: jest.fn().mockRejectedValue(timeoutErr) });
        const sub = makeRedis();
        const router = new MessageRouter(nodeManager, pub, sub, new SilentLogger());

        const before = peerPublishFailureCount('wsg_direct', 'timeout');
        const ok = await router.sendToClient('client-elsewhere', { type: 'pm' });
        const after = peerPublishFailureCount('wsg_direct', 'timeout');

        expect(after).toBe(before + 1);
        expect(ok).toBe(false);
        expect(pub.publish).toHaveBeenCalled();
    });
});

// ────────────────────────────────────────────────────────────────────────────
// 4) wsg_broadcast — broadcast Redis publish err (message-router.ts:1371)
// ────────────────────────────────────────────────────────────────────────────

describe('wire-up: MessageRouter broadcast Redis publish err → recordPeerPublishFailure(wsg_broadcast)', () => {
    test('generic Error from redisPublisher.publish ticks peer_publish_failures_total{topic=wsg_broadcast, reason=unknown}', async () => {
        const nodeManager = makeNodeManager();
        const genericErr = new Error('broadcast failed');
        const pub = makeRedis({ publish: jest.fn().mockRejectedValue(genericErr) });
        const sub = makeRedis();
        const router = new MessageRouter(nodeManager, pub, sub, new SilentLogger());

        const before = peerPublishFailureCount('wsg_broadcast', 'unknown');
        await router.broadcastToAll({ type: 'hello' });
        const after = peerPublishFailureCount('wsg_broadcast', 'unknown');

        expect(after).toBe(before + 1);
        expect(pub.publish).toHaveBeenCalled();
    });
});
