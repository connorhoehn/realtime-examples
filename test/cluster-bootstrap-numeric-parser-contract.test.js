// test/cluster-bootstrap-numeric-parser-contract.test.js
//
// Contract coverage for the three remaining operator-facing parsers in
// `src/cluster/cluster-bootstrap.ts` — follow-up to hub#1473 (4e2b207)
// which pinned `isOwnershipRoutingEnabled` + `resolveSize`.
//
//   - `resolveTombstoneTtl(opts)` — WSG_TOMBSTONE_TTL_MS parser; default
//     one week.  Validity gate is `Number.isFinite(n) && n > 0` —
//     positive-only.
//   - `resolveTeardownDelay(opts)` — WSG_TEARDOWN_DELAY_MS parser;
//     default 50ms.  Validity gate is `Number.isFinite(n) && n >= 0` —
//     zero IS valid (no delay).
//   - `resolveTransport(opts)` — WSG_CLUSTER_TRANSPORT parser; default
//     'in-memory'.  Uses `||` falsy-coalescence, not `!= null`.
//
// What `test/cluster-bootstrap-internal.test.js` already covers: the
// happy path for each helper — defaults, opts wins, env read.  What it
// does NOT lock down is the operator-facing CONTRACT diffs:
//
//   - `!= null` precedence on the numeric parsers vs `||` on the
//     transport parser (matters for opts.tombstoneTTLMs=0 routing,
//     opts.transport='' fallthrough)
//   - `> 0` (TTL must be positive) vs `>= 0` (Teardown accepts zero) —
//     a refactor that "unifies" them silently breaks
//     `WSG_TEARDOWN_DELAY_MS=0` (skip-the-delay) operator intent
//   - `Number()` coercion of env-var strings, including:
//       - whitespace tolerance (`Number(' 5000 ')` === 5000)
//       - Infinity rejection (`Number.isFinite(Infinity)` === false)
//   - Negative values fall back to default for BOTH numeric parsers
//
// A "cleanup" refactor that drops `!= null` for `||`, unifies `>` and
// `>=`, removes `Number.isFinite`, or swaps the resolveTransport `||`
// chain for `!= null` would not break the existing happy-path tests
// but WOULD change operator-facing behavior on a config rollback.
// This file fills that contract gap.
//
// If you change a parser shape intentionally (e.g. add Infinity support
// for TTL), update these assertions and the constitution's "Env vars
// now load-bearing" section together.

'use strict';

const {
    _internal: {
        resolveTombstoneTtl,
        resolveTeardownDelay,
        resolveTransport,
    },
} = require('../src/cluster/cluster-bootstrap');

const PRIOR_TTL = process.env.WSG_TOMBSTONE_TTL_MS;
const PRIOR_TEARDOWN = process.env.WSG_TEARDOWN_DELAY_MS;
const PRIOR_TRANSPORT = process.env.WSG_CLUSTER_TRANSPORT;

afterEach(() => {
    if (PRIOR_TTL === undefined) delete process.env.WSG_TOMBSTONE_TTL_MS;
    else process.env.WSG_TOMBSTONE_TTL_MS = PRIOR_TTL;
    if (PRIOR_TEARDOWN === undefined) delete process.env.WSG_TEARDOWN_DELAY_MS;
    else process.env.WSG_TEARDOWN_DELAY_MS = PRIOR_TEARDOWN;
    if (PRIOR_TRANSPORT === undefined) delete process.env.WSG_CLUSTER_TRANSPORT;
    else process.env.WSG_CLUSTER_TRANSPORT = PRIOR_TRANSPORT;
});

const ONE_WEEK_MS = 7 * 24 * 3600 * 1000;

// ─── resolveTombstoneTtl — `> 0` validity gate + Number() coercion ──────────

