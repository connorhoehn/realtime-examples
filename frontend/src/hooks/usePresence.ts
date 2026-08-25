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
import { usePresence as useLibraryPresence } from '@connorhoehn/realtime-modules/client';
import type { PresenceEntry } from '@connorhoehn/realtime-modules/client';

// ---------------------------------------------------------------------------
// Public types — unchanged surface so PresenceContext / call sites / tests are
// untouched.
// ---------------------------------------------------------------------------

export interface PresenceUser {
  clientId: string;
  status: string;
  metadata: Record<string, unknown>;
}

export interface UsePresenceReturn {
  users: PresenceUser[];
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
   * button in CollapsibleSidebar. */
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

// ---------------------------------------------------------------------------
// REST snapshot helpers
// ---------------------------------------------------------------------------

function getGatewayHttpBase(): string | null {
  try {
    const wsUrl = (import.meta as { env?: { VITE_WS_URL?: string } }).env?.VITE_WS_URL;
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
  // band (REST snapshot, optimistic self-seed) and merge on top until/unless
  // the library roster supersedes them.
  const [overlay, setOverlay] = useState<Map<string, PresenceUser>>(new Map());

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

  // ---- Initial set + optimistic self-seed + heartbeat + re-subscribe -------
  useEffect(() => {
    if (connectionState !== 'connected' || !currentChannel) {
      return;
    }

    // Announce ourselves so the server channel-presence Map is populated for
    // peers (the library hook only sends `set` via setStatus on demand). This
    // mirrors the historical in-tree `set` on subscribe.
    sendMessage({
      service: 'presence',
      action: 'set',
      status: 'online',
      metadata: { displayName: displayNameRef.current, userId: userIdRef.current ?? undefined, avatarUrl: avatarUrlRef.current ?? undefined },
      channels: [currentChannel],
    });

    // Optimistic self-add into the overlay so the user sees themselves before
    // the server snapshot reply (which races our set and excludes the sender).
    if (clientId) {
      const seedId = clientId;
      setOverlay((prev) => {
        if (prev.has(seedId)) return prev;
        const next = new Map(prev);
        next.set(seedId, {
          clientId: seedId,
          status: 'online',
          metadata: {
            displayName: displayNameRef.current,
            userId: userIdRef.current ?? undefined,
            avatarUrl: avatarUrlRef.current ?? undefined,
          },
        });
        return next;
      });
    }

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
      // Clear the overlay on channel exit — the library clears its own roster.
      setOverlay(new Map());
    };
  }, [currentChannel, connectionState]); // eslint-disable-line react-hooks/exhaustive-deps
  // sendMessage/displayName/userId/clientId accessed via refs for stability.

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
        setOverlay((prev) => {
          const next = new Map(prev);
          for (const user of body.presence as PresenceUser[]) {
            if (user && typeof user.clientId === 'string') {
              next.set(user.clientId, {
                clientId: user.clientId,
                status: user.status || 'online',
                metadata: (user.metadata as Record<string, unknown>) || {},
              });
            }
          }
          return next;
        });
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

    return () => {
      cancelled = true;
      controller?.abort();
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus);
      }
    };
  }, [currentChannel, connectionState]);

  // ---- setTyping (gateway typing-status, not in the library hook) ----------
  const setTyping = useCallback(
    (isTyping: boolean) => {
      sendMessageRef.current({
        service: 'presence',
        action: 'set',
        status: isTyping ? 'typing' : 'online',
        metadata: { displayName: displayNameRef.current, userId: userIdRef.current ?? undefined, avatarUrl: avatarUrlRef.current ?? undefined, isTyping },
        channels: [currentChannelRef.current],
      });

      if (isTyping) {
        if (typingTimerRef.current !== null) clearTimeout(typingTimerRef.current);
        typingTimerRef.current = setTimeout(() => {
          sendMessageRef.current({
            service: 'presence',
            action: 'set',
            status: 'online',
            metadata: { displayName: displayNameRef.current, userId: userIdRef.current ?? undefined, avatarUrl: avatarUrlRef.current ?? undefined, isTyping: false },
            channels: [currentChannelRef.current],
          });
          typingTimerRef.current = null;
        }, 2_000);
      } else if (typingTimerRef.current !== null) {
        clearTimeout(typingTimerRef.current);
        typingTimerRef.current = null;
      }
    },
    [],
  );

  // ---- Merge library roster (authoritative) over the overlay ---------------
  // The library roster wins per-clientId; overlay fills gaps (self-seed before
  // first snapshot, REST-only peers the WS broadcast hasn't delivered yet).
  const users = useMemo<PresenceUser[]>(() => {
    const merged = new Map(overlay);
    for (const e of roster) {
      merged.set(e.clientId, toPresenceUser(e));
    }
    return Array.from(merged.values());
  }, [roster, overlay]);

  return { users, setTyping };
}
