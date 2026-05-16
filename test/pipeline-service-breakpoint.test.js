// test/pipeline-service-breakpoint.test.js
//
// Tests for PipelineService.handleResolveBreakpoint — zero prior coverage.

'use strict';

const PipelineService = require('../src/services/pipeline-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeService(opts = {}) {
    const sent = [];
    const router = {
        sent,
        sendToClient: jest.fn((clientId, msg) => sent.push({ clientId, message: msg })),
        async sendToChannel() {},
        async subscribeToChannel() {},
        async unsubscribeFromChannel() {},
    };
    const logger = opts.logger || new NoopLogger();
    const svc = new PipelineService(router, logger, null, {});
    if (opts.pipelineModule) svc.setPipelineModule(opts.pipelineModule);
    return { svc, router, sent };
}

afterEach(() => jest.clearAllMocks());

// ─── Validation errors ───────────────────────────────────────────────────────

describe('PipelineService — handleResolveBreakpoint: validation', () => {
    test('missing runId sends error frame', async () => {
        const { svc, sent } = makeService();

        await svc.handleResolveBreakpoint('c1', { stepId: 's1', action: 'continue' });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/runId.*stepId|stepId.*runId/i);
    });

    test('missing stepId sends error frame', async () => {
        const { svc, sent } = makeService();

        await svc.handleResolveBreakpoint('c1', { runId: 'r1', action: 'continue' });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/runId.*stepId|stepId.*runId/i);
    });

    test('null data sends error frame', async () => {
        const { svc, sent } = makeService();

        await svc.handleResolveBreakpoint('c1', null);

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
    });

    test('invalid action sends error frame listing valid options', async () => {
        const { svc, sent } = makeService();

        await svc.handleResolveBreakpoint('c1', {
            runId: 'r1',
            stepId: 's1',
            action: 'jump_to_end',
        });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/continue|step_over|resume_all/i);
    });

    test('correlationId is included in validation error frame', async () => {
        const { svc, sent } = makeService();

        await svc.handleResolveBreakpoint('c1', {
            runId: 'r1',
            // stepId missing
            correlationId: 'corr-99',
        });

        expect(sent[0].message.correlationId).toBe('corr-99');
    });
});

// ─── No pipelineModule ───────────────────────────────────────────────────────

describe('PipelineService — handleResolveBreakpoint: no pipelineModule', () => {
    test('sends "not available" error when pipelineModule is absent', async () => {
        const { svc, sent } = makeService(); // no pipelineModule

        await svc.handleResolveBreakpoint('c1', { runId: 'r1', stepId: 's1' });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/not available|no pipelineModule/i);
    });

    test('sends "not available" error when pipelineModule lacks resolveBreakpoint', async () => {
        const { svc, sent } = makeService({
            pipelineModule: { trigger: jest.fn() }, // resolveBreakpoint absent
        });

        await svc.handleResolveBreakpoint('c1', { runId: 'r1', stepId: 's1' });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/not available|no pipelineModule/i);
    });
});

// ─── Happy path ──────────────────────────────────────────────────────────────

describe('PipelineService — handleResolveBreakpoint: happy path', () => {
    test('calls pipelineModule.resolveBreakpoint with runId + stepId + action', async () => {
        const resolveBreakpoint = jest.fn();
        const { svc, sent } = makeService({ pipelineModule: { resolveBreakpoint } });

        await svc.handleResolveBreakpoint('c1', {
            runId: 'r1',
            stepId: 's1',
            action: 'step_over',
        });

        expect(resolveBreakpoint).toHaveBeenCalledWith('r1', 's1', 'step_over');
        expect(sent).toHaveLength(1);
    });

    test('sends pipeline:ack frame with runId, stepId, resolvedAction', async () => {
        const { svc, sent } = makeService({
            pipelineModule: { resolveBreakpoint: jest.fn() },
        });

        await svc.handleResolveBreakpoint('c1', {
            runId: 'r1',
            stepId: 's1',
            action: 'resume_all',
        });

        const msg = sent[0].message;
        expect(msg.type).toBe('pipeline:ack');
        expect(msg.action).toBe('resolveBreakpoint');
        expect(msg.runId).toBe('r1');
        expect(msg.stepId).toBe('s1');
        expect(msg.resolvedAction).toBe('resume_all');
        expect(typeof msg.timestamp).toBe('string');
    });

    test('defaults action to "continue" when not provided', async () => {
        const resolveBreakpoint = jest.fn();
        const { svc } = makeService({ pipelineModule: { resolveBreakpoint } });

        await svc.handleResolveBreakpoint('c1', { runId: 'r1', stepId: 's1' });

        expect(resolveBreakpoint).toHaveBeenCalledWith('r1', 's1', 'continue');
    });

    test('includes correlationId in ack frame when provided', async () => {
        const { svc, sent } = makeService({
            pipelineModule: { resolveBreakpoint: jest.fn() },
        });

        await svc.handleResolveBreakpoint('c1', {
            runId: 'r1',
            stepId: 's1',
            action: 'continue',
            correlationId: 'corr-bp-42',
        });

        expect(sent[0].message.correlationId).toBe('corr-bp-42');
    });

    test('all three valid actions are accepted', async () => {
        for (const action of ['continue', 'step_over', 'resume_all']) {
            const resolveBreakpoint = jest.fn();
            const { svc, sent } = makeService({ pipelineModule: { resolveBreakpoint } });

            await svc.handleResolveBreakpoint('c1', { runId: 'r1', stepId: 's1', action });

            expect(resolveBreakpoint).toHaveBeenCalledWith('r1', 's1', action);
            expect(sent[0].message.type).toBe('pipeline:ack');
            jest.clearAllMocks();
        }
    });
});

// ─── Error path ──────────────────────────────────────────────────────────────

describe('PipelineService — handleResolveBreakpoint: error handling', () => {
    test('resolveBreakpoint throws → sends error frame with message', async () => {
        const resolveBreakpoint = jest.fn().mockImplementation(() => {
            throw new Error('breakpoint registry unavailable');
        });
        const { svc, sent } = makeService({ pipelineModule: { resolveBreakpoint } });

        await svc.handleResolveBreakpoint('c1', { runId: 'r1', stepId: 's1' });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/breakpoint registry unavailable/);
    });

    test('resolveBreakpoint throws → error frame sent to correct clientId', async () => {
        const resolveBreakpoint = jest.fn().mockImplementation(() => {
            throw new Error('crash');
        });
        const { svc, sent } = makeService({ pipelineModule: { resolveBreakpoint } });

        await svc.handleResolveBreakpoint('c99', { runId: 'r1', stepId: 's1' });

        expect(sent[0].clientId).toBe('c99');
    });

    test('resolveBreakpoint throws non-Error → error frame is still sent', async () => {
        const resolveBreakpoint = jest.fn().mockImplementation(() => {
            // eslint-disable-next-line no-throw-literal
            throw 'string error';
        });
        const { svc, sent } = makeService({ pipelineModule: { resolveBreakpoint } });

        await svc.handleResolveBreakpoint('c1', { runId: 'r1', stepId: 's1' });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
    });
});
