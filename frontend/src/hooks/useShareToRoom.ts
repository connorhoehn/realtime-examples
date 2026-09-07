// frontend/src/hooks/useShareToRoom.ts
//
// "Share this page into the room I'm in" — posts a document card into the
// room's conversation so the people you're with can talk about what you're
// looking at.
//
// ## Which transport this rides (no new endpoint, no new frame type)
//
// The gateway chat service IS the room's conversation. A room call's thread
// lives on `chat:call:<lobbyName>` (HangoutOverlay.tsx:352) and a room's
// lobbyName is `room:<slug>` (HangoutDomainProvider.tsx:203). So the channel
// a shared card belongs in is fully derivable from ActiveSession, and the
// wire frames are exactly the ones useChat already sends:
//
//   outbound { service:'chat', action:'join', channel }
//   outbound { service:'chat', action:'send', channel, message, metadata }
//   inbound  { type:'chat', action:'message', channel, message: ChatMessage }
//   inbound  { type:'error', service:'chat', error:{ code, message } }
//
// Nothing here is new protocol. The card is an ordinary chat message whose
// `metadata.share` carries the structured document reference — the same
// trick attachments use (useChat.ts:70), and for the same reason: metadata is
// the field chat history already persists and replays verbatim, so a shared
// card keeps its place in the conversation across a reload without a second
// store to reconcile.
//
// ## Why we join before we send
//
// The gateway REJECTS a send on a channel the client has not joined
// ("You must join the channel before sending messages" — ChatService
// handleSendMessage). While you're on the room's call the overlay has already
// joined; while you're only *in* the room it has not. Sending join every time
// costs one idempotent frame and removes the branch we'd otherwise get wrong.
//
// ## Why we wait for the echo instead of firing and forgetting
//
// `sendMessage` on a closed socket silently does nothing, and the gateway
// answers a rejected send with an out-of-band error frame. Both of those look
// identical to success from the caller's side — a button that flashes and
// posts nothing is the exact failure this codebase keeps re-shipping. The
// gateway echoes every accepted message back to its own sender, so we stamp a
// nonce into metadata and treat the returning echo as the receipt.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import { useOptionalIdentity } from '../contexts/IdentityContext';
import { useActiveSession } from '../providers/HangoutDomainProvider';
import type { GatewayMessage } from '../types/gateway';

// ---------------------------------------------------------------------------
// Wire limits — mirrored from the gateway's config/constants.ts. Exceeding
// either is a server-side rejection, i.e. a share that "does nothing".
// ---------------------------------------------------------------------------

const MAX_CHANNEL_NAME_LENGTH = 100;
const MAX_MESSAGE_LENGTH = 1000;

/** How long to wait for the gateway's echo before calling the share lost. */
const ACK_TIMEOUT_MS = 10_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The minimum a room needs to render a card that reopens the page. */
export interface ShareableDocument {
  id: string;
  title: string;
  /** Absolute or app-relative; relative is resolved against this origin. */
  url: string;
}

/**
 * The structured half of a shared card, carried in the chat message's
 * metadata under `share`. Renderers that understand it draw a card; those
 * that don't still show the text body, which names the document and carries
 * the same link.
 */
export interface SharedDocumentRef {
  kind: 'document';
  id: string;
  title: string;
  url: string;
}

/** Where to put the share. Omit to use the room the session is in. */
export interface ShareOptions {
  /** A chat channel — `room:design`, `chat:dm:a:b`, or a plain channel name. */
  channel?: string;
}

export interface UseShareToRoomResult {
  /**
   * False when a share cannot be sent at all — no live socket. Callers should
   * HIDE the action on false rather than render it disabled: an inert Share
   * button reads as "broken", not as "not applicable".
   *
   * This used to also require being inside a room, which hid the control in
   * exactly the case a destination picker exists to solve.
   */
  canShare: boolean;
  /** The session's room, for labelling a default destination. Null when not in one. */
  roomName: string | null;
  /** True from click until the gateway acks or the attempt fails. */
  sharing: boolean;
  /** Human-readable failure, or null. Never thrown — always surfaced here. */
  error: string | null;
  /** Resolves true when the room has the card, false on any failure. */
  share: (doc: ShareableDocument, opts?: ShareOptions) => Promise<boolean>;
  /** Dismiss a surfaced error (e.g. when the user closes the toast). */
  clearError: () => void;
}

