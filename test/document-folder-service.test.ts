// test/document-folder-service.test.ts
//
// DocumentFolderService (documents-folders R1): derived nested counts,
// visibility, edit-rights on moves, conditional moves under concurrency,
// idempotent retries, and the hub fan-out reaching a second replica.
//
// The store is an in-memory stand-in with the same version/requestId
// semantics as DdbDocumentFolders (whose conditions are proven against a real
// DynamoDB in test/integration/ddb-document-folders.localstack.test.ts).

import { DocumentFolderService, folderHubChannel } from '../src/realtime-fanout/document-folders/DocumentFolderService';

type Rec = Record<string, any>;

class MemFolders {
    items = new Map<string, Rec>();
    k(org: string, id: string) { return `${org}|${id}`; }
    async listOrg(org: string) {
        const folders: Rec[] = []; const placements: Rec[] = [];
        for (const [key, v] of this.items) {
            if (!key.startsWith(org + '|')) continue;
            if (v.kind === 'folder') folders.push({ ...v.rec }); else placements.push({ ...v.rec });
        }
        return { folders, placements } as any;
    }
    async getFolder(org: string, id: string) { const v = this.items.get(this.k(org, 'folder#' + id)); return v ? { ...v.rec } : null; }
    async getPlacement(org: string, id: string) { const v = this.items.get(this.k(org, 'doc#' + id)); return v ? { ...v.rec } : null; }
    async createFolder(f: Rec, rid: string) {
        const key = this.k(f.orgId, 'folder#' + f.id);
        const cur = this.items.get(key);
        if (cur) return cur.rec.lastRequestId === rid ? { ok: true, value: { ...cur.rec }, replay: true } : { ok: false, code: 'conflict', current: { ...cur.rec } };
        const rec = { ...f, version: 1, lastRequestId: rid };
        this.items.set(key, { kind: 'folder', rec });
        return { ok: true, value: { ...rec }, replay: false };
    }
    async updateFolder(org: string, id: string, patch: Rec, expected: number, rid: string) {
        const cur = this.items.get(this.k(org, 'folder#' + id));
        if (!cur) return { ok: false, code: 'not_found', current: null };
        if (cur.rec.version !== expected) return cur.rec.lastRequestId === rid ? { ok: true, value: { ...cur.rec }, replay: true } : { ok: false, code: 'conflict', current: { ...cur.rec } };
        Object.assign(cur.rec, patch, { version: expected + 1, lastRequestId: rid, updatedAt: Date.now() });
        return { ok: true, value: { ...cur.rec }, replay: false };
    }
    async deleteFolder(org: string, id: string, expected: number) {
        const key = this.k(org, 'folder#' + id);
        const cur = this.items.get(key);
        if (!cur) return { ok: true, value: { folderId: id }, replay: true };
        if (cur.rec.version !== expected) return { ok: false, code: 'conflict', current: { folderId: id } };
        this.items.delete(key);
        return { ok: true, value: { folderId: id }, replay: false };
    }
    async placeDocument(org: string, documentId: string, t: Rec, expected: number, rid: string, actor: string) {
        const key = this.k(org, 'doc#' + documentId);
        const cur = this.items.get(key);
        const version = cur?.rec.version ?? 0;
        if (version !== expected) return cur?.rec.lastRequestId === rid ? { ok: true, value: { ...cur!.rec }, replay: true } : { ok: false, code: 'conflict', current: cur ? { ...cur.rec } : null };
        // Yield so two concurrent calls genuinely interleave around the check.
        await Promise.resolve();
        const now = this.items.get(key)?.rec.version ?? 0;
        if (now !== expected) { const c = this.items.get(key)!; return c.rec.lastRequestId === rid ? { ok: true, value: { ...c.rec }, replay: true } : { ok: false, code: 'conflict', current: { ...c.rec } }; }
        const prior = this.items.get(key)?.rec;
        const rec = { documentId, folderId: t.folderId, position: t.position, version: expected + 1, updatedAt: Date.now(), updatedBy: actor, lastRequestId: rid,
            ...(prior?.trashedAt !== undefined ? { trashedAt: prior.trashedAt, trashedBy: prior.trashedBy } : {}) };
        this.items.set(key, { kind: 'doc', rec });
        return { ok: true, value: { ...rec }, replay: false };
    }
    async setTrashed(org: string, documentId: string, trashed: boolean, rid: string, actor: string) {
        const key = this.k(org, 'doc#' + documentId);
        const cur = this.items.get(key);
        if (cur?.rec.lastRequestId === rid) return { ok: true, value: { ...cur.rec }, replay: true };
        const rec: Rec = { documentId, folderId: null, position: 0, ...(cur?.rec ?? {}), version: (cur?.rec.version ?? 0) + 1, updatedAt: Date.now(), updatedBy: actor, lastRequestId: rid };
        if (trashed) { rec.trashedAt = Date.now(); rec.trashedBy = actor; } else { delete rec.trashedAt; delete rec.trashedBy; }
        this.items.set(key, { kind: 'doc', rec });
        return { ok: true, value: { ...rec }, replay: false };
    }
}

