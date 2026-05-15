// test/pipeline-service.test.js
/**
 * Coverage for the Phase 4 PipelineService action surface: trigger, cancel,
 * resolveApproval, resumeFromStep, getRun, getHistory. Verifies both the
 * pluggable PipelineModule path and the in-memory mock fallback path.
 */

const EventEmitter = require('events');
const PipelineService = require('../src/services/pipeline-service');

class MockMessageRouter {
    constructor() {
        this.sent = [];
        this.channelSends = [];
        this.subs = [];
    }
    async subscribeToChannel(clientId, channel) {
        this.subs.push({ clientId, channel });
    }
    async unsubscribeFromChannel(clientId, channel) {
        this.subs.push({ clientId, channel, op: 'unsub' });
    }
    async sendToChannel(channel, message) {
        this.channelSends.push({ channel, message });
    }
    sendToClient(clientId, message) {
        this.sent.push({ clientId, message });
    }
}

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function findFrame(router, predicate) {
    return router.sent.find((s) => predicate(s.message))?.message;
}

describe('PipelineService action surface', () => {
    let router;
    let logger;
    let eventSource;
    let service;

    beforeEach(() => {
        router = new MockMessageRouter();
        logger = new NoopLogger();
        eventSource = new EventEmitter();
        service = new PipelineService(router, logger, null, { eventSource });
    });

    test('handleTrigger with no PipelineModule synthesizes a runId + ack', async () => {
        await service.handleAction('client-1', 'trigger', {
            pipelineId: 'p1',
            triggerPayload: { foo: 'bar' },
            correlationId: 'cid-1',
        });
        const ack = findFrame(router, (m) => m.type === 'pipeline:ack' && m.action === 'trigger');
        expect(ack).toBeDefined();
        expect(ack.runId).toMatch(/^mock-/);
        expect(ack.correlationId).toBe('cid-1');
    });

    test('handleTrigger with PipelineModule.trigger forwards args', async () => {
        const triggerFn = jest.fn().mockResolvedValue({ runId: 'run-from-module' });
        service.setPipelineModule({ trigger: triggerFn });
        await service.handleAction('client-1', 'trigger', {
            pipelineId: 'p1',
            definition: { id: 'p1' },
            triggerPayload: { x: 1 },
            triggeredBy: { userId: 'u', triggerType: 'manual' },
            correlationId: 'cid-2',
        });
        expect(triggerFn).toHaveBeenCalledWith(
            'p1',
            { id: 'p1' },
            { x: 1 },
            { userId: 'u', triggerType: 'manual' },
        );
        const ack = findFrame(router, (m) => m.type === 'pipeline:ack' && m.action === 'trigger');
        expect(ack.runId).toBe('run-from-module');
    });

    test('handleTrigger missing pipelineId returns error', async () => {
        await service.handleAction('client-1', 'trigger', { correlationId: 'cid' });
        const err = findFrame(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.message).toMatch(/requires pipelineId/);
    });

    test('handleGetRun returns mock run after trigger', async () => {
        await service.handleAction('client-1', 'trigger', { pipelineId: 'p1' });
        const ack = findFrame(router, (m) => m.type === 'pipeline:ack' && m.action === 'trigger');
        const runId = ack.runId;
        router.sent = [];
        await service.handleAction('client-1', 'getRun', { runId, correlationId: 'cid-r' });
        const snap = findFrame(router, (m) => m.type === 'pipeline:snapshot');
        expect(snap.run).toBeDefined();
        expect(snap.run.id).toBe(runId);
        expect(snap.run.pipelineId).toBe('p1');
        expect(snap.correlationId).toBe('cid-r');
    });

    test('handleGetRun delegates to PipelineModule.getRun when wired', async () => {
        const getRunFn = jest.fn().mockResolvedValue({ id: 'r1', status: 'completed' });
        service.setPipelineModule({ getRun: getRunFn });
        await service.handleAction('client-1', 'getRun', { runId: 'r1' });
        expect(getRunFn).toHaveBeenCalledWith('r1');
        const snap = findFrame(router, (m) => m.type === 'pipeline:snapshot');
        expect(snap.run.status).toBe('completed');
    });

    test('handleGetHistory returns events from fromVersion onward', async () => {
        await service.handleAction('client-1', 'trigger', { pipelineId: 'p1' });
        const ack = findFrame(router, (m) => m.type === 'pipeline:ack' && m.action === 'trigger');
        const runId = ack.runId;
        // Wait briefly so the synthetic timers have populated history with
        // pipeline.run.started + pipeline.step.started (others fire later).
        await new Promise((r) => setTimeout(r, 30));
        router.sent = [];
        await service.handleAction('client-1', 'getHistory', { runId, fromVersion: 0 });
        const hist = findFrame(router, (m) => m.type === 'pipeline:history');
        expect(hist).toBeDefined();
        expect(hist.events.length).toBeGreaterThanOrEqual(1);
        expect(hist.events[0].eventType).toBe('pipeline.run.started');
    });

    test('handleResumeFromStep without PipelineModule emits resumeFromStep event', async () => {
        const seen = [];
        eventSource.on('event', (e) => seen.push(e));
        await service.handleAction('client-1', 'resumeFromStep', {
            runId: 'r1',
            fromNodeId: 'n5',
            correlationId: 'cid',
        });
        expect(seen.length).toBe(1);
        expect(seen[0].eventType).toBe('pipeline:run:resumed-from-step');
        expect(seen[0].payload.runId).toBe('r1');
        expect(seen[0].payload.fromNodeId).toBe('n5');
    });

    test('handleResumeFromStep delegates when PipelineModule provided', async () => {
        const fn = jest.fn().mockResolvedValue();
        service.setPipelineModule({ resumeFromStep: fn });
        await service.handleAction('client-1', 'resumeFromStep', {
            runId: 'r1',
            fromNodeId: 'n5',
        });
        expect(fn).toHaveBeenCalledWith('r1', 'n5');
    });

    test('handleCancel without handler emits cancelled event on eventSource', async () => {
        const seen = [];
        eventSource.on('event', (e) => seen.push(e));
        await service.handleAction('client-1', 'cancel', {
            runId: 'r1',
            correlationId: 'cid',
        });
        expect(seen.length).toBe(1);
        expect(seen[0].eventType).toBe('pipeline.run.cancelled');
        const ack = findFrame(router, (m) => m.type === 'pipeline:ack' && m.action === 'cancel');
        expect(ack).toBeDefined();
    });

    test('handleResolveApproval without handler emits recorded event', async () => {
        const seen = [];
        eventSource.on('event', (e) => seen.push(e));
        await service.handleAction('client-1', 'resolveApproval', {
            runId: 'r1',
            stepId: 's1',
            decision: 'approve',
            decidedBy: 'u-7',
            comment: 'lgtm',
        });
        expect(seen.length).toBe(1);
        expect(seen[0].eventType).toBe('pipeline.approval.recorded');
        expect(seen[0].payload.userId).toBe('u-7');
        expect(seen[0].payload.decision).toBe('approve');
    });

    test('handleResolveApproval with handler maps decidedBy → userId', async () => {
        const fn = jest.fn().mockResolvedValue();
        service.setResolveApprovalHandler(fn);
        await service.handleAction('client-1', 'resolveApproval', {
            runId: 'r1',
            stepId: 's1',
            decision: 'reject',
            decidedBy: 'u-99',
            comment: 'nope',
        });
        expect(fn).toHaveBeenCalledWith('r1', 's1', 'u-99', 'reject', 'nope');
    });

    test('subscribe + unsubscribe are still wired', async () => {
        await service.handleAction('client-1', 'subscribe', { channel: 'pipeline:run:abc' });
        expect(router.subs.find((s) => s.channel === 'pipeline:run:abc')).toBeDefined();
        await service.handleAction('client-1', 'unsubscribe', { channel: 'pipeline:run:abc' });
        expect(router.subs.find((s) => s.op === 'unsub')).toBeDefined();
    });

    test('emitEvent includes seq, sourceNodeId, emittedAt from envelope on wire frame', async () => {
        const envelope = {
            seq: 42,
            sourceNodeId: 'node-123',
            emittedAt: '2026-05-06T16:00:00Z',
        };
        await service.emitEvent('pipeline:run:r1', 'pipeline.step.completed', { stepId: 's1' }, envelope);
        const frame = router.channelSends.find((s) => s.channel === 'pipeline:run:r1');
        expect(frame).toBeDefined();
        expect(frame.message.type).toBe('pipeline:event');
        expect(frame.message.eventType).toBe('pipeline.step.completed');
        expect(frame.message.seq).toBe(42);
        expect(frame.message.sourceNodeId).toBe('node-123');
        expect(frame.message.emittedAt).toBe('2026-05-06T16:00:00Z');
    });

    test('emitEvent without envelope omits seq/sourceNodeId/emittedAt (undefined)', async () => {
        await service.emitEvent('pipeline:run:r2', 'pipeline.run.started', { runId: 'r2' });
        const frame = router.channelSends.find((s) => s.channel === 'pipeline:run:r2');
        expect(frame).toBeDefined();
        expect(frame.message.seq).toBeUndefined();
        expect(frame.message.sourceNodeId).toBeUndefined();
        expect(frame.message.emittedAt).toBeUndefined();
    });
});

