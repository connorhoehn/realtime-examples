// frontend/src/components/doc-editor/migration/canvasExtensions.ts
//
// The canvas extension set, re-exported for the migration's schema probe.
//
// `materialize()` writes through a LIVE ProseMirror schema, and the schema is
// built from the extension set the editor was constructed with. Register fewer
// extensions and the schema has no `macro` node and no `callout` node — so
// every action item, decision and field a migration produces would come back
// as `unsupported` and land on the page as plain text. The probe therefore has
// to use the SAME set the document page uses.
//
// This file used to hold a hand-copied duplicate of that array, with a comment
// naming the fix — export it from the page and import it here — and explaining
// that the file was owned by another workstream at the time. It no longer is.
// One definition now, so an extension added to the page reaches the migration
// by construction rather than by someone remembering.

export { CANVAS_EXTENSIONS } from '../canvas/CanvasDocumentPane';
