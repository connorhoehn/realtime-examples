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
