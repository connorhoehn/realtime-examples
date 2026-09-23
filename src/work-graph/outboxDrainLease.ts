import { DeleteItemCommand, GetItemCommand, PutItemCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { LeasedKVLock, type LeaseStore } from 'distributed-core';

/**
 * NFR #54: one gateway replica drains the work-graph source outbox at a time.
 *
 * The outbox is one reserved partition of the chat table and every replica
 * used to Query it and resend every retained row each second — idempotent at
 * the platform (`eventId`), but N× the calls and N× the failures. The rows are
 * a retry buffer (each event is put, sent inline, then deleted), so the drain
 * is not the throughput path and one drainer is enough; the lease is
 * distributed-core's `LeasedKVLock` over a conditional-write store on the same
 * table, so no new table, index or broker.
 */
const LEASE_CHANNEL = '__active_now_work_graph_outbox_lease__';
export const WORK_GRAPH_OUTBOX_DRAINER_LEASE = 'work-graph-source-drainer';

type DdbSend = { send(command: unknown): Promise<any> };

export function createChatTableLeaseStore(options: { ddbClient: DdbSend; tableName: string; now?: () => number }): LeaseStore {
  const { ddbClient, tableName } = options;
  const now = options.now ?? Date.now;
  const key = (lockKey: string) => ({ channelId: { S: LEASE_CHANNEL }, messageId: { S: lockKey } });
  const conditional = (error: unknown) => (error as { name?: string })?.name === 'ConditionalCheckFailedException';
  return {
    async tryClaim(lockKey, value) {
      try {
        await ddbClient.send(new PutItemCommand({
          TableName: tableName,
          Item: {
            ...key(lockKey),
            owner: { S: value.owner },
            expiresAt: { N: String(value.expiresAt) },
            // DynamoDB TTL on the chat table sweeps a lease nobody released.
            ttl: { N: String(Math.floor(value.expiresAt / 1_000) + 3_600) },
          },
          ConditionExpression: 'attribute_not_exists(messageId) OR expiresAt < :now OR #owner = :owner',
          ExpressionAttributeNames: { '#owner': 'owner' },
          ExpressionAttributeValues: { ':now': { N: String(now()) }, ':owner': { S: value.owner } },
        }));
        return true;
      } catch (error) {
        if (conditional(error)) return false;
        throw error;
      }
    },
    async renewIfOwner(lockKey, owner, newExpiresAt) {
      await ddbClient.send(new UpdateItemCommand({
        TableName: tableName,
        Key: key(lockKey),
        UpdateExpression: 'SET expiresAt = :expiresAt, #ttl = :ttl',
        ConditionExpression: '#owner = :owner',
        ExpressionAttributeNames: { '#owner': 'owner', '#ttl': 'ttl' },
        ExpressionAttributeValues: {
          ':expiresAt': { N: String(newExpiresAt) },
          ':ttl': { N: String(Math.floor(newExpiresAt / 1_000) + 3_600) },
          ':owner': { S: owner },
        },
      }));
    },
    async releaseIfOwner(lockKey, owner) {
      try {
        await ddbClient.send(new DeleteItemCommand({
          TableName: tableName,
          Key: key(lockKey),
          ConditionExpression: '#owner = :owner',
          ExpressionAttributeNames: { '#owner': 'owner' },
          ExpressionAttributeValues: { ':owner': { S: owner } },
        }));
      } catch {
        // Best effort: the lease lapses at expiresAt anyway.
      }
    },
    async read(lockKey) {
      const response = await ddbClient.send(new GetItemCommand({ TableName: tableName, Key: key(lockKey), ConsistentRead: true }));
      const item = response?.Item;
      if (!item?.owner?.S || !item.expiresAt?.N) return null;
      return { owner: item.owner.S, expiresAt: Number(item.expiresAt.N) };
    },
  };
}

/**
 * The drain gate: `isDrainer()` is a local clock check (no store call), and
 * `tick()` re-tries the claim while another replica holds it, so a survivor
 * takes over within one TTL of the holder dying.
 */
export class OutboxDrainLease {
  private readonly lock: LeasedKVLock;
  private claiming = false;

  constructor(options: { store: LeaseStore; ownerId: string; ttlMs?: number; now?: () => number }) {
    this.lock = new LeasedKVLock({
      store: options.store,
      lockKey: WORK_GRAPH_OUTBOX_DRAINER_LEASE,
      ownerId: options.ownerId,
      ttlMs: options.ttlMs ?? 15_000,
      ...(options.now ? { now: options.now } : {}),
    });
  }

  get ownerId(): string { return this.lock.ownerId; }

  isDrainer(): boolean { return this.lock.isLeader(); }

  /** Claim if nobody holds it (or the holder's lease lapsed). Never throws. */
  async tick(): Promise<boolean> {
    if (this.lock.isLeader()) return true;
    if (this.claiming) return false;
    this.claiming = true;
    try {
      return await this.lock.start();
    } catch {
      return false;
    } finally {
      this.claiming = false;
    }
  }

  async stop(): Promise<void> { await this.lock.stop(); }
}
