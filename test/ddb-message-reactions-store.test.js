// test/ddb-message-reactions-store.test.js
//
// Unit tests for DdbMessageReactionsStore — durable reactions on messages.
//
// A reaction on a message is channel state: placed by one person, seen by
// everyone, still there after a reload. These pin the two properties that make
// that behave like a toggle rather than a log — reacting twice is one row, and
// un-reacting removes YOUR reaction and nobody else's.

'use strict';

const { DdbMessageReactionsStore } = require('../src/realtime-fanout/chat/adapters/DdbMessageReactionsStore');

function makeDdb(queryItems = []) {
    const sent = [];
    return {
        sent,
        send: jest.fn(async (cmd) => {
            sent.push(cmd);
            if (cmd?.input?.KeyConditionExpression) return { Items: queryItems };
            return {};
        }),
    };
}

const reaction = (over = {}) => ({
    channel: 'general',
    targetId: 'm1',
    emoji: '👍',
    userId: 'u-bob',
    displayName: 'Bob Martinez',
    timestamp: '2026-09-05T08:00:00.000Z',
    ...over,
});

const row = (over = {}) => ({
    channelId: { S: 'general' },
    reactionKey: { S: 'm1|👍|u-bob' },
    targetId: { S: 'm1' },
    emoji: { S: '👍' },
    userId: { S: 'u-bob' },
    displayName: { S: 'Bob Martinez' },
    reactedAt: { S: '2026-09-05T08:00:00.000Z' },
    ...over,
});

describe('DdbMessageReactionsStore', () => {
    it('refuses to construct without a table or a client', () => {
        expect(() => new DdbMessageReactionsStore({ ddbClient: makeDdb() })).toThrow(/tableName/);
        expect(() => new DdbMessageReactionsStore({ tableName: 'chat-reactions' })).toThrow(/ddbClient/);
    });

    it('keys a reaction by target, emoji and owner', async () => {
        const ddb = makeDdb();
        const store = new DdbMessageReactionsStore({ tableName: 'chat-reactions', ddbClient: ddb });
        await store.add(reaction());

        const item = ddb.sent[0].input.Item;
        expect(item.channelId.S).toBe('general');
        expect(item.reactionKey.S).toBe('m1|👍|u-bob');
        expect(item.userId.S).toBe('u-bob');
        expect(item.displayName.S).toBe('Bob Martinez');
        // A reaction must not outlive the message it decorates.
        expect(Number(item.ttl.N)).toBeGreaterThan(Math.floor(Date.now() / 1000));
    });

    it('omits displayName rather than writing an empty one', async () => {
        const ddb = makeDdb();
        const store = new DdbMessageReactionsStore({ tableName: 'chat-reactions', ddbClient: ddb });
        await store.add(reaction({ displayName: undefined }));
        expect(ddb.sent[0].input.Item.displayName).toBeUndefined();
    });

    // Reacting twice is one chip, not two.
    it('overwrites on a repeat rather than adding a row', async () => {
        const ddb = makeDdb();
        const store = new DdbMessageReactionsStore({ tableName: 'chat-reactions', ddbClient: ddb });
        await store.add(reaction());
        await store.add(reaction({ timestamp: '2026-09-05T09:00:00.000Z' }));
        const keys = ddb.sent.map((c) => c.input.Item.reactionKey.S);
        expect(keys).toEqual(['m1|👍|u-bob', 'm1|👍|u-bob']);
    });

    // Two people, same emoji, same message: two independent facts.
    it('separates the same emoji from different people', async () => {
        const ddb = makeDdb();
        const store = new DdbMessageReactionsStore({ tableName: 'chat-reactions', ddbClient: ddb });
        await store.add(reaction());
        await store.add(reaction({ userId: 'u-hank' }));
        const keys = ddb.sent.map((c) => c.input.Item.reactionKey.S);
        expect(new Set(keys).size).toBe(2);
    });

    it('deletes exactly the caller own reaction', async () => {
        const ddb = makeDdb();
        const store = new DdbMessageReactionsStore({ tableName: 'chat-reactions', ddbClient: ddb });
        await store.remove({ channel: 'general', targetId: 'm1', emoji: '👍', userId: 'u-bob' });
        expect(ddb.sent[0].input.Key).toEqual({
            channelId: { S: 'general' },
            reactionKey: { S: 'm1|👍|u-bob' },
        });
    });

    it('reads back everything the channel needs to render chips', async () => {
        const store = new DdbMessageReactionsStore({
            tableName: 'chat-reactions',
            ddbClient: makeDdb([row()]),
        });
        expect(await store.list('general')).toEqual([
            {
                channel: 'general',
                targetId: 'm1',
                emoji: '👍',
                userId: 'u-bob',
                displayName: 'Bob Martinez',
                timestamp: '2026-09-05T08:00:00.000Z',
            },
        ]);
    });

    it('queries only the channel partition', async () => {
        const ddb = makeDdb([]);
        const store = new DdbMessageReactionsStore({ tableName: 'chat-reactions', ddbClient: ddb });
        await store.list('general');
        expect(ddb.sent[0].input.ExpressionAttributeValues).toEqual({ ':c': { S: 'general' } });
    });

    // A row missing part of its key renders as a chip nobody can clear.
    it('drops rows that cannot be grouped or removed', async () => {
        const ddb = makeDdb([row(), row({ userId: undefined }), row({ emoji: undefined })]);
        const store = new DdbMessageReactionsStore({ tableName: 'chat-reactions', ddbClient: ddb });
        expect(await store.list('general')).toHaveLength(1);
    });

    it('returns an empty list for a channel nobody has reacted in', async () => {
        const store = new DdbMessageReactionsStore({ tableName: 'chat-reactions', ddbClient: makeDdb([]) });
        expect(await store.list('quiet')).toEqual([]);
    });
});
