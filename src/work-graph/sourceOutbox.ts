import { DeleteItemCommand, PutItemCommand, QueryCommand } from '@aws-sdk/client-dynamodb';
import {
  isWithinWorkGraphEventLimit,
  validateAuthenticatedWorkEvent,
  type AuthenticatedWorkEvent,
} from '@connorhoehn/realtime-modules/work-graph';

const OUTBOX_CHANNEL = '__active_now_work_graph_outbox__';
const TTL_SECONDS = 24 * 60 * 60;

export interface WorkGraphSourceOutbox {
  put(event: AuthenticatedWorkEvent): Promise<void>;
  list(limit: number): Promise<AuthenticatedWorkEvent[]>;
  remove(eventId: string): Promise<void>;
}
/**
 * Durable delivery rows share the gateway's existing chat table and key
 * schema, but use a reserved partition that ChatService never queries. This
 * avoids a second broker/table while preserving source commit -> delivery
 * recovery across process restarts.
 */
export class DdbWorkGraphSourceOutbox implements WorkGraphSourceOutbox {
  constructor(private readonly options: {
    ddbClient: { send(command: unknown): Promise<any> };
    tableName: string;
    now?: () => number;
  }) {
    if (!options.ddbClient || !options.tableName) {
      throw new Error('DdbWorkGraphSourceOutbox: ddbClient and tableName are required');
    }
  }

  async put(event: AuthenticatedWorkEvent): Promise<void> {
    const encoded = JSON.stringify(event);
    try {
      await this.options.ddbClient.send(new PutItemCommand({
        TableName: this.options.tableName,
        Item: {
          channelId: { S: OUTBOX_CHANNEL },
          messageId: { S: event.eventId },
          event: { S: encoded },
          timestamp: { S: event.receivedAt },
          ttl: { N: String(Math.floor((this.options.now?.() ?? Date.now()) / 1_000) + TTL_SECONDS) },
        },
        ConditionExpression: 'attribute_not_exists(channelId) AND attribute_not_exists(messageId)',
      }));
    } catch (error) {
      if ((error as { name?: string }).name !== 'ConditionalCheckFailedException') throw error;
      // The event id is the idempotency boundary. An already queued row is
      // left intact rather than overwritten by a possibly conflicting body.
    }
  }

  async list(limit: number): Promise<AuthenticatedWorkEvent[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('Work graph source outbox limit is invalid');
    }
    const response = await this.options.ddbClient.send(new QueryCommand({
      TableName: this.options.tableName,
      KeyConditionExpression: 'channelId = :channel',
      ExpressionAttributeValues: { ':channel': { S: OUTBOX_CHANNEL } },
      ScanIndexForward: true,
      Limit: limit,
      ConsistentRead: true,
    }));
    const events: AuthenticatedWorkEvent[] = [];
    for (const item of response.Items ?? []) {
      if (!item.event?.S) continue;
      try {
        const candidate = JSON.parse(item.event.S) as AuthenticatedWorkEvent;
        if (isWithinWorkGraphEventLimit(candidate) && validateAuthenticatedWorkEvent(candidate).ok) {
          events.push(candidate);
        }
      } catch {
        // Corrupt rows cannot be published as authenticated source events.
      }
    }
    return events;
  }

  async remove(eventId: string): Promise<void> {
    await this.options.ddbClient.send(new DeleteItemCommand({
      TableName: this.options.tableName,
      Key: {
        channelId: { S: OUTBOX_CHANNEL },
        messageId: { S: eventId },
      },
    }));
  }
}