describe('resolveTombstoneTtl — env parsing yields finite positive number, falls back otherwise', () => {
    test('env "5000" → 5000 (Number() coercion of string)', () => {
        process.env.WSG_TOMBSTONE_TTL_MS = '5000';
        expect(resolveTombstoneTtl()).toBe(5000);
    });

    test('env "  5000  " → 5000 (Number() trims whitespace)', () => {
        process.env.WSG_TOMBSTONE_TTL_MS = '  5000  ';
        expect(resolveTombstoneTtl()).toBe(5000);
    });

    test('env "0" falls back to one-week default (> 0 contract, zero rejected)', () => {
        process.env.WSG_TOMBSTONE_TTL_MS = '0';
        expect(resolveTombstoneTtl()).toBe(ONE_WEEK_MS);
    });

    test('env "-1" falls back to default', () => {
        process.env.WSG_TOMBSTONE_TTL_MS = '-1';
        expect(resolveTombstoneTtl()).toBe(ONE_WEEK_MS);
    });

    test('env "abc" (NaN) falls back to default', () => {
        process.env.WSG_TOMBSTONE_TTL_MS = 'abc';
        expect(resolveTombstoneTtl()).toBe(ONE_WEEK_MS);
    });

    test('env "" (Number("") === 0) falls back to default', () => {
        process.env.WSG_TOMBSTONE_TTL_MS = '';
        expect(resolveTombstoneTtl()).toBe(ONE_WEEK_MS);
    });

    test('env "Infinity" falls back to default — Number.isFinite contract', () => {
        process.env.WSG_TOMBSTONE_TTL_MS = 'Infinity';
        expect(resolveTombstoneTtl()).toBe(ONE_WEEK_MS);
    });
});

describe('resolveTombstoneTtl — opts.tombstoneTTLMs precedence + != null routing', () => {
    test('opts.tombstoneTTLMs=42 overrides env="9999"', () => {
        process.env.WSG_TOMBSTONE_TTL_MS = '9999';
        expect(resolveTombstoneTtl({ tombstoneTTLMs: 42 })).toBe(42);
    });

    test('opts.tombstoneTTLMs=null falls through to env="9999" (!= null contract)', () => {
        process.env.WSG_TOMBSTONE_TTL_MS = '9999';
        expect(resolveTombstoneTtl({ tombstoneTTLMs: null })).toBe(9999);
    });

    test('opts.tombstoneTTLMs=undefined falls through to env="9999"', () => {
        process.env.WSG_TOMBSTONE_TTL_MS = '9999';
        expect(resolveTombstoneTtl({ tombstoneTTLMs: undefined })).toBe(9999);
    });

    test('opts.tombstoneTTLMs=0 is NOT null → routes to validity gate → default (> 0 rejects zero)', () => {
        // The != null precedence matters here: opts=0 is "explicit value
        // 0", not "no opinion". It still falls to the > 0 gate and the
        // default. A refactor that swapped `!= null` for `||` would NOT
        // route through the gate for opts=0 — it would silently use the
        // env-var fallback instead.
        process.env.WSG_TOMBSTONE_TTL_MS = '9999';
        expect(resolveTombstoneTtl({ tombstoneTTLMs: 0 })).toBe(ONE_WEEK_MS);
    });

    test('opts.tombstoneTTLMs="3000" (string) coerces via Number()', () => {
        delete process.env.WSG_TOMBSTONE_TTL_MS;
        expect(resolveTombstoneTtl({ tombstoneTTLMs: '3000' })).toBe(3000);
    });
});

// ─── resolveTeardownDelay — `>= 0` validity gate (zero allowed) ─────────────

describe('resolveTeardownDelay — env parsing yields finite non-negative number, falls back otherwise', () => {
    test('env "100" → 100', () => {
        process.env.WSG_TEARDOWN_DELAY_MS = '100';
        expect(resolveTeardownDelay()).toBe(100);
    });

    test('env "0" → 0 (>= 0 contract; zero is a valid "no delay")', () => {
        // This is the OPPOSITE of resolveTombstoneTtl's `> 0` gate.
        // Operator intent for `WSG_TEARDOWN_DELAY_MS=0` is "skip the
        // teardown delay entirely" — must be preserved.
        process.env.WSG_TEARDOWN_DELAY_MS = '0';
        expect(resolveTeardownDelay()).toBe(0);
    });

    test('env "-1" falls back to 50 (negative rejected)', () => {
        process.env.WSG_TEARDOWN_DELAY_MS = '-1';
        expect(resolveTeardownDelay()).toBe(50);
    });

    test('env "abc" (NaN) falls back to 50', () => {
        process.env.WSG_TEARDOWN_DELAY_MS = 'abc';
        expect(resolveTeardownDelay()).toBe(50);
    });

    test('env "Infinity" falls back to 50 — Number.isFinite contract', () => {
        process.env.WSG_TEARDOWN_DELAY_MS = 'Infinity';
        expect(resolveTeardownDelay()).toBe(50);
    });

    test('env "  250  " → 250 (Number() trims whitespace)', () => {
        process.env.WSG_TEARDOWN_DELAY_MS = '  250  ';
        expect(resolveTeardownDelay()).toBe(250);
    });
});

