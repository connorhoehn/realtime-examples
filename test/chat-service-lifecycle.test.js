// test/chat-service-lifecycle.test.js
//
// Tests for ChatService methods with zero prior coverage:
//   broadcastMessage, _persistMessage, _loadHistoryFromDynamo, shutdown.

'use strict';

const mockRegisterCleanupHandler = jest.fn();
const mockGetCoordinator = jest.fn(() => ({
    registerCleanupHandler: mockRegisterCleanupHandler,
}));
jest.mock('../src/services/ownership-cleanup-coordinator', () => ({
    getOwnershipCleanupCoordinator: mockGetCoordinator,
}));

const ChatService = require('../src/realtime-fanout/chat-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class SpyLogger {
    constructor() { this.debugs = []; this.infos = []; this.errors = []; }
    debug(msg) { this.debugs.push(msg); }
    info(msg)  { this.infos.push(msg); }
    warn() {}
    error(msg, extra) { this.errors.push({ msg, extra }); }
}

function makeRouter(redisAvailable = true) {
    return {
        redisAvailable,
        sendToClient: jest.fn(),
        sendToChannel: jest.fn().mockResolvedValue(undefined),
        subscribeToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientData: jest.fn().mockReturnValue(null),
    };
}

function makeDynamo() {
    return {
        send: jest.fn().mockResolvedValue({ Items: [] }),
    };
}

function makeService(opts = {}) {
    const router = opts.router || makeRouter();
    const logger = opts.logger || new NoopLogger();
    const dynamo = 'dynamo' in opts ? opts.dynamo : null;
    const svc = new ChatService(router, logger, null, dynamo);
    return { svc, router, logger };
}

afterEach(() => jest.clearAllMocks());

// ─── broadcastMessage ─────────────────────────────────────────────────────────

describe('ChatService — broadcastMessage', () => {
    test('sends a chat:message envelope to the channel', async () => {
        const { svc, router } = makeService();
        await svc.shutdown();

        const msgData = { id: 'm1', clientId: 'c1', channel: 'room:1', message: 'hello' };
        await svc.broadcastMessage('room:1', msgData);

        expect(router.sendToChannel).toHaveBeenCalledWith(
            'room:1',
            expect.objectContaining({
                type: 'chat',
                action: 'message',
                channel: 'room:1',
                message: msgData,
            }),
        );
    });

    test('logs debug when redis is unavailable', async () => {
        const logger = new SpyLogger();
        const router = makeRouter(false);
        const svc = new ChatService(router, logger);
        await svc.shutdown();

        await svc.broadcastMessage('room:1', { clientId: 'c1', channel: 'room:1', message: 'hi' });

        expect(logger.debugs.some((m) => /local/.test(m))).toBe(true);
    });

    test('does NOT log debug when redis is available', async () => {
        const logger = new SpyLogger();
        const router = makeRouter(true);
        const svc = new ChatService(router, logger);
        await svc.shutdown();

        await svc.broadcastMessage('room:1', { clientId: 'c1', channel: 'room:1', message: 'hi' });

        expect(logger.debugs.some((m) => /local/.test(m))).toBe(false);
    });
});

// ─── _persistMessage ──────────────────────────────────────────────────────────

