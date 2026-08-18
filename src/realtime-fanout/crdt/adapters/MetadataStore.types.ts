/**
 * Document-metadata persistence contract.
 *
 * Relocated here 2026-08-18 from `@connorhoehn/realtime-modules/server`.
 * That subpath was a ZOMBIE: realtime-modules deleted its server-side
 * sources at v0.6.0 ("moved in-tree to gateway", commit 3a619cc) but kept
 * shipping the stale compiled output and kept advertising the subpath in
 * its exports map. This file was the last live consumer of it, and it only
 * ever needed these two types — which describe a store THIS repo
 * implements, so they belong here.
 *
 * Field-shape notes carried over from the original contract:
 *   - `documentId` is canonical; the wire envelope serialises it as `id`.
 *   - `title`/`description`/`docType`/`ownerId` are optional on purpose:
 *     adapters MUST NOT invent defaults, they pass through what is stored
 *     (including `undefined`) so the orchestrator owns presentation.
 *   - `status` is limited to the two values the update whitelist writes.
 *   - `createdAt`/`updatedAt` are millisecond epochs here; the service
 *     uses ISO-8601 strings and converts at the adapter boundary.
 */

export interface DocumentMeta {
  documentId: string;
  title?: string;
  status?: 'draft' | 'published';
  description?: string;
  docType?: string;
  ownerId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MetadataStore {
  /** Upsert metadata for a document. Last writer wins. */
  putDocument(meta: DocumentMeta): Promise<void>;
  /** Fetch metadata for a document, or `null` if it doesn't exist. */
  getDocument(documentId: string): Promise<DocumentMeta | null>;
  /**
   * List documents, optionally filtered by `ownerId` and/or `docType`.
   * Implementations return newest-first by `updatedAt`. `limit` is a soft
   * cap; implementations may return fewer.
   */
  listDocuments(opts?: {
    ownerId?: string;
    docType?: string;
    limit?: number;
  }): Promise<DocumentMeta[]>;
  /** Delete metadata for a document. No-op if it doesn't exist. */
  deleteDocument(documentId: string): Promise<void>;
}
