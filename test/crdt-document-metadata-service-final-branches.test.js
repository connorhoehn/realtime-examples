// test/crdt-document-metadata-service-final-branches.test.js
//
// Pins the final 5 uncovered branches in
// src/realtime-fanout/crdt/DocumentMetadataService.ts after #491 + #782:
//   - L53  default isRedisAvailable factory (statement + function + binary-expr)
//   - L117 TYPE_ICONS[docType] || TYPE_ICONS.custom fall-through (unknown type)
//   - L282 if (entry) else arm + L283 in-memory sort comparator under update
//   - L306 document.status || 'draft' falsy-status fallback
//   - L313 if (document.description) true arm on persist

const DocumentMetadataService = require('../src/realtime-fanout/crdt/DocumentMetadataService');

function makeLogger() {
    return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

describe('DocumentMetadataService — default isRedisAvailable factory (L53)', () => {
    test('with truthy redisClient and no isRedisAvailable arg, default factory returns true', async () => {
        const redisClient = {
            zRange: jest.fn().mockResolvedValue([]),
            set: jest.fn().mockResolvedValue('OK'),
            zAdd: jest.fn().mockResolvedValue(1),
        };
        const dynamoClient = { send: jest.fn().mockResolvedValue({ Items: [] }) };
        const svc = new DocumentMetadataService({
            dynamoClient,
            redisClient,
            logger: makeLogger(),
            // isRedisAvailable intentionally omitted → default factory created
        });

        expect(svc._isRedisAvailable()).toBe(true);
        // Exercise a path that calls _isRedisAvailable() so the factory
        // function itself is invoked (function coverage).
        await svc.handleListDocuments();
        expect(redisClient.zRange).toHaveBeenCalledTimes(1);
    });

    test('with null redisClient and no isRedisAvailable arg, default factory returns false', async () => {
        const dynamoClient = { send: jest.fn().mockResolvedValue({}) };
        const svc = new DocumentMetadataService({
            dynamoClient,
            redisClient: null,
            logger: makeLogger(),
        });
        expect(svc._isRedisAvailable()).toBe(false);
    });
});

describe('DocumentMetadataService — TYPE_ICONS unknown-type fallback (L117)', () => {
    test('handleCreateDocument with unknown type falls back to custom icon', async () => {
        const dynamoSend = jest.fn().mockResolvedValue({});
        const svc = new DocumentMetadataService({
            dynamoClient: { send: dynamoSend },
            redisClient: null,
            logger: makeLogger(),
            isRedisAvailable: () => false,
        });

        const doc = await svc.handleCreateDocument({
            meta: { title: 'Mystery', type: 'no-such-type-foo' },
            createdBy: 'u-1',
        });

        // TYPE_ICONS['no-such-type-foo'] is undefined → falls through
        // to TYPE_ICONS.custom (the document-icon emoji).
        expect(doc.type).toBe('no-such-type-foo');
        expect(doc.icon).toBe('\u{1F4C4}'); // TYPE_ICONS.custom
    });
});

describe('DocumentMetadataService — update via DDB-loaded existing in fallback path (L282/L283)', () => {
    test('hits else-arm of if(entry) and runs sort comparator when existing comes from DDB', async () => {
        // Setup: isRedisAvailable=false (fallback path everywhere).
        // Populate docListFallback with 2 unrelated docs (so sort comparator
        // is invoked with length >= 2). Then update a *third* docId that
        // exists ONLY in DynamoDB — so existing is loaded via
        // _loadDocumentMetaFromDynamo and the docListFallback.find returns
        // undefined (entry === undefined → if-else arm fires).
        const ddbItemForUpdated = {
            documentId: { S: 'ddb-only-doc' },
            title: { S: 'From DDB' },
            type: { S: 'custom' },
            status: { S: 'draft' },
            createdBy: { S: 'remote-user' },
            createdAt: { S: '2026-01-01T00:00:00Z' },
            updatedAt: { S: '2026-01-02T00:00:00Z' },
            icon: { S: '\u{1F4C4}' },
            description: { S: '' },
        };

        // dynamoSend will be called several times across the test; the
        // important behavior is the GetItemCommand lookup returning our
        // item. Other PutItemCommand calls (persist during create + update)
        // can resolve to {}.
        const dynamoSend = jest.fn().mockImplementation((cmd) => {
            if (cmd.constructor.name === 'GetItemCommand') {
                return Promise.resolve({ Item: ddbItemForUpdated });
            }
            return Promise.resolve({});
        });

        const svc = new DocumentMetadataService({
            dynamoClient: { send: dynamoSend },
            redisClient: null,
            logger: makeLogger(),
            isRedisAvailable: () => false,
        });

        // Two unrelated documents — they go into docListFallback so the
        // sort comparator has work to do when we later update.
        await svc.handleCreateDocument({ meta: { title: 'A' }, createdBy: 'u1' });
        await new Promise((r) => setTimeout(r, 3));
        await svc.handleCreateDocument({ meta: { title: 'B' }, createdBy: 'u1' });
        expect(svc.docListFallback).toHaveLength(2);

        // Update a docId that is NOT in docMetaFallback or docListFallback;
        // existing will be loaded via _loadDocumentMetaFromDynamo.
        const updated = await svc.handleUpdateDocumentMeta('ddb-only-doc', { title: 'Patched' });

        expect(updated).not.toBeNull();
        expect(updated.title).toBe('Patched');
        // The DDB-loaded existing was added to docMetaFallback during the
        // fallback set step but NOT to docListFallback (no add-list call
        // path), so the find() returns undefined → if(entry) false arm fired.
        expect(svc.docMetaFallback.has('ddb-only-doc')).toBe(true);
        expect(svc.docListFallback.some((e) => e.id === 'ddb-only-doc')).toBe(false);
        // docListFallback still has the 2 originals, in a defined order.
        expect(svc.docListFallback).toHaveLength(2);
    });
});

describe('DocumentMetadataService — _persistDocumentMeta default arms (L306, L313)', () => {
    test('falsy status falls back to "draft" and truthy description is serialized to DDB Item', async () => {
        const dynamoSend = jest.fn().mockResolvedValue({});
        const svc = new DocumentMetadataService({
            dynamoClient: { send: dynamoSend },
            redisClient: null,
            logger: makeLogger(),
            isRedisAvailable: () => false,
        });

        // Drive _persistDocumentMeta directly with an empty status and a
        // truthy description. The runtime "private" modifier in TypeScript
        // is type-system only; the method is callable from JS tests.
        await svc._persistDocumentMeta({
            id: 'persist-x',
            title: 'Persist Test',
            type: 'custom',
            status: '',                // falsy → b#27.1 right-arm: 'draft'
            createdBy: 'u1',
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-02T00:00:00Z',
            description: 'has-text',   // truthy → b#30.0 true-arm fires
            // icon intentionally omitted so the description branch is the
            // one being exercised, independent of the icon branch.
        });

        const putCalls = dynamoSend.mock.calls.filter(
            (c) => c[0].constructor.name === 'PutItemCommand',
        );
        expect(putCalls).toHaveLength(1);
        const item = putCalls[0][0].input.Item;

        // Falsy status arm picked the 'draft' fallback.
        expect(item.status).toEqual({ S: 'draft' });
        // Truthy description arm wrote the description to the Item.
        expect(item.description).toEqual({ S: 'has-text' });
        // Sanity: required fields still serialize correctly.
        expect(item.documentId).toEqual({ S: 'persist-x' });
        expect(item.title).toEqual({ S: 'Persist Test' });
    });
});
