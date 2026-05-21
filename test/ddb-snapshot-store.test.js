// test/ddb-snapshot-store.test.js
//
// Unit tests for DdbSnapshotStore — the DDB adapter for CRDT snapshot storage.
//
// Uses a mock ddbClient.send() so no real AWS credentials are needed.
// Covers:
//   - putSnapshot: builds correct DDB item (documentId, timestamp, versionType,
//     author, sizeBytes, TTL) + optional versionName
//   - putSnapshot: TTL is ~30 days from now
//   - getLatestSnapshot: returns null when no items
//   - getLatestSnapshot: parses snapshot bytes, timestamp, versionName
//   - getLatestSnapshot: handles missing versionName (returns undefined)
//   - listVersions: maps DDB rows to VersionMeta, respects limit
//   - getVersion: returns null when no items, returns Buffer on hit

'use strict';

const { DdbSnapshotStore } = require('../src/realtime-fanout/crdt/adapters/DdbSnapshotStore');

// ---------------------------------------------------------------------------
// Mock DDB client builder
// ---------------------------------------------------------------------------

function makeDdb(responses = {}) {
    const calls = [];
    return {
        _calls: calls,
        send: jest.fn(async (command) => {
            calls.push(command);
            const name = command.constructor.name;
            if (name in responses) {
                const r = responses[name];
                if (typeof r === 'function') return r(command);
                return r;
            }
            return {};
        }),
    };
}

// ---------------------------------------------------------------------------
// putSnapshot
// ---------------------------------------------------------------------------

describe('DdbSnapshotStore.putSnapshot', () => {
    test('sends a PutItemCommand with correct key shape', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        const bytes = Buffer.from([1, 2, 3]);
        await store.putSnapshot('ch-1', bytes, { timestamp: 1716000000000 });

        expect(ddb.send).toHaveBeenCalledTimes(1);
        const cmd = ddb._calls[0];
        const item = cmd.input.Item;
        expect(item.documentId.S).toBe('ch-1');
        expect(item.timestamp.N).toBe('1716000000000');
        expect(item.versionType.S).toBe('auto');
        expect(item.author.S).toBe('auto');
        expect(item.sizeBytes.N).toBe(String(bytes.length));
        // snapshot bytes are passed through
        expect(Buffer.from(item.snapshot.B)).toEqual(bytes);
    });

    test('sets TTL approximately 30 days from now', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        const before = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
        await store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: Date.now() });
        const after = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;

        const item = ddb._calls[0].input.Item;
        const ttl = parseInt(item.ttl.N, 10);
        expect(ttl).toBeGreaterThanOrEqual(before - 1);
        expect(ttl).toBeLessThanOrEqual(after + 1);
    });

    test('includes versionName when provided', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        await store.putSnapshot('ch-1', Buffer.from([0]), {
            timestamp: 1000,
            versionName: 'before-deploy',
        });
        const item = ddb._calls[0].input.Item;
        expect(item.versionName.S).toBe('before-deploy');
    });

    test('omits versionName when not provided', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        await store.putSnapshot('ch-1', Buffer.from([0]), { timestamp: 1000 });
        const item = ddb._calls[0].input.Item;
        expect(item.versionName).toBeUndefined();
    });
});

// ---------------------------------------------------------------------------
// getLatestSnapshot
// ---------------------------------------------------------------------------

