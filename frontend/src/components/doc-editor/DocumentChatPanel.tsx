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
//
// ## A room that cannot be OPENED is a different thing, and it is an error
//
// Having no conversation is a fact about the document. Having one the gateway
// will not let this connection into — `AUTHZ_CHANNEL_DENIED` on a channel you
// are not allowed in, a rejected join for any other reason — is a failure, and
// until now the two were rendered identically to nobody: a channel that failed
// to join produced an empty thread with a live composer, because the panel
// branched only on whether a channel STRING existed. Every message typed into
// it was accepted by the UI, rejected out of band by the gateway, and lost.
// The gateway answers a join with `chat/joined`, and a rejection with an
// out-of-band `type:'error', service:'chat'` frame; both are on the same
// socket this panel is already handed, so the panel watches for them instead
// of assuming the join worked.
//
// The error is claimed NARROWLY — only while this panel's own join is still
// unanswered. Chat errors carry no channel, so a panel that blamed itself for
// every one of them would go red when an unrelated share failed.

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useNavigateOptional } from '../../hooks/useNavigateOptional';
import {
  Banner,
  ChannelHeader,
  Chip,
  CloseIcon,
  Drawer,
  EmptyState,
  IconButton,
  PopOutIcon,
  PresenceAvatars,
  useToastOptional,
} from '@connorhoehn/ui-components/shared';
import { ChatPanel } from '@connorhoehn/ui-components/social';
import { ConversationStart, type ConversationStartProps } from '@connorhoehn/ui-components/social';
import {
  ChatCommandProvider,
  chatCommandsToComposer,
  parseChatCommand,
  useChatCommands,
  useRunChatCommand,
  type AgentRunResult,
  type ChatCommand,
  type ChatCommandScopeContext,
  type ChatSidePanelRef,
  type ComposerArgumentItem,
} from '@connorhoehn/ui-components/social';
import { ContextComposer } from '@connorhoehn/ui-components/social/rich-composer';
import { useConversationComposer } from '../social/useConversationComposer';
import { approveRun, useAgentRunRetry, useAgentRunStatus, type AgentRunDecision } from '../../hooks/useAgentRunStatus';
import { useRunSuggestionReview } from '../../hooks/useRunSuggestionReview';
import { mintRecordingShareLink, recordingIdsFromMessages, recordingPagePath, setRecordingExpiry, stampedRecordingExpiry, useRecordingCards } from '../../hooks/useRecordingCards';
import { RecordingExpiryDialog } from '@connorhoehn/ui-components/video';
import { AddToChatDialog } from '@connorhoehn/ui-components/social';
import { useChatMembers } from '../../hooks/useChatMembers';
import { usePeopleDirectory } from '../../hooks/usePeopleDirectory';
import { editorDocumentCommands } from '../../chat/commands/editorCommands';
import { conversationPath } from '../../chat/conversationPath';
import { runPanelHref } from '../../chat/runPanel';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import { copyText, COPY_FAILED_MESSAGE } from '../../utils/clipboard';
import { useChat } from '../../hooks/useChat';
import { useConversations } from '../../hooks/useConversations';
import { isDmChatChannel } from '../../lib/dmChannel';
import { useForwardMessage, type ForwardableMessage } from '../../hooks/useForwardMessage';
import { ForwardMessageDialog } from '../social/ForwardMessageDialog';
import type { ConversationItem } from '@connorhoehn/ui-components/social';
import { useChatReadReceipts, useGatewayOptional, usePins, useReactions, type UsePinsResult } from '@connorhoehn/realtime-modules/client';
import { useJumpToMessage } from '../../hooks/useJumpToMessage';
import { useOptionalIdentity } from '../../contexts/IdentityContext';
import { useAuthedAttachmentSrc } from '../../hooks/useAuthedAttachmentSrc';
import type { ConnectionState, GatewayMessage } from '../../types/gateway';

// The gateway's join push carries CHAT_JOIN_HISTORY_LIMIT (20) messages, so a
// longer thread opens truncated with the rest unreachable until asked for.
// Same two constants MessagesPage uses, for the same reason.
const JOIN_HISTORY_LIMIT = 20;
const HISTORY_PAGE = 50;

/**
 * This panel's command layer: the editor's list (`/doc`, relabelled for the
 * page it sits inside — see chat/commands/editorCommands.ts), shared with the
 * page's docked composer. Merged over whatever a provider above registered —
 * an app-level `/search` stays available in the editor's chat.
 */
const DOC_PANEL_COMMANDS: ChatCommand[] = editorDocumentCommands(PLATFORM_API_URL);

/**
 * Open a document referenced in this thread.
 *
 * Both routes into a conversation — the gateway's "Bob created X here" notice
 * and a person's Share-to-room card — render as `DocumentActivityCard`, and
 * that card draws its "Open" button ONLY when it is handed a way to open
 * something. This panel handed it nothing, so a document card in the editor's
 * own chat was a picture of a document with no way to reach it: the identical
 * card in MessagesPage (which does pass a handler) has the button. Verified
 * in the browser — same message, same channel, same renderer, one with an
 * Open and one without, decided entirely by this prop.
 *
 * New tab, matching MessagesPage: a document is a place you go INTO, and
 * navigating there in place would replace the document you are reading — and
 * the thread you are reading it beside — with no way back but the browser
 * button.
 */

