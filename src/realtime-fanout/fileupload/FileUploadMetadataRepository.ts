// src/realtime-fanout/fileupload/FileUploadMetadataRepository.ts
//
// DDB metadata table for the gateway-native file-upload service.
//
// Table: file-uploads
//   PK: uploadId (S)
//
// One row per upload. The row is created on `request-upload` (status
// 'pending'), flipped to 'uploaded' when the HTTP PUT lands the bytes,
// 'completed' when the client posts `complete` and the channel broadcast
// goes out, or 'cancelled'/'failed' on the respective lifecycle events.
// The GET /api/uploads/:id download route reads this row for the stored
// content-type + filename so the blob streams back with correct headers.
//
// HARD RULE (operator): DDB-local is the substrate; @aws-sdk/client-dynamodb
// is allowed here (it's the local-dev NoSQL store, NOT a cloud blob SDK).
// The bytes live on the filesystem (see FileBlobStore) — never in DDB.
//
// TTL: rows carry a `ttl` epoch-seconds attribute (30 days) so abandoned
// unfinished rows self-expire. Completed document assets do not expire. The blob GC for
// the filesystem side is a future concern (noted in the service).

import {
    PutItemCommand,
    GetItemCommand,
    UpdateItemCommand,
    DynamoDBClient,
    AttributeValue,
} from '@aws-sdk/client-dynamodb';
import { createDynamoClient } from '../../utils/dynamo-client';
import { tableName } from '../../lib/ddb-table-name';

const TABLE = (): string => tableName(process.env.FILEUPLOAD_TABLE || 'file-uploads');

/** 30 days — abandoned uploads self-expire; completed document assets persist. */
const TTL_SECONDS = 30 * 24 * 60 * 60;

export type FileUploadStatus =
    | 'pending'    // request-upload received, URL issued, bytes not yet PUT
    | 'uploaded'   // HTTP PUT landed the bytes
    | 'completed'  // client posted complete; channel broadcast emitted
    | 'cancelled'  // client cancelled
    | 'failed';    // server-side failure

export interface FileUploadRow {
    uploadId: string;       // SERVER-minted unguessable token (storage key)
    /**
     * Client-supplied correlation id from the request-upload frame. The
     * useFileUpload hook keys its in-flight upload state (urlWaiters / patch)
     * by THIS id, so every push frame back to the hook must echo it as `id`.
     * Decoupled from `uploadId` (the storage key) by the server-mint fix:
     * the client no longer controls the storage key, only this correlation id.
     */
    correlationId?: string;
    channel: string;
    uploader: string;       // authed userId (or 'anonymous' under SKIP_AUTH)
    filename: string;
    size: number;           // declared size on request; actual byte count after PUT
    status: FileUploadStatus;
    contentType?: string;
    createdAt: string;      // ISO-8601
    updatedAt?: string;     // ISO-8601
    metadata?: Record<string, unknown>;
}

function s(v: string): AttributeValue { return { S: v }; }
function n(v: number): AttributeValue { return { N: String(v) }; }

export class FileUploadMetadataRepository {
    private client: DynamoDBClient;

    constructor(client?: DynamoDBClient) {
        this.client = client ?? createDynamoClient();
    }

    /** Create the initial 'pending' row on request-upload. */
    async create(row: Omit<FileUploadRow, 'createdAt'> & { createdAt?: string }): Promise<void> {
        const createdAt = row.createdAt || new Date().toISOString();
        const ttl = Math.floor(Date.now() / 1000) + TTL_SECONDS;
        const item: Record<string, AttributeValue> = {
            uploadId: s(row.uploadId),
            channel: s(row.channel),
            uploader: s(row.uploader),
            filename: s(row.filename),
            size: n(row.size),
            status: s(row.status),
            createdAt: s(createdAt),
            ...(row.status === 'completed' ? {} : { ttl: n(ttl) }),
        };
        if (row.correlationId) item.correlationId = s(row.correlationId);
        if (row.contentType) item.contentType = s(row.contentType);
        if (row.metadata && Object.keys(row.metadata).length > 0) {
            item.metadata = s(JSON.stringify(row.metadata));
        }
        await this.client.send(new PutItemCommand({ TableName: TABLE(), Item: item }));
    }

    /** Read a row by uploadId, or null if absent. */
    async get(uploadId: string): Promise<FileUploadRow | null> {
        const out = await this.client.send(new GetItemCommand({
            TableName: TABLE(),
            Key: { uploadId: s(uploadId) },
        }));
        if (!out.Item) return null;
        // Repair existing completed rows before DynamoDB TTL can remove the
        // only metadata needed to serve a durable document image. Conditional
        // removal cannot resurrect a deleted row or change its lifecycle.
        if (out.Item.status?.S === 'completed' && out.Item.ttl) {
            await this.client.send(new UpdateItemCommand({
                TableName: TABLE(), Key: { uploadId: s(uploadId) },
                UpdateExpression: 'REMOVE #ttl',
                ConditionExpression: 'attribute_exists(uploadId) AND #status = :completed',
                ExpressionAttributeNames: { '#ttl': 'ttl', '#status': 'status' },
                ExpressionAttributeValues: { ':completed': s('completed') },
            }));
        }
        return this.unmarshal(out.Item);
    }

    /**
     * Flip status (+ optional actual size / contentType) on an existing row.
     * Used for the uploaded → completed/cancelled/failed transitions.
     */
    async updateStatus(
        uploadId: string,
        status: FileUploadStatus,
        patch: { size?: number; contentType?: string } = {},
    ): Promise<void> {
        const names: Record<string, string> = { '#s': 'status', '#u': 'updatedAt' };
        const values: Record<string, AttributeValue> = {
            ':s': s(status),
            ':u': s(new Date().toISOString()),
        };
        let expr = 'SET #s = :s, #u = :u';
        if (typeof patch.size === 'number') {
            names['#sz'] = 'size';
            values[':sz'] = n(patch.size);
            expr += ', #sz = :sz';
        }
        if (patch.contentType) {
            names['#ct'] = 'contentType';
            values[':ct'] = s(patch.contentType);
            expr += ', #ct = :ct';
        }
        if (status === 'completed') {
            names['#ttl'] = 'ttl';
            expr += ' REMOVE #ttl';
        }
        await this.client.send(new UpdateItemCommand({
            TableName: TABLE(),
            Key: { uploadId: s(uploadId) },
            ConditionExpression: 'attribute_exists(uploadId)',
            UpdateExpression: expr,
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values,
        }));
    }

    private unmarshal(item: Record<string, AttributeValue>): FileUploadRow {
        let metadata: Record<string, unknown> | undefined;
        const rawMeta = item.metadata?.S;
        if (rawMeta) {
            try { metadata = JSON.parse(rawMeta); } catch { metadata = undefined; }
        }
        return {
            uploadId: item.uploadId?.S ?? '',
            ...(item.correlationId?.S ? { correlationId: item.correlationId.S } : {}),
            channel: item.channel?.S ?? '',
            uploader: item.uploader?.S ?? '',
            filename: item.filename?.S ?? '',
            size: item.size?.N ? Number(item.size.N) : 0,
            status: (item.status?.S as FileUploadStatus) ?? 'pending',
            ...(item.contentType?.S ? { contentType: item.contentType.S } : {}),
            createdAt: item.createdAt?.S ?? '',
            ...(item.updatedAt?.S ? { updatedAt: item.updatedAt.S } : {}),
            ...(metadata ? { metadata } : {}),
        };
    }
}
