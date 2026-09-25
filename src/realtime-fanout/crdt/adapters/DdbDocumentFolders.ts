// realtime-fanout/crdt/adapters/DdbDocumentFolders.ts
/**
 * Folders for documents (docs/design/documents-folders/REQUIREMENTS.md R1).
 *
 * Part of the document metadata store: `DdbMetadataStore` owns it (as
 * `metadataStore.folders`) and it shares that store's DynamoDB client, so a
 * document's place in the tree and the folder it points at are written by one
 * authority.
 *
 * ## Why a sibling table and not attributes on the `crdt-documents` row
 *
 * Every rename, retype and tree move goes through realtime-modules'
 * `DocumentMetadataService.handleUpdateDocumentMeta`, which rewrites the WHOLE
 * `crdt-documents` row with a PutItem. A `folderId` attribute on that row would
 * be silently erased by the next rename, and a read-modify-put rename racing a
 * move would lose the move. The row is also scanned by several platform-api
 * readers. So the folder records AND each document's placement live in
 * `crdt-document-folders`:
 *
 *   pk `orgId` (S), sk `itemId` (S)
 *     `folder#<folderId>` — the folder record (R1.1)
 *     `doc#<documentId>`  — the document's `folderId` + `position` (R1.1)
 *
 * One Query on the org partition returns the whole tree and every placement.
 * No GSI. A document with no placement item is Unfiled (R1.4 — nothing is
 * migrated; `folderId` is simply absent).
 *
 * ## Conditional writes, idempotent by request id (R1.2)
 *
 * Every item carries `version` and `lastRequestId`. A write names the version
 * the caller saw; a stale version fails the condition and the caller gets the
 * current state back as a `conflict`. A retry of a write that already landed
 * (same request id) fails the same condition but finds its own request id on
 * the item and is answered as a replay, on any replica.
 */

