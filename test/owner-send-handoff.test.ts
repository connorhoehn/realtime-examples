// test/owner-send-handoff.test.ts
//
// B2 (WSG_HINTED_HANDOFF): unit tests for the flag-gated owner-routed
// peer-send hinted-handoff queue (src/core/owner-send-handoff.ts) plus
// the MessageRouter.sendToChannel failure-path interception.
//
// Coverage:
//   - flag off (default) → enqueue is a pure passthrough; the router's
//     peer-send failure path still falls straight through to broadcast
//   - flag on → peer-send failure enqueues instead of broadcasting
//   - in-order FIFO replay on peer recovery (original seqs preserved)
//   - FIFO discipline: new frames queue behind pending ones, never
//     overtake via a direct send
//   - overflow (per-peer cap) → oldest frame flushes to broadcast
//   - entry-age expiry → frame flushes to broadcast
//   - ownership moved while queued → flush to broadcast, never a stale
//     owner delivery
//   - metrics: enqueued/replayed counters, per-reason fallback counter,
//     aggregate queue-depth gauge

'use strict';

import {
    OwnerSendHandoff,
    HandoffFrame,
    resolveHintedHandoffEnabled,
} from '../src/core/owner-send-handoff';

const MessageRouter = require('../src/core/message-router');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function frame(channel: string, n: number): HandoffFrame {
    return {
        channel,
        message: { type: 'chat', message: { text: `msg-${n}` } },
        excludeClientId: 'c1',
        seq: n,
    };
}

describe('resolveHintedHandoffEnabled', () => {
    test('default OFF when unset', () => {
        expect(resolveHintedHandoffEnabled(undefined)).toBe(
            resolveHintedHandoffEnabled(process.env.WSG_HINTED_HANDOFF),
        );
        expect(resolveHintedHandoffEnabled('')).toBe(false);
    });

    test('only an explicit true enables', () => {
        expect(resolveHintedHandoffEnabled('true')).toBe(true);
        expect(resolveHintedHandoffEnabled(' TRUE ')).toBe(true);
        expect(resolveHintedHandoffEnabled('false')).toBe(false);
        expect(resolveHintedHandoffEnabled('1')).toBe(false);
        expect(resolveHintedHandoffEnabled('on')).toBe(false);
    });
});

