// test/fanout-coalescer.test.ts
//
// B1 (WSG_COALESCE_FANOUT): unit tests for the flag-gated presence/cursor
// fan-out coalescer (src/core/fanout-coalescer.ts) plus the
// MessageRouter.sendToChannel interception point.
//
// Coverage:
//   - flag off (default) → offer() is a pure passthrough, zero behavior change
//   - flag on → latest-wins within the window, one dispatch per
//     (channel, sender, frameType) key
//   - distinct channels / senders / frame types never merge
//   - chat (and other non-presence/cursor) frames are never coalesced
//   - metrics: flushes + absorbed counters, batch-size histogram

'use strict';

import {
    FanoutCoalescer,
    resolveCoalesceFanoutEnabled,
} from '../src/core/fanout-coalescer';

const MessageRouter = require('../src/core/message-router');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function cursorFrame(clientId: string, x: number, y: number) {
    return {
        type: 'cursor',
        action: 'update',
        channel: 'room1',
        cursor: { clientId, x, y },
        timestamp: new Date().toISOString(),
    };
}

function presenceFrame(clientId: string, status: string) {
    return {
        type: 'presence',
        action: 'update',
        presence: { clientId, status },
        timestamp: new Date().toISOString(),
    };
}

describe('resolveCoalesceFanoutEnabled', () => {
    test('default OFF when unset', () => {
        expect(resolveCoalesceFanoutEnabled(undefined)).toBe(
            // falls back to process.env, which jest.setup does not set
            resolveCoalesceFanoutEnabled(process.env.WSG_COALESCE_FANOUT),
        );
        expect(resolveCoalesceFanoutEnabled('')).toBe(false);
    });

    test('only an explicit true enables', () => {
        expect(resolveCoalesceFanoutEnabled('true')).toBe(true);
        expect(resolveCoalesceFanoutEnabled(' TRUE ')).toBe(true);
        expect(resolveCoalesceFanoutEnabled('false')).toBe(false);
        expect(resolveCoalesceFanoutEnabled('1')).toBe(false);
        expect(resolveCoalesceFanoutEnabled('on')).toBe(false);
    });
});

