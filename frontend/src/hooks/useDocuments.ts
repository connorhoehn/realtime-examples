// frontend/src/hooks/useDocuments.ts
//
// Document management hook — lists, creates, deletes, and tracks presence
// across all documents in the workspace via the CRDT service.
//
// Composes on top of useWebSocket: accepts sendMessage / onMessage from that
// hook and handles the document protocol independently.

import { useState, useEffect, useCallback, useRef } from 'react';
import type { ConnectionState, GatewayMessage } from '../types/gateway';
import { enqueueCanvasSeed } from '../components/doc-editor/migration/canvasSeedQueue';
import type { DocModel } from 'distributed-core/applications/document';
import { PRESENTATION_ICON, PRESENTATION_TYPE } from '../components/doc-editor/useCreatePresentation';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface DocumentInfo {
  id: string;
  title: string;
  type: string;
  status: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  icon: string;
  description?: string;
  activeCallSessionId?: string;
  /**
   * Who the document is shared with (user ids), from the gateway's
   * `documentList` (RM 0.96.1+). The owner is `createdBy`, not in this list.
   * The start-a-call drawer's "Document collaborators" is owner + editors.
   */
  editors?: string[];
  /** A live call on this document (documents list indicator); see useDocumentCallIndicators. */
  call?: { callId: string; title: string; participantCount: number };
  /**
   * The conversation this document was created in, when it was created in
   * one. Server-persisted (crdt-documents.channel), so it survives a restart
   * and is the same answer on every node — unlike `icon`, which lives in the
   * server's per-process wire sidecar.
   */
  channel?: string;  /** Explorer tree: the parent document, or null for a root. See DocumentExplorer. */
  parentId?: string | null;
  /** Order among siblings under the same parent. */
  position?: number;
}

export interface DocumentPresenceUser {
  avatarUrl?: string;
  userId: string;
  displayName: string;
  color: string;
  mode?: string;
  idle?: boolean;
}

/**
 * Which authoring surface a new document opens in. Mirrors ui-components'
 * `DocumentShape`, which is what the New Document modal reports.
 */
/**
 * Re-exported from the modal that produces it, NOT redeclared.
 *
 * This was a local copy, and it drifted the moment the library gained a third
 * shape: the modal reported `diagram` and this file's type said no such thing,
 * so the two disagreed at the exact boundary they exist to describe. A duplicate
 * of someone else's union is a copy that is only correct until they change it.
 */
import type { DocumentShape } from '@connorhoehn/ui-components/doc-editor';
export type { DocumentShape };

/**
 * What the New Document modal hands back.
 *
 * `shape` is the only field the server never sees: it is not document
 * metadata, it is an instruction about the document's CRDT, and it is carried
 * out on the client (see `canvasSeedQueue`).
 */
/**
 * The shape a create actually uses. The sectioned format is deprecated
 * (docs/design/documents-editor-handoff/DEPRECATION-sectioned-documents.md):
 * an omitted shape and an explicit `'sections'` both become a `page`.
 */
export function effectiveShape(shape: DocumentShape | undefined): Exclude<DocumentShape, 'sections'> {
  return !shape || shape === 'sections' ? 'page' : shape;
}

export interface CreateDocumentMeta {
  title: string;
  type: string;
  description?: string;
  icon?: string;
  documentTypeId?: string;
  /**
   * Defaults to `page`. It used to default to `sections` for callers that
   * predate the choice; that format is deprecated and no caller may create it.
   * An explicit `'sections'` is coerced to `page` for the same reason.
   */
  shape?: DocumentShape;
  /** A ready-made body for a `page` — the transform flow's output. */
  seedModel?: DocModel;
  /** Open the `page` as a canvas with an EMPTY body (no type kick-start): a pipeline run is about to write it. */
  bodyless?: boolean;
  /** Called once with the created document, when the gateway reports it. */
  onCreated?: (doc: DocumentInfo) => void;
  /** Default true: the creating page's `onCreatedHere` opens the document. False when the caller opens it (or nothing) itself. */
  open?: boolean;
  /**
   * Bind the new document to a conversation. Set by surfaces that create a
   * document FROM a thread; absent everywhere else, because a document made
   * from the workspace belongs to no conversation and guessing one would file
   * it in a thread it was never part of.
   */
  channel?: string;
}

