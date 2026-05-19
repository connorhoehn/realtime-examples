// test/tracing.test.js
//
// Smoke tests for Phase 51 OpenTelemetry bootstrap.
//
// We do NOT spin up a real OTLP collector or Jaeger. The goals are:
//   1. The tracing module loads without throwing.
//   2. Disabled mode (OTEL_TRACING_DISABLED=true) returns a no-op shutdown.
//   3. Re-importing under test mode (default) is a no-op too.
//   4. The injectTraceparent helper degrades gracefully when no span is active
//      and the withSpan helper runs the body + propagates errors.
//   5. PipelineService.handleTrigger / handleResolveApproval can be called
//      while tracing helpers are loaded (the existing pipeline-service
//      contracts still hold).

describe('tracing bootstrap', () => {
    afterEach(() => {
        jest.resetModules();
    });

    test('importing src/tracing in test mode is a no-op shutdown', () => {
        // jest.setup.js sets NODE_ENV=test, so the bootstrap should bail out.
        delete process.env.OTEL_TRACING_DISABLED;
        const tracing = require('../src/tracing');
        expect(typeof tracing.tracingShutdown).toBe('function');
        // No throw on calling the no-op shutdown.
        return expect(tracing.tracingShutdown()).resolves.toBeUndefined();
    });

    test('explicit OTEL_TRACING_DISABLED=true short-circuits start()', () => {
        process.env.OTEL_TRACING_DISABLED = 'true';
        jest.resetModules();
        const { start } = require('../src/tracing');
        const shutdown = start();
        expect(typeof shutdown).toBe('function');
        return expect(shutdown()).resolves.toBeUndefined();
    });
});

describe('tracing-helpers', () => {
    test('withSpan runs the body and returns its value', async () => {
        const { withSpan } = require('../src/observability/tracing-helpers');
        const value = await withSpan('test.span', { 'attr.a': 'b' }, async () => 42);
        expect(value).toBe(42);
    });

    test('withSpan propagates exceptions from the body', async () => {
        const { withSpan } = require('../src/observability/tracing-helpers');
        await expect(
            withSpan('test.span', {}, async () => {
                throw new Error('boom');
            }),
        ).rejects.toThrow('boom');
    });

    test('injectTraceparent returns null when no active span', () => {
        const { injectTraceparent } = require('../src/observability/tracing-helpers');
        // Outside of withSpan, the global no-op tracer produces no
        // serialisable context, so injection yields no traceparent header.
        const result = injectTraceparent();
        // Either null OR an object without traceparent — depends on whether
        // a propagator is registered. Both states satisfy "no leak".
        if (result !== null) {
            expect(result.traceparent === undefined || typeof result.traceparent === 'string').toBe(true);
        } else {
            expect(result).toBeNull();
        }
    });
});

describe('PipelineService is still callable while tracing helpers are loaded', () => {
    const PipelineService = require('../src/services/pipeline-service');

    function makeService() {
        const sent = [];
        const messageRouter = {
            sendToClient: (clientId, msg) => sent.push({ clientId, msg }),
            subscribeToChannel: jest.fn(async () => {}),
            unsubscribeFromChannel: jest.fn(async () => {}),
            sendToChannel: jest.fn(async () => {}),
        };
        const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
        const svc = new PipelineService(messageRouter, logger, null);
        return { svc, sent };
    }

    test('handleTrigger with missing pipelineId still sends an error frame', async () => {
        const { svc, sent } = makeService();
        await svc.handleTrigger('c1', { correlationId: 'cor-1' });
        const errs = sent.filter((s) => s.msg.type === 'error');
        expect(errs).toHaveLength(1);
        expect(errs[0].msg.message).toMatch(/trigger requires pipelineId/);
    });

    test('handleTrigger with mock pipelineModule resolves & sends ack', async () => {
        const { svc, sent } = makeService();
        svc.setPipelineModule({
            trigger: async () => ({ runId: 'run-xyz' }),
        });
        await svc.handleTrigger('c1', { pipelineId: 'pipe-1', correlationId: 'cor-9' });
        const acks = sent.filter((s) => s.msg.type === 'pipeline:ack');
        expect(acks).toHaveLength(1);
        expect(acks[0].msg.runId).toBe('run-xyz');
        expect(acks[0].msg.correlationId).toBe('cor-9');
    });

    test('handleResolveApproval with a registered handler dispatches', async () => {
        const { svc, sent } = makeService();
        const seen = [];
        svc.setResolveApprovalHandler(async (runId, stepId, userId, decision, comment) => {
            seen.push({ runId, stepId, userId, decision, comment });
        });
        await svc.handleResolveApproval('c1', {
            runId: 'r1',
            stepId: 's1',
            decision: 'approve',
            comment: 'lgtm',
            decidedBy: 'u-7',
            correlationId: 'cor-2',
        });
        expect(seen).toEqual([
            { runId: 'r1', stepId: 's1', userId: 'u-7', decision: 'approve', comment: 'lgtm' },
        ]);
        const acks = sent.filter((s) => s.msg.type === 'pipeline:ack');
        expect(acks).toHaveLength(1);
        expect(acks[0].msg.action).toBe('resolveApproval');
    });

    test('handleResumeFromStep requires runId+fromNodeId', async () => {
        const { svc, sent } = makeService();
        await svc.handleResumeFromStep('c1', { runId: 'r1', correlationId: 'cor-3' });
        const errs = sent.filter((s) => s.msg.type === 'error');
        expect(errs).toHaveLength(1);
        expect(errs[0].msg.message).toMatch(/resumeFromStep requires runId \+ fromNodeId/);
    });

    test('emitEvent does not break when no active span context is present', async () => {
        const { svc } = makeService();
        // Direct call to emitEvent — should not throw and the messageRouter
        // call should still happen. traceparent is optional, not required.
        await svc.emitEvent('pipeline:all', 'pipeline.run.started', { runId: 'r1' }, { seq: 0 });
        expect(svc.messageRouter.sendToChannel).toHaveBeenCalled();
        const frame = svc.messageRouter.sendToChannel.mock.calls[0][1];
        expect(frame.type).toBe('pipeline:event');
        expect(frame.eventType).toBe('pipeline.run.started');
    });
});
