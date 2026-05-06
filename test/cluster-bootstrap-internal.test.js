// test/cluster-bootstrap-internal.test.js
//
// Tests for cluster-bootstrap.js _internal helpers: isOwnershipRoutingEnabled,
// resolveIdentityFile, resolveTombstoneTtl, resolveTeardownDelay,
// resolveTransport, resolveSize, isTestEnv, and isFastTestModeEnabled.
// All helpers are pure (env-var aware) and exported via _internal.

const {
    _internal: {
        isOwnershipRoutingEnabled,
        resolveIdentityFile,
        resolveTombstoneTtl,
        resolveTeardownDelay,
        resolveTransport,
        resolveSize,
        isTestEnv,
        isFastTestModeEnabled,
        fastTimerNodeDefaults,
        fastFailureDetection,
    },
} = require('../src/cluster/cluster-bootstrap');

// Snapshot env vars before tests and restore after each.
const ORIG = {};
const KEYS = [
    'WSG_ENABLE_OWNERSHIP_ROUTING',
    'WSG_CLUSTER_IDENTITY_FILE',
    'NODE_ENV',
    'WSG_TOMBSTONE_TTL_MS',
    'WSG_TEARDOWN_DELAY_MS',
    'WSG_CLUSTER_TRANSPORT',
    'WSG_CLUSTER_SIZE',
    'WSG_TEST_FAST_MODE',
];

beforeAll(() => {
    for (const k of KEYS) ORIG[k] = process.env[k];
});

afterEach(() => {
    for (const k of KEYS) {
        if (ORIG[k] === undefined) delete process.env[k];
        else process.env[k] = ORIG[k];
    }
});

// ─── isOwnershipRoutingEnabled ────────────────────────────────────────────────

describe('isOwnershipRoutingEnabled', () => {
    test('returns false when env var is unset', () => {
        delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        expect(isOwnershipRoutingEnabled()).toBe(false);
    });

    test('returns true when env var is "true"', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        expect(isOwnershipRoutingEnabled()).toBe(true);
    });

    test('returns true for "TRUE" (case-insensitive)', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'TRUE';
        expect(isOwnershipRoutingEnabled()).toBe(true);
    });

    test('returns false for "1"', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = '1';
        expect(isOwnershipRoutingEnabled()).toBe(false);
    });

    test('returns false for "false"', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'false';
        expect(isOwnershipRoutingEnabled()).toBe(false);
    });

    test('opts.enableOwnershipRouting=true overrides env', () => {
        delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        expect(isOwnershipRoutingEnabled({ enableOwnershipRouting: true })).toBe(true);
    });

    test('opts.enableOwnershipRouting="true" (string) works', () => {
        expect(isOwnershipRoutingEnabled({ enableOwnershipRouting: 'true' })).toBe(true);
    });

    test('opts.enableOwnershipRouting=false disables even if env says true', () => {
        process.env.WSG_ENABLE_OWNERSHIP_ROUTING = 'true';
        expect(isOwnershipRoutingEnabled({ enableOwnershipRouting: false })).toBe(false);
    });
});

// ─── resolveIdentityFile ──────────────────────────────────────────────────────

describe('resolveIdentityFile', () => {
    test('explicit opts.identityFile overrides everything', () => {
        expect(resolveIdentityFile({ identityFile: '/my/path' })).toBe('/my/path');
    });

    test('opts.identityFile=null is a valid override (disables persistence)', () => {
        expect(resolveIdentityFile({ identityFile: null })).toBeNull();
    });

    test('uses WSG_CLUSTER_IDENTITY_FILE env var when opts not provided', () => {
        process.env.WSG_CLUSTER_IDENTITY_FILE = '/env/path';
        expect(resolveIdentityFile()).toBe('/env/path');
    });

    test('returns null in test env (JEST_WORKER_ID set) when no override', () => {
        delete process.env.WSG_CLUSTER_IDENTITY_FILE;
        // JEST_WORKER_ID is always set by jest — ephemeral identity
        expect(resolveIdentityFile()).toBeNull();
    });
});

// ─── resolveTombstoneTtl ──────────────────────────────────────────────────────

describe('resolveTombstoneTtl', () => {
    const ONE_WEEK_MS = 7 * 24 * 3600 * 1000;

    test('returns one week as default when env and opts are unset', () => {
        delete process.env.WSG_TOMBSTONE_TTL_MS;
        expect(resolveTombstoneTtl()).toBe(ONE_WEEK_MS);
    });

    test('returns opts value when provided', () => {
        expect(resolveTombstoneTtl({ tombstoneTTLMs: 5000 })).toBe(5000);
    });

    test('reads from WSG_TOMBSTONE_TTL_MS env var', () => {
        process.env.WSG_TOMBSTONE_TTL_MS = '10000';
        expect(resolveTombstoneTtl()).toBe(10000);
    });

    test('negative value falls back to default', () => {
        expect(resolveTombstoneTtl({ tombstoneTTLMs: -1 })).toBe(ONE_WEEK_MS);
    });

    test('zero value falls back to default (must be positive)', () => {
        expect(resolveTombstoneTtl({ tombstoneTTLMs: 0 })).toBe(ONE_WEEK_MS);
    });

    test('non-numeric string falls back to default', () => {
        process.env.WSG_TOMBSTONE_TTL_MS = 'not-a-number';
        expect(resolveTombstoneTtl()).toBe(ONE_WEEK_MS);
    });
});

