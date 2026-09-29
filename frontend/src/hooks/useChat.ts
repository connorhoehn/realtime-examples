// frontend/src/hooks/useChat.ts
//
// Chat ADAPTER — rides @connorhoehn/realtime-modules' library useChat for the
// wire protocol (join / leave / send + history/message parsing), and layers
// the gateway-specific extras the in-tree hook historically carried:
//
//   1. ChatMessage shape   — maps the library's { id, clientId, channel,
//                            message, metadata, timestamp } to the in-tree
//                            { id?, clientId, content, timestamp, displayName?,
//                            avatarUrl? } surface ui-components ChatPanel reads
//                            (wire `message` → `content`; metadata flattened).
//   2. outbound metadata   — attaches { displayName, avatarUrl? } to send so
//                            peers can render sender name + avatar (the library
//                            send sends no metadata).
//   3. dedup by id         — collapses duplicate server message ids (defensive
//                            against any double-delivery; the library appends
//                            without dedup).
//   4. outbound OUTBOX    — the gateway bridge drops any frame handed to it
//                            while the socket is shut, silently. The composer
//                            had already cleared itself by then, so a message
//                            sent during a blip was gone with nothing anywhere
//                            saying so (verified in the browser: disconnect,
//                            send, reconnect — the words never existed). Sends
//                            made while disconnected are held here in order,
//                            per channel, and flushed once the socket is back.
//   5. reconnect re-join   — the library joins once on mount/channel-change and
//                            has no reconnect awareness; the app's useWebSocket
//                            wrapper only replays `subscribe`/`unsubscribe`
//                            frames, NOT chat `join`. So after a socket drop +
//                            reopen, re-issue join (and the gateway auto-pushes
//                            history). Initial connect is skipped (the library's
//                            own mount-join covers it) to avoid a double-join.
//
// Library coupling: useChat(channel) reads send/onMessage from GatewayContext
// (a <GatewayBridgeProvider> bridges App's existing socket — see ChatBridge in
// contexts/ChatContext).

import { useEffect, useRef, useCallback, useMemo, useState } from 'react';
import { useChat as useLibraryChat } from '@connorhoehn/realtime-modules/client';
import type { ChatMessage as LibraryChatMessage } from '@connorhoehn/realtime-modules/client';
import type { ConnectionState, GatewayMessage } from '../types/gateway';

/**
 * A file shared in a conversation.
 *
 * Declared structurally here rather than imported from ui-components so this
 * hook does not depend on the component library's build state - the shape is
 * the cross-repo contract (ui-components' ChatAttachment, realtime-modules'
 * CompletedTransfer), and TypeScript checks it structurally at the call site
 * where the two meet.
 */
export interface ChatAttachment {
  id: string;
  name: string;
  size: number;
  contentType: string;
  /** Bearer-authenticated download URL - an <img src> pointed here will 401;
   *  resolve it through useAttachmentSrc first. */
  url: string;
  width?: number;
  height?: number;
  /** Tiny inline data-URI placeholder captured by the sender pre-upload. */
  preview?: string;
}

// ---------------------------------------------------------------------------
// Public types — unchanged surface so ChatPanel / PanelsView / call sites are
// untouched.
// ---------------------------------------------------------------------------

export interface ChatMessage {
  id?: string;        // server-assigned message ID for deduplication
  /** Authenticated sender. Survives reconnects; `clientId` does not. */
  userId?: string;
  clientId: string;
  content: string;
  timestamp: string;  // ISO string from server
  displayName?: string;
  avatarUrl?: string; // optional sender avatar URL, surfaced via metadata
  /** ISO: the author changed the text after posting; the row says "(edited)". */
  editedAt?: string;
  /** ISO: the author removed it; the row reads "This message was deleted." */
  deletedAt?: string;
  /**
   * Sender-authored extras that ride the wire verbatim:
   *   html    — how the message was written (sanitized at render, never trusted)
   *   replyTo — the message this one answers, so a quote survives history
   */
  metadata?: {
    html?: string;
    replyTo?: { messageId: string; author: string; text: string; timestamp?: string };
    /**
     * A document event, posted by the SERVER rather than a person: a document
     * was created in this channel. The thread renders it as a card — what the
     * document is, who is in it right now, and a way in — instead of the
     * sentence, which stays in `content` for anywhere that only has room for
     * text (notification previews, the conversation list).
     */
    kind?: 'document';
    documentId?: string;
    title?: string;
    icon?: string;
    /** Share-to-room's shape for the same fact. See ChatPanel's normalizer. */
    share?: { kind?: string; id?: string; title?: string; url?: string };
  };
  /**
   * Files shared with (or instead of) the text.
   *
   * These ride in the message's `metadata`, which is the field the chat wire
   * format already persists and replays verbatim. That is deliberate and it
   * is what buys ordering for free: an attachment sits exactly where its
   * sender put it in the conversation, is retained by the same history path
   * as the text, and survives a reload without a second store to reconcile.
   * A separate file-event stream would have to be merged back against the
   * message stream at render time, and would get it wrong at the one moment
   * it matters - somebody typing while a file uploads.
   */
  attachments?: ChatAttachment[];
}

