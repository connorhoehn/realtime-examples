// test/crdt-snapshot-manager.test.js
//
// Tests for SnapshotManager: debounce scheduling/cancel, _computeTtl pure
// function, handleListSnapshots DynamoDB query mapping, and flushAndClearTimers.
// No yjs required — getChannelState is mocked.

const SnapshotManager = require('../src/realtime-fanout/crdt/SnapshotManager');
const { TTL_30_DAYS_SEC, TTL_90_DAYS_SEC } = require('../src/realtime-fanout/crdt/config');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeManager(opts = {}) {
    const dynamoSend = jest.fn().mockResolvedValue({ Items: [] });
    const dynamoClient = { send: dynamoSend };
    const redisMock = opts.redis || null;
    const getChannelState = opts.getChannelState || jest.fn().mockReturnValue(null);

    const svc = new SnapshotManager({
        dynamoClient,
        redisClient: redisMock,
        eventBridgeClient: { send: jest.fn().mockResolvedValue({ FailedEntryCount: 0, Entries: [] }) },
        logger: new NoopLogger(),
        getChannelState,
        isRedisAvailable: () => false,
    });
    return { svc, dynamoSend, getChannelState };
}

// ─── scheduleDebouncedSnapshot ────────────────────────────────────────────────

describe('SnapshotManager — scheduleDebouncedSnapshot', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('schedules a timer for the channel', () => {
        const { svc } = makeManager();
        svc.scheduleDebouncedSnapshot('doc:1');
        expect(svc.snapshotDebounceTimers.has('doc:1')).toBe(true);
    });

    test('replaces an existing timer (debounce re-arm)', () => {
        const { svc } = makeManager();
        svc.scheduleDebouncedSnapshot('doc:1');
        const first = svc.snapshotDebounceTimers.get('doc:1');
        svc.scheduleDebouncedSnapshot('doc:1');
        const second = svc.snapshotDebounceTimers.get('doc:1');
        expect(second).not.toBe(first);
        expect(svc.snapshotDebounceTimers.size).toBe(1);
    });

    test('does NOT call writeSnapshot when operationsSinceSnapshot is 0', async () => {
        const { svc, getChannelState } = makeManager();
        getChannelState.mockReturnValue({ ydoc: {}, operationsSinceSnapshot: 0 });
        const spy = jest.spyOn(svc, 'writeSnapshot').mockResolvedValue();
        svc.scheduleDebouncedSnapshot('doc:1');
        await jest.runAllTimersAsync();
        expect(spy).not.toHaveBeenCalled();
    });

    test('calls writeSnapshot when operationsSinceSnapshot > 0', async () => {
        const { svc, getChannelState } = makeManager();
        getChannelState.mockReturnValue({ ydoc: {}, operationsSinceSnapshot: 5 });
        const spy = jest.spyOn(svc, 'writeSnapshot').mockResolvedValue();
        svc.scheduleDebouncedSnapshot('doc:1');
        await jest.runAllTimersAsync();
        expect(spy).toHaveBeenCalledWith('doc:1');
    });

    test('timer is self-removing after it fires', async () => {
        const { svc } = makeManager();
        svc.scheduleDebouncedSnapshot('doc:1');
        await jest.runAllTimersAsync();
        expect(svc.snapshotDebounceTimers.has('doc:1')).toBe(false);
    });
});

// ─── cancelDebouncedSnapshot ──────────────────────────────────────────────────

describe('SnapshotManager — cancelDebouncedSnapshot', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('removes the timer for the channel', () => {
        const { svc } = makeManager();
        svc.scheduleDebouncedSnapshot('doc:1');
        svc.cancelDebouncedSnapshot('doc:1');
        expect(svc.snapshotDebounceTimers.has('doc:1')).toBe(false);
    });

    test('prevents writeSnapshot from being called after cancel', async () => {
        const { svc, getChannelState } = makeManager();
        getChannelState.mockReturnValue({ ydoc: {}, operationsSinceSnapshot: 3 });
        const spy = jest.spyOn(svc, 'writeSnapshot').mockResolvedValue();
        svc.scheduleDebouncedSnapshot('doc:1');
        svc.cancelDebouncedSnapshot('doc:1');
        await jest.runAllTimersAsync();
        expect(spy).not.toHaveBeenCalled();
    });

    test('no-op when no timer is running', () => {
        const { svc } = makeManager();
        expect(() => svc.cancelDebouncedSnapshot('doc:none')).not.toThrow();
    });
});

// ─── _computeTtl ──────────────────────────────────────────────────────────────

describe('SnapshotManager — _computeTtl', () => {
    test('manual versions have no TTL (null)', () => {
        const { svc } = makeManager();
        expect(svc._computeTtl('manual')).toBeNull();
    });

    test('pre-restore gets 90-day TTL', () => {
        const { svc } = makeManager();
        const nowSec = Math.floor(Date.now() / 1000);
        const ttl = svc._computeTtl('pre-restore');
        expect(ttl).toBeGreaterThanOrEqual(nowSec + TTL_90_DAYS_SEC - 2);
        expect(ttl).toBeLessThanOrEqual(nowSec + TTL_90_DAYS_SEC + 2);
    });

    test('pre-clear gets 90-day TTL', () => {
        const { svc } = makeManager();
        const nowSec = Math.floor(Date.now() / 1000);
        const ttl = svc._computeTtl('pre-clear');
        expect(ttl).toBeGreaterThanOrEqual(nowSec + TTL_90_DAYS_SEC - 2);
    });

    test('auto (default) gets 30-day TTL', () => {
        const { svc } = makeManager();
        const nowSec = Math.floor(Date.now() / 1000);
        const ttl = svc._computeTtl('auto');
        expect(ttl).toBeGreaterThanOrEqual(nowSec + TTL_30_DAYS_SEC - 2);
        expect(ttl).toBeLessThanOrEqual(nowSec + TTL_30_DAYS_SEC + 2);
    });
});

