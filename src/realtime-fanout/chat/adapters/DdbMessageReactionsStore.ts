// realtime-fanout/chat/adapters/DdbMessageReactionsStore.ts
/**
 * Durable reactions on messages.
 *
 * A reaction on a message is CHANNEL state, not an event and not message
 * content. It is placed by one person, seen by everyone, and it has to still
 * be there after a reload — which rules out both the service's in-memory ring
 * (dies with the node) and the message's own `metadata` (written once by the
 * sender, so a later reaction by someone else has nowhere to live, and
 * un-reacting would mean rewriting another user's message).
 *
 *   - Partition key: `channelId` (S)  — the whole channel's reactions are one
 *                                       Query, which is what the replay on
 *                                       subscribe needs
 *   - Sort key:      `reactionKey` (S) — `<targetId>|<emoji>|<userId>`
 *   - `targetId`     (S)              — the message reacted to
 *   - `emoji`        (S)
 *   - `userId`       (S)              — owner; only they can remove it
 *   - `displayName`  (S, optional)    — so "You and Ada" needs no user lookup
 *   - `reactedAt`    (S, ISO-8601)
 *   - `ttl`          (N, epoch-sec)   — matches chat-messages retention, so a
 *                                       reaction cannot outlive the message
 *                                       it decorates
 *
 * The composite sort key is what makes the two operations that matter cheap
 * and exact: reacting twice is one row (same key overwrites), and un-reacting
 * is a delete by key rather than a scan for "the one that was mine".
 *
 * Same construction shape as the sibling stores: options bag, injected
 * AWS-SDK v3 client, resolved table name.
 */

import { PutItemCommand, QueryCommand, DeleteItemCommand } from '@aws-sdk/client-dynamodb';
import type { StoredReaction } from '@connorhoehn/realtime-modules/reactions';

/** Retention mirrors chat-messages: 90 days. */
const TTL_SECONDS = 90 * 24 * 60 * 60;

export interface DdbMessageReactionsStoreOpts {
    tableName: string;
    /** Shared AWS-SDK v3 DynamoDB client. */
    ddbClient: any;
    /** Optional; failures propagate to the service, which logs at its own site. */
    logger?: { error?: (msg: string, meta?: unknown) => void };
}

/**
 * The durable identity of one reaction. `|` is the separator because it
 * cannot appear in a generated messageId and the emoji is opaque bytes
 * between two delimiters — the key is never parsed back apart.
 */
function reactionKey(targetId: string, emoji: string, userId: string): string {
    return `${targetId}|${emoji}|${userId}`;
}

export class DdbMessageReactionsStore {
    private readonly tableName: string;
    private readonly ddb: any;

    constructor(opts: DdbMessageReactionsStoreOpts) {
        if (!opts?.tableName) throw new Error('DdbMessageReactionsStore: tableName is required');
        if (!opts?.ddbClient) throw new Error('DdbMessageReactionsStore: ddbClient is required');
        this.tableName = opts.tableName;
        this.ddb = opts.ddbClient;
    }

    /** Idempotent: the same person reacting twice is one row, not two chips. */
    async add(reaction: StoredReaction): Promise<void> {
        const item: Record<string, any> = {
            channelId: { S: reaction.channel },
            reactionKey: { S: reactionKey(reaction.targetId, reaction.emoji, reaction.userId) },
            targetId: { S: reaction.targetId },
            emoji: { S: reaction.emoji },
            userId: { S: reaction.userId },
            reactedAt: { S: reaction.timestamp },
            ttl: { N: String(Math.floor(Date.now() / 1000) + TTL_SECONDS) },
        };
        if (reaction.displayName) item.displayName = { S: reaction.displayName };

        await this.ddb.send(new PutItemCommand({ TableName: this.tableName, Item: item }));
    }

    /** Removing something already gone is a no-op — two clicks settle on "off". */
    async remove(key: {
        channel: string;
        targetId: string;
        emoji: string;
        userId: string;
    }): Promise<void> {
        await this.ddb.send(
            new DeleteItemCommand({
                TableName: this.tableName,
                Key: {
                    channelId: { S: key.channel },
                    reactionKey: { S: reactionKey(key.targetId, key.emoji, key.userId) },
                },
            }),
        );
    }

    /** Every reaction on the channel, for replay when a client subscribes. */
    async list(channel: string, limit = 500): Promise<StoredReaction[]> {
        const out = await this.ddb.send(
            new QueryCommand({
                TableName: this.tableName,
                KeyConditionExpression: 'channelId = :c',
                ExpressionAttributeValues: { ':c': { S: channel } },
                Limit: limit,
            }),
        );

        const items = (out?.Items ?? []) as Array<Record<string, { S?: string }>>;
        return items
            .map((it) => {
                const row: StoredReaction = {
                    channel: it.channelId?.S ?? channel,
                    targetId: it.targetId?.S ?? '',
                    emoji: it.emoji?.S ?? '',
                    userId: it.userId?.S ?? '',
                    timestamp: it.reactedAt?.S ?? '',
                };
                if (it.displayName?.S) row.displayName = it.displayName.S;
                return row;
            })
            // A row missing any part of its key cannot be grouped, attributed
            // or removed — it would render as a chip nobody can clear.
            .filter((r) => r.targetId && r.emoji && r.userId);
    }
}

export default DdbMessageReactionsStore;
