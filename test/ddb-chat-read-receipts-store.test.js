// test/ddb-chat-read-receipts-store.test.js
//
// Unit tests for DdbChatReadReceiptsStore — the DDB adapter behind the
// realtime-modules ChatReadReceiptStore port. Mock ddbClient.send(), no AWS.
//
// The load-bearing behaviour is the conditional write: a cursor moves
// forward or not at all, decided by DynamoDB in one call rather than by a
// read-then-write in the service (two tabs of one person is the ordinary
// case). A refused write must come back as `null`, not an exception — the
// service reads `null` as "nothing happened" and broadcasts nothing.

'use strict';

const { DdbChatReadReceiptsStore } = require('../src/realtime-fanout/chat/adapters/DdbChatReadReceiptsStore');

function makeDdb(handler) {
    const calls = [];
    return {
        _calls: calls,
        send: jest.fn(async (command) => {
            calls.push(command);
            return handler ? handler(command) : {};
        }),
    };
}

const opts = (ddbClient) => ({ ddbClient, tableName: 'chat-reads' });

describe('DdbChatReadReceiptsStore construction', () => {
    it('demands a client and a table name', () => {
        expect(() => new DdbChatReadReceiptsStore({ tableName: 't' })).toThrow(/ddbClient/);
        expect(() => new DdbChatReadReceiptsStore({ ddbClient: makeDdb() })).toThrow(/tableName/);
    });
});

describe('DdbChatReadReceiptsStore.advance', () => {
    it('writes the row with a forward-only condition and a 90-day TTL', async () => {
        const ddb = makeDdb();
        const store = new DdbChatReadReceiptsStore(opts(ddb));
        const out = await store.advance({
            channel: 'room:design',
            userId: 'u-eve',
            readAt: '2026-09-16T09:00:00.000Z',
            updatedAt: '2026-09-16T09:00:01.000Z',
            displayName: 'Eve Thompson',
        });

        expect(out).toMatchObject({ userId: 'u-eve', readAt: '2026-09-16T09:00:00.000Z' });
        const input = ddb._calls[0].input;
        expect(input.TableName).toBe('chat-reads');
        expect(input.Item).toMatchObject({
            channel: { S: 'room:design' },
            userId: { S: 'u-eve' },
            readAt: { S: '2026-09-16T09:00:00.000Z' },
            updatedAt: { S: '2026-09-16T09:00:01.000Z' },
            displayName: { S: 'Eve Thompson' },
        });
        expect(input.ConditionExpression).toBe('attribute_not_exists(readAt) OR readAt < :readAt');
        expect(input.ExpressionAttributeValues[':readAt']).toEqual({ S: '2026-09-16T09:00:00.000Z' });

        const ttl = Number(input.Item.ttl.N);
        const ninetyDays = 90 * 24 * 60 * 60;
        expect(ttl).toBeGreaterThan(Math.floor(Date.now() / 1000) + ninetyDays - 60);
        expect(ttl).toBeLessThan(Math.floor(Date.now() / 1000) + ninetyDays + 60);
    });

    it('omits displayName when there is none', async () => {
        const ddb = makeDdb();
        const store = new DdbChatReadReceiptsStore(opts(ddb));
        await store.advance({ channel: 'c', userId: 'u', readAt: 'a', updatedAt: 'a' });
        expect(ddb._calls[0].input.Item.displayName).toBeUndefined();
    });

    it('answers null — not an exception — when the cursor was already ahead', async () => {
        const ddb = makeDdb(() => {
            const err = new Error('The conditional request failed');
            err.name = 'ConditionalCheckFailedException';
            throw err;
        });
        const store = new DdbChatReadReceiptsStore(opts(ddb));
        await expect(store.advance({ channel: 'c', userId: 'u', readAt: 'a', updatedAt: 'a' })).resolves.toBeNull();
    });

    it('still throws on a real failure', async () => {
        const ddb = makeDdb(() => { throw new Error('ProvisionedThroughputExceeded'); });
        const store = new DdbChatReadReceiptsStore(opts(ddb));
        await expect(store.advance({ channel: 'c', userId: 'u', readAt: 'a', updatedAt: 'a' })).rejects.toThrow(/Throughput/);
    });
});

describe('DdbChatReadReceiptsStore.listReceipts', () => {
    it('queries the channel partition and maps the rows', async () => {
        const ddb = makeDdb(() => ({
            Items: [
                { channel: { S: 'room:design' }, userId: { S: 'u-eve' }, readAt: { S: '2026-09-16T09:00:00.000Z' }, updatedAt: { S: '2026-09-16T09:00:01.000Z' }, displayName: { S: 'Eve' } },
                { channel: { S: 'room:design' }, userId: { S: 'u-bob' }, readAt: { S: '2026-09-16T10:00:00.000Z' } },
            ],
        }));
        const store = new DdbChatReadReceiptsStore(opts(ddb));
        const rows = await store.listReceipts('room:design');
        expect(rows).toEqual([
            { channel: 'room:design', userId: 'u-eve', readAt: '2026-09-16T09:00:00.000Z', updatedAt: '2026-09-16T09:00:01.000Z', displayName: 'Eve' },
            // updatedAt falls back to readAt for a row written by an older build.
            { channel: 'room:design', userId: 'u-bob', readAt: '2026-09-16T10:00:00.000Z', updatedAt: '2026-09-16T10:00:00.000Z' },
        ]);
        expect(ddb._calls[0].input.ExpressionAttributeValues[':c']).toEqual({ S: 'room:design' });
    });

    it('pages until DynamoDB stops handing back a cursor', async () => {
        let call = 0;
        const ddb = makeDdb(() => {
            call += 1;
            return call === 1
                ? { Items: [{ channel: { S: 'c' }, userId: { S: 'u1' }, readAt: { S: 'a' }, updatedAt: { S: 'a' } }], LastEvaluatedKey: { channel: { S: 'c' }, userId: { S: 'u1' } } }
                : { Items: [{ channel: { S: 'c' }, userId: { S: 'u2' }, readAt: { S: 'b' }, updatedAt: { S: 'b' } }] };
        });
        const store = new DdbChatReadReceiptsStore(opts(ddb));
        expect((await store.listReceipts('c')).map((r) => r.userId)).toEqual(['u1', 'u2']);
        expect(ddb._calls).toHaveLength(2);
    });

    it('returns [] for a channel nobody has read', async () => {
        const store = new DdbChatReadReceiptsStore(opts(makeDdb(() => ({}))));
        expect(await store.listReceipts('c')).toEqual([]);
    });
});

describe('DdbChatReadReceiptsStore.deleteReceipt', () => {
    it('deletes by key', async () => {
        const ddb = makeDdb();
        const store = new DdbChatReadReceiptsStore(opts(ddb));
        await store.deleteReceipt('room:design', 'u-eve');
        expect(ddb._calls[0].input.Key).toEqual({ channel: { S: 'room:design' }, userId: { S: 'u-eve' } });
    });

    it('swallows a failed delete — a stale cursor is filtered out before the wire anyway', async () => {
        const warn = jest.fn();
        const ddb = makeDdb(() => { throw new Error('nope'); });
        const store = new DdbChatReadReceiptsStore({ ...opts(ddb), logger: { warn } });
        await expect(store.deleteReceipt('c', 'u')).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalled();
    });
});
