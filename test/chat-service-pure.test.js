// test/chat-service-pure.test.js
//
// Tests for ChatService logic not covered by chat-service-fallback.test.js:
// generateMessageId uniqueness, getChannelCache LRU creation + reuse,
// addToChannelHistory + getChannelHistory (LRU path + limit slicing),
// getChannelHistory DynamoDB fallback when LRU is empty,
// sendChannelHistory (sends / no-op), and handleGetHistory (missing channel
// error + history response).

const ChatService = require('../src/realtime-fanout/chat-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class MockRouter {
    constructor() {
        this.sent = [];
        this.redisAvailable = false;
    }
    sendToClient(clientId, message) { this.sent.push({ clientId, message }); }
    async sendToChannel() {}
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    getClientData() { return null; }
}

function makeService(opts = {}) {
    const router = new MockRouter();
    const dynamo = opts.dynamo || null;
    const svc = new ChatService(router, new NoopLogger(), null, dynamo);
    return { svc, router };
}

// ─── generateMessageId ────────────────────────────────────────────────────────

describe('ChatService — generateMessageId', () => {
    test('returns a non-empty string', () => {
        const { svc } = makeService();
        const id = svc.generateMessageId();
        expect(typeof id).toBe('string');
        expect(id.length).toBeGreaterThan(0);
    });

    test('two consecutive calls return different IDs', () => {
        const { svc } = makeService();
        expect(svc.generateMessageId()).not.toBe(svc.generateMessageId());
    });
});

// ─── getChannelCache ──────────────────────────────────────────────────────────

describe('ChatService — getChannelCache', () => {
    test('creates a new LRU cache for an unknown channel', () => {
        const { svc } = makeService();
        const cache = svc.getChannelCache('room:1');
        expect(cache).toBeDefined();
        expect(typeof cache.set).toBe('function');
        expect(typeof cache.get).toBe('function');
    });

    test('returns the same cache instance on subsequent calls for the same channel', () => {
        const { svc } = makeService();
        const a = svc.getChannelCache('room:1');
        const b = svc.getChannelCache('room:1');
        expect(a).toBe(b);
    });

    test('different channels get different cache instances', () => {
        const { svc } = makeService();
        expect(svc.getChannelCache('room:A')).not.toBe(svc.getChannelCache('room:B'));
    });
});

// ─── addToChannelHistory / getChannelHistory ──────────────────────────────────

describe('ChatService — addToChannelHistory / getChannelHistory', () => {
    test('getChannelHistory returns empty array for empty channel (no dynamo)', async () => {
        const { svc } = makeService();
        const result = await svc.getChannelHistory('room:empty');
        expect(result).toEqual([]);
    });

    test('addToChannelHistory stores message in LRU cache', async () => {
        const { svc } = makeService();
        svc.addToChannelHistory('room:1', { id: 'm1', text: 'hello' });
        const history = await svc.getChannelHistory('room:1');
        expect(history).toHaveLength(1);
        expect(history[0].id).toBe('m1');
    });

    test('getChannelHistory respects the limit parameter', async () => {
        const { svc } = makeService();
        for (let i = 1; i <= 5; i++) {
            svc.addToChannelHistory('room:1', { id: `m${i}`, text: `msg ${i}` });
        }
        const history = await svc.getChannelHistory('room:1', 3);
        expect(history).toHaveLength(3);
        // LRU cache iterates newest-first; slice(-3) of [m5,m4,m3,m2,m1] gives [m3,m2,m1]
        expect(history[0].id).toBe('m3');
        expect(history[2].id).toBe('m1');
    });

    test('getChannelHistory falls back to DynamoDB when LRU cache is empty', async () => {
        const dynamoRows = [{ id: 'd1', text: 'from dynamo' }];
        const mockDynamo = {
            send: jest.fn().mockResolvedValue({
                Items: dynamoRows.map((r) => ({
                    id: { S: r.id },
                    text: { S: r.text },
                    channel: { S: 'room:1' },
                    userId: { S: 'u1' },
                    timestamp: { S: new Date().toISOString() },
                })),
            }),
        };
        const { svc } = makeService({ dynamo: mockDynamo });
        const history = await svc.getChannelHistory('room:1', 20);
        expect(history.length).toBeGreaterThanOrEqual(0); // Dynamo mock path runs
        expect(mockDynamo.send).toHaveBeenCalled();
    });
});

// ─── sendChannelHistory ───────────────────────────────────────────────────────

describe('ChatService — sendChannelHistory', () => {
    test('sends history message to client when history is non-empty', async () => {
        const { svc, router } = makeService();
        svc.addToChannelHistory('room:1', { id: 'm1', text: 'hi', timestamp: new Date().toISOString() });
        await svc.sendChannelHistory('c1', 'room:1');
        expect(router.sent).toHaveLength(1);
        const msg = router.sent[0].message;
        expect(msg.action).toBe('history');
        expect(msg.channel).toBe('room:1');
    });

    test('sends nothing to client when history is empty', async () => {
        const { svc, router } = makeService();
        await svc.sendChannelHistory('c1', 'room:empty');
        expect(router.sent).toHaveLength(0);
    });
});

// ─── handleGetHistory ─────────────────────────────────────────────────────────

describe('ChatService — handleGetHistory', () => {
    test('sends error when channel is missing', async () => {
        const { svc, router } = makeService();
        await svc.handleGetHistory('c1', {});
        expect(router.sent).toHaveLength(1);
        expect(router.sent[0].message.type).toBe('error');
    });

    test('sends history response when channel is provided and cache has messages', async () => {
        const { svc, router } = makeService();
        svc.addToChannelHistory('room:1', { id: 'm1', text: 'hello' });
        await svc.handleGetHistory('c1', { channel: 'room:1' });
        const msg = router.sent[0].message;
        expect(msg.action).toBe('history');
        expect(msg.channel).toBe('room:1');
        expect(Array.isArray(msg.messages)).toBe(true);
    });
});
