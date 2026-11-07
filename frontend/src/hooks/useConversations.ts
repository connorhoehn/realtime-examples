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
  /** This person keeps it at the top of their rail. Theirs alone. */
  pinned?: boolean;
  /** ISO: no notifications from this conversation until then. Null/absent: not muted. */
  mutedUntil?: string | null;
  /** ISO: they marked it unread from this message onwards. */
  unreadFrom?: string | null;
  /**
   * A heading this person filed the thread under, their own — the Slack/Teams
   * "custom section". Absent or null means the default grouping (Direct
   * messages / Channels). Per person like `pinned`: how you file a channel is
   * invisible to everyone else in it.
   */
  section?: string | null;
}

/** What a person can change about a conversation of theirs. */
export interface ConversationStatePatch {
  pinned?: boolean;
  muted?: boolean;
  mutedUntil?: string | null;
  unreadFrom?: string | null;
  /** A heading to file it under, or null to go back to the default grouping. */
  section?: string | null;
}

/** True while `mutedUntil` is still in the future. */
export function isMuted(row: Pick<ConversationRow, 'mutedUntil'>): boolean {
  return !!row.mutedUntil && Date.parse(row.mutedUntil) > Date.now();
}

const POLL_MS = 20_000;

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

/** What POST /api/chat/dm-groups answers: the canonical channel and its members. */
export interface CreatedDmGroup {
  channel: string;
  members: string[];
}

/**
 * Open a DM with these people through the gateway (POST /api/chat/dm-groups).
 *
 * A group too large for the member-addressed name is `chat:dmg:<hash>`, and a
 * hash cannot be read back: the gateway records the members here, and only
 * then do its chat and call services admit them (realtime-modules 0.146
 * refuses an unrecorded group to everyone). The caller is always a member;
 * the gateway adds them whether or not they are in `members`.
 */
export async function createDmGroupRequest(opts: {
  base: string;
  idToken: string | null;
  members: string[];
  fetchImpl?: typeof fetch;
}): Promise<CreatedDmGroup> {
  const doFetch = opts.fetchImpl ?? fetch;
  const res = await doFetch(`${opts.base}/api/chat/dm-groups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(opts.idToken ? { Authorization: `Bearer ${opts.idToken}` } : {}) },
    body: JSON.stringify({ members: opts.members }),
  });
  const body = (await res.json().catch(() => ({}))) as Partial<CreatedDmGroup> & { error?: { message?: string } | string };
  if (!res.ok || typeof body.channel !== 'string' || !Array.isArray(body.members)) {
    const reason = typeof body.error === 'string' ? body.error : body.error?.message;
    throw new Error(reason ?? `The gateway refused (${res.status})`);
  }
  return { channel: body.channel, members: body.members };
}

export function useConversations(idToken: string | null): {
  conversations: ConversationRow[];
  /** Pin / mute / mark unread, applied locally first so the rail does not lag the click. */
  patchConversation: (channel: string, patch: ConversationStatePatch) => Promise<void>;
  loading: boolean;
  /**
   * Set when the LAST attempt failed and we have nothing to show for it.
   *
   * Keeping the previous rows on a transient failure is right; reporting
   * NOTHING about a failure is not. With no rows and no error the rail said
   * "No conversations yet", which is the same sentence a brand-new account
   * gets — so a gateway that was down, or a token that had expired, looked
   * exactly like having no friends. Cleared as soon as a load succeeds.
   */
  error: string | null;
  refresh: () => void;
  /** Record a group DM's members with the gateway before opening it (see createDmGroupRequest). */
  createDmGroup: (members: string[]) => Promise<CreatedDmGroup>;
} {
  const [conversations, setConversations] = useState<ConversationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const idTokenRef = useRef(idToken);
  useEffect(() => { idTokenRef.current = idToken; }, [idToken]);
  // Read inside the polling closure, which is created once per `tick` and
  // would otherwise compare against the rows as they were when it was made.
  const conversationsRef = useRef<ConversationRow[]>([]);

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    const base = gatewayHttpBase();
    if (!base) { setLoading(false); return; }
    // Only ever reported when the list is EMPTY — see `report`. A poll that
    // fails behind rows already on screen is noise, not news.
    const report = (why: string) =>
      setError((prev) => (conversationsRef.current.length > 0 ? null : (prev ?? why)));
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`${base}/api/chat/conversations`, {
          headers: idTokenRef.current
            ? { Authorization: `Bearer ${idTokenRef.current}` }
            : {},
        });
        if (!res.ok) {
          // Transient — keep last state, but say so when there is no last state.
          if (!cancelled) {
            report(res.status === 401 || res.status === 403
              ? 'you are not signed in'
              : `the gateway answered ${res.status}`);
          }
          return;
        }
        const body = (await res.json()) as { items?: ConversationRow[] };
        if (!cancelled) {
          setConversations(body.items ?? []);
          conversationsRef.current = body.items ?? [];
          setError(null);
        }
      } catch {
        if (!cancelled) report('we could not reach the gateway');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    const timer = window.setInterval(load, POLL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [tick]);

  const patchConversation = useCallback(async (channel: string, patch: ConversationStatePatch) => {
    const base = gatewayHttpBase();
    if (!base) throw new Error('No gateway configured');
    // Optimistic: the row moves the moment they choose it. A refusal puts it
    // back by way of the refetch below.
    setConversations((prev) => prev.map((c) => (c.channel === channel
      ? {
          ...c,
          ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
          ...(patch.mutedUntil !== undefined
            ? { mutedUntil: patch.mutedUntil }
            : patch.muted !== undefined
              ? { mutedUntil: patch.muted ? new Date(Date.now() + 100 * 365 * 24 * 3600_000).toISOString() : null }
              : {}),
          ...(patch.unreadFrom !== undefined ? { unreadFrom: patch.unreadFrom } : {}),
          ...(patch.section !== undefined ? { section: patch.section } : {}),
        }
      : c)));
    try {
      const res = await fetch(`${base}/api/chat/conversations/${encodeURIComponent(channel)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(idTokenRef.current ? { Authorization: `Bearer ${idTokenRef.current}` } : {}) },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `The gateway refused (${res.status})`);
      }
      const { conversation } = (await res.json()) as { conversation?: ConversationRow };
      if (conversation) setConversations((prev) => prev.map((c) => (c.channel === channel ? { ...c, ...conversation } : c)));
    } catch (err) {
      refresh();
      throw err;
    }
  }, [refresh]);

  const createDmGroup = useCallback(async (members: string[]) => {
    const base = gatewayHttpBase();
    if (!base) throw new Error('No gateway configured');
    const created = await createDmGroupRequest({ base, idToken: idTokenRef.current, members });
    // The gateway wrote a row for every member; show it in the rail now.
    refresh();
    return created;
  }, [refresh]);

  return { conversations, patchConversation, loading, error, refresh, createDmGroup };
}
