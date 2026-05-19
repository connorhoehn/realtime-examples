// test/integration/ddb-snapshot-store-x-snapshot-manager.test.js
//
// Integration test for the gateway's DdbSnapshotStore adapter wired against
// the lifted @connorhoehn/realtime-modules/server SnapshotManager.
//
// Why this seam: the CRDT extraction (Cut 2) moved SnapshotManager into the
// realtime-modules library, leaving DdbSnapshotStore as the adapter the
// gateway owns. The library's own tests use MemoryStore; the gateway's
// DDB-backed adapter had zero in-tree coverage. This test closes that gap
// by driving the lifted SnapshotManager with the real DdbSnapshotStore and
// asserting both the DDB wire schema and the library × adapter roundtrip.
//
// Test scope (per CRDT operator-protection constraint): we only assert
// adapter behaviour and seam roundtrip — library internals (gzip,
// Y.encodeStateAsUpdate, debounce timers) are exercised but not asserted
// directly. Tests fail if the adapter changes the wire shape downstream
// readers (lambdas / outbox-relay / dashboards) depend on.

'use strict';

const Y = require('yjs');
const zlib = require('zlib');
const { promisify } = require('util');
const gzip = promisify(zlib.gzip);

const { DdbSnapshotStore } = require('../../src/realtime-fanout/crdt/adapters/DdbSnapshotStore');
const { SnapshotManager } = require('@connorhoehn/realtime-modules/server');

// --------------------------------------------------------------------------
// Stub DocumentClient — branches on command.constructor.name, maintains an
// in-memory map of (docId → snapshot rows[]), and returns the AWS-shaped
// envelopes (Items[] for Query, no body for Put). Pattern lifted from
// test/audit-log.test.js / test/activity-ec-bridge.test.js.
// --------------------------------------------------------------------------

function makeStubDdb({ seed = {}, failOn = null } = {}) {
    // rows: docId -> Array<Item>  (each Item is the DDB attribute-typed map)
    const rows = new Map();
    for (const [docId, items] of Object.entries(seed)) {
        rows.set(docId, items.slice());
    }
    const sent = [];

    return {
        rows,
        sent,
        async send(cmd) {
            sent.push(cmd);
            const name = cmd && cmd.constructor && cmd.constructor.name;
            if (failOn && failOn === name) throw new Error('ddb boom');

            if (name === 'PutItemCommand') {
                const item = cmd.input.Item;
                const docId = item.documentId.S;
                if (!rows.has(docId)) rows.set(docId, []);
                rows.get(docId).push(item);
                return {};
            }

            if (name === 'QueryCommand') {
                const docId = cmd.input.ExpressionAttributeValues[':docId'].S;
                const tsExpr = cmd.input.ExpressionAttributeValues[':ts'];
                let items = rows.get(docId) || [];
                if (tsExpr) {
                    items = items.filter((it) => it.timestamp.N === tsExpr.N);
                }
                // ScanIndexForward=false → newest first by timestamp
                if (cmd.input.ScanIndexForward === false) {
                    items = items.slice().sort(
                        (a, b) => parseInt(b.timestamp.N, 10) - parseInt(a.timestamp.N, 10),
                    );
                }
                if (cmd.input.Limit) items = items.slice(0, cmd.input.Limit);
                return { Items: items };
            }

            return {};
        },
    };
}

// --------------------------------------------------------------------------
// Channel-state harness — SnapshotManager calls getChannelState(channelId)
// to fetch the live Y.Doc + bookkeeping. We provide a minimal Map-backed
// implementation matching the orchestrator contract.
// --------------------------------------------------------------------------

function makeChannelStates() {
    const states = new Map();
    const harness = {
        states,
        seed(channelId) {
            const ydoc = new Y.Doc();
            const state = {
                ydoc,
                operationsSinceSnapshot: 1, // force writeSnapshot to fire
                subscriberCount: 1,
                hydrated: true,
            };
            states.set(channelId, state);
            return state;
        },
        get: (channelId) => states.get(channelId),
    };
    return harness;
}

class NoopLogger {
    info() {} warn() {} error() {} debug() {}
}

const TABLE = 'crdt-snapshots-test';

function makeManager(stubDdb, chanStates) {
    const store = new DdbSnapshotStore({ ddbClient: stubDdb, tableName: TABLE });
    const mgr = new SnapshotManager({
        snapshotStore: store,
        hotCache: null,
        logger: new NoopLogger(),
        getChannelState: chanStates.get,
    });
    return { store, mgr };
}

