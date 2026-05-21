// test/integration/ddb-snapshot-store.localstack.test.ts
//
// Real DynamoDB integration tests for DdbSnapshotStore.
//
// Requires a live DynamoDB endpoint. Set LOCALSTACK_ENDPOINT (or the
// legacy DDB_ENDPOINT alias used by the dev scripts) to target LocalStack:
//
//   LOCALSTACK_ENDPOINT=http://localhost:4566 npm run test:integration
//
// When neither env var is set the describe block is skipped (not failed).
//
// Table schema:
//   PK: documentId (S) / SK: timestamp (N, ms-epoch)
//   Additional attrs: snapshot (B, gzipped), versionType (S), author (S),
//                     sizeBytes (N), ttl (N, epoch-sec), versionName (S, opt)

import zlib from 'zlib';
import { promisify } from 'util';
import {
  DynamoDBClient,
  CreateTableCommand,
  DeleteTableCommand,
  waitUntilTableExists,
} from '@aws-sdk/client-dynamodb';
import { DdbSnapshotStore } from '../../src/realtime-fanout/crdt/adapters/DdbSnapshotStore';

const gzip = promisify(zlib.gzip);
// gunzip kept for potential future tests that decompress the stored bytes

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

async function createSnapshotTable(
  client: DynamoDBClient,
  tableName: string,
): Promise<void> {
  await client.send(
    new CreateTableCommand({
      TableName: tableName,
      KeySchema: [
        { AttributeName: 'documentId', KeyType: 'HASH' },
        { AttributeName: 'timestamp', KeyType: 'RANGE' },
      ],
      AttributeDefinitions: [
        { AttributeName: 'documentId', AttributeType: 'S' },
        { AttributeName: 'timestamp', AttributeType: 'N' },
      ],
      BillingMode: 'PAY_PER_REQUEST',
    }),
  );
  await waitUntilTableExists(
    { client, maxWaitTime: 20, minDelay: 1, maxDelay: 2 },
    { TableName: tableName },
  );
}

