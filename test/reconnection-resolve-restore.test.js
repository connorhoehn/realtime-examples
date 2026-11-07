// test/reconnection-resolve-restore.test.js
//
// Tests for the two individually-exported helpers in reconnection-handler.ts:
//   resolveReconnection — resolves a session token from the request URL
//   restoreSubscriptions — re-subscribes and rolls back on failure
//
// handleReconnection (the combined entry-point) is covered by
// test/reconnection-handler.test.js.

'use strict';

// These tests exercise restore mechanics through the legacy ?sessionToken=
// query form, which is off by default since the first-frame resume protocol
// (security review package 17); opt back in for this file only.
process.env.WSG_ACCEPT_QUERY_SESSION_TOKEN = 'true';

jest.mock('../src/observability/metrics', () => ({
    recordReconnectionAttempt: jest.fn(),
    recordReconnectionSuccess: jest.fn(),
    recordReconnectionFailure: jest.fn(),
}));

const {
    resolveReconnection,
    restoreSubscriptions,
} = require('../src/middleware/reconnection-handler');

const promMetrics = require('../src/observability/metrics');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

class SpyLogger {
    constructor() { this.infos = []; this.warns = []; this.errors = []; }
    debug() {}
    info(msg, meta) { this.infos.push({ msg, meta }); }
    warn(msg, meta) { this.warns.push({ msg, meta }); }
    error(msg, meta) { this.errors.push({ msg, meta }); }
}

function makeReq(qs = '') {
    return { url: `/ws${qs ? '?' + qs : ''}` };
}

function makeSessionService(session = null) {
    return { restoreSession: jest.fn().mockResolvedValue(session) };
}

// subscribeToChannel resolves `true` (its real contract — see
// src/core/message-router.ts) rather than `undefined`; restoreSubscriptions
// now honors that return value (a security fix — a `false`/falsy return
// used to be silently discarded and the channel counted as restored
// anyway). getClientData/sendError are required because subscription
// restore now runs each channel through the same enforceChannelPermission
// interceptor a fresh subscribe uses; default to a permissive (isAdmin)
// context so these non-authz-focused tests keep their original behavior.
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

afterEach(() => jest.clearAllMocks());

// ─── resolveReconnection ──────────────────────────────────────────────────────

describe('resolveReconnection — no session token', () => {
    test('returns restored=false and a fresh UUID clientId when no sessionToken param', async () => {
        const result = await resolveReconnection(makeReq(), makeSessionService(), new NoopLogger());
        expect(result.restored).toBe(false);
        expect(typeof result.clientId).toBe('string');
        expect(result.clientId.length).toBeGreaterThan(0);
        expect(result.sessionToken).toBeNull();
    });

    test('returns restored=false for whitespace-only sessionToken', async () => {
        const result = await resolveReconnection(
            makeReq('sessionToken=   '),
            makeSessionService(),
            new NoopLogger(),
        );
        expect(result.restored).toBe(false);
    });

    test('subscriptions is empty when no token', async () => {
        const result = await resolveReconnection(makeReq(), makeSessionService(), new NoopLogger());
        expect(result.subscriptions).toEqual([]);
    });
});

describe('resolveReconnection — valid session token', () => {
    const mockSession = {
        clientId: 'c-saved',
        userContext: { userId: 'u1' },
        subscriptions: ['room:1', 'room:2'],
        createdAt: Date.now() - 5000,
    };

    test('returns restored=true with the saved clientId', async () => {
        const result = await resolveReconnection(
            makeReq('sessionToken=tok-abc'),
            makeSessionService(mockSession),
            new NoopLogger(),
        );
        expect(result.restored).toBe(true);
        expect(result.clientId).toBe('c-saved');
    });

    test('passes sessionToken through', async () => {
        const result = await resolveReconnection(
            makeReq('sessionToken=tok-abc'),
            makeSessionService(mockSession),
            new NoopLogger(),
        );
        expect(result.sessionToken).toBe('tok-abc');
    });

    test('returns the session subscriptions list', async () => {
        const result = await resolveReconnection(
            makeReq('sessionToken=tok-abc'),
            makeSessionService(mockSession),
            new NoopLogger(),
        );
        expect(result.subscriptions).toEqual(['room:1', 'room:2']);
    });

    test('records reconnection attempt via metricsCollector', async () => {
        const mc = { recordReconnectionAttempt: jest.fn(), recordReconnectionFailure: jest.fn() };
        await resolveReconnection(
            makeReq('sessionToken=tok-abc'),
            makeSessionService(mockSession),
            new NoopLogger(),
            mc,
        );
        expect(mc.recordReconnectionAttempt).toHaveBeenCalled();
    });

    test('records reconnection attempt via prom metrics when metricsCollector is provided', async () => {
        const mc = { recordReconnectionAttempt: jest.fn(), recordReconnectionFailure: jest.fn() };
        await resolveReconnection(
            makeReq('sessionToken=tok-abc'),
            makeSessionService(mockSession),
            new NoopLogger(),
            mc,
        );
        expect(promMetrics.recordReconnectionAttempt).toHaveBeenCalled();
    });

    test('sessionAgeMs is a non-negative number when createdAt is set', async () => {
        const result = await resolveReconnection(
            makeReq('sessionToken=tok-abc'),
            makeSessionService(mockSession),
            new NoopLogger(),
        );
        expect(typeof result.sessionAgeMs).toBe('number');
        expect(result.sessionAgeMs).toBeGreaterThanOrEqual(0);
    });
});