describe('DdbSnapshotStore x SnapshotManager — write roundtrip', () => {
    test('writeSnapshot fires PutItemCommand with the full gateway-origin schema', async () => {
        const ddb = makeStubDdb();
        const chans = makeChannelStates();
        const state = chans.seed('chan-A');
        // Seed the Y.Doc with content so encodeStateAsUpdate produces non-empty bytes
        state.ydoc.getText('shared').insert(0, 'hello world');

        const { mgr } = makeManager(ddb, chans);
        await mgr.writeSnapshot('chan-A', { name: 'v1' });

        expect(ddb.sent).toHaveLength(1);
        const cmd = ddb.sent[0];
        expect(cmd.constructor.name).toBe('PutItemCommand');
        expect(cmd.input.TableName).toBe(TABLE);

        const item = cmd.input.Item;
        // Schema-invariant assertions — downstream readers
        // (lambdas / outbox-relay / dashboards) require these columns.
        expect(item.documentId).toEqual({ S: 'chan-A' });
        expect(item.timestamp.N).toMatch(/^\d+$/);
        expect(item.snapshot.B).toBeInstanceOf(Buffer);
        expect(item.snapshot.B.length).toBeGreaterThan(0);
        // versionType + author default to 'auto' for the lifted-contract path
        expect(item.versionType).toEqual({ S: 'auto' });
        expect(item.author).toEqual({ S: 'auto' });
        // sizeBytes mirrors snapshot byte length
        expect(parseInt(item.sizeBytes.N, 10)).toBe(item.snapshot.B.length);
        // TTL is set (~30 days from now)
        expect(item.ttl.N).toMatch(/^\d+$/);
        const ttlSec = parseInt(item.ttl.N, 10);
        const nowSec = Math.floor(Date.now() / 1000);
        // Allow generous window (clock skew + slow test machines)
        expect(ttlSec).toBeGreaterThan(nowSec + 29 * 86400);
        expect(ttlSec).toBeLessThan(nowSec + 31 * 86400);
        // versionName passthrough from meta
        expect(item.versionName).toEqual({ S: 'v1' });
    });

    test('writeSnapshot omits versionName attribute when meta.name is not provided', async () => {
        const ddb = makeStubDdb();
        const chans = makeChannelStates();
        chans.seed('chan-B').ydoc.getText('t').insert(0, 'x');

        const { mgr } = makeManager(ddb, chans);
        await mgr.writeSnapshot('chan-B');

        expect(ddb.sent).toHaveLength(1);
        const item = ddb.sent[0].input.Item;
        expect(item.versionName).toBeUndefined();
        // But the required schema columns are still present
        expect(item.documentId).toEqual({ S: 'chan-B' });
        expect(item.snapshot.B).toBeInstanceOf(Buffer);
        expect(item.versionType).toEqual({ S: 'auto' });
        expect(item.author).toEqual({ S: 'auto' });
    });
});

describe('DdbSnapshotStore x SnapshotManager — read roundtrip', () => {
    test('retrieveLatestSnapshot returns base64 of original update bytes', async () => {
        // Pre-seed the stub with a snapshot row that the adapter expects:
        // gzipped Y.js update bytes stored as Buffer in attribute B.
        const ydoc = new Y.Doc();
        ydoc.getText('t').insert(0, 'seeded content');
        const rawUpdate = Buffer.from(Y.encodeStateAsUpdate(ydoc));
        const gzippedSeed = await gzip(rawUpdate);

        const ddb = makeStubDdb({
            seed: {
                'chan-C': [{
                    documentId: { S: 'chan-C' },
                    timestamp: { N: '1700000000000' },
                    snapshot: { B: gzippedSeed },
                    versionType: { S: 'manual' },
                    author: { S: 'alice' },
                    sizeBytes: { N: String(gzippedSeed.length) },
                    versionName: { S: 'milestone-1' },
                }],
            },
        });
        const chans = makeChannelStates();
        const { mgr } = makeManager(ddb, chans);

        const result = await mgr.retrieveLatestSnapshot('chan-C');

        expect(result.timestamp).toBe(1700000000000);
        expect(result.data).not.toBeNull();
        // Roundtrip — base64-decode the result and verify it matches the
        // pre-seeded raw update bytes.
        const decoded = Buffer.from(result.data, 'base64');
        expect(decoded.equals(rawUpdate)).toBe(true);

        // Adapter fired a QueryCommand with the projection expression that
        // downstream readers rely on.
        const cmd = ddb.sent[ddb.sent.length - 1];
        expect(cmd.constructor.name).toBe('QueryCommand');
        expect(cmd.input.ScanIndexForward).toBe(false);
        expect(cmd.input.Limit).toBe(1);
        expect(cmd.input.ExpressionAttributeValues[':docId']).toEqual({ S: 'chan-C' });
    });

    test('edge: missing snapshot — store returns null, SnapshotManager returns {data: null, timestamp: null}', async () => {
        const ddb = makeStubDdb(); // no seed
        const chans = makeChannelStates();
        const { mgr } = makeManager(ddb, chans);

        const result = await mgr.retrieveLatestSnapshot('chan-ghost');
        expect(result).toEqual({ data: null, timestamp: null });
        // adapter still made the Query call
        expect(ddb.sent).toHaveLength(1);
        expect(ddb.sent[0].constructor.name).toBe('QueryCommand');
    });

    test('edge: malformed snapshot bytes — gunzip fails, library logs and returns {data: null, timestamp: null}', async () => {
        const errors = [];
        const ddb = makeStubDdb({
            seed: {
                'chan-bad': [{
                    documentId: { S: 'chan-bad' },
                    timestamp: { N: '999' },
                    snapshot: { B: Buffer.from('not-gzipped-garbage', 'utf8') },
                    versionType: { S: 'auto' },
                    author: { S: 'auto' },
                    sizeBytes: { N: '19' },
                }],
            },
        });
        const chans = makeChannelStates();
        const store = new DdbSnapshotStore({ ddbClient: ddb, tableName: TABLE });
        const mgr = new SnapshotManager({
            snapshotStore: store,
            hotCache: null,
            logger: {
                info() {}, warn() {}, debug() {},
                error: (...args) => errors.push(args),
            },
            getChannelState: chans.get,
        });

        // Library wraps the gunzip in try/catch and returns null — assert
        // that's what we see, and that the error was logged (not thrown).
        const result = await mgr.retrieveLatestSnapshot('chan-bad');
        expect(result).toEqual({ data: null, timestamp: null });
        expect(errors.length).toBeGreaterThan(0);
        // First arg should mention the channel id
        expect(String(errors[0][0])).toContain('chan-bad');
    });
});