export interface DocumentChatPanelProps {
  /**
   * The chat channel that IS this document's conversation, or null when the
   * document is not being read inside a room. Resolved by the caller through
   * `roomFeedChannel` — see the note above.
   */
  channel: string | null;
  /** Human label for the room ("design"), for the panel heading. */
  roomName: string | null;
  /** The document this panel sits beside — `/doc …` here edits it. */
  documentId?: string;
  idToken?: string | null;
  /** People in the document right now, for the header. */
  participants?: ReadonlyArray<{ userId: string; displayName: string; color?: string; avatarUrl?: string }>;
  /**
   * One sentence saying the document's conversation is NOT the room the
   * reader came from, or null when there is nothing to say. Composed by
   * `homeRoomNotice` in documentRoom.ts — see that function for the rule and
   * for why the silent version of this preference was a bug.
   */
  homeRoomNotice?: string | null;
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
  /** Docked into a column that hands it the height (the explorer's aside): fill it rather than the fixed 32rem. */
  fill?: boolean;
  /**
   * With no channel, the ways to get one: start a room about the page, add
   * the page to a room, send it to someone. See `ConversationStart`. Absent,
   * the panel only says there is no conversation — the read-only embed.
   */
  start?: Pick<ConversationStartProps, 'onStart' | 'rooms' | 'onAddToRoom' | 'people' | 'onShareWith' | 'busy' | 'receipt'>;
  /**
   * Hands the host this thread's send once the channel is joined (and `null`
   * when it can no longer send) — for the page editor's floating composer,
   * whose Chat mode posts into this same conversation.
   */
  registerSend?: (send: ((content: string, extra?: Record<string, unknown>) => void) | null) => void;
}

/**
 * The forward dialog, plus the destination list it needs.
 *
 * ## Why this is its own component
 *
 * `useConversations` fetches on mount and polls every twenty seconds. Called
 * from the panel it would have the document editor polling the chat index all
 * day to fill a list nobody is looking at — and, measured, it put three
 * unrelated fetches into every one of this panel's own tests. A component
 * boundary is how a hook becomes conditional in React: this is mounted only
 * while a message is actually waiting for a destination.
 *
 * ## Why the conversations index is the destination list
 *
 * `ChatService.handleSendMessage` runs `_checkMembership` and refuses a send
 * into a channel whose membership rows do not include the sender, and the
 * join before it is refused by `handleJoinChannel` first. The index is this
 * client's account of where it CAN post, so offering anything wider would be
 * a list of buttons that fail.
 *
 * The honest limit: this panel has no rooms or teams API, which is what the
 * chat page uses to name channels nobody has spoken in yet, so a silent
 * channel is missing here. A smaller list, not a wrong one.
 */
function ForwardFromDocumentChat({
  message,
  anchor,
  channel,
  viewerId,
  idToken,
  sendMessage,
  onMessage,
  connectionState,
  displayName,
  onDone,
}: {
  message: ForwardableMessage;
  /** The Forward button the picker opens against — see the panel's own ref. */
  anchor: RefObject<HTMLElement | null>;
  channel: string;
  viewerId: string;
  idToken: string | null;
  sendMessage: DocumentChatPanelProps['sendMessage'];
  onMessage: DocumentChatPanelProps['onMessage'];
  connectionState: ConnectionState;
  displayName: string;
  onDone: () => void;
}) {
  const toastApi = useToastOptional();
  const people = usePeopleDirectory({ includeSelf: true });
  const { conversations } = useConversations(idToken);
  const forwarder = useForwardMessage({ sendMessage, onMessage, connectionState, displayName });

  const destinations = useMemo<ConversationItem[]>(
    () => conversations.map((row) => (
      isDmChatChannel(row.channel)
        ? {
          channel: row.channel,
          peers: row.peers
            .filter((id) => id !== viewerId)
            .map((id) => {
              const p = people.find((x) => x.userId === id);
              return { userId: id, displayName: p?.displayName ?? id, avatarUrl: p?.avatarUrl };
            }),
          lastMessagePreview: row.lastMessagePreview,
          lastMessageAt: row.lastMessageAt,
        }
        : {
          channel: row.channel,
          kind: 'channel' as const,
          // `room:` is plumbing; the room is called what comes after it.
          name: row.channel.startsWith('room:') ? row.channel.slice('room:'.length) : row.channel,
          peers: [],
          lastMessagePreview: row.lastMessagePreview,
          lastMessageAt: row.lastMessageAt,
        }
    )),
    [conversations, people, viewerId],
  );

  /** What THIS conversation is called, for the forward's attribution. */
  const originLabel = channel.startsWith('room:') ? `#${channel.slice('room:'.length)}` : channel;

  return (
    <ForwardMessageDialog
      open
      anchor={anchor}
      onClose={() => { forwarder.clearError(); onDone(); }}
      destinations={destinations}
      originChannel={channel}
      originLabel={originLabel}
      messageId={message.id ?? ''}
      author={message.displayName ?? 'Unknown'}
      preview={message.content}
      forwarding={forwarder.forwarding}
      error={forwarder.error}
      onPick={async (destination) => {
        const row = destinations.find((d) => d.channel === destination);
        const label = row?.kind === 'channel'
          ? `#${row.name}`
          : (row?.peers.map((p) => p.displayName).join(', ') || destination);
        const ok = await forwarder.forward(
          {
            messageId: message.id ?? '',
            channel,
            channelLabel: originLabel,
            author: message.displayName ?? 'Unknown',
            authorUserId: message.userId,
            text: message.content,
            timestamp: message.timestamp,
          },
          { channel: destination, label },
        );
        // Only once the gateway has echoed it back. Closing on the click would
        // report a delivery nothing has confirmed.
        if (!ok) return;
        onDone();
        toastApi?.toast(`Forwarded to ${label}.`, { type: 'success' });
      }}
      data-testid="document-forward-message"
    />
  );
}

interface RoomChatThreadProps {
  channel: string;
  documentId?: string;
  idToken?: string | null;
  sendMessage: DocumentChatPanelProps['sendMessage'];
  onMessage: DocumentChatPanelProps['onMessage'];
  connectionState: ConnectionState;
  displayName: string;
  userId?: string;
  avatarUrl?: string;
  registerSend?: DocumentChatPanelProps['registerSend'];
}

/**
 * The live half. Split out so the hooks below only ever run when there IS a
 * channel to run them against — `useChat` joins on mount, and a join with an
 * empty channel is a frame the gateway rejects.
 *
 * ## Why pins arrive as a prop
 *
 * `usePins` is the only thing this panel needs that reaches for
 * GatewayContext and THROWS without it — the socket-carrying hooks beside it
 * (`useReactions`, `useChatReadReceipts`) all take their transport as an
 * argument. The provider is mounted at the app root, so it is there wherever
 * this panel really renders and absent only in a bare subtree: a preview,
 * this panel's own tests. Rather than give the panel a hidden context
 * dependency that crashes those, the hook is called behind a component
 * boundary — the same way `ForwardFromDocumentChat` above makes a polling
 * hook conditional — and a thread with no gateway gets pins it cannot change
 * rather than no thread at all.
 */
