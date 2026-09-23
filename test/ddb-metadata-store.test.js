// test/ddb-metadata-store.test.js
//
// Unit tests for DdbMetadataStore — the DDB adapter for CRDT document metadata.
//
// Uses a mock ddbClient.send() so no real AWS credentials are needed.
// Covers:
//   - putDocument: builds correct DDB item (ISO-8601 conversion, defaults,
//     optional description)
//   - getDocument: returns null when Item is missing; parses DocumentMeta
//     correctly (ISO → ms-epoch conversion, optional fields)
//   - listDocuments: no filter, filter by ownerId, filter by docType,
//     limit, sort by updatedAt desc
//   - deleteDocument: sends DeleteItemCommand with correct key

'use strict';

const { DdbMetadataStore } = require('../src/realtime-fanout/crdt/adapters/DdbMetadataStore');

// ---------------------------------------------------------------------------
// Mock DDB client
// ---------------------------------------------------------------------------

function makeDdb(responses = {}) {
    const calls = [];
    return {
        _calls: calls,
        send: jest.fn(async (command) => {
            calls.push(command);
            const name = command.constructor.name;
            if (name in responses) {
                const r = responses[name];
                return typeof r === 'function' ? r(command) : r;
            }
            return {};
        }),
    };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeMeta(overrides = {}) {
    return {
        documentId: 'doc-1',
        title: 'My Doc',
        docType: 'note',
        status: 'draft',
        ownerId: 'user-1',
        createdAt: new Date('2026-01-01T00:00:00Z').getTime(),
        updatedAt: new Date('2026-05-01T00:00:00Z').getTime(),
        description: 'Test document',
        ...overrides,
    };
}

// Build a fake DDB item matching the wire format written by putDocument.
function makeDdbItem(meta) {
    const item = {
        documentId: { S: meta.documentId },
        title: { S: meta.title || 'Untitled' },
        type: { S: meta.docType || 'custom' },
        status: { S: meta.status || 'draft' },
        createdBy: { S: meta.ownerId || 'unknown' },
        createdAt: { S: new Date(meta.createdAt).toISOString() },
        updatedAt: { S: new Date(meta.updatedAt).toISOString() },
    };
    if (meta.description) item.description = { S: meta.description };
    return item;
}

// ---------------------------------------------------------------------------
// putDocument
// ---------------------------------------------------------------------------

describe('DdbMetadataStore.putDocument', () => {
    test('sends PutItemCommand with correct documentId, title, type, status', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        const meta = makeMeta();
        await store.putDocument(meta);
        const item = ddb._calls[0].input.Item;
        expect(item.documentId.S).toBe('doc-1');
        expect(item.title.S).toBe('My Doc');
        expect(item.type.S).toBe('note');
        expect(item.status.S).toBe('draft');
        expect(item.createdBy.S).toBe('user-1');
    });

    test('stores createdAt and updatedAt as ISO-8601 strings', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        const ts = new Date('2026-01-15T12:00:00Z').getTime();
        await store.putDocument(makeMeta({ createdAt: ts, updatedAt: ts }));
        const item = ddb._calls[0].input.Item;
        expect(item.createdAt.S).toBe('2026-01-15T12:00:00.000Z');
        expect(item.updatedAt.S).toBe('2026-01-15T12:00:00.000Z');
    });

    test('includes description when provided', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        await store.putDocument(makeMeta({ description: 'Hello!' }));
        const item = ddb._calls[0].input.Item;
        expect(item.description.S).toBe('Hello!');
    });

    test('omits description when not provided', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        await store.putDocument(makeMeta({ description: undefined }));
        const item = ddb._calls[0].input.Item;
        expect(item.description).toBeUndefined();
    });

    test('defaults title to Untitled when not provided', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        await store.putDocument(makeMeta({ title: undefined }));
        expect(ddb._calls[0].input.Item.title.S).toBe('Untitled');
    });

    test('defaults docType to custom and status to draft', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        await store.putDocument(makeMeta({ docType: undefined, status: undefined }));
        const item = ddb._calls[0].input.Item;
        expect(item.type.S).toBe('custom');
        expect(item.status.S).toBe('draft');
    });
});

// ---------------------------------------------------------------------------
// getDocument
// ---------------------------------------------------------------------------

