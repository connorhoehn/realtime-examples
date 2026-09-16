// DdbChatMembershipStore — the gateway's DynamoDB adapter for chat channel
// membership (realtime-modules ChatMembershipStore). One row per
// (channel, userId); a removed member keeps their row with `removedAt` set
// so re-adding restores it. No TTL: membership is not a log. See
// scripts/setup-dynamodb.sh for the table (`chat-members`).

import { GetItemCommand, PutItemCommand, QueryCommand } from '@aws-sdk/client-dynamodb';
import type { ChatMember, ChatMembershipStore } from '@connorhoehn/realtime-modules/chat';

export interface DdbChatMembershipStoreOpts {
    ddbClient: any;
    tableName: string;
    logger?: { error: (...args: any[]) => void };
}

export class DdbChatMembershipStore implements ChatMembershipStore {
    private readonly ddbClient: any;
    private readonly tableName: string;

    constructor(opts: DdbChatMembershipStoreOpts) {
        if (!opts || !opts.ddbClient) throw new Error('DdbChatMembershipStore: ddbClient is required');
        if (!opts.tableName) throw new Error('DdbChatMembershipStore: tableName is required');
        this.ddbClient = opts.ddbClient;
        this.tableName = opts.tableName;
    }

    async listMembers(channel: string): Promise<ChatMember[]> {
        const out: ChatMember[] = [];
        let ExclusiveStartKey: Record<string, any> | undefined;
        do {
            const res = await this.ddbClient.send(new QueryCommand({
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

    async getMember(channel: string, userId: string): Promise<ChatMember | null> {
        const res = await this.ddbClient.send(new GetItemCommand({
            TableName: this.tableName,
            Key: { channel: { S: channel }, userId: { S: userId } },
        }));
        return res.Item ? fromItem(res.Item) : null;
    }

    async putMember(m: ChatMember): Promise<void> {
        const item: Record<string, any> = {
            channel: { S: m.channel },
            userId: { S: m.userId },
            role: { S: m.role },
            addedBy: { S: m.addedBy },
            addedAt: { S: m.addedAt },
        };
        if (m.historyFrom) item.historyFrom = { S: m.historyFrom };
        if (m.removedAt) item.removedAt = { S: m.removedAt };
        await this.ddbClient.send(new PutItemCommand({ TableName: this.tableName, Item: item }));
    }
}

function fromItem(item: Record<string, any>): ChatMember {
    return {
        channel: item.channel?.S ?? '',
        userId: item.userId?.S ?? '',
        role: item.role?.S === 'owner' ? 'owner' : 'member',
        addedBy: item.addedBy?.S ?? '',
        addedAt: item.addedAt?.S ?? '',
        historyFrom: item.historyFrom?.S ?? null,
        removedAt: item.removedAt?.S ?? null,
    };
}

export default DdbChatMembershipStore;
