// frontend/src/chat/whiteboard.ts
//
// Which documents are whiteboards, in one place.
//
// Its own module rather than a named export on `ChatSideDocument` because
// several suites replace that component with a stub, and a predicate the
// layout calls on every render must not disappear with it.

/**
 * Is this the kind of document that wants the whole pane?
 *
 * A written document is something you read WHILE talking, so it shares the
 * width with the thread. A whiteboard is not: a canvas squeezed into half a
 * window is a canvas you spend the session panning, and two people drawing on
 * one board are not also typing in the chat.
 *
 * `type` is the test rather than the CRDT's `docShape` because the shape
 * never reaches the server (see `useDocuments.createDocument`) — the host has
 * to choose a layout before the editor has loaded anything. A document we
 * have not listed yet reads as "not a whiteboard" and gets the split, which
 * is the safe way to be wrong.
 */
export function isWhiteboardDocument(doc?: { type?: string } | null): boolean {
  return doc?.type === 'diagram';
}