// ---------------------------------------------------------------------------
// Channel derivation
// ---------------------------------------------------------------------------

/**
 * The chat channel that IS a room's conversation.
 *
 * A ROOM has a durable conversation of its own — `room:<slug>`, the same
 * string as its call lobby — and that is where a share belongs. It used to go
 * to `chat:call:<lobby>`, the in-call thread, which was correct when the call
 * thread was the only conversation a room had: since it is not, a document
 * shared during a call was filed in a thread that empties when the call ends,
 * and the room's own conversation never heard about it.
 *
 * Everything else — a DM call, an ad-hoc lobby — still has no conversation
 * but the call's, so those keep the in-call thread. Byte-for-byte the same
 * derivation HangoutOverlay uses for it, including the >100-char hash
 * fallback: if those two ever disagree the card lands in a thread nobody is
 * reading, which is indistinguishable from the share having failed.
 */
export function roomFeedChannel(lobbyName: string): string {
  if (lobbyName.startsWith('room:')) return lobbyName;
  const plain = `chat:call:${lobbyName}`;
  if (plain.length <= MAX_CHANNEL_NAME_LENGTH) return plain;
  let h = 0;
  for (let i = 0; i < lobbyName.length; i++) h = ((h * 31) + lobbyName.charCodeAt(i)) | 0;
  return `chat:call:${lobbyName.slice(0, 60)}-${Math.abs(h).toString(36)}`;
}

// ---------------------------------------------------------------------------
// Card composition
// ---------------------------------------------------------------------------

/**
 * Relative hrefs are resolved here, at share time, against the sharer's
 * origin — the recipient may open the link from a notification or a copy of
 * the thread where "/documents/42" means nothing.
 */
function toAbsoluteUrl(url: string): string {
  try {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    return new URL(url, origin).toString();
  } catch {
    return url;
  }
}

/**
 * The human-readable body. Title FIRST and on its own line: a bare URL tells
 * the room nothing about what it's being asked to look at, and the title is
 * the part people actually scan.
 */
