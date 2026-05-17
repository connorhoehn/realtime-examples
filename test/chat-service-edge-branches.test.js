// test/chat-service-edge-branches.test.js
//
// Pins remaining uncovered branches in src/realtime-fanout/chat-service.ts:
// validateMetadata oversized path (displayName truthy/falsy), periodic
// cache-cleanup interval (size==0 / size>0), slow-handler warn,
// _loadHistoryFromDynamo success/missing-Items/metadata-arms, sendToClient
// null-router throw, and sendError metricsCollector branch.

'use strict';

const ChatService = require('../src/realtime-fanout/chat-service');
const { CHAT_CACHE_CLEANUP_INTERVAL_MS, MAX_METADATA_SIZE } = require('../src/config/constants');

class SpyLogger {
    constructor() { this.errors = []; this.infos = []; this.warns = []; this.debugs = []; }
    debug(...a) { this.debugs.push(a); }
    info(...a) { this.infos.push(a); }
    warn(...a) { this.warns.push(a); }
    error(...a) { this.errors.push(a); }
}

class MockRouter {
    constructor(clientData) {
        this.sent = [];
        this.subscribed = [];
        this.unsubscribed = [];
        this.channelSends = [];
        this.redisAvailable = true;
        this._clientData = clientData;
    }
    sendToClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async subscribeToChannel(clientId, ch) { this.subscribed.push({ clientId, ch }); }
    async unsubscribeFromChannel(clientId, ch) { this.unsubscribed.push({ clientId, ch }); }
    async sendToChannel(channel, msg) { this.channelSends.push({ channel, message: msg }); }
    getClientData() { return this._clientData; }
}

function makeService({ metricsCollector = null, dynamoClient = null, clientData } = {}) {
    const data = clientData || {
        clientId: 'c-1',
        userContext: { userId: 'u-1', roles: ['member'], channels: ['room'], isAdmin: true },
    };
    const router = new MockRouter(data);
    const logger = new SpyLogger();
    const svc = new ChatService(router, logger, metricsCollector, dynamoClient);
    return { svc, router, logger };
}

// Make sure tests don't leak cleanup intervals into the worker.
afterEach(() => {
    jest.useRealTimers();
});

// ─── validateMetadata oversized path (id 4 line 40) ─────────────────────────

describe('ChatService — oversized metadata _truncated branch', () => {
    test('falls back to provided displayName when over size limit', async () => {
        const { svc, router } = makeService();
        await svc.handleJoinChannel('c-1', { channel: 'room' });

        const bigField = 'x'.repeat(MAX_METADATA_SIZE + 100);
        await svc.handleSendMessage('c-1', {
            channel: 'room',
            message: 'hello',
            metadata: { displayName: 'Alice', bulk: bigField },
        });

        const broadcast = router.channelSends.find((s) => s.channel === 'room');
        expect(broadcast).toBeTruthy();
        expect(broadcast.message.message.metadata).toEqual({ _truncated: true, displayName: 'Alice' });

        svc.shutdown && svc.shutdown();
        clearInterval(svc._cleanupInterval);
    });

    test('falls back to "unknown" displayName when missing on oversized payload', async () => {
        const { svc, router } = makeService();
        await svc.handleJoinChannel('c-1', { channel: 'room' });

        const bigField = 'y'.repeat(MAX_METADATA_SIZE + 100);
        await svc.handleSendMessage('c-1', {
            channel: 'room',
            message: 'hi',
            metadata: { bulk: bigField },
        });

        const broadcast = router.channelSends.find((s) => s.channel === 'room');
        expect(broadcast.message.message.metadata).toEqual({ _truncated: true, displayName: 'unknown' });

        clearInterval(svc._cleanupInterval);
    });
});

// ─── validateMetadata guard branches (ids 0, 2) ─────────────────────────────

describe('ChatService — validateMetadata guards', () => {
    test('treats non-object metadata as empty', async () => {
        const { svc, router } = makeService();
        await svc.handleJoinChannel('c-1', { channel: 'room' });

        await svc.handleSendMessage('c-1', {
            channel: 'room',
            message: 'hi',
            metadata: 'not-an-object',
        });

        const broadcast = router.channelSends.find((s) => s.channel === 'room');
        expect(broadcast.message.message.metadata).toEqual({});
        clearInterval(svc._cleanupInterval);
    });

    test('truncates metadata when key count exceeds MAX_METADATA_KEYS', async () => {
        const { MAX_METADATA_KEYS } = require('../src/config/constants');
        const { svc, router, logger } = makeService();
        await svc.handleJoinChannel('c-1', { channel: 'room' });

        const overSized = {};
        for (let i = 0; i < MAX_METADATA_KEYS + 5; i += 1) overSized[`k${i}`] = i;

        await svc.handleSendMessage('c-1', {
            channel: 'room',
            message: 'hi',
            metadata: overSized,
        });

        const broadcast = router.channelSends.find((s) => s.channel === 'room');
        expect(Object.keys(broadcast.message.message.metadata)).toHaveLength(MAX_METADATA_KEYS);
        expect(logger.warns.some((args) => /key limit/.test(args[0]))).toBe(true);
        clearInterval(svc._cleanupInterval);
    });
});

