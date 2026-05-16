// test/server/pipeline-webhook.test.js
//
// Unit tests for the POST /hooks/pipeline/:path HTTP handler
// (DistributedWebSocketServer.handlePipelineWebhook).
//
// The handler reads a streaming request body, strips sensitive headers,
// emits a pipeline.webhook.triggered event, and responds 202.
//
// Extracted as a standalone function (same pattern as stats/metrics endpoint
// tests) — no full server boot required.

'use strict';

const { EventEmitter } = require('events');

// ─── Standalone re-implementation of handlePipelineWebhook ───────────────────
// Mirrors src/server.ts:1136-1227 exactly.

const PREFIX = '/hooks/pipeline/';
const MAX_BODY_BYTES = 1024 * 1024;

function handlePipelineWebhook(context, req, res, urlPathOnly) {
    let webhookPath = urlPathOnly.slice(PREFIX.length);
    webhookPath = webhookPath.replace(/\/+$/, '');

    if (!webhookPath) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'webhook path is required' }));
        return;
    }

    const chunks = [];
    let received = 0;
    let tooLarge = false;

    req.on('data', (chunk) => {
        if (tooLarge) return;
        received += chunk.length;
        if (received > MAX_BODY_BYTES) {
            tooLarge = true;
            return;
        }
        chunks.push(chunk);
    });

    req.on('end', () => {
        if (tooLarge) {
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'payload too large' }));
            return;
        }

        const raw = Buffer.concat(chunks).toString('utf8');
        const contentType = (req.headers['content-type'] || '').toLowerCase();
        let body;
        if (raw.length === 0) {
            body = null;
        } else if (contentType.includes('application/json')) {
            try {
                body = JSON.parse(raw);
            } catch (_) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'invalid JSON body' }));
                return;
            }
        } else {
            body = raw;
        }

        const safeHeaders = {};
        for (const [name, value] of Object.entries(req.headers)) {
            const lower = name.toLowerCase();
            if (lower === 'authorization' || lower === 'cookie' || lower === 'proxy-authorization') continue;
            safeHeaders[lower] = Array.isArray(value) ? value.join(', ') : value;
        }

        const payload = { webhookPath, body, headers: safeHeaders, at: new Date().toISOString() };

        if (context.pipelineEventSource && typeof context.pipelineEventSource.emit === 'function') {
            try {
                context.pipelineEventSource.emit('event', {
                    eventType: 'pipeline.webhook.triggered', payload,
                });
            } catch (err) {
                context.logger.error('[pipeline-webhook] emit failed', err?.message || err);
            }
        } else {
            context.logger.warn('[pipeline-webhook] pipelineEventSource not available');
        }

        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ accepted: true, path: webhookPath }));
    });

    req.on('error', (err) => {
        context.logger.warn('[pipeline-webhook] request error', err?.message || err);
        try {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'request aborted' }));
        } catch (_) { /* connection already closed */ }
    });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function createStubResponse() {
    const calls = { writeHead: null, body: null };
    return {
        calls,
        writeHead(status, headers) { calls.writeHead = { status, headers }; },
        end(body) { calls.body = body; },
    };
}

function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function makeContext(overrides = {}) {
    return {
        pipelineEventSource: new EventEmitter(),
        logger:              makeLogger(),
        ...overrides,
    };
}

/**
 * Build a stub request that emits the given body buffer then fires 'end'.
 * Returns a Promise that resolves after 'end' fires, giving handlers time to complete.
 */
function makeReq(bodyBuf = Buffer.alloc(0), headers = {}) {
    const req = new EventEmitter();
    req.headers = headers;
    process.nextTick(() => {
        if (bodyBuf.length > 0) req.emit('data', bodyBuf);
        req.emit('end');
    });
    return req;
}

