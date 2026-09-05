// test/ddb-pins-store.test.js
//
// Unit tests for DdbPinsStore — the channel-scoped pin index.
//
// A pin is CHANNEL state: set by one person, seen by everyone, outliving the
// session that set it. These pin the properties that make that safe — pinning
// twice is one pin, unpinning something absent is not an error, and the panel
// gets recency order rather than whatever DynamoDB's sort key yields.

'use strict';

const { DdbPinsStore } = require('../src/realtime-fanout/chat/adapters/DdbPinsStore');

function makeDdb(queryItems = []) {
    const sent = [];
    return {
        sent,
        send: jest.fn(async (cmd) => {
            sent.push(cmd);
            // Only the Query command returns rows.
            if (cmd?.input?.KeyConditionExpression) return { Items: queryItems };
            return {};
        }),
    };
}

const row = (messageId, pinnedAt, extra = {}) => ({
    channelId: { S: 'general' },
    messageId: { S: messageId },
    pinnedBy: { S: 'dev-bob' },
    pinnedAt: { S: pinnedAt },
    preview: { S: 'hello' },
    author: { S: 'Hank' },
    ...extra,
});

describe('DdbPinsStore', () => {
    it('refuses to construct without a table or a client', () => {
        expect(() => new DdbPinsStore({ ddbClient: makeDdb() })).toThrow(/tableName/);
        expect(() => new DdbPinsStore({ tableName: 'chat-pins' })).toThrow(/ddbClient/);
    });

    it('writes the pin with who pinned it and a preview', async () => {
        const ddb = makeDdb();
        const store = new DdbPinsStore({ tableName: 'chat-pins', ddbClient: ddb });

        const rec = await store.pin({
            channelId: 'general',
            messageId: 'm1',
            pinnedBy: 'dev-bob',
            text: 'the upload path is live',
            author: 'Hank Anderson',
        });

        expect(rec).toMatchObject({
            channelId: 'general',
            messageId: 'm1',
            pinnedBy: 'dev-bob',
            preview: 'the upload path is live',
            author: 'Hank Anderson',
        });
        const item = ddb.sent[0].input.Item;
        expect(item.channelId.S).toBe('general');
        expect(item.messageId.S).toBe('m1');
        // Retention matches chat-messages, so a pin cannot outlive its message.
        expect(Number(item.ttl.N)).toBeGreaterThan(Math.floor(Date.now() / 1000));
    });

    it('caps the preview so the panel stays scannable', async () => {
        const ddb = makeDdb();
        const store = new DdbPinsStore({ tableName: 'chat-pins', ddbClient: ddb });
        const rec = await store.pin({
            channelId: 'general',
            messageId: 'm1',
            pinnedBy: 'dev-bob',
            text: 'x'.repeat(400),
            author: 'Hank',
        });
        expect(rec.preview.length).toBeLessThanOrEqual(140);
        expect(rec.preview.endsWith('…')).toBe(true);
    });

    it('flattens whitespace, so a multi-line message is one preview line', async () => {
        const store = new DdbPinsStore({ tableName: 'chat-pins', ddbClient: makeDdb() });
        const rec = await store.pin({
            channelId: 'general', messageId: 'm1', pinnedBy: 'b', author: 'H',
            text: '  first\n\n   second  ',
        });
        expect(rec.preview).toBe('first second');
    });

    // Same key overwrites — a double-click pins once rather than rendering twice.
    it('is idempotent on (channel, message)', async () => {
        const ddb = makeDdb();
        const store = new DdbPinsStore({ tableName: 'chat-pins', ddbClient: ddb });
        await store.pin({ channelId: 'c', messageId: 'm1', pinnedBy: 'b', text: 'a', author: 'H' });
        await store.pin({ channelId: 'c', messageId: 'm1', pinnedBy: 'b', text: 'a', author: 'H' });

        const keys = ddb.sent.map((c) => [c.input.Item.channelId.S, c.input.Item.messageId.S]);
        expect(keys).toEqual([['c', 'm1'], ['c', 'm1']]);
    });

    it('deletes by the composite key on unpin', async () => {
        const ddb = makeDdb();
        const store = new DdbPinsStore({ tableName: 'chat-pins', ddbClient: ddb });
        await store.unpin('general', 'm1');
        expect(ddb.sent[0].input.Key).toEqual({
            channelId: { S: 'general' },
            messageId: { S: 'm1' },
        });
    });

    it('lists newest pin first, not sort-key order', async () => {
        // Deliberately returned in a misleading order: DynamoDB sorts by
        // messageId, and "m1" sorts before "m2" regardless of when each was
        // pinned. The panel wants recency.
        const ddb = makeDdb([
            row('m1', '2026-09-01T10:00:00.000Z'),
            row('m2', '2026-09-05T10:00:00.000Z'),
        ]);
        const store = new DdbPinsStore({ tableName: 'chat-pins', ddbClient: ddb });

        const pins = await store.list('general');
        expect(pins.map((p) => p.messageId)).toEqual(['m2', 'm1']);
    });

    it('queries only the channel partition', async () => {
        const ddb = makeDdb([]);
        const store = new DdbPinsStore({ tableName: 'chat-pins', ddbClient: ddb });
        await store.list('general');
        expect(ddb.sent[0].input.ExpressionAttributeValues).toEqual({ ':c': { S: 'general' } });
    });

    // A row without a messageId cannot be jumped to, so it is not a pin.
    it('drops malformed rows rather than rendering dead entries', async () => {
        const ddb = makeDdb([row('m1', '2026-09-05T10:00:00.000Z'), { channelId: { S: 'general' } }]);
        const store = new DdbPinsStore({ tableName: 'chat-pins', ddbClient: ddb });
        expect(await store.list('general')).toHaveLength(1);
    });

    it('returns an empty list for a channel with no pins', async () => {
        const store = new DdbPinsStore({ tableName: 'chat-pins', ddbClient: makeDdb([]) });
        expect(await store.list('quiet')).toEqual([]);
    });
});
