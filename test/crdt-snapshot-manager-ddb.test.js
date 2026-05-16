// test/crdt-snapshot-manager-ddb.test.js
//
// Covers SnapshotManager DDB-touching paths not exercised in the companion
// suite: ensureTable(), writeSnapshot() early exits, retrieveLatestSnapshot()
// null-result and error paths, handleGetSnapshotAtVersion() null result, and
// handleListSnapshots() error path.
// No Yjs required — getChannelState is mocked and no Y.Doc construction needed.

const SnapshotManager = require('../src/realtime-fanout/crdt/SnapshotManager');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeManager(overrides = {}) {
    const dynamoSend = jest.fn().mockResolvedValue({ Items: [] });
    const dynamoClient = { send: dynamoSend };
    const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

    const svc = new SnapshotManager({
        dynamoClient,
        redisClient: null,
        eventBridgeClient: { send: jest.fn().mockResolvedValue({ FailedEntryCount: 0, Entries: [] }) },
        logger,
        getChannelState: overrides.getChannelState || jest.fn().mockReturnValue(null),
        isRedisAvailable: () => false,
        ...overrides,
    });
    return { svc, dynamoSend, logger };
}

// ─── ensureTable() ────────────────────────────────────────────────────────────

describe('SnapshotManager — ensureTable()', () => {
    test('logs info when table already exists', async () => {
        const { svc, dynamoSend, logger } = makeManager();
        dynamoSend.mockResolvedValueOnce({ Table: {} });
        await svc.ensureTable();
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('exists'));
        expect(dynamoSend).toHaveBeenCalledTimes(1);
        expect(dynamoSend.mock.calls[0][0].constructor.name).toBe('DescribeTableCommand');
    });

    test('creates table on ResourceNotFoundException', async () => {
        const { svc, dynamoSend, logger } = makeManager();
        const notFound = Object.assign(new Error('nf'), { name: 'ResourceNotFoundException' });
        dynamoSend.mockRejectedValueOnce(notFound); // DescribeTable
        dynamoSend.mockResolvedValueOnce({});        // CreateTable
        await svc.ensureTable();
        expect(dynamoSend).toHaveBeenCalledTimes(2);
        expect(dynamoSend.mock.calls[1][0].constructor.name).toBe('CreateTableCommand');
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('created'));
    });

    test('logs error for unrelated DescribeTable failure', async () => {
        const { svc, dynamoSend, logger } = makeManager();
        dynamoSend.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'AccessDeniedException' }));
        await svc.ensureTable();
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Error checking'), expect.any(String));
        expect(dynamoSend).toHaveBeenCalledTimes(1);
    });
});

// ─── writeSnapshot() — early exits ───────────────────────────────────────────

describe('SnapshotManager — writeSnapshot() early exits', () => {
    test('returns without DDB call when getChannelState returns null', async () => {
        const { svc, dynamoSend } = makeManager({
            getChannelState: jest.fn().mockReturnValue(null),
        });
        await svc.writeSnapshot('crdt:doc:1');
        // Only the setup calls (if any) — no snapshot write
        expect(dynamoSend).not.toHaveBeenCalled();
    });

    test('returns without DDB call when channel state has no ydoc', async () => {
        const { svc, dynamoSend } = makeManager({
            getChannelState: jest.fn().mockReturnValue({ ydoc: null, operationsSinceSnapshot: 5 }),
        });
        await svc.writeSnapshot('crdt:doc:1');
        expect(dynamoSend).not.toHaveBeenCalled();
    });
});

// ─── retrieveLatestSnapshot() ─────────────────────────────────────────────────

describe('SnapshotManager — retrieveLatestSnapshot()', () => {
    test('returns {data:null, timestamp:null} when DDB returns no items', async () => {
        const { svc, dynamoSend } = makeManager();
        dynamoSend.mockResolvedValueOnce({ Items: [] });
        const result = await svc.retrieveLatestSnapshot('crdt:doc:X');
        expect(result).toEqual({ data: null, timestamp: null });
    });

    test('returns {data:null, timestamp:null} and logs error when DDB throws', async () => {
        const { svc, dynamoSend, logger } = makeManager();
        dynamoSend.mockRejectedValueOnce(new Error('DDB timeout'));
        const result = await svc.retrieveLatestSnapshot('crdt:doc:X');
        expect(result).toEqual({ data: null, timestamp: null });
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to retrieve snapshot'),
            expect.any(String),
        );
    });
});

// ─── handleGetSnapshotAtVersion() ─────────────────────────────────────────────

describe('SnapshotManager — handleGetSnapshotAtVersion()', () => {
    test('returns null when DDB returns no items for the given timestamp', async () => {
        const { svc, dynamoSend } = makeManager();
        dynamoSend.mockResolvedValueOnce({ Items: [] });
        const result = await svc.handleGetSnapshotAtVersion('crdt:doc:1', 1716000000000);
        expect(result).toBeNull();
    });
});

// ─── handleListSnapshots() — error path ──────────────────────────────────────

describe('SnapshotManager — handleListSnapshots() error path', () => {
    test('returns [] and logs error when DDB query throws', async () => {
        const { svc, dynamoSend, logger } = makeManager();
        dynamoSend.mockRejectedValueOnce(new Error('DDB scan failed'));
        const result = await svc.handleListSnapshots('crdt:doc:Y');
        expect(result).toEqual([]);
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to list snapshots'),
            expect.any(String),
        );
    });
});
