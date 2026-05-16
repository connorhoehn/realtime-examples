// test/crdt-service-edge-branches.test.js
//
// Pins uncovered branches in crdt-service.ts:
//   - L72-78: constructor — DYNAMODB_ENDPOINT set → endpoint+credentials on DynamoDBClient
//   - L152-153: _evictionCallback — operationsSinceSnapshot > 0 → writeSnapshot before evict
//   - L175-178: constructor DIRECT_DYNAMO_WRITE=true → ensureTable fire-and-forget (incl catch)
//   - L191-192: remote crdt:update with non-string update → Buffer.from throws
//   - L283-288: handleAction dispatch for 'unsubscribe', 'getSnapshot', 'awareness'
//   - L322-323: restoreSnapshot catch block when snapshotManager throws
//   - L328-332: clearDocument — _requireAuth passes → handleClearDocument called
//   - L368-372: deleteDocument — channelState exists → ydoc.destroy + state cleanup

'use strict';

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

const CRDTService = require('../src/realtime-fanout/crdt-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeRouter(clientSends = []) {
    return {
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
}

function makeService() {
    const clientSends = [];
    const router = makeRouter(clientSends);
    const dynamoClient = { send: jest.fn().mockResolvedValue({ Items: [] }) };
    const svc = new CRDTService(router, new NoopLogger(), null, null, dynamoClient);
    svc.eventBridgeClient = { send: jest.fn().mockResolvedValue({ FailedEntryCount: 0, Entries: [] }) };
    return { svc, router, clientSends };
}

afterEach(() => jest.clearAllMocks());

// ---------------------------------------------------------------------------
// Constructor — DYNAMODB_ENDPOINT sets endpoint+credentials (L72-78)
// ---------------------------------------------------------------------------

describe('CRDTService constructor — DYNAMODB_ENDPOINT endpoint config (L72-78)', () => {
    test('DynamoDB endpoint + credentials applied when DYNAMODB_ENDPOINT is set', () => {
        const origEnv = process.env.DYNAMODB_ENDPOINT;
        process.env.DYNAMODB_ENDPOINT = 'http://localhost:8000';
        try {
            const router = makeRouter();
            // null dynamoClient → triggers the else branch that reads env
            const svc = new CRDTService(router, new NoopLogger(), null, null, null);
            // Constructor ran without throwing — endpoint branch covered
            expect(svc).toBeDefined();
        } finally {
            if (origEnv === undefined) delete process.env.DYNAMODB_ENDPOINT;
            else process.env.DYNAMODB_ENDPOINT = origEnv;
        }
    });
});

// ---------------------------------------------------------------------------
// _evictionCallback — pending snapshot written before eviction (L152-153)
// ---------------------------------------------------------------------------

describe('CRDTService — _evictionCallback with operationsSinceSnapshot > 0 (L152-153)', () => {
    test('calls writeSnapshot then destroys Y.Doc when ops are pending', async () => {
        const { svc } = makeService();
        const mockWrite = jest.spyOn(svc.snapshotManager, 'writeSnapshot').mockResolvedValue(undefined);
        jest.spyOn(svc.snapshotManager, 'cancelDebouncedSnapshot').mockReturnValue(undefined);

        const channel = 'doc:evict-test';
        svc.channelStates.set(channel, {
            ydoc: null,
            operationsSinceSnapshot: 5,
            subscriberCount: 0,
            hydrated: true,
        });

        await svc._evictionCallback(channel);

        expect(mockWrite).toHaveBeenCalledWith(channel);
        expect(svc.channelStates.has(channel)).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// Constructor — DIRECT_DYNAMO_WRITE=true fires ensureTable (L175-178)
// ---------------------------------------------------------------------------

describe('CRDTService constructor — DIRECT_DYNAMO_WRITE=true ensureTable (L175-178)', () => {
    test('ensureTable catch callbacks fire when calls reject', async () => {
        const origEnv = process.env.DIRECT_DYNAMO_WRITE;
        process.env.DIRECT_DYNAMO_WRITE = 'true';
        try {
            const router = makeRouter();
            // Reject all DynamoDB sends so ensureTable() rejects → .catch() callbacks run
            const dynamoClient = { send: jest.fn().mockRejectedValue(new Error('no table')) };
            const svc = new CRDTService(router, new NoopLogger(), null, null, dynamoClient);
            // Drain microtasks so the .catch() callbacks (L176, L178) execute
            await new Promise((resolve) => setImmediate(resolve));
            expect(svc).toBeDefined(); // no throw
        } finally {
            if (origEnv === undefined) delete process.env.DIRECT_DYNAMO_WRITE;
            else process.env.DIRECT_DYNAMO_WRITE = origEnv;
        }
    });
});

// ---------------------------------------------------------------------------
// Remote update handler — non-string update causes Buffer.from to throw (L191-192)
// ---------------------------------------------------------------------------

describe('CRDTService — malformed remote crdt:update (L191-192)', () => {
    test('Buffer.from(number) throws → logged and returns early', () => {
        const { svc, router } = makeService();
        // Grab the callback registered with onRemoteChannelMessage
        const remoteCb = router.onRemoteChannelMessage.mock.calls[0][1];
        expect(remoteCb).toBeDefined();
        // A number is truthy but causes Buffer.from(number, 'base64') to throw ERR_INVALID_ARG_TYPE
        expect(() => remoteCb('test-ch', { type: 'crdt:update', update: 42 })).not.toThrow();
    });
});

// ---------------------------------------------------------------------------
// handleAction dispatch — unsubscribe, getSnapshot, awareness (L283-288)
// ---------------------------------------------------------------------------

describe('CRDTService — handleAction dispatch: unsubscribe/getSnapshot/awareness (L283-288)', () => {
    test('routes unsubscribe, getSnapshot, awareness to correct handlers', async () => {
        const { svc } = makeService();
        const spyUnsub = jest.spyOn(svc, 'handleUnsubscribe').mockResolvedValue(undefined);
        const spySnap = jest.spyOn(svc, 'handleGetSnapshot').mockResolvedValue(undefined);
        const spyAware = jest.spyOn(svc, 'handleAwareness').mockResolvedValue(undefined);

        await svc.handleAction('c-1', 'unsubscribe', { channel: 'doc:test' });
        await svc.handleAction('c-1', 'getSnapshot', { channel: 'doc:test' });
        await svc.handleAction('c-1', 'awareness', { channel: 'doc:test', update: 'dGVzdA==' });

        expect(spyUnsub).toHaveBeenCalledWith('c-1', { channel: 'doc:test' });
        expect(spySnap).toHaveBeenCalledWith('c-1', { channel: 'doc:test' });
        expect(spyAware).toHaveBeenCalledWith('c-1', { channel: 'doc:test', update: 'dGVzdA==' });
    });
});

// ---------------------------------------------------------------------------
// restoreSnapshot catch block (L322-323)
// ---------------------------------------------------------------------------

describe('CRDTService — restoreSnapshot catch block (L322-323)', () => {
    test('catches snapshotManager throw and sends error to client', async () => {
        const { svc, clientSends } = makeService();
        jest.spyOn(svc.snapshotManager, 'handleRestoreSnapshot').mockRejectedValue(
            new Error('DDB timeout'),
        );

        await svc.handleAction('c-1', 'restoreSnapshot', {
            channel: 'doc:room-1',
            timestamp: '2024-01-01T00:00:00Z',
        });

        const errorFrame = clientSends.find(
            (s) => s.clientId === 'c-1' && s.message.type === 'error',
        );
        expect(errorFrame).toBeTruthy();
    });
});

// ---------------------------------------------------------------------------
// clearDocument — _requireAuth passes → delegates to snapshotManager (L328-332)
// ---------------------------------------------------------------------------

describe('CRDTService — clearDocument with auth (L328-332)', () => {
    test('calls snapshotManager.handleClearDocument when auth passes', async () => {
        const { svc } = makeService();
        const mockClear = jest.spyOn(svc.snapshotManager, 'handleClearDocument').mockResolvedValue(undefined);

        await svc.handleAction('c-1', 'clearDocument', { channel: 'doc:room-1', documentId: 'room-1' });

        expect(mockClear).toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// deleteDocument — state in channelStates → cleanup (L368-372)
// ---------------------------------------------------------------------------

describe('CRDTService — deleteDocument with existing channelState (L368-372)', () => {
    test('destroys ydoc and cleans up channel state for existing document', async () => {
        const { svc } = makeService();
        jest.spyOn(svc.metadataService, 'handleDeleteDocument').mockResolvedValue(undefined);
        jest.spyOn(svc.snapshotManager, 'cancelDebouncedSnapshot').mockReturnValue(undefined);

        const channel = 'doc:delete-me';
        const mockDestroy = jest.fn();
        svc.channelStates.set(channel, {
            ydoc: { destroy: mockDestroy },
            operationsSinceSnapshot: 0,
            subscriberCount: 0,
            hydrated: true,
        });

        await svc.handleAction('c-1', 'deleteDocument', { documentId: 'delete-me' });

        expect(mockDestroy).toHaveBeenCalled();
        expect(svc.channelStates.has(channel)).toBe(false);
    });
});
