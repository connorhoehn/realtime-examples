// realtime-fanout/chat/adapters/DdbChatReadReceiptsStore.ts
/**
 * Read receipts — the gateway's DynamoDB adapter for the realtime-modules
 * `ChatReadReceiptStore` port.
 *
 * ONE ROW PER (channel, person), holding a CURSOR: the timestamp of the
 * newest message that person has seen. Not one row per (message, reader) —
 * that is O(members x messages), and a 10-person channel with 5,000
 * messages would be 50,000 rows saying what these ten already say.
 *
 *   - Partition key: `channel` (S)  — the whole channel's cursors are one
 *                                     Query, which is what the replay needs
 *   - Sort key:      `userId` (S)   — the authenticated subject, not a
 *                                     connection id
 *   - `readAt`       (S, ISO-8601)  — read everything at or before this
 *   - `updatedAt`    (S, ISO-8601)  — when the cursor last moved ("seen 09:07")
 *   - `displayName`  (S, optional)  — so "Seen by Ada" needs no user lookup
 *   - `ttl`          (N, epoch-sec) — matches chat-messages retention: a
 *                                     receipt should not outlive the
 *                                     messages it is a statement about
 *
 * Same (channel, userId) key shape as `chat-members`, deliberately a
 * SEPARATE table rather than two more attributes on the membership row:
 *
 *   1. `ChatService` treats "no membership rows" as "this channel is OPEN".
 *      A cursor written onto that table for a reader would be a row, and the
 *      channel would silently close behind them — locking out everyone who
 *      is not in it. That alone settles it.
 *   2. Membership has no TTL (it is not a log); a receipt should expire with
 *      the messages.
 *   3. A cursor is a HOT write — every focused panel, every new message —
 *      on the row that gates access to the channel. Keep the authz row cold.
 *
 * Nor does it belong on `chat-conversations` beside `unreadFrom`. That table
 * is keyed (userId, channel): it answers "my threads", and "who has read
 * this channel" would be a scan of every user's partition. It is also the
 * wrong VISIBILITY — `unreadFrom` is one person's private "keep this
 * unread" mark, while a receipt exists to be shown to other people.
 *
 * Monotonicity lives here, in one conditional write, rather than as a
 * read-then-write in the service: two tabs racing is the ordinary case, and
 * a cursor that can go backwards means the channel can un-read itself.
 *
 * Same construction shape as the sibling stores: options bag, injected
 * AWS-SDK v3 client, resolved table name.
 */

import { DeleteItemCommand, PutItemCommand, QueryCommand } from '@aws-sdk/client-dynamodb';

/** Retention mirrors chat-messages: 90 days. */
const TTL_SECONDS = 90 * 24 * 60 * 60;

/**
 * One person's cursor. Structurally identical to realtime-modules'
 * `ChatReadReceipt`; declared locally because the pin installed here
 * (0.49.1) predates that export. Swap to
 * `import type { ChatReadReceipt } from '@connorhoehn/realtime-modules/chat'`
 * at the next repin — same field set, so nothing else changes.
 */
export interface ChatReadReceiptRow {
    channel: string;
    userId: string;
    readAt: string;
    updatedAt: string;
    displayName?: string;
}

export interface DdbChatReadReceiptsStoreOpts {
    ddbClient: any;
    tableName: string;
    logger?: { error?: (...args: any[]) => void; warn?: (...args: any[]) => void };
}

export class DdbChatReadReceiptsStore {
    private readonly ddb: any;
    private readonly tableName: string;
    private readonly logger?: DdbChatReadReceiptsStoreOpts['logger'];

    constructor(opts: DdbChatReadReceiptsStoreOpts) {
        if (!opts || !opts.ddbClient) throw new Error('DdbChatReadReceiptsStore: ddbClient is required');
        if (!opts.tableName) throw new Error('DdbChatReadReceiptsStore: tableName is required');
        this.ddb = opts.ddbClient;
        this.tableName = opts.tableName;
        this.logger = opts.logger;
    }

    /**
     * Move the cursor forward, and only forward. The condition is the whole
     * point: two tabs of the same person, or two gateway nodes fielding
     * frames from the same person, resolve without a read and without a
     * lock. A refused write resolves `null` — the service then broadcasts
     * nothing, which is also what keeps a chatty client from turning a quiet
     * channel into a fan-out storm.
     */
    async advance(receipt: ChatReadReceiptRow): Promise<ChatReadReceiptRow | null> {
        const ttl = Math.floor(Date.now() / 1000) + TTL_SECONDS;
        const item: Record<string, any> = {
            channel: { S: receipt.channel },
            userId: { S: receipt.userId },
            readAt: { S: receipt.readAt },
            updatedAt: { S: receipt.updatedAt },
            ttl: { N: String(ttl) },
        };
        if (receipt.displayName) item.displayName = { S: receipt.displayName };
        try {
            await this.ddb.send(new PutItemCommand({
                TableName: this.tableName,
                Item: item,
                ConditionExpression: 'attribute_not_exists(readAt) OR readAt < :readAt',
                ExpressionAttributeValues: { ':readAt': { S: receipt.readAt } },
            }));
            return { ...receipt };
        } catch (err: any) {
            if (err?.name === 'ConditionalCheckFailedException') return null;
            throw err;
        }
    }

    async listReceipts(channel: string): Promise<ChatReadReceiptRow[]> {
        const out: ChatReadReceiptRow[] = [];
        let ExclusiveStartKey: Record<string, any> | undefined;
        do {
            const res = await this.ddb.send(new QueryCommand({
                TableName: this.tableName,
                KeyConditionExpression: '#c = :c',
                ExpressionAttributeNames: { '#c': 'channel' },
                ExpressionAttributeValues: { ':c': { S: channel } },
                ...(ExclusiveStartKey ? { ExclusiveStartKey } : {}),
            }));
            for (const item of res.Items ?? []) out.push(fromItem(item));
            ExclusiveStartKey = res.LastEvaluatedKey;
        } while (ExclusiveStartKey);
        return out;
    }

    async deleteReceipt(channel: string, userId: string): Promise<void> {
        try {
            await this.ddb.send(new DeleteItemCommand({
                TableName: this.tableName,
                Key: { channel: { S: channel }, userId: { S: userId } },
            }));
        } catch (err: any) {
            // A cursor we could not delete is a stale row, not a failed
            // removal — the service filters receipts to current members
            // before they ever reach the wire.
            this.logger?.warn?.('read receipt delete failed', { channel, userId, error: err?.message });
        }
    }
}

function fromItem(item: Record<string, any>): ChatReadReceiptRow {
    return {
        channel: item.channel?.S ?? '',
        userId: item.userId?.S ?? '',
        readAt: item.readAt?.S ?? '',
        updatedAt: item.updatedAt?.S ?? item.readAt?.S ?? '',
        ...(item.displayName?.S ? { displayName: item.displayName.S as string } : {}),
    };
}

export default DdbChatReadReceiptsStore;
