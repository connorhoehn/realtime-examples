// test/integration/chat-ddb-store-x-chat-service.test.js
//
// Seam test: the chat-messages table store the gateway writes through
// (realtime-modules' `DynamoMessagesTable`, the `DdbChatStore` this app
// used to own until rm 0.99.0) composed with `ChatService` from
// `@connorhoehn/realtime-modules/chat`.
//
// Why this file exists: prior to this test the DDB adapter was
// shape-only smoke tested (per test-coverage-debt-2026-05-19 audit,
// Risk #1) — the first production write to the chat-messages table was
// effectively the integration test. That is a poor place to discover a
// schema regression.
//
// What it pins (5 cases):
//   1. send roundtrip      — handleSendMessage → adapter.putMessage emits
//      a PutItemCommand with the byte-for-byte schema (channelId,
//      messageId, clientId, message, timestamp, ttl, optional metadata)
//      that gateway-origin chat-service.ts has written for ~6 months.
//   2. history fetch        — getChannelHistory → adapter.listMessages
//      emits a QueryCommand with ScanIndexForward:false + Limit, and
//      the chronological reverse the adapter does is respected by the
//      service (oldest-first wire order).
//   3. metadata roundtrip   — non-empty `metadata` is JSON-encoded on
//      put + JSON-decoded on query, surviving the put/query loop end-
//      to-end (mirrors the truncation contract validated upstream by
//      `validateMetadata`).
//   4. empty history        — adapter returns `[]` on no Items; the
//      library's `getChannelHistory` falls through with an empty array
//      (NOT `undefined` / `null`), so `handleGetHistory` ships an empty
//      `messages: []` frame instead of crashing.
//   5. store error          — adapter rejects when DocumentClient throws
//      on PutItemCommand. `_persistMessage` propagates the rejection (so
//      callers' `.catch` fires); `handleSendMessage` swallows it via
//      logger.error per its fire-and-forget contract — operators must
//      see the failure via the logger spy, not via a thrown promise.
//
// Stub strategy: hand-rolled object with `send(command)` that branches
// on `command.constructor.name === 'PutItemCommand' | 'QueryCommand'`.
// Maintains an in-memory bucket keyed by channelId; PutItem appends with
// the AWS attribute-typed shape (`{S: ...}` / `{N: ...}`) so we catch
// schema mismatches without needing DDB-local. QueryCommand replays
// matching items newest-first to mimic `ScanIndexForward:false`. Stays
// close enough to the real DocumentClient response shape (`{Items:
// [...]}` for Query, no body for Put) that any drift in the adapter's
// codec — attribute names, key/value typing, missing fields — surfaces
// in these assertions.

'use strict';

const { DynamoMessagesTable } = require('@connorhoehn/realtime-modules/server/stores/dynamo');
const { ChatService } = require('@connorhoehn/realtime-modules/chat');

// ---- Fixtures ------------------------------------------------------------

class NoopLogger {
    constructor() {
        this.errors = [];
    }
    debug() {}
    info() {}
    warn() {}
    error(...args) { this.errors.push(args); }
}

class MockRouter {
    constructor() {
        this.sent = [];
        this.channelSends = [];
        this.subscribed = [];
    }
    checkChannel() { return true; } // these harnesses are not about channel authorization
    sendToClient(clientId, message) { this.sent.push({ clientId, message }); }
    async sendToChannel(channel, message) { this.channelSends.push({ channel, message }); }
    async subscribeToChannel(clientId, channel) { this.subscribed.push({ clientId, channel }); }
    async unsubscribeFromChannel() {}
}