function makePayload(text: string): Buffer {
  // Simulate gzipped Y.js update bytes — just gzip some bytes for
  // the round-trip; the adapter treats them as an opaque blob.
  return Buffer.from(`yjsupdate:${text}`, 'utf8');
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

(skip ? describe.skip : describe)(
  'DdbSnapshotStore — real LocalStack integration',
  () => {
    let client: DynamoDBClient;
    let store: DdbSnapshotStore;
    const tableName = `test-snapshots-${Date.now()}`;

    beforeAll(async () => {
      client = makeClient(LOCALSTACK_ENDPOINT!);
      await createSnapshotTable(client, tableName);
      store = new DdbSnapshotStore({ ddbClient: client, tableName });
    });

    afterAll(async () => {
      await client.send(new DeleteTableCommand({ TableName: tableName }));
      client.destroy();
    });

    // -----------------------------------------------------------------------
    // 1. Round-trip: putSnapshot → getLatestSnapshot returns the bytes
    // -----------------------------------------------------------------------

    it('round-trips a snapshot (putSnapshot → getLatestSnapshot)', async () => {
      const channelId = `chan-snap-${Date.now()}`;
      const rawBytes = makePayload('hello-snap');
      const gzipped = await gzip(rawBytes);
      const ts = Date.now();

      await store.putSnapshot(channelId, gzipped, { timestamp: ts });

      const result = await store.getLatestSnapshot(channelId);
      expect(result).not.toBeNull();
      expect(result!.timestamp).toBe(ts);
      // Bytes come back as stored — adapter does NOT decompress
      expect(Buffer.from(result!.bytes).equals(gzipped)).toBe(true);
    });

    // -----------------------------------------------------------------------
    // 2. versionName passthrough
    // -----------------------------------------------------------------------

    it('persists and retrieves versionName when provided', async () => {
      const channelId = `chan-ver-${Date.now()}`;
      const gzipped = await gzip(makePayload('named-version'));
      const ts = Date.now();

      await store.putSnapshot(channelId, gzipped, {
        timestamp: ts,
        versionName: 'milestone-1',
      });

      const result = await store.getLatestSnapshot(channelId);
      expect(result).not.toBeNull();
      expect(result!.versionName).toBe('milestone-1');
    });

    // -----------------------------------------------------------------------
    // 3. getLatestSnapshot returns the newest when multiple snapshots exist
    // -----------------------------------------------------------------------

    it('getLatestSnapshot returns the most recent snapshot (by timestamp)', async () => {
      const channelId = `chan-latest-${Date.now()}`;
      const base = Date.now();

      for (let i = 1; i <= 3; i++) {
        const gzipped = await gzip(makePayload(`version-${i}`));
        await store.putSnapshot(channelId, gzipped, {
          timestamp: base + i * 1000,
          versionName: `v${i}`,
        });
      }

      const result = await store.getLatestSnapshot(channelId);
      expect(result).not.toBeNull();
      expect(result!.timestamp).toBe(base + 3 * 1000);
      expect(result!.versionName).toBe('v3');
    });

    // -----------------------------------------------------------------------
    // 4. getLatestSnapshot returns null for unknown channel
    // -----------------------------------------------------------------------

    it('getLatestSnapshot returns null for a channel with no snapshots', async () => {
      const result = await store.getLatestSnapshot('channel-never-written');
      expect(result).toBeNull();
    });

    // -----------------------------------------------------------------------
    // 5. listVersions returns correct version metadata
    // -----------------------------------------------------------------------

    it('listVersions returns version metadata newest-first, capped by limit', async () => {
      const channelId = `chan-list-${Date.now()}`;
      const base = Date.now();

      for (let i = 1; i <= 4; i++) {
        const gzipped = await gzip(makePayload(`lv-${i}`));
        await store.putSnapshot(channelId, gzipped, {
          timestamp: base + i * 1000,
          versionName: `lv${i}`,
        });
      }

      const versions = await store.listVersions(channelId, 3);
      expect(versions).toHaveLength(3);
      // Adapter queries ScanIndexForward:false → newest first
      expect(versions[0].timestamp).toBe(base + 4 * 1000);
      expect(versions[0].versionName).toBe('lv4');
      expect(versions[1].timestamp).toBe(base + 3 * 1000);
      expect(versions[2].timestamp).toBe(base + 2 * 1000);
      // channelId is stitched back by the adapter from the query arg
      expect(versions[0].channelId).toBe(channelId);
      // sizeBytes is a positive number (gzipped bytes)
      expect(versions[0].size).toBeGreaterThan(0);
    });

    // -----------------------------------------------------------------------
    // 6. getVersion returns bytes for a specific timestamp
    // -----------------------------------------------------------------------

    it('getVersion returns the correct snapshot bytes for a given timestamp', async () => {
      const channelId = `chan-getver-${Date.now()}`;
      const ts1 = Date.now();
      const ts2 = ts1 + 5000;

      const gz1 = await gzip(makePayload('snapshot-one'));
      const gz2 = await gzip(makePayload('snapshot-two'));

      await store.putSnapshot(channelId, gz1, { timestamp: ts1 });
      await store.putSnapshot(channelId, gz2, { timestamp: ts2 });

      const retrieved1 = await store.getVersion(channelId, ts1);
      const retrieved2 = await store.getVersion(channelId, ts2);

      expect(retrieved1).not.toBeNull();
      expect(retrieved2).not.toBeNull();
      expect(Buffer.from(retrieved1!).equals(gz1)).toBe(true);
      expect(Buffer.from(retrieved2!).equals(gz2)).toBe(true);
    });

    // -----------------------------------------------------------------------
    // 7. TTL attribute: every putSnapshot writes a numeric epoch-second ttl
    //    ~30 days from now (the default in DdbSnapshotStore)
    // -----------------------------------------------------------------------

    it('writes a numeric ttl ~30 days from now', async () => {
      const { QueryCommand } = await import('@aws-sdk/client-dynamodb');
      const channelId = `chan-ttl-${Date.now()}`;
      const ts = Date.now();
      const nowSec = Math.floor(Date.now() / 1000);
      const gz = await gzip(makePayload('ttl-check'));

      await store.putSnapshot(channelId, gz, { timestamp: ts });

      const result = await client.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: 'documentId = :d',
          ExpressionAttributeValues: { ':d': { S: channelId } },
          Limit: 1,
        }),
      );

      expect(result.Items).toHaveLength(1);
      const item0 = result.Items![0] as any;
      const ttl = parseInt(item0.ttl.N, 10);
      // 30 days ± 60 seconds tolerance
      expect(ttl).toBeGreaterThan(nowSec + 30 * 86400 - 60);
      expect(ttl).toBeLessThan(nowSec + 30 * 86400 + 60);
    });
  },
);
