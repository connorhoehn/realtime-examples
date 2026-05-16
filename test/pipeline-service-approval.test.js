// test/pipeline-service-approval.test.js
//
// Tests for PipelineService.handleResolveApproval — validation + error paths
// previously uncovered (only the two happy paths existed in pipeline-service.test.js).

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

function makeService(opts = {}) {
    const router = makeRouter();
    const eventSource = opts.eventSource !== undefined ? opts.eventSource : new EventEmitter();
    const logger = opts.logger || new NoopLogger();
    const svc = new PipelineService(router, logger, null, { eventSource });
    if (opts.resolveApprovalHandler) svc.setResolveApprovalHandler(opts.resolveApprovalHandler);
    return { svc, router, sent: router.sent, eventSource };
}

afterEach(() => jest.clearAllMocks());

// ─── Validation errors ───────────────────────────────────────────────────────

describe('PipelineService — handleResolveApproval: validation', () => {
    test('missing runId sends error frame', async () => {
        const { svc, sent } = makeService();

        await svc.handleResolveApproval('c1', {
            stepId: 's1', decision: 'approve',
        });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/runId.*stepId|stepId.*runId/i);
    });

    test('missing stepId sends error frame', async () => {
        const { svc, sent } = makeService();

        await svc.handleResolveApproval('c1', {
            runId: 'r1', decision: 'approve',
        });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/runId.*stepId|stepId.*runId/i);
    });

    test('null data sends error frame (missing both runId + stepId)', async () => {
        const { svc, sent } = makeService();

        await svc.handleResolveApproval('c1', null);

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
    });

    test('invalid decision sends error with "approve" and "reject" mentioned', async () => {
        const { svc, sent } = makeService();

        await svc.handleResolveApproval('c1', {
            runId: 'r1', stepId: 's1', decision: 'maybe',
        });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/approve/i);
        expect(sent[0].message.message).toMatch(/reject/i);
    });

    test('correlationId propagated in validation error frame', async () => {
        const { svc, sent } = makeService();

        await svc.handleResolveApproval('c1', {
            runId: 'r1', decision: 'approve', correlationId: 'corr-val',
        });

        expect(sent[0].message.correlationId).toBe('corr-val');
    });

    test('invalid-decision correlationId is also propagated', async () => {
        const { svc, sent } = makeService();

        await svc.handleResolveApproval('c1', {
            runId: 'r1', stepId: 's1', decision: 'abstain', correlationId: 'corr-dec',
        });

        expect(sent[0].message.correlationId).toBe('corr-dec');
    });
});

// ─── Not wired (no handler + no eventSource) ─────────────────────────────────

describe('PipelineService — handleResolveApproval: not wired', () => {
    test('sends "not wired" error when no handler and no eventSource', async () => {
        // Pass eventSource: null explicitly so it is absent
        const router = makeRouter();
        const svc = new PipelineService(router, new NoopLogger(), null, { eventSource: null });

        await svc.handleResolveApproval('c1', {
            runId: 'r1', stepId: 's1', decision: 'approve',
        });

        const msg = router.sent[0]?.message;
        expect(msg?.type).toBe('error');
        expect(msg?.message).toMatch(/not wired/i);
    });

    test('sends "not wired" error when eventSource lacks emit', async () => {
        const router = makeRouter();
        const svc = new PipelineService(router, new NoopLogger(), null, {
            eventSource: { on() {} }, // no emit
        });

        await svc.handleResolveApproval('c1', {
            runId: 'r1', stepId: 's1', decision: 'reject',
        });

        expect(router.sent[0]?.message?.type).toBe('error');
        expect(router.sent[0]?.message?.message).toMatch(/not wired/i);
    });
});

// ─── EventSource fallback (no handler, but eventSource is available) ──────────

describe('PipelineService — handleResolveApproval: eventSource fallback', () => {
    test('emits pipeline.approval.recorded on eventSource', async () => {
        const eventSource = new EventEmitter();
        const events = [];
        eventSource.on('event', (e) => events.push(e));
        const { svc } = makeService({ eventSource });

        await svc.handleResolveApproval('c1', {
            runId: 'r1', stepId: 's1', decision: 'approve', decidedBy: 'user-42',
        });

        expect(events).toHaveLength(1);
        expect(events[0].eventType).toBe('pipeline.approval.recorded');
        expect(events[0].payload.runId).toBe('r1');
        expect(events[0].payload.decision).toBe('approve');
        expect(events[0].payload.userId).toBe('user-42');
    });

    test('sends pipeline:ack after eventSource emit', async () => {
        const { svc, sent } = makeService();

        await svc.handleResolveApproval('c1', {
            runId: 'r1', stepId: 's1', decision: 'reject', correlationId: 'corr-ack',
        });

        const ack = sent.find((s) => s.message.type === 'pipeline:ack');
        expect(ack).toBeDefined();
        expect(ack.message.action).toBe('resolveApproval');
        expect(ack.message.runId).toBe('r1');
        expect(ack.message.stepId).toBe('s1');
        expect(ack.message.correlationId).toBe('corr-ack');
    });
});

// ─── resolveApprovalHandler path ─────────────────────────────────────────────

describe('PipelineService — handleResolveApproval: handler throws', () => {
    test('handler throw → error frame sent with message', async () => {
        const handler = jest.fn().mockRejectedValue(new Error('approval registry down'));
        const { svc, sent } = makeService({ resolveApprovalHandler: handler });

        await svc.handleResolveApproval('c1', {
            runId: 'r1', stepId: 's1', decision: 'approve', correlationId: 'corr-err',
        });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/approval registry down/);
    });

    test('handler throw → correlationId propagated in error frame', async () => {
        const handler = jest.fn().mockRejectedValue(new Error('boom'));
        const { svc, sent } = makeService({ resolveApprovalHandler: handler });

        await svc.handleResolveApproval('c1', {
            runId: 'r1', stepId: 's1', decision: 'reject', correlationId: 'corr-throw',
        });

        expect(sent[0].message.correlationId).toBe('corr-throw');
    });

    test('handler throw → non-Error stringified in error frame', async () => {
        const handler = jest.fn().mockRejectedValue('string rejection');
        const { svc, sent } = makeService({ resolveApprovalHandler: handler });

        await svc.handleResolveApproval('c1', {
            runId: 'r1', stepId: 's1', decision: 'approve',
        });

        expect(sent[0].message.type).toBe('error');
    });

    test('both "approve" and "reject" are valid decisions', async () => {
        for (const decision of ['approve', 'reject']) {
            const handler = jest.fn().mockResolvedValue(undefined);
            const { svc, sent } = makeService({ resolveApprovalHandler: handler });

            await svc.handleResolveApproval('c1', {
                runId: 'r1', stepId: 's1', decision,
            });

            const ack = sent.find((s) => s.message.type === 'pipeline:ack');
            expect(ack).toBeDefined();
            jest.clearAllMocks();
        }
    });
});
