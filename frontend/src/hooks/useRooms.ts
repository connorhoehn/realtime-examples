// frontend/src/hooks/useRooms.ts
//
// Rooms hook — list/create/join/leave rooms plus real-time member tracking.
// Handles social:member_joined and social:member_left WebSocket events (RTIM-04).
// All requests use Authorization: Bearer idToken against VITE_PLATFORM_API_URL.

import { useState, useEffect, useRef, useCallback } from 'react';
import type { GatewayMessage } from '../types/gateway';
// Optional, so this hook does not drag a provider requirement into every
// screen that wants to know what rooms exist. It used to call `useToast()`,
// which throws without a ToastProvider above it — and that one line is why the
// document page could not list rooms as places to send a page to: the page
// degrades without its providers on purpose, so it could not afford a hook
// that insists on one. A missing provider should cost the toast, not the
// feature.
import { useToastOptional } from '@connorhoehn/ui-components';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RoomItem {
  roomId: string;
  /** `room:<slug>` — a room's chat channel is its call lobby. */
  channelId: string;
  /** As sent by the API; `channelId` is derived from it. */
  slug?: string;
  name: string;
  type: 'standalone' | 'group' | 'dm';
  ownerId: string;
  groupId?: string;
  dmPeerUserId?: string;
  createdAt: string;
}

export interface RoomMemberItem {
  roomId: string;
  userId: string;
  displayName?: string;
  joinedAt: string;
}

export type OnMessageFn = (handler: (msg: GatewayMessage) => void) => () => void;

export interface UseRoomsOptions {
  idToken: string | null;
  onMessage: OnMessageFn;
}

