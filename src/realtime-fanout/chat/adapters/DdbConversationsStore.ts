// realtime-fanout/chat/adapters/DdbConversationsStore.ts
/**
 * Per-user DM conversations index — answers "which DM threads does user
 * X have, newest-activity first, with a preview?" which the raw
 * `chat-messages` table cannot (its PK is channelId with no user GSI).
 *
 * Written from the ChatService `onDmMessage` seam (fire-and-forget on
 * every DM send); read by the browser-facing
 * `GET /api/chat/conversations` route.
 *
 *   - Partition key: `userId` (S)   — one row per (member, channel)
 *   - Sort key:      `channel` (S)  — the `chat:dm:...` channel id
 *   - `peers`        (S, JSON array of member userIds, self included)
 *   - `lastMessageAt`      (S, ISO-8601)
 *   - `lastMessagePreview` (S, first 140 chars)
 *   - `lastMessageUserId`  (S, sender's userId)
 *   - `ttl`          (N, epoch-sec, +90d rolling) — matches chat-messages
 *     retention so a thread's index row dies with its last message.
 *
 * Listing queries the user's partition and sorts by lastMessageAt in
 * memory — a user's conversation count is small (tens), so no GSI.
 *
 * Same construction shape as DdbChatStore (options-bag ctor, injected
 * AWS-SDK v3 client, resolved table name).
 */

import { PutItemCommand, QueryCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import type { ChatMessage } from '@connorhoehn/realtime-modules/chat';

const TTL_SECONDS = 90 * 24 * 60 * 60;
const PREVIEW_MAX = 140;

export interface ConversationRow {
    userId: string;
    channel: string;
    peers: string[];
    lastMessageAt: string;
    lastMessagePreview: string;
    lastMessageUserId: string | null;
}

export interface DdbConversationsStoreOptions {
    ddbClient: DynamoDBClient;
    tableName: string;
    logger?: { warn: (msg: string, meta?: unknown) => void };
}

export class DdbConversationsStore {
    private readonly ddb: DynamoDBClient;
    private readonly tableName: string;
    private readonly logger?: DdbConversationsStoreOptions['logger'];

    constructor(opts: DdbConversationsStoreOptions) {
        this.ddb = opts.ddbClient;
        this.tableName = opts.tableName;
        this.logger = opts.logger;
    }

    /**
     * Upsert the conversation row for EVERY member of the thread. Called
     * fire-and-forget from the chat send path — failures are logged and
     * swallowed (the message itself already persisted to chat-messages;
     * the index self-heals on the next message).
     */
    async recordMessage(info: {
        channel: string;
        members: string[];
        message: ChatMessage;
    }): Promise<void> {
        const { channel, members, message } = info;
        if (!members.length) return; // hashed group channels carry no parseable members
        // userId is first-class from realtime-modules >= 0.23.0; read
        // defensively so this compiles against the 0.22.x pin too.
        const senderUserId = (message as ChatMessage & { userId?: string }).userId ?? null;
        const preview = (message.message ?? '').slice(0, PREVIEW_MAX);
        const ttl = Math.floor(Date.now() / 1000) + TTL_SECONDS;
        const peersJson = JSON.stringify(members);
        await Promise.all(members.map(async (userId) => {
            try {
                await this.ddb.send(new PutItemCommand({
                    TableName: this.tableName,
                    Item: {
                        userId: { S: userId },
                        channel: { S: channel },
                        peers: { S: peersJson },
                        lastMessageAt: { S: message.timestamp },
                        lastMessagePreview: { S: preview },
                        ...(senderUserId ? { lastMessageUserId: { S: senderUserId } } : {}),
                        ttl: { N: String(ttl) },
                    },
                }));
            } catch (err) {
                this.logger?.warn('conversations index write failed', {
                    channel,
                    userId,
                    error: (err as Error)?.message,
                });
            }
        }));
    }

    /**
     * A user joined a channel: make sure their (userId, channel) row exists
     * so the channel's audience (`listUsersForChannel`) includes them when a
     * message lands while they are elsewhere. Idempotent, and it never
     * touches the preview or recency a message already wrote — a join is
     * not activity.
     */
    async recordJoin(channel: string, userId: string): Promise<void> {
        if (!channel || !userId) return;
        const now = new Date().toISOString();
        const ttl = Math.floor(Date.now() / 1000) + TTL_SECONDS;
        try {
            await this.ddb.send(new UpdateItemCommand({
                TableName: this.tableName,
                Key: { userId: { S: userId }, channel: { S: channel } },
                UpdateExpression: 'SET peers = if_not_exists(peers, :peers), joinedAt = if_not_exists(joinedAt, :now), #ttl = :ttl',
                ExpressionAttributeNames: { '#ttl': 'ttl' },
                ExpressionAttributeValues: {
                    ':peers': { S: JSON.stringify([userId]) },
                    ':now': { S: now },
                    ':ttl': { N: String(ttl) },
                },
            }));
        } catch (err) {
            this.logger?.warn('conversations index join write failed', { channel, userId, error: (err as Error)?.message });
        }
    }

    /**
     * Everyone with a row for the channel — who has joined it or been sent
     * a message in it. Reads the `channel-index` GSI (PK channel); a store
     * without the index answers [] and logs, so the caller falls back to
     * the subscribers it can see.
     */
    async listUsersForChannel(channel: string, limit = 500): Promise<string[]> {
        try {
            const out: string[] = [];
            let ExclusiveStartKey: Record<string, unknown> | undefined;
            do {
                const res = await this.ddb.send(new QueryCommand({
                    TableName: this.tableName,
                    IndexName: 'channel-index',
                    KeyConditionExpression: 'channel = :c',
                    ExpressionAttributeValues: { ':c': { S: channel } },
                    ProjectionExpression: 'userId',
                    Limit: Math.min(limit, 500),
                    ...(ExclusiveStartKey ? { ExclusiveStartKey: ExclusiveStartKey as never } : {}),
                }));
                for (const item of res.Items ?? []) if (item.userId?.S) out.push(item.userId.S);
                ExclusiveStartKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;
            } while (ExclusiveStartKey && out.length < limit);
            return out;
        } catch (err) {
            this.logger?.warn('conversations index channel lookup failed', { channel, error: (err as Error)?.message });
            return [];
        }
    }

    /** All conversations for a user, newest activity first. */
    async listForUser(userId: string, limit = 50): Promise<ConversationRow[]> {
        const res = await this.ddb.send(new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: 'userId = :u',
            ExpressionAttributeValues: { ':u': { S: userId } },
            Limit: Math.min(Math.max(limit, 1), 200),
        }));
        const rows: ConversationRow[] = (res.Items ?? []).map((item) => {
            let peers: string[] = [];
            try { peers = JSON.parse(item.peers?.S ?? '[]'); } catch { /* corrupt row — empty peers */ }
            return {
                userId,
                channel: item.channel?.S ?? '',
                peers,
                lastMessageAt: item.lastMessageAt?.S ?? '',
                lastMessagePreview: item.lastMessagePreview?.S ?? '',
                lastMessageUserId: item.lastMessageUserId?.S ?? null,
            };
        }).filter((r) => r.channel);
        rows.sort((a, b) => (a.lastMessageAt < b.lastMessageAt ? 1 : -1));
        return rows;
    }
}
