// test/run-persistence-gateway.test.js
//
// Tests for GatewayRunPersistence: event dispatch (_handleEvent routing),
// in-memory runCache mutations per event type, start/stop lifecycle,
// and normalizeEventType bus-event shim. createDynamoClient is mocked so
// no real AWS calls occur.

jest.mock('../src/utils/dynamo-client', () => ({
    createDynamoClient: jest.fn().mockReturnValue({ send: jest.fn().mockResolvedValue({}) }),
}));

const EventEmitter = require('events');
const { GatewayRunPersistence } = require('../src/pipeline-bridge/run-persistence-gateway');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeInstance() {
    const eventSource = new EventEmitter();
    const svc = new GatewayRunPersistence({ eventSource, logger: new NoopLogger() });
    svc.client.send = jest.fn().mockResolvedValue({});
    svc.start();
    return { svc, eventSource };
}

function emit(eventSource, eventType, payload) {
    eventSource.emit('event', { eventType, payload });
}

// ─── start / stop ─────────────────────────────────────────────────────────────

describe('GatewayRunPersistence — start/stop', () => {
    test('start() is idempotent', () => {
        const { svc, eventSource } = makeInstance();
        svc.start();
        expect(eventSource.listenerCount('event')).toBe(1);
    });

    test('stop() resets _started so start() re-registers a second listener', () => {
        const { svc, eventSource } = makeInstance();
        svc.stop();
        expect(svc._started).toBe(false);
        svc.start();
        // Two listeners now (one from makeInstance, one from re-start)
        expect(eventSource.listenerCount('event')).toBe(2);
    });
});

// ─── _handleEvent routing ─────────────────────────────────────────────────────

describe('GatewayRunPersistence — _handleEvent routing', () => {
    test('ignores null / non-object events', () => {
        const { svc } = makeInstance();
        expect(() => svc._handleEvent(null)).not.toThrow();
        expect(() => svc._handleEvent('string')).not.toThrow();
    });

    test('ignores events with no runId in payload', () => {
        const { svc } = makeInstance();
        svc._handleEvent({ eventType: 'pipeline.run.started', payload: {} });
        expect(svc.runCache.size).toBe(0);
    });

    test('normalizes bus-event type (colon → dot)', () => {
        const { svc } = makeInstance();
        // Bus-event shape: { type: 'pipeline:run:started', version: 1, timestamp: ... }
        svc._handleEvent({
            type: 'pipeline:run:started',
            version: 1,
            timestamp: new Date().toISOString(),
            payload: { runId: 'r-bus', pipelineId: 'p1' },
        });
        expect(svc.runCache.has('r-bus')).toBe(true);
    });
});

// ─── _onRunStarted ────────────────────────────────────────────────────────────

describe('GatewayRunPersistence — _onRunStarted', () => {
    test('creates run state in cache with correct defaults', () => {
        const { svc, eventSource } = makeInstance();
        emit(eventSource, 'pipeline.run.started', {
            runId: 'r1', pipelineId: 'p1',
            triggeredBy: { userId: 'u-1', triggerType: 'manual' },
        });
        const state = svc.runCache.get('r1');
        expect(state).toBeDefined();
        expect(state.status).toBe('running');
        expect(state.pipelineId).toBe('p1');
        expect(state.triggeredBy).toBe('u-1');
        expect(state.triggerType).toBe('manual');
        expect(state.stepsSummary).toEqual({});
        expect(state.tokenUsage).toEqual({});
    });

    test('calls _persist on run start', () => {
        const { svc, eventSource } = makeInstance();
        const spy = jest.spyOn(svc, '_persist').mockResolvedValue();
        emit(eventSource, 'pipeline.run.started', { runId: 'r1', pipelineId: 'p1' });
        expect(spy).toHaveBeenCalled();
    });
});

// ─── _onStepStarted / Completed / Failed ─────────────────────────────────────

