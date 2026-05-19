// test/integration/ddb-metadata-store-x-document-metadata-service.test.js
//
// Integration test for the gateway's DdbMetadataStore adapter wired against
// the lifted @connorhoehn/realtime-modules/server DocumentMetadataService.
//
// Why this seam: this closes the final CRDT adapter test gap. After Cut 1
// of the CRDT extraction, DocumentMetadataService lives in the realtime-
// modules library and consumes a `MetadataStore` via DI. The library's own
// tests use MemoryMetadataStore; the gateway-owned DdbMetadataStore had no
// in-tree coverage of the seam (the adapter file is ~135 LOC and converts
// DDB attribute-typed rows ↔ DocumentMeta epoch shape, with a deliberate
// ISO ↔ ms-epoch conversion at the boundary that downstream dashboards/
// readers depend on).
//
// Test scope (per CRDT operator-protection constraint): only adapter
// behaviour + library × adapter roundtrip are asserted. Library internals
// (sidecar map, MessageRouter publish, wire-shape mapping) are exercised
// but not the subject of these tests — those have unit coverage in
// realtime-modules/test/server/DocumentMetadataService.test.ts.
//
// What this file pins:
//   1. Create roundtrip       — handleCreateDocument → adapter.putDocument
//      fires a PutItemCommand whose Item carries the byte-for-byte gateway-
//      origin schema (documentId, title, type, status, createdBy,
//      createdAt+updatedAt as ISO-8601, optional description).
//   2. Update + read roundtrip — service.handleUpdateDocumentMeta walks
//      getDocument → mutate → putDocument; both fire on the adapter and
//      the second PutItem reflects the merged wire fields.
//   3. Edge: missing metadata  — adapter.getDocument returns null when DDB
//      Item is empty; service.handleUpdateDocumentMeta returns null and
//      does NOT fire a follow-up PutItem.
//   4. Edge: partial metadata  — DDB row missing optional columns (status,
//      type, description, createdBy) parses via adapter._toDocumentMeta
//      with safe defaults that the service can consume without throwing.
//   5. Overwrite semantics     — two putDocument calls for the same
//      documentId both fire plain PutItem (no ConditionExpression); last
//      write wins in the in-memory bucket.
//   6. Schema invariant        — every PutItem the service triggers
//      carries the gateway-origin columns dashboards/scans depend on
//      (documentId/title/type/status/createdBy/createdAt/updatedAt all
//      attribute-typed correctly).
//   7. ISO ↔ ms-epoch boundary — pre-seeded ISO timestamps in DDB
//      roundtrip back through getDocument as ms-epoch numbers and the
//      service re-emits them as ISO strings on the wire. This is the
//      load-bearing conversion that lets old rows keep reading correctly
//      and new writes go to the same ISO shape existing dashboards expect.

'use strict';

const { DdbMetadataStore } = require('../../src/realtime-fanout/crdt/adapters/DdbMetadataStore');
const { DocumentMetadataService } = require('@connorhoehn/realtime-modules/server');

// --------------------------------------------------------------------------
// Stub DocumentClient — branches on command.constructor.name, maintains an
// in-memory map of (documentId → AWS-typed Item), and returns the AWS-
// shaped envelopes (`{Item: {...}}` for Get, `{Items: [...]}` for Scan,
// no body for Put / Delete). Pattern lifted from ddb-snapshot-store-x-
// snapshot-manager.test.js and chat-ddb-store-x-chat-service.test.js.
// --------------------------------------------------------------------------

function makeStubDdb({ seed = {}, failOn = null } = {}) {
    // rows: documentId -> Item (single row per docId — metadata is a
    // single-PK table, unlike snapshots which use timestamp as SK)
    const rows = new Map();
    for (const [docId, item] of Object.entries(seed)) {
        rows.set(docId, item);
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
                rows.set(docId, item);
                return {};
            }

            if (name === 'GetItemCommand') {
                const docId = cmd.input.Key.documentId.S;
                const item = rows.get(docId);
                return item ? { Item: item } : {};
            }

            if (name === 'ScanCommand') {
                return { Items: Array.from(rows.values()) };
            }

            if (name === 'DeleteItemCommand') {
                const docId = cmd.input.Key.documentId.S;
                rows.delete(docId);
                return {};
            }

            return {};
        },
    };
}

