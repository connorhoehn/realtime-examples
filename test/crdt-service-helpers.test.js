// test/crdt-service-helpers.test.js
//
// Tests for CRDTService internal helper methods with zero prior coverage:
//   _validateChannel, _requireAuth, _broadcastCoalescedOps,
//   _writePeriodicSnapshots.

'use strict';

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

const CRDTService = require('../src/realtime-fanout/crdt-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class SpyLogger {
    constructor() { this.warns = []; this.errors = []; this.debugs = []; }
    debug(msg) { this.debugs.push(msg); }
    info() {}
    warn(msg, meta) { this.warns.push({ msg, meta }); }
    error(msg, meta) { this.errors.push({ msg, meta }); }
}

function makeRouter(opts = {}) {
    const clientSends = [];
    return {
        router: {
            subscribeToChannel: jest.fn().mockResolvedValue(true),
            unsubscribeFromChannel: jest.fn().mockResolvedValue(true),
            sendToChannel: opts.sendToChannel || jest.fn().mockResolvedValue(true),
            sendToClient: jest.fn((cid, msg) => clientSends.push({ clientId: cid, message: msg })),
            broadcastToAll: jest.fn(),
            getClientData: opts.getClientData || jest.fn(() => ({
                clientId: 'c1',
                userContext: { userId: 'u1', displayName: 'U1' },
            })),
            onRemoteChannelMessage: jest.fn(),
        },
        clientSends,
    };
}

function makeService(opts = {}) {
    const { router, clientSends } = makeRouter(opts);
    const logger = opts.logger || new NoopLogger();
    const dynamo = { send: jest.fn().mockResolvedValue({ Items: [] }) };
    const svc = new CRDTService(router, logger, null, null, dynamo);
    return { svc, router, clientSends, logger };
}

afterEach(() => {
    jest.clearAllMocks();
});

// ─── _validateChannel ─────────────────────────────────────────────────────────

describe('CRDTService — _validateChannel', () => {
    test('accepts a valid non-empty string within 50 chars', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        expect(svc._validateChannel('room:1')).toBe(true);
    });

    test('rejects empty string', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        expect(svc._validateChannel('')).toBe(false);
    });

    test('rejects non-string values (null, number, undefined)', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        expect(svc._validateChannel(null)).toBe(false);
        expect(svc._validateChannel(42)).toBe(false);
        expect(svc._validateChannel(undefined)).toBe(false);
    });

    test('rejects strings exceeding 50 characters', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        expect(svc._validateChannel('a'.repeat(51))).toBe(false);
    });

    test('accepts exactly 50 characters', async () => {
        const { svc } = makeService();
        await svc.shutdown();
        expect(svc._validateChannel('a'.repeat(50))).toBe(true);
    });
});

// ─── _requireAuth ─────────────────────────────────────────────────────────────

describe('CRDTService — _requireAuth', () => {
    test('returns true when client has userContext', async () => {
        const { svc } = makeService();
        await svc.shutdown();

        const result = svc._requireAuth('c1', 'subscribe');

        expect(result).toBe(true);
    });

    test('returns false when getClientData returns null', async () => {
        const { svc, clientSends } = makeService({
            getClientData: jest.fn().mockReturnValue(null),
        });
        await svc.shutdown();

        const result = svc._requireAuth('c1', 'subscribe');

        expect(result).toBe(false);
        expect(clientSends.some((s) => s.message.type === 'error')).toBe(true);
    });

    test('returns false when client has no userContext in clientData', async () => {
        const { svc, clientSends } = makeService({
            getClientData: jest.fn().mockReturnValue({ clientId: 'c1' }),
        });
        await svc.shutdown();

        const result = svc._requireAuth('c1', 'update');

        expect(result).toBe(false);
    });

    test('sends AUTH_FAILED error frame to client when unauthorized', async () => {
        const { svc, clientSends } = makeService({
            getClientData: jest.fn().mockReturnValue(null),
        });
        await svc.shutdown();

        svc._requireAuth('c1', 'subscribe');

        const errFrame = clientSends.find((s) => s.clientId === 'c1')?.message;
        expect(errFrame).toBeDefined();
        expect(errFrame.type).toBe('error');
    });

    test('logs warn when unauthorized', async () => {
        const logger = new SpyLogger();
        const { svc } = makeService({
            logger,
            getClientData: jest.fn().mockReturnValue(null),
        });
        await svc.shutdown();

        svc._requireAuth('c1', 'subscribe');

        expect(logger.warns.some(({ msg }) => /Unauthorized/.test(msg))).toBe(true);
    });
});

// ─── _broadcastCoalescedOps ───────────────────────────────────────────────────

describe('CRDTService — _broadcastCoalescedOps', () => {
    test('is a no-op when items is empty', async () => {
        const sendToChannel = jest.fn().mockResolvedValue(true);
        const { svc } = makeService({ sendToChannel });
        await svc.shutdown();

        await svc._broadcastCoalescedOps('room:1', []);

        expect(sendToChannel).not.toHaveBeenCalled();
    });

    test('is a no-op when items is null', async () => {
        const sendToChannel = jest.fn().mockResolvedValue(true);
        const { svc } = makeService({ sendToChannel });
        await svc.shutdown();

        await svc._broadcastCoalescedOps('room:1', null);

        expect(sendToChannel).not.toHaveBeenCalled();
    });

    test('sends crdt:update to the channel using the first item', async () => {
        const sendToChannel = jest.fn().mockResolvedValue(true);
        const { svc } = makeService({ sendToChannel });
        await svc.shutdown();

        const items = [{ update: 'abc', senderClientId: 'c1', count: 2 }];
        await svc._broadcastCoalescedOps('room:1', items);

        expect(sendToChannel).toHaveBeenCalledWith(
            'room:1',
            expect.objectContaining({ type: 'crdt:update', channel: 'room:1', update: 'abc' }),
            'c1',
        );
    });

    test('logs error and does not rethrow when sendToChannel throws', async () => {
        const logger = new SpyLogger();
        const sendToChannel = jest.fn().mockRejectedValue(new Error('redis down'));
        const { svc } = makeService({ logger, sendToChannel });
        await svc.shutdown();

        await expect(
            svc._broadcastCoalescedOps('room:1', [{ update: 'x', senderClientId: 'c1' }])
        ).resolves.not.toThrow();

        expect(logger.errors.length).toBeGreaterThan(0);
    });
});

// ─── _writePeriodicSnapshots ──────────────────────────────────────────────────

describe('CRDTService — _writePeriodicSnapshots', () => {
    test('is a no-op when channelStates is empty', async () => {
        const { svc } = makeService();
        await svc.shutdown();

        const writeSnapshot = jest.fn().mockResolvedValue(undefined);
        svc.snapshotManager.writeSnapshot = writeSnapshot;
        svc.channelStates.clear();

        await svc._writePeriodicSnapshots();

        expect(writeSnapshot).not.toHaveBeenCalled();
    });

    test('calls writeSnapshot only for channels with operationsSinceSnapshot > 0', async () => {
        const { svc } = makeService();
        await svc.shutdown();

        const writeSnapshot = jest.fn().mockResolvedValue(undefined);
        svc.snapshotManager.writeSnapshot = writeSnapshot;

        svc.channelStates.set('room:dirty', { operationsSinceSnapshot: 3 });
        svc.channelStates.set('room:clean', { operationsSinceSnapshot: 0 });

        await svc._writePeriodicSnapshots();

        expect(writeSnapshot).toHaveBeenCalledTimes(1);
        expect(writeSnapshot).toHaveBeenCalledWith('room:dirty');
    });
});
