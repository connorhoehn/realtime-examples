// frontend/src/hooks/useForwardMessage.ts
//
// "Send this message to another conversation."
//
// ## Why a hook and not two copies in two pages
//
// Forwarding is wired on the Messages page and on the document's conversation,
// and the hard part is identical in both: a message has to be posted into a
// channel the sender is NOT currently reading, which is three frames and two
// failure modes, not a function call. Duplicating that is how the two
// surfaces drift and only one of them keeps the error path.
//
// ## Why join → send → wait for the echo
//
// Every step of that sequence is forced by the gateway, and each one has a
// silent failure behind it:
//
//   * ChatService `handleSendMessage` refuses a send from a client that has
//     not subscribed to the channel ("You must join the channel before
//     sending messages"). The destination is by definition not the channel
//     this page joined, so the join is mandatory — and it is ASYNC, so
//     sending in the same tick is rejected.
//   * `sendMessage` over a closed socket does nothing and returns nothing.
//   * A refused send comes back as an out-of-band `type:'error'` frame, not
//     as a rejected promise.
//
// So the receipt is the gateway's own echo of the message, matched on a nonce
// this hook stamps into metadata. Exactly the shape `useShareToRoom` settled
// on for the same problem; read that file for the longer version.
//
// ## Why the socket is passed in rather than read from context
//
// `useShareToRoom` reads `useWebSocketContext`, which is fine on a page.
// DocumentChatPanel is handed `sendMessage`/`onMessage` as props and renders
// in subtrees (and in its own tests) that have no such provider — the same
// reason `useChat` in this tree takes them explicitly.

import { useCallback, useEffect, useRef, useState } from 'react';
// The library's own formatter, not a second copy of the sentence.
//
// ChatPanel recognises a forward's attribution line by EQUALITY against the
// string it would have produced from the same metadata, and renders the origin
// in the marker instead of letting the body say it twice. That recognition
// works only while the two spellings agree to the byte. They were two literals
// in two repos, which is a drift hazard with a silent symptom: reword either
// one and the de-duplication just stops, with nothing failing anywhere.
import { forwardAttributionLine, type ForwardedFrom } from '@connorhoehn/ui-components/social';
import type { ConnectionState, GatewayMessage } from '../types/gateway';

/** Mirrored from the gateway's config/constants.ts. Over it is a rejection. */
const MAX_MESSAGE_LENGTH = 1000;

/** How long to wait for the gateway's echo before calling the forward lost. */
const ACK_TIMEOUT_MS = 10_000;

/**
 * Where a forwarded message came from.
 *
 * Declared structurally rather than imported from ui-components' `ForwardedFrom`
 * so this hook does not depend on the component library's build state — the
 * same bargain `ChatAttachment` in useChat.ts makes, and for the same reason:
 * the shape IS the cross-repo contract, and TypeScript checks it structurally
 * where the two meet. `text` is carried here but deliberately NOT written to
 * metadata: the words go in the message body, once.
 */
export interface ForwardSource {
  /** The original's server id. */
  messageId: string;
  /** The channel it was said in. */
  channel: string;
  /** How that conversation calls itself — "#design", "Carol Nguyen". */
  channelLabel?: string;
  /** The ORIGINAL author's display name, never the forwarder's. */
  author: string;
  /** The original author's stable user id. */
  authorUserId?: string;
  /** The words. */
  text: string;
  /** ISO: when the original was said. */
  timestamp?: string;
}

/**
 * The fields a forward needs off a message, and nothing more.
 *
 * Structural on purpose. `onForwardMessage` hands back the LIBRARY's
 * ChatMessage (whose `metadata` is an open record) while this app's own
 * ChatMessage narrows that field, so the two are not assignable to each other
 * — naming either one here would force a cast at one of the two call sites,
 * and a cast is exactly where a future shape change stops being a type error.
 */
export interface ForwardableMessage {
  id?: string;
  userId?: string;
  displayName?: string;
  content: string;
  timestamp: string;
}

/** Where it is going. */
export interface ForwardDestination {
  channel: string;
  /** For the toast and the error, so neither prints a raw channel key. */
  label: string;
}

export interface UseForwardMessageResult {
  /** True from the click until the gateway acks or the attempt fails. */
  forwarding: boolean;
  /** Human-readable failure, or null. Never thrown — always surfaced here. */
  error: string | null;
  clearError: () => void;
  /** Resolves true once the destination actually has the message. */
  forward: (source: ForwardSource, destination: ForwardDestination) => Promise<boolean>;
}

/**
 * The body a forward posts.
 *
 * The attribution goes in the TEXT, not only in metadata, and that is the
 * whole point of the feature: a client that has never heard of
 * `metadata.forwardedFrom` — an older build, a notification preview, the
 * conversation-list preview, a future export — renders `content` and nothing
 * else. Put the attribution in metadata alone and every one of those shows an
 * unattributed quote, which is exactly what forwarding exists to avoid.
 *
 * The header is what gets protected when the 1000-character limit bites: the
 * words can be excerpted and still be useful, "who said this and where"
 * cannot be half-present.
 */
