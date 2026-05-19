// test/audit-log.test.js
//
// Phase 52 — coverage for the AuditLog service (append + list + filter).
// Exercises both the in-memory fallback (no DDB client) and the DDB-backed
// path with a stubbed client that records the commands it received.

'use strict';

const { AuditLog } = require('../src/services/audit-log');

class NoopLogger {
    warn() {}
    error() {}
}

describe('AuditLog — in-memory fallback', () => {
    test('append + list round-trips entries scoped by resourceId', async () => {
        const log = new AuditLog(null, 'pipeline-audit', { logger: new NoopLogger() });

        await log.append({
            actorUserId: 'alice',
            action: 'pipeline.trigger',
            resourceId: 'pipe-1',
            timestamp: 1000,
        });
        await log.append({
            actorUserId: 'bob',
            action: 'pipeline.trigger',
            resourceId: 'pipe-1',
            timestamp: 2000,
        });
        await log.append({
            actorUserId: 'alice',
            action: 'pipeline.cancel',
            resourceId: 'pipe-2',
            timestamp: 3000,
        });

        const pipe1 = await log.list({ resourceId: 'pipe-1' });
        expect(pipe1).toHaveLength(2);
        // newest first
        expect(pipe1[0].timestamp).toBe(2000);
        expect(pipe1[1].timestamp).toBe(1000);
    });

    test('list filters by actorUserId across resources', async () => {
        const log = new AuditLog(null, 'pipeline-audit');
        await log.append({ actorUserId: 'alice', action: 'pipeline.trigger', resourceId: 'p1', timestamp: 10 });
        await log.append({ actorUserId: 'bob', action: 'pipeline.trigger', resourceId: 'p1', timestamp: 20 });
        await log.append({ actorUserId: 'alice', action: 'pipeline.cancel', resourceId: 'p2', timestamp: 30 });

        const aliceAll = await log.list({ actorUserId: 'alice' });
        expect(aliceAll).toHaveLength(2);
        expect(aliceAll.every((e) => e.actorUserId === 'alice')).toBe(true);
    });

    test('list filters by from/to timestamp window', async () => {
        const log = new AuditLog(null, 'pipeline-audit');
        await log.append({ actorUserId: 'a', action: 'pipeline.trigger', resourceId: 'p1', timestamp: 100 });
        await log.append({ actorUserId: 'a', action: 'pipeline.trigger', resourceId: 'p1', timestamp: 200 });
        await log.append({ actorUserId: 'a', action: 'pipeline.trigger', resourceId: 'p1', timestamp: 300 });

        const mid = await log.list({ resourceId: 'p1', from: 150, to: 250 });
        expect(mid).toHaveLength(1);
        expect(mid[0].timestamp).toBe(200);
    });

    test('list respects limit', async () => {
        const log = new AuditLog(null, 'pipeline-audit');
        for (let i = 0; i < 10; i++) {
            await log.append({
                actorUserId: 'a',
                action: 'pipeline.trigger',
                resourceId: 'p1',
                timestamp: i,
            });
        }
        const five = await log.list({ resourceId: 'p1', limit: 5 });
        expect(five).toHaveLength(5);
    });

    test('list with no filters across multiple resources returns all', async () => {
        const log = new AuditLog(null, 'pipeline-audit');
        await log.append({ actorUserId: 'a', action: 'pipeline.trigger', resourceId: 'p1', timestamp: 1 });
        await log.append({ actorUserId: 'b', action: 'pipeline.cancel', resourceId: 'p2', timestamp: 2 });
        const all = await log.list({});
        expect(all).toHaveLength(2);
        expect(all[0].timestamp).toBe(2);
    });

    test('append generates a monotonic ULID-like auditId', async () => {
        const log = new AuditLog(null, 'pipeline-audit');
        const t0 = 1_700_000_000_000;
        await log.append({ actorUserId: 'a', action: 'pipeline.trigger', resourceId: 'p1', timestamp: t0 });
        await log.append({ actorUserId: 'a', action: 'pipeline.trigger', resourceId: 'p1', timestamp: t0 + 5_000 });
        const rows = await log.list({ resourceId: 'p1' });
        expect(rows[0].auditId).toBeDefined();
        expect(rows[1].auditId).toBeDefined();
        // newer row's auditId timestamp prefix should sort >= older one's
        expect(rows[0].auditId >= rows[1].auditId).toBe(true);
    });

    test('append stores optional fields (runId, decision, reason, metadata)', async () => {
        const log = new AuditLog(null, 'pipeline-audit');
        await log.append({
            actorUserId: 'alice',
            action: 'pipeline.approval.resolve',
            resourceId: 'run-42',
            runId: 'run-42',
            decision: 'approve',
            reason: 'lgtm',
            timestamp: 999,
            metadata: { stepId: 's1' },
        });
        const rows = await log.list({ resourceId: 'run-42' });
        expect(rows).toHaveLength(1);
        expect(rows[0].decision).toBe('approve');
        expect(rows[0].reason).toBe('lgtm');
        expect(rows[0].runId).toBe('run-42');
        expect(rows[0].metadata.stepId).toBe('s1');
    });
});

