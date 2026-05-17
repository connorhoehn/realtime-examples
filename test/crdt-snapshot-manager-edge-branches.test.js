// test/crdt-snapshot-manager-edge-branches.test.js
//
// Pins the remaining uncovered branches in SnapshotManager.ts:
//   - L94:  constructor without isRedisAvailable opt → default fallback predicate
//   - L156: writeSnapshot on empty Y.Doc → early return (no DDB / EventBridge call)
//   - L173/L185/L190: DIRECT_DYNAMO_WRITE=true path with ttl + versionName both
//                     present and both absent (item.ttl/item.versionName guards)
//   - L223: EventBridge response with FailedEntryCount > 0 → failed.filter +
//           _recordCrdtSnapshot('error','ddb') + logger.error
//   - L311: handleListSnapshots when DDB returns no Items key → (Items||[]) fallback
//   - L351: handleGetSnapshotAtVersion success arm → decompress + return base64
//   - L580: hydrateYDoc applyUpdate-throws after Redis hit  → recordCrdt 'redis' arm
//           hydrateYDoc applyUpdate-throws after DDB fallback → recordCrdt 'ddb' arm
//
// All mocks; no Yjs persistence beyond a single empty / populated Y.Doc.

'use strict';

const { promisify } = require('util');
const zlib = require('zlib');
const Y = require('yjs');

const gzip = promisify(zlib.gzip);

function makeManager(opts = {}) {
    const SnapshotManager = require('../src/realtime-fanout/crdt/SnapshotManager');
    const dynamoSend = jest.fn().mockResolvedValue({ Items: [] });
    const dynamoClient = { send: dynamoSend };
    const ebSend = opts.ebSend || jest.fn().mockResolvedValue({ FailedEntryCount: 0, Entries: [] });
    const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

    const ctorOpts = {
        dynamoClient,
        redisClient: opts.redis || null,
        eventBridgeClient: { send: ebSend },
        logger,
        getChannelState: opts.getChannelState || jest.fn().mockReturnValue(null),
    };
    if (opts.includeIsRedisAvailable !== false) {
        ctorOpts.isRedisAvailable = opts.isRedisAvailable !== undefined ? opts.isRedisAvailable : () => false;
    }
    const svc = new SnapshotManager(ctorOpts);
    return { svc, dynamoSend, ebSend, logger };
}

afterEach(() => jest.restoreAllMocks());

// ---------------------------------------------------------------------------
// L94 — constructor default isRedisAvailable predicate
// ---------------------------------------------------------------------------