export interface UseDocumentsOptions {
  /**
   * Fired when a document THIS tab asked to create comes back from the server.
   *
   * Creation is asymmetric: `crdt:createDocument` carries a title, the server
   * invents the id, and the new document is broadcast to everyone. So the
   * creator cannot navigate at call time — it does not yet know where to go —
   * and cannot navigate on any `documentCreated` either, or every open tab would
   * jump to a document a colleague just made.
   *
   * Matching the echo against the titles this tab is waiting on is what makes
   * "open the thing I just created" possible at all.
   */
  onCreatedHere?: (doc: DocumentInfo) => void;
  sendMessage: (msg: Record<string, unknown>) => void;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  connectionState: ConnectionState;
}

export interface UseDocumentsReturn {
  documents: DocumentInfo[];
  presence: Record<string, DocumentPresenceUser[]>;
  loading: boolean;
  createDocument: (meta: CreateDocumentMeta) => void;
  deleteDocument: (documentId: string) => void;
  updateDocumentMeta: (documentId: string, meta: Partial<DocumentInfo>) => void;
  /**
   * The gateway's server-side copy (`copyDocument`): a new document with the
   * source's content cloned, "<title> (copy)" unless a title is given.
   * Resolves with the new document; rejects with the server's reason.
   */
  copyDocument: (documentId: string, title?: string) => Promise<DocumentInfo>;
  refreshDocuments: () => void;
  refreshPresence: () => void;
}

// If no push-based presence arrives within this window, start polling.
const PRESENCE_PUSH_TIMEOUT_MS = 15_000;
// Polling interval once fallback is activated.
const PRESENCE_POLL_INTERVAL_MS = 10_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Sort documents by updatedAt descending (newest first). */
/**
 * The icon a row wears when the server sent none. `icon` lives in the
 * gateway's per-process wire sidecar, so it is gone for every row after a
 * restart — and rows the platform creates (a deck step's presentation, the
 * seed's Sprint review) never had one. Measured on 2026-09-22: 18 of 19
 * presentations in the explorer rendered an empty icon slot. The type is
 * persisted, so the default follows it.
 */
const DEFAULT_ICON_BY_TYPE: Record<string, string> = { [PRESENTATION_TYPE]: PRESENTATION_ICON };

export function withTypeIcon(doc: DocumentInfo): DocumentInfo {
  if (doc.icon) return doc;
  const icon = DEFAULT_ICON_BY_TYPE[doc.type];
  return icon ? { ...doc, icon } : doc;
}

