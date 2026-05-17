// test/crdt-document-metadata-service-error-branches.test.js
//
// Pins the last two uncovered error-catch branches in
// src/realtime-fanout/crdt/DocumentMetadataService.ts:
//   - L197: Redis re-cache failure inside the DynamoDB-hydration loop
//   - L386: DynamoDB delete failure in _deleteDocumentMetaFromDynamo

const DocumentMetadataService = require('../src/realtime-fanout/crdt/DocumentMetadataService');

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

function makeService({ redisOverrides = {}, dynamoSend, isRedisAvailable = () => true } = {}) {
    const send = dynamoSend || jest.fn().mockResolvedValue({});
    const dynamoClient = { send };
    const redisClient = makeRedisClient(redisOverrides);
    const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const svc = new DocumentMetadataService({
        dynamoClient,
        redisClient,
        logger,
        isRedisAvailable,
    });
    return { svc, send, redisClient, logger };
}

describe('DocumentMetadataService — error-catch branches', () => {
    test('handleListDocuments — Redis re-cache throw is caught and logged (L197)', async () => {
        // Force the path: Redis available → zRange returns empty → hydrate
        // from DDB → re-cache loop runs → redisClient.set throws.
        const ddbDocs = [
            {
                documentId: { S: 'doc-a' },
                title: { S: 'Alpha' },
                type: { S: 'custom' },
                status: { S: 'draft' },
                createdBy: { S: 'u1' },
                createdAt: { S: '2026-01-01T00:00:00Z' },
                updatedAt: { S: '2026-01-02T00:00:00Z' },
                icon: { S: '' },
                description: { S: '' },
            },
            {
                documentId: { S: 'doc-b' },
                title: { S: 'Beta' },
                type: { S: 'custom' },
                status: { S: 'draft' },
                createdBy: { S: 'u1' },
                createdAt: { S: '2026-01-03T00:00:00Z' },
                updatedAt: { S: '2026-01-04T00:00:00Z' },
                icon: { S: '' },
                description: { S: '' },
            },
        ];
        const dynamoSend = jest.fn().mockResolvedValue({ Items: ddbDocs });

        const { svc, redisClient, logger } = makeService({
            dynamoSend,
            redisOverrides: {
                zRange: jest.fn().mockResolvedValue([]), // Redis empty triggers hydration
                set: jest.fn().mockRejectedValue(new Error('redis-down')),
            },
        });

        const result = await svc.handleListDocuments();
        // Both docs returned despite re-cache failure (resilience).
        expect(result).toHaveLength(2);
        // The catch branch fired at least once.
        const errorCalls = logger.error.mock.calls.filter((c) =>
            typeof c[0] === 'string' && c[0].includes('Failed to re-cache doc'));
        expect(errorCalls.length).toBeGreaterThanOrEqual(1);
        expect(errorCalls[0][1]).toBe('redis-down');
    });

    test('handleListDocuments — hydration falls back gracefully when DDB returns minimal-field items (covers _dynamoItemToDocument default arms)', async () => {
        // Only documentId is set; every other field exercises the
        // ternary fallback arm in _dynamoItemToDocument.
        const minimalItem = { documentId: { S: 'doc-min' } };
        const dynamoSend = jest.fn().mockResolvedValue({ Items: [minimalItem] });

        const { svc } = makeService({
            dynamoSend,
            redisOverrides: {
                zRange: jest.fn().mockResolvedValue([]), // empty → hydrate from DDB
            },
        });

        const result = await svc.handleListDocuments();
        expect(result).toHaveLength(1);
        const doc = result[0];
        expect(doc.id).toBe('doc-min');
        expect(doc.title).toBe('Untitled');
        expect(doc.type).toBe('custom');
        expect(doc.status).toBe('draft');
        expect(doc.createdBy).toBe('unknown');
        expect(doc.icon).toBe('');
        expect(doc.description).toBe('');
        // createdAt/updatedAt default to ISO string from new Date().
        expect(typeof doc.createdAt).toBe('string');
        expect(typeof doc.updatedAt).toBe('string');
    });

    test('handleListDocuments — DDB scan returns empty Items array → result is [] (covers L350 empty-Items branch)', async () => {
        const dynamoSend = jest.fn().mockResolvedValue({ Items: [] });
        const { svc } = makeService({
            dynamoSend,
            redisOverrides: {
                zRange: jest.fn().mockResolvedValue([]),
            },
        });
        const result = await svc.handleListDocuments();
        expect(result).toEqual([]);
    });

    test('handleListDocuments — DDB scan throws → returns [] (covers _loadAllDocumentsFromDynamo catch L353-354)', async () => {
        const dynamoSend = jest.fn().mockRejectedValue(new Error('scan-failed'));
        const { svc, logger } = makeService({
            dynamoSend,
            redisOverrides: {
                zRange: jest.fn().mockResolvedValue([]),
            },
        });
        const result = await svc.handleListDocuments();
        expect(result).toEqual([]);
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to scan documents from DynamoDB'),
            'scan-failed',
        );
    });

    test('handleDeleteDocument — DynamoDB delete throw is caught and logged (L386)', async () => {
        // We want DeleteItemCommand to throw but other commands (zRem etc.)
        // to succeed. The implementation calls Redis del/zRem first, then
        // DynamoDB delete, then a Redis snapshot del. Sequence the dynamo
        // mock to reject only on DeleteItemCommand.
        const dynamoSend = jest.fn().mockImplementation((cmd) => {
            if (cmd.constructor.name === 'DeleteItemCommand') {
                return Promise.reject(new Error('ddb-delete-failed'));
            }
            return Promise.resolve({});
        });

        const { svc, logger } = makeService({ dynamoSend });

        // Should NOT throw — the catch in _deleteDocumentMetaFromDynamo
        // swallows the error.
        await expect(svc.handleDeleteDocument('doc-x')).resolves.toBeUndefined();

        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to delete document metadata from DynamoDB for doc-x'),
            'ddb-delete-failed',
        );
    });
});
