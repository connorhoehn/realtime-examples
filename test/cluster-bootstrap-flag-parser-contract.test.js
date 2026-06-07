// test/cluster-bootstrap-flag-parser-contract.test.js
//
// Contract coverage for the two operator-facing env-var parsers in
// `src/cluster/cluster-bootstrap.ts` that PR-W1.2 (2026-05-25) made
// load-bearing for the multi-node substrate:
//
//   - `isOwnershipRoutingEnabled(opts)` — opt-out toggle for the
//     WSG_ENABLE_OWNERSHIP_ROUTING env var; default ON. When false,
//     `bootstrapGatewayCluster` returns null and the entire
//     RoomOwnershipService surface is disabled.
//   - `resolveSize(opts)` — WSG_CLUSTER_SIZE parser; default 1.
//     Decides whether boot dispatches to `bootstrapViaFacade` (N=1)
//     or `bootstrapViaCreateCluster` (N>1).
//
// Existing coverage of the same parsers locks in the DEFAULTS only:
//   - `test/cluster-bootstrap-default-on.test.js` — env unset →
//     enabled, size=1.
//   - `test/cluster-bootstrap-facade.test.js` — end-to-end gate:
//     opts.enableOwnershipRouting=false / env='false' → null.
//
// What neither covers is the operator-facing parser CONTRACT:
//
//   - case-insensitive opt-out ('False' / 'FALSE' / mixed)
//   - whitespace tolerance (`.trim()` on the env value)
//   - opts vs env precedence (opts wins when both set)
//   - boolean vs string opts (`false` and `'false'` both disable)
//   - `resolveSize` corner cases — '0'/'-1' clamp to 1, '2.7' →
//     Math.floor, NaN → 1, opts.size precedence
//
// A "cleanup" refactor that swaps `!== 'false'` for `=== 'true'`,
// drops `.toLowerCase()`, removes the `String()` cast, or inverts
// the opts/env precedence would break here even though the existing
// default-path tests would still pass — which is the whole point of
// a contract test.
//
// If you change the parser shape intentionally (e.g. add opt-in for
// strict-true), update these assertions and the constitution's
// "Env vars now load-bearing" section together.

'use strict';

const {
    _internal: { isOwnershipRoutingEnabled, resolveSize },
} = require('../src/cluster/cluster-bootstrap');

const PRIOR_FLAG = process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
const PRIOR_SIZE = process.env.WSG_CLUSTER_SIZE;

afterEach(() => {
    if (PRIOR_FLAG === undefined) delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
    else process.env.WSG_ENABLE_OWNERSHIP_ROUTING = PRIOR_FLAG;
    if (PRIOR_SIZE === undefined) delete process.env.WSG_CLUSTER_SIZE;
    else process.env.WSG_CLUSTER_SIZE = PRIOR_SIZE;
});

// ─── isOwnershipRoutingEnabled — opt-out shape ───────────────────────────────

describe('isOwnershipRoutingEnabled — env opt-out is case-insensitive + trims whitespace', () => {
    test('env "false" (lowercase) disables', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'false';
        expect(isOwnershipRoutingEnabled()).toBe(false);
    });

    test('env "False" disables (case-insensitive)', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'False';
        expect(isOwnershipRoutingEnabled()).toBe(false);
    });

    test('env "FALSE" disables (case-insensitive)', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'FALSE';
        expect(isOwnershipRoutingEnabled()).toBe(false);
    });

    test('env "  false  " (whitespace padding) disables — .trim() contract', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = '  false  ';
        expect(isOwnershipRoutingEnabled()).toBe(false);
    });

    test('env "true" enables', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        expect(isOwnershipRoutingEnabled()).toBe(true);
    });

    test('env "1" enables (opt-out semantics: anything not "false" enables)', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = '1';
        expect(isOwnershipRoutingEnabled()).toBe(true);
    });

    test('env empty string enables (not-null + not-"false")', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = '';
        expect(isOwnershipRoutingEnabled()).toBe(true);
    });
});

describe('isOwnershipRoutingEnabled — opts.enableOwnershipRouting precedence + boolean/string coercion', () => {
    test('opts=false (boolean) disables even when env unset', () => {
        delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        expect(isOwnershipRoutingEnabled({ enableOwnershipRouting: false })).toBe(false);
    });

    test('opts=false (boolean) overrides env="true"', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        expect(isOwnershipRoutingEnabled({ enableOwnershipRouting: false })).toBe(false);
    });

    test('opts="false" (string) overrides env="true" — String() cast contract', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        expect(isOwnershipRoutingEnabled({ enableOwnershipRouting: 'false' })).toBe(false);
    });

    test('opts=true (boolean) overrides env="false"', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'false';
        expect(isOwnershipRoutingEnabled({ enableOwnershipRouting: true })).toBe(true);
    });

    test('opts=null falls through to env="false"', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'false';
        expect(isOwnershipRoutingEnabled({ enableOwnershipRouting: null })).toBe(false);
    });

    test('opts={} (no enableOwnershipRouting key) falls through to env="false"', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'false';
        expect(isOwnershipRoutingEnabled({})).toBe(false);
    });
});

// ─── resolveSize — env parsing + clamp + floor contract ──────────────────────

describe('resolveSize — env parsing yields integer >= 1, clamps + floors', () => {
    test('env "2" → 2', () => {
        process.env.WSG_CLUSTER_SIZE = '2';
        expect(resolveSize()).toBe(2);
    });

    test('env "5" → 5', () => {
        process.env.WSG_CLUSTER_SIZE = '5';
        expect(resolveSize()).toBe(5);
    });

    test('env "0" clamps to 1 (size >= 1 contract)', () => {
        process.env.WSG_CLUSTER_SIZE = '0';
        expect(resolveSize()).toBe(1);
    });

    test('env "-1" clamps to 1', () => {
        process.env.WSG_CLUSTER_SIZE = '-1';
        expect(resolveSize()).toBe(1);
    });

    test('env "2.7" → 2 (Math.floor)', () => {
        process.env.WSG_CLUSTER_SIZE = '2.7';
        expect(resolveSize()).toBe(2);
    });

    test('env "abc" (NaN) → 1 default', () => {
        process.env.WSG_CLUSTER_SIZE = 'abc';
        expect(resolveSize()).toBe(1);
    });

    test('env empty string → 1 default (Number("") === 0 → clamp)', () => {
        process.env.WSG_CLUSTER_SIZE = '';
        expect(resolveSize()).toBe(1);
    });
});

describe('resolveSize — opts.size precedence over env', () => {
    test('opts.size=3 overrides env="1"', () => {
        process.env.WSG_CLUSTER_SIZE = '1';
        expect(resolveSize({ size: 3 })).toBe(3);
    });

    test('opts.size=2 used when env unset', () => {
        delete process.env.WSG_CLUSTER_SIZE;
        expect(resolveSize({ size: 2 })).toBe(2);
    });

    test('opts.size=null falls through to env="4"', () => {
        process.env.WSG_CLUSTER_SIZE = '4';
        expect(resolveSize({ size: null })).toBe(4);
    });

    test('opts.size=0 clamps to 1', () => {
        delete process.env.WSG_CLUSTER_SIZE;
        expect(resolveSize({ size: 0 })).toBe(1);
    });

    test('opts.size="3" (string) → 3 (Number() coercion)', () => {
        delete process.env.WSG_CLUSTER_SIZE;
        expect(resolveSize({ size: '3' })).toBe(3);
    });
});
