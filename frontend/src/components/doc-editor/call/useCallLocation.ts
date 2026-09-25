// frontend/src/components/doc-editor/call/useCallLocation.ts
//
// "Following Alice · Session flow" needs to know which heading Alice's caret
// is under. A sectioned document already says so (`currentSectionId`); a
// canvas page is one body, and its caret is a ProseMirror position only the
// author's own editor can resolve. So each client resolves ITS OWN selection
// to the heading above it and publishes the title in awareness
// (`callLocation: { title }`); followers read it back by awareness client id.

import { useEffect, useState } from 'react';

interface AwarenessLike {
  clientID: number;
  getStates(): Map<number, Record<string, unknown>>;
  getLocalState(): Record<string, unknown> | null;
  setLocalStateField(field: string, value: unknown): void;
  on(event: 'change', cb: () => void): void;
  off(event: 'change', cb: () => void): void;
}

const HEADING = /^H[1-6]$/;

/** The text of the heading at or above the selection's block, inside `.ProseMirror`. */
export function headingAboveSelection(sel: Selection | null): string | null {
  const node = sel?.anchorNode ?? null;
  const el = node ? (node.nodeType === 1 ? (node as Element) : node.parentElement) : null;
  const root = el?.closest('.ProseMirror');
  if (!el || !root) return null;
  let block: Element | null = el;
  while (block && block.parentElement !== root) block = block.parentElement;
  for (let cur: Element | null = block; cur; cur = cur.previousElementSibling) {
    if (HEADING.test(cur.tagName)) return cur.textContent?.trim() || null;
  }
  return null;
}

export function useCallLocation(provider: { awareness?: unknown } | null, enabled: boolean): ReadonlyMap<string, string> {
  const awareness = (provider?.awareness ?? null) as AwarenessLike | null;
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(() => new Map());

  // Publish mine.
  useEffect(() => {
    if (!awareness || !enabled) return;
    let last: string | null | undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const publish = () => {
      timer = null;
      const title = headingAboveSelection(document.getSelection());
      if (title === last || title === null) return;
      last = title;
      awareness.setLocalStateField('callLocation', { title });
    };
    const onSel = () => { if (!timer) timer = setTimeout(publish, 150); };
    document.addEventListener('selectionchange', onSel);
    return () => { document.removeEventListener('selectionchange', onSel); if (timer) clearTimeout(timer); };
  }, [awareness, enabled]);

  // Read everyone else's.
  useEffect(() => {
    if (!awareness || !enabled) return;
    const read = () => {
      const next = new Map<string, string>();
      awareness.getStates().forEach((state, clientId) => {
        if (clientId === awareness.clientID) return;
        const t = (state.callLocation as { title?: unknown } | undefined)?.title;
        if (typeof t === 'string' && t) next.set(String(clientId), t);
      });
      setTitles((prev) => (prev.size === next.size && [...next].every(([k, v]) => prev.get(k) === v) ? prev : next));
    };
    read();
    awareness.on('change', read);
    return () => awareness.off('change', read);
  }, [awareness, enabled]);

  return titles;
}
