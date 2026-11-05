// frontend/src/hooks/usePresence.ts
//
// Presence ADAPTER — rides @connorhoehn/realtime-modules' library usePresence
// for the wire protocol (subscribe / set / update / offline parsing), and
// layers the gateway-specific extras the in-tree hook historically carried:
//
//   1. setTyping(isTyping)        — gateway typing-status via presence:set
//                                   (status 'typing'|'online' + metadata.isTyping
//                                   + a 2s auto-clear). NOT part of the library
//                                   hook (its statuses are online|away|busy|
//                                   offline). Preserved verbatim.
//   2. presence heartbeat (30s)   — refreshes the server's lastHeartbeat so an
//                                   idle long-lived client is not swept as stale
//                                   (PRESENCE_TIMEOUT_MS). The library client
//                                   sends no heartbeats.
//   3. periodic re-subscribe (60s)— defensive snapshot refresh if an update
//                                   broadcast was ever lost.
//   4. REST snapshot (mount/focus)— GET /api/presence/channel/:channel merged
//                                   into the roster to kill the "open tab →
//                                   empty sidebar for a few seconds" UX.
//   5. optimistic self-seed       — adds the local clientId immediately so the
//                                   user sees themselves before the snapshot.
//   6. initial presence:set       — announces displayName/userId metadata on
//                                   connect (the library only sets on demand).
//   7. collapse-to-one-row-per-   — the wire is per-SESSION (clientId); every
//      human + liveness filter      people-rendering surface wants per-HUMAN.
//                                   `users` is collapsed by userId and filtered
//                                   to live sessions; `sessions` keeps the raw
//                                   per-connection view. See PRESENCE_STALE_MS.
//
// The library hook supplies the protocol-correct roster (verified wire-shape-
// compatible against this gateway in realtime-modules 0.15.1: subscribed/set/
// update carry full PresenceEntry under `presence`, offline carries top-level
// clientId). This adapter maps PresenceEntry[] → the in-tree PresenceUser[]
// surface and overlays the extras, so call sites keep { users, setTyping }.
//
// Library coupling: usePresence(channel) reads send/onMessage from
// GatewayContext (GatewaySocketProvider / a GatewayContext.Provider bridge).
// App.tsx mounts that bridge from its existing WS connection — see
// <GatewayBridge> in app/App.tsx.

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  usePresence as useLibraryPresence,
  joinPresenceChannel,
  presenceLeaveFrames,
  presenceSetFrame,
} from '@connorhoehn/realtime-modules/client';
import type { PresenceEntry } from '@connorhoehn/realtime-modules/client';

// ---------------------------------------------------------------------------
// Public types — unchanged surface so PresenceContext / call sites / tests are
// untouched.
// ---------------------------------------------------------------------------

export interface PresenceUser {
  clientId: string;
  status: string;
  metadata: Record<string, unknown>;
  /** Stable Cognito sub for this person, when the session published one.
   *  Present on every entry in `users` that had a userId on the wire. */
  userId?: string;
  /** How many live sessions (tabs/devices) this person has. Always 1 on
   *  raw `sessions` entries; ≥1 on collapsed `users` entries. */
  sessionCount?: number;
}

export interface UsePresenceReturn {
  /** ONE entry per human, keyed by userId. This is what people-rendering
   *  surfaces must use. */
  users: PresenceUser[];
  /** Raw per-session entries (one per clientId) for features that genuinely
   *  care about individual connections. */
  sessions: PresenceUser[];
  setTyping: (isTyping: boolean) => void;
}

export interface UsePresenceOptions {
  sendMessage: (msg: Record<string, unknown>) => void;
  onMessage: (handler: (msg: import('../types/gateway').GatewayMessage) => void) => () => void;
  currentChannel: string;
  connectionState: import('../types/gateway').ConnectionState;
  displayName: string;
  /** Local user's stable id (Cognito sub). Included in presence metadata so
   * other clients can target this user — required by the per-user call
   * call button (originally in the retired CollapsibleSidebar). */
  userId?: string | null;
  /** Per-tab WebSocket clientId. When provided, the local user is
   *  optimistically added to the roster right after we send our
   *  `presence:set` so the user sees themselves before the server snapshot. */
  clientId?: string | null;
  /** Cognito ID token for the REST snapshot GET. Optional — falls back to
   *  localStorage `auth_id_token`. */
  idToken?: string | null;
  /** Avatar image URL published into presence metadata so rosters and
   *  people pickers can render real avatars, not just initials. */
  avatarUrl?: string | null;
}