class NoopLogger {
    debug() {}
    info() {}
    warn() {}
    error() {}
}

const TABLE = 'documents-test';

function makeService(stubDdb) {
    const store = new DdbMetadataStore({ ddbClient: stubDdb, tableName: TABLE });
    const svc = new DocumentMetadataService({
        metadataStore: store,
        logger: new NoopLogger(),
        messageRouter: null, // not under test here — covered in library unit tests
    });
    return { store, svc };
}

describe('DdbMetadataStore x DocumentMetadataService — create roundtrip', () => {
    test('handleCreateDocument fires PutItemCommand with full gateway-origin schema', async () => {
        const ddb = makeStubDdb();
        const { svc } = makeService(ddb);

        const doc = await svc.handleCreateDocument({
            meta: { title: '  Roadmap  ', type: 'planning', description: 'Q3 goals' },
            createdBy: 'user-alice',
            createdByName: 'Alice',
        });

        // Wire-shape sanity
        expect(doc.id).toMatch(/.+/);
        expect(doc.title).toBe('Roadmap'); // trimmed by the service
        expect(doc.type).toBe('planning');
        expect(doc.status).toBe('draft');
        expect(doc.createdBy).toBe('user-alice');

        // Adapter fired exactly one PutItemCommand
        expect(ddb.sent).toHaveLength(1);
        const cmd = ddb.sent[0];
        expect(cmd.constructor.name).toBe('PutItemCommand');
        expect(cmd.input.TableName).toBe(TABLE);

        const item = cmd.input.Item;
        // Schema-invariant assertions — downstream readers (wizard UI /
        // dashboards / metadata-scan reports) require these columns
        // attribute-typed exactly this way.
        expect(item.documentId).toEqual({ S: doc.id });
        expect(item.title).toEqual({ S: 'Roadmap' });
        expect(item.type).toEqual({ S: 'planning' });
        expect(item.status).toEqual({ S: 'draft' });
        // `createdBy` is the gateway-origin column name (NOT `ownerId`);
        // the adapter maps DocumentMeta.ownerId → DDB.createdBy at the
        // boundary so legacy dashboards keep working.
        expect(item.createdBy).toEqual({ S: 'user-alice' });
        // Timestamps roundtrip through new Date(epoch).toISOString()
        expect(item.createdAt.S).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        expect(item.updatedAt.S).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        // Optional description present when supplied
        expect(item.description).toEqual({ S: 'Q3 goals' });
    });

    test('omits description attribute when meta has no description', async () => {
        const ddb = makeStubDdb();
        const { svc } = makeService(ddb);

        await svc.handleCreateDocument({
            meta: { title: 'Bare' },
            createdBy: 'u',
        });

        const item = ddb.sent[0].input.Item;
        // description was '' on the wire → adapter falsy-guards and skips
        // writing the column (avoids polluting DDB with empty-string rows).
        expect(item.description).toBeUndefined();
        // type defaults to 'custom' when meta omits it
        expect(item.type).toEqual({ S: 'custom' });
    });
});

describe('DdbMetadataStore x DocumentMetadataService — update + read roundtrip', () => {
    test('handleUpdateDocumentMeta walks GetItem → PutItem and merges allowed fields', async () => {
        const ddb = makeStubDdb();
        const { svc } = makeService(ddb);

        // Create first (1 PutItem)
        const created = await svc.handleCreateDocument({
            meta: { title: 'Draft', type: 'design' },
            createdBy: 'u-1',
        });
        expect(ddb.sent).toHaveLength(1);

        // Update — should fire 1 GetItem + 1 PutItem
        const updated = await svc.handleUpdateDocumentMeta(created.id, {
            title: 'Final',
            status: 'published',
            description: 'shipped',
        });

        expect(updated).not.toBeNull();
        expect(updated.title).toBe('Final');
        expect(updated.status).toBe('published');
        expect(updated.description).toBe('shipped');

        // Adapter call sequence: Put (create), Get (update read), Put (update write)
        expect(ddb.sent).toHaveLength(3);
        expect(ddb.sent[0].constructor.name).toBe('PutItemCommand');
        expect(ddb.sent[1].constructor.name).toBe('GetItemCommand');
        expect(ddb.sent[2].constructor.name).toBe('PutItemCommand');

        // GetItem keyed correctly
        expect(ddb.sent[1].input.Key).toEqual({ documentId: { S: created.id } });

        // Second PutItem reflects the merged fields
        const finalItem = ddb.sent[2].input.Item;
        expect(finalItem.documentId).toEqual({ S: created.id });
        expect(finalItem.title).toEqual({ S: 'Final' });
        expect(finalItem.status).toEqual({ S: 'published' });
        expect(finalItem.description).toEqual({ S: 'shipped' });
        // type unchanged from create
        expect(finalItem.type).toEqual({ S: 'design' });
        // createdBy carries through from the existing row (ownerId on the
        // contract; createdBy in DDB)
        expect(finalItem.createdBy).toEqual({ S: 'u-1' });
    });
});

