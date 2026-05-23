// src/realtime-fanout/call/CallSessionBindingRepository.ts
//
// DDB persistence for the gateway-side mapping between callId (the
// signaling-layer identifier in CallService) and the LVS sessionId /
// channelArn / lobbyName tuple owned by platform-api + LVS.
//
// Table: call-session-bindings
//   PK: callId (S)
//   SK: sessionId (S)    — usually only one per callId; SK lets us add
//                          rebinds (e.g. session re-created on findOrCreate)
//                          without overwriting history.
//
// Why this exists: LVS records are keyed by `channelArn` (no callId in
// the recording metadata). When `recording.completed` fires, the
// platform-api webhook handler needs to resolve back to callId so it
// can persist a Recording row scoped to the participants of THIS call.
// The reverse path is: arn → (platform-api VideoSession lookup by
// lobbyName) → sessionId → (this table) → callId.
//
// Schema must be created via scripts/setup-dynamodb.sh — see the helper
// at the bottom for the AWS CLI snippet.

import {
    PutItemCommand,
    QueryCommand,
    GetItemCommand,
    DynamoDBClient,
    AttributeValue,
} from '@aws-sdk/client-dynamodb';
import { createDynamoClient } from '../../utils/dynamo-client';
import { tableName } from '../../lib/ddb-table-name';
import { marshallItem, unmarshallItem } from '../../sync/writeback-event-repository';

const TABLE = () => tableName('call-session-bindings');

// TTL window — the binding is only useful for a call's lifetime + a
// short grace period for the webhook to fire. 7 days is generous; the
// recording row itself lives 30 days under its own table.
const TTL_SECONDS = 7 * 24 * 60 * 60;

export interface CallSessionBinding {
    callId: string;
    sessionId: string;
    channelArn?: string;
    lobbyName: string;
    participants: Array<{ userId: string; displayName?: string }>;
    callerId: string;
    createdAt: string; // ISO
}

export class CallSessionBindingRepository {
    private client: DynamoDBClient;

    constructor(client?: DynamoDBClient) {
        this.client = client ?? createDynamoClient();
    }

    /**
     * Idempotent write. If the same (callId, sessionId) pair lands
     * twice (e.g. CallService gets a duplicate `accepted` from a
     * multi-tab callee), we just overwrite the row with the latest
     * participants snapshot — there's no merge semantics; the latest
     * `accepted` wins, which matches how the gateway treats it.
     */
    async put(binding: CallSessionBinding): Promise<void> {
        const ttl = Math.floor(Date.now() / 1000) + TTL_SECONDS;
        await this.client.send(
            new PutItemCommand({
                TableName: TABLE(),
                Item: marshallItem({ ...binding, ttl }),
            }),
        );
    }

    /**
     * Look up bindings by callId (the gateway-side identifier). Returns
     * all sessions ever bound to this callId (usually 1, sometimes 2
     * if findOrCreate spun a fresh session after a stale one).
     */
    async getByCallId(callId: string): Promise<CallSessionBinding[]> {
        const out = await this.client.send(
            new QueryCommand({
                TableName: TABLE(),
                KeyConditionExpression: 'callId = :c',
                ExpressionAttributeValues: { ':c': { S: callId } },
            }),
        );
        return (out.Items ?? []).map(this.unmarshal);
    }

    /**
     * Look up by sessionId via GSI `sessionId-index`. This is the path
     * the recording-completed webhook uses: it has the channelArn,
     * platform-api maps that to sessionId, then we map sessionId → callId.
     */
    async findBySessionId(sessionId: string): Promise<CallSessionBinding | null> {
        const out = await this.client.send(
            new QueryCommand({
                TableName: TABLE(),
                IndexName: 'sessionId-index',
                KeyConditionExpression: 'sessionId = :s',
                ExpressionAttributeValues: { ':s': { S: sessionId } },
                Limit: 1,
            }),
        );
        const item = (out.Items ?? [])[0];
        return item ? this.unmarshal(item) : null;
    }

    /**
     * Look up the latest binding for a given lobbyName via GSI
     * `lobbyName-index`. Platform-api's recording webhook uses this:
     * the VideoSession carries lobbyName, and we resolve to callId.
     */
    async findLatestByLobbyName(lobbyName: string): Promise<CallSessionBinding | null> {
        const out = await this.client.send(
            new QueryCommand({
                TableName: TABLE(),
                IndexName: 'lobbyName-index',
                KeyConditionExpression: 'lobbyName = :l',
                ExpressionAttributeValues: { ':l': { S: lobbyName } },
                Limit: 1,
                ScanIndexForward: false, // newest first by SK (createdAt-encoded)
            }),
        );
        const item = (out.Items ?? [])[0];
        return item ? this.unmarshal(item) : null;
    }

    /** Direct GetItem when both keys are known — cheaper than Query. */
    async get(callId: string, sessionId: string): Promise<CallSessionBinding | null> {
        const out = await this.client.send(
            new GetItemCommand({
                TableName: TABLE(),
                Key: { callId: { S: callId }, sessionId: { S: sessionId } },
            }),
        );
        return out.Item ? this.unmarshal(out.Item) : null;
    }

    private unmarshal = (item: Record<string, AttributeValue>): CallSessionBinding => {
        const o = (unmarshallItem(item) ?? {}) as Record<string, unknown>;
        return {
            callId: (o.callId as string) ?? '',
            sessionId: (o.sessionId as string) ?? '',
            channelArn: o.channelArn as string | undefined,
            lobbyName: (o.lobbyName as string) ?? '',
            participants: (o.participants as CallSessionBinding['participants']) ?? [],
            callerId: (o.callerId as string) ?? '',
            createdAt: (o.createdAt as string) ?? '',
        };
    };
}

/**
 * Schema for scripts/setup-dynamodb.sh:
 *
 *   aws dynamodb create-table \
 *     --table-name ${DDB_TABLE_PREFIX}call-session-bindings \
 *     --attribute-definitions \
 *       AttributeName=callId,AttributeType=S \
 *       AttributeName=sessionId,AttributeType=S \
 *     --key-schema \
 *       AttributeName=callId,KeyType=HASH \
 *       AttributeName=sessionId,KeyType=RANGE \
 *     --global-secondary-indexes \
 *       'IndexName=sessionId-index,KeySchema=[{AttributeName=sessionId,KeyType=HASH}],
 *        Projection={ProjectionType=ALL}' \
 *       'IndexName=lobbyName-index,KeySchema=[{AttributeName=lobbyName,KeyType=HASH},{AttributeName=createdAt,KeyType=RANGE}],
 *        Projection={ProjectionType=ALL}' \
 *     --attribute-definitions \
 *       AttributeName=callId,AttributeType=S \
 *       AttributeName=sessionId,AttributeType=S \
 *       AttributeName=lobbyName,AttributeType=S \
 *       AttributeName=createdAt,AttributeType=S \
 *     --billing-mode PAY_PER_REQUEST
 *
 *   aws dynamodb update-time-to-live \
 *     --table-name ${DDB_TABLE_PREFIX}call-session-bindings \
 *     --time-to-live-specification "Enabled=true, AttributeName=ttl"
 */
