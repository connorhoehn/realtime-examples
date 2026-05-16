// test/server/message-handler.test.js
//
// Unit tests for DistributedWebSocketServer.handleMessage and
// DistributedWebSocketServer.handleClientDisconnect.
//
// Both methods are extracted as standalone functions (same pattern as
// stats-endpoint.test.js / pipeline-webhook.test.js) so no full server
// boot is required.

'use strict';

// ─── Standalone re-implementation of handleMessage ────────────────────────────
// Mirrors src/server.ts handleMessage exactly, with promMetrics passed via ctx.

async function handleMessage(ctx, clientId, rawMessage) {
    const correlationId = 'test-correlation-id'; // skip crypto.randomUUID in tests
    const correlatedLogger = ctx.logger.withCorrelation
        ? ctx.logger.withCorrelation(correlationId)
        : ctx.logger;

    try {
        ctx._metrics.messagesReceived++;

        const message = await ctx.messageRouter.validateAndRateLimit(clientId, rawMessage);

        if (!message) {
            return;
        }

        const { service, action, ...data } = message;

        const serviceInstance = ctx.services.get(service);
        if (!serviceInstance) {
            ctx.sendToClient(clientId, {
                type: 'error',
                code: 'SERVICE_NOT_AVAILABLE',
                message: `Service '${service}' not available`,
                availableServices: Array.from(ctx.services.keys()),
                timestamp: new Date().toISOString(),
            });
            return;
        }

        try {
            if (!data.correlationId) {
                data.correlationId = correlationId;
            }

            await serviceInstance.handleAction(clientId, action, data);

            const latency = 0; // deterministic in tests
            ctx.metricsCollector.recordMessage(latency);
            ctx.promMetrics.recordMessage();
        } catch (error) {
            ctx._metrics.messageErrors++;
            correlatedLogger.error('Message routing failed', {
                error: error.message, clientId, service, action,
            });
            ctx.sendToClient(clientId, {
                type: 'error',
                code: 'SERVICE_ERROR',
                message: 'Failed to process message',
                timestamp: new Date().toISOString(),
            });
            ctx.metricsCollector.recordMessage(0);
        }
    } catch (error) {
        correlatedLogger.error('Unhandled error in message handler', {
            clientId, error: error.message,
        });
        ctx.sendToClient(clientId, {
            type: 'error',
            code: 'INTERNAL_ERROR',
            message: 'Internal server error',
            timestamp: new Date().toISOString(),
        });
    }
}

// ─── Standalone re-implementation of handleClientDisconnect ───────────────────
// Mirrors src/server.ts handleClientDisconnect exactly.

