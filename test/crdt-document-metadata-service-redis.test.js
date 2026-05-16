// test/crdt-document-metadata-service-redis.test.js
//
// Covers the Redis-available paths, ensureTable(), messageRouter broadcast,
// and DynamoDB error branches — all untested in the companion fallback suite.

const DocumentMetadataService = require('../src/realtime-fanout/crdt/DocumentMetadataService');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeRedisClient(overrides = {}) {
    return {
        set: jest.fn().mockResolvedValue('OK'),
        get: jest.fn().mockResolvedValue(null),
        del: jest.fn().mockResolvedValue(1),
        zAdd: jest.fn().mockResolvedValue(1),
        zRem: jest.fn().mockResolvedValue(1),
        zRange: jest.fn().mockResolvedValue([]),
        ...overrides,
    };
}

function makeService({ redisOverrides = {}, dynamoOverrides = {} } = {}) {
    const dynamoSend = jest.fn().mockResolvedValue({});
    const dynamoClient = { send: dynamoSend, ...dynamoOverrides };
    const redisClient = makeRedisClient(redisOverrides);
    const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

    const svc = new DocumentMetadataService({
        dynamoClient,
        redisClient,
        logger,
        isRedisAvailable: () => true,
    });
    return { svc, dynamoSend, redisClient, logger };
}

// ─── ensureTable() ────────────────────────────────────────────────────────────

describe('DocumentMetadataService — ensureTable()', () => {
    test('logs info when table already exists', async () => {
        const { svc, dynamoSend, logger } = makeService();
        dynamoSend.mockResolvedValueOnce({ Table: { TableName: 'crdt-documents' } });
        await svc.ensureTable();
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('exists'));
        expect(dynamoSend).toHaveBeenCalledTimes(1);
        expect(dynamoSend.mock.calls[0][0].constructor.name).toBe('DescribeTableCommand');
    });

    test('creates table when ResourceNotFoundException is thrown', async () => {
        const { svc, dynamoSend, logger } = makeService();
        const notFound = Object.assign(new Error('not found'), { name: 'ResourceNotFoundException' });
        dynamoSend.mockRejectedValueOnce(notFound);     // DescribeTable
        dynamoSend.mockResolvedValueOnce({});            // CreateTable
        await svc.ensureTable();
        expect(dynamoSend).toHaveBeenCalledTimes(2);
        expect(dynamoSend.mock.calls[1][0].constructor.name).toBe('CreateTableCommand');
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('created'));
    });

    test('logs error for unrelated DescribeTable failure', async () => {
        const { svc, dynamoSend, logger } = makeService();
        dynamoSend.mockRejectedValueOnce(Object.assign(new Error('access denied'), { name: 'AccessDeniedException' }));
        await svc.ensureTable();
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Error checking'), expect.any(String));
        expect(dynamoSend).toHaveBeenCalledTimes(1);
    });
});

// ─── handleCreateDocument — Redis path ───────────────────────────────────────

describe('DocumentMetadataService — handleCreateDocument Redis path', () => {
    test('writes meta to Redis set and sorted list', async () => {
        const { svc, redisClient } = makeService();
        const doc = await svc.handleCreateDocument({ meta: { title: 'Redis Doc' }, createdBy: 'u1' });
        expect(redisClient.set).toHaveBeenCalledWith(
            `doc:meta:${doc.id}`,
            expect.stringContaining(doc.id),
        );
        expect(redisClient.zAdd).toHaveBeenCalledWith(
            'doc:list',
            expect.objectContaining({ value: doc.id }),
        );
    });

    test('calls messageRouter.sendToChannel with doc.created payload', async () => {
        const { svc } = makeService();
        const messageRouter = { sendToChannel: jest.fn().mockResolvedValue(undefined) };
        svc.messageRouter = messageRouter;
        const doc = await svc.handleCreateDocument({
            meta: { title: 'Broadcast Doc' },
            createdBy: 'u-42',
            createdByName: 'Alice',
        });
        expect(messageRouter.sendToChannel).toHaveBeenCalledWith(
            'activity:broadcast',
            expect.objectContaining({
                type: 'activity:event',
                payload: expect.objectContaining({
                    eventType: 'doc.created',
                    userId: 'u-42',
                    displayName: 'Alice',
                    detail: expect.objectContaining({ documentId: doc.id }),
                }),
            }),
        );
    });

    test('catches and logs messageRouter.sendToChannel errors without rethrowing', async () => {
        const { svc, logger } = makeService();
        const messageRouter = { sendToChannel: jest.fn().mockRejectedValue(new Error('bus down')) };
        svc.messageRouter = messageRouter;
        await expect(
            svc.handleCreateDocument({ meta: { title: 'Noisy Broadcast' }, createdBy: 'u1' })
        ).resolves.toBeDefined();
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to broadcast'),
            expect.any(String),
        );
    });
});

// ─── handleListDocuments — Redis path ────────────────────────────────────────