describe('ChatService — _persistMessage', () => {
    test('is a no-op when dynamoClient is null', async () => {
        const { svc } = makeService({ dynamo: null });
        await svc.shutdown();

        await expect(svc._persistMessage({
            channel: 'room:1', id: 'm1', clientId: 'c1', message: 'hi',
            timestamp: new Date().toISOString(), metadata: {},
        })).resolves.not.toThrow();
    });

    test('calls dynamoClient.send with the correct PutItemCommand shape', async () => {
        const dynamo = makeDynamo();
        const { svc } = makeService({ dynamo });
        await svc.shutdown();

        const msgData = {
            channel: 'room:1',
            id: 'm-abc',
            clientId: 'c1',
            message: 'hello world',
            timestamp: '2026-01-01T00:00:00.000Z',
            metadata: {},
        };
        await svc._persistMessage(msgData);

        expect(dynamo.send).toHaveBeenCalledTimes(1);
        const [cmd] = dynamo.send.mock.calls[0];
        // PutItemCommand carries the table name and item
        expect(cmd.input.TableName).toBeDefined();
        expect(cmd.input.Item.channelId.S).toBe('room:1');
        expect(cmd.input.Item.messageId.S).toBe('m-abc');
        expect(cmd.input.Item.message.S).toBe('hello world');
    });

    test('includes metadata field when metadata is non-empty', async () => {
        const dynamo = makeDynamo();
        const { svc } = makeService({ dynamo });
        await svc.shutdown();

        await svc._persistMessage({
            channel: 'room:1', id: 'm1', clientId: 'c1', message: 'hi',
            timestamp: new Date().toISOString(),
            metadata: { reaction: 'thumbs-up' },
        });

        const [cmd] = dynamo.send.mock.calls[0];
        expect(cmd.input.Item.metadata).toBeDefined();
        expect(JSON.parse(cmd.input.Item.metadata.S)).toEqual({ reaction: 'thumbs-up' });
    });

    test('omits metadata field when metadata is empty object', async () => {
        const dynamo = makeDynamo();
        const { svc } = makeService({ dynamo });
        await svc.shutdown();

        await svc._persistMessage({
            channel: 'room:1', id: 'm1', clientId: 'c1', message: 'hi',
            timestamp: new Date().toISOString(), metadata: {},
        });

        const [cmd] = dynamo.send.mock.calls[0];
        expect(cmd.input.Item.metadata).toBeUndefined();
    });
});

// ─── _loadHistoryFromDynamo ───────────────────────────────────────────────────

describe('ChatService — _loadHistoryFromDynamo', () => {
    test('returns empty array when dynamoClient is null', async () => {
        const { svc } = makeService({ dynamo: null });
        await svc.shutdown();

        const result = await svc._loadHistoryFromDynamo('room:1', 10);

        expect(result).toEqual([]);
    });

    test('returns empty array when DynamoDB returns no items', async () => {
        const dynamo = makeDynamo(); // defaults to { Items: [] }
        const { svc } = makeService({ dynamo });
        await svc.shutdown();

        const result = await svc._loadHistoryFromDynamo('room:1', 10);

        expect(result).toEqual([]);
    });

    test('maps DynamoDB items to message shape and reverses to chronological order', async () => {
        const dynamo = makeDynamo();
        dynamo.send.mockResolvedValue({
            Items: [
                // DynamoDB returns newest-first
                { messageId: { S: 'm2' }, clientId: { S: 'c1' }, channelId: { S: 'room:1' }, message: { S: 'second' }, timestamp: { S: 't2' } },
                { messageId: { S: 'm1' }, clientId: { S: 'c1' }, channelId: { S: 'room:1' }, message: { S: 'first' },  timestamp: { S: 't1' } },
            ],
        });
        const { svc } = makeService({ dynamo });
        await svc.shutdown();

        const result = await svc._loadHistoryFromDynamo('room:1', 10);

        // reversed → chronological: m1 then m2
        expect(result[0].id).toBe('m1');
        expect(result[1].id).toBe('m2');
    });

    test('returns empty array and logs error when DynamoDB throws', async () => {
        const logger = new SpyLogger();
        const dynamo = makeDynamo();
        dynamo.send.mockRejectedValue(new Error('table not found'));
        const svc = new ChatService(makeRouter(), logger, null, dynamo);
        await svc.shutdown();

        const result = await svc._loadHistoryFromDynamo('room:1', 10);

        expect(result).toEqual([]);
        expect(logger.errors.length).toBeGreaterThan(0);
    });
});

// ─── shutdown ─────────────────────────────────────────────────────────────────

describe('ChatService — shutdown', () => {
    test('clears _cleanupInterval and nullifies it', async () => {
        const { svc } = makeService();
        expect(svc._cleanupInterval).not.toBeNull();

        await svc.shutdown();

        expect(svc._cleanupInterval).toBeNull();
    });

    test('clears clientChannels and channelCaches maps', async () => {
        const { svc } = makeService();
        svc.clientChannels.set('c1', new Set(['room:1']));
        svc.getChannelCache('room:1');

        await svc.shutdown();

        expect(svc.clientChannels.size).toBe(0);
        expect(svc.channelCaches.size).toBe(0);
    });

    test('is safe to call when _cleanupInterval is already null', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        await expect(svc.shutdown()).resolves.not.toThrow();
    });
});
