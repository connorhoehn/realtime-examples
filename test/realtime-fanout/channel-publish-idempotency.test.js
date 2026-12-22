// One Idempotency-Key per channel, and one publish per key.

const { EventEmitter } = require('events');
const { handleChannelPublish } = require('../../src/realtime-fanout/api-routes');
const { InMemoryIdempotencyCache, RedisIdempotencyCache } = require('../../src/services/idempotency-cache');

function redisCache() {
    const store = new Map();
    return new RedisIdempotencyCache({
        get: async (k) => store.get(k) ?? null,
        set: async (k, v, o) => (o.NX && store.has(k) ? null : (store.set(k, v), 'OK')),
        del: async (k) => store.delete(k),
    });
}

function harness(idempotency) {
    const deps = {
        messageRouter: { getChannelClients: () => ['c1'], sendToChannel: jest.fn(() => new Promise((r) => setTimeout(r, 20))) },
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        idempotency,
    };
    const publish = async (channel, key = 'evt-9') => {
        const req = Object.assign(new EventEmitter(), { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key } });
        const res = Object.assign(new EventEmitter(), {
            status: 0, body: '', headersSent: false,
            writeHead(s) { this.status = s; this.statusCode = s; return this; },
            setHeader() {}, write(b) { this.body += b; return true; }, end(b) { if (b) this.body += b; },
        });
        await handleChannelPublish(req, res, channel, deps, JSON.stringify({ payload: { type: 'x' } }));
        return { status: res.status, body: res.body };
    };
    return { deps, publish };
}

describe.each([['in memory', () => new InMemoryIdempotencyCache()], ['redis', redisCache]])('channel publish, %s', (_n, make) => {
    test('the same key on two channels publishes to both', async () => {
        const { deps, publish } = harness(make());
        await publish('initiative:1');
        await publish('user:2');
        await publish('user:2');
        expect(deps.messageRouter.sendToChannel.mock.calls.map(([c]) => c)).toEqual(['initiative:1', 'user:2']);
    });

    test('two copies at once publish once and get the same answer', async () => {
        const { deps, publish } = harness(make());
        const [a, b] = await Promise.all([publish('user:2'), publish('user:2')]);
        expect(deps.messageRouter.sendToChannel).toHaveBeenCalledTimes(1);
        expect(a.status).toBe(200);
        expect(b).toEqual(a);
    });

    test('a failed publish can be retried under its key', async () => {
        const { deps, publish } = harness(make());
        deps.messageRouter.sendToChannel.mockRejectedValueOnce(new Error('down'));
        expect((await publish('user:2')).status).toBe(500);
        expect((await publish('user:2')).status).toBe(200);
    });
});