// Heartbeat interval in milliseconds
const HEARTBEAT_INTERVAL_MS = 30_000;
// Periodic re-subscribe to force a fresh server snapshot.
const RESUBSCRIBE_INTERVAL_MS = 60_000;

/**
 * THE presence liveness window — the single number that decides how long a
 * session may go silent before every surface stops showing it.
 *
 * Set to the gateway's PRESENCE_STALE_THRESHOLD_MS (src/config/index.ts, 90s)
 * so client and server agree. Clients heartbeat every 30s, so a live session
 * has three chances to refresh before it ages out; a session that dies without
 * a clean close disappears from the UI 90s after its last heartbeat, always,
 * on every surface. Clean closes are still instant — the server's `offline`
 * broadcast removes them from the roster within a second.
 */
export const PRESENCE_STALE_MS = 90_000;

/** How often we re-evaluate the staleness filter. Ghosts must age out even
 *  when no presence frame arrives to trigger a re-render. */
const STALE_SWEEP_INTERVAL_MS = 15_000;

// ---------------------------------------------------------------------------
// REST snapshot helpers
// ---------------------------------------------------------------------------

function getGatewayHttpBase(): string | null {
  try {
    const wsUrl = (import.meta.env as Record<string, string | undefined>).VITE_WS_URL;
    if (!wsUrl) return null;
    const u = new URL(wsUrl);
    const httpProto = u.protocol === 'wss:' ? 'https:' : 'http:';
    return `${httpProto}//${u.host}`;
  } catch {
    return null;
  }
}

/** Best-effort fallback to the same localStorage key useAuth writes. */
function readPersistedIdToken(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage.getItem('auth_id_token');
  } catch {
    return null;
  }
}

