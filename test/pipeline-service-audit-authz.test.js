// test/pipeline-service-audit-authz.test.js
//
// Phase 52 — verify PipelineService wiring of:
//   - audit log appends on trigger/approval/cancel
//   - approval authz predicate denial → AUTH_FORBIDDEN error frame
//   - userId resolution via messageRouter.getClientData()

'use strict';

const { EventEmitter } = require('events');
const PipelineService = require('../src/services/pipeline-service');
const { AuditLog } = require('../src/services/audit-log');
const { createDefaultApprovalAuthz } = require('../src/services/approval-authz');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeRouter(userMap = {}) {
    const sent = [];
    return {
        sent,
        sendToClient: (clientId, msg) => sent.push({ clientId, message: msg }),
        async sendToChannel() {},
        async subscribeToChannel() {},
        async unsubscribeFromChannel() {},
        // Phase 52 uses this to map clientId → authenticated userId.
        getClientData(clientId) {
            const userId = userMap[clientId];
            if (!userId) return null;
            return { clientId, userContext: { userId }, metadata: { userContext: { userId } } };
        },
    };
}

describe('PipelineService — audit log integration', () => {
    test('handleTrigger appends pipeline.trigger entry with actor + runId', async () => {
        const router = makeRouter({ 'c1': 'alice' });
        const audit = new AuditLog(null, 'pipeline-audit');
        const svc = new PipelineService(router, new NoopLogger(), null, {
            eventSource: new EventEmitter(),
            auditLog: audit,
        });

        await svc.handleAction('c1', 'trigger', {
            pipelineId: 'pipe-1',
            triggerPayload: {},
            correlationId: 'cid-trig',
        });

        // give the void _audit microtask a tick
        await new Promise((r) => setImmediate(r));

        const entries = await audit.list({ resourceId: 'pipe-1' });
        expect(entries.length).toBe(1);
        expect(entries[0].action).toBe('pipeline.trigger');
        expect(entries[0].actorUserId).toBe('alice');
        expect(entries[0].resourceId).toBe('pipe-1');
        expect(entries[0].runId).toMatch(/^mock-/);
    });

    test('handleCancel appends pipeline.cancel entry', async () => {
        const router = makeRouter({ 'c1': 'bob' });
        const audit = new AuditLog(null, 'pipeline-audit');
        const svc = new PipelineService(router, new NoopLogger(), null, {
            eventSource: new EventEmitter(),
            auditLog: audit,
        });

        await svc.handleAction('c1', 'cancel', { runId: 'run-99' });
        await new Promise((r) => setImmediate(r));

        const entries = await audit.list({ resourceId: 'run-99' });
        expect(entries.length).toBe(1);
        expect(entries[0].action).toBe('pipeline.cancel');
        expect(entries[0].actorUserId).toBe('bob');
        expect(entries[0].runId).toBe('run-99');
    });

    test('handleResolveApproval appends with decision + reason', async () => {
        const router = makeRouter({ 'c1': 'alice' });
        const audit = new AuditLog(null, 'pipeline-audit');
        const svc = new PipelineService(router, new NoopLogger(), null, {
            eventSource: new EventEmitter(),
            auditLog: audit,
        });

        await svc.handleAction('c1', 'resolveApproval', {
            runId: 'run-42',
            stepId: 'step-A',
            decision: 'approve',
            decidedBy: 'alice',
            comment: 'lgtm',
        });
        await new Promise((r) => setImmediate(r));

        const entries = await audit.list({ resourceId: 'run-42' });
        expect(entries.length).toBe(1);
        expect(entries[0].action).toBe('pipeline.approval.resolve');
        expect(entries[0].decision).toBe('approve');
        expect(entries[0].reason).toBe('lgtm');
        expect(entries[0].actorUserId).toBe('alice');
    });

    test('audit append failure does NOT block the operation (still ACKed)', async () => {
        const router = makeRouter({ 'c1': 'alice' });
        // Stub auditLog whose append throws — make sure trigger still ACKs.
        const audit = {
            append: jest.fn().mockRejectedValue(new Error('ddb down')),
        };
        const svc = new PipelineService(router, new NoopLogger(), null, {
            eventSource: new EventEmitter(),
            auditLog: audit,
        });

        await svc.handleAction('c1', 'trigger', {
            pipelineId: 'pipe-1',
            correlationId: 'cid-ack',
        });
        await new Promise((r) => setImmediate(r));

        const ack = router.sent.find((s) => s.message.type === 'pipeline:ack');
        expect(ack).toBeDefined();
        expect(ack.message.action).toBe('trigger');
        expect(audit.append).toHaveBeenCalled();
    });

    test('actor falls back to "anonymous" when no userContext present', async () => {
        const router = makeRouter(); // empty user map
        const audit = new AuditLog(null, 'pipeline-audit');
        const svc = new PipelineService(router, new NoopLogger(), null, {
            eventSource: new EventEmitter(),
            auditLog: audit,
        });

        await svc.handleAction('c-anon', 'trigger', { pipelineId: 'pipe-1' });
        await new Promise((r) => setImmediate(r));

        const entries = await audit.list({ resourceId: 'pipe-1' });
        expect(entries[0].actorUserId).toBe('anonymous');
    });
});

