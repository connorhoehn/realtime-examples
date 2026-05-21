// test/integration/ddb-metadata-store.localstack.test.ts
//
// Real DynamoDB integration tests for DdbMetadataStore.
//
// Requires a live DynamoDB endpoint. Set LOCALSTACK_ENDPOINT (or the
// legacy DDB_ENDPOINT alias used by the dev scripts) to target LocalStack:
//
//   LOCALSTACK_ENDPOINT=http://localhost:4566 npm run test:integration
//
// When neither env var is set the describe block is skipped (not failed).
//
// Table schema:
//   PK: documentId (S) — single-column key (no sort key)
//   Additional attrs: title (S), type (S), status (S), createdBy (S),
//                     createdAt (S, ISO-8601), updatedAt (S, ISO-8601),
//                     description (S, optional)

import {
  DynamoDBClient,
  CreateTableCommand,
  DeleteTableCommand,
  waitUntilTableExists,
} from '@aws-sdk/client-dynamodb';
import { DdbMetadataStore } from '../../src/realtime-fanout/crdt/adapters/DdbMetadataStore';

// ---------------------------------------------------------------------------
// Skip guard
// ---------------------------------------------------------------------------

const LOCALSTACK_ENDPOINT =
  process.env.LOCALSTACK_ENDPOINT ?? process.env.DDB_ENDPOINT;
const skip = !LOCALSTACK_ENDPOINT;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeClient(endpoint: string): DynamoDBClient {
  return new DynamoDBClient({
    endpoint,
    region: 'us-east-1',
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
  });
}

async function createMetadataTable(
  client: DynamoDBClient,
  tableName: string,
): Promise<void> {
  await client.send(
    new CreateTableCommand({
      TableName: tableName,
      // Single-attribute primary key — no sort key (matches gateway-origin schema)
      KeySchema: [
        { AttributeName: 'documentId', KeyType: 'HASH' },
      ],
      AttributeDefinitions: [
        { AttributeName: 'documentId', AttributeType: 'S' },
      ],
      BillingMode: 'PAY_PER_REQUEST',
    }),
  );
  await waitUntilTableExists(
    { client, maxWaitTime: 20, minDelay: 1, maxDelay: 2 },
    { TableName: tableName },
  );
}