/** Two replicas' routers over one shared "Redis" channel bus. */
function makeCluster() {
    const nodes: Array<{ subs: Map<string, Set<string>>; inbox: Map<string, Rec[]> }> = [];
    const makeRouter = (users: Record<string, Rec>) => {
        const node = { subs: new Map<string, Set<string>>(), inbox: new Map<string, Rec[]>() };
        nodes.push(node);
        return {
            node,
            router: {
                sendToClient: (clientId: string, message: Rec) => { const box = node.inbox.get(clientId) ?? []; box.push(message); node.inbox.set(clientId, box); },
                sendToChannel: async (channel: string, message: Rec) => {
                    for (const n of nodes) for (const c of n.subs.get(channel) ?? []) { const box = n.inbox.get(c) ?? []; box.push(message); n.inbox.set(c, box); }
                },
                subscribeToChannel: async (clientId: string, channel: string) => { const s = node.subs.get(channel) ?? new Set(); s.add(clientId); node.subs.set(channel, s); return true; },
                unsubscribeFromChannel: async (clientId: string, channel: string) => { node.subs.get(channel)?.delete(clientId); },
                getClientData: (clientId: string) => (users[clientId] ? { userContext: users[clientId] } : null),
            },
        };
    };
    return { makeRouter };
}

const DOCS = ['d1', 'd2', 'd3', 'd4', 'secret', 'readonly'];

function setup() {
    const users = {
        alice: { userId: 'alice', orgId: 'org1' },
        bob: { userId: 'bob', orgId: 'org1' },
        eve: { userId: 'eve', orgId: 'org2' },
    };
    const store = new MemFolders();
    const metadataStore = { listDocuments: async () => DOCS.map((documentId) => ({ documentId })), folders: store as any };
    // alice cannot read `secret`; nobody may edit `readonly`.
    const authorize = async (clientId: string, channel: string, action: 'read' | 'update') => {
        if (channel === 'doc:secret' && clientId.startsWith('alice')) return false;
        if (channel === 'doc:readonly' && action === 'update') return false;
        return true;
    };
    const cluster = makeCluster();
    const a = cluster.makeRouter(users);
    const b = cluster.makeRouter({ ...users, bob2: users.bob });
    const svcA = new DocumentFolderService({ messageRouter: a.router, metadataStore, authorize, logger: { warn() {}, error() {} } });
    const svcB = new DocumentFolderService({ messageRouter: b.router, metadataStore, authorize, logger: { warn() {}, error() {} } });
    const last = (node: any, clientId: string, type: string) => [...(node.inbox.get(clientId) ?? [])].reverse().find((m: Rec) => m.type === type);
    return { store, a, b, svcA, svcB, last };
}

async function mk(svc: DocumentFolderService, client: string, name: string, parentFolderId: string | null = null, rid = name) {
    await svc.handleAction(client, 'createFolder', { requestId: rid, name, parentFolderId });
}

