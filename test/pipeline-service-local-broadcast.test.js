// test/pipeline-service-local-broadcast.test.js
//
// Tests for PipelineService methods with zero prior coverage:
//   _broadcastToLocalSubscribers — local fan-out when messageRouter is null
//   emitEvent (null-router path) — delegates to _broadcastToLocalSubscribers
//   emitEvent (missing channel/eventType) — logs warn and returns
//   sendToClient / sendError — null-router and correlationId branches
//   configuration setters — setPipelineModule, setEventSource,
//                           setCancelHandler, setResolveApprovalHandler

'use strict';

const PipelineService = require('../src/services/pipeline-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class SpyLogger {
    constructor() { this.warns = []; this.errors = []; this.debugs = []; }
    debug(msg) { this.debugs.push(msg); }
    info() {}
    warn(msg, meta) { this.warns.push({ msg, meta }); }
    error(msg, meta) { this.errors.push({ msg, meta }); }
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

function makeNullRouterService(opts = {}) {
    const logger = opts.logger || new NoopLogger();
    // null messageRouter triggers the local-broadcast path in emitEvent/sendToClient
    const svc = new PipelineService(null, logger, null, {});
    return { svc, logger };
}

function makeRouterService(opts = {}) {
    const router = makeRouter();
    const logger = opts.logger || new NoopLogger();
    const svc = new PipelineService(router, logger, null, {});
    return { svc, router, logger };
}

afterEach(() => jest.clearAllMocks());

// Helper: create a null-router service with an overridden sendToClient
function makeNullRouterServiceWithCapture() {
    const sent = [];
    const svc = new PipelineService(null, new NoopLogger(), null, {});
    svc.sendToClient = (clientId, message) => sent.push({ clientId, message });
    return { svc, sent };
}

// ─── _broadcastToLocalSubscribers ────────────────────────────────────────────

describe('PipelineService — _broadcastToLocalSubscribers', () => {
    test('sends message to every client subscribed to the channel', () => {
        const { svc, sent } = makeNullRouterServiceWithCapture();
        svc.clientChannels.set('c1', new Set(['pipeline:all']));
        svc.clientChannels.set('c2', new Set(['pipeline:all']));
        svc.clientChannels.set('c3', new Set(['pipeline:approvals']));

        const msg = { type: 'pipeline:event', eventType: 'run.started' };
        svc._broadcastToLocalSubscribers('pipeline:all', msg);

        const sentIds = sent.map((s) => s.clientId);
        expect(sentIds).toContain('c1');
        expect(sentIds).toContain('c2');
        expect(sentIds).not.toContain('c3');
    });

    test('is a no-op when no client is subscribed to the channel', () => {
        const { svc, sent } = makeNullRouterServiceWithCapture();
        svc.clientChannels.set('c1', new Set(['pipeline:approvals']));

        svc._broadcastToLocalSubscribers('pipeline:all', { type: 'pipeline:event' });

        expect(sent).toHaveLength(0);
    });

    test('is a no-op when clientChannels is empty', () => {
        const { svc, sent } = makeNullRouterServiceWithCapture();

        svc._broadcastToLocalSubscribers('pipeline:all', { type: 'pipeline:event' });

        expect(sent).toHaveLength(0);
    });

    test('sends same message object to multiple subscribers', () => {
        const { svc, sent } = makeNullRouterServiceWithCapture();
        svc.clientChannels.set('c1', new Set(['pipeline:run:r1']));
        svc.clientChannels.set('c2', new Set(['pipeline:run:r1']));
        svc.clientChannels.set('c3', new Set(['pipeline:run:r1']));

        const msg = { type: 'pipeline:event', eventType: 'step.completed' };
        svc._broadcastToLocalSubscribers('pipeline:run:r1', msg);

        expect(sent).toHaveLength(3);
        sent.forEach(({ message }) => expect(message).toBe(msg));
    });
});

// ─── emitEvent — null messageRouter path ─────────────────────────────────────

describe('PipelineService — emitEvent (null messageRouter)', () => {
    test('broadcasts to all local subscribers when messageRouter is null', async () => {
        const { svc, sent } = makeNullRouterServiceWithCapture();
        svc.clientChannels.set('c1', new Set(['pipeline:all']));

        await svc.emitEvent('pipeline:all', 'pipeline.run.started', { runId: 'r1' });

        expect(sent).toHaveLength(1);
        expect(sent[0].clientId).toBe('c1');
        expect(sent[0].message.type).toBe('pipeline:event');
        expect(sent[0].message.eventType).toBe('pipeline.run.started');
    });

    test('includes channel in the broadcast frame', async () => {
        const { svc, sent } = makeNullRouterServiceWithCapture();
        svc.clientChannels.set('c1', new Set(['pipeline:run:r2']));

        await svc.emitEvent('pipeline:run:r2', 'pipeline.step.completed', { stepId: 's1' });

        expect(sent[0].message.channel).toBe('pipeline:run:r2');
    });

    test('only broadcasts to subscribers of the target channel (not others)', async () => {
        const { svc, sent } = makeNullRouterServiceWithCapture();
        svc.clientChannels.set('c1', new Set(['pipeline:approvals']));
        svc.clientChannels.set('c2', new Set(['pipeline:all']));

        await svc.emitEvent('pipeline:all', 'pipeline.run.started', {});

        expect(sent.map((s) => s.clientId)).toEqual(['c2']);
    });
});

// ─── emitEvent — missing channel/eventType guard ──────────────────────────────

describe('PipelineService — emitEvent (missing channel/eventType)', () => {
    test('logs warn and returns early when channel is missing', async () => {
        const logger = new SpyLogger();
        const { svc } = makeRouterService({ logger });

        await svc.emitEvent(null, 'pipeline.run.started', {});

        expect(logger.warns.some(({ msg }) => /missing/.test(msg))).toBe(true);
    });

    test('logs warn and returns early when eventType is missing', async () => {
        const logger = new SpyLogger();
        const { svc, router } = makeRouterService({ logger });

        await svc.emitEvent('pipeline:all', null, {});

        expect(logger.warns.some(({ msg }) => /missing/.test(msg))).toBe(true);
        expect(router.sent).toHaveLength(0);
    });

    test('logs warn and returns early when both are missing', async () => {
        const logger = new SpyLogger();
        const { svc } = makeRouterService({ logger });

        await svc.emitEvent(null, null, {});

        expect(logger.warns.length).toBeGreaterThan(0);
    });
});

// ─── sendToClient — null messageRouter path ───────────────────────────────────

describe('PipelineService — sendToClient', () => {
    test('delegates to messageRouter when present', () => {
        const { svc, router } = makeRouterService();

        svc.sendToClient('c1', { type: 'pipeline:ack' });

        expect(router.sendToClient).toHaveBeenCalledWith('c1', { type: 'pipeline:ack' });
    });

    test('is a no-op when messageRouter is null (no throw)', () => {
        const { svc } = makeNullRouterService();

        expect(() => svc.sendToClient('c1', { type: 'pipeline:ack' })).not.toThrow();
    });
});

// ─── sendError — correlationId branching ──────────────────────────────────────

describe('PipelineService — sendError', () => {
    test('sends error frame with type=error and service=pipeline', () => {
        const { svc, router } = makeRouterService();

        svc.sendError('c1', 'not authorized');

        expect(router.sendToClient).toHaveBeenCalledTimes(1);
        const [, msg] = router.sendToClient.mock.calls[0];
        expect(msg.type).toBe('error');
        expect(msg.service).toBe('pipeline');
        expect(msg.message).toBe('not authorized');
    });

    test('omits correlationId when not provided', () => {
        const { svc, router } = makeRouterService();

        svc.sendError('c1', 'oops');

        const [, msg] = router.sendToClient.mock.calls[0];
        expect('correlationId' in msg).toBe(false);
    });

    test('includes correlationId when provided', () => {
        const { svc, router } = makeRouterService();

        svc.sendError('c1', 'forbidden', 'corr-123');

        const [, msg] = router.sendToClient.mock.calls[0];
        expect(msg.correlationId).toBe('corr-123');
    });

    test('includes timestamp in the error frame', () => {
        const { svc, router } = makeRouterService();

        svc.sendError('c1', 'server error');

        const [, msg] = router.sendToClient.mock.calls[0];
        expect(typeof msg.timestamp).toBe('string');
        expect(msg.timestamp.length).toBeGreaterThan(0);
    });
});

// ─── Configuration setters ────────────────────────────────────────────────────

describe('PipelineService — configuration setters', () => {
    test('setPipelineModule stores the module reference', () => {
        const { svc } = makeRouterService();
        const mod = { trigger: jest.fn() };

        svc.setPipelineModule(mod);

        expect(svc.pipelineModule).toBe(mod);
    });

    test('setEventSource stores the event source reference', () => {
        const { svc } = makeRouterService();
        const source = { emit: jest.fn() };

        svc.setEventSource(source);

        expect(svc.eventSource).toBe(source);
    });

    test('setCancelHandler stores the handler', () => {
        const { svc } = makeRouterService();
        const handler = jest.fn();

        svc.setCancelHandler(handler);

        expect(svc.cancelHandler).toBe(handler);
    });

    test('setResolveApprovalHandler stores the handler', () => {
        const { svc } = makeRouterService();
        const handler = jest.fn();

        svc.setResolveApprovalHandler(handler);

        expect(svc.resolveApprovalHandler).toBe(handler);
    });

    test('setters are independent — setting one does not clear others', () => {
        const { svc } = makeRouterService();
        const mod = { trigger: jest.fn() };
        const handler = jest.fn();

        svc.setPipelineModule(mod);
        svc.setCancelHandler(handler);

        expect(svc.pipelineModule).toBe(mod);
        expect(svc.cancelHandler).toBe(handler);
    });
});