import {
    DeleteItemCommand,
    GetItemCommand,
    PutItemCommand,
    QueryCommand,
    UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';

export interface FolderRecord {
    id: string;
    orgId: string;
    name: string;
    parentFolderId: string | null;
    position: number;
    createdBy: string;
    createdAt: number;
    updatedAt: number;
    version: number;
    lastRequestId?: string;
}

export interface DocumentPlacement {
    documentId: string;
    /** null = Unfiled (placement item kept so the version stays monotonic). */
    folderId: string | null;
    position: number;
    version: number;
    updatedAt: number;
    updatedBy?: string;
    lastRequestId?: string;
    /** Soft delete: set while the document is in the trash. folderId/position are kept, so a restore puts it back. */
    trashedAt?: number;
    trashedBy?: string;
}

export type FolderWriteOutcome<T> =
    | { ok: true; value: T; replay: boolean }
    | { ok: false; code: 'conflict' | 'not_found'; current: T | null };

const FOLDER = 'folder#';
const DOC = 'doc#';

function isConditionFailure(error: any): boolean {
    return error?.name === 'ConditionalCheckFailedException';
}

export class DdbDocumentFolders {
    constructor(private readonly ddbClient: any, readonly tableName: string) {}

    /** The whole org partition: every folder and every placement. */
    async listOrg(orgId: string): Promise<{ folders: FolderRecord[]; placements: DocumentPlacement[] }> {
        const folders: FolderRecord[] = [];
        const placements: DocumentPlacement[] = [];
        let startKey: Record<string, any> | undefined;
        do {
            const page: any = await this.ddbClient.send(new QueryCommand({
                TableName: this.tableName,
                KeyConditionExpression: '#o = :o',
                ExpressionAttributeNames: { '#o': 'orgId' },
                ExpressionAttributeValues: { ':o': { S: orgId } },
                ConsistentRead: true,
                ...(startKey ? { ExclusiveStartKey: startKey } : {}),
            }));
            for (const item of page?.Items ?? []) {
                const sk: string = item.itemId?.S ?? '';
                if (sk.startsWith(FOLDER)) folders.push(toFolder(item));
                else if (sk.startsWith(DOC)) placements.push(toPlacement(item));
            }
            startKey = page?.LastEvaluatedKey;
        } while (startKey);
        return { folders, placements };
    }

    async getFolder(orgId: string, folderId: string): Promise<FolderRecord | null> {
        const r = await this.ddbClient.send(new GetItemCommand({
            TableName: this.tableName, Key: key(orgId, FOLDER + folderId), ConsistentRead: true,
        }));
        return r?.Item ? toFolder(r.Item) : null;
    }

    async getPlacement(orgId: string, documentId: string): Promise<DocumentPlacement | null> {
        const r = await this.ddbClient.send(new GetItemCommand({
            TableName: this.tableName, Key: key(orgId, DOC + documentId), ConsistentRead: true,
        }));
        return r?.Item ? toPlacement(r.Item) : null;
    }

    /** Create-if-absent. The id is derived from the request id by the caller, so a retry lands on the same item. */
    async createFolder(folder: Omit<FolderRecord, 'version' | 'lastRequestId'>, requestId: string): Promise<FolderWriteOutcome<FolderRecord>> {
        const record: FolderRecord = { ...folder, version: 1, lastRequestId: requestId };
        try {
            await this.ddbClient.send(new PutItemCommand({
                TableName: this.tableName,
                Item: folderItem(record),
                ConditionExpression: 'attribute_not_exists(itemId)',
            }));
            return { ok: true, value: record, replay: false };
        } catch (error) {
            if (!isConditionFailure(error)) throw error;
            const current = await this.getFolder(folder.orgId, folder.id);
            if (current && current.lastRequestId === requestId) return { ok: true, value: current, replay: true };
            return { ok: false, code: 'conflict', current };
        }
    }

    /** Rename and/or re-parent/reorder a folder, only if it is still at `expectedVersion`. */
    async updateFolder(
        orgId: string, folderId: string,
        patch: { name?: string; parentFolderId?: string | null; position?: number },
        expectedVersion: number, requestId: string,
    ): Promise<FolderWriteOutcome<FolderRecord>> {
        const names: Record<string, string> = { '#v': 'version', '#r': 'lastRequestId', '#u': 'updatedAt' };
        const values: Record<string, any> = {
            ':expected': { N: String(expectedVersion) }, ':one': { N: '1' },
            ':rid': { S: requestId }, ':now': { N: String(Date.now()) },
        };
        const set = ['#v = #v + :one', '#r = :rid', '#u = :now'];
        const remove: string[] = [];
        if (patch.name !== undefined) { names['#n'] = 'name'; values[':n'] = { S: patch.name }; set.push('#n = :n'); }
        if (patch.position !== undefined) { names['#p'] = 'position'; values[':p'] = { N: String(patch.position) }; set.push('#p = :p'); }
        if (patch.parentFolderId !== undefined) {
            names['#pf'] = 'parentFolderId';
            if (patch.parentFolderId === null) remove.push('#pf');
            else { values[':pf'] = { S: patch.parentFolderId }; set.push('#pf = :pf'); }
        }
        try {
            const r = await this.ddbClient.send(new UpdateItemCommand({
                TableName: this.tableName,
                Key: key(orgId, FOLDER + folderId),
                UpdateExpression: `SET ${set.join(', ')}${remove.length ? ` REMOVE ${remove.join(', ')}` : ''}`,
                ConditionExpression: 'attribute_exists(itemId) AND #v = :expected',
                ExpressionAttributeNames: names,
                ExpressionAttributeValues: values,
                ReturnValues: 'ALL_NEW',
            }));
            return { ok: true, value: toFolder(r.Attributes), replay: false };
        } catch (error) {
            if (!isConditionFailure(error)) throw error;
            const current = await this.getFolder(orgId, folderId);
            if (!current) return { ok: false, code: 'not_found', current: null };
            if (current.lastRequestId === requestId) return { ok: true, value: current, replay: true };
            return { ok: false, code: 'conflict', current };
        }
    }

    /**
     * Delete a folder only if it is still at `expectedVersion`. Emptiness is
     * the caller's check (it needs the whole partition). A folder that is
     * already gone is answered as done: the only way to reach that state with
     * a matching request is a retry of a delete that landed.
     */
    async deleteFolder(orgId: string, folderId: string, expectedVersion: number): Promise<FolderWriteOutcome<{ folderId: string }>> {
        try {
            await this.ddbClient.send(new DeleteItemCommand({
                TableName: this.tableName,
                Key: key(orgId, FOLDER + folderId),
                ConditionExpression: 'attribute_exists(itemId) AND #v = :expected',
                ExpressionAttributeNames: { '#v': 'version' },
                ExpressionAttributeValues: { ':expected': { N: String(expectedVersion) } },
            }));
            return { ok: true, value: { folderId }, replay: false };
        } catch (error) {
            if (!isConditionFailure(error)) throw error;
            const current = await this.getFolder(orgId, folderId);
            if (!current) return { ok: true, value: { folderId }, replay: true };
            return { ok: false, code: 'conflict', current: { folderId } };
        }
    }

    /**
     * Put a document in a folder (or back to Unfiled with `folderId: null`) at
     * `position`, only if its placement is still at `expectedVersion` (0 = the
     * document has never been filed).
     */
    async placeDocument(
        orgId: string, documentId: string,
        target: { folderId: string | null; position: number },
        expectedVersion: number, requestId: string, actorId: string,
    ): Promise<FolderWriteOutcome<DocumentPlacement>> {
        const names: Record<string, string> = { '#v': 'version', '#r': 'lastRequestId', '#u': 'updatedAt', '#p': 'position', '#b': 'updatedBy', '#f': 'folderId' };
        const values: Record<string, any> = {
            ':expected': { N: String(expectedVersion) }, ':zero': { N: '0' }, ':one': { N: '1' },
            ':rid': { S: requestId }, ':now': { N: String(Date.now()) },
            ':p': { N: String(target.position) }, ':b': { S: actorId },
        };
        const set = ['#v = if_not_exists(#v, :zero) + :one', '#r = :rid', '#u = :now', '#p = :p', '#b = :b'];
        let remove = '';
        if (target.folderId === null) remove = ' REMOVE #f';
        else { values[':f'] = { S: target.folderId }; set.push('#f = :f'); }
        try {
            const r = await this.ddbClient.send(new UpdateItemCommand({
                TableName: this.tableName,
                Key: key(orgId, DOC + documentId),
                UpdateExpression: `SET ${set.join(', ')}${remove}`,
                ConditionExpression: expectedVersion === 0 ? 'attribute_not_exists(itemId) OR #v = :zero' : '#v = :expected',
                ExpressionAttributeNames: names,
                ExpressionAttributeValues: expectedVersion === 0 ? withoutKey(values, ':expected') : values,
                ReturnValues: 'ALL_NEW',
            }));
            return { ok: true, value: toPlacement(r.Attributes), replay: false };
        } catch (error) {
            if (!isConditionFailure(error)) throw error;
            const current = await this.getPlacement(orgId, documentId);
            if (current && current.lastRequestId === requestId) return { ok: true, value: current, replay: true };
            return { ok: false, code: 'conflict', current };
        }
    }

    /**
     * Put a document in the trash (`trashed: true`) or take it out. Soft: only
     * `trashedAt`/`trashedBy` change (plus the version), never `folderId` or
     * `position`, so a restore puts the document back where it was. A document
     * with no placement item gets one (Unfiled). Unconditional apart from
     * idempotency: a retry with the same request id is answered as a replay
     * with the current placement.
     */
    async setTrashed(
        orgId: string, documentId: string, trashed: boolean, requestId: string, actorId: string,
    ): Promise<FolderWriteOutcome<DocumentPlacement>> {
        const names: Record<string, string> = { '#v': 'version', '#r': 'lastRequestId', '#u': 'updatedAt', '#p': 'position', '#b': 'updatedBy', '#ta': 'trashedAt', '#tb': 'trashedBy' };
        const values: Record<string, any> = {
            ':zero': { N: '0' }, ':one': { N: '1' }, ':rid': { S: requestId }, ':now': { N: String(Date.now()) }, ':b': { S: actorId },
        };
        const set = ['#v = if_not_exists(#v, :zero) + :one', '#r = :rid', '#u = :now', '#p = if_not_exists(#p, :zero)', '#b = :b'];
        let remove = '';
        if (trashed) set.push('#ta = :now', '#tb = :b');
        else remove = ' REMOVE #ta, #tb';
        try {
            const r = await this.ddbClient.send(new UpdateItemCommand({
                TableName: this.tableName,
                Key: key(orgId, DOC + documentId),
                UpdateExpression: `SET ${set.join(', ')}${remove}`,
                ConditionExpression: 'attribute_not_exists(#r) OR #r <> :rid',
                ExpressionAttributeNames: names,
                ExpressionAttributeValues: values,
                ReturnValues: 'ALL_NEW',
            }));
            return { ok: true, value: toPlacement(r.Attributes), replay: false };
        } catch (error) {
            if (!isConditionFailure(error)) throw error;
            const current = await this.getPlacement(orgId, documentId);
            if (current) return { ok: true, value: current, replay: true };
            return { ok: false, code: 'not_found', current: null };
        }
    }
}

function withoutKey<T extends Record<string, any>>(obj: T, k: string): T {
    const { [k]: _drop, ...rest } = obj;
    return rest as T;
}

function key(orgId: string, itemId: string) {
    return { orgId: { S: orgId }, itemId: { S: itemId } };
}

function folderItem(f: FolderRecord): Record<string, any> {
    return {
        ...key(f.orgId, FOLDER + f.id),
        folderId: { S: f.id },
        name: { S: f.name },
        ...(f.parentFolderId ? { parentFolderId: { S: f.parentFolderId } } : {}),
        position: { N: String(f.position) },
        createdBy: { S: f.createdBy },
        createdAt: { N: String(f.createdAt) },
        updatedAt: { N: String(f.updatedAt) },
        version: { N: String(f.version) },
        ...(f.lastRequestId ? { lastRequestId: { S: f.lastRequestId } } : {}),
    };
}

function num(attr: any, fallback = 0): number {
    const n = Number(attr?.N);
    return Number.isFinite(n) ? n : fallback;
}

function toFolder(item: any): FolderRecord {
    return {
        id: item.folderId?.S ?? String(item.itemId?.S ?? '').slice(FOLDER.length),
        orgId: item.orgId?.S ?? '',
        name: item.name?.S ?? 'Untitled folder',
        parentFolderId: item.parentFolderId?.S || null,
        position: num(item.position),
        createdBy: item.createdBy?.S ?? 'unknown',
        createdAt: num(item.createdAt),
        updatedAt: num(item.updatedAt),
        version: num(item.version, 1),
        ...(item.lastRequestId?.S ? { lastRequestId: item.lastRequestId.S } : {}),
        ...(item.trashedAt?.N ? { trashedAt: num(item.trashedAt) } : {}),
        ...(item.trashedBy?.S ? { trashedBy: item.trashedBy.S } : {}),
    };
}

function toPlacement(item: any): DocumentPlacement {
    return {
        documentId: String(item.itemId?.S ?? '').slice(DOC.length),
        folderId: item.folderId?.S || null,
        position: num(item.position),
        version: num(item.version),
        updatedAt: num(item.updatedAt),
        ...(item.updatedBy?.S ? { updatedBy: item.updatedBy.S } : {}),
        ...(item.lastRequestId?.S ? { lastRequestId: item.lastRequestId.S } : {}),
        ...(item.trashedAt?.N ? { trashedAt: num(item.trashedAt) } : {}),
        ...(item.trashedBy?.S ? { trashedBy: item.trashedBy.S } : {}),
    };
}
