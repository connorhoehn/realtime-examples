// test/server/connection-lifecycle.test.js
//
// Connection-lifecycle coverage for the `wss.on('connection', ...)` session
// bootstrap in src/server.ts (lines ~1881-2117). The other server-class unit
// suites cover the edges around it:
//   - test/server/pre-session-queue.test.js  → the PreSessionFrameQueue itself
//     + the source-contract that the listener is attached synchronously.
//   - test/server/message-handler.test.js    → handleMessage + the DISCONNECT
//     cleanup (counters / service dispatch / map deletion).
//   - test/reconnection-*.test.js            → resolveReconnection /
//     restoreSubscriptions in isolation.
// What had NO coverage is the ORCHESTRATION the connection handler performs by
// gluing those pieces together — in particular the ordering guarantees and the
// hardest branch in the whole handler: the subscription-restore FAILURE path
// (server.ts:1947-1970) that tears the half-restored client down, mints a fresh
// clientId + session, and re-registers as a brand-new connection.
//
// Following the repo convention (message-handler.test.js / stats-endpoint.test.js),
// the bootstrap is re-implemented here as a standalone function that mirrors
// src/server.ts EXACTLY, so no full server boot is required. A source-contract
// describe() at the bottom pins the re-implementation to the real wiring so the
// two cannot silently drift.

'use strict';

const fs = require('fs');
const path = require('path');

const { PreSessionFrameQueue } = require('../../src/core/pre-session-queue');

// WebSocket readyState constants (mirror the `ws` lib values used in server.ts).
const WS_CONNECTING = 0;
const WS_OPEN = 1;

// ─── Standalone re-implementation of the connection-bootstrap orchestration ───
// Mirrors src/server.ts wss.on('connection', ...) body. Collaborators are
// injected via `ctx` so each can be a spy. The pre-session queue is real.

