// test/reconnection-handler.test.js
//
// Tests for handleReconnection: no-token new connection, empty-token new
// connection, valid token + session restored, valid token + session expired
// (records failure), successful subscription restoration, and subscription
// rollback on failure.

// These tests exercise restore mechanics through the legacy ?sessionToken=
// query form, which is off by default since the first-frame resume protocol
// (security review package 17); opt back in for this file only.
process.env.WSG_ACCEPT_QUERY_SESSION_TOKEN = 'true';

jest.mock('../src/observability/metrics', () => ({
    recordReconnectionAttempt: jest.fn(),
    recordReconnectionSuccess: jest.fn(),
    recordReconnectionFailure: jest.fn(),
}));

const { handleReconnection, restoreSubscriptions } = require('../src/middleware/reconnection-handler');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeReq(queryString = '') {
    return { url: `/ws${queryString ? '?' + queryString : ''}` };
}

function makeSessionService(session = null) {
    return { restoreSession: jest.fn().mockResolvedValue(session) };
}

// NOTE: subscribeToChannel resolves `true` (not `undefined`) — that's the
// real contract (src/core/message-router.ts subscribeToChannel returns
// Promise<boolean>, true on success / false on denial). The old mock
// resolved `undefined`, which only "worked" because the code under test
// used to discard the return value entirely (the bug this file's new
// authz/denial tests cover). getClientData/sendError are also required now
// that subscription restore runs through the same enforceChannelPermission
// interceptor a fresh subscribe uses — default to a permissive (isAdmin)
// context so tests that aren't specifically about authz keep behaving as
// before.
function makeRouter() {
    return {
        subscribeToChannel: jest.fn().mockResolvedValue(true),
        unsubscribeFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientData: jest.fn().mockReturnValue({
            userContext: { userId: 'u-1', isAdmin: true, channels: [] },
        }),
        sendError: jest.fn(),
    };
}

function makeMetrics() {
    return {
        recordReconnectionAttempt: jest.fn(),
        recordReconnectionSuccess: jest.fn(),
        recordReconnectionFailure: jest.fn(),
    };
}

// ─── no session token ─────────────────────────────────────────────────────────

describe('handleReconnection — no session token', () => {
    test('no sessionToken query param → restored=false, new clientId', async () => {
        const result = await handleReconnection({}, makeReq(), makeSessionService(), makeRouter(), new NoopLogger());
        expect(result.restored).toBe(false);
        expect(typeof result.clientId).toBe('string');
        expect(result.clientId.length).toBeGreaterThan(0);
        expect(result.sessionToken).toBeNull();
    });

    test('empty sessionToken → treated as no token, restored=false', async () => {
        const result = await handleReconnection({}, makeReq('sessionToken='), makeSessionService(), makeRouter(), new NoopLogger());
        expect(result.restored).toBe(false);
    });

    test('whitespace-only sessionToken → treated as no token', async () => {
        const result = await handleReconnection({}, makeReq('sessionToken=%20'), makeSessionService(), makeRouter(), new NoopLogger());
        expect(result.restored).toBe(false);
    });
});

// ─── expired / invalid session token ──────────────────────────────────────────

describe('handleReconnection — expired session token', () => {
    test('restoreSession returns null → restored=false', async () => {
        const svc = makeSessionService(null);
        const result = await handleReconnection({}, makeReq('sessionToken=tok-abc'), svc, makeRouter(), new NoopLogger());
        expect(result.restored).toBe(false);
    });

    test('expired token records reconnection failure via metricsCollector', async () => {
        const svc = makeSessionService(null);
        const metrics = makeMetrics();
        await handleReconnection({}, makeReq('sessionToken=tok-abc'), svc, makeRouter(), new NoopLogger(), metrics);
        expect(metrics.recordReconnectionFailure).toHaveBeenCalledWith('expired');
    });
});

// ─── successful session restore ───────────────────────────────────────────────

describe('handleReconnection — successful session restore', () => {
    const SESSION = {
        clientId: 'client-restored',
        subscriptions: ['room:1', 'room:2'],
        userContext: { userId: 'u-1' },
        createdAt: Date.now() - 5000,
    };

    test('returns restored=true and the session clientId', async () => {
        const result = await handleReconnection(
            {}, makeReq('sessionToken=tok-valid'),
            makeSessionService(SESSION), makeRouter(), new NoopLogger(),
        );
        expect(result.restored).toBe(true);
        expect(result.clientId).toBe('client-restored');
    });

    test('returns same sessionToken in response', async () => {
        const result = await handleReconnection(
            {}, makeReq('sessionToken=tok-valid'),
            makeSessionService(SESSION), makeRouter(), new NoopLogger(),
        );
        expect(result.sessionToken).toBe('tok-valid');
    });

    test('subscribes to all channels from session', async () => {
        const router = makeRouter();
        await handleReconnection(
            {}, makeReq('sessionToken=tok-valid'),
            makeSessionService(SESSION), router, new NoopLogger(),
        );
        expect(router.subscribeToChannel).toHaveBeenCalledWith('client-restored', 'room:1');
        expect(router.subscribeToChannel).toHaveBeenCalledWith('client-restored', 'room:2');
    });

    test('records success metric via metricsCollector', async () => {
        const metrics = makeMetrics();
        await handleReconnection(
            {}, makeReq('sessionToken=tok-valid'),
            makeSessionService(SESSION), makeRouter(), new NoopLogger(), metrics,
        );
        expect(metrics.recordReconnectionSuccess).toHaveBeenCalled();
    });
});

