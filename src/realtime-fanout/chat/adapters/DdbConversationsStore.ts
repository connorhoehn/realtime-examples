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
 *   - `pinned`       (BOOL) — this person keeps the thread at the top
 *   - `mutedUntil`   (S, ISO-8601) — no notifications until then; absent
 *     means not muted, a far-future value means muted indefinitely
 *   - `unreadFrom`   (S, ISO-8601) — they marked it unread from this
 *     message's time, so the rail can show it unread again
 *   - `section`      (S) — a free-text label this person filed the thread
 *     under (their own grouping, like Slack's custom sections); absent
 *     means the default grouping
 *   - `ttl`          (N, epoch-sec, +90d rolling) — matches chat-messages
 *     retention so a thread's index row dies with its last message.
 *
 * The last four are PER PERSON, not per thread: the row is already keyed
 * (userId, channel), so pinning is just four more attributes on it. They
 * are written by `PATCH /api/chat/conversations/:channel` and must survive
 * every message that lands afterwards — which is why `recordMessage` is an
 * UpdateItem over the message fields rather than a Put of the whole row.
 *
 * Listing queries the user's partition and sorts by lastMessageAt in
 * memory — a user's conversation count is small (tens), so no GSI.
 *
 * Same construction shape as DdbChatStore (options-bag ctor, injected
 * AWS-SDK v3 client, resolved table name).
 */

import { BatchGetItemCommand, QueryCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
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
    /** This person keeps the thread at the top of their list. */
    pinned?: boolean;
    /** ISO-8601. Absent or null: not muted. */
    mutedUntil?: string | null;
    /** ISO-8601: marked unread from this message's time. */
    unreadFrom?: string | null;
    /** A free-text label this person filed the thread under. Absent or null: the default grouping. */
    section?: string | null;
}

/** What one person can change about their own view of a conversation. */
export interface ConversationStatePatch {
    pinned?: boolean;
    mutedUntil?: string | null;
    unreadFrom?: string | null;
    section?: string | null;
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
                // UpdateItem, not Put: the row also carries this person's own
                // pinned / mutedUntil / unreadFrom, and a Put of the message
                // fields would silently unpin and unmute every thread that
                // received a message.
                await this.ddb.send(new UpdateItemCommand({
                    TableName: this.tableName,
                    Key: { userId: { S: userId }, channel: { S: channel } },
                    UpdateExpression:
                        'SET peers = :peers, lastMessageAt = :at, lastMessagePreview = :preview, #ttl = :ttl'
                        + (senderUserId ? ', lastMessageUserId = :sender' : ''),
                    ExpressionAttributeNames: { '#ttl': 'ttl' },
                    ExpressionAttributeValues: {
                        ':peers': { S: peersJson },
                        ':at': { S: message.timestamp },
                        ':preview': { S: preview },
                        ':ttl': { N: String(ttl) },
                        ...(senderUserId ? { ':sender': { S: senderUserId } } : {}),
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
     * Pin or unpin the thread for one person. Creates the row when it is
     * absent: someone can pin a channel they have never posted in, and the
     * pin is theirs whether or not the thread has said anything yet.
     */
    async setPinned(userId: string, channel: string, pinned: boolean): Promise<ConversationRow> {
        return this._patchState(userId, channel, { pinned });
    }

    /**
     * Mute until `mutedUntil` (ISO), or `null` to unmute. "Muted for good"
     * is a far-future instant rather than a separate flag, so one comparison
     * answers the only question anyone asks of it.
     */
    async setMuted(userId: string, channel: string, mutedUntil: string | null): Promise<ConversationRow> {
        return this._patchState(userId, channel, { mutedUntil });
    }

    /** Mark unread from a message's time, or `null` to clear it. */
    async setUnreadFrom(userId: string, channel: string, unreadFrom: string | null): Promise<ConversationRow> {
        return this._patchState(userId, channel, { unreadFrom });
    }

    /** File the thread under this label, or `null` to go back to the default grouping. */
    async setSection(userId: string, channel: string, section: string | null): Promise<ConversationRow> {
        return this._patchState(userId, channel, { section });
    }

    /**
     * Apply any of the four per-person fields in one round trip. `null`
     * REMOVEs the attribute so "not muted" (or "no section") is an absent
     * value rather than a null that every reader has to special-case;
     * `peers` and the ttl are seeded the way `recordJoin` seeds them so a
     * row created by pinning alone is well formed.
     */
    private async _patchState(userId: string, channel: string, patch: ConversationStatePatch): Promise<ConversationRow> {
        const sets: string[] = ['peers = if_not_exists(peers, :peers)', '#ttl = :ttl'];
        const removes: string[] = [];
        const names: Record<string, string> = { '#ttl': 'ttl' };
        const values: Record<string, unknown> = {
            ':peers': { S: JSON.stringify([userId]) },
            ':ttl': { N: String(Math.floor(Date.now() / 1000) + TTL_SECONDS) },
        };
        if (patch.pinned !== undefined) {
            sets.push('pinned = :pinned');
            values[':pinned'] = { BOOL: patch.pinned };
        }
        if (patch.mutedUntil !== undefined) {
            if (patch.mutedUntil === null) removes.push('mutedUntil');
            else {
                sets.push('mutedUntil = :mutedUntil');
                values[':mutedUntil'] = { S: patch.mutedUntil };
            }
        }
        if (patch.unreadFrom !== undefined) {
            if (patch.unreadFrom === null) removes.push('unreadFrom');
            else {
                sets.push('unreadFrom = :unreadFrom');
                values[':unreadFrom'] = { S: patch.unreadFrom };
            }
        }
        if (patch.section !== undefined) {
            // SECTION is a DynamoDB reserved word, so it can never appear bare
            // in an UpdateExpression — same reason `ttl` is aliased above. A
            // bare one is a ValidationException on the real service that no
            // mocked ddb client will ever show you.
            names['#section'] = 'section';
            if (patch.section === null) removes.push('#section');
            else {
                sets.push('#section = :section');
                values[':section'] = { S: patch.section };
            }
        }
        const res = await this.ddb.send(new UpdateItemCommand({
            TableName: this.tableName,
            Key: { userId: { S: userId }, channel: { S: channel } },
            UpdateExpression: `SET ${sets.join(', ')}${removes.length ? ` REMOVE ${removes.join(', ')}` : ''}`,
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values as never,
            ReturnValues: 'ALL_NEW',
        }));
        return this._rowFrom(res.Attributes ?? {}, userId, channel);
    }

    /**
     * Which of `userIds` have muted this channel right now. One BatchGetItem
     * per 100 keys, projecting only the instant — the notification fan-out
     * asks this on every message, so it must not read whole rows. Any
     * failure answers "nobody is muted": a missed suppression is a stray
     * notification, a failed lookup that threw would be a lost message.
     */
    async mutedMembers(channel: string, userIds: readonly string[], now = new Date()): Promise<Set<string>> {
        const muted = new Set<string>();
        const unique = [...new Set(userIds.filter(Boolean))];
        if (!channel || unique.length === 0) return muted;
        try {
            for (let i = 0; i < unique.length; i += 100) {
                const chunk = unique.slice(i, i + 100);
                const res = await this.ddb.send(new BatchGetItemCommand({
                    RequestItems: {
                        [this.tableName]: {
                            Keys: chunk.map((userId) => ({ userId: { S: userId }, channel: { S: channel } })),
                            ProjectionExpression: 'userId, mutedUntil',
                        },
                    },
                }));
                for (const item of res.Responses?.[this.tableName] ?? []) {
                    const until = item.mutedUntil?.S;
                    const who = item.userId?.S;
                    if (!who || !until) continue;
                    const at = Date.parse(until);
                    if (Number.isFinite(at) && at > now.getTime()) muted.add(who);
                }
            }
        } catch (err) {
            this.logger?.warn('conversations mute lookup failed', { channel, error: (err as Error)?.message });
            return new Set<string>();
        }
        return muted;
    }

    /** One stored item as a row. Shared by the list and the state writes. */
    private _rowFrom(item: Record<string, any>, userId: string, channel?: string): ConversationRow {
        let peers: string[] = [];
        try { peers = JSON.parse(item.peers?.S ?? '[]'); } catch { /* corrupt row — empty peers */ }
        return {
            userId,
            channel: item.channel?.S ?? channel ?? '',
            peers,
            lastMessageAt: item.lastMessageAt?.S ?? '',
            lastMessagePreview: item.lastMessagePreview?.S ?? '',
            lastMessageUserId: item.lastMessageUserId?.S ?? null,
            pinned: item.pinned?.BOOL === true,
            mutedUntil: item.mutedUntil?.S ?? null,
            unreadFrom: item.unreadFrom?.S ?? null,
            section: item.section?.S ?? null,
        };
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
        const rows: ConversationRow[] = (res.Items ?? [])
            .map((item) => this._rowFrom(item, userId))
            .filter((r) => r.channel);
        rows.sort((a, b) => (a.lastMessageAt < b.lastMessageAt ? 1 : -1));
        return rows;
    }
}
