// test/integration/ddb-chat-store.localstack.test.ts
//
// Real DynamoDB integration tests for the chat-messages store the gateway
// writes through: realtime-modules' DynamoMessagesTable (this app's
// DdbChatStore until rm 0.99.0).
//
// Requires a live DynamoDB endpoint. Set LOCALSTACK_ENDPOINT (or the
// legacy DDB_ENDPOINT alias used by the dev scripts) to target LocalStack:
//
//   LOCALSTACK_ENDPOINT=http://localhost:4566 npm run test:integration
//
// When neither env var is set the describe block is skipped (not failed)
// so `npm run test:integration` with no LocalStack running exits cleanly.
//
// Table schema:
//   PK: channelId (S) / SK: messageId (S)
//   Additional attrs: clientId (S), message (S), timestamp (S, ISO-8601),
//                     ttl (N, epoch-sec), metadata (S, JSON, optional)

import {
  DynamoDBClient,
  CreateTableCommand,
  DeleteTableCommand,
  waitUntilTableExists,
} from '@aws-sdk/client-dynamodb';
import { DynamoMessagesTable } from '@connorhoehn/realtime-modules/server/stores/dynamo';

// ---------------------------------------------------------------------------
// Skip guard — tests require a real DynamoDB endpoint.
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

async function createChatTable(client: DynamoDBClient, tableName: string): Promise<void> {
  await client.send(
    new CreateTableCommand({
      TableName: tableName,
      KeySchema: [
        { AttributeName: 'channelId', KeyType: 'HASH' },
        { AttributeName: 'messageId', KeyType: 'RANGE' },
      ],
      AttributeDefinitions: [
        { AttributeName: 'channelId', AttributeType: 'S' },
        { AttributeName: 'messageId', AttributeType: 'S' },
      ],
      BillingMode: 'PAY_PER_REQUEST',
    }),
  );
  await waitUntilTableExists(
    { client, maxWaitTime: 20, minDelay: 1, maxDelay: 2 },
    { TableName: tableName },
  );
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

(skip ? describe.skip : describe)(
  'chat-messages store — real LocalStack integration',
  () => {
    let client: DynamoDBClient;
    let store: DynamoMessagesTable;
    const tableName = `test-chat-${Date.now()}`;

    beforeAll(async () => {
      client = makeClient(LOCALSTACK_ENDPOINT!);
      await createChatTable(client, tableName);
      store = new DynamoMessagesTable({ client, tableName });
    });

    afterAll(async () => {
      await client.send(new DeleteTableCommand({ TableName: tableName }));
      client.destroy();
    });

    // -----------------------------------------------------------------------
    // 1. Round-trip: put then list retrieves the message
    // -----------------------------------------------------------------------

    it('round-trips a single message (put → listMessages)', async () => {
      const msg = {
        id: `msg-rt-${Date.now()}`,
        clientId: 'client-1',
        channel: `chan-rt-${Date.now()}`,
        message: 'hello world',
        metadata: {},
        timestamp: new Date().toISOString(),
      };

      await store.putMessage(msg);
      const results = await store.listMessages(msg.channel, 10);

      expect(results).toHaveLength(1);
      expect(results[0].id).toBe(msg.id);
      expect(results[0].clientId).toBe(msg.clientId);
      expect(results[0].channel).toBe(msg.channel);
      expect(results[0].message).toBe(msg.message);
      expect(results[0].timestamp).toBe(msg.timestamp);
    });

    // -----------------------------------------------------------------------
    // 2. Ordering: listMessages returns chronological (oldest-first)
    // -----------------------------------------------------------------------

    it('returns messages in chronological order (oldest-first)', async () => {
      const channel = `chan-order-${Date.now()}`;
      const base = Date.now();

      // Insert in chronological order with distinct timestamps
      for (let i = 1; i <= 3; i++) {
        await store.putMessage({
          id: `msg-ord-${i}`,
          clientId: 'c',
          channel,
          message: `msg ${i}`,
          metadata: {},
          timestamp: new Date(base + i * 1000).toISOString(),
        });
      }

      const results = await store.listMessages(channel, 10);
      expect(results).toHaveLength(3);
      // Adapter queries ScanIndexForward:false then reverses — oldest first
      expect(results[0].message).toBe('msg 1');
      expect(results[1].message).toBe('msg 2');
      expect(results[2].message).toBe('msg 3');
    });

    // -----------------------------------------------------------------------
    // 3. Limit: listMessages caps the result set
    // -----------------------------------------------------------------------

    it('respects the limit parameter', async () => {
      const channel = `chan-limit-${Date.now()}`;
      const base = Date.now();

      for (let i = 1; i <= 5; i++) {
        await store.putMessage({
          id: `msg-lim-${i}`,
          clientId: 'c',
          channel,
          message: `msg ${i}`,
          metadata: {},
          timestamp: new Date(base + i * 1000).toISOString(),
        });
      }

      // With limit=2 DDB returns the 2 newest (ScanIndexForward:false),
      // adapter reverses → chronological 2-item slice of the newest pair.
      const results = await store.listMessages(channel, 2);
      expect(results).toHaveLength(2);
      // DDB newest-first with Limit=2 picks msg-4 and msg-5; reversed → msg-4, msg-5
      expect(results[0].message).toBe('msg 4');
      expect(results[1].message).toBe('msg 5');
    });

    // -----------------------------------------------------------------------
    // 4. Metadata roundtrip: JSON-encoded on put, decoded on list
    // -----------------------------------------------------------------------

    it('round-trips metadata as JSON (encode on put, decode on listMessages)', async () => {
      const channel = `chan-meta-${Date.now()}`;
      const metadata = { displayName: 'Alice', priority: 'high', tags: ['a', 'b'] };

      await store.putMessage({
        id: `msg-meta-${Date.now()}`,
        clientId: 'c-meta',
        channel,
        message: 'with metadata',
        metadata,
        timestamp: new Date().toISOString(),
      });

      const results = await store.listMessages(channel, 10);
      expect(results).toHaveLength(1);
      expect(results[0].metadata).toEqual(metadata);
    });

    // -----------------------------------------------------------------------
    // 5. Empty channel: listMessages returns [] when no messages exist
    // -----------------------------------------------------------------------

    it('returns an empty array for a channel with no messages', async () => {
      const results = await store.listMessages('channel-that-has-never-existed', 10);
      expect(Array.isArray(results)).toBe(true);
      expect(results).toHaveLength(0);
    });

    // -----------------------------------------------------------------------
    // 6. TTL attribute: every put writes a numeric epoch-second ttl
    // -----------------------------------------------------------------------

    it('writes a numeric ttl ~90 days from now on every message', async () => {
      const { QueryCommand } = await import('@aws-sdk/client-dynamodb');
      const channel = `chan-ttl-${Date.now()}`;
      const nowSec = Math.floor(Date.now() / 1000);

      await store.putMessage({
        id: `msg-ttl-${Date.now()}`,
        clientId: 'c',
        channel,
        message: 'ttl check',
        metadata: {},
        timestamp: new Date().toISOString(),
      });

      const result = await client.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: 'channelId = :ch',
          ExpressionAttributeValues: { ':ch': { S: channel } },
          Limit: 1,
        }),
      );

      expect(result.Items).toHaveLength(1);
      const item0 = result.Items![0] as any;
      const ttl = parseInt(item0.ttl.N, 10);
      // 90 days ± 60 seconds of clock skew tolerance
      expect(ttl).toBeGreaterThan(nowSec + 90 * 86400 - 60);
      expect(ttl).toBeLessThan(nowSec + 90 * 86400 + 60);
    });
  },
);
