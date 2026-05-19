// test/rate-limiter-per-user.test.js
//
// Phase 53 — per-user rate-limit dimension tests.
//
// Validates that:
//  1. Passing no context preserves legacy single-dimension behavior.
//  2. Passing context.userId activates the combined per-client + per-user
//     check — the request is denied if EITHER bucket is exceeded.
//  3. Two clients owned by the same userId share the per-user budget
//     (so a single user can't fan out across N connections to bypass).
//  4. Two clients owned by different userIds have independent per-user
//     budgets (no cross-tenant leakage).
//  5. The `deniedBy` field correctly identifies which dimension said no.
//  6. The per-user bucket survives `removeClient()` — disconnect/reconnect
//     churn cannot reset the per-user counter mid-window.

const RateLimiter = require('../src/middleware/rate-limiter');
const { RATE_LIMITS, PER_USER_RATE_LIMITS } = require('../src/config/constants');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeLimiter() {
    return new RateLimiter(new NoopLogger());
}

describe('RateLimiter — per-user dimension (Phase 53)', () => {
    afterEach(() => jest.useRealTimers());

    test('no context passed → legacy single-dimension behavior unchanged', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const result = rl.checkLimit('client-A', 'general');
        expect(result.allowed).toBe(true);
        expect(result.deniedBy).toBeUndefined();
        rl.destroy();
    });

    test('context with userId activates per-user check', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const result = rl.checkLimit('client-A', 'general', { userId: 'user-1' });
        expect(result.allowed).toBe(true);
        // First call — combined result should report the user dimension as
        // tighter only if user limit < client limit; with current defaults
        // (client general=100, user general=60), user is the tighter dim.
        const userLimit = PER_USER_RATE_LIMITS.general;
        const clientLimit = RATE_LIMITS.general;
        const expectedLimit = userLimit < clientLimit ? userLimit : clientLimit;
        expect(result.limit).toBe(expectedLimit);
        rl.destroy();
    });

    test('two clients with same userId share per-user budget (fan-out bypass blocked)', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const userLimit = PER_USER_RATE_LIMITS.general;

        // Spread the user budget across two clients alternating.
        let allowedCount = 0;
        let lastResult;
        for (let i = 0; i < userLimit + 5; i++) {
            const client = i % 2 === 0 ? 'client-A' : 'client-B';
            lastResult = rl.checkLimit(client, 'general', { userId: 'shared-user' });
            if (lastResult.allowed) allowedCount++;
        }

        expect(allowedCount).toBe(userLimit);
        expect(lastResult.allowed).toBe(false);
        expect(lastResult.deniedBy).toBe('user');
        rl.destroy();
    });

    test('two clients with different userIds have independent per-user budgets', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const userLimit = PER_USER_RATE_LIMITS.general;

        // Burn user-1's budget on client-A.
        for (let i = 0; i < userLimit; i++) {
            rl.checkLimit('client-A', 'general', { userId: 'user-1' });
        }
        const denied = rl.checkLimit('client-A', 'general', { userId: 'user-1' });
        expect(denied.allowed).toBe(false);
        expect(denied.deniedBy).toBe('user');

        // user-2 on a different client should still be admitted.
        const otherUser = rl.checkLimit('client-B', 'general', { userId: 'user-2' });
        expect(otherUser.allowed).toBe(true);
        rl.destroy();
    });

    test('per-client exhaustion before per-user → deniedBy="client"', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        // Use cursor: client cursor=40, user cursor=60 → client is tighter.
        const clientLimit = RATE_LIMITS.cursor;
        for (let i = 0; i < clientLimit; i++) {
            rl.checkLimit('client-A', 'cursor', { userId: 'user-1' });
        }
        const denied = rl.checkLimit('client-A', 'cursor', { userId: 'user-1' });
        expect(denied.allowed).toBe(false);
        expect(denied.deniedBy).toBe('client');
        rl.destroy();
    });

    test('removeClient does NOT reset per-user bucket', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const userLimit = PER_USER_RATE_LIMITS.general;
        for (let i = 0; i < userLimit; i++) {
            rl.checkLimit('client-A', 'general', { userId: 'persistent-user' });
        }
        // Disconnect client-A — per-user bucket should survive.
        rl.removeClient('client-A');

        // New connection from same user — per-user budget already exhausted.
        const next = rl.checkLimit('client-B', 'general', { userId: 'persistent-user' });
        expect(next.allowed).toBe(false);
        expect(next.deniedBy).toBe('user');
        rl.destroy();
    });

    test('window reset (1s elapsed) refills per-user bucket', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const userLimit = PER_USER_RATE_LIMITS.general;
        for (let i = 0; i < userLimit; i++) {
            rl.checkLimit('client-A', 'general', { userId: 'user-1' });
        }
        const denied = rl.checkLimit('client-A', 'general', { userId: 'user-1' });
        expect(denied.allowed).toBe(false);

        jest.advanceTimersByTime(1001);
        const next = rl.checkLimit('client-A', 'general', { userId: 'user-1' });
        expect(next.allowed).toBe(true);
        rl.destroy();
    });

    test('context with userId=null falls back to legacy single-dimension', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const result = rl.checkLimit('client-A', 'general', { userId: null });
        expect(result.allowed).toBe(true);
        expect(result.deniedBy).toBeUndefined();
        // Should be sized to client limit (legacy), not the tighter user limit.
        expect(result.limit).toBe(RATE_LIMITS.general);
        rl.destroy();
    });

    test('stale per-user buckets are reaped by _cleanup', () => {
        jest.useFakeTimers();
        const { RATE_LIMIT_CLEANUP_INTERVAL_MS, RATE_LIMIT_STALE_WINDOW_MS } = require('../src/config/constants');
        const rl = makeLimiter();
        rl.checkLimit('client-A', 'general', { userId: 'ephemeral-user' });
        expect(rl.users.has('ephemeral-user')).toBe(true);
        jest.advanceTimersByTime(RATE_LIMIT_STALE_WINDOW_MS + RATE_LIMIT_CLEANUP_INTERVAL_MS + 1);
        expect(rl.users.has('ephemeral-user')).toBe(false);
        rl.destroy();
    });
});