function composeBody(title: string, url: string): string {
  const label = title.trim() || 'Untitled document';
  const suffix = `\n${url}`;
  const lead = '📄 ';
  // `lead.length`, not a hand-counted 2. "📄" is a surrogate pair, so the lead
  // is THREE UTF-16 units — and the gateway counts the same units. The
  // miscount let a long title produce a 1001-character body against a 1000
  // limit: rejected on the wire, with the UI reporting a share that had
  // silently done nothing.
  const room = MAX_MESSAGE_LENGTH - suffix.length - lead.length;
  const clamped = label.length > room ? `${label.slice(0, Math.max(room - 1, 1))}…` : label;
  return `${lead}${clamped}${suffix}`;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useShareToRoom(): UseShareToRoomResult {
  const { sendMessage, onMessage, connectionState } = useWebSocketContext();
  const identity = useOptionalIdentity();
  // `useActiveSession` returns the whole page-facing API (dock targets and
  // all); the share action only cares about the session slice, and outside a
  // provider that slice is an honest "no session" rather than a throw.
  const { session } = useActiveSession();

  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The in-flight guard is a REF, not the `sharing` state: setState is async,
  // so two clicks in the same tick both read `sharing === false` and both
  // post. The ref flips synchronously, which is what makes double-click safe.
  const inFlightRef = useRef(false);

  // Cleanup for whatever attempt is currently pending, so unmounting mid-share
  // doesn't leave a listener or a timer behind.
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { cleanupRef.current?.(); }, []);

  // Latest-value refs so `share` keeps a stable identity (callers pass it
  // straight to an onClick and to effect dep arrays).
  const sendRef = useRef(sendMessage);
  sendRef.current = sendMessage;
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const connectionRef = useRef(connectionState);
  connectionRef.current = connectionState;
  const displayNameRef = useRef(identity?.displayName);
  displayNameRef.current = identity?.displayName;

  // A room call in progress reports its own lobby; a room you're in but not
  // calling from reports only the slug, and the lobby name is derivable.
  const lobbyName =
    session.lobbyName ?? (session.roomSlug ? `room:${session.roomSlug}` : null);
  // Sharing needs a live socket, not a room. Gating on `roomSlug` made the
  // control disappear exactly when a picker would have been useful.
  const canShare = connectionState === 'connected';

  const lobbyRef = useRef(lobbyName);
  lobbyRef.current = lobbyName;

  const clearError = useCallback(() => setError(null), []);

  const share = useCallback(async (
    doc: ShareableDocument,
    opts?: ShareOptions,
  ): Promise<boolean> => {
    if (inFlightRef.current) return false; // double-click: the first one owns it
    const lobby = lobbyRef.current;
    // An explicit destination wins. Deriving the channel from the session made
    // "share" mean "share into the room I happen to be sitting in", so a
    // document could not be sent to a channel, to a DM, or to a room you were
    // not currently in — which is most of the places anyone would want to send
    // one. The session-derived lobby stays as the default for callers that
    // have no picker.
    const target = opts?.channel ?? (lobby ? roomFeedChannel(lobby) : null);
    if (!target) {
      setError('Pick somewhere to share this into.');
      return false;
    }
    if (!doc || !doc.id) {
      setError('Nothing to share — this page has no document id yet.');
      return false;
    }
    if (connectionRef.current !== 'connected') {
      // Caught here rather than let sendMessage no-op into the void.
      setError('Not connected — the share was not sent.');
      return false;
    }

    inFlightRef.current = true;
    setSharing(true);
    setError(null);

    const channel = target;
    const url = toAbsoluteUrl(doc.url);
    const shareId = `share-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const ref: SharedDocumentRef = { kind: 'document', id: doc.id, title: doc.title, url };

    return new Promise<boolean>((resolve) => {
      let settled = false;
      let unsubscribe: (() => void) | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const finish = (ok: boolean, message: string | null) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        unsubscribe?.();
        cleanupRef.current = null;
        inFlightRef.current = false;
        setSharing(false);
        setError(message);
        resolve(ok);
      };

      cleanupRef.current = () => finish(false, null);

      try {
        // The send, held until the gateway says we are in the channel.
        const sendShare = () => {
          sendRef.current({
            service: 'chat',
            action: 'send',
            channel,
            message: composeBody(doc.title, url),
            metadata: {
              ...(displayNameRef.current ? { displayName: displayNameRef.current } : {}),
              share: ref,
              shareId,
            },
          });
        };

        unsubscribe = onMessageRef.current((msg: GatewayMessage) => {
          if (!msg) return;
          // Joining is ASYNC, and sending before the ack is rejected outright
          // ("You must join the channel before sending messages"). This was
          // invisible while shares went to the in-call thread, because the
          // call had already joined that channel — pointing them at the room's
          // own conversation, which nobody had joined, is what surfaced it.
          if (msg.type === 'chat' && msg.action === 'joined' && msg.channel === channel) {
            sendShare();
            return;
          }
          // Our own echo, matched on the nonce — the receipt that the room
          // actually has this card.
          if (msg.type === 'chat' && msg.action === 'message' && msg.channel === channel) {
            const echoed = (msg.message ?? {}) as { metadata?: { shareId?: unknown } };
            if (echoed.metadata?.shareId === shareId) finish(true, null);
            return;
          }
          // Chat errors arrive out of band with no channel to match on, so any
          // chat error while we're the only chat write in flight is ours.
          if (msg.type === 'error' && (msg as { service?: unknown }).service === 'chat') {
            finish(false, msg.error?.message ?? 'The room rejected the share.');
          }
        });

        sendRef.current({ service: 'chat', action: 'join', channel });
        // No send here — `sendShare` fires on the join ack above. The ACK
        // timeout below still covers a join that never lands, so a silent
        // gateway fails the same way it did before rather than hanging.
      } catch (err) {
        finish(false, (err as Error)?.message ?? 'Could not send the share.');
        return;
      }

      timer = setTimeout(
        () => finish(false, 'The room never confirmed the share. Try again.'),
        ACK_TIMEOUT_MS,
      );
    });
  }, []);

  return {
    canShare,
    roomName: canShare ? (session.roomName ?? session.roomSlug) : null,
    sharing,
    error,
    share,
    clearError,
  };
}

export default useShareToRoom;
