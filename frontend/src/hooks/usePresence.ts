// frontend/src/hooks/usePresence.ts
//
// Presence hook — subscribes to the gateway presence service, maintains a
// live user list for the current channel, and provides a setTyping helper.
//
// Composes on top of useWebSocket: accepts sendMessage / onMessage from that
// hook and handles the presence protocol independently.

import { useState, useEffect, useRef, useCallback } from 'react';
import type { ConnectionState, GatewayMessage } from '../types/gateway';

// ---------------------------------------------------------------------------
// Public types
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
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  currentChannel: string;
  connectionState: ConnectionState;
  displayName: string;
  /** Local user's stable id (Cognito sub). Included in presence metadata so
   * other clients can target this user — required by the per-user call
   * button in CollapsibleSidebar. */
  userId?: string | null;
  /** Per-tab WebSocket clientId. When provided, the local user is
   *  optimistically added to the users map right after we send our
   *  `presence:set` — without it, the server's snapshot reply to
   *  `subscribe` races our own `set` and the user never sees themselves
   *  in the list until a refresh forces a fresh snapshot. */
  clientId?: string | null;
}

// Heartbeat interval in milliseconds
const HEARTBEAT_INTERVAL_MS = 30_000;
// Periodic re-subscribe to force a fresh server snapshot. Without
// this, if a `presence:update` broadcast is ever lost (network blip,
// transient gateway state, multi-pod race), the missing user STAYS
// missing until the next manual reconnect. 60s caps that to a one-
// minute UX window.
const RESUBSCRIBE_INTERVAL_MS = 60_000;

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function usePresence(options: UsePresenceOptions): UsePresenceReturn {
  const { sendMessage, onMessage, currentChannel, connectionState, displayName, userId, clientId } = options;

  // ---- State ---------------------------------------------------------------
  const [users, setUsers] = useState<Map<string, PresenceUser>>(new Map());

  // ---- Refs ----------------------------------------------------------------
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const resubscribeRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  const userIdRef = useRef(userId);
  useEffect(() => {
    userIdRef.current = userId;
  }, [userId]);

  // ---- Message handler -----------------------------------------------------
  useEffect(() => {
    const unregister = onMessage((msg: GatewayMessage) => {
      if (msg.type !== 'presence') return;

      if (msg.action === 'subscribed') {
        // Server sends { presence: [...] } with the current channel users.
        // MERGE (don't clobber) — the snapshot may race the optimistic
        // self-seed below, and the server may have transient gaps. Start
        // from prev and overlay incoming users by clientId; don't drop
        // anyone in prev who isn't in this snapshot.
        const incoming = (msg.presence as PresenceUser[] | undefined)
          ?? (msg.users as PresenceUser[] | undefined)
          ?? [];
        setUsers((prev) => {
          const next = new Map(prev);
          for (const user of incoming) {
            next.set(user.clientId, user);
          }
          return next;
        });
        return;
      }

      if (msg.action === 'update') {
        // Server sends { presence: { clientId, status, metadata, ... } }
        const presence = msg.presence as { clientId: string; status: string; metadata: Record<string, unknown> } | undefined;
        const clientId = presence?.clientId ?? (msg.clientId as string);
        if (!clientId) return;
        const status = presence?.status ?? 'online';
        const metadata = presence?.metadata ?? {};
        setUsers((prev) => {
          const next = new Map(prev);
          next.set(clientId, { clientId, status, metadata });
          return next;
        });
        return;
      }

      if (msg.action === 'offline') {
        const clientId = msg.clientId as string;
        setUsers((prev) => {
          const next = new Map(prev);
          next.delete(clientId);
          return next;
        });
      }
    });

    return unregister;
  }, [onMessage]);

  // ---- Subscribe / heartbeat on connect / channel change ------------------
  useEffect(() => {
    // Guard: only subscribe when connected and channel is set
    if (connectionState !== 'connected' || !currentChannel) {
      return;
    }

    // Announce ourselves FIRST so the server's channel-presence Map is
    // populated before any peer's `subscribe` reads from it. Then subscribe
    // to receive the snapshot. (Reversed in this order to fix a race where
    // peers' fresh `subscribe` reads landed before our `set` was applied,
    // hiding us from their roster until the next snapshot interval.)
    sendMessage({
      service: 'presence',
      action: 'set',
      status: 'online',
      metadata: { displayName: displayNameRef.current, userId: userIdRef.current ?? undefined },
      channels: [currentChannel],
    });

    // Subscribe to the channel.
    sendMessage({ service: 'presence', action: 'subscribe', channel: currentChannel });

    // Optimistic self-add. The server's snapshot reply to `subscribe`
    // races our `set` above — without this the user wouldn't see
    // themselves in the channel list until a manual refresh. The
    // server's eventual broadcast also doesn't go back to the sender,
    // so we'd never get a real `presence:update` for ourselves
    // either. Seed locally on the assumption that `set` will succeed;
    // if it doesn't, the next snapshot (next subscribe or refresh)
    // would have us anyway.
    if (clientId) {
      setUsers((prev) => {
        if (prev.has(clientId)) return prev;
        const next = new Map(prev);
        next.set(clientId, {
          clientId,
          status: 'online',
          metadata: {
            displayName: displayNameRef.current,
            userId: userIdRef.current ?? undefined,
          },
        });
        return next;
      });
    }

    // Start heartbeat interval
    heartbeatRef.current = setInterval(() => {
      sendMessageRef.current({
        service: 'presence',
        action: 'heartbeat',
        metadata: { displayName: displayNameRef.current, userId: userIdRef.current ?? undefined, isTyping: false },
        channels: [currentChannelRef.current],
      });
    }, HEARTBEAT_INTERVAL_MS);

    // Periodic re-subscribe — defensive snapshot refresh. The server's
    // reply (`presence:subscribed`) replaces the local users map with
    // the authoritative current set for the channel, so any user we
    // missed (broadcast dropped, joined before our subscribe completed)
    // shows up within RESUBSCRIBE_INTERVAL_MS.
    resubscribeRef.current = setInterval(() => {
      sendMessageRef.current({
        service: 'presence',
        action: 'subscribe',
        channel: currentChannelRef.current,
      });
    }, RESUBSCRIBE_INTERVAL_MS);

    // Cleanup: unsubscribe and clear interval when channel changes or unmounts
    return () => {
      if (heartbeatRef.current !== null) {
        clearInterval(heartbeatRef.current);
        heartbeatRef.current = null;
      }
      if (resubscribeRef.current !== null) {
        clearInterval(resubscribeRef.current);
        resubscribeRef.current = null;
      }
      // Only unsubscribe if we were actually connected when this effect ran
      sendMessageRef.current({
        service: 'presence',
        action: 'unsubscribe',
        channel: currentChannel,
      });
      // Clear user list on channel exit
      setUsers(new Map());
    };
  }, [currentChannel, connectionState]); // eslint-disable-line react-hooks/exhaustive-deps
  // sendMessage intentionally excluded — we use sendMessageRef for stable access.

  // ---- setTyping -----------------------------------------------------------
  const setTyping = useCallback(
    (isTyping: boolean) => {
      sendMessageRef.current({
        service: 'presence',
        action: 'set',
        status: isTyping ? 'typing' : 'online',
        metadata: { displayName: displayNameRef.current, userId: userIdRef.current ?? undefined, isTyping },
        channels: [currentChannelRef.current],
      });

      if (isTyping) {
        // Auto-clear: reset the timer so repeated calls extend the window
        if (typingTimerRef.current !== null) {
          clearTimeout(typingTimerRef.current);
        }
        typingTimerRef.current = setTimeout(() => {
          sendMessageRef.current({
            service: 'presence',
            action: 'set',
            status: 'online',
            metadata: { displayName: displayNameRef.current, userId: userIdRef.current ?? undefined, isTyping: false },
            channels: [currentChannelRef.current],
          });
          typingTimerRef.current = null;
        }, 2_000);
      } else {
        // Explicit stop: cancel any pending auto-clear
        if (typingTimerRef.current !== null) {
          clearTimeout(typingTimerRef.current);
          typingTimerRef.current = null;
        }
      }
    },
    []  
    // All deps are accessed via refs — stable callback that never causes re-renders
  );

  // ---- Derive array from map for consumers ---------------------------------
  const usersArray = Array.from(users.values());

  return { users: usersArray, setTyping };
}
