// frontend/src/components/doc-editor/canvas/useGutterPreference.ts
//
// "Show comments in the margin", persisted.
//
// CanvasDocumentView takes `gutterVisible` as a CONTROLLED prop and will never
// flip it itself — deliberately, because a component that owned the flag
// privately would forget the answer on every navigation and put the margin back
// the moment you reopened the document. Owning it means storing it, and this is
// the store.
//
// One key for the whole app rather than one per document: "I read documents
// without the margin" is a preference about the reader, not about a particular
// page, and a per-document key would make the user re-express it on every new
// document they open.

import { useCallback, useState } from 'react';

const STORAGE_KEY = 'doc-editor:canvas:gutter-visible';

function read(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    // Absent means "never chosen", which is the default (visible) — not false.
    return window.localStorage.getItem(STORAGE_KEY) !== '0';
  } catch {
    // Private mode / storage disabled. The preference is a nicety; losing it
    // must not stop the document rendering.
    return true;
  }
}

export interface GutterPreference {
  visible: boolean;
  toggle: () => void;
}

export function useGutterPreference(): GutterPreference {
  const [visible, setVisible] = useState(read);

  const toggle = useCallback(() => {
    setVisible((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
      } catch {
        // See above: the toggle still works for this session.
      }
      return next;
    });
  }, []);

  return { visible, toggle };
}