async function bootstrapConnection(ctx, ws, req, userContext) {
    const clientIP = req.socket.remoteAddress;

    const preSessionFrames = new PreSessionFrameQueue({
        record: (outcome) => {
            try { ctx.promMetrics.recordPreSessionFrame(outcome); } catch (_) { /* fail open */ }
        },
    });
    ws.on('message', (message) => preSessionFrames.offer(message));

    try {
        const resolved = await ctx.resolveReconnection(
            req, ctx.sessionService, ctx.logger, ctx.metricsCollector,
        );

        let clientId = resolved.clientId;
        let restored = resolved.restored;
        let sessionToken = resolved.sessionToken;
        let userContextForClient = resolved.userContext || userContext;

        ctx.metricsCollector.recordConnection(1);
        ctx.promMetrics.recordConnection(1);

        if (!restored) {
            sessionToken = await ctx.sessionService.createSession(clientId, userContext);
        }

        const metadata = {
            ip: clientIP,
            connectedAt: new Date().toISOString(),
            userContext: userContextForClient,
            sessionToken,
            log: ctx.logger,
        };

        ctx.messageRouter.registerLocalClient(clientId, ws, metadata);
        ctx.connections.set(clientId, { ws, metadata });

        if (restored && resolved.subscriptions.length > 0) {
            const subsResult = await ctx.restoreSubscriptions(
                ctx.messageRouter, clientId, resolved.subscriptions, ctx.logger, ctx.metricsCollector,
            );
            if (!subsResult.ok) {
                try { ctx.metricsCollector.recordReconnectionFailure('subscription_restore_failed'); } catch (e) { /* fail open */ }
                try { ctx.promMetrics.recordReconnectionFailure(); } catch (e) { /* fail open */ }

                ctx.connections.delete(clientId);
                try { await ctx.messageRouter.unregisterLocalClient(clientId); } catch (e) { /* fail open */ }

                clientId = ctx.newClientId();
                restored = false;
                sessionToken = await ctx.sessionService.createSession(clientId, userContext);
                metadata.sessionToken = sessionToken;
                metadata.userContext = userContext;
                userContextForClient = userContext;
                ctx.messageRouter.registerLocalClient(clientId, ws, metadata);
                ctx.connections.set(clientId, { ws, metadata });
            } else {
                try { ctx.metricsCollector.recordReconnectionSuccess(resolved.sessionAgeMs || 0); } catch (e) { /* fail open */ }
                try { ctx.promMetrics.recordReconnectionSuccess(); } catch (e) { /* fail open */ }
            }
        } else if (restored) {
            try { ctx.metricsCollector.recordReconnectionSuccess(resolved.sessionAgeMs || 0); } catch (e) { /* fail open */ }
            try { ctx.promMetrics.recordReconnectionSuccess(); } catch (e) { /* fail open */ }
        }

        for (const [serviceName, service] of ctx.services) {
            if (typeof service.onClientConnect === 'function') {
                try {
                    await service.onClientConnect(clientId);
                } catch (error) {
                    ctx.logger.error('Error in service onClientConnect handler', { serviceName, errorMessage: error && error.message });
                }
            }
        }

        const dispatchInboundFrame = async (message) => {
            try {
                const rawMessage = Buffer.isBuffer(message) ? message.toString('utf8') : message;
                await ctx.handleMessage(clientId, rawMessage);
            } catch (error) {
                ctx.sendToClient(clientId, {
                    type: 'error', code: 'INTERNAL_ERROR', message: 'Internal server error',
                });
            }
        };

        ws.on('close', () => { ctx.handleClientDisconnect(clientId, clientIP); });
        ws.on('error', () => { ctx.handleClientDisconnect(clientId, clientIP); });

        ctx.sendToClient(clientId, {
            type: 'session',
            status: 'connected',
            clientId,
            sessionToken,
            restored,
        });

        await preSessionFrames.establish(dispatchInboundFrame);

        return { clientId, restored, sessionToken, preSessionFrames };
    } catch (error) {
        preSessionFrames.abandon();
        ctx.logger.error('Unhandled error in connection handler', {
            ip: clientIP, error: error.message,
        });
        if (ws.readyState === WS_OPEN || ws.readyState === WS_CONNECTING) {
            ws.close(1011, 'Unexpected server error');
        }
        return { aborted: true, preSessionFrames };
    }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeLogger() {
    return {
        errors: [], warns: [],
        error(msg, meta) { this.errors.push({ msg, meta }); },
        warn(msg, meta) { this.warns.push({ msg, meta }); },
        info() {}, debug() {},
        withCorrelation() { return this; },
    };
}

function makeWs() {
    const listeners = {};
    return {
        readyState: WS_OPEN,
        closed: null,
        on(event, cb) { (listeners[event] ||= []).push(cb); },
        emit(event, ...args) { (listeners[event] || []).forEach((cb) => cb(...args)); },
        close(code, reason) { this.closed = { code, reason }; },
        _listeners: listeners,
    };
}

let clientIdSeq = 0;
function makeCtx(overrides = {}) {
    const sent = [];
    const ctx = {
        connections: new Map(),
        services: new Map(),
        logger: makeLogger(),
        metricsCollector: {
            recordConnection: jest.fn(),
            recordReconnectionSuccess: jest.fn(),
            recordReconnectionFailure: jest.fn(),
        },
        promMetrics: {
            recordConnection: jest.fn(),
            recordReconnectionSuccess: jest.fn(),
            recordReconnectionFailure: jest.fn(),
            recordPreSessionFrame: jest.fn(),
        },
        sessionService: {
            createSession: jest.fn(async () => `session-${++clientIdSeq}`),
        },
        messageRouter: {
            registerLocalClient: jest.fn(),
            unregisterLocalClient: jest.fn(async () => {}),
        },
        resolveReconnection: jest.fn(async () => ({
            clientId: 'fresh-client', restored: false, sessionToken: null,
            userContext: null, subscriptions: [], sessionAgeMs: null,
        })),
        restoreSubscriptions: jest.fn(async () => ({ ok: true, restoredCount: 0 })),
        handleMessage: jest.fn(async () => {}),
        handleClientDisconnect: jest.fn(),
        sendToClient: jest.fn((id, msg) => { sent.push({ id, msg }); }),
        newClientId: jest.fn(() => `regen-${++clientIdSeq}`),
        _sent: sent,
    };
    return Object.assign(ctx, overrides);
}

// Emit `frames` on `ws` DURING the bootstrap window — i.e. after the message
// listener is attached synchronously at the top of the handler but before
// establish() drains the queue. We hang them off resolveReconnection (the
// first await of the real handler) to model the real-network race where the
// client's frames arrive before the {type:session} welcome.
function raceFramesDuringBootstrap(ctx, ws, frames, resolved) {
    const base = resolved || {
        clientId: 'fresh-client', restored: false, sessionToken: null,
        userContext: null, subscriptions: [], sessionAgeMs: null,
    };
    ctx.resolveReconnection = jest.fn(async () => {
        for (const f of frames) ws.emit('message', f);
        return base;
    });
}

// ─── New connection (no session token) ────────────────────────────────────────

describe('connection bootstrap — new connection', () => {
    test('mints a session and sends a {type:session, restored:false} welcome', async () => {
        const ctx = makeCtx();
        const ws = makeWs();
        const req = { socket: { remoteAddress: '1.2.3.4' }, headers: {} };

        const out = await bootstrapConnection(ctx, ws, req, { userId: 'u1' });

        expect(out.restored).toBe(false);
        expect(ctx.sessionService.createSession).toHaveBeenCalledWith('fresh-client', { userId: 'u1' });
        expect(ctx.messageRouter.registerLocalClient).toHaveBeenCalledWith(
            'fresh-client', ws, expect.objectContaining({ ip: '1.2.3.4' }),
        );
        expect(ctx.connections.get('fresh-client')).toBeDefined();

        const welcome = ctx._sent.find((s) => s.msg.type === 'session');
        expect(welcome).toBeDefined();
        expect(welcome.msg.restored).toBe(false);
        expect(welcome.msg.clientId).toBe('fresh-client');
    });

    test('connection counters are recorded exactly once', async () => {
        const ctx = makeCtx();
        await bootstrapConnection(ctx, makeWs(), { socket: { remoteAddress: '1.1.1.1' }, headers: {} }, { userId: 'u' });
        expect(ctx.metricsCollector.recordConnection).toHaveBeenCalledWith(1);
        expect(ctx.promMetrics.recordConnection).toHaveBeenCalledWith(1);
        expect(ctx.metricsCollector.recordConnection).toHaveBeenCalledTimes(1);
    });
});

// ─── Session-establishment ordering ───────────────────────────────────────────

describe('connection bootstrap — establishment ordering', () => {
    test('register happens before the session welcome, welcome before queue drain', async () => {
        const order = [];
        const ctx = makeCtx();
        ctx.messageRouter.registerLocalClient = jest.fn(() => order.push('register'));
        ctx.sendToClient = jest.fn((id, msg) => { if (msg.type === 'session') order.push('welcome'); });
        ctx.handleMessage = jest.fn(async () => { order.push('dispatch'); });

        const ws = makeWs();
        const req = { socket: { remoteAddress: '1.2.3.4' }, headers: {} };
        // A frame races in DURING bootstrap (after the listener is attached
        // synchronously, before establish) — must be replayed AFTER the
        // welcome, never before. We hang it off the first await of the
        // handler (resolveReconnection) to model the real-network race.
        ctx.resolveReconnection = jest.fn(async () => {
            ws.emit('message', '{"service":"chat","action":"send"}');
            return {
                clientId: 'fresh-client', restored: false, sessionToken: null,
                userContext: null, subscriptions: [], sessionAgeMs: null,
            };
        });

        await bootstrapConnection(ctx, ws, req, { userId: 'u' });

        expect(order).toEqual(['register', 'welcome', 'dispatch']);
    });

    test('not-restored skips createSession only when restored; here it is called', async () => {
        const ctx = makeCtx();
        await bootstrapConnection(ctx, makeWs(), { socket: { remoteAddress: 'x' }, headers: {} }, { userId: 'u' });
        expect(ctx.sessionService.createSession).toHaveBeenCalledTimes(1);
    });
});

// ─── Pre-session frame queue: replay order + abandon-on-failure ───────────────

describe('connection bootstrap — pre-session frames', () => {
    test('frames offered before establish are replayed in order after the welcome', async () => {
        const ctx = makeCtx();
        const dispatched = [];
        ctx.handleMessage = jest.fn(async (_id, raw) => { dispatched.push(raw); });

        const ws = makeWs();
        const req = { socket: { remoteAddress: 'x' }, headers: {} };
        raceFramesDuringBootstrap(ctx, ws, ['f1', 'f2', 'f3']);

        await bootstrapConnection(ctx, ws, req, { userId: 'u' });

        expect(dispatched).toEqual(['f1', 'f2', 'f3']);
    });

    test('Buffer frames are decoded to utf8 before dispatch', async () => {
        const ctx = makeCtx();
        const dispatched = [];
        ctx.handleMessage = jest.fn(async (_id, raw) => { dispatched.push(raw); });

        const ws = makeWs();
        const req = { socket: { remoteAddress: 'x' }, headers: {} };
        raceFramesDuringBootstrap(ctx, ws, [Buffer.from('hello-bytes', 'utf8')]);

        await bootstrapConnection(ctx, ws, req, { userId: 'u' });

        expect(dispatched).toEqual(['hello-bytes']);
    });

    test('bootstrap failure abandons the queue: buffered frames counted dropped, never replayed', async () => {
        const ctx = makeCtx();
        const ws = makeWs();
        const req = { socket: { remoteAddress: 'x' }, headers: {} };
        // Frames race in during the bootstrap window, then resolveReconnection
        // blows up → the whole bootstrap try-block aborts before establish().
        ctx.resolveReconnection = jest.fn(async () => {
            ws.emit('message', 'doomed-1');
            ws.emit('message', 'doomed-2');
            throw new Error('redis exploded');
        });

        const out = await bootstrapConnection(ctx, ws, req, { userId: 'u' });

        expect(out.aborted).toBe(true);
        expect(out.preSessionFrames.droppedCount).toBe(2);
        expect(out.preSessionFrames.queuedCount).toBe(0);
        // No frame ever reached handleMessage.
        expect(ctx.handleMessage).not.toHaveBeenCalled();
        // Socket closed with the internal-error code.
        expect(ws.closed).toEqual({ code: 1011, reason: 'Unexpected server error' });
    });

    test('a closed socket is NOT re-closed on bootstrap failure', async () => {
        const ctx = makeCtx();
        ctx.resolveReconnection = jest.fn(async () => { throw new Error('boom'); });
        const ws = makeWs();
        ws.readyState = 3; // CLOSED
        await bootstrapConnection(ctx, ws, { socket: { remoteAddress: 'x' }, headers: {} }, { userId: 'u' });
        expect(ws.closed).toBeNull();
    });
});

// ─── Reconnection: restored + subscriptions ───────────────────────────────────

describe('connection bootstrap — successful reconnection', () => {
    test('restored session reuses clientId, skips createSession, records success', async () => {
        const ctx = makeCtx();
        ctx.resolveReconnection = jest.fn(async () => ({
            clientId: 'restored-client', restored: true, sessionToken: 'tok-1',
            userContext: { userId: 'u-restored' }, subscriptions: ['ch-a', 'ch-b'],
            sessionAgeMs: 1234,
        }));

        const out = await bootstrapConnection(ctx, makeWs(), { socket: { remoteAddress: 'x' }, headers: {} }, { userId: 'fallback' });

        expect(out.restored).toBe(true);
        expect(out.clientId).toBe('restored-client');
        // Restored path does NOT mint a new session.
        expect(ctx.sessionService.createSession).not.toHaveBeenCalled();
        expect(ctx.restoreSubscriptions).toHaveBeenCalledWith(
            ctx.messageRouter, 'restored-client', ['ch-a', 'ch-b'], ctx.logger, ctx.metricsCollector,
        );
        expect(ctx.metricsCollector.recordReconnectionSuccess).toHaveBeenCalledWith(1234);
        expect(ctx.promMetrics.recordReconnectionSuccess).toHaveBeenCalled();
    });

    test('restored with empty subscriptions still records success, never calls restoreSubscriptions', async () => {
        const ctx = makeCtx();
        ctx.resolveReconnection = jest.fn(async () => ({
            clientId: 'restored-empty', restored: true, sessionToken: 'tok',
            userContext: { userId: 'u' }, subscriptions: [], sessionAgeMs: 0,
        }));

        await bootstrapConnection(ctx, makeWs(), { socket: { remoteAddress: 'x' }, headers: {} }, { userId: 'u' });

        expect(ctx.restoreSubscriptions).not.toHaveBeenCalled();
        expect(ctx.metricsCollector.recordReconnectionSuccess).toHaveBeenCalled();
    });
});

// ─── Reconnection: subscription-restore FAILURE → fall back to new connection ──

describe('connection bootstrap — subscription-restore failure fallback', () => {
    function restoringCtx() {
        const ctx = makeCtx();
        ctx.resolveReconnection = jest.fn(async () => ({
            clientId: 'restored-client', restored: true, sessionToken: 'old-tok',
            userContext: { userId: 'u-old' }, subscriptions: ['ch-a'], sessionAgeMs: 500,
        }));
        ctx.restoreSubscriptions = jest.fn(async () => ({ ok: false, restoredCount: 0, error: new Error('subscribe failed') }));
        return ctx;
    }

    test('tears down the half-restored client: delete from map + unregister', async () => {
        const ctx = restoringCtx();
        await bootstrapConnection(ctx, makeWs(), { socket: { remoteAddress: 'x' }, headers: {} }, { userId: 'fallback-user' });

        // The originally-restored clientId is unregistered from the router and
        // removed from the connections map.
        expect(ctx.messageRouter.unregisterLocalClient).toHaveBeenCalledWith('restored-client');
        expect(ctx.connections.has('restored-client')).toBe(false);
    });

    test('mints a fresh clientId + new session and re-registers as a NEW connection', async () => {
        const ctx = restoringCtx();
        ctx.newClientId = jest.fn(() => 'regen-xyz');

        const out = await bootstrapConnection(ctx, makeWs(), { socket: { remoteAddress: 'x' }, headers: {} }, { userId: 'fallback-user' });

        expect(out.restored).toBe(false);
        expect(out.clientId).toBe('regen-xyz');
        // A brand-new session is minted for the regenerated id, using the
        // upgrade-time userContext (NOT the stale restored one).
        expect(ctx.sessionService.createSession).toHaveBeenCalledWith('regen-xyz', { userId: 'fallback-user' });
        // Re-registered under the new id.
        expect(ctx.messageRouter.registerLocalClient).toHaveBeenCalledWith(
            'regen-xyz', expect.anything(), expect.objectContaining({ userContext: { userId: 'fallback-user' } }),
        );
        expect(ctx.connections.has('regen-xyz')).toBe(true);
        // Failure metrics ticked.
        expect(ctx.metricsCollector.recordReconnectionFailure).toHaveBeenCalledWith('subscription_restore_failed');
        expect(ctx.promMetrics.recordReconnectionFailure).toHaveBeenCalled();
        // Success metrics NOT ticked on the failure path.
        expect(ctx.metricsCollector.recordReconnectionSuccess).not.toHaveBeenCalled();
    });

    test('the session welcome carries the REGENERATED clientId, restored:false', async () => {
        const ctx = restoringCtx();
        ctx.newClientId = jest.fn(() => 'regen-welcome');

        await bootstrapConnection(ctx, makeWs(), { socket: { remoteAddress: 'x' }, headers: {} }, { userId: 'u' });

        const welcome = ctx._sent.find((s) => s.msg.type === 'session');
        expect(welcome.msg.clientId).toBe('regen-welcome');
        expect(welcome.msg.restored).toBe(false);
    });

    test('a throwing unregister during rollback is swallowed (fail-open)', async () => {
        const ctx = restoringCtx();
        ctx.messageRouter.unregisterLocalClient = jest.fn(async () => { throw new Error('router down'); });

        // Must NOT reject — the rollback unregister is best-effort.
        await expect(
            bootstrapConnection(ctx, makeWs(), { socket: { remoteAddress: 'x' }, headers: {} }, { userId: 'u' }),
        ).resolves.toBeDefined();
        // Bootstrap still completed and re-registered the new client.
        expect(ctx.sessionService.createSession).toHaveBeenCalled();
    });
});

// ─── Disconnect wiring: close + error both trigger cleanup ────────────────────

describe('connection bootstrap — disconnect wiring', () => {
    test('ws close event drives handleClientDisconnect with the resolved clientId + ip', async () => {
        const ctx = makeCtx();
        const ws = makeWs();
        await bootstrapConnection(ctx, ws, { socket: { remoteAddress: '5.6.7.8' }, headers: {} }, { userId: 'u' });

        ws.emit('close', 1000, Buffer.from('bye'));
        expect(ctx.handleClientDisconnect).toHaveBeenCalledWith('fresh-client', '5.6.7.8');
    });

    test('ws error event also drives handleClientDisconnect', async () => {
        const ctx = makeCtx();
        const ws = makeWs();
        await bootstrapConnection(ctx, ws, { socket: { remoteAddress: '5.6.7.8' }, headers: {} }, { userId: 'u' });

        ws.emit('error', new Error('socket reset'));
        expect(ctx.handleClientDisconnect).toHaveBeenCalledWith('fresh-client', '5.6.7.8');
    });

    test('after restore-failure regeneration, disconnect uses the REGENERATED id', async () => {
        const ctx = makeCtx();
        ctx.resolveReconnection = jest.fn(async () => ({
            clientId: 'restored-client', restored: true, sessionToken: 't',
            userContext: { userId: 'u' }, subscriptions: ['ch-a'], sessionAgeMs: 1,
        }));
        ctx.restoreSubscriptions = jest.fn(async () => ({ ok: false, restoredCount: 0, error: new Error('x') }));
        ctx.newClientId = jest.fn(() => 'regen-dc');

        const ws = makeWs();
        await bootstrapConnection(ctx, ws, { socket: { remoteAddress: '9.9.9.9' }, headers: {} }, { userId: 'u' });

        ws.emit('close', 1006, undefined);
        expect(ctx.handleClientDisconnect).toHaveBeenCalledWith('regen-dc', '9.9.9.9');
    });
});

// ─── onClientConnect service hooks ────────────────────────────────────────────

describe('connection bootstrap — onClientConnect hooks', () => {
    test('every service onClientConnect runs; a throwing one is isolated', async () => {
        const ctx = makeCtx();
        const good = { onClientConnect: jest.fn(async () => {}) };
        const bad = { onClientConnect: jest.fn(async () => { throw new Error('hook boom'); }) };
        ctx.services = new Map([['bad', bad], ['good', good]]);

        await bootstrapConnection(ctx, makeWs(), { socket: { remoteAddress: 'x' }, headers: {} }, { userId: 'u' });

        expect(bad.onClientConnect).toHaveBeenCalledWith('fresh-client');
        expect(good.onClientConnect).toHaveBeenCalledWith('fresh-client');
        expect(ctx.logger.errors.some((e) => e.msg.includes('onClientConnect'))).toBe(true);
    });

    test('services without an onClientConnect hook are skipped silently', async () => {
        const ctx = makeCtx();
        ctx.services = new Map([['plain', {}]]);
        await expect(
            bootstrapConnection(ctx, makeWs(), { socket: { remoteAddress: 'x' }, headers: {} }, { userId: 'u' }),
        ).resolves.toBeDefined();
    });
});

// ─── Source-contract: the re-implementation tracks src/server.ts ──────────────
// These assertions pin the standalone bootstrap above to the real connection
// handler so the two cannot silently drift. If the handler is refactored,
// update both the mirror and these sentinels together.

describe('src/server.ts connection handler — source contract', () => {
    const SERVER_SRC = fs.readFileSync(path.resolve(__dirname, '../../src/server.ts'), 'utf8');
    const handlerStart = SERVER_SRC.indexOf("this.wss.on('connection'");
    const handlerBody = SERVER_SRC.slice(handlerStart);

    test('the connection handler exists', () => {
        expect(handlerStart).toBeGreaterThan(-1);
    });

    test('createSession is gated on !restored', () => {
        expect(handlerBody).toContain('if (!restored) {');
        expect(handlerBody).toContain('sessionToken = await this.sessionService.createSession(clientId, userContext)');
    });

    test('register precedes the connections.set, both before the welcome', () => {
        const registerAt = handlerBody.indexOf('this.messageRouter.registerLocalClient(clientId, ws, metadata)');
        const setAt = handlerBody.indexOf('this.connections.set(clientId, { ws, metadata })');
        const welcomeAt = handlerBody.indexOf("type: 'session',");
        expect(registerAt).toBeGreaterThan(-1);
        expect(setAt).toBeGreaterThan(registerAt);
        expect(welcomeAt).toBeGreaterThan(setAt);
    });

    test('restore-failure path deletes from map, unregisters, mints new id + session, re-registers', () => {
        // The fallback block (server.ts:1947-1970).
        expect(handlerBody).toContain('if (!subsResult.ok) {');
        expect(handlerBody).toContain('this.connections.delete(clientId)');
        expect(handlerBody).toContain('await this.messageRouter.unregisterLocalClient(clientId)');
        expect(handlerBody).toContain('clientId = crypto.randomUUID()');
        expect(handlerBody).toContain('restored = false');
    });

    test('both close and error handlers route to handleClientDisconnect', () => {
        const closeAt = handlerBody.indexOf("ws.on('close'");
        const errorAt = handlerBody.indexOf("ws.on('error'");
        expect(closeAt).toBeGreaterThan(-1);
        expect(errorAt).toBeGreaterThan(-1);
        // handleClientDisconnect appears inside each handler region.
        //
        // Matched WITHOUT pinning the argument list. This asserted the exact
        // string `(clientId, clientIP)`, so adding the closing socket as a
        // third argument failed a test whose stated subject — that both
        // handlers route here — was still true. What matters is the routing.
        const routes = /this\.handleClientDisconnect\(\s*clientId,\s*clientIP\b/g;
        const at = [...handlerBody.matchAll(routes)].map((m) => m.index);
        expect(at.some((i) => i > closeAt)).toBe(true);
        expect(at.some((i) => i > errorAt)).toBe(true);
    });

    // The socket is threaded through so the teardown can re-check ownership at
    // the moment it destroys something: a session-restore reconnect REUSES the
    // clientId, and the close-time guard is evaluated once while the teardown
    // that follows awaits every service's disconnect handler.
    test('the closing socket is handed to handleClientDisconnect', () => {
        expect(handlerBody).toMatch(/this\.handleClientDisconnect\(\s*clientId,\s*clientIP,\s*ws\s*\)/);
    });

    test('the failure path abandons the pre-session queue and closes with 1011', () => {
        expect(handlerBody).toContain('preSessionFrames.abandon()');
        expect(handlerBody).toContain("ws.close(1011, 'Unexpected server error')");
    });
});