describe('resolveReconnection — expired/unknown session token', () => {
    test('returns restored=false when restoreSession returns null', async () => {
        const result = await resolveReconnection(
            makeReq('sessionToken=tok-expired'),
            makeSessionService(null),
            new NoopLogger(),
        );
        expect(result.restored).toBe(false);
    });

    test('records reconnection failure via metricsCollector', async () => {
        const mc = { recordReconnectionAttempt: jest.fn(), recordReconnectionFailure: jest.fn() };
        await resolveReconnection(
            makeReq('sessionToken=tok-expired'),
            makeSessionService(null),
            new NoopLogger(),
            mc,
        );
        expect(mc.recordReconnectionFailure).toHaveBeenCalledWith('expired');
    });
});

// ─── restoreSubscriptions ─────────────────────────────────────────────────────

describe('restoreSubscriptions — happy path', () => {
    test('returns ok=true with restoredCount matching channel count', async () => {
        const router = makeRouter();
        const result = await restoreSubscriptions(
            router, 'c1', ['room:1', 'room:2'], new NoopLogger(),
        );
        expect(result.ok).toBe(true);
        expect(result.restoredCount).toBe(2);
    });

    test('calls subscribeToChannel for each channel in order', async () => {
        const router = makeRouter();
        await restoreSubscriptions(router, 'c1', ['room:A', 'room:B'], new NoopLogger());
        expect(router.subscribeToChannel).toHaveBeenCalledWith('c1', 'room:A');
        expect(router.subscribeToChannel).toHaveBeenCalledWith('c1', 'room:B');
    });

    test('returns ok=true with restoredCount=0 for empty subscriptions list', async () => {
        const router = makeRouter();
        const result = await restoreSubscriptions(router, 'c1', [], new NoopLogger());
        expect(result.ok).toBe(true);
        expect(result.restoredCount).toBe(0);
    });
});

describe('restoreSubscriptions — failure + rollback', () => {
    test('returns ok=false when subscribeToChannel throws', async () => {
        const router = makeRouter();
        router.subscribeToChannel
            .mockResolvedValueOnce(true)  // room:1 succeeds
            .mockRejectedValueOnce(new Error('sub failed')); // room:2 fails

        const result = await restoreSubscriptions(
            router, 'c1', ['room:1', 'room:2'], new NoopLogger(),
        );
        expect(result.ok).toBe(false);
    });

    test('rolls back already-subscribed channels on failure', async () => {
        const router = makeRouter();
        router.subscribeToChannel
            .mockResolvedValueOnce(true)
            .mockRejectedValueOnce(new Error('sub failed'));

        await restoreSubscriptions(router, 'c1', ['room:1', 'room:2'], new NoopLogger());

        expect(router.unsubscribeFromChannel).toHaveBeenCalledWith('c1', 'room:1');
    });

    test('restoredCount reflects how many succeeded before failure', async () => {
        const router = makeRouter();
        router.subscribeToChannel
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(true)
            .mockRejectedValueOnce(new Error('third fails'));

        const result = await restoreSubscriptions(
            router, 'c1', ['a', 'b', 'c'], new NoopLogger(),
        );
        expect(result.ok).toBe(false);
        expect(result.restoredCount).toBe(2);
    });

    test('logs error when rollback also fails', async () => {
        const logger = new SpyLogger();
        const router = makeRouter();
        router.subscribeToChannel.mockRejectedValue(new Error('sub failed'));
        router.unsubscribeFromChannel.mockRejectedValue(new Error('rollback failed'));

        await restoreSubscriptions(router, 'c1', ['room:1'], logger);

        // No throw; error logged for the rollback failure
        expect(logger.errors.length).toBeGreaterThan(0);
    });
});
