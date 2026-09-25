// realtime-fanout/crdt/adapters/DdbMetadataStore.ts
/**
 * DynamoDB-backed implementation of `MetadataStore` from
 * `@connorhoehn/realtime-modules/server`.
 *
 * Wire format (preserved from gateway-origin DocumentMetadataService):
 *
 *   - Partition key: `documentId` (S)
 *   - `title`        (S)
 *   - `type`         (S, default 'custom')
 *   - `status`       (S, default 'draft')
 *   - `createdBy`    (S, default 'unknown')
 *   - `createdAt`    (S, ISO-8601)           — converted ms-epoch ↔ ISO at boundary
 *   - `updatedAt`    (S, ISO-8601)           — converted ms-epoch ↔ ISO at boundary
 *   - `icon`         (S, optional)           — NOT carried on the lifted contract
 *   - `description`  (S, optional)
 *
 * Cut 1 boundary decision: `MetadataStore.DocumentMeta` uses ms-epoch
 * `createdAt`/`updatedAt`, while the underlying DDB rows historically
 * carry ISO-8601 strings. This adapter does the conversion both ways so
 * old rows continue to read correctly and new writes go to the same shape
 * existing dashboards / other readers expect.
 *
 * Gateway-only fields kept in DDB but NOT in the lifted contract:
 *   - `icon`        (gateway-origin had per-type emoji icons)
 *   - `createdBy`   (gateway-origin tracked creator user id separately)
 *
 * These are written through with defaults so other in-tree code that
 * still scans the table (e.g. dashboards) keeps reading the same shape.
 * Going forward, that metadata layer should evolve through the lifted
 * contract; this adapter sketches the transition.
 */

