// frontend/src/components/doc-editor/DocumentChatPanel.tsx
//
// The room's conversation, beside the document.
//
// ## The gap this closes
//
// A document could PUSH a link out — "Share to #room" in the header, the
// per-destination rows in the ⋯ menu — and that was the whole of the
// connection. You could throw a page into a conversation and then had to
// leave the page to hear anything back. Everything the room said about the
// document you were reading happened somewhere you were not.
//
// This panel is the return path: the same conversation, read and written from
// inside the editor.
//
// ## Which conversation, and why not a new one
//
// A document does not carry a room of its own — no field on DocumentMeta says
// which conversation it belongs to. What it has is the session it is being
// read INSIDE: the room you are in (or calling from) while the page is open.
// That is exactly the channel `useShareToRoom` posts to when the header's
// Share button is pressed with no explicit destination, and it is derived
// here by the same two steps, in DocumentEditorPage:
//
//   lobby   = session.lobbyName ?? (session.roomSlug ? `room:<slug>` : null)
//   channel = roomFeedChannel(lobby)          // useShareToRoom.ts
//
// Reusing `roomFeedChannel` rather than re-deriving `room:<slug>` here is
// load-bearing. It is the function that knows a ROOM's conversation is its
// own durable `room:<slug>` while a DM or ad-hoc lobby has only the in-call
// thread, and that a long lobby name hashes rather than overflowing the
// gateway's 100-character channel limit. A second, hand-written derivation
// that disagreed by one character would read an empty channel and post into
// one nobody is watching — which looks identical to the feature being broken.
//
// ## No room means no chat, said out loud
//
// Opened from the documents list with no room and no call, there IS no
// conversation this page belongs to. The panel says so and offers nothing.
// The alternative — an empty thread with a live composer — accepts a message
// and posts it into `''`, i.e. nowhere, with no error: the exact silent
// failure this codebase keeps re-shipping.

import { useCallback, useEffect, useState } from 'react';
import { ChatPanel, EmptyState } from '@connorhoehn/ui-components';
import { Panel, PanelHeader } from '../ui/Panel';
import { useChat } from '../../hooks/useChat';
import { useAuthedAttachmentSrc } from '../../hooks/useAuthedAttachmentSrc';
import type { ConnectionState, GatewayMessage } from '../../types/gateway';

// The gateway's join push carries CHAT_JOIN_HISTORY_LIMIT (20) messages, so a
// longer thread opens truncated with the rest unreachable until asked for.
// Same two constants MessagesPage uses, for the same reason.
const JOIN_HISTORY_LIMIT = 20;
const HISTORY_PAGE = 50;

export interface DocumentChatPanelProps {
  /**
   * The chat channel that IS this document's conversation, or null when the
   * document is not being read inside a room. Resolved by the caller through
   * `roomFeedChannel` — see the note above.
   */
  channel: string | null;
  /** Human label for the room ("design"), for the panel heading. */
  roomName: string | null;
  sendMessage: (msg: Record<string, unknown>) => void;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  connectionState: ConnectionState;
  displayName: string;
  /** The viewer, so the thread can tell their own messages from everyone else's. */
  userId?: string;
  avatarUrl?: string;
  onClose: () => void;
  /**
   * Render into the margin column rather than as a floating panel.
   *
   * A canvas has a margin beside the page and the layout reflows around what
   * is put there, so the conversation sits NEXT TO the text it is about and
   * closing it gives the page its width back. Floating, this panel is
   * `position: fixed` at z-60 down the right edge — measured covering the
   * document header's own buttons, including the one that opened it. Legacy
   * section documents have no margin to dock into, so they keep the float.
   * This is the same split MyMentionsPanel makes.
   */
  docked?: boolean;
}

/**
 * The live half. Split out so the hooks below only ever run when there IS a
 * channel to run them against — `useChat` joins on mount, and a join with an
 * empty channel is a frame the gateway rejects.
 */
