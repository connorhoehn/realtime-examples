'use strict';

// These tests exercise restore mechanics through the legacy ?sessionToken=
// query form, which is off by default since the first-frame resume protocol
// (security review package 17); opt back in for this file only.
process.env.WSG_ACCEPT_QUERY_SESSION_TOKEN = 'true';
// test/reconnection-handler-edge.test.js
//
// Covers branches not reached by the existing reconnection test files:
//   1. L51 cond-expr branch 1: session.subscriptions not an array → returns []
//   2. L52 cond-expr branch 1: session.createdAt absent → sessionAgeMs = 0
//   3. L151 if branch 0: handleReconnection — result.ok=false + metricsCollector present → recordReconnectionFailure called
//   4. L166 binary-expr branch 1: resolved.sessionAgeMs = 0 → || 0 fallback fires in recordReconnectionSuccess

const { resolveReconnection, handleReconnection } = require('../src/middleware/reconnection-handler');

function makeReq(sessionToken) {
    return { url: sessionToken ? `/?sessionToken=${sessionToken}` : '/' };
}

function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
}

// ── L51 cond-expr branch 1: session.subscriptions is not an array ─────────────

describe('resolveReconnection — session.subscriptions not an array (L51 branch 1)', () => {
    test('session.subscriptions = undefined → result.subscriptions = []', async () => {
        const session = {
            clientId: 'c-1',
            userContext: {},
            createdAt: Date.now(),
            // subscriptions deliberately absent
        };
        const sessionService = { restoreSession: jest.fn().mockResolvedValue(session) };
        const result = await resolveReconnection(makeReq('tok-1'), sessionService, makeLogger());
        expect(result.subscriptions).toEqual([]);
    });

    test('session.subscriptions = null → result.subscriptions = []', async () => {
        const session = { clientId: 'c-2', userContext: {}, createdAt: Date.now(), subscriptions: null };
        const sessionService = { restoreSession: jest.fn().mockResolvedValue(session) };
        const result = await resolveReconnection(makeReq('tok-2'), sessionService, makeLogger());
        expect(result.subscriptions).toEqual([]);
    });
});

// ── L52 cond-expr branch 1: session.createdAt absent → sessionAgeMs = 0 ─────

describe('resolveReconnection — session.createdAt absent (L52 branch 1)', () => {
    test('session without createdAt → sessionAgeMs = 0', async () => {
        const session = { clientId: 'c-3', userContext: {}, subscriptions: [] };
        const sessionService = { restoreSession: jest.fn().mockResolvedValue(session) };
        const result = await resolveReconnection(makeReq('tok-3'), sessionService, makeLogger());
        expect(result.sessionAgeMs).toBe(0);
    });
});

// ── L151 if branch 0: restore failure + metricsCollector ─────────────────────

describe('handleReconnection — subscription restore fails with metricsCollector (L151 if-true)', () => {
    test('metricsCollector.recordReconnectionFailure called when restoreSubscriptions fails', async () => {
        const recordReconnectionFailure = jest.fn();
        const metricsCollector = {
            recordReconnectionAttempt: jest.fn(),
            recordReconnectionFailure,
            recordReconnectionSuccess: jest.fn(),
        };
        const logger = makeLogger();
        const session = {
            clientId: 'c-4',
            userContext: {},
            createdAt: Date.now(),
            subscriptions: ['room:1'],
        };
        const sessionService = { restoreSession: jest.fn().mockResolvedValue(session) };
        // messageRouter.subscribeToChannel throws → restoreSubscriptions returns { ok: false }
        // getClientData/sendError: restoreSubscriptions now runs the channel
        // through enforceChannelPermission before calling subscribeToChannel
        // at all — permissive (isAdmin) context so this test still exercises
        // the rejection/rollback path it's named for.
        const messageRouter = {
            subscribeToChannel: jest.fn().mockRejectedValue(new Error('subscribe failed')),
            unsubscribeFromChannel: jest.fn().mockResolvedValue(undefined),
            getClientData: jest.fn().mockReturnValue({
                userContext: { userId: 'u-4', isAdmin: true, channels: [] },
            }),
            sendError: jest.fn(),
        };

        const result = await handleReconnection({}, makeReq('tok-4'), sessionService, messageRouter, logger, metricsCollector);

        // Restoration failed → metricsCollector.recordReconnectionFailure must be called
        expect(recordReconnectionFailure).toHaveBeenCalledWith('subscription_restore_failed');
        // Falls back to new connection
        expect(result.restored).toBe(false);
    });
});

// ── L166 binary-expr branch 1: sessionAgeMs = 0 → || 0 fires ─────────────────

describe('handleReconnection — sessionAgeMs=0 triggers || 0 fallback (L166 branch 1)', () => {
    test('session without createdAt → sessionAgeMs=0 → recordReconnectionSuccess(0 || 0)', async () => {
        const recordReconnectionSuccess = jest.fn();
        const metricsCollector = {
            recordReconnectionAttempt: jest.fn(),
            recordReconnectionSuccess,
        };
        const logger = makeLogger();
        // session.createdAt absent → sessionAgeMs = 0 → 0 || 0 = 0
        const session = { clientId: 'c-5', userContext: {}, subscriptions: [] };
        const sessionService = { restoreSession: jest.fn().mockResolvedValue(session) };
        const messageRouter = {
            subscribeToChannel: jest.fn().mockResolvedValue(undefined),
            unsubscribeFromChannel: jest.fn().mockResolvedValue(undefined),
        };

        const result = await handleReconnection({}, makeReq('tok-5'), sessionService, messageRouter, logger, metricsCollector);

        expect(result.restored).toBe(true);
        // recordReconnectionSuccess called with 0 (from || 0 fallback)
        expect(recordReconnectionSuccess).toHaveBeenCalledWith(0);
    });
});
