// test/pipeline-service-cancel-resume.test.js
//
// Tests for previously uncovered error paths in:
//   - handleCancel: cancelHandler throws
//   - handleResumeFromStep: not-wired + throws

'use strict';

const { EventEmitter } = require('events');
const PipelineService = require('../src/services/pipeline-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeRouter() {
    const sent = [];
    return {
        sent,
        sendToClient: jest.fn((clientId, msg) => sent.push({ clientId, message: msg })),
        async sendToChannel() {},
        async subscribeToChannel() {},
        async unsubscribeFromChannel() {},
    };
}

afterEach(() => jest.clearAllMocks());

// ─── handleCancel: throw path ────────────────────────────────────────────────

describe('PipelineService — handleCancel: throw path', () => {
    test('cancelHandler throws → error frame "cancel failed: <message>"', async () => {
        const router = makeRouter();
        const svc = new PipelineService(router, new NoopLogger(), null, {});
        svc.setCancelHandler(jest.fn().mockRejectedValue(new Error('DDB delete timeout')));

        await svc.handleCancel('c1', { runId: 'r1', correlationId: 'corr-c' });

        expect(router.sent).toHaveLength(1);
        expect(router.sent[0].message.type).toBe('error');
        expect(router.sent[0].message.message).toMatch(/cancel failed.*DDB delete timeout/i);
        expect(router.sent[0].message.correlationId).toBe('corr-c');
    });

    test('cancelHandler throws non-Error → error frame still sent', async () => {
        const router = makeRouter();
        const svc = new PipelineService(router, new NoopLogger(), null, {});
        svc.setCancelHandler(jest.fn().mockRejectedValue('string rejection'));

        await svc.handleCancel('c1', { runId: 'r1' });

        expect(router.sent[0].message.type).toBe('error');
        expect(router.sent[0].message.message).toMatch(/cancel failed/i);
    });

    test('cancelHandler throws → error sent to correct clientId', async () => {
        const router = makeRouter();
        const svc = new PipelineService(router, new NoopLogger(), null, {});
        svc.setCancelHandler(jest.fn().mockRejectedValue(new Error('boom')));

        await svc.handleCancel('client-99', { runId: 'r1' });

        expect(router.sent[0].clientId).toBe('client-99');
    });
});

// ─── handleResumeFromStep: not-wired path ────────────────────────────────────

describe('PipelineService — handleResumeFromStep: not wired', () => {
    test('sends "not wired" error when no pipelineModule and no eventSource', async () => {
        const router = makeRouter();
        // eventSource: null → no fallback
        const svc = new PipelineService(router, new NoopLogger(), null, { eventSource: null });

        await svc.handleResumeFromStep('c1', {
            runId: 'r1', fromNodeId: 'n1', correlationId: 'corr-nw',
        });

        expect(router.sent).toHaveLength(1);
        expect(router.sent[0].message.type).toBe('error');
        expect(router.sent[0].message.message).toMatch(/not wired/i);
        expect(router.sent[0].message.correlationId).toBe('corr-nw');
    });

    test('sends "not wired" when eventSource lacks emit', async () => {
        const router = makeRouter();
        const svc = new PipelineService(router, new NoopLogger(), null, {
            eventSource: { on() {} }, // no emit
        });

        await svc.handleResumeFromStep('c1', { runId: 'r1', fromNodeId: 'n1' });

        expect(router.sent[0].message.type).toBe('error');
        expect(router.sent[0].message.message).toMatch(/not wired/i);
    });
});

// ─── handleResumeFromStep: throw path ───────────────────────────────────────

describe('PipelineService — handleResumeFromStep: throw path', () => {
    test('pipelineModule.resumeFromStep throws → error frame sent', async () => {
        const router = makeRouter();
        const svc = new PipelineService(router, new NoopLogger(), null, {});
        svc.setPipelineModule({
            resumeFromStep: jest.fn().mockRejectedValue(new Error('executor rejected')),
        });

        await svc.handleResumeFromStep('c1', {
            runId: 'r1', fromNodeId: 'n1', correlationId: 'corr-rfs',
        });

        expect(router.sent).toHaveLength(1);
        expect(router.sent[0].message.type).toBe('error');
        expect(router.sent[0].message.message).toMatch(/resumeFromStep failed.*executor rejected/i);
        expect(router.sent[0].message.correlationId).toBe('corr-rfs');
    });

    test('resumeFromStep throws non-Error → error frame still sent', async () => {
        const router = makeRouter();
        const svc = new PipelineService(router, new NoopLogger(), null, {});
        svc.setPipelineModule({
            resumeFromStep: jest.fn().mockRejectedValue(42),
        });

        await svc.handleResumeFromStep('c1', { runId: 'r1', fromNodeId: 'n1' });

        expect(router.sent[0].message.type).toBe('error');
        expect(router.sent[0].message.message).toMatch(/resumeFromStep failed/i);
    });

    test('resumeFromStep throws → error sent to correct clientId', async () => {
        const router = makeRouter();
        const svc = new PipelineService(router, new NoopLogger(), null, {});
        svc.setPipelineModule({
            resumeFromStep: jest.fn().mockRejectedValue(new Error('crash')),
        });

        await svc.handleResumeFromStep('client-77', { runId: 'r1', fromNodeId: 'n1' });

        expect(router.sent[0].clientId).toBe('client-77');
    });
});