describe('DocumentFolderService', () => {
    it('lists nested folders with counts derived from the store, including sub-folders (R1.3), and Unfiled (R1.4)', async () => {
        const { svcA, a, last } = setup();
        await mk(svcA, 'alice', 'Sprint planning');
        const sprint = last(a.node, 'alice', 'document-folders:result').folder.id;
        await mk(svcA, 'alice', 'Meetings', sprint);
        const meetings = last(a.node, 'alice', 'document-folders:result').folder.id;
        await mk(svcA, 'alice', 'Release assets', sprint);
        const release = last(a.node, 'alice', 'document-folders:result').folder.id;
        await svcA.handleAction('alice', 'moveDocuments', { requestId: 'm1', moves: [{ documentId: 'd1', folderId: meetings }, { documentId: 'd2', folderId: meetings }, { documentId: 'd3', folderId: release }] });
        expect(last(a.node, 'alice', 'document-folders:result')).toMatchObject({ ok: true, action: 'moveDocuments' });

        await svcA.handleAction('alice', 'list', { requestId: 'l1' });
        const list = last(a.node, 'alice', 'document-folders:list');
        const byName = Object.fromEntries(list.folders.map((f: Rec) => [f.name, f]));
        expect(byName['Sprint planning']).toMatchObject({ count: 3, directCount: 0, parentFolderId: null });
        expect(byName['Meetings']).toMatchObject({ count: 2, directCount: 2, parentFolderId: sprint });
        expect(byName['Release assets']).toMatchObject({ count: 1, directCount: 1 });
        // d4 + readonly are Unfiled; `secret` is invisible to alice and not counted anywhere.
        expect(list.unfiledCount).toBe(2);
        expect(list.totalCount).toBe(5);
        expect(list.documents.find((d: Rec) => d.documentId === 'secret')).toBeUndefined();
        expect(list.channel).toBe(folderHubChannel('org1'));
    });

    it('a folder is visible only through a visible document or to its creator (R1.5)', async () => {
        const { svcA, a, last } = setup();
        await mk(svcA, 'bob', 'Bob private');
        const priv = last(a.node, 'bob', 'document-folders:result').folder.id;
        await mk(svcA, 'bob', 'Bob secret docs');
        const secretFolder = last(a.node, 'bob', 'document-folders:result').folder.id;
        await svcA.handleAction('bob', 'moveDocuments', { requestId: 'm', moves: [{ documentId: 'secret', folderId: secretFolder }] });
        await svcA.handleAction('alice', 'list', {});
        const names = last(a.node, 'alice', 'document-folders:list').folders.map((f: Rec) => f.name);
        expect(names).not.toContain('Bob private');
        expect(names).not.toContain('Bob secret docs');
        // …and alice cannot act on it either.
        await svcA.handleAction('alice', 'renameFolder', { requestId: 'r', folderId: priv, name: 'x', expectedVersion: 1 });
        expect(last(a.node, 'alice', 'document-folders:result')).toMatchObject({ ok: false, code: 'forbidden' });
        // Another org sees nothing of org1.
        await svcA.handleAction('eve', 'list', {});
        expect(last(a.node, 'eve', 'document-folders:list').folders).toEqual([]);
    });

    it('moving needs edit rights on the document', async () => {
        const { svcA, a, last } = setup();
        await mk(svcA, 'alice', 'F');
        const f = last(a.node, 'alice', 'document-folders:result').folder.id;
        await svcA.handleAction('alice', 'moveDocuments', { requestId: 'm', moves: [{ documentId: 'readonly', folderId: f }] });
        const r = last(a.node, 'alice', 'document-folders:result');
        expect(r).toMatchObject({ ok: false, code: 'forbidden' });
        expect(r.results[0]).toMatchObject({ documentId: 'readonly', ok: false, code: 'forbidden' });
    });

    it('two people moving the same document at once: one wins, the other gets a conflict with the current placement, nothing is lost', async () => {
        const { svcA, svcB, a, b, last } = setup();
        await mk(svcA, 'alice', 'A');
        const fa = last(a.node, 'alice', 'document-folders:result').folder.id;
        await mk(svcB, 'bob2', 'B');
        const fb = last(b.node, 'bob2', 'document-folders:result').folder.id;
        await Promise.all([
            svcA.handleAction('alice', 'moveDocuments', { requestId: 'ma', moves: [{ documentId: 'd1', folderId: fa, expectedVersion: 0 }] }),
            svcB.handleAction('bob2', 'moveDocuments', { requestId: 'mb', moves: [{ documentId: 'd1', folderId: fb, expectedVersion: 0 }] }),
        ]);
        const ra = last(a.node, 'alice', 'document-folders:result');
        const rb = last(b.node, 'bob2', 'document-folders:result');
        expect([ra.ok, rb.ok].filter(Boolean)).toHaveLength(1);
        const loser = ra.ok ? rb : ra;
        const winnerFolder = ra.ok ? fa : fb;
        expect(loser.results[0]).toMatchObject({ code: 'conflict', current: { folderId: winnerFolder, version: 1 } });
    });

    it('a retried request id is answered from the first outcome, on the same replica and on another', async () => {
        const { svcA, svcB, a, b, store, last } = setup();
        await mk(svcA, 'alice', 'Once', null, 'same-rid');
        await mk(svcA, 'alice', 'Once', null, 'same-rid');
        expect(last(a.node, 'alice', 'document-folders:result')).toMatchObject({ ok: true, replay: true });
        // Another replica has no memory of it; the store's request id answers.
        await mk(svcB, 'alice', 'Once', null, 'same-rid');
        expect(last(b.node, 'alice', 'document-folders:result')).toMatchObject({ ok: true, replay: true });
        expect((await store.listOrg('org1')).folders).toHaveLength(1);
    });

    it('re-parenting refuses a cycle; deleting refuses a non-empty folder and accepts an empty one', async () => {
        const { svcA, a, last } = setup();
        await mk(svcA, 'alice', 'P');
        const p = last(a.node, 'alice', 'document-folders:result').folder;
        await mk(svcA, 'alice', 'C', p.id);
        const c = last(a.node, 'alice', 'document-folders:result').folder;
        await svcA.handleAction('alice', 'moveFolder', { requestId: 'cy', folderId: p.id, parentFolderId: c.id, expectedVersion: 1 });
        expect(last(a.node, 'alice', 'document-folders:result')).toMatchObject({ ok: false, code: 'invalid' });
        await svcA.handleAction('alice', 'deleteFolder', { requestId: 'd1', folderId: p.id, expectedVersion: 1 });
        expect(last(a.node, 'alice', 'document-folders:result')).toMatchObject({ ok: false, code: 'not_empty' });
        await svcA.handleAction('alice', 'deleteFolder', { requestId: 'd2', folderId: c.id, expectedVersion: 1 });
        expect(last(a.node, 'alice', 'document-folders:result')).toMatchObject({ ok: true, folderId: c.id });
    });

    it('every subscribe answers with the whole picture — a remount (unsubscribe, subscribe) and a repeat subscribe on the same socket both get a list', async () => {
        const { svcA, a } = setup();
        const lists = () => (a.node.inbox.get('alice') ?? []).filter((m: Rec) => m.type === 'document-folders:list');
        await svcA.handleAction('alice', 'subscribe', { requestId: 's1' });
        await svcA.handleAction('alice', 'unsubscribe', {});
        await svcA.handleAction('alice', 'subscribe', { requestId: 's2' });
        await svcA.handleAction('alice', 'subscribe', { requestId: 's3' });
        expect(lists().map((m: Rec) => m.requestId)).toEqual(['s1', 's2', 's3']);
        expect(a.node.subs.get(folderHubChannel('org1'))?.has('alice')).toBe(true);
    });

    it('a move on replica A reaches a subscriber on replica B as an id-only documentsMoved signal (R1.5)', async () => {
        const { svcA, svcB, a, b, last } = setup();
        await svcB.handleAction('bob2', 'subscribe', { requestId: 's' });
        expect(last(b.node, 'bob2', 'document-folders:list')).toBeTruthy();
        await mk(svcA, 'alice', 'Shared');
        const f = last(a.node, 'alice', 'document-folders:result').folder;
        const created = last(b.node, 'bob2', 'document-folders:event');
        expect(created).toMatchObject({ kind: 'folderUpserted', folderId: f.id, version: 1, channel: 'doc-folders:org1' });
        expect(created.folder).toBeUndefined();
        await svcA.handleAction('alice', 'moveDocuments', { requestId: 'mv', moves: [{ documentId: 'd2', folderId: f.id }] });
        const moved = last(b.node, 'bob2', 'document-folders:event');
        expect(moved).toMatchObject({ kind: 'documentsMoved', requestId: 'mv', actorId: 'alice', documentIds: ['d2'], versions: [1] });
        expect(moved.moves).toBeUndefined();
        // bob2 re-reads the named document on its own replica and gets the folder with its name.
        await svcB.handleAction('bob2', 'read', { requestId: 'r1', documentIds: moved.documentIds });
        const read = last(b.node, 'bob2', 'document-folders:read');
        expect(read).toMatchObject({ requestId: 'r1', documents: [{ documentId: 'd2', folderId: f.id, version: 1 }], folders: [{ id: f.id, name: 'Shared', count: 1, directCount: 1 }], hiddenFolderIds: [] });
        // Another org's subscriber hears nothing.
        await svcB.handleAction('eve', 'subscribe', {});
        await svcA.handleAction('alice', 'renameFolder', { requestId: 'rn', folderId: f.id, name: 'Shared 2', expectedVersion: 1 });
        expect(last(b.node, 'eve', 'document-folders:event')).toBeUndefined();
    });

    it('a folder name never reaches an org member who cannot see the folder — not in the signal, not in the re-read (R1.5)', async () => {
        const { svcA, svcB, a, b, last } = setup();
        await svcB.handleAction('alice', 'subscribe', { requestId: 's' });
        const aliceInbox = () => JSON.stringify(b.node.inbox.get('alice') ?? []);
        // bob files the one document alice cannot read into a new folder, then renames it.
        await mk(svcA, 'bob', 'Bob secret docs', null, 'c1');
        const fid = last(a.node, 'bob', 'document-folders:result').folder.id;
        await svcA.handleAction('bob', 'moveDocuments', { requestId: 'm', moves: [{ documentId: 'secret', folderId: fid }] });
        await svcA.handleAction('bob', 'renameFolder', { requestId: 'rn', folderId: fid, name: 'Bob layoffs', expectedVersion: 1 });
        const signals = (b.node.inbox.get('alice') ?? []).filter((m: Rec) => m.type === 'document-folders:event');
        expect(signals.map((m: Rec) => m.kind)).toEqual(['folderUpserted', 'documentsMoved', 'folderUpserted']);
        // alice's client re-reads everything the signals named.
        await svcB.handleAction('alice', 'read', { requestId: 'r', folderIds: [fid], documentIds: ['secret'] });
        expect(last(b.node, 'alice', 'document-folders:read')).toMatchObject({ folders: [], documents: [], hiddenFolderIds: [fid] });
        expect(aliceInbox()).not.toContain('Bob secret docs');
        expect(aliceInbox()).not.toContain('Bob layoffs');
        // bob (who can see it) re-reads the same ids and gets the name.
        await svcA.handleAction('bob', 'read', { requestId: 'rb', folderIds: [fid] });
        expect(last(a.node, 'bob', 'document-folders:read').folders).toMatchObject([{ id: fid, name: 'Bob layoffs', count: 1 }]);
    });

    it('re-reading a moved folder returns its new visible ancestors and hides an old parent the viewer no longer has a reason to see', async () => {
        const { svcA, a, last } = setup();
        await mk(svcA, 'bob', 'Old parent');
        const oldP = last(a.node, 'bob', 'document-folders:result').folder.id;
        await mk(svcA, 'bob', 'New parent', null, 'np');
        const newP = last(a.node, 'bob', 'document-folders:result').folder.id;
        await mk(svcA, 'bob', 'Child', oldP, 'ch');
        const child = last(a.node, 'bob', 'document-folders:result').folder.id;
        await svcA.handleAction('bob', 'moveDocuments', { requestId: 'm', moves: [{ documentId: 'd1', folderId: child }] });
        await svcA.handleAction('bob', 'moveFolder', { requestId: 'mf', folderId: child, parentFolderId: newP, expectedVersion: 1 });
        // alice sees Child only through d1; her client names Child and the parent chain it knew.
        await svcA.handleAction('alice', 'read', { requestId: 'r', folderIds: [child, oldP] });
        const read = last(a.node, 'alice', 'document-folders:read');
        expect(read.folders.map((f: Rec) => f.name).sort()).toEqual(['Child', 'New parent']);
        expect(read.hiddenFolderIds).toEqual([oldP]);
    });

    it('trash is soft: counts drop, the placement keeps its folder, restore puts it back, and other replicas are signalled', async () => {
        const { svcA, svcB, a, b, store, last } = setup();
        await mk(svcA, 'alice', 'Specs');
        const f = last(a.node, 'alice', 'document-folders:result').folder.id;
        await svcA.handleAction('alice', 'moveDocuments', { requestId: 'm', moves: [{ documentId: 'd1', folderId: f, position: 7 }, { documentId: 'd2', folderId: f }] });
        await svcB.handleAction('bob2', 'subscribe', { requestId: 's' });

        await svcA.handleAction('alice', 'trashDocuments', { requestId: 't1', documentIds: ['d1', 'd4'] });
        const r = last(a.node, 'alice', 'document-folders:result');
        expect(r).toMatchObject({ ok: true, action: 'trashDocuments' });
        expect(r.placements[0]).toMatchObject({ documentId: 'd1', folderId: f, position: 7, trashedBy: 'alice' });
        expect(typeof r.placements[0].trashedAt).toBe('string');
        const signal = last(b.node, 'bob2', 'document-folders:event');
        expect(signal).toMatchObject({ kind: 'documentsMoved', documentIds: ['d1', 'd4'] });

        await svcA.handleAction('alice', 'list', {});
        const list = last(a.node, 'alice', 'document-folders:list');
        expect(list.folders.find((x: Rec) => x.id === f)).toMatchObject({ count: 1, directCount: 1 });
        expect(list.unfiledCount).toBe(2); // d3 + readonly; d4 is trashed
        expect(list.totalCount).toBe(3);
        expect(list.trashedCount).toBe(2);
        expect(list.documents.find((d: Rec) => d.documentId === 'd4')).toMatchObject({ folderId: null, trashedBy: 'alice' });

        // The re-read another viewer makes carries the trash state too.
        await svcB.handleAction('bob2', 'read', { requestId: 'rd', documentIds: ['d1'] });
        expect(last(b.node, 'bob2', 'document-folders:read').documents[0]).toMatchObject({ documentId: 'd1', trashedBy: 'alice' });

        // Trashing again is a no-op success (no version bump).
        const v = (await store.getPlacement('org1', 'd1'))!.version;
        await svcA.handleAction('alice', 'trashDocuments', { requestId: 't2', documentIds: ['d1'] });
        expect(last(a.node, 'alice', 'document-folders:result')).toMatchObject({ ok: true });
        expect((await store.getPlacement('org1', 'd1'))!.version).toBe(v);

        await svcA.handleAction('alice', 'restoreDocuments', { requestId: 'u1', documentIds: ['d1'] });
        const restored = last(a.node, 'alice', 'document-folders:result');
        expect(restored).toMatchObject({ ok: true, action: 'restoreDocuments' });
        expect(restored.placements[0]).toMatchObject({ documentId: 'd1', folderId: f, position: 7 });
        expect(restored.placements[0].trashedAt).toBeUndefined();
        await svcA.handleAction('alice', 'list', {});
        expect(last(a.node, 'alice', 'document-folders:list').folders.find((x: Rec) => x.id === f)).toMatchObject({ count: 2, directCount: 2 });
    });

    it('trash and restore need edit rights; unknown documents and bad input are refused', async () => {
        const { svcA, a, last } = setup();
        await svcA.handleAction('alice', 'trashDocuments', { requestId: 't', documentIds: ['readonly', 'nope', 'd1'] });
        const r = last(a.node, 'alice', 'document-folders:result');
        expect(r).toMatchObject({ ok: false, code: 'forbidden' });
        expect(r.results.map((x: Rec) => [x.documentId, x.ok, x.code])).toEqual([['readonly', false, 'forbidden'], ['nope', false, 'not_found'], ['d1', true, undefined]]);
        await svcA.handleAction('alice', 'restoreDocuments', { requestId: 'u', documentIds: [] });
        expect(last(a.node, 'alice', 'document-folders:result')).toMatchObject({ ok: false, code: 'invalid' });
    });

    it('a folder holding only trashed documents can be deleted; restoring then lands the document in Unfiled', async () => {
        const { svcA, a, last } = setup();
        await mk(svcA, 'alice', 'Old');
        const f = last(a.node, 'alice', 'document-folders:result').folder;
        await svcA.handleAction('alice', 'moveDocuments', { requestId: 'm', moves: [{ documentId: 'd3', folderId: f.id }] });
        await svcA.handleAction('alice', 'trashDocuments', { requestId: 't', documentIds: ['d3'] });
        await svcA.handleAction('alice', 'deleteFolder', { requestId: 'del', folderId: f.id, expectedVersion: f.version });
        expect(last(a.node, 'alice', 'document-folders:result')).toMatchObject({ ok: true, action: 'deleteFolder' });
        await svcA.handleAction('alice', 'restoreDocuments', { requestId: 'u', documentIds: ['d3'] });
        await svcA.handleAction('alice', 'list', {});
        expect(last(a.node, 'alice', 'document-folders:list').documents.find((d: Rec) => d.documentId === 'd3')).toMatchObject({ folderId: null });
    });

    it('requires a verified user and a request id on mutations', async () => {
        const { svcA, a, last } = setup();
        await svcA.handleAction('nobody', 'list', {});
        expect(last(a.node, 'nobody', 'document-folders:result')).toMatchObject({ ok: false, code: 'unauthenticated' });
        await svcA.handleAction('alice', 'createFolder', { name: 'x' });
        expect(last(a.node, 'alice', 'document-folders:result')).toMatchObject({ ok: false, code: 'invalid' });
    });
});
