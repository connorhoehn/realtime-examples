// frontend/src/hooks/useRoomsSubscription.ts
//
// useRoomsSubscription — wires the gateway's WS `room` service to the
// realtime-modules client hooks (`useHangoutRooms({ ws })`,
// `useRoomOccupancy(slug, { subscribeRoomsIndex })`,
// `useRoomMembers(slug, { ws })`).
//
// On mount: sends `{service:'room', action:'subscribe-index'}` over the
// gateway WS so the server starts streaming this client the aggregated
// occupancy-delta frames (snapshot + debounced batches).
//
// On unmount: sends `{service:'room', action:'unsubscribe-index'}` so the
// gateway can drop the index subscriber set entry.
//
// Returns three adapter callbacks whose shapes match the realtime-modules
// hook props:
//
//   - subscribeRoomsIndex(handler): fires once per affected room — the
//     hook fans the gateway's `occupancy-delta` frame's `deltas[]` into
//     N invocations so consumers can filter by slug client-side.
//
//   - subscribeRoomEvents(handler): fires for `room.created` /
//     `room.updated` / `room.archived` frames (when platform-api wires
//     these). Frame shape on the wire matches RoomEvent in realtime-
//     modules — pass through.
//
//   - subscribeRoomMemberEvents(slug, handler): sends a per-slug
//     `subscribe` over WS, listens for `member-joined` / `member-left`
//     frames matching that slug, and returns an unsubscribe fn that
//     also sends `unsubscribe`.
//
// All handlers are stored in refs so the returned callbacks are stable
// (consumer hooks register the callback in a useEffect dep array — if
// the identity flipped each render they'd re-subscribe on every render).

import { useCallback, useEffect, useRef } from 'react';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import type { GatewayMessage } from '../types/gateway';

// Mirror of realtime-modules RoomOccupancy / RoomEvent / RoomMemberEvent
// shapes — kept structural so the adapter doesn't hard-import the
// realtime-modules type surface. The runtime hooks accept any callback
// satisfying these shapes.

interface RoomOccupancyMember {
  userId: string;
  displayName?: string;
  participantId: string;
}

interface RoomOccupancy {
  slug: string;
  count: number;
  members: RoomOccupancyMember[];
}

interface RoomEntity {
  orgId: string;
  roomId: string;
  slug: string;
  name: string;
  description?: string;
  createdBy: string;
  createdAt: string;
  visibility: 'org' | 'private';
  settings: { audioOnly: boolean; recordingEnabled: boolean; softCap: number };
  state: 'active' | 'archived';
  lastActiveAt: string;
}

interface RoomEventForList {
  type: 'room.created' | 'room.updated' | 'room.archived';
  room?: RoomEntity;
  slug?: string;
}

interface RoomMemberEvent {
  type: 'room.member-joined' | 'room.member-left';
  slug: string;
  userId: string;
}

type OccupancyHandler = (occupancy: RoomOccupancy) => void;
type RoomEventHandler = (evt: RoomEventForList) => void;
type RoomMemberEventHandler = (evt: RoomMemberEvent) => void;

export interface UseRoomsSubscriptionResult {
  /** Adapter for useRoomOccupancy(slug, { subscribeRoomsIndex }). */
  subscribeRoomsIndex: (handler: OccupancyHandler) => () => void;
  /** Adapter for useHangoutRooms({ ws }). */
  subscribeRoomEvents: (handler: RoomEventHandler) => () => void;
  /** Per-slug adapter for useRoomMembers(slug, { ws }). */
  subscribeRoomMemberEvents: (
    slug: string,
    handler: RoomMemberEventHandler,
  ) => () => void;
}

/**
 * Single mount-time subscription to the gateway's `rooms:index` stream,
 * plus three adapter callbacks for the realtime-modules hangout-rooms
 * hooks. See module docstring for full semantics.
 *
 * Wire pattern: one hook call at AppLayout, pass the adapters down to
 * `useHangoutRooms({ ws: subscribeRoomEvents })` and to each
 * `useRoomOccupancy(slug, { subscribeRoomsIndex })` via the composite.
 */