describe('FanoutCoalescer (unit)', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    function makeCoalescer(opts: { enabled?: boolean; windowMs?: number } = {}) {
        const dispatch = jest.fn();
        const coalescer = new FanoutCoalescer({
            dispatch,
            enabled: opts.enabled !== undefined ? opts.enabled : true,
            windowMs: opts.windowMs !== undefined ? opts.windowMs : 75,
            logger: new NoopLogger(),
        });
        return { coalescer, dispatch };
    }

    test('flag off → offer returns false and nothing is buffered', () => {
        const { coalescer, dispatch } = makeCoalescer({ enabled: false });
        expect(coalescer.offer('cursor:room1', cursorFrame('c1', 1, 1), 'c1')).toBe(false);
        expect(coalescer.pendingCount).toBe(0);
        jest.advanceTimersByTime(200);
        expect(dispatch).not.toHaveBeenCalled();
    });

    test('flag on → latest-wins within the window for one (channel, sender, type) key', async () => {
        const { coalescer, dispatch } = makeCoalescer();
        const first = cursorFrame('c1', 1, 1);
        const last = cursorFrame('c1', 9, 9);

        expect(coalescer.offer('cursor:room1', first, 'c1')).toBe(true);
        expect(coalescer.offer('cursor:room1', cursorFrame('c1', 5, 5), 'c1')).toBe(true);
        expect(coalescer.offer('cursor:room1', last, 'c1')).toBe(true);
        expect(dispatch).not.toHaveBeenCalled();

        await jest.advanceTimersByTimeAsync(75);
        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(dispatch).toHaveBeenCalledWith('cursor:room1', last, 'c1');
        // The wrapper's bookkeeping must not leak onto the user message.
        expect((last as any).__rawCount).toBeUndefined();
    });

    test('distinct channels do not merge', async () => {
        const { coalescer, dispatch } = makeCoalescer();
        coalescer.offer('cursor:room1', cursorFrame('c1', 1, 1), 'c1');
        coalescer.offer('cursor:room2', cursorFrame('c1', 2, 2), 'c1');

        await jest.advanceTimersByTimeAsync(75);
        expect(dispatch).toHaveBeenCalledTimes(2);
        const channels = dispatch.mock.calls.map((c: any[]) => c[0]).sort();
        expect(channels).toEqual(['cursor:room1', 'cursor:room2']);
    });

    test('distinct senders do not merge', async () => {
        const { coalescer, dispatch } = makeCoalescer();
        coalescer.offer('cursor:room1', cursorFrame('c1', 1, 1), 'c1');
        coalescer.offer('cursor:room1', cursorFrame('c2', 2, 2), 'c2');

        await jest.advanceTimersByTimeAsync(75);
        expect(dispatch).toHaveBeenCalledTimes(2);
        const senders = dispatch.mock.calls.map((c: any[]) => c[2]).sort();
        expect(senders).toEqual(['c1', 'c2']);
    });

    test('presence and cursor frames from the same sender keep separate windows', async () => {
        const { coalescer, dispatch } = makeCoalescer();
        coalescer.offer('presence:room1', presenceFrame('c1', 'online'), 'c1');
        coalescer.offer('presence:room1', cursorFrame('c1', 1, 1), 'c1');

        await jest.advanceTimersByTimeAsync(75);
        expect(dispatch).toHaveBeenCalledTimes(2);
    });

    test('chat/crdt/call frames are never coalesced, even with the flag on', () => {
        const { coalescer, dispatch } = makeCoalescer();
        for (const type of ['chat', 'crdt', 'call', 'reaction', 'error']) {
            expect(coalescer.offer(`chat:room1`, { type, payload: 'x' }, 'c1')).toBe(false);
        }
        expect(coalescer.offer('chat:room1', null, 'c1')).toBe(false);
        expect(coalescer.offer('chat:room1', { noType: true }, 'c1')).toBe(false);
        expect(coalescer.pendingCount).toBe(0);
        expect(dispatch).not.toHaveBeenCalled();
    });

    test('sender falls back to message.clientId when excludeClientId is null (cursor remove)', async () => {
        const { coalescer, dispatch } = makeCoalescer();
        const removal = { type: 'cursor', action: 'remove', channel: 'room1', clientId: 'c1' };
        expect(coalescer.offer('cursor:room1', removal, null)).toBe(true);
        // Same sender via cursor.clientId — must land in the same window.
        const update = cursorFrame('c1', 3, 3);
        expect(coalescer.offer('cursor:room1', update, null)).toBe(true);

        await jest.advanceTimersByTimeAsync(75);
        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(dispatch).toHaveBeenCalledWith('cursor:room1', update, null);
    });

    test('a new window opens after a flush', async () => {
        const { coalescer, dispatch } = makeCoalescer();
        coalescer.offer('cursor:room1', cursorFrame('c1', 1, 1), 'c1');
        await jest.advanceTimersByTimeAsync(75);
        coalescer.offer('cursor:room1', cursorFrame('c1', 2, 2), 'c1');
        await jest.advanceTimersByTimeAsync(75);
        expect(dispatch).toHaveBeenCalledTimes(2);
    });

    test('shutdown drops pending frames without dispatching', () => {
        const { coalescer, dispatch } = makeCoalescer();
        coalescer.offer('cursor:room1', cursorFrame('c1', 1, 1), 'c1');
        coalescer.shutdown();
        jest.advanceTimersByTime(200);
        expect(dispatch).not.toHaveBeenCalled();
        expect(coalescer.pendingCount).toBe(0);
    });
});

