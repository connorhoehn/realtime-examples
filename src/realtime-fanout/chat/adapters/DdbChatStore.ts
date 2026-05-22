// realtime-fanout/chat/adapters/DdbChatStore.ts
/**
 * DynamoDB-backed implementation of `ChatStore` from
 * `@connorhoehn/realtime-modules/chat`.
 *
 * Wire format preserved BYTE-FOR-BYTE from gateway-origin chat-service.ts
 * (`_persistMessage` / `_loadHistoryFromDynamo`) so existing rows continue
 * to read correctly and the cutover is non-breaking:
 *
 *   - Partition key: `channelId` (S)               — chat channel
 *   - Sort key:      `messageId` (S)               — application-generated id
 *   - `clientId`     (S)                           — sender connection id
 *   - `message`      (S)                           — message body
 *   - `timestamp`    (S, ISO-8601)                 — wall-clock
 *   - `metadata`     (S, JSON-stringified, optional) — omitted when empty
 *   - `ttl`          (N, epoch-sec, +90d)          — DDB-TTL field
 *
 * `listMessages` queries newest-first (`ScanIndexForward: false`) then
 * reverses to return chronological (oldest first), matching the contract
 * documented on ChatStore in realtime-modules and the post-`.reverse()`
 * shape `ChatService.getChannelHistory` expects.
 *
 * Same construction shape as the CRDT adapters at
 * src/realtime-fanout/crdt/adapters/ — options-bag ctor with an injected
 * AWS-SDK v3 DynamoDB client and a resolved table name.
 */

import { PutItemCommand, QueryCommand } from '@aws-sdk/client-dynamodb';
import type { ChatMessage } from '../types';
import type { ChatStore } from '../ChatStore';

const TTL_90_DAYS_SEC = 90 * 24 * 60 * 60;

export interface DdbChatStoreOpts {
    ddbClient: any;
    tableName: string;
    /**
     * Optional logger for query failures. Library's `_loadHistoryFromStore`
     * already wraps in try/catch and logs; the adapter passes the original
     * error up so the library logs it at the canonical site.
     */
    logger?: { error: (...args: any[]) => void };
}

export class DdbChatStore implements ChatStore {
    private readonly ddbClient: any;
    private readonly tableName: string;

    constructor(opts: DdbChatStoreOpts) {
        if (!opts || !opts.ddbClient) {
            throw new Error('DdbChatStore: ddbClient is required');
        }
        if (!opts.tableName) {
            throw new Error('DdbChatStore: tableName is required');
        }
        this.ddbClient = opts.ddbClient;
        this.tableName = opts.tableName;
    }

    async putMessage(message: ChatMessage): Promise<void> {
        const item: Record<string, any> = {
            channelId: { S: message.channel },
            messageId: { S: message.id },
            clientId: { S: message.clientId },
            message: { S: message.message },
            timestamp: { S: message.timestamp },
            ttl: { N: String(Math.floor(Date.now() / 1000) + TTL_90_DAYS_SEC) },
        };

        if (message.metadata && Object.keys(message.metadata).length > 0) {
            item.metadata = { S: JSON.stringify(message.metadata) };
        }

        await this.ddbClient.send(new PutItemCommand({
            TableName: this.tableName,
            Item: item,
        }));
    }

    async listMessages(channel: string, limit: number): Promise<ChatMessage[]> {
        const result = await this.ddbClient.send(new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: 'channelId = :ch',
            ExpressionAttributeValues: { ':ch': { S: channel } },
            ScanIndexForward: false,
            Limit: limit,
        }));

        const items = ((result.Items || []) as any[]).map((item: any) => ({
            id: item.messageId.S,
            clientId: item.clientId.S,
            channel: item.channelId.S,
            message: item.message.S,
            metadata: item.metadata ? JSON.parse(item.metadata.S) : {},
            timestamp: item.timestamp.S,
        }));

        // Query returned newest-first; reverse to chronological (oldest first)
        return items.reverse();
    }
}