describe('resolveTeardownDelay — opts.teardownDelayMs precedence + != null routing + zero contract', () => {
    test('opts.teardownDelayMs=0 → 0 (>= 0 gate accepts; opt-out of delay)', () => {
        process.env.WSG_TEARDOWN_DELAY_MS = '500';
        expect(resolveTeardownDelay({ teardownDelayMs: 0 })).toBe(0);
    });

    test('opts.teardownDelayMs=null falls through to env="500"', () => {
        process.env.WSG_TEARDOWN_DELAY_MS = '500';
        expect(resolveTeardownDelay({ teardownDelayMs: null })).toBe(500);
    });

    test('opts.teardownDelayMs=200 overrides env="500"', () => {
        process.env.WSG_TEARDOWN_DELAY_MS = '500';
        expect(resolveTeardownDelay({ teardownDelayMs: 200 })).toBe(200);
    });

    test('opts.teardownDelayMs="75" (string) coerces via Number()', () => {
        delete process.env.WSG_TEARDOWN_DELAY_MS;
        expect(resolveTeardownDelay({ teardownDelayMs: '75' })).toBe(75);
    });
});

// ─── resolveTransport — `||` falsy-coalescence (NOT `!= null`) ──────────────

describe('resolveTransport — falsy-coalescence chain (opts || env || default)', () => {
    test('defaults to "in-memory" when all unset', () => {
        delete process.env.WSG_CLUSTER_TRANSPORT;
        expect(resolveTransport()).toBe('in-memory');
    });

    test('opts.transport="tcp" overrides env="redis"', () => {
        process.env.WSG_CLUSTER_TRANSPORT = 'redis';
        expect(resolveTransport({ transport: 'tcp' })).toBe('tcp');
    });

    test('env="redis" used when opts.transport unset', () => {
        process.env.WSG_CLUSTER_TRANSPORT = 'redis';
        expect(resolveTransport()).toBe('redis');
    });

    test('opts.transport="" (empty string, falsy) falls through to env — `||` contract', () => {
        // `||` coalescence: empty string is falsy, so it falls through.
        // A refactor to `!= null` would route '' as "explicit empty
        // transport" — not the current behavior.
        process.env.WSG_CLUSTER_TRANSPORT = 'redis';
        expect(resolveTransport({ transport: '' })).toBe('redis');
    });

    test('opts.transport=null falls through to env', () => {
        process.env.WSG_CLUSTER_TRANSPORT = 'redis';
        expect(resolveTransport({ transport: null })).toBe('redis');
    });

    test('opts.transport=undefined falls through to env', () => {
        process.env.WSG_CLUSTER_TRANSPORT = 'redis';
        expect(resolveTransport({ transport: undefined })).toBe('redis');
    });

    test('env="" (empty, falsy) falls through to "in-memory" default', () => {
        process.env.WSG_CLUSTER_TRANSPORT = '';
        expect(resolveTransport()).toBe('in-memory');
    });

    test('opts.transport=0 (falsy non-string) falls through to env — not a string mode', () => {
        // Edge case: opts.transport is typed as string but JS is JS.
        // Document that a numeric 0 is treated as "no opinion" and
        // routes to the env (or default), matching the `||` contract.
        process.env.WSG_CLUSTER_TRANSPORT = 'redis';
        expect(resolveTransport({ transport: 0 })).toBe('redis');
    });
});

// ─── TTL vs Teardown — > 0 vs >= 0 contract diff (pin the asymmetry) ────────

describe('TTL vs Teardown — validity-gate asymmetry is operator-facing', () => {
    test('TTL=0 → default (positive-only); Teardown=0 → 0 (non-negative)', () => {
        // Co-located test of the asymmetry: a refactor that "unifies" the
        // two gates breaks operator-supplied `WSG_TEARDOWN_DELAY_MS=0`
        // (which means "skip the delay") OR accidentally accepts
        // `WSG_TOMBSTONE_TTL_MS=0` (which is meaningless for a tombstone).
        expect(resolveTombstoneTtl({ tombstoneTTLMs: 0 })).toBe(ONE_WEEK_MS);
        expect(resolveTeardownDelay({ teardownDelayMs: 0 })).toBe(0);
    });
});
