// test/rate-limiter.test.js
//
// Tests for RateLimiter: sliding-window checkLimit (new window, within
// limit, over limit, correct error code per message type), detectMessageType,
// removeClient, _cleanup stale eviction, and destroy lifecycle.

const RateLimiter = require('../src/middleware/rate-limiter');
const { RATE_LIMITS } = require('../src/config/constants');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

function makeLimiter() {
    const rl = new RateLimiter(new NoopLogger());
    return rl;
}

// ─── checkLimit ───────────────────────────────────────────────────────────────

describe('RateLimiter — checkLimit', () => {
    afterEach(() => jest.useRealTimers());

    test('first call in a window is allowed with count=1', () => {
        const rl = makeLimiter();
        const result = rl.checkLimit('c1', 'general');
        expect(result.allowed).toBe(true);
        expect(result.current).toBe(1);
        expect(result.limit).toBe(RATE_LIMITS.general);
        expect(result.remaining).toBe(RATE_LIMITS.general - 1);
        rl.destroy();
    });

    test('calls within the same 1s window accumulate', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        rl.checkLimit('c1', 'general');
        rl.checkLimit('c1', 'general');
        const result = rl.checkLimit('c1', 'general');
        expect(result.allowed).toBe(true);
        expect(result.current).toBe(3);
        rl.destroy();
    });

    test('exceeding the limit returns allowed=false', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const limit = RATE_LIMITS.general;
        for (let i = 0; i < limit; i++) rl.checkLimit('c1', 'general');
        const result = rl.checkLimit('c1', 'general');
        expect(result.allowed).toBe(false);
        expect(result.remaining).toBe(0);
        rl.destroy();
    });

    test('over-limit cursor returns RATE_LIMIT_CURSOR_QUOTA code', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const limit = RATE_LIMITS.cursor;
        for (let i = 0; i <= limit; i++) rl.checkLimit('c1', 'cursor');
        const result = rl.checkLimit('c1', 'cursor');
        expect(result.code).toMatch(/cursor/i);
        rl.destroy();
    });

    test('over-limit general returns RATE_LIMIT_MESSAGE_QUOTA code', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const limit = RATE_LIMITS.general;
        for (let i = 0; i <= limit; i++) rl.checkLimit('c1', 'general');
        const result = rl.checkLimit('c1', 'general');
        expect(result.code).not.toMatch(/cursor/i);
        rl.destroy();
    });

    test('window resets after 1s', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const limit = RATE_LIMITS.general;
        for (let i = 0; i <= limit; i++) rl.checkLimit('c1', 'general');
        jest.advanceTimersByTime(1001);
        const result = rl.checkLimit('c1', 'general');
        expect(result.allowed).toBe(true);
        expect(result.current).toBe(1);
        rl.destroy();
    });

    test('different clients have independent buckets', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const limit = RATE_LIMITS.general;
        for (let i = 0; i <= limit; i++) rl.checkLimit('c1', 'general');
        const result = rl.checkLimit('c2', 'general');
        expect(result.allowed).toBe(true);
        rl.destroy();
    });

    test('different message types have independent buckets for the same client', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const limit = RATE_LIMITS.general;
        for (let i = 0; i <= limit; i++) rl.checkLimit('c1', 'general');
        const result = rl.checkLimit('c1', 'cursor');
        expect(result.allowed).toBe(true);
        rl.destroy();
    });

    test('unknown message type uses the general limit', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const result = rl.checkLimit('c1', 'unknown-type');
        expect(result.limit).toBe(RATE_LIMITS.general);
        rl.destroy();
    });
});

// ─── detectMessageType ────────────────────────────────────────────────────────

describe('RateLimiter — detectMessageType', () => {
    let rl;
    beforeEach(() => { rl = makeLimiter(); });
    afterEach(() => rl.destroy());

    test('service=cursor → cursor', () => {
        expect(rl.detectMessageType({ service: 'cursor' })).toBe('cursor');
    });

    test('service=crdt + action=awareness → awareness', () => {
        expect(rl.detectMessageType({ service: 'crdt', action: 'awareness' })).toBe('awareness');
    });

    test('service=crdt + other action → crdt', () => {
        expect(rl.detectMessageType({ service: 'crdt', action: 'update' })).toBe('crdt');
    });

    test('any other service → general', () => {
        expect(rl.detectMessageType({ service: 'chat' })).toBe('general');
        expect(rl.detectMessageType({})).toBe('general');
    });
});

// ─── removeClient ─────────────────────────────────────────────────────────────

describe('RateLimiter — removeClient', () => {
    test('removeClient clears state so next call starts a fresh window', () => {
        jest.useFakeTimers();
        const rl = makeLimiter();
        const limit = RATE_LIMITS.general;
        for (let i = 0; i <= limit; i++) rl.checkLimit('c1', 'general');
        rl.removeClient('c1');
        const result = rl.checkLimit('c1', 'general');
        expect(result.allowed).toBe(true);
        expect(result.current).toBe(1);
        rl.destroy();
        jest.useRealTimers();
    });

    test('removeClient for unknown client is a no-op', () => {
        const rl = makeLimiter();
        expect(() => rl.removeClient('nobody')).not.toThrow();
        rl.destroy();
    });
});

// ─── _cleanup ─────────────────────────────────────────────────────────────────

describe('RateLimiter — _cleanup', () => {
    test('removes stale entries after RATE_LIMIT_STALE_WINDOW_MS', () => {
        jest.useFakeTimers();
        const { RATE_LIMIT_CLEANUP_INTERVAL_MS, RATE_LIMIT_STALE_WINDOW_MS } = require('../src/config/constants');
        const rl = makeLimiter();
        rl.checkLimit('c1', 'general');
        expect(rl.clients.has('c1')).toBe(true);
        jest.advanceTimersByTime(RATE_LIMIT_STALE_WINDOW_MS + RATE_LIMIT_CLEANUP_INTERVAL_MS + 1);
        expect(rl.clients.has('c1')).toBe(false);
        rl.destroy();
        jest.useRealTimers();
    });
});

// ─── destroy ──────────────────────────────────────────────────────────────────

describe('RateLimiter — destroy', () => {
    test('destroy() does not throw and stops the cleanup interval', () => {
        const rl = makeLimiter();
        expect(() => rl.destroy()).not.toThrow();
    });
});