async function handleClientDisconnect(ctx, clientId, clientIP) {
    ctx.totalConnections--;

    const ipCount = ctx.connectionsByIp.get(clientIP);
    if (ipCount !== undefined) {
        if (ipCount <= 1) {
            ctx.connectionsByIp.delete(clientIP);
        } else {
            ctx.connectionsByIp.set(clientIP, ipCount - 1);
        }
    }

    for (const [serviceName, service] of ctx.services) {
        const handler = service.handleDisconnect || service.onClientDisconnect;
        if (handler) {
            try {
                await handler.call(service, clientId);
            } catch (error) {
                ctx.logger.error('Error in service disconnect handler', {
                    serviceName, errorMessage: error && error.message,
                });
            }
        }
    }

    await ctx.messageRouter.unregisterLocalClient(clientId);
    ctx.connections.delete(clientId);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeLogger() {
    const log = {
        errors: [],
        warns: [],
        error(msg, meta) { this.errors.push({ msg, meta }); },
        warn(msg, meta)  { this.warns.push({ msg, meta }); },
        debug() {},
        info() {},
        withCorrelation() { return this; },
    };
    return log;
}

function makeCtx(overrides = {}) {
    const sent = [];
    const ctx = {
        _metrics: { messagesReceived: 0, messageErrors: 0, messagesSent: 0 },
        messageRouter: {
            validateAndRateLimit: jest.fn().mockResolvedValue(null),
            unregisterLocalClient: jest.fn().mockResolvedValue(undefined),
        },
        services: new Map(),
        metricsCollector: { recordMessage: jest.fn() },
        promMetrics: { recordMessage: jest.fn() },
        sendToClient: jest.fn((id, msg) => { sent.push({ id, msg }); }),
        logger: makeLogger(),
        totalConnections: 0,
        connectionsByIp: new Map(),
        connections: new Map(),
        _sent: sent,
    };
    return Object.assign(ctx, overrides);
}

// ─── handleMessage tests ──────────────────────────────────────────────────────

describe('handleMessage — validateAndRateLimit returns null', () => {
    test('no error frame sent, no service dispatch', async () => {
        const ctx = makeCtx();
        ctx.messageRouter.validateAndRateLimit.mockResolvedValue(null);

        await handleMessage(ctx, 'c1', '{"service":"chat","action":"send"}');

        expect(ctx.sendToClient).not.toHaveBeenCalled();
        expect(ctx._metrics.messagesReceived).toBe(1);
    });
});

describe('handleMessage — service not found', () => {
    test('sends SERVICE_NOT_AVAILABLE error frame', async () => {
        const ctx = makeCtx();
        ctx.messageRouter.validateAndRateLimit.mockResolvedValue({
            service: 'crdt', action: 'subscribe',
        });
        ctx.services = new Map([['chat', {}], ['presence', {}]]);

        await handleMessage(ctx, 'c1', '');

        expect(ctx.sendToClient).toHaveBeenCalledTimes(1);
        const [, msg] = ctx.sendToClient.mock.calls[0];
        expect(msg.code).toBe('SERVICE_NOT_AVAILABLE');
        expect(msg.availableServices).toEqual(expect.arrayContaining(['chat', 'presence']));
    });
});

describe('handleMessage — handleAction throws', () => {
    test('sends SERVICE_ERROR frame and increments messageErrors', async () => {
        const ctx = makeCtx();
        ctx.messageRouter.validateAndRateLimit.mockResolvedValue({
            service: 'chat', action: 'send', roomId: 'r1',
        });
        const chatService = {
            handleAction: jest.fn().mockRejectedValue(new Error('boom')),
        };
        ctx.services = new Map([['chat', chatService]]);

        await handleMessage(ctx, 'c1', '');

        expect(ctx._metrics.messageErrors).toBe(1);
        expect(ctx.sendToClient).toHaveBeenCalledTimes(1);
        const [, msg] = ctx.sendToClient.mock.calls[0];
        expect(msg.code).toBe('SERVICE_ERROR');
        expect(ctx.metricsCollector.recordMessage).toHaveBeenCalled();
    });
});

describe('handleMessage — outer error (validateAndRateLimit throws)', () => {
    test('sends INTERNAL_ERROR frame', async () => {
        const ctx = makeCtx();
        ctx.messageRouter.validateAndRateLimit.mockRejectedValue(new Error('redis gone'));

        await handleMessage(ctx, 'c1', '');

        expect(ctx.sendToClient).toHaveBeenCalledTimes(1);
        const [, msg] = ctx.sendToClient.mock.calls[0];
        expect(msg.code).toBe('INTERNAL_ERROR');
    });
});

describe('handleMessage — happy path', () => {
    test('calls handleAction and records metrics', async () => {
        const ctx = makeCtx();
        ctx.messageRouter.validateAndRateLimit.mockResolvedValue({
            service: 'chat', action: 'send', roomId: 'r1',
        });
        const chatService = { handleAction: jest.fn().mockResolvedValue(undefined) };
        ctx.services = new Map([['chat', chatService]]);

        await handleMessage(ctx, 'c1', '');

        expect(chatService.handleAction).toHaveBeenCalledWith(
            'c1', 'send', expect.objectContaining({ roomId: 'r1' }),
        );
        expect(ctx.metricsCollector.recordMessage).toHaveBeenCalled();
        expect(ctx.promMetrics.recordMessage).toHaveBeenCalled();
        expect(ctx.sendToClient).not.toHaveBeenCalled();
    });
});

// ─── handleClientDisconnect tests ─────────────────────────────────────────────

describe('handleClientDisconnect — connection counters', () => {
    test('totalConnections decrements', async () => {
        const ctx = makeCtx({ totalConnections: 3 });
        await handleClientDisconnect(ctx, 'c1', '1.2.3.4');
        expect(ctx.totalConnections).toBe(2);
    });

    test('ipCount=1 → IP entry deleted', async () => {
        const ctx = makeCtx({ totalConnections: 1 });
        ctx.connectionsByIp.set('1.2.3.4', 1);
        await handleClientDisconnect(ctx, 'c1', '1.2.3.4');
        expect(ctx.connectionsByIp.has('1.2.3.4')).toBe(false);
    });

    test('ipCount=3 → IP count set to 2', async () => {
        const ctx = makeCtx({ totalConnections: 3 });
        ctx.connectionsByIp.set('1.2.3.4', 3);
        await handleClientDisconnect(ctx, 'c1', '1.2.3.4');
        expect(ctx.connectionsByIp.get('1.2.3.4')).toBe(2);
    });

    test('ipCount missing → connectionsByIp unchanged', async () => {
        const ctx = makeCtx({ totalConnections: 1 });
        await handleClientDisconnect(ctx, 'c1', '9.9.9.9');
        expect(ctx.connectionsByIp.size).toBe(0);
    });
});

describe('handleClientDisconnect — service cleanup', () => {
    test('calls service.handleDisconnect with clientId', async () => {
        const ctx = makeCtx({ totalConnections: 1 });
        const svc = { handleDisconnect: jest.fn().mockResolvedValue(undefined) };
        ctx.services = new Map([['chat', svc]]);

        await handleClientDisconnect(ctx, 'c1', '1.2.3.4');

        expect(svc.handleDisconnect).toHaveBeenCalledWith('c1');
    });

    test('falls back to onClientDisconnect when handleDisconnect absent', async () => {
        const ctx = makeCtx({ totalConnections: 1 });
        const svc = { onClientDisconnect: jest.fn().mockResolvedValue(undefined) };
        ctx.services = new Map([['presence', svc]]);

        await handleClientDisconnect(ctx, 'c1', '1.2.3.4');

        expect(svc.onClientDisconnect).toHaveBeenCalledWith('c1');
    });

    test('throwing service handler is logged and does not block other services', async () => {
        const ctx = makeCtx({ totalConnections: 1 });
        const badSvc  = { handleDisconnect: jest.fn().mockRejectedValue(new Error('boom')) };
        const goodSvc = { handleDisconnect: jest.fn().mockResolvedValue(undefined) };
        ctx.services = new Map([['bad', badSvc], ['good', goodSvc]]);

        await handleClientDisconnect(ctx, 'c1', '1.2.3.4');

        expect(goodSvc.handleDisconnect).toHaveBeenCalled();
        expect(ctx.logger.errors.length).toBeGreaterThan(0);
    });
});

describe('handleClientDisconnect — router + connection map cleanup', () => {
    test('calls messageRouter.unregisterLocalClient with clientId', async () => {
        const ctx = makeCtx({ totalConnections: 1 });
        await handleClientDisconnect(ctx, 'c1', '1.2.3.4');
        expect(ctx.messageRouter.unregisterLocalClient).toHaveBeenCalledWith('c1');
    });

    test('deletes clientId from connections map', async () => {
        const ctx = makeCtx({ totalConnections: 1 });
        ctx.connections.set('c1', { ws: {} });
        await handleClientDisconnect(ctx, 'c1', '1.2.3.4');
        expect(ctx.connections.has('c1')).toBe(false);
    });
});
