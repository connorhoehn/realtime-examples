// frontend/src/work-graph/useDeckPane.ts
//
// The Activity deck pane on the deck's own cache (NFR #207).
//
// The graph's detail for a deck used to carry every revision it ever had, and
// the pane's slides came through the work-graph preview route. When the
// viewer may open the deck (`view-document`), the pane now reads the same
// things the editor, the workbench and a run's deck card read, from the same
// module caches:
//
//   * the revisions: `usePresentationDocument` (realtime-modules
//     `usePresentationRevisions`) — the head page only, and a revision written
//     elsewhere is prepended live (NFR #15);
//   * the open revision's slides: `useSlidePreviewState` — every slide in one
//     `GET …/revisions/:rev/slides` (one authorization pass, immutable), held
//     as object URLs and revoked on eviction.
//
// So opening the pane after the editor costs nothing, and reopening it costs
// nothing. A viewer who may not open the deck, a refused read or a broken
// slide batch falls back to the graph's own detail and preview route.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ViewerWorkActivityDetail } from '@connorhoehn/realtime-modules/work-graph';
import {
  usePresentationDocument,
  useSlidePreviewState,
  type PresentationRevisionView,
} from '../components/doc-editor/presentationDocument';
import type { WorkGraphApiClient } from './api';
import type { ViewerWorkNode } from './contracts';
import { exchangeNodeRoute } from './nodeRoutes';
import { previewSkeleton, previewThumbnail } from './previews';
import { documentIdFromPath } from './sourceDocuments';

type Revision = NonNullable<ViewerWorkActivityDetail['artifact']>['revisions'][number];

export interface DeckPane {
  /** The node this serves, while it serves one. */
  nodeId?: string;
  /** The deck's detail with the shared cache's revisions (oldest first, as the graph lists them). */
  detail?: ViewerWorkActivityDetail;
  /** Whether the graph's preview route must leave this handle alone. */
  owns(handle: string | undefined): boolean;
  /** The slide's object URL, for the larger preview. */
  url(handle: string | undefined): string | undefined;
  /** A thumbnail, or a skeleton while the one batch is in flight. */
  render(handle: string | undefined, alt: string): ReactNode;
}

export interface UseDeckPaneOptions {
  api: Pick<WorkGraphApiClient, 'exchangeAction'>;
  node: ViewerWorkNode | undefined;
  detail: ViewerWorkActivityDetail | undefined;
  /** The revision the pane has open; absent, the newest. */
  openRevisionId?: string;
  idToken: string | null;
}

/** A revision summary as the graph's detail shapes one, keeping the graph's anchors when the page has no slide list. */
function asGraphRevision(nodeId: string, revision: PresentationRevisionView, fromGraph: Revision | undefined): Revision {
  const anchors = revision.slides.length > 0
    ? revision.slides.map((slide) => ({ kind: 'slide' as const, id: slide.id, label: slide.title, index: slide.index }))
    : fromGraph?.anchors;
  return {
    id: revision.id,
    label: revision.label,
    createdAt: revision.createdAt,
    previewHandle: `${nodeId}.${revision.id}`,
    ...(anchors?.length ? { anchors } : {}),
  };
}

export function useDeckPane({ api, node, detail, openRevisionId, idToken }: UseDeckPaneOptions): DeckPane {
  const nodeId = node?.id;
  const eligible = !!node && node.kind === 'document' && node.capabilities.includes('view-document')
    && detail?.artifact?.mediaKind === 'presentation';

  // undefined: still asking; null: refused.
  const [resolved, setResolved] = useState<{ nodeId: string; documentId: string | null } | null>(null);
  useEffect(() => {
    if (!eligible || !nodeId) return undefined;
    let live = true;
    exchangeNodeRoute(api, nodeId, 'view-document', idToken)
      .then((path) => (path ? documentIdFromPath(path) : null))
      .catch(() => null)
      .then((documentId) => { if (live) setResolved({ nodeId, documentId }); });
    return () => { live = false; };
  }, [api, nodeId, eligible, idToken]);
  const documentId = !eligible ? null : resolved && resolved.nodeId === nodeId ? resolved.documentId : undefined;

  const graphRevisions = useMemo(() => detail?.artifact?.revisions ?? [], [detail]);
  const inGraph = !!openRevisionId && graphRevisions.some((revision) => revision.id === openRevisionId);
  const deck = usePresentationDocument({
    documentId: documentId ?? '',
    idToken,
    // A pick older than the page (a deep link) is read on its own.
    focusRevisionId: openRevisionId && !inGraph ? openRevisionId : null,
  });
  const fromDeck = deck.state === 'ready' || deck.state === 'empty';

  const revisions = useMemo<Revision[]>(() => {
    if (!nodeId || !fromDeck || deck.revisions.length === 0) return graphRevisions;
    const byId = new Map(graphRevisions.map((revision) => [revision.id, revision]));
    // The hook lists oldest first, as the graph does.
    return deck.revisions.map((revision) => asGraphRevision(nodeId, revision, byId.get(revision.id)));
  }, [nodeId, fromDeck, deck.revisions, graphRevisions]);

  const openId = openRevisionId ?? revisions[revisions.length - 1]?.id;
  const open = revisions.find((revision) => revision.id === openId);
  const slideRevision = useMemo(() => (open
    ? { id: open.id, slides: (open.anchors ?? []).map((anchor, index) => ({ id: anchor.id, index: anchor.index ?? index + 1, title: anchor.label })) }
    : undefined), [open]);
  // The bearer always goes in: a null one releases every held slide (sign-out).
  const slides = useSlidePreviewState(documentId ?? '', documentId ? slideRevision : undefined, idToken);

  // Claimed while the exchange is still out (so the graph route does not
  // race it), released on a refusal, a refused page or a broken batch.
  const serving = eligible && !!nodeId && documentId !== null
    && deck.state !== 'no-access' && deck.state !== 'error' && slides.status !== 'failed';

  return useMemo<DeckPane>(() => {
    const prefix = serving && nodeId && openId ? `${nodeId}.${openId}` : null;
    const slideOf = (handle: string | undefined): string | undefined | null => {
      if (!prefix || !handle) return null;
      if (handle === prefix) return open?.anchors?.[0]?.id ?? null;
      return handle.startsWith(`${prefix}.`) ? handle.slice(prefix.length + 1) : null;
    };
    const url = (handle: string | undefined) => {
      const slideId = slideOf(handle);
      return slideId ? slides.urls[slideId] : undefined;
    };
    return {
      ...(serving && nodeId ? { nodeId } : {}),
      ...(serving && detail?.artifact && fromDeck
        ? { detail: { ...detail, artifact: { ...detail.artifact, revisions } } }
        : {}),
      owns: (handle) => slideOf(handle) !== null,
      url,
      render: (handle, alt) => {
        const found = url(handle);
        return found ? previewThumbnail(found, alt) : previewSkeleton();
      },
    };
  }, [serving, nodeId, openId, open, slides.urls, detail, fromDeck, revisions]);
}