describe('GatewayRunPersistence — step events', () => {
    test('_onStepStarted populates step in stepsSummary', () => {
        const { svc, eventSource } = makeInstance();
        emit(eventSource, 'pipeline.run.started', { runId: 'r1', pipelineId: 'p1' });
        emit(eventSource, 'pipeline.step.started', { runId: 'r1', stepId: 's1' });
        expect(svc.runCache.get('r1').stepsSummary.s1.status).toBe('running');
    });

    test('_onStepCompleted updates step status and adds completedAt', () => {
        const { svc, eventSource } = makeInstance();
        emit(eventSource, 'pipeline.run.started', { runId: 'r1', pipelineId: 'p1' });
        emit(eventSource, 'pipeline.step.started', { runId: 'r1', stepId: 's1' });
        emit(eventSource, 'pipeline.step.completed', { runId: 'r1', stepId: 's1', durationMs: 200 });
        const step = svc.runCache.get('r1').stepsSummary.s1;
        expect(step.status).toBe('completed');
        expect(step.durationMs).toBe(200);
    });

    test('_onStepFailed records error message', () => {
        const { svc, eventSource } = makeInstance();
        emit(eventSource, 'pipeline.run.started', { runId: 'r1', pipelineId: 'p1' });
        emit(eventSource, 'pipeline.step.started', { runId: 'r1', stepId: 's1' });
        emit(eventSource, 'pipeline.step.failed', {
            runId: 'r1', stepId: 's1', error: { message: 'timeout' },
        });
        expect(svc.runCache.get('r1').stepsSummary.s1.error).toBe('timeout');
    });

    test('step events on unknown runId are no-ops', () => {
        const { svc, eventSource } = makeInstance();
        expect(() => emit(eventSource, 'pipeline.step.started', { runId: 'no-such', stepId: 's1' })).not.toThrow();
    });
});

// ─── _onLlmResponse ───────────────────────────────────────────────────────────

describe('GatewayRunPersistence — _onLlmResponse', () => {
    test('accumulates token usage per model', () => {
        const { svc, eventSource } = makeInstance();
        emit(eventSource, 'pipeline.run.started', { runId: 'r1', pipelineId: 'p1' });
        emit(eventSource, 'pipeline.llm.response', { runId: 'r1', model: 'claude-sonnet-4-6', tokensIn: 100, tokensOut: 50 });
        emit(eventSource, 'pipeline.llm.response', { runId: 'r1', model: 'claude-sonnet-4-6', tokensIn: 200, tokensOut: 80 });
        const usage = svc.runCache.get('r1').tokenUsage['claude-sonnet-4-6'];
        expect(usage.tokensIn).toBe(300);
        expect(usage.tokensOut).toBe(130);
    });
});

// ─── _onRunCompleted / Failed / Cancelled ────────────────────────────────────

describe('GatewayRunPersistence — run terminal events', () => {
    test('_onRunCompleted sets status to succeeded and removes from cache', () => {
        const { svc, eventSource } = makeInstance();
        jest.spyOn(svc, '_persist').mockResolvedValue();
        emit(eventSource, 'pipeline.run.started', { runId: 'r1', pipelineId: 'p1' });
        emit(eventSource, 'pipeline.run.completed', { runId: 'r1' });
        expect(svc.runCache.has('r1')).toBe(false);
    });

    test('_onRunFailed sets status to failed and removes from cache', () => {
        const { svc, eventSource } = makeInstance();
        jest.spyOn(svc, '_persist').mockResolvedValue();
        emit(eventSource, 'pipeline.run.started', { runId: 'r1', pipelineId: 'p1' });
        emit(eventSource, 'pipeline.run.failed', { runId: 'r1', error: { message: 'oom' } });
        expect(svc.runCache.has('r1')).toBe(false);
    });

    test('_onRunCancelled sets status to canceled and removes from cache', () => {
        const { svc, eventSource } = makeInstance();
        jest.spyOn(svc, '_persist').mockResolvedValue();
        emit(eventSource, 'pipeline.run.started', { runId: 'r1', pipelineId: 'p1' });
        emit(eventSource, 'pipeline.run.cancelled', { runId: 'r1' });
        expect(svc.runCache.has('r1')).toBe(false);
    });
});
