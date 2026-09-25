// realtime-fanout/document-folders/DocumentFolderService.ts
/**
 * `document-folders` — folders for documents over the socket
 * (docs/design/documents-folders/REQUIREMENTS.md R1).
 *
 * The records live in the document metadata store (`metadataStore.folders`,
 * see DdbDocumentFolders); this service is the socket surface over it, the
 * authorization, the derived counts and the live fan-out.
 *
 * ## Frames
 *
 * Inbound `{ service: 'document-folders', action, requestId, ... }`:
 *   subscribe / list                      → `document-folders:list`
 *   unsubscribe
 *   createFolder  { name, parentFolderId?, position? }
 *   renameFolder  { folderId, name, expectedVersion }
 *   moveFolder    { folderId, parentFolderId, position?, expectedVersion }
 *   deleteFolder  { folderId, expectedVersion }            (empty folders only)
 *   moveDocuments { moves: [{ documentId, folderId|null, position?, expectedVersion? }] }
 *   trashDocuments   { documentIds }   (≤100; soft delete — nothing is removed)
 *   restoreDocuments { documentIds }   (≤100; back to the folder/position it had)
 * Each mutation is answered with `document-folders:result`
 *   `{ requestId, action, ok: true, folder?, placements?, replay? }`
 *   `{ requestId, action, ok: false, code, message, current?, results? }`
 * (trash/restore answer like moveDocuments: `placements` + per-document
 * `results`, and signal `documentsMoved`).
 *
 * A placement on the wire (`list`, `read`, results) is `{ documentId,
 * folderId, position, version, trashedAt?, trashedBy? }` — `trashedAt` an ISO
 * string while the document is in the trash. Trashed documents are listed (so
 * the Trash view can show them) but counted nowhere: `count`, `directCount`,
 * `unfiledCount` and `totalCount` exclude them; `trashedCount` counts them.
 * and, when something changed, signalled on the org hub channel
 * `doc-folders:<orgId>` as `document-folders:event` — `folderUpserted
 * {folderId, version}`, `folderDeleted {folderId}` or `documentsMoved
 * {documentIds, versions}` — so every open explorer on every replica hears it
 * (R1.5). The channel is not owner-routed; the router's Redis fan-out carries
 * it across pods.
 *
 * The signal carries ids and versions only — never a folder name or a
 * placement — because every org member is subscribed, including people who
 * may not see the folder. Each client answers a signal by re-reading the
 * named ids through its own socket:
 *   read { folderIds?, documentIds? }  (≤200 each)
 * answered with `document-folders:read` `{ requestId, folders, hiddenFolderIds,
 * documents }`, computed per viewer exactly like `list` (same visibility
 * rule, same counts), on whichever pod holds the socket. The store reads are
 * consistent, so a re-read after a signal from another replica sees the write.
 *
 * ## Access (R1.5)
 *
 * A document is visible when the document policy allows `read` on
 * `doc:<id>`; moving it needs `update` (edit rights). A folder is visible when
 * a visible document sits in it or under it, or the viewer created it (and a
 * visible folder's ancestors are shown so the tree is whole). Renaming,
 * re-parenting and deleting need the folder to be visible to the actor.
 *
 * ## Counts (R1.3)
 *
 * Derived here from the store on every list, per viewer (visible documents
 * only), including nested folders: `count` is the subtree, `directCount` the
 * folder's own documents. Between lists the client keeps them current from
 * `documentsMoved` events and the existing `documentCreated`/`documentDeleted`
 * broadcasts — no polling.
 */

import { createHash } from 'crypto';
import type { DdbDocumentFolders, DocumentPlacement, FolderRecord } from '../crdt/adapters/DdbDocumentFolders';

export type FolderAuthorize = (clientId: string, channel: string, action: 'read' | 'update') => Promise<boolean>;