/**
 * Stub DocumentClient mimicking the @aws-sdk/client-dynamodb v3 surface
 * the adapter actually drives:
 *   - send(PutItemCommand): writes an AWS-typed item into the in-memory
 *     bucket; returns no body (matches DDB PutItem default response).
 *   - send(QueryCommand): replays items for the partition key encoded
 *     in ExpressionAttributeValues[':ch'].S, newest-first (matches
 *     ScanIndexForward:false), capped at Limit; returns `{ Items: [...] }`
 *     with the same attribute-typed shape that DDB returns on query.
 *
 * The bucket stores items in INSERTION order. The stub reverses on read
 * to mimic the DDB SK order produced by `ScanIndexForward:false` —
 * which the adapter then re-reverses, hence end-to-end chronological.
 */
function makeStubDdbClient() {
    const buckets = new Map(); // channelId -> array of AWS-typed Items
    const calls = []; // [{ commandName, input }]

    function send(command) {
        const name = command.constructor.name;
        const input = command.input;
        calls.push({ commandName: name, input });

        if (name === 'PutItemCommand') {
            const item = input.Item;
            const channelId = item.channelId && item.channelId.S;
            if (!channelId) {
                return Promise.reject(new Error('Stub: PutItem missing channelId.S'));
            }
            if (!buckets.has(channelId)) buckets.set(channelId, []);
            buckets.get(channelId).push(item);
            return Promise.resolve({});
        }

        if (name === 'QueryCommand') {
            const channelId =
                input.ExpressionAttributeValues
                && input.ExpressionAttributeValues[':ch']
                && input.ExpressionAttributeValues[':ch'].S;
            const bucket = buckets.get(channelId) || [];
            // ScanIndexForward:false → newest-first.
            const ordered = input.ScanIndexForward === false ? [...bucket].reverse() : [...bucket];
            const limited = typeof input.Limit === 'number' ? ordered.slice(0, input.Limit) : ordered;
            return Promise.resolve({ Items: limited });
        }

        return Promise.reject(new Error(`Stub: unsupported command ${name}`));
    }

    return {
        send: jest.fn(send),
        // test-only helpers
        _calls: calls,
        _seed(channelId, awsTypedItem) {
            if (!buckets.has(channelId)) buckets.set(channelId, []);
            buckets.get(channelId).push(awsTypedItem);
        },
        _buckets: buckets,
    };
}

function makeWiredService(opts = {}) {
    const ddbClient = opts.ddbClient || makeStubDdbClient();
    const tableName = 'chat-messages-test';
    const store = new DynamoMessagesTable({ client: ddbClient, tableName });
    const router = new MockRouter();
    const logger = new NoopLogger();
    const svc = new ChatService({
        messageRouter: router,
        logger,
        chatStore: store,
        // 0.147: a chat send needs an authenticated principal; the sender is taken from it.
        identityResolver: (clientId) => ({ userId: clientId }),
    });
    return { svc, store, ddbClient, router, logger, tableName };
}

// ---- Tests --------------------------------------------------------------

describe('chat-messages store × ChatService — send roundtrip', () => {
    test('handleSendMessage emits a PutItemCommand with the gateway-origin DDB schema', async () => {
        const { svc, ddbClient, router, tableName } = makeWiredService();

        // Pre-join so the send-path subscription check passes.
        svc.clientChannels.addSubscription('client-A', 'room-1');

        await svc.handleSendMessage('client-A', {
            channel: 'room-1',
            message: 'hello world',
            metadata: {},
        });
        // _persistMessage is fire-and-forget; wait for the microtask tail.
        await new Promise((r) => setImmediate(r));

        const puts = ddbClient._calls.filter((c) => c.commandName === 'PutItemCommand');
        expect(puts).toHaveLength(1);

        const put = puts[0].input;
        expect(put.TableName).toBe(tableName);

        const item = put.Item;
        // Schema pinned BYTE-FOR-BYTE against the gateway-origin
        // chat-messages table — operators rely on these attribute names.
        expect(item.channelId).toEqual({ S: 'room-1' });
        expect(item.clientId).toEqual({ S: 'client-A' });
        expect(item.message).toEqual({ S: 'hello world' });
        expect(item.messageId.S).toEqual(expect.any(String));
        expect(item.messageId.S.length).toBeGreaterThan(0);
        expect(item.timestamp.S).toMatch(/^\d{4}-\d{2}-\d{2}T/); // ISO-8601
        // ttl is `{N: '<epoch-seconds-string>'}` (NOT a number).
        expect(item.ttl).toEqual({ N: expect.stringMatching(/^\d+$/) });
        // Empty metadata → adapter MUST omit the attribute entirely
        // (presence with `{}` would change downstream consumer reads).
        expect(item.metadata).toBeUndefined();

        // Live broadcast still fired (the seam is independent of the store).
        expect(router.channelSends).toHaveLength(1);
    });
});

