// test/crdt-service-snapshot-actions.test.js
//
// Tests for CRDTService.handleAction dispatch paths for snapshot-management
// actions: listSnapshots, getSnapshotAtVersion, saveVersion, restoreSnapshot.
// These dispatch paths are inline in handleAction and not covered by
// crdt-service.test.js (which covers subscribe/update/awareness/shutdown) or
// crdt-service-unsubscribe.test.js (which covers unsubscribe/getSnapshot).

'use strict';

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

const CRDTService = require('../src/realtime-fanout/crdt-service');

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
});

// ─── listSnapshots dispatch ───────────────────────────────────────────────────

describe('CRDTService — handleAction: listSnapshots', () => {
    test('sends type:crdt action:snapshotList with channel and snapshots array', async () => {
        const { svc, clientSends } = makeService();
        jest.spyOn(svc.snapshotManager, 'handleListSnapshots').mockResolvedValue([]);

        await svc.handleAction('c-1', 'listSnapshots', { channel: 'doc:room-1' });

        const frame = sentTo(clientSends, 'c-1').find((m) => m.action === 'snapshotList');
        expect(frame).toBeTruthy();
        expect(frame.type).toBe('crdt');
        expect(frame.channel).toBe('doc:room-1');
        expect(Array.isArray(frame.snapshots)).toBe(true);
    });

    test('delegates to snapshotManager.handleListSnapshots with correct args', async () => {
        const { svc } = makeService();
        const spy = jest.spyOn(svc.snapshotManager, 'handleListSnapshots').mockResolvedValue([]);

        await svc.handleAction('c-1', 'listSnapshots', { channel: 'doc:room-1', limit: 5 });

        expect(spy).toHaveBeenCalledWith('doc:room-1', 5);
    });

    test('defaults limit to 20 when not provided', async () => {
        const { svc } = makeService();
        const spy = jest.spyOn(svc.snapshotManager, 'handleListSnapshots').mockResolvedValue([]);

        await svc.handleAction('c-1', 'listSnapshots', { channel: 'doc:room-1' });

        expect(spy).toHaveBeenCalledWith('doc:room-1', 20);
    });
});

// ─── getSnapshotAtVersion dispatch ────────────────────────────────────────────

describe('CRDTService — handleAction: getSnapshotAtVersion', () => {
    test('sends error when snapshot not found', async () => {
        const { svc, clientSends } = makeService();
        jest.spyOn(svc.snapshotManager, 'handleGetSnapshotAtVersion').mockResolvedValue(null);

        await svc.handleAction('c-1', 'getSnapshotAtVersion', { channel: 'doc:room-1', timestamp: '2024-01-01T00:00:00Z' });

        const errs = sentTo(clientSends, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });

    test('sends type:crdt action:snapshot with version=true when found', async () => {
        const { svc, clientSends } = makeService();
        jest.spyOn(svc.snapshotManager, 'handleGetSnapshotAtVersion').mockResolvedValue({
            base64: 'abc123',
            timestamp: '2024-01-01T00:00:00Z',
        });

        await svc.handleAction('c-1', 'getSnapshotAtVersion', { channel: 'doc:room-1', timestamp: '2024-01-01T00:00:00Z' });

        const frame = sentTo(clientSends, 'c-1').find((m) => m.action === 'snapshot');
        expect(frame).toBeTruthy();
        expect(frame.type).toBe('crdt');
        expect(frame.version).toBe(true);
        expect(frame.update).toBe('abc123');
        expect(frame.channel).toBe('doc:room-1');
    });
});

// ─── saveVersion dispatch ─────────────────────────────────────────────────────

describe('CRDTService — handleAction: saveVersion', () => {
    test('sends type:crdt action:versionSaved when save succeeds', async () => {
        const { svc, clientSends } = makeService();
        jest.spyOn(svc.snapshotManager, 'handleSaveVersion').mockResolvedValue({
            name: 'v1',
            timestamp: '2024-01-01T00:00:00Z',
        });

        await svc.handleAction('c-1', 'saveVersion', { channel: 'doc:room-1', name: 'v1' });

        const frame = sentTo(clientSends, 'c-1').find((m) => m.action === 'versionSaved');
        expect(frame).toBeTruthy();
        expect(frame.type).toBe('crdt');
        expect(frame.channel).toBe('doc:room-1');
        expect(frame.name).toBe('v1');
    });

    test('sends error when save returns null', async () => {
        const { svc, clientSends } = makeService();
        jest.spyOn(svc.snapshotManager, 'handleSaveVersion').mockResolvedValue(null);

        await svc.handleAction('c-1', 'saveVersion', { channel: 'doc:room-1', name: 'v1' });

        const errs = sentTo(clientSends, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });
});

// ─── restoreSnapshot dispatch ─────────────────────────────────────────────────

describe('CRDTService — handleAction: restoreSnapshot', () => {
    test('sends error when snapshot not found for restore', async () => {
        const { svc, clientSends } = makeService();
        jest.spyOn(svc.snapshotManager, 'handleRestoreSnapshot').mockResolvedValue(null);

        await svc.handleAction('c-1', 'restoreSnapshot', { channel: 'doc:room-1', timestamp: '2024-01-01T00:00:00Z' });

        const errs = sentTo(clientSends, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });

    test('sends type:crdt action:snapshotRestored on success', async () => {
        const { svc, clientSends } = makeService();
        jest.spyOn(svc.snapshotManager, 'handleRestoreSnapshot').mockResolvedValue({
            base64State: 'restored-data',
            restoredTimestamp: '2024-01-01T00:00:00Z',
        });

        await svc.handleAction('c-1', 'restoreSnapshot', { channel: 'doc:room-1', timestamp: '2024-01-01T00:00:00Z' });

        const frame = sentTo(clientSends, 'c-1').find((m) => m.action === 'snapshotRestored');
        expect(frame).toBeTruthy();
        expect(frame.type).toBe('crdt');
        expect(frame.channel).toBe('doc:room-1');
    });

    test('broadcasts crdt:doc-replaced to channel on success', async () => {
        const { svc, router } = makeService();
        jest.spyOn(svc.snapshotManager, 'handleRestoreSnapshot').mockResolvedValue({
            base64State: 'restored-data',
            restoredTimestamp: '2024-01-01T00:00:00Z',
        });

        await svc.handleAction('c-1', 'restoreSnapshot', { channel: 'doc:room-1', timestamp: '2024-01-01T00:00:00Z' });

        expect(router.sendToChannel).toHaveBeenCalledWith(
            'doc:room-1',
            expect.objectContaining({ type: 'crdt:doc-replaced', channel: 'doc:room-1' })
        );
    });
});