export interface DocumentFolderServiceOpts {
    messageRouter: {
        sendToClient(clientId: string, message: any): any;
        sendToChannel(channel: string, message: any, excludeClientId?: string | null): Promise<any>;
        subscribeToChannel(clientId: string, channel: string): Promise<any>;
        unsubscribeFromChannel(clientId: string, channel: string): Promise<any>;
        getClientData(clientId: string): any;
    };
    metadataStore: {
        listDocuments(): Promise<Array<{ documentId: string }>>;
        folders?: DdbDocumentFolders;
    };
    authorize: FolderAuthorize;
    logger?: any;
    metricsCollector?: any;
}

export interface FolderWire {
    id: string;
    name: string;
    parentFolderId: string | null;
    position: number;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
    version: number;
}

export interface FolderListWire extends FolderWire {
    /** Visible documents in this folder and every folder under it. */
    count: number;
    /** Visible documents directly in this folder. */
    directCount: number;
}

export interface PlacementWire {
    documentId: string;
    folderId: string | null;
    position: number;
    version: number;
    /** ISO time the document was put in the trash; absent when it is not trashed. */
    trashedAt?: string;
    trashedBy?: string;
}

const NAME_MAX = 120;
const MAX_MOVES = 100;
const MAX_READ_IDS = 200;
const IDEMPOTENCY_MAX = 2000;
const IDEMPOTENCY_TTL_MS = 10 * 60_000;

export function folderHubChannel(orgId: string): string {
    return `doc-folders:${orgId}`;
}

export function toFolderWire(f: FolderRecord): FolderWire {
    return {
        id: f.id, name: f.name, parentFolderId: f.parentFolderId, position: f.position, createdBy: f.createdBy,
        createdAt: new Date(f.createdAt).toISOString(), updatedAt: new Date(f.updatedAt).toISOString(), version: f.version,
    };
}

function toPlacementWire(p: DocumentPlacement): PlacementWire {
    return { documentId: p.documentId, folderId: p.folderId, position: p.position, version: p.version, ...trashWire(p) };
}

function trashWire(p: DocumentPlacement | undefined): Pick<PlacementWire, 'trashedAt' | 'trashedBy'> {
    if (!p || typeof p.trashedAt !== 'number') return {};
    return { trashedAt: new Date(p.trashedAt).toISOString(), ...(p.trashedBy ? { trashedBy: p.trashedBy } : {}) };
}

class FolderError extends Error {
    constructor(readonly code: string, message: string, readonly current?: unknown) { super(message); }
}

interface Actor { clientId: string; userId: string; orgId: string }

/** What one viewer can see of one org's folders — the list and every auth decision derive from this. */
interface View {
    folders: Map<string, FolderRecord>;
    visibleFolders: Set<string>;
    /** Visible documents → their placement (folderId null = Unfiled). */
    placements: Map<string, PlacementWire>;
    /** Every placement, including documents the viewer cannot see (emptiness checks). */
    allPlacements: DocumentPlacement[];
    existing: Set<string>;
    count: Map<string, number>;
    directCount: Map<string, number>;
    unfiledCount: number;
    /** Visible documents in the trash (listed, counted nowhere else). */
    trashedCount: number;
}

export class DocumentFolderService {
    private readonly router: DocumentFolderServiceOpts['messageRouter'];
    private readonly metadataStore: DocumentFolderServiceOpts['metadataStore'];
    private readonly authorize: FolderAuthorize;
    private readonly logger: any;
    readonly metricsCollector: any;
    private readonly subscribed = new Map<string, string>();
    private readonly replies = new Map<string, { at: number; frame: any }>();

    constructor(opts: DocumentFolderServiceOpts) {
        this.router = opts.messageRouter;
        this.metadataStore = opts.metadataStore;
        this.authorize = opts.authorize;
        this.logger = opts.logger ?? console;
        this.metricsCollector = opts.metricsCollector;
    }

    get messageRouter() { return this.router; }

    sendError(clientId: string, message: string, code = 'DOCUMENT_FOLDERS_ERROR'): void {
        this.router.sendToClient(clientId, { type: 'error', service: 'document-folders', code, message });
    }

