// test/cursor-service-cleanup.test.js
//
// Tests for CursorService lifecycle and TTL-cleanup methods:
//   shutdown, startCleanupTimer, cleanupStaleData,
//   removeStaleClientCursor, broadcastCursorRemoval,
//   removeLocalCursorData / removeCursorData,
//   getChannelCursors.
//
// These paths had zero prior coverage.

'use strict';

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
    constructor() { this.infos = []; this.debugs = []; }
    debug(msg) { this.debugs.push(msg); }
    info(msg)  { this.infos.push(msg); }
    warn() {} error() {}
}

function makeRouter() {
    return {
        redisAvailable: false,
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
    const svc = new CursorService(router, logger);
    return { svc, router, logger };
}

// Helper: seed a cursor entry into the service
function seedCursor(svc, clientId, channel, tsOverride) {
    const ts = tsOverride || new Date().toISOString();
    const data = { clientId, channel, x: 0, y: 0, timestamp: ts };
    svc.clientCursors.set(clientId, data);
    if (!svc.channelCursors.has(channel)) {
        svc.channelCursors.set(channel, new Map());
    }
    svc.channelCursors.get(channel).set(clientId, data);
    return data;
}

afterEach(() => jest.clearAllMocks());

// ─── shutdown ─────────────────────────────────────────────────────────────────

describe('CursorService — shutdown', () => {
    test('clears the cleanup interval and nullifies cleanupTimer', async () => {
        const { svc } = makeService();
        expect(svc.cleanupTimer).not.toBeNull();

        await svc.shutdown();

        expect(svc.cleanupTimer).toBeNull();
    });

    test('clears clientCursors, channelCursors, and cursorUpdateThrottle', async () => {
        const { svc } = makeService();
        seedCursor(svc, 'c1', 'room:1');
        svc.cursorUpdateThrottle.set('c1', Date.now());

        await svc.shutdown();

        expect(svc.clientCursors.size).toBe(0);
        expect(svc.channelCursors.size).toBe(0);
        expect(svc.cursorUpdateThrottle.size).toBe(0);
    });

    test('is safe to call when cleanupTimer is already null', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        await expect(svc.shutdown()).resolves.not.toThrow();
    });
});

// ─── cleanupStaleData ─────────────────────────────────────────────────────────

describe('CursorService — cleanupStaleData', () => {
    test('no-op when clientCursors is empty', async () => {
        const { svc } = makeService();
        await svc.shutdown();

        svc.cleanupStaleData();

        expect(svc.clientCursors.size).toBe(0);
    });

    test('does not remove fresh cursors', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        seedCursor(svc, 'c1', 'room:1'); // fresh timestamp

        svc.cleanupStaleData();

        expect(svc.clientCursors.has('c1')).toBe(true);
    });

    test('removes cursors older than cursorTTL', async () => {
        const { svc, router } = makeService();
        await svc.shutdown();

        const staleTs = new Date(Date.now() - svc.cursorTTL - 1000).toISOString();
        seedCursor(svc, 'c-stale', 'room:1', staleTs);

        svc.cleanupStaleData();
        // removeStaleClientCursor is async; allow microtask queue to flush
        await Promise.resolve();

        expect(svc.clientCursors.has('c-stale')).toBe(false);
        expect(router.sendToChannel).toHaveBeenCalled();
    });

    test('leaves fresh cursors untouched when stale ones are removed', async () => {
        const { svc } = makeService();
        await svc.shutdown();

        const staleTs = new Date(Date.now() - svc.cursorTTL - 1000).toISOString();
        seedCursor(svc, 'c-stale', 'room:1', staleTs);
        seedCursor(svc, 'c-fresh', 'room:1');

        svc.cleanupStaleData();
        await Promise.resolve();

        expect(svc.clientCursors.has('c-stale')).toBe(false);
        expect(svc.clientCursors.has('c-fresh')).toBe(true);
    });

    test('logs info when stale cursors are found', async () => {
        const logger = new SpyLogger();
        const { svc } = makeService({ logger });
        await svc.shutdown();

        const staleTs = new Date(Date.now() - svc.cursorTTL - 1000).toISOString();
        seedCursor(svc, 'c-stale', 'room:1', staleTs);

        svc.cleanupStaleData();
        await Promise.resolve();

        expect(logger.infos.some((m) => /stale/.test(m))).toBe(true);
    });
});

// ─── removeStaleClientCursor ──────────────────────────────────────────────────

