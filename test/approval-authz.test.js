// test/approval-authz.test.js
//
// Phase 52 — coverage for createDefaultApprovalAuthz.
// Verifies allowlist semantics + dev/prod default behavior + NODE_ENV
// gating.

'use strict';

const { createDefaultApprovalAuthz } = require('../src/services/approval-authz');

describe('createDefaultApprovalAuthz — allowlist', () => {
    test('allows members of the allowlist', async () => {
        const can = createDefaultApprovalAuthz({ approvers: 'alice,bob,carol' });
        await expect(can('alice', 'p1', 'r1', 's1')).resolves.toBe(true);
        await expect(can('bob', 'p1', 'r1', 's1')).resolves.toBe(true);
    });

    test('denies non-members when allowlist is non-empty', async () => {
        const can = createDefaultApprovalAuthz({ approvers: 'alice,bob' });
        await expect(can('eve', 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('accepts array form of approvers', async () => {
        const can = createDefaultApprovalAuthz({ approvers: ['alice', 'bob'] });
        await expect(can('alice', 'p1', 'r1', 's1')).resolves.toBe(true);
        await expect(can('eve', 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('trims whitespace + ignores empty entries in CSV', async () => {
        const can = createDefaultApprovalAuthz({ approvers: '  alice  , , bob ,' });
        await expect(can('alice', 'p1', 'r1', 's1')).resolves.toBe(true);
        await expect(can('bob', 'p1', 'r1', 's1')).resolves.toBe(true);
        await expect(can('', 'p1', 'r1', 's1')).resolves.toBe(false);
    });
});

describe('createDefaultApprovalAuthz — defaults when allowlist empty', () => {
    test('defaultAllow=true → allows any userId', async () => {
        const can = createDefaultApprovalAuthz({ approvers: '', defaultAllow: true });
        await expect(can('anyone', 'p1', 'r1', 's1')).resolves.toBe(true);
    });

    test('defaultAllow=false → denies any userId', async () => {
        const can = createDefaultApprovalAuthz({ approvers: '', defaultAllow: false });
        await expect(can('anyone', 'p1', 'r1', 's1')).resolves.toBe(false);
    });
});

describe('createDefaultApprovalAuthz — NODE_ENV gating', () => {
    const originalEnv = process.env.NODE_ENV;
    const originalApprovers = process.env.PIPELINE_APPROVERS;

    afterEach(() => {
        process.env.NODE_ENV = originalEnv;
        if (originalApprovers === undefined) {
            delete process.env.PIPELINE_APPROVERS;
        } else {
            process.env.PIPELINE_APPROVERS = originalApprovers;
        }
    });

    test('NODE_ENV=production + no allowlist → default-deny', async () => {
        process.env.NODE_ENV = 'production';
        delete process.env.PIPELINE_APPROVERS;
        const can = createDefaultApprovalAuthz();
        await expect(can('alice', 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('NODE_ENV=test + no allowlist → default-allow', async () => {
        process.env.NODE_ENV = 'test';
        delete process.env.PIPELINE_APPROVERS;
        const can = createDefaultApprovalAuthz();
        await expect(can('alice', 'p1', 'r1', 's1')).resolves.toBe(true);
    });

    test('NODE_ENV=development + no allowlist → default-allow', async () => {
        process.env.NODE_ENV = 'development';
        delete process.env.PIPELINE_APPROVERS;
        const can = createDefaultApprovalAuthz();
        await expect(can('alice', 'p1', 'r1', 's1')).resolves.toBe(true);
    });

    test('NODE_ENV=production WITH allowlist → allowlist governs', async () => {
        process.env.NODE_ENV = 'production';
        process.env.PIPELINE_APPROVERS = 'alice,bob';
        const can = createDefaultApprovalAuthz();
        await expect(can('alice', 'p1', 'r1', 's1')).resolves.toBe(true);
        await expect(can('eve', 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('logger.warn fires when prod + empty allowlist', () => {
        process.env.NODE_ENV = 'production';
        delete process.env.PIPELINE_APPROVERS;
        const warns = [];
        createDefaultApprovalAuthz({ logger: { warn: (...a) => warns.push(a) } });
        expect(warns.length).toBe(1);
        expect(warns[0][0]).toMatch(/PIPELINE_APPROVERS/);
    });

    test('logger.info fires when allowlist is configured', () => {
        const infos = [];
        createDefaultApprovalAuthz({
            approvers: 'alice,bob',
            logger: { info: (...a) => infos.push(a) },
        });
        expect(infos.length).toBe(1);
        expect(infos[0][0]).toMatch(/approval allowlist active/);
    });
});

describe('createDefaultApprovalAuthz — bad input', () => {
    test('null userId is denied', async () => {
        const can = createDefaultApprovalAuthz({ approvers: 'alice', defaultAllow: true });
        await expect(can(null, 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('undefined userId is denied', async () => {
        const can = createDefaultApprovalAuthz({ approvers: 'alice', defaultAllow: true });
        await expect(can(undefined, 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('non-string userId is denied', async () => {
        const can = createDefaultApprovalAuthz({ approvers: 'alice', defaultAllow: true });
        await expect(can(42, 'p1', 'r1', 's1')).resolves.toBe(false);
    });
});

// ─── Wave 8 Phase 4 — production deny path + allowlist parsing edge cases ─────

describe('createDefaultApprovalAuthz — production deny path (Wave 8 Phase 4)', () => {
    const originalEnv = process.env.NODE_ENV;
    const originalApprovers = process.env.PIPELINE_APPROVERS;

    afterEach(() => {
        if (originalEnv === undefined) {
            delete process.env.NODE_ENV;
        } else {
            process.env.NODE_ENV = originalEnv;
        }
        if (originalApprovers === undefined) {
            delete process.env.PIPELINE_APPROVERS;
        } else {
            process.env.PIPELINE_APPROVERS = originalApprovers;
        }
    });

    test('NODE_ENV=production + PIPELINE_APPROVERS unset → ALL resolutions denied + warn fires', async () => {
        process.env.NODE_ENV = 'production';
        delete process.env.PIPELINE_APPROVERS;
        const warns = [];
        const can = createDefaultApprovalAuthz({
            logger: { warn: (...a) => warns.push(a) },
        });

        // Every conceivable userId should be denied.
        await expect(can('alice', 'p1', 'r1', 's1')).resolves.toBe(false);
        await expect(can('bob', 'p1', 'r1', 's1')).resolves.toBe(false);
        await expect(can('admin', 'p1', 'r1', 's1')).resolves.toBe(false);
        await expect(can('root', 'p1', 'r1', 's1')).resolves.toBe(false);

        // Audit log: warn fires exactly once at construction time and
        // mentions the prod-missing-allowlist condition.
        expect(warns.length).toBe(1);
        expect(warns[0][0]).toMatch(/PIPELINE_APPROVERS/);
        expect(warns[0][0]).toMatch(/production/);
        expect(warns[0][0]).toMatch(/denied/);
    });

    test('NODE_ENV=prod (short form) is treated as production', async () => {
        process.env.NODE_ENV = 'prod';
        delete process.env.PIPELINE_APPROVERS;
        const can = createDefaultApprovalAuthz();
        await expect(can('alice', 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('NODE_ENV=PRODUCTION (uppercase) is treated as production', async () => {
        process.env.NODE_ENV = 'PRODUCTION';
        delete process.env.PIPELINE_APPROVERS;
        const can = createDefaultApprovalAuthz();
        await expect(can('alice', 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('allowlist parsing: "user1, , user2" — empty mid-string ignored', async () => {
        const can = createDefaultApprovalAuthz({ approvers: 'user1, , user2' });
        await expect(can('user1', 'p1', 'r1', 's1')).resolves.toBe(true);
        await expect(can('user2', 'p1', 'r1', 's1')).resolves.toBe(true);
        // Empty string never grants admission (and userId-validation guard
        // already rejects '' before allowlist check anyway).
        await expect(can('', 'p1', 'r1', 's1')).resolves.toBe(false);
        // A user not listed remains denied.
        await expect(can('user3', 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('allowlist parsing: "  user1  " — whitespace padding trimmed', async () => {
        const can = createDefaultApprovalAuthz({ approvers: '  user1  ' });
        await expect(can('user1', 'p1', 'r1', 's1')).resolves.toBe(true);
        // The leading/trailing whitespace form must NOT match — it was trimmed.
        await expect(can('  user1  ', 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('allowlist parsing: trailing comma + leading comma both produce empty entries which are dropped', async () => {
        const can = createDefaultApprovalAuthz({ approvers: ',user1,user2,' });
        await expect(can('user1', 'p1', 'r1', 's1')).resolves.toBe(true);
        await expect(can('user2', 'p1', 'r1', 's1')).resolves.toBe(true);
    });

    test('allowlist parsing: tab + newline whitespace also trimmed', async () => {
        const can = createDefaultApprovalAuthz({ approvers: '\tuser1\n, user2\t' });
        await expect(can('user1', 'p1', 'r1', 's1')).resolves.toBe(true);
        await expect(can('user2', 'p1', 'r1', 's1')).resolves.toBe(true);
    });

    test('case sensitivity: "User1" allowlist does NOT match "user1" caller (pinned: case-sensitive)', async () => {
        // PIN current behavior. Most identity systems are case-sensitive on
        // userId (UUIDs, lowercase Cognito sub claims, etc.); operators
        // depending on this should normalize at the boundary, not the
        // allowlist.
        const can = createDefaultApprovalAuthz({ approvers: 'User1' });
        await expect(can('User1', 'p1', 'r1', 's1')).resolves.toBe(true);
        await expect(can('user1', 'p1', 'r1', 's1')).resolves.toBe(false);
        await expect(can('USER1', 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('NODE_ENV=test + missing allowlist → default-allow (pinned: dev-ergonomic)', async () => {
        // PIN current behavior: NODE_ENV=test is permissive so unit tests
        // that exercise approval-resolution code paths don't need an explicit
        // allowlist boilerplate. Flip to fail-closed only with deliberate
        // signoff — this is load-bearing for downstream test ergonomics.
        process.env.NODE_ENV = 'test';
        delete process.env.PIPELINE_APPROVERS;
        const can = createDefaultApprovalAuthz();
        await expect(can('any-user', 'p1', 'r1', 's1')).resolves.toBe(true);
        await expect(can('another-user', 'p1', 'r1', 's1')).resolves.toBe(true);
        // Null/undefined/non-string userId still denied — guard runs first.
        await expect(can(null, 'p1', 'r1', 's1')).resolves.toBe(false);
        await expect(can(undefined, 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('explicit defaultAllow=false overrides NODE_ENV-driven default-allow', async () => {
        process.env.NODE_ENV = 'test';
        delete process.env.PIPELINE_APPROVERS;
        const can = createDefaultApprovalAuthz({ defaultAllow: false });
        await expect(can('alice', 'p1', 'r1', 's1')).resolves.toBe(false);
    });

    test('explicit defaultAllow=true overrides NODE_ENV-driven default-deny in production', async () => {
        process.env.NODE_ENV = 'production';
        delete process.env.PIPELINE_APPROVERS;
        const can = createDefaultApprovalAuthz({ defaultAllow: true });
        await expect(can('alice', 'p1', 'r1', 's1')).resolves.toBe(true);
    });
});

describe('createDefaultApprovalAuthz — one-flag convention', () => {
    const saved = { n: process.env.NODE_ENV, f: process.env.INSECURE_DEV_MODE, a: process.env.PIPELINE_APPROVERS };
    afterEach(() => {
        for (const [k, v] of [['NODE_ENV', saved.n], ['INSECURE_DEV_MODE', saved.f], ['PIPELINE_APPROVERS', saved.a]]) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    });
    test('no allowlist + no INSECURE_DEV_MODE → deny (unset NODE_ENV counts as production)', async () => {
        delete process.env.NODE_ENV; delete process.env.INSECURE_DEV_MODE; delete process.env.PIPELINE_APPROVERS;
        await expect(createDefaultApprovalAuthz()('alice', 'p', 'r', 's')).resolves.toBe(false);
    });
    test('no allowlist + INSECURE_DEV_MODE → allow', async () => {
        process.env.NODE_ENV = 'development'; process.env.INSECURE_DEV_MODE = 'true'; delete process.env.PIPELINE_APPROVERS;
        await expect(createDefaultApprovalAuthz()('alice', 'p', 'r', 's')).resolves.toBe(true);
    });
});