function RoomChatThread(props: RoomChatThreadProps) {
  return useGatewayOptional()
    ? <PinnedRoomChatThread {...props} />
    : <RoomChatThreadBody {...props} pins={null} />;
}

function PinnedRoomChatThread(props: RoomChatThreadProps) {
  // Pins are channel state served by the gateway's REST half, which is not
  // this app's business to know how to call. Same hook, same channel key, as
  // the chat page — see the note on `onTogglePin` for where they show up.
  return <RoomChatThreadBody {...props} pins={usePins(props.channel)} />;
}

function RoomChatThreadBody({
  pins,
  channel,
  sendMessage,
  onMessage,
  connectionState,
  displayName,
  userId,
  avatarUrl,
  documentId,
  idToken,
  registerSend,
}: RoomChatThreadProps & { pins: UsePinsResult | null }) {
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

  // Reactions, with the socket passed in rather than read from context. The
  // library hook used to insist on GatewaySocketProvider and throw without
  // it, which is why this panel had no reactions at all — it renders in
  // subtrees (and in its own tests) that have no such provider. 0.49.0 takes
  // `socket` explicitly, the same handles this panel already holds.
  // WHO YOU ARE in this thread: the auth subject, NOT this panel's `userId`
  // prop. That prop is the editor page's per-tab clientId — a fresh UUID in
  // every tab — and the gateway stamps messages and reactions with the
  // subject, so the two never match. Two visible consequences, both fixed by
  // reading the subject here: every one of your own messages repeated your
  // name and avatar as though a stranger had written it (`currentUserId`
  // decides that), and clicking your own reaction chip added a second
  // reaction instead of taking yours back. `useHitlMirror` in the editor page
  // sidesteps the same prop for the same reason; the comment there says so.
  const viewerId = useOptionalIdentity()?.userId ?? userId ?? '';
  const { reactions, reactionsFor, toggle: toggleReaction } = useReactions(channel, {
    socket: { send: sendMessage, onMessage },
  });

  // Read receipts for the document's conversation. `active` is true whenever
  // this thread is mounted, because this panel only renders when the side
  // column is open — it IS on screen. The honest caveat: somebody editing the
  // document with the conversation open beside it is shown as having read it,
  // which is the same bargain every side-panel chat makes, Teams included.
  const readReceipts = useChatReadReceipts(channel, {
    socket: { send: sendMessage, onMessage },
    currentUserId: viewerId,
    active: true,
    newestMessage: (() => {
      const last = chat.messages[chat.messages.length - 1];
      return last?.timestamp ? { ...(last.id ? { id: last.id } : {}), timestamp: last.timestamp } : null;
    })(),
  });
  const reactionsForMessage = useCallback(
    (messageId: string) =>
      reactionsFor(messageId).map((r) => ({
        emoji: r.emoji,
        userId: (r as { userId?: string; clientId?: string }).userId
          ?? (r as { clientId?: string }).clientId
          ?? '',
        displayName: (r as { displayName?: string }).displayName,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reactionsFor, reactions],
  );
  // A chip is a toggle: clicking the one you placed takes it back. The hook
  // works out which way from the list it holds; this only says who "you" are.
  const handleToggleReaction = useCallback(
    (messageId: string, emoji: string) => toggleReaction(emoji, { targetId: messageId, userId: viewerId }),
    [toggleReaction, viewerId],
  );

  const [historyLimit, setHistoryLimit] = useState(JOIN_HISTORY_LIMIT);
  const [loadingMore, setLoadingMore] = useState(false);
  /**
   * The server has given us the whole thread — there is nothing older.
   *
   * This is read from the gateway's answer rather than inferred from the
   * message count, and that is the fix for two ways the "Load earlier
   * messages" button used to lie about a thread it had already fully loaded:
   *
   *   * `messages.length >= historyLimit` counts LIVE arrivals too. A room
   *     with 15 messages, fully on screen, grew past 20 as this document
   *     posted its own system notices into it — a mention, a comment, a
   *     lifecycle change — and the button appeared offering earlier messages
   *     that do not exist. The document's own notices were enough to fake it.
   *   * The spinner never stopped when a load returned exactly what was
   *     already there: `loadingMore` was cleared by an effect on
   *     `messages.length`, and a history reload that adds nothing does not
   *     change the length. A thread of exactly 20 hit this on the first click.
   *
   * The honest signal is the `chat/history` frame itself: the gateway answers
   * a request for N with at most N, so FEWER than we asked for is the start of
   * the thread. The same frame is the receipt that clears the spinner.
   */
  const [atStart, setAtStart] = useState(false);
  /** What we last asked the gateway for. A join push carries JOIN_HISTORY_LIMIT. */
  const requestedRef = useRef(JOIN_HISTORY_LIMIT);

  /**
   * The message being quoted, held here until send — same split MessagesPage
   * makes (`MessagesPage.tsx:~843`): "reply" starts on a MESSAGE (a click in
   * the thread) and ends in the composer, so the state belongs to neither
   * component alone. Rides `metadata.replyTo` on send, which DdbChatStore
   * persists and replays verbatim, and ChatPanel already renders as a
   * QuoteBlock on the message itself — this panel only needs to set it and
   * show it above the composer while it is pending.
   */
  const [replyTo, setReplyTo] = useState<{
    messageId: string; author: string; text: string; timestamp?: string;
  } | null>(null);

  /**
   * The message waiting for a destination. Same split as `replyTo`, one step
   * further: forwarding starts on a message in this thread and finishes in a
   * dialog over the document.
   */
  const [forwardingMessage, setForwardingMessage] = useState<ForwardableMessage | null>(null);
  // The Forward button the picker hangs off. A ref rather than state: it is
  // read during the picker's layout, never rendered, so storing it alongside
  // `forwardingMessage` would re-render the whole panel to move a popover.
  const forwardAnchor = useRef<HTMLElement | null>(null);

  // ---- Membership, and history, watched on the same socket ----------------
  //
  // `useChat` reports neither: it joins on mount and surfaces no error, so a
  // rejected join is indistinguishable from an empty room. Both facts arrive
  // as ordinary frames on the socket this panel is already handed.
  type JoinState = 'joining' | 'joined' | 'failed';
  const [joinState, setJoinState] = useState<JoinState>('joining');
  const [joinError, setJoinError] = useState<string | null>(null);
  const joinStateRef = useRef<JoinState>('joining');
  joinStateRef.current = joinState;

  useEffect(() => {
    setHistoryLimit(JOIN_HISTORY_LIMIT);
    setLoadingMore(false);
    setAtStart(false);
    setJoinState('joining');
    setJoinError(null);
    requestedRef.current = JOIN_HISTORY_LIMIT;
    // A reply pending against the OLD channel's message is meaningless once
    // this panel is pointed at a different conversation.
    setReplyTo(null);
  }, [channel]);

  useEffect(() => {
    const settleHistory = (count: number) => {
      setAtStart(count < requestedRef.current);
      setLoadingMore(false);
    };
    return onMessage((msg: GatewayMessage) => {
      if (!msg) return;
      if (msg.type === 'chat' && msg.channel === channel) {
        if (msg.action === 'joined') {
          setJoinState('joined');
          setJoinError(null);
          // A join resets the server's view of this thread to the last
          // JOIN_HISTORY_LIMIT, whoever caused it — the notices hook re-joins
          // when this panel is closed, and a reconnect re-joins too. Paging
          // state has to follow the server, or an expanded reader would be
          // told they were at the start of a thread that had just been cut
          // back to twenty messages.
          setHistoryLimit(JOIN_HISTORY_LIMIT);
          setAtStart(false);
          setLoadingMore(false);
          requestedRef.current = JOIN_HISTORY_LIMIT;
          return;
        }
        if (msg.action === 'history') {
          settleHistory(Array.isArray(msg.messages) ? msg.messages.length : 0);
        }
        return;
      }
      // The legacy flat envelope the library still accepts, so this panel does
      // not quietly stop paging against an older gateway.
      if (msg.type === 'chat:history' && msg.channel === channel) {
        settleHistory(Array.isArray(msg.messages) ? msg.messages.length : 0);
        return;
      }
      // Chat errors arrive out of band with no channel on them, so they can
      // only be claimed while our own join is the outstanding chat request.
      // Anything later belongs to a share, a notice, or another panel.
      if (msg.type === 'error' && (msg as { service?: unknown }).service === 'chat') {
        if (joinStateRef.current !== 'joining') return;
        setJoinState('failed');
        setJoinError(msg.error?.message ?? null);
      }
    });
  }, [onMessage, channel]);

  // The same frame `useChat` would send. Re-joining is idempotent — the
  // gateway re-acks and re-pushes history — so this is a retry, not a repair.
  const handleRetry = useCallback(() => {
    setJoinState('joining');
    setJoinError(null);
    sendMessage({ service: 'chat', action: 'join', channel });
  }, [sendMessage, channel]);

  const handleLoadMore = useCallback(() => {
    const next = historyLimit + HISTORY_PAGE;
    setHistoryLimit(next);
    setLoadingMore(true);
    requestedRef.current = next;
    chat.loadHistory(next);
  }, [historyLimit, chat]);

  // A full page came back, so there may be more behind it — unless the gateway
  // has already told us we have the whole thread.
  const hasMore = !atStart && chat.messages.length >= historyLimit;

  // Disabled rather than hidden: the composer disappearing on a reconnect
  // would read as the room having gone away. ChatPanel relabels the field
  // "Not connected", which is the honest reason.
  const disconnected = connectionState !== 'connected';
  const navigate = useNavigateOptional();
  const toastApi = useToastOptional();

  // "/doc …" here edits THIS document, through the same pipeline the
  // Messages page uses; the command lands in the thread as the run's card.
  const agentRuns = useMemo(
    () => chat.messages
      .map((m) => m.metadata as Record<string, unknown> | undefined)
      .filter((md): md is Record<string, unknown> => !!md && md.kind === 'agent-run' && typeof md.runId === 'string')
      .map((md) => ({
        runId: md.runId as string,
        pipelineId: typeof md.pipelineId === 'string' ? md.pipelineId : 'document-agent-edit',
        ...(typeof md.documentId === 'string' ? { documentId: md.documentId } : {}),
      })),
    [chat.messages],
  );
  // A retried run is tracked under the card's original run id — see useAgentRunRetry.
  const [runAliases, setRunAliases] = useState<Record<string, string>>({});
  const trackedRuns = useMemo(
    () => [...agentRuns, ...agentRuns.flatMap((run) => (runAliases[run.runId] ? [{ ...run, runId: runAliases[run.runId] }] : []))],
    [agentRuns, runAliases],
  );
  const agentRunStatusRaw = useAgentRunStatus(trackedRuns, idToken ?? null);
  const agentRunStatus = useCallback((runId: string) => agentRunStatusRaw(runAliases[runId] ?? runId), [agentRunStatusRaw, runAliases]);
  const recordingIds = useMemo(() => recordingIdsFromMessages(chat.messages), [chat.messages]);
  const recordingCards = useRecordingCards(recordingIds, { idToken: idToken ?? null });
  const [expiryRecordingId, setExpiryRecordingId] = useState<string | null>(null);
  // Who is in the room's conversation; a mention of someone who is not opens
  // the Teams "add to chat" step with the history choice.
  const membership = useChatMembers(channel);
  // `includeSelf`: a deleted message of YOUR OWN still needs your name for
  // its placeholder row. The add-people list filters you out on its own.
  const people = usePeopleDirectory({ includeSelf: true });

  // A receipt carries a name only if the reader's token did. The directory
  // is right here, so "Seen by" says what a person is called rather than
  // what the system calls them.
  const namedReceipts = useMemo(
    () => readReceipts.receipts.map((r) => ({
      ...r,
      displayName: r.displayName ?? people.find((p) => p.userId === r.userId)?.displayName ?? r.userId,
    })),
    [readReceipts.receipts, people],
  );
  const threadMessages = useMemo(
    () => chat.messages.map((m) => ((m.deletedAt || (m.metadata as { deleted?: unknown } | undefined)?.deleted === true) && !m.displayName && m.userId
      ? { ...m, displayName: people.find((p) => p.userId === m.userId)?.displayName ?? m.userId }
      : m)),
    [chat.messages, people],
  );
  // A reply renders as a quote of what it answers, and ChatPanel only makes
  // that quote a control when it is given somewhere to go — so without this
  // the document's conversation drew the quote and nothing happened when you
  // pressed it. Scoped by ref rather than by testid: the editor page can have
  // this panel docked in one place and floating in another, and a jump has to
  // land in the transcript the quote was clicked in.
  const threadRef = useRef<HTMLDivElement>(null);
  const { jumpToMessage, highlightedMessageId } = useJumpToMessage(threadRef);
  const [addToChat, setAddToChat] = useState<{ open: boolean; preselected: string[] }>({ open: false, preselected: [] });
  const addToChatPeople = useMemo(
    () => people
      .filter((p) => p.userId !== userId && !(membership.memberIds?.has(p.userId) ?? false))
      .map((p) => ({ id: p.userId, name: p.displayName, avatarUrl: p.avatarUrl, subtitle: p.online ? 'Online' : p.lastSeenLabel })),
    [people, userId, membership.memberIds],
  );
  const saveRecordingExpiry = useCallback(async (expiresAt: string | null) => {
    if (!expiryRecordingId) return;
    const saved = await setRecordingExpiry(idToken ?? null, expiryRecordingId, expiresAt);
    recordingCards.applyDetail(expiryRecordingId, { expiresAt: saved });
    toastApi?.toast(saved ? 'Expiry updated.' : 'This recording will be kept until it is deleted.', { type: 'success' });
  }, [expiryRecordingId, idToken, recordingCards, toastApi]);
  const shareRecording = useCallback((recordingId: string) => {
    void mintRecordingShareLink(idToken ?? null, recordingId)
      .then(async (url) => {
        try { await navigator.clipboard.writeText(url); } catch { /* the toast still carries it */ }
        toastApi?.toast('Share link copied — it works for 7 days.', { type: 'success' });
      })
      .catch((err: unknown) => toastApi?.toast(err instanceof Error ? err.message : 'Could not create a share link', { type: 'error' }));
  }, [idToken, toastApi]);
  // The composed file, opened for saving. A card in a document's conversation
  // offered every other action on a recording and not this one, which made
  // the same card mean different things in two places.
  const downloadRecording = useCallback((recordingId: string) => {
    const url = recordingCards.detailFor(recordingId)?.composedUrl;
    if (url) window.open(url, '_blank', 'noopener');
    else toastApi?.toast('The composed video is not available yet.', { type: 'error' });
  }, [recordingCards, toastApi]);
  const toastNotify = useCallback(
    (message: string, type: 'success' | 'info' | 'error') => toastApi?.toast(message, { type }),
    [toastApi],
  );
  // Approve / Reject on a card whose run paused for a big edit; the frames confirm the decision.
  const decideRun = useCallback((runId: string, decision: AgentRunDecision) => {
    if (!idToken) { toastApi?.toast('Not signed in.', { type: 'error' }); return; }
    const stepId = agentRunStatus(runId)?.approvalStepId ?? 'approve';
    void approveRun(idToken, { runId, stepId, decision })
      .catch((err: unknown) => toastApi?.toast(err instanceof Error ? err.message : `Could not ${decision} the edit`, { type: 'error' }));
  }, [agentRunStatus, idToken, toastApi]);
  // Retry on a failed card: a new run from the failed step, followed by the same card.
  const retryRun = useAgentRunRetry(agentRuns, idToken ?? null, agentRunStatus, runAliases, setRunAliases,
    (message, type) => toastApi?.toast(message, { type }));
  // Accept / Reject the suggestions a completed run left in THIS document;
  // the card and the margin take the SAME route, so they cannot end up
  // claiming different things — see useRunSuggestionReview. It also listens for
  // resolves made in the margin and records those on these runs, which is what
  // stops a card offering Accept for a suggestion somebody already rejected.
  const reviewRunDecision = useRunSuggestionReview({
    runs: agentRuns,
    statusFor: agentRunStatus,
    idToken: idToken ?? null,
    byName: displayName,
    documentId,
    notify: toastNotify,
  });

  // ── Slash commands ───────────────────────────────────────────────────
  //
  // The registry (ChatCommandProvider, above) says what a command does; this
  // panel says what it sees. There is no side pane here — the document beside
  // the conversation IS the document this panel sits inside — so the page is
  // presented to the registry as the open document (`/doc` targets it through
  // the library's own `document-open` scope), and a command that would open a
  // panel navigates to the document instead.
  const commands = useChatCommands();
  const runCommand = useRunChatCommand();
  const openPanel = useCallback((panel: ChatSidePanelRef) => {
    if (panel.kind === 'document') navigate(`/documents/${panel.id}`);
  }, [navigate]);
  const scopeCtx = useMemo<ChatCommandScopeContext>(() => ({
    channel,
    user: { id: userId ?? '', displayName },
    idToken: idToken ?? null,
    sidePanel: {
      current: documentId ? { kind: 'document', id: documentId } : null,
      open: openPanel,
      close: () => {},
    },
    toast: toastApi ? (message, opts) => toastApi.toast(message, opts) : undefined,
    navigate: (path) => navigate(path),
  }), [channel, userId, displayName, idToken, documentId, openPanel, toastApi, navigate]);
  const composerCommands = useMemo(() => chatCommandsToComposer(commands, scopeCtx), [commands, scopeCtx]);
  const openRunResult = useCallback((result: AgentRunResult) => {
    if (result.kind === 'document') navigate(`/documents/${result.documentId}`);
    else if (result.kind === 'panel') openPanel(result.panel);
    else window.open(result.href, '_blank', 'noopener,noreferrer');
  }, [navigate, openPanel]);
  const handleSend = useCallback((content: string, extra?: Record<string, unknown>, command?: { trigger: string; argument?: ComposerArgumentItem }) => {
    if (parseChatCommand(content, commands)) {
      // A command is not a reply — `/doc …` targets the document, not the
      // quoted message, so the quote would be stale context on whatever the
      // run posts back.
      setReplyTo(null);
      void runCommand(content, { ...scopeCtx, ...(command?.argument ? { argument: command.argument } : {}) })
        .then((outcome) => {
          if (!outcome) return;
          // A PRIVATE outcome is never broadcast from here.
          //
          // `visibility: 'private'` means "show this to the person who ran it
          // and nobody else" — MessagesPage keeps it as a local card with
          // "Post to conversation" and "Dismiss" under it. This panel has no
          // such card, and every branch below sends straight to the channel,
          // so an outcome marked private would be published to everyone in
          // the conversation: the exact opposite of what it asked for.
          //
          // No command reachable HERE returns one today — this panel provides
          // only `/doc` — so this is a guard, not a fix for a live bug. It
          // exists because adding one line to DOC_PANEL_COMMANDS would
          // otherwise turn a privacy promise into a broadcast, silently.
          if (outcome.kind === 'run' && outcome.visibility === 'private') {
            toastApi?.toast(
              'That command keeps its result private, which this conversation cannot do yet. Run it from the chat page.',
              { type: 'error' },
            );
            return;
          }
          if (outcome.kind === 'run') chat.send(outcome.echo ?? content, { ...(extra ?? {}), ...outcome.card, kind: 'agent-run', runId: outcome.runId, pipelineId: outcome.pipelineId });
          else if (outcome.kind === 'message') chat.send(outcome.text, { ...(extra ?? {}), ...(outcome.metadata ?? {}) });
          else if (outcome.kind === 'panel') openPanel(outcome.panel);
        })
        .catch((err: unknown) => toastApi?.toast(err instanceof Error ? err.message : 'That command failed', { type: 'error' }));
      return;
    }
    chat.send(content, replyTo ? { ...(extra ?? {}), replyTo } : extra);
    setReplyTo(null);
  }, [chat, commands, runCommand, scopeCtx, openPanel, toastApi, replyTo]);

  // The page's floating composer sends through THIS thread's send — the same
  // join, the same command router — rather than opening a second `useChat` on
  // the channel (whose unmount would `leave` it under this one). Offered only
  // once the gateway has confirmed the join: a send before that is rejected.
  const handleSendRef = useRef(handleSend);
  handleSendRef.current = handleSend;
  useEffect(() => {
    if (!registerSend || joinState !== 'joined' || membership.removed || disconnected) return;
    registerSend((content, extra) => handleSendRef.current(content, extra));
    return () => registerSend(null);
  }, [registerSend, joinState, membership.removed, disconnected]);

  // The composer's transports (uploads on this channel, @mentions with the
  // "add to chat" step, `#` documents), as ContextComposer props.
  const conversationComposer = useConversationComposer({
    channel,
    onSend: handleSend,
    disabled: disconnected,
    memberIds: membership.memberIds,
    onMentionNonMember: (id) => setAddToChat({ open: true, preselected: [id] }),
  });

  // A join this connection was refused. The thread below it would be empty
  // (the join is what delivers the messages) and its composer would accept
  // text the gateway then drops, so the panel offers neither and says why.
  if (joinState === 'failed') {
    return (
      <div
        className="flex min-h-0 flex-1 flex-col justify-center p-4"
        data-testid="document-chat-unreachable"
      >
        <EmptyState
          title="This conversation could not be opened."
          body={
            joinError
              ? `The gateway refused to open it: ${joinError}`
              : 'The gateway refused to open it. You may not have access to this room.'
          }
          actionLabel="Try again"
          onAction={handleRetry}
          actionTestId="document-chat-retry"
        />
      </div>
    );
  }

  return (
    <div ref={threadRef} className="flex min-h-0 flex-1 flex-col" data-testid="document-chat-thread">
      {pins?.error && (
        <Banner variant="error" title="Pinned messages could not be updated" data-testid="document-chat-pins-error">
          {pins.error.message}
        </Banner>
      )}
      <ChatPanel
        // Same contract as the chat page: one panel per conversation, so the
        // composer draft and the unread boundary cannot ride a channel change.
        // A document's conversation changes channel when the page is moved
        // into a different room.
        key={channel}
        fill
        // The header above names the conversation; the panel's own "Chat (n)"
        // heading would be the second title on the same column.
        showHeader={false}
        messages={threadMessages}
        onSend={handleSend}
        typingUsers={chat.typingUsers}
        onTyping={chat.setTyping}
        disabled={disconnected}
        currentUserId={viewerId}
        // A document's conversation is a CHANNEL — many small threads about
        // one page, arriving over days — so it threads and keeps every post
        // in line, exactly as the chat page's channels do. The call chat does
        // not, and should not: a call's chat is one conversation that lasts
        // an hour, and Teams leaves meeting chat flat for the same reason.
        threaded
        alignOwnMessages={false}
        attachmentSrc={attachmentSrc}
        onOpenDocument={(id) => navigate(`/documents/${id}`)}
        onEditMessage={(m, text) => { if (m.id) chat.editMessage(m.id, text); }}
        onDeleteMessage={(m) => { if (m.id) chat.deleteMessage(m.id); }}
        reactionsFor={reactionsForMessage}
        onToggleReaction={handleToggleReaction}
        readReceipts={namedReceipts}
        readReceiptsEnabled={readReceipts.enabled}
        onJumpToMessage={jumpToMessage}
        highlightedMessageId={highlightedMessageId}
        // Pinning is how a decision in a long thread stays findable after it
        // has scrolled away. This panel has no Pinned tab of its own — that is
        // ConversationSurface, which the chat page wraps its transcript in and
        // this one does not — so a pin shows up HERE as the marker ChatPanel
        // draws on the message, and in full on the chat page's Pinned tab for
        // the same channel, which is the same `room:<slug>` this panel joined.
        {...(pins ? {
          pinnedMessageIds: pins.pinnedIds,
          onTogglePin: (m: { id?: string; content: string; displayName?: string; timestamp?: string }) => {
            const messageId = m.id ?? '';
            if (!messageId) return;
            if (pins.pinnedIds.has(messageId)) void pins.unpin(messageId);
            // `sentAt` is when it was SAID: the panel stamps a pinned entry
            // with that rather than the pin time, so it can be matched against
            // the transcript, and this side is the one holding the message.
            else void pins.pin({ messageId, text: m.content, author: m.displayName ?? 'Unknown', sentAt: m.timestamp });
          },
        } : {})}
        onOpenRecording={(id) => navigate(recordingPagePath(id))}
        // A message here is a message in a real channel, so its link is the
        // chat page's — the document's conversation is a view onto that
        // thread, not a separate place with an address of its own.
        onCopyLink={(m) => {
          if (!m.id) return;
          const url = `${window.location.origin}${conversationPath(channel, userId ?? '')}?jump=${encodeURIComponent(m.id)}`;
          // Said "Link copied." before the write was attempted, and whatever
          // it answered — including when there was no clipboard API at all.
          void copyText(url).then((r) => {
            toastApi?.toast(r.ok ? 'Link copied.' : COPY_FAILED_MESSAGE, { type: r.ok ? 'success' : 'error' });
          });
        }}
        onCopyRecordingLink={(id) => {
          void copyText(`${window.location.origin}${recordingPagePath(id)}`).then((r) => {
            toastApi?.toast(r.ok ? 'Link copied.' : COPY_FAILED_MESSAGE, { type: r.ok ? 'success' : 'error' });
          });
        }}
        onShareRecording={shareRecording}
        onDownloadRecording={downloadRecording}
        onOpenRecordingTranscript={(id) => navigate(recordingPagePath(id, 'transcript'))}
        onManageRecordingExpiry={setExpiryRecordingId}
        recordingStatus={recordingCards.statusFor}
        agentRunStatus={agentRunStatus}
        onDecideRun={decideRun}
        onReviewRun={reviewRunDecision}
        onRetryRun={retryRun}
        onOpenResult={openRunResult}
        // There is no side pane here, so the run opens beside THIS
        // conversation on the chat page — the condensed run next to the
        // thread with its card scrolled into view; the full pipeline page
        // is one click away from there.
        onOpenRun={(runId) => {
          const run = agentRuns.find((r) => r.runId === runId);
          navigate(runPanelHref(run?.pipelineId ?? 'document-agent-edit', runId, { channel, conversationPath: (c) => conversationPath(c, userId ?? '') }));
        }}
        onLoadMore={handleLoadMore}
        hasMore={hasMore}
        loadingMore={loadingMore}
        onReply={(m) => setReplyTo({
          messageId: m.id ?? '',
          author: m.displayName ?? 'Unknown',
          text: m.content,
          timestamp: m.timestamp,
        })}
        // Which messages offer this is ChatPanel's call — words only, never a
        // card or a notice. This panel only says where they can go.
        onForwardMessage={(m: ForwardableMessage, trigger: HTMLElement) => {
          forwardAnchor.current = trigger;
          setForwardingMessage(m);
        }}
        // With no messages yet, say what THIS conversation is for — the
        // document's own thread, not the room the reader may have come from
        // (`homeRoomNotice`, above, already covers that distinction once
        // there IS a message). ChatPanel's bare "No messages yet" says
        // nothing a reader could act on.
        emptyState={(
          <EmptyState
            size="sm"
            testId="document-chat-intro"
            title="This is where this page talks back"
            body="Notes, questions, decisions about this document — say them here and they stay with the page, for whoever opens it next."
          />
        )}
        composer={membership.removed ? (
          <Banner variant="warning" layout="stacked" data-testid="document-chat-removed">
            You were removed from this conversation. What is said here from now on is not yours to see.
          </Banner>
        ) : (
          // The one composer, as a conversation: Chat only here (the page's
          // own composer is where Agent lives), the reply quote above it.
          <ContextComposer
            context={{ kind: 'conversation', id: channel, title: channel }}
            {...conversationComposer}
            modes={['chat']}
            modePlaceholders={{ chat: 'Write a message…' }}
            commands={composerCommands}
            reply={replyTo ? {
              author: replyTo.author,
              quote: replyTo.text,
              messageId: replyTo.messageId,
              ...(replyTo.timestamp ? { timestamp: replyTo.timestamp } : {}),
              onDismiss: () => setReplyTo(null),
            } : null}
            data-testid="document-chat-composer-dock"
            composerTestId="document-chat-composer"
          />
        )}
      />
      {/* Mounted only while it is open, which is what keeps the destination
          fetch lazy — see `ForwardFromDocumentChat`. */}
      {forwardingMessage && (
        <ForwardFromDocumentChat
          message={forwardingMessage}
          anchor={forwardAnchor}
          channel={channel}
          viewerId={viewerId}
          idToken={idToken ?? null}
          sendMessage={sendMessage}
          onMessage={onMessage}
          connectionState={connectionState}
          displayName={displayName}
          onDone={() => setForwardingMessage(null)}
        />
      )}
      <AddToChatDialog
        open={addToChat.open}
        conversationName={channel.startsWith('room:') ? `#${channel.slice('room:'.length)}` : 'this conversation'}
        people={addToChatPeople}
        preselectedIds={addToChat.preselected}
        onAdd={async (userIds, history) => {
          await membership.addMembers(userIds, history, Object.fromEntries(userIds.map((id) => [id, people.find((p) => p.userId === id)?.displayName ?? id])));
          toastApi?.toast(`Added ${userIds.length === 1 ? 'them' : `${userIds.length} people`} to the conversation.`, { type: 'success' });
        }}
        onClose={() => setAddToChat({ open: false, preselected: [] })}
        data-testid="document-add-to-chat"
      />
      <RecordingExpiryDialog
        open={expiryRecordingId !== null}
        expiresAt={expiryRecordingId ? (recordingCards.detailFor(expiryRecordingId)?.expiresAt ?? stampedRecordingExpiry(chat.messages, expiryRecordingId)) : undefined}
        onSave={saveRecordingExpiry}
        onClose={() => setExpiryRecordingId(null)}
      />
    </div>
  );
}

export default function DocumentChatPanel({
  channel,
  roomName,
  homeRoomNotice,
  sendMessage,
  onMessage,
  connectionState,
  displayName,
  userId,
  avatarUrl,
  onClose,
  docked = false,
  fill = false,
  documentId,
  idToken,
  participants,
  start,
  registerSend,
}: DocumentChatPanelProps) {
  const openFullChat = useNavigateOptional();
  // Who is in the room's conversation, for the docked header's count — the
  // meeting-chat pane's "3 members" — named in the tooltip.
  const headerMembership = useChatMembers(channel ?? null);
  const headerPeople = usePeopleDirectory({ includeSelf: true });
  const memberNames = headerMembership.members
    .map((m) => headerPeople.find((p) => p.userId === m.userId)?.displayName ?? (m.userId === userId ? 'You' : m.userId))
    .join(', ');
  const body = (
    <>
      {/* In the explorer's column (`fill`) the column's own tab already names
          the conversation and its strip has the collapse control, so the
          header is the compact one and carries no close of its own — a second
          ✕ under the tabs wrapped onto a line by itself at column width. With
          no channel there is nothing to head: the start choices carry their
          own title. */}
      {/* Docked in the side column (`fill`) the header is the strip that
          carries who is here and the way OUT to the full chat page — the
          conversation is a room's, not the document's, and a person must be
          able to go and sit in it. */}
      {(channel || !start) && (
        <ChannelHeader
          name={roomName ? `#${roomName}` : 'Conversation'}
          description="This document’s conversation — say something here, or /doc to edit the page"
          online={(participants?.length ?? 0) > 0}
          size={fill ? 'sm' : 'md'}
          actions={
            <>
              {participants && participants.length > 0 && (
                <PresenceAvatars users={participants.map((p) => ({ id: p.userId, name: p.displayName, color: p.color, avatarUrl: p.avatarUrl, online: true }))} maxVisible={4} size={24} />
              )}
              {channel && !headerMembership.open && headerMembership.members.length > 0 && (
                <Chip tone="neutral" size="sm" title={memberNames} data-testid="document-chat-member-count">
                  {headerMembership.members.length} {headerMembership.members.length === 1 ? 'member' : 'members'}
                </Chip>
              )}
              {channel && (
                <IconButton
                  aria-label="Open in Chat"
                  title="Open in Chat"
                  variant="ghost"
                  size="sm"
                  onClick={() => openFullChat(conversationPath(channel, userId ?? ''))}
                  icon={<PopOutIcon size={14} />}
                  data-testid="document-chat-open-full"
                />
              )}
              {!fill && (
                <IconButton aria-label="Close conversation" variant="ghost" size="sm" onClick={onClose} icon={<CloseIcon size={14} />} />
              )}
            </>
          }
          data-testid="document-chat-header"
        />
      )}
      {/*
        Where what you type is about to land, when that is NOT where you are.
        The heading names the right room and always did; what it could not say
        is that the room is a different one from the room the reader came
        from. See `homeRoomNotice`.
      */}
      {homeRoomNotice && (
        <div className="shrink-0 px-3 pt-3">
          <Banner variant="info" layout="stacked" data-testid="document-chat-home-room">
            {homeRoomNotice}
          </Banner>
        </div>
      )}
      {channel ? (
        <ChatCommandProvider commands={DOC_PANEL_COMMANDS}>
          <RoomChatThread
            channel={channel}
            sendMessage={sendMessage}
            onMessage={onMessage}
            connectionState={connectionState}
            displayName={displayName}
            userId={userId}
            avatarUrl={avatarUrl}
            documentId={documentId}
            idToken={idToken}
            {...(registerSend ? { registerSend } : {})}
          />
        </ChatCommandProvider>
      ) : start ? (
        // No conversation is a fact about the document, and it used to be
        // stated and left there. The three ways to change it are controls now.
        <div className="flex min-h-0 flex-1 flex-col" data-testid="document-chat-no-room">
          <ConversationStart {...start} body="Whichever you choose, the conversation shows up here — start one about this page, add the page to a room, or send it to someone." data-testid="document-chat-start" />
        </div>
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

  // Docked: `Drawer docked` (2.352.0) — the library's inline panel shell. No
  // portal, no backdrop, no focus trap, so the column owns the surface and
  // the panel cannot escape the layout it belongs to. No `title`/`actions`,
  // which is what keeps it a bare width shell: `body` opens with its own
  // ChannelHeader (close button included), and a second one above it would be
  // a competing header. The height classes stay, so a long thread scrolls
  // inside the margin instead of growing the column without limit.
  //
  // Floating: the same Drawer, overlaid (2.354.x). It replaces a local
  // `Panel.tsx` that was a bare fixed strip, so it is told to behave like one
  // rather than like a dialog: `modal={false}` drops `role="dialog"`,
  // `aria-modal` and Escape-to-close (this is a side panel you work beside,
  // not something you must dismiss); `trapFocus={false}` leaves focus where
  // the page put it; `backdrop={false}` draws nothing behind it and keeps the
  // document underneath clickable. No `title`/`actions` for the same reason
  // as the docked branch — `body` opens with its own ChannelHeader, whose
  // "Close conversation" control is the close button.
  return docked ? (
    <Drawer
      docked
      open
      onClose={onClose}
      data-testid="document-chat-docked"
      className={fill
        ? 'flex-1 border-l-0 border-b border-border bg-surface-panel'
        : 'h-[32rem] rounded-lg border border-border bg-surface-panel'}
      bodyClassName="flex min-h-0 flex-1 flex-col p-0"
    >
      {body}
    </Drawer>
  ) : (
    <Drawer
      open
      onClose={onClose}
      width={360}
      modal={false}
      trapFocus={false}
      backdrop={false}
      aria-label="Conversation"
      data-testid="document-chat-floating"
      bodyClassName="flex min-h-0 flex-1 flex-col p-0"
    >
      {body}
    </Drawer>
  );
}