describe('DdbSnapshotStore x SnapshotManager — overwrite + invariants', () => {
    test('two writes for the same docId both fire PutItem (no conditional put)', async () => {
        const ddb = makeStubDdb();
        const chans = makeChannelStates();
        const state = chans.seed('chan-D');
        state.ydoc.getText('t').insert(0, 'first');

        const { mgr } = makeManager(ddb, chans);
        await mgr.writeSnapshot('chan-D', { name: 'one' });

        // Mutate the doc + force a second write
        state.ydoc.getText('t').insert(5, '-second');
        state.operationsSinceSnapshot = 1;
        await mgr.writeSnapshot('chan-D', { name: 'two' });

        expect(ddb.sent).toHaveLength(2);
        expect(ddb.sent[0].constructor.name).toBe('PutItemCommand');
        expect(ddb.sent[1].constructor.name).toBe('PutItemCommand');
        // Critical: neither call carries a ConditionExpression — the adapter
        // does plain PutItem (overwrite semantics). Downstream tooling
        // (manual checkpoint replays, restore flows) depend on this.
        expect(ddb.sent[0].input.ConditionExpression).toBeUndefined();
        expect(ddb.sent[1].input.ConditionExpression).toBeUndefined();
        // Both rows landed in the stub store
        expect(ddb.rows.get('chan-D')).toHaveLength(2);
        // versionNames preserved as written
        expect(ddb.rows.get('chan-D')[0].versionName.S).toBe('one');
        expect(ddb.rows.get('chan-D')[1].versionName.S).toBe('two');
    });

    test('schema invariant: every Put carries (documentId, timestamp, snapshot, versionType, author, sizeBytes, ttl) — required by lambdas/outbox-relay', async () => {
        const ddb = makeStubDdb();
        const chans = makeChannelStates();
        for (const c of ['c1', 'c2', 'c3']) {
            chans.seed(c).ydoc.getText('t').insert(0, `content-${c}`);
        }
        const { mgr } = makeManager(ddb, chans);

        await mgr.writeSnapshot('c1');
        await mgr.writeSnapshot('c2', { name: 'named' });
        await mgr.writeSnapshot('c3');

        expect(ddb.sent).toHaveLength(3);
        for (const cmd of ddb.sent) {
            const item = cmd.input.Item;
            // Schema invariant — these keys are load-bearing across the
            // downstream consumer surface (snapshot-processor lambda + the
            // outbox-relay's writeback drivers + dashboards). Drift here
            // breaks the data plane silently.
            expect(item).toHaveProperty('documentId.S');
            expect(item).toHaveProperty('timestamp.N');
            expect(item).toHaveProperty('snapshot.B');
            expect(item).toHaveProperty('versionType.S');
            expect(item).toHaveProperty('author.S');
            expect(item).toHaveProperty('sizeBytes.N');
            expect(item).toHaveProperty('ttl.N');
        }
    });
});
