// frontend/src/components/PanelsView.tsx
//
// Lazy-loadable view for the "Previews" tab — Chat, Cursors, Reactions,
// Shared Document, and Activity panels.

import type { CursorMode, RemoteCursor, TextSelectionData } from '../hooks/useCursors';
import type { GatewayMessage } from '../types/gateway';

import { ChatPanel } from '@connorhoehn/ui-components';
import { Card, SectionLabel } from '@connorhoehn/ui-components/shared';
import { CursorModeSelector } from './CursorModeSelector';
import { CursorCanvas } from './CursorCanvas';
import { TableCursorGrid } from './TableCursorGrid';
import { TextCursorEditor } from './TextCursorEditor';
import { CanvasCursorBoard } from './CanvasCursorBoard';
import { SharedTextEditor } from '@connorhoehn/realtime-modules/client';
import { ReactionButtons } from './ReactionButtons';
import { ActivityPanel } from './ActivityPanel';
import { ErrorBoundary } from './ErrorBoundary';
import { usePresenceContext } from '../contexts/PresenceContext';
import { useChatContext } from '../contexts/ChatContext';

// The five panels used to be bare <div>s carrying hand-written
// `React.CSSProperties` objects that re-implemented the surface/border/radius
// of a card and the uppercase-tracked look of a section label. Both are
// ui-components primitives (`Card`, `SectionLabel`), so the local copies were
// dropped -- this is the app's default landing route, and it was the one page
// still painting its own chrome.

export interface PanelsViewProps {
  connectionState: string;
  onReact: (emoji: string) => void;
  cursors: Map<string, RemoteCursor>;
  localCursor: RemoteCursor | null;
  activeMode: CursorMode;
  onModeChange: (mode: CursorMode) => void;
  onFreeformMove: (x: number, y: number) => void;
  onTableClick: (row: number, col: number) => void;
  onTextChange: (position: number, selectionData: TextSelectionData | null, hasSelection: boolean) => void;
  onCanvasMove: (x: number, y: number, tool: import('../hooks/useCursors').CanvasTool, color: string, size: number) => void;
  crdtContent: string;
  applyLocalEdit: (newText: string) => void;
  hasConflict?: boolean;
  onDismissConflict?: () => void;
  idToken: string | null;
  sendMessage: (msg: Record<string, unknown>) => void;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
}

export default function PanelsView({
  connectionState,
  onReact,
  cursors,
  localCursor,
  activeMode,
  onModeChange,
  onFreeformMove,
  onTableClick,
  onTextChange,
  onCanvasMove,
  crdtContent,
  applyLocalEdit,
  hasConflict,
  onDismissConflict,
  idToken,
  sendMessage,
  onMessage,
}: PanelsViewProps) {
  // Presence + chat ride the library hooks via PresenceBridge / ChatBridge;
  // read them from context instead of prop-drilling from App.
  const { presenceUsers, currentClientId, currentUserId, setTyping } = usePresenceContext();
  const { messages: chatMessages, send: onChatSend } = useChatContext();
  // Self-check by userId: presence rows are one-per-human now, so the row's
  // clientId is whichever of that person's sessions won — not necessarily ours.
  const typingUsers = presenceUsers
    .filter((u) => {
      if (u.metadata.isTyping !== true) return false;
      const uid = u.metadata.userId as string | undefined;
      return uid ? uid !== currentUserId : u.clientId !== currentClientId;
    })
    .map((u) => (u.metadata.displayName as string | undefined) ?? u.clientId.slice(0, 8));
  return (
    <>
      {/* Chat section */}
      <Card padding="md" className="mb-4">
        <SectionLabel as="p" className="mb-3">Chat</SectionLabel>
        <ChatPanel
          messages={chatMessages}
          onSend={onChatSend}
          disabled={connectionState !== 'connected'}
          onTyping={setTyping}
          typingUsers={typingUsers}
        />
      </Card>

      {/* Cursors section */}
      <Card padding="md" className="mb-4">
        <SectionLabel as="p" className="mb-3">Cursors</SectionLabel>
        <CursorModeSelector activeMode={activeMode} onModeChange={onModeChange} />
        {activeMode === 'freeform' && (
          <CursorCanvas cursors={cursors} localCursor={localCursor} onMouseMove={onFreeformMove} />
        )}
        {activeMode === 'table' && (
          <TableCursorGrid cursors={cursors} localCursor={localCursor} onCellClick={onTableClick} />
        )}
        {activeMode === 'text' && (
          <TextCursorEditor cursors={cursors} localCursor={localCursor} onPositionChange={onTextChange} />
        )}
        {activeMode === 'canvas' && (
          <CanvasCursorBoard cursors={cursors} localCursor={localCursor} onMouseMove={onCanvasMove} />
        )}
      </Card>

      {/* Reactions section */}
      <Card padding="md" className="mb-4">
        <SectionLabel as="p" className="mb-3">Reactions</SectionLabel>
        <ReactionButtons
          onReact={onReact}
          disabled={connectionState !== 'connected'}
        />
      </Card>

      {/* Shared Document (CRDT) section */}
      <Card padding="md" className="mb-4">
        <SectionLabel as="p" className="mb-3">Shared Document</SectionLabel>
        <SharedTextEditor
          content={crdtContent}
          applyLocalEdit={applyLocalEdit}
          disabled={connectionState !== 'connected'}
          hasConflict={hasConflict}
          onDismissConflict={onDismissConflict}
        />
      </Card>

      {/* Activity section */}
      <ErrorBoundary name="ActivityPanel">
        <ActivityPanel
          idToken={idToken}
          sendMessage={sendMessage}
          onMessage={onMessage}
          connectionState={connectionState as 'connected' | 'connecting' | 'disconnected'}
        />
      </ErrorBoundary>
    </>
  );
}
