// frontend/src/components/doc-editor/canvas/DiagramDocumentPane.tsx
//
// A document whose whole content is a whiteboard.
//
// ## Why this is not the canvas page with a diagram in it
//
// The first attempt made a diagram document a CANVAS document whose body held
// one `macro:diagram` block. It worked, and it was wrong to look at: the board
// sat inside the 816px paper sheet with its 96px margins — 594px of a 1728px
// viewport — under a rich-text toolbar offering Bold, Italic and Normal text.
// A whiteboard has no paragraphs to style. It read as a document pretending to
// host a board, which is exactly what it was.
//
// So a diagram document gets its own surface: no ProseMirror, no sheet, no
// text toolbar, no gutter. Excalidraw owns the frame and brings its own tools.
//
// ## What this does NOT change
//
// A diagram INSIDE a page is still a `macro:diagram` block, and that is still
// right — a fenced markdown macro survives a client that has never heard of the
// extension. The two cases are genuinely different: one is a block in a
// document, the other IS the document.
//
// ## Storage
//
// `blockId` is deliberately omitted. The library reads that as "a standalone
// diagram that owns its whole document" and puts the elements on the Y.Doc's
// own root rather than namespacing them under a block — which is the truth
// here, and means a diagram document is not carrying an empty ProseMirror body
// alongside its real content.

import { useMemo } from 'react';
import type * as Y from 'yjs';
import { CollaborativeExcalidraw, type DiagramPresenceActions } from '@connorhoehn/ui-components/diagram';
import { useFullBleedRoute } from '../../AppLayout';

export interface DiagramDocumentPaneProps {
  ydoc: Y.Doc;
  /**
   * The RAW provider, not the section cursor gate's proxy.
   *
   * The gate drops any awareness write that carries no `sectionId`, and a
   * diagram has no sections — pointers would be silently dropped and the board
   * would look single-player while syncing fine.
   */
  provider: { awareness?: unknown } | null;
  /**
   * Shaped for the library's `DiagramUser` — `displayName`, not `name`, and a
   * `userId` so a peer's cursor is labelled by identity rather than by whatever
   * name they happened to type.
   */
  user: { userId?: string; displayName: string; color: string };
  /**
   * False puts Excalidraw in view mode and stops local writes.
   *
   * Read-only has to reach the BOARD, not just hide a toolbar: a viewer who can
   * still drag a shape is not a viewer.
   */
  editable: boolean;
  /**
   * Whose camera to mirror, or null for local control.
   *
   * Following on a page means scrolling to a section; a board has neither
   * sections nor scroll, only a viewport — so the same control has to mean
   * "match their scroll and zoom" here or it does nothing at all.
   */
  followUserId?: string | null;
  /** What the reader can do with the people on the presence pill. See DiagramPresenceActions. */
  presenceActions?: DiagramPresenceActions;
}

export default function DiagramDocumentPane({
  ydoc,
  provider,
  user,
  editable,
  followUserId = null,
  presenceActions,
}: DiagramDocumentPaneProps) {
  // Claim the frame: collapse the sidebar, drop the route padding, keep the
  // toolbar, and restore both on the way out. An infinite canvas is the one
  // surface with no width it wants, so reserved chrome is drawing surface lost.
  useFullBleedRoute(true);

  const awareness = useMemo(
    () => (provider as { awareness?: unknown } | null)?.awareness ?? null,
    [provider],
  );

  return (
    // `h-full`, not `flex-1`: the route container that holds this is
    // `display: block`, so a flex-basis child gets no space distributed to it and
    // Excalidraw computed to a height of ZERO — a full-width board 0px tall.
    // A definite height is what a canvas needs; it cannot size to its content
    // because its content is infinite.
    <div className="h-full min-h-0 flex flex-col">
      <CollaborativeExcalidraw
        ydoc={ydoc}
        awareness={awareness as never}
        user={user}
        editable={editable}
        followUserId={followUserId}
        presenceActions={presenceActions}
        className="flex-1 min-h-0"
      />
    </div>
  );
}
