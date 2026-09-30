// useChannelPreviews — the last thing said in each room, for the rail.
//
// DM rows get their preview from the gateway's conversations index, which is
// written per DM message and read in one request. Rooms are not in that index,
// so a room row read "# general" and nothing else, while the DM beside it
// read "Carol: see the doc". This closes that gap from the source that
// already exists for rooms: the gateway's browser-facing history route,
// `GET /api/chat/channel/:channel/history?limit=1`.
//
// Cost is bounded on purpose. One request per room, once — then a room is
// re-read only when something says it changed: the count of unread
// notifications for it moved, or the open thread received a message. The
// rail re-renders constantly; this must not turn that into traffic.

import { useEffect, useMemo, useRef, useState } from 'react';

export interface ChannelPreview {
  /** "Carol: see the doc" — the sender first, the way the DM rows read. */
  preview: string;
  /** ISO timestamp of that message. */
  at: string;
}

interface HistoryMessage {
  userId?: string;
  clientId?: string;
  message?: string;
  timestamp?: string;
  /** Set when the author removed it; the row said "sent a message" without this. */
  deletedAt?: string;
  metadata?: { displayName?: unknown; attachments?: unknown; system?: unknown; deleted?: unknown } | null;
}

const PREVIEW_MAX = 140;

function gatewayHttpBase(): string | null {
  try {
    const wsUrl = (import.meta.env as Record<string, string | undefined>).VITE_WS_URL;
    if (!wsUrl) return null;
    const u = new URL(wsUrl);
    return `${u.protocol === 'wss:' ? 'https:' : 'http:'}//${u.host}`;
  } catch {
    return null;
  }
}

/** The newest message in a page of history, whichever order the store returns. */
export function newestOf(messages: HistoryMessage[]): HistoryMessage | null {
  let best: HistoryMessage | null = null;
  for (const m of messages) {
    if (!m || typeof m.timestamp !== 'string') continue;
    if (!best || m.timestamp > (best.timestamp ?? '')) best = m;
  }
  return best;
}

/** "Carol: see the doc", "You: on it", "Carol sent an attachment". */
export function previewOf(m: HistoryMessage, me: string | null, nameOf: (userId: string) => string | undefined): string {
  const name = m.userId && m.userId === me
    ? 'You'
    : (typeof m.metadata?.displayName === 'string' && m.metadata.displayName)
      || (m.userId ? nameOf(m.userId) ?? m.userId : 'Someone');
  // A soft-deleted message has no text, and "sent a message" is the wrong
  // thing to say about one that is gone — the row read "Carol Johnson sent a
  // message" for a message she had deleted.
  if (m.deletedAt || m.metadata?.deleted === true) return `${name} deleted a message`;
  const text = (m.message ?? '').replace(/\s+/g, ' ').trim();
  if (!text) {
    const hasFiles = Array.isArray(m.metadata?.attachments) && (m.metadata!.attachments as unknown[]).length > 0;
    return `${name} ${hasFiles ? 'sent an attachment' : 'sent a message'}`;
  }
  return `${name}: ${text}`.slice(0, PREVIEW_MAX);
}

export function useChannelPreviews(opts: {
  /** The room channels on the rail. */
  channels: readonly string[];
  idToken: string | null;
  me: string | null;
  nameOf: (userId: string) => string | undefined;
  /**
   * Per-channel change signals: when a channel's value changes, its preview
   * is read again. Unread counts and the open thread's last message id are
   * the two signals the rail already has.
   */
  signals: ReadonlyMap<string, string | number>;
}): ReadonlyMap<string, ChannelPreview> {
  const { channels, idToken, me, nameOf, signals } = opts;
  const [previews, setPreviews] = useState<Map<string, ChannelPreview>>(() => new Map());
  const seenSignal = useRef<Map<string, string | number | undefined>>(new Map());
  const idTokenRef = useRef(idToken);
  idTokenRef.current = idToken;
  const nameOfRef = useRef(nameOf);
  nameOfRef.current = nameOf;

  // Which channels need a read this pass: never read, or signalled since.
  const stale = useMemo(() => {
    const out: string[] = [];
    for (const ch of channels) {
      const sig = signals.get(ch);
      if (!seenSignal.current.has(ch) || seenSignal.current.get(ch) !== sig) out.push(ch);
    }
    return out;
  }, [channels, signals]);

  // Not before the token: the gateway answers an anonymous request for a
  // members-only channel with an EMPTY list (the anonymous dev identity is
  // not a member), and recording that as "seen" left the row blank until the
  // next message arrived. A channel is marked seen only once it has answered.
  const hasToken = !!idToken;
  useEffect(() => {
    if (stale.length === 0 || !hasToken) return;
    const base = gatewayHttpBase();
    if (!base) return;
    let cancelled = false;
    // Mark first, so a re-render mid-flight does not start the same reads again.
    const asked = new Map(stale.map((ch) => [ch, signals.get(ch)] as const));
    void Promise.all(
      stale.map(async (ch) => {
        try {
          const res = await fetch(`${base}/api/chat/channel/${encodeURIComponent(ch)}/history?limit=1`, {
            headers: idTokenRef.current ? { Authorization: `Bearer ${idTokenRef.current}` } : {},
          });
          if (!res.ok) return null;
          const body = (await res.json()) as { messages?: HistoryMessage[] };
          const m = newestOf(Array.isArray(body.messages) ? body.messages : []);
          if (!m || typeof m.timestamp !== 'string') return [ch, null] as const;
          return [ch, { preview: previewOf(m, me, nameOfRef.current), at: m.timestamp }] as const;
        } catch {
          return null;
        }
      }),
    ).then((results) => {
      if (cancelled) return;
      // Nothing answered (the gateway is down, or every read failed): keep
      // the same Map. A fresh one re-rendered the page, which rebuilds the
      // rail's channel list, which makes the same channels stale again — a
      // read loop against a gateway that is not there, as fast as fetch can
      // reject (MessagesPage hung under test once VITE_WS_URL was set).
      if (results.every((r) => r === null)) return;
      setPreviews((prev) => {
        const next = new Map(prev);
        for (const r of results) {
          if (!r) continue;
          const [ch, p] = r;
          seenSignal.current.set(ch, asked.get(ch));
          if (p) next.set(ch, p);
          else next.delete(ch);
        }
        return next;
      });
    });
    return () => { cancelled = true; };
  }, [stale, signals, me, hasToken]);

  return previews;
}

export default useChannelPreviews;
