// test/core/message-router-delivery-confirm.test.js
//
// audit #14 (sev-4): MessageRouter.sendToLocalClient previously had no
// telemetry when it silently dropped a frame. The three drop paths are:
//
//   - client_gone     : no entry in localClients for this clientId
//                       (most often: cross-node peer-fanout that lost the
//                       race against the client's local unregister).
//   - socket_state    : entry exists, but ws.readyState is not OPEN
//                       (CONNECTING/CLOSING/CLOSED). The frame would be
//                       silently swallowed by the wsSend helper; we now
//                       count the drop before that happens.
//   - serialize_error : JSON.stringify threw, OR ws.send threw (typically
//                       EPIPE on a socket that died between the readyState
//                       check and the send call).
//
// This suite covers the three reason buckets + the OPEN happy path (no
// counter ticked, frame queued onto the socket). Bounded cardinality of
// the `reason` label is enforced by the metrics module itself; we assert
// the round-trip from sendToLocalClient → recordMessageDrop → registry.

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
        nodeId: 'node-test-delivery',
        channelToClients,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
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

function makeRouter() {
    const nodeManager = makeNodeManager();
    const router = new MessageRouter(nodeManager, makeRedis(), makeRedis(), new NoopLogger());
    return { router, nodeManager };
}

/**
 * Read the current numeric value of `messages_dropped_total{reason=...}`
 * from the metrics registry snapshot. Returns 0 when the time-series isn't
 * present (which should never happen because metrics.ts pre-registers all
 * three buckets at module load).
 */
function dropCount(reason) {
    const snapshot = metrics.getRegistry().getSnapshot();
    const sample = snapshot.metrics.find((m) => {
        if (m.name !== 'messages_dropped_total' || m.type !== 'counter') return false;
        const labels = m.labels || {};
        return labels.reason === reason;
    });
    return sample ? sample.value : 0;
}

afterEach(() => jest.restoreAllMocks());

describe('MessageRouter.sendToLocalClient — delivery confirm semantics (audit #14)', () => {
    test('OPEN socket: frame queued, no drop counter ticked', () => {
        const { router } = makeRouter();
        const sent = [];
        const ws = { readyState: 1, send: (data) => sent.push(data) };
        router.localClients.set('c-open', {
            ws, metadata: {}, channels: new Set(), joinedAt: new Date(),
        });

        const before = {
            client_gone: dropCount('client_gone'),
            socket_state: dropCount('socket_state'),
            serialize_error: dropCount('serialize_error'),
        };

        const ok = router.sendToLocalClient('c-open', { type: 'hello' });

        expect(ok).toBe(true);
        expect(sent).toHaveLength(1);
        expect(JSON.parse(sent[0])).toEqual({ type: 'hello' });
        // No drop counters changed.
        expect(dropCount('client_gone')).toBe(before.client_gone);
        expect(dropCount('socket_state')).toBe(before.socket_state);
        expect(dropCount('serialize_error')).toBe(before.serialize_error);
    });

    test('CLOSING socket: frame dropped + messages_dropped_total{reason=socket_state} increments', () => {
        const { router } = makeRouter();
        // readyState 2 = CLOSING. wsSend would silently no-op; we count
        // the drop ourselves before reaching that helper.
        const ws = {
            readyState: 2,
            send: jest.fn(() => { throw new Error('should not be reached'); }),
        };
        router.localClients.set('c-closing', {
            ws, metadata: {}, channels: new Set(), joinedAt: new Date(),
        });

        const before = dropCount('socket_state');

        const ok = router.sendToLocalClient('c-closing', { type: 'late' });

        expect(ok).toBe(false);
        expect(ws.send).not.toHaveBeenCalled();
        expect(dropCount('socket_state')).toBe(before + 1);
    });

    test('CLOSED socket (readyState 3): same socket_state bucket', () => {
        const { router } = makeRouter();
        const ws = { readyState: 3, send: jest.fn() };
        router.localClients.set('c-closed', {
            ws, metadata: {}, channels: new Set(), joinedAt: new Date(),
        });
        const before = dropCount('socket_state');

        const ok = router.sendToLocalClient('c-closed', { type: 'late' });

        expect(ok).toBe(false);
        expect(ws.send).not.toHaveBeenCalled();
        expect(dropCount('socket_state')).toBe(before + 1);
    });

    test('unknown clientId: messages_dropped_total{reason=client_gone} increments', () => {
        const { router } = makeRouter();
        const before = dropCount('client_gone');

        const ok = router.sendToLocalClient('ghost-client', { type: 'x' });

        expect(ok).toBe(false);
        expect(dropCount('client_gone')).toBe(before + 1);
    });

    test('ws.send throws: messages_dropped_total{reason=serialize_error} increments + deferred unregister scheduled', () => {
        const { router } = makeRouter();
        const ws = {
            readyState: 1,
            send: jest.fn(() => { throw new Error('EPIPE: dead socket'); }),
        };
        router.localClients.set('c-epipe', {
            ws, metadata: {}, channels: new Set(), joinedAt: new Date(),
        });
        const scheduleSpy = jest.spyOn(router, '_scheduleDeferredUnregister')
            .mockImplementation(() => Promise.resolve());

        const before = dropCount('serialize_error');

        const ok = router.sendToLocalClient('c-epipe', { type: 'x' });

        expect(ok).toBe(false);
        expect(ws.send).toHaveBeenCalledTimes(1);
        expect(dropCount('serialize_error')).toBe(before + 1);
        expect(scheduleSpy).toHaveBeenCalledWith('c-epipe');
    });

    test('JSON.stringify throws (circular ref): messages_dropped_total{reason=serialize_error} increments, send not attempted', () => {
        const { router } = makeRouter();
        const ws = { readyState: 1, send: jest.fn() };
        router.localClients.set('c-circ', {
            ws, metadata: {}, channels: new Set(), joinedAt: new Date(),
        });

        const before = dropCount('serialize_error');

        // Build a circular reference to make JSON.stringify throw.
        const circular = { type: 'x' };
        circular.self = circular;

        const ok = router.sendToLocalClient('c-circ', circular);

        expect(ok).toBe(false);
        expect(ws.send).not.toHaveBeenCalled();
        expect(dropCount('serialize_error')).toBe(before + 1);
    });

    test('CONNECTING socket (readyState 0): also bucketed as socket_state (not OPEN)', () => {
        const { router } = makeRouter();
        const ws = { readyState: 0, send: jest.fn() };
        router.localClients.set('c-connecting', {
            ws, metadata: {}, channels: new Set(), joinedAt: new Date(),
        });
        const before = dropCount('socket_state');

        const ok = router.sendToLocalClient('c-connecting', { type: 'x' });

        expect(ok).toBe(false);
        expect(ws.send).not.toHaveBeenCalled();
        expect(dropCount('socket_state')).toBe(before + 1);
    });
});