describe('AuditLog — DDB-backed', () => {
    function makeStubDdb({ queryItems = [], scanItems = [], failOn = null } = {}) {
        const sent = [];
        return {
            sent,
            async send(cmd) {
                sent.push(cmd);
                const name = cmd && cmd.constructor && cmd.constructor.name;
                if (failOn && failOn === name) throw new Error('ddb boom');
                if (name === 'PutItemCommand') return {};
                if (name === 'QueryCommand') return { Items: queryItems };
                if (name === 'ScanCommand') return { Items: scanItems };
                return {};
            },
        };
    }

    test('append marshalls + sends PutItemCommand with auditId + GSI keys', async () => {
        const ddb = makeStubDdb();
        const log = new AuditLog(ddb, 'pipeline-audit');
        await log.append({
            actorUserId: 'alice',
            action: 'pipeline.trigger',
            resourceId: 'pipe-1',
            timestamp: 1234,
            metadata: { source: 'ws' },
        });
        expect(ddb.sent).toHaveLength(1);
        const cmd = ddb.sent[0];
        expect(cmd.constructor.name).toBe('PutItemCommand');
        const item = cmd.input.Item;
        expect(item.auditId.S).toBeDefined();
        expect(item.actorUserId.S).toBe('alice');
        expect(item.action.S).toBe('pipeline.trigger');
        expect(item.resourceId.S).toBe('pipe-1');
        // mirrored to pipelineId for the pipeline-time-index GSI
        expect(item.pipelineId.S).toBe('pipe-1');
        expect(item.timestamp.S).toBe(new Date(1234).toISOString());
        // metadata serialized as Map
        expect(item.metadata.M.source.S).toBe('ws');
        // TTL set
        expect(item.ttlEpoch).toBeDefined();
    });

    test('append swallows DDB errors and logs (does not throw)', async () => {
        const errors = [];
        const ddb = makeStubDdb({ failOn: 'PutItemCommand' });
        const log = new AuditLog(ddb, 'pipeline-audit', {
            logger: { error: (...args) => errors.push(args) },
        });
        await expect(log.append({
            actorUserId: 'a',
            action: 'pipeline.cancel',
            resourceId: 'r1',
            timestamp: 1,
        })).resolves.toBeUndefined();
        expect(errors.length).toBeGreaterThan(0);
    });

    test('list with resourceId queries both runId + pipeline GSIs and dedupes', async () => {
        const ddb = makeStubDdb({
            queryItems: [
                {
                    auditId: { S: '01J0AA' },
                    actorUserId: { S: 'alice' },
                    action: { S: 'pipeline.approval.resolve' },
                    resourceId: { S: 'pipe-1' },
                    pipelineId: { S: 'pipe-1' },
                    timestamp: { S: '2026-01-01T00:00:00Z' },
                    timestampMs: { N: '100' },
                },
            ],
        });
        const log = new AuditLog(ddb, 'pipeline-audit');
        const rows = await log.list({ resourceId: 'pipe-1' });
        // dedupe to a single row even though both GSIs returned it
        expect(rows).toHaveLength(1);
        expect(rows[0].actorUserId).toBe('alice');
        // exactly two QueryCommand calls (runId GSI + pipeline GSI)
        const queries = ddb.sent.filter((c) => c.constructor.name === 'QueryCommand');
        expect(queries.length).toBe(2);
    });

    test('list with only actorUserId uses actor GSI', async () => {
        const ddb = makeStubDdb({
            queryItems: [
                {
                    auditId: { S: '01J0BB' },
                    actorUserId: { S: 'bob' },
                    action: { S: 'pipeline.trigger' },
                    resourceId: { S: 'pipe-2' },
                    pipelineId: { S: 'pipe-2' },
                    timestamp: { S: '2026-01-01T00:00:00Z' },
                    timestampMs: { N: '500' },
                },
            ],
        });
        const log = new AuditLog(ddb, 'pipeline-audit');
        const rows = await log.list({ actorUserId: 'bob' });
        expect(rows).toHaveLength(1);
        expect(rows[0].actorUserId).toBe('bob');
        const queries = ddb.sent.filter((c) => c.constructor.name === 'QueryCommand');
        expect(queries.length).toBe(1);
        expect(queries[0].input.IndexName).toBe('actor-time-index');
    });

    test('list with no filters falls back to Scan', async () => {
        const ddb = makeStubDdb({
            scanItems: [
                {
                    auditId: { S: '01J0CC' },
                    actorUserId: { S: 'carol' },
                    action: { S: 'pipeline.cancel' },
                    resourceId: { S: 'r1' },
                    timestamp: { S: '2026-01-01T00:00:00Z' },
                    timestampMs: { N: '700' },
                },
            ],
        });
        const log = new AuditLog(ddb, 'pipeline-audit');
        const rows = await log.list({});
        expect(rows).toHaveLength(1);
        expect(rows[0].actorUserId).toBe('carol');
        expect(ddb.sent.some((c) => c.constructor.name === 'ScanCommand')).toBe(true);
    });
});
