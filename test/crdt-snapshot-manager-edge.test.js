// test/crdt-snapshot-manager-edge.test.js
//
// Pins uncovered paths in SnapshotManager.ts:
//   - L271-279: retrieveLatestSnapshot — DynamoDB returns item → gunzip + return
//   - L450-463: handleSaveVersion — state with ydoc → writeSnapshot + metadata
//   - L475: writePeriodicSnapshots — pending ops → writeSnapshot called
//   - L530: flushAndClearTimers — writeSnapshot throws → error logged
//   - L556: hydrateYDoc — getSnapshotFromRedis throws → fallback to DynamoDB
//   - L563-566: hydrateYDoc — DynamoDB returns data → base64 extracted
//   - L567-568: hydrateYDoc — retrieveLatestSnapshot throws → no base64
//   - L573-578: hydrateYDoc — Y.applyUpdate succeeds on valid state
//   - L609-612: handleClearDocument — missing channel → sendError
//   - L616-618: handleClearDocument — no state for channel → sendError
//   - L622-653: handleClearDocument — happy path: checkpoint + replace + writeSnapshot

'use strict';

const { promisify } = require('util');
const zlib = require('zlib');
const Y = require('yjs');
const SnapshotManager = require('../src/realtime-fanout/crdt/SnapshotManager');

const gzip = promisify(zlib.gzip);

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeManager(opts = {}) {
    const dynamoSend = jest.fn().mockResolvedValue({ Items: [] });
    const dynamoClient = { send: dynamoSend };
    const getChannelState = opts.getChannelState || jest.fn().mockReturnValue(null);
    const svc = new SnapshotManager({
        dynamoClient,
        redisClient: opts.redis || null,
        eventBridgeClient: { send: jest.fn().mockResolvedValue({ FailedEntryCount: 0, Entries: [] }) },
        logger: new NoopLogger(),
        getChannelState,
        isRedisAvailable: opts.isRedisAvailable !== undefined ? opts.isRedisAvailable : () => false,
    });
    return { svc, dynamoSend, getChannelState };
}

afterEach(() => jest.restoreAllMocks());

// ---------------------------------------------------------------------------
// retrieveLatestSnapshot — DynamoDB returns item with compressed snapshot (L271-279)
// ---------------------------------------------------------------------------

describe('SnapshotManager — retrieveLatestSnapshot with DynamoDB data (L271-279)', () => {
    test('decompresses gzip snapshot and returns base64 + timestamp', async () => {
        const { svc, dynamoSend } = makeManager();
        const rawData = Buffer.from('snapshot-state-bytes');
        const compressed = await gzip(rawData);

        dynamoSend.mockResolvedValue({
            Items: [{ snapshot: { B: compressed }, timestamp: { N: '1700000000000' } }],
        });

        const result = await svc.retrieveLatestSnapshot('doc:room-1');
        expect(result.data).toBe(rawData.toString('base64'));
        expect(result.timestamp).toBe(1700000000000);
    });
});

// ---------------------------------------------------------------------------
// handleSaveVersion — state + ydoc exist → success path (L450-463)
// ---------------------------------------------------------------------------

describe('SnapshotManager — handleSaveVersion happy path (L450-463)', () => {
    test('calls writeSnapshot and returns name/author/timestamp', async () => {
        const ydoc = new Y.Doc();
        const { svc } = makeManager({ getChannelState: jest.fn().mockReturnValue({ ydoc, operationsSinceSnapshot: 0 }) });
        jest.spyOn(svc, 'writeSnapshot').mockResolvedValue(undefined);

        const result = await svc.handleSaveVersion('doc:room-1', ' v2 ', 'user-42');

        expect(svc.writeSnapshot).toHaveBeenCalledWith('doc:room-1', expect.objectContaining({ type: 'manual', author: 'user-42', name: 'v2' }));
        expect(result).toMatchObject({ name: 'v2', author: 'user-42' });
        expect(typeof result.timestamp).toBe('number');
    });

    test('uses unknown as author when userId omitted', async () => {
        const ydoc = new Y.Doc();
        const { svc } = makeManager({ getChannelState: jest.fn().mockReturnValue({ ydoc, operationsSinceSnapshot: 0 }) });
        jest.spyOn(svc, 'writeSnapshot').mockResolvedValue(undefined);

        const result = await svc.handleSaveVersion('doc:room-1', 'v1');
        expect(result.author).toBe('unknown');
    });
});

// ---------------------------------------------------------------------------
// writePeriodicSnapshots — pending ops path (L475)
// ---------------------------------------------------------------------------

describe('SnapshotManager — writePeriodicSnapshots pending ops (L475)', () => {
    test('calls writeSnapshot for channels with operationsSinceSnapshot > 0', async () => {
        const { svc } = makeManager();
        const spy = jest.spyOn(svc, 'writeSnapshot').mockResolvedValue(undefined);
        const channelStates = new Map([
            ['doc:a', { ydoc: new Y.Doc(), operationsSinceSnapshot: 3 }],
            ['doc:b', { ydoc: new Y.Doc(), operationsSinceSnapshot: 0 }], // skipped
        ]);

        await svc.writePeriodicSnapshots(channelStates);

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenCalledWith('doc:a');
    });
});

// ---------------------------------------------------------------------------
// flushAndClearTimers — writeSnapshot throws → error logged, no crash (L530)
// ---------------------------------------------------------------------------