export interface UseChatOptions {
  sendMessage: (msg: Record<string, unknown>) => void;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  currentChannel: string;
  connectionState: ConnectionState;
  displayName: string;
  /**
   * Optional avatar URL for outbound messages. When set, attached as
   * metadata.avatarUrl so other clients can render a profile image alongside
   * this sender's messages.
   */
  avatarUrl?: string;
}

export interface UseChatReturn {
  messages: ChatMessage[];
  /** Change the text of your own message (`chat/edit`); the thread updates from the gateway's broadcast. */
  editMessage: (messageId: string, content: string) => void;
  /** Remove your own message for everyone (`chat/delete`, a soft delete the thread renders as a placeholder). */
  deleteMessage: (messageId: string) => void;
  /**
   * Messages typed while the socket was down, waiting for it to come back.
   *
   * Zero is the normal case. Anything else is a fact the UI has to state:
   * the person has pressed send and nothing has happened yet.
   */
  pendingCount: number;
  /**
   * Post to the channel. `extraMetadata` is merged into the message's
   * metadata - this is how attachments travel with (and stay ordered
   * against) the text around them.
   */
  send: (content: string, extraMetadata?: Record<string, unknown>) => void;
  /** Who else is composing here, by name. See the library hook. */
  typingUsers: string[];
  /** Tell the channel this person is (or is no longer) composing. Throttled by the library hook. */
  setTyping: (typing: boolean) => void;
  /**
   * Ask the gateway for a deeper slice of this channel's history. The join
   * push only carries CHAT_JOIN_HISTORY_LIMIT (20) messages, so without this
   * everything older than the last 20 was simply unreachable in the UI. The
   * gateway answers with a `chat/history` frame that REPLACES the list, so
   * calling this with a bigger limit is how "load earlier" works.
   */
  loadHistory: (limit?: number) => void;
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

/** The run card, promoted in place to the document card of what the run created. */
export function isPromotedRunCard(meta: Record<string, unknown>): boolean {
  const run = meta.run as { runId?: unknown } | undefined;
  return meta.kind === 'document' && !!run && typeof run === 'object' && typeof run.runId === 'string';
}

/**
 * Library message → app message. Exported for tests: the metadata rules here
 * have twice been the reason a rendered feature silently did nothing, and they
 * are worth asserting directly rather than through a mounted hook.
 */
export function toChatMessage(m: LibraryChatMessage): ChatMessage {
  const meta = (m.metadata ?? {}) as {
    displayName?: unknown;
    avatarUrl?: unknown;
    attachments?: unknown;
    html?: unknown;
    replyTo?: unknown;
    kind?: unknown;
    documentId?: unknown;
    title?: unknown;
    icon?: unknown;
    share?: unknown;
  };
  // Attachments arrive as whatever the sender put in metadata, so treat them
  // as untrusted: keep only entries that structurally look like one. A junk
  // entry here would otherwise become a render crash in every recipient's
  // thread, which is a remarkably cheap denial of service.
  const attachments = Array.isArray(meta.attachments)
    ? (meta.attachments.filter(
        (a): a is ChatAttachment =>
          !!a &&
          typeof a === 'object' &&
          typeof (a as ChatAttachment).url === 'string' &&
          typeof (a as ChatAttachment).id === 'string',
      ))
    : undefined;
  return {
    id: m.id,
    clientId: m.clientId,
    // Carried through so the thread can tell your messages from everyone
    // else's. The gateway stamps it from the connection's authenticated
    // context; clientId cannot answer that question across a reconnect.
    ...(typeof (m as { userId?: unknown }).userId === 'string'
      ? { userId: (m as { userId: string }).userId }
      : {}),
    content: m.message,
    timestamp: m.timestamp,
    // A run card the agent loop turned into the document it made (platform-api
    // `announceRunDocument`: `kind: 'document'` plus the `run` that produced
    // it) is edited by the server AS the requester — the only author allowed
    // to — so it carries `editedAt`. Nobody changed what they said; the card
    // advanced. "(edited)" on it reads as the person rewriting history.
    ...(typeof (m as unknown as { editedAt?: unknown }).editedAt === 'string' && !isPromotedRunCard(meta)
      ? { editedAt: (m as unknown as { editedAt: string }).editedAt }
      : {}),
    ...(typeof (m as unknown as { deletedAt?: unknown }).deletedAt === 'string' ? { deletedAt: (m as unknown as { deletedAt: string }).deletedAt } : {}),
    displayName: typeof meta.displayName === 'string' ? meta.displayName : undefined,
    avatarUrl: typeof meta.avatarUrl === 'string' ? meta.avatarUrl : undefined,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    // The composer's rich body, forwarded under `metadata` so ChatPanel can
    // render links, bold runs and mention chips. Flattening it onto the message
    // would lose the distinction between "the text" and "how it was written".
    // `html` is how it was written; `replyTo` is what it answers. Both ride
    // metadata, which DdbChatStore persists and replays verbatim, so a reply
    // keeps its quote through history and a reload.
    ...(() => {
      // Everything the sender put in metadata, EXCEPT the two fields below
      // that are re-derived because their shape is not trustworthy.
      //
      // This used to be an allow-list, and it was the wrong default: a field
      // the mapper did not name was a field the renderer never saw, silently.
      // It cost the same bug twice — a document event rendered as grey text
      // and a shared document as a line of text with a URL in it — and both
      // times everything typechecked, every test passed, and the only symptom
      // was in the browser. A producer adding metadata should not have to know
      // this function exists.
      //
      // Safe to pass through: the GATEWAY already bounds metadata (key count
      // and byte size, see validateMetadata) before it is stored or fanned
      // out, so this is not the layer holding that line. What this layer still
      // owns is SHAPE — the two fields below are consumed structurally, so a
      // malformed one is a render crash rather than a bad string.
      const { attachments: _rawAttachments, replyTo: _rawReplyTo, ...passthrough } = meta as
        Record<string, unknown>;
      const out: Record<string, unknown> = { ...passthrough };
      // `replyTo` is rebuilt rather than trusted: the quote is rendered as a
      // structure (author, text, jump target), so a malformed one crashes the
      // row instead of showing a bad string. Everything else is text the
      // renderer treats as text.
      const rt = meta.replyTo as { messageId?: unknown; author?: unknown; text?: unknown } | undefined;
      if (rt && typeof rt === 'object' && typeof rt.messageId === 'string' && rt.messageId) {
        out.replyTo = {
          messageId: rt.messageId,
          author: typeof rt.author === 'string' ? rt.author : 'Unknown',
          text: typeof rt.text === 'string' ? rt.text : '',
          ...(typeof (rt as { timestamp?: unknown }).timestamp === 'string'
            ? { timestamp: (rt as { timestamp: string }).timestamp }
            : {}),
        };
      }
      return Object.keys(out).length > 0 ? { metadata: out as ChatMessage['metadata'] } : {};
    })(),
  };
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useChat(options: UseChatOptions): UseChatReturn {
  const { sendMessage, currentChannel, connectionState, displayName, avatarUrl } = options;

  // ---- Library hook: protocol-correct messages + join/leave ---------------
  // Channel-less => noop sentinel (the library join requires a channel and the
  // gateway rejects channel-less join frames). We drive the library hook for
  // its join/leave/parse lifecycle and roster, but send our own `send` frame
  // (below) so it can carry sender metadata, which the library send omits.
  const { messages: libMessages, loadHistory, typingUsers, setTyping } = useLibraryChat(currentChannel || '__chat_noop__');

  // ---- Stable refs for the outbound metadata + reconnect re-join ----------
  const sendMessageRef = useRef(sendMessage);
  useEffect(() => { sendMessageRef.current = sendMessage; }, [sendMessage]);

  const currentChannelRef = useRef(currentChannel);
  useEffect(() => { currentChannelRef.current = currentChannel; }, [currentChannel]);

  const displayNameRef = useRef(displayName);
  useEffect(() => { displayNameRef.current = displayName; }, [displayName]);

  const avatarUrlRef = useRef(avatarUrl);
  useEffect(() => { avatarUrlRef.current = avatarUrl; }, [avatarUrl]);

  // ---- Reconnect re-join (gateway extra) ----------------------------------
  // The library joins on mount/channel-change but is reconnect-unaware, and the
  // useWebSocket wrapper does not replay chat `join`. Re-issue join when the
  // connection transitions back to 'connected' (skip the first connect — the
  // library's mount-join already covered it). The gateway auto-pushes history
  // on join, so messages refill atomically.
  // hasConnectedRef: have we connected at least once? droppedRef: did we leave
  // the connected state since? A reconnect = currently connected AND we'd
  // previously connected AND dropped in between. The first-ever connect is
  // skipped (library mount-join covers it).
  const hasConnectedRef = useRef(false);
  const droppedRef = useRef(false);
  useEffect(() => {
    if (connectionState === 'connected') {
      if (hasConnectedRef.current && droppedRef.current && currentChannel) {
        sendMessageRef.current({ service: 'chat', action: 'join', channel: currentChannel });
      }
      hasConnectedRef.current = true;
      droppedRef.current = false;
    } else if (hasConnectedRef.current) {
      droppedRef.current = true;
    }
  }, [connectionState, currentChannel]);

  // ---- send() — library send + outbound metadata + outbox -----------------
  //
  // The outbox exists because `sendMessageRef.current` is not a promise and
  // not a queue: with no open socket the frame is dropped where it stands and
  // nothing returns to say so. Held sends carry the channel they were written
  // in, so switching conversations while offline does not misfile them.
  const connectedRef = useRef(connectionState === 'connected');
  useEffect(() => { connectedRef.current = connectionState === 'connected'; }, [connectionState]);

  const outboxRef = useRef<Array<Record<string, unknown>>>([]);
  const [pendingCount, setPendingCount] = useState(0);

  const send = useCallback(
    (content: string, extra?: Record<string, unknown>) => {
      const metadata: Record<string, unknown> = {
        displayName: displayNameRef.current,
        ...(extra ?? {}),
      };
      if (avatarUrlRef.current) metadata.avatarUrl = avatarUrlRef.current;
      // The library send omits metadata, so send the frame directly through the
      // bridged socket to carry sender display name + avatar (same wire frame
      // the library would emit, plus metadata).
      const frame = {
        service: 'chat',
        action: 'send',
        // Bound HERE, not at flush time: a message written in one conversation
        // must not land in whichever one happens to be open when the socket
        // returns.
        channel: currentChannelRef.current,
        message: content,
        metadata,
      };
      if (!connectedRef.current) {
        outboxRef.current.push(frame);
        setPendingCount(outboxRef.current.length);
        return;
      }
      sendMessageRef.current(frame);
    },
    [],
  );

  // ---- Flush the outbox when the CHANNEL is joined again ------------------
  //
  // NOT on `connectionState === 'connected'`, which was the obvious version
  // and was wrong twice over.
  //
  // The gateway refuses a send from a client that has not joined the channel
  // ("You must join the channel before sending messages"), and the re-join
  // above goes out in the same commit — so a flush keyed on the connection
  // races its own prerequisite. And `connected` is not even a stable claim:
  // watching the frames through a reconnect, the state goes
  // connecting → connected → connecting → connected, and frames written
  // during the first `connected` reach a socket that is already going away.
  // Both failures are silent: the queue empties, nothing is sent, nothing
  // says so. That is the exact bug this outbox exists to remove, reintroduced
  // one layer down.
  //
  // `chat/joined` for a channel is the real signal — it is the gateway's own
  // word that this socket is up AND subscribed, which is precisely the
  // condition a send needs. Frames are held per channel, so a message written
  // in one conversation waits for THAT conversation to come back rather than
  // being fired at whichever one happens to be open.
  const { onMessage } = options;
  useEffect(() => {
    return onMessage((msg) => {
      const frame = msg as unknown as { type?: string; action?: string; channel?: string };
      if (frame.type !== 'chat' || frame.action !== 'joined' || !frame.channel) return;
      const ready = frame.channel;
      const queued = outboxRef.current;
      const mine = queued.filter((f) => f.channel === ready);
      if (mine.length === 0) return;
      // Out of the queue BEFORE they go out, so a second `joined` for the same
      // channel — a flapping socket produces them — cannot send them twice.
      outboxRef.current = queued.filter((f) => f.channel !== ready);
      setPendingCount(outboxRef.current.length);
      for (const f of mine) sendMessageRef.current(f);
    });
  }, [onMessage]);

  // ---- Map + dedup library messages onto the in-tree surface --------------
  const messages = useMemo<ChatMessage[]>(() => {
    const seen = new Set<string>();
    const out: ChatMessage[] = [];
    for (const m of libMessages) {
      if (m.id) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
      }
      out.push(toChatMessage(m));
    }
    return out;
  }, [libMessages]);

  const editMessage = useCallback((messageId: string, content: string) => {
    const text = content.trim();
    if (!messageId || !text) return;
    // The thread renders the composer's rich body (`metadata.html`) over the
    // plain text, so an edit that only changed `message` kept showing the old
    // words. The inline editor is plain text: send the html to match.
    const html = `<p>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</p>`;
    sendMessageRef.current({ service: 'chat', action: 'edit', channel: currentChannelRef.current, messageId, message: text, metadata: { html } });
  }, []);
  const deleteMessage = useCallback((messageId: string) => {
    if (!messageId) return;
    sendMessageRef.current({ service: 'chat', action: 'delete', channel: currentChannelRef.current, messageId });
  }, []);

  return { messages, send, editMessage, deleteMessage, loadHistory, pendingCount, typingUsers, setTyping };
}