describe('DocumentMetadataService — handleListDocuments Redis path', () => {
    test('reads metas from Redis when sorted-set is populated', async () => {
        const docA = { id: 'id-a', title: 'A', updatedAt: '2026-01-02T00:00:00.000Z' };
        const docB = { id: 'id-b', title: 'B', updatedAt: '2026-01-01T00:00:00.000Z' };
        const { svc, redisClient } = makeService({
            redisOverrides: {
                zRange: jest.fn().mockResolvedValue(['id-a', 'id-b']),
                get: jest.fn()
                    .mockResolvedValueOnce(JSON.stringify(docA))
                    .mockResolvedValueOnce(JSON.stringify(docB)),
            },
        });
        const docs = await svc.handleListDocuments();
        expect(docs).toHaveLength(2);
        expect(docs[0].id).toBe('id-a');
    });

    test('hydrates from DynamoDB and re-caches when Redis sorted-set is empty', async () => {
        const dynDoc = {
            documentId: { S: 'id-ddb' },
            title: { S: 'From DDB' },
            type: { S: 'custom' },
            status: { S: 'draft' },
            createdBy: { S: 'u1' },
            createdAt: { S: '2026-01-01T00:00:00.000Z' },
            updatedAt: { S: '2026-01-01T00:00:00.000Z' },
        };
        const { svc, dynamoSend, redisClient, logger } = makeService({
            redisOverrides: {
                zRange: jest.fn().mockResolvedValue([]),   // empty sorted set
            },
        });
        dynamoSend.mockResolvedValueOnce({ Items: [dynDoc] });
        const docs = await svc.handleListDocuments();
        expect(docs).toHaveLength(1);
        expect(docs[0].id).toBe('id-ddb');
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('hydrating from DynamoDB'));
        // re-caches into Redis
        expect(redisClient.set).toHaveBeenCalledWith('doc:meta:id-ddb', expect.any(String));
        expect(redisClient.zAdd).toHaveBeenCalledWith('doc:list', expect.objectContaining({ value: 'id-ddb' }));
    });
});

// ─── handleDeleteDocument — Redis path ───────────────────────────────────────

describe('DocumentMetadataService — handleDeleteDocument Redis path', () => {
    test('removes meta key, sorted-set entry, and snapshot cache from Redis', async () => {
        const { svc, redisClient } = makeService();
        await svc.handleDeleteDocument('doc-xyz');
        expect(redisClient.del).toHaveBeenCalledWith('doc:meta:doc-xyz');
        expect(redisClient.zRem).toHaveBeenCalledWith('doc:list', 'doc-xyz');
        // snapshot cache cleanup
        expect(redisClient.del).toHaveBeenCalledWith('crdt:snapshot:doc:doc-xyz');
    });
});

// ─── handleUpdateDocumentMeta — Redis path ────────────────────────────────────

describe('DocumentMetadataService — handleUpdateDocumentMeta Redis path', () => {
    test('reads from Redis, merges fields, and writes back', async () => {
        const existing = { id: 'doc-1', title: 'Old', status: 'draft', updatedAt: '2026-01-01T00:00:00.000Z' };
        const { svc, redisClient } = makeService({
            redisOverrides: {
                get: jest.fn().mockResolvedValue(JSON.stringify(existing)),
            },
        });
        const updated = await svc.handleUpdateDocumentMeta('doc-1', { title: 'New Title' });
        expect(updated.title).toBe('New Title');
        expect(redisClient.set).toHaveBeenCalledWith('doc:meta:doc-1', expect.stringContaining('New Title'));
    });

    test('falls back to DynamoDB when Redis miss and in-memory miss', async () => {
        const dynDoc = {
            documentId: { S: 'doc-ddb' },
            title: { S: 'DDB Doc' },
            type: { S: 'custom' },
            status: { S: 'draft' },
            createdBy: { S: 'u1' },
            createdAt: { S: '2026-01-01T00:00:00.000Z' },
            updatedAt: { S: '2026-01-01T00:00:00.000Z' },
        };
        const { svc, dynamoSend } = makeService({
            redisOverrides: {
                get: jest.fn().mockResolvedValue(null),   // Redis miss
            },
        });
        dynamoSend.mockResolvedValueOnce({ Item: dynDoc });  // GetItemCommand
        const updated = await svc.handleUpdateDocumentMeta('doc-ddb', { status: 'published' });
        expect(updated).not.toBeNull();
        expect(updated.status).toBe('published');
    });

    test('returns null when Redis, in-memory, and DynamoDB all miss', async () => {
        const { svc, dynamoSend } = makeService({
            redisOverrides: { get: jest.fn().mockResolvedValue(null) },
        });
        dynamoSend.mockResolvedValueOnce({ Item: null });
        const result = await svc.handleUpdateDocumentMeta('no-such-doc', { title: 'X' });
        expect(result).toBeNull();
    });
});

// ─── DynamoDB error paths ─────────────────────────────────────────────────────

describe('DocumentMetadataService — DynamoDB error paths', () => {
    test('_persistDocumentMeta: DDB throw → logger.error, no rethrow', async () => {
        const { svc, dynamoSend, logger } = makeService();
        dynamoSend.mockRejectedValueOnce(new Error('DDB unavailable'));
        await expect(
            svc.handleCreateDocument({ meta: { title: 'T' }, createdBy: 'u1' })
        ).resolves.toBeDefined();
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to persist document metadata'),
            expect.any(String),
        );
    });

    test('_loadDocumentMetaFromDynamo: DDB throw → returns null', async () => {
        const { svc, dynamoSend, logger } = makeService({
            redisOverrides: { get: jest.fn().mockResolvedValue(null) },
        });
        dynamoSend.mockRejectedValueOnce(new Error('timeout'));
        const result = await svc.handleUpdateDocumentMeta('err-doc', { title: 'X' });
        expect(result).toBeNull();
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to load document meta'),
            expect.any(String),
        );
    });

    test('_loadAllDocumentsFromDynamo: DDB throw → returns []', async () => {
        const { svc, dynamoSend, logger } = makeService({
            redisOverrides: { zRange: jest.fn().mockResolvedValue([]) },
        });
        dynamoSend.mockRejectedValueOnce(new Error('scan failed'));
        const docs = await svc.handleListDocuments();
        expect(docs).toEqual([]);
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to scan documents'),
            expect.any(String),
        );
    });
});
