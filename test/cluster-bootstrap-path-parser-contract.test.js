// test/cluster-bootstrap-path-parser-contract.test.js
//
// Contract coverage for the two remaining operator-facing parsers in
// `src/cluster/cluster-bootstrap.ts` — third file in the contract-test
// trio that follows hub#1473 (4e2b207 flag-parser-contract) and hub#1476
// (ceee0b5 numeric-parser-contract).
//
//   - `resolveIdentityFile(opts)` — WSG_CLUSTER_IDENTITY_FILE parser;
//     decides the on-disk node-identity file location. Three-tier
//     fallback: opts.identityFile (`!== undefined` precedence) → env var
//     → NODE_ENV gates (test/JEST_WORKER_ID → null; production →
//     /var/lib/wsg-gateway/node-identity; otherwise →
//     /tmp/wsg-gateway-node-identity).
//   - `isFastTestModeEnabled()` — WSG_TEST_FAST_MODE parser; gates fast
//     timer defaults across the cluster-bootstrap path. Short-circuits
//     to false when not under test; otherwise
//     `String(raw).trim().toLowerCase() !== 'false'` is the opt-out
//     contract.
//
// What `test/cluster-bootstrap-internal.test.js` already covers: the
// happy path for each helper — opts wins, env read, default branches.
// What it does NOT lock down is the operator-facing CONTRACT diffs:
//
//   - `!== undefined` precedence on resolveIdentityFile (opts=null is an
//     explicit "no persistence" override; opts='' is a literal path
//     string — both differ from "opts not supplied")
//   - JEST_WORKER_ID gate takes precedence over NODE_ENV=production
//     (so a test accidentally setting NODE_ENV=production doesn't
//     pollute the real /var/lib path)
//   - The dev fallback `/tmp/wsg-gateway-node-identity` is the literal
//     string operators rely on for local checkout cleanup
//   - `String().trim()` whitespace tolerance on WSG_TEST_FAST_MODE
//   - opt-out is ONLY the literal "false" — `'0'`, `'no'`, `'off'`
//     all leave fast mode ON
//   - The `!isTestEnv()` short-circuit returns false REGARDLESS of the
//     env value (matters if jest leaks the env into a non-jest fork)
//
// A "cleanup" refactor that swaps `!== undefined` for `!= null` (or
// `||`), drops `.trim()`, removes `.toLowerCase()`, or inverts the
// JEST gate would NOT break the existing happy-path tests but WOULD
// change operator-facing behavior. This file fills that contract gap.
//
// If you change the parser shape intentionally (e.g. add 'no'/'off'
// opt-out tokens for WSG_TEST_FAST_MODE), update these assertions and
// the constitution's "Env vars now load-bearing" section together.

'use strict';

const {
    _internal: {
        resolveIdentityFile,
        isFastTestModeEnabled,
    },
} = require('../src/cluster/cluster-bootstrap');

const PRIOR_IDENTITY = process.env.WSG_CLUSTER_IDENTITY_FILE;
const PRIOR_NODE_ENV = process.env.NODE_ENV;
const PRIOR_JEST_WORKER = process.env.JEST_WORKER_ID;
const PRIOR_FAST_MODE = process.env.WSG_TEST_FAST_MODE;