    async handleAction(clientId: string, action: string, data: any): Promise<void> {
        const requestId = typeof data?.requestId === 'string' && data.requestId ? data.requestId.slice(0, 128) : undefined;
        const actor = this.actorOf(clientId);
        if (!actor) { this.reply(clientId, { type: 'document-folders:result', requestId, action, ok: false, code: 'unauthenticated', message: 'A verified user is required' }); return; }
        const store = this.metadataStore.folders;
        if (!store) { this.reply(clientId, { type: 'document-folders:result', requestId, action, ok: false, code: 'unavailable', message: 'Folders are not configured on this gateway' }); return; }

        switch (action) {
            case 'subscribe': {
                const channel = folderHubChannel(actor.orgId);
                await this.router.subscribeToChannel(clientId, channel);
                this.subscribed.set(clientId, channel);
                await this.sendList(actor, requestId);
                return;
            }
            case 'unsubscribe': {
                const channel = this.subscribed.get(clientId);
                if (channel) { this.subscribed.delete(clientId); await this.router.unsubscribeFromChannel(clientId, channel); }
                return;
            }
            case 'list':
                await this.sendList(actor, requestId);
                return;
            case 'read':
                await this.sendRead(actor, requestId, data);
                return;
            case 'createFolder': case 'renameFolder': case 'moveFolder': case 'deleteFolder': case 'moveDocuments':
            case 'trashDocuments': case 'restoreDocuments':
                break;
            default:
                this.sendError(clientId, `Unknown document-folders action: ${action}`, 'UNKNOWN_ACTION');
                return;
        }

        if (!requestId) { this.reply(clientId, { type: 'document-folders:result', action, ok: false, code: 'invalid', message: 'requestId is required' }); return; }
        const cacheKey = `${actor.orgId}|${actor.userId}|${requestId}`;
        const cached = this.cachedReply(cacheKey);
        if (cached) { this.reply(clientId, { ...cached, replay: true }); return; }

        let frame: any;
        try {
            frame = await this.mutate(actor, store, action, requestId, data);
        } catch (err: any) {
            if (err instanceof FolderError) {
                frame = { type: 'document-folders:result', requestId, action, ok: false, code: err.code, message: err.message, ...(err.current !== undefined ? { current: err.current } : {}) };
            } else {
                this.logger.error?.(`document-folders ${action} failed: ${err?.message ?? err}`);
                frame = { type: 'document-folders:result', requestId, action, ok: false, code: 'internal', message: 'Folder change failed' };
                this.reply(clientId, frame);
                return; // not cached: a retry may succeed
            }
        }
        this.rememberReply(cacheKey, frame);
        this.reply(clientId, frame);
    }

    async onClientDisconnect(clientId: string): Promise<void> {
        const channel = this.subscribed.get(clientId);
        if (!channel) return;
        this.subscribed.delete(clientId);
        try { await this.router.unsubscribeFromChannel(clientId, channel); } catch { /* the router drops a closed socket's channels itself */ }
    }

    // ------------------------------------------------------------------

    private actorOf(clientId: string): Actor | null {
        const ctx = this.router.getClientData(clientId)?.userContext;
        if (!ctx?.userId) return null;
        const orgId = typeof ctx.orgId === 'string' && ctx.orgId ? ctx.orgId : 'default';
        return { clientId, userId: String(ctx.userId), orgId };
    }

    private reply(clientId: string, frame: any): void {
        this.router.sendToClient(clientId, frame);
    }

    private cachedReply(key: string): any | null {
        const hit = this.replies.get(key);
        if (!hit) return null;
        if (Date.now() - hit.at > IDEMPOTENCY_TTL_MS) { this.replies.delete(key); return null; }
        return hit.frame;
    }

    private rememberReply(key: string, frame: any): void {
        this.replies.set(key, { at: Date.now(), frame });
        while (this.replies.size > IDEMPOTENCY_MAX) this.replies.delete(this.replies.keys().next().value as string);
    }