export function useRoomsSubscription(): UseRoomsSubscriptionResult {
  const { sendMessage, onMessage, connectionState } = useWebSocketContext();

  // Sets of currently-registered handlers, keyed by category. Refs so
  // the dispatch path in `onMessage` doesn't churn each render and the
  // returned adapter callbacks stay identity-stable.
  const occupancyHandlersRef = useRef<Set<OccupancyHandler>>(new Set());
  const roomEventHandlersRef = useRef<Set<RoomEventHandler>>(new Set());
  // member-event handlers indexed by slug — one slug can have multiple
  // listeners (e.g., useRoomMembers + future audit hook).
  const memberHandlersRef = useRef<Map<string, Set<RoomMemberEventHandler>>>(new Map());

  // ---- Index-stream lifecycle ----------------------------------------------

  // UX audit 2026-08-24 (finding 4 root cause) — the original version
  // sent subscribe-index exactly ONCE at mount. The WS is virtually
  // never OPEN at provider-mount time (auth/token bootstrap races it),
  // sendMessage silently no-ops on a non-open socket, and the gateway
  // does NOT replay subscribe-index on session restore — so most
  // sessions were never index subscribers at all: every room badge sat
  // at 0 forever ("data-room-active-count" 0 on BOTH sidebars while two
  // users were in the room call). Keying the effect on the CONNECTED
  // state fixes both the boot race and reconnects: each transition to
  // 'connected' (re)sends subscribe-index (the gateway replies with a
  // full occupancy snapshot, so we also self-heal any missed deltas)
  // and re-arms every per-slug member subscription.
  useEffect(() => {
    if (connectionState !== 'connected') return;
    try {
      sendMessage({ service: 'room', action: 'subscribe-index' });
    } catch { /* logged inside useWebSocket */ }
    // Re-arm per-slug member subscriptions after a reconnect — the
    // gateway's subscriber sets are per-connection.
    for (const slug of memberHandlersRef.current.keys()) {
      try {
        sendMessage({ service: 'room', action: 'subscribe', slug });
      } catch { /* best effort */ }
    }
    return () => {
      try {
        sendMessage({ service: 'room', action: 'unsubscribe-index' });
      } catch {
        // Best effort — socket may already be closing.
      }
    };
  }, [connectionState, sendMessage]);

  // ---- Frame dispatch -------------------------------------------------------

  useEffect(() => {
    const unsubscribe = onMessage((msg: GatewayMessage) => {
      if (!msg) return;
      if (msg.type !== 'room') return;

      const action = (msg as { action?: string }).action ?? '';
      const data = (msg as { data?: unknown }).data;

      switch (action) {
        case 'occupancy-delta': {
          const deltas = (data as { deltas?: RoomOccupancy[] } | undefined)?.deltas;
          if (!Array.isArray(deltas)) return;
          // Fan out one invocation per delta so consumer hooks can filter
          // by slug without unpacking the batch themselves.
          for (const delta of deltas) {
            if (!delta || typeof delta.slug !== 'string') continue;
            for (const handler of occupancyHandlersRef.current) {
              try { handler(delta); } catch { /* swallow per-handler */ }
            }
          }
          return;
        }
        case 'member-joined':
        case 'member-left': {
          const d = data as { slug?: string; userId?: string } | undefined;
          const slug = d?.slug;
          if (!slug) return;
          const set = memberHandlersRef.current.get(slug);
          if (!set || set.size === 0) return;
          const evt: RoomMemberEvent = {
            type: action === 'member-joined' ? 'room.member-joined' : 'room.member-left',
            slug,
            userId: d?.userId ?? '',
          };
          for (const handler of set) {
            try { handler(evt); } catch { /* swallow */ }
          }
          return;
        }
        case 'created':
        case 'updated':
        case 'archived': {
          const d = data as { room?: RoomEntity; slug?: string } | undefined;
          const evt: RoomEventForList = {
            type:
              action === 'created'
                ? 'room.created'
                : action === 'updated'
                  ? 'room.updated'
                  : 'room.archived',
            room: d?.room,
            slug: d?.slug ?? d?.room?.slug,
          };
          for (const handler of roomEventHandlersRef.current) {
            try { handler(evt); } catch { /* swallow */ }
          }
          return;
        }
        default:
          return;
      }
    });
    return unsubscribe;
  }, [onMessage]);

  // ---- Adapter callbacks (stable identity) ---------------------------------

  const subscribeRoomsIndex = useCallback(
    (handler: OccupancyHandler): (() => void) => {
      occupancyHandlersRef.current.add(handler);
      return () => {
        occupancyHandlersRef.current.delete(handler);
      };
    },
    [],
  );

  const subscribeRoomEvents = useCallback(
    (handler: RoomEventHandler): (() => void) => {
      roomEventHandlersRef.current.add(handler);
      return () => {
        roomEventHandlersRef.current.delete(handler);
      };
    },
    [],
  );

  const subscribeRoomMemberEvents = useCallback(
    (slug: string, handler: RoomMemberEventHandler): (() => void) => {
      if (!slug) return () => { /* no-op */ };
      let set = memberHandlersRef.current.get(slug);
      const fresh = !set;
      if (!set) {
        set = new Set();
        memberHandlersRef.current.set(slug, set);
      }
      set.add(handler);
      // First listener for this slug — ask the gateway to start
      // streaming per-room member events for it.
      if (fresh) {
        try {
          sendMessage({ service: 'room', action: 'subscribe', slug });
        } catch {
          // Socket not ready — see subscribe-index lifecycle comment.
        }
      }
      return () => {
        const current = memberHandlersRef.current.get(slug);
        if (!current) return;
        current.delete(handler);
        if (current.size === 0) {
          memberHandlersRef.current.delete(slug);
          try {
            sendMessage({ service: 'room', action: 'unsubscribe', slug });
          } catch {
            // Best effort.
          }
        }
      };
    },
    [sendMessage],
  );

  return { subscribeRoomsIndex, subscribeRoomEvents, subscribeRoomMemberEvents };
}

export default useRoomsSubscription;
