// test/cursor-service-ownership.test.js
//
// Tests for CursorService ownership-integration methods:
// _cleanupRoom and _registerOwnershipHandlers.

'use strict';

// Top-level mock so it intercepts the require() inside cursor-service.ts
// before any module loads.
const mockRegisterCleanupHandler = jest.fn();
const mockGetCoordinator = jest.fn(() => ({
    registerCleanupHandler: mockRegisterCleanupHandler,
}));
jest.mock('../src/services/ownership-cleanup-coordinator', () => ({
    getOwnershipCleanupCoordinator: mockGetCoordinator,
}));

const CursorService = require('../src/realtime-fanout/cursor-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class SpyLogger {
    constructor() { this.warns = []; }
    debug() {} info() {}
    warn(msg, meta) { this.warns.push({ msg, meta }); }
    error() {}
}

class MockRouter {
    constructor() { this.redisAvailable = false; }
    sendToClient() {}
    async sendToChannel() {}
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    getClientData() { return null; }
}

function makeService(opts = {}) {
    const router = new MockRouter();
    const logger = opts.logger || new NoopLogger();
    const svc = new CursorService(router, logger);
    return { svc, router, logger };
}

afterEach(() => {
    jest.clearAllMocks();
});

// ─── _cleanupRoom ─────────────────────────────────────────────────────────────

describe('CursorService — _cleanupRoom', () => {
    test('is a no-op when roomId is empty string', async () => {
        const { svc } = makeService();
        await expect(svc._cleanupRoom('')).resolves.not.toThrow();
    });

    test('is a no-op when roomId is null/undefined', async () => {
        const { svc } = makeService();
        await expect(svc._cleanupRoom(null)).resolves.not.toThrow();
        await expect(svc._cleanupRoom(undefined)).resolves.not.toThrow();
    });

    test('is a no-op when room is not in channelCursors', async () => {
        const { svc } = makeService();
        await expect(svc._cleanupRoom('room:unknown')).resolves.not.toThrow();
        expect(svc.channelCursors.size).toBe(0);
    });

    test('removes the room entry from channelCursors', async () => {
        const { svc } = makeService();
        const cursorMap = new Map();
        cursorMap.set('c1', { x: 10, y: 20 });
        svc.channelCursors.set('room:1', cursorMap);
        svc.clientCursors.set('c1', { channel: 'room:1' });

        await svc._cleanupRoom('room:1');

        expect(svc.channelCursors.has('room:1')).toBe(false);
    });

    test('removes clientCursors entry for clients whose channel matches the room', async () => {
        const { svc } = makeService();
        const cursorMap = new Map();
        cursorMap.set('c1', {});
        svc.channelCursors.set('room:2', cursorMap);
        svc.clientCursors.set('c1', { channel: 'room:2' });

        await svc._cleanupRoom('room:2');

        expect(svc.clientCursors.has('c1')).toBe(false);
    });

    test('removes cursorUpdateThrottle entry for cleaned clients', async () => {
        const { svc } = makeService();
        const cursorMap = new Map();
        cursorMap.set('c1', {});
        svc.channelCursors.set('room:3', cursorMap);
        svc.clientCursors.set('c1', { channel: 'room:3' });
        svc.cursorUpdateThrottle.set('c1', Date.now());

        await svc._cleanupRoom('room:3');

        expect(svc.cursorUpdateThrottle.has('c1')).toBe(false);
    });

    test('leaves clientCursors entries whose channel is a different room', async () => {
        const { svc } = makeService();
        const cursorMap = new Map();
        cursorMap.set('c1', {});
        svc.channelCursors.set('room:A', cursorMap);
        // c1 is actually in room:B, not room:A
        svc.clientCursors.set('c1', { channel: 'room:B' });

        await svc._cleanupRoom('room:A');

        expect(svc.clientCursors.has('c1')).toBe(true);
    });
});

// ─── _registerOwnershipHandlers ───────────────────────────────────────────────

describe('CursorService — _registerOwnershipHandlers', () => {
    test('sets _ownershipHandlersRegistered to true after first call', () => {
        const { svc } = makeService();
        svc._registerOwnershipHandlers();
        expect(svc._ownershipHandlersRegistered).toBe(true);
    });

    test('calls registerCleanupHandler with type "cursors"', () => {
        const { svc } = makeService();
        svc._registerOwnershipHandlers();
        expect(mockRegisterCleanupHandler).toHaveBeenCalledWith(
            'cursors',
            expect.objectContaining({ onLost: expect.any(Function), onGained: expect.any(Function) }),
        );
    });

    test('is idempotent — second call does not re-register', () => {
        const { svc } = makeService();
        svc._registerOwnershipHandlers();
        svc._registerOwnershipHandlers();
        expect(mockRegisterCleanupHandler).toHaveBeenCalledTimes(1);
    });

    test('logs warn and does not throw when registerCleanupHandler throws', () => {
        const logger = new SpyLogger();
        // Constructor already registered successfully. Reset flag so we can test the error path.
        const { svc } = makeService({ logger });
        svc._ownershipHandlersRegistered = false;
        mockRegisterCleanupHandler.mockImplementationOnce(() => {
            throw new Error('coordinator error');
        });

        expect(() => svc._registerOwnershipHandlers()).not.toThrow();
        expect(svc._ownershipHandlersRegistered).toBe(false);
        expect(logger.warns).toHaveLength(1);
    });

    test('onLost callback calls _cleanupRoom for the lost room', async () => {
        const { svc } = makeService();
        svc._registerOwnershipHandlers();

        const [, handlers] = mockRegisterCleanupHandler.mock.calls[0];

        // Seed cursor state so we can verify cleanup happened
        const cursorMap = new Map();
        cursorMap.set('c1', { x: 5, y: 5 });
        svc.channelCursors.set('room:lost', cursorMap);
        svc.clientCursors.set('c1', { channel: 'room:lost' });

        await handlers.onLost('room:lost');

        expect(svc.channelCursors.has('room:lost')).toBe(false);
        expect(svc.clientCursors.has('c1')).toBe(false);
    });
});