    private async publish(actor: Actor, requestId: string, event: Record<string, unknown>): Promise<void> {
        const channel = folderHubChannel(actor.orgId);
        try {
            await this.router.sendToChannel(channel, {
                type: 'document-folders:event', channel, orgId: actor.orgId, requestId, actorId: actor.userId, at: new Date().toISOString(), ...event,
            });
        } catch (err: any) {
            // The write is durable; a missed event heals on the next list.
            this.logger.warn?.(`document-folders publish failed on ${channel}: ${err?.message ?? err}`);
        }
    }

    async buildView(actor: Actor, store: DdbDocumentFolders): Promise<View> {
        const [docs, org] = await Promise.all([this.metadataStore.listDocuments(), store.listOrg(actor.orgId)]);
        const existing = new Set(docs.map((d) => d.documentId));
        const readable = await Promise.all(docs.map(async (d) => (await this.authorize(actor.clientId, `doc:${d.documentId}`, 'read').catch(() => false)) ? d.documentId : null));
        const folders = new Map(org.folders.map((f) => [f.id, f]));
        const placementByDoc = new Map(org.placements.map((p) => [p.documentId, p]));
        const placements = new Map<string, PlacementWire>();
        const count = new Map<string, number>();
        const directCount = new Map<string, number>();
        let unfiledCount = 0;
        let trashedCount = 0;
        for (const documentId of readable) {
            if (!documentId) continue;
            const p = placementByDoc.get(documentId);
            // A placement pointing at a folder that no longer exists reads as Unfiled.
            const folderId = p?.folderId && folders.has(p.folderId) ? p.folderId : null;
            placements.set(documentId, { documentId, folderId, position: p?.position ?? 0, version: p?.version ?? 0, ...trashWire(p) });
            // Trashed: listed, counted nowhere (and it does not make its folder visible).
            if (typeof p?.trashedAt === 'number') { trashedCount++; continue; }
            if (!folderId) { unfiledCount++; continue; }
            directCount.set(folderId, (directCount.get(folderId) ?? 0) + 1);
            for (const id of ancestry(folders, folderId)) count.set(id, (count.get(id) ?? 0) + 1);
        }
        const visibleFolders = new Set<string>();
        for (const f of folders.values()) {
            if ((count.get(f.id) ?? 0) > 0 || f.createdBy === actor.userId) {
                for (const id of ancestry(folders, f.id)) visibleFolders.add(id);
            }
        }
        return { folders, visibleFolders, placements, allPlacements: org.placements, existing, count, directCount, unfiledCount, trashedCount };
    }

    private async sendList(actor: Actor, requestId?: string): Promise<void> {
        const store = this.metadataStore.folders!;
        try {
            const view = await this.buildView(actor, store);
            const folders: FolderListWire[] = [...view.visibleFolders].map((id) => {
                const f = view.folders.get(id)!;
                return { ...toFolderWire(f), count: view.count.get(id) ?? 0, directCount: view.directCount.get(id) ?? 0 };
            }).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
            this.reply(actor.clientId, {
                type: 'document-folders:list', requestId, orgId: actor.orgId, channel: folderHubChannel(actor.orgId),
                folders, documents: [...view.placements.values()], unfiledCount: view.unfiledCount, totalCount: view.placements.size - view.trashedCount, trashedCount: view.trashedCount,
            });
        } catch (err: any) {
            this.logger.error?.(`document-folders list failed: ${err?.message ?? err}`);
            this.reply(actor.clientId, { type: 'document-folders:result', requestId, action: 'list', ok: false, code: 'internal', message: 'Folders could not be read' });
        }
    }