describe('PipelineService — resolveBreakpoint action', () => {
    let router;
    let service;
    let eventSource;

    beforeEach(() => {
        router = new MockMessageRouter();
        eventSource = new EventEmitter();
        service = new PipelineService(router, new NoopLogger(), null, { eventSource });
    });

    afterEach(() => {
        eventSource.removeAllListeners();
    });

    test('missing runId returns error', async () => {
        await service.handleAction('client-1', 'resolveBreakpoint', {
            stepId: 'step-a', action: 'continue', correlationId: 'cid-1',
        });
        const err = findFrame(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.message).toMatch(/requires runId \+ stepId/i);
        expect(err.correlationId).toBe('cid-1');
    });

    test('missing stepId returns error', async () => {
        await service.handleAction('client-1', 'resolveBreakpoint', {
            runId: 'run-1', action: 'continue', correlationId: 'cid-2',
        });
        const err = findFrame(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.message).toMatch(/requires runId \+ stepId/i);
    });

    test('invalid action returns error listing valid values', async () => {
        await service.handleAction('client-1', 'resolveBreakpoint', {
            runId: 'run-1', stepId: 'step-a', action: 'jump', correlationId: 'cid-3',
        });
        const err = findFrame(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.message).toMatch(/continue.*step_over.*resume_all/i);
    });

    test('valid call with pipelineModule sends ack and forwards to module', async () => {
        const resolveBreakpointFn = jest.fn();
        service.setPipelineModule({ resolveBreakpoint: resolveBreakpointFn });

        await service.handleAction('client-1', 'resolveBreakpoint', {
            runId: 'run-42', stepId: 'step-b', action: 'step_over', correlationId: 'cid-4',
        });

        expect(resolveBreakpointFn).toHaveBeenCalledWith('run-42', 'step-b', 'step_over');

        const ack = findFrame(router, (m) => m.type === 'pipeline:ack' && m.action === 'resolveBreakpoint');
        expect(ack).toBeDefined();
        expect(ack.runId).toBe('run-42');
        expect(ack.stepId).toBe('step-b');
        expect(ack.resolvedAction).toBe('step_over');
        expect(ack.correlationId).toBe('cid-4');
    });

    test('undefined action defaults to "continue"', async () => {
        const resolveBreakpointFn = jest.fn();
        service.setPipelineModule({ resolveBreakpoint: resolveBreakpointFn });

        await service.handleAction('client-1', 'resolveBreakpoint', {
            runId: 'run-5', stepId: 'step-c',
        });

        expect(resolveBreakpointFn).toHaveBeenCalledWith('run-5', 'step-c', 'continue');
        const ack = findFrame(router, (m) => m.type === 'pipeline:ack');
        expect(ack.resolvedAction).toBe('continue');
    });

    test('no pipelineModule returns "not available" error', async () => {
        await service.handleAction('client-1', 'resolveBreakpoint', {
            runId: 'run-6', stepId: 'step-d', action: 'resume_all', correlationId: 'cid-5',
        });
        const err = findFrame(router, (m) => m.type === 'error');
        expect(err).toBeDefined();
        expect(err.message).toMatch(/not available/i);
    });
});
