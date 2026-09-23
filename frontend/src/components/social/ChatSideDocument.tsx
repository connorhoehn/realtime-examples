// frontend/src/components/social/ChatSideDocument.tsx
//
// A document open BESIDE the conversation.
//
// Until now "open" meant leaving: the card's link took you to the document
// route, or a new tab, and the thread — and the half-written reply in it — was
// somewhere else. A document shared into a conversation is usually the thing
// the conversation is ABOUT, so it belongs next to the thread: you read, you
// edit, you see the others' cursors and the callouts change, and the chat
// keeps going on the left. Same live editor, same macros, same collaboration;
// only the frame around it is different (see `DocumentEditorPage.embedded`).

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, Inline } from '@connorhoehn/ui-components';
import DocumentEditorPage from '../doc-editor/DocumentEditorPage';
import { useWebSocketContext } from '../../contexts/WebSocketContext';
import { useIdentityContext } from '../../contexts/IdentityContext';
import { useDocumentsDomainOptional } from '../../providers/DocumentsDomainProvider';
import { isWhiteboardDocument } from '../../chat/whiteboard';
import { useCarryDevIdentity } from '../../utils/devIdentityLink';

export interface ChatSideDocumentProps {
  documentId: string;
  onClose: () => void;
  /**
   * Render only the editor. The header (title, Open full page, close) is then
   * the host's — ui-components' `ChatSidePanel` frame draws one around every
   * side panel kind, and two headers on one pane read as a bug.
   */
  frameless?: boolean;
  /** The live title, once the editor knows it — a frameless host puts it in ITS header. */
  onTitleChange?: (title: string | null) => void;
}


const noopPublish = () => {};
const noEvents: never[] = [];

export function ChatSideDocument({ documentId, onClose, frameless = false, onTitleChange }: ChatSideDocumentProps) {
  const navigate = useNavigate();
  const withIdentity = useCarryDevIdentity();
  const { ws, onMessage } = useWebSocketContext();
  const { userId, displayName } = useIdentityContext();
  const documents = useDocumentsDomainOptional();
  const doc = documents?.documents.find((d) => d.id === documentId);
  // The editor reports the live Y title; the list is only the first guess.
  const [liveTitle, setLiveTitle] = useState<string | null>(null);
  const openFull = useCallback(() => navigate(withIdentity(`/documents/${documentId}`)), [navigate, withIdentity, documentId]);
  const shownTitle = liveTitle || doc?.title || null;
  // Whiteboards offer a bottom-row call dock alongside the conversation.
  const whiteboard = isWhiteboardDocument(doc);
  useEffect(() => { onTitleChange?.(shownTitle); }, [onTitleChange, shownTitle]);

  return (
    <div data-testid="chat-side-document" className={frameless ? 'flex h-full min-h-0 flex-col' : 'flex h-full min-h-0 flex-col border-l border-border bg-surface'}>
      {!frameless && <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-1.5">
        <span className="truncate text-[12px] font-semibold text-text-secondary" data-testid="chat-side-document-title">
          {liveTitle || doc?.title || 'Document'}
        </span>
        <Inline gap="xs" align="center">
          <Button variant="ghost" size="sm" onClick={openFull} data-testid="chat-side-document-open-full">Open full page</Button>
          <Button variant="ghost" size="sm" aria-label="Close document" onClick={onClose} data-testid="chat-side-document-close">✕</Button>
        </Inline>
      </div>}
      <div className="min-h-0 flex-1">
        <DocumentEditorPage
          key={documentId}
          documentId={documentId}
          embedded
          callDock={whiteboard}
          onTitleChange={setLiveTitle}
          ws={ws}
          userId={userId}
          displayName={displayName}
          onMessage={onMessage}
          activityPublish={noopPublish}
          activityEvents={noEvents}
        />
      </div>
    </div>
  );
}

export default ChatSideDocument;
