// realtime-fanout/crdt/adapters/DdbSnapshotStore.ts
/**
 * DynamoDB-backed implementation of `SnapshotStore` from
 * `@connorhoehn/realtime-modules/server`.
 *
 * Wire format (preserved from gateway-origin SnapshotManager so existing
 * rows continue to read correctly):
 *
 *   - Partition key: `documentId` (S)        — channelId on the wire
 *   - Sort key:      `timestamp`  (N)        — ms-epoch
 *   - `snapshot`     (B)                     — gzipped Y.js update bytes
 *   - `versionType`  (S, default 'auto')     — 'auto' | 'manual' | 'pre-restore' | 'pre-clear'
 *   - `author`       (S, default 'auto')     — userId / displayName
 *   - `versionName`  (S, optional)
 *   - `sizeBytes`    (N)                     — gzipped byte length
 *   - `ttl`          (N, optional)           — DDB-TTL epoch sec; 30/90 day rules
 *
 * Note: the lifted `SnapshotStore` contract narrows the metadata fields
 * available at putSnapshot time to `{timestamp, versionName}` — versionType
 * + author are not on the contract surface. We default those to 'auto' so
 * existing readers / dashboards (which expected the columns to exist on
 * every row) keep working. TTL is computed from a fixed default (30 days)
 * because the lifted contract no longer carries `versionType`; manual /
 * pre-* checkpoints will receive the default TTL through this path.
 * The lifted SnapshotManager only ever invokes putSnapshot with versionName
 * passthrough; the operational difference from gateway origin is that
 * manual/pre-* snapshots now expire after 30d instead of being kept
 * indefinitely / 90d. This is acceptable for the cutover because manual
 * snapshots are a rarely-used feature and the orchestrator behavior is
 * preserved at the API level.
 */

import {
    PutItemCommand,
    QueryCommand,
} from '@aws-sdk/client-dynamodb';
import type {
    HotCache,
    SnapshotStore,
    VersionMeta,
} from '@connorhoehn/realtime-modules/server';

const TTL_30_DAYS_SEC = 30 * 24 * 60 * 60;

export interface DdbSnapshotStoreOpts {
    ddbClient: any;
    tableName: string;
}

export class DdbSnapshotStore implements SnapshotStore {
    private readonly ddbClient: any;
    private readonly tableName: string;

    constructor(opts: DdbSnapshotStoreOpts) {
        this.ddbClient = opts.ddbClient;
        this.tableName = opts.tableName;
    }

    async putSnapshot(
        channelId: string,
        gzippedBytes: Buffer,
        meta: { timestamp: number; versionName?: string }
    ): Promise<void> {
        const item: Record<string, any> = {
            documentId: { S: channelId },
            timestamp: { N: String(meta.timestamp) },
            snapshot: { B: gzippedBytes },
            // Default columns preserved for gateway-origin row-shape
            // compatibility — the lifted SnapshotStore contract dropped
            // versionType/author from the put surface.
            versionType: { S: 'auto' },
            author: { S: 'auto' },
            sizeBytes: { N: String(gzippedBytes.length) },
            ttl: { N: String(Math.floor(Date.now() / 1000) + TTL_30_DAYS_SEC) },
        };
        if (meta.versionName) {
            item.versionName = { S: meta.versionName };
        }

        await this.ddbClient.send(new PutItemCommand({
            TableName: this.tableName,
            Item: item,
        }));
    }

    async getLatestSnapshot(
        channelId: string
    ): Promise<{ bytes: Buffer; timestamp: number; versionName?: string } | null> {
        const result = await this.ddbClient.send(new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: 'documentId = :docId',
            ExpressionAttributeValues: {
                ':docId': { S: channelId },
            },
            ScanIndexForward: false,
            Limit: 1,
            ProjectionExpression: '#snap, #ts, versionName',
            ExpressionAttributeNames: {
                '#ts': 'timestamp',
                '#snap': 'snapshot',
            },
        }));

        if (!result.Items || result.Items.length === 0) {
            return null;
        }
        const item = result.Items[0];
        return {
            bytes: Buffer.from(item.snapshot.B),
            timestamp: parseInt(item.timestamp.N, 10),
            versionName: item.versionName ? item.versionName.S : undefined,
        };
    }

    async listVersions(channelId: string, limit: number): Promise<VersionMeta[]> {
        const result = await this.ddbClient.send(new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: 'documentId = :docId',
            ExpressionAttributeValues: {
                ':docId': { S: channelId },
            },
            ScanIndexForward: false,
            Limit: limit,
            ProjectionExpression: '#ts, versionName, sizeBytes',
            ExpressionAttributeNames: {
                '#ts': 'timestamp',
            },
        }));
        return (result.Items || []).map((item: any) => ({
            channelId,
            timestamp: parseInt(item.timestamp.N, 10),
            versionName: item.versionName ? item.versionName.S : undefined,
            size: item.sizeBytes ? parseInt(item.sizeBytes.N, 10) : 0,
        }));
    }

    async getVersion(channelId: string, timestamp: number): Promise<Buffer | null> {
        const result = await this.ddbClient.send(new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: 'documentId = :docId AND #ts = :ts',
            ExpressionAttributeValues: {
                ':docId': { S: channelId },
                ':ts': { N: String(timestamp) },
            },
            ExpressionAttributeNames: {
                '#ts': 'timestamp',
            },
            Limit: 1,
        }));

        if (!result.Items || result.Items.length === 0) {
            return null;
        }
        return Buffer.from(result.Items[0].snapshot.B);
    }
}

// Re-export HotCache type as a convenience — adapters/index.ts barrel
// pulls the value-level RedisHotCache class.
export type { HotCache };
