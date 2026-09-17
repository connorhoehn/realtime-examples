// frontend/src/hooks/useNarrowViewport.ts
//
// "Is the window too narrow to spend 300px on navigation?"
//
// The chat rail is a fixed width and never yields, so as the window narrows
// every pixel of the loss falls on the transcript — which is backwards. The
// rail is how you get somewhere; the conversation is the thing you came for.
// Measured at 500px: rail 300, transcript ~120, author names truncated to
// "Ha…", messages wrapping to one word a line.
//
// `matchMedia` rather than a resize listener: the browser only notifies on the
// threshold being crossed, so this does not re-render on every pixel of a drag.

import { useEffect, useState } from 'react';

/**
 * Below this, the rail is folded whatever the reader's stored preference says.
 *
 * Derived rather than picked from a design system's scale: the icon rail takes
 * ~56px and the chat rail ~300px, so a transcript only clears a comfortable
 * ~480px once the window is around 840. Rounded up to leave room for a
 * scrollbar and the window chrome.
 */
export const NARROW_VIEWPORT_PX = 860;

export function useNarrowViewport(maxWidth: number = NARROW_VIEWPORT_PX): boolean {
  const [narrow, setNarrow] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(`(max-width: ${maxWidth}px)`).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia(`(max-width: ${maxWidth}px)`);
    const onChange = (e: MediaQueryListEvent) => setNarrow(e.matches);
    // Sync once: the query may already differ from the initial state if the
    // window changed between the lazy initialiser and this effect.
    setNarrow(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [maxWidth]);

  return narrow;
}

export default useNarrowViewport;
