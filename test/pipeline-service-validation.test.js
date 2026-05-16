// test/pipeline-service-validation.test.js
//
// Tests for PipelineService validation guards and "not wired" error paths:
// handleCancel, handleResumeFromStep, handleGetRun, handleGetHistory.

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

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeService(opts = {}) {
    const router = new MockRouter();
    const logger = new NoopLogger();
    const eventSource = opts.eventSource !== undefined ? opts.eventSource : null;
    const svc = new PipelineService(router, logger, null, { eventSource });
    if (opts.cancelHandler) svc.cancelHandler = opts.cancelHandler;
    return { svc, router };
}

function errorFrames(router, clientId) {
    return router.sent
        .filter((s) => s.clientId === clientId && s.msg.type === 'error')
        .map((s) => s.msg);
}

function ackFrame(router, clientId) {
    return router.sent.find((s) => s.clientId === clientId && s.msg.type !== 'error')?.msg;
}

afterEach(() => jest.clearAllMocks());

// ─── handleCancel ─────────────────────────────────────────────────────────────

describe('PipelineService — handleCancel validation', () => {
    test('sends error when runId is missing', async () => {
        const { svc, router } = makeService();
        await svc.handleCancel('c1', {});
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toMatch(/runId/);
    });

    test('sends error when data is null', async () => {
        const { svc, router } = makeService();
        await svc.handleCancel('c1', null);
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
    });

    test('sends "not wired" error when no cancelHandler and no eventSource', async () => {
        const { svc, router } = makeService({ eventSource: null });
        await svc.handleCancel('c1', { runId: 'run-1' });
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toMatch(/not wired/);
    });

    test('calls cancelHandler and sends pipeline:ack when handler is set', async () => {
        const cancelHandler = jest.fn().mockResolvedValue(undefined);
        const { svc, router } = makeService({ cancelHandler });
        await svc.handleCancel('c1', { runId: 'run-2', correlationId: 'cor-1' });
        expect(cancelHandler).toHaveBeenCalledWith('run-2');
        const ack = ackFrame(router, 'c1');
        expect(ack?.type).toBe('pipeline:ack');
        expect(ack?.action).toBe('cancel');
        expect(ack?.correlationId).toBe('cor-1');
    });

    test('emits event via eventSource when no cancelHandler', async () => {
        const eventSource = new EventEmitter();
        const emitted = [];
        eventSource.on('event', (e) => emitted.push(e));
        const { svc, router } = makeService({ eventSource });
        await svc.handleCancel('c1', { runId: 'run-3' });
        expect(emitted).toHaveLength(1);
        expect(emitted[0].eventType).toBe('pipeline.run.cancelled');
        expect(emitted[0].payload.runId).toBe('run-3');
        const ack = ackFrame(router, 'c1');
        expect(ack?.type).toBe('pipeline:ack');
    });
});

// ─── handleResumeFromStep ─────────────────────────────────────────────────────

describe('PipelineService — handleResumeFromStep validation', () => {
    test('sends error when runId is missing', async () => {
        const { svc, router } = makeService();
        await svc.handleResumeFromStep('c1', { fromNodeId: 'n1' });
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toMatch(/runId/);
    });

    test('sends error when fromNodeId is missing', async () => {
        const { svc, router } = makeService();
        await svc.handleResumeFromStep('c1', { runId: 'run-1' });
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toMatch(/fromNodeId/);
    });

    test('sends "not wired" error when no pipelineModule and no eventSource', async () => {
        const { svc, router } = makeService({ eventSource: null });
        await svc.handleResumeFromStep('c1', { runId: 'run-1', fromNodeId: 'n1' });
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toMatch(/not wired/);
    });

    test('emits via eventSource and sends ack when no pipelineModule', async () => {
        const eventSource = new EventEmitter();
        const emitted = [];
        eventSource.on('event', (e) => emitted.push(e));
        const { svc, router } = makeService({ eventSource });
        await svc.handleResumeFromStep('c1', { runId: 'run-2', fromNodeId: 'step-A', correlationId: 'cor-2' });
        expect(emitted).toHaveLength(1);
        expect(emitted[0].eventType).toBe('pipeline:run:resumed-from-step');
        const ack = ackFrame(router, 'c1');
        expect(ack?.type).toBe('pipeline:ack');
        expect(ack?.correlationId).toBe('cor-2');
    });
});

// ─── handleGetRun ─────────────────────────────────────────────────────────────

describe('PipelineService — handleGetRun validation', () => {
    test('sends error when runId is missing', async () => {
        const { svc, router } = makeService();
        await svc.handleGetRun('c1', {});
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toMatch(/runId/);
    });

    test('sends pipeline:snapshot when runId is provided (mock fallback)', async () => {
        const { svc, router } = makeService();
        await svc.handleGetRun('c1', { runId: 'run-99', correlationId: 'cor-3' });
        const frame = router.sent.find(
            (s) => s.clientId === 'c1' && s.msg.type === 'pipeline:snapshot'
        )?.msg;
        expect(frame).toBeTruthy();
        expect(frame.runId).toBe('run-99');
        expect(frame.correlationId).toBe('cor-3');
    });
});

// ─── handleGetHistory ─────────────────────────────────────────────────────────

describe('PipelineService — handleGetHistory validation', () => {
    test('sends error when runId is missing', async () => {
        const { svc, router } = makeService();
        await svc.handleGetHistory('c1', {});
        const errs = errorFrames(router, 'c1');
        expect(errs).toHaveLength(1);
        expect(errs[0].message).toMatch(/runId/);
    });

    test('sends pipeline:history when runId is provided (mock fallback)', async () => {
        const { svc, router } = makeService();
        await svc.handleGetHistory('c1', { runId: 'run-99', correlationId: 'cor-4' });
        const frame = router.sent.find(
            (s) => s.clientId === 'c1' && s.msg.type === 'pipeline:history'
        )?.msg;
        expect(frame).toBeTruthy();
        expect(frame.runId).toBe('run-99');
        expect(Array.isArray(frame.events)).toBe(true);
        expect(frame.correlationId).toBe('cor-4');
    });
});