describe('OwnerSendHandoff (unit)', () => {
    function makeHandoff(opts: {
        enabled?: boolean;
        maxPerPeer?: number;
        maxAgeMs?: number;
        owner?: string | ((channel: string) => string | null);
    } = {}) {
        const replaySend = jest.fn().mockResolvedValue(undefined);
        const broadcastFallback = jest.fn().mockResolvedValue(undefined);
        const resolveOwner = jest.fn((channel: string) => {
            if (typeof opts.owner === 'function') return opts.owner(channel);
            return opts.owner !== undefined ? opts.owner : 'node-B';
        });
        const handoff = new OwnerSendHandoff({
            replaySend,
            broadcastFallback,
            resolveOwner,
            enabled: opts.enabled !== undefined ? opts.enabled : true,
            maxPerPeer: opts.maxPerPeer !== undefined ? opts.maxPerPeer : 500,
            maxAgeMs: opts.maxAgeMs !== undefined ? opts.maxAgeMs : 10_000,
            // Long interval — tests drive replay via drainNow(), never the timer.
            retryIntervalMs: 60_000,
            logger: new NoopLogger(),
        });
        return { handoff, replaySend, broadcastFallback, resolveOwner };
    }

    test('flag off → enqueue returns false, nothing queued, zero cost', async () => {
        const { handoff, replaySend, broadcastFallback } = makeHandoff({ enabled: false });
        expect(await handoff.enqueue('node-B', frame('chat:room1', 1))).toBe(false);
        expect(handoff.hasPending('node-B')).toBe(false);
        expect(handoff.pendingCount).toBe(0);
        await handoff.drainNow();
        expect(replaySend).not.toHaveBeenCalled();
        expect(broadcastFallback).not.toHaveBeenCalled();
        handoff.shutdown();
    });

    test('flag on → enqueue accepts the frame and reports it pending', async () => {
        const { handoff } = makeHandoff();
        expect(await handoff.enqueue('node-B', frame('chat:room1', 1))).toBe(true);
        expect(handoff.hasPending('node-B')).toBe(true);
        expect(handoff.pendingCount).toBe(1);
        handoff.shutdown();
    });

    test('in-order replay on recovery — frames replay FIFO with original seqs', async () => {
        const { handoff, replaySend, broadcastFallback } = makeHandoff();
        await handoff.enqueue('node-B', frame('chat:room1', 1));
        await handoff.enqueue('node-B', frame('chat:room1', 2));
        await handoff.enqueue('node-B', frame('chat:room1', 3));

        await handoff.drainNow();
        expect(replaySend).toHaveBeenCalledTimes(3);
        const seqs = replaySend.mock.calls.map((c: any[]) => c[1].seq);
        expect(seqs).toEqual([1, 2, 3]);
        expect(replaySend.mock.calls.every((c: any[]) => c[0] === 'node-B')).toBe(true);
        expect(handoff.pendingCount).toBe(0);
        expect(broadcastFallback).not.toHaveBeenCalled();
        handoff.shutdown();
    });

    test('replay failure keeps the frame (and everything behind it) for the next tick', async () => {
        const { handoff, replaySend, broadcastFallback } = makeHandoff();
        replaySend.mockRejectedValue(new Error('still unreachable'));
        await handoff.enqueue('node-B', frame('chat:room1', 1));
        await handoff.enqueue('node-B', frame('chat:room1', 2));

        await handoff.drainNow();
        // Only the head was probed; nothing was dropped or broadcast.
        expect(replaySend).toHaveBeenCalledTimes(1);
        expect(handoff.pendingCount).toBe(2);
        expect(broadcastFallback).not.toHaveBeenCalled();

        // Peer recovers — the next pass drains everything in order.
        replaySend.mockResolvedValue(undefined);
        await handoff.drainNow();
        expect(handoff.pendingCount).toBe(0);
        const replayedSeqs = replaySend.mock.calls.slice(1).map((c: any[]) => c[1].seq);
        expect(replayedSeqs).toEqual([1, 2]);
        handoff.shutdown();
    });

    test('overflow → the OLDEST frame flushes to broadcast, newer frames stay queued', async () => {
        const { handoff, broadcastFallback } = makeHandoff({ maxPerPeer: 2 });
        await handoff.enqueue('node-B', frame('chat:room1', 1));
        await handoff.enqueue('node-B', frame('chat:room1', 2));
        await handoff.enqueue('node-B', frame('chat:room1', 3));
        // 'queue-full' flush is fire-and-forget — let the microtask settle.
        await new Promise((r) => setImmediate(r));

        expect(handoff.pendingCount).toBe(2);
        expect(broadcastFallback).toHaveBeenCalledTimes(1);
        const [flushed, reason] = broadcastFallback.mock.calls[0];
        expect(flushed.seq).toBe(1);
        expect(reason).toBe('overflow');
        handoff.shutdown();
    });

    test('entry-age expiry → frame flushes to broadcast', async () => {
        // 30ms TTL → the queue's sweep runs at its 25ms floor.
        const { handoff, replaySend, broadcastFallback } = makeHandoff({ maxAgeMs: 30 });
        await handoff.enqueue('node-B', frame('chat:room1', 1));

        await new Promise((r) => setTimeout(r, 150));
        expect(broadcastFallback).toHaveBeenCalledTimes(1);
        const [flushed, reason] = broadcastFallback.mock.calls[0];
        expect(flushed.seq).toBe(1);
        expect(reason).toBe('expired');
        expect(replaySend).not.toHaveBeenCalled();
        expect(handoff.pendingCount).toBe(0);
        handoff.shutdown();
    });

    test('ownership moved while queued → flush to broadcast, never a stale-owner replay', async () => {
        const { handoff, replaySend, broadcastFallback } = makeHandoff({ owner: 'node-C' });
        await handoff.enqueue('node-B', frame('chat:room1', 1));

        await handoff.drainNow();
        expect(replaySend).not.toHaveBeenCalled();
        expect(broadcastFallback).toHaveBeenCalledTimes(1);
        const [flushed, reason] = broadcastFallback.mock.calls[0];
        expect(flushed.channel).toBe('chat:room1');
        expect(reason).toBe('ownership_moved');
        expect(handoff.pendingCount).toBe(0);
        handoff.shutdown();
    });

    test('unknown owner (null) while queued also flushes — broadcast reaches whoever owns it now', async () => {
        const { handoff, replaySend, broadcastFallback } = makeHandoff({ owner: null as any });
        await handoff.enqueue('node-B', frame('chat:room1', 7));
        await handoff.drainNow();
        expect(replaySend).not.toHaveBeenCalled();
        expect(broadcastFallback).toHaveBeenCalledWith(
            expect.objectContaining({ seq: 7 }),
            'ownership_moved',
        );
        handoff.shutdown();
    });

    test('per-peer queues are independent', async () => {
        const { handoff, replaySend } = makeHandoff({
            owner: (channel: string) => (channel === 'chat:roomB' ? 'node-B' : 'node-C'),
        });
        await handoff.enqueue('node-B', frame('chat:roomB', 1));
        await handoff.enqueue('node-C', frame('chat:roomC', 2));
        expect(handoff.hasPending('node-B')).toBe(true);
        expect(handoff.hasPending('node-C')).toBe(true);

        await handoff.drainNow();
        expect(replaySend).toHaveBeenCalledTimes(2);
        expect(handoff.pendingCount).toBe(0);
        handoff.shutdown();
    });
});

