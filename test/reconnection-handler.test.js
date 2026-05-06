// test/reconnection-handler.test.js
//
// Tests for handleReconnection: no-token new connection, empty-token new
// connection, valid token + session restored, valid token + session expired
// (records failure), successful subscription restoration, and subscription
// rollback on failure.

jest.mock('../src/observability/metrics', () => ({
    recordReconnectionAttempt: jest.fn(),
    recordReconnectionSuccess: jest.fn(),
    recordReconnectionFailure: jest.fn(),
}));

const { handleReconnection } = require('../src/middleware/reconnection-handler');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeReq(queryString = '') {
    return { url: `/ws${queryString ? '?' + queryString : ''}` };
}

function makeSessionService(session = null) {
    return { restoreSession: jest.fn().mockResolvedValue(session) };
}

function makeRouter() {
    return {
        subscribeToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeFromChannel: jest.fn().mockResolvedValue(undefined),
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
            .mockResolvedValueOnce(undefined)
            .mockResolvedValueOnce(undefined)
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
