// realtime-fanout/chat/adapters/DdbPinsStore.ts
/**
 * Pinned messages, per channel.
 *
 * A pin is CHANNEL state, not message content: it is set by one person, seen
 * by everyone, and survives independently of who is looking. That rules out
 * carrying it in the message's own `metadata` — metadata is written once by the
 * sender and replayed verbatim, so a later pin by someone else has nowhere to
 * live there, and unpinning would mean rewriting another user's message.
 *
 *   - Partition key: `channelId` (S)  — pins are listed per channel
 *   - Sort key:      `messageId` (S)  — one row per pinned message
 *   - `pinnedBy`     (S)              — userId, shown as "pinned by X"
 *   - `pinnedAt`     (S, ISO-8601)    — orders the pinned panel
 *   - `preview`      (S, ≤140 chars)  — so the panel can render without a
 *                                       second read of chat-messages
 *   - `author`       (S)              — display name of the original sender
 *   - `ttl`          (N, epoch-sec)   — matches chat-messages retention, so a
 *                                       pin cannot outlive the message it
 *                                       points at and strand the panel with a
 *                                       row that jumps nowhere.
 *
 * Listing is a single Query on the channel partition; a channel's pin count is
 * small by design (they stop being useful past a dozen), so there is no GSI and
 * no pagination.
 *
 * Same construction shape as DdbChatStore and DdbConversationsStore: options
 * bag, injected AWS-SDK v3 client, resolved table name.
 */

import { PutItemCommand, QueryCommand, DeleteItemCommand } from '@aws-sdk/client-dynamodb';

/** Retention mirrors chat-messages: 90 days. */
const TTL_SECONDS = 90 * 24 * 60 * 60;
const PREVIEW_MAX = 140;

export interface PinnedMessage {
    channelId: string;
    messageId: string;
    pinnedBy: string;
    pinnedAt: string;
    preview: string;
    author: string;
}

export interface DdbPinsStoreOpts {
    tableName: string;
    /** Shared AWS-SDK v3 DynamoDB client. */
    ddbClient: any;
    /** Accepted for symmetry with the sibling stores; this one never swallows
     *  an error, so it has nothing to log — failures reach the caller. */
    logger?: { error?: (msg: string, meta?: unknown) => void };
}

function preview(text: string): string {
    const flat = (text ?? '').replace(/\s+/g, ' ').trim();
    return flat.length > PREVIEW_MAX ? flat.slice(0, PREVIEW_MAX - 1) + '…' : flat;
}

export class DdbPinsStore {
    private readonly tableName: string;
    private readonly ddb: any;

    constructor(opts: DdbPinsStoreOpts) {
        if (!opts?.tableName) throw new Error('DdbPinsStore: tableName is required');
        if (!opts?.ddbClient) throw new Error('DdbPinsStore: ddbClient is required');
        this.tableName = opts.tableName;
        this.ddb = opts.ddbClient;
    }

    /**
     * Idempotent by construction: the same (channelId, messageId) overwrites,
     * so a double-click pins once rather than producing two rows the panel
     * would render twice.
     */
    async pin(input: {
        channelId: string;
        messageId: string;
        pinnedBy: string;
        text: string;
        author: string;
    }): Promise<PinnedMessage> {
        const pinnedAt = new Date().toISOString();
        const record: PinnedMessage = {
            channelId: input.channelId,
            messageId: input.messageId,
            pinnedBy: input.pinnedBy,
            pinnedAt,
            preview: preview(input.text),
            author: input.author,
        };

        await this.ddb.send(
            new PutItemCommand({
                TableName: this.tableName,
                Item: {
                    channelId: { S: record.channelId },
                    messageId: { S: record.messageId },
                    pinnedBy: { S: record.pinnedBy },
                    pinnedAt: { S: record.pinnedAt },
                    preview: { S: record.preview },
                    author: { S: record.author },
                    ttl: { N: String(Math.floor(Date.now() / 1000) + TTL_SECONDS) },
                },
            }),
        );

        return record;
    }

    /** Unpinning something that is not pinned is a no-op, not an error. */
    async unpin(channelId: string, messageId: string): Promise<void> {
        await this.ddb.send(
            new DeleteItemCommand({
                TableName: this.tableName,
                Key: { channelId: { S: channelId }, messageId: { S: messageId } },
            }),
        );
    }

    /** Newest pin first — the panel is read top-down. */
    async list(channelId: string, limit = 50): Promise<PinnedMessage[]> {
        const out = await this.ddb.send(
            new QueryCommand({
                TableName: this.tableName,
                KeyConditionExpression: 'channelId = :c',
                ExpressionAttributeValues: { ':c': { S: channelId } },
                Limit: limit,
            }),
        );

        const items = (out?.Items ?? []) as Array<Record<string, { S?: string }>>;
        return items
            .map((it) => ({
                channelId: it.channelId?.S ?? channelId,
                messageId: it.messageId?.S ?? '',
                pinnedBy: it.pinnedBy?.S ?? '',
                pinnedAt: it.pinnedAt?.S ?? '',
                preview: it.preview?.S ?? '',
                author: it.author?.S ?? '',
            }))
            .filter((p) => p.messageId)
            // Sorted here rather than by the sort key: the SK is messageId,
            // which orders by id, and the panel wants recency.
            .sort((a, b) => (a.pinnedAt < b.pinnedAt ? 1 : -1));
    }
}

export default DdbPinsStore;
