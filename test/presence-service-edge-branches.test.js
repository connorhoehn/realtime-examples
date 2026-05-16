// test/presence-service-edge-branches.test.js
//
// Pins uncovered branches in presence-service.ts:
//   - L139: cleanupInterval callback fires (setInterval, fake timer)
//   - L344: handleAction 'get' case → handleGetPresence
//   - L350: handleAction 'heartbeat' case → handleHeartbeat
//   - L355-356: handleAction catch block when handler throws
//   - L361: slow handler warn (duration > 500ms)
//   - L463-464: handleGetPresence catch block
//   - L497-498: handleSubscribePresence catch block
//   - L709: metricsCollector.recordError() when collector is set
//   - L738: handleDisconnect alias → onClientDisconnect

'use strict';

const PresenceService = require('../src/realtime-fanout/presence-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeRouter(overrides = {}) {
    return {
        redisAvailable: false,
        sendToClient: jest.fn(),
        sendToChannel: jest.fn().mockResolvedValue(undefined),
        subscribeToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientData: jest.fn().mockReturnValue(null),
        ...overrides,
    };
}

function makeService(routerOverrides = {}) {
    const router = makeRouter(routerOverrides);
    const svc = new PresenceService(router, null, new NoopLogger());
    return { svc, router };
}

function seedPresence(svc, clientId, channels = []) {
    const presence = {
        clientId,
        status: 'online',
        channels,
        timestamp: new Date().toISOString(),
        lastSeen: new Date().toISOString(),
        lastHeartbeat: Date.now(),
    };
    svc.clientPresence.set(clientId, presence);
    for (const ch of channels) {
        if (!svc.channelPresence.has(ch)) svc.channelPresence.set(ch, new Map());
        svc.channelPresence.get(ch).set(clientId, presence);
    }
    return presence;
}

afterEach(() => jest.restoreAllMocks());

// ---------------------------------------------------------------------------
// L139: cleanupInterval setInterval callback fires
// ---------------------------------------------------------------------------

describe('PresenceService — cleanupInterval callback (L139)', () => {
    test('cleanupStaleClients is called when the cleanup interval fires', () => {
        jest.useFakeTimers();
        try {
            const { svc } = makeService();
            const spy = jest.spyOn(svc, 'cleanupStaleClients');
            jest.advanceTimersByTime(svc.CLEANUP_INTERVAL + 100);
            expect(spy).toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });
});

// ---------------------------------------------------------------------------
// L344 + L350: handleAction dispatch for 'get' and 'heartbeat'
// ---------------------------------------------------------------------------

describe('PresenceService — handleAction dispatch: get + heartbeat (L344, L350)', () => {
    test("'get' action routes to handleGetPresence", async () => {
        const { svc } = makeService();
        const spy = jest.spyOn(svc, 'handleGetPresence').mockResolvedValue(undefined);
        await svc.handleAction('c-1', 'get', { channel: 'room:1' });
        expect(spy).toHaveBeenCalledWith('c-1', { channel: 'room:1' });
    });

    test("'heartbeat' action routes to handleHeartbeat", async () => {
        const { svc } = makeService();
        const spy = jest.spyOn(svc, 'handleHeartbeat').mockResolvedValue(undefined);
        await svc.handleAction('c-1', 'heartbeat', {});
        expect(spy).toHaveBeenCalledWith('c-1', {});
    });
});

// ---------------------------------------------------------------------------
// L355-356: handleAction catch block when handler throws
// ---------------------------------------------------------------------------

describe('PresenceService — handleAction catch block (L355-356)', () => {
    test('logs error and sends sendError when action handler throws', async () => {
        const { svc, router } = makeService();
        jest.spyOn(svc, 'handleSetPresence').mockRejectedValue(new Error('handler exploded'));

        await svc.handleAction('c-1', 'set', { status: 'online', channels: [] });

        // sendError ultimately calls router.sendToClient with an error frame
        const errorFrame = router.sendToClient.mock.calls.find(
            ([, msg]) => msg && msg.type === 'error',
        );
        expect(errorFrame).toBeTruthy();
    });
});

// ---------------------------------------------------------------------------
// L361: slow message handler warn when duration > 500ms
// ---------------------------------------------------------------------------

describe('PresenceService — slow handler warn (L361)', () => {
    test('logger.warn fired when action takes > 500ms', async () => {
        const { svc } = makeService();
        const warnSpy = jest.spyOn(svc.logger, 'warn');
        jest.spyOn(svc, 'handleHeartbeat').mockResolvedValue(undefined);

        // Make Date.now() return values 600ms apart
        let call = 0;
        jest.spyOn(Date, 'now').mockImplementation(() => (call++ === 0 ? 0 : 601));

        await svc.handleAction('c-1', 'heartbeat', {});
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Slow message handler'), expect.any(Object));
    });
});

// ---------------------------------------------------------------------------
// L463-464: handleGetPresence catch block
// ---------------------------------------------------------------------------

describe('PresenceService — handleGetPresence catch (L463-464)', () => {
    test('catches error inside try block and sends error to client', async () => {
        const { svc, router } = makeService();
        // getChannelPresence throws inside the try block
        jest.spyOn(svc, 'getChannelPresence').mockImplementation(() => {
            throw new Error('channel map corrupted');
        });

        await svc.handleGetPresence('c-1', { channel: 'room:1' });

        const errorFrame = router.sendToClient.mock.calls.find(([, m]) => m && m.type === 'error');
        expect(errorFrame).toBeTruthy();
    });
});

// ---------------------------------------------------------------------------
// L497-498: handleSubscribePresence catch block
// ---------------------------------------------------------------------------

describe('PresenceService — handleSubscribePresence catch (L497-498)', () => {
    test('catches error when subscribeToChannel throws in distributed mode', async () => {
        const { svc, router } = makeService();
        svc.isDistributed = true;
        // Use public: channel so enforceChannelPermission returns true without channel-list check
        router.getClientData.mockReturnValue({ userContext: { channels: [], userId: 'u1', isAdmin: false } });
        router.subscribeToChannel.mockRejectedValue(new Error('redis subscribe failed'));

        await svc.handleSubscribePresence('c-1', { channel: 'public:room-1' });

        const errorFrame = router.sendToClient.mock.calls.find(([, m]) => m && m.type === 'error');
        expect(errorFrame).toBeTruthy();
    });
});

// ---------------------------------------------------------------------------
// L709: sendError → metricsCollector.recordError when collector is set
// ---------------------------------------------------------------------------

describe('PresenceService — sendError metricsCollector.recordError (L709)', () => {
    test('calls metricsCollector.recordError when metricsCollector is wired', () => {
        const { svc } = makeService();
        const collector = { recordError: jest.fn() };
        svc.metricsCollector = collector;

        svc.sendError('c-1', 'test error');

        expect(collector.recordError).toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// L738: handleDisconnect alias → onClientDisconnect
// ---------------------------------------------------------------------------

describe('PresenceService — handleDisconnect alias (L738)', () => {
    test('handleDisconnect delegates to onClientDisconnect', async () => {
        const { svc } = makeService();
        const spy = jest.spyOn(svc, 'onClientDisconnect').mockResolvedValue(undefined);

        await svc.handleDisconnect('c-1');

        expect(spy).toHaveBeenCalledWith('c-1');
    });
});
