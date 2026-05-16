// test/pipeline-service-emit.test.js
//
// Tests for PipelineService dev-only endpoints handleTestEmit and handleSimEmit.
// Both are gated by DCORE_ENABLE_TEST_EMIT=1 and used during pipeline development
// to inject synthetic events without the real PipelineModule wired up.

'use strict';

const EventEmitter = require('events');
const PipelineService = require('../src/services/pipeline-service');

class MockRouter {
    constructor() { this.sent = []; }
    sendToClient(clientId, msg) { this.sent.push({ clientId, msg }); }
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    async sendToChannel() {}
    getClientData() { return null; }
}

class SpyLogger {
    constructor() { this.errors = []; }
    debug() {} info() {} warn() {}
    error(msg, detail) { this.errors.push({ msg, detail }); }
}

function makeService(opts = {}) {
    const router = new MockRouter();
    const logger = new SpyLogger();
    const eventSource = opts.eventSource !== undefined ? opts.eventSource : new EventEmitter();
    const svc = new PipelineService(router, logger, null, { eventSource });
    return { svc, router, logger, eventSource };
}

function errorFrames(router, clientId) {
    return router.sent.filter((s) => s.clientId === clientId && s.msg.type === 'error').map((s) => s.msg);
}

function ackFrame(router, clientId) {
    return router.sent.find((s) => s.clientId === clientId && s.msg.type !== 'error')?.msg;
}

afterEach(() => {
    delete process.env.DCORE_ENABLE_TEST_EMIT;
    jest.clearAllMocks();
});

// ─── handleTestEmit ───────────────────────────────────────────────────────────

describe('PipelineService — handleTestEmit', () => {
    test('returns error when DCORE_ENABLE_TEST_EMIT is not set', () => {
        const { svc, router } = makeService();
        svc.handleTestEmit('c1', { eventType: 'pipeline.test' });
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toMatch(/test_emit_disabled/);
    });

    test('returns error when DCORE_ENABLE_TEST_EMIT=1 but eventType missing', () => {
        process.env.DCORE_ENABLE_TEST_EMIT = '1';
        const { svc, router } = makeService();
        svc.handleTestEmit('c1', { payload: {} });
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toMatch(/eventType/);
    });

    test('returns error when eventSource is null', () => {
        process.env.DCORE_ENABLE_TEST_EMIT = '1';
        const { svc, router } = makeService({ eventSource: null });
        svc.handleTestEmit('c1', { eventType: 'pipeline.test' });
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toMatch(/event_source_unavailable/);
    });

    test('returns error when eventSource.emit throws', () => {
        process.env.DCORE_ENABLE_TEST_EMIT = '1';
        const throwingSource = { emit: jest.fn().mockImplementation(() => { throw new Error('emit failed'); }) };
        const { svc, router } = makeService({ eventSource: throwingSource });
        svc.handleTestEmit('c1', { eventType: 'pipeline.test' });
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toMatch(/test_emit_failed/);
    });

    test('emits event on eventSource with correct shape (happy path)', () => {
        process.env.DCORE_ENABLE_TEST_EMIT = '1';
        const { svc, eventSource } = makeService();
        const emitted = [];
        eventSource.on('event', (e) => emitted.push(e));

        svc.handleTestEmit('c1', { eventType: 'pipeline.webhook.triggered', payload: { foo: 'bar' } });

        expect(emitted).toHaveLength(1);
        expect(emitted[0].eventType).toBe('pipeline.webhook.triggered');
        expect(emitted[0].payload).toEqual({ foo: 'bar' });
    });

    test('sends test-emit:ok ack to client on success', () => {
        process.env.DCORE_ENABLE_TEST_EMIT = '1';
        const { svc, router } = makeService();
        svc.handleTestEmit('c1', { eventType: 'pipeline.test', correlationId: 'cor-1' });
        const ack = ackFrame(router, 'c1');
        expect(ack?.type).toBe('pipeline');
        expect(ack?.action).toBe('test-emit:ok');
        expect(ack?.correlationId).toBe('cor-1');
    });
});

// ─── handleSimEmit ────────────────────────────────────────────────────────────

describe('PipelineService — handleSimEmit', () => {
    test('returns error when feature flag is not set', async () => {
        const { svc, router } = makeService();
        await svc.handleSimEmit('c1', { eventType: 'pipeline.test' });
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
    });

    test('returns error when eventType is missing', async () => {
        process.env.DCORE_ENABLE_TEST_EMIT = '1';
        const { svc, router } = makeService();
        await svc.handleSimEmit('c1', { payload: {} });
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
    });

    test('returns error when eventSource is null', async () => {
        process.env.DCORE_ENABLE_TEST_EMIT = '1';
        const { svc, router } = makeService({ eventSource: null });
        await svc.handleSimEmit('c1', { eventType: 'pipeline.test' });
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
    });

    test('emits event with seq/sourceNodeId/emittedAt on eventSource (happy path)', async () => {
        process.env.DCORE_ENABLE_TEST_EMIT = '1';
        const { svc, eventSource } = makeService();
        const emitted = [];
        eventSource.on('event', (e) => emitted.push(e));

        await svc.handleSimEmit('c1', { eventType: 'pipeline.step.completed', payload: { step: 1 }, seq: 42 });

        expect(emitted).toHaveLength(1);
        expect(emitted[0].eventType).toBe('pipeline.step.completed');
        expect(emitted[0].seq).toBe(42);
        expect(emitted[0].sourceNodeId).toBe('sim');
        expect(typeof emitted[0].emittedAt).toBe('number');
    });

    test('sends pipeline:ack frame on success', async () => {
        process.env.DCORE_ENABLE_TEST_EMIT = '1';
        const { svc, router } = makeService();
        await svc.handleSimEmit('c1', { eventType: 'pipeline.test', correlationId: 'sim-42' });
        const ack = ackFrame(router, 'c1');
        expect(ack?.type).toBe('pipeline:ack');
        expect(ack?.action).toBe('sim-emit');
        expect(ack?.correlationId).toBe('sim-42');
    });
});
