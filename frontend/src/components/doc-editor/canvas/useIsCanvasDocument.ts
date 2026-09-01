// frontend/src/components/doc-editor/canvas/useIsCanvasDocument.ts
//
// The gate, for the page that has to choose a layout.
//
// `CanvasDocumentPane` reads the same fact through `useCanvasDocument`, but the
// PAGE needs it one level earlier: a canvas has no sections, so the section
// list, the section comment sidebar and the "no content yet — load the demo"
// prompt all have to stand down before the pane is even mounted. Deriving it
// here rather than passing it up from the pane keeps the branch above the
// component that depends on it.
//
// It is the same subscription, not a second source of truth: `useCanvasDocument`
// observes `ydoc.getMap('meta')`, so a collaborator converting the document
// flips both instances in the same tick.

import { useCanvasDocument } from '@connorhoehn/realtime-modules/client';
import type * as Y from 'yjs';

/** True when `meta.schemaVersion >= 2`. */
export function useIsCanvasDocument(ydoc: Y.Doc | null | undefined): boolean {
  return useCanvasDocument({ ydoc }).isCanvas;
}
