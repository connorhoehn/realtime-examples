// frontend/src/components/doc-editor/migration/canvasExtensions.ts
//
// The canvas extension set, for a schema probe that is not the document page.
//
// ## Why this list is repeated here
//
// `materialize()` writes through a LIVE ProseMirror schema, and the schema is
// built from the extension set the editor was constructed with. Register fewer
// extensions and the schema has no `macro` node and no `callout` node — so
// every action item, decision and field a migration produces would come back
// as `unsupported` and land on the page as plain text. The bulk migration
// therefore has to probe with the SAME set the document page uses.
//
// That set lives in `CanvasDocumentPane.tsx` as a module-scope `const` and is
// not exported. Duplicating it is the smaller of two evils today — the
// alternative is mounting the whole document pane per document just to reach
// its private schema — but it is a real drift hazard: an extension added there
// and not here silently degrades every bulk-converted document.
//
// THE FIX is to export `CANVAS_EXTENSIONS` from `CanvasDocumentPane.tsx` and
// import it here. That file is owned by another workstream right now, so this
// copy carries the debt in the open rather than hiding it.
//
// `CanvasLink` is absent for the same reason it is absent there: it replaces
// StarterKit's link mark and would put two `link` marks in one schema.

import {
  MacroNode,
  HeadingAnchor,
  MarkdownClipboard,
  Callout,
  CanvasTextAlign,
} from '@connorhoehn/realtime-modules/adapters/tiptap';

/**
 * Frozen at module scope on purpose: `TiptapEditor` rebuilds its editor when
 * this array's identity changes, so a fresh literal per render would remount
 * the probe forever and never hand back a schema.
 */
export const CANVAS_EXTENSIONS = [
  MacroNode,
  HeadingAnchor,
  MarkdownClipboard,
  Callout,
  CanvasTextAlign,
] as const;
