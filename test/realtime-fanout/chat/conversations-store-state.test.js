// test/realtime-fanout/chat/conversations-store-state.test.js
//
// Per-person conversation state on DdbConversationsStore: pin, mute,
// mark-unread, and the two things that make them worth having —
//
//   1. a message landing in the thread must NOT wipe them (the store used
//      to Put the whole row, so every message silently unpinned and
//      unmuted every conversation it touched), and
//   2. the notification fan-out must be able to ask "who has muted this?"
//      cheaply, and must answer "nobody" rather than throw when it cannot.
//
// The DDB client is a stub that records the commands it is handed, so the
// assertions are about the expressions the store writes.

'use strict';

const { DdbConversationsStore } = require('../../../src/realtime-fanout/chat/adapters/DdbConversationsStore');

/** A stub DDB client that records commands and replays queued responses. */
function makeDdb(responses = []) {
    const sent = [];
    const queue = [...responses];
    return {
        sent,
        send: jest.fn(async (cmd) => {
            sent.push({ name: cmd.constructor.name, input: cmd.input });
            return queue.length ? queue.shift() : {};
        }),
    };
}

const makeStore = (ddb) => new DdbConversationsStore({
    ddbClient: ddb,
    tableName: 'chat-conversations',
    logger: { warn: jest.fn() },
});

const message = (over = {}) => ({
    id: 'm1',
    clientId: 'c1',
    channel: 'room:design',
    message: 'hello',
    timestamp: '2026-09-16T12:00:00.000Z',
    userId: 'dev-carol',
    ...over,
});

// ---------------------------------------------------------------------------
// recordMessage must not clobber the person's own state
// ---------------------------------------------------------------------------