    /**
     * Re-read of the ids a signal named, per viewer: the named folders (and
     * the folders the named visible documents now sit in, plus every visible
     * ancestor) that this viewer may see, with counts; the named folders it
     * may not see (or that are gone) as bare ids in `hiddenFolderIds`; and the
     * placements of the named documents it can read. Nothing about a folder
     * the viewer cannot see leaves the pod.
     */
    private async sendRead(actor: Actor, requestId: string | undefined, data: any): Promise<void> {
        const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x).slice(0, MAX_READ_IDS) : []);
        const folderIds = [...new Set(ids(data?.folderIds))];
        const documentIds = [...new Set(ids(data?.documentIds))];
        const store = this.metadataStore.folders!;
        try {
            const view = await this.buildView(actor, store);
            const documents = documentIds.map((id) => view.placements.get(id)).filter((p): p is PlacementWire => !!p);
            const affected = new Set<string>(folderIds);
            for (const p of documents) if (p.folderId) affected.add(p.folderId);
            const shown = new Set<string>();
            const hiddenFolderIds: string[] = [];
            for (const id of affected) {
                if (!view.visibleFolders.has(id)) { hiddenFolderIds.push(id); continue; }
                for (const a of ancestry(view.folders, id)) shown.add(a);
            }
            const folders: FolderListWire[] = [...shown].map((id) => ({ ...toFolderWire(view.folders.get(id)!), count: view.count.get(id) ?? 0, directCount: view.directCount.get(id) ?? 0 }));
            this.reply(actor.clientId, { type: 'document-folders:read', requestId, orgId: actor.orgId, folders, hiddenFolderIds, documents });
        } catch (err: any) {
            this.logger.error?.(`document-folders read failed: ${err?.message ?? err}`);
            this.reply(actor.clientId, { type: 'document-folders:result', requestId, action: 'read', ok: false, code: 'internal', message: 'Folders could not be read' });
        }
    }

    private async mutate(actor: Actor, store: DdbDocumentFolders, action: string, requestId: string, data: any): Promise<any> {
        const base = { type: 'document-folders:result', requestId, action };
        switch (action) {
            case 'createFolder': {
                const name = validName(data?.name);
                const view = await this.buildView(actor, store);
                const parentFolderId = data?.parentFolderId ?? null;
                if (parentFolderId !== null) this.requireVisibleFolder(view, parentFolderId);
                const siblings = [...view.folders.values()].filter((f) => f.parentFolderId === parentFolderId);
                const position = finiteOr(data?.position, siblings.reduce((m, f) => Math.max(m, f.position), 0) + 1);
                const now = Date.now();
                // Derived from the request, so a retry on any replica targets the same item.
                const id = 'fld_' + createHash('sha256').update(`${actor.orgId}|${actor.userId}|${requestId}`).digest('hex').slice(0, 24);
                const out = await store.createFolder({ id, orgId: actor.orgId, name, parentFolderId, position, createdBy: actor.userId, createdAt: now, updatedAt: now }, requestId);
                if (!out.ok) throw new FolderError('conflict', 'A folder with this id already exists', out.current ? toFolderWire(out.current) : undefined);
                await this.publish(actor, requestId, { kind: 'folderUpserted', folderId: out.value.id, version: out.value.version });
                return { ...base, ok: true, folder: toFolderWire(out.value), ...(out.replay ? { replay: true } : {}) };
            }
            case 'renameFolder':
            case 'moveFolder': {
                const folderId = requireString(data?.folderId, 'folderId');
                const expectedVersion = requireVersion(data?.expectedVersion);
                const view = await this.buildView(actor, store);
                this.requireVisibleFolder(view, folderId);
                const patch: { name?: string; parentFolderId?: string | null; position?: number } = {};
                if (action === 'renameFolder') patch.name = validName(data?.name);
                else {
                    const parentFolderId = data?.parentFolderId ?? null;
                    if (parentFolderId !== null) {
                        this.requireVisibleFolder(view, parentFolderId);
                        if (ancestry(view.folders, parentFolderId).includes(folderId)) throw new FolderError('invalid', 'A folder cannot move inside itself');
                    }
                    patch.parentFolderId = parentFolderId;
                    if (data?.position !== undefined) patch.position = finiteOr(data.position, NaN);
                    if (patch.position !== undefined && !Number.isFinite(patch.position)) throw new FolderError('invalid', 'position must be a finite number');
                }
                const out = await store.updateFolder(actor.orgId, folderId, patch, expectedVersion, requestId);
                if (!out.ok) throw new FolderError(out.code, out.code === 'not_found' ? 'Folder not found' : 'The folder changed since you saw it', out.current ? toFolderWire(out.current) : undefined);
                await this.publish(actor, requestId, { kind: 'folderUpserted', folderId: out.value.id, version: out.value.version });
                return { ...base, ok: true, folder: toFolderWire(out.value), ...(out.replay ? { replay: true } : {}) };
            }
            case 'deleteFolder': {
                const folderId = requireString(data?.folderId, 'folderId');
                const expectedVersion = requireVersion(data?.expectedVersion);
                const view = await this.buildView(actor, store);
                if (!view.folders.has(folderId)) {
                    // Already gone: a retry of a delete that landed.
                    return { ...base, ok: true, folderId, replay: true };
                }
                this.requireVisibleFolder(view, folderId);
                const hasChild = [...view.folders.values()].some((f) => f.parentFolderId === folderId);
                // A trashed document does not keep its folder alive; restoring it after the folder is gone lands it in Unfiled.
                const hasDocs = view.allPlacements.some((p) => p.folderId === folderId && view.existing.has(p.documentId) && typeof p.trashedAt !== 'number');
                if (hasChild || hasDocs) throw new FolderError('not_empty', 'Only an empty folder can be deleted');
                const out = await store.deleteFolder(actor.orgId, folderId, expectedVersion);
                if (!out.ok) throw new FolderError('conflict', 'The folder changed since you saw it', view.folders.get(folderId) ? toFolderWire(view.folders.get(folderId)!) : undefined);
                await this.publish(actor, requestId, { kind: 'folderDeleted', folderId });
                return { ...base, ok: true, folderId, ...(out.replay ? { replay: true } : {}) };
            }
            case 'moveDocuments': {
                const moves = Array.isArray(data?.moves) ? data.moves : null;
                if (!moves || moves.length === 0 || moves.length > MAX_MOVES) throw new FolderError('invalid', `moves must hold 1–${MAX_MOVES} entries`);
                const view = await this.buildView(actor, store);
                const results: any[] = [];
                const moved: any[] = [];
                for (const [i, m] of moves.entries()) {
                    const documentId = typeof m?.documentId === 'string' ? m.documentId : '';
                    const folderId: string | null = m?.folderId ?? null;
                    const itemRid = `${requestId}:${i}:${documentId}`;
                    try {
                        if (!documentId || !view.existing.has(documentId)) throw new FolderError('not_found', 'Document not found');
                        if (!await this.authorize(actor.clientId, `doc:${documentId}`, 'update').catch(() => false)) throw new FolderError('forbidden', 'Moving a document needs edit rights on it');
                        if (folderId !== null && !view.folders.has(folderId)) throw new FolderError('not_found', 'Folder not found');
                        const before = view.placements.get(documentId);
                        const expected = m?.expectedVersion === undefined ? (before?.version ?? 0) : requireVersion(m.expectedVersion);
                        const siblings = [...view.placements.values()].filter((p) => p.folderId === folderId && p.documentId !== documentId);
                        const position = finiteOr(m?.position, siblings.reduce((mx, p) => Math.max(mx, p.position), 0) + 1);
                        const out = await store.placeDocument(actor.orgId, documentId, { folderId, position }, expected, itemRid, actor.userId);
                        if (!out.ok) throw new FolderError('conflict', 'The document was moved by someone else', out.current ? toPlacementWire(out.current) : { documentId, folderId: null, position: 0, version: 0 });
                        const placement = toPlacementWire(out.value);
                        results.push({ documentId, ok: true, placement, ...(out.replay ? { replay: true } : {}) });
                        moved.push({ documentId, version: placement.version });
                    } catch (err: any) {
                        if (!(err instanceof FolderError)) throw err;
                        results.push({ documentId, ok: false, code: err.code, message: err.message, ...(err.current !== undefined ? { current: err.current } : {}) });
                    }
                }
                // Ids and versions only: which folder a document went to is read back per viewer.
                if (moved.length) await this.publish(actor, requestId, { kind: 'documentsMoved', documentIds: moved.map((m) => m.documentId), versions: moved.map((m) => m.version) });
                const ok = results.every((r) => r.ok);
                return ok
                    ? { ...base, ok: true, placements: results.map((r) => r.placement), results }
                    : { ...base, ok: false, code: results.find((r) => !r.ok)?.code ?? 'conflict', message: 'Some documents were not moved', results };
            }
            case 'trashDocuments':
            case 'restoreDocuments': {
                const trashed = action === 'trashDocuments';
                const ids = Array.isArray(data?.documentIds) ? data.documentIds : null;
                if (!ids || ids.length === 0 || ids.length > MAX_MOVES) throw new FolderError('invalid', `documentIds must hold 1–${MAX_MOVES} entries`);
                const view = await this.buildView(actor, store);
                const results: any[] = [];
                const changed: Array<{ documentId: string; version: number }> = [];
                for (const [i, raw] of ids.entries()) {
                    const documentId = typeof raw === 'string' ? raw : '';
                    const itemRid = `${requestId}:${i}:${documentId}`;
                    try {
                        if (!documentId || !view.existing.has(documentId)) throw new FolderError('not_found', 'Document not found');
                        if (!await this.authorize(actor.clientId, `doc:${documentId}`, 'update').catch(() => false)) {
                            throw new FolderError('forbidden', `${trashed ? 'Trashing' : 'Restoring'} a document needs edit rights on it`);
                        }
                        const before = view.placements.get(documentId);
                        // Already where it was asked to be: nothing to write, nothing to signal.
                        if (before && (before.trashedAt !== undefined) === trashed) { results.push({ documentId, ok: true, placement: before }); continue; }
                        const out = await store.setTrashed(actor.orgId, documentId, trashed, itemRid, actor.userId);
                        if (!out.ok) throw new FolderError(out.code, 'Document not found');
                        const placement = toPlacementWire(out.value);
                        results.push({ documentId, ok: true, placement, ...(out.replay ? { replay: true } : {}) });
                        changed.push({ documentId, version: placement.version });
                    } catch (err: any) {
                        if (!(err instanceof FolderError)) throw err;
                        results.push({ documentId, ok: false, code: err.code, message: err.message });
                    }
                }
                if (changed.length) await this.publish(actor, requestId, { kind: 'documentsMoved', documentIds: changed.map((c) => c.documentId), versions: changed.map((c) => c.version) });
                const ok = results.every((r) => r.ok);
                return ok
                    ? { ...base, ok: true, placements: results.map((r) => r.placement), results }
                    : { ...base, ok: false, code: results.find((r) => !r.ok)?.code ?? 'internal', message: `Some documents were not ${trashed ? 'trashed' : 'restored'}`, results };
            }
        }
        throw new FolderError('invalid', `Unknown action ${action}`);
    }

    private requireVisibleFolder(view: View, folderId: unknown): void {
        if (typeof folderId !== 'string' || !view.folders.has(folderId)) throw new FolderError('not_found', 'Folder not found');
        if (!view.visibleFolders.has(folderId)) throw new FolderError('forbidden', 'Folder not found');
    }
}

/** The folder and every ancestor, cycle-safe. */
function ancestry(folders: Map<string, FolderRecord>, folderId: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    let cur: string | null = folderId;
    while (cur && folders.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        out.push(cur);
        cur = folders.get(cur)!.parentFolderId;
    }
    return out;
}

function validName(raw: unknown): string {
    const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > NAME_MAX) throw new FolderError('invalid', `A folder name is 1–${NAME_MAX} characters`);
    return name;
}

function requireString(v: unknown, field: string): string {
    if (typeof v !== 'string' || !v) throw new FolderError('invalid', `${field} is required`);
    return v;
}

function requireVersion(v: unknown): number {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new FolderError('invalid', 'expectedVersion must be a non-negative integer');
    return v;
}

function finiteOr(v: unknown, fallback: number): number {
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export const __test = { ancestry };
