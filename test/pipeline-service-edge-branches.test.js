// test/pipeline-service-edge-branches.test.js
//
// Pins six reachable edge paths in PipelineService that the existing suite
// leaves uncovered (branch coverage 92.65% → ~100% on this file):
//   - handleAction dispatch case for 'test-emit' (line 145)
//   - handleAction dispatch case for 'sim-emit'  (line 147)
//   - handleAction outer try/catch — underlying handler throws (152-153)
//   - mock-trigger full lifecycle setTimeout chain — step.completed +
//     run.completed + state mutation to status='completed' (452-463)
//   - emitEvent sendToChannel rejection caught + logged (line 626)
//   - handleDisconnect unsubscribe rejection caught + logged (line 665)

'use strict';

const EventEmitter = require('events');
const PipelineService = require('../src/services/pipeline-service');

class MockRouter {
    constructor() {
        this.sent = [];
        this.channelSends = [];
        this.subscribeImpl = async () => {};
        this.unsubscribeImpl = async () => {};
        this.sendChannelImpl = async () => {};
    }
    async subscribeToChannel(clientId, channel) { return this.subscribeImpl(clientId, channel); }
    async unsubscribeFromChannel(clientId, channel) { return this.unsubscribeImpl(clientId, channel); }
    async sendToChannel(channel, message) {
        this.channelSends.push({ channel, message });
        return this.sendChannelImpl(channel, message);
    }
    sendToClient(clientId, message) { this.sent.push({ clientId, message }); }
}

class SpyLogger {
    constructor() { this.errors = []; this.warns = []; }
    debug() {} info() {} warn(msg, detail) { this.warns.push({ msg, detail }); }
    error(msg, detail) { this.errors.push({ msg, detail }); }
}

function makeService(opts = {}) {
    const router = opts.router || new MockRouter();
    const logger = new SpyLogger();
    const eventSource = opts.eventSource !== undefined ? opts.eventSource : new EventEmitter();
    const svc = new PipelineService(router, logger, null, { eventSource });
    return { svc, router, logger, eventSource };
}

function findFrame(router, predicate) {
    return router.sent.find((s) => predicate(s.message))?.message;
}

afterEach(() => {
    delete process.env.DCORE_ENABLE_TEST_EMIT;
    jest.clearAllMocks();
});

// ─── handleAction dispatch — test-emit + sim-emit ─────────────────────────────

describe('PipelineService.handleAction — dev dispatch cases', () => {
    test("routes action='test-emit' through handleTestEmit (covers line 145)", async () => {
        process.env.DCORE_ENABLE_TEST_EMIT = '1';
        const { svc, router, eventSource } = makeService();
        const emitted = [];
        eventSource.on('event', (e) => emitted.push(e));

        await svc.handleAction('c1', 'test-emit', { eventType: 'pipeline.webhook.triggered', payload: { x: 1 } });

        expect(emitted).toHaveLength(1);
        expect(emitted[0].eventType).toBe('pipeline.webhook.triggered');
        const ack = findFrame(router, (m) => m.action === 'test-emit:ok');
        expect(ack).toBeDefined();
    });

    test("routes action='sim-emit' through handleSimEmit (covers line 147)", async () => {
        process.env.DCORE_ENABLE_TEST_EMIT = '1';
        const { svc, router, eventSource } = makeService();
        const emitted = [];
        eventSource.on('event', (e) => emitted.push(e));

        await svc.handleAction('c1', 'sim-emit', { eventType: 'pipeline.step.completed', seq: 7, correlationId: 'sim-9' });

        expect(emitted).toHaveLength(1);
        expect(emitted[0].sourceNodeId).toBe('sim');
        expect(emitted[0].seq).toBe(7);
        const ack = findFrame(router, (m) => m.type === 'pipeline:ack' && m.action === 'sim-emit');
        expect(ack?.correlationId).toBe('sim-9');
    });
});

// ─── handleAction outer try/catch ─────────────────────────────────────────────