describe('chat-messages store × ChatService — history fetch', () => {
    test('getChannelHistory emits a QueryCommand and returns chronological (oldest-first)', async () => {
        const { svc, ddbClient, tableName } = makeWiredService();

        // Seed three messages in chronological insertion order. The stub
        // will reverse on `ScanIndexForward:false` so the adapter receives
        // newest-first, then re-reverses to hand chronological to the service.
        ddbClient._seed('room-2', {
            channelId: { S: 'room-2' }, messageId: { S: 'm-1' },
            clientId: { S: 'c-1' }, message: { S: 'first' },
            timestamp: { S: '2026-05-19T00:00:01.000Z' },
            ttl: { N: '1' },
        });
        ddbClient._seed('room-2', {
            channelId: { S: 'room-2' }, messageId: { S: 'm-2' },
            clientId: { S: 'c-1' }, message: { S: 'second' },
            timestamp: { S: '2026-05-19T00:00:02.000Z' },
            ttl: { N: '1' },
        });
        ddbClient._seed('room-2', {
            channelId: { S: 'room-2' }, messageId: { S: 'm-3' },
            clientId: { S: 'c-2' }, message: { S: 'third' },
            timestamp: { S: '2026-05-19T00:00:03.000Z' },
            ttl: { N: '1' },
        });

        const history = await svc.getChannelHistory('room-2', 10);

        const queries = ddbClient._calls.filter((c) => c.commandName === 'QueryCommand');
        expect(queries).toHaveLength(1);
        const q = queries[0].input;
        expect(q.TableName).toBe(tableName);
        expect(q.KeyConditionExpression).toBe('channelId = :ch');
        expect(q.ExpressionAttributeValues).toEqual({ ':ch': { S: 'room-2' } });
        expect(q.ScanIndexForward).toBe(false); // newest-first at the DDB layer
        expect(q.Limit).toBe(10);

        // Service hands back chronological (oldest-first).
        expect(history.map((m) => m.message)).toEqual(['first', 'second', 'third']);
        expect(history.map((m) => m.id)).toEqual(['m-1', 'm-2', 'm-3']);
    });

    test('limit is forwarded into Limit and the truncated set respects the cap', async () => {
        const { svc, ddbClient } = makeWiredService();

        for (let i = 1; i <= 5; i++) {
            ddbClient._seed('room-3', {
                channelId: { S: 'room-3' }, messageId: { S: `m-${i}` },
                clientId: { S: 'c' }, message: { S: `msg-${i}` },
                timestamp: { S: `2026-05-19T00:00:0${i}.000Z` },
                ttl: { N: '1' },
            });
        }

        const history = await svc.getChannelHistory('room-3', 2);
        const q = ddbClient._calls.find((c) => c.commandName === 'QueryCommand').input;
        expect(q.Limit).toBe(2);
        // The stub mimics DDB's `Limit` applied AFTER ScanIndexForward:false,
        // so we get the two NEWEST (m-5, m-4) returned newest-first to the
        // adapter, then re-reversed back to chronological for the service.
        expect(history.map((m) => m.id)).toEqual(['m-4', 'm-5']);
    });
});