describe('SnapshotManager — flushAndClearTimers writeSnapshot catch (L530)', () => {
    test('catches writeSnapshot error and continues', async () => {
        const { svc } = makeManager();
        jest.spyOn(svc, 'writeSnapshot').mockRejectedValue(new Error('ddb unavailable'));

        const timer = setTimeout(() => {}, 999999);
        svc.snapshotDebounceTimers.set('doc:x', timer);
        const channelStates = new Map([
            ['doc:x', { ydoc: new Y.Doc(), operationsSinceSnapshot: 2 }],
        ]);

        await expect(svc.flushAndClearTimers(channelStates)).resolves.not.toThrow();
        clearTimeout(timer);
    });
});

// ---------------------------------------------------------------------------
// hydrateYDoc — Redis throws, DynamoDB fallbacks, and applyUpdate success (L556-578)
// ---------------------------------------------------------------------------

describe('SnapshotManager — hydrateYDoc Redis + DynamoDB paths', () => {
    test('Redis getSnapshotFromRedis throws → falls back to DynamoDB (L556)', async () => {
        const { svc } = makeManager();
        jest.spyOn(svc, 'getSnapshotFromRedis').mockRejectedValue(new Error('redis error'));
        jest.spyOn(svc, 'retrieveLatestSnapshot').mockResolvedValue({ data: null, timestamp: null });

        const state = { ydoc: new Y.Doc(), operationsSinceSnapshot: 0 };
        await expect(svc.hydrateYDoc('doc:ch', state)).resolves.not.toThrow();
        expect(svc.retrieveLatestSnapshot).toHaveBeenCalledWith('doc:ch');
    });

    test('DynamoDB fallback returns data → base64 extracted (L563-566)', async () => {
        const { svc } = makeManager();
        jest.spyOn(svc, 'getSnapshotFromRedis').mockResolvedValue(null);
        const validBase64 = Buffer.from(Y.encodeStateAsUpdate(new Y.Doc())).toString('base64');
        jest.spyOn(svc, 'retrieveLatestSnapshot').mockResolvedValue({ data: validBase64, timestamp: 123 });

        const state = { ydoc: new Y.Doc(), operationsSinceSnapshot: 0 };
        await svc.hydrateYDoc('doc:ch', state);
        // Successfully applied DynamoDB data
        expect(svc.retrieveLatestSnapshot).toHaveBeenCalled();
    });

    test('retrieveLatestSnapshot throws → error logged, no base64 applied (L567-568)', async () => {
        const { svc } = makeManager();
        jest.spyOn(svc, 'getSnapshotFromRedis').mockResolvedValue(null);
        jest.spyOn(svc, 'retrieveLatestSnapshot').mockRejectedValue(new Error('ddb timeout'));

        const state = { ydoc: new Y.Doc(), operationsSinceSnapshot: 0 };
        await expect(svc.hydrateYDoc('doc:ch', state)).resolves.not.toThrow();
    });

    test('valid base64 → Y.applyUpdate succeeds (L573-578)', async () => {
        const { svc } = makeManager();
        const sourceDoc = new Y.Doc();
        sourceDoc.getText('text').insert(0, 'hello');
        const validBase64 = Buffer.from(Y.encodeStateAsUpdate(sourceDoc)).toString('base64');
        jest.spyOn(svc, 'getSnapshotFromRedis').mockResolvedValue(validBase64);

        const targetDoc = new Y.Doc();
        const state = { ydoc: targetDoc, operationsSinceSnapshot: 0 };
        await svc.hydrateYDoc('doc:ch', state);
        // Content was applied
        expect(targetDoc.getText('text').toString()).toBe('hello');
    });
});

// ---------------------------------------------------------------------------
// handleClearDocument — validation + happy path (L609-653)
// ---------------------------------------------------------------------------

describe('SnapshotManager — handleClearDocument', () => {
    test('sendError when channel is missing (L609-612)', async () => {
        const { svc } = makeManager();
        const sendError = jest.fn();
        await svc.handleClearDocument('c-1', {}, new Map(), jest.fn(), sendError);
        expect(sendError).toHaveBeenCalledWith('c-1', expect.stringContaining('Channel'));
    });

    test('sendError when no state for channel (L616-618)', async () => {
        const { svc } = makeManager();
        const sendError = jest.fn();
        await svc.handleClearDocument('c-1', { channel: 'doc:missing' }, new Map(), jest.fn(), sendError);
        expect(sendError).toHaveBeenCalledWith('c-1', expect.stringContaining('No active'));
    });

    test('happy path: pre-clear checkpoint + Y.Doc replace + sendToClient (L622-653)', async () => {
        const { svc } = makeManager();
        jest.spyOn(svc, 'writeSnapshot').mockResolvedValue(undefined);
        jest.spyOn(svc, '_saveSnapshotToRedis').mockResolvedValue(undefined);

        const ydoc = new Y.Doc();
        ydoc.getText('t').insert(0, 'data to clear');
        const channelStates = new Map([['doc:clear-me', { ydoc, operationsSinceSnapshot: 0 }]]);

        const clientMsgs = [];
        const sendToClient = jest.fn((cid, msg) => clientMsgs.push(msg));

        await svc.handleClearDocument('c-1', { channel: 'doc:clear-me' }, channelStates, sendToClient, jest.fn());

        const clearMsg = clientMsgs.find((m) => m.action === 'documentCleared');
        expect(clearMsg).toBeTruthy();
        expect(clearMsg.channel).toBe('doc:clear-me');
        expect(svc.writeSnapshot).toHaveBeenCalledWith('doc:clear-me', expect.objectContaining({ type: 'pre-clear' }));
    });
});