describe('recordMessage', () => {
    test('updates only the message fields, so a pin survives the next message', async () => {
        const ddb = makeDdb();
        await makeStore(ddb).recordMessage({
            channel: 'room:design',
            members: ['dev-eve', 'dev-carol'],
            message: message(),
        });

        expect(ddb.sent).toHaveLength(2);
        for (const cmd of ddb.sent) {
            expect(cmd.name).toBe('UpdateItemCommand');
            const expr = cmd.input.UpdateExpression;
            expect(expr).toContain('lastMessageAt = :at');
            expect(expr).toContain('lastMessagePreview = :preview');
            expect(expr).toContain('lastMessageUserId = :sender');
            // The four that belong to the reader, not to the message:
            expect(expr).not.toMatch(/pinned/);
            expect(expr).not.toMatch(/mutedUntil/);
            expect(expr).not.toMatch(/unreadFrom/);
            expect(expr).not.toMatch(/section/);
            expect(expr).not.toMatch(/REMOVE/);
        }
        expect(ddb.sent.map((c) => c.input.Key.userId.S)).toEqual(['dev-eve', 'dev-carol']);
    });

    test('leaves lastMessageUserId alone when the message carries no sender', async () => {
        const ddb = makeDdb();
        await makeStore(ddb).recordMessage({
            channel: 'room:design',
            members: ['dev-eve'],
            message: message({ userId: undefined }),
        });
        expect(ddb.sent[0].input.UpdateExpression).not.toContain('lastMessageUserId');
    });

    test('a write that fails is logged and swallowed — the message already persisted', async () => {
        const ddb = makeDdb();
        ddb.send.mockRejectedValueOnce(new Error('ddb down'));
        const logger = { warn: jest.fn() };
        const store = new DdbConversationsStore({ ddbClient: ddb, tableName: 't', logger });
        await expect(store.recordMessage({ channel: 'c', members: ['u'], message: message() })).resolves.toBeUndefined();
        expect(logger.warn).toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// The three setters
// ---------------------------------------------------------------------------

describe('per-person state', () => {
    test('setPinned creates the row when there is none — you can pin a thread you never posted in', async () => {
        const ddb = makeDdb([{ Attributes: { channel: { S: 'room:design' }, pinned: { BOOL: true } } }]);
        const row = await makeStore(ddb).setPinned('dev-eve', 'room:design', true);

        const cmd = ddb.sent[0];
        expect(cmd.name).toBe('UpdateItemCommand');
        expect(cmd.input.Key).toEqual({ userId: { S: 'dev-eve' }, channel: { S: 'room:design' } });
        expect(cmd.input.UpdateExpression).toContain('pinned = :pinned');
        // seeded like recordJoin so a pin-only row is well formed
        expect(cmd.input.UpdateExpression).toContain('peers = if_not_exists(peers, :peers)');
        expect(cmd.input.UpdateExpression).toContain('#ttl = :ttl');
        expect(cmd.input.ReturnValues).toBe('ALL_NEW');
        expect(row).toMatchObject({ userId: 'dev-eve', channel: 'room:design', pinned: true });
    });

    test('unpinning writes false rather than removing it', async () => {
        const ddb = makeDdb([{ Attributes: { pinned: { BOOL: false } } }]);
        await makeStore(ddb).setPinned('dev-eve', 'room:design', false);
        expect(ddb.sent[0].input.ExpressionAttributeValues[':pinned']).toEqual({ BOOL: false });
        expect(ddb.sent[0].input.UpdateExpression).not.toContain('REMOVE');
    });

    test('setMuted stores the instant; null REMOVEs it so "not muted" is an absent value', async () => {
        const ddb = makeDdb([{ Attributes: {} }, { Attributes: {} }]);
        const store = makeStore(ddb);

        await store.setMuted('dev-eve', 'general', '2026-09-17T00:00:00.000Z');
        expect(ddb.sent[0].input.UpdateExpression).toContain('mutedUntil = :mutedUntil');
        expect(ddb.sent[0].input.ExpressionAttributeValues[':mutedUntil']).toEqual({ S: '2026-09-17T00:00:00.000Z' });

        await store.setMuted('dev-eve', 'general', null);
        expect(ddb.sent[1].input.UpdateExpression).toMatch(/REMOVE mutedUntil/);
        expect(ddb.sent[1].input.ExpressionAttributeValues[':mutedUntil']).toBeUndefined();
    });

    test('setUnreadFrom stores the instant, and null clears it', async () => {
        const ddb = makeDdb([{ Attributes: {} }, { Attributes: {} }]);
        const store = makeStore(ddb);
        await store.setUnreadFrom('dev-eve', 'general', '2026-09-16T11:00:00.000Z');
        expect(ddb.sent[0].input.UpdateExpression).toContain('unreadFrom = :unreadFrom');
        await store.setUnreadFrom('dev-eve', 'general', null);
        expect(ddb.sent[1].input.UpdateExpression).toMatch(/REMOVE unreadFrom/);
    });

    test('setSection stores the label, and null REMOVEs it back to the default grouping', async () => {
        const ddb = makeDdb([
            { Attributes: { section: { S: 'Work' } } },
            { Attributes: {} },
        ]);
        const store = makeStore(ddb);

        const row = await store.setSection('dev-eve', 'general', 'Work');
        // keyed (userId, channel) — dev-eve filing "general" under Work never
        // touches, or is visible on, any other user's row for that channel.
        expect(ddb.sent[0].input.Key).toEqual({ userId: { S: 'dev-eve' }, channel: { S: 'general' } });
        expect(ddb.sent[0].input.UpdateExpression).toContain('#section = :section');
        expect(ddb.sent[0].input.ExpressionAttributeValues[':section']).toEqual({ S: 'Work' });
        expect(row).toMatchObject({ section: 'Work' });

        await store.setSection('dev-eve', 'general', null);
        expect(ddb.sent[1].input.UpdateExpression).toMatch(/REMOVE #section/);
        expect(ddb.sent[1].input.ExpressionAttributeValues[':section']).toBeUndefined();
    });

    // SECTION is on DynamoDB's reserved-word list. A bare one parses fine in
    // any mock and fails only on the real service, with a ValidationException
    // at the moment somebody first files a chat under a label — so the rule is
    // asserted here rather than left to be discovered in an environment that
    // has a real table in it.
    test('never names `section` bare in an expression — it is a reserved word', async () => {
        const ddb = makeDdb([{ Attributes: {} }, { Attributes: {} }]);
        const store = makeStore(ddb);
        await store.setSection('dev-eve', 'general', 'Work');
        await store.setSection('dev-eve', 'general', null);
        for (const call of ddb.sent) {
            expect(call.input.ExpressionAttributeNames['#section']).toBe('section');
            // every occurrence is a placeholder — `#section` or `:section` —
            // never the attribute name itself
            expect(call.input.UpdateExpression).not.toMatch(/(^|[^#:\w])section\b/);
        }
    });
});

// ---------------------------------------------------------------------------
// Reading it back
// ---------------------------------------------------------------------------

describe('listForUser', () => {
    test('projects the person\'s own state onto each row', async () => {
        const ddb = makeDdb([{
            Items: [
                {
                    channel: { S: 'general' },
                    peers: { S: '["dev-eve"]' },
                    lastMessageAt: { S: '2026-09-16T10:00:00.000Z' },
                    lastMessagePreview: { S: 'hi' },
                    lastMessageUserId: { S: 'dev-carol' },
                    pinned: { BOOL: true },
                    mutedUntil: { S: '2026-09-17T00:00:00.000Z' },
                    unreadFrom: { S: '2026-09-16T09:00:00.000Z' },
                    section: { S: 'Work' },
                },
                {
                    channel: { S: 'room:design' },
                    peers: { S: '["dev-eve"]' },
                    lastMessageAt: { S: '2026-09-16T11:00:00.000Z' },
                    lastMessagePreview: { S: 'later' },
                },
            ],
        }]);
        const rows = await makeStore(ddb).listForUser('dev-eve');

        // newest activity first
        expect(rows.map((r) => r.channel)).toEqual(['room:design', 'general']);
        expect(rows[1]).toMatchObject({
            pinned: true,
            mutedUntil: '2026-09-17T00:00:00.000Z',
            unreadFrom: '2026-09-16T09:00:00.000Z',
            section: 'Work',
        });
        // a row that was never pinned or muted reads as plainly not pinned
        expect(rows[0]).toMatchObject({ pinned: false, mutedUntil: null, unreadFrom: null, section: null });
    });
});

// ---------------------------------------------------------------------------
// The mute lookup the notification fan-out makes on every message
// ---------------------------------------------------------------------------

describe('mutedMembers', () => {
    const NOW = new Date('2026-09-16T12:00:00.000Z');

    test('answers only those muted past now, in one batched read', async () => {
        const ddb = makeDdb([{
            Responses: {
                'chat-conversations': [
                    { userId: { S: 'dev-eve' }, mutedUntil: { S: '2026-09-17T00:00:00.000Z' } },  // muted
                    { userId: { S: 'dev-bob' }, mutedUntil: { S: '2026-09-16T09:00:00.000Z' } },  // expired
                    { userId: { S: 'dev-dave' } },                                                 // never muted
                ],
            },
        }]);
        const muted = await makeStore(ddb).mutedMembers('general', ['dev-eve', 'dev-bob', 'dev-dave'], NOW);

        expect([...muted]).toEqual(['dev-eve']);
        expect(ddb.sent).toHaveLength(1);
        expect(ddb.sent[0].name).toBe('BatchGetItemCommand');
        expect(ddb.sent[0].input.RequestItems['chat-conversations'].ProjectionExpression).toBe('userId, mutedUntil');
    });

    test('asks nothing when there is nobody to ask about', async () => {
        const ddb = makeDdb();
        expect([...await makeStore(ddb).mutedMembers('general', [], NOW)]).toEqual([]);
        expect(ddb.send).not.toHaveBeenCalled();
    });

    test('a failed lookup means nobody is muted — a stray notification beats a lost one', async () => {
        const ddb = makeDdb();
        ddb.send.mockRejectedValueOnce(new Error('ddb down'));
        const logger = { warn: jest.fn() };
        const store = new DdbConversationsStore({ ddbClient: ddb, tableName: 'chat-conversations', logger });
        expect([...await store.mutedMembers('general', ['dev-eve'], NOW)]).toEqual([]);
        expect(logger.warn).toHaveBeenCalled();
    });

    test('chunks past the 100-key BatchGetItem cap', async () => {
        const many = Array.from({ length: 150 }, (_, i) => `u${i}`);
        const ddb = makeDdb([{ Responses: {} }, { Responses: {} }]);
        await makeStore(ddb).mutedMembers('general', many, NOW);
        expect(ddb.sent).toHaveLength(2);
        expect(ddb.sent[0].input.RequestItems['chat-conversations'].Keys).toHaveLength(100);
        expect(ddb.sent[1].input.RequestItems['chat-conversations'].Keys).toHaveLength(50);
    });
});