describe('chat-messages store × ChatService — metadata roundtrip', () => {
    test('non-empty metadata is JSON-encoded on put and JSON-decoded on query', async () => {
        const { svc, ddbClient } = makeWiredService();
        svc.clientChannels.addSubscription('client-A', 'room-md');

        // 0.147: a frame's displayName is dropped (the sender is the principal), so it is not part of the round trip.
        const md = { priority: 'high', tags: ['hi'] };
        await svc.handleSendMessage('client-A', {
            channel: 'room-md',
            message: 'with metadata',
            metadata: md,
        });
        await new Promise((r) => setImmediate(r));

        const put = ddbClient._calls.find((c) => c.commandName === 'PutItemCommand').input;
        // Adapter wraps metadata in `{S: JSON.stringify(...)}` — caught
        // here so a future refactor to `{M: ...}` or raw object would
        // immediately fail this assertion.
        expect(put.Item.metadata).toEqual({ S: JSON.stringify(md) });

        // Read it back through the service. The cache holds the freshly
        // sent message, so to actually exercise the adapter QueryCommand
        // path we evict the cache and re-fetch.
        svc.channelCaches.delete('room-md');
        const history = await svc.getChannelHistory('room-md', 50);
        expect(history).toHaveLength(1);
        expect(history[0].metadata).toEqual(md); // decoded back to the object
        expect(history[0].message).toBe('with metadata');
    });
});

describe('chat-messages store × ChatService — empty history', () => {
    test('adapter returns [] for an unknown channel, service returns [] (not undefined/null)', async () => {
        const { svc, ddbClient } = makeWiredService();

        const history = await svc.getChannelHistory('never-seen-room', 50);

        expect(Array.isArray(history)).toBe(true);
        expect(history).toEqual([]);
        // Still went to the store (cache was empty → adapter was asked).
        expect(ddbClient._calls.filter((c) => c.commandName === 'QueryCommand')).toHaveLength(1);
    });
});

describe('chat-messages store × ChatService — store error propagation', () => {
    test('PutItem rejection bubbles out of _persistMessage and lands in logger.error via handleSendMessage', async () => {
        const ddbClient = {
            send: jest.fn().mockImplementation((command) => {
                if (command.constructor.name === 'PutItemCommand') {
                    return Promise.reject(new Error('ddb-throttled'));
                }
                return Promise.resolve({ Items: [] });
            }),
        };
        const { svc, logger, router } = makeWiredService({ ddbClient });
        svc.clientChannels.addSubscription('client-X', 'room-err');

        // Direct adapter path: the service's `_persistMessage` MUST
        // propagate the rejection. This is the contract callers (the
        // gateway WS handler chain) rely on for retry / DLQ wiring.
        await expect(
            svc._persistMessage({
                id: 'm-1', clientId: 'client-X', channel: 'room-err',
                message: 'doomed', timestamp: '2026-05-19T00:00:00.000Z',
            }),
        ).rejects.toThrow('ddb-throttled');

        // End-to-end path: handleSendMessage's fire-and-forget catch
        // surfaces the failure via logger.error (the operator-visible
        // signal — there is no thrown exception here because the live
        // broadcast must not be blocked by store failures).
        await svc.handleSendMessage('client-X', {
            channel: 'room-err',
            message: 'still tries',
            metadata: {},
        });
        await new Promise((r) => setImmediate(r));

        const persistErrors = logger.errors.filter(
            (args) => typeof args[0] === 'string' && args[0].includes('Failed to persist chat message'),
        );
        expect(persistErrors.length).toBeGreaterThanOrEqual(1);
        // The error message string from the store reached the logger.
        expect(persistErrors[0][1]).toBe('ddb-throttled');

        // realtime-modules >= 0.100: a message the store refused has not been
        // sent. No live broadcast; the sender gets a `store-failed` error (the
        // old "store outage doesn't drop live chat" property is gone by design).
        expect(router.channelSends).toHaveLength(0);
        expect(router.sent.some((s) => s.clientId === 'client-X'
            && s.message?.type === 'error' && s.message?.error?.code === 'store-failed')).toBe(true);
    });
});
