// useConversations — the authed user's DM threads from the gateway's
// conversations index (GET /api/chat/conversations, bearer JWT).
//
// Refresh triggers:
//   - mount + every POLL_MS (the index is written server-side on every
//     DM send, including sends from other devices)
//   - `refresh()` for imperative bumps (e.g. right after sending the
//     first message of a brand-new thread, or on a chat notification)
//
// The rows carry raw userIds; callers join against usePeopleDirectory
// for display names/avatars/presence.

import { useCallback, useEffect, useRef, useState } from 'react';

export interface ConversationRow {
  channel: string;
  peers: string[]; // member userIds, self included
  lastMessageAt: string;
  lastMessagePreview: string;
  lastMessageUserId: string | null;
}

const POLL_MS = 20_000;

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

export function useConversations(idToken: string | null): {
  conversations: ConversationRow[];
  loading: boolean;
  refresh: () => void;
} {
  const [conversations, setConversations] = useState<ConversationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const idTokenRef = useRef(idToken);
  useEffect(() => { idTokenRef.current = idToken; }, [idToken]);

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    const base = gatewayHttpBase();
    if (!base) { setLoading(false); return; }
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`${base}/api/chat/conversations`, {
          headers: idTokenRef.current
            ? { Authorization: `Bearer ${idTokenRef.current}` }
            : {},
        });
        if (!res.ok) return; // transient — keep last state
        const body = (await res.json()) as { items?: ConversationRow[] };
        if (!cancelled) setConversations(body.items ?? []);
      } catch {
        /* transient network error — keep last state */
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    const timer = window.setInterval(load, POLL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [tick]);

  return { conversations, loading, refresh };
}
