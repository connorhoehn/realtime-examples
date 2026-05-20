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

// ─── window boundary edge cases (Wave 8 Phase 4) ───────────────────────────────

describe('RateLimiter — window boundary edge cases', () => {
    afterEach(() => jest.useRealTimers());

    test('checkLimit() at EXACTLY 1000ms boundary clears old bucket and starts fresh', () => {
        jest.useFakeTimers();
        // Pin Date.now() to a deterministic origin so we can hit the boundary precisely.
        const t0 = 1_700_000_000_000;
        jest.setSystemTime(t0);

        const rl = makeLimiter();
        const limit = RATE_LIMITS.general;

        // Exhaust the bucket at t0.
        for (let i = 0; i < limit; i++) rl.checkLimit('boundary-client', 'general');
        const exhausted = rl.checkLimit('boundary-client', 'general');
        expect(exhausted.allowed).toBe(false);

        // Advance to EXACTLY 1000ms after the original windowStart. The
        // implementation uses `(now - bucket.windowStart) >= 1000`, so 1000ms
        // should be inclusive — old bucket evicted, new window opens with
        // full capacity.
        jest.setSystemTime(t0 + 1000);
        const atBoundary = rl.checkLimit('boundary-client', 'general');
        expect(atBoundary.allowed).toBe(true);
        expect(atBoundary.current).toBe(1);
        expect(atBoundary.remaining).toBe(limit - 1);

        rl.destroy();
    });

    test('checkLimit() at 999ms (one ms before boundary) reuses existing bucket (no recreation)', () => {
        jest.useFakeTimers();
        const t0 = 1_700_000_000_000;
        jest.setSystemTime(t0);

        const rl = makeLimiter();

        rl.checkLimit('client-x', 'general');
        const initialBucket = rl.clients.get('client-x').get('general');
        const initialWindowStart = initialBucket.windowStart;

        // Advance to 999ms — strictly inside the recreation threshold
        // (which is `now - bucket.windowStart >= 1000`). The same bucket
        // instance should be reused, accumulating the count.
        jest.setSystemTime(t0 + 999);
        const next = rl.checkLimit('client-x', 'general');
        expect(next.allowed).toBe(true);
        expect(next.current).toBe(2);
        const sameBucket = rl.clients.get('client-x').get('general');
        expect(sameBucket.windowStart).toBe(initialWindowStart);

        rl.destroy();
    });

    test('two checkLimit() calls within 50ms see the SAME bucket — count accumulates atomically', () => {
        jest.useFakeTimers();
        const t0 = 1_700_000_000_000;
        jest.setSystemTime(t0);

        const rl = makeLimiter();

        // Two rapid back-to-back calls share the same bucket instance.
        const r1 = rl.checkLimit('concurrent-client', 'general');
        const bucketA = rl.clients.get('concurrent-client').get('general');

        jest.setSystemTime(t0 + 25);
        const r2 = rl.checkLimit('concurrent-client', 'general');
        const bucketB = rl.clients.get('concurrent-client').get('general');

        jest.setSystemTime(t0 + 50);
        const r3 = rl.checkLimit('concurrent-client', 'general');
        const bucketC = rl.clients.get('concurrent-client').get('general');

        // Atomic bucket identity — three calls, one bucket. The count
        // increments in lockstep so two concurrent callers cannot
        // double-spend a single token.
        expect(bucketA).toBe(bucketB);
        expect(bucketB).toBe(bucketC);
        expect(r1.current).toBe(1);
        expect(r2.current).toBe(2);
        expect(r3.current).toBe(3);

        rl.destroy();
    });

    test('multiple identities racing simultaneously → independent buckets, no cross-leakage', () => {
        jest.useFakeTimers();
        const t0 = 1_700_000_000_000;
        jest.setSystemTime(t0);

        const rl = makeLimiter();
        const limit = RATE_LIMITS.general;

        // Interleave calls from 4 clients within the same 1s window.
        // Time is frozen so the underlying TokenBucket cannot refill — pure
        // burst exhaustion proves the buckets are independent.
        const clients = ['c-1', 'c-2', 'c-3', 'c-4'];
        for (let i = 0; i < limit; i++) {
            for (const c of clients) rl.checkLimit(c, 'general');
        }

        // Each client now has count=limit AND zero TokenBucket capacity
        // (because Date.now is frozen at t0 — no refill happened).
        // One more call from each should be denied with deniedBy unset
        // (single-dimension path).
        for (const c of clients) {
            const result = rl.checkLimit(c, 'general');
            expect(result.allowed).toBe(false);
            expect(result.remaining).toBe(0);
        }

        // Sanity: separate bucket maps confirm no cross-leakage at the
        // store layer.
        for (const c of clients) {
            expect(rl.clients.has(c)).toBe(true);
            const bucket = rl.clients.get(c).get('general');
            // count is limit + 1 — the failed call still incremented count.
            expect(bucket.count).toBe(limit + 1);
        }

        rl.destroy();
    });

    test('exhausted bucket — next call is rejected immediately (no slip-through)', () => {
        jest.useFakeTimers();
        const t0 = 1_700_000_000_000;
        jest.setSystemTime(t0);

        const rl = makeLimiter();
        const limit = RATE_LIMITS.general;

        for (let i = 0; i < limit; i++) rl.checkLimit('exhaust-c', 'general');

        // Fire 10 calls back-to-back with the clock frozen — no refill can
        // happen mid-burst, so every call past the limit is denied.
        for (let i = 0; i < 10; i++) {
            const r = rl.checkLimit('exhaust-c', 'general');
            expect(r.allowed).toBe(false);
            expect(r.remaining).toBe(0);
        }

        rl.destroy();
    });

    test('cleanup sweep clears old buckets without affecting active ones', () => {
        jest.useFakeTimers();
        const { RATE_LIMIT_CLEANUP_INTERVAL_MS, RATE_LIMIT_STALE_WINDOW_MS } = require('../src/config/constants');
        const t0 = 1_700_000_000_000;
        jest.setSystemTime(t0);

        const rl = makeLimiter();

        // Stale client — touched at t0 only.
        rl.checkLimit('stale-client', 'general');
        expect(rl.clients.has('stale-client')).toBe(true);

        // Advance the timer queue to just before cleanup fires, AND set
        // system time to match. Then touch active-client so its
        // windowStart is fresh from the sweep's perspective.
        const justBeforeSweep = t0 + RATE_LIMIT_CLEANUP_INTERVAL_MS - 100;
        jest.setSystemTime(justBeforeSweep);
        jest.advanceTimersByTime(RATE_LIMIT_CLEANUP_INTERVAL_MS - 100);
        rl.checkLimit('active-client', 'general');
        expect(rl.clients.has('active-client')).toBe(true);

        // Tick forward by 101ms so cleanup runs at age=101ms-since-touch
        // for active-client (well under STALE_WINDOW_MS=5000), and
        // age=60001ms-since-touch for stale-client (well over STALE).
        jest.setSystemTime(justBeforeSweep + 101);
        jest.advanceTimersByTime(101);

        // stale-client touched at t0 → age = 60001ms > STALE (5000ms) → gone.
        expect(rl.clients.has('stale-client')).toBe(false);
        // active-client touched 101ms ago → age = 101ms < STALE → kept.
        expect(rl.clients.has('active-client')).toBe(true);

        rl.destroy();
    });
});