describe('PipelineService — approval authorization', () => {
    test('denied user → AUTH_FORBIDDEN error frame, handler NOT called', async () => {
        const router = makeRouter({ 'c1': 'eve' });
        const audit = new AuditLog(null, 'pipeline-audit');
        const handler = jest.fn().mockResolvedValue(undefined);
        const authz = createDefaultApprovalAuthz({ approvers: 'alice,bob' });
        const svc = new PipelineService(router, new NoopLogger(), null, {
            eventSource: new EventEmitter(),
            auditLog: audit,
            approvalAuthz: authz,
            resolveApprovalHandler: handler,
        });

        await svc.handleAction('c1', 'resolveApproval', {
            runId: 'run-1',
            stepId: 's1',
            decision: 'approve',
            decidedBy: 'eve',
            correlationId: 'cid-deny',
        });
        await new Promise((r) => setImmediate(r));

        expect(handler).not.toHaveBeenCalled();
        const err = router.sent.find((s) => s.message.type === 'error');
        expect(err).toBeDefined();
        expect(err.message.message).toMatch(/AUTH_FORBIDDEN/);
        expect(err.message.correlationId).toBe('cid-deny');

        // denial is also recorded in audit
        const entries = await audit.list({ resourceId: 'run-1' });
        expect(entries.length).toBe(1);
        expect(entries[0].metadata.denied).toBe(true);
        expect(entries[0].metadata.reason).toBe('AUTH_FORBIDDEN');
    });

    test('authorized user → handler invoked + ack sent', async () => {
        const router = makeRouter({ 'c1': 'alice' });
        const handler = jest.fn().mockResolvedValue(undefined);
        const authz = createDefaultApprovalAuthz({ approvers: 'alice,bob' });
        const svc = new PipelineService(router, new NoopLogger(), null, {
            eventSource: new EventEmitter(),
            approvalAuthz: authz,
            resolveApprovalHandler: handler,
        });

        await svc.handleAction('c1', 'resolveApproval', {
            runId: 'run-1',
            stepId: 's1',
            decision: 'approve',
            decidedBy: 'alice',
            correlationId: 'cid-ok',
        });

        expect(handler).toHaveBeenCalledWith('run-1', 's1', 'alice', 'approve', undefined);
        const ack = router.sent.find((s) => s.message.type === 'pipeline:ack');
        expect(ack).toBeDefined();
        expect(ack.message.action).toBe('resolveApproval');
    });

    test('authz predicate throwing → treated as denial', async () => {
        const router = makeRouter({ 'c1': 'alice' });
        const handler = jest.fn();
        const authz = jest.fn().mockRejectedValue(new Error('policy service down'));
        const svc = new PipelineService(router, new NoopLogger(), null, {
            eventSource: new EventEmitter(),
            approvalAuthz: authz,
            resolveApprovalHandler: handler,
        });

        await svc.handleAction('c1', 'resolveApproval', {
            runId: 'r1',
            stepId: 's1',
            decision: 'approve',
            decidedBy: 'alice',
        });

        expect(handler).not.toHaveBeenCalled();
        const err = router.sent.find((s) => s.message.type === 'error');
        expect(err.message.message).toMatch(/AUTH_FORBIDDEN/);
    });

    test('no authz predicate wired → approval proceeds (back-compat)', async () => {
        const router = makeRouter({ 'c1': 'random-user' });
        const handler = jest.fn().mockResolvedValue(undefined);
        const svc = new PipelineService(router, new NoopLogger(), null, {
            eventSource: new EventEmitter(),
            resolveApprovalHandler: handler,
        });

        await svc.handleAction('c1', 'resolveApproval', {
            runId: 'r1',
            stepId: 's1',
            decision: 'reject',
            decidedBy: 'random-user',
        });

        expect(handler).toHaveBeenCalled();
    });

    test('NFR #176: a wire decidedBy never stands in for the socket identity', async () => {
        // No user map entry for c1; decidedBy names an allowlisted approver.
        // Before #176 the service fell back to it, so anyone could approve
        // by naming an approver.
        const router = makeRouter();
        const handler = jest.fn().mockResolvedValue(undefined);
        const authz = createDefaultApprovalAuthz({ approvers: 'wire-bob' });
        const svc = new PipelineService(router, new NoopLogger(), null, {
            eventSource: new EventEmitter(),
            approvalAuthz: authz,
            resolveApprovalHandler: handler,
        });

        await svc.handleAction('c1', 'resolveApproval', {
            runId: 'r1',
            stepId: 's1',
            decision: 'approve',
            decidedBy: 'wire-bob',
        });

        expect(handler).not.toHaveBeenCalled();
    });
});
