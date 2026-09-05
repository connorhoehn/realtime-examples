// useChannelPins — the messages pinned to the top of one channel.
//
// A pin is CHANNEL state: set by one person, seen by everyone, outliving the
// session that set it. That rules out holding it in the message metadata (the
// sender writes that once, so a later pin by someone else has nowhere to live)
// and it rules out local state (a pin only you can see is a bookmark). The
// gateway keeps it in chat-pins and serves it over /api/chat/pins.
//
// Writes are optimistic and then reconciled: pinning is a deliberate act and
// the pinned marker has to appear under the click, but the server's list is
// what survives — a failed write puts the panel back the way it was.

import { useCallback, useEffect, useRef, useState } from 'react';

export interface PinnedMessage {
  channelId: string;
  messageId: string;
  pinnedBy: string;
  pinnedAt: string;
  preview: string;
  author: string;
}

function gatewayHttpBase(): string | null {
  try {
    const wsUrl = (import.meta as { env?: { VITE_WS_URL?: string } }).env?.VITE_WS_URL;
    if (!wsUrl) return null;
    const u = new URL(wsUrl);
    return `${u.protocol === 'wss:' ? 'https:' : 'http:'}//${u.host}`;
  } catch {
    return null;
  }
}

export interface UseChannelPinsResult {
  pins: PinnedMessage[];
  /** Ids only — what ChatPanel needs to mark a message as pinned. */
  pinnedIds: Set<string>;
  pin: (input: { messageId: string; text: string; author: string }) => Promise<void>;
  unpin: (messageId: string) => Promise<void>;
  refresh: () => void;
}

export function useChannelPins(channel: string | null, idToken: string | null): UseChannelPinsResult {
  const [pins, setPins] = useState<PinnedMessage[]>([]);
  const [tick, setTick] = useState(0);
  const idTokenRef = useRef(idToken);
  useEffect(() => { idTokenRef.current = idToken; }, [idToken]);

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    const base = gatewayHttpBase();
    // A different channel has different pins; clear first so the old
    // channel's marker never sits on this one's messages.
    setPins([]);
    if (!base || !channel) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`${base}/api/chat/pins?channel=${encodeURIComponent(channel)}`, {
          headers: idTokenRef.current ? { Authorization: `Bearer ${idTokenRef.current}` } : {},
        });
        if (!res.ok) return;
        const body = (await res.json()) as { pins?: PinnedMessage[] };
        if (!cancelled) setPins(body.pins ?? []);
      } catch {
        /* transient — an empty pin panel is better than a broken page */
      }
    })();
    return () => { cancelled = true; };
  }, [channel, tick]);

  const write = useCallback(
    async (method: 'POST' | 'DELETE', body: Record<string, unknown>) => {
      const base = gatewayHttpBase();
      if (!base || !channel) return false;
      try {
        const res = await fetch(`${base}/api/chat/pins`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            ...(idTokenRef.current ? { Authorization: `Bearer ${idTokenRef.current}` } : {}),
          },
          body: JSON.stringify({ channel, ...body }),
        });
        return res.ok;
      } catch {
        return false;
      }
    },
    [channel],
  );

  const pin = useCallback(
    async (input: { messageId: string; text: string; author: string }) => {
      if (!channel) return;
      const optimistic: PinnedMessage = {
        channelId: channel,
        messageId: input.messageId,
        pinnedBy: 'you',
        pinnedAt: new Date().toISOString(),
        preview: input.text,
        author: input.author,
      };
      setPins((prev) => [optimistic, ...prev.filter((p) => p.messageId !== input.messageId)]);
      const ok = await write('POST', input);
      // Either way, take the server's answer: it carries the real pinnedBy
      // and drops the optimistic row if the write did not land.
      refresh();
      if (!ok) return;
    },
    [channel, write, refresh],
  );

  const unpin = useCallback(
    async (messageId: string) => {
      setPins((prev) => prev.filter((p) => p.messageId !== messageId));
      await write('DELETE', { messageId });
      refresh();
    },
    [write, refresh],
  );

  return { pins, pinnedIds: new Set(pins.map((p) => p.messageId)), pin, unpin, refresh };
}
