// test/server/pipeline-webhook.test.js
//
// Unit tests for the POST /hooks/pipeline/:path HTTP handler
// (DistributedWebSocketServer.handlePipelineWebhook).
//
// Phase 48: the handler now
//   1. (optionally) verifies HMAC-SHA256 against PIPELINE_WEBHOOK_SECRET via
//      the `x-webhook-signature` header (sha256=<hex>) over the raw body,
//   2. forwards the parsed body to PipelineService.triggerFromWebhook,
//   3. audit-logs every hit with {timestamp, pipelineId, signatureVerified,
//      runId, source:'webhook'},
//   4. emits the existing pipeline.webhook.triggered event,
//   5. returns 202 { accepted, path, runId } on success, 401 on bad sig,
//      502 on trigger failure.
//
// The handler is extracted as a standalone function below so the test
// doesn't need a full server boot. Mirrors src/server.ts:handlePipelineWebhook.

'use strict';

const { EventEmitter } = require('events');
const crypto = require('crypto');

// ─── Standalone re-implementation of handlePipelineWebhook ───────────────────
// Mirrors src/server.ts handlePipelineWebhook.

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

    req.on('end', async () => {
        if (tooLarge) {
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'payload too large' }));
            return;
        }

        const raw = Buffer.concat(chunks).toString('utf8');

        // ─── Signature verification ─────────────────────────────────────────
        const secret = context.webhookSecret || process.env.PIPELINE_WEBHOOK_SECRET;
        const sigHeader = req.headers['x-webhook-signature'] || '';
        let signatureVerified = false;
        if (secret && secret.length > 0) {
            if (!sigHeader) {
                context.logger.warn('[pipeline-webhook] missing signature', { webhookPath });
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    error: { code: 'AUTH_TOKEN_MISSING', message: 'x-webhook-signature header required' },
                }));
                return;
            }
            const expected = 'sha256=' + crypto
                .createHmac('sha256', secret)
                .update(raw, 'utf8')
                .digest('hex');
            const a = Buffer.from(sigHeader);
            const b = Buffer.from(expected);
            const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
            if (!ok) {
                context.logger.warn('[pipeline-webhook] signature mismatch', { webhookPath });
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    error: { code: 'AUTH_TOKEN_INVALID', message: 'invalid webhook signature' },
                }));
                return;
            }
            signatureVerified = true;
        }
        // ────────────────────────────────────────────────────────────────────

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

        const at = new Date().toISOString();

        const pipelineService = context.pipelineService;
        let runId;
        if (pipelineService && typeof pipelineService.triggerFromWebhook === 'function') {
            try {
                const result = await pipelineService.triggerFromWebhook(
                    webhookPath,
                    body,
                    { userId: 'webhook', triggerType: 'webhook', webhookPath },
                );
                runId = result && result.runId;
            } catch (err) {
                context.logger.error('[pipeline-webhook] trigger failed', {
                    webhookPath,
                    pipelineId: webhookPath,
                    signatureVerified,
                    error: err && err.message ? err.message : String(err),
                    at,
                    source: 'webhook',
                });
                res.writeHead(502, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    error: {
                        code: 'SERVICE_UNAVAILABLE',
                        message: `pipeline trigger failed: ${err && err.message ? err.message : String(err)}`,
                        pipelineId: webhookPath,
                    },
                }));
                return;
            }
        } else {
            context.logger.warn('[pipeline-webhook] pipelineService.triggerFromWebhook unavailable', {
                webhookPath,
            });
        }

        context.logger.info('[pipeline-webhook] audit', {
            timestamp: at,
            pipelineId: webhookPath,
            signatureVerified,
            runId,
            source: 'webhook',
        });

        const payload = { webhookPath, body, headers: safeHeaders, runId, signatureVerified, at };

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
        res.end(JSON.stringify({ accepted: true, path: webhookPath, runId }));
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

function makePipelineService(triggerImpl) {
    return {
        triggerFromWebhook: jest.fn(triggerImpl || (async () => ({ runId: 'run-stub' }))),
    };
}

function makeContext(overrides = {}) {
    return {
        pipelineEventSource: new EventEmitter(),
        pipelineService:     makePipelineService(),
        logger:              makeLogger(),
        webhookSecret:       null,
        ...overrides,
    };
}

