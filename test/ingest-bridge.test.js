// test/ingest-bridge.test.js
//
// Tests for IngestBridge: constructor validation, start/stop idempotency,
// event fan-out to ingest:progress + per-source channels, error isolation.

const { EventEmitter } = require('events');
const { IngestBridge } = require('../src/ingest-bridge/ingest-bridge');

// ─── helpers ──────────────────────────────────────────────────────────────

function makeService() {
    const emitted = [];
    return {
        emitted,
        emitEvent: jest.fn(async (channel, event) => {
            emitted.push({ channel, event });
        }),
    };
}

function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
}

function makeBridge(overrides = {}) {
    const eventSource = new EventEmitter();
    const ingestService = makeService();
    const logger = makeLogger();
    const bridge = new IngestBridge({ eventSource, ingestService, logger, ...overrides });
    return { bridge, eventSource, ingestService, logger };
}

// ─── constructor validation ───────────────────────────────────────────────

describe('IngestBridge — constructor', () => {
    test('throws when eventSource is missing', () => {
        expect(() => new IngestBridge({ ingestService: makeService() })).toThrow('eventSource is required');
    });

    test('throws when ingestService is missing', () => {
        expect(() => new IngestBridge({ eventSource: new EventEmitter() })).toThrow('ingestService');
    });

    test('throws when ingestService lacks emitEvent', () => {
        expect(() => new IngestBridge({ eventSource: new EventEmitter(), ingestService: {} })).toThrow('emitEvent');
    });

    test('does not throw with valid deps', () => {
        const { bridge } = makeBridge();
        expect(bridge).toBeDefined();
    });
});

// ─── start / stop ─────────────────────────────────────────────────────────

describe('IngestBridge — start/stop', () => {
    test('start() subscribes to event source', () => {
        const { bridge, eventSource, ingestService } = makeBridge();
        bridge.start();
        eventSource.emit('event', { type: 'sync.started', sourceId: 's1' });
        expect(ingestService.emitted.length).toBeGreaterThan(0);
    });

    test('start() is idempotent — second call is a no-op', () => {
        const { bridge, eventSource, ingestService, logger } = makeBridge();
        bridge.start();
        bridge.start(); // second call
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('already started'));
        eventSource.emit('event', { type: 'sync.started' });
        expect(ingestService.emitted.length).toBe(1); // only one handler registered
    });

    test('stop() unsubscribes so no further events are forwarded', () => {
        const { bridge, eventSource, ingestService } = makeBridge();
        bridge.start();
        bridge.stop();
        eventSource.emit('event', { type: 'sync.started' });
        expect(ingestService.emitted).toHaveLength(0);
    });

    test('stop() is idempotent when not started', () => {
        const { bridge } = makeBridge();
        expect(() => bridge.stop()).not.toThrow();
    });

    test('throws when eventSource lacks on() method', () => {
        const { bridge } = makeBridge({ eventSource: { emit: () => {} } });
        expect(() => bridge.start()).toThrow('eventSource must expose on');
    });
});

// ─── event fan-out ────────────────────────────────────────────────────────

