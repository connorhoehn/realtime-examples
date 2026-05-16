// test/reaction-service-ownership.test.js
//
// Tests for ReactionService ownership-integration methods:
// _cleanupRoom and _registerOwnershipHandlers.

'use strict';

const mockRegisterCleanupHandler = jest.fn();
const mockGetCoordinator = jest.fn(() => ({
    registerCleanupHandler: mockRegisterCleanupHandler,
}));
jest.mock('../src/services/ownership-cleanup-coordinator', () => ({
    getOwnershipCleanupCoordinator: mockGetCoordinator,
}));

const ReactionService = require('../src/realtime-fanout/reaction-service');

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
    sendToClient() {}
    async sendToChannel() {}
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
}

function makeService(opts = {}) {
    const router = new MockRouter();
    const logger = opts.logger || new NoopLogger();
    const svc = new ReactionService(router, logger);
    return { svc, router, logger };
}

afterEach(() => {
    jest.clearAllMocks();
});

// ─── _cleanupRoom ─────────────────────────────────────────────────────────────

describe('ReactionService — _cleanupRoom', () => {
    test('is a no-op when roomId is empty string', async () => {
        const { svc } = makeService();
        await expect(svc._cleanupRoom('')).resolves.not.toThrow();
    });

    test('is a no-op when roomId is null/undefined', async () => {
        const { svc } = makeService();
        await expect(svc._cleanupRoom(null)).resolves.not.toThrow();
        await expect(svc._cleanupRoom(undefined)).resolves.not.toThrow();
    });

    test('is a no-op for an unknown roomId not in reactionHistory', async () => {
        const { svc } = makeService();
        await expect(svc._cleanupRoom('room:unknown')).resolves.not.toThrow();
        expect(svc.reactionHistory.has('room:unknown')).toBe(false);
    });

    test('removes the reactionHistory entry for a known room', async () => {
        const { svc } = makeService();
        svc.reactionHistory.set('room:owned', [{ emoji: '👍' }]);
        expect(svc.reactionHistory.has('room:owned')).toBe(true);

        await svc._cleanupRoom('room:owned');

        expect(svc.reactionHistory.has('room:owned')).toBe(false);
    });

    test('logs info when flushing a known room', async () => {
        const logger = new SpyLogger();
        const { svc } = makeService({ logger });
        svc.reactionHistory.set('room:log-check', [{ emoji: '🎉' }]);

        await svc._cleanupRoom('room:log-check');

        const logged = logger.infos.some(({ msg }) =>
            typeof msg === 'string' && msg.includes('room:log-check'),
        );
        expect(logged).toBe(true);
    });

    test('does not disturb reaction history for other rooms', async () => {
        const { svc } = makeService();
        svc.reactionHistory.set('room:A', [{ emoji: '🔥' }]);
        svc.reactionHistory.set('room:B', [{ emoji: '💯' }]);

        await svc._cleanupRoom('room:A');

        expect(svc.reactionHistory.has('room:A')).toBe(false);
        expect(svc.reactionHistory.has('room:B')).toBe(true);
    });
});

// ─── _registerOwnershipHandlers ───────────────────────────────────────────────

describe('ReactionService — _registerOwnershipHandlers', () => {
    test('sets _ownershipHandlersRegistered flag on success', () => {
        const { svc } = makeService();
        expect(svc._ownershipHandlersRegistered).toBe(true);
    });

    test('calls registerCleanupHandler with type "reactions"', () => {
        makeService();
        expect(mockRegisterCleanupHandler).toHaveBeenCalledWith(
            'reactions',
            expect.objectContaining({
                onLost: expect.any(Function),
                onGained: expect.any(Function),
            }),
        );
    });

    test('is idempotent — second call is a no-op', () => {
        const { svc } = makeService();
        const callsBefore = mockRegisterCleanupHandler.mock.calls.length;
        svc._registerOwnershipHandlers();
        expect(mockRegisterCleanupHandler).toHaveBeenCalledTimes(callsBefore);
    });

    test('logs warn and does not throw when coordinator throws', () => {
        mockGetCoordinator.mockImplementationOnce(() => {
            throw new Error('coordinator unavailable');
        });
        const logger = new SpyLogger();
        const { svc } = makeService({ logger });
        svc._ownershipHandlersRegistered = false;

        expect(() => svc._registerOwnershipHandlers()).not.toThrow();
        expect(logger.warns.some(({ msg }) => msg.includes('failed to register'))).toBe(true);
    });

    test('onLost callback delegates to _cleanupRoom', async () => {
        const { svc } = makeService();
        const spy = jest.spyOn(svc, '_cleanupRoom').mockResolvedValue(undefined);

        const [, handlers] = mockRegisterCleanupHandler.mock.calls[0];
        await handlers.onLost('room:evicted');

        expect(spy).toHaveBeenCalledWith('room:evicted');
        spy.mockRestore();
    });

    test('onGained callback does not throw and does not add reactionHistory entries', async () => {
        const { svc } = makeService();
        const [, handlers] = mockRegisterCleanupHandler.mock.calls[0];
        const sizeBefore = svc.reactionHistory.size;

        await expect(handlers.onGained('room:gained')).resolves.not.toThrow();
        expect(svc.reactionHistory.size).toBe(sizeBefore);
    });
});
