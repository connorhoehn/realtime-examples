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

import { PutItemCommand, QueryCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import type { ChatMessage, ChatStore, ChatMessagePatch } from '@connorhoehn/realtime-modules/chat';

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
        // The author, so an edit or a delete after a restart can still be
        // authorised against the stored row (the cache is gone by then).
        if (message.userId) item.userId = { S: message.userId };
        if (message.editedAt) item.editedAt = { S: message.editedAt };
        if (message.deletedAt) item.deletedAt = { S: message.deletedAt };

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
            ...(item.userId?.S ? { userId: item.userId.S } : {}),
            channel: item.channelId.S,
            message: item.message.S,
            metadata: item.metadata ? JSON.parse(item.metadata.S) : {},
            timestamp: item.timestamp.S,
            ...(item.editedAt?.S ? { editedAt: item.editedAt.S } : {}),
            ...(item.deletedAt?.S ? { deletedAt: item.deletedAt.S } : {}),
        }));

        // Query returned newest-first; reverse to chronological (oldest first)
        return items.reverse();
    }

    /**
     * An edit or a soft delete, in place on the existing row — no schema
     * change: `message`, `metadata`, `editedAt`, `deletedAt` are plain
     * attributes on the (channelId, messageId) item.
     */
    async updateMessage(channel: string, messageId: string, patch: ChatMessagePatch): Promise<ChatMessage | null> {
        const sets: string[] = [];
        const names: Record<string, string> = {};
        const values: Record<string, any> = {};
        if (patch.message !== undefined) { sets.push('#message = :message'); names['#message'] = 'message'; values[':message'] = { S: patch.message }; }
        if (patch.metadata !== undefined) { sets.push('#metadata = :metadata'); names['#metadata'] = 'metadata'; values[':metadata'] = { S: JSON.stringify(patch.metadata) }; }
        if (patch.editedAt !== undefined) { sets.push('#editedAt = :editedAt'); names['#editedAt'] = 'editedAt'; values[':editedAt'] = { S: patch.editedAt }; }
        if (patch.deletedAt !== undefined) { sets.push('#deletedAt = :deletedAt'); names['#deletedAt'] = 'deletedAt'; values[':deletedAt'] = { S: patch.deletedAt }; }
        if (sets.length === 0) return null;
        try {
            const out = await this.ddbClient.send(new UpdateItemCommand({
                TableName: this.tableName,
                Key: { channelId: { S: channel }, messageId: { S: messageId } },
                UpdateExpression: `SET ${sets.join(', ')}`,
                ExpressionAttributeNames: names,
                ExpressionAttributeValues: values,
                ConditionExpression: 'attribute_exists(messageId)',
                ReturnValues: 'ALL_NEW',
            }));
            const item: any = out?.Attributes;
            if (!item) return null;
            return {
                id: item.messageId.S,
                clientId: item.clientId?.S ?? '',
                ...(item.userId?.S ? { userId: item.userId.S } : {}),
                channel: item.channelId.S,
                message: item.message?.S ?? '',
                metadata: item.metadata ? JSON.parse(item.metadata.S) : {},
                timestamp: item.timestamp?.S ?? '',
                ...(item.editedAt?.S ? { editedAt: item.editedAt.S } : {}),
                ...(item.deletedAt?.S ? { deletedAt: item.deletedAt.S } : {}),
            };
        } catch (err: any) {
            if (err?.name === 'ConditionalCheckFailedException') return null;
            throw err;
        }
    }
}
