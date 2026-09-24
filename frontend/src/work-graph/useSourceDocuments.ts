// frontend/src/work-graph/useSourceDocuments.ts
//
// Resolving the OPEN pane's source rows to real documents.
//
// One authorized `view-document` exchange per source node, cached per node for
// the life of the panel, and only ever for the pane a reader actually opened —
// a day's graph can carry dozens of document nodes and none of them needs a
// call until someone looks at the pane that cites it.
//
// A node the viewer cannot open resolves to nothing. That is deliberate: the
// row still appears with the label the server disclosed, but its title stays
// the graph's own (which can be a generic, disclosure-safe stand-in), and its
// folder path and revision count stay unsaid, because those are facts about a
// document this reader has not been given.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useDocumentsDomainOptional } from '../providers/DocumentsDomainProvider';
import type { WorkGraphApiClient } from './api';
import type { ViewerWorkNode } from './contracts';
import { documentIdFromPath, sourceRowMeta, sourceRowTitle } from './sourceDocuments';
import { exchangeNodeRoute } from './nodeRoutes';

export interface UseSourceDocumentsOptions {
  api: Pick<WorkGraphApiClient, 'exchangeAction'>;
  /** Source and input node ids cited by the open pane. Empty closes this down. */
  nodeIds: readonly string[];
  nodesById: ReadonlyMap<string, ViewerWorkNode>;
  /** How many revisions the server disclosed for a source node, when it did. */
  revisionCountOf?: (nodeId: string) => number | undefined;
  /** The reader's bearer: the exchange is held per viewer, across panel mounts. */
  viewer?: string | null;
}

/** What the explorer knows about a resolved source row, over the graph's own words. */
export interface SourceRowInfo {
  /** The document's own title, over the graph's generic/safe label. */
  title: string;
  /** "Presentation · Revision 3 · Notes", when the explorer has the facts. */
  meta?: string;
}

/** `nodeId → { title, meta }`, for the rows that resolved. */
export type SourceRowLookup = (nodeId: string, fallbackLabel: string) => SourceRowInfo | undefined;

export function useSourceDocuments({
  api, nodeIds, nodesById, revisionCountOf, viewer,
}: UseSourceDocumentsOptions): SourceRowLookup {
  const documents = useDocumentsDomainOptional()?.documents;
  const [ids, setIds] = useState<Record<string, string | null>>({});
  const asked = useRef(new Map<string, string | null>());

  // Only nodes that ARE documents and that this viewer may already open. The
  // capability check is what keeps this from being a probe.
  const wanted = useMemo(
    () => nodeIds.filter((id) => {
      const node = nodesById.get(id);
      return !!node && node.kind === 'document' && node.capabilities.includes('view-document');
    }),
    [nodeIds, nodesById],
  );
  const wantedKey = wanted.join(' ');

  useEffect(() => {
    let live = true;
    const pending = wanted.filter((id) => !asked.current.has(id));
    if (pending.length === 0) return undefined;
    void Promise.all(pending.map(async (nodeId) => {
      let found: string | null = null;
      try {
        const path = await exchangeNodeRoute(api, nodeId, 'view-document', viewer);
        if (path) found = documentIdFromPath(path);
      } catch {
        // Refused or unavailable. The row keeps the server's own meta.
        found = null;
      }
      asked.current.set(nodeId, found);
      if (live) setIds((current) => ({ ...current, [nodeId]: found }));
    }));
    return () => { live = false; };
    // `wanted` is rebuilt each render; its contents are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedKey, api]);

  const byId = useMemo(
    () => new Map((documents ?? []).map((doc) => [doc.id, doc])),
    [documents],
  );

  return useMemo(() => (nodeId: string, fallbackLabel: string) => {
    const documentId = ids[nodeId];
    if (!documentId) return undefined;
    const doc = byId.get(documentId);
    if (!doc) return undefined;
    return {
      title: sourceRowTitle(doc, fallbackLabel),
      meta: sourceRowMeta(doc, byId, revisionCountOf?.(nodeId)) || undefined,
    };
  }, [ids, byId, revisionCountOf]);
}

export default useSourceDocuments;
