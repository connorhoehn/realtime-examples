// test/core/message-router-fanout-delivery-latency.test.js
//
// Observability gap (SLO2) — sender-stamp→local-send delivery latency.
//
// The swarm embeds metadata.t (send timestamp, ms epoch) in presence/cursor
// frames. The egress funnel MessageRouter.sendToLocalClient observes
// (now - t)/1000 into the wsg_fanout_delivery_latency_seconds histogram when —
// and only when — a frame carries that timestamp at the documented shape:
//   presence:  message.presence.metadata.t
//   cursor:    message.cursor.metadata.t
//
// This is the in-Prometheus version of the p95 the external swarm measures,
// which previously could not be measured server-side. This suite pins:
//   - observes (histogram count ticks) when a presence/cursor frame carries t
//   - does NOT observe for lossless frame types (chat/crdt/etc.) or for
//     presence/cursor frames lacking metadata.t (hot path untouched)
//   - the observe never breaks delivery (frame still sent on the OPEN socket)

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../../src/core/message-router');
const metrics = require('../../src/observability/metrics');

class NoopLogger {
    debug() {}
    info() {}
    warn() {}
    error() {}
}

function makeNodeManager() {
    const channelToClients = new Map();
    return {
        nodeId: 'node-test-latency',
        channelToClients,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn((ch) => new Set(channelToClients.get(ch) || [])),
        getNodesForChannel: jest.fn().mockResolvedValue([]),
        getClientNode: jest.fn().mockResolvedValue(null),
        removeClientFromAllChannels: jest.fn(),
    };
}

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(1);
    return ee;
}

function makeRouterWithOpenClient(clientId) {
    const nodeManager = makeNodeManager();
    const router = new MessageRouter(nodeManager, makeRedis(), makeRedis(), new NoopLogger());
    const sent = [];
    const ws = { readyState: 1, send: (data) => sent.push(data) };
    router.localClients.set(clientId, {
        ws, metadata: {}, channels: new Set(), joinedAt: new Date(),
    });
    return { router, sent };
}

function latencyCount() {
    const snap = metrics.getRegistry().getSnapshot();
    const h = snap.metrics.find((m) => m.name === 'wsg_fanout_delivery_latency_seconds');
    return h && h.value && typeof h.value.count === 'number' ? h.value.count : 0;
}

afterEach(() => jest.restoreAllMocks());

describe('MessageRouter.sendToLocalClient — fanout delivery latency (SLO2)', () => {
    test('presence frame with metadata.t → histogram observes + frame still delivered', () => {
        const { router, sent } = makeRouterWithOpenClient('c-presence');
        const before = latencyCount();
        const frame = {
            type: 'presence',
            action: 'update',
            presence: { metadata: { t: Date.now() - 30 } },
        };
        const ok = router.sendToLocalClient('c-presence', frame);
        expect(ok).toBe(true);
        expect(sent).toHaveLength(1);
        expect(latencyCount()).toBe(before + 1);
    });

    test('cursor frame with metadata.t → histogram observes', () => {
        const { router } = makeRouterWithOpenClient('c-cursor');
        const before = latencyCount();
        const frame = {
            type: 'cursor',
            action: 'update',
            cursor: { metadata: { t: Date.now() - 5 } },
        };
        router.sendToLocalClient('c-cursor', frame);
        expect(latencyCount()).toBe(before + 1);
    });

    test('lossless frame type (chat) → never observes (hot path untouched)', () => {
        const { router } = makeRouterWithOpenClient('c-chat');
        const before = latencyCount();
        router.sendToLocalClient('c-chat', { type: 'chat', metadata: { t: Date.now() } });
        expect(latencyCount()).toBe(before);
    });

    test('presence frame WITHOUT metadata.t → skipped (no observation)', () => {
        const { router } = makeRouterWithOpenClient('c-no-ts');
        const before = latencyCount();
        router.sendToLocalClient('c-no-ts', {
            type: 'presence', action: 'update', presence: { metadata: {} },
        });
        router.sendToLocalClient('c-no-ts', {
            type: 'presence', action: 'update', presence: {},
        });
        router.sendToLocalClient('c-no-ts', { type: 'presence', action: 'update' });
        expect(latencyCount()).toBe(before);
    });

    test('non-numeric metadata.t → skipped', () => {
        const { router } = makeRouterWithOpenClient('c-bad-ts');
        const before = latencyCount();
        router.sendToLocalClient('c-bad-ts', {
            type: 'presence', action: 'update', presence: { metadata: { t: 'soon' } },
        });
        expect(latencyCount()).toBe(before);
    });

    test('string message body → never observes (no structured frame)', () => {
        const { router } = makeRouterWithOpenClient('c-str');
        const before = latencyCount();
        router.sendToLocalClient('c-str', JSON.stringify({ type: 'presence' }));
        expect(latencyCount()).toBe(before);
    });
});