describe('CursorService — removeStaleClientCursor', () => {
    test('no-op for an unknown clientId', async () => {
        const { svc } = makeService();
        await svc.shutdown();

        await expect(svc.removeStaleClientCursor('ghost')).resolves.not.toThrow();
    });

    test('removes the client from clientCursors', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        seedCursor(svc, 'c1', 'room:1');

        await svc.removeStaleClientCursor('c1');

        expect(svc.clientCursors.has('c1')).toBe(false);
    });

    test('removes the client from channelCursors', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        seedCursor(svc, 'c1', 'room:1');

        await svc.removeStaleClientCursor('c1');

        expect(svc.channelCursors.has('room:1')).toBe(false);
    });

    test('removes cursorUpdateThrottle entry', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        seedCursor(svc, 'c1', 'room:1');
        svc.cursorUpdateThrottle.set('c1', Date.now());

        await svc.removeStaleClientCursor('c1');

        expect(svc.cursorUpdateThrottle.has('c1')).toBe(false);
    });

    test('broadcasts cursor removal to the channel', async () => {
        const { svc, router } = makeService();
        await svc.shutdown();
        seedCursor(svc, 'c1', 'room:1');

        await svc.removeStaleClientCursor('c1');

        expect(router.sendToChannel).toHaveBeenCalledWith(
            'cursor:room:1',
            expect.objectContaining({ type: 'cursor', action: 'remove', clientId: 'c1' }),
        );
    });

    test('leaves other clients in the channel intact', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        seedCursor(svc, 'c1', 'room:1');
        seedCursor(svc, 'c2', 'room:1');

        await svc.removeStaleClientCursor('c1');

        expect(svc.channelCursors.has('room:1')).toBe(true);
        expect(svc.channelCursors.get('room:1').has('c2')).toBe(true);
    });
});

// ─── broadcastCursorRemoval ───────────────────────────────────────────────────

describe('CursorService — broadcastCursorRemoval', () => {
    test('sends a cursor:remove message to the prefixed channel', async () => {
        const { svc, router } = makeService();
        await svc.shutdown();

        await svc.broadcastCursorRemoval('room:A', 'c1');

        expect(router.sendToChannel).toHaveBeenCalledWith(
            'cursor:room:A',
            expect.objectContaining({
                type: 'cursor',
                action: 'remove',
                channel: 'room:A',
                clientId: 'c1',
            }),
        );
    });
});

// ─── removeLocalCursorData / removeCursorData ─────────────────────────────────

describe('CursorService — removeLocalCursorData', () => {
    test('no-op for an unknown clientId', async () => {
        const { svc } = makeService();
        await svc.shutdown();

        await expect(svc.removeLocalCursorData('ghost')).resolves.not.toThrow();
    });

    test('removes client entry from clientCursors', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        seedCursor(svc, 'c1', 'room:1');

        await svc.removeLocalCursorData('c1');

        expect(svc.clientCursors.has('c1')).toBe(false);
    });

    test('removes client entry from channelCursors', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        seedCursor(svc, 'c1', 'room:1');

        await svc.removeLocalCursorData('c1');

        expect(svc.channelCursors.has('room:1')).toBe(false);
    });

    test('broadcasts cursor removal', async () => {
        const { svc, router } = makeService();
        await svc.shutdown();
        seedCursor(svc, 'c1', 'room:1');

        await svc.removeLocalCursorData('c1');

        expect(router.sendToChannel).toHaveBeenCalledWith(
            'cursor:room:1',
            expect.objectContaining({ action: 'remove' }),
        );
    });

    test('removeCursorData delegates to removeLocalCursorData', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        seedCursor(svc, 'c1', 'room:1');
        const spy = jest.spyOn(svc, 'removeLocalCursorData');

        await svc.removeCursorData('c1');

        expect(spy).toHaveBeenCalledWith('c1');
        spy.mockRestore();
    });
});

// ─── getChannelCursors ────────────────────────────────────────────────────────

describe('CursorService — getChannelCursors', () => {
    test('returns empty array for an unknown channel', async () => {
        const { svc } = makeService();
        await svc.shutdown();

        const result = await svc.getChannelCursors('room:empty');

        expect(result).toEqual([]);
    });

    test('returns all cursor entries for a known channel', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        seedCursor(svc, 'c1', 'room:1');
        seedCursor(svc, 'c2', 'room:1');

        const result = await svc.getChannelCursors('room:1');

        expect(result).toHaveLength(2);
        expect(result.map((r) => r.clientId)).toEqual(expect.arrayContaining(['c1', 'c2']));
    });
});