export interface UseRoomsReturn {
  rooms: RoomItem[];
  activeRoom: RoomItem | null;
  setActiveRoom: (room: RoomItem | null) => void;
  /** Resolves with the room, so a caller can act on it — adopt it, post into it — without re-reading the list. */
  createRoom: (name: string) => Promise<RoomItem>;
  // Both of these RETURN the room they created, the way `createRoom` does —
  // they were annotated `Promise<void>` while their bodies ended in `return
  // room`, so a caller that wanted to open what it had just made had to go
  // looking for it in the list instead.
  createDM: (peerId: string) => Promise<RoomItem>;
  createGroupRoom: (groupId: string, name: string) => Promise<RoomItem>;
  joinRoom: (roomId: string) => Promise<void>;
  leaveRoom: (roomId: string) => Promise<void>;
  loadMembers: (roomId: string) => Promise<void>;
  members: RoomMemberItem[];
  loading: boolean;
  error: string | null;
  /** Retry the GET /api/rooms hydrate after a fetch failure. */
  retry: () => void;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/**
 * `GET /api/rooms` does not send a channelId, and `RoomItem` declares one.
 *
 * So every room hydrated from the API had `channelId: undefined`, and callers
 * that key on it — App.tsx builds `new Map(rooms.map(r => [r.channelId, r]))`
 * — collapsed every real room onto the single key `undefined`, then switched
 * to that channel on click. DMs were fine, because the code that synthesises
 * those rows sets the field explicitly; only real rooms were affected, which
 * is why it survived.
 *
 * A room's chat channel IS its call lobby, `room:<slug>` (AppLayout says the
 * same where it navigates to one), so the id is derivable and belongs here —
 * at the edge where the API shape becomes the app's shape — rather than in
 * each caller.
 */
function withChannelId<T extends { channelId?: string; slug?: string; roomId: string }>(room: T): T {
  if (room.channelId) return room;
  return { ...room, channelId: room.slug ? `room:${room.slug}` : room.roomId };
}

export function useRooms({ idToken, onMessage }: UseRoomsOptions): UseRoomsReturn {
  const [rooms, setRooms] = useState<RoomItem[]>([]);
  const [activeRoom, setActiveRoomState] = useState<RoomItem | null>(null);
  const [members, setMembers] = useState<RoomMemberItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const { toast } = useToastOptional() ?? {};

  const baseUrl = (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';

  const retry = useCallback(() => setReloadKey((k) => k + 1), []);

  // ---- Stable refs for WS handler -----------------------------------------

  const onMessageRef = useRef(onMessage);
  useEffect(() => {
    onMessageRef.current = onMessage;
  }, [onMessage]);

  const activeRoomRef = useRef<string | null>(null);

  // ---- On mount: fetch my rooms --------------------------------------------

  useEffect(() => {
    if (!idToken || !baseUrl) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(`${baseUrl}/api/rooms`, {
      headers: { Authorization: `Bearer ${idToken}` },
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load rooms (${res.status})`);
        return res.json() as Promise<{ rooms: (RoomItem & { slug?: string })[] }>;
      })
      .then((data) => {
        if (cancelled) return;
        setRooms((data.rooms ?? []).map(withChannelId));
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setError(err.message);
        toast?.("Couldn't load rooms", { type: 'error' });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [idToken, baseUrl, reloadKey, toast]);

  // ---- WS handler: member joined / member left (RTIM-04) ------------------

  useEffect(() => {
    const unregister = onMessageRef.current((msg) => {
      const payload = ((msg as Record<string, unknown>).payload ?? msg) as Record<string, unknown>;
      if (msg.type === 'social:member_joined' && payload.roomId === activeRoomRef.current) {
        setMembers((prev) => [
          ...prev,
          {
            roomId: payload.roomId as string,
            userId: payload.userId as string,
            displayName: payload.displayName as string | undefined,
            joinedAt: new Date().toISOString(),
          },
        ]);
      } else if (msg.type === 'social:member_left' && payload.roomId === activeRoomRef.current) {
        setMembers((prev) => prev.filter((m) => m.userId !== (payload.userId as string)));
      }
    });

    return unregister;
  }, []);  

  // ---- loadMembers (ROOM-06) -----------------------------------------------

  const loadMembers = useCallback(async (roomId: string): Promise<void> => {
    if (!idToken) return;
    try {
      const res = await fetch(`${baseUrl}/api/rooms/${roomId}/members`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) throw new Error(`Failed to load members (${res.status})`);
      const data = await res.json() as { members: RoomMemberItem[] };
      setMembers(data.members ?? []);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [idToken, baseUrl]);  

  // ---- setActiveRoom -------------------------------------------------------

  const setActiveRoom = useCallback((room: RoomItem | null): void => {
    activeRoomRef.current = room?.roomId ?? null;
    setActiveRoomState(room);
    if (room) {
      void loadMembers(room.roomId);
    }
  }, [loadMembers]);

  // ---- createRoom ----------------------------------------------------------

  const createRoom = useCallback(async (name: string): Promise<RoomItem> => {
    if (!idToken || !baseUrl) { setError('Social API not configured'); throw new Error('Social API not configured'); }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${baseUrl}/api/rooms`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error(`Failed to create room (${res.status})`);
      const room = withChannelId(await res.json() as RoomItem);
      setRooms((prev) => [room, ...prev]);
      return room;
    } catch (err) {
      setError((err as Error).message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [idToken, baseUrl]);

  // ---- createDM ------------------------------------------------------------

  const createDM = useCallback(async (peerId: string): Promise<RoomItem> => {
    // Throws rather than returning nothing, matching `createRoom` above: these
    // now promise a room, and "no token" is a misconfiguration the caller has
    // to hear about, not an empty success it would have to test for.
    if (!idToken) { setError('Social API not configured'); throw new Error('Social API not configured'); }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${baseUrl}/api/rooms/dm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ peerId }),
      });
      if (!res.ok) throw new Error(`Failed to create DM (${res.status})`);
      const room = withChannelId(await res.json() as RoomItem);
      setRooms((prev) => [room, ...prev]);
      return room;
    } catch (err) {
      setError((err as Error).message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [idToken, baseUrl]);

  // ---- joinRoom ------------------------------------------------------------

  const joinRoom = useCallback(async (roomId: string): Promise<void> => {
    if (!idToken) return;
    if (!roomId) {
      setError('joinRoom called with empty roomId');
      return;
    }
    setError(null);
    try {
      const res = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(roomId)}/join`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) throw new Error(`Failed to join room (${res.status})`);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [idToken, baseUrl]);

  // ---- leaveRoom -----------------------------------------------------------

  const leaveRoom = useCallback(async (roomId: string): Promise<void> => {
    if (!idToken) return;
    setError(null);
    try {
      const res = await fetch(`${baseUrl}/api/rooms/${roomId}/leave`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) throw new Error(`Failed to leave room (${res.status})`);
      setRooms((prev) => prev.filter((r) => r.roomId !== roomId));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [idToken, baseUrl]);  

  // ---- createGroupRoom (ROOM-02) -------------------------------------------

  const createGroupRoom = useCallback(async (groupId: string, name: string): Promise<RoomItem> => {
    if (!idToken) { setError('Social API not configured'); throw new Error('Social API not configured'); }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${baseUrl}/api/groups/${groupId}/rooms`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error(`Failed to create group room (${res.status})`);
      const room = withChannelId(await res.json() as RoomItem);
      setRooms((prev) => [room, ...prev]);
      return room;
    } catch (err) {
      setError((err as Error).message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [idToken, baseUrl]);

  return {
    rooms,
    activeRoom,
    setActiveRoom,
    createRoom,
    createDM,
    createGroupRoom,
    joinRoom,
    leaveRoom,
    loadMembers,
    members,
    loading,
    error,
    retry,
  };
}
