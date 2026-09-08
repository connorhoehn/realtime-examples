// Delivers a document's meaningful events into the room the document belongs
// to, as system notices.
//
// ## Shape: a wrapper around `activityPublish`, not a second feed
//
// This hook returns something with `activityPublish`'s exact signature, and
// the page uses it in place of the prop. Every event still reaches the
// activity bus unchanged — the sidebar feed, BigBrotherPanel and anything else
// downstream see precisely what they saw before. The relay is additive.
//
// Wrapping the PUBLISH rather than subscribing to the bus is the whole reason
// this cannot double-post, and it is worth being explicit about why:
//
//   The bus is a broadcast. `activity:broadcast` fans every event out to
//   every connected client, so a hook that listened to it and posted what it
//   heard would post once PER OPEN TAB — three tabs on the same document,
//   three identical notices in #design — and would have no way to tell its own
//   echo from somebody else's event. Publishing is the opposite: exactly one
//   client runs the handler that publishes, because exactly one person did the
//   thing. One actor, one notice, structurally, with no coordination.
//
// The same property answers the second half of "do not double-post": a
// document re-opened tomorrow replays nothing, because there is nothing to
// replay. This hook never reads history — not chat history, not the activity
// bus's `getHistory` hydration — so a page load posts nothing at all. The only
// thing that ever produces a notice is a live action taken in this tab.
//
// A per-fact dedupe key backs that up for the case the structure does not
// cover: a handler that fires twice for one act (a double-submit, a remount
// mid-flight). See `DEDUPE_TTL_MS`.
//
// ## Where it lands
//
// `channel` is passed in already derived — by `documentRoom.effectiveRoomLobby`
// and then `useShareToRoom.roomFeedChannel`, the same two steps the header's
// "Share to #room" and the docked chat panel use. It is deliberately NOT
// re-derived here. A second hand-written derivation that disagreed by one
// character would post into a channel nobody is reading, which from the
// outside is indistinguishable from the feature not working — the exact
// failure DocumentChatPanel's header note was written about.
//
// No room means no notices and no complaint. A document opened from the
// documents list, never shared, never read inside a room, has no conversation
// to tell; that is a fact about the document, not an error.
//
// ## Why it joins at all, and why not every time
//
// The gateway rejects a send on a channel this connection has not joined
// ("You must join the channel before sending messages"), and the join ack is
// asynchronous — so a notice has to wait for membership before it can post.
//
// But joining is not free: `handleJoinChannel` re-acks unconditionally AND
// re-pushes the channel's recent history. Re-joining per notice would
// therefore reset the docked chat panel's message list to the last 20 every
// time somebody commented, quietly retiring the "Load earlier messages"
// button of anyone who had expanded the thread.
//
// So membership is TRACKED rather than re-asserted: any `chat/joined` for this
// channel marks us in — including the one the chat panel's own `useChat`
// causes, which is why an open panel means this hook never sends a join at
// all — and the connection's own `chat/left` marks us out again, which is what
// makes closing the panel (its `useChat` leaves the channel out from under us)
// self-correcting rather than a stale flag. A reconnect and a change of
// channel clear it too, because neither survives on the server.

import { useCallback, useEffect, useRef } from 'react';
import type { ConnectionState, GatewayMessage } from '../../types/gateway';
import {
  collapseNotices,
  roomNoticeFor,
  roomNoticeMetadata,
  type RoomNotice,
  type RoomNoticeContext,
} from './roomNotice';

/**
 * How long a posted fact is remembered, so a handler that fires twice for one
 * act posts once.
 *
 * Not a correctness mechanism for the multi-tab case — the publish-side wiring
 * above already makes that impossible — but for the same-tab repeat: a
 * double-clicked button, a callback re-run by a remount while the first send
 * was still in the air. A minute is long enough to cover any of those and
 * short enough that somebody deliberately reopening the same thread twice is
 * still two notices.
 */
const DEDUPE_TTL_MS = 60_000;

/** Cap on remembered keys, so a long editing session cannot grow this forever. */
const DEDUPE_MAX_KEYS = 200;

/** How long to wait for the join ack before giving the batch up. */
const JOIN_TIMEOUT_MS = 10_000;