describe('DdbMetadataStore.getDocument', () => {
    test('returns null when Item is not present', async () => {
        const ddb = makeDdb({ GetItemCommand: {} });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        expect(await store.getDocument('doc-missing')).toBeNull();
    });

    test('returns DocumentMeta with ms-epoch timestamps', async () => {
        const createdIso = '2026-01-01T00:00:00.000Z';
        const updatedIso = '2026-05-01T00:00:00.000Z';
        const ddb = makeDdb({
            GetItemCommand: {
                Item: makeDdbItem(makeMeta({
                    createdAt: new Date(createdIso).getTime(),
                    updatedAt: new Date(updatedIso).getTime(),
                })),
            },
        });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        const result = await store.getDocument('doc-1');
        expect(result).not.toBeNull();
        expect(result.documentId).toBe('doc-1');
        expect(result.title).toBe('My Doc');
        expect(result.docType).toBe('note');
        expect(result.ownerId).toBe('user-1');
        expect(result.createdAt).toBe(new Date(createdIso).getTime());
        expect(result.updatedAt).toBe(new Date(updatedIso).getTime());
    });

    test('returns undefined description when not present in DDB row', async () => {
        const ddb = makeDdb({
            GetItemCommand: {
                Item: makeDdbItem(makeMeta({ description: undefined })),
            },
        });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        const result = await store.getDocument('doc-1');
        expect(result.description).toBeUndefined();
    });

    test('queries with the correct documentId key', async () => {
        const ddb = makeDdb({ GetItemCommand: {} });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        await store.getDocument('target-doc');
        expect(ddb._calls[0].input.Key.documentId.S).toBe('target-doc');
    });
});

// ---------------------------------------------------------------------------
// listDocuments
// ---------------------------------------------------------------------------

describe('DdbMetadataStore.listDocuments', () => {
    function makeItems(metas) {
        return { Items: metas.map(makeDdbItem) };
    }

    test('returns all items when no filter is provided', async () => {
        const items = [
            makeMeta({ documentId: 'd1', updatedAt: 1000 }),
            makeMeta({ documentId: 'd2', updatedAt: 2000 }),
        ];
        const ddb = makeDdb({ ScanCommand: makeItems(items) });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        const result = await store.listDocuments();
        expect(result).toHaveLength(2);
    });

    test('sorts by updatedAt descending', async () => {
        const items = [
            makeMeta({ documentId: 'd1', updatedAt: 1000 }),
            makeMeta({ documentId: 'd2', updatedAt: 3000 }),
            makeMeta({ documentId: 'd3', updatedAt: 2000 }),
        ];
        const ddb = makeDdb({ ScanCommand: makeItems(items) });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        const result = await store.listDocuments();
        expect(result[0].documentId).toBe('d2');
        expect(result[1].documentId).toBe('d3');
        expect(result[2].documentId).toBe('d1');
    });

    test('filters by ownerId', async () => {
        const items = [
            makeMeta({ documentId: 'd1', ownerId: 'user-A', updatedAt: 1000 }),
            makeMeta({ documentId: 'd2', ownerId: 'user-B', updatedAt: 2000 }),
        ];
        const ddb = makeDdb({ ScanCommand: makeItems(items) });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        const result = await store.listDocuments({ ownerId: 'user-A' });
        expect(result).toHaveLength(1);
        expect(result[0].documentId).toBe('d1');
    });

    test('filters by docType', async () => {
        const items = [
            makeMeta({ documentId: 'd1', docType: 'note', updatedAt: 1000 }),
            makeMeta({ documentId: 'd2', docType: 'board', updatedAt: 2000 }),
            makeMeta({ documentId: 'd3', docType: 'note', updatedAt: 3000 }),
        ];
        const ddb = makeDdb({ ScanCommand: makeItems(items) });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        const result = await store.listDocuments({ docType: 'note' });
        expect(result).toHaveLength(2);
        expect(result.every(d => d.docType === 'note')).toBe(true);
    });

    test('applies limit after filtering and sorting', async () => {
        const items = [
            makeMeta({ documentId: 'd1', updatedAt: 1000 }),
            makeMeta({ documentId: 'd2', updatedAt: 2000 }),
            makeMeta({ documentId: 'd3', updatedAt: 3000 }),
        ];
        const ddb = makeDdb({ ScanCommand: makeItems(items) });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        const result = await store.listDocuments({ limit: 2 });
        expect(result).toHaveLength(2);
        expect(result[0].documentId).toBe('d3'); // newest first
    });

    test('returns empty array when Items is undefined', async () => {
        const ddb = makeDdb({ ScanCommand: {} });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        expect(await store.listDocuments()).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// deleteDocument
// ---------------------------------------------------------------------------

describe('DdbMetadataStore.deleteDocument', () => {
    test('sends DeleteItemCommand with the correct documentId key', async () => {
        const ddb = makeDdb({ DeleteItemCommand: {} });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'meta' });
        await store.deleteDocument('doc-to-delete');
        expect(ddb.send).toHaveBeenCalledTimes(1);
        const cmd = ddb._calls[0];
        expect(cmd.input.Key.documentId.S).toBe('doc-to-delete');
        expect(cmd.input.TableName).toBe('meta');
    });
});

// ---------------------------------------------------------------------------
// The conversation a document belongs to (channel binding)
//
// The binding is only useful if it survives the round trip through DynamoDB.
// These pin the boundary: written when present, ABSENT rather than empty when
// not, read back, and filterable.
// ---------------------------------------------------------------------------

describe('DdbMetadataStore channel binding', () => {
    const CHANNEL = 'chat:dm:dev-bob:dev-hank';

    const base = (over = {}) => ({
        documentId: 'doc-1',
        title: 'RFC',
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        ...over,
    });

    it('writes the channel when the document has one', async () => {
        const ddb = makeDdb();
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'crdt-documents' });
        await store.putDocument(base({ channel: CHANNEL }));
        expect(ddb._calls[0].input.Item.channel).toEqual({ S: CHANNEL });
    });

    // An empty-string attribute reads back as "bound to a channel named ''".
    it('omits the attribute entirely for an unbound document', async () => {
        const ddb = makeDdb();
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'crdt-documents' });
        await store.putDocument(base());
        expect(ddb._calls[0].input.Item.channel).toBeUndefined();
    });

    it('reads the binding back off the row', async () => {
        const ddb = makeDdb({
            GetItemCommand: {
                Item: {
                    documentId: { S: 'doc-1' },
                    title: { S: 'RFC' },
                    channel: { S: CHANNEL },
                    createdAt: { S: '2026-09-05T08:00:00.000Z' },
                    updatedAt: { S: '2026-09-05T08:00:00.000Z' },
                },
            },
        });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'crdt-documents' });
        expect((await store.getDocument('doc-1')).channel).toBe(CHANNEL);
    });

    it('leaves channel undefined for rows written before the binding existed', async () => {
        const ddb = makeDdb({
            GetItemCommand: {
                Item: {
                    documentId: { S: 'doc-1' },
                    title: { S: 'RFC' },
                    createdAt: { S: '2026-09-05T08:00:00.000Z' },
                    updatedAt: { S: '2026-09-05T08:00:00.000Z' },
                },
            },
        });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'crdt-documents' });
        expect((await store.getDocument('doc-1')).channel).toBeUndefined();
    });

    it('lists only the documents bound to the asked-for conversation', async () => {
        const row = (id, channel) => ({
            documentId: { S: id },
            title: { S: id },
            ...(channel ? { channel: { S: channel } } : {}),
            createdAt: { S: '2026-09-05T08:00:00.000Z' },
            updatedAt: { S: '2026-09-05T08:00:00.000Z' },
        });
        const ddb = makeDdb({
            ScanCommand: { Items: [row('a', CHANNEL), row('b', 'chat:dm:other'), row('c', null)] },
        });
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 'crdt-documents' });
        const docs = await store.listDocuments({ channel: CHANNEL });
        expect(docs.map((d) => d.documentId)).toEqual(['a']);
    });
});