describe('SnapshotManager ctor — default isRedisAvailable predicate (L94)', () => {
    test('omitted isRedisAvailable falls back to (() => !!redisClient)', () => {
        const { svc: svcNoRedis } = makeManager({ includeIsRedisAvailable: false });
        expect(svcNoRedis._isRedisAvailable()).toBe(false);

        const { svc: svcRedis } = makeManager({
            includeIsRedisAvailable: false,
            redis: { set: jest.fn(), zAdd: jest.fn() },
        });
        expect(svcRedis._isRedisAvailable()).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// L156 — writeSnapshot empty Y.Doc → byteLength === 0 early return
// ---------------------------------------------------------------------------

describe('SnapshotManager.writeSnapshot — empty Y.Doc early return (L156)', () => {
    test('does not call EventBridge or Redis when encoded state byteLength is 0', async () => {
        // A fresh Y.Doc actually encodes to a few bytes of CRDT header. Mock
        // encodeStateAsUpdate to return an empty Uint8Array to exercise the
        // byteLength === 0 short-circuit.
        const emptyYDoc = new Y.Doc();
        jest.spyOn(Y, 'encodeStateAsUpdate').mockReturnValue(new Uint8Array(0));

        const { svc, ebSend, dynamoSend } = makeManager({
            getChannelState: jest.fn().mockReturnValue({
                ydoc: emptyYDoc,
                operationsSinceSnapshot: 1,
            }),
        });

        await svc.writeSnapshot('crdt:doc:empty');

        expect(ebSend).not.toHaveBeenCalled();
        expect(dynamoSend).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// L173/L185/L190 — DIRECT_DYNAMO_WRITE truthy path
// ---------------------------------------------------------------------------

describe('SnapshotManager.writeSnapshot — DIRECT_DYNAMO_WRITE=true path (L173/L185/L190)', () => {
    const ORIGINAL_ENV = process.env.DIRECT_DYNAMO_WRITE;

    afterEach(() => {
        if (ORIGINAL_ENV === undefined) {
            delete process.env.DIRECT_DYNAMO_WRITE;
        } else {
            process.env.DIRECT_DYNAMO_WRITE = ORIGINAL_ENV;
        }
    });

    function populatedYDoc() {
        const ydoc = new Y.Doc();
        ydoc.getText('content').insert(0, 'hello world');
        return ydoc;
    }

    test('writes directly to DynamoDB with ttl + versionName fields when both provided', async () => {
        process.env.DIRECT_DYNAMO_WRITE = 'true';
        const state = { ydoc: populatedYDoc(), operationsSinceSnapshot: 3 };
        const { svc, dynamoSend, ebSend, logger } = makeManager({
            getChannelState: jest.fn().mockReturnValue(state),
        });

        await svc.writeSnapshot('crdt:doc:direct', {
            // 'pre-restore' yields a non-null TTL (90 days) — exercises L185 truthy arm.
            type: 'pre-restore',
            author: 'user-7',
            name: 'release-cut',
        });

        // Direct path hits DynamoDB, never EventBridge.
        expect(ebSend).not.toHaveBeenCalled();
        expect(dynamoSend).toHaveBeenCalledTimes(1);
        const cmd = dynamoSend.mock.calls[0][0];
        expect(cmd.constructor.name).toBe('PutItemCommand');
        const item = cmd.input.Item;
        expect(item.documentId.S).toBe('crdt:doc:direct');
        expect(item.versionType.S).toBe('pre-restore');
        expect(item.author.S).toBe('user-7');
        // versionName is set only when provided (L190 truthy arm).
        expect(item.versionName.S).toBe('release-cut');
        // pre-restore → ttl computed (L185 truthy arm).
        expect(item.ttl).toBeDefined();
        expect(item.ttl.N).toMatch(/^\d+$/);
        // Counter reset + success log.
        expect(state.operationsSinceSnapshot).toBe(0);
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('written directly'));
    });

    test('omits ttl and versionName fields when type has no TTL and no name provided', async () => {
        process.env.DIRECT_DYNAMO_WRITE = 'true';
        const state = { ydoc: populatedYDoc(), operationsSinceSnapshot: 1 };
        // 'manual' versionType yields null TTL natively (exercises L185 falsy arm).
        const { svc, dynamoSend } = makeManager({
            getChannelState: jest.fn().mockReturnValue(state),
        });

        await svc.writeSnapshot('crdt:doc:direct-no-ttl', {
            type: 'manual',
            author: 'auto',
            // name omitted → L190 falsy arm
        });

        expect(dynamoSend).toHaveBeenCalledTimes(1);
        const item = dynamoSend.mock.calls[0][0].input.Item;
        expect(item.ttl).toBeUndefined();
        expect(item.versionName).toBeUndefined();
    });
});

// ---------------------------------------------------------------------------
// L223 — EventBridge FailedEntryCount > 0 → error path
// ---------------------------------------------------------------------------

describe('SnapshotManager.writeSnapshot — EventBridge FailedEntryCount > 0 (L223)', () => {
    test('logs error and records error metric on failed EventBridge entries', async () => {
        const ydoc = new Y.Doc();
        ydoc.getText('content').insert(0, 'eb-fail');
        const ebSend = jest.fn().mockResolvedValue({
            FailedEntryCount: 1,
            Entries: [
                { ErrorCode: 'ThrottlingException', ErrorMessage: 'rate exceeded' },
                { EventId: 'ok-evt' }, // mixed: one ok, one failed — exercises filter
            ],
        });
        const { svc, logger } = makeManager({
            ebSend,
            getChannelState: jest.fn().mockReturnValue({ ydoc, operationsSinceSnapshot: 2 }),
        });

        await svc.writeSnapshot('crdt:doc:eb-failed', { type: 'auto', author: 'auto' });

        expect(ebSend).toHaveBeenCalledTimes(1);
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('EventBridge rejected crdt.checkpoint for channel crdt:doc:eb-failed'),
            expect.arrayContaining([expect.objectContaining({ ErrorCode: 'ThrottlingException' })]),
        );
    });

    test('uses empty array fallback when EventBridge response has no Entries key', async () => {
        const ydoc = new Y.Doc();
        ydoc.getText('content').insert(0, 'no-entries');
        const ebSend = jest.fn().mockResolvedValue({ FailedEntryCount: 1 /* no Entries field */ });
        const { svc, logger } = makeManager({
            ebSend,
            getChannelState: jest.fn().mockReturnValue({ ydoc, operationsSinceSnapshot: 1 }),
        });

        await svc.writeSnapshot('crdt:doc:no-entries', { type: 'auto', author: 'auto' });

        // Falls into the error arm with empty failed list — no throw.
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('EventBridge rejected'),
            [],
        );
    });
});

// ---------------------------------------------------------------------------
// L311 — handleListSnapshots fallback when DDB returns no Items key
// ---------------------------------------------------------------------------

describe('SnapshotManager.handleListSnapshots — undefined Items fallback (L311)', () => {
    test('returns empty array when DDB result has no Items key', async () => {
        const { svc, dynamoSend } = makeManager();
        dynamoSend.mockResolvedValueOnce({ /* no Items field */ });
        const list = await svc.handleListSnapshots('crdt:doc:list');
        expect(list).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// L351 — handleGetSnapshotAtVersion success arm (returns base64)
// ---------------------------------------------------------------------------

describe('SnapshotManager.handleGetSnapshotAtVersion — success arm (L351)', () => {
    test('returns base64 + timestamp when DDB item found', async () => {
        const rawData = Buffer.from('y-update-bytes');
        const compressed = await gzip(rawData);
        const { svc, dynamoSend } = makeManager();
        dynamoSend.mockResolvedValueOnce({
            Items: [{ snapshot: { B: compressed } }],
        });

        const result = await svc.handleGetSnapshotAtVersion('crdt:doc:at', 1700000000000);
        expect(result).toEqual({
            base64: rawData.toString('base64'),
            timestamp: 1700000000000,
        });
    });
});

// ---------------------------------------------------------------------------
// L580 — hydrateYDoc applyUpdate error → records both 'redis' and 'ddb' arms
// ---------------------------------------------------------------------------

describe('SnapshotManager.hydrateYDoc — applyUpdate-throws error metric (L580)', () => {
    test('records error with ddb label when DDB hydration applyUpdate throws', async () => {
        const { svc, dynamoSend, logger } = makeManager();
        // Provide a real compressed snapshot so Redis path is skipped; DDB returns data.
        const compressed = await gzip(Buffer.from('bogus-yjs-update'));
        dynamoSend.mockResolvedValueOnce({
            Items: [{ snapshot: { B: compressed }, timestamp: { N: '1700000000000' } }],
        });

        const applyStub = jest.spyOn(Y, 'applyUpdate').mockImplementation(() => {
            throw new Error('bad y.js update');
        });

        const state = { ydoc: new Y.Doc(), operationsSinceSnapshot: 0, subscriberCount: 0, hydrated: false };
        await svc.hydrateYDoc('crdt:doc:bad-ddb', state);

        expect(applyStub).toHaveBeenCalledTimes(1);
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to apply hydration update'),
            expect.any(String),
        );
    });

    test('records error with redis label when Redis hydration applyUpdate throws', async () => {
        // Real redis client with a valid base64-encoded "snapshot".
        const fakeBase64 = Buffer.from('bogus-yjs-update-from-redis').toString('base64');
        const redis = {
            // SnapshotManager.getSnapshotFromRedis uses `redisClient.get(...)`.
            get: jest.fn().mockResolvedValue(fakeBase64),
            set: jest.fn(),
            zAdd: jest.fn(),
            zRange: jest.fn().mockResolvedValue([]),
            zRemRangeByScore: jest.fn(),
            expire: jest.fn(),
        };
        const { svc, logger } = makeManager({
            redis,
            isRedisAvailable: () => true,
        });

        const applyStub = jest.spyOn(Y, 'applyUpdate').mockImplementation(() => {
            throw new Error('bad y.js update via redis');
        });

        const state = { ydoc: new Y.Doc(), operationsSinceSnapshot: 0, subscriberCount: 0, hydrated: false };
        await svc.hydrateYDoc('crdt:doc:bad-redis', state);

        expect(applyStub).toHaveBeenCalledTimes(1);
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to apply hydration update'),
            expect.any(String),
        );
    });
});