export function composeForwardBody(source: ForwardSource): string {
  const header = forwardAttributionLine(forwardedFromMetadata(source));
  const text = source.text.trim();
  // Only if a name and a room together somehow exceed the whole budget. The
  // header alone is still more use than a truncated sentence with no source.
  if (header.length >= MAX_MESSAGE_LENGTH) return header.slice(0, MAX_MESSAGE_LENGTH);
  const room = MAX_MESSAGE_LENGTH - header.length - 1; // the newline
  if (text.length <= room) return `${header}\n${text}`;
  // `…` is one UTF-16 unit and the gateway counts the same units.
  return `${header}\n${text.slice(0, Math.max(room - 1, 1))}…`;
}

/** The structured half, for clients that can do better than plain text. */
export function forwardedFromMetadata(source: ForwardSource): ForwardedFrom {
  return {
    messageId: source.messageId,
    channel: source.channel,
    ...(source.channelLabel ? { channelLabel: source.channelLabel } : {}),
    author: source.author,
    ...(source.authorUserId ? { authorUserId: source.authorUserId } : {}),
    ...(source.timestamp ? { timestamp: source.timestamp } : {}),
  };
}

export function useForwardMessage(options: {
  sendMessage: (msg: Record<string, unknown>) => void;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  connectionState: ConnectionState;
  /** The forwarder's own name, stamped the way `useChat.send` stamps it. */
  displayName?: string;
}): UseForwardMessageResult {
  const { sendMessage, onMessage, connectionState, displayName } = options;

  const [forwarding, setForwarding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A REF, not the `forwarding` state: setState is async, so two clicks in the
  // same tick both read false and both post. The ref flips synchronously.
  const inFlightRef = useRef(false);

  const sendRef = useRef(sendMessage);
  sendRef.current = sendMessage;
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const connectionRef = useRef(connectionState);
  connectionRef.current = connectionState;
  const displayNameRef = useRef(displayName);
  displayNameRef.current = displayName;

  // Unmounting mid-forward must not leave a listener or a timer behind.
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { cleanupRef.current?.(); }, []);

  const clearError = useCallback(() => setError(null), []);

  const forward = useCallback(
    async (source: ForwardSource, destination: ForwardDestination): Promise<boolean> => {
      if (inFlightRef.current) return false; // double-click: the first owns it
      if (!destination?.channel) {
        setError('Pick somewhere to send this.');
        return false;
      }
      if (!source?.messageId || !source.text.trim()) {
        setError('There is nothing in this message to forward.');
        return false;
      }
      if (connectionRef.current !== 'connected') {
        // Caught here rather than let sendMessage no-op into the void.
        setError('Not connected — the message was not forwarded.');
        return false;
      }

      inFlightRef.current = true;
      setForwarding(true);
      setError(null);

      const channel = destination.channel;
      const forwardId = `fwd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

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
          setForwarding(false);
          setError(message);
          resolve(ok);
        };

        cleanupRef.current = () => finish(false, null);

        try {
          const post = () => {
            sendRef.current({
              service: 'chat',
              action: 'send',
              channel,
              message: composeForwardBody(source),
              metadata: {
                ...(displayNameRef.current ? { displayName: displayNameRef.current } : {}),
                forwardedFrom: forwardedFromMetadata(source),
                forwardId,
              },
            });
          };

          unsubscribe = onMessageRef.current((msg: GatewayMessage) => {
            if (!msg) return;
            // The join ack. Sending before it arrives is rejected outright.
            if (msg.type === 'chat' && msg.action === 'joined' && msg.channel === channel) {
              post();
              return;
            }
            // Our own echo, matched on the nonce — the receipt that the
            // destination actually has this message.
            if (msg.type === 'chat' && msg.action === 'message' && msg.channel === channel) {
              const echoed = (msg.message ?? {}) as { metadata?: { forwardId?: unknown } };
              if (echoed.metadata?.forwardId === forwardId) finish(true, null);
              return;
            }
            // Chat errors arrive out of band with no channel to match on, so
            // any chat error while we are the only chat write in flight is
            // ours. This is the path that catches a destination the gateway
            // refuses — `CHAT_NOT_A_MEMBER`, `AUTHZ_CHANNEL_DENIED` — which
            // is the whole reason the picker only ever offers conversations
            // the forwarder is already in.
            if (msg.type === 'error' && (msg as { service?: unknown }).service === 'chat') {
              finish(false, msg.error?.message ?? `${destination.label} refused the message.`);
            }
          });

          sendRef.current({ service: 'chat', action: 'join', channel });
          // No send here — `post` fires on the join ack. The timeout below
          // still covers a join that never lands.
        } catch (err) {
          finish(false, (err as Error)?.message ?? 'Could not forward the message.');
          return;
        }

        timer = setTimeout(
          () => finish(false, `${destination.label} never confirmed the message. Try again.`),
          ACK_TIMEOUT_MS,
        );
      });
    },
    [],
  );

  return { forwarding, error, clearError, forward };
}

export default useForwardMessage;