// ─── Periodic cleanup interval (id 8 line 80) ───────────────────────────────

describe('ChatService — periodic cache cleanup interval', () => {
    test('removes empty channel caches and retains non-empty ones', async () => {
        jest.useFakeTimers();
        const { svc } = makeService();

        // Empty cache: created but never written.
        svc.getChannelCache('empty-ch');
        // Non-empty cache: store a message so size > 0.
        svc.addToChannelHistory('full-ch', { id: 'm1', message: 'present' });

        expect(svc.channelCaches.has('empty-ch')).toBe(true);
        expect(svc.channelCaches.has('full-ch')).toBe(true);

        jest.advanceTimersByTime(CHAT_CACHE_CLEANUP_INTERVAL_MS + 10);

        expect(svc.channelCaches.has('empty-ch')).toBe(false);
        expect(svc.channelCaches.has('full-ch')).toBe(true);

        clearInterval(svc._cleanupInterval);
    });
});

// ─── handleAction slow-handler warn (id 15 line 174) ────────────────────────

describe('ChatService — slow-handler warn', () => {
    test('logs slow-handler warn when handler exceeds 500ms', async () => {
        const { svc, logger } = makeService();
        const realNow = Date.now;
        let calls = 0;
        Date.now = () => {
            calls += 1;
            // First call is the start time; second-and-later calls return start + 600ms.
            return calls === 1 ? 1_000_000 : 1_000_600;
        };
        try {
            await svc.handleAction('c-1', 'history', { channel: 'room' });
        } finally {
            Date.now = realNow;
        }
        expect(logger.warns.some((args) => /Slow message handler/.test(args[0]))).toBe(true);
        clearInterval(svc._cleanupInterval);
    });
});

// ─── _loadHistoryFromDynamo success + missing Items + metadata arms ─────────

describe('ChatService — _loadHistoryFromDynamo branches', () => {
    test('backfills cache with chronologically-reversed items from DDB', async () => {
        const ddb = {
            send: jest.fn().mockResolvedValue({
                Items: [
                    // Returned newest-first; _loadHistory reverses to chronological.
                    {
                        messageId: { S: 'm2' },
                        clientId: { S: 'c2' },
                        channelId: { S: 'room' },
                        message: { S: 'second' },
                        timestamp: { S: '2026-01-02T00:00:00.000Z' },
                        metadata: { S: '{"k":"v"}' },
                    },
                    {
                        messageId: { S: 'm1' },
                        clientId: { S: 'c1' },
                        channelId: { S: 'room' },
                        message: { S: 'first' },
                        timestamp: { S: '2026-01-01T00:00:00.000Z' },
                        // no metadata field → cond-expr `: {}` arm
                    },
                ],
            }),
        };
        const { svc } = makeService({ dynamoClient: ddb });

        const history = await svc.getChannelHistory('room', 10);

        expect(history).toHaveLength(2);
        expect(history[0].id).toBe('m1');
        expect(history[0].metadata).toEqual({});
        expect(history[1].id).toBe('m2');
        expect(history[1].metadata).toEqual({ k: 'v' });
        // LRU cache backfilled.
        expect(svc.channelCaches.get('room').size).toBe(2);

        clearInterval(svc._cleanupInterval);
    });

    test('treats missing Items as empty result (no throw)', async () => {
        const ddb = { send: jest.fn().mockResolvedValue({}) };
        const { svc } = makeService({ dynamoClient: ddb });

        const history = await svc.getChannelHistory('empty', 10);

        expect(history).toEqual([]);
        clearInterval(svc._cleanupInterval);
    });
});

// ─── sendToClient null-router throw (id 48 line 467) ────────────────────────

describe('ChatService — sendToClient guard', () => {
    test('throws when messageRouter is null', () => {
        const svc = new ChatService(null, new SpyLogger(), null, null);
        try {
            expect(() => svc.sendToClient('c-1', { type: 'noop' }))
                .toThrow(/messageRouter is required/);
        } finally {
            clearInterval(svc._cleanupInterval);
        }
    });
});

// ─── sendError metricsCollector branch (id 50 line 484) ─────────────────────

describe('ChatService — sendError metricsCollector recordError', () => {
    test('invokes metricsCollector.recordError when provided', () => {
        const metricsCollector = { recordError: jest.fn() };
        const { svc } = makeService({ metricsCollector });

        svc.sendError('c-1', 'boom');

        expect(metricsCollector.recordError).toHaveBeenCalled();
        clearInterval(svc._cleanupInterval);
    });
});
