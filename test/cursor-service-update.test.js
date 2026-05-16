// test/cursor-service-update.test.js
//
// Tests for CursorService.handleUpdateCursor and handleAction dispatch —
// behaviors not covered by cursor-service-pure.test.js (helper methods +
// handleGetCursors), cursor-service-subscription.test.js (handleGetModes +
// handleSubscribeCursors + handleUnsubscribeCursors), or
// cursor-service-fallback.test.js (Redis degradation in handleUpdateCursor).

'use strict';

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

const CursorService = require('../src/realtime-fanout/cursor-service');

class MockRouter {
    constructor() {
        this.sent        = [];
        this.channelSent = [];
        this.subscribed  = [];
        this.redisAvailable = true;
    }
    sendToClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async sendToChannel(ch, msg, exclude) { this.channelSent.push({ channel: ch, message: msg }); }
    async subscribeToChannel(clientId, ch) { this.subscribed.push({ clientId, channel: ch }); }
    async unsubscribeFromChannel() {}
    getClientData() { return null; }
}

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeService() {
    const router = new MockRouter();
    const svc    = new CursorService(router, new NoopLogger());
    return { svc, router };
}

function sentTo(router, clientId) {
    return router.sent.filter((s) => s.clientId === clientId).map((s) => s.message);
}

// ─── handleUpdateCursor: validation ──────────────────────────────────────────

describe('CursorService — handleUpdateCursor: validation', () => {
    test('missing channel sends error and returns early', async () => {
        const { svc, router } = makeService();
        await svc.handleUpdateCursor('c-1', { position: { x: 10, y: 20 } });

        const msgs = sentTo(router, 'c-1');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('error');
    });

    test('missing position sends error and returns early', async () => {
        const { svc, router } = makeService();
        await svc.handleUpdateCursor('c-1', { channel: 'board-1' });

        const msgs = sentTo(router, 'c-1');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('error');
    });

    test('unsupported mode sends error', async () => {
        const { svc, router } = makeService();
        await svc.handleUpdateCursor('c-1', {
            channel: 'board-1',
            position: { x: 5, y: 5 },
            mode: 'holographic',
        });

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });

    test('invalid position for mode (missing required field) sends error', async () => {
        const { svc, router } = makeService();
        // freeform mode requires x and y; only provide x
        await svc.handleUpdateCursor('c-1', {
            channel: 'board-1',
            position: { x: 5 }, // missing y
            mode: 'freeform',
        });

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });
});

// ─── handleUpdateCursor: happy path ──────────────────────────────────────────

describe('CursorService — handleUpdateCursor: happy path', () => {
    test('stores cursor data in clientCursors map after valid update', async () => {
        const { svc } = makeService();
        await svc.handleUpdateCursor('c-1', {
            channel: 'board-1',
            position: { x: 10, y: 20 },
        });

        expect(svc.clientCursors.has('c-1')).toBe(true);
        expect(svc.clientCursors.get('c-1').position).toEqual({ x: 10, y: 20 });
    });

    test('stores cursor data in channelCursors map', async () => {
        const { svc } = makeService();
        await svc.handleUpdateCursor('c-1', {
            channel: 'board-1',
            position: { x: 10, y: 20 },
        });

        expect(svc.channelCursors.has('board-1')).toBe(true);
        expect(svc.channelCursors.get('board-1').has('c-1')).toBe(true);
    });

    test('text mode with valid position (integer >= 0) stores cursor', async () => {
        const { svc } = makeService();
        await svc.handleUpdateCursor('c-1', {
            channel: 'doc-1',
            position: { position: 42 },
            mode: 'text',
        });

        expect(svc.clientCursors.has('c-1')).toBe(true);
    });

    test('table mode with valid row/col stores cursor', async () => {
        const { svc } = makeService();
        await svc.handleUpdateCursor('c-1', {
            channel: 'sheet-1',
            position: { row: 3, col: 7 },
            mode: 'table',
        });

        expect(svc.clientCursors.has('c-1')).toBe(true);
    });

    test('broadcasts cursor update to channel via router.sendToChannel', async () => {
        const { svc, router } = makeService();
        await svc.handleUpdateCursor('c-1', {
            channel: 'board-1',
            position: { x: 1, y: 2 },
        });

        expect(router.channelSent.length).toBeGreaterThan(0);
        const broadcast = router.channelSent.find((e) => e.channel.includes('board-1'));
        expect(broadcast).toBeTruthy();
    });

    test('enriches cursor data with userInitials and userColor', async () => {
        const { svc } = makeService();
        await svc.handleUpdateCursor('c-1', {
            channel: 'board-1',
            position: { x: 5, y: 5 },
        });

        const cursor = svc.clientCursors.get('c-1');
        expect(cursor.metadata.userInitials).toBeTruthy();
        expect(cursor.metadata.userColor).toMatch(/^#/);
    });
});

// ─── handleAction (dispatch) ──────────────────────────────────────────────────

describe('CursorService — handleAction dispatch', () => {
    test('dispatches "update" to handleUpdateCursor', async () => {
        const { svc } = makeService();
        await svc.handleAction('c-1', 'update', { channel: 'board-1', position: { x: 1, y: 2 } });

        expect(svc.clientCursors.has('c-1')).toBe(true);
    });

    test('dispatches "modes" to handleGetModes (sends modes frame)', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('c-1', 'modes', {});

        const frames = sentTo(router, 'c-1').filter((m) => m.action === 'modes');
        expect(frames).toHaveLength(1);
    });

    test('dispatches "get" to handleGetCursors', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('c-1', 'get', { channel: 'board-1' });

        const frames = sentTo(router, 'c-1').filter((m) => m.action === 'cursors');
        expect(frames).toHaveLength(1);
    });

    test('dispatches "subscribe" to handleSubscribeCursors', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('c-1', 'subscribe', { channel: 'board-1' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'subscribed');
        expect(acks).toHaveLength(1);
    });

    test('sends error for unknown action', async () => {
        const { svc, router } = makeService();
        await svc.handleAction('c-1', 'fly', {});

        const errs = sentTo(router, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });
});

