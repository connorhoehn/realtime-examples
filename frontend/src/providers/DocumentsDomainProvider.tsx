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

import { createContext, useContext, type ReactNode } from 'react';
import { useDocuments } from '../hooks/useDocuments';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import CanvasSeedHost from '../components/doc-editor/migration/CanvasSeedHost';

export interface DocumentsDomainValue {
  documents: ReturnType<typeof useDocuments>['documents'];
  createDocument: ReturnType<typeof useDocuments>['createDocument'];
}

const DocumentsDomainContext = createContext<DocumentsDomainValue | null>(null);

export function useDocumentsDomain(): DocumentsDomainValue {
  const ctx = useContext(DocumentsDomainContext);
  if (!ctx) throw new Error('useDocumentsDomain must be used within <DocumentsDomainProvider>');
  return ctx;
}

export function DocumentsDomainProvider({ children }: { children: ReactNode }) {
  const { sendMessage, onMessage, connectionState } = useWebSocketContext();

  const { documents, createDocument } = useDocuments({
    sendMessage,
    onMessage,
    connectionState,
  });

  return (
    <DocumentsDomainContext.Provider value={{ documents, createDocument }}>
      {/* Applies "Page" from the New Document modal to the new document's
          CRDT. Mounted here — above both New Document modals and above the
          routed pages — because it must survive the navigation that usually
          follows a create. Renders nothing. */}
      <CanvasSeedHost />
      {children}
    </DocumentsDomainContext.Provider>
  );
}
