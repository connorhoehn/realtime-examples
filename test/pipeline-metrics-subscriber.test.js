// test/pipeline-metrics-subscriber.test.js
//
// Tests for subscribePipelineMetrics: run lifecycle (inflight gauge),
// step duration histogram, approval pending gauge, LLM token counter,
// terminal event clears approval, and unsubscribe teardown.
//
// Module-level activeRuns/activeApprovals state is reset via jest.resetModules()
// before each test so tests are independent.

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeMetrics() {
    return {
        recordPipelineRunInflightDelta: jest.fn(),
        recordPipelineStepDuration: jest.fn(),
        recordPipelineApprovalPendingDelta: jest.fn(),
        recordLLMTokens: jest.fn(),
    };
}

function makeEventBus() {
    let _handler = null;
    const unsub = jest.fn();
    return {
        subscribeAll: jest.fn((h) => { _handler = h; return unsub; }),
        emit(busEvent) { if (_handler) _handler(busEvent); },
        _unsub: unsub,
    };
}

function busEvent(type, payload = {}) {
    return { type, payload };
}

let subscribePipelineMetrics;

beforeEach(() => {
    jest.resetModules();
    ({ subscribePipelineMetrics } = require('../src/pipeline-metrics-subscriber'));
});

// ─── run lifecycle ────────────────────────────────────────────────────────────

describe('subscribePipelineMetrics — run lifecycle', () => {
    test('pipeline.run.started increments inflight gauge', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:run:started', { runId: 'r1' }));
        expect(metrics.recordPipelineRunInflightDelta).toHaveBeenCalledWith(1);
    });

    test('pipeline.run.completed decrements inflight gauge', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:run:started', { runId: 'r1' }));
        eb.emit(busEvent('pipeline:run:completed', { runId: 'r1' }));
        expect(metrics.recordPipelineRunInflightDelta).toHaveBeenLastCalledWith(-1);
    });

    test('pipeline.run.failed decrements inflight gauge', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:run:started', { runId: 'r1' }));
        eb.emit(busEvent('pipeline:run:failed', { runId: 'r1' }));
        expect(metrics.recordPipelineRunInflightDelta).toHaveBeenLastCalledWith(-1);
    });

    test('pipeline.run.cancelled decrements inflight gauge', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:run:started', { runId: 'r1' }));
        eb.emit(busEvent('pipeline:run:cancelled', { runId: 'r1' }));
        expect(metrics.recordPipelineRunInflightDelta).toHaveBeenLastCalledWith(-1);
    });

    test('terminal event for unknown runId does not decrement gauge', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:run:completed', { runId: 'no-such' }));
        expect(metrics.recordPipelineRunInflightDelta).not.toHaveBeenCalled();
    });
});

// ─── step duration ────────────────────────────────────────────────────────────

describe('subscribePipelineMetrics — step duration', () => {
    test('step completed records duration histogram', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:run:started', { runId: 'r1' }));
        eb.emit(busEvent('pipeline:step:started', { runId: 'r1', stepId: 's1' }));
        eb.emit(busEvent('pipeline:step:completed', { runId: 'r1', stepId: 's1', nodeType: 'llm' }));
        expect(metrics.recordPipelineStepDuration).toHaveBeenCalledWith('llm', expect.any(Number));
    });

    test('step duration is non-negative', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:run:started', { runId: 'r1' }));
        eb.emit(busEvent('pipeline:step:started', { runId: 'r1', stepId: 's1' }));
        eb.emit(busEvent('pipeline:step:completed', { runId: 'r1', stepId: 's1', nodeType: 'llm' }));
        const durationMs = metrics.recordPipelineStepDuration.mock.calls[0][1];
        expect(durationMs).toBeGreaterThanOrEqual(0);
    });

    test('step completed without prior step.started is a no-op', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:run:started', { runId: 'r1' }));
        eb.emit(busEvent('pipeline:step:completed', { runId: 'r1', stepId: 's1', nodeType: 'llm' }));
        expect(metrics.recordPipelineStepDuration).not.toHaveBeenCalled();
    });
});

// ─── approval lifecycle ───────────────────────────────────────────────────────

describe('subscribePipelineMetrics — approval lifecycle', () => {
    test('pipeline.approval.pending increments pending gauge', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:approval:pending', { runId: 'r1' }));
        expect(metrics.recordPipelineApprovalPendingDelta).toHaveBeenCalledWith(1);
    });

    test('duplicate approval.pending for same runId is idempotent', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:approval:pending', { runId: 'r1' }));
        eb.emit(busEvent('pipeline:approval:pending', { runId: 'r1' }));
        expect(metrics.recordPipelineApprovalPendingDelta).toHaveBeenCalledTimes(1);
    });

    test('pipeline.approval.resolved decrements pending gauge', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:approval:pending', { runId: 'r1' }));
        eb.emit(busEvent('pipeline:approval:resolved', { runId: 'r1' }));
        expect(metrics.recordPipelineApprovalPendingDelta).toHaveBeenLastCalledWith(-1);
    });

    test('terminal run event clears pending approval', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:run:started', { runId: 'r1' }));
        eb.emit(busEvent('pipeline:approval:pending', { runId: 'r1' }));
        eb.emit(busEvent('pipeline:run:cancelled', { runId: 'r1' }));
        const calls = metrics.recordPipelineApprovalPendingDelta.mock.calls;
        expect(calls[calls.length - 1][0]).toBe(-1);
    });
});

// ─── LLM token events ─────────────────────────────────────────────────────────

describe('subscribePipelineMetrics — LLM token events', () => {
    test('pipeline.llm.token records model + direction + count', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:llm:token', { model: 'claude-sonnet-4-6', direction: 'out', count: 42 }));
        expect(metrics.recordLLMTokens).toHaveBeenCalledWith('claude-sonnet-4-6', 'out', 42);
    });

    test('defaults to count=1 and direction=out when omitted', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        subscribePipelineMetrics(eb, metrics, new NoopLogger());
        eb.emit(busEvent('pipeline:llm:token', {}));
        expect(metrics.recordLLMTokens).toHaveBeenCalledWith('unknown', 'out', 1);
    });
});

// ─── unsubscribe ──────────────────────────────────────────────────────────────

describe('subscribePipelineMetrics — unsubscribe', () => {
    test('returns a function that calls the EventBus unsubscribe', () => {
        const eb = makeEventBus();
        const metrics = makeMetrics();
        const stop = subscribePipelineMetrics(eb, metrics, new NoopLogger());
        stop();
        expect(eb._unsub).toHaveBeenCalled();
    });
});