describe('DdbMetadataStore x DocumentMetadataService — edges', () => {
    test('missing metadata: GetItem returns {}, service.handleUpdateDocumentMeta returns null + no follow-up Put', async () => {
        const ddb = makeStubDdb();
        const { svc } = makeService(ddb);

        const result = await svc.handleUpdateDocumentMeta('does-not-exist', { title: 'X' });

        expect(result).toBeNull();
        // Exactly one call — GetItem only; no PutItem follow-up
        expect(ddb.sent).toHaveLength(1);
        expect(ddb.sent[0].constructor.name).toBe('GetItemCommand');
    });

    test('partial metadata: DDB row missing optional columns parses with safe defaults', async () => {
        // Seed a minimal row — only documentId + a partial timestamp set.
        // No title / status / type / description / createdBy / updatedAt.
        const ddb = makeStubDdb({
            seed: {
                'partial-doc': {
                    documentId: { S: 'partial-doc' },
                    createdAt: { S: '2026-01-01T00:00:00.000Z' },
                    // updatedAt missing → adapter falls back to "now"
                },
            },
        });
        const { svc } = makeService(ddb);

        const updated = await svc.handleUpdateDocumentMeta('partial-doc', { title: 'Filled In' });

        // Update path succeeds — adapter defaulted missing columns
        expect(updated).not.toBeNull();
        expect(updated.title).toBe('Filled In');
        // Adapter defaults: title='Untitled' before update; status='draft';
        // type='custom'; ownerId=undefined → wire createdBy='unknown'
        expect(updated.status).toBe('draft');
        expect(updated.type).toBe('custom');
        expect(updated.createdBy).toBe('unknown');

        // Adapter fired Get + Put; second Put carries the safe-defaulted
        // type so subsequent reads stay sane.
        expect(ddb.sent).toHaveLength(2);
        const putItem = ddb.sent[1].input.Item;
        expect(putItem.type).toEqual({ S: 'custom' });
        expect(putItem.status).toEqual({ S: 'draft' });
        // createdBy is written back through the wire (orchestrator owns
        // the 'unknown' default per the lifted service)
        expect(putItem.createdBy).toEqual({ S: 'unknown' });
    });

    test('overwrite: two putDocument calls for the same documentId both fire plain PutItem (no ConditionExpression)', async () => {
        const ddb = makeStubDdb();
        const { store } = makeService(ddb);

        const base = {
            documentId: 'doc-overwrite',
            title: 'First',
            status: 'draft',
            docType: 'custom',
            ownerId: 'u',
            createdAt: 1700000000000,
            updatedAt: 1700000000000,
        };
        await store.putDocument(base);
        await store.putDocument({ ...base, title: 'Second', updatedAt: 1700000001000 });

        expect(ddb.sent).toHaveLength(2);
        expect(ddb.sent[0].constructor.name).toBe('PutItemCommand');
        expect(ddb.sent[1].constructor.name).toBe('PutItemCommand');
        // Critical: neither call carries a ConditionExpression — the
        // adapter does plain PutItem (last-write-wins). Downstream tools
        // (admin overwrite flows, migration backfills) depend on this.
        expect(ddb.sent[0].input.ConditionExpression).toBeUndefined();
        expect(ddb.sent[1].input.ConditionExpression).toBeUndefined();
        // Bucket holds only the latest row (stub overwrites on PK match,
        // matching real DDB PutItem semantics).
        expect(ddb.rows.size).toBe(1);
        expect(ddb.rows.get('doc-overwrite').title.S).toBe('Second');
    });
});

