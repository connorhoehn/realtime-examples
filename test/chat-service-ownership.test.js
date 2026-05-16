// test/chat-service-ownership.test.js
//
// Tests for ChatService ownership-integration methods:
// _cleanupRoom and _registerOwnershipHandlers.

'use strict';

// Top-level mock so it intercepts the require() inside chat-service.ts
// before any module loads.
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
    constructor() { this.warns = []; this.infos = []; }
    debug() {}
    info(msg, meta) { this.infos.push({ msg, meta }); }
    warn(msg, meta) { this.warns.push({ msg, meta }); }
    error() {}
}

class MockRouter {
    constructor() { this.redisAvailable = false; }
    sendToClient() {}
    async sendToChannel() {}
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
}

function makeService(opts = {}) {
    const router = new MockRouter();
    const logger = opts.logger || new NoopLogger();
    const svc = new ChatService(router, logger);
    return { svc, router, logger };
}

afterEach(() => {
    jest.clearAllMocks();
});

// ─── _cleanupRoom ─────────────────────────────────────────────────────────────

describe('ChatService — _cleanupRoom', () => {
    test('is a no-op when roomId is empty string', async () => {
        const { svc } = makeService();
        await expect(svc._cleanupRoom('')).resolves.not.toThrow();
    });

    test('is a no-op when roomId is null/undefined', async () => {
        const { svc } = makeService();
        await expect(svc._cleanupRoom(null)).resolves.not.toThrow();
        await expect(svc._cleanupRoom(undefined)).resolves.not.toThrow();
    });

    test('is a no-op (no throw) for an unknown roomId not in channelCaches', async () => {
        const { svc } = makeService();
        await expect(svc._cleanupRoom('room:unknown')).resolves.not.toThrow();
        expect(svc.channelCaches.has('room:unknown')).toBe(false);
    });

    test('removes the channelCaches entry for a known room', async () => {
        const { svc } = makeService();
        // _cleanupRoom only calls Map.delete — stub with a plain object.
        svc.channelCaches.set('room:owned', { size: 0 });
        expect(svc.channelCaches.has('room:owned')).toBe(true);

        await svc._cleanupRoom('room:owned');

        expect(svc.channelCaches.has('room:owned')).toBe(false);
    });

    test('logs info when flushing a known room', async () => {
        const logger = new SpyLogger();
        const { svc } = makeService({ logger });
        svc.channelCaches.set('room:log-check', { size: 2 });

        await svc._cleanupRoom('room:log-check');

        const logged = logger.infos.some(({ msg }) =>
            typeof msg === 'string' && msg.includes('room:log-check'),
        );
        expect(logged).toBe(true);
    });

    test('does not disturb caches for other rooms', async () => {
        const { svc } = makeService();
        svc.channelCaches.set('room:A', { size: 1 });
        svc.channelCaches.set('room:B', { size: 1 });

        await svc._cleanupRoom('room:A');

        expect(svc.channelCaches.has('room:A')).toBe(false);
        expect(svc.channelCaches.has('room:B')).toBe(true);
    });
});

// ─── _registerOwnershipHandlers ───────────────────────────────────────────────

describe('ChatService — _registerOwnershipHandlers', () => {
    test('sets _ownershipHandlersRegistered flag on success', () => {
        const { svc } = makeService();
        // The constructor already called _registerOwnershipHandlers once.
        expect(svc._ownershipHandlersRegistered).toBe(true);
    });

    test('calls registerCleanupHandler with type "chat"', () => {
        makeService();
        expect(mockRegisterCleanupHandler).toHaveBeenCalledWith(
            'chat',
            expect.objectContaining({
                onLost: expect.any(Function),
                onGained: expect.any(Function),
            }),
        );
    });

    test('is idempotent — second call is a no-op', () => {
        const { svc } = makeService();
        const callsBefore = mockRegisterCleanupHandler.mock.calls.length;
        svc._registerOwnershipHandlers(); // second call
        expect(mockRegisterCleanupHandler).toHaveBeenCalledTimes(callsBefore);
    });

    test('logs warn and does not throw when coordinator require fails', () => {
        const logger = new SpyLogger();
        // Simulate a require error by making getOwnershipCleanupCoordinator throw
        mockGetCoordinator.mockImplementationOnce(() => {
            throw new Error('coordinator not available');
        });
        // Reset flag so handler is forced to re-attempt
        const { svc } = makeService({ logger });
        svc._ownershipHandlersRegistered = false;

        expect(() => svc._registerOwnershipHandlers()).not.toThrow();
        expect(logger.warns.some(({ msg }) => msg.includes('failed to register'))).toBe(true);
    });

    test('onLost callback delegates to _cleanupRoom', async () => {
        const { svc } = makeService();
        const cleanupSpy = jest.spyOn(svc, '_cleanupRoom').mockResolvedValue(undefined);

        // Retrieve the onLost callback registered by the constructor.
        const [, handlers] = mockRegisterCleanupHandler.mock.calls[0];
        await handlers.onLost('room:lost');

        expect(cleanupSpy).toHaveBeenCalledWith('room:lost');
        cleanupSpy.mockRestore();
    });

    test('onGained callback does not throw and does not mutate channelCaches', async () => {
        const { svc } = makeService();
        const [, handlers] = mockRegisterCleanupHandler.mock.calls[0];
        const sizesBefore = svc.channelCaches.size;

        await expect(handlers.onGained('room:gained')).resolves.not.toThrow();
        expect(svc.channelCaches.size).toBe(sizesBefore);
    });
});