import {
    PutItemCommand,
    GetItemCommand,
    DeleteItemCommand,
    ScanCommand,
    UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';
import type {
    DocumentMeta,
    MetadataStore,
} from '@connorhoehn/realtime-modules/server';
import { DdbDocumentFolders } from './DdbDocumentFolders';

export interface DdbMetadataStoreOpts {
    ddbClient: any;
    tableName: string;
    /**
     * The folders table (`crdt-document-folders`). When set, `folders` holds
     * folder records and each document's placement — see DdbDocumentFolders
     * for why that is a sibling table rather than attributes on this row.
     */
    foldersTableName?: string;
}

/** The attributes `_toDocumentMeta` reads — all a list needs. */
const LIST_FIELDS = ['documentId', 'title', 'status', 'description', 'type', 'createdBy', 'createdByName', 'channel', 'parentId', 'position', 'editors', 'createdAt', 'updatedAt'] as const;
const LIST_ATTRIBUTE_NAMES: Record<string, string> = Object.fromEntries(LIST_FIELDS.map((field, i) => [`#f${i}`, field]));
const LIST_PROJECTION = Object.keys(LIST_ATTRIBUTE_NAMES).join(', ');

/** `editors` as stored: a list of strings (L of S) or a string set (SS). */
function readEditors(item: any): string[] {
    const raw = item?.editors;
    if (!raw) return [];
    const values: unknown[] = Array.isArray(raw.L) ? raw.L.map((v: any) => v?.S) : Array.isArray(raw.SS) ? raw.SS : [];
    return values.filter((v): v is string => typeof v === 'string' && v.length > 0);
}

function editorsOf(meta: DocumentMeta): string[] {
    const list = (meta as DocumentMeta & { editors?: unknown }).editors;
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
}

export class DdbMetadataStore implements MetadataStore {
    private readonly ddbClient: any;
    private readonly tableName: string;
    /** Folder records + document placements (R1), sharing this store's client. */
    readonly folders?: DdbDocumentFolders;

    constructor(opts: DdbMetadataStoreOpts) {
        this.ddbClient = opts.ddbClient;
        this.tableName = opts.tableName;
        if (opts.foldersTableName) this.folders = new DdbDocumentFolders(opts.ddbClient, opts.foldersTableName);
    }

    async createDocumentIfAbsent(meta: DocumentMeta): Promise<boolean> {
        try { await this.writeDocument(meta, true); return true; }
        catch (error: any) { if (error?.name === 'ConditionalCheckFailedException') return false; throw error; }
    }

    async putDocument(meta: DocumentMeta): Promise<void> { await this.writeDocument(meta, false); }
    private async writeDocument(meta: DocumentMeta, onlyIfAbsent: boolean): Promise<void> {
        const item: Record<string, any> = {
            documentId: { S: meta.documentId },
            title: { S: meta.title || 'Untitled' },
            type: { S: meta.docType || 'custom' },
            status: { S: meta.status || 'draft' },
            // Gateway-origin column defaults preserved for downstream readers.
            createdBy: { S: meta.ownerId || 'unknown' },
            createdAt: { S: new Date(meta.createdAt).toISOString() },
            updatedAt: { S: new Date(meta.updatedAt).toISOString() },
        };
        if (meta.description) {
            item.description = { S: meta.description };
        }
        // NFR #80: the owner's display name, beside `createdBy`, so every
        // replica (and this one after a restart) can say "Owned by …".
        const ownerName = (meta as DocumentMeta & { ownerName?: string }).ownerName;
        if (typeof ownerName === 'string' && ownerName) {
            item.createdByName = { S: ownerName };
        }
        // The conversation this document belongs to. Written only when there
        // is one — a document created from the workspace has no channel, and
        // an empty-string attribute would read as "bound to nothing named
        // ''" on the way back out.
        if (meta.channel) {
            item.channel = { S: meta.channel };
        }
        // The explorer tree. A root is stored as the ABSENCE of `parentId`, not
        // as an empty string — DDB rejects an empty S in some positions and an
        // empty parent would read as "under the document named ''" anyway.
        if (typeof meta.parentId === 'string' && meta.parentId) {
            item.parentId = { S: meta.parentId };
        }
        if (typeof meta.position === 'number' && Number.isFinite(meta.position)) {
            item.position = { N: String(meta.position) };
        }
        // Who the document is shared with. This is a whole-row PutItem, so a
        // row that had `editors` and was written back without them (every
        // rename did) was silently un-shared. Written as a list of strings,
        // the shape the sharing writers and platform-api's access check use.
        const editors = editorsOf(meta);
        if (editors.length) {
            item.editors = { L: editors.map((S) => ({ S })) };
        }

        await this.ddbClient.send(new PutItemCommand({
            TableName: this.tableName,
            Item: item,
            ...(onlyIfAbsent ? { ConditionExpression: 'attribute_not_exists(documentId)' } : {}),
        }));
    }

    /**
     * Backfill-on-read (NFR #80): set `createdByName` on ONE row that lacks
     * it, only while the row still belongs to `ownerId`. A single-attribute
     * conditional update — no other attribute or row is rewritten, and
     * `updatedAt` is left alone so the document does not jump in lists.
     */
    async setOwnerNameIfAbsent(documentId: string, ownerId: string, ownerName: string): Promise<boolean> {
        try {
            await this.ddbClient.send(new UpdateItemCommand({
                TableName: this.tableName,
                Key: { documentId: { S: documentId } },
                UpdateExpression: 'SET #n = :n',
                ConditionExpression: 'attribute_exists(documentId) AND attribute_not_exists(#n) AND #o = :o',
                ExpressionAttributeNames: { '#n': 'createdByName', '#o': 'createdBy' },
                ExpressionAttributeValues: { ':n': { S: ownerName }, ':o': { S: ownerId } },
            }));
            return true;
        } catch (error: any) {
            if (error?.name === 'ConditionalCheckFailedException') return false;
            throw error;
        }
    }

    async getDocument(documentId: string): Promise<DocumentMeta | null> {
        const result = await this.ddbClient.send(new GetItemCommand({
            TableName: this.tableName,
            Key: { documentId: { S: documentId } },
        }));
        if (!result.Item) return null;
        return this._toDocumentMeta(result.Item);
    }

    async listDocuments(opts?: {
        ownerId?: string;
        docType?: string;
        channel?: string;
        limit?: number;
    }): Promise<DocumentMeta[]> {
        // Gateway origin used Scan; preserved here. A non-trivial filter
        // model could move to a GSI later — out of scope for the cutover.
        //
        // Every page, and only the listed fields. A presentation row carries
        // its head revision (spec + slide list) inline, so the table passed
        // DynamoDB's 1 MB Scan page at ~40 rows; reading one page silently
        // dropped the rest — live 2026-09-23 the owner of a new deck lost
        // its editor because the deck was on page 2 (40 of 47 listed). The
        // projection keeps each page to metadata (3.2 MB read → a few KB) so
        // listing never pays for deck bodies it throws away.
        const items: any[] = [];
        let startKey: Record<string, any> | undefined;
        do {
            const page: any = await this.ddbClient.send(new ScanCommand({
                TableName: this.tableName,
                ProjectionExpression: LIST_PROJECTION,
                ExpressionAttributeNames: LIST_ATTRIBUTE_NAMES,
                ...(startKey ? { ExclusiveStartKey: startKey } : {}),
            }));
            items.push(...(page?.Items || []));
            startKey = page?.LastEvaluatedKey;
        } while (startKey);
        let docs: DocumentMeta[] = items.map((item: any) => this._toDocumentMeta(item));

        if (opts?.ownerId !== undefined) {
            docs = docs.filter((d: DocumentMeta) => d.ownerId === opts.ownerId);
        }
        if (opts?.docType !== undefined) {
            docs = docs.filter((d: DocumentMeta) => d.docType === opts.docType);
        }
        if (opts?.channel !== undefined) {
            docs = docs.filter((d: DocumentMeta) => d.channel === opts.channel);
        }
        docs.sort((a: DocumentMeta, b: DocumentMeta) => b.updatedAt - a.updatedAt);
        if (opts?.limit !== undefined && opts.limit >= 0) {
            docs = docs.slice(0, opts.limit);
        }
        return docs;
    }

    async deleteDocument(documentId: string): Promise<void> {
        await this.ddbClient.send(new DeleteItemCommand({
            TableName: this.tableName,
            Key: { documentId: { S: documentId } },
        }));
    }

    private _toDocumentMeta(item: any): DocumentMeta {
        const createdAtIso = item.createdAt ? item.createdAt.S : new Date().toISOString();
        const updatedAtIso = item.updatedAt ? item.updatedAt.S : new Date().toISOString();
        return {
            documentId: item.documentId.S,
            title: item.title ? item.title.S : 'Untitled',
            status: item.status ? (item.status.S as 'draft' | 'published') : 'draft',
            description: item.description ? item.description.S : undefined,
            docType: item.type ? item.type.S : 'custom',
            ownerId: item.createdBy ? item.createdBy.S : undefined,
            ...(item.createdByName?.S ? { ownerName: item.createdByName.S } : {}),
            channel: item.channel ? item.channel.S : undefined,
            // `null`, not undefined, for a root: the wire distinguishes "a root"
            // from "the store never said", and every row this adapter reads has
            // been said.
            parentId: item.parentId?.S ? item.parentId.S : null,
            ...(item.position?.N !== undefined ? { position: Number(item.position.N) } : {}),
            ...(readEditors(item).length ? { editors: readEditors(item) } : {}),
            createdAt: new Date(createdAtIso).getTime(),
            updatedAt: new Date(updatedAtIso).getTime(),
        };
    }
}
