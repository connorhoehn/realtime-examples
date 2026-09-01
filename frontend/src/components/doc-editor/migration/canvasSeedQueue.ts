// frontend/src/components/doc-editor/migration/canvasSeedQueue.ts
//
// The hand-off between "the user chose Page" and "the document's CRDT says so".
//
// ## Why a queue at all
//
// `meta.schemaVersion` — the one gate between the two authoring surfaces —
// lives on the document's Y.Doc, not in the metadata table. Creation goes the
// other way: `crdt:createDocument` writes a metadata row, the server invents
// the id, and the new document is broadcast back. At no point in that round
// trip does anyone hold the new document's Y.Doc.
//
// So the choice has to be applied by someone who CAN open a Y.Doc: a mounted
// component. `useDocuments` is a hook and renders nothing, and the two places
// that offer the New Document modal each own their own `useDocuments`. A
// module-scope queue is the smallest thing that lets any of them say "this
// document is a page" and lets ONE host act on it.
//
// The queue holds the document itself rather than just its id, because the
// seeder writes the document's opening metadata too — see `CanvasSeedHost`.

import type { DocumentInfo } from '../../../hooks/useDocuments';

type Listener = () => void;

let queue: readonly DocumentInfo[] = [];
const listeners = new Set<Listener>();

function emit() {
  for (const l of listeners) l();
}

/** Marks a freshly created document as one the user asked to be a page. */
export function enqueueCanvasSeed(doc: DocumentInfo): void {
  if (queue.some((d) => d.id === doc.id)) return;
  queue = [...queue, doc];
  emit();
}

/** Called by the seeder once the document's CRDT has been written. */
export function completeCanvasSeed(documentId: string): void {
  const next = queue.filter((d) => d.id !== documentId);
  if (next.length === queue.length) return;
  queue = next;
  emit();
}

/** Stable snapshot, for `useSyncExternalStore`. */
export function getCanvasSeeds(): readonly DocumentInfo[] {
  return queue;
}

export function subscribeCanvasSeeds(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tests only — the module is a singleton and would otherwise leak between them. */
export function resetCanvasSeeds(): void {
  queue = [];
  emit();
}
