// test/presence-service-broadcast.test.js
//
// Tests for PresenceService methods with zero prior coverage:
//   broadcastPresenceUpdate, cleanupStalePresence, startPresenceHeartbeat.

'use strict';

const PresenceService = require('../src/realtime-fanout/presence-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class SpyLogger {
    constructor() { this.debugs = []; }
    debug(msg) { this.debugs.push(msg); }
    info() {} warn() {} error() {}
}

function makeRouter() {
    return {
        redisAvailable: true,
        sendToClient: jest.fn(),
        sendToChannel: jest.fn().mockResolvedValue(undefined),
        subscribeToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientData: jest.fn().mockReturnValue(null),
    };
}

function makeService(opts = {}) {
    const router = opts.router || makeRouter();
    const logger = opts.logger || new NoopLogger();
    const svc = new PresenceService(router, null, logger);
    return { svc, router, logger };
}

function makePresence(clientId, channels = [], overrides = {}) {
    return {
        clientId,
        status: 'online',
        channels,
        timestamp: new Date().toISOString(),
        lastSeen: new Date().toISOString(),
        lastHeartbeat: Date.now(),
        ...overrides,
    };
}

afterEach(() => jest.clearAllMocks());

// ─── broadcastPresenceUpdate ──────────────────────────────────────────────────

describe('PresenceService — broadcastPresenceUpdate', () => {
    test('sends a presence:update message to each channel in presenceData.channels', async () => {
        const { svc, router } = makeService();
        await svc.shutdown();

        const presenceData = makePresence('c1', ['room:A', 'room:B']);
        await svc.broadcastPresenceUpdate(presenceData);

        const calledChannels = router.sendToChannel.mock.calls.map(([ch]) => ch);
        expect(calledChannels).toContain('presence:room:A');
        expect(calledChannels).toContain('presence:room:B');
        expect(router.sendToChannel).toHaveBeenCalledTimes(2);
    });

    test('message shape includes type=presence, action=update, and presence data', async () => {
        const { svc, router } = makeService();
        await svc.shutdown();

        const presenceData = makePresence('c1', ['room:1']);
        await svc.broadcastPresenceUpdate(presenceData);

        const [, msg, excludeId] = router.sendToChannel.mock.calls[0];
        expect(msg.type).toBe('presence');
        expect(msg.action).toBe('update');
        expect(msg.presence).toBe(presenceData);
        expect(excludeId).toBe('c1');
    });

    test('is a no-op when channels array is empty', async () => {
        const { svc, router } = makeService();
        await svc.shutdown();

        const presenceData = makePresence('c1', []);
        await svc.broadcastPresenceUpdate(presenceData);

        expect(router.sendToChannel).not.toHaveBeenCalled();
    });

    test('logs debug when redis is unavailable and channels are present', async () => {
        const logger = new SpyLogger();
        const router = makeRouter();
        router.redisAvailable = false;
        const svc = new PresenceService(router, null, logger);
        await svc.shutdown();

        const presenceData = makePresence('c1', ['room:1']);
        await svc.broadcastPresenceUpdate(presenceData);

        expect(logger.debugs.some((m) => /local only/.test(m))).toBe(true);
    });

    test('does NOT log debug when redis is available', async () => {
        const logger = new SpyLogger();
        const router = makeRouter();
        router.redisAvailable = true;
        const svc = new PresenceService(router, null, logger);
        await svc.shutdown();

        const presenceData = makePresence('c1', ['room:1']);
        await svc.broadcastPresenceUpdate(presenceData);

        expect(logger.debugs.some((m) => /local only/.test(m))).toBe(false);
    });
});

// ─── cleanupStalePresence ─────────────────────────────────────────────────────

describe('PresenceService — cleanupStalePresence', () => {
    test('no-op when clientPresence is empty', async () => {
        const { svc, router } = makeService();
        await svc.shutdown();

        svc.cleanupStalePresence();

        expect(router.sendToChannel).not.toHaveBeenCalled();
    });

    test('does not mark fresh clients as offline', async () => {
        const { svc } = makeService();
        await svc.shutdown();

        const presence = makePresence('c-fresh', ['room:1'], {
            lastSeen: new Date().toISOString(),
        });
        svc.clientPresence.set('c-fresh', presence);

        svc.cleanupStalePresence();

        expect(svc.clientPresence.get('c-fresh').status).toBe('online');
    });

    test('marks stale clients (lastSeen > presenceTimeout) as offline', async () => {
        const { svc } = makeService();
        await svc.shutdown();

        const staleTs = new Date(Date.now() - svc.presenceTimeout - 1000).toISOString();
        const presence = makePresence('c-stale', ['room:1'], {
            lastSeen: staleTs,
        });
        svc.clientPresence.set('c-stale', presence);

        svc.cleanupStalePresence();
        // setClientOffline is async — flush microtask queue
        await Promise.resolve();

        expect(svc.clientPresence.get('c-stale').status).toBe('offline');
    });

    test('leaves fresh clients untouched when stale ones are found', async () => {
        const { svc } = makeService();
        await svc.shutdown();

        const staleTs = new Date(Date.now() - svc.presenceTimeout - 1000).toISOString();
        const stalePresence = makePresence('c-stale', ['room:1'], { lastSeen: staleTs });
        const freshPresence = makePresence('c-fresh', ['room:1']);
        svc.clientPresence.set('c-stale', stalePresence);
        svc.clientPresence.set('c-fresh', freshPresence);

        svc.cleanupStalePresence();
        await Promise.resolve();

        expect(svc.clientPresence.get('c-stale').status).toBe('offline');
        expect(svc.clientPresence.get('c-fresh').status).toBe('online');
    });
});

// ─── startPresenceHeartbeat ───────────────────────────────────────────────────

describe('PresenceService — startPresenceHeartbeat', () => {
    test('sets presenceHeartbeatInterval to a non-null value', async () => {
        const { svc } = makeService();
        // The ctor calls startPresenceHeartbeat automatically.
        expect(svc.presenceHeartbeatInterval).not.toBeNull();
        await svc.shutdown();
    });

    test('shutdown clears the heartbeat interval', async () => {
        const { svc } = makeService();
        expect(svc.presenceHeartbeatInterval).not.toBeNull();

        await svc.shutdown();

        expect(svc.presenceHeartbeatInterval).toBeNull();
    });
});