/** Newest first, with every row's icon filled from its type when it has none. */
function sortByUpdatedAt(docs: DocumentInfo[]): DocumentInfo[] {
  return docs.map(withTypeIcon).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useDocuments(options: UseDocumentsOptions): UseDocumentsReturn {
  const { sendMessage, onMessage, connectionState, onCreatedHere } = options;
  // Held in a ref so a caller passing an inline arrow does not re-subscribe the
  // websocket handler on every render.
  const onCreatedHereRef = useRef(onCreatedHere);
  onCreatedHereRef.current = onCreatedHere;

  // ---- State ---------------------------------------------------------------
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [presence, setPresence] = useState<Record<string, DocumentPresenceUser[]>>({});
  const [loading, setLoading] = useState(true);

  // ---- Refs ----------------------------------------------------------------
  const presencePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pushTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Set to true once we receive at least one push-based presence message. */
  const receivedPushRef = useRef(false);
  /**
   * Titles this hook instance asked to be created as PAGES, still waiting for
   * the server to hand back an id.
   *
   * `documentCreated` is broadcast to every client and to every `useDocuments`
   * in this tab, and the id is invented server-side — so matching the echo back
   * to the request is the only way to know which new document the choice
   * applies to. Titles are what both sides have; the window is one round trip
   * and the New Document modal only lets one create be in flight at a time.
   */
  const pendingPageTitlesRef = useRef<
    Array<{ title: string; shape: 'page' | 'diagram'; documentTypeId?: string; seedModel?: DocModel; bodyless?: boolean }>
  >([]);
  /**
   * Titles this tab asked to create, ANY shape.
   *
   * Separate from the seed queue above: that one only tracks the shapes whose
   * CRDT needs writing (`page`, `diagram`), while this one exists so a
   * `sections` document opens after creation too. Conflating them would have
   * quietly made "open on create" a canvas-only behaviour.
   */
  const pendingOpenTitlesRef = useRef<string[]>([]);
  const pendingCreatedCallbacksRef = useRef<Array<{ title: string; cb: (doc: DocumentInfo) => void }>>([]);

  // Keep stable references for use inside effects without stale closures
  const sendMessageRef = useRef(sendMessage);
  useEffect(() => {
    sendMessageRef.current = sendMessage;
  }, [sendMessage]);

  // ---- Message handler -----------------------------------------------------
  useEffect(() => {
    const unregister = onMessage((msg: GatewayMessage) => {
      // Handle push-based documents:presence (broadcast from server on sub/unsub/disconnect)
      if (msg.type === 'documents:presence') {
        receivedPushRef.current = true;
        const docs = msg.documents as Array<{ documentId: string; users: DocumentPresenceUser[] }> | undefined;
        if (docs) {
          const presenceMap: Record<string, DocumentPresenceUser[]> = {};
          for (const entry of docs) {
            // Strip "doc:" prefix from channel ID to match document IDs
            const docId = entry.documentId.startsWith('doc:')
              ? entry.documentId.slice(4)
              : entry.documentId;
            presenceMap[docId] = entry.users;
          }
          setPresence(presenceMap);
        }
        return;
      }

      if (msg.type !== 'crdt') return;

      if (msg.action === 'documentCopied' || msg.action === 'documentCopyFailed') {
        const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
        const waiting = pendingCopiesRef.current.get(requestId);
        if (!waiting) return;
        pendingCopiesRef.current.delete(requestId);
        clearTimeout(waiting.timer);
        const doc = msg.document as DocumentInfo | undefined;
        if (msg.action === 'documentCopied' && doc) waiting.resolve(doc);
        else waiting.reject(new Error(typeof msg.error === 'string' && msg.error ? msg.error : 'the copy was refused'));
        return;
      }

      if (msg.action === 'documentList') {
        const incoming = (msg.documents as DocumentInfo[] | undefined) ?? [];
        setDocuments(sortByUpdatedAt(incoming));
        setLoading(false);
        return;
      }

      if (msg.action === 'documentCreated') {
        const doc = msg.document as DocumentInfo | undefined;
        if (doc) {
          setDocuments((prev) => sortByUpdatedAt([doc, ...prev]));
          // If this is the document THIS instance asked to be a page, hand it
          // to the seeder — it is the only thing in the app that can open the
          // new Y.Doc and write `schemaVersion` onto it.
          const idx = pendingPageTitlesRef.current.findIndex((p) => p.title === doc.title);
          if (idx !== -1) {
            const [pending] = pendingPageTitlesRef.current.splice(idx, 1);
            enqueueCanvasSeed(doc, pending!.shape, pending!.documentTypeId, pending!.seedModel, pending!.bodyless);
          }
          // Then hand it to whoever asked to be told. AFTER the seed is queued,
          // so a canvas document is already on its way to having a
          // `schemaVersion` by the time the editor mounts — otherwise the page
          // opens as a sectioned document and flips a moment later.
          const openIdx = pendingOpenTitlesRef.current.indexOf(doc.title);
          if (openIdx !== -1) {
            pendingOpenTitlesRef.current.splice(openIdx, 1);
            onCreatedHereRef.current?.(doc);
          }
          const cbIdx = pendingCreatedCallbacksRef.current.findIndex((p) => p.title === doc.title);
          if (cbIdx !== -1) {
            const [entry] = pendingCreatedCallbacksRef.current.splice(cbIdx, 1);
            try { entry!.cb(doc); } catch { /* the caller's problem */ }
          }
        }
        return;
      }

      if (msg.action === 'documentDeleted') {
        const documentId = msg.documentId as string | undefined;
        if (documentId) {
          setDocuments((prev) => prev.filter((d) => d.id !== documentId));
        }
        return;
      }

      if (msg.action === 'documentMetaUpdated') {
        const documentId = msg.documentId as string | undefined;
        const meta = msg.meta as Partial<DocumentInfo> | undefined;
        if (documentId && meta) {
          setDocuments((prev) =>
            sortByUpdatedAt(
              prev.map((d) => (d.id === documentId ? { ...d, ...meta } : d)),
            ),
          );
        }
        return;
      }

      // Legacy poll-based response (kept for backwards compatibility)
      if (msg.action === 'documentPresence') {
        const incoming = msg.presence as Record<string, DocumentPresenceUser[]> | undefined;
        if (incoming) {
          // Strip "doc:" prefix from keys to match document IDs
          const stripped: Record<string, DocumentPresenceUser[]> = {};
          for (const [key, users] of Object.entries(incoming)) {
            const docId = key.startsWith('doc:') ? key.slice(4) : key;
            stripped[docId] = users;
          }
          setPresence(stripped);
        }
      }
    });

    return unregister;
  }, [onMessage]);

  // ---- Fetch on connect ----------------------------------------------------
  useEffect(() => {
    if (connectionState !== 'connected') return;

    receivedPushRef.current = false;

    // Request document list on connect (slight delay to ensure WS is fully ready)
    const fetchTimer = setTimeout(() => {
      sendMessageRef.current({ service: 'crdt', action: 'listDocuments' });
      sendMessageRef.current({ service: 'crdt', action: 'getDocumentPresence' });
    }, 100);
    const cleanupFetch = () => clearTimeout(fetchTimer);

    // Wait for push-based presence. If none arrives within the timeout, start polling.
    pushTimeoutRef.current = setTimeout(() => {
      if (!receivedPushRef.current) {
        // No push received — activate fallback polling
        presencePollRef.current = setInterval(() => {
          sendMessageRef.current({ service: 'crdt', action: 'getDocumentPresence' });
        }, PRESENCE_POLL_INTERVAL_MS);
      }
    }, PRESENCE_PUSH_TIMEOUT_MS);

    return () => {
      cleanupFetch();
      if (pushTimeoutRef.current !== null) {
        clearTimeout(pushTimeoutRef.current);
        pushTimeoutRef.current = null;
      }
      if (presencePollRef.current !== null) {
        clearInterval(presencePollRef.current);
        presencePollRef.current = null;
      }
      // Reset state when disconnected
      setDocuments([]);
      setPresence({});
      setLoading(true);
    };
  }, [connectionState]); // eslint-disable-line react-hooks/exhaustive-deps
  // sendMessage intentionally excluded — we use sendMessageRef for stable access.

  // ---- Actions --------------------------------------------------------------

  const createDocument = useCallback((meta: CreateDocumentMeta) => {
    const { shape: requestedShape, seedModel: _seedModel, bodyless, onCreated, open = true, ...wire } = meta;
    // The sectioned format is deprecated: nothing new is created in it.
    const shape = effectiveShape(requestedShape);
    const title = wire.title.trim();
    if (onCreated) pendingCreatedCallbacksRef.current.push({ title, cb: onCreated });
    // Stripped rather than forwarded: the shape is not document metadata and
    // the server has no idea what to do with it. It is applied to the
    // document's CRDT once the server tells us which document it is.
    // Both are canvas documents; the shape only decides what the body starts
    // with. (`sections` — the server's default when nothing is seeded — is
    // deprecated and coerced to `page` above.)
    if (shape === 'page' || shape === 'diagram') {
      // The type id rides along too, and only for a `page`: it is what lets the
      // seeder lay the type's fields out as the page's opening body. A diagram
      // is a whiteboard and has no type at all.
      pendingPageTitlesRef.current.push({
        title,
        shape,
        ...(shape === 'page' && meta.documentTypeId ? { documentTypeId: meta.documentTypeId } : {}),
        ...(shape === 'page' && meta.seedModel ? { seedModel: meta.seedModel } : {}),
        ...(bodyless ? { bodyless: true } : {}),
      });
    }
    if (open) pendingOpenTitlesRef.current.push(title);
    sendMessageRef.current({
      service: 'crdt',
      action: 'createDocument',
      meta: { ...wire, title },
    });
  }, []);

  const deleteDocument = useCallback((documentId: string) => {
    sendMessageRef.current({ service: 'crdt', action: 'deleteDocument', documentId });
  }, []);

  const updateDocumentMeta = useCallback(
    (documentId: string, meta: Partial<DocumentInfo>) => {
      sendMessageRef.current({
        service: 'crdt',
        action: 'updateDocumentMeta',
        documentId,
        meta,
      });
    },
    [],
  );

  const pendingCopiesRef = useRef(new Map<string, { resolve: (doc: DocumentInfo) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>());
  const copyDocument = useCallback((documentId: string, title?: string) => new Promise<DocumentInfo>((resolve, reject) => {
    const requestId = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `copy-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timer = setTimeout(() => {
      pendingCopiesRef.current.delete(requestId);
      reject(new Error('the server did not answer in time'));
    }, 20_000);
    pendingCopiesRef.current.set(requestId, { resolve, reject, timer });
    sendMessageRef.current({ service: 'crdt', action: 'copyDocument', documentId, requestId, ...(title ? { title } : {}) });
  }), []);

  const refreshDocuments = useCallback(() => {
    sendMessageRef.current({ service: 'crdt', action: 'listDocuments' });
  }, []);

  const refreshPresence = useCallback(() => {
    sendMessageRef.current({ service: 'crdt', action: 'getDocumentPresence' });
  }, []);

  return {
    documents,
    presence,
    loading,
    createDocument,
    deleteDocument,
    updateDocumentMeta,
    copyDocument,
    refreshDocuments,
    refreshPresence,
  };
}
