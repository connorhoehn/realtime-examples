// frontend/src/components/PanelsView.tsx
//
// Lazy-loadable view for the "Previews" tab — Chat, Cursors, Reactions,
// Shared Document, and Activity panels.

import type { CursorMode, RemoteCursor, TextSelectionData } from '../hooks/useCursors';
import type { GatewayMessage } from '../types/gateway';

import { ChatPanel } from '@connorhoehn/ui-components/social';
import { Card, PageHeader, SectionLabel } from '@connorhoehn/ui-components/shared';
import { CursorModeSelector } from './CursorModeSelector';
import { CursorCanvas } from './CursorCanvas';
import { TableCursorGrid } from './TableCursorGrid';
import { TextCursorEditor } from './TextCursorEditor';
import { CanvasCursorBoard } from './CanvasCursorBoard';
import { SharedTextEditor } from '@connorhoehn/realtime-modules/client';
import { ReactionButtons } from './ReactionButtons';
import { ActivityPanel } from '@connorhoehn/ui-components/social';
import { ErrorBoundary } from './ErrorBoundary';
import { PLATFORM_API_URL } from '../utils/platformApi';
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
      {/* The page's title: without one the landing page was the only route
          with no heading, so nothing on it said what it was (type audit). */}
      <PageHeader
        title="Previews"
        description="Each realtime module on its own, live against the gateway."
        className="mb-4"
      />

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
      {/* The library's ActivityPanel, not a local copy (2.354.x). `baseUrl` is
          why the copy existed: the library resolves `import.meta.env` at ITS
          build time, so `VITE_PLATFORM_API_URL` never reached it and every
          consumer hydrated from nothing and rendered an empty feed forever.
          Handing it this app's own resolved origin closes that.

          No `onError`: the panel already raises "Couldn't load activity feed"
          through `useToast`, and this app mounts the library's own
          `<ToastProvider>` once in App.tsx, so a second toast here would
          just say it twice. The prop
          is for a host with error reporting OF ITS OWN — a Sentry, a status
          bar — which this app does not have. */}
      <ErrorBoundary name="ActivityPanel">
        <ActivityPanel
          idToken={idToken}
          sendMessage={sendMessage}
          onMessage={onMessage}
          connectionState={connectionState as 'connected' | 'connecting' | 'disconnected'}
          baseUrl={PLATFORM_API_URL}
        />
      </ErrorBoundary>
    </>
  );
}
