// test/ddb-chat-store.test.js
//
// Unit tests for DdbChatStore — the DDB adapter for chat message persistence.
//
// Uses a mock ddbClient.send() — no real AWS credentials required.
// Covers:
//   - constructor: throws when ddbClient or tableName is missing
//   - putMessage: builds correct DDB item (channelId, messageId, clientId,
//     message, timestamp, TTL), includes metadata JSON when non-empty,
//     omits metadata when empty / absent
//   - putMessage: TTL is approximately 90 days from now
//   - listMessages: returns [] when no items
//   - listMessages: maps DDB rows to ChatMessage (with metadata parse)
//   - listMessages: reverses query result to chronological order (oldest first)
//   - listMessages: passes limit to DDB query
//   - listMessages: defaults metadata to {} when not stored

'use strict';

const { DdbChatStore } = require('../src/realtime-fanout/chat/adapters/DdbChatStore');

// ---------------------------------------------------------------------------
// Mock DDB client
// ---------------------------------------------------------------------------

function makeDdb(responses = {}) {
    const calls = [];
    return {
        _calls: calls,
        send: jest.fn(async (command) => {
            calls.push(command);
            const name = command.constructor.name;
            if (name in responses) {
                const r = responses[name];
                return typeof r === 'function' ? r(command) : r;
            }
            return {};
        }),
    };
}

// Build a DDB item row as it would appear in a QueryCommand result.
function makeRow({ id = 'msg-1', clientId = 'c-1', channel = 'general',
    message = 'hello', timestamp = '2026-05-21T00:00:00Z', metadata = null } = {}) {
    const item = {
        messageId: { S: id },
        clientId: { S: clientId },
        channelId: { S: channel },
        message: { S: message },
        timestamp: { S: timestamp },
    };
    if (metadata) item.metadata = { S: JSON.stringify(metadata) };
    return item;
}

// ---------------------------------------------------------------------------
// constructor
// ---------------------------------------------------------------------------

describe('DdbChatStore constructor', () => {
    test('throws when ddbClient is missing', () => {
        expect(() => new DdbChatStore({ tableName: 't' })).toThrow('ddbClient is required');
    });

    test('throws when tableName is missing', () => {
        const ddb = makeDdb();
        expect(() => new DdbChatStore({ ddbClient: ddb })).toThrow('tableName is required');
    });

    test('constructs successfully with valid opts', () => {
        const store = new DdbChatStore({ ddbClient: makeDdb(), tableName: 'chat' });
        expect(store).toBeDefined();
    });
});

// ---------------------------------------------------------------------------
// putMessage
// ---------------------------------------------------------------------------

describe('DdbChatStore.putMessage', () => {
    test('sends PutItemCommand with correct key and message fields', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        await store.putMessage({
            id: 'msg-42',
            clientId: 'c-1',
            channel: 'general',
            message: 'Hello world',
            timestamp: '2026-05-21T12:00:00Z',
            metadata: {},
        });
        const item = ddb._calls[0].input.Item;
        expect(item.channelId.S).toBe('general');
        expect(item.messageId.S).toBe('msg-42');
        expect(item.clientId.S).toBe('c-1');
        expect(item.message.S).toBe('Hello world');
        expect(item.timestamp.S).toBe('2026-05-21T12:00:00Z');
    });

    test('TTL is approximately 90 days from now', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        const before = Math.floor(Date.now() / 1000) + 90 * 24 * 60 * 60;
        await store.putMessage({ id: 'm', clientId: 'c', channel: 'ch', message: 'x', timestamp: 't', metadata: {} });
        const after = Math.floor(Date.now() / 1000) + 90 * 24 * 60 * 60;
        const ttl = parseInt(ddb._calls[0].input.Item.ttl.N, 10);
        expect(ttl).toBeGreaterThanOrEqual(before - 1);
        expect(ttl).toBeLessThanOrEqual(after + 1);
    });

    test('includes metadata as JSON string when non-empty', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        await store.putMessage({
            id: 'm', clientId: 'c', channel: 'ch', message: 'x', timestamp: 't',
            metadata: { userId: 'u-1', replyTo: 'msg-0' },
        });
        const item = ddb._calls[0].input.Item;
        expect(item.metadata).toBeDefined();
        expect(JSON.parse(item.metadata.S)).toEqual({ userId: 'u-1', replyTo: 'msg-0' });
    });

    test('omits metadata when empty object', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        await store.putMessage({ id: 'm', clientId: 'c', channel: 'ch', message: 'x', timestamp: 't', metadata: {} });
        expect(ddb._calls[0].input.Item.metadata).toBeUndefined();
    });

    test('omits metadata when falsy', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        await store.putMessage({ id: 'm', clientId: 'c', channel: 'ch', message: 'x', timestamp: 't', metadata: null });
        expect(ddb._calls[0].input.Item.metadata).toBeUndefined();
    });
});