function makeDocMeta(overrides: Partial<{
  documentId: string;
  title: string;
  docType: string;
  status: 'draft' | 'published';
  ownerId: string;
  description: string;
  createdAt: number;
  updatedAt: number;
}> = {}) {
  const now = Date.now();
  return {
    documentId: overrides.documentId ?? `doc-${now}`,
    title: overrides.title ?? 'Test Document',
    docType: overrides.docType ?? 'custom',
    status: (overrides.status ?? 'draft') as 'draft' | 'published',
    ownerId: overrides.ownerId ?? 'user-1',
    description: overrides.description,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  };
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

(skip ? describe.skip : describe)(
  'DdbMetadataStore — real LocalStack integration',
  () => {
    let client: DynamoDBClient;
    let store: DdbMetadataStore;
    const tableName = `test-documents-${Date.now()}`;

    beforeAll(async () => {
      client = makeClient(LOCALSTACK_ENDPOINT!);
      await createMetadataTable(client, tableName);
      store = new DdbMetadataStore({ ddbClient: client, tableName });
    });

    afterAll(async () => {
      await client.send(new DeleteTableCommand({ TableName: tableName }));
      client.destroy();
    });

    // -----------------------------------------------------------------------
    // 1. Round-trip: putDocument → getDocument returns the stored meta
    // -----------------------------------------------------------------------

    it('round-trips a document (putDocument → getDocument)', async () => {
      const meta = makeDocMeta({ title: 'My Roadmap', docType: 'planning', ownerId: 'alice' });

      await store.putDocument(meta);
      const result = await store.getDocument(meta.documentId);

      expect(result).not.toBeNull();
      expect(result!.documentId).toBe(meta.documentId);
      expect(result!.title).toBe('My Roadmap');
      expect(result!.docType).toBe('planning');
      expect(result!.status).toBe('draft');
      expect(result!.ownerId).toBe('alice');
    });

    // -----------------------------------------------------------------------
    // 2. ISO ↔ ms-epoch boundary: timestamps stored as ISO, read as ms-epoch
    // -----------------------------------------------------------------------

    it('stores timestamps as ISO-8601 and returns them as ms-epoch numbers', async () => {
      const { GetItemCommand } = await import('@aws-sdk/client-dynamodb');
      const now = Date.now();
      const meta = makeDocMeta({ createdAt: now, updatedAt: now + 1000 });

      await store.putDocument(meta);

      // Verify raw DDB value is ISO-8601
      const raw = await client.send(
        new GetItemCommand({
          TableName: tableName,
          Key: { documentId: { S: meta.documentId } },
        }),
      );
      const rawItem = raw.Item as any;
      expect(rawItem.createdAt.S).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(rawItem.updatedAt.S).toMatch(/^\d{4}-\d{2}-\d{2}T/);

      // Verify adapter converts back to ms-epoch for the contract
      const result = await store.getDocument(meta.documentId);
      expect(result!.createdAt).toBe(new Date(rawItem.createdAt.S).getTime());
      expect(result!.updatedAt).toBe(new Date(rawItem.updatedAt.S).getTime());
    });

    // -----------------------------------------------------------------------
    // 3. getDocument returns null for an unknown documentId
    // -----------------------------------------------------------------------

    it('returns null for a documentId that does not exist', async () => {
      const result = await store.getDocument('doc-does-not-exist');
      expect(result).toBeNull();
    });

    // -----------------------------------------------------------------------
    // 4. Overwrite semantics: second putDocument replaces the first
    // -----------------------------------------------------------------------

    it('second putDocument overwrites the first (last-write-wins, no ConditionExpression)', async () => {
      const meta = makeDocMeta({ title: 'Original', status: 'draft' });

      await store.putDocument(meta);
      await store.putDocument({ ...meta, title: 'Overwritten', status: 'published', updatedAt: meta.updatedAt + 1000 });

      const result = await store.getDocument(meta.documentId);
      expect(result!.title).toBe('Overwritten');
      expect(result!.status).toBe('published');
    });

    // -----------------------------------------------------------------------
    // 5. Description is optional: stored when present, absent when empty
    // -----------------------------------------------------------------------

    it('stores description when non-empty and omits it when falsy', async () => {
      const { GetItemCommand } = await import('@aws-sdk/client-dynamodb');

      const withDesc = makeDocMeta({ description: 'some notes' });
      const withoutDesc = makeDocMeta({ description: undefined });

      await store.putDocument(withDesc);
      await store.putDocument(withoutDesc);

      const rawWith = await client.send(
        new GetItemCommand({ TableName: tableName, Key: { documentId: { S: withDesc.documentId } } }),
      );
      const rawWithout = await client.send(
        new GetItemCommand({ TableName: tableName, Key: { documentId: { S: withoutDesc.documentId } } }),
      );

      expect((rawWith.Item as any).description?.S).toBe('some notes');
      // Adapter skips writing the attribute when description is falsy
      expect((rawWithout.Item as any).description).toBeUndefined();

      // Contract surface: description comes back on getDocument
      const resultWith = await store.getDocument(withDesc.documentId);
      expect(resultWith!.description).toBe('some notes');
    });

    // -----------------------------------------------------------------------
    // 6. listDocuments: returns all stored documents, filtered by ownerId
    // -----------------------------------------------------------------------

    it('listDocuments returns stored documents, filters by ownerId', async () => {
      // Use a unique ownerId to avoid cross-test interference from the
      // Scan-based listDocuments implementation.
      const owner = `owner-${Date.now()}`;

      const d1 = makeDocMeta({ ownerId: owner, title: 'Doc 1' });
      const d2 = makeDocMeta({ ownerId: owner, title: 'Doc 2' });
      const d3 = makeDocMeta({ ownerId: 'someone-else', title: 'Other' });

      await store.putDocument(d1);
      await store.putDocument(d2);
      await store.putDocument(d3);

      const all = await store.listDocuments({ ownerId: owner });
      const titles = all.map((d) => d.title).sort();
      expect(titles).toContain('Doc 1');
      expect(titles).toContain('Doc 2');
      // Other owner must not appear
      expect(titles).not.toContain('Other');
    });

    // -----------------------------------------------------------------------
    // 7. deleteDocument: getDocument returns null after deletion
    // -----------------------------------------------------------------------

    it('deleteDocument removes the document so getDocument returns null', async () => {
      const meta = makeDocMeta({ title: 'To Delete' });

      await store.putDocument(meta);
      expect(await store.getDocument(meta.documentId)).not.toBeNull();

      await store.deleteDocument(meta.documentId);
      expect(await store.getDocument(meta.documentId)).toBeNull();
    });
  },
);
