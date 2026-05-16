// test/cursor-service-subscription.test.js
//
// Tests for CursorService.handleGetModes, handleSubscribeCursors, and
// handleUnsubscribeCursors — behaviors not covered by cursor-service-pure.test.js
// (which covers helper methods + handleGetCursors) or cursor-service-fallback.test.js
// (which covers handleUpdateCursor Redis degradation).

'use strict';

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

const CursorService = require('../src/realtime-fanout/cursor-service');
const { enforceChannelPermission } = require('../src/realtime-fanout/authz-interceptor');

class MockRouter {
    constructor() {
        this.sent         = [];
        this.subscribed   = [];
        this.unsubscribed = [];
        this.redisAvailable = true;
    }
    sendToClient(clientId, msg) { this.sent.push({ clientId, message: msg }); }
    async sendToChannel() {}
    async subscribeToChannel(clientId, ch) { this.subscribed.push({ clientId, channel: ch }); }
    async unsubscribeFromChannel(clientId, ch) { this.unsubscribed.push({ clientId, channel: ch }); }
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

beforeEach(() => {
    enforceChannelPermission.mockReturnValue(true);
});

// ─── handleGetModes ───────────────────────────────────────────────────────────

describe('CursorService — handleGetModes', () => {
    test('sends a frame with type:cursor action:modes', async () => {
        const { svc, router } = makeService();
        await svc.handleGetModes('c-1', {});

        const msgs = sentTo(router, 'c-1');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('cursor');
        expect(msgs[0].action).toBe('modes');
    });

    test('modes payload is an object (the supportedModes map)', async () => {
        const { svc, router } = makeService();
        await svc.handleGetModes('c-1', {});

        const msg = sentTo(router, 'c-1')[0];
        expect(typeof msg.modes).toBe('object');
        expect(msg.modes).not.toBeNull();
    });

    test('response includes a timestamp string', async () => {
        const { svc, router } = makeService();
        await svc.handleGetModes('c-1', {});

        const msg = sentTo(router, 'c-1')[0];
        expect(typeof msg.timestamp).toBe('string');
    });

    test('includes at least the "freeform" mode', async () => {
        const { svc, router } = makeService();
        await svc.handleGetModes('c-1', {});

        const msg = sentTo(router, 'c-1')[0];
        expect(msg.modes).toHaveProperty('freeform');
    });
});

// ─── handleSubscribeCursors ───────────────────────────────────────────────────

describe('CursorService — handleSubscribeCursors: validation', () => {
    test('missing channel sends error and returns early', async () => {
        const { svc, router } = makeService();
        await svc.handleSubscribeCursors('c-1', {});

        const msgs = sentTo(router, 'c-1');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('error');
    });

    test('authz failure returns early without sending subscribed ack', async () => {
        enforceChannelPermission.mockReturnValue(false);
        const { svc, router } = makeService();
        await svc.handleSubscribeCursors('c-1', { channel: 'room-1' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'subscribed');
        expect(acks).toHaveLength(0);
    });
});

describe('CursorService — handleSubscribeCursors: happy path', () => {
    test('sends subscribed ack with type:cursor action:subscribed channel and timestamp', async () => {
        const { svc, router } = makeService();
        await svc.handleSubscribeCursors('c-1', { channel: 'board-1' });

        const acks = sentTo(router, 'c-1').filter((m) => m.action === 'subscribed');
        expect(acks).toHaveLength(1);
        expect(acks[0].type).toBe('cursor');
        expect(acks[0].channel).toBe('board-1');
        expect(typeof acks[0].timestamp).toBe('string');
    });

    test('cursors array is included in the ack (may be empty when no prior cursors)', async () => {
        const { svc, router } = makeService();
        await svc.handleSubscribeCursors('c-1', { channel: 'board-1' });

        const ack = sentTo(router, 'c-1').find((m) => m.action === 'subscribed');
        expect(Array.isArray(ack.cursors)).toBe(true);
    });

    test('calls subscribeToChannel with cursor: prefix on the router', async () => {
        const { svc, router } = makeService();
        await svc.handleSubscribeCursors('c-1', { channel: 'board-1' });

        expect(router.subscribed).toContainEqual({ clientId: 'c-1', channel: 'cursor:board-1' });
    });
});

// ─── handleUnsubscribeCursors ─────────────────────────────────────────────────

describe('CursorService — handleUnsubscribeCursors: validation', () => {
    test('missing channel sends error and returns early', async () => {
        const { svc, router } = makeService();
        await svc.handleUnsubscribeCursors('c-1', {});

        const msgs = sentTo(router, 'c-1');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('error');
    });
});

describe('CursorService — handleUnsubscribeCursors: happy path', () => {
    test('sends unsubscribed ack with type:cursor action:unsubscribed channel and timestamp', async () => {
        const { svc, router } = makeService();
        await svc.handleUnsubscribeCursors('c-1', { channel: 'board-1' });

        const msgs = sentTo(router, 'c-1');
        expect(msgs).toHaveLength(1);
        expect(msgs[0].type).toBe('cursor');
        expect(msgs[0].action).toBe('unsubscribed');
        expect(msgs[0].channel).toBe('board-1');
        expect(typeof msgs[0].timestamp).toBe('string');
    });

    test('calls unsubscribeFromChannel with cursor: prefix on the router', async () => {
        const { svc, router } = makeService();
        await svc.handleUnsubscribeCursors('c-1', { channel: 'board-2' });

        expect(router.unsubscribed).toContainEqual({ clientId: 'c-1', channel: 'cursor:board-2' });
    });
});
