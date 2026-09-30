// test/realtime-fanout/chat/channel-aware-chat-store.test.js
//
// Unit tests for ChannelAwareChatStore.
//
// Verifies:
//   - Default store is used for channels without a registered config.
//   - registerChannelTable creates a dedicated store for the channel.
//   - Subsequent put/list calls for a registered channel use its own store.
//   - Channels without a per-channel table fall back to the default.
//   - unregisterChannel removes routing; subsequent ops use the default store.
//   - registerChannelTable is idempotent (second call with same channel is a no-op).
//   - Constructor throws on missing ddbClient or defaultTableName.
//
// Strategy: a recording DDB client, so we can observe which table received each
// call without needing a real DDB client.

'use strict';

const { ChannelAwareChatStore } = require('../../../src/realtime-fanout/chat/adapters/ChannelAwareChatStore');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create a minimal mock DDB client. */
function makeDdbClient() {
    return {
        send: jest.fn().mockResolvedValue({ Items: [] }),
    };
}

/** Build a minimal ChatMessage. */
function makeMsg(channel = 'ch-default', id = 'msg-1') {
    return {
        id,
        clientId: 'client-1',
        channel,
        message: 'hello',
        timestamp: new Date().toISOString(),
    };
}

/** Silent logger stub. */
const silentLogger = { info: jest.fn(), error: jest.fn() };

// ---------------------------------------------------------------------------
// constructor
// ---------------------------------------------------------------------------

describe('ChannelAwareChatStore constructor', () => {
    test('throws when ddbClient is absent', () => {
        expect(() => new ChannelAwareChatStore({ ddbClient: null, defaultTableName: 'tbl' }))
            .toThrow('ddbClient is required');
    });

    test('throws when defaultTableName is absent', () => {
        expect(() => new ChannelAwareChatStore({ ddbClient: makeDdbClient(), defaultTableName: '' }))
            .toThrow('defaultTableName is required');
    });

    test('constructs successfully with required opts', () => {
        const store = new ChannelAwareChatStore({
            ddbClient: makeDdbClient(),
            defaultTableName: 'chat-messages',
        });
        expect(store).toBeDefined();
    });
});

// ---------------------------------------------------------------------------
// Default store fallback
// ---------------------------------------------------------------------------

describe('ChannelAwareChatStore — default store fallback', () => {
    test('putMessage to unregistered channel hits the default DDB table', async () => {
        const ddb = makeDdbClient();
        const store = new ChannelAwareChatStore({
            ddbClient: ddb,
            defaultTableName: 'default-chat-table',
            logger: silentLogger,
        });

        const msg = makeMsg('unregistered-channel');
        await store.putMessage(msg);

        // ddb.send should have been called once with a PutItemCommand for the default table
        expect(ddb.send).toHaveBeenCalledTimes(1);
        const cmd = ddb.send.mock.calls[0][0];
        expect(cmd.input.TableName).toBe('default-chat-table');
    });

    test('listMessages for unregistered channel queries the default DDB table', async () => {
        const ddb = makeDdbClient();
        const store = new ChannelAwareChatStore({
            ddbClient: ddb,
            defaultTableName: 'default-chat-table',
            logger: silentLogger,
        });

        await store.listMessages('unregistered-channel', 10);

        expect(ddb.send).toHaveBeenCalledTimes(1);
        const cmd = ddb.send.mock.calls[0][0];
        expect(cmd.input.TableName).toBe('default-chat-table');
    });
});

// ---------------------------------------------------------------------------
// registerChannelTable
// ---------------------------------------------------------------------------

describe('ChannelAwareChatStore — registerChannelTable', () => {
    test('putMessage to registered channel uses the per-channel table', async () => {
        const ddb = makeDdbClient();
        const store = new ChannelAwareChatStore({
            ddbClient: ddb,
            defaultTableName: 'default-chat-table',
            logger: silentLogger,
        });

        store.registerChannelTable('room:vip', 'vip-chat-table');

        const msg = makeMsg('room:vip');
        await store.putMessage(msg);

        expect(ddb.send).toHaveBeenCalledTimes(1);
        const cmd = ddb.send.mock.calls[0][0];
        expect(cmd.input.TableName).toBe('vip-chat-table');
    });

    test('listMessages for registered channel queries the per-channel table', async () => {
        const ddb = makeDdbClient();
        const store = new ChannelAwareChatStore({
            ddbClient: ddb,
            defaultTableName: 'default-chat-table',
            logger: silentLogger,
        });

        store.registerChannelTable('room:vip', 'vip-chat-table');
        await store.listMessages('room:vip', 5);

        expect(ddb.send).toHaveBeenCalledTimes(1);
        const cmd = ddb.send.mock.calls[0][0];
        expect(cmd.input.TableName).toBe('vip-chat-table');
    });

    test('unregistered channels still use default table after a different channel is registered', async () => {
        const ddb = makeDdbClient();
        const store = new ChannelAwareChatStore({
            ddbClient: ddb,
            defaultTableName: 'default-chat-table',
            logger: silentLogger,
        });

        store.registerChannelTable('room:vip', 'vip-chat-table');

        // Put to a different channel — should hit default
        await store.putMessage(makeMsg('room:general'));
        const cmd = ddb.send.mock.calls[0][0];
        expect(cmd.input.TableName).toBe('default-chat-table');
    });

    test('registerChannelTable is idempotent — second call with same channel is a no-op', async () => {
        const ddb = makeDdbClient();
        const store = new ChannelAwareChatStore({
            ddbClient: ddb,
            defaultTableName: 'default-chat-table',
            logger: silentLogger,
        });

        // Register twice — second call should not overwrite
        store.registerChannelTable('room:vip', 'vip-table-v1');
        store.registerChannelTable('room:vip', 'vip-table-v2'); // ignored

        await store.putMessage(makeMsg('room:vip'));
        const cmd = ddb.send.mock.calls[0][0];
        // Still uses v1 table (first registration wins)
        expect(cmd.input.TableName).toBe('vip-table-v1');
    });
});

// ---------------------------------------------------------------------------
// unregisterChannel
// ---------------------------------------------------------------------------

describe('ChannelAwareChatStore — unregisterChannel', () => {
    test('after unregisterChannel, ops fall back to default store', async () => {
        const ddb = makeDdbClient();
        const store = new ChannelAwareChatStore({
            ddbClient: ddb,
            defaultTableName: 'default-chat-table',
            logger: silentLogger,
        });

        store.registerChannelTable('room:vip', 'vip-chat-table');
        store.unregisterChannel('room:vip');

        await store.putMessage(makeMsg('room:vip'));
        const cmd = ddb.send.mock.calls[0][0];
        expect(cmd.input.TableName).toBe('default-chat-table');
    });

    test('unregisterChannel on unknown channel is a no-op (no throw)', () => {
        const store = new ChannelAwareChatStore({
            ddbClient: makeDdbClient(),
            defaultTableName: 'default-chat-table',
            logger: silentLogger,
        });
        expect(() => store.unregisterChannel('non-existent')).not.toThrow();
    });
});
