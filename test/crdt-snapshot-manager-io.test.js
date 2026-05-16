// test/crdt-snapshot-manager-io.test.js
//
// Tests for SnapshotManager Redis I/O methods and null-guard paths that have
// zero coverage in the existing crdt-snapshot-manager.test.js:
//   getSnapshotFromRedis   — Redis unavailable, Redis.get miss, Redis.get hit, Redis throws
//   saveSnapshotToRedis    — Redis unavailable (no-op), Redis.setEx success, Redis.setEx throws
//   handleSaveVersion      — null paths: no channel state, state with no ydoc
//   writePeriodicSnapshots — channels whose operationsSinceSnapshot === 0 are skipped

'use strict';

const SnapshotManager = require('../src/realtime-fanout/crdt/SnapshotManager');
const { REDIS_SNAPSHOT_TTL_SEC } = require('../src/realtime-fanout/crdt/config');

class SpyLogger {
    constructor() { this.infos = []; this.errors = []; }
    debug() {}
    info(msg)  { this.infos.push(msg); }
    warn()  {}
    error(msg) { this.errors.push(msg); }
}

function makeManager(opts = {}) {
    const dynamoSend = jest.fn().mockResolvedValue({ Items: [] });
    const dynamoClient = { send: dynamoSend };
    const logger = opts.logger || new SpyLogger();
    const redisMock = opts.redis || null;
    const isRedisAvailable = opts.isRedisAvailable !== undefined
        ? opts.isRedisAvailable
        : () => !!redisMock;
    const getChannelState = opts.getChannelState || jest.fn().mockReturnValue(null);

    const svc = new SnapshotManager({
        dynamoClient,
        redisClient: redisMock,
        eventBridgeClient: { send: jest.fn().mockResolvedValue({ FailedEntryCount: 0, Entries: [] }) },
        logger,
        getChannelState,
        isRedisAvailable,
    });
    return { svc, logger, getChannelState };
}

afterEach(() => jest.restoreAllMocks());

// ─── getSnapshotFromRedis ──────────────────────────────────────────────────────

describe('SnapshotManager — getSnapshotFromRedis', () => {
    test('returns null immediately when Redis is not available', async () => {
        const { svc } = makeManager({ isRedisAvailable: () => false });
        const result = await svc.getSnapshotFromRedis('ch:1');
        expect(result).toBeNull();
    });

    test('returns null (no info log) on cache miss (Redis returns null)', async () => {
        const redisMock = { get: jest.fn().mockResolvedValue(null) };
        const { svc, logger } = makeManager({ redis: redisMock });

        const result = await svc.getSnapshotFromRedis('ch:miss');

        expect(result).toBeNull();
        expect(logger.infos.some((m) => m.includes('ch:miss'))).toBe(false);
    });

    test('returns data and logs info on cache hit', async () => {
        const redisMock = { get: jest.fn().mockResolvedValue('base64data==') };
        const { svc, logger } = makeManager({ redis: redisMock });

        const result = await svc.getSnapshotFromRedis('ch:hit');

        expect(result).toBe('base64data==');
        expect(logger.infos.some((m) => m.includes('ch:hit'))).toBe(true);
    });

    test('returns null and logs error when Redis.get throws', async () => {
        const redisMock = { get: jest.fn().mockRejectedValue(new Error('redis down')) };
        const { svc, logger } = makeManager({ redis: redisMock });

        const result = await svc.getSnapshotFromRedis('ch:err');

        expect(result).toBeNull();
        expect(logger.errors.some((m) => m.includes('ch:err'))).toBe(true);
    });
});

// ─── saveSnapshotToRedis ───────────────────────────────────────────────────────

describe('SnapshotManager — saveSnapshotToRedis', () => {
    test('no-op when Redis is not available', async () => {
        const redisMock = { setEx: jest.fn() };
        const { svc } = makeManager({ redis: redisMock, isRedisAvailable: () => false });

        await svc.saveSnapshotToRedis('ch:1', 'snap==');

        expect(redisMock.setEx).not.toHaveBeenCalled();
    });

    test('calls Redis.setEx with correct key and TTL on success', async () => {
        const redisMock = { setEx: jest.fn().mockResolvedValue('OK') };
        const { svc, logger } = makeManager({ redis: redisMock });

        await svc.saveSnapshotToRedis('ch:save', 'snap==');

        expect(redisMock.setEx).toHaveBeenCalledWith(
            'crdt:snapshot:ch:save',
            REDIS_SNAPSHOT_TTL_SEC,
            'snap==',
        );
        expect(logger.infos.some((m) => m.includes('ch:save'))).toBe(true);
    });

    test('logs error and does not rethrow when Redis.setEx throws', async () => {
        const redisMock = { setEx: jest.fn().mockRejectedValue(new Error('write failed')) };
        const { svc, logger } = makeManager({ redis: redisMock });

        await expect(svc.saveSnapshotToRedis('ch:fail', 'snap==')).resolves.not.toThrow();
        expect(logger.errors.some((m) => m.includes('ch:fail'))).toBe(true);
    });
});

// ─── handleSaveVersion null paths ─────────────────────────────────────────────

describe('SnapshotManager — handleSaveVersion null paths', () => {
    test('returns null when no channel state exists', async () => {
        const { svc } = makeManager({ getChannelState: jest.fn().mockReturnValue(null) });
        const result = await svc.handleSaveVersion('ch:no-state', 'v1', 'u1');
        expect(result).toBeNull();
    });

    test('returns null when channel state has no ydoc', async () => {
        const { svc } = makeManager({
            getChannelState: jest.fn().mockReturnValue({ ydoc: null, operationsSinceSnapshot: 0 }),
        });
        const result = await svc.handleSaveVersion('ch:no-ydoc', 'v1', 'u1');
        expect(result).toBeNull();
    });
});

// ─── writePeriodicSnapshots skip path ─────────────────────────────────────────

describe('SnapshotManager — writePeriodicSnapshots', () => {
    test('does not call writeSnapshot for channels with operationsSinceSnapshot === 0', async () => {
        const { svc } = makeManager();
        const writeSpy = jest.spyOn(svc, 'writeSnapshot').mockResolvedValue(undefined);

        const channelStates = new Map([
            ['ch:idle', { ydoc: {}, operationsSinceSnapshot: 0 }],
        ]);

        await svc.writePeriodicSnapshots(channelStates);

        expect(writeSpy).not.toHaveBeenCalled();
    });
});
