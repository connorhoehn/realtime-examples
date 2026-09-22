// frontend/src/work-graph/sourceDocuments.ts
//
// A pane's SOURCES USED rows, said the way the Documents explorer says them.
//
// The design asks for `Release plan · Document · Revision 6 · Notes / Releases`
// where the graph alone can only say `Release plan`. The extra clauses are the
// explorer's own facts — the document's type, how many revisions it has, and
// where it sits in the tree — so they are read from the documents domain the
// explorer itself renders from, never composed out of the node's title.
//
// ## Getting from a node to a document
//
// The same problem, and the same answer, as `compute.ts`: a viewer's node id is
// opaque and carries no resource identifier. The authorized `view-document`
// exchange answers `/documents/<documentId>`, so that is where the id comes
// from. A source row the viewer may see but not open resolves to nothing and
// keeps the meta the server sent — which is the honest outcome, because a
// reader who cannot open a document should not learn which folder it is in.

import type { DocumentInfo } from '../hooks/useDocuments';

/** The document id inside an authorized document route. */
export function documentIdFromPath(path: string): string | null {
  const match = /^\/documents\/([^/?#]+)$/.exec(path);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[1]);
    return id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

/** How deep a folder path is followed before it is a path no one can read. */
export const MAX_FOLDER_DEPTH = 6;

/**
 * "Notes / Releases" — the titles of the folders above this document.
 *
 * A root document has no path and gets none, rather than an invented "/" that
 * implies a folder nobody made. Cycles (which a bad parent write can produce)
 * terminate on the depth cap rather than hanging the pane.
 */
export function documentFolderPath(
  doc: DocumentInfo,
  byId: ReadonlyMap<string, DocumentInfo>,
): string | undefined {
  const parts: string[] = [];
  const seen = new Set<string>([doc.id]);
  let parentId = doc.parentId ?? null;
  while (parentId && parts.length < MAX_FOLDER_DEPTH && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    parts.unshift(parent.title || 'Untitled');
    parentId = parent.parentId ?? null;
  }
  return parts.length > 0 ? parts.join(' / ') : undefined;
}

/** `presentation` → `Presentation`. The explorer's word, capitalised once. */
export function documentTypeLabel(type: string): string {
  const word = type.replace(/[-_]+/g, ' ').trim();
  if (!word) return 'Document';
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * "Presentation · Revision 3 · Notes / Releases".
 *
 * Each clause is dropped where the fact is absent, so a document with one
 * revision at the root of the tree simply reads "Document" rather than
 * "Document · Revision 1 · /".
 */
export function sourceRowMeta(
  doc: DocumentInfo,
  byId: ReadonlyMap<string, DocumentInfo>,
  revisionCount?: number,
): string {
  const folder = documentFolderPath(doc, byId);
  return [
    documentTypeLabel(doc.type),
    revisionCount && revisionCount > 0 ? `Revision ${revisionCount}` : undefined,
    folder,
  ].filter((part): part is string => !!part).join(' · ');
}

/**
 * "Release plan" — the explorer's own title for a source row, said over the
 * graph's.
 *
 * A source link's label comes from the *graph* node's title, and that title
 * can legitimately be a generic, disclosure-safe stand-in ("Project
 * documents") rather than the document's real name — the graph says only
 * that something was cited, not what, until the viewer is shown to hold
 * `view-document` on it. Once the explorer resolves the same source to a
 * real `DocumentInfo`, its title is the truer, more specific word and wins.
 * A document with no title of its own (or one that failed to resolve) keeps
 * the graph's label rather than showing nothing.
 */
export function sourceRowTitle(doc: DocumentInfo | undefined, fallbackLabel: string): string {
  return doc?.title.trim() || fallbackLabel;
}