afterEach(() => {
    if (PRIOR_IDENTITY === undefined) delete process.env.WSG_CLUSTER_IDENTITY_FILE;
    else process.env.WSG_CLUSTER_IDENTITY_FILE = PRIOR_IDENTITY;
    if (PRIOR_NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = PRIOR_NODE_ENV;
    if (PRIOR_JEST_WORKER === undefined) delete process.env.JEST_WORKER_ID;
    else process.env.JEST_WORKER_ID = PRIOR_JEST_WORKER;
    if (PRIOR_FAST_MODE === undefined) delete process.env.WSG_TEST_FAST_MODE;
    else process.env.WSG_TEST_FAST_MODE = PRIOR_FAST_MODE;
});

// ─── resolveIdentityFile — `!== undefined` precedence + JEST gate ───────────

describe('resolveIdentityFile — opts.identityFile uses !== undefined precedence', () => {
    test('opts.identityFile="/my/path" overrides env="/env/path"', () => {
        process.env.WSG_CLUSTER_IDENTITY_FILE = '/env/path';
        expect(resolveIdentityFile({ identityFile: '/my/path' })).toBe('/my/path');
    });

    test('opts.identityFile=null is an explicit "no persistence" override (NOT a fallthrough)', () => {
        // `!== undefined` contract: null is a value, undefined is not.
        // A refactor to `!= null` or `||` would treat null as "no
        // opinion" and route to the env / NODE_ENV branches.
        process.env.WSG_CLUSTER_IDENTITY_FILE = '/env/path';
        expect(resolveIdentityFile({ identityFile: null })).toBeNull();
    });

    test('opts.identityFile="" (empty string) returns literal ""', () => {
        // `!== undefined` accepts empty string as the operator's chosen
        // value. A refactor to `||` would coerce '' as falsy and fall
        // through to the env var instead.
        process.env.WSG_CLUSTER_IDENTITY_FILE = '/env/path';
        expect(resolveIdentityFile({ identityFile: '' })).toBe('');
    });

    test('opts.identityFile=undefined falls through to env="/env/path"', () => {
        process.env.WSG_CLUSTER_IDENTITY_FILE = '/env/path';
        expect(resolveIdentityFile({ identityFile: undefined })).toBe('/env/path');
    });

    test('opts={} (no identityFile key) falls through to env="/env/path"', () => {
        process.env.WSG_CLUSTER_IDENTITY_FILE = '/env/path';
        expect(resolveIdentityFile({})).toBe('/env/path');
    });
});

describe('resolveIdentityFile — NODE_ENV gates the production vs dev fallback', () => {
    test('JEST_WORKER_ID set → null (no on-disk identity in jest)', () => {
        // JEST_WORKER_ID is what jest sets natively. The test gate
        // returns null so concurrent jest workers don't fight over the
        // same /tmp file.
        delete process.env.WSG_CLUSTER_IDENTITY_FILE;
        // JEST_WORKER_ID is already set by the runner; assert directly.
        expect(resolveIdentityFile()).toBeNull();
    });

    test('NODE_ENV=test → null even without JEST_WORKER_ID', () => {
        // Belt-and-suspenders gate: NODE_ENV=test is the older sibling
        // signal. Both gates must short-circuit to null.
        delete process.env.WSG_CLUSTER_IDENTITY_FILE;
        delete process.env.JEST_WORKER_ID;
        process.env.NODE_ENV = 'test';
        expect(resolveIdentityFile()).toBeNull();
    });

    test('NODE_ENV=production (no jest, no env override) → /var/lib/wsg-gateway/node-identity', () => {
        delete process.env.WSG_CLUSTER_IDENTITY_FILE;
        delete process.env.JEST_WORKER_ID;
        process.env.NODE_ENV = 'production';
        expect(resolveIdentityFile()).toBe('/var/lib/wsg-gateway/node-identity');
    });

    test('NODE_ENV=development (no jest, no env override) → /tmp/wsg-gateway-node-identity', () => {
        delete process.env.WSG_CLUSTER_IDENTITY_FILE;
        delete process.env.JEST_WORKER_ID;
        process.env.NODE_ENV = 'development';
        expect(resolveIdentityFile()).toBe('/tmp/wsg-gateway-node-identity');
    });

    test('NODE_ENV unset (no jest, no env override) → /tmp dev fallback', () => {
        // Final fallback branch — neither test, nor production, nor
        // jest. Operators running ad-hoc `node src/server.js` without
        // NODE_ENV get the /tmp path.
        delete process.env.WSG_CLUSTER_IDENTITY_FILE;
        delete process.env.JEST_WORKER_ID;
        delete process.env.NODE_ENV;
        expect(resolveIdentityFile()).toBe('/tmp/wsg-gateway-node-identity');
    });

    test('WSG_CLUSTER_IDENTITY_FILE wins over NODE_ENV=production gate', () => {
        // Operator override beats the production default path.
        delete process.env.JEST_WORKER_ID;
        process.env.NODE_ENV = 'production';
        process.env.WSG_CLUSTER_IDENTITY_FILE = '/opt/custom/identity';
        expect(resolveIdentityFile()).toBe('/opt/custom/identity');
    });

    test('JEST_WORKER_ID gate beats NODE_ENV=production (test pollution guard)', () => {
        // A test that accidentally sets NODE_ENV=production must NOT
        // start writing to /var/lib. The JEST gate fires first.
        delete process.env.WSG_CLUSTER_IDENTITY_FILE;
        process.env.JEST_WORKER_ID = '1';
        process.env.NODE_ENV = 'production';
        expect(resolveIdentityFile()).toBeNull();
    });
});

// ─── isFastTestModeEnabled — trim + lowercase + literal-"false" opt-out ─────

describe('isFastTestModeEnabled — env opt-out is case-insensitive + trims whitespace', () => {
    test('env unset (under jest) → true (default ON)', () => {
        delete process.env.WSG_TEST_FAST_MODE;
        expect(isFastTestModeEnabled()).toBe(true);
    });

    test('env "false" disables', () => {
        process.env.WSG_TEST_FAST_MODE = 'false';
        expect(isFastTestModeEnabled()).toBe(false);
    });

    test('env "False" disables (case-insensitive — .toLowerCase contract)', () => {
        process.env.WSG_TEST_FAST_MODE = 'False';
        expect(isFastTestModeEnabled()).toBe(false);
    });

    test('env "FALSE" disables', () => {
        process.env.WSG_TEST_FAST_MODE = 'FALSE';
        expect(isFastTestModeEnabled()).toBe(false);
    });

    test('env "  false  " disables (whitespace tolerated — .trim contract)', () => {
        process.env.WSG_TEST_FAST_MODE = '  false  ';
        expect(isFastTestModeEnabled()).toBe(false);
    });

    test('env "false\\t\\n" disables (trim covers tabs + newlines too)', () => {
        process.env.WSG_TEST_FAST_MODE = 'false\t\n';
        expect(isFastTestModeEnabled()).toBe(false);
    });
});

describe('isFastTestModeEnabled — opt-out is ONLY the literal "false"', () => {
    test('env "true" → true (fast mode on)', () => {
        process.env.WSG_TEST_FAST_MODE = 'true';
        expect(isFastTestModeEnabled()).toBe(true);
    });

    test('env "0" → true (numeric zero is NOT a disable token)', () => {
        // The opt-out predicate is `!== 'false'` (the literal string).
        // A refactor to truthy-coalescence would route '0' as disable,
        // which would surprise operators used to truthy env semantics.
        process.env.WSG_TEST_FAST_MODE = '0';
        expect(isFastTestModeEnabled()).toBe(true);
    });

    test('env "no" → true (only "false" disables)', () => {
        process.env.WSG_TEST_FAST_MODE = 'no';
        expect(isFastTestModeEnabled()).toBe(true);
    });

    test('env "off" → true (only "false" disables)', () => {
        process.env.WSG_TEST_FAST_MODE = 'off';
        expect(isFastTestModeEnabled()).toBe(true);
    });

    test('env "" (empty string) → true (not-null + not-"false")', () => {
        process.env.WSG_TEST_FAST_MODE = '';
        expect(isFastTestModeEnabled()).toBe(true);
    });

    test('env "false-ish" → true (substring match is NOT enough)', () => {
        process.env.WSG_TEST_FAST_MODE = 'false-ish';
        expect(isFastTestModeEnabled()).toBe(true);
    });
});