describe('DdbMetadataStore x DocumentMetadataService — schema invariants + boundary conversion', () => {
    test('schema invariant: every Put carries (documentId, title, type, status, createdBy, createdAt, updatedAt) — required by wizard UI + dashboards', async () => {
        const ddb = makeStubDdb();
        const { svc } = makeService(ddb);

        await svc.handleCreateDocument({ meta: { title: 'A' }, createdBy: 'u1' });
        await svc.handleCreateDocument({ meta: { title: 'B', type: 'meeting' }, createdBy: 'u2' });
        await svc.handleCreateDocument({ meta: { title: 'C', description: 'd' }, createdBy: 'u3' });

        const puts = ddb.sent.filter((c) => c.constructor.name === 'PutItemCommand');
        expect(puts).toHaveLength(3);
        for (const cmd of puts) {
            const item = cmd.input.Item;
            // Load-bearing across the downstream consumer surface (typed-
            // documents wizard, dashboards, lambda scanners). Drift here
            // breaks the data plane silently.
            expect(item).toHaveProperty('documentId.S');
            expect(item).toHaveProperty('title.S');
            expect(item).toHaveProperty('type.S');
            expect(item).toHaveProperty('status.S');
            expect(item).toHaveProperty('createdBy.S');
            expect(item).toHaveProperty('createdAt.S');
            expect(item).toHaveProperty('updatedAt.S');
            // ISO-8601 strings, not ms-epoch numbers — boundary conversion
            // is the adapter's responsibility, not the service's.
            expect(item.createdAt.S).toMatch(/^\d{4}-\d{2}-\d{2}T/);
            expect(item.updatedAt.S).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        }
    });

    test('ISO ↔ ms-epoch boundary: pre-seeded ISO row roundtrips through getDocument as epoch and re-emits as ISO on update', async () => {
        // Seed a row with the gateway-origin ISO shape — simulating data
        // written by the pre-Cut-1 service that the new lifted service
        // must continue to read correctly.
        const seededCreatedIso = '2025-12-01T10:00:00.000Z';
        const seededUpdatedIso = '2025-12-02T11:30:00.000Z';
        const ddb = makeStubDdb({
            seed: {
                'legacy-doc': {
                    documentId: { S: 'legacy-doc' },
                    title: { S: 'Legacy Title' },
                    type: { S: 'meeting' },
                    status: { S: 'published' },
                    createdBy: { S: 'old-user' },
                    createdAt: { S: seededCreatedIso },
                    updatedAt: { S: seededUpdatedIso },
                    description: { S: 'pre-cut-1 row' },
                },
            },
        });
        const { store, svc } = makeService(ddb);

        // Direct adapter read — verifies ISO → ms-epoch conversion
        const stored = await store.getDocument('legacy-doc');
        expect(stored).not.toBeNull();
        expect(stored.createdAt).toBe(new Date(seededCreatedIso).getTime());
        expect(stored.updatedAt).toBe(new Date(seededUpdatedIso).getTime());
        expect(stored.title).toBe('Legacy Title');
        expect(stored.docType).toBe('meeting');
        expect(stored.status).toBe('published');
        expect(stored.ownerId).toBe('old-user');
        expect(stored.description).toBe('pre-cut-1 row');

        // Service-mediated update — verifies ms-epoch → ISO write back
        const wire = await svc.handleUpdateDocumentMeta('legacy-doc', { title: 'Renamed' });
        expect(wire).not.toBeNull();
        // Wire timestamps re-encoded as ISO
        expect(wire.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(wire.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

        // Final PutItem preserves the original createdAt ISO (existing
        // row's createdAt threads through unchanged) and refreshes
        // updatedAt to "now".
        const puts = ddb.sent.filter((c) => c.constructor.name === 'PutItemCommand');
        expect(puts).toHaveLength(1);
        const finalItem = puts[0].input.Item;
        expect(finalItem.createdAt).toEqual({ S: seededCreatedIso });
        // updatedAt should be later than the seed
        expect(new Date(finalItem.updatedAt.S).getTime())
            .toBeGreaterThan(new Date(seededUpdatedIso).getTime());
        expect(finalItem.title).toEqual({ S: 'Renamed' });
    });
});