// ─── subscription rollback on failure ────────────────────────────────────────

describe('handleReconnection — subscription restore failure', () => {
    test('subscribe failure triggers rollback of already-restored channels', async () => {
        const session = {
            clientId: 'c-fail',
            subscriptions: ['room:1', 'room:2', 'room:3'],
            userContext: null,
            createdAt: Date.now(),
        };
        const router = makeRouter();
        // Fail on the third channel
        router.subscribeToChannel
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(true)
            .mockRejectedValueOnce(new Error('subscribe failed'));

        const result = await handleReconnection(
            {}, makeReq('sessionToken=tok-fail'),
            makeSessionService(session), router, new NoopLogger(),
        );

        // Falls back to new connection
        expect(result.restored).toBe(false);
        expect(result.clientId).not.toBe('c-fail');

        // Rollback: unsubscribed from the 2 successfully-subscribed channels
        expect(router.unsubscribeFromChannel).toHaveBeenCalledWith('c-fail', 'room:1');
        expect(router.unsubscribeFromChannel).toHaveBeenCalledWith('c-fail', 'room:2');
    });
});

// ─── SECURITY: revoked permission must not survive a reconnect ───────────────
//
// Defect #1 — restoreSubscriptions used to replay whatever channels the
// stored session recorded WITHOUT re-checking permission. A user whose
// access to a channel was revoked kept it indefinitely by reconnecting.
// This must route through the same `enforceChannelPermission` interceptor
// (src/realtime-fanout/authz-interceptor.ts) a fresh subscribe uses.

describe('restoreSubscriptions — revoked channel is NOT restored on reconnect', () => {
    test('a channel missing from the client\'s current userContext is skipped, others still restored', async () => {
        const router = makeRouter();
        // Client's CURRENT (post-reconnect) permissions: only room:1. room:2
        // was revoked since the session was created.
        router.getClientData = jest.fn().mockReturnValue({
            userContext: { userId: 'u-1', isAdmin: false, channels: ['room:1'] },
        });
        const logger = new NoopLogger();

        const result = await restoreSubscriptions(router, 'c-1', ['room:1', 'room:2'], logger);

        expect(result.ok).toBe(true);
        // The revoked channel must never even reach subscribeToChannel.
        expect(router.subscribeToChannel).toHaveBeenCalledWith('c-1', 'room:1');
        expect(router.subscribeToChannel).not.toHaveBeenCalledWith('c-1', 'room:2');
        expect(result.restoredCount).toBe(1);
        expect(result.deniedChannels).toEqual(['room:2']);
        // enforceChannelPermission must have told the client about the denial.
        expect(router.sendError).toHaveBeenCalled();
    });
});

// Defect #2 — `subscribeToChannel` returns `false` on denial, it never
// throws (src/core/message-router.ts subscribeToChannel + M3 gap #10 /
// subscribe-service.ts DENIAL CONTRACT). The old restoreSubscriptions
// discarded that return value and pushed the channel into the
// "restored" list regardless, so a router-level denial (operator-disabled
// channel, role not permitted) was silently ignored and the client kept
// the subscription.

describe('restoreSubscriptions — a `false` return from subscribeToChannel is honoured', () => {
    test('a denied channel is not counted as restored, and does not block the rest', async () => {
        const router = makeRouter();
        router.subscribeToChannel = jest.fn()
            .mockResolvedValueOnce(true)   // room:1 — allowed
            .mockResolvedValueOnce(false)  // room:2 — denied by router-level channel config
            .mockResolvedValueOnce(true);  // room:3 — allowed
        const logger = new NoopLogger();

        const result = await restoreSubscriptions(router, 'c-1', ['room:1', 'room:2', 'room:3'], logger);

        expect(result.ok).toBe(true);
        expect(result.restoredCount).toBe(2);
        expect(result.deniedChannels).toEqual(['room:2']);
        // No rollback of the channels that DID succeed — denial isn't a
        // transport failure.
        expect(router.unsubscribeFromChannel).not.toHaveBeenCalled();
    });
});
