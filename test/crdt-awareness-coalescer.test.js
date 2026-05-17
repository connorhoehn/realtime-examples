// test/crdt-awareness-coalescer.test.js
//
// Tests for AwarenessCoalescer: coalescing window, latest-wins per client,
// merged broadcast, idempotent timer scheduling, and shutdown cleanup.

const AwarenessCoalescer = require('../src/realtime-fanout/crdt/AwarenessCoalescer');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeCoalescer() {
    const channelSends = [];
    const router = {
        sendToChannel: jest.fn(async (ch, msg) => channelSends.push({ ch, msg })),
    };
    const coalescer = new AwarenessCoalescer(router, new NoopLogger());
    return { coalescer, router, channelSends };
}

describe('AwarenessCoalescer', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('bufferUpdate schedules a flush after AWARENESS_BATCH_WINDOW_MS', async () => {
        const { coalescer, channelSends } = makeCoalescer();
        coalescer.bufferUpdate('c1', 'crdt:doc:1', 'base64data');
        expect(channelSends.length).toBe(0);
        await jest.runAllTimersAsync();
        expect(channelSends.length).toBe(1);
        expect(channelSends[0].ch).toBe('crdt:doc:1');
        expect(channelSends[0].msg.type).toBe('crdt:awareness');
    });

    test('multiple updates for same client: only latest is broadcast', async () => {
        const { coalescer, channelSends } = makeCoalescer();
        coalescer.bufferUpdate('c1', 'crdt:doc:1', 'update-v1');
        coalescer.bufferUpdate('c1', 'crdt:doc:1', 'update-v2');
        await jest.runAllTimersAsync();
        const updates = channelSends[0].msg.updates;
        expect(updates.length).toBe(1);
        expect(updates[0].update).toBe('update-v2');
    });

    test('updates from multiple clients are all included in the merged broadcast', async () => {
        const { coalescer, channelSends } = makeCoalescer();
        coalescer.bufferUpdate('c1', 'crdt:doc:1', 'upd-c1');
        coalescer.bufferUpdate('c2', 'crdt:doc:1', 'upd-c2');
        coalescer.bufferUpdate('c3', 'crdt:doc:1', 'upd-c3');
        await jest.runAllTimersAsync();
        const updates = channelSends[0].msg.updates;
        expect(updates.length).toBe(3);
        expect(updates.map((u) => u.clientId).sort()).toEqual(['c1', 'c2', 'c3']);
    });

    test('second bufferUpdate on same channel does not schedule a second timer', async () => {
        const { coalescer, channelSends } = makeCoalescer();
        coalescer.bufferUpdate('c1', 'crdt:doc:1', 'upd1');
        coalescer.bufferUpdate('c2', 'crdt:doc:1', 'upd2');
        await jest.runAllTimersAsync();
        // Only one sendToChannel call despite two bufferUpdates
        expect(channelSends.length).toBe(1);
    });

    test('separate channels get separate flushes', async () => {
        const { coalescer, channelSends } = makeCoalescer();
        coalescer.bufferUpdate('c1', 'crdt:doc:A', 'upd-a');
        coalescer.bufferUpdate('c2', 'crdt:doc:B', 'upd-b');
        await jest.runAllTimersAsync();
        expect(channelSends.length).toBe(2);
        const channels = channelSends.map((s) => s.ch).sort();
        expect(channels).toEqual(['crdt:doc:A', 'crdt:doc:B']);
    });

    test('shutdown() clears pending timers and batches', async () => {
        const { coalescer, channelSends } = makeCoalescer();
        coalescer.bufferUpdate('c1', 'crdt:doc:1', 'upd');
        expect(coalescer.pendingCount).toBe(1);
        coalescer.shutdown();
        expect(coalescer.pendingCount).toBe(0);
        await jest.runAllTimersAsync();
        // No flush after shutdown
        expect(channelSends.length).toBe(0);
    });

    test('pendingCount reflects active batches', () => {
        const { coalescer } = makeCoalescer();
        expect(coalescer.pendingCount).toBe(0);
        coalescer.bufferUpdate('c1', 'crdt:doc:1', 'upd');
        expect(coalescer.pendingCount).toBe(1);
        coalescer.bufferUpdate('c2', 'crdt:doc:2', 'upd');
        expect(coalescer.pendingCount).toBe(2);
    });

    test('broadcast payload includes channel field', async () => {
        const { coalescer, channelSends } = makeCoalescer();
        coalescer.bufferUpdate('c1', 'crdt:doc:X', 'upd');
        await jest.runAllTimersAsync();
        expect(channelSends[0].msg.channel).toBe('crdt:doc:X');
    });

    test('removeClient prunes a disconnected client from all channels (ghost-cursor fix)', async () => {
        const { coalescer, channelSends } = makeCoalescer();
        // c1 is in two channels, c2 is in one channel
        coalescer.bufferUpdate('c1', 'crdt:doc:A', 'upd-c1-A');
        coalescer.bufferUpdate('c2', 'crdt:doc:A', 'upd-c2-A');
        coalescer.bufferUpdate('c1', 'crdt:doc:B', 'upd-c1-B');

        // c1 disconnects — should be removed from both channel batches
        const removedCount = coalescer.removeClient('c1');
        expect(removedCount).toBe(2);

        await jest.runAllTimersAsync();

        // doc:A should have only c2 (no c1 ghost cursor)
        const docASend = channelSends.find((s) => s.ch === 'crdt:doc:A');
        expect(docASend.msg.updates.length).toBe(1);
        expect(docASend.msg.updates[0].clientId).toBe('c2');

        // doc:B becomes empty — _flushBatch deletes the entry; no broadcast
        const docBSend = channelSends.find((s) => s.ch === 'crdt:doc:B');
        expect(docBSend).toBeUndefined();
    });

    test('removeClient is a no-op for an unknown client', () => {
        const { coalescer } = makeCoalescer();
        coalescer.bufferUpdate('c1', 'crdt:doc:1', 'upd');
        expect(coalescer.removeClient('unknown')).toBe(0);
        expect(coalescer.pendingCount).toBe(1);
    });

    test('broadcast logs error and does not throw when sendToChannel rejects', async () => {
        const channelSends = [];
        const errors = [];
        const router = {
            sendToChannel: jest.fn(async () => {
                throw new Error('redis pub/sub down');
            }),
        };
        const logger = {
            debug() {}, info() {}, warn() {},
            error(...args) { errors.push(args); },
        };
        const coalescer = new AwarenessCoalescer(router, logger);

        coalescer.bufferUpdate('c1', 'crdt:doc:X', 'upd');
        await jest.runAllTimersAsync();

        expect(router.sendToChannel).toHaveBeenCalledTimes(1);
        expect(errors.length).toBe(1);
        expect(errors[0][0]).toMatch(/Error flushing awareness batch/);
        // Batch was cleared even though broadcast failed (delete happens before send)
        expect(coalescer.pendingCount).toBe(0);
        // Sanity: never touched channelSends (we threw before push)
        expect(channelSends.length).toBe(0);
    });
});
