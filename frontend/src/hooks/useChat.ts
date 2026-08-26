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
//   4. reconnect re-join   — the library joins once on mount/channel-change and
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

import { useEffect, useRef, useCallback, useMemo } from 'react';
import { useChat as useLibraryChat } from '@connorhoehn/realtime-modules/client';
import type { ChatMessage as LibraryChatMessage } from '@connorhoehn/realtime-modules/client';
import type { ConnectionState, GatewayMessage } from '../types/gateway';

// ---------------------------------------------------------------------------
// Public types — unchanged surface so ChatPanel / PanelsView / call sites are
// untouched.
// ---------------------------------------------------------------------------

export interface ChatMessage {
  id?: string;        // server-assigned message ID for deduplication
  clientId: string;
  content: string;
  timestamp: string;  // ISO string from server
  displayName?: string;
  avatarUrl?: string; // optional sender avatar URL, surfaced via metadata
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
  send: (content: string) => void;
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

function toChatMessage(m: LibraryChatMessage): ChatMessage {
  const meta = (m.metadata ?? {}) as { displayName?: unknown; avatarUrl?: unknown };
  return {
    id: m.id,
    clientId: m.clientId,
    content: m.message,
    timestamp: m.timestamp,
    displayName: typeof meta.displayName === 'string' ? meta.displayName : undefined,
    avatarUrl: typeof meta.avatarUrl === 'string' ? meta.avatarUrl : undefined,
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
  const { messages: libMessages, loadHistory } = useLibraryChat(currentChannel || '__chat_noop__');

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

  // ---- send() — library send + outbound metadata --------------------------
  const send = useCallback(
    (content: string) => {
      const metadata: { displayName: string; avatarUrl?: string } = {
        displayName: displayNameRef.current,
      };
      if (avatarUrlRef.current) metadata.avatarUrl = avatarUrlRef.current;
      // The library send omits metadata, so send the frame directly through the
      // bridged socket to carry sender display name + avatar (same wire frame
      // the library would emit, plus metadata).
      sendMessageRef.current({
        service: 'chat',
        action: 'send',
        channel: currentChannelRef.current,
        message: content,
        metadata,
      });
    },
    [],
  );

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

  return { messages, send, loadHistory };
}