// ---------------------------------------------------------------------------
// listMessages
// ---------------------------------------------------------------------------

describe('DdbChatStore.listMessages', () => {
    test('returns empty array when no items', async () => {
        const ddb = makeDdb({ QueryCommand: { Items: [] } });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        expect(await store.listMessages('general', 10)).toEqual([]);
    });

    test('returns empty array when Items is undefined', async () => {
        const ddb = makeDdb({ QueryCommand: {} });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        expect(await store.listMessages('general', 10)).toEqual([]);
    });

    test('maps DDB rows to ChatMessage shape', async () => {
        const ddb = makeDdb({
            QueryCommand: {
                Items: [
                    makeRow({ id: 'msg-1', clientId: 'c-1', channel: 'general', message: 'hi', timestamp: '2026-05-21T01:00:00Z' }),
                ],
            },
        });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        const [msg] = await store.listMessages('general', 5);
        expect(msg.id).toBe('msg-1');
        expect(msg.clientId).toBe('c-1');
        expect(msg.channel).toBe('general');
        expect(msg.message).toBe('hi');
        expect(msg.timestamp).toBe('2026-05-21T01:00:00Z');
    });

    test('reverses DDB result so oldest message is first (chronological)', async () => {
        // DDB returns newest-first (ScanIndexForward: false); adapter reverses
        const ddb = makeDdb({
            QueryCommand: {
                Items: [
                    makeRow({ id: 'newest', timestamp: '2026-05-21T03:00:00Z' }),
                    makeRow({ id: 'middle', timestamp: '2026-05-21T02:00:00Z' }),
                    makeRow({ id: 'oldest', timestamp: '2026-05-21T01:00:00Z' }),
                ],
            },
        });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        const msgs = await store.listMessages('general', 3);
        expect(msgs[0].id).toBe('oldest');
        expect(msgs[1].id).toBe('middle');
        expect(msgs[2].id).toBe('newest');
    });

    test('passes limit to DDB query', async () => {
        const ddb = makeDdb({ QueryCommand: { Items: [] } });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        await store.listMessages('ch', 25);
        expect(ddb._calls[0].input.Limit).toBe(25);
    });

    test('queries with ScanIndexForward: false (newest-first from DDB)', async () => {
        const ddb = makeDdb({ QueryCommand: { Items: [] } });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        await store.listMessages('ch', 5);
        expect(ddb._calls[0].input.ScanIndexForward).toBe(false);
    });

    test('deserializes metadata JSON from stored rows', async () => {
        const meta = { userId: 'u-1', threadId: 'th-5' };
        const ddb = makeDdb({
            QueryCommand: { Items: [makeRow({ metadata: meta })] },
        });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        const [msg] = await store.listMessages('ch', 1);
        expect(msg.metadata).toEqual(meta);
    });

    test('defaults metadata to {} when not stored in row', async () => {
        const ddb = makeDdb({
            QueryCommand: { Items: [makeRow()] }, // no metadata in makeRow default
        });
        const store = new DdbChatStore({ ddbClient: ddb, tableName: 'chat' });
        const [msg] = await store.listMessages('ch', 1);
        expect(msg.metadata).toEqual({});
    });
});