export interface UseRoomActivityNoticesOptions {
  /**
   * The room feed channel, already derived through `roomFeedChannel`, or null
   * when this document has no conversation. Null is silent, not an error.
   */
  channel: string | null;
  documentId: string;
  /** May be empty before the CRDT syncs; the notice says "this document". */
  documentTitle: string;
  /** The actor. Names the notice in the transcript. */
  displayName: string;
  sendMessage: (msg: Record<string, unknown>) => void;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  connectionState: ConnectionState;
  /**
   * The real activity bus publish. Called for EVERY event, always, before any
   * relay decision — the page's own feed must not depend on whether the
   * document happens to have a room.
   */
  publish: (eventType: string, detail: Record<string, unknown>) => void;
}

/**
 * @returns a drop-in replacement for `activityPublish` with a stable identity
 *   (every input is read through a ref), because the page threads it through
 *   a dozen `useCallback` dependency arrays.
 */
export function useRoomActivityNotices(
  options: UseRoomActivityNoticesOptions,
): (eventType: string, detail: Record<string, unknown>) => void {
  const optsRef = useRef(options);
  optsRef.current = options;

  /** key → time posted. Pruned on write; see DEDUPE_TTL_MS. */
  const postedRef = useRef<Map<string, number>>(new Map());

  /** Notices published in this tick, waiting to be collapsed and sent. */
  const queueRef = useRef<RoomNotice[]>([]);
  const flushScheduledRef = useRef(false);

  /** Notices waiting for the join ack, or dropped if it never comes. */
  const pendingRef = useRef<RoomNotice[]>([]);
  /** True while this connection is a member of `channel` — see the header. */
  const joinedRef = useRef(false);
  /** True while a join we sent is still unanswered, so we send only one. */
  const joinRequestedRef = useRef(false);
  const joinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      queueRef.current = [];
      pendingRef.current = [];
      if (joinTimerRef.current) clearTimeout(joinTimerRef.current);
      joinTimerRef.current = null;
    };
  }, []);

  /** Post, assuming membership. The only place a notice reaches the wire. */
  const sendBatch = useCallback((channel: string, batch: readonly RoomNotice[]) => {
    const { sendMessage, displayName, documentId, documentTitle } = optsRef.current;
    const ctx: RoomNoticeContext = {
      documentId,
      documentTitle,
      documentUrl: documentUrlFor(documentId),
    };
    for (const notice of batch) {
      sendMessage({
        service: 'chat',
        action: 'send',
        channel,
        message: notice.text,
        metadata: roomNoticeMetadata(notice, ctx, displayName),
      });
    }
  }, []);

  // ---- Membership, watched rather than assumed ----------------------------
  //
  // One long-lived listener, not one per batch. It also observes the joins and
  // leaves the CHAT PANEL causes, which is the point: the two components share
  // one connection and therefore one membership.
  const onMessage = options.onMessage;
  useEffect(() => {
    const unsubscribe = onMessage((msg: GatewayMessage) => {
      if (!msg || msg.type !== 'chat') return;
      const channel = optsRef.current.channel;
      if (!channel || msg.channel !== channel) return;

      if (msg.action === 'joined') {
        joinedRef.current = true;
        joinRequestedRef.current = false;
        if (joinTimerRef.current) { clearTimeout(joinTimerRef.current); joinTimerRef.current = null; }
        const waiting = pendingRef.current;
        pendingRef.current = [];
        if (waiting.length > 0 && mountedRef.current) sendBatch(channel, waiting);
        return;
      }
      // The panel's `useChat` leaves on unmount, taking this connection's
      // membership with it. Without this the flag would go stale and the next
      // notice would be sent into a channel the gateway has us out of — a
      // rejection, out of band, that nothing would surface.
      if (msg.action === 'left') joinedRef.current = false;
    });
    return unsubscribe;
  }, [onMessage, sendBatch]);

  // Neither a change of channel nor a reconnect carries membership with it:
  // the subscription lives on the server, keyed by this connection.
  const { channel, connectionState } = options;
  useEffect(() => {
    joinedRef.current = false;
    joinRequestedRef.current = false;
    pendingRef.current = [];
  }, [channel]);
  useEffect(() => {
    if (connectionState !== 'connected') {
      joinedRef.current = false;
      joinRequestedRef.current = false;
      pendingRef.current = [];
    }
  }, [connectionState]);

  /**
   * Post the batch, joining first only if this connection is not already in
   * the channel.
   *
   * Fire-and-forget: there is no user watching for a receipt the way there is
   * behind the Share button, and a notice that failed to land is not worth
   * interrupting the writer to say so. A dropped batch loses a line in a chat
   * thread, not the comment itself — that went through its own write path
   * before this ever ran.
   */
  const deliver = useCallback((channelId: string, batch: RoomNotice[]) => {
    if (joinedRef.current) {
      sendBatch(channelId, batch);
      return;
    }
    pendingRef.current.push(...batch);
    if (joinRequestedRef.current) return; // a join is already in the air
    joinRequestedRef.current = true;
    try {
      optsRef.current.sendMessage({ service: 'chat', action: 'join', channel: channelId });
    } catch {
      joinRequestedRef.current = false;
      pendingRef.current = [];
      return;
    }
    joinTimerRef.current = setTimeout(() => {
      // A join that never came back. Drop what was waiting rather than hold it
      // for a reconnect that would post it out of time and out of context.
      joinRequestedRef.current = false;
      pendingRef.current = [];
      joinTimerRef.current = null;
    }, JOIN_TIMEOUT_MS);
  }, [sendBatch]);

  const flush = useCallback(() => {
    flushScheduledRef.current = false;
    const batch = queueRef.current;
    queueRef.current = [];
    if (batch.length === 0 || !mountedRef.current) return;

    const { channel, connectionState } = optsRef.current;
    // Re-checked at flush time, not at publish time: the socket can drop in
    // the microsecond between. `sendMessage` on a closed socket silently does
    // nothing, so this is the difference between a dropped notice and a
    // dropped notice we falsely recorded as posted.
    if (!channel || connectionState !== 'connected') return;

    const now = Date.now();
    const posted = postedRef.current;
    // Prune first so the TTL is honoured before anything is tested against it.
    for (const [key, at] of posted) if (now - at > DEDUPE_TTL_MS) posted.delete(key);

    const fresh: RoomNotice[] = [];
    for (const notice of collapseNotices(batch)) {
      if (posted.has(notice.key)) continue;
      posted.set(notice.key, now);
      fresh.push(notice);
    }
    // A bounded map: drop the oldest insertions once over the cap. Map
    // iterates in insertion order, so the first keys out are the first in.
    while (posted.size > DEDUPE_MAX_KEYS) {
      const oldest = posted.keys().next();
      if (oldest.done) break;
      posted.delete(oldest.value);
    }

    if (fresh.length > 0) deliver(channel, fresh);
  }, [deliver]);

  return useCallback((eventType: string, detail: Record<string, unknown>) => {
    const { publish, channel, documentId, documentTitle } = optsRef.current;

    // The page's own feed first and unconditionally. Nothing below may change
    // whether or how this happens.
    publish(eventType, detail);

    // No room: nothing to tell, and nothing to say about not telling it.
    if (!channel) return;

    const notice = roomNoticeFor(eventType, detail, {
      documentId,
      documentTitle,
      documentUrl: documentUrlFor(documentId),
    });
    if (!notice) return;

    queueRef.current.push(notice);
    if (flushScheduledRef.current) return;
    flushScheduledRef.current = true;
    // A microtask, so the comment and the mention that `handleAddComment`
    // publishes back to back in one callback are collapsed into the single
    // notice they describe — see `collapseNotices`. Anything longer would be a
    // visible delay on a message people are waiting to see.
    queueMicrotask(flush);
  }, [flush]);
}

/**
 * Where a notice points. Absolute at compose time, against the actor's origin:
 * the reader may open it from a notification, a copy of the thread, or another
 * device, where "/documents/42" means nothing.
 */
function documentUrlFor(documentId: string): string {
  const path = `/documents/${documentId}`;
  try {
    if (typeof window === 'undefined') return path;
    return new URL(path, window.location.origin).toString();
  } catch {
    return path;
  }
}

export default useRoomActivityNotices;
