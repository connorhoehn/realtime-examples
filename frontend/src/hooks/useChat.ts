// frontend/src/hooks/useChat.ts
//
// Chat hook — subscribes to the gateway chat service, loads the last 100
// history messages on join, sends messages to the current channel, and
// delivers real-time incoming messages to callers.
//
// Composes on top of useWebSocket: accepts sendMessage / onMessage from that
// hook and handles the chat protocol independently.

import { useState, useEffect, useRef, useCallback } from 'react';
import type { ConnectionState, GatewayMessage } from '../types/gateway';

// ---------------------------------------------------------------------------
// Public types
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
   * metadata.avatarUrl so other clients can render a profile image
   * alongside this sender's messages (ui-components ChatPanel / Avatar
   * fall back to initials when absent).
   */
  avatarUrl?: string;
}

export interface UseChatReturn {
  messages: ChatMessage[];
  send: (content: string) => void;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useChat(options: UseChatOptions): UseChatReturn {
  const { sendMessage, onMessage, currentChannel, connectionState, displayName, avatarUrl } = options;

  // ---- State ---------------------------------------------------------------
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  // ---- Refs ----------------------------------------------------------------
  // Keep stable references for use inside effects without stale closures
  const sendMessageRef = useRef(sendMessage);
  useEffect(() => {
    sendMessageRef.current = sendMessage;
  }, [sendMessage]);

  const currentChannelRef = useRef(currentChannel);
  useEffect(() => {
    currentChannelRef.current = currentChannel;
  }, [currentChannel]);

  const displayNameRef = useRef(displayName);
  useEffect(() => {
    displayNameRef.current = displayName;
  }, [displayName]);

  const avatarUrlRef = useRef(avatarUrl);
  useEffect(() => {
    avatarUrlRef.current = avatarUrl;
  }, [avatarUrl]);

  // ---- Message handler -----------------------------------------------------
  // Separate effect from subscribe so the handler survives channel changes
  // without being torn down. Channel filtering is done inside the handler
  // using currentChannelRef so closures always see the latest channel.
  useEffect(() => {
    const unregister = onMessage((msg: GatewayMessage) => {
      if (msg.type === 'chat' && msg.action === 'history') {
        // Only process history for the current channel
        if (msg.channel !== currentChannelRef.current) return;
        const incoming = (msg.messages as Array<{ clientId: string; message: string; timestamp: string; metadata?: { displayName?: string; avatarUrl?: string } }> | undefined) ?? [];
        setMessages(incoming.map((m) => ({
          clientId: m.clientId,
          content: m.message,
          timestamp: m.timestamp,
          displayName: m.metadata?.displayName,
          avatarUrl: m.metadata?.avatarUrl,
        })));
        return;
      }

      if (msg.type === 'chat' && msg.action === 'message') {
        // Only process messages for the current channel
        if (msg.channel !== currentChannelRef.current) return;
        const messageData = msg.message as { id?: string; clientId: string; message: string; timestamp: string; channel: string; metadata?: { displayName?: string; avatarUrl?: string } } | undefined;
        if (!messageData) return;
        const incoming: ChatMessage = {
          id: messageData.id,
          clientId: messageData.clientId,
          content: messageData.message,
          timestamp: messageData.timestamp,
          displayName: messageData.metadata?.displayName,
          avatarUrl: messageData.metadata?.avatarUrl,
        };
        setMessages((prev) => {
          // Deduplicate by server message ID
          if (incoming.id && prev.some((m) => m.id === incoming.id)) return prev;
          return [...prev, incoming];
        });
        return;
      }
    });

    return unregister;
  }, [onMessage]);

  // ---- Subscribe / unsubscribe on connect / channel change -----------------
  // Tracks the channel we most recently issued a join for so we can tell a
  // channel switch apart from a connectionState flip. Reconnects to the
  // SAME channel must NOT clear messages — the incoming history frame
  // would race with the clear and the user would see an empty pane.
  const lastJoinedChannelRef = useRef<string | null>(null);

  useEffect(() => {
    // Guard: only subscribe when connected and channel is set
    if (connectionState !== 'connected' || !currentChannel) {
      return;
    }

    // Clear messages only when the channel itself changed. On a pure
    // connectionState flip (disconnect → reconnect to the same channel),
    // leave the existing messages in place and let the server-sent
    // history frame replace them atomically.
    if (lastJoinedChannelRef.current !== currentChannel) {
      setMessages([]);
      lastJoinedChannelRef.current = currentChannel;
    }

    // Join the channel
    sendMessage({ service: 'chat', action: 'join', channel: currentChannel });

    // Cleanup: leave channel when channel changes or unmounts. Do NOT
    // clear messages here — that would race with the next history frame
    // when the cleanup is caused by a connectionState flip.
    return () => {
      sendMessageRef.current({
        service: 'chat',
        action: 'leave',
        channel: currentChannel,
      });
    };
  }, [currentChannel, connectionState]); // eslint-disable-line react-hooks/exhaustive-deps
  // sendMessage intentionally excluded — we use sendMessageRef for stable access.

  // ---- send() ---------------------------------------------------------------
  // Stable callback — accesses current channel and sendMessage via refs
  const send = useCallback((content: string) => {
    const metadata: { displayName: string; avatarUrl?: string } = {
      displayName: displayNameRef.current,
    };
    if (avatarUrlRef.current) metadata.avatarUrl = avatarUrlRef.current;
    sendMessageRef.current({
      service: 'chat',
      action: 'send',
      channel: currentChannelRef.current,
      message: content,
      metadata,
    });
  }, []);
  // All deps accessed via refs — stable callback that never causes re-renders

  return { messages, send };
}
