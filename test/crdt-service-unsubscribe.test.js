// test/crdt-service-unsubscribe.test.js
//
// Tests for CRDTService.handleUnsubscribe and handleGetSnapshot —
// behaviors not covered by crdt-service.test.js (which covers
// handleUpdate + handleAwareness + handleSubscribe + shutdown + batching).

'use strict';

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

const CRDTService = require('../src/realtime-fanout/crdt-service');
const { enforceChannelPermission } = require('../src/realtime-fanout/authz-interceptor');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeRouter() {
    const clientSends = [];
    const router = {
        subscribeToChannel: jest.fn().mockResolvedValue(true),
        unsubscribeFromChannel: jest.fn().mockResolvedValue(true),
        sendToChannel: jest.fn().mockResolvedValue(true),
        sendToClient: jest.fn((clientId, msg) => clientSends.push({ clientId, message: msg })),
        broadcastToAll: jest.fn(),
        getClientData: jest.fn(() => ({
            clientId: 'c-1',
            userContext: { userId: 'u1', displayName: 'U1', channels: [] },
        })),
        onRemoteChannelMessage: jest.fn(),
    };
    return { router, clientSends };
}

function makeService() {
    const { router, clientSends } = makeRouter();
    const dynamoClient = { send: jest.fn().mockResolvedValue({ Items: [] }) };
    const svc = new CRDTService(router, new NoopLogger(), null, null, dynamoClient);
    svc.eventBridgeClient = { send: jest.fn().mockResolvedValue({ FailedEntryCount: 0, Entries: [] }) };
    return { svc, router, clientSends };
}

function sentTo(clientSends, clientId) {
    return clientSends.filter((s) => s.clientId === clientId).map((s) => s.message);
}

afterEach(() => {
    jest.clearAllMocks();
    enforceChannelPermission.mockReturnValue(true);
});

// ─── handleUnsubscribe: validation ───────────────────────────────────────────

describe('CRDTService — handleUnsubscribe: validation', () => {
    test('missing channel sends error and returns early', async () => {
        const { svc, clientSends } = makeService();
        await svc.handleUnsubscribe('c-1', {});

        const errs = sentTo(clientSends, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });

    test('null channel sends error', async () => {
        const { svc, clientSends } = makeService();
        await svc.handleUnsubscribe('c-1', { channel: null });

        const errs = sentTo(clientSends, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });
});

// ─── handleUnsubscribe: happy path ───────────────────────────────────────────

describe('CRDTService — handleUnsubscribe: happy path', () => {
    test('sends type:crdt action:unsubscribed ack with channel and timestamp', async () => {
        const { svc, clientSends } = makeService();
        await svc.handleUnsubscribe('c-1', { channel: 'doc:room-1' });

        const ack = sentTo(clientSends, 'c-1').find((m) => m.action === 'unsubscribed');
        expect(ack).toBeTruthy();
        expect(ack.type).toBe('crdt');
        expect(ack.channel).toBe('doc:room-1');
        expect(typeof ack.timestamp).toBe('string');
    });

    test('calls unsubscribeFromChannel on router', async () => {
        const { svc, router } = makeService();
        await svc.handleUnsubscribe('c-1', { channel: 'doc:room-1' });

        expect(router.unsubscribeFromChannel).toHaveBeenCalledWith('c-1', 'doc:room-1');
    });

    test('decrements subscriberCount when state exists', async () => {
        const { svc } = makeService();
        // Seed a channel state with 2 subscribers.
        svc.channelStates.set('doc:room-1', {
            ydoc: null,
            subscriberCount: 2,
            operationsSinceSnapshot: 0,
            hydrated: true,
            pendingRemoteUpdates: [],
        });

        await svc.handleUnsubscribe('c-1', { channel: 'doc:room-1' });

        expect(svc.channelStates.get('doc:room-1').subscriberCount).toBe(1);
    });

    test('starts eviction when last subscriber leaves (subscriberCount reaches 0)', async () => {
        const { svc } = makeService();
        svc.channelStates.set('doc:room-1', {
            ydoc: null,
            subscriberCount: 1,
            operationsSinceSnapshot: 0,
            hydrated: true,
            pendingRemoteUpdates: [],
        });

        const startEvictionSpy = jest.spyOn(svc.evictionManager, 'startEviction');
        await svc.handleUnsubscribe('c-1', { channel: 'doc:room-1' });

        expect(startEvictionSpy).toHaveBeenCalledWith('doc:room-1', expect.any(Function));
    });
});

// ─── handleGetSnapshot: validation ───────────────────────────────────────────

describe('CRDTService — handleGetSnapshot: validation', () => {
    test('missing channel sends error and returns early', async () => {
        const { svc, clientSends } = makeService();
        await svc.handleGetSnapshot('c-1', {});

        const errs = sentTo(clientSends, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });

    test('non-string channel sends error', async () => {
        const { svc, clientSends } = makeService();
        await svc.handleGetSnapshot('c-1', { channel: 42 });

        const errs = sentTo(clientSends, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });

    test('authz failure returns early without sending snapshot', async () => {
        enforceChannelPermission.mockReturnValue(false);
        const { svc, clientSends } = makeService();
        await svc.handleGetSnapshot('c-1', { channel: 'doc:room-1' });

        const snapshots = sentTo(clientSends, 'c-1').filter((m) => m.type === 'crdt:snapshot');
        expect(snapshots).toHaveLength(0);
    });
});

// ─── handleGetSnapshot: happy path ───────────────────────────────────────────

describe('CRDTService — handleGetSnapshot: happy path', () => {
    test('sends type:crdt:snapshot frame with channel', async () => {
        const { svc, clientSends } = makeService();
        await svc.handleGetSnapshot('c-1', { channel: 'doc:room-1' });

        const snap = sentTo(clientSends, 'c-1').find((m) => m.type === 'crdt:snapshot');
        expect(snap).toBeTruthy();
        expect(snap.channel).toBe('doc:room-1');
    });

    test('snapshot frame includes snapshot property', async () => {
        const { svc, clientSends } = makeService();
        await svc.handleGetSnapshot('c-1', { channel: 'doc:room-1' });

        const snap = sentTo(clientSends, 'c-1').find((m) => m.type === 'crdt:snapshot');
        expect(snap).toHaveProperty('snapshot');
    });
});
