import { useNavigate } from 'react-router';
import { useCarryDevIdentity } from '../utils/devIdentityLink';
// frontend/src/providers/DocumentsDomainProvider.tsx
//
// Documents domain provider — extracted from AppLayout (Wave C3).
//
// Owns the shell-level useDocuments subscription. The app shell needs two
// values back (thin bridge):
//   - documents → sidebar "Documents" section
//   - createDocument → the "+ New Document" modal in the tab bar
//
// Routed pages (DocumentListRoute / DocumentEditorRoute) keep their own
// useDocuments calls — this provider only serves the persistent shell.

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useDocumentFolders, type UseDocumentFoldersResult, type PipelineRunTransport } from '@connorhoehn/realtime-modules/client';
import { useDocuments, type DocumentInfo } from '../hooks/useDocuments';
import { useOptionalIdentity } from '../contexts/IdentityContext';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import CanvasSeedHost from '../components/doc-editor/migration/CanvasSeedHost';

export interface DocumentsDomainValue {
  documents: ReturnType<typeof useDocuments>['documents'];
  createDocument: ReturnType<typeof useDocuments>['createDocument'];
  /**
   * Who is in each document right now, keyed by documentId.
   *
   * Already tracked by useDocuments off the gateway's `documents:presence`
   * frames and, until now, only consumed by the documents list. The
   * conversation needs it too: a document with two people in it is a
   * different object from the same document sitting idle, and that difference
   * is the reason to open it before finishing the message you were typing.
   */
  presence: ReturnType<typeof useDocuments>['presence'];
  /** Rename, re-type, or MOVE a document — the explorer's drag lands here. */
  updateDocumentMeta: ReturnType<typeof useDocuments>['updateDocumentMeta'];
  /** Delete a document. Here so the list page shares THIS instance (see createDocument). */
  deleteDocument: ReturnType<typeof useDocuments>['deleteDocument'];
  /** The gateway's server-side copy. */
  copyDocument: ReturnType<typeof useDocuments>['copyDocument'];
  /**
   * The Documents folders — the tree, each document's folder, moves and the
   * soft-delete trash. `documents` above already leaves trashed ones out.
   */
  folders: UseDocumentFoldersResult;
  /** What is in the trash, newest first, with when it went there. */
  trashedDocuments: Array<DocumentInfo & { trashedAt: string }>;
}

const DocumentsDomainContext = createContext<DocumentsDomainValue | null>(null);

export function useDocumentsDomain(): DocumentsDomainValue {
  const ctx = useContext(DocumentsDomainContext);
  if (!ctx) throw new Error('useDocumentsDomain must be used within <DocumentsDomainProvider>');
  return ctx;
}

/**
 * Same value, null instead of a throw when there is no provider.
 *
 * Surfaces that are ALSO shipped without documents — an embedded chat, a test
 * that mounts one page — need to ask whether documents exist here rather than
 * assume it. A missing provider should cost the documents tab, not the page.
 */
export function useDocumentsDomainOptional(): DocumentsDomainValue | null {
  return useContext(DocumentsDomainContext);
}

export function DocumentsDomainProvider({ children }: { children: ReactNode }) {
  const { sendMessage, onMessage, connectionState, ws } = useWebSocketContext();

  const navigate = useNavigate();
  const withIdentity = useCarryDevIdentity();

  const identity = useOptionalIdentity();
  const folderTransport = useMemo(
    () => ({ send: sendMessage as PipelineRunTransport['send'], onMessage: onMessage as PipelineRunTransport['onMessage'] }),
    [sendMessage, onMessage],
  );
  // The session epoch is load-bearing: this provider mounts with the app,
  // before the socket is open, and a subscribe sent then is dropped. The
  // hook subscribes again when the epoch moves (first session, reconnects).
  const folders = useDocumentFolders({ transport: folderTransport, sessionEpoch: ws.sessionEpoch, ...(identity?.userId ? { currentUserId: identity.userId } : {}) });
  const { documents: allDocuments, createDocument, deleteDocument, presence, updateDocumentMeta, copyDocument } = useDocuments({
    sendMessage,
    onMessage,
    connectionState,
    // Open the document you just made.
    //
    // Wired HERE rather than in either New Document modal because there are two
    // of them (the header button and the list page) and both would need the same
    // handler; and because this provider outlives the navigation, while a modal
    // unmounts the moment it closes — which is before the server's echo arrives.
    //
    // A document created FROM A CONVERSATION opens alongside instead. Yanking
    // the tab to the document abandons the thread the document was made for —
    // and the half-written message in it — with no visible way back. The
    // conversation stays put and the document arrives next to it; the thread
    // also now carries a card for it, so nothing is lost by not navigating.
    onCreatedHere: (doc) => {
      // Carry the type, exactly as DocumentListRoute's open handler does.
      //
      // Without it the editor has no `documentType` until the CRDT meta syncs,
      // and the template effect is gated on that — so the first seconds of a
      // brand-new typed document render the empty state, offering "Load Demo
      // Document". On the headline flow (search "retro", press Enter) that is
      // what you see instead of the retrospective you just asked for, and the
      // one button on screen loads an unrelated Q2 Sprint Planning sample into
      // it. Opening the SAME document from the list was already correct,
      // because that link carries the param.
      const type = (doc as { type?: string }).type;
      const q = type ? `?type=${encodeURIComponent(type)}` : '';
      if ((doc as { channel?: string }).channel) {
        window.open(withIdentity(`/documents/${doc.id}${q}`), '_blank', 'noopener');
        return;
      }
      navigate(withIdentity(`/documents/${doc.id}${q}`));
    },
  });

  // Trash is a flag on the folder placement, never a delete: a trashed
  // document leaves every list here and comes back on Restore.
  // `?? []`: a hook build without the trash (an older pin) must not take the app down.
  const trashedList = useMemo(() => folders.trashed ?? [], [folders.trashed]);
  const trashedIds = useMemo(() => new Set(trashedList.map((t) => t.documentId)), [trashedList]);
  const documents = useMemo(() => (trashedIds.size ? allDocuments.filter((d) => !trashedIds.has(d.id)) : allDocuments), [allDocuments, trashedIds]);
  const trashedDocuments = useMemo(() => {
    const byId = new Map(allDocuments.map((d) => [d.id, d]));
    return trashedList.flatMap((t) => {
      const doc = byId.get(t.documentId);
      return doc ? [{ ...doc, trashedAt: t.trashedAt }] : [];
    });
  }, [allDocuments, trashedList]);
  const value = useMemo(
    () => ({ documents, createDocument, deleteDocument, presence, updateDocumentMeta, copyDocument, folders, trashedDocuments }),
    [documents, createDocument, deleteDocument, presence, updateDocumentMeta, copyDocument, folders, trashedDocuments],
  );

  return (
    <DocumentsDomainContext.Provider value={value}>
      {/* Applies "Page" from the New Document modal to the new document's
          CRDT. Mounted here — above both New Document modals and above the
          routed pages — because it must survive the navigation that usually
          follows a create. Renders nothing. */}
      <CanvasSeedHost />
      {children}
    </DocumentsDomainContext.Provider>
  );
}
