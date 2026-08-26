// frontend/src/hooks/useCallReactions.ts
//
// In-call reactions — speaks the gateway reaction service's wire protocol
// over the socket handles the caller already holds.
//
// WHY NOT the library's useReactions: it reads the socket from
// GatewaySocketProvider context and THROWS when that provider is absent.
// The call surfaces render in unit tests (and could render in any subtree)
// without it, so a hidden context dependency turned every HangoutOverlay
// test into a crash. Every other adapter in this app — useChat, the older
// useReactions — takes `sendMessage`/`onMessage` explicitly, so the socket
// dependency is visible in the signature and testable without a provider.
//
// WIRE CONTRACT (gateway ReactionService.handleAction; the verbs are
// subscribe | unsubscribe | send | getAvailable — 'react' is NOT accepted):
//   outbound { service:'reaction', action:'subscribe',   channel }
//   outbound { service:'reaction', action:'unsubscribe', channel }
//   outbound { service:'reaction', action:'send', channel, emoji, metadata? }
//   inbound  { type:'reaction', action:'reaction_received', data: Reaction }
// Broadcasts only reach clients that SUBSCRIBED to the channel, so the
// subscribe on mount is load-bearing, not bookkeeping.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { GatewayMessage } from '../types/gateway';

export interface CallReaction {
  id: string;
  emoji: string;
  userId?: string;
  displayName?: string;
}

/** Emoji offered in calls — the intersection of ui-components' picker set
 *  and the gateway ReactionService catalog (which REJECTS unknown emoji;
 *  notably 👏 is in the picker default but NOT in the service catalog). */
export const CALL_REACTION_EMOJIS = ['👍', '❤️', '🔥', '😂', '🎉', '😮', '💯', '🚀'];

/** Keep the feed bounded — the overlay only animates the newest entry. */
const MAX_FEED = 50;

export interface UseCallReactionsOptions {
  sendMessage: (msg: Record<string, unknown>) => void;
  onMessage?: ((handler: (msg: GatewayMessage) => void) => () => void) | null;
  /** Wire channel, e.g. `call:<lobbyName>`. Empty disables the hook. */
  channel: string;
  /** Real lobby name, sent as metadata so the gateway's durable capture
   *  records the true lobby even when `channel` is a hashed fallback. */
  lobbyName: string;
}

export function useCallReactions({
  sendMessage,
  onMessage,
  channel,
  lobbyName,
}: UseCallReactionsOptions): { reactions: CallReaction[]; react: (emoji: string) => void } {
  const [reactions, setReactions] = useState<CallReaction[]>([]);

  // Refs so the subscribe effect doesn't re-run (and re-subscribe) every
  // time the parent re-renders with fresh callback identities.
  const sendRef = useRef(sendMessage);
  useEffect(() => { sendRef.current = sendMessage; }, [sendMessage]);
  const lobbyRef = useRef(lobbyName);
  useEffect(() => { lobbyRef.current = lobbyName; }, [lobbyName]);

  useEffect(() => {
    if (!channel || !onMessage) return undefined;

    sendRef.current({ service: 'reaction', action: 'subscribe', channel });

    const unregister = onMessage((msg: GatewayMessage) => {
      const m = msg as unknown as {
        type?: string;
        action?: string;
        data?: Record<string, unknown>;
      };
      if (m.type !== 'reaction' || m.action !== 'reaction_received') return;
      const data = m.data;
      if (!data || data.channel !== channel) return;
      const id = typeof data.id === 'string' ? data.id : '';
      const emoji = typeof data.emoji === 'string' ? data.emoji : '';
      if (!id || !emoji) return;
      const userId = typeof data.userId === 'string' ? data.userId : undefined;
      const displayName = typeof data.displayName === 'string' ? data.displayName : undefined;
      setReactions(prev => [
        ...prev.slice(-MAX_FEED),
        { id, emoji, ...(userId ? { userId } : {}), ...(displayName ? { displayName } : {}) },
      ]);
    });

    return () => {
      unregister();
      sendRef.current({ service: 'reaction', action: 'unsubscribe', channel });
    };
  }, [channel, onMessage]);

  const react = useCallback(
    (emoji: string) => {
      if (!channel) return;
      sendRef.current({
        service: 'reaction',
        action: 'send',
        channel,
        emoji,
        metadata: { lobbyName: lobbyRef.current },
      });
    },
    [channel],
  );

  return { reactions, react };
}