// ─── handleListSnapshots ─────────────────────────────────────────────────────

describe('SnapshotManager — handleListSnapshots', () => {
    test('returns empty array when DynamoDB returns no items', async () => {
        const { svc } = makeManager();
        const result = await svc.handleListSnapshots('doc:1');
        expect(result).toEqual([]);
    });

    test('maps DynamoDB items to snapshot shape', async () => {
        const { svc, dynamoSend } = makeManager();
        const ts = Date.now() - 1000;
        dynamoSend.mockResolvedValueOnce({
            Items: [{
                timestamp: { N: String(ts) },
                versionType: { S: 'manual' },
                author: { S: 'alice' },
                versionName: { S: 'v1.0' },
                sizeBytes: { N: '1024' },
            }],
        });
        const result = await svc.handleListSnapshots('doc:1');
        expect(result.length).toBe(1);
        expect(result[0].timestamp).toBe(ts);
        expect(result[0].type).toBe('manual');
        expect(result[0].author).toBe('alice');
        expect(result[0].name).toBe('v1.0');
        expect(result[0].sizeBytes).toBe(1024);
        expect(typeof result[0].age).toBe('number');
    });

    test('handles missing optional fields gracefully', async () => {
        const { svc, dynamoSend } = makeManager();
        dynamoSend.mockResolvedValueOnce({
            Items: [{ timestamp: { N: String(Date.now()) } }],
        });
        const result = await svc.handleListSnapshots('doc:1');
        expect(result[0].type).toBe('auto');
        expect(result[0].author).toBe('auto');
        expect(result[0].name).toBeNull();
        expect(result[0].sizeBytes).toBeNull();
    });

    test('returns empty array on DynamoDB error', async () => {
        const { svc, dynamoSend } = makeManager();
        dynamoSend.mockRejectedValueOnce(new Error('db error'));
        const result = await svc.handleListSnapshots('doc:1');
        expect(result).toEqual([]);
    });
});

// ─── flushAndClearTimers ──────────────────────────────────────────────────────

describe('SnapshotManager — flushAndClearTimers', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('clears all pending debounce timers', async () => {
        const { svc } = makeManager();
        svc.scheduleDebouncedSnapshot('doc:A');
        svc.scheduleDebouncedSnapshot('doc:B');
        const channelStates = new Map();
        await svc.flushAndClearTimers(channelStates);
        expect(svc.snapshotDebounceTimers.size).toBe(0);
    });

    test('calls writeSnapshot for channels with pending operations', async () => {
        const { svc } = makeManager();
        const spy = jest.spyOn(svc, 'writeSnapshot').mockResolvedValue();
        svc.scheduleDebouncedSnapshot('doc:X');
        const channelStates = new Map([
            ['doc:X', { operationsSinceSnapshot: 3 }],
        ]);
        await svc.flushAndClearTimers(channelStates);
        expect(spy).toHaveBeenCalledWith('doc:X');
    });

    test('does not call writeSnapshot for channels with no pending operations', async () => {
        const { svc } = makeManager();
        const spy = jest.spyOn(svc, 'writeSnapshot').mockResolvedValue();
        svc.scheduleDebouncedSnapshot('doc:Y');
        const channelStates = new Map([
            ['doc:Y', { operationsSinceSnapshot: 0 }],
        ]);
        await svc.flushAndClearTimers(channelStates);
        expect(spy).not.toHaveBeenCalled();
    });
});

// ─── prom metric mirror (R3 wave 3 #3) ───────────────────────────────────────

describe('SnapshotManager — prom metric mirror', () => {
    test('hydrateYDoc with no snapshot increments wsg_crdt_snapshot_total{outcome="ok",source="empty"}', async () => {
        jest.resetModules();
        const metrics = require('../src/observability/metrics');
        const SM = require('../src/realtime-fanout/crdt/SnapshotManager');

        const dynamoSend = jest.fn().mockResolvedValue({ Items: [] });
        const svc = new SM({
            dynamoClient: { send: dynamoSend },
            redisClient: null,
            eventBridgeClient: { send: jest.fn() },
            logger: new NoopLogger(),
            getChannelState: jest.fn(),
            isRedisAvailable: () => false,
        });

        const before = readSnapshotCounter(metrics, { outcome: 'ok', source: 'empty' });
        // Pass a placeholder ydoc-like object — we never apply since base64 is null.
        await svc.hydrateYDoc('doc:1', { ydoc: {} });
        const after = readSnapshotCounter(metrics, { outcome: 'ok', source: 'empty' });

        expect(after).toBe(before + 1);
    });
});

function readSnapshotCounter(metrics, wantedLabels) {
    const snapshot = metrics.getRegistry().getSnapshot();
    const sample = snapshot.metrics.find((m) => {
        if (m.name !== 'wsg_crdt_snapshot_total' || m.type !== 'counter') return false;
        const labels = m.labels || {};
        return Object.entries(wantedLabels).every(([k, v]) => labels[k] === v);
    });
    return sample ? sample.value : 0;
}
