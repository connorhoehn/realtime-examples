// test/integration/ddb-document-folders.localstack.test.ts
//
// DdbDocumentFolders against a real DynamoDB (Local or LocalStack):
// the conditional writes are the whole point (documents-folders R1.2), and a
// mock client cannot prove a ConditionExpression actually holds.
//
// Run: NODE_OPTIONS=--experimental-vm-modules DDB_ENDPOINT=http://localhost:8000 npx jest -c jest.integration.config.cjs ddb-document-folders

import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, waitUntilTableExists } from '@aws-sdk/client-dynamodb';
import { DdbDocumentFolders } from '../../src/realtime-fanout/crdt/adapters/DdbDocumentFolders';

const ENDPOINT = process.env.LOCALSTACK_ENDPOINT ?? process.env.DDB_ENDPOINT;
const d = ENDPOINT ? describe : describe.skip;

d('DdbDocumentFolders (real DynamoDB)', () => {
    const client = new DynamoDBClient({ endpoint: ENDPOINT, region: 'us-east-1', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });
    const table = `test-document-folders-${Date.now()}`;
    const store = new DdbDocumentFolders(client, table);
    const org = 'org-it';

    beforeAll(async () => {
        await client.send(new CreateTableCommand({
            TableName: table,
            KeySchema: [{ AttributeName: 'orgId', KeyType: 'HASH' }, { AttributeName: 'itemId', KeyType: 'RANGE' }],
            AttributeDefinitions: [{ AttributeName: 'orgId', AttributeType: 'S' }, { AttributeName: 'itemId', AttributeType: 'S' }],
            BillingMode: 'PAY_PER_REQUEST',
        }));
        await waitUntilTableExists({ client, maxWaitTime: 30 }, { TableName: table });
    });
    // The table is this test's own, named with a timestamp.
    afterAll(async () => { await client.send(new DeleteTableCommand({ TableName: table })).catch(() => undefined); client.destroy(); });

    const folder = (id: string, parentFolderId: string | null = null) => ({
        id, orgId: org, name: id, parentFolderId, position: 1, createdBy: 'u1', createdAt: 1, updatedAt: 1,
    });

    it('creates a folder once; a retry with the same request id is a replay, another request is a conflict', async () => {
        const first = await store.createFolder(folder('f1'), 'r1');
        expect(first).toMatchObject({ ok: true, replay: false, value: { id: 'f1', version: 1 } });
        expect(await store.createFolder(folder('f1'), 'r1')).toMatchObject({ ok: true, replay: true });
        expect(await store.createFolder(folder('f1'), 'r2')).toMatchObject({ ok: false, code: 'conflict' });
    });

    it('two people moving the same document from the same version: exactly one wins, the other gets the current placement', async () => {
        await store.createFolder(folder('fa'), 'ra');
        await store.createFolder(folder('fb'), 'rb');
        const [a, b] = await Promise.all([
            store.placeDocument(org, 'doc-1', { folderId: 'fa', position: 1 }, 0, 'move-a', 'alice'),
            store.placeDocument(org, 'doc-1', { folderId: 'fb', position: 1 }, 0, 'move-b', 'bob'),
        ]);
        const wins = [a, b].filter((r) => r.ok);
        const losses = [a, b].filter((r) => !r.ok);
        expect(wins).toHaveLength(1);
        expect(losses).toHaveLength(1);
        const winner = (wins[0] as any).value;
        expect(losses[0]).toMatchObject({ code: 'conflict', current: { documentId: 'doc-1', folderId: winner.folderId, version: 1 } });
        // The loser's retry of its own request is still a conflict, not a replay.
        const loserRid = a.ok ? 'move-b' : 'move-a';
        expect(await store.placeDocument(org, 'doc-1', { folderId: 'fb', position: 1 }, 0, loserRid, 'x')).toMatchObject({ ok: false, code: 'conflict' });
        // The winner's retry is a replay.
        const winnerRid = a.ok ? 'move-a' : 'move-b';
        expect(await store.placeDocument(org, 'doc-1', { folderId: winner.folderId, position: 1 }, 0, winnerRid, 'x')).toMatchObject({ ok: true, replay: true });
    });

    it('moves back to Unfiled keep the version monotonic', async () => {
        const p1 = await store.placeDocument(org, 'doc-2', { folderId: 'fa', position: 3 }, 0, 'm1', 'alice');
        expect(p1).toMatchObject({ ok: true, value: { folderId: 'fa', version: 1 } });
        const p2 = await store.placeDocument(org, 'doc-2', { folderId: null, position: 0 }, 1, 'm2', 'alice');
        expect(p2).toMatchObject({ ok: true, value: { folderId: null, version: 2 } });
        expect(await store.getPlacement(org, 'doc-2')).toMatchObject({ folderId: null, version: 2 });
    });

    it('rename/re-parent is conditional on the version; stale versions conflict; missing folders are not_found', async () => {
        await store.createFolder(folder('fr'), 'rr');
        const renamed = await store.updateFolder(org, 'fr', { name: 'Renamed', parentFolderId: 'fa', position: 2 }, 1, 'u1');
        expect(renamed).toMatchObject({ ok: true, value: { name: 'Renamed', parentFolderId: 'fa', position: 2, version: 2 } });
        expect(await store.updateFolder(org, 'fr', { name: 'Stale' }, 1, 'u2')).toMatchObject({ ok: false, code: 'conflict', current: { name: 'Renamed' } });
        expect(await store.updateFolder(org, 'fr', { name: 'Renamed' }, 1, 'u1')).toMatchObject({ ok: true, replay: true });
        const toRoot = await store.updateFolder(org, 'fr', { parentFolderId: null }, 2, 'u3');
        expect(toRoot).toMatchObject({ ok: true, value: { parentFolderId: null, version: 3 } });
        expect(await store.updateFolder(org, 'nope', { name: 'x' }, 1, 'u4')).toMatchObject({ ok: false, code: 'not_found' });
    });

    it('deletes only at the expected version; deleting again is a replay', async () => {
        await store.createFolder(folder('fd'), 'rd');
        expect(await store.deleteFolder(org, 'fd', 7)).toMatchObject({ ok: false, code: 'conflict' });
        expect(await store.deleteFolder(org, 'fd', 1)).toMatchObject({ ok: true, replay: false });
        expect(await store.deleteFolder(org, 'fd', 1)).toMatchObject({ ok: true, replay: true });
    });

    it('trash is soft: setTrashed keeps folder + position, bumps the version, and a retry is a replay', async () => {
        await store.placeDocument(org, 'doc-3', { folderId: 'fa', position: 5 }, 0, 'p3', 'alice');
        const t = await store.setTrashed(org, 'doc-3', true, 'trash-1', 'bob');
        expect(t).toMatchObject({ ok: true, replay: false, value: { folderId: 'fa', position: 5, version: 2, trashedBy: 'bob' } });
        expect(typeof (t as any).value.trashedAt).toBe('number');
        expect(await store.setTrashed(org, 'doc-3', true, 'trash-1', 'bob')).toMatchObject({ ok: true, replay: true, value: { version: 2 } });
        // A move while trashed keeps it trashed.
        expect(await store.placeDocument(org, 'doc-3', { folderId: 'fb', position: 1 }, 2, 'p3b', 'alice')).toMatchObject({ ok: true, value: { folderId: 'fb', trashedBy: 'bob' } });
        const r = await store.setTrashed(org, 'doc-3', false, 'restore-1', 'bob');
        expect(r).toMatchObject({ ok: true, value: { folderId: 'fb', position: 1, version: 4 } });
        expect((r as any).value.trashedAt).toBeUndefined();
        expect((await store.getPlacement(org, 'doc-3'))!.trashedBy).toBeUndefined();
        // A never-filed document gets an Unfiled placement.
        expect(await store.setTrashed(org, 'doc-new', true, 'trash-2', 'bob')).toMatchObject({ ok: true, value: { folderId: null, position: 0, version: 1 } });
    });

    it('lists the whole org partition in one query, folders and placements apart', async () => {
        const { folders, placements } = await store.listOrg(org);
        expect(folders.map((f) => f.id).sort()).toEqual(['f1', 'fa', 'fb', 'fr']);
        expect(placements.map((p) => p.documentId).sort()).toEqual(['doc-1', 'doc-2', 'doc-3', 'doc-new']);
        expect((await store.listOrg('other-org')).folders).toEqual([]);
    });
});