function drainReq() {
    return new Promise((resolve) => setImmediate(resolve));
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('POST /hooks/pipeline/:path — path validation', () => {
    test('returns 400 when webhookPath is empty after prefix', () => {
        const ctx = makeContext();
        const res = createStubResponse();
        handlePipelineWebhook(ctx, makeReq(), res, '/hooks/pipeline/');
        expect(res.calls.writeHead.status).toBe(400);
        expect(JSON.parse(res.calls.body)).toEqual({ error: 'webhook path is required' });
    });

    test('returns 400 when url has only trailing slashes after prefix', () => {
        const ctx = makeContext();
        const res = createStubResponse();
        handlePipelineWebhook(ctx, makeReq(), res, '/hooks/pipeline///');
        expect(res.calls.writeHead.status).toBe(400);
    });
});

describe('POST /hooks/pipeline/:path — body parsing', () => {
    test('returns 202 with accepted:true and the webhook path on empty body', async () => {
        const ctx = makeContext();
        const res = createStubResponse();
        handlePipelineWebhook(ctx, makeReq(), res, '/hooks/pipeline/run-1');
        await drainReq();

        expect(res.calls.writeHead.status).toBe(202);
        expect(JSON.parse(res.calls.body)).toEqual({ accepted: true, path: 'run-1' });
    });

    test('parses JSON body when Content-Type is application/json', async () => {
        const ctx = makeContext();
        const res = createStubResponse();
        const emitted = [];
        ctx.pipelineEventSource.on('event', (e) => emitted.push(e));

        const body = { runId: 'r-1', status: 'completed' };
        const buf = Buffer.from(JSON.stringify(body), 'utf8');
        handlePipelineWebhook(ctx, makeReq(buf, { 'content-type': 'application/json' }), res, '/hooks/pipeline/run-1');
        await drainReq();

        expect(emitted).toHaveLength(1);
        expect(emitted[0].payload.body).toEqual(body);
    });

    test('treats body as raw string when Content-Type is not application/json', async () => {
        const ctx = makeContext();
        const res = createStubResponse();
        const emitted = [];
        ctx.pipelineEventSource.on('event', (e) => emitted.push(e));

        const raw = 'plain text payload';
        handlePipelineWebhook(ctx, makeReq(Buffer.from(raw), { 'content-type': 'text/plain' }), res, '/hooks/pipeline/hook-a');
        await drainReq();

        expect(emitted[0].payload.body).toBe(raw);
    });

    test('returns 400 on malformed JSON body', async () => {
        const ctx = makeContext();
        const res = createStubResponse();

        handlePipelineWebhook(ctx, makeReq(Buffer.from('{bad json'), { 'content-type': 'application/json' }), res, '/hooks/pipeline/run-2');
        await drainReq();

        expect(res.calls.writeHead.status).toBe(400);
        expect(JSON.parse(res.calls.body)).toEqual({ error: 'invalid JSON body' });
    });

    test('returns 413 when body exceeds 1 MiB', async () => {
        const ctx = makeContext();
        const res = createStubResponse();

        const req = new EventEmitter();
        req.headers = {};
        // Send two chunks totalling > 1 MiB.
        process.nextTick(() => {
            req.emit('data', Buffer.alloc(512 * 1024));
            req.emit('data', Buffer.alloc(512 * 1024 + 1));
            req.emit('end');
        });

        handlePipelineWebhook(ctx, req, res, '/hooks/pipeline/big');
        await drainReq();

        expect(res.calls.writeHead.status).toBe(413);
        expect(JSON.parse(res.calls.body)).toEqual({ error: 'payload too large' });
    });
});

describe('POST /hooks/pipeline/:path — header stripping', () => {
    test('strips Authorization, Cookie, and Proxy-Authorization headers', async () => {
        const ctx = makeContext();
        const res = createStubResponse();
        const emitted = [];
        ctx.pipelineEventSource.on('event', (e) => emitted.push(e));

        handlePipelineWebhook(ctx, makeReq(Buffer.alloc(0), {
            'authorization':       'Bearer secret',
            'cookie':              'session=abc',
            'proxy-authorization': 'Basic xyz',
            'x-run-id':            'r-42',
        }), res, '/hooks/pipeline/run-3');
        await drainReq();

        const { headers } = emitted[0].payload;
        expect(headers).not.toHaveProperty('authorization');
        expect(headers).not.toHaveProperty('cookie');
        expect(headers).not.toHaveProperty('proxy-authorization');
        expect(headers['x-run-id']).toBe('r-42');
    });

    test('normalises header names to lower-case', async () => {
        const ctx = makeContext();
        const res = createStubResponse();
        const emitted = [];
        ctx.pipelineEventSource.on('event', (e) => emitted.push(e));

        handlePipelineWebhook(ctx, makeReq(Buffer.alloc(0), {
            'X-Request-ID': 'req-1',
        }), res, '/hooks/pipeline/run-4');
        await drainReq();

        expect(emitted[0].payload.headers['x-request-id']).toBe('req-1');
    });
});

describe('POST /hooks/pipeline/:path — event emission', () => {
    test('emits pipeline.webhook.triggered with correct eventType and webhookPath', async () => {
        const ctx = makeContext();
        const emitted = [];
        ctx.pipelineEventSource.on('event', (e) => emitted.push(e));

        const res = createStubResponse();
        handlePipelineWebhook(ctx, makeReq(), res, '/hooks/pipeline/deploy-prod');
        await drainReq();

        expect(emitted).toHaveLength(1);
        expect(emitted[0].eventType).toBe('pipeline.webhook.triggered');
        expect(emitted[0].payload.webhookPath).toBe('deploy-prod');
    });

    test('still returns 202 when pipelineEventSource is null', async () => {
        const ctx = makeContext({ pipelineEventSource: null });
        const res = createStubResponse();

        handlePipelineWebhook(ctx, makeReq(), res, '/hooks/pipeline/run-5');
        await drainReq();

        expect(res.calls.writeHead.status).toBe(202);
        expect(ctx.logger.warn).toHaveBeenCalled();
    });

    test('logs error but still returns 202 when emit throws', async () => {
        const ctx = makeContext();
        ctx.pipelineEventSource.emit = () => { throw new Error('bus down'); };
        const res = createStubResponse();

        handlePipelineWebhook(ctx, makeReq(), res, '/hooks/pipeline/run-6');
        await drainReq();

        expect(res.calls.writeHead.status).toBe(202);
        expect(ctx.logger.error).toHaveBeenCalled();
    });
});

describe('POST /hooks/pipeline/:path — request error', () => {
    test('returns 400 on req "error" event', async () => {
        const ctx = makeContext();
        const res = createStubResponse();

        const req = new EventEmitter();
        req.headers = {};
        process.nextTick(() => req.emit('error', new Error('socket hang up')));

        handlePipelineWebhook(ctx, req, res, '/hooks/pipeline/run-7');
        await drainReq();

        expect(res.calls.writeHead.status).toBe(400);
        expect(JSON.parse(res.calls.body)).toEqual({ error: 'request aborted' });
    });
});