describe('owner display name (NFR #80)', () => {
    test('putDocument writes createdByName and reads it back as ownerName', async () => {
        const ddb = makeDdb();
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 't' });
        await store.putDocument({ documentId: 'd1', title: 'x', ownerId: 'dev-bob', ownerName: 'Bob', createdAt: 1, updatedAt: 1 });
        expect(ddb._calls[0].input.Item.createdByName).toEqual({ S: 'Bob' });

        const ddb2 = makeDdb({ GetItemCommand: { Item: { ...ddb._calls[0].input.Item } } });
        const meta = await new DdbMetadataStore({ ddbClient: ddb2, tableName: 't' }).getDocument('d1');
        expect(meta).toMatchObject({ ownerId: 'dev-bob', ownerName: 'Bob' });
    });

    test('a row without a name reads without one', async () => {
        const ddb = makeDdb({ GetItemCommand: { Item: { documentId: { S: 'd1' }, createdBy: { S: 'dev-bob' } } } });
        const meta = await new DdbMetadataStore({ ddbClient: ddb, tableName: 't' }).getDocument('d1');
        expect(meta.ownerName).toBeUndefined();
    });

    test('setOwnerNameIfAbsent is one conditional attribute update', async () => {
        const ddb = makeDdb();
        const store = new DdbMetadataStore({ ddbClient: ddb, tableName: 't' });
        await expect(store.setOwnerNameIfAbsent('d1', 'dev-bob', 'Bob')).resolves.toBe(true);
        const input = ddb._calls[0].input;
        expect(ddb._calls[0].constructor.name).toBe('UpdateItemCommand');
        expect(input.UpdateExpression).toBe('SET #n = :n');
        expect(input.ConditionExpression).toContain('attribute_not_exists(#n)');
        expect(input.ExpressionAttributeValues[':o']).toEqual({ S: 'dev-bob' });
    });

    test('setOwnerNameIfAbsent resolves false when the row already has one', async () => {
        const ddb = makeDdb({ UpdateItemCommand: () => { throw Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException' }); } });
        await expect(new DdbMetadataStore({ ddbClient: ddb, tableName: 't' }).setOwnerNameIfAbsent('d1', 'dev-bob', 'Bob')).resolves.toBe(false);
    });
});
