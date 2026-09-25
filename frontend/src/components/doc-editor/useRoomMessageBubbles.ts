// frontend/src/components/doc-editor/useRoomMessageBubbles.ts
//
// New messages in the document's room, while its conversation is closed.
//
// The panel joins the channel only while it is open, so with it closed the
// page heard nothing — a reader on a diagram had no idea the room had spoken
// until they opened the panel to check. This listens on the same channel for
// exactly that case and turns each message from someone ELSE into a bubble.
// The snapshot present when listening starts (history, on join) is "seen";
// only what arrives after it is news. Own messages are never news.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatBubble } from '@connorhoehn/ui-components/social';
import { useChat } from '../../hooks/useChat';
import type { UseWebSocketReturn } from '../../hooks/useWebSocket';
import type { GatewayMessage } from '../../types/gateway';

export interface RoomMessageBubblesOptions {
  /** The room's channel, or null when the document has no room. */
  channel: string | null;
  /** False while the panel is open — the panel is the conversation then. */
  enabled: boolean;
  ws: Pick<UseWebSocketReturn, 'sendMessage' | 'connectionState'>;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  userId: string;
  displayName: string;
  /** The room's name for the bubble's caption ("#design"). */
  roomLabel: string | null;
  /**
   * Leave call notices ("<who> started a call", recording updates) out of the
   * bubbles while the reader is in that call — the dock already says so.
   */
  hideCallNotices?: boolean;
}

export interface RoomMessageBubbles {
  bubbles: ChatBubble[];
  dismiss: (id: string) => void;
  dismissAll: () => void;
}

const MAX_KEPT = 5;
/** Server-posted call notices: the call card, recording updates. */
const CALL_NOTICE_KINDS = new Set(['call', 'recording']);

export function useRoomMessageBubbles(opts: RoomMessageBubblesOptions): RoomMessageBubbles {
  const { channel, enabled, ws, onMessage, userId, displayName, roomLabel, hideCallNotices } = opts;
  const listening = enabled && !!channel;
  const chat = useChat({
    sendMessage: ws.sendMessage,
    onMessage,
    // No channel = the hook's no-op sentinel: nothing joined, nothing heard.
    currentChannel: listening ? channel : '',
    connectionState: ws.connectionState,
    displayName,
  });

  const [bubbles, setBubbles] = useState<ChatBubble[]>([]);
  // Everything bubbled (or ruled out) since listening began, and when that
  // was. History arrives AFTER the join, not with it, so "what was there at
  // the first look" is not enough to tell history from news: the first look
  // is empty, and the whole backlog then lands as news. The clock is the
  // judge — a message older than the moment we started listening is history,
  // whenever it happens to arrive.
  const seen = useRef<Set<string> | null>(null);
  const since = useRef(0);
  const SKEW_MS = 5000;

  useEffect(() => {
    if (!listening) { seen.current = null; setBubbles([]); return; }
    seen.current = new Set();
    since.current = Date.now();
  }, [listening]);

  useEffect(() => {
    if (!listening || seen.current === null) return;
    const msgs = chat.messages;
    const fresh: ChatBubble[] = [];
    for (const m of msgs) {
      const id = m.id ?? `${m.clientId}:${m.timestamp}`;
      if (seen.current.has(id)) continue;
      seen.current.add(id);
      if (m.userId === userId) continue;
      if (hideCallNotices && CALL_NOTICE_KINDS.has(String((m.metadata as { kind?: string } | undefined)?.kind))) continue;
      const at = Date.parse(m.timestamp);
      if (!Number.isFinite(at) || at < since.current - SKEW_MS) continue;
      const text = m.content.trim();
      if (!text) continue;
      fresh.push({
        id,
        author: m.displayName ?? m.userId ?? 'Someone',
        ...(m.avatarUrl ? { avatarUrl: m.avatarUrl } : {}),
        text,
        ...(roomLabel ? { channelLabel: `#${roomLabel}` } : {}),
      });
    }
    if (fresh.length > 0) setBubbles((prev) => [...prev, ...fresh].slice(-MAX_KEPT));
  }, [chat.messages, listening, userId, roomLabel, hideCallNotices]);

  return useMemo(() => ({
    bubbles,
    dismiss: (id: string) => setBubbles((prev) => prev.filter((b) => b.id !== id)),
    dismissAll: () => setBubbles([]),
  }), [bubbles]);
}
