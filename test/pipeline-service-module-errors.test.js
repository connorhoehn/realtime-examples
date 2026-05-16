// test/pipeline-service-module-errors.test.js
//
// Tests for PipelineService pipelineModule integration error paths and the
// createResource fallback in handleTrigger — previously zero coverage.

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
    const svc = new PipelineService(router, opts.logger || new NoopLogger(), null, {});
    if (opts.pipelineModule) svc.setPipelineModule(opts.pipelineModule);
    return { svc, sent };
}

afterEach(() => jest.clearAllMocks());

// ─── handleTrigger: createResource path ──────────────────────────────────────

describe('PipelineService — handleTrigger: createResource fallback', () => {
    test('uses createResource when pipelineModule has it but not trigger', async () => {
        const createResource = jest.fn().mockResolvedValue({
            applicationData: { runId: 'cr-run-1' },
        });
        const { svc, sent } = makeService({ pipelineModule: { createResource } });

        await svc.handleTrigger('c1', { pipelineId: 'pipe-1' });

        expect(createResource).toHaveBeenCalledWith(
            expect.objectContaining({ applicationData: expect.objectContaining({ pipelineId: 'pipe-1' }) })
        );
        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('pipeline:ack');
        expect(sent[0].message.runId).toBe('cr-run-1');
    });

    test('extracts runId from resource.id when applicationData.runId absent', async () => {
        const createResource = jest.fn().mockResolvedValue({ id: 'cr-run-2', applicationData: {} });
        const { svc, sent } = makeService({ pipelineModule: { createResource } });

        await svc.handleTrigger('c1', { pipelineId: 'pipe-2' });

        expect(sent[0].message.runId).toBe('cr-run-2');
    });

    test('extracts runId from applicationData.id as secondary fallback', async () => {
        const createResource = jest.fn().mockResolvedValue({
            applicationData: { id: 'cr-run-3' },
        });
        const { svc, sent } = makeService({ pipelineModule: { createResource } });

        await svc.handleTrigger('c1', { pipelineId: 'pipe-3' });

        expect(sent[0].message.runId).toBe('cr-run-3');
    });

    test('includes correlationId in ack', async () => {
        const createResource = jest.fn().mockResolvedValue({ applicationData: { runId: 'cr-4' } });
        const { svc, sent } = makeService({ pipelineModule: { createResource } });

        await svc.handleTrigger('c1', { pipelineId: 'pipe-4', correlationId: 'corr-cr' });

        expect(sent[0].message.correlationId).toBe('corr-cr');
    });

    test('passes triggerPayload + triggeredBy through to createResource', async () => {
        const createResource = jest.fn().mockResolvedValue({ applicationData: { runId: 'cr-5' } });
        const { svc } = makeService({ pipelineModule: { createResource } });
        const triggeredBy = { userId: 'user-7', triggerType: 'manual' };

        await svc.handleTrigger('c1', {
            pipelineId: 'pipe-5',
            triggerPayload: { key: 'val' },
            triggeredBy,
        });

        const call = createResource.mock.calls[0][0];
        expect(call.applicationData.triggerPayload).toEqual({ key: 'val' });
        expect(call.applicationData.triggeredBy).toBe(triggeredBy);
    });
});

// ─── handleTrigger: throw path ───────────────────────────────────────────────

describe('PipelineService — handleTrigger: throw paths', () => {
    test('pipelineModule.trigger throws → error frame sent', async () => {
        const trigger = jest.fn().mockRejectedValue(new Error('executor unavailable'));
        const { svc, sent } = makeService({ pipelineModule: { trigger } });

        await svc.handleTrigger('c1', { pipelineId: 'pipe-x', correlationId: 'corr-t' });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/trigger failed.*executor unavailable/i);
        expect(sent[0].message.correlationId).toBe('corr-t');
    });

    test('createResource throws → error frame sent', async () => {
        const createResource = jest.fn().mockRejectedValue(new Error('db write failed'));
        const { svc, sent } = makeService({ pipelineModule: { createResource } });

        await svc.handleTrigger('c1', { pipelineId: 'pipe-y' });

        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/trigger failed.*db write failed/i);
    });
});

// ─── handleGetRun: throw path ────────────────────────────────────────────────

describe('PipelineService — handleGetRun: throw path', () => {
    test('pipelineModule.getRun throws → error frame sent', async () => {
        const getRun = jest.fn().mockRejectedValue(new Error('DDB read timeout'));
        const { svc, sent } = makeService({ pipelineModule: { getRun } });

        await svc.handleGetRun('c1', { runId: 'r1', correlationId: 'corr-gr' });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/getRun failed.*DDB read timeout/i);
        expect(sent[0].message.correlationId).toBe('corr-gr');
    });

    test('getRun throws non-Error → error frame still sent', async () => {
        const getRun = jest.fn().mockRejectedValue('string error');
        const { svc, sent } = makeService({ pipelineModule: { getRun } });

        await svc.handleGetRun('c1', { runId: 'r2' });

        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/getRun failed/i);
    });
});

// ─── handleGetHistory: throw path ────────────────────────────────────────────

describe('PipelineService — handleGetHistory: throw path', () => {
    test('pipelineModule.getHistory throws → error frame sent', async () => {
        const getHistory = jest.fn().mockRejectedValue(new Error('GSI query failed'));
        const { svc, sent } = makeService({ pipelineModule: { getHistory } });

        await svc.handleGetHistory('c1', { runId: 'r1', correlationId: 'corr-gh' });

        expect(sent).toHaveLength(1);
        expect(sent[0].message.type).toBe('error');
        expect(sent[0].message.message).toMatch(/getHistory failed.*GSI query failed/i);
        expect(sent[0].message.correlationId).toBe('corr-gh');
    });

    test('getHistory throws non-Error → error frame still sent', async () => {
        const getHistory = jest.fn().mockRejectedValue(42);
        const { svc, sent } = makeService({ pipelineModule: { getHistory } });

        await svc.handleGetHistory('c1', { runId: 'r1' });

        expect(sent[0].message.type).toBe('error');
    });

    test('fromVersion defaults to 0 when not provided', async () => {
        const getHistory = jest.fn().mockResolvedValue([]);
        const { svc, sent } = makeService({ pipelineModule: { getHistory } });

        await svc.handleGetHistory('c1', { runId: 'r1' });

        expect(getHistory).toHaveBeenCalledWith('r1', 0);
        expect(sent[0].message.fromVersion).toBe(0);
    });
});