describe('MessageRouter owner-routing failure path', () => {
    const savedFlag = process.env.WSG_HINTED_HANDOFF;
    const savedRouting = process.env.WSG_ENABLE_OWNERSHIP_ROUTING;

    afterEach(() => {
        if (savedFlag === undefined) delete process.env.WSG_HINTED_HANDOFF;
        else process.env.WSG_HINTED_HANDOFF = savedFlag;
        if (savedRouting === undefined) delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        else process.env.WSG_ENABLE_OWNERSHIP_ROUTING = savedRouting;
    });

    function makeNodeManager() {
        return {
            nodeId: 'node-local',
            registerClient: jest.fn(),
            unregisterClient: jest.fn().mockResolvedValue(undefined),
            subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
            unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
            getClientsForChannel: jest.fn(() => new Set()),
            getNodesForChannel: jest.fn().mockResolvedValue([]),
            getClientNode: jest.fn().mockResolvedValue(null),
            removeClientFromAllChannels: jest.fn(),
        };
    }

    function makeRouter() {
        delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING; // unset → routing ON
        // No Redis → the post-failure fallback terminus is
        // broadcastToLocalChannel, the simplest observable signal.
        const router = new MessageRouter(makeNodeManager(), null, null, new NoopLogger());
        const sendToPeer = jest.fn().mockRejectedValue(new Error('peer unreachable'));
        const svc = {
            isEnabled: () => true,
            getOwner: jest.fn(() => ({ ownerId: 'node-B', isLocal: false })),
            getPeerMessaging: () => ({ sendToPeer }),
        };
        router.attachRoomOwnership(svc);
        const broadcasts = jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);
        return { router, svc, sendToPeer, broadcasts };
    }

    test('flag unset (default) → peer-send failure falls straight through to broadcast, nothing queued', async () => {
        delete process.env.WSG_HINTED_HANDOFF;
        const { router, sendToPeer, broadcasts } = makeRouter();
        try {
            expect(router._ownerSendHandoff.enabled).toBe(false);
            await router.sendToChannel('chat:room1', { type: 'chat', message: { text: 'hi' } }, 'c1');
            expect(sendToPeer).toHaveBeenCalledTimes(1);
            // Today's fallback: Redis unavailable → local broadcast, once.
            expect(broadcasts).toHaveBeenCalledTimes(1);
            expect(router._ownerSendHandoff.pendingCount).toBe(0);
        } finally {
            await router.cleanup();
        }
    });

    test('flag on → peer-send failure enqueues (local delivery still immediate, no broadcast fan-out)', async () => {
        process.env.WSG_HINTED_HANDOFF = 'true';
        const { router, sendToPeer, broadcasts } = makeRouter();
        try {
            expect(router._ownerSendHandoff.enabled).toBe(true);
            await router.sendToChannel('chat:room1', { type: 'chat', message: { text: 'hi' } }, 'c1');
            expect(sendToPeer).toHaveBeenCalledTimes(1);
            // Exactly one local delivery (enqueue-time), zero Redis legs.
            expect(broadcasts).toHaveBeenCalledTimes(1);
            expect(router._ownerSendHandoff.pendingCount).toBe(1);
        } finally {
            await router.cleanup();
        }
    });

    test('flag on → FIFO discipline: while frames are pending, new frames queue behind them (no direct send)', async () => {
        process.env.WSG_HINTED_HANDOFF = 'true';
        const { router, sendToPeer } = makeRouter();
        try {
            await router.sendToChannel('chat:room1', { type: 'chat', message: { text: 'one' } }, 'c1');
            expect(sendToPeer).toHaveBeenCalledTimes(1);
            await router.sendToChannel('chat:room1', { type: 'chat', message: { text: 'two' } }, 'c1');
            // Second frame must NOT attempt a direct send that could overtake.
            expect(sendToPeer).toHaveBeenCalledTimes(1);
            expect(router._ownerSendHandoff.pendingCount).toBe(2);
        } finally {
            await router.cleanup();
        }
    });

    test('flag on → in-order replay through the real envelope builder on recovery', async () => {
        process.env.WSG_HINTED_HANDOFF = 'true';
        const { router, sendToPeer } = makeRouter();
        try {
            await router.sendToChannel('chat:room1', { type: 'chat', message: { text: 'one' } }, 'c1');
            await router.sendToChannel('chat:room1', { type: 'chat', message: { text: 'two' } }, 'c1');
            expect(router._ownerSendHandoff.pendingCount).toBe(2);

            sendToPeer.mockResolvedValue(undefined);
            await router._ownerSendHandoff.drainNow();

            expect(router._ownerSendHandoff.pendingCount).toBe(0);
            // Call 0 was the original failed attempt; 1..2 are the replays.
            const replays = sendToPeer.mock.calls.slice(1);
            expect(replays).toHaveLength(2);
            for (const [peerId, topic, payload] of replays) {
                expect(peerId).toBe('node-B');
                expect(topic).toBe('wsg.channel.chat:room1');
                expect(payload.channel).toBe('chat:room1');
            }
            const texts = replays.map(([, , payload]: any[]) => payload.message.message.text);
            expect(texts).toEqual(['one', 'two']);
            // Original seqs preserved, strictly increasing.
            const seqs = replays.map(([, , payload]: any[]) => payload.seq);
            expect(seqs[1]).toBeGreaterThan(seqs[0]);
        } finally {
            await router.cleanup();
        }
    });

    test('flag on → ownership moved while queued: no stale-owner delivery, frame flushes to broadcast', async () => {
        process.env.WSG_HINTED_HANDOFF = 'true';
        const { router, svc, sendToPeer } = makeRouter();
        const flushSpy = jest
            .spyOn(router as any, '_broadcastHandoffFrame')
            .mockResolvedValue(undefined);
        try {
            await router.sendToChannel('chat:room1', { type: 'chat', message: { text: 'hi' } }, 'c1');
            expect(router._ownerSendHandoff.pendingCount).toBe(1);

            // Room moved to node-C while the frame was queued for node-B.
            svc.getOwner.mockReturnValue({ ownerId: 'node-C', isLocal: false });
            sendToPeer.mockResolvedValue(undefined); // even a healthy link must not be used
            await router._ownerSendHandoff.drainNow();

            expect(sendToPeer).toHaveBeenCalledTimes(1); // original attempt only
            expect(flushSpy).toHaveBeenCalledTimes(1);
            expect(flushSpy.mock.calls[0][0].channel).toBe('chat:room1');
            expect(flushSpy.mock.calls[0][1]).toBe('ownership_moved');
            expect(router._ownerSendHandoff.pendingCount).toBe(0);
        } finally {
            await router.cleanup();
        }
    });

    test('_broadcastHandoffFrame excludes this node from targetNodes (local leg already delivered)', async () => {
        process.env.WSG_HINTED_HANDOFF = 'true';
        const { router } = makeRouter();
        const published: any[] = [];
        router.redisPublisher = {
            publish: jest.fn((topic: string, payload: string) => {
                published.push(JSON.parse(payload));
                return Promise.resolve(1);
            }),
        };
        router.redisAvailable = true;
        router.nodeManager.getNodesForChannel.mockResolvedValue(['node-local', 'node-C']);
        try {
            await (router as any)._broadcastHandoffFrame(
                { channel: 'chat:room1', message: { type: 'chat' }, excludeClientId: 'c1', seq: 9 },
                'expired',
            );
            expect(published).toHaveLength(1);
            expect(published[0].targetNodes).toEqual(['node-C']);
            expect(published[0].seq).toBe(9);
        } finally {
            router.redisPublisher = null;
            await router.cleanup();
        }
    });
});