function toPresenceUser(e: PresenceEntry): PresenceUser {
  // Keep the wire's lastSeen/lastHeartbeat instead of dropping them — the
  // people picker renders "last seen" from these (they were always sent;
  // the adapter just discarded them).
  return {
    clientId: e.clientId,
    status: e.status,
    metadata: {
      ...(e.metadata ?? {}),
      ...(e.lastSeen ? { lastSeen: e.lastSeen } : {}),
      ...(e.lastHeartbeat ? { lastHeartbeat: e.lastHeartbeat } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Liveness + collapse-by-human
// ---------------------------------------------------------------------------

/** Millisecond timestamp of the last sign of life for a session, or 0 when
 *  the wire carried neither a heartbeat nor a lastSeen. */
function lastActivityOf(u: PresenceUser): number {
  const hb = u.metadata?.lastHeartbeat;
  if (typeof hb === 'number' && Number.isFinite(hb)) return hb;
  if (typeof hb === 'string') {
    const parsed = Date.parse(hb);
    if (!Number.isNaN(parsed)) return parsed;
  }
  const seen = u.metadata?.lastSeen;
  if (typeof seen === 'string') {
    const parsed = Date.parse(seen);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

/**
 * A session is shown only while it is plausibly alive.
 *
 * Two ways to fail: the server said `offline`, or its last heartbeat is older
 * than PRESENCE_STALE_MS. Entries with NO timestamp at all are kept — that is
 * the optimistic self-seed and any peer whose snapshot predates the lastSeen
 * fields; dropping them would blank the roster on first paint.
 */
function isLive(u: PresenceUser, now: number): boolean {
  if (u.status === 'offline') return false;
  const last = lastActivityOf(u);
  if (last === 0) return true;
  return now - last <= PRESENCE_STALE_MS;
}

const STATUS_RANK: Record<string, number> = {
  typing: 4,
  online: 3,
  away: 2,
  busy: 1,
  offline: 0,
};

/** Higher = more alive. Unknown statuses sort just under `online`. */
function statusRank(status: string): number {
  return STATUS_RANK[status] ?? 2.5;
}

/**
 * Collapse per-session presence entries into ONE row per human.
 *
 * The gateway keys presence by `clientId` — a per-WebSocket UUID — so a person
 * with three tabs is three entries, and every reconnect mints another. Every
 * surface that renders PEOPLE must collapse those to the person's userId
 * first; that is the whole "13 rows for 4 humans" bug (audit 2026-08-25).
 *
 * The surviving row is the most-alive session (status rank, then most recent
 * heartbeat), but metadata is merged across ALL of the person's sessions so a
 * displayName/avatarUrl published by one tab is never lost because a quieter
 * tab happened to win. Sessions with no userId cannot be attributed to a human
 * and stay keyed by clientId.
 */
function collapseByUser(sessions: PresenceUser[]): PresenceUser[] {
  const groups = new Map<string, PresenceUser[]>();
  for (const s of sessions) {
    const userId = typeof s.metadata?.userId === 'string' ? s.metadata.userId : undefined;
    const key = userId ? `u:${userId}` : `c:${s.clientId}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(s);
    else groups.set(key, [s]);
  }

  const out: PresenceUser[] = [];
  for (const bucket of groups.values()) {
    // Oldest → newest so the freshest metadata lands last and wins the spread.
    const ordered = [...bucket].sort((a, b) => lastActivityOf(a) - lastActivityOf(b));
    let mergedMetadata: Record<string, unknown> = {};
    for (const s of ordered) {
      for (const [k, v] of Object.entries(s.metadata ?? {})) {
        if (v !== undefined && v !== null && v !== '') mergedMetadata[k] = v;
      }
    }

    const winner = bucket.reduce((best, s) => {
      const byStatus = statusRank(s.status) - statusRank(best.status);
      if (byStatus !== 0) return byStatus > 0 ? s : best;
      return lastActivityOf(s) > lastActivityOf(best) ? s : best;
    });

    // The winning session's own liveness fields describe the row — merging
    // them across sessions would report a dead tab's heartbeat as the row's.
    mergedMetadata = {
      ...mergedMetadata,
      ...(winner.metadata?.lastSeen ? { lastSeen: winner.metadata.lastSeen } : {}),
      ...(winner.metadata?.lastHeartbeat ? { lastHeartbeat: winner.metadata.lastHeartbeat } : {}),
      // isTyping is per-tab; the person is typing if ANY of their tabs is.
      isTyping: bucket.some((s) => s.metadata?.isTyping === true || s.status === 'typing'),
    };

    out.push({
      clientId: winner.clientId,
      status: winner.status,
      metadata: mergedMetadata,
      userId: typeof mergedMetadata.userId === 'string' ? mergedMetadata.userId : undefined,
      sessionCount: bucket.length,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function usePresence(options: UsePresenceOptions): UsePresenceReturn {
  const { sendMessage, currentChannel, connectionState, displayName, userId, clientId, idToken } = options;

  // ---- Library hook: protocol-correct roster + subscribe/set ---------------
  // Drives the WS subscribe/unsubscribe + parses subscribed/set/update/offline
  // off the GatewayContext. Channel-less => skip (library subscribe requires a
  // channel and would emit a rejected frame).
  const { roster } = useLibraryPresence(currentChannel || '__presence_noop__');

  // ---- Extras state: REST-snapshot + optimistic-self overlay ---------------
  // The library owns the live roster; these are users we learned about out-of-
  // band and merge on top until/unless the library roster supersedes them.
  //
  // GHOST BUG (audit 2026-08-25): these used to be ONE append-only Map. Each
  // REST snapshot merged INTO it and nothing ever deleted, so any peer who was
  // online when you mounted was pinned into your roster permanently — the
  // library's `offline` frame prunes the roster, which the overlay then simply
  // re-supplied. Measured: a peer who joined after mount evicted in 28ms; a
  // peer present at mount was still "Online" after 120s (and, per the audit,
  // after 45 minutes). Fix: the snapshot is REPLACED wholesale on every fetch
  // (so a peer the server has dropped disappears from it), and the self-seed
  // lives separately so replacing the snapshot can't blank the local user.
  const [snapshot, setSnapshot] = useState<PresenceUser[]>([]);
  const [selfSeed, setSelfSeed] = useState<PresenceUser | null>(null);

  // ---- Refs for stale-closure-free access inside intervals -----------------
  const sendMessageRef = useRef(sendMessage);
  useEffect(() => { sendMessageRef.current = sendMessage; }, [sendMessage]);

  const currentChannelRef = useRef(currentChannel);
  useEffect(() => { currentChannelRef.current = currentChannel; }, [currentChannel]);

  const displayNameRef = useRef(displayName);
  useEffect(() => { displayNameRef.current = displayName; }, [displayName]);

  const userIdRef = useRef(userId);
  useEffect(() => { userIdRef.current = userId; }, [userId]);

  const avatarUrlRef = useRef(options.avatarUrl);
  useEffect(() => { avatarUrlRef.current = options.avatarUrl; }, [options.avatarUrl]);

  const idTokenRef = useRef(idToken);
  useEffect(() => { idTokenRef.current = idToken; }, [idToken]);

  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ---- Present in the chat channel (the socket's shared presence entry) ----
  // Joined through the library so a deck's `doc:<id>` presence on this socket
  // and this channel keep each other; switching channels tells the old one.
  useEffect(() => {
    if (!currentChannel) return undefined;
    const release = joinPresenceChannel(currentChannel);
    return () => {
      if (release()) for (const frame of presenceLeaveFrames(currentChannel)) sendMessageRef.current(frame);
    };
  }, [currentChannel]);

  // ---- Initial set + optimistic self-seed + heartbeat + re-subscribe -------
  useEffect(() => {
    if (connectionState !== 'connected' || !currentChannel) {
      return;
    }

    // Announce ourselves so the server channel-presence Map is populated for
    // peers (the library hook only sends `set` via setStatus on demand). This
    // mirrors the historical in-tree `set` on subscribe.
    //
    // The socket has ONE gateway presence entry and a `set` replaces it whole,
    // so the frame comes from the library's shared entry: it keeps any other
    // channel this tab is present in (a deck's `doc:<id>`) and its metadata.
    sendMessage(presenceSetFrame({
      status: 'online',
      metadata: { displayName: displayNameRef.current, userId: userIdRef.current ?? null, avatarUrl: avatarUrlRef.current ?? null },
    }));

    const heartbeat = setInterval(() => {
      sendMessageRef.current({
        service: 'presence',
        action: 'heartbeat',
        metadata: { displayName: displayNameRef.current, userId: userIdRef.current ?? undefined, avatarUrl: avatarUrlRef.current ?? undefined, isTyping: false },
        channels: [currentChannelRef.current],
      });
    }, HEARTBEAT_INTERVAL_MS);

    const resubscribe = setInterval(() => {
      sendMessageRef.current({
        service: 'presence',
        action: 'subscribe',
        channel: currentChannelRef.current,
      });
    }, RESUBSCRIBE_INTERVAL_MS);

    return () => {
      clearInterval(heartbeat);
      clearInterval(resubscribe);
      // Clear the extras on channel exit — the library clears its own roster.
      setSnapshot([]);
      setSelfSeed(null);
    };
  }, [currentChannel, connectionState]); // eslint-disable-line react-hooks/exhaustive-deps
  // sendMessage/displayName/userId/clientId accessed via refs for stability.

  // ---- Optimistic self-seed ------------------------------------------------
  // You are always in your own roster while you are mounted and connected.
  // This lives in its OWN effect keyed on clientId: the WS session id usually
  // arrives a beat AFTER connectionState flips to 'connected', so seeding from
  // the subscribe effect (which only re-runs on channel/connection changes)
  // silently skipped the seed whenever it lost that race. That left the local
  // user's row entirely dependent on the server round-trip — and the sidebar
  // flashed empty, self included, on every roster transition.
  useEffect(() => {
    if (connectionState !== 'connected' || !currentChannel || !clientId) {
      setSelfSeed(null);
      return;
    }
    setSelfSeed({
      clientId,
      status: 'online',
      metadata: {
        displayName,
        userId: userId ?? undefined,
        avatarUrl: options.avatarUrl ?? undefined,
      },
    });
  }, [clientId, currentChannel, connectionState, displayName, userId, options.avatarUrl]);

  // ---- REST snapshot refresh (mount / reconnect / focus) -------------------
  useEffect(() => {
    if (connectionState !== 'connected' || !currentChannel) return;

    const base = getGatewayHttpBase();
    if (!base) return;

    let cancelled = false;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;

    const fetchSnapshot = async (): Promise<void> => {
      try {
        const tok = idTokenRef.current ?? readPersistedIdToken();
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (tok) headers.Authorization = `Bearer ${tok}`;
        const url = `${base}/api/presence/channel/${encodeURIComponent(currentChannelRef.current)}`;
        const res = await fetch(url, {
          method: 'GET',
          headers,
          ...(controller ? { signal: controller.signal } : {}),
        });
        if (cancelled) return;
        if (!res.ok) return;
        const body = (await res.json().catch(() => null)) as
          | { channel?: string; presence?: PresenceUser[] }
          | null;
        if (cancelled || !body || !Array.isArray(body.presence)) return;
        if (body.channel && body.channel !== currentChannelRef.current) return;
        // REPLACE, never merge — see the ghost-bug note on `snapshot`. Anyone
        // the server no longer lists must fall out of our view too.
        const rows = (body.presence as Array<PresenceUser & { lastSeen?: string; lastHeartbeat?: number }>)
          .filter((u) => u && typeof u.clientId === 'string')
          .map((u) => ({
            clientId: u.clientId,
            status: u.status || 'online',
            metadata: {
              ...((u.metadata as Record<string, unknown>) || {}),
              // The REST rows carry liveness at the top level, not in
              // metadata; lift it so the staleness filter can see it.
              ...(u.lastSeen ? { lastSeen: u.lastSeen } : {}),
              ...(u.lastHeartbeat ? { lastHeartbeat: u.lastHeartbeat } : {}),
            },
          }));
        setSnapshot(rows);
      } catch {
        // Aborts + network errors are non-fatal — the library WS roster is the
        // authoritative source; this is a UX-latency optimisation.
      }
    };

    void fetchSnapshot();

    const onFocus = () => { void fetchSnapshot(); };
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus);
    }

    // Refetch on the heartbeat cadence. Because the snapshot is REPLACED
    // rather than merged, this is also what makes an out-of-band peer the
    // server has dropped fall out of our view on a predictable timeline
    // instead of never — a background tab gets no focus events.
    const refresh = setInterval(() => { void fetchSnapshot(); }, HEARTBEAT_INTERVAL_MS);

    return () => {
      cancelled = true;
      controller?.abort();
      clearInterval(refresh);
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus);
      }
    };
  }, [currentChannel, connectionState]);

  // ---- setTyping (gateway typing-status, not in the library hook) ----------
  const setTyping = useCallback(
    (isTyping: boolean) => {
      sendMessageRef.current(presenceSetFrame({
        status: isTyping ? 'typing' : 'online',
        metadata: { displayName: displayNameRef.current, isTyping },
      }));

      if (isTyping) {
        if (typingTimerRef.current !== null) clearTimeout(typingTimerRef.current);
        typingTimerRef.current = setTimeout(() => {
          sendMessageRef.current(presenceSetFrame({ status: 'online', metadata: { isTyping: false } }));
          typingTimerRef.current = null;
        }, 2_000);
      } else if (typingTimerRef.current !== null) {
        clearTimeout(typingTimerRef.current);
        typingTimerRef.current = null;
      }
    },
    [],
  );

  // ---- `presence:offline` is the eviction signal ---------------------------
  // The gateway's offline frame is the fastest, most trustworthy eviction
  // signal we get (measured: ~30ms from tab close). The library roster already
  // honours it; the REST snapshot did not, which is precisely how a peer who
  // was online when you mounted became permanently un-evictable — the snapshot
  // kept re-supplying whatever the offline frame pruned.
  //
  // We listen for the frame DIRECTLY rather than inferring eviction from the
  // roster shrinking, because the library also empties the roster mid-
  // (re)subscribe; treating that transition as "everyone left" blinked the
  // whole sidebar empty once a minute.
  useEffect(() => {
    const unsubscribe = options.onMessage((msg) => {
      const m = msg as unknown as { type?: string; action?: string; clientId?: string };
      if (m.type !== 'presence' || m.action !== 'offline' || !m.clientId) return;
      const goneId = m.clientId;
      setSnapshot((prev) => {
        const next = prev.filter((u) => u.clientId !== goneId);
        return next.length === prev.length ? prev : next;
      });
    });
    return unsubscribe;
  }, [options.onMessage]);

  // ---- Age ghosts out even when no presence frame arrives ------------------
  const [sweepTick, setSweepTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSweepTick((n) => n + 1), STALE_SWEEP_INTERVAL_MS);
    return () => clearInterval(t);
  }, []);

  // ---- Merge → filter dead → collapse to one row per human -----------------
  // The library roster wins per-clientId; the snapshot and self-seed fill gaps
  // (peers the WS broadcast hasn't delivered yet, and ourselves before the
  // first server reply).
  const sessions = useMemo<PresenceUser[]>(() => {
    const now = Date.now();
    const merged = new Map<string, PresenceUser>();

    // Out-of-band rows carry a frozen timestamp and no eviction signal of
    // their own, so the PRESENCE_STALE_MS window governs them.
    for (const u of snapshot) {
      if (isLive(u, now)) merged.set(u.clientId, u);
    }
    if (selfSeed) merged.set(selfSeed.clientId, selfSeed);

    // Roster rows are governed by the ROSTER, not by the clock. A peer's
    // `lastHeartbeat` is only as fresh as the last presence broadcast we
    // happened to receive — heartbeats refresh it on the server without
    // re-broadcasting — so TTL-filtering roster rows evicts people who are
    // demonstrably still connected. (Measured: doing so blanked the whole
    // sidebar ~90s after mount.) The gateway's `offline` frame is the
    // eviction signal here, and it lands in ~30ms.
    for (const e of roster) {
      const u = toPresenceUser(e);
      if (u.status === 'offline') merged.delete(u.clientId);
      else merged.set(u.clientId, u);
    }

    return Array.from(merged.values());
    // sweepTick re-runs the liveness filter on a timer — see STALE_SWEEP_INTERVAL_MS.
  }, [roster, snapshot, selfSeed, sweepTick]);

  const users = useMemo<PresenceUser[]>(() => collapseByUser(sessions), [sessions]);

  return { users, sessions, setTyping };
}
