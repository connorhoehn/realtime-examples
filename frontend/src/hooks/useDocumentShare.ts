// frontend/src/hooks/useDocumentShare.ts
//
// "Send this document to a conversation" — from a LIST row, without opening
// the document first.
//
// ## This is not a second share path
//
// Every frame this puts on the wire comes out of `useShareToRoom`: the join,
// the card body, the metadata nonce, the echo-as-receipt, the 1000-character
// clamp. Nothing about the protocol is restated here. What this hook adds is
// the two things the editor page happened to own privately and a list row
// cannot reach:
//
//   1. the DESTINATION LIST — `#current channel`, the room a call is in, every
//      room, every DM — assembled in the same order and by the same rules as
//      DocumentEditorPage's `shareDestinations`, because a picker that offers
//      a different set of places depending on which surface you opened it from
//      is a picker nobody can trust;
//   2. a SHARE THAT SURVIVES THE ROW SCROLLING AWAY. On the editor page the
//      share button and its result are the same piece of screen. In a table of
//      25 rows the row you clicked can be off-screen, deleted or re-sorted by
//      the time the gateway answers, so the result has to land somewhere that
//      is not the row: a toast, plus a banner above the table that stays until
//      it is dismissed.
//
// The channel strings go through `roomFeedChannel` rather than being rebuilt.
// A room's channel IS its lobby (`room:<slug>`) and `roomFeedChannel` returns
// such a string unchanged, so passing rooms through it is a no-op that costs
// nothing and removes the chance of the two derivations drifting by a
// character — which is the failure that files a card in a thread nobody reads
// and is indistinguishable, from the sharer's side, from a share that worked.
// DM channels are NOT lobbies (`chat:dm:a:b` through `roomFeedChannel` would
// become the nonsense `chat:call:chat:dm:a:b`), so those are passed straight
// through, exactly as the editor page passes them.
//
// ## Why every provider read here is optional
//
// DocumentListPage renders in unit tests with no WebSocketProvider, no
// identity and no toast host, and `useWebSocketContext` / `useShareToRoom`
// THROW without one. Same degrade-don't-crash contract as
// DocumentEditorPage's `useShareToRoomSafe`: a page with no socket has nowhere
// to share, which is exactly `canShare: false` and a menu that omits the
// section rather than showing a dead one.

import { useCallback, useMemo, useRef, useState } from 'react';
import { useToastOptional } from '@connorhoehn/ui-components/shared';
import * as ShareToRoomModule from './useShareToRoom';
import type { UseShareToRoomResult } from './useShareToRoom';
import { useOptionalIdentity } from '../contexts/IdentityContext';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import { useConversations } from './useConversations';
import { usePeopleDirectory } from './usePeopleDirectory';
import { useRooms } from './useRooms';
import { useActiveSession } from '../providers/HangoutDomainProvider';
import type { GatewayMessage } from '../types/gateway';

// ---------------------------------------------------------------------------
// Degraded stand-ins. Module-level constants, not literals built per render:
// `useRooms` stashes `onMessage` in a ref and `share` is handed to onClick
// handlers, so a fresh identity every render would churn both.
// ---------------------------------------------------------------------------

const NO_UNSUBSCRIBE = () => {};
const NO_ON_MESSAGE = () => NO_UNSUBSCRIBE;

const NO_SHARE_TO_ROOM: UseShareToRoomResult = {
  canShare: false,
  roomName: null,
  sharing: false,
  error: null,
  share: async () => false,
  clearError: () => {},
};

/** How many destinations a menu may offer before it stops being scannable. */
const MAX_DESTINATIONS = 10;

