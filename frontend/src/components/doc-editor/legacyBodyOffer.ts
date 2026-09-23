// frontend/src/components/doc-editor/legacyBodyOffer.ts
//
// What a NON-canvas document body offers when it has nothing to show.
//
// There are two such offers and they used to be decided in two places, a few
// hundred lines apart, from overlapping conditions:
//
//   - "No document content yet. [Load Demo Document]"  — `!isCanvas &&
//     sections.length === 0 && !demoLoaded`
//   - "This document still uses sections. [Convert to page]" — `!isCanvas &&
//     ydoc && mode === 'editor' && canvasEditable`
//
// Nothing stopped both from being true, and for a brand-new sectionless
// document opened in a side panel both WERE: the page said it had no content
// and, directly underneath, that the content it did not have was in sections.
// The second one is not merely redundant, it is false — a document with zero
// sections does not "still use sections", and there is nothing for Convert to
// convert.
//
// One decision, one answer. The two offers cannot both appear because the
// function can only return one of them.

export type LegacyBodyOffer = 'empty' | 'convert' | null;

export interface LegacyBodyOfferInput {
  /** Canvas documents keep their content in `body`; neither offer applies. */
  isCanvas: boolean;
  sectionCount: number;
  /** The demo has been loaded in this session — content is on its way. */
  demoLoaded: boolean;
  /** Converting IS an edit, so a reader (or a finalized document) is not offered it. */
  canConvert: boolean;
}

export function legacyBodyOffer({
  isCanvas,
  sectionCount,
  demoLoaded,
  canConvert,
}: LegacyBodyOfferInput): LegacyBodyOffer {
  // A canvas's section count says nothing about whether the page is empty —
  // the prose lives in `body`. Answering from it rendered "No document content
  // yet" on top of a full page.
  if (isCanvas) return null;
  // Nothing there at all. This beats the conversion offer rather than joining
  // it: an empty document has no sections to turn into headings, so Convert
  // would be a button that reports success and changes nothing.
  if (sectionCount === 0) return demoLoaded ? null : 'empty';
  // It really does still use sections, and there is something to convert.
  return canConvert ? 'convert' : null;
}

// ---------------------------------------------------------------------------
// The 'empty' offer, after the sectioned format was deprecated (2026-09-22)
// ---------------------------------------------------------------------------
//
// The empty offer used to be "Load Demo Document", which filled the document
// with SECTIONS — a way to make new sectioned content. That format is
// deprecated, so an empty, sectionless document is offered to start as a page
// instead: the same meta write the client seeder (`CanvasSeedHost`) and
// platform-api's `ensureCanvasMeta` make, in one transaction, with
// `schemaVersion` last. There is nothing to convert, so nothing is lost.

/** Minimal Y.Doc surface, so this stays testable without the editor. */
interface MetaDoc {
  getMap(name: 'meta'): { get(key: string): unknown; set(key: string, value: unknown): unknown };
  transact(fn: () => void): void;
}

export interface StartAsPageSeed {
  id: string;
  title: string;
  createdBy: string;
}

/**
 * Stamp an empty legacy document as a page. Returns false (and writes nothing)
 * when it already has a schema version — a page, or one another tab just
 * stamped.
 */
export function startAsPage(ydoc: MetaDoc, seed: StartAsPageSeed): boolean {
  const meta = ydoc.getMap('meta');
  if (meta.get('schemaVersion') !== undefined) return false;
  ydoc.transact(() => {
    if (typeof meta.get('id') !== 'string') meta.set('id', seed.id);
    if (typeof meta.get('title') !== 'string' || !meta.get('title')) meta.set('title', seed.title);
    meta.set('sourceType', 'notes');
    meta.set('sourceId', '');
    if (typeof meta.get('createdBy') !== 'string') meta.set('createdBy', seed.createdBy);
    if (typeof meta.get('createdAt') !== 'string') meta.set('createdAt', new Date().toISOString());
    meta.set('aiModel', '');
    if (typeof meta.get('status') !== 'string') meta.set('status', 'draft');
    meta.set('templateApplied', true);
    meta.set('schemaVersion', 2);
  });
  return true;
}