// ─── resolveTeardownDelay ─────────────────────────────────────────────────────

describe('resolveTeardownDelay', () => {
    test('returns 50 as default', () => {
        delete process.env.WSG_TEARDOWN_DELAY_MS;
        expect(resolveTeardownDelay()).toBe(50);
    });

    test('returns opts value when provided', () => {
        expect(resolveTeardownDelay({ teardownDelayMs: 200 })).toBe(200);
    });

    test('accepts zero (valid: no delay)', () => {
        expect(resolveTeardownDelay({ teardownDelayMs: 0 })).toBe(0);
    });

    test('negative value falls back to default', () => {
        expect(resolveTeardownDelay({ teardownDelayMs: -1 })).toBe(50);
    });

    test('reads from WSG_TEARDOWN_DELAY_MS env var', () => {
        process.env.WSG_TEARDOWN_DELAY_MS = '100';
        expect(resolveTeardownDelay()).toBe(100);
    });
});

// ─── resolveTransport ────────────────────────────────────────────────────────

describe('resolveTransport', () => {
    test('defaults to "in-memory"', () => {
        delete process.env.WSG_CLUSTER_TRANSPORT;
        expect(resolveTransport()).toBe('in-memory');
    });

    test('uses opts.transport when provided', () => {
        expect(resolveTransport({ transport: 'tcp' })).toBe('tcp');
    });

    test('reads from WSG_CLUSTER_TRANSPORT env var', () => {
        process.env.WSG_CLUSTER_TRANSPORT = 'redis';
        expect(resolveTransport()).toBe('redis');
    });
});

// ─── resolveSize ─────────────────────────────────────────────────────────────

describe('resolveSize', () => {
    test('defaults to 1', () => {
        delete process.env.WSG_CLUSTER_SIZE;
        expect(resolveSize()).toBe(1);
    });

    test('uses opts.size when provided', () => {
        expect(resolveSize({ size: 3 })).toBe(3);
    });

    test('reads from WSG_CLUSTER_SIZE env var', () => {
        process.env.WSG_CLUSTER_SIZE = '2';
        expect(resolveSize()).toBe(2);
    });

    test('floors fractional values', () => {
        expect(resolveSize({ size: 2.9 })).toBe(2);
    });

    test('invalid value falls back to 1', () => {
        process.env.WSG_CLUSTER_SIZE = 'bad';
        expect(resolveSize()).toBe(1);
    });

    test('zero falls back to 1 (must be >= 1)', () => {
        expect(resolveSize({ size: 0 })).toBe(1);
    });
});

// ─── isTestEnv ────────────────────────────────────────────────────────────────

describe('isTestEnv', () => {
    test('returns true when running under jest (JEST_WORKER_ID is set)', () => {
        // Jest always sets JEST_WORKER_ID; this test simply verifies the detection works.
        expect(isTestEnv()).toBe(true);
    });
});

// ─── isFastTestModeEnabled ────────────────────────────────────────────────────

describe('isFastTestModeEnabled', () => {
    test('returns true when WSG_TEST_FAST_MODE is unset (default in jest)', () => {
        delete process.env.WSG_TEST_FAST_MODE;
        expect(isFastTestModeEnabled()).toBe(true);
    });

    test('returns false when WSG_TEST_FAST_MODE="false"', () => {
        process.env.WSG_TEST_FAST_MODE = 'false';
        expect(isFastTestModeEnabled()).toBe(false);
    });

    test('returns false for "FALSE" (case-insensitive)', () => {
        process.env.WSG_TEST_FAST_MODE = 'FALSE';
        expect(isFastTestModeEnabled()).toBe(false);
    });

    test('returns true when WSG_TEST_FAST_MODE="true"', () => {
        process.env.WSG_TEST_FAST_MODE = 'true';
        expect(isFastTestModeEnabled()).toBe(true);
    });
});

// ─── fastTimerNodeDefaults / fastFailureDetection ────────────────────────────

describe('fastTimerNodeDefaults', () => {
    test('returns an object with logging:false and sub-second timers', () => {
        const d = fastTimerNodeDefaults();
        expect(d.logging).toBe(false);
        expect(d.gossipInterval).toBeLessThan(1000);
        expect(d.joinTimeout).toBeLessThan(1000);
    });

    test('failureDetector timeouts are all sub-second', () => {
        const { failureDetector } = fastTimerNodeDefaults();
        expect(failureDetector.heartbeatInterval).toBeLessThan(1000);
        expect(failureDetector.failureTimeout).toBeLessThan(1000);
        expect(failureDetector.deadTimeout).toBeLessThan(1000);
    });
});

describe('fastFailureDetection', () => {
    test('returns heartbeatMs and deadTimeoutMs under 1 second', () => {
        const d = fastFailureDetection();
        expect(d.heartbeatMs).toBeLessThan(1000);
        expect(d.deadTimeoutMs).toBeLessThan(1000);
    });

    test('activeProbing is enabled', () => {
        expect(fastFailureDetection().activeProbing).toBe(true);
    });
});