describe('metrics — hinted-handoff counters + gauge', () => {
    let metrics: any;

    beforeEach(() => {
        jest.resetModules();
        metrics = require('../src/observability/metrics');
    });

    function sample(name: string, extraLabels: Record<string, string> = {}) {
        const snap = metrics.getRegistry().getSnapshot();
        return snap.metrics.find((m: any) => m.name === name
            && Object.entries(extraLabels).every(([k, v]) => m.labels[k] === v));
    }

    test('enqueued/replayed counters increment', () => {
        metrics.recordHintedHandoffEnqueued();
        metrics.recordHintedHandoffEnqueued();
        metrics.recordHintedHandoffReplayed();
        expect(sample('gateway_hinted_handoff_enqueued_total').value).toBe(2);
        expect(sample('gateway_hinted_handoff_replayed_total').value).toBe(1);
    });

    test('fallback counter is per-reason with bounded cardinality', () => {
        metrics.recordHintedHandoffBroadcastFallback('expired');
        metrics.recordHintedHandoffBroadcastFallback('overflow');
        metrics.recordHintedHandoffBroadcastFallback('overflow');
        metrics.recordHintedHandoffBroadcastFallback('ownership_moved');
        // Unknown reasons are skipped, not registered (cardinality guard).
        expect(() => metrics.recordHintedHandoffBroadcastFallback('node-xyz')).not.toThrow();

        expect(sample('gateway_hinted_handoff_broadcast_fallback_total', { reason: 'expired' }).value).toBe(1);
        expect(sample('gateway_hinted_handoff_broadcast_fallback_total', { reason: 'overflow' }).value).toBe(2);
        expect(sample('gateway_hinted_handoff_broadcast_fallback_total', { reason: 'ownership_moved' }).value).toBe(1);
        expect(sample('gateway_hinted_handoff_broadcast_fallback_total', { reason: 'node-xyz' })).toBeUndefined();
        expect(metrics.ALLOWED_HINTED_HANDOFF_FALLBACK_REASONS)
            .toEqual(['expired', 'overflow', 'ownership_moved']);
    });

    test('queue-depth gauge sets the aggregate (and rejects junk)', () => {
        metrics.setHintedHandoffQueueDepth(7);
        expect(sample('gateway_hinted_handoff_queue_depth').value).toBe(7);
        metrics.setHintedHandoffQueueDepth(-1);
        metrics.setHintedHandoffQueueDepth(NaN as any);
        expect(sample('gateway_hinted_handoff_queue_depth').value).toBe(7);
        metrics.setHintedHandoffQueueDepth(0);
        expect(sample('gateway_hinted_handoff_queue_depth').value).toBe(0);
    });
});