// ─── getStats ─────────────────────────────────────────────────────────────────

describe('CursorService — getStats', () => {
    test('returns zero stats when no activity', () => {
        const { svc } = makeService();
        const stats = svc.getStats();

        expect(stats.connectedClients).toBe(0);
        expect(stats.activeChannels).toBe(0);
    });

    test('connectedClients reflects clientCursors size after update', async () => {
        const { svc } = makeService();
        await svc.handleUpdateCursor('c-1', { channel: 'board-1', position: { x: 1, y: 2 } });
        await svc.handleUpdateCursor('c-2', { channel: 'board-1', position: { x: 3, y: 4 } });

        expect(svc.getStats().connectedClients).toBe(2);
    });

    test('activeChannels reflects channelCursors map size', async () => {
        const { svc } = makeService();
        await svc.handleUpdateCursor('c-1', { channel: 'board-1', position: { x: 1, y: 2 } });
        await svc.handleUpdateCursor('c-2', { channel: 'board-2', position: { x: 3, y: 4 } });

        expect(svc.getStats().activeChannels).toBe(2);
    });

    test('isDistributed is true when messageRouter is provided', () => {
        const { svc } = makeService();
        expect(svc.getStats().isDistributed).toBe(true);
    });
});

// ─── onClientDisconnect ───────────────────────────────────────────────────────

describe('CursorService — onClientDisconnect', () => {
    test('removes client from clientCursors on disconnect', async () => {
        const { svc } = makeService();
        await svc.handleUpdateCursor('c-1', { channel: 'board-1', position: { x: 1, y: 2 } });

        await svc.onClientDisconnect('c-1');

        expect(svc.clientCursors.has('c-1')).toBe(false);
    });

    test('removes client from channelCursors on disconnect', async () => {
        const { svc } = makeService();
        await svc.handleUpdateCursor('c-1', { channel: 'board-1', position: { x: 1, y: 2 } });

        await svc.onClientDisconnect('c-1');

        expect(svc.channelCursors.has('board-1')).toBe(false);
    });

    test('removes channel map when last client in channel disconnects', async () => {
        const { svc } = makeService();
        await svc.handleUpdateCursor('c-1', { channel: 'board-1', position: { x: 1, y: 2 } });
        await svc.handleUpdateCursor('c-2', { channel: 'board-1', position: { x: 3, y: 4 } });

        await svc.onClientDisconnect('c-1');
        expect(svc.channelCursors.get('board-1').has('c-1')).toBe(false);
        expect(svc.channelCursors.get('board-1').has('c-2')).toBe(true);

        await svc.onClientDisconnect('c-2');
        expect(svc.channelCursors.has('board-1')).toBe(false);
    });

    test('cleans up throttle entry on disconnect', async () => {
        const { svc } = makeService();
        await svc.handleUpdateCursor('c-1', { channel: 'board-1', position: { x: 1, y: 2 } });
        expect(svc.cursorUpdateThrottle.has('c-1')).toBe(true);

        await svc.onClientDisconnect('c-1');
        expect(svc.cursorUpdateThrottle.has('c-1')).toBe(false);
    });

    test('is a no-op for a client that never updated', async () => {
        const { svc } = makeService();
        await expect(svc.onClientDisconnect('c-unknown')).resolves.toBeUndefined();
    });
});