/**
 * How many of those slots people are guaranteed, when there are people to put
 * in them.
 *
 * Rooms used to be added before conversations and the whole list truncated to
 * MAX_DESTINATIONS. On any account with ten or more rooms — which a dev
 * account reaches quickly, since every test broadcast leaves a `#masscast-…`
 * behind — that meant ZERO people in the menu, always. Measured in the
 * browser: all ten slots were rooms, seven of them ephemeral test rooms, and
 * "share this page with a person" was structurally impossible while looking
 * exactly like a design decision.
 *
 * A reservation rather than a reorder, because the first entry has to stay the
 * conversation the reader just came from — that is the one that gets clicked.
 * Rooms give up their tail, not their head.
 */
const RESERVED_FOR_PEOPLE = 4;

/**
 * Compose the final list: priority entries first, then rooms and people
 * sharing what is left, with people guaranteed a floor.
 *
 * Exported so DocumentEditorPage composes with the identical rule. The two
 * pickers assembling destinations differently is the failure both files' notes
 * already warn about; this is the part that was easiest to let drift.
 */
export function composeDestinations<T>(
  priority: readonly T[],
  rooms: readonly T[],
  people: readonly T[],
  max = MAX_DESTINATIONS,
): T[] {
  const head = priority.slice(0, max);
  let budget = max - head.length;
  if (budget <= 0) return head;

  const peopleTake = Math.min(people.length, Math.min(RESERVED_FOR_PEOPLE, budget));
  const roomTake = Math.min(rooms.length, budget - peopleTake);
  // Any slot people did not claim goes back to rooms, and vice versa, so a
  // reservation never leaves the menu shorter than it could be.
  const spare = budget - peopleTake - roomTake;
  return [
    ...head,
    ...rooms.slice(0, roomTake + Math.min(spare, Math.max(0, rooms.length - roomTake))),
    ...people.slice(0, peopleTake + Math.max(0, spare - Math.max(0, rooms.length - roomTake))),
  ].slice(0, max);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A place a document can be sent, ready to hand to `share`. */
export interface ShareDestination {
  /** The chat channel — already resolved through `roomFeedChannel`. */
  channel: string;
  /** What to call it on screen and in the receipt. */
  label: string;
}

/** The minimum a row knows about the document under the pointer. */
export interface ShareableRowDocument {
  id: string;
  title: string;
}

export interface UseDocumentShareResult {
  /**
   * False when there is nowhere to send anything — no socket, or a socket with
   * no rooms and no DMs behind it. Callers should OMIT the share affordance on
   * false rather than disable it: an inert "Share to…" reads as broken.
   */
  canShare: boolean;
  /** Where a document can go, best-first. Empty when `canShare` is false. */
  destinations: ShareDestination[];
  /** True from the first click until the last card is acked or fails. */
  sharing: boolean;
  /**
   * The failure to show ABOVE the table, or null.
   *
   * Composed at return time rather than when the attempt settled, so it picks
   * up `useShareToRoom`'s own message: the hook sets that with `setState` after
   * the await, which means a closure reading it straight after `await share()`
   * reads the previous render's value. This is the same trap DocumentEditorPage
   * documents where it reads `shareToRoom.error` at render time.
   */
  failure: string | null;
  /** Dismiss the banner. Also clears the underlying hook's error. */
  clearFailure: () => void;
  /**
   * Post one card per document into `dest`, in order.
   *
   * Sequential on purpose. `useShareToRoom` holds a synchronous in-flight ref
   * so a second concurrent call returns false without sending anything —
   * firing five shares in parallel would post one card and silently drop four.
   */
  shareDocuments: (docs: ShareableRowDocument[], dest: ShareDestination) => Promise<void>;
}

// ---------------------------------------------------------------------------
// Safe context reads
// ---------------------------------------------------------------------------

/**
 * `useWebSocketContext` throws without a provider. The `useContext` call inside
 * it still runs first, so exactly one hook is consumed either way and the hook
 * order stays stable across renders — the same reason DocumentEditorPage's
 * variant of this is safe.
 */
function useWebSocketSafe(): {
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  currentChannel: string | null;
} {
  let ctx: ReturnType<typeof useWebSocketContext> | null = null;
  try {
    // The `try` wraps the THROW, not the hook. `useWebSocketContext` is a
    // `useContext` call followed by a null check, so the one hook underneath it
    // runs on every render whether a provider exists or not and the order is
    // stable — which the rule cannot see from here.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    ctx = useWebSocketContext();
  } catch {
    ctx = null;
  }
  return {
    onMessage: ctx?.onMessage ?? NO_ON_MESSAGE,
    currentChannel: ctx?.ws?.currentChannel || null,
  };
}

function useShareToRoomSafe(): UseShareToRoomResult {
  const hook = (ShareToRoomModule as unknown as {
    useShareToRoom?: () => UseShareToRoomResult;
  }).useShareToRoom;
  let api: UseShareToRoomResult | undefined;
  try {
    api = hook?.();
  } catch {
    api = undefined;
  }
  return api ?? NO_SHARE_TO_ROOM;
}

// ---------------------------------------------------------------------------
// The link on the card
// ---------------------------------------------------------------------------

/**
 * Absolute, and built here rather than left relative.
 *
 * The card is read from other tabs, other machines and notification surfaces,
 * where `/documents/42` resolves against the wrong origin or against nothing.
 * The list's own navigation appends `?type=`, which is a hint for the editor's
 * first paint and not part of the document's identity — the canonical route is
 * what belongs in a link someone else will open.
 */
export function documentShareUrl(documentId: string): string {
  const path = `/documents/${documentId}`;
  if (typeof window === 'undefined') return path;
  try {
    return new URL(path, window.location.origin).toString();
  } catch {
    return path;
  }
}

/** The name to put on a card for a document nobody has titled. */
function displayTitle(title: string): string {
  return title.trim() || 'Untitled document';
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useDocumentShare(): UseDocumentShareResult {
  const shareToRoom = useShareToRoomSafe();
  const identity = useOptionalIdentity();
  const { onMessage, currentChannel } = useWebSocketSafe();
  // `useActiveSession` answers with a no-session API outside its provider
  // rather than throwing, so it needs no guard of its own.
  const { session } = useActiveSession();
  const { toast } = useToastOptional() ?? {};

  const idToken = identity?.idToken ?? null;
  const userId = identity?.userId ?? null;

  const { conversations } = useConversations(idToken);
  // A lookup table, not a picker — so it deliberately includes self and the
  // ephemeral e2e identities that `usePeopleDirectory` hides from pickers.
  // Those people are hidden because you should not be offered a NEW
  // conversation with them; a conversation that already exists still has to be
  // named, and naming it "dev-e2e-hank-09w6ds" helps nobody.
  const people = usePeopleDirectory({ includeSelf: true, includeTestIdentities: true });
  const peopleById = useMemo(
    () => new Map(people.map((p) => [p.userId, p.displayName])),
    [people],
  );
  const { rooms } = useRooms({ idToken, onMessage });

  const [sharing, setSharing] = useState(false);
  /** What failed and where — the detail is appended from the live hook error. */
  const [failedAttempt, setFailedAttempt] = useState<{ what: string; label: string } | null>(null);

  // Same assembly as DocumentEditorPage.shareDestinations. Kept in the same
  // order for the same reason: the first entry is the one that gets clicked,
  // so it has to be the conversation the reader just came from.
  const destinations = useMemo<ShareDestination[]>(() => {
    if (!shareToRoom.canShare) return [];
    // Three buckets rather than one list, so the truncation at the end can
    // give people a guaranteed share of the slots — see composeDestinations.
    const priority: ShareDestination[] = [];
    const roomDests: ShareDestination[] = [];
    const peopleDests: ShareDestination[] = [];
    const seen = new Set<string>();
    const addTo = (
      bucket: ShareDestination[],
      channel: string | null | undefined,
      label: string,
    ) => {
      if (!channel || seen.has(channel)) return;
      seen.add(channel);
      bucket.push({ channel, label });
    };
    const add = (channel: string | null | undefined, label: string) =>
      addTo(priority, channel, label);

    if (currentChannel) add(currentChannel, `#${currentChannel}`);
    // The room a call is happening in. `roomFeedChannel` on a `room:` lobby is
    // the identity function — the call is to keep ONE derivation, not to
    // transform anything.
    if (session.roomSlug) {
      add(
        ShareToRoomModule.roomFeedChannel(`room:${session.roomSlug}`),
        `#${session.roomName ?? session.roomSlug}`,
      );
    }
    // Every room, whether or not you are in one.
    for (const room of rooms) {
      if (!room.channelId) continue;
      addTo(roomDests, ShareToRoomModule.roomFeedChannel(room.channelId), `#${room.name}`);
    }
    // Then every person you talk to. A DM channel is not a lobby, so it does
    // NOT go through roomFeedChannel — see the note at the top.
    for (const c of conversations) {
      const others = c.peers.filter((p) => p !== userId);
      if (others.length === 0) continue;
      // Named, not id'd. This used to read "no people directory on this page,
      // so the id is the honest label" — which was true of the reasoning and
      // false of the premise: `usePeopleDirectory` is exactly that directory,
      // and `useConversations`' own docblock says its rows carry raw ids
      // because callers are meant to join against it. So the menu offered
      // "dev-e2e-hank-09w6ds" where every other surface says "Hank Anderson".
      //
      // The id remains the fallback for anyone the directory has never heard
      // of, which is still the honest answer for them specifically rather than
      // for everybody.
      addTo(peopleDests, c.channel, others.map((id) => peopleById.get(id) ?? id).join(', '));
    }
    return composeDestinations(priority, roomDests, peopleDests);
  }, [
    shareToRoom.canShare,
    currentChannel,
    session.roomSlug,
    session.roomName,
    rooms,
    conversations,
    peopleById,
    userId,
  ]);

  // `share` is stable, but the object around it is not; a ref keeps
  // `shareDocuments` from being rebuilt on every rooms/conversations poll.
  const shareFnRef = useRef(shareToRoom.share);
  shareFnRef.current = shareToRoom.share;
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const shareDocuments = useCallback(
    async (docs: ShareableRowDocument[], dest: ShareDestination) => {
      if (docs.length === 0) return;
      setFailedAttempt(null);
      setSharing(true);

      const failed: string[] = [];
      let ok = 0;
      try {
        for (const d of docs) {
          const sent = await shareFnRef.current(
            { id: d.id, title: displayTitle(d.title), url: documentShareUrl(d.id) },
            { channel: dest.channel },
          );
          if (sent) ok += 1;
          else failed.push(displayTitle(d.title));
        }
      } finally {
        setSharing(false);
      }

      // Naming the document, not just the count. "Share failed" on a page of 25
      // rows tells you nothing about which row to try again.
      const name = (list: string[]) =>
        list.length === 1 ? `“${list[0]}”` : `${list.length} documents`;

      if (failed.length > 0) {
        setFailedAttempt({ what: name(failed), label: dest.label });
        toastRef.current?.(`Couldn’t share ${name(failed)} to ${dest.label}`, { type: 'error' });
      }
      if (ok > 0) {
        const sentNames = docs
          .filter((d) => !failed.includes(displayTitle(d.title)))
          .map((d) => displayTitle(d.title));
        toastRef.current?.(`Shared ${name(sentNames)} to ${dest.label}`, { type: 'success' });
      }
    },
    [],
  );

  const clearFailure = useCallback(() => {
    setFailedAttempt(null);
    shareToRoom.clearError();
  }, [shareToRoom]);

  const failure = failedAttempt
    ? `Couldn’t share ${failedAttempt.what} to ${failedAttempt.label}.` +
      (shareToRoom.error ? ` ${shareToRoom.error}` : '')
    : null;

  return {
    canShare: shareToRoom.canShare && destinations.length > 0,
    destinations,
    sharing,
    failure,
    clearFailure,
    shareDocuments,
  };
}

export default useDocumentShare;
