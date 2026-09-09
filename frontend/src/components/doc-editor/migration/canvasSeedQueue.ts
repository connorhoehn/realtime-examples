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
//
// It also carries the SHAPE. `page` and `diagram` are both canvas documents and
// differ only in what the body starts with, and that choice exists solely in the
// creating tab — the server never sees it — so it has to ride along here or be
// lost.

import type { DocumentInfo } from '../../../hooks/useDocuments';

type Listener = () => void;

let queue: readonly CanvasSeed[] = [];
const listeners = new Set<Listener>();

function emit() {
  for (const l of listeners) l();
}

/** Which canvas surface the creator asked for. */
import type { DocModel } from 'distributed-core/applications/document';

export type SeedShape = 'page' | 'diagram';

export interface CanvasSeed {
  doc: DocumentInfo;
  shape: SeedShape;
  /**
   * The document type the page should open with its fields already laid out,
   * if the creator picked one.
   *
   * Rides along for exactly the reason `shape` does: the choice exists only in
   * the creating tab. The server is sent a type NAME (it becomes the row's
   * chip) and never the fields, and the id is the unambiguous handle — a name
   * lookup would also match the literal string "Document", which is what an
   * UNTYPED page is labelled with.
   *
   * Absent means a blank page, which is what a page has always been.
   */
  documentTypeId?: string;
  /**
   * A body to open with, already shaped. Set by the transform flow: the new
   * page IS the transformed document, so it opens as one rather than as the
   * type's empty field list. Wins over `documentTypeId` for the body; the type
   * still names the row.
   */
  model?: DocModel;
  /**
   * Mark the page a canvas and write NO body — not the type's field list, not
   * a model. Set by the pipeline transform: a `document-transform` run is
   * about to write the body as a collaborator, and a kick-start laid down
   * here would be exactly the second write path that flow exists to avoid.
   */
  bodyless?: boolean;
}

/** Marks a freshly created document as one the user asked to be a canvas. */
export function enqueueCanvasSeed(
  doc: DocumentInfo,
  shape: SeedShape = 'page',
  documentTypeId?: string,
  model?: DocModel,
  bodyless = false,
): void {
  if (queue.some((s) => s.doc.id === doc.id)) return;
  queue = [...queue, { doc, shape, ...(documentTypeId ? { documentTypeId } : {}), ...(model ? { model } : {}), ...(bodyless ? { bodyless: true } : {}) }];
  emit();
}

/** Called by the seeder once the document's CRDT has been written. */
export function completeCanvasSeed(documentId: string): void {
  const next = queue.filter((s) => s.doc.id !== documentId);
  if (next.length === queue.length) return;
  queue = next;
  emit();
}

/** Stable snapshot, for `useSyncExternalStore`. */
export function getCanvasSeeds(): readonly CanvasSeed[] {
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