describe('metrics — recordMessageDrop + ALLOWED_MESSAGE_DROP_REASONS contract', () => {
    test('exports recordMessageDrop + ALLOWED_MESSAGE_DROP_REASONS', () => {
        expect(typeof metrics.recordMessageDrop).toBe('function');
        expect(Array.isArray(metrics.ALLOWED_MESSAGE_DROP_REASONS)).toBe(true);
    });

    test('ALLOWED_MESSAGE_DROP_REASONS is frozen and bounded to the three documented buckets', () => {
        expect(Object.isFrozen(metrics.ALLOWED_MESSAGE_DROP_REASONS)).toBe(true);
        // Bounded cardinality contract — extending this requires a deliberate
        // edit + new test entries.
        expect([...metrics.ALLOWED_MESSAGE_DROP_REASONS].sort()).toEqual(
            ['client_gone', 'serialize_error', 'socket_state'],
        );
    });

    test('unknown reason is silently skipped (cardinality guard)', () => {
        // The snapshot before/after should be identical for any out-of-set
        // reason; the helper short-circuits without registering a new series.
        const seriesBefore = metrics.getRegistry().getSnapshot().metrics
            .filter((m) => m.name === 'messages_dropped_total').length;
        metrics.recordMessageDrop('nonexistent-reason');
        const seriesAfter = metrics.getRegistry().getSnapshot().metrics
            .filter((m) => m.name === 'messages_dropped_total').length;
        expect(seriesAfter).toBe(seriesBefore);
    });

    test('renderPrometheusText output contains messages_dropped_total', () => {
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/messages_dropped_total/);
    });

    test('pre-registers exactly |reasons| time-series', () => {
        const snapshot = metrics.getRegistry().getSnapshot();
        const series = snapshot.metrics.filter((m) => m.name === 'messages_dropped_total');
        expect(series).toHaveLength(metrics.ALLOWED_MESSAGE_DROP_REASONS.length);
    });
});
