// frontend/src/hooks/useJumpToMessage.ts
//
// "Take me to that message" — for any chat surface that renders a transcript.
//
// Jumping to a message is two things, and only one of them is scrolling: you
// also have to be told WHICH message you landed on, or arriving in the middle
// of a transcript is indistinguishable from having scrolled there yourself.
// The highlight is owned by the HOST rather than by ChatPanel so the panel
// keeps no timer of its own.
//
// ## Why the scope is a parameter
//
// This lived inside MessagesPage with `[data-testid="dm-thread-chat"]` written
// into the selector, which made it a "jump to a message" helper that silently
// did nothing anywhere else: every other chat surface that wired a jump got a
// highlight with no scroll, on a page where the message might be a thousand
// pixels away. `[data-message-id]` is rendered by ChatPanel on every message
// in the app, so scoping it to ONE panel is the whole of what made the old
// version unportable — and the scope still has to be given, because two chat
// panels can be mounted at once (the chat page beside a document's own
// conversation) and an unscoped query would scroll whichever came first in
// the document.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

/** Long enough to be seen after the scroll settles, short enough not to linger. */
const HIGHLIGHT_MS = 2000;

/**
 * Which transcript to search. A `data-testid` when the panel is somewhere
 * else on the page (the host knows the id, not the element); a ref when the
 * host renders the container itself, which is the exact form — no global
 * query, and no ambiguity if a second panel ever mounts with the same id.
 */
export type JumpScope = string | RefObject<HTMLElement | null>;

export interface UseJumpToMessageResult {
  /** Highlight `messageId` and scroll it into the middle of its transcript. */
  jumpToMessage: (messageId: string) => void;
  /** Pass straight to ChatPanel's `highlightedMessageId`. */
  highlightedMessageId: string | null;
}

function resolveScope(scope: JumpScope): Element | null {
  if (typeof scope === 'string') {
    return document.querySelector(`[data-testid="${scope}"]`);
  }
  return scope.current;
}

export function useJumpToMessage(scope: JumpScope): UseJumpToMessageResult {
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const highlightTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (highlightTimer.current) window.clearTimeout(highlightTimer.current);
  }, []);

  // Read through a ref so `jumpToMessage` keeps one identity for the life of
  // the host: it is handed to ChatPanel and to effects that must not re-run
  // (MessagesPage's `?jump=` effect would scroll a second time), and a ref
  // object passed as the scope is stable anyway.
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  const jumpToMessage = useCallback((messageId: string) => {
    if (!messageId) return;
    setHighlighted(messageId);
    if (highlightTimer.current) window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
    // Next frame: coming from another view, the transcript is still hidden
    // when this runs, and a hidden element has no position to scroll to.
    window.requestAnimationFrame(() => {
      const escaped = window.CSS?.escape ? window.CSS.escape(messageId) : messageId;
      resolveScope(scopeRef.current)
        ?.querySelector(`[data-message-id="${escaped}"]`)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }, []);

  return { jumpToMessage, highlightedMessageId: highlighted };
}

export default useJumpToMessage;
