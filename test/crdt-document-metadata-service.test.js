// test/crdt-document-metadata-service.test.js
//
// Tests for DocumentMetadataService via the in-memory fallback path
// (isRedisAvailable = () => false) with a mocked DynamoDB client.
// Covers: create (field defaults, title trim, DDB persistence),
// list (empty + populated, sorted newest-first), delete (fallback + DDB),
// and update (allowed-field merge, updatedAt bump, unknown-doc null).

const DocumentMetadataService = require('../src/realtime-fanout/crdt/DocumentMetadataService');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeService() {
    const dynamoSend = jest.fn().mockResolvedValue({});
    const dynamoClient = { send: dynamoSend };
    const svc = new DocumentMetadataService({
        dynamoClient,
        redisClient: null,
        logger: new NoopLogger(),
        isRedisAvailable: () => false,
    });
    return { svc, dynamoSend };
}

// ─── handleCreateDocument ─────────────────────────────────────────────────────

describe('DocumentMetadataService — handleCreateDocument', () => {
    test('returns a document with required fields populated', async () => {
        const { svc } = makeService();
        const doc = await svc.handleCreateDocument({
            meta: { title: 'My Doc' },
            createdBy: 'u-1',
            createdByName: 'Alice',
        });
        expect(doc.id).toBeDefined();
        expect(doc.title).toBe('My Doc');
        expect(doc.createdBy).toBe('u-1');
        expect(doc.createdByName).toBe('Alice');
        expect(doc.status).toBe('draft');
        expect(doc.type).toBe('custom');
        expect(typeof doc.createdAt).toBe('string');
        expect(typeof doc.updatedAt).toBe('string');
    });

    test('trims whitespace from title', async () => {
        const { svc } = makeService();
        const doc = await svc.handleCreateDocument({
            meta: { title: '  Padded  ' },
            createdBy: 'u-1',
        });
        expect(doc.title).toBe('Padded');
    });

    test('stores document in in-memory fallback', async () => {
        const { svc } = makeService();
        const doc = await svc.handleCreateDocument({ meta: { title: 'T1' }, createdBy: 'u1' });
        expect(svc.docMetaFallback.get(doc.id)).toBeDefined();
        expect(svc.docListFallback.some((e) => e.id === doc.id)).toBe(true);
    });

    test('calls DynamoDB PutItemCommand to persist metadata', async () => {
        const { svc, dynamoSend } = makeService();
        await svc.handleCreateDocument({ meta: { title: 'T1' }, createdBy: 'u1' });
        expect(dynamoSend).toHaveBeenCalled();
        const cmd = dynamoSend.mock.calls[0][0];
        expect(cmd.constructor.name).toBe('PutItemCommand');
    });

    test('uses provided type and icon from meta', async () => {
        const { svc } = makeService();
        const doc = await svc.handleCreateDocument({
            meta: { title: 'Spec', type: 'spec', icon: '📋' },
            createdBy: 'u1',
        });
        expect(doc.type).toBe('spec');
        expect(doc.icon).toBe('📋');
    });

    test('falls back to "unknown" createdBy when not provided', async () => {
        const { svc } = makeService();
        const doc = await svc.handleCreateDocument({ meta: { title: 'T' } });
        expect(doc.createdBy).toBe('unknown');
    });
});

// ─── handleListDocuments ──────────────────────────────────────────────────────

describe('DocumentMetadataService — handleListDocuments', () => {
    test('returns empty array when no documents exist', async () => {
        const { svc } = makeService();
        const docs = await svc.handleListDocuments();
        expect(docs).toEqual([]);
    });

    test('returns all created documents sorted newest-first', async () => {
        const { svc } = makeService();
        const d1 = await svc.handleCreateDocument({ meta: { title: 'First' }, createdBy: 'u1' });
        await new Promise((r) => setTimeout(r, 5));
        const d2 = await svc.handleCreateDocument({ meta: { title: 'Second' }, createdBy: 'u1' });
        const docs = await svc.handleListDocuments();
        expect(docs.length).toBe(2);
        expect(docs[0].id).toBe(d2.id);
        expect(docs[1].id).toBe(d1.id);
    });
});

// ─── handleDeleteDocument ─────────────────────────────────────────────────────

describe('DocumentMetadataService — handleDeleteDocument', () => {
    test('removes document from in-memory fallback', async () => {
        const { svc } = makeService();
        const doc = await svc.handleCreateDocument({ meta: { title: 'ToDelete' }, createdBy: 'u1' });
        await svc.handleDeleteDocument(doc.id);
        expect(svc.docMetaFallback.has(doc.id)).toBe(false);
        expect(svc.docListFallback.some((e) => e.id === doc.id)).toBe(false);
    });

    test('calls DynamoDB DeleteItemCommand', async () => {
        const { svc, dynamoSend } = makeService();
        const doc = await svc.handleCreateDocument({ meta: { title: 'T' }, createdBy: 'u1' });
        dynamoSend.mockClear();
        await svc.handleDeleteDocument(doc.id);
        expect(dynamoSend).toHaveBeenCalled();
        const cmd = dynamoSend.mock.calls[0][0];
        expect(cmd.constructor.name).toBe('DeleteItemCommand');
    });
});

// ─── handleUpdateDocumentMeta ─────────────────────────────────────────────────

describe('DocumentMetadataService — handleUpdateDocumentMeta', () => {
    test('merges allowed fields and bumps updatedAt', async () => {
        const { svc } = makeService();
        const doc = await svc.handleCreateDocument({ meta: { title: 'Old Title' }, createdBy: 'u1' });
        const origUpdatedAt = doc.updatedAt;
        await new Promise((r) => setTimeout(r, 5));
        const updated = await svc.handleUpdateDocumentMeta(doc.id, { title: 'New Title', status: 'published' });
        expect(updated.title).toBe('New Title');
        expect(updated.status).toBe('published');
        expect(updated.updatedAt).not.toBe(origUpdatedAt);
    });

    test('ignores non-allowed fields', async () => {
        const { svc } = makeService();
        const doc = await svc.handleCreateDocument({ meta: { title: 'T' }, createdBy: 'u1' });
        const updated = await svc.handleUpdateDocumentMeta(doc.id, { createdBy: 'hacker', title: 'Safe' });
        expect(updated.createdBy).toBe('u1');
        expect(updated.title).toBe('Safe');
    });

    test('returns null for an unknown documentId', async () => {
        const { svc, dynamoSend } = makeService();
        dynamoSend.mockResolvedValueOnce({ Item: null });
        const result = await svc.handleUpdateDocumentMeta('no-such-id', { title: 'X' });
        expect(result).toBeNull();
    });

    test('persists updated metadata to DynamoDB', async () => {
        const { svc, dynamoSend } = makeService();
        const doc = await svc.handleCreateDocument({ meta: { title: 'T' }, createdBy: 'u1' });
        dynamoSend.mockClear();
        await svc.handleUpdateDocumentMeta(doc.id, { title: 'Updated' });
        const cmds = dynamoSend.mock.calls.map((c) => c[0].constructor.name);
        expect(cmds).toContain('PutItemCommand');
    });
});