describe('PipelineService.handleAction — outer catch on handler throw', () => {
    test("router rejection in handleSubscribe propagates to outer catch + 'Internal server error' reply (covers 152-153)", async () => {
        const { svc, router, logger } = makeService();
        router.subscribeImpl = async () => { throw new Error('router boom'); };

        await svc.handleAction('c1', 'subscribe', { channel: 'pipeline:all' });

        const err = findFrame(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.message).toBe('Internal server error');
        expect(logger.errors.length).toBeGreaterThan(0);
        expect(logger.errors[0].msg).toMatch(/Error handling pipeline action subscribe/);
    });
});

// ─── mock-trigger full lifecycle ──────────────────────────────────────────────

describe('PipelineService._mockTrigger — full setTimeout lifecycle', () => {
    test('emits pipeline.step.completed + pipeline.run.completed and mutates run state (covers 452-463)', async () => {
        const { svc, router, eventSource } = makeService();
        const emitted = [];
        eventSource.on('event', (e) => emitted.push(e));

        // Definition with a non-trigger node so stepNode resolution exercises
        // the `data.type !== 'trigger'` branch at line 444.
        const definition = {
            nodes: [
                { id: 'trig', data: { type: 'trigger' } },
                { id: 'step-a', data: { type: 'transform' } },
            ],
        };
        await svc.handleAction('c1', 'trigger', { pipelineId: 'p1', definition, correlationId: 'cid-life' });
        const ack = findFrame(router, (m) => m.type === 'pipeline:ack' && m.action === 'trigger');
        const runId = ack.runId;

        // Wait past 100ms so all three setTimeout fires complete.
        await new Promise((r) => setTimeout(r, 140));

        // _mockTrigger pushes to eventSource (via _emitMock) — the bridge that
        // would call emitEvent isn't wired in tests, so verify the source-side
        // sequence directly.
        const eventTypes = emitted.map((e) => e.eventType);
        expect(eventTypes).toEqual(expect.arrayContaining([
            'pipeline.run.started',
            'pipeline.step.started',
            'pipeline.step.completed',
            'pipeline.run.completed',
        ]));

        // State mutation in _mockRuns (lines 457-462).
        const stored = svc._mockRuns.get(runId);
        expect(stored.status).toBe('completed');
        expect(stored.completedAt).toEqual(expect.any(String));
        expect(stored.durationMs).toBe(100);
    });
});

// ─── emitEvent — router.sendToChannel rejects ─────────────────────────────────

describe('PipelineService.emitEvent — sendToChannel rejection', () => {
    test('logs error and swallows when messageRouter.sendToChannel rejects (covers line 626)', async () => {
        const { svc, router, logger } = makeService();
        router.sendChannelImpl = async () => { throw new Error('downstream down'); };

        await svc.emitEvent(
            'pipeline:run:r1',
            'pipeline.step.started',
            { runId: 'r1', stepId: 's1' },
            { seq: 0, sourceNodeId: 'n', emittedAt: Date.now() },
        );

        const matched = logger.errors.find((e) => /Failed to broadcast event to pipeline:run:r1/.test(e.msg));
        expect(matched).toBeDefined();
    });
});

// ─── handleDisconnect — unsubscribeFromChannel rejects ────────────────────────

describe('PipelineService.handleDisconnect — unsubscribe rejection', () => {
    test('logs error per failing channel but still drops the client (covers line 665)', async () => {
        const { svc, router, logger } = makeService();
        // Subscribe two channels first (subscribeImpl is no-op by default).
        await svc.handleAction('c1', 'subscribe', { channel: 'pipeline:run:r1' });
        await svc.handleAction('c1', 'subscribe', { channel: 'pipeline:all' });
        expect(svc.clientChannels.get('c1')?.size).toBe(2);

        router.unsubscribeImpl = async () => { throw new Error('unsub boom'); };
        await svc.handleDisconnect('c1');

        // Both channels were attempted; both threw → two error logs.
        const failures = logger.errors.filter((e) => /Error unsubscribing client c1/.test(e.msg));
        expect(failures.length).toBe(2);
        // Client still removed from clientChannels even though both unsubs failed.
        expect(svc.clientChannels.has('c1')).toBe(false);
    });
});
