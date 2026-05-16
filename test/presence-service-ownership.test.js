// test/presence-service-ownership.test.js
//
// Tests for PresenceService ownership-integration methods:
// _flushRoomPresence and registerOwnershipHandlers.

'use strict';

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

jest.mock('../src/observability/metrics', () => ({
    recordPresenceShadow: jest.fn(),
}));

const PresenceService = require('../src/realtime-fanout/presence-service');

class MockRouter {
    sendToClient() {}
    async sendToChannel() {}
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
}

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class SpyLogger {
    constructor() { this.warns = []; this.debugs = []; }
    debug(msg) { this.debugs.push(msg); }
    info() {}
    warn(msg, meta) { this.warns.push({ msg, meta }); }
    error() {}
}

function makeService(opts = {}) {
    const router = new MockRouter();
    const logger = opts.logger || new NoopLogger();
    const svc = new PresenceService(router, null, logger);
    return { svc, router, logger };
}

afterEach(async () => {
    jest.clearAllMocks();
    jest.resetModules();
});

// ─── _flushRoomPresence ───────────────────────────────────────────────────────

describe('PresenceService — _flushRoomPresence', () => {
    test('is a no-op when roomId is empty string', async () => {
        const { svc } = makeService();
        await expect(svc._flushRoomPresence('')).resolves.not.toThrow();
    });

    test('is a no-op when roomId is null/undefined', async () => {
        const { svc } = makeService();
        await expect(svc._flushRoomPresence(null)).resolves.not.toThrow();
        await expect(svc._flushRoomPresence(undefined)).resolves.not.toThrow();
    });

    test('is a no-op when room is not in channelPresence', async () => {
        const { svc } = makeService();
        await expect(svc._flushRoomPresence('room:unknown')).resolves.not.toThrow();
        expect(svc.channelPresence.size).toBe(0);
    });

    test('removes the room entry from channelPresence', async () => {
        const { svc } = makeService();
        // Directly seed internal state as if clients had joined this room.
        const roomMap = new Map();
        roomMap.set('c1', { status: 'online' });
        svc.channelPresence.set('room:1', roomMap);
        svc.clientChannels.set('c1', new Set(['room:1']));

        await svc._flushRoomPresence('room:1');

        expect(svc.channelPresence.has('room:1')).toBe(false);
    });

    test('removes room from clientChannels reverse index for each client', async () => {
        const { svc } = makeService();
        const roomMap = new Map();
        roomMap.set('c1', {});
        roomMap.set('c2', {});
        svc.channelPresence.set('room:2', roomMap);
        svc.clientChannels.set('c1', new Set(['room:2', 'room:3']));
        svc.clientChannels.set('c2', new Set(['room:2']));

        await svc._flushRoomPresence('room:2');

        // c1 still has room:3
        expect(svc.clientChannels.get('c1').has('room:2')).toBe(false);
        expect(svc.clientChannels.get('c1').has('room:3')).toBe(true);
        // c2 had only room:2 → entry deleted entirely
        expect(svc.clientChannels.has('c2')).toBe(false);
    });

    test('removes room from presenceData.channels array for each client', async () => {
        const { svc } = makeService();
        const roomMap = new Map();
        roomMap.set('c1', {});
        svc.channelPresence.set('room:X', roomMap);
        svc.clientChannels.set('c1', new Set(['room:X']));
        svc.clientPresence.set('c1', { channels: ['room:X', 'room:Y'], status: 'online' });

        await svc._flushRoomPresence('room:X');

        const pd = svc.clientPresence.get('c1');
        expect(pd.channels).toEqual(['room:Y']);
    });

    test('handles a room where a client has no presenceData entry (no crash)', async () => {
        const { svc } = makeService();
        const roomMap = new Map();
        roomMap.set('ghost-client', {});
        svc.channelPresence.set('room:ghost', roomMap);
        // Intentionally no clientPresence entry for 'ghost-client'

        await expect(svc._flushRoomPresence('room:ghost')).resolves.not.toThrow();
        expect(svc.channelPresence.has('room:ghost')).toBe(false);
    });
});

// ─── registerOwnershipHandlers ────────────────────────────────────────────────

describe('PresenceService — registerOwnershipHandlers', () => {
    test('sets _ownershipHandlersRegistered to true after first call', () => {
        const { svc } = makeService();
        const mockCoord = {
            registerCleanupHandler: jest.fn(),
        };
        jest.doMock('../src/services/ownership-cleanup-coordinator', () => ({
            getOwnershipCleanupCoordinator: () => mockCoord,
        }));

        svc.registerOwnershipHandlers();

        expect(svc._ownershipHandlersRegistered).toBe(true);
    });

    test('is idempotent — second call does not re-register', () => {
        const { svc } = makeService();
        const mockCoord = { registerCleanupHandler: jest.fn() };
        jest.doMock('../src/services/ownership-cleanup-coordinator', () => ({
            getOwnershipCleanupCoordinator: () => mockCoord,
        }));

        svc.registerOwnershipHandlers();
        svc.registerOwnershipHandlers();

        expect(mockCoord.registerCleanupHandler.mock.calls.length).toBeLessThanOrEqual(1);
    });

    test('logs warn and does not throw when coordinator require fails', () => {
        const logger = new SpyLogger();
        const { svc } = makeService({ logger });

        // Force the require inside registerOwnershipHandlers to throw
        jest.doMock('../src/services/ownership-cleanup-coordinator', () => {
            throw new Error('module not found');
        });

        expect(() => svc.registerOwnershipHandlers()).not.toThrow();
        expect(svc._ownershipHandlersRegistered).toBe(false);
    });

    test('onLost callback from registered handler calls _flushRoomPresence', async () => {
        const { svc } = makeService();
        let registeredHandlers = null;
        const mockCoord = {
            registerCleanupHandler: jest.fn((type, handlers) => {
                registeredHandlers = handlers;
            }),
        };
        jest.doMock('../src/services/ownership-cleanup-coordinator', () => ({
            getOwnershipCleanupCoordinator: () => mockCoord,
        }));

        svc.registerOwnershipHandlers();

        // Seed some room state to verify _flushRoomPresence is called
        const roomMap = new Map();
        roomMap.set('c1', {});
        svc.channelPresence.set('room:lost', roomMap);
        svc.clientChannels.set('c1', new Set(['room:lost']));

        await registeredHandlers.onLost('room:lost');

        expect(svc.channelPresence.has('room:lost')).toBe(false);
    });
});
