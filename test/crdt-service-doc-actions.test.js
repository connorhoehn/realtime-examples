// test/crdt-service-doc-actions.test.js
//
// Tests for CRDTService.handleAction dispatch paths for document-management
// actions: listDocuments, createDocument, deleteDocument, updateDocumentMeta,
// and getDocumentPresence. Not covered by existing CRDT test files.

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

// ─── listDocuments dispatch ───────────────────────────────────────────────────

describe('CRDTService — handleAction: listDocuments', () => {
    test('sends type:crdt action:documentList with documents array', async () => {
        const { svc, clientSends } = makeService();
        const fakeDoc = { id: 'doc-1', title: 'Test', createdAt: Date.now() };
        jest.spyOn(svc.metadataService, 'handleListDocuments').mockResolvedValue([fakeDoc]);

        await svc.handleAction('c-1', 'listDocuments', {});

        const frame = sentTo(clientSends, 'c-1').find((m) => m.action === 'documentList');
        expect(frame).toBeTruthy();
        expect(frame.type).toBe('crdt');
        expect(Array.isArray(frame.documents)).toBe(true);
        expect(frame.documents[0].id).toBe('doc-1');
    });

    test('returns empty array when no documents exist', async () => {
        const { svc, clientSends } = makeService();
        jest.spyOn(svc.metadataService, 'handleListDocuments').mockResolvedValue([]);

        await svc.handleAction('c-1', 'listDocuments', {});

        const frame = sentTo(clientSends, 'c-1').find((m) => m.action === 'documentList');
        expect(frame.documents).toHaveLength(0);
    });
});

// ─── createDocument dispatch ──────────────────────────────────────────────────

describe('CRDTService — handleAction: createDocument', () => {
    test('broadcasts type:crdt action:documentCreated to all clients', async () => {
        const { svc, router } = makeService();
        const fakeDoc = { id: 'doc-2', title: 'New Doc', createdAt: Date.now() };
        jest.spyOn(svc.metadataService, 'handleCreateDocument').mockResolvedValue(fakeDoc);

        await svc.handleAction('c-1', 'createDocument', { meta: { title: 'New Doc' } });

        expect(router.broadcastToAll).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'crdt', action: 'documentCreated', document: fakeDoc })
        );
    });

    test('passes userId from userContext to metadataService', async () => {
        const { svc } = makeService();
        const spy = jest.spyOn(svc.metadataService, 'handleCreateDocument').mockResolvedValue({ id: 'doc-3' });

        await svc.handleAction('c-1', 'createDocument', { meta: { title: 'Doc' } });

        expect(spy).toHaveBeenCalledWith(expect.objectContaining({ createdBy: 'u1' }));
    });
});

// ─── deleteDocument dispatch ──────────────────────────────────────────────────

describe('CRDTService — handleAction: deleteDocument', () => {
    test('broadcasts type:crdt action:documentDeleted to all clients', async () => {
        const { svc, router } = makeService();
        jest.spyOn(svc.metadataService, 'handleDeleteDocument').mockResolvedValue(undefined);

        await svc.handleAction('c-1', 'deleteDocument', { documentId: 'doc-4' });

        expect(router.broadcastToAll).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'crdt', action: 'documentDeleted', documentId: 'doc-4' })
        );
    });

    test('requires auth — sends error when no userContext', async () => {
        const { svc, clientSends, router } = makeService();
        router.getClientData.mockReturnValue(null);

        await svc.handleAction('c-1', 'deleteDocument', { documentId: 'doc-4' });

        const errs = sentTo(clientSends, 'c-1').filter((m) => m.type === 'error');
        expect(errs).toHaveLength(1);
    });
});

// ─── updateDocumentMeta dispatch ──────────────────────────────────────────────

describe('CRDTService — handleAction: updateDocumentMeta', () => {
    test('broadcasts type:crdt action:documentMetaUpdated to all clients', async () => {
        const { svc, router } = makeService();
        const updatedMeta = { title: 'Renamed' };
        jest.spyOn(svc.metadataService, 'handleUpdateDocumentMeta').mockResolvedValue(updatedMeta);

        await svc.handleAction('c-1', 'updateDocumentMeta', { documentId: 'doc-5', meta: { title: 'Renamed' } });

        expect(router.broadcastToAll).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'crdt', action: 'documentMetaUpdated', documentId: 'doc-5', meta: updatedMeta })
        );
    });
});

// ─── getDocumentPresence dispatch ─────────────────────────────────────────────

describe('CRDTService — handleAction: getDocumentPresence', () => {
    test('sends type:crdt action:documentPresence with presence map', async () => {
        const { svc, clientSends } = makeService();

        await svc.handleAction('c-1', 'getDocumentPresence', {});

        const frame = sentTo(clientSends, 'c-1').find((m) => m.action === 'documentPresence');
        expect(frame).toBeTruthy();
        expect(frame.type).toBe('crdt');
        expect(typeof frame.presence).toBe('object');
    });
});