describe('IngestBridge — event fan-out', () => {
    test('broadcasts every event to ingest:progress', async () => {
        const { bridge, eventSource, ingestService } = makeBridge();
        bridge.start();
        eventSource.emit('event', { type: 'sync.started', sourceId: 'src-1' });
        await Promise.resolve(); // allow async emitEvent to settle
        const progressSend = ingestService.emitted.find((e) => e.channel === 'ingest:progress');
        expect(progressSend).toBeDefined();
        expect(progressSend.event.type).toBe('sync.started');
    });

    test('also broadcasts to per-source channel when sourceId present', async () => {
        const { bridge, eventSource, ingestService } = makeBridge();
        bridge.start();
        eventSource.emit('event', { type: 'file.ingested', sourceId: 'src-42' });
        await Promise.resolve();
        const sourceSend = ingestService.emitted.find((e) => e.channel === 'ingest:source:src-42');
        expect(sourceSend).toBeDefined();
        expect(sourceSend.event.type).toBe('file.ingested');
    });

    test('does NOT broadcast to per-source channel when sourceId absent', async () => {
        const { bridge, eventSource, ingestService } = makeBridge();
        bridge.start();
        eventSource.emit('event', { type: 'sync.started' }); // no sourceId
        await Promise.resolve();
        const sourceChannels = ingestService.emitted.filter((e) => e.channel.startsWith('ingest:source:'));
        expect(sourceChannels).toHaveLength(0);
    });

    test('event with sourceId results in exactly 2 emitEvent calls', async () => {
        const { bridge, eventSource, ingestService } = makeBridge();
        bridge.start();
        eventSource.emit('event', { type: 'sync.completed', sourceId: 'src-1' });
        await Promise.resolve();
        expect(ingestService.emitEvent).toHaveBeenCalledTimes(2);
    });

    test('event without sourceId results in exactly 1 emitEvent call', async () => {
        const { bridge, eventSource, ingestService } = makeBridge();
        bridge.start();
        eventSource.emit('event', { type: 'sync.completed' });
        await Promise.resolve();
        expect(ingestService.emitEvent).toHaveBeenCalledTimes(1);
    });
});

// ─── malformed event handling ─────────────────────────────────────────────

describe('IngestBridge — malformed events', () => {
    test('warns and skips null event', async () => {
        const { bridge, eventSource, ingestService, logger } = makeBridge();
        bridge.start();
        eventSource.emit('event', null);
        await Promise.resolve();
        expect(ingestService.emitted).toHaveLength(0);
        expect(logger.warn).toHaveBeenCalled();
    });

    test('warns and skips event with missing type', async () => {
        const { bridge, eventSource, ingestService, logger } = makeBridge();
        bridge.start();
        eventSource.emit('event', { sourceId: 'src-1' }); // no type
        await Promise.resolve();
        expect(ingestService.emitted).toHaveLength(0);
        expect(logger.warn).toHaveBeenCalled();
    });

    test('skips event with non-string type', async () => {
        const { bridge, eventSource, ingestService, logger } = makeBridge();
        bridge.start();
        eventSource.emit('event', { type: 42 });
        await Promise.resolve();
        expect(ingestService.emitted).toHaveLength(0);
        expect(logger.warn).toHaveBeenCalled();
    });

    test('does not crash when emitEvent rejects', async () => {
        const eventSource = new EventEmitter();
        const ingestService = { emitEvent: jest.fn(() => Promise.reject(new Error('send failed'))) };
        const logger = makeLogger();
        const bridge = new IngestBridge({ eventSource, ingestService, logger });
        bridge.start();
        eventSource.emit('event', { type: 'sync.started', sourceId: 'src-1' });
        await new Promise((r) => setTimeout(r, 10)); // wait for rejection to propagate
        expect(logger.error).toHaveBeenCalled();
    });

    test('does not crash when emitEvent throws synchronously', async () => {
        const eventSource = new EventEmitter();
        const ingestService = { emitEvent: jest.fn(() => { throw new Error('sync throw'); }) };
        const logger = makeLogger();
        const bridge = new IngestBridge({ eventSource, ingestService, logger });
        bridge.start();
        expect(() => eventSource.emit('event', { type: 'sync.started' })).not.toThrow();
        expect(logger.error).toHaveBeenCalled();
    });
});

// ─── getLastEventAt ───────────────────────────────────────────────────────

describe('IngestBridge — getLastEventAt', () => {
    test('returns null before any events', () => {
        const { bridge } = makeBridge();
        bridge.start();
        expect(bridge.getLastEventAt()).toBeNull();
    });

    test('returns a timestamp after relaying an event', async () => {
        const { bridge, eventSource } = makeBridge();
        bridge.start();
        const before = Date.now();
        eventSource.emit('event', { type: 'sync.started' });
        const after = Date.now();
        const ts = bridge.getLastEventAt();
        expect(ts).toBeGreaterThanOrEqual(before);
        expect(ts).toBeLessThanOrEqual(after);
    });
});