describe('MessageRouter sendToChannel interception', () => {
    const savedFlag = process.env.WSG_COALESCE_FANOUT;
    const savedWindow = process.env.WSG_COALESCE_FANOUT_WINDOW_MS;

    afterEach(async () => {
        if (savedFlag === undefined) delete process.env.WSG_COALESCE_FANOUT;
        else process.env.WSG_COALESCE_FANOUT = savedFlag;
        if (savedWindow === undefined) delete process.env.WSG_COALESCE_FANOUT_WINDOW_MS;
        else process.env.WSG_COALESCE_FANOUT_WINDOW_MS = savedWindow;
        jest.useRealTimers();
    });

    function makeNodeManager() {
        const channelToClients = new Map();
        return {
            nodeId: 'node-local',
            channelToClients,
            registerClient: jest.fn(),
            unregisterClient: jest.fn().mockResolvedValue(undefined),
            subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
            unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
            getClientsForChannel: jest.fn((ch: string) => new Set(channelToClients.get(ch) || [])),
            getNodesForChannel: jest.fn().mockResolvedValue([]),
            getClientNode: jest.fn().mockResolvedValue(null),
            removeClientFromAllChannels: jest.fn(),
        };
    }

    function makeRouter() {
        // No Redis → sendToChannel falls through to broadcastToLocalChannel,
        // which is the simplest observable fan-out terminus for these tests.
        const router = new MessageRouter(makeNodeManager(), null, null, new NoopLogger());
        const broadcasts = jest.spyOn(router, 'broadcastToLocalChannel').mockReturnValue(0);
        return { router, broadcasts };
    }

    test('flag unset (default) → presence frames fan out immediately, one per publish', async () => {
        delete process.env.WSG_COALESCE_FANOUT;
        const { router, broadcasts } = makeRouter();
        try {
            await router.sendToChannel('presence:room1', presenceFrame('c1', 'online'), 'c1');
            await router.sendToChannel('presence:room1', presenceFrame('c1', 'away'), 'c1');
            expect(broadcasts).toHaveBeenCalledTimes(2);
            expect(router._fanoutCoalescer.enabled).toBe(false);
        } finally {
            await router.cleanup();
        }
    });

    test('flag on → N presence frames within the window collapse to 1 fan-out (latest wins)', async () => {
        process.env.WSG_COALESCE_FANOUT = 'true';
        process.env.WSG_COALESCE_FANOUT_WINDOW_MS = '75';
        jest.useFakeTimers();
        const { router, broadcasts } = makeRouter();
        try {
            const latest = presenceFrame('c1', 'busy');
            await router.sendToChannel('presence:room1', presenceFrame('c1', 'online'), 'c1');
            await router.sendToChannel('presence:room1', presenceFrame('c1', 'away'), 'c1');
            await router.sendToChannel('presence:room1', latest, 'c1');
            expect(broadcasts).not.toHaveBeenCalled();

            await jest.advanceTimersByTimeAsync(75);
            expect(broadcasts).toHaveBeenCalledTimes(1);
            expect(broadcasts).toHaveBeenCalledWith('presence:room1', latest, 'c1');
        } finally {
            jest.useRealTimers();
            await router.cleanup();
        }
    });

    test('flag on → chat frames pass straight through, no delay', async () => {
        process.env.WSG_COALESCE_FANOUT = 'true';
        const { router, broadcasts } = makeRouter();
        try {
            const chatMsg = { type: 'chat', message: { text: 'hi' } };
            await router.sendToChannel('chat:room1', chatMsg, 'c1');
            expect(broadcasts).toHaveBeenCalledTimes(1);
            expect(broadcasts).toHaveBeenCalledWith('chat:room1', chatMsg, 'c1');
        } finally {
            await router.cleanup();
        }
    });

    test('cleanup() drops pending coalesced frames', async () => {
        process.env.WSG_COALESCE_FANOUT = 'true';
        jest.useFakeTimers();
        const { router, broadcasts } = makeRouter();
        await router.sendToChannel('cursor:room1', cursorFrame('c1', 1, 1), 'c1');
        expect(router._fanoutCoalescer.pendingCount).toBe(1);
        jest.useRealTimers();
        await router.cleanup();
        expect(router._fanoutCoalescer.pendingCount).toBe(0);
        expect(broadcasts).not.toHaveBeenCalled();
    });
});

describe('metrics — recordFanoutCoalesceFlush', () => {
    let metrics: any;

    beforeEach(() => {
        jest.resetModules();
        metrics = require('../src/observability/metrics');
    });

    function sample(name: string, frameType: string) {
        const snap = metrics.getRegistry().getSnapshot();
        return snap.metrics.find(
            (m: any) => m.name === name && m.labels.frame_type === frameType,
        );
    }

    test('flush of a 3-frame batch counts 1 flush + 2 absorbed + batch-size observation', () => {
        metrics.recordFanoutCoalesceFlush('cursor', 3);
        expect(sample('gateway_fanout_coalesce_flushes_total', 'cursor').value).toBe(1);
        expect(sample('gateway_fanout_coalesce_absorbed_total', 'cursor').value).toBe(2);
        const hist = sample('gateway_fanout_coalesce_batch_size', 'cursor');
        expect(hist.value.count).toBe(1);
        expect(hist.value.max).toBe(3);
    });

    test('singleton flush absorbs nothing', () => {
        metrics.recordFanoutCoalesceFlush('presence', 1);
        expect(sample('gateway_fanout_coalesce_flushes_total', 'presence').value).toBe(1);
        expect(sample('gateway_fanout_coalesce_absorbed_total', 'presence').value).toBe(0);
    });

    test('unknown frame types are skipped (cardinality guard)', () => {
        expect(() => metrics.recordFanoutCoalesceFlush('chat', 5)).not.toThrow();
        expect(sample('gateway_fanout_coalesce_flushes_total', 'cursor').value).toBe(0);
        expect(metrics.ALLOWED_COALESCE_FRAME_TYPES).toEqual(['presence', 'cursor']);
    });
});