function RoomChatThread({
  channel,
  sendMessage,
  onMessage,
  connectionState,
  displayName,
  userId,
  avatarUrl,
}: {
  channel: string;
  sendMessage: DocumentChatPanelProps['sendMessage'];
  onMessage: DocumentChatPanelProps['onMessage'];
  connectionState: ConnectionState;
  displayName: string;
  userId?: string;
  avatarUrl?: string;
}) {
  // The app adapter, not the library hook directly: it rides
  // realtime-modules' useChat for the wire protocol and adds the three things
  // this panel would otherwise get wrong — sender displayName/avatar on
  // outbound messages, re-join after a socket drop, and the metadata → top
  // level lift that puts `attachments` where ChatPanel actually reads it.
  const chat = useChat({
    sendMessage,
    onMessage,
    currentChannel: channel,
    connectionState,
    displayName,
    ...(avatarUrl ? { avatarUrl } : {}),
  });

  // Images shared in the room are served from a bearer-authenticated route,
  // so an <img src> pointed at the raw URL comes back 403. This resolves it.
  const attachmentSrc = useAuthedAttachmentSrc();

  const [historyLimit, setHistoryLimit] = useState(JOIN_HISTORY_LIMIT);
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => {
    setHistoryLimit(JOIN_HISTORY_LIMIT);
    setLoadingMore(false);
  }, [channel]);
  useEffect(() => { setLoadingMore(false); }, [chat.messages.length]);

  const handleLoadMore = useCallback(() => {
    const next = historyLimit + HISTORY_PAGE;
    setHistoryLimit(next);
    setLoadingMore(true);
    chat.loadHistory(next);
  }, [historyLimit, chat]);

  // A full page came back, so there may be more behind it; a short one means
  // we have reached the start of the thread.
  const hasMore = chat.messages.length >= historyLimit;

  // Disabled rather than hidden: the composer disappearing on a reconnect
  // would read as the room having gone away. ChatPanel relabels the field
  // "Not connected", which is the honest reason.
  const disconnected = connectionState !== 'connected';

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="document-chat-thread">
      <ChatPanel
        fill
        // PanelHeader already names the conversation; the panel's own
        // "Chat (n)" heading would be the second title on the same column.
        showHeader={false}
        messages={chat.messages}
        onSend={chat.send}
        disabled={disconnected}
        currentUserId={userId}
        attachmentSrc={attachmentSrc}
        onLoadMore={handleLoadMore}
        hasMore={hasMore}
        loadingMore={loadingMore}
      />
    </div>
  );
}

export default function DocumentChatPanel({
  channel,
  roomName,
  sendMessage,
  onMessage,
  connectionState,
  displayName,
  userId,
  avatarUrl,
  onClose,
  docked = false,
}: DocumentChatPanelProps) {
  const body = (
    <>
      <PanelHeader title={roomName ? `#${roomName}` : 'Conversation'} onClose={onClose} />
      {channel ? (
        <RoomChatThread
          channel={channel}
          sendMessage={sendMessage}
          onMessage={onMessage}
          connectionState={connectionState}
          displayName={displayName}
          userId={userId}
          avatarUrl={avatarUrl}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col justify-center p-4" data-testid="document-chat-no-room">
          <EmptyState
            title="This document has no conversation yet."
            body="A page picks up a conversation from the room it is opened in. Join a room — or start a call from one — and its chat appears here."
          />
        </div>
      )}
    </>
  );

  // Docked: no wrapper of its own, and a height so the thread can scroll
  // inside the margin instead of growing the column without limit. The column
  // owns the surface, so the panel cannot escape the layout it belongs to.
  return docked ? (
    <div
      data-testid="document-chat-docked"
      className="flex h-[32rem] w-full min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-surface-panel"
    >
      {body}
    </div>
  ) : (
    <Panel width={360}>{body}</Panel>
  );
}