/**
 * Build a stub request that emits the given body buffer then fires 'end'.
 * Returns a request object — caller should await drainReq() to let async
 * handlers in the 'end' listener complete.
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
    // Two macrotask flushes — first for the 'end' listener to start its async
    // body, second for the awaited triggerFromWebhook promise to settle.
    return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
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
    test('returns 202 with accepted:true, path, and runId on empty body', async () => {
        const ctx = makeContext();
        const res = createStubResponse();
        handlePipelineWebhook(ctx, makeReq(), res, '/hooks/pipeline/run-1');
        await drainReq();

        expect(res.calls.writeHead.status).toBe(202);
        expect(JSON.parse(res.calls.body)).toEqual({
            accepted: true,
            path: 'run-1',
            runId: 'run-stub',
        });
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
        expect(ctx.pipelineService.triggerFromWebhook).toHaveBeenCalledWith(
            'run-1',
            body,
            expect.objectContaining({ triggerType: 'webhook', webhookPath: 'run-1' }),
        );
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
        expect(emitted[0].payload.runId).toBe('run-stub');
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

// ─── Phase 48: forward + audit + signature + error mapping ──────────────────

describe('Phase 48 — forward to PipelineService.triggerFromWebhook', () => {
    test('signature valid + forward succeeds → 202 + runId from pipeline module', async () => {
        const secret = 'super-secret-padded-to-32-byte-minimum-0123';
        const body = { foo: 'bar' };
        const raw = JSON.stringify(body);
        const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex');

        const ctx = makeContext({
            webhookSecret:   secret,
            pipelineService: makePipelineService(async () => ({ runId: 'run-real-42' })),
        });
        const res = createStubResponse();

        handlePipelineWebhook(ctx, makeReq(Buffer.from(raw), {
            'content-type':        'application/json',
            'x-webhook-signature': sig,
        }), res, '/hooks/pipeline/deploy-prod');
        await drainReq();

        expect(res.calls.writeHead.status).toBe(202);
        expect(JSON.parse(res.calls.body)).toEqual({
            accepted: true,
            path:     'deploy-prod',
            runId:    'run-real-42',
        });
        expect(ctx.pipelineService.triggerFromWebhook).toHaveBeenCalledWith(
            'deploy-prod',
            body,
            expect.objectContaining({ triggerType: 'webhook', webhookPath: 'deploy-prod' }),
        );
    });

    test('signature valid + forward fails → 502 with structured error', async () => {
        const secret = 'super-secret-padded-to-32-byte-minimum-0123';
        const raw = '{}';
        const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex');

        const ctx = makeContext({
            webhookSecret:   secret,
            pipelineService: makePipelineService(async () => { throw new Error('pipeline-not-found'); }),
        });
        const res = createStubResponse();

        handlePipelineWebhook(ctx, makeReq(Buffer.from(raw), {
            'content-type':        'application/json',
            'x-webhook-signature': sig,
        }), res, '/hooks/pipeline/missing-pipe');
        await drainReq();

        expect(res.calls.writeHead.status).toBe(502);
        const errBody = JSON.parse(res.calls.body);
        expect(errBody.error.code).toBe('SERVICE_UNAVAILABLE');
        expect(errBody.error.message).toMatch(/pipeline-not-found/);
        expect(errBody.error.pipelineId).toBe('missing-pipe');
        // failure must be audit-logged
        expect(ctx.logger.error).toHaveBeenCalledWith(
            '[pipeline-webhook] trigger failed',
            expect.objectContaining({
                pipelineId:        'missing-pipe',
                signatureVerified: true,
                source:            'webhook',
            }),
        );
    });

    test('signature invalid → 401 (no forward, no audit-success)', async () => {
        const secret = 'super-secret-padded-to-32-byte-minimum-0123';
        const ctx = makeContext({ webhookSecret: secret });
        const res = createStubResponse();

        handlePipelineWebhook(ctx, makeReq(Buffer.from('{}'), {
            'content-type':        'application/json',
            'x-webhook-signature': 'sha256=deadbeef',
        }), res, '/hooks/pipeline/run-8');
        await drainReq();

        expect(res.calls.writeHead.status).toBe(401);
        expect(JSON.parse(res.calls.body).error.code).toBe('AUTH_TOKEN_INVALID');
        expect(ctx.pipelineService.triggerFromWebhook).not.toHaveBeenCalled();
    });

    test('signature missing (when secret configured) → 401', async () => {
        const ctx = makeContext({ webhookSecret: 'super-secret-padded-to-32-byte-minimum-0123' });
        const res = createStubResponse();

        handlePipelineWebhook(ctx, makeReq(Buffer.from('{}'), {
            'content-type': 'application/json',
        }), res, '/hooks/pipeline/run-9');
        await drainReq();

        expect(res.calls.writeHead.status).toBe(401);
        expect(JSON.parse(res.calls.body).error.code).toBe('AUTH_TOKEN_MISSING');
        expect(ctx.pipelineService.triggerFromWebhook).not.toHaveBeenCalled();
    });

    test('no secret configured → signatureVerified:false but trigger still happens (dev mode)', async () => {
        const ctx = makeContext({ webhookSecret: null });
        const res = createStubResponse();

        handlePipelineWebhook(ctx, makeReq(Buffer.from('{}'), {
            'content-type': 'application/json',
        }), res, '/hooks/pipeline/run-10');
        await drainReq();

        expect(res.calls.writeHead.status).toBe(202);
        expect(ctx.pipelineService.triggerFromWebhook).toHaveBeenCalled();
        // audit log records signatureVerified:false in dev mode
        expect(ctx.logger.info).toHaveBeenCalledWith(
            '[pipeline-webhook] audit',
            expect.objectContaining({
                pipelineId:        'run-10',
                signatureVerified: false,
                runId:             'run-stub',
                source:            'webhook',
            }),
        );
    });

    test('audit log captures pipelineId + runId + signatureVerified + timestamp + source', async () => {
        const secret = 'sec';
        const raw = '{}';
        const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex');
        const ctx = makeContext({
            webhookSecret:   secret,
            pipelineService: makePipelineService(async () => ({ runId: 'run-audited' })),
        });
        const res = createStubResponse();

        handlePipelineWebhook(ctx, makeReq(Buffer.from(raw), {
            'content-type':        'application/json',
            'x-webhook-signature': sig,
        }), res, '/hooks/pipeline/audit-test');
        await drainReq();

        const auditCall = ctx.logger.info.mock.calls.find(
            (c) => c[0] === '[pipeline-webhook] audit',
        );
        expect(auditCall).toBeDefined();
        expect(auditCall[1]).toMatchObject({
            pipelineId:        'audit-test',
            signatureVerified: true,
            runId:             'run-audited',
            source:            'webhook',
        });
        expect(typeof auditCall[1].timestamp).toBe('string');
    });
});