describe('DdbSnapshotStore.getLatestSnapshot', () => {
    test('returns null when no items exist', async () => {
        const ddb = makeDdb({ QueryCommand: { Items: [] } });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        expect(await store.getLatestSnapshot('ch-empty')).toBeNull();
    });

    test('returns null when Items is undefined', async () => {
        const ddb = makeDdb({ QueryCommand: {} });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        expect(await store.getLatestSnapshot('ch-empty')).toBeNull();
    });

    test('returns Buffer bytes and timestamp from the latest row', async () => {
        const rawBytes = Buffer.from([10, 20, 30, 40]);
        const ddb = makeDdb({
            QueryCommand: {
                Items: [{
                    snapshot: { B: rawBytes },
                    timestamp: { N: '1716000000000' },
                }],
            },
        });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        const result = await store.getLatestSnapshot('ch-1');
        expect(result).not.toBeNull();
        expect(result.bytes).toEqual(rawBytes);
        expect(result.timestamp).toBe(1716000000000);
        expect(result.versionName).toBeUndefined();
    });

    test('returns versionName when present in the row', async () => {
        const ddb = makeDdb({
            QueryCommand: {
                Items: [{
                    snapshot: { B: Buffer.from([1]) },
                    timestamp: { N: '1000' },
                    versionName: { S: 'v2' },
                }],
            },
        });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        const result = await store.getLatestSnapshot('ch-1');
        expect(result.versionName).toBe('v2');
    });

    test('queries with ScanIndexForward=false and Limit=1', async () => {
        const ddb = makeDdb({ QueryCommand: { Items: [] } });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        await store.getLatestSnapshot('ch-1');
        const cmd = ddb._calls[0];
        expect(cmd.input.ScanIndexForward).toBe(false);
        expect(cmd.input.Limit).toBe(1);
    });
});

// ---------------------------------------------------------------------------
// listVersions
// ---------------------------------------------------------------------------

describe('DdbSnapshotStore.listVersions', () => {
    test('returns empty array when no items', async () => {
        const ddb = makeDdb({ QueryCommand: { Items: [] } });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        expect(await store.listVersions('ch-1', 5)).toEqual([]);
    });

    test('maps DDB rows to VersionMeta with channelId, timestamp, size', async () => {
        const ddb = makeDdb({
            QueryCommand: {
                Items: [
                    { timestamp: { N: '2000' }, sizeBytes: { N: '512' } },
                    { timestamp: { N: '1000' }, versionName: { S: 'v1' }, sizeBytes: { N: '256' } },
                ],
            },
        });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        const versions = await store.listVersions('ch-1', 2);
        expect(versions).toHaveLength(2);
        expect(versions[0].channelId).toBe('ch-1');
        expect(versions[0].timestamp).toBe(2000);
        expect(versions[0].size).toBe(512);
        expect(versions[0].versionName).toBeUndefined();
        expect(versions[1].versionName).toBe('v1');
    });

    test('passes limit to the DDB query', async () => {
        const ddb = makeDdb({ QueryCommand: { Items: [] } });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        await store.listVersions('ch-1', 10);
        expect(ddb._calls[0].input.Limit).toBe(10);
    });

    test('handles missing sizeBytes gracefully (defaults to 0)', async () => {
        const ddb = makeDdb({
            QueryCommand: { Items: [{ timestamp: { N: '1000' } }] },
        });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        const [v] = await store.listVersions('ch-1', 1);
        expect(v.size).toBe(0);
    });
});

// ---------------------------------------------------------------------------
// getVersion
// ---------------------------------------------------------------------------

describe('DdbSnapshotStore.getVersion', () => {
    test('returns null when no items match the timestamp', async () => {
        const ddb = makeDdb({ QueryCommand: { Items: [] } });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        expect(await store.getVersion('ch-1', 9999)).toBeNull();
    });

    test('returns Buffer for matched timestamp', async () => {
        const rawBytes = Buffer.from([5, 6, 7]);
        const ddb = makeDdb({
            QueryCommand: {
                Items: [{ snapshot: { B: rawBytes } }],
            },
        });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        const result = await store.getVersion('ch-1', 1716000000000);
        expect(result).toEqual(rawBytes);
    });

    test('passes timestamp as string in ExpressionAttributeValues', async () => {
        const ddb = makeDdb({ QueryCommand: { Items: [] } });
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: 'snaps' });
        await store.getVersion('ch-1', 42000);
        const attrs = ddb._calls[0].input.ExpressionAttributeValues;
        expect(attrs[':ts'].N).toBe('42000');
    });
});
